#!/usr/bin/env node

/**
 * Single-source-of-truth release notes tooling for Hermes Agent CN Desktop.
 *
 * Curated notes live in `docs/release/notes/<tag>.md` and travel with version
 * bump PRs so GitHub Releases, CNB public Releases, and the in-app Tauri
 * updater dialog all consume the same human-readable changelog (never a
 * hardcoded one-line CI placeholder).
 *
 * Subcommands:
 *   validate      --tag <tag> --channel <channel> [--notes-file <path>]
 *   validate-body --tag <tag> --channel <channel> --body-file <path>
 *   render        --tag <tag> --channel <channel> --out <path> [--notes-file <path>]
 *                 [--record <release-record.json>] [--windows-signing <mode>]
 *                 [--runtime-tag <tag>] [--desktop-sha <sha>] [--from <prev-tag>]
 *   generate      --tag <tag> [--from <prev-tag>] [--runtime-tag <tag>]
 *                 [--out <path>] [--overwrite] [--stdout]
 *   summary       --tag <tag> --body-file <path> [--max-length <n>]
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_NOTES_DIR = path.join(ROOT, "docs", "release", "notes");
const FIXED_REPOSITORY = "Eynzof/Hermes-CN-Desktop";
const SAFE_TAG_RE = /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const STABLE_TAG_RE = /^v\d+\.\d+\.\d+$/;
const CHANNELS = new Set(["stable", "canary", "beta", "prototype"]);

const PLACEHOLDER_PATTERNS = [
  { re: /固定\s*Desktop\/Core\/Runtime\s*输入构建/, label: "旧流水线占位文案" },
  { re: /^Mirrored signed release\b/im, label: "CNB 默认占位文案" },
  { re: /\b(?:TODO|TBD|FIXME)\b/i, label: "未完成占位符 (TODO/TBD/FIXME)" },
  { re: /待补充|待完善|一句话概述本版本最值得关注的变化|模块或能力名称|要点标题/, label: "模板未填写占位文案" },
  { re: /\bvX\.Y\.Z\b|YYYY-MM-DD/, label: "模板版本号/日期占位符" },
];

const INTERNAL_COMMIT_RE = /^(?:ci|test|build|chore(?:\((?:deps|test|ci|release|lint)\))?|style)\b/i;

export function defaultNotesPath(tag, repoRoot = ROOT) {
  assert(SAFE_TAG_RE.test(tag), `无效的版本 tag: ${tag}`);
  return path.join(repoRoot, "docs", "release", "notes", `${tag}.md`);
}

export function isPlaceholderReleaseNotes(body) {
  if (typeof body !== "string" || body.trim().length === 0) return "发布说明为空";
  const text = stripProvenanceDetails(body).trim();
  if (text.length === 0) return "发布说明正文为空";
  for (const { re, label } of PLACEHOLDER_PATTERNS) {
    if (re.test(text)) return `包含禁止的占位文案：${label}`;
  }
  return null;
}

export function stripProvenanceDetails(markdown) {
  if (typeof markdown !== "string") return "";
  return markdown.replace(
    /\n*(?:---\n+)?<details>\s*<summary>\s*构建溯源与校验信息\s*<\/summary>[\s\S]*?<\/details>\s*/g,
    "\n",
  );
}

export function validateReleaseNotesBody(body, { tag, channel = "stable" } = {}) {
  assert(SAFE_TAG_RE.test(tag), `无效的版本 tag: ${tag}`);
  assert(CHANNELS.has(channel), `无效的更新渠道: ${channel}`);

  const placeholderReason = isPlaceholderReleaseNotes(body);
  assert(!placeholderReason, `发布说明校验失败（${tag}）：${placeholderReason}`);

  const mainText = stripProvenanceDetails(body).trim();
  const nonWsLen = mainText.replace(/\s+/g, "").length;
  const semver = tag.replace(/^v/, "");

  if (channel === "stable") {
    assert(
      nonWsLen >= 120,
      `正式版 ${tag} 发布说明过于简短（有效字符 ${nonWsLen} < 120），请补齐面向用户的更新内容`,
    );
    assert(
      mainText.includes(semver),
      `正式版 ${tag} 发布说明未包含版本号 ${semver}`,
    );
    const bulletCount = (mainText.match(/^[ \t]*[-*]\s+\S/gm) || []).length;
    assert(
      bulletCount >= 2,
      `正式版 ${tag} 发布说明至少需要 2 条要点列表（当前 ${bulletCount} 条）`,
    );
    const hasContentHeading = /^#{2,3}\s+.*(?:亮点|更新|新增|功能|修复|优化|变化|改进|Changelog|Highlights|Fixes)/m.test(
      mainText,
    );
    assert(
      hasContentHeading,
      `正式版 ${tag} 发布说明缺少核心章节标题（如「## 核心亮点」「## 修复与优化」）`,
    );
  } else {
    assert(
      nonWsLen >= 30,
      `预发布版 ${tag} 发布说明过于简短（有效字符 ${nonWsLen} < 30）`,
    );
  }
  return { ok: true, length: nonWsLen };
}

export function buildProvenanceSection({
  tag,
  desktopSha = "",
  coreSha = "",
  bundledRuntimeTag = "",
  windowsSigning = "",
  channel = "",
} = {}) {
  const lines = [
    "",
    "<details>",
    "<summary>构建溯源与校验信息</summary>",
    "",
  ];
  if (tag) lines.push(`- 发布标签：\`${tag}\`${channel ? `（渠道：\`${channel}\`）` : ""}`);
  if (desktopSha) lines.push(`- Desktop 源码提交：\`${desktopSha}\``);
  if (bundledRuntimeTag) {
    lines.push(
      `- 内置 Core 运行时：\`${bundledRuntimeTag}\`${coreSha ? `（Core 提交：\`${coreSha}\`）` : ""}`,
    );
  }
  if (windowsSigning) {
    lines.push(`- Windows 系统签名模式：\`${windowsSigning}\`；所有应用内更新包均采用 Tauri 正式签名校验`);
  }
  lines.push("- 完整文件 SHA-256 校验清单见本页附件 `checksums.txt`");
  lines.push("");
  lines.push("</details>");
  return `${lines.join("\n")}\n`;
}

export function extractUpdaterNotes(markdown, { tag = "", maxLength = 1600, repository = FIXED_REPOSITORY } = {}) {
  const cleaned = stripProvenanceDetails(markdown || "").replace(/\r\n/g, "\n").trim();
  if (!cleaned) return "";

  const skipHeadings = /^##\s+(?:安装包与平台说明|平台说明|升级指南|许可与社区支持|下载与校验|Downloads|Upgrade|License)/i;
  const out = [];
  let skippingSection = false;
  let inTable = false;

  for (const line of cleaned.split("\n")) {
    if (/^#\s+/.test(line)) {
      // Drop top-level H1 title (updater dialog already shows version header).
      continue;
    }
    if (/^##\s+/.test(line)) {
      skippingSection = skipHeadings.test(line.trim());
      inTable = false;
      if (skippingSection) continue;
    }
    if (skippingSection) continue;
    if (/^---+$/.test(line.trim())) continue;
    if (/^\|.*\|$/.test(line.trim())) {
      inTable = true;
      continue;
    }
    if (inTable && line.trim() === "") {
      inTable = false;
      continue;
    }
    // Skip pure metadata lines inside leading blockquote (platform/date/download links).
    if (/^>\s*\*\*(?:发布日期|本版本支持平台|支持平台|桌面官网|官网与国内)/.test(line.trim())) {
      continue;
    }
    out.push(line);
  }

  let summary = out
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (!summary) summary = cleaned;

  const fullUrl = tag ? `https://github.com/${repository}/releases/tag/${encodeURIComponent(tag)}` : "";
  const footer = fullUrl ? `\n\n完整更新日志：${fullUrl}` : "";

  if (summary.length <= maxLength) {
    return summary;
  }

  const budget = Math.max(40, maxLength - footer.length - 2);
  const sliced = summary.slice(0, budget);
  const lastNewline = sliced.lastIndexOf("\n");
  const trimmed = (lastNewline > budget * 0.5 ? sliced.slice(0, lastNewline) : sliced)
    .replace(/(?:\n+#{1,6}\s+[^\n]*)+$/g, "")
    .trimEnd();
  return `${trimmed}\n…${footer}`;
}

export function classifyCommits(commits) {
  const groups = {
    features: [],
    improvements: [],
    fixes: [],
    internal: [],
  };
  for (const item of commits) {
    const subject = String(item.subject || "").trim();
    if (!subject) continue;
    if (INTERNAL_COMMIT_RE.test(subject)) {
      groups.internal.push(item);
    } else if (/^feat(?:\([^)]*\))?!?:/i.test(subject)) {
      groups.features.push(item);
    } else if (/^(?:perf|polish|refactor|ui|ux|docs)(?:\([^)]*\))?!?:/i.test(subject)) {
      groups.improvements.push(item);
    } else if (/^fix(?:\([^)]*\))?!?:/i.test(subject)) {
      groups.fixes.push(item);
    } else {
      groups.improvements.push(item);
    }
  }
  return groups;
}

export function findPreviousTag(tag, { cwd = ROOT } = {}) {
  try {
    const raw = execFileSync(
      "git",
      ["tag", "--list", "v*", "--sort=-version:refname"],
      { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    );
    const tags = raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((t) => STABLE_TAG_RE.test(t) && t !== tag);
    return tags[0] || "";
  } catch {
    return "";
  }
}

export function readGitCommits(fromRef, toRef = "HEAD", { cwd = ROOT } = {}) {
  const range = fromRef ? `${fromRef}..${toRef}` : toRef;
  try {
    const raw = execFileSync(
      "git",
      ["log", "--no-merges", "--format=%h%x09%s", range],
      { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    );
    return raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [sha, ...rest] = line.split("\t");
        return { sha, subject: rest.join("\t") };
      });
  } catch {
    return [];
  }
}

export function detectBundledRuntimeTag(repoRoot = ROOT) {
  try {
    const wf = readFileSync(path.join(repoRoot, ".github", "workflows", "release-desktop.yml"), "utf8");
    const match = wf.match(/bundled_runtime_tag:[\s\S]*?default:\s*"([^"]+)"/);
    return match ? match[1] : "";
  } catch {
    return "";
  }
}

export function generateDraftMarkdown({
  tag,
  fromTag = "",
  runtimeTag = "",
  date = new Date().toISOString().slice(0, 10),
  commits = [],
  channel = "stable",
} = {}) {
  assert(SAFE_TAG_RE.test(tag), `无效的版本 tag: ${tag}`);
  const semver = tag.replace(/^v/, "");
  const groups = classifyCommits(commits);
  const formatLine = (c) => `- ${c.subject} (\`${c.sha}\`)`;

  const lines = [
    `# Hermes Agent 中文社区桌面版 ${tag}${channel !== "stable" ? `（${channel} 预发布）` : ""}`,
    "",
  ];
  if (runtimeTag) {
    lines.push(`> **内置社区内核**：\`${runtimeTag}\`${fromTag ? `（相对上一正式版 \`${fromTag}\` 共 ${commits.length} 次提交）` : ""}`);
  } else if (fromTag) {
    lines.push(`> **变更区间**：\`${fromTag}..${tag}\`（共 ${commits.length} 次提交）`);
  }
  lines.push(`> **发布日期**：${date}`);
  lines.push(`> **支持平台**：Windows x64（Windows 10 / 11）、macOS 14+（Apple Silicon M 系列 / Intel x64）`);
  lines.push(
    `> **官网与国内高速下载**：[https://desktop.hermesagent.org.cn](https://desktop.hermesagent.org.cn) · [CNB 国内发布镜像](https://cnb.cool/hermesagent-cn/Hermes-CN-Desktop/-/releases/tag/${tag})`,
  );
  lines.push("");

  if (channel === "stable") {
    lines.push("<!-- 请将下方自动提取的提交摘要润色为面向用户的中文更新说明，并删除本注释后再正式发布 -->");
    lines.push("");
  }

  lines.push("## 核心亮点");
  lines.push("");
  if (groups.features.length > 0) {
    for (const c of groups.features) lines.push(formatLine(c));
  } else {
    lines.push("- 常规稳定性改进与底层同步。");
  }
  lines.push("");

  lines.push("## 修复与优化");
  lines.push("");
  const secondary = [...groups.improvements, ...groups.fixes];
  if (secondary.length > 0) {
    for (const c of secondary) lines.push(formatLine(c));
  } else if (groups.internal.length > 0) {
    for (const c of groups.internal.slice(0, 10)) lines.push(formatLine(c));
  } else {
    lines.push("- 底层构建与依赖同步维护。");
  }
  lines.push("");

  lines.push("---");
  lines.push("");
  lines.push("## 安装包与平台说明");
  lines.push("");
  lines.push(`本版本安装包均已内置${runtimeTag ? ` \`${runtimeTag}\`` : "对应"}社区内核，开箱即用：`);
  lines.push("");
  lines.push("| 平台 | 架构 / 系统要求 | 安装版 | 免安装版（Portable） | 签名说明 |");
  lines.push("| --- | --- | --- | --- | --- |");
  lines.push(
    `| **Windows** | x64 · Windows 10 / 11 | \`Hermes_Agent_CN_Desktop_${semver}_x64-setup.exe\` | \`Hermes.Agent.CN.Desktop_${semver}_x64-windows-portable.zip\` | 暂未购买商业 Authenticode 证书，如遇 SmartScreen 提示请选择「更多信息 → 仍要运行」；应用内更新采用项目 Ed25519 正式签名校验 |`,
  );
  lines.push(
    `| **macOS（Apple Silicon）** | arm64（M 系列）· macOS 14+ | \`Hermes_Agent_CN_Desktop_${semver}_aarch64.dmg\` | \`Hermes.Agent.CN.Desktop_${semver}_aarch64-macos-portable.zip\` | 已通过 Apple Developer ID 签名与官方公证 |`,
  );
  lines.push(
    `| **macOS（Intel）** | x64 · macOS 14+ | \`Hermes_Agent_CN_Desktop_${semver}_x64.dmg\` | \`Hermes.Agent.CN.Desktop_${semver}_x64-macos-portable.zip\` | 已通过 Apple Developer ID 签名与官方公证 |`,
  );
  lines.push("");
  lines.push("---");
  lines.push("");
  lines.push("## 升级指南");
  lines.push("");
  lines.push(
    "1. **应用内升级（推荐）**：打开「**设置 / 高级 → 软件更新**」，检查更新并下载安装；升级前会自动优雅关停后台网关，所有会话、配置、档案、记忆与技能完整保留。",
  );
  lines.push(
    "2. **安装包覆盖升级**：先从系统托盘完全退出正在运行的 Hermes Agent CN Desktop，直接运行新版安装器或拖入「应用程序」覆盖即可，无需卸载、无需删除数据目录；免安装版（Portable）覆盖程序文件时请保留同级 `data` 目录。",
  );
  lines.push("");
  lines.push("---");
  lines.push("");
  lines.push("## 许可与社区支持");
  lines.push("");
  lines.push(
    "- **开源与许可**：本项目源码公开，个人及非商业使用遵循 [PolyForm Noncommercial License 1.0.0](./LICENSE) 免费；企业及商业使用授权请访问 [企业服务页](https://hermesagent.org.cn/enterprise) 或联系 `lijiale@wanderminds.cn`。",
  );
  lines.push(
    "- **中文社区与交流**：[官网主站](https://hermesagent.org.cn) · [中文文档](https://hermesagent.org.cn/docs) · [加入社区社群](https://hermesagent.org.cn/groups)",
  );
  lines.push("");

  return lines.join("\n");
}

export function renderReleaseNotes({
  tag,
  channel = "stable",
  notesFile = "",
  repoRoot = ROOT,
  record = null,
  windowsSigning = "",
  runtimeTag = "",
  desktopSha = "",
  coreSha = "",
  fromTag = "",
} = {}) {
  assert(SAFE_TAG_RE.test(tag), `无效的版本 tag: ${tag}`);
  assert(CHANNELS.has(channel), `无效的更新渠道: ${channel}`);

  const resolvedFile = notesFile ? path.resolve(notesFile) : defaultNotesPath(tag, repoRoot);
  let body;
  let source;

  if (existsSync(resolvedFile)) {
    body = readFileSync(resolvedFile, "utf8").trim();
    validateReleaseNotesBody(body, { tag, channel });
    source = resolvedFile;
  } else if (channel === "stable") {
    throw new Error(
      `正式版 ${tag} 缺少发布说明文件：${path.relative(repoRoot, resolvedFile)}。请先运行 \`pnpm release:notes:draft -- --tag ${tag}\` 生成草稿并润色提交后再发版。`,
    );
  } else {
    const prev = fromTag || findPreviousTag(tag, { cwd: repoRoot });
    const commits = readGitCommits(prev, "HEAD", { cwd: repoRoot });
    body = generateDraftMarkdown({
      tag,
      fromTag: prev,
      runtimeTag: runtimeTag || record?.bundledRuntimeTag || detectBundledRuntimeTag(repoRoot),
      commits,
      channel,
    }).trim();
    source = "auto-generated";
  }

  const provenance = buildProvenanceSection({
    tag,
    channel,
    desktopSha: desktopSha || record?.desktopSha || "",
    coreSha: coreSha || record?.coreSha || "",
    bundledRuntimeTag: runtimeTag || record?.bundledRuntimeTag || "",
    windowsSigning: windowsSigning || record?.releasePolicy?.windowsSigning || "",
  });

  const base = stripProvenanceDetails(body).trimEnd();
  return {
    markdown: `${base}\n${provenance}`,
    source,
  };
}

function parseCliArgs(argv) {
  const [command = "", ...rest] = argv;
  const opts = {};
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === "--") continue;
    if (arg === "--overwrite" || arg === "--stdout") {
      opts[arg.slice(2)] = true;
    } else if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      if (eq > 0) {
        opts[arg.slice(2, eq)] = arg.slice(eq + 1);
      } else {
        opts[arg.slice(2)] = rest[++i] || "";
      }
    } else if (!opts.tag) {
      opts.tag = arg;
    }
  }
  return { command, opts };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { command, opts } = parseCliArgs(process.argv.slice(2));
    if (command === "validate") {
      const tag = opts.tag || process.env.RELEASE_TAG || process.env.INPUT_TAG || "";
      const channel = opts.channel || process.env.INPUT_CHANNEL || "stable";
      const file = opts["notes-file"] ? path.resolve(opts["notes-file"]) : defaultNotesPath(tag);
      if (channel === "stable" && !existsSync(file)) {
        throw new Error(
          `正式版 ${tag} 缺少发布说明文件：${path.relative(ROOT, file)}。请先运行 \`pnpm release:notes:draft -- --tag ${tag}\` 生成草稿并润色入库。`,
        );
      }
      if (existsSync(file)) {
        const res = validateReleaseNotesBody(readFileSync(file, "utf8"), { tag, channel });
        process.stdout.write(`release-notes ok: ${path.relative(ROOT, file)} (${res.length} chars)\n`);
      } else {
        process.stdout.write(`release-notes optional for ${channel} (${tag}); will auto-generate from git log\n`);
      }
    } else if (command === "validate-body") {
      const tag = opts.tag || process.env.RELEASE_TAG || process.env.INPUT_TAG || "";
      const channel = opts.channel || process.env.INPUT_CHANNEL || "stable";
      const bodyFile = opts["body-file"];
      assert(bodyFile, "--body-file is required");
      const body = readFileSync(path.resolve(bodyFile), "utf8");
      const res = validateReleaseNotesBody(body, { tag, channel });
      process.stdout.write(`release-notes body ok: ${tag} (${res.length} chars)\n`);
    } else if (command === "render") {
      const tag = opts.tag || process.env.RELEASE_TAG || process.env.INPUT_TAG || "";
      const channel = opts.channel || process.env.INPUT_CHANNEL || "stable";
      const record = opts.record && existsSync(opts.record)
        ? JSON.parse(readFileSync(path.resolve(opts.record), "utf8"))
        : null;
      const { markdown, source } = renderReleaseNotes({
        tag,
        channel,
        notesFile: opts["notes-file"] || "",
        record,
        windowsSigning: opts["windows-signing"] || process.env.WINDOWS_SIGNING || "",
        runtimeTag: opts["runtime-tag"] || process.env.INPUT_RUNTIME_TAG || "",
        desktopSha: opts["desktop-sha"] || process.env.RELEASE_SHA || "",
        fromTag: opts.from || "",
      });
      if (opts.out) {
        mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
        writeFileSync(path.resolve(opts.out), markdown, "utf8");
        process.stdout.write(`rendered release notes -> ${opts.out} (source: ${source})\n`);
      } else {
        process.stdout.write(markdown);
      }
    } else if (command === "generate") {
      const pkgVersion = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")).version;
      const tag = opts.tag || `v${pkgVersion}`;
      const fromTag = opts.from || findPreviousTag(tag);
      const runtimeTag = opts["runtime-tag"] || detectBundledRuntimeTag(ROOT);
      const channel = opts.channel || (STABLE_TAG_RE.test(tag) ? "stable" : "canary");
      const commits = readGitCommits(fromTag, "HEAD");
      const markdown = generateDraftMarkdown({ tag, fromTag, runtimeTag, commits, channel });
      if (opts.stdout) {
        process.stdout.write(markdown);
      } else {
        const outPath = opts.out ? path.resolve(opts.out) : defaultNotesPath(tag);
        if (existsSync(outPath) && !opts.overwrite) {
          throw new Error(`文件已存在：${path.relative(ROOT, outPath)}（如需覆盖请传 --overwrite）`);
        }
        mkdirSync(path.dirname(outPath), { recursive: true });
        writeFileSync(outPath, markdown, "utf8");
        process.stdout.write(
          `generated draft -> ${path.relative(ROOT, outPath)} (${commits.length} commits since ${fromTag || "root"})\n`,
        );
      }
    } else if (command === "summary") {
      const tag = opts.tag || "";
      const bodyFile = opts["body-file"];
      assert(bodyFile, "--body-file is required");
      const maxLength = opts["max-length"] ? Number(opts["max-length"]) : 1600;
      const body = readFileSync(path.resolve(bodyFile), "utf8");
      process.stdout.write(`${extractUpdaterNotes(body, { tag, maxLength })}\n`);
    } else {
      throw new Error(`未知子命令: ${command}（支持 validate / validate-body / render / generate / summary）`);
    }
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
