#!/usr/bin/env node

/**
 * 将本地 Markdown 文档同步到飞书知识库 wiki 文档。
 *
 * 通用工具：读取项目根目录的 lark-wiki-sync.config.json，
 * 批量将任意 Markdown 文件同步到对应的飞书 wiki 文档。
 *
 * 用法：
 *   node sync-wiki.mjs              # 同步配置中的所有条目（内容未变化时自动跳过）
 *   node sync-wiki.mjs --filter 象州  # 只同步名称匹配的条目
 *   node sync-wiki.mjs --dry-run      # 预览，不实际写入
 *   node sync-wiki.mjs --force        # 忽略本地状态，强制全量同步
 *   node sync-wiki.mjs --create-nodes # wikiToken 为空的条目自动创建 wiki 节点（需配置 wikiSpaceId）
 *   node sync-wiki.mjs --json         # 结果以 JSON 输出到 stdout（人读日志改走 stderr），供 notify-plan.mjs 等消费
 *   node sync-wiki.mjs --config custom.json  # 指定配置文件
 *
 * 增量同步：内容哈希记录在 <config>.state.json 中，未变化的文档跳过 API 调用。
 *
 * 自动建节点（--create-nodes）：wikiToken 为空的条目会以 docs[].name 为标题，
 * 通过 lark-cli wiki +node-create 在 config.wikiSpaceId 指定空间创建节点，
 * 新 token 立即回写到配置文件持久化，然后照常同步内容。
 *
 * 内容处理：自动剥离文件顶部的 YAML frontmatter（--- ... ---，Apifox 导出等常见）；
 * 首个 H1 替换为 docs[].title 或 name；文档没有 H1 时自动在顶部补 H1 标题。
 *
 * 前提：lark-cli 已安装且 bot 已被添加为目标知识库成员。
 */

import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { resolve, dirname } from 'node:path'

// ---- 从 lark-cli 输出中提取 JSON 对象 ----
function extractJson(output) {
  const match = output.match(/\{[\s\S]*\}/)
  if (match) {
    try {
      return JSON.parse(match[0])
    } catch {
      // ignore
    }
  }
  return null
}

// 解析 lark-cli.cmd shim 的真实入口（node + run.js），用于绕过 cmd.exe
function resolveLarkCliDirect() {
  if (process.platform !== 'win32') return null
  const entries = (process.env.PATH || '').split(';').filter(Boolean)
  for (const dir of entries) {
    const cmdPath = resolve(dir, 'lark-cli.cmd')
    if (!existsSync(cmdPath)) continue
    try {
      const shim = readFileSync(cmdPath, 'utf-8')
      const m = shim.match(/node_modules[\\/]@larksuite[\\/]cli[\\/]scripts[\\/]run\.js/)
      if (!m) continue
      const runJs = resolve(dir, m[0])
      if (!existsSync(runJs)) continue
      const localNode = resolve(dir, 'node.exe')
      return { command: existsSync(localNode) ? localNode : process.execPath, prefixArgs: [runJs] }
    } catch {
      // 读取失败，继续找下一个 PATH 目录
    }
  }
  return null
}

function runLarkCliOnce(args, input) {
  const isWin = process.platform === 'win32'
  let result = spawnSync('lark-cli', args, {
    input: input || undefined,
    stdio: ['pipe', 'pipe', 'pipe'],
    encoding: 'utf-8',
    shell: isWin,
  })
  // 回退：Windows 下 cmd.exe 偶发 EBUSY（spawn 直接失败、无输出）时，
  // 绕过 cmd 直接用 node 执行 lark-cli 的 run.js 入口
  if (isWin && result.error) {
    const direct = resolveLarkCliDirect()
    if (direct) {
      result = spawnSync(direct.command, [...direct.prefixArgs, ...args], {
        input: input || undefined,
        stdio: ['pipe', 'pipe', 'pipe'],
        encoding: 'utf-8',
      })
    }
  }
  const output = (result.stdout || '') + (result.stderr || '')
  return { output, exitCode: result.status, spawnError: result.error }
}

// 沙箱/EDR 偶发锁住 exe（EBUSY / Permission denied），带重试
const busyWait = (ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { /* spin */ } }
function runLarkCli(args, input, attempts = 5) {
  let last
  for (let i = 0; i < attempts; i++) {
    last = runLarkCliOnce(args, input)
    if (!last.spawnError && last.exitCode !== null) return last
    if (i < attempts - 1) busyWait(1000)
  }
  return last
}

// ---- 解析命令行参数 ----
const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const force = args.includes('--force')
const createNodes = args.includes('--create-nodes')
const jsonOut = args.includes('--json')
const filterIndex = args.indexOf('--filter')
const filter = filterIndex !== -1 ? args[filterIndex + 1] : null
const configIndex = args.indexOf('--config')
const configName = configIndex !== -1 ? args[configIndex + 1] : 'lark-wiki-sync.config.json'

// --json 模式下 stdout 只留一份机器可读结果，人读日志改走 stderr
const log = jsonOut ? (...a) => console.error(...a) : (...a) => console.log(...a)

// 每个文档的处理结果，--json 模式下汇总输出
// status: ok 同步成功 | same 内容未变化 | skip 跳过 | plan dry-run 预演 | fail 失败
const results = []
function record(entry, status, extra) {
  results.push({
    name: entry.name,
    path: entry.path,
    wikiToken: entry.wikiToken || '',
    status,
    ...extra,
  })
}

// ---- 查找配置文件：从 cwd 向上查找 ----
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
  console.error(`请从项目根目录运行，或在 --config 中指定路径`)
  process.exit(1)
}

const rootDir = dirname(configPath)
const config = JSON.parse(readFileSync(configPath, 'utf-8'))

// ---- 加载同步状态（内容哈希缓存）----
// 状态文件与配置文件同目录：lark-wiki-sync.config.json -> lark-wiki-sync.state.json
const stateName = configName.replace(/(\.config)?\.json$/, '') + '.state.json'
const statePath = resolve(rootDir, stateName)
let state = { docs: {} }
if (existsSync(statePath)) {
  try {
    const parsed = JSON.parse(readFileSync(statePath, 'utf-8'))
    if (parsed && typeof parsed.docs === 'object' && parsed.docs !== null) {
      state = parsed
    }
  } catch {
    console.warn(`警告：状态文件解析失败，将视为空状态（${statePath}）`)
  }
}
let stateDirty = false

// ---- 文档列表 ----
let entries = config.docs || []
if (filter) {
  entries = entries.filter((e) => e.name.includes(filter) || e.path.includes(filter))
}

if (entries.length === 0) {
  log('没有匹配的条目')
  if (jsonOut) {
    console.log(JSON.stringify({ ok: true, summary: { success: 0, unchanged: 0, skipped: 0, failed: 0 }, results: [] }, null, 2))
  }
  process.exit(0)
}

// ---- 飞书域名 ----
const feishuDomain = config.feishuDomain || ''
if (!feishuDomain) {
  console.error('配置缺少 feishuDomain 字段（如 "xxx.feishu.cn"）')
  process.exit(1)
}

// ---- 自动建节点所需的空间 ID ----
const wikiSpaceId = config.wikiSpaceId || ''
const needsNodeCreate = entries.some((e) => !e.wikiToken)
if (needsNodeCreate && !createNodes) {
  log('提示：存在未配置 wikiToken 的条目；加 --create-nodes 可自动创建 wiki 节点')
}
if (needsNodeCreate && createNodes && !wikiSpaceId) {
  console.error('配置缺少 wikiSpaceId 字段（--create-nodes 需要知识库 space_id）')
  process.exit(1)
}

function saveConfig() {
  writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n', 'utf-8')
}

// 在指定空间创建 wiki 节点，返回新节点 token
function createWikiNode(title) {
  const { output, exitCode } = runLarkCli([
    'wiki', '+node-create',
    '--space-id', wikiSpaceId,
    '--title', title,
    '--as', 'bot', '--format', 'json',
  ])
  const json = extractJson(output)
  if (json?.ok && json.data?.node_token) {
    return { token: json.data.node_token }
  }
  return { error: `exit=${exitCode} ${output.slice(0, 300)}` }
}

// 剥离文件顶部的 YAML frontmatter（--- ... ---），返回统一为 LF 的行数组
function stripFrontmatter(raw) {
  const lines = raw.replace(/\r\n/g, '\n').split('\n')
  if (lines[0]?.trim() !== '---') return lines
  for (let i = 1; i < lines.length; i++) {
    const t = lines[i].trim()
    if (t === '---' || t === '...') return lines.slice(i + 1)
  }
  return lines // frontmatter 未闭合，按普通内容处理
}

log(`共 ${entries.length} 个文档待同步${dryRun ? '（dry-run 模式）' : ''}\n`)

let successCount = 0
let skipCount = 0
let unchangedCount = 0
let failCount = 0

for (const entry of entries) {
  const { name, path, title } = entry
  let nodeCreated = false

  // ---- wikiToken 为空：按需自动创建节点 ----
  if (!entry.wikiToken) {
    if (!createNodes) {
      log(`skip  ${name} - 未配置 wikiToken，跳过`)
      record(entry, 'skip', { reason: '未配置 wikiToken' })
      skipCount++
      continue
    }
    if (dryRun) {
      log(`plan  ${name} -> 将在空间 ${wikiSpaceId} 创建节点「${name}」并回写 wikiToken`)
      record(entry, 'plan', { reason: '待创建 wiki 节点' })
      continue
    }
    log(`node  ${name} - 创建 wiki 节点 ...`)
    const { token, error } = createWikiNode(name)
    if (!token) {
      log(`fail   ${name} - 创建节点失败`)
      log(`       ${error}`)
      record(entry, 'fail', { reason: '创建节点失败', detail: String(error).slice(0, 300) })
      failCount++
      continue
    }
    entry.wikiToken = token
    nodeCreated = true
    saveConfig()
    log(`ok    ${name} - 节点已创建并回写配置：${token}`)
  }

  const wikiToken = entry.wikiToken
  const filePath = resolve(rootDir, path)
  if (!existsSync(filePath)) {
    log(`skip  ${name} - ${path} 不存在，跳过`)
    record(entry, 'skip', { reason: '文件不存在' })
    skipCount++
    continue
  }

  // ---- 读取并处理内容 ----
  const raw = readFileSync(filePath, 'utf-8')
  // 统一换行符并剥离 YAML frontmatter，避免 CRLF/LF 差异与 frontmatter 噪声影响哈希
  const lines = stripFrontmatter(raw)
  const firstHashIndex = lines.findIndex((l) => l.startsWith('# '))
  const docTitle = title || name
  if (firstHashIndex !== -1) {
    lines[firstHashIndex] = `# ${docTitle}`
  }
  // 内容哈希不含时间戳标记行（该行每次运行都会变化）
  const contentHash = createHash('sha256').update(lines.join('\n')).digest('hex')

  // ---- 增量判断：内容与 wikiToken 均未变化则跳过，不发任何 API 请求 ----
  const prevState = state.docs[path]
  if (!force && prevState && prevState.contentHash === contentHash && prevState.wikiToken === wikiToken) {
    log(`same   ${name} - 内容未变化，跳过`)
    record(entry, 'same', { reason: '内容未变化' })
    unchangedCount++
    continue
  }
  const changeReason = force ? '强制同步'
    : !prevState ? '新文档'
    : prevState.wikiToken !== wikiToken ? 'wikiToken 变更'
    : '内容有变更'

  // 在标题后插入同步标记，让阅读者知道文档由 AI 自动同步
  // 使用本地时间（含秒），与 Index 导航页的时间戳格式保持一致
  const now = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  const syncTime = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`
  const noticeLine = `> 本文档由 AI 助手自动同步 · 最后更新于 ${syncTime}`
  if (firstHashIndex !== -1) {
    lines.splice(firstHashIndex + 1, 0, '', noticeLine, '')
  } else {
    // 无 H1 的文档（如部分 CHANGELOG 直接以 ## 开头）：顶部补 H1 标题 + 同步标记
    lines.unshift(`# ${docTitle}`, '', noticeLine, '')
  }
  const content = lines.join('\n')

  // ---- 解析 wiki 节点获取实际 doc token ----
  const { output: nodeOutput, exitCode: nodeExit } = runLarkCli([
    'wiki', '+node-get',
    '--node-token', `https://${feishuDomain}/wiki/${wikiToken}`,
    '--as', 'bot', '--format', 'json',
  ])

  const nodeJson = extractJson(nodeOutput)
  const objToken = nodeJson?.data?.obj_token

  if (!objToken) {
    log(`fail   ${name} - 无法解析文档 token (exit=${nodeExit})`)
    log(`       ${nodeOutput.slice(0, 300)}`)
    record(entry, 'fail', { reason: '无法解析文档 token', detail: nodeOutput.slice(0, 300) })
    failCount++
    continue
  }

  if (dryRun) {
    log(`plan   ${name} -> obj_token=${objToken}（${changeReason}）`)
    record(entry, 'plan', { reason: changeReason, objToken })
    continue
  }

  // ---- 同步文档 ----
  log(`sync   ${name} ...`)
  const { output: updateOutput } = runLarkCli([
    'docs', '+update',
    '--doc', objToken,
    '--command', 'overwrite',
    '--doc-format', 'markdown',
    '--content', '-',
    '--as', 'bot',
  ], content)

  const updateJson = extractJson(updateOutput)
  const ok = updateJson?.ok === true
  const resultStatus = updateJson?.data?.result || 'unknown'

  if (ok && resultStatus === 'success') {
    log(`ok     ${name} - 同步成功`)
    record(entry, 'ok', { reason: changeReason, nodeCreated, syncedAt: syncTime })
    successCount++
    // 仅在同步成功后记录状态，失败时保留旧状态以便下次重试
    state.docs[path] = { contentHash, wikiToken, syncedAt: syncTime }
    stateDirty = true
  } else {
    log(`fail   ${name} - 同步失败 (${resultStatus})`)
    log(`       ${updateOutput.slice(0, 300)}`)
    record(entry, 'fail', { reason: `同步失败 (${resultStatus})`, detail: updateOutput.slice(0, 300) })
    failCount++
  }
}

if (stateDirty && !dryRun) {
  writeFileSync(statePath, JSON.stringify(state, null, 2) + '\n', 'utf-8')
  log(`\n状态已写入 ${statePath}`)
}

log(`\n完成：成功 ${successCount}，未变化 ${unchangedCount}，跳过 ${skipCount}，失败 ${failCount}`)

if (jsonOut) {
  console.log(JSON.stringify({
    ok: failCount === 0,
    dryRun,
    config: configPath,
    summary: { success: successCount, unchanged: unchangedCount, skipped: skipCount, failed: failCount },
    results,
  }, null, 2))
}

if (failCount > 0) {
  process.exit(1)
}
