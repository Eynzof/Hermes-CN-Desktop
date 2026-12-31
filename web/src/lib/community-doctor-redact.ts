import { redactCredentials, redactUserPaths } from "@/lib/debug-redact";
import type { CommunityDoctorModel, DoctorCheckStatus } from "./community-doctor";

const REDACTED = "[已脱敏]";
const TEXT_MASK = "***";

// Windows drive-letter paths (handles C:\Users\..., C:\\Users\\..., c:\users\..., C:/Users/..., and spaced usernames)
// Must run BEFORE Unix `/Users/` replacement so `C:/Users/Name/...` never degrades into `C:~/...`.
const WIN_USER_HOME_RE =
  /(^|[^A-Za-z0-9_])[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s"'`<>|;,)\]}]+(?: [^\\/\s"'`<>|;,)\]}]+(?=[\\/]))?/gi;
const UNIX_USER_HOME_RE =
  /(^|[^A-Za-z0-9_.-])\/(?:Users|home)\/[^\\/\s"'`<>|;,)\]}]+(?: [^\\/\s"'`<>|;,)\]}]+(?=\/))?/g;

const PEM_PRIVATE_KEY_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
const PEM_BEGIN_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/;
const PEM_END_RE = /-----END [A-Z0-9 ]*PRIVATE KEY-----/;

// Pre-scrubbers for patterns that `debug-redact.ts` does not match or splits before quotes:
// 1. Quoted Bearer / Basic tokens (e.g. `Authorization: Bearer "dG9rZW4="`, `Bearer "tok=="`)
const QUOTED_AUTH_TOKEN_RE = /\b((?:Bearer|Basic)[ \t]+)(["'])([^"'\r\n]+)\2/gi;
// 2. Unquoted `Authorization: Basic <base64>` even when decoded payload has no colon
const AUTH_BASIC_HEADER_RE = /\b(Authorization[ \t]*[:=][ \t]*Basic[ \t]+)[^\s"',;}\]]+/gi;
// 3. Shorter provider / VCS prefixes below debug-redact's LONG_TOKEN_RE length threshold
const SHORT_PROVIDER_SECRET_RE =
  /\b(?:sk-ant-[A-Za-z0-9_-]{8,}|sk-proj-[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,}|AIza[0-9A-Za-z_-]{20,}|xox[abprsu]-[A-Za-z0-9-]{10,}|(?:AKIA|ASIA)[0-9A-Z]{16})/g;
// 4. Extra key names (`passwd`, `credential`, unescaped) and JSON-escaped secret strings (`\"api_key\": \"...\"`)
const EXTRA_SENSITIVE_KV_RE =
  /(^|[^A-Za-z0-9_.\\-])(["']?)([A-Za-z0-9_.-]*(?:passwd|credential)[A-Za-z0-9_.-]*)\2([ \t]*[:=][ \t]*)(?:(["'])([^"'\r\n]*)\5|([^\s,"'`;\r\n}\]]+))/gi;
const ESCAPED_JSON_SECRET_RE =
  /(\\"[A-Za-z0-9_.-]*(?:api[_-]?key|secret|token|password|passwd|private[_-]?key|access[_-]?key|authorization|ticket|cookie|credential)[A-Za-z0-9_.-]*\\"[ \t]*:[ \t]*\\")((?:\\\\.|[^"\\\r\n])*)(\\")/gi;

const SAFE_TOKEN_COUNTER_KEY_RE =
  /^(?:tokenizer|token[_-]?(?:count|usage|limit)|(?:input|output|max|total|completion|prompt)[_-]?tokens)$/i;

const SENSITIVE_YAML_KEY_LINE_RE =
  /^(\s*(?:-\s*)?["']?([A-Za-z0-9_.-]*(?:api[_-]?key|secret|token|password|passwd|private[_-]?key|access[_-]?key|auth_token|client_secret|refresh_token|authorization|basic[_-]?auth|ticket|cookie|credential)[A-Za-z0-9_.-]*)["']?\s*:\s*)(.*)$/i;

const YAML_BLOCK_SCALAR_RE = /^[|>][+-]?\d*(?:\s+#.*)?$/;
const YAML_MAPPING_LINE_RE = /^[A-Za-z0-9_.-]+\s*:/;

/**
 * Masks macOS (`/Users/<name>`), Linux (`/home/<name>`), and Windows
 * (`C:\Users\<name>`, `C:\\Users\\<name>`, `c:\users\<name>`, `C:/Users/<name>`)
 * home directories—including spaced usernames—into `~`, then runs the shared
 * `redactUserPaths` helper as defense-in-depth.
 */
export function redactLocalPath(input: string): string {
  if (!input) return input;
  const normalized = input
    .replace(WIN_USER_HOME_RE, "$1~")
    .replace(UNIX_USER_HOME_RE, "$1~");
  return redactUserPaths(normalized);
}

/**
 * Strips API keys, bearer/basic auth tokens (including base64 `=`/`==` tails
 * and quoted tokens), JWTs, all-scheme URL credentials (`http`, `https`,
 * `socks5`, `socks5h`, etc.), JSON/YAML/env/query secret assignments, bot
 * webhooks, WS tickets, PEM private keys, and personal OS home paths.
 */
export function redactDiagnosticText(input: string): string {
  if (!input) return "";
  let out = redactLocalPath(input);

  out = out.replace(PEM_PRIVATE_KEY_RE, TEXT_MASK);
  out = out.replace(QUOTED_AUTH_TOKEN_RE, `$1$2${TEXT_MASK}$2`);
  out = out.replace(SHORT_PROVIDER_SECRET_RE, TEXT_MASK);
  out = out.replace(
    EXTRA_SENSITIVE_KV_RE,
    (
      match,
      lead: string,
      keyQuote: string,
      key: string,
      sep: string,
      valQuote: string | undefined,
      quotedVal: string | undefined,
      bareVal: string | undefined,
    ) => {
      const val = valQuote ? quotedVal ?? "" : bareVal ?? "";
      if (
        !val ||
        val === REDACTED ||
        val === TEXT_MASK ||
        val === "true" ||
        val === "false" ||
        val === "null" ||
        val.startsWith("${") ||
        val.startsWith("$")
      ) {
        return match;
      }
      return valQuote
        ? `${lead}${keyQuote}${key}${keyQuote}${sep}${valQuote}${TEXT_MASK}${valQuote}`
        : `${lead}${keyQuote}${key}${keyQuote}${sep}${TEXT_MASK}`;
    },
  );
  out = out.replace(ESCAPED_JSON_SECRET_RE, `$1${TEXT_MASK}$3`);

  // Authoritative defense-in-depth via shared repository redactor (covers all URL userinfo
  // schemes including socks5/socks5h, Bearer without trailing \b, Basic auth, JSON quoted keys,
  // WS tickets, Feishu/DingTalk/WeCom bot webhooks, CLI flags, query params, and user paths).
  out = redactUserPaths(redactCredentials(out));
  // Catch any residual non-colon `Authorization: Basic <base64>` without introducing brackets before redactCredentials.
  out = out.replace(AUTH_BASIC_HEADER_RE, `$1${TEXT_MASK}`);
  return out;
}

/**
 * Redacts sensitive scalar values, indented YAML block scalars (`|` / `>`),
 * PEM blocks, URL credentials, WS tickets, and bot webhooks in raw `config.yaml`
 * text while strictly preserving 1-based line numbers for the locator modal.
 */
export function redactYamlForPreview(yaml: string): string {
  if (!yaml) return "";
  const lines = yaml.split(/\r?\n/);
  let redactingBlockIndent: number | null = null;
  let redactingBareKeyIndent: number | null = null;
  let inPemBlock = false;

  return lines
    .map((line) => {
      const indentMatch = /^(\s*)/.exec(line);
      const indentStr = indentMatch ? indentMatch[1]! : "";
      const indent = indentStr.length;
      const trimmed = line.trim();

      if (inPemBlock) {
        if (PEM_END_RE.test(trimmed)) inPemBlock = false;
        return `${indentStr}${REDACTED}`;
      }

      if (redactingBlockIndent !== null) {
        if (trimmed === "") return "";
        if (indent > redactingBlockIndent) {
          return `${indentStr}${REDACTED}`;
        }
        redactingBlockIndent = null;
      }

      if (redactingBareKeyIndent !== null) {
        if (trimmed === "") return "";
        if (indent > redactingBareKeyIndent) {
          if (!YAML_MAPPING_LINE_RE.test(trimmed)) {
            return `${indentStr}${REDACTED}`;
          }
          // Nested mapping under a sensitive key: let normal line rules handle each child key
        } else {
          redactingBareKeyIndent = null;
        }
      }

      if (PEM_BEGIN_RE.test(line)) {
        if (!PEM_END_RE.test(line)) {
          inPemBlock = true;
        }
        return `${indentStr}${REDACTED}`;
      }

      const match = SENSITIVE_YAML_KEY_LINE_RE.exec(line);
      if (match) {
        const prefix = match[1]!;
        const keyName = match[2]!;
        const rawValue = match[3]!.trim();

        if (SAFE_TOKEN_COUNTER_KEY_RE.test(keyName)) {
          return redactDiagnosticText(line);
        }

        if (YAML_BLOCK_SCALAR_RE.test(rawValue)) {
          redactingBlockIndent = indent;
          return `${prefix}${REDACTED}`;
        }

        if (!rawValue) {
          redactingBareKeyIndent = indent;
          return redactLocalPath(line);
        }

        if (
          rawValue === "null" ||
          rawValue === "~" ||
          rawValue === '""' ||
          rawValue === "''" ||
          rawValue === "true" ||
          rawValue === "false" ||
          rawValue.startsWith("#") ||
          rawValue.startsWith("${") ||
          rawValue.startsWith("$")
        ) {
          return redactLocalPath(line);
        }

        return `${prefix}${REDACTED}`;
      }

      return redactDiagnosticText(line);
    })
    .join("\n");
}

function statusLabelZh(status: DoctorCheckStatus): string {
  if (status === "ok") return "正常";
  if (status === "warn") return "需关注";
  if (status === "err") return "异常";
  if (status === "scanning") return "检测中";
  return "待检测";
}

export interface RedactedDiagnosticsSummaryInput {
  model: CommunityDoctorModel;
  profile: string;
  desktopVersion: string;
  coreVersion: string;
  hostLabel: string;
  generatedAtIso?: string;
}

/**
 * Builds a strictly redacted plain-text diagnostic report safe for sharing in
 * community support groups or issue trackers.
 */
export function buildRedactedDiagnosticsSummary(input: RedactedDiagnosticsSummaryInput): string {
  const { model, profile, desktopVersion, coreVersion, hostLabel } = input;
  const iso = input.generatedAtIso ?? new Date().toISOString();
  const stamp = `${iso.replace("T", " ").slice(0, 19)} UTC`;
  const desktopTag = desktopVersion.startsWith("v") ? desktopVersion : `v${desktopVersion}`;
  const coreTag = coreVersion === "—" ? "未知" : coreVersion.startsWith("v") ? coreVersion : `v${coreVersion}`;
  const doneCount = model.counts.ok + model.counts.warn + model.counts.err;

  const lines: string[] = [
    "Hermes Agent 中文社区桌面版 · 脱敏诊断摘要",
    `生成时间：${stamp}`,
    `版本信息：桌面端 ${desktopTag} · 内核 ${coreTag} · ${hostLabel}`,
    `当前档案：${profile}（已自动隐藏密钥、令牌与本机用户名路径）`,
    `体检结论：正常 ${model.counts.ok} 项 / 需关注 ${model.counts.warn} 项 / 异常 ${model.counts.err} 项${
      model.isScanning ? `（扫描中，已完成 ${doneCount}/${model.counts.total}）` : ""
    }`,
    "",
    "【检测明细】",
  ];

  for (const group of model.groups) {
    lines.push(`\n[${group.title}]`);
    const groupChecks = model.checks.filter((check) => check.group === group.id);
    for (const check of groupChecks) {
      lines.push(`- [${statusLabelZh(check.status)}] ${check.name}：${redactDiagnosticText(check.summary)}`);
      if (check.configIssues && check.configIssues.length > 0) {
        lines.push("  · 来源接口：GET /api/config/issues");
        for (const issue of check.configIssues) {
          const locParts: string[] = [];
          if (issue.fieldPath) locParts.push(`字段 ${issue.fieldPath}`);
          if (typeof issue.line === "number") locParts.push(`第 ${issue.line} 行`);
          const loc = locParts.length > 0 ? `（${locParts.join(" · ")}）` : "";
          const sev = issue.severity === "error" ? "错误" : issue.severity === "warning" ? "警告" : "提示";
          lines.push(`  · [${sev}] ${redactDiagnosticText(issue.message)}${loc}`);
          if (issue.hint) {
            lines.push(`    建议：${redactDiagnosticText(issue.hint)}`);
          }
        }
      } else if (check.status === "err" || check.status === "warn") {
        for (const kv of check.kv) {
          lines.push(`  · ${kv.key}：${redactDiagnosticText(kv.value)}`);
        }
      }
    }
  }

  return redactDiagnosticText(lines.join("\n"));
}
