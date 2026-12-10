---
name: lark-wiki-sync
description: >
  通过 lark-cli 将本地 Markdown 文档（CHANGELOG、README、技术文档等）批量同步到飞书知识库 wiki 文档。
  以 bot 身份写入，支持 monorepo 多文档、多仓库共享同一 Index 导航页、
  wikiToken 为空时自动创建 wiki 节点。涉及 lark-wiki-sync.config.json、
  sync:wiki、飞书文档同步、wiki token 时使用。
slug: lark-wiki-sync
displayName: 飞书文档同步
summary: 通过 lark-cli 把本地 Markdown 文档批量同步到飞书知识库 wiki 文档，支持自动建节点
version: 0.2.0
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
  "notifyChatIds": ["oc_xxxxxxxxxxxxxxxx"],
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
      "title": "项目说明文档"
    }
  ]
}
```

| 字段 | 必填 | 说明 |
|------|------|------|
| `feishuDomain` | 是 | 飞书租户域名（如 `xxx.feishu.cn`） |
| `wikiSpaceId` | 用 `--create-nodes` 时必填 | 知识库 space_id；`wikiToken` 为空的条目据此自动创建节点。可用 `lark-cli wiki +space-list` 或 `+node-get` 已有节点查询 |
| `notifyChatIds` | 否 | 通知群聊的 chat_id 数组（`oc_xxx`），可配置多个。配置后，每次有文档实际更新时，AI 会总结变更并发送摘要到这些群。留空数组 `[]` 则不通知 |
| `docs[].name` | 是 | 显示名，用于日志输出和默认文档标题；也是自动建节点时的节点标题 |
| `docs[].path` | 是 | 相对于项目根目录的 Markdown 文件路径 |
| `docs[].wikiToken` | 否 | 飞书 wiki 节点 token（URL 中 `/wiki/` 后的部分）。留空 `""` 表示待创建：配合 `--create-nodes` 自动建节点并回写；不带该参数则跳过 |
| `docs[].title` | 否 | 文档标题，默认使用 `name` 的值 |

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
    "sync:wiki": "node .agents/skills/lark-wiki-sync/scripts/sync-wiki.mjs"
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

1. **运行 `pnpm sync:wiki`** - 同步所有 Markdown 文档（增量：未变化的自动跳过）
2. **更新 Index 导航页** - 仅当本次有实际同步（输出中"成功"数量 > 0）时执行：更新顶部时间戳，并检查项目信息是否需要变更；全部"未变化"时跳过此步
3. **总结变更并通知群聊** - 仅当本次有实际同步（"成功"数量 > 0）且配置了 `notifyChatIds` 时执行：AI 总结本次更新的文档内容，发送摘要到配置的群聊；详见下方「总结变更并通知群聊」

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

## 总结变更并通知群聊

当配置文件中有 `notifyChatIds`（非空数组）且本次有文档实际更新（同步成功数量 > 0）时，同步完成后 AI 需总结本次变更并发送摘要到配置的群聊。全部"未变化"时跳过此步。

> **关键概念**：同步"成功"仅表示内容哈希与状态文件不同，可能因状态文件丢失/重置导致全量重新同步，不代表文档近期有实际修改。必须用 git 验证哪些文档真正被修改过，只对有实际变更的文档生成摘要。

### 前置条件

- **bot 已加入所有目标群**：bot 通过 OpenAPI 发送消息时，必须已是每个目标群的成员，否则对应群发送失败
- **目标群 chat_id**：即 `notifyChatIds` 中的每一项，格式 `oc_xxx`

### 获取群 chat_id

若只知道群名，可用 lark-im 查询 chat_id：

```bash
# 按群名搜索
lark-cli im +chat-search --query "群名关键词" --as user
# 或列出 bot 已加入的群
lark-cli im +chat-list --as bot
```

### 通知流程

1. **同步前读取状态**：运行 `pnpm sync:wiki` 前，先读取 `lark-wiki-sync.state.json`，记录每个文档的 `syncedAt`。若状态文件不存在，说明是首次同步，同步完成后跳过通知（无法判断哪些是实际变更）
2. **确定已同步的文档**：从 `pnpm sync:wiki` 输出中解析 `ok     {name} - 同步成功` 行，得到本次同步成功的文档列表
3. **用 git 验证实际变更**：对每个同步成功的文档，用 git 检查自上次同步时间以来是否有实际提交：
   ```bash
   # 查看文件自上次同步时间以来的提交记录
   git log --since="<syncedAt>" --oneline -- <path>
   ```
   - 无提交记录 → 内容未实际变化（状态丢失导致重新同步），**跳过该文档**
   - 有提交记录 → 确认有实际变更，纳入摘要
4. **读取并总结变更**：仅对确认有实际变更的文档，读取本地 Markdown 文件，生成简洁的中文摘要
   - CHANGELOG 类文档：聚焦最新版本条目，提炼新增 / 修复 / 优化等要点
   - 其他文档：概述本次主要变更内容
5. **组装摘要消息**：使用 **Card 2.0** 卡片（`"schema": "2.0"`），结构包含四个模块（均为灰色背景块 `background_style: "grey"`）：
   - **统计块**（顶部 4 列 `column_set`）：统计本次更新的关键数字，数字用 `text_size: "heading"` + 指定颜色，标签用 `text_color: "grey"`。四项及颜色：
     | 统计项 | 数字颜色 | 说明 |
     |--------|----------|------|
     | 更新文档 | `blue` | 本次实际更新的文档数 |
     | 版本发布 | `violet` | 本次涉及的版本发布数 |
     | 新增功能 | `green` | 变更中的新增功能数 |
     | Bug 修复 | `orange` | 变更中的修复数 |
   - **概览块**（`column_set` 单列）：标题 `**文档更新概览**` + 一段中文概述，总结本次同步的范围和主要内容
   - **详情块**（`column_set` 单列）：标题 `**文档更新详情**`，每个文档用 `**{docs[].name}**` + 版本号 badge（`` `{版本号}` ``）作为小标题，下方列变更要点（控制在 3~6 条以内）
   - **链接块**（`column_set` 单列）：标题 `**文档链接**`，列出所有已更新文档的飞书链接 + Index 导航页链接
   - 文档链接的显示文本**必须使用 `lark-wiki-sync.config.json` 中 `docs[].name` 的原值**，不得缩写或改写
   - 链接 URL 格式：`https://{feishuDomain}/wiki/{wikiToken}`；Index 页：`https://{feishuDomain}/wiki/{indexWikiToken}`
   - 末尾加灰色脚注：`<font color='grey'>由 AI 同步并发送</font>`
6. **展示摘要待用户确认**：将组装好的摘要内容展示给用户，等待用户确认后再发送
7. **发送到所有配置群**：用户确认后，对 `notifyChatIds` 中每个 chat_id 各发一条。

   > **发送方式**：不使用 lark-cli，直接调用飞书 OpenAPI。用 bot 的 `app_id` / `app_secret` 获取 `tenant_access_token`，再 POST 到 `/open-apis/im/v1/messages?receive_id_type=chat_id`，`receive_id` 放 body。优先使用 Card 2.0 卡片（`msg_type: "interactive"`）。
   >
   > **Windows/PowerShell 发送**（已验证）：将 Card 2.0 JSON 和发送脚本分别写入文件，避免命令行引号问题：
   > ```powershell
   > # 1. 将 Card 2.0 JSON 写入 tmp-card.json
   > # 2. 发送脚本 tmp-send.ps1：
   > $cardJson = [System.IO.File]::ReadAllText("$PSScriptRoot\tmp-card.json", [System.Text.Encoding]::UTF8)
   > $tokenBody = @{ app_id = "<bot_app_id>"; app_secret = "<bot_app_secret>" } | ConvertTo-Json -Compress
   > $tokenResp = Invoke-RestMethod -Uri "https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal" -Method Post -ContentType "application/json; charset=utf-8" -Body $tokenBody
   > $token = $tokenResp.tenant_access_token
   > $msgBody = @{ receive_id = "<notifyChatId>"; msg_type = "interactive"; content = $cardJson } | ConvertTo-Json -Depth 20 -Compress
   > $headers = @{ Authorization = "Bearer $token" }
   > $resp = Invoke-RestMethod -Uri "https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=chat_id" -Method Post -ContentType "application/json; charset=utf-8" -Headers $headers -Body $msgBody
   > # resp.code == 0 表示成功，resp.data.message_id 为消息 ID
   > # 3. 发送后清理临时文件
   > ```
   > 要点：
   > - Card 2.0 **不支持** `action`（按钮）、`note` 等旧标签，改用 `markdown` 链接和 `<font>` 替代
   > - `column` 的 `background_style: "grey"` 实现灰色背景块效果
   > - 文件必须**无 BOM UTF-8** 写入（用 `[System.IO.File]::ReadAllText` / `WriteAllText` + `UTF8Encoding $false`）
   > - **撤回消息**：POST 到 `/open-apis/im/v1/messages/{message_id}` （DELETE 方法），header 带 `Authorization: Bearer {token}`

### 示例卡片

Card 2.0 卡片 JSON 结构（灰色块分区，数字按功能着色）：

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

> **默认行为**：发送前必须先将摘要内容展示给用户确认，用户同意后再发送。
> **文档链接名称**：链接的显示文本必须与 `lark-wiki-sync.config.json` 中 `docs[].name` 完全一致，不得缩写或改写。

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
- **群聊通知**：当配置文件有 `notifyChatIds`（非空）且本次有文档实际更新时，同步后 AI 会总结变更并发送摘要到这些群；bot 需已加入每个目标群。留空数组 `[]` 则不通知
