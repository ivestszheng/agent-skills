# Agent Skills - agent-skills 项目

## 版本管理

本仓库**不做仓库级发版**：不使用 standard-version，不打 tag，`package.json` 的 `version` 不再随提交变化，`CHANGELOG.md` 停更并保留为历史记录。版本号只存在于每个 Skill 自己的 `SKILL.md` 里。

提交仍需遵循 [Conventional Commits](https://www.conventionalcommits.org/zh-hans/v1.0.0/)：提交类型包括 `feat:`（新功能）、`fix:`（修复）、`docs:`（文档）、`style:`（格式）、`refactor:`（重构）、`test:`（测试）、`chore:`（构建/工具）等——Skill 版本号就是据此推导的。

### Skill 版本（`skills/<name>/SKILL.md`）

每个 Skill 自带独立版本号，写在各自 `SKILL.md` frontmatter 的 `version` 字段里，用于发布到 SkillHub 等平台。

- **自动更新**：推送到 `main` 时由 `.github/workflows/release.yml` 的 `Bump skill versions` 步骤完成
  - 按 `github.event.before..github.sha` 范围找出**本次推送改动到的 Skill**，只 bump 这些
  - 以 `chore: 自动更新 skill 版本号` 单独提交后推回 `main`
  - 不用本地 git 钩子：版本号代表「已合入 main 的内容」，避免 WIP 提交让版本号反复跳
  - bump 前会先跑 `node scripts/validate-skills.mjs`，frontmatter 不合规则整个 workflow 失败、不会 bump
- **幂等**：若某 Skill 的版本相对基线已变过（例如本地手动 bump 过），脚本会跳过，不会重复 bump
- **bump 级别**由本次提交信息推导：`fix:` 等 → patch，`feat:` → minor，`BREAKING CHANGE` / `feat!:` → major（版本低于 `1.0.0` 时降级为 minor）
- **手动命令**：
  - `pnpm skill:bump` 按工作区改动 bump（加 `--dry-run` 只预览）
  - `pnpm skill:bump:all` 所有 Skill 各 bump 一次
  - `pnpm skill:check` 校验「改了 Skill 却没 bump 版本号」
  - `pnpm skill:validate [skill-name...]` 校验 frontmatter 是否满足发布要求
  - `node scripts/bump-skill-versions.mjs --help` 查看全部参数
- **可选本地钩子**：`pnpm hooks:install` 启用 `scripts/hooks/pre-commit`，适合想「提交即带版本号」的场景；依赖上面的幂等逻辑，与 CI 同时存在也不会重复 bump
- 新增 Skill 时在 frontmatter 补 `slug`、`displayName`、`version` 三个字段（`slug` 在 SkillHub 全网唯一），脚本首次运行会补上 `version: 0.1.0`

### frontmatter 字段

两套规范叠加在同一个 `SKILL.md` 上，校验脚本 `scripts/validate-skills.mjs` 按此逐项检查：

| 字段 | 来源 | 要求 |
|---|---|---|
| `name` | Agent Skills 标准 | 必填，≤64 字符、kebab-case、必须与父目录名一致 |
| `description` | Agent Skills 标准 | 必填，≤1024 字符，写清「做什么 + 何时用」 |
| `license` / `compatibility` / `metadata` / `allowed-tools` | Agent Skills 标准 | 可选 |
| `slug` | SkillHub | 必填，2-128 位 kebab-case |
| `displayName` | SkillHub | 必填 |
| `version` | SkillHub | 必填，合法 SemVer |
| `summary` / `tags` / `homepage` | SkillHub | 建议填写，缺失只提醒不阻断 |

标准明确「未知顶层字段会被忽略」，因此 SkillHub 专有字段与标准字段可以共存，不影响其他客户端加载。**`version` 必须写在顶层**——`bump-skill-versions.mjs` 只匹配顶层 `version:` 行，写进 `metadata` 会导致自动 bump 失效。

## SkillHub 发布

推送到 `main` 后，`.github/workflows/release.yml` 的 `publish` job 会把**白名单内、且本地版本高于线上**的 skill 发到 skillhub.cn。

- **白名单**：根目录 `skillhub.publish.json` 的 `skills` 数组。**不在白名单里的 skill 永远不发布**——新增 skill 默认不发，需手动加进去。
- **判定**：`scripts/publish-skills.mjs` 查 skillhub 搜索接口取线上版本，本地 `version` 不高于它就跳过。因此**重跑、补发、CI 重试都安全**，不会因「version 不高于线上版本」而失败。
- **归属校验**：配置里的 `owner` 用于比对线上 slug 的命名空间，撞到他人 slug 直接失败而不是等服务端返 409。
- **凭据**：仓库 secret `SKILLHUB_KEY`（skillhub.cn 个人中心的 `skh_` token）。缺失时 publish job 直接报错退出，**不会静默跳过**。
- **发布 ≠ 上架**：`skillhub publish` 提交后进入平台审核，审核通过才对外可见。

### 本地手动发布

```bash
node scripts/publish-skills.mjs --list      # 只看判定结果，不调用 CLI
node scripts/publish-skills.mjs --dry-run   # 判定 + 本地预检，不真发
node scripts/publish-skills.mjs             # 正式发布
node scripts/publish-skills.mjs --skill lark-wiki-sync   # 只处理指定 skill
```

CLI 装在 `~/.local/bin/skillhub`，安装：`curl -fsSL https://skillhub.cn/install/install.sh | bash -s -- --cli-only`。
登录：`skillhub login --key skh_xxx --host https://api.skillhub.cn`，用 `skillhub auth whoami` 验证。

## Git 提交信息

**所有 git 提交信息必须使用中文**，包括：
- 提交的标题（subject）
- 提交的详细描述（body）
- 关闭 issue 的信息（footer）

示例：
```
feat(qianji): 新增预算执行分析
- 解析预算表并计算执行率
- 报告中新增月度对比区块
```

## Agent 维护协议（2026-12-17 起，对齐 llm-wiki 的维护方式）

本仓库由 AI agent 自主维护：日常改动不必逐次请示，改完自己校验、提交、推送，做完如实汇报。

### 执行边界

- **可直接做**：新增 / 修改 Skill、改脚本与文档、跑校验、commit、push；push 后白名单内 skill 的 SkillHub 发布由 CI 自动完成，无需请示
- **先问用户**：删除 Skill、改已发布 Skill 的对外契约（配置字段语义变更、脚本参数破坏性调整）、force push、改写已推送历史，以及**把一个从未发布过的 skill 加进 `skillhub.publish.json`**（等于首次对外公开）
- 其余情况自行决定，把判断依据写进提交信息留痕；只在「重要且不确定」时 cue 用户

### 提交与署名

- 提交信息一律中文（见上一节）
- **署名区分**（区分机器生成 vs 人工）：
  - agent 代跑（含定时任务）→ bot 身份：
    ```
    git -c user.name="agent-skills-bot" \
        -c user.email="ivestszheng+agent-skills-bot@users.noreply.github.com" \
        commit -m "..."
    ```
  - 用户亲手操作 → 用户身份（`无声2017`），即仓库默认 git config
- 推送仍用本机 SSH key（`git@github.com:ivestszheng/agent-skills.git`），认证不变、只变 commit 作者
- **默认全自动 push**，不等用户确认。push 前必跑校验，避免 CI 挂：
  ```bash
  node scripts/validate-skills.mjs              # 全量
  node scripts/validate-skills.mjs <skill-name> # 只校验改动的 Skill
  ```
- push 后 CI（`.github/workflows/release.yml`）会自动 bump 本次改动到的 Skill 版本号并回推 `main`；本地已手动 bump 过的会被幂等跳过，不会重复 bump

### 版本号

改动某个 Skill 时，在该 Skill 的 `SKILL.md` frontmatter 里手动 bump `version`：`fix:` → patch，`feat:` → minor，`BREAKING CHANGE` / `feat!:` → major（版本低于 `1.0.0` 时降级为 minor）。拿不准用 `pnpm skill:bump -- --dry-run` 预览，`pnpm skill:check` 查「改了 Skill 却没 bump」。

### 定时任务

若本仓库挂了定时维护任务，执行结果按用户全局约定通过飞书 bot（chatId `oc_f5be824b9ef43618716c8612e3ba019b`）发送。
