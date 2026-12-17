#!/usr/bin/env node
/**
 * 把白名单内的 skill 发布到 SkillHub（skillhub.cn）。
 *
 * 判定规则：**本地版本高于线上已发布版本才发**，否则跳过。
 * 因此本脚本可重复执行 —— 重跑、补发、CI 重试都不会因「version 不高于线上版本」而失败。
 *
 * 用法：
 *   node scripts/publish-skills.mjs              发布所有「本地 > 线上」的白名单 skill
 *   node scripts/publish-skills.mjs --list       只打印判定结果，不联网调用 CLI
 *   node scripts/publish-skills.mjs --dry-run    判定 + skillhub publish --dry-run 预检
 *   node scripts/publish-skills.mjs --skill <n>  只处理指定 skill（可重复传）
 *
 * 依赖：
 *   - skillhub CLI。CI 由 release.yml 安装；本地安装：
 *       curl -fsSL https://skillhub.cn/install/install.sh | bash -s -- --cli-only
 *     装完在 ~/.local/bin/skillhub（非交互 shell 需自行补 PATH）
 *   - 凭据：环境变量 SKILLHUB_KEY，或已登录的 ~/.skillhub 凭据
 *       skillhub login --key skh_xxx --host https://api.skillhub.cn
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SKILLS_DIR = path.join(ROOT, "skills");
const CONFIG_FILE = path.join(ROOT, "skillhub.publish.json");
const DEFAULT_HOST = "https://api.skillhub.cn";

// ---------------------------------------------------------------- 参数

function printHelp() {
  console.log(`发布白名单内的 skill 到 SkillHub

  --list              只打印判定结果（本地版本 vs 线上版本），不发布
  --dry-run           判定 + skillhub publish --dry-run 本地预检，不真发
  --skill <name>      只处理指定 skill，可重复传
  --host <url>        覆盖 API host（默认读配置，再默认 ${DEFAULT_HOST}）
  -h, --help          显示帮助

判定：本地 skills/<name>/SKILL.md 的 version 高于线上已发布版本才发。
线上版本查不到（首次发布）时按「需要发布」处理。`);
}

function parseArgs(argv) {
  const opts = { list: false, dryRun: false, skills: [], host: "" };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--list") opts.list = true;
    else if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--skill") opts.skills.push(argv[(i += 1)] ?? "");
    else if (arg === "--host") opts.host = argv[(i += 1)] ?? "";
    else if (arg === "-h" || arg === "--help") {
      printHelp();
      process.exit(0);
    } else {
      console.error(`未知参数：${arg}`);
      printHelp();
      process.exit(2);
    }
  }
  return opts;
}

// ---------------------------------------------------------------- 工具

function log(...parts) {
  console.log("[skillhub]", ...parts);
}

function warn(...parts) {
  console.error("[skillhub] warn:", ...parts);
}

function git(args) {
  try {
    return execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }).replace(/\s+$/, "");
  } catch {
    return "";
  }
}

/** 极简 SemVer 比较：a > b 返回 1，a < b 返回 -1，相等返回 0 */
function compareSemVer(a, b) {
  const pa = String(a).split(".").map((n) => parseInt(n, 10) || 0);
  const pb = String(b).split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i += 1) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x > y) return 1;
    if (x < y) return -1;
  }
  return 0;
}

function readLocalVersion(skill) {
  const file = path.join(SKILLS_DIR, skill, "SKILL.md");
  if (!existsSync(file)) return null;
  const content = readFileSync(file, "utf8");
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content);
  if (!fm) return null;
  const line = /^version:[ \t]*(\S+)[ \t]*(?:#.*)?$/m.exec(fm[1]);
  return line ? line[1] : null;
}

/** 从 git log 取该 skill 最近的提交标题，拼成 changelog */
function changelogFor(skill, limit = 5) {
  const out = git(["log", `--max-count=${limit}`, "--pretty=format:%s", "--", `skills/${skill}`]);
  if (!out) return "";
  const subjects = out.split("\n").filter(Boolean);
  const text = subjects.join("；");
  return text.length > 500 ? `${text.slice(0, 497)}...` : text;
}

// ---------------------------------------------------------------- skillhub CLI

function resolveCli() {
  if (process.env.SKILLHUB_BIN) return process.env.SKILLHUB_BIN;
  const candidates = [
    path.join(process.env.HOME || "", ".local", "bin", "skillhub"),
    "/usr/local/bin/skillhub",
    "/opt/homebrew/bin/skillhub",
  ];
  for (const c of candidates) {
    if (c && existsSync(c)) return c;
  }
  // 退化到 PATH 查找
  try {
    execFileSync("skillhub", ["--version"], { stdio: "ignore" });
    return "skillhub";
  } catch {
    return null;
  }
}

function runCli(bin, args) {
  return execFileSync(bin, args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

// ---------------------------------------------------------------- 线上版本

async function fetchOnlineVersion(host, slug) {
  const url = `${host.replace(/\/$/, "")}/api/v1/search?q=${encodeURIComponent(slug)}`;
  const resp = await fetch(url, { headers: { accept: "application/json" } });
  if (!resp.ok) throw new Error(`搜索接口返回 ${resp.status}`);
  const body = await resp.json();
  const hit = (body.results || []).find((item) => item.slug === slug);
  return hit || null;
}

// ---------------------------------------------------------------- 主流程

const opts = parseArgs(process.argv.slice(2));

if (!existsSync(CONFIG_FILE)) {
  console.error(`缺少配置文件 ${CONFIG_FILE}`);
  process.exit(1);
}

const config = JSON.parse(readFileSync(CONFIG_FILE, "utf8"));
const host = opts.host || config.host || DEFAULT_HOST;
const owner = String(config.owner || "").trim();
const whitelist = Array.isArray(config.skills) ? config.skills.map((s) => String(s).trim()).filter(Boolean) : [];

if (whitelist.length === 0) {
  log("白名单为空，没有可发布的 skill。");
  process.exit(0);
}

// 白名单里写了但目录不存在 —— 明确报错，避免静默漏发
for (const name of whitelist) {
  if (!existsSync(path.join(SKILLS_DIR, name))) {
    console.error(`白名单里的「${name}」在 skills/ 下不存在`);
    process.exit(1);
  }
}

const targets = opts.skills.length > 0 ? [...new Set(opts.skills)] : whitelist;
for (const name of targets) {
  if (!whitelist.includes(name)) {
    console.error(`「${name}」不在白名单里，拒绝发布（白名单：${whitelist.join(", ")}）`);
    process.exit(1);
  }
}

const cli = opts.list ? null : resolveCli();
if (!opts.list && !cli) {
  console.error(
    "未找到 skillhub CLI。\n" +
      "  安装：curl -fsSL https://skillhub.cn/install/install.sh | bash -s -- --cli-only\n" +
      "  或设置 SKILLHUB_BIN 指向可执行文件。\n" +
      "  只想看判定结果可加 --list（不依赖 CLI）。",
  );
  process.exit(1);
}

const rows = [];
let published = 0;
let failed = 0;

for (const skill of targets) {
  const local = readLocalVersion(skill);
  if (!local) {
    rows.push([skill, "FAIL", "SKILL.md 缺少 version 字段"]);
    failed += 1;
    continue;
  }

  // ---- 线上版本 ----
  let online = null;
  let onlineErr = "";
  try {
    const hit = await fetchOnlineVersion(host, skill);
    if (hit) {
      online = String(hit.version || "");
      const handle = hit.namespace && hit.namespace.handle;
      if (owner && handle && handle !== owner) {
        rows.push([skill, "FAIL", `slug 属于 @${handle}，不是 @${owner}，不能覆盖`]);
        failed += 1;
        continue;
      }
    }
  } catch (err) {
    onlineErr = err.message;
  }

  if (online && compareSemVer(local, online) <= 0) {
    rows.push([skill, "SKIP", `线上已是 ${online}，本地 ${local} 不高于它`]);
    continue;
  }

  const reason = online ? `${online} -> ${local}` : `首次发布 ${local}`;
  if (opts.list) {
    rows.push([skill, onlineErr ? "WARN" : "PENDING", onlineErr ? `线上版本查询失败：${onlineErr}（本地 ${local}）` : reason]);
    continue;
  }

  if (onlineErr) warn(`${skill}: 线上版本查询失败（${onlineErr}），仍尝试发布，由服务端裁决`);

  // ---- 预检 ----
  try {
    const out = runCli(cli, ["publish", `skills/${skill}`, "--dry-run", "--host", host]);
    if (opts.dryRun) {
      rows.push([skill, "DRY-RUN", `${reason}｜${out.trim().split("\n").pop()}`]);
      continue;
    }
  } catch (err) {
    const msg = `${err.stdout || ""}${err.stderr || ""}`.trim().split("\n").pop() || err.message;
    rows.push([skill, "FAIL", `预检未通过：${msg}`]);
    failed += 1;
    continue;
  }

  // ---- 正式发布 ----
  const changelog = changelogFor(skill);
  const args = ["publish", `skills/${skill}`, "--host", host];
  if (changelog) args.push("--changelog", changelog);
  try {
    const out = runCli(cli, args);
    const tail = out.trim().split("\n").filter(Boolean).slice(-2).join(" / ");
    rows.push([skill, "PUBLISHED", `${reason}｜${tail}`]);
    published += 1;
  } catch (err) {
    const msg = `${err.stdout || ""}${err.stderr || ""}`.trim().split("\n").pop() || err.message;
    rows.push([skill, "FAIL", `发布失败：${msg}`]);
    failed += 1;
  }
}

const width = rows.reduce((max, row) => Math.max(max, row[0].length), 0);
for (const [skill, status, detail] of rows) {
  log(`${skill.padEnd(width)}  ${status.padEnd(9)}  ${detail}`);
}

if (opts.list) {
  log("--list 模式：未调用 skillhub CLI。");
} else if (opts.dryRun) {
  const pending = rows.filter((row) => row[1] === "DRY-RUN").length;
  log(`dry-run 完成：${pending} 个待发布，${failed} 个失败。`);
} else {
  log(`完成：发布 ${published} 个，失败 ${failed} 个。`);
}

process.exit(failed > 0 ? 1 : 0);