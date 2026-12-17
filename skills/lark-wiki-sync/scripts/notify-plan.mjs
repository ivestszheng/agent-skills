#!/usr/bin/env node

/**
 * 解析群通知路由：哪些文档的变更该发到哪些飞书群。
 *
 * 通知是「多对多」的：一个群可以收多个项目的卡片，一个项目的文档也可以发多个群。
 * 本脚本把配置里的路由规则算成一份确定的计划，避免人工猜 glob、漏群或发重。
 *
 * ---- 是否参与通知 ----
 *   docs[].notify 显式 true / false 优先；
 *   未填写时按约定：路径以 CHANGELOG.md 结尾才通知，其余文档同步后静默。
 *
 * ---- 发到哪个群（优先级从高到低，命中即止、独占）----
 *   1. notify.routes[].chatIds   —— 按 match 通配符匹配文档路径，命中项目群
 *   2. notify.defaultChatIds     —— 缺省群，兜住没被任何 route 命中的文档
 *
 * 命中 route 的文档不再额外发缺省群（独占语义）。
 *
 * 用法：
 *   node notify-plan.mjs                        # 所有启用通知的文档 → 目标群
 *   node notify-plan.mjs --synced a.md,b.md     # 只算这些文档（支持路径或显示名，@file 读 sync:wiki --json 输出）
 *   node notify-plan.mjs --check                # 只校验配置，不输出计划
 *   node notify-plan.mjs --format table         # 人类可读输出（默认 json）
 *   node notify-plan.mjs --config custom.json   # 指定配置文件
 *
 * 退出码：0 正常；1 配置有阻断性错误（缺 feishuDomain、chatId 格式非法等）。
 * 警告不阻断，写进输出的 warnings 字段。
 */

import { readFileSync, existsSync } from 'node:fs'
import { resolve, dirname } from 'node:path'

// ---- 解析命令行参数 ----
const args = process.argv.slice(2)
const checkOnly = args.includes('--check')
const formatIndex = args.indexOf('--format')
const format = formatIndex !== -1 ? args[formatIndex + 1] : 'json'
const configIndex = args.indexOf('--config')
const configName = configIndex !== -1 ? args[configIndex + 1] : 'lark-wiki-sync.config.json'
const syncedIndex = args.indexOf('--synced')
const syncedArg = syncedIndex !== -1 ? args[syncedIndex + 1] : null

const warnings = []
const warn = (msg) => warnings.push(msg)

// ---- 查找配置文件：从 cwd 向上查找（与 sync-wiki.mjs 一致）----
function findConfig(name) {
  let dir = process.cwd()
  for (let i = 0; i < 10; i++) {
    const candidate = resolve(dir, name)
    if (existsSync(candidate)) return candidate
    const parent = resolve(dir, '..')
    if (parent === dir) break
    dir = parent
  }
  return null
}

const configPath = findConfig(configName)
if (!configPath) {
  console.error(`找不到配置文件: ${configName}`)
  console.error('请从项目根目录运行，或在 --config 中指定路径')
  process.exit(1)
}

let config
try {
  config = JSON.parse(readFileSync(configPath, 'utf-8'))
} catch (e) {
  console.error(`配置文件解析失败: ${configPath}`)
  console.error(e.message)
  process.exit(1)
}

const feishuDomain = config.feishuDomain || ''
if (!feishuDomain) {
  console.error('配置缺少 feishuDomain 字段（如 "xxx.feishu.cn"）')
  process.exit(1)
}

// ---- 归一化通知配置（兼容旧的顶层 notifyChatIds）----
function normalizeNotify(cfg) {
  const raw = cfg.notify
  const legacy = cfg.notifyChatIds
  if (!raw && !legacy) return { defaultChatIds: [], routes: [], hasLegacy: false }
  if (raw && legacy) {
    warn('配置同时存在 notify 与顶层 notifyChatIds，已忽略顶层 notifyChatIds（建议删除该字段）')
  }
  if (!raw && legacy) {
    warn('顶层 notifyChatIds 已废弃，请改用 notify.defaultChatIds（当前按缺省群处理）')
  }
  const source = raw || {}
  // 只有旧字段时，把它当作缺省群，保证升级前行为不变
  const fallbackDefaults = !raw && Array.isArray(legacy) ? legacy : []
  return {
    defaultChatIds: Array.isArray(source.defaultChatIds) ? source.defaultChatIds : fallbackDefaults,
    routes: Array.isArray(source.routes) ? source.routes : [],
    hasLegacy: Boolean(legacy),
  }
}

const notify = normalizeNotify(config)

// ---- 通配符匹配 ----
// 支持：**/ 匹配任意层级前缀（含零层）、结尾 ** 匹配任意内容、* 不跨路径段、? 单字符
function globToRegExp(glob) {
  let re = ''
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i++ // 吃掉第二个 *
        if (glob[i + 1] === '/') {
          i++ // 吃掉 /
          re += '(?:[^/]+/)*'
        } else {
          re += '.*'
        }
      } else {
        re += '[^/]*'
      }
    } else if (c === '?') {
      re += '[^/]'
    } else {
      re += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    }
  }
  return new RegExp(`^${re}$`)
}

const globCache = new Map()
function matchGlob(path, glob) {
  if (!globCache.has(glob)) globCache.set(glob, globToRegExp(glob))
  return globCache.get(glob).test(path)
}

// ---- chat_id 合法性 ----
const CHAT_ID_RE = /^oc_[0-9a-fA-F]{32}$/
function checkChatId(chatId, where) {
  if (typeof chatId !== 'string' || !CHAT_ID_RE.test(chatId)) {
    warn(`${where} 的 chat_id 格式非法（应为 oc_ 加 32 位十六进制）：${chatId}`)
    return false
  }
  return true
}

// ---- 校验 routes ----
const routes = []
for (const [i, route] of notify.routes.entries()) {
  const where = `notify.routes[${i}]${route?.name ? `（${route.name}）` : ''}`
  if (!route || typeof route !== 'object') {
    warn(`${where} 不是对象，已忽略`)
    continue
  }
  if (!route.name) warn(`${where} 缺少 name，建议补上便于排查`)
  const match = Array.isArray(route.match) ? route.match.filter((m) => typeof m === 'string' && m) : []
  if (match.length === 0) warn(`${where} 缺少有效的 match 通配符列表，永远不会命中`)
  const chatIds = Array.isArray(route.chatIds) ? route.chatIds : []
  if (chatIds.length === 0) warn(`${where} 的 chatIds 为空，命中的文档将无群可发`)
  for (const chatId of chatIds) checkChatId(chatId, where)
  routes.push({ name: route.name || `routes[${i}]`, match, chatIds })
}

for (const chatId of notify.defaultChatIds) checkChatId(chatId, 'notify.defaultChatIds')

// ---- 是否参与通知 ----
// 显式 docs[].notify 优先；否则按「CHANGELOG.md 才通知」的约定
function isNotifyEligible(doc) {
  if (typeof doc.notify === 'boolean') return doc.notify
  return /(^|\/)CHANGELOG\.md$/.test(doc.path || '')
}

// ---- 路由解析：命中 route 即独占，否则落缺省群 ----
function resolveTargets(doc) {
  const matched = routes.filter((r) => r.match.some((g) => matchGlob(doc.path, g)))
  if (matched.length > 1) {
    warn(`文档 ${doc.path} 同时命中多条 route（${matched.map((r) => r.name).join('、')}），已按配置顺序取第一条「${matched[0].name}」`)
  }
  if (matched.length > 0) {
    const route = matched[0]
    return { route: route.name, chatIds: route.chatIds }
  }
  return { route: null, chatIds: notify.defaultChatIds }
}

// ---- 限定本次参与的文档 ----
let entries = config.docs || []
if (syncedArg) {
  let wanted
  if (syncedArg.startsWith('@')) {
    // 从 sync-wiki.mjs --json 的输出文件里取同步成功项
    const file = syncedArg.slice(1)
    if (!existsSync(file)) {
      console.error(`--synced 指定的文件不存在: ${file}`)
      process.exit(1)
    }
    let parsed
    try {
      parsed = JSON.parse(readFileSync(file, 'utf-8'))
    } catch (e) {
      console.error(`--synced 文件解析失败: ${file}`)
      console.error(e.message)
      process.exit(1)
    }
    wanted = (parsed.results || [])
      .filter((r) => r.status === 'ok')
      .map((r) => r.path)
  } else {
    // 只按逗号/换行分隔：显示名里可能带空格，不能按空白切
    wanted = syncedArg.split(/[,\n]+/).map((s) => s.trim()).filter(Boolean)
  }

  const matchedKeys = new Set()
  entries = entries.filter((doc) => {
    const hit = wanted.includes(doc.path) || wanted.includes(doc.name)
    if (hit) {
      matchedKeys.add(doc.path)
      matchedKeys.add(doc.name)
    }
    return hit
  })
  for (const w of wanted) {
    if (!matchedKeys.has(w)) {
      warn(`--synced 中的「${w}」没有匹配到任何 docs[] 条目（按 path 或 name 精确匹配）`)
    }
  }
}

// ---- 分组 ----
const byChat = new Map() // chatId -> { chatId, route, docs }
const unrouted = []
const silent = []

for (const doc of entries) {
  if (!isNotifyEligible(doc)) {
    silent.push({ name: doc.name, path: doc.path })
    continue
  }
  const { route, chatIds } = resolveTargets(doc)
  const info = {
    name: doc.name,
    path: doc.path,
    wikiToken: doc.wikiToken || '',
    url: doc.wikiToken ? `https://${feishuDomain}/wiki/${doc.wikiToken}` : '',
  }
  if (chatIds.length === 0) {
    unrouted.push({ ...info, route, reason: route ? '命中的 route 未配置 chatIds' : '未命中任何 route 且缺省群为空' })
    continue
  }
  for (const chatId of chatIds) {
    if (!byChat.has(chatId)) byChat.set(chatId, { chatId, route, docs: [] })
    byChat.get(chatId).docs.push(info)
  }
}

const chats = [...byChat.values()]

// ---- 输出 ----
if (checkOnly) {
  const result = { ok: warnings.length === 0, config: configPath, warnings }
  if (format === 'table') {
    console.log(`配置：${configPath}`)
    console.log(`文档条目 ${entries.length}，启用通知 ${entries.filter(isNotifyEligible).length}，route ${routes.length} 条，缺省群 ${notify.defaultChatIds.length} 个`)
    for (const w of warnings) console.log(`警告：${w}`)
    console.log(warnings.length === 0 ? '配置校验通过' : `校验发现 ${warnings.length} 条警告`)
  } else {
    console.log(JSON.stringify(result, null, 2))
  }
  process.exit(warnings.length === 0 ? 0 : 0) // 警告不阻断
}

if (format === 'table') {
  console.log(`配置：${configPath}`)
  console.log(`本次参与文档 ${entries.length}（启用通知 ${entries.length - silent.length}，静默 ${silent.length}）\n`)
  if (chats.length === 0) {
    console.log('没有需要通知的群')
  }
  for (const chat of chats) {
    console.log(`▸ ${chat.chatId}${chat.route ? `  [route: ${chat.route}]` : '  [缺省群]'}`)
    for (const doc of chat.docs) {
      console.log(`    - ${doc.name}`)
      console.log(`      ${doc.url || '(无 wikiToken)'}`)
    }
    console.log('')
  }
  if (unrouted.length > 0) {
    console.log('未分配目标群的文档：')
    for (const doc of unrouted) console.log(`  - ${doc.name}（${doc.reason}）`)
    console.log('')
  }
  if (warnings.length > 0) {
    console.log('警告：')
    for (const w of warnings) console.log(`  - ${w}`)
  }
} else {
  console.log(JSON.stringify({
    ok: unrouted.length === 0,
    config: configPath,
    chats,
    unrouted,
    silent,
    warnings,
  }, null, 2))
}