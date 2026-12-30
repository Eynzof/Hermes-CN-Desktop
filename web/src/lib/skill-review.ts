import { z } from "zod";
import {
  SkillHubInstallResponse,
  ToolsPostSetupActionStatus,
} from "@hermes/protocol";
import { explicitProfile, withProfileQuery } from "@/lib/session-profile";
import { isHttpStatus, isRouteUnsupportedError } from "@/lib/http-error";
import { fetchJSON, postJSON } from "@/lib/transport";

const HUB_ACTION_POLL_INTERVAL_MS = 500;
const HUB_ACTION_MAX_POLL_ATTEMPTS = 120;

export const SKILL_PREVIEW_MAX_BYTES = 262_144;

export const SkillHubPreviewSchema = z
  .object({
    name: z.string(),
    description: z.string().optional().default(""),
    source: z.string().optional().default(""),
    identifier: z.string(),
    trust_level: z.string().optional().default("community"),
    repo: z.string().nullable().optional().default(null),
    tags: z.array(z.string()).optional().default([]),
    skill_md: z.string().optional().default(""),
    files: z.array(z.string()).optional().default([]),
    version: z.string().optional(),
    license: z.string().optional(),
    title_zh: z.string().optional(),
  })
  .passthrough();

export type SkillHubPreview = z.infer<typeof SkillHubPreviewSchema>;

const RawFilePreviewSchema = z.record(z.unknown());

export type SkillFilePreviewResult =
  | {
      kind: "text";
      file: string;
      content: string;
      sizeBytes: number;
      truncated: boolean;
    }
  | {
      kind: "binary";
      file: string;
      sizeBytes: number;
    }
  | {
      kind: "legacy-unsupported";
      file: string;
    };

export const SkillScanSeveritySchema = z.enum(["critical", "high", "medium", "low"]);
export type SkillScanSeverity = z.infer<typeof SkillScanSeveritySchema>;

export const SkillScanVerdictSchema = z.enum(["safe", "caution", "dangerous"]);
export type SkillScanVerdict = z.infer<typeof SkillScanVerdictSchema>;

export const SkillScanPolicySchema = z.enum(["allow", "ask", "block"]);
export type SkillScanPolicy = z.infer<typeof SkillScanPolicySchema>;

const RawScanFindingSchema = z
  .object({
    id: z.string().optional(),
    rule_id: z.string().optional(),
    pattern_id: z.string().optional(),
    severity: z.string().optional().default("medium"),
    category: z.string().optional().default("general"),
    file: z.string().optional().default("SKILL.md"),
    line: z.number().int().nonnegative().optional().default(0),
    description: z.string().optional().default(""),
    match: z.string().optional(),
  })
  .passthrough();

export interface SkillScanFinding {
  id: string;
  ruleId: string;
  severity: SkillScanSeverity;
  category: string;
  file: string;
  line: number;
  description: string;
  match?: string;
}

const RawScanReportSchema = z
  .object({
    name: z.string().optional().default(""),
    identifier: z.string().optional().default(""),
    source: z.string().optional().default(""),
    trust_level: z.string().optional().default("community"),
    verdict: z.string().optional().default("caution"),
    summary: z.string().optional().default(""),
    policy: z.string().optional().default("ask"),
    policy_reason: z.string().optional().default(""),
    findings: z.array(RawScanFindingSchema).optional().default([]),
    severity_counts: z.record(z.number()).optional().default({}),
    tier1: z.unknown().optional(),
  })
  .passthrough();

export interface SkillScanReport {
  name: string;
  identifier: string;
  source: string;
  trust_level: string;
  verdict: SkillScanVerdict;
  summary: string;
  policy: SkillScanPolicy;
  policy_reason: string;
  findings: SkillScanFinding[];
  severity_counts: {
    critical: number;
    high: number;
    medium: number;
    low: number;
  };
}

export type SkillScanLoadState = "loading" | "ready" | "error" | "unsupported";

export const SkillHubUpdateItemSchema = z
  .object({
    name: z.string(),
    identifier: z.string(),
    source: z.string().optional().default(""),
    installed_version: z.string().optional(),
    latest_version: z.string().optional(),
  })
  .passthrough();

export type SkillHubUpdateItem = z.infer<typeof SkillHubUpdateItemSchema>;

export const SkillHubUpdatesResponseSchema = z.object({
  updates: z.array(SkillHubUpdateItemSchema).optional().default([]),
});

export interface SkillHubActionRunResult {
  ok: boolean;
  confirmed: boolean;
  actionName?: string;
  message?: string;
}

export interface NormalizedSkillFileTree {
  rootFiles: string[];
  folders: Array<{ dir: string; files: string[] }>;
}

export type CodeTokenKind = "plain" | "kw" | "str" | "cmt" | "hd" | "key" | "num";
export interface CodeToken {
  kind: CodeTokenKind;
  text: string;
}

function normalizeSeverity(raw: string): SkillScanSeverity {
  const lower = raw.toLowerCase();
  if (lower === "critical") return "critical";
  if (lower === "high") return "high";
  if (lower === "low") return "low";
  return "medium";
}

function normalizeVerdict(raw: string): SkillScanVerdict {
  const lower = raw.toLowerCase();
  if (lower === "safe") return "safe";
  if (lower === "dangerous") return "dangerous";
  return "caution";
}

function normalizePolicy(raw: string, verdict: SkillScanVerdict): SkillScanPolicy {
  const lower = raw.toLowerCase();
  if (lower === "allow") return "allow";
  if (lower === "block") return "block";
  if (lower === "ask") return "ask";
  return verdict === "dangerous" ? "block" : verdict === "safe" ? "allow" : "ask";
}

function normalizeScanReport(raw: z.infer<typeof RawScanReportSchema>): SkillScanReport {
  const verdict = normalizeVerdict(raw.verdict);
  const policy = normalizePolicy(raw.policy, verdict);
  const findings: SkillScanFinding[] = raw.findings.map((f, index) => {
    const severity = normalizeSeverity(f.severity);
    const ruleId = f.rule_id || f.pattern_id || f.category || `rule-${index + 1}`;
    return {
      id: f.id || `finding-${index + 1}-${f.file}:${f.line}`,
      ruleId,
      severity,
      category: f.category,
      file: f.file || "SKILL.md",
      line: f.line,
      description: f.description || "命中静态安全扫描规则",
      match: f.match,
    };
  });

  const counts = {
    critical: Number(raw.severity_counts.critical ?? 0),
    high: Number(raw.severity_counts.high ?? 0),
    medium: Number(raw.severity_counts.medium ?? 0),
    low: Number(raw.severity_counts.low ?? 0),
  };
  if (
    findings.length > 0 &&
    counts.critical + counts.high + counts.medium + counts.low === 0
  ) {
    for (const f of findings) {
      counts[f.severity] += 1;
    }
  }

  return {
    name: raw.name,
    identifier: raw.identifier,
    source: raw.source,
    trust_level: raw.trust_level,
    verdict,
    summary: raw.summary,
    policy,
    policy_reason: raw.policy_reason,
    findings,
    severity_counts: counts,
  };
}

/**
 * Mirrors Core `tools/skills_guard.py` hard-block invariant:
 * DANGEROUS verdicts or `policy === "block"` are strictly non-overridable in Desktop.
 */
export function isHardBlockedScan(scan: SkillScanReport | null): boolean {
  if (!scan) return false;
  return scan.verdict === "dangerous" || scan.policy === "block";
}

export function requiresRiskAcknowledgement(scan: SkillScanReport | null): boolean {
  if (!scan || isHardBlockedScan(scan)) return false;
  return scan.verdict === "caution" || scan.policy === "ask";
}

export function canInstallWithScanState(
  scan: SkillScanReport | null,
  scanState: SkillScanLoadState,
  riskChecked: boolean,
): boolean {
  if (scanState === "loading" || scanState === "error") return false;
  if (scanState === "unsupported") return riskChecked;
  if (!scan) return false;
  if (isHardBlockedScan(scan)) return false;
  if (requiresRiskAcknowledgement(scan)) return riskChecked;
  return true;
}

export function isUnsupportedSkillReviewEndpointError(error: unknown): boolean {
  return isRouteUnsupportedError(error);
}

export function normalizeSkillFileTree(files: readonly string[]): NormalizedSkillFileTree {
  const unique = Array.from(new Set(files.filter((f) => Boolean(f.trim()))));
  if (!unique.includes("SKILL.md")) {
    unique.unshift("SKILL.md");
  }
  const rootFiles: string[] = [];
  const folderMap = new Map<string, string[]>();

  for (const rel of unique) {
    const slash = rel.indexOf("/");
    if (slash === -1) {
      rootFiles.push(rel);
    } else {
      const dir = rel.slice(0, slash);
      const list = folderMap.get(dir) ?? [];
      list.push(rel);
      folderMap.set(dir, list);
    }
  }

  rootFiles.sort((a, b) => {
    if (a === "SKILL.md") return -1;
    if (b === "SKILL.md") return 1;
    return a.localeCompare(b);
  });

  const folders = Array.from(folderMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([dir, list]) => ({
      dir,
      files: list.sort((a, b) => a.localeCompare(b)),
    }));

  return { rootFiles, folders };
}

export function detectFileLanguage(filePath: string): string {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) return "Markdown";
  if (lower.endsWith(".json")) return "JSON";
  if (lower.endsWith(".py")) return "Python";
  if (lower.endsWith(".sh") || lower.endsWith(".bash") || lower.endsWith(".zsh")) return "Shell";
  if (lower.endsWith(".yml") || lower.endsWith(".yaml")) return "YAML";
  if (lower.endsWith(".ts") || lower.endsWith(".tsx")) return "TypeScript";
  if (lower.endsWith(".js") || lower.endsWith(".jsx") || lower.endsWith(".mjs")) {
    return "JavaScript";
  }
  return "文本";
}

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

const SCAN_CATEGORY_LABELS: Record<string, string> = {
  exfiltration: "敏感凭据外传",
  credentials: "敏感凭据访问",
  credential_theft: "敏感凭据窃取",
  prompt_injection: "提示词注入",
  injection: "提示词注入",
  persistence: "持久化配置篡改",
  agent_config: "代理配置改写",
  destructive: "高危破坏操作",
  execution: "远程或高危执行",
  rce: "远程脚本执行",
  network: "外发网络请求",
  traversal: "路径越界访问",
  structural: "包结构异常",
  obfuscation: "代码混淆特征",
  privilege_escalation: "提权操作",
};

export function translateScanCategory(category: string): string {
  const clean = category.trim();
  if (!clean) return "安全规则提醒";
  const key = clean.toLowerCase().replace(/[\s-]+/g, "_");
  return SCAN_CATEGORY_LABELS[key] ?? clean;
}

export function formatScanSeverityLabel(severity: SkillScanSeverity): string {
  switch (severity) {
    case "critical":
      return "严重";
    case "high":
      return "高风险";
    case "medium":
      return "中风险";
    case "low":
      return "低风险";
  }
}

export function formatSkillSourceLabel(source: string): string {
  switch (source) {
    case "official":
      return "官方精选";
    case "cn-registry":
      return "中文社区";
    case "hermes-index":
      return "Hermes 索引";
    case "github":
      return "外部仓库";
    default:
      return source || "技能来源";
  }
}

function splitByPattern(
  text: string,
  regex: RegExp,
  kind: CodeTokenKind,
): CodeToken[] {
  const out: CodeToken[] = [];
  let last = 0;
  for (const match of text.matchAll(regex)) {
    const idx = match.index ?? 0;
    if (idx > last) {
      out.push({ kind: "plain", text: text.slice(last, idx) });
    }
    out.push({ kind, text: match[0] });
    last = idx + match[0].length;
  }
  if (last < text.length) {
    out.push({ kind: "plain", text: text.slice(last) });
  }
  return out;
}

/**
 * Pure, XSS-safe line tokenizer for read-only source preview.
 * Renders React spans without dangerouslySetInnerHTML.
 */
export function tokenizeCodeLine(line: string, lang: string): CodeToken[] {
  if (!line) return [{ kind: "plain", text: " " }];

  if (lang === "Markdown") {
    if (/^#{1,6}\s/.test(line)) return [{ kind: "hd", text: line }];
    if (/^---$/.test(line.trim())) return [{ kind: "cmt", text: line }];
    const fmMatch = line.match(/^([a-zA-Z0-9_-]+:)(.*)$/);
    if (fmMatch) {
      return [
        { kind: "key", text: fmMatch[1]! },
        { kind: "plain", text: fmMatch[2]! },
      ];
    }
    return splitByPattern(line, /`[^`]+`/g, "str");
  }

  if (lang === "JSON") {
    const tokens: CodeToken[] = [];
    const jsonRe = /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null|-?\d+(?:\.\d+)?)\b/g;
    let last = 0;
    for (const m of line.matchAll(jsonRe)) {
      const idx = m.index ?? 0;
      if (idx > last) tokens.push({ kind: "plain", text: line.slice(last, idx) });
      if (m[1]) {
        tokens.push({ kind: m[2] ? "key" : "str", text: m[1] });
        if (m[2]) tokens.push({ kind: "plain", text: m[2] });
      } else if (m[3]) {
        tokens.push({ kind: "num", text: m[3] });
      }
      last = idx + m[0].length;
    }
    if (last < line.length) tokens.push({ kind: "plain", text: line.slice(last) });
    return tokens;
  }

  if (lang === "YAML") {
    if (/^\s*#/.test(line)) return [{ kind: "cmt", text: line }];
    const m = line.match(/^(\s*[a-zA-Z0-9_.-]+:)(.*)$/);
    if (m) {
      return [
        { kind: "key", text: m[1]! },
        { kind: "plain", text: m[2]! },
      ];
    }
    return [{ kind: "plain", text: line }];
  }

  if (lang === "Shell" || lang === "Python" || lang === "TypeScript" || lang === "JavaScript") {
    const trimmed = line.trimStart();
    if (
      (lang === "Shell" || lang === "Python") &&
      (trimmed.startsWith("#") || (lang === "Python" && trimmed.startsWith('"""')))
    ) {
      return [{ kind: "cmt", text: line }];
    }
    if ((lang === "TypeScript" || lang === "JavaScript") && trimmed.startsWith("//")) {
      return [{ kind: "cmt", text: line }];
    }

    const kwPattern =
      lang === "Shell"
        ? /\b(?:if|then|else|fi|for|do|done|set|export|mkdir|cp|mv|rm|tar|curl|wget|bash|sh|echo|exit)\b/g
        : lang === "Python"
          ? /\b(?:import|from|def|class|return|if|elif|else|with|as|raise|for|in|try|except|finally|not|and|or|True|False|None)\b/g
          : /\b(?:import|export|from|const|let|var|function|return|if|else|async|await|try|catch|throw|new|type|interface)\b/g;

    const combined = new RegExp(`"(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*'|${kwPattern.source}`, "g");
    const tokens: CodeToken[] = [];
    let last = 0;
    for (const m of line.matchAll(combined)) {
      const idx = m.index ?? 0;
      if (idx > last) tokens.push({ kind: "plain", text: line.slice(last, idx) });
      const text = m[0];
      const kind: CodeTokenKind =
        text.startsWith('"') || text.startsWith("'") ? "str" : "kw";
      tokens.push({ kind, text });
      last = idx + text.length;
    }
    if (last < line.length) tokens.push({ kind: "plain", text: line.slice(last) });
    return tokens;
  }

  return [{ kind: "plain", text: line }];
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isActionStillRunning(status: ToolsPostSetupActionStatus): boolean {
  if (status.running === true) return true;
  const st = (status.status ?? "").toLowerCase();
  return st === "running" || st === "started" || st === "in_progress";
}

function extractActionFailureMessage(
  status: ToolsPostSetupActionStatus,
  fallback: string,
): string {
  if (status.error?.trim()) return status.error.trim();
  const lines = (status.lines ?? [])
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("==="));
  const lastLine = lines.at(-1);
  if (lastLine) return lastLine;
  if (status.output?.trim()) return status.output.trim();
  return typeof status.exit_code === "number"
    ? `${fallback}（退出码 ${status.exit_code}）`
    : fallback;
}

async function waitForHubAction(
  actionName: string,
  failureLabel: string,
): Promise<"confirmed" | "unconfirmed"> {
  const path = `/api/actions/${encodeURIComponent(actionName)}/status?lines=40`;
  for (let attempt = 0; attempt < HUB_ACTION_MAX_POLL_ATTEMPTS; attempt += 1) {
    let status: ToolsPostSetupActionStatus;
    try {
      status = await fetchJSON(path, undefined, ToolsPostSetupActionStatus);
    } catch (error) {
      if (isUnsupportedSkillReviewEndpointError(error)) {
        return "unconfirmed";
      }
      throw error;
    }

    if (!isActionStillRunning(status)) {
      if (status.exit_code === 0) return "confirmed";
      if (typeof status.exit_code === "number") {
        throw new Error(extractActionFailureMessage(status, failureLabel));
      }
      return "unconfirmed";
    }
    await sleep(HUB_ACTION_POLL_INTERVAL_MS);
  }
  return "unconfirmed";
}

export function fetchSkillHubPreview(
  identifier: string,
  profile: string,
  signal?: AbortSignal,
): Promise<SkillHubPreview> {
  const params = new URLSearchParams({ identifier });
  const path = withProfileQuery(`/api/skills/hub/preview?${params.toString()}`, profile);
  return fetchJSON(path, { signal }, SkillHubPreviewSchema);
}

/**
 * Consumes Core P-230 single-file read-only preview contract:
 * `GET /api/skills/hub/preview?identifier=...&file=<rel_path>` ->
 * `{ file, content, size_bytes, truncated, is_binary }`.
 * Gracefully detects legacy `cn.18` Cores that ignore `?file=` and return the manifest shape.
 */
export async function fetchSkillHubFilePreview(
  identifier: string,
  file: string,
  profile: string,
  signal?: AbortSignal,
): Promise<SkillFilePreviewResult> {
  const params = new URLSearchParams({ identifier, file });
  const path = withProfileQuery(`/api/skills/hub/preview?${params.toString()}`, profile);
  const raw = await fetchJSON(path, { signal }, RawFilePreviewSchema);

  const hasP230FileKey = typeof raw.file === "string" && raw.file.length > 0;
  const hasContentField = Object.prototype.hasOwnProperty.call(raw, "content");
  const hasBinaryFlag = typeof raw.is_binary === "boolean";

  if (hasP230FileKey && (hasContentField || hasBinaryFlag)) {
    const resolvedFile = raw.file as string;
    const sizeBytes =
      typeof raw.size_bytes === "number" && Number.isFinite(raw.size_bytes)
        ? raw.size_bytes
        : typeof raw.content === "string"
          ? raw.content.length
          : 0;
    if (raw.is_binary === true || raw.content === null) {
      return { kind: "binary", file: resolvedFile, sizeBytes };
    }
    if (typeof raw.content === "string") {
      return {
        kind: "text",
        file: resolvedFile,
        content: raw.content,
        sizeBytes,
        truncated: raw.truncated === true,
      };
    }
  }

  return { kind: "legacy-unsupported", file };
}

/**
 * Runs Core's static security scan (`GET /api/skills/hub/scan?identifier=...&profile=...`).
 * Falls back to `POST /api/skills/hub/scan` only when Core responds with HTTP 405.
 */
export async function fetchSkillHubScan(
  identifier: string,
  profile: string,
  signal?: AbortSignal,
): Promise<SkillScanReport> {
  const params = new URLSearchParams({ identifier });
  const getPath = withProfileQuery(`/api/skills/hub/scan?${params.toString()}`, profile);
  try {
    const raw = await fetchJSON(getPath, { signal }, RawScanReportSchema);
    return normalizeScanReport(raw);
  } catch (error) {
    if (isHttpStatus(error, 405)) {
      const targetProfile = explicitProfile(profile);
      const postPath = withProfileQuery("/api/skills/hub/scan", targetProfile);
      const raw = await postJSON(
        postPath,
        { identifier, profile: targetProfile },
        RawScanReportSchema,
      );
      return normalizeScanReport(raw);
    }
    throw error;
  }
}

export async function fetchSkillHubUpdates(
  profile: string,
  signal?: AbortSignal,
): Promise<SkillHubUpdateItem[]> {
  const path = withProfileQuery("/api/skills/hub/updates", profile);
  const res = await fetchJSON(path, { signal }, SkillHubUpdatesResponseSchema);
  return res.updates;
}

export async function runSkillHubUpdate(profile: string): Promise<SkillHubActionRunResult> {
  const targetProfile = explicitProfile(profile);
  const res = await postJSON(
    withProfileQuery("/api/skills/hub/update", targetProfile),
    { profile: targetProfile },
    SkillHubInstallResponse,
  );
  if (res.ok === false) {
    throw new Error(res.error || res.message || "技能更新失败");
  }
  const confirmed = res.name
    ? (await waitForHubAction(res.name, "技能更新失败")) === "confirmed"
    : false;
  return {
    ok: true,
    confirmed,
    actionName: res.name,
    message: res.message,
  };
}

export async function runSkillHubUninstall(
  name: string,
  profile: string,
): Promise<SkillHubActionRunResult> {
  const targetProfile = explicitProfile(profile);
  const res = await postJSON(
    withProfileQuery("/api/skills/hub/uninstall", targetProfile),
    { name, profile: targetProfile },
    SkillHubInstallResponse,
  );
  if (res.ok === false) {
    throw new Error(res.error || res.message || "技能卸载失败");
  }
  const confirmed = res.name
    ? (await waitForHubAction(res.name, "技能卸载失败")) === "confirmed"
    : false;
  return {
    ok: true,
    confirmed,
    actionName: res.name,
    message: res.message,
  };
}
