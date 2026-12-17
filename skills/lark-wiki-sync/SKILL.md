---
name: lark-wiki-sync
description: >
  通过 lark-cli 将本地 Markdown 文档（CHANGELOG、README、技术文档等）批量同步到飞书知识库 wiki 文档。
  以 bot 身份写入，支持 monorepo 多文档、多仓库共享同一 Index 导航页、
  wikiToken 为空时自动创建 wiki 节点，以及按项目把变更通知路由到不同飞书群（多对多）。
  涉及 lark-wiki-sync.config.json、sync:wiki、飞书文档同步、wiki token、通知群路由时使用。
slug: lark-wiki-sync
displayName: 飞书文档同步
summary: 通过 lark-cli 把本地 Markdown 文档批量同步到飞书知识库，支持自动建节点与按项目分群通知
version: 0.3.0
license: MIT
tags: [飞书, 知识库, 文档同步, wiki, lark]
homepage: https://github.com/ivestszheng/agent-skills/tree/main/skills/lark-wiki-sync
---

# 文档飞书同步

通过 lark-cli 将本地任意 Markdown 文档批量同步到飞书知识库 wiki 文档。不限于 CHANGELOG，也可以同步 README、技术文档等任意 `.md` 文件。

## 何时使用

- 用户要同步 Markdown 文档（CHANGELOG、README 等）到飞书
- 用户新增了文档，需要配置飞书同步
- 用户要批量接入一批新文档（脚本可自动创建 wiki 节点并回写 token）
- 多个仓库共享同一个 Index 导航页，需要分别维护
- 用户要把不同项目的变更通知发到不同的飞书群（按项目分群通知）
- 用户提到 `lark-wiki-sync.config.json` 或 `sync:wiki`
- 飞书文档权限问题导致同步失败

## 前置条件

1. **lark-cli 已安装并配置应用**（`lark-cli config init`）
2. **bot 已被添加为飞书知识库成员**（需 admin 权限以编辑文档）
3. 如果 bot 未加入知识库，以 user 身份执行：
   ```bash
   # 先获取 space_id
   lark-cli wiki +node-get --node-token "https://<domain>.feishu.cn/wiki/<wikiToken>" --as user
   # 再添加 bot 为成员
   lark-cli wiki +member-add --space-id <space_id> \
     --member-id <appId> --member-type appid --member-role admin --as user
   ```

## 文档筛选原则（什么适合同步）

批量接入前先从仓库里筛出适合上飞书的文档，判断标准：

**适合同步**（团队需要读到的项目文档）：

- 需求 / 迭代计划 / 版本规划
- 规范约定（UI 规范、命名规范、开发对齐说明）
- 盘点报告、接口需求清单、接口缺口与待确认清单
- 演示脚本、交付模板、安装/自检指南、内容制作规范

**不适合同步**：

- 含账号、密码、密钥等凭据的文档（如「开发环境账号」）——只留在仓库/内部渠道
- 对外沟通记录（聊天记录、需求沟通纪要）——涉及外部人员原话，不公开到知识库
- 上游另有 source of truth 的生成物：Apifox 导出的接口文档（含 YAML frontmatter）、
  语雀导出的 PRD 本地副本、`pnpm sync:api` 等命令生成的产物——同步会造成双头维护
- AGENTS.md 等 agent 工作指引、TODO / ISSUES 等个人任务清单
- 超大单文件 HTML demo——不适合转成在线文档，需要分享时直接传附件

> 拿不准时问用户，不要默认全量同步。

## 文件结构

```
.agents/skills/lark-wiki-sync/
├── SKILL.md                              # 本文档
├── scripts/sync-wiki.mjs                 # 同步脚本（通用）
├── scripts/notify-plan.mjs               # 通知路由脚本：算出「哪个群收哪些文档」
└── lark-wiki-sync.config.template.json   # 配置模板
```

项目根目录放置配置文件：
```
your-project/
├── lark-wiki-sync.config.json            # 项目配置（从模板复制后填写）
├── lark-wiki-sync.state.json             # 同步状态（脚本自动维护，加入 .gitignore）
└── package.json
```

## 配置文件

从 `lark-wiki-sync.config.template.json` 复制到项目根目录，改名为 `lark-wiki-sync.config.json`：

```json
{
  "feishuDomain": "your-tenant.feishu.cn",
  "wikiSpaceId": "7624067608937090012",
  "notify": {
    "defaultChatIds": ["oc_xxxxxxxxxxxxxxxx"],
    "routes": [
      {
        "name": "项目 A",
        "match": ["apps/project-a/**"],
        "chatIds": ["oc_yyyyyyyyyyyyyyyy"]
      }
    ]
  },
  "docs": [
    {
      "name": "文档显示名",
      "path": "apps/your-app/CHANGELOG.md",
      "wikiToken": "从飞书wiki文档URL中提取的token"
    },
    {
      "name": "README",
      "path": "README.md",
      "wikiToken": "",
      "title": "项目说明文档",
      "notify": false
    }
  ]
}
```

| 字段 | 必填 | 说明 |
|------|------|------|
| `feishuDomain` | 是 | 飞书租户域名（如 `xxx.feishu.cn`） |
| `wikiSpaceId` | 用 `--create-nodes` 时必填 | 知识库 space_id；`wikiToken` 为空的条目据此自动创建节点。可用 `lark-cli wiki +space-list` 或 `+node-get` 已有节点查询 |
| `notify.defaultChatIds` | 否 | **缺省群**：没被任何 route 命中的文档发到这些群。留空则未命中的文档不通知（会在 `notify-plan.mjs` 输出里列进 `unrouted`） |
| `notify.routes[]` | 否 | **项目 → 群** 绑定，按 `match` 通配符匹配文档路径。命中即独占，不再发缺省群 |
| `notify.routes[].name` | 建议 | 路由名，便于排查和读通知计划 |
| `notify.routes[].match` | 是 | 通配符数组，匹配 `docs[].path`。`**/` 匹配任意层级前缀（含零层），结尾 `**` 匹配任意内容，`*` 不跨路径段 |
| `notify.routes[].chatIds` | 是 | 目标群 chat_id 数组（`oc_xxx`）。一个项目发多个群就多写几个 |
| `docs[].name` | 是 | 显示名，用于日志输出和默认文档标题；也是自动建节点时的节点标题 |
| `docs[].path` | 是 | 相对于项目根目录的 Markdown 文件路径 |
| `docs[].wikiToken` | 否 | 飞书 wiki 节点 token（URL 中 `/wiki/` 后的部分）。留空 `""` 表示待创建：配合 `--create-nodes` 自动建节点并回写；不带该参数则跳过 |
| `docs[].title` | 否 | 文档标题，默认使用 `name` 的值 |
| `docs[].notify` | 否 | 是否参与群通知。未填写时按约定：**路径以 `CHANGELOG.md` 结尾才通知，其余文档静默**。`true` 强制通知，`false` 强制静默 |

> **兼容旧配置**：顶层 `notifyChatIds` 仍可用，会被当作 `notify.defaultChatIds`，但 `notify-plan.mjs` 会提示废弃。新配置请一律用 `notify`。

## 接入步骤

### 1. 安装 skill

将本 skill 目录放入项目的 `.agents/skills/lark-wiki-sync/`。

### 2. 创建配置文件

```bash
cp .agents/skills/lark-wiki-sync/lark-wiki-sync.config.template.json lark-wiki-sync.config.json
```

编辑 `lark-wiki-sync.config.json`，填入飞书域名和各文档的 path 与 wikiToken。

### 3. 添加 package.json 脚本

```json
{
  "scripts": {
    "sync:wiki": "node .agents/skills/lark-wiki-sync/scripts/sync-wiki.mjs",
    "notify:plan": "node .agents/skills/lark-wiki-sync/scripts/notify-plan.mjs"
  }
}
```

### 4. 运行

```bash
# 同步所有配置的文档（内容未变化的自动跳过）
pnpm sync:wiki

# 只同步名称或路径匹配的文档
pnpm sync:wiki -- --filter 关键词

# 预览不写入
pnpm sync:wiki -- --dry-run

# 忽略本地状态，强制全量同步
pnpm sync:wiki -- --force

# 自动为 wikiToken 为空的条目创建 wiki 节点（回写 config）并同步
pnpm sync:wiki -- --create-nodes

# 结果以 JSON 输出到 stdout（人读日志走 stderr），供通知路由消费
pnpm sync:wiki -- --json
```

```bash
# 查看完整路由计划：哪些文档启用通知、分别发到哪个群
pnpm notify:plan

# 只看本次同步成功的文档
pnpm notify:plan -- --synced apps/a/CHANGELOG.md,apps/b/CHANGELOG.md

# 只校验配置（chat_id 格式、route 冲突、缺省群缺失等）
pnpm notify:plan -- --check

# 人类可读输出
pnpm notify:plan -- --format table
```

### 5. 批量接入新文档（自动建节点）

接入一批新文档时不需要逐个手工建节点：

1. 确认配置里有 `wikiSpaceId`（知识库 space_id，见上文字段表）
2. 在 `docs[]` 追加条目，`wikiToken` 留空 `""`，`name` 写成想要的飞书文档标题
3. 运行 `pnpm sync:wiki -- --create-nodes`：
   - 对每个空 token 条目执行 `lark-cli wiki +node-create --space-id <wikiSpaceId> --title <name> --as bot`
   - 新节点 token **立即回写** `lark-wiki-sync.config.json`（即使后续同步失败也不丢）
   - 随后照常解析 obj_token 并 overwrite 同步内容
4. 按「新增文档时更新 Index 页」把 cite 链接挂到 Index 导航页对应项目章节

> 节点会创建在 space 根级（不指定 parent-node-token），与其他自动同步文档同级。
> 需要挂到某个父节点下时，先手工 `+node-create --parent-node-token`，再把 token 填回配置。

## 多仓库共享同一个 Index 导航页

多个仓库（如不同项目的 monorepo）可以共用一个飞书 Index 导航页：每个仓库根目录各放一份
`lark-wiki-sync.config.json`，`indexWikiToken` 指向同一个 Index 页即可。

- 各仓库独立运行自己的 `sync:wiki`，状态文件互不干扰（都在各自仓库根目录）
- Index 页的章节按项目维护：哪个仓库的文档更新了，就在对应项目的 `<h2>` 章节下增补 cite 链接
- 每次同步后刷新 Index 页顶部时间戳；只检查、更新本仓库管理的项目章节，其他仓库/团队的章节不动
- 新仓库接入 = 新建 config（填相同 `feishuDomain` / `indexWikiToken` / `wikiSpaceId`）+ 在 Index 页新增项目章节

## Index 导航页维护

当配置文件中有 `indexWikiToken` 时，每次"同步文档到飞书"且本次有文档实际更新时，还必须同时更新 Index 导航页。Index 页不走 `sync:wiki` 脚本（它包含飞书特有的引用、图片等内容，不适合 overwrite），而是通过 `lark-doc` skill 增量编辑。

### 标准同步流程

当用户说"同步文档到飞书"时，AI 应执行以下三步：

1. **运行 `pnpm sync:wiki -- --json`** - 同步所有 Markdown 文档（增量：未变化的自动跳过），把 JSON 结果存下来供下一步用
2. **更新 Index 导航页** - 仅当本次有实际同步（输出中"成功"数量 > 0）时执行：更新顶部时间戳，并检查项目信息是否需要变更；全部"未变化"时跳过此步
3. **按群分发通知卡片** - 仅当本次有实际同步（"成功"数量 > 0）且存在启用通知的文档时执行：用 `notify-plan.mjs` 算出「哪个群收哪些文档」，逐群组装卡片并发送；详见下方「按群分发通知卡片」

### 更新 Index 页时间戳

1. 通过 `lark-cli docs +fetch --detail with-ids` 获取 Index 页的 block 结构
2. 找到顶部的 `<blockquote>` block，用 `lark-cli docs +update --command block_replace` 更新时间戳
3. 内容格式：`<blockquote><p>本导航页由 AI 助手自动维护 · 最后更新于 {YYYY-MM-DD HH:mm:ss}</p></blockquote>`（本地时间，含秒，与各文档页内的时间戳格式一致）

### 检查项目信息

同步时应检查 Index 页中本仓库项目的链接和地址是否需要更新：

- 变更日志引用链接的标题是否与配置文件中的 `name` 一致
- 生产/测试环境地址是否与项目中的实际配置一致
- 如有变更，用 `block_replace` 更新对应 block

**注意**：Index 页可能包含不在本仓库中的项目（其他团队的项目），这些项目的信息不要修改，只更新本仓库管理的项目。

### 新增文档时更新 Index 页

新增文档时，在对应项目的 `<h2>` 标题下的 `<ul>` 列表中用 `lark-cli docs +update --command block_insert_after` 插入引用链接：
- 引用链接使用 `<cite>` 标签：`<cite doc-id="<wikiToken>" file-type="wiki" title="<name>" type="doc"></cite>`

### 配置

Index 页的 wikiToken 记录在配置文件中：
```json
{
  "feishuDomain": "xxx.feishu.cn",
  "indexWikiToken": "Index导航页的wikiToken",
  "docs": [...]
}
```

## 按群分发通知卡片

同步完成后，把本次变更按「项目 → 群」的路由分发成**多张卡片**，每个群只收自己项目的变更。
通知是**多对多**的：一个群可以收多个项目的变更，一个项目的文档也可以同时发多个群。

> **关键概念**：同步"成功"仅表示内容哈希与状态文件不同，可能因状态文件丢失/重置导致全量重新同步，不代表文档近期有实际修改。必须用 git 验证哪些文档真正被修改过，只对有实际变更的文档生成摘要。

### 哪些文档会通知

默认**只有 `CHANGELOG.md` 参与通知**，其余文档同步后静默。需要例外时在 `docs[]` 条目上写 `notify`：

| `docs[].notify` | 行为 |
|---|---|
| 未填写 | 路径以 `CHANGELOG.md` 结尾 → 通知；否则静默 |
| `true` | 强制通知（哪怕不是 CHANGELOG） |
| `false` | 强制静默（哪怕是 CHANGELOG） |

### 发到哪个群

优先级从高到低，**命中即止、独占**：

| 优先级 | 规则 | 说明 |
|---|---|---|
| 1 | `notify.routes[].chatIds` | 按 `match` 通配符匹配文档路径，命中项目群 |
| 2 | `notify.defaultChatIds` | 缺省群，兜住没被任何 route 命中的文档 |

- 命中 route 的文档**不会**再发一份到缺省群
- 要让某群同时收多个项目：把多条 route 的 `chatIds` 指向同一个 chat_id
- 要让一个项目发多个群：给它的 route 配多个 chat_id
- `match` 通配符：`**/` 匹配任意层级前缀（含零层），结尾 `**` 匹配任意内容，`*` 不跨路径段

### 前置条件

- **bot 已加入所有目标群**：否则对应群发送失败。配置前先用 `lark-cli im +chat-list --as bot` 核对
- **目标群 chat_id**：格式 `oc_` 加 32 位十六进制。只知道群名时按名查：
  ```bash
  lark-cli im +chat-search --query "群名关键词" --as user   # 按群名搜
  lark-cli im +chat-list --as bot                          # 列出 bot 已加入的群
  ```

### 通知流程

1. **同步前读取状态**：运行 `pnpm sync:wiki` 前，先读取 `lark-wiki-sync.state.json`，记录每个文档的 `syncedAt`。若状态文件不存在，说明是首次同步，同步完成后跳过通知（无法判断哪些是实际变更）
2. **确定已同步的文档**：用 `--json` 跑同步，stdout 只有机器可读结果（人读日志走 stderr），可直接重定向：
   ```bash
   pnpm sync:wiki -- --json > /tmp/sync-result.json 2>/dev/null
   ```
   取 `results[]` 中 `status === "ok"` 的条目，得到本次同步成功的文档 `path`
3. **用 git 验证实际变更**：对每个同步成功的文档，用 git 检查自上次同步时间以来是否有实际提交：
   ```bash
   # 查看文件自上次同步时间以来的提交记录
   git log --since="<syncedAt>" --oneline -- <path>
   ```
   - 无提交记录 → 内容未实际变化（状态丢失导致重新同步），**跳过该文档**
   - 有提交记录 → 确认有实际变更，纳入摘要
4. **算路由计划**：把确认有变更的文档路径交给脚本，得到「哪个群收哪些文档」：
   ```bash
   node .agents/skills/lark-wiki-sync/scripts/notify-plan.mjs \
     --synced apps/project-a/CHANGELOG.md,apps/project-b/CHANGELOG.md
   ```
   输出结构：
   - `chats[]`：每项含 `chatId`、命中的 `route`（缺省群为 `null`）、`docs[]`（含 `name` / `path` / `wikiToken` / `url`）
   - `unrouted[]`：启用通知但没有目标群的文档（route 没配 chatIds，或缺省群为空）
   - `silent[]`：本次判定为静默、不发通知的文档
   - `warnings[]`：chat_id 格式非法、route 冲突、`--synced` 有未匹配项等

   **不要自己推断路由**，一律以脚本输出为准。`unrouted` 非时要先补配置再继续。
5. **读取并总结变更**：仅对确认有实际变更的文档，读取本地 Markdown 文件，生成简洁的中文摘要
   - CHANGELOG 类文档：聚焦最新版本条目，提炼新增 / 修复 / 优化等要点
   - 其他文档：概述本次主要变更内容
6. **逐群组装卡片**：对 `chats[]` 里每个群**单独**生成一张 Card 2.0 卡片（`"schema": "2.0"`），只含该群的文档。结构包含四个模块（均为灰色背景块 `background_style: "grey"`）：
   - **统计块**（顶部 4 列 `column_set`）：统计本次更新的关键数字，数字用 `text_size: "heading"` + 指定颜色，标签用 `text_color: "grey"`。**四个数字按该群自己的文档重算，不要复用全局数字**。四项及颜色：
     | 统计项 | 数字颜色 | 说明 |
     |--------|----------|------|
     | 更新文档 | `blue` | 该群本次收到的文档数 |
     | 版本发布 | `violet` | 这些文档涉及的版本发布数 |
     | 新增功能 | `green` | 变更中的新增功能数 |
     | Bug 修复 | `orange` | 变更中的修复数 |
   - **概览块**（`column_set` 单列）：标题 `**文档更新概览**` + 一段中文概述，只覆盖该群的文档
   - **详情块**（`column_set` 单列）：标题 `**文档更新详情**`，每个文档用 `**{docs[].name}**` + 版本号 badge（`` `{版本号}` ``）作为小标题，下方列变更要点（控制在 3~6 条以内）
   - **链接块**（`column_set` 单列）：标题 `**文档链接**`，列出该群收到的文档飞书链接 + Index 导航页链接
   - 文档链接的显示文本**必须使用 `lark-wiki-sync.config.json` 中 `docs[].name` 的原值**，不得缩写或改写
   - 链接 URL 格式：`https://{feishuDomain}/wiki/{wikiToken}`；Index 页：`https://{feishuDomain}/wiki/{indexWikiToken}`
   - 卡片标题带上项目名便于识别（如「OCDP 版本变更摘要」）；一个群收多个项目时用「文档更新摘要」
   - 末尾加灰色脚注：`<font color='grey'>由 AI 同步并发送</font>`
7. **展示全部卡片待用户确认**：把所有群的卡片内容一起展示，每张标明发到哪个群（群名或 chat_id），等用户确认后再发
8. **逐群发送**：用户确认后，对 `chats[]` 里每个群各发一条：
   ```bash
   # 卡片 JSON 先写成无 BOM UTF-8 文件，再用 @file 传入，避免命令行引号转义问题
   lark-cli im +messages-send \
     --chat-id oc_xxxxxxxxxxxxxxxx \
     --msg-type interactive \
     --content @/tmp/card-project-a.json \
     --as bot
   ```
   返回 `ok: true` 即成功，`data.message_id` 为消息 ID（记下来便于撤回）。

   > 要点：
   > - Card 2.0 **不支持** `action`（按钮）、`note` 等旧标签，改用 `markdown` 链接和 `<font>` 替代
   > - `column` 的 `background_style: "grey"` 实现灰色背景块效果
   > - 发送前可先加 `--dry-run` 看请求形状（不会真正发出，也不校验 bot 是否在群里）
   > - **撤回消息**：`lark-cli im messages delete --message-id om_xxx --as bot --yes`（高风险操作，须用户确认后才加 `--yes`）
   > - 某个群发送失败（如 bot 不在群里）时，继续发其余群，最后如实汇报哪个群失败、原因是什么

### 示例卡片

下面是**单个群**收到的卡片结构（灰色块分区，数字按功能着色）。每个群一张，内容只覆盖该群自己的文档：

```json
{
  "schema": "2.0",
  "config": { "wide_screen_mode": true, "update_multi": true },
  "header": {
    "title": { "tag": "plain_text", "content": "文档更新摘要" },
    "subtitle": { "tag": "plain_text", "content": "{YYYY-MM-DD HH:mm}" },
    "template": "blue"
  },
  "body": {
    "elements": [
      {
        "tag": "column_set",
        "flex_mode": "none",
        "horizontal_spacing": "8px",
        "columns": [
          {
            "tag": "column",
            "width": "weighted",
            "weight": 1,
            "background_style": "grey",
            "padding": "8px",
            "vertical_align": "center",
            "vertical_spacing": "4px",
            "elements": [
              { "tag": "div", "text": { "tag": "plain_text", "content": "3", "text_size": "heading", "text_align": "center", "text_color": "blue" } },
              { "tag": "div", "text": { "tag": "plain_text", "content": "更新文档", "text_size": "normal", "text_align": "center", "text_color": "grey" } }
            ]
          },
          {
            "tag": "column",
            "width": "weighted",
            "weight": 1,
            "background_style": "grey",
            "padding": "8px",
            "vertical_align": "center",
            "vertical_spacing": "4px",
            "elements": [
              { "tag": "div", "text": { "tag": "plain_text", "content": "3", "text_size": "heading", "text_align": "center", "text_color": "violet" } },
              { "tag": "div", "text": { "tag": "plain_text", "content": "版本发布", "text_size": "normal", "text_align": "center", "text_color": "grey" } }
            ]
          },
          {
            "tag": "column",
            "width": "weighted",
            "weight": 1,
            "background_style": "grey",
            "padding": "8px",
            "vertical_align": "center",
            "vertical_spacing": "4px",
            "elements": [
              { "tag": "div", "text": { "tag": "plain_text", "content": "2", "text_size": "heading", "text_align": "center", "text_color": "green" } },
              { "tag": "div", "text": { "tag": "plain_text", "content": "新增功能", "text_size": "normal", "text_align": "center", "text_color": "grey" } }
            ]
          },
          {
            "tag": "column",
            "width": "weighted",
            "weight": 1,
            "background_style": "grey",
            "padding": "8px",
            "vertical_align": "center",
            "vertical_spacing": "4px",
            "elements": [
              { "tag": "div", "text": { "tag": "plain_text", "content": "2", "text_size": "heading", "text_align": "center", "text_color": "orange" } },
              { "tag": "div", "text": { "tag": "plain_text", "content": "Bug 修复", "text_size": "normal", "text_align": "center", "text_color": "grey" } }
            ]
          }
        ]
      },
      {
        "tag": "column_set",
        "flex_mode": "none",
        "columns": [
          {
            "tag": "column",
            "width": "weighted",
            "weight": 1,
            "background_style": "grey",
            "padding": "12px",
            "elements": [
              { "tag": "markdown", "content": "**文档更新概览**\n\n本次同步涵盖项目 A、项目 B 及项目 C 的 3 篇 CHANGELOG 文档，共 7 条变更记录，主要涉及功能优化与界面改版。" }
            ]
          }
        ]
      },
      {
        "tag": "column_set",
        "flex_mode": "none",
        "columns": [
          {
            "tag": "column",
            "width": "weighted",
            "weight": 1,
            "background_style": "grey",
            "padding": "12px",
            "elements": [
              { "tag": "markdown", "content": "**文档更新详情**\n\n**项目 A - CHANGELOG** `v1.2.0`\n- 新增某功能模块\n- 修复某场景下的异常行为\n\n**项目 B - CHANGELOG** `v0.0.9`\n- 优化某接口调用逻辑\n- 补充某配置说明\n\n**项目 C - CHANGELOG** `v0.1.6`\n- 更新页脚描述文案\n- 合作客户板块改版为 logo 墙布局" }
            ]
          }
        ]
      },
      {
        "tag": "column_set",
        "flex_mode": "none",
        "columns": [
          {
            "tag": "column",
            "width": "weighted",
            "weight": 1,
            "background_style": "grey",
            "padding": "12px",
            "elements": [
              { "tag": "markdown", "content": "**文档链接**\n- [项目 A - CHANGELOG](https://{feishuDomain}/wiki/{wikiTokenA})\n- [项目 B - CHANGELOG](https://{feishuDomain}/wiki/{wikiTokenB})\n- [项目 C - CHANGELOG](https://{feishuDomain}/wiki/{wikiTokenC})\n- [Index 导航页](https://{feishuDomain}/wiki/{indexWikiToken})" }
            ]
          }
        ]
      },
      { "tag": "markdown", "content": "<font color='grey'>由 AI 工作助手自动同步并发送</font>" }
    ]
  }
}
```

> **默认行为**：发送前必须先把所有群的卡片内容展示给用户确认，用户同意后再逐群发送。
> **文档链接名称**：链接的显示文本必须与 `lark-wiki-sync.config.json` 中 `docs[].name` 完全一致，不得缩写或改写。
> **统计数字**：每张卡的统计块只算该群收到的文档，不能把全局数字套到每个群上。

## 脚本工作原理

1. 从 cwd 向上查找 `lark-wiki-sync.config.json`
2. 对每个文档条目：
   - 读取 Markdown 文件，剥离顶部 YAML frontmatter（`--- ... ---`，Apifox 导出等常见），换行符归一化为 LF
   - 首个 `# xxx` 行替换为 `# {title 或 name}`；文档没有 H1 时在顶部补 `# {title 或 name}`
   - `wikiToken` 为空的条目：带 `--create-nodes` 时先 `wiki +node-create` 建节点并回写配置，否则跳过
   - 对处理后的内容（**不含时间戳标记行**，换行符已归一化为 LF）计算 sha256 哈希
   - 与状态文件中记录的哈希对比：内容与 wikiToken 均未变化则跳过，不发任何 API 请求
   - 在标题后插入引用块：`<blockquote>本文档由 AI 助手自动同步 · 最后更新于 {时间}</blockquote>`
   - 通过 `lark-cli wiki +node-get` 解析 wikiToken 得到实际 doc token（obj_token）
   - 通过 `lark-cli docs +update --command overwrite --doc-format markdown` 以 bot 身份覆盖文档
   - **同步成功后**才将内容哈希写入状态文件；失败保留旧状态，下次自动重试
3. 输出同步结果摘要（成功 / 未变化 / 跳过 / 失败）

## 增量同步状态文件

脚本自动在配置文件同目录维护 `lark-wiki-sync.state.json`（如配置为 `custom.json` 则为 `custom.state.json`），**无需手动编辑**：

```json
{
  "docs": {
    "apps/your-app/CHANGELOG.md": {
      "contentHash": "sha256 哈希",
      "wikiToken": "上次同步使用的 wikiToken",
      "syncedAt": "2026-08-17 10:00:00"
    }
  }
}
```

- 以 `docs[].path` 为 key，内容或 wikiToken 变化才会重新同步
- 建议加入 `.gitignore`（本机状态，无需提交）
- 状态文件损坏或被删除时自动视为空状态，退化为全量同步，安全无副作用
- 需要"无论如何都全量推送一次"时使用 `--force`

## 注意事项

- **bot 身份写入**：以 bot 身份操作，便于在飞书文档历史中区分人工编辑和自动同步
- **增量同步**：内容未变化的文档自动跳过（不发 API 请求），只有内容或 wikiToken 变化时才 overwrite
- **overwrite 模式**：实际同步时会清空文档后重写（飞书自身的版本历史仍可回溯）
- **Windows 兼容**：脚本在 Windows 上使用 `shell: true` 调用 lark-cli（`.cmd` 文件需要）
- **任意文档**：不限于 CHANGELOG，任何 Markdown 文件都可以同步
- **Index 页同步**：当配置文件有 `indexWikiToken` 且本次有文档实际更新时，同步文档后必须同时更新 Index 导航页（时间戳 + 项目信息检查）；全部未变化时跳过
- **群聊通知按群分发**：通知是「项目 → 群」的多对多路由。默认只有 `CHANGELOG.md` 参与通知，其余文档静默；命中 `notify.routes` 的文档独占发到项目群，未命中的落 `notify.defaultChatIds`。每个群收一张只含自己文档的卡片，统计数字按群重算。用 `notify-plan.mjs` 出计划，不要自己推断路由
- **bot 需在群里**：配置 `chatIds` 前先用 `lark-cli im +chat-list --as bot` 确认 bot 已加入目标群，否则该群发送会失败
