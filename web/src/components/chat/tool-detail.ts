import type { ChatToolItem } from "./chat-types";
import {
  localizeToolArgKey,
  localizeToolProgressSummary,
  toolSemanticMeta,
  type ToolSemanticKind,
  type ToolSemanticMeta,
} from "./tool-catalog";
import {
  buildToolDiffFromStrings,
  parseUnifiedToolDiff,
  type ToolDiffLine,
  type ToolDiffStats,
} from "./tool-diff-view";

export { toolSemanticMeta, type ToolSemanticKind, type ToolSemanticMeta };
export type { ToolDiffLine, ToolDiffStats };

export interface ToolDetailMetaItem {
  label: string;
  value: string;
}

export interface ToolDetailBlock {
  label: string;
  text: string;
  copyText?: string;
  mono?: boolean;
  isError?: boolean;
  kind?: "text" | "diff";
  diffLines?: ToolDiffLine[];
  diffStats?: ToolDiffStats;
}

export interface FormattedToolDetail {
  kind: ToolSemanticKind;
  /** 可选轻上下文标签（如终端工作目录、文件路径、记忆目标）。 */
  contextLabel?: string;
  /** 结构化元信息（路径、行范围、查询词、链接等）。 */
  meta: ToolDetailMetaItem[];
  /** 主要输入块（命令行、写入内容、patch 变更、记忆内容等）。 */
  input?: ToolDetailBlock;
  /** 清洗后的输出块（还原真实换行，剥离原始 JSON 外壳）。 */
  output?: ToolDetailBlock;
  /** 明确的错误说明（来自 tool.error、JSON.error 或非零退出码）。 */
  errorMessage?: string;
  /** 终端工具的退出码（若有）。 */
  exitCode?: number;
  /** 是否有任何可展开的详情内容。 */
  hasDetail: boolean;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

function asRawString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function tryParseJson(raw: string | undefined): unknown | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const first = trimmed[0];
  if (first !== "{" && first !== "[" && first !== '"') return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    return undefined;
  }
}

/**
 * 后端偶尔会把超长 JSON 字符串截断在闭合引号/花括号之前，导致 JSON.parse 失败
 * （例如 `{"output": "SOUL.md\naudio_cache\n...`）。这里做安全兜底解包。
 */
function decodeJsonStringEscapes(raw: string): string {
  const SIMPLE: Record<string, string> = { n: "\n", r: "\r", t: "\t", '"': '"', "\\": "\\", "/": "/" };
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (ch !== "\\" || i + 1 >= raw.length) { out += ch; continue; }
    const next = raw[i + 1]!;
    if (next in SIMPLE) {
      out += SIMPLE[next];
      i += 1;
    } else if (next === "u") {
      const hex = raw.slice(i + 2, i + 6);
      if (/^[0-9a-fA-F]{4}$/.test(hex)) { out += String.fromCharCode(parseInt(hex, 16)); i += 5; }
      else out += ch;
    } else {
      out += ch;
    }
  }
  return out;
}

function extractTruncatedJsonField(raw: string, key: string): string | undefined {
  const pattern = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)(?:"|$)`);
  const match = raw.match(pattern);
  if (!match) return undefined;
  return decodeJsonStringEscapes(match[1] ?? "");
}

function extractTruncatedExitCode(raw: string): number | undefined {
  const match = raw.match(/"(?:exit_code|returncode)"\s*:\s*(-?\d+)/);
  return match ? Number(match[1]) : undefined;
}

function normalizeOutputText(text: string): string {
  return localizeToolProgressSummary(text.replace(/\r\n?/g, "\n").replace(/\n+$/, ""));
}

function extractErrorFromRaw(raw: string | undefined): string | undefined {
  if (!raw?.trim()) return undefined;
  const parsed = tryParseJson(raw);
  const record = asRecord(parsed);
  if (record) {
    const msg = asString(record.error) ?? asString(record.message) ?? asString(record.detail);
    if (msg) return msg.trim();
  }
  return raw.trim();
}

function firstStringFromRecord(
  record: Record<string, unknown> | undefined,
  keys: readonly string[],
): string | undefined {
  if (!record) return undefined;
  for (const key of keys) {
    const val = asString(record[key]);
    if (val) return val;
  }
  return undefined;
}

function collapseOneLine(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(/\s+/g, " ").trim();
}

const HEX_ID_RE = /^[0-9a-f]{8,}$/i;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PREFIXED_OPAQUE_ID_RE = /^(?:agent|task|subagent|proc|call|toolu|msg|req|sess|session|run|r|s|c)[-_][0-9a-f0-9-]{6,}$/i;
const CHAT_KEY_RE = /\/chats\/c-[0-9a-f]{8,}/i;

/** Whether `value` is an opaque internal identifier (UUID, hex hash, subagent/call ID) rather than a human name. */
export function isOpaqueId(value: string | undefined): boolean {
  const v = value?.trim();
  if (!v) return false;
  return HEX_ID_RE.test(v) || UUID_RE.test(v) || PREFIXED_OPAQUE_ID_RE.test(v) || CHAT_KEY_RE.test(v);
}

const SHELL_VAL = `(?:"[^"]*"|'[^']*'|[^\\s;&|]+)`;
const LEADING_CD_RE = new RegExp(`^cd\\s+(?:"[~/][^"]*"|'[~/][^']*'|[~/][^\\s;&|]*)\\s*(?:&&|;)\\s*([\\s\\S]+)$`);
const LEADING_EXPORT_CHAIN_RE = new RegExp(`^export\\s+[A-Za-z_][A-Za-z0-9_]*=${SHELL_VAL}\\s*(?:&&|;)\\s*`);
const LEADING_ENV_ASSIGN_RE = /^(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|[^\s;&|]*)\s+(?!&&|;))+/;
const LEADING_SET_CHAIN_RE = /^set\s+-[euo]+(?:\s+-o\s+pipefail|\s+pipefail)?\s*(?:&&|;)\s*/;
const LEADING_CD_ANY_CHAIN_RE = /^cd\s+(?:"[^"]*"|'[^']*'|[^\s;&|]+)\s*(?:&&|;)\s*/;
const LEADING_SOURCE_CHAIN_RE = /^(?:\.|source)\s+[^\s;&|]*env\.sh\s*(?:&&|;)\s*/;
const SETUP_ONLY_LINE_RE = new RegExp(
  `^(?:export\\s+[A-Za-z_][A-Za-z0-9_]*=${SHELL_VAL}|cd\\s+(?:"[^"]*"|'[^']*'|[^\\s;&|]+)|set\\s+-[euo]+(?:\\s+-o\\s+pipefail|\\s+pipefail)?)$`,
);
const SCRIPT_INVOCATION_RE = /(?:-[ec]\s+['"]|<<-?\s*['"]?[A-Za-z0-9_]+['"]?)$/;
const SESSION_WORKSPACE_PREFIX_RE =
  /(?:\/Users\/[^/\s"']+|\/home\/[^/\s"']+|~)\/\.(?:stillfail|ember|hermes)\/(?:sessions\/[^/\s"']+\/[^/\s"']+\/workspace(?:\/stillfail)?|workspaces\/[^/\s"']+|repos)\/?/g;

function escapeRegexLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stripWorkspacePrefix(text: string, workspaceRoot?: string): string {
  let out = text.replace(SESSION_WORKSPACE_PREFIX_RE, "");
  const root = workspaceRoot?.trim().replace(/\/+$/, "");
  if (root && root.startsWith("/")) {
    out = out.replace(new RegExp(`${escapeRegexLiteral(root)}/`, "g"), "");
  }
  return out;
}

function stripLeadingShellBoilerplate(line: string): string {
  let current = line.trim();
  const patterns = [
    LEADING_SET_CHAIN_RE,
    LEADING_EXPORT_CHAIN_RE,
    LEADING_CD_ANY_CHAIN_RE,
    LEADING_SOURCE_CHAIN_RE,
    LEADING_ENV_ASSIGN_RE,
  ];
  for (let i = 0; i < 12; i += 1) {
    let next = current;
    for (const pattern of patterns) {
      const stripped = next.replace(pattern, "").trim();
      if (stripped !== next) {
        next = stripped;
        break;
      }
    }
    if (next === current) break;
    current = next;
  }
  return current;
}

/**
 * Strip leading boilerplate (`cd /abs/path &&`, `export FOO=... &&`, `set -euo pipefail`,
 * comment lines, redundant workspace root prefixes) from a shell command.
 */
export function cleanCommand(cmd: string, workspaceRoot?: string): string {
  const normalized = cmd.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return "";
  const cdMatch = normalized.startsWith("cd") ? normalized.match(LEADING_CD_RE) : null;
  let body = cdMatch?.[1]?.trim() || normalized;

  const keptLines: string[] = [];
  let inLeadingSetup = true;
  for (const rawLine of body.split("\n")) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (inLeadingSetup) {
      if (trimmed.startsWith("#")) continue;
      const stripped = stripLeadingShellBoilerplate(trimmed);
      if (!stripped || SETUP_ONLY_LINE_RE.test(stripped)) continue;
      inLeadingSetup = false;
      keptLines.push(stripped);
    } else {
      keptLines.push(trimmed);
    }
  }

  body = keptLines.length > 0 ? keptLines.join("\n") : body;
  return stripWorkspacePrefix(body, workspaceRoot).trim();
}

/**
 * Produce a clean single-line summary for a shell command, skipping leading
 * `cd` / `export` / `set -euo pipefail` / comment boilerplate and redundant workspace paths.
 */
export function summaryCommand(cmd: string, workspaceRoot?: string): string {
  const cleaned = cleanCommand(cmd, workspaceRoot);
  if (!cleaned) return "";
  const lines = cleaned.split("\n").map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) return "";
  const first = lines[0]!;
  if (lines.length > 1 && SCRIPT_INVOCATION_RE.test(first)) {
    const bodyLine = lines.slice(1).find(
      (l) => !/^(?:import\s|from\s+\S+\s+import\s|['"]use strict['"]|[)}'"`]+$)/.test(l),
    );
    return bodyLine ? `${first} ${bodyLine}` : first;
  }
  return collapseOneLine(lines.join(" "));
}

function shortBasenameOrPath(rawPath: string): string {
  const clean = rawPath.trim();
  if (!clean) return "";
  return stripWorkspacePrefix(clean);
}

const MEMORY_ACTION_LABELS: Record<string, string> = {
  add: "新增",
  replace: "更新",
  remove: "删除",
  delete: "删除",
  read: "读取",
  list: "查看",
};

const MEMORY_TARGET_LABELS: Record<string, string> = {
  memory: "长期记忆",
  user: "用户画像",
};

/** 为单条工具行生成人类可读的一行摘要（无 JSON 壳、无换行、已去噪）。 */
export function formatToolRowSummary(tool: ChatToolItem): string | undefined {
  const { kind } = toolSemanticMeta(tool.name);
  const args = tool.arguments;

  if (kind === "terminal") {
    const cmd = firstStringFromRecord(args, ["command", "cmd", "code", "raw"]);
    const workdir = firstStringFromRecord(args, ["workdir", "cwd", "directory"]);
    if (cmd) {
      const summarized = summaryCommand(cmd, workdir);
      if (summarized) return summarized;
    }
  } else if (kind === "read" || kind === "edit") {
    const rawPath = firstStringFromRecord(args, ["path", "file_path", "file", "directory", "target_file"]);
    if (rawPath) {
      const path = shortBasenameOrPath(rawPath);
      const start = asNumber(args?.offset ?? args?.start_line);
      const limit = asNumber(args?.limit);
      const end = asNumber(args?.end_line);
      if (start !== undefined && end !== undefined) return `${path} (L${start}-${end})`;
      if (start !== undefined && limit !== undefined) return `${path} (L${start}+${limit})`;
      return path;
    }
  } else if (kind === "search") {
    const query = firstStringFromRecord(args, ["query", "pattern", "q", "text", "regex"]);
    const scope = firstStringFromRecord(args, ["path", "target", "file_glob", "directory"]);
    if (query && scope) return `${collapseOneLine(query)} · ${shortBasenameOrPath(scope)}`;
    if (query) return collapseOneLine(query);
  } else if (kind === "memory") {
    const rawAction = firstStringFromRecord(args, ["action", "op"]);
    const rawTarget = firstStringFromRecord(args, ["target", "store"]);
    const action = rawAction ? (MEMORY_ACTION_LABELS[rawAction.toLowerCase()] ?? rawAction) : undefined;
    const target = rawTarget ? (MEMORY_TARGET_LABELS[rawTarget.toLowerCase()] ?? rawTarget) : undefined;
    const content = firstStringFromRecord(args, ["content", "text", "old_text"]);
    const head = [action, target].filter(Boolean).join(" · ");
    if (head && content) return `${head} · ${collapseOneLine(content)}`;
    if (content) return collapseOneLine(content);
    if (head) return head;
  } else if (kind === "web" || kind === "browser") {
    const url = firstStringFromRecord(args, ["url", "href"]);
    if (url) return collapseOneLine(url);
    if (Array.isArray(args?.urls) && typeof args.urls[0] === "string") {
      return args.urls.length > 1
        ? `${args.urls[0]} 等 ${args.urls.length} 个链接`
        : args.urls[0];
    }
    const text = firstStringFromRecord(args, ["text", "selector", "query", "ref"]);
    if (text && !isOpaqueId(text)) return collapseOneLine(text);
  } else if (kind === "skill") {
    const skillName = firstStringFromRecord(args, ["name", "skill", "category"]);
    if (skillName) return collapseOneLine(skillName);
  } else if (kind === "agent") {
    for (const field of ["goal", "task", "handle", "agent", "to", "target"]) {
      const candidate = asString(args?.[field]);
      if (candidate && !isOpaqueId(candidate)) return collapseOneLine(candidate);
    }
  }

  if (tool.context?.trim()) {
    const ctx = collapseOneLine(tool.context);
    if (!isOpaqueId(ctx)) {
      return kind === "terminal" ? summaryCommand(ctx) : stripWorkspacePrefix(ctx);
    }
  }

  return undefined;
}

function formatSearchResultsArray(items: unknown[]): string | undefined {
  const lines: string[] = [];
  for (const item of items) {
    if (typeof item === "string") {
      if (item.trim()) lines.push(item.trim());
      continue;
    }
    const rec = asRecord(item);
    if (!rec) continue;
    const title = asString(rec.title) ?? asString(rec.name);
    const url = asString(rec.url) ?? asString(rec.href);
    const path = asString(rec.path) ?? asString(rec.file);
    const line = asNumber(rec.line ?? rec.line_number);
    const snippet = asString(rec.snippet) ?? asString(rec.content) ?? asString(rec.text) ?? asString(rec.match);

    if (path) {
      const loc = line !== undefined ? `${path}:${line}` : path;
      lines.push(snippet ? `${loc}  ${collapseOneLine(snippet)}` : loc);
    } else if (title || url) {
      const header = [title, url].filter(Boolean).join(" — ");
      lines.push(snippet ? `${header}\n  ${collapseOneLine(snippet)}` : header);
    } else if (snippet) {
      lines.push(collapseOneLine(snippet));
    }
  }
  return lines.length > 0 ? lines.join("\n") : undefined;
}

function formatEntriesArray(items: unknown[]): string | undefined {
  const lines: string[] = [];
  for (const item of items) {
    if (typeof item === "string") {
      lines.push(item);
      continue;
    }
    const rec = asRecord(item);
    if (!rec) continue;
    const name = asString(rec.name) ?? asString(rec.path) ?? asString(rec.content) ?? asString(rec.title);
    if (name) {
      const isDir = rec.is_dir === true || rec.type === "dir" || rec.type === "directory";
      lines.push(isDir && !name.endsWith("/") ? `${name}/` : name);
    }
  }
  return lines.length > 0 ? lines.join("\n") : undefined;
}

function unwrapStructuredOutput(
  raw: string | undefined,
  kind: ToolSemanticKind,
): {
  text?: string;
  exitCode?: number;
  error?: string;
  meta: ToolDetailMetaItem[];
  mono: boolean;
  isDiff?: boolean;
} {
  if (!raw || !raw.trim()) return { meta: [], mono: true };

  const parsed = tryParseJson(raw);

  // JSON 字符串嵌套编码（例如 `"line1\nline2"`）
  if (typeof parsed === "string") {
    return {
      text: normalizeOutputText(parsed),
      meta: [],
      mono: kind !== "memory" && kind !== "web",
    };
  }

  if (Array.isArray(parsed)) {
    const formatted =
      kind === "search"
        ? formatSearchResultsArray(parsed)
        : formatEntriesArray(parsed);
    return {
      text: formatted ?? JSON.stringify(parsed, null, 2),
      meta: [],
      mono: true,
    };
  }

  const record = asRecord(parsed);
  if (record) {
    const meta: ToolDetailMetaItem[] = [];
    const exitCode = asNumber(record.exit_code ?? record.returncode);
    const error = asString(record.error)?.trim();

    if (kind === "terminal") {
      const directOutput = asRawString(record.output);
      const stdout = asRawString(record.stdout);
      const stderr = asRawString(record.stderr);
      let combined = directOutput;
      if (combined === undefined && (stdout !== undefined || stderr !== undefined)) {
        combined = [stdout, stderr].filter((part): part is string => Boolean(part && part.length > 0)).join("\n");
      }
      if (combined === undefined) {
        combined = asRawString(record.result) ?? asRawString(record.content) ?? asRawString(record.message);
      }
      const normalized = combined !== undefined ? normalizeOutputText(combined) : undefined;
      return {
        text: normalized && normalized.length > 0 ? normalized : undefined,
        exitCode,
        error,
        meta,
        mono: true,
      };
    }

    if (kind === "read") {
      const totalLines = asNumber(record.total_lines);
      if (totalLines !== undefined) meta.push({ label: "总行数", value: String(totalLines) });
      if (record.truncated === true) meta.push({ label: "状态", value: "已截断" });
      const content =
        asRawString(record.content) ??
        asRawString(record.output) ??
        asRawString(record.text);
      if (content !== undefined) {
        return { text: normalizeOutputText(content), error, meta, mono: true };
      }
      if (Array.isArray(record.entries) || Array.isArray(record.files)) {
        const list = (record.entries ?? record.files) as unknown[];
        return {
          text: formatEntriesArray(list) ?? JSON.stringify(record, null, 2),
          error,
          meta,
          mono: true,
        };
      }
    }

    if (kind === "edit") {
      const diff = asRawString(record.inline_diff) ?? asRawString(record.diff) ?? asRawString(record.patch);
      if (diff !== undefined && diff.trim()) {
        return { text: normalizeOutputText(diff), error, meta, mono: true, isDiff: true };
      }
      const bytes = asNumber(record.bytes ?? record.bytes_written);
      const lines = asNumber(record.lines ?? record.lines_written);
      if (bytes !== undefined) meta.push({ label: "大小", value: `${bytes} 字节` });
      if (lines !== undefined) meta.push({ label: "行数", value: `${lines} 行` });
      const message = asString(record.message) ?? asString(record.output) ?? asString(record.status);
      if (message) {
        return { text: normalizeOutputText(message), error, meta, mono: false };
      }
      if (record.success === true && !error) {
        return { text: "已更新", error, meta, mono: false };
      }
    }

    if (kind === "search") {
      const total = asNumber(record.total ?? record.count ?? record.total_matches);
      if (total !== undefined) meta.push({ label: "命中", value: `${total} 条` });
      for (const arrayKey of ["results", "matches", "files", "items", "entries"]) {
        if (Array.isArray(record[arrayKey])) {
          const formatted = formatSearchResultsArray(record[arrayKey] as unknown[]);
          if (formatted) return { text: formatted, error, meta, mono: true };
        }
      }
    }

    if (kind === "memory") {
      const usage = asString(record.usage);
      if (usage) meta.push({ label: "容量", value: usage });
      const message =
        asString(record.message) ??
        asString(record.output) ??
        asString(record.content) ??
        asString(record.status);
      if (message) {
        return { text: normalizeOutputText(message), error, meta, mono: false };
      }
      if (Array.isArray(record.entries)) {
        const formatted = formatEntriesArray(record.entries);
        if (formatted) return { text: formatted, error, meta, mono: false };
      }
    }

    // 通用结构化 JSON：优先提取常见文本字段，还原真实换行
    for (const key of ["output", "content", "markdown", "text", "result", "message", "summary"]) {
      const field = asRawString(record[key]);
      if (field !== undefined) {
        const cleaned = normalizeOutputText(field);
        return {
          text: cleaned.length > 0 ? cleaned : undefined,
          exitCode,
          error,
          meta,
          mono: key === "output" || key === "result",
        };
      }
    }

    if (error && Object.keys(record).every((k) => k === "error" || k === "success" || k === "exit_code" || k === "status")) {
      return { exitCode, error, meta, mono: false };
    }

    // 无法抽成单一字段时优雅回退为格式化 JSON
    return {
      text: JSON.stringify(record, null, 2),
      exitCode,
      error,
      meta,
      mono: true,
    };
  }

  // JSON.parse 失败但长得像被截断的 `{"output": "...\n...`：兜底拆出可读正文
  const trimmed = raw.trim();
  if (/^\{\s*"(?:output|stdout|content|result|text)"\s*:\s*"/.test(trimmed)) {
    for (const key of ["output", "stdout", "content", "result", "text"]) {
      const extracted = extractTruncatedJsonField(trimmed, key);
      if (extracted !== undefined) {
        return {
          text: normalizeOutputText(extracted),
          exitCode: extractTruncatedExitCode(trimmed),
          error: extractTruncatedJsonField(trimmed, "error") || undefined,
          meta: [],
          mono: true,
        };
      }
    }
  }

  return {
    text: normalizeOutputText(raw),
    meta: [],
    mono: kind !== "memory",
  };
}

function formatPatchArgs(args: Record<string, unknown>): ToolDetailBlock | undefined {
  const patch = asString(args.patch) ?? asString(args.diff);
  if (patch) {
    const normalized = normalizeOutputText(patch);
    const parsed = parseUnifiedToolDiff(normalized);
    return {
      label: "变更内容",
      text: normalized,
      copyText: patch,
      mono: true,
      kind: "diff",
      diffLines: parsed.lines,
      diffStats: parsed.stats,
    };
  }
  const oldStr = asRawString(args.old_string ?? args.old_text);
  const newStr = asRawString(args.new_string ?? args.new_text);
  if (oldStr !== undefined || newStr !== undefined) {
    const built = buildToolDiffFromStrings(oldStr, newStr);
    if (built.text) {
      return {
        label: "替换内容",
        text: built.text,
        copyText: newStr ?? built.text,
        mono: true,
        kind: "diff",
        diffLines: built.lines,
        diffStats: built.stats,
      };
    }
  }
  const content = asRawString(args.content ?? args.text);
  if (content !== undefined && content.length > 0) {
    return {
      label: "写入内容",
      text: normalizeOutputText(content),
      copyText: content,
      mono: true,
    };
  }
  return undefined;
}

/**
 * 将工具调用的参数与结果格式化为人类可读的结构化详情，彻底告别原始转义 JSON 堆叠。
 */
export function formatToolCallDetail(tool: ChatToolItem): FormattedToolDetail {
  const { kind } = toolSemanticMeta(tool.name);
  const args = tool.arguments;
  const meta: ToolDetailMetaItem[] = [];
  let contextLabel: string | undefined;
  let input: ToolDetailBlock | undefined;

  if (kind === "terminal") {
    const command = firstStringFromRecord(args, ["command", "cmd", "code", "raw"]);
    const workdir = firstStringFromRecord(args, ["workdir", "cwd", "directory"]);
    if (workdir) contextLabel = workdir;
    if (command) {
      const normalized = normalizeOutputText(command);
      input = {
        label: "命令",
        text: normalized,
        copyText: normalized,
        mono: true,
      };
    }
  } else if (kind === "read") {
    const path = firstStringFromRecord(args, ["path", "file_path", "file", "directory", "target_file"]);
    if (path) meta.push({ label: "路径", value: shortBasenameOrPath(path) });
    const start = asNumber(args?.offset ?? args?.start_line);
    const end = asNumber(args?.end_line);
    const limit = asNumber(args?.limit);
    if (start !== undefined && end !== undefined) {
      meta.push({ label: "行范围", value: `第 ${start}–${end} 行` });
    } else if (start !== undefined && limit !== undefined) {
      meta.push({ label: "行范围", value: `第 ${start} 行起，共 ${limit} 行` });
    } else if (start !== undefined) {
      meta.push({ label: "起始行", value: `第 ${start} 行` });
    }
  } else if (kind === "edit") {
    const path = firstStringFromRecord(args, ["path", "file_path", "file", "target_file"]);
    if (path) meta.push({ label: "路径", value: shortBasenameOrPath(path) });
    const mode = firstStringFromRecord(args, ["mode"]);
    if (mode) meta.push({ label: "方式", value: mode });
    if (args) input = formatPatchArgs(args);
  } else if (kind === "search") {
    const query = firstStringFromRecord(args, ["query", "pattern", "q", "text", "regex"]);
    const path = firstStringFromRecord(args, ["path", "directory", "target"]);
    const glob = firstStringFromRecord(args, ["file_glob", "glob", "include"]);
    if (query) meta.push({ label: "查询", value: query });
    if (path) meta.push({ label: "目录", value: path });
    if (glob) meta.push({ label: "文件过滤", value: glob });
  } else if (kind === "memory") {
    const rawAction = firstStringFromRecord(args, ["action", "op"]);
    const rawTarget = firstStringFromRecord(args, ["target", "store"]);
    if (rawAction) {
      meta.push({ label: "操作", value: MEMORY_ACTION_LABELS[rawAction.toLowerCase()] ?? rawAction });
    }
    if (rawTarget) {
      meta.push({ label: "目标", value: MEMORY_TARGET_LABELS[rawTarget.toLowerCase()] ?? rawTarget });
    }
    const content = firstStringFromRecord(args, ["content", "text"]);
    const oldText = firstStringFromRecord(args, ["old_text"]);
    if (oldText && content) {
      const built = buildToolDiffFromStrings(oldText, content);
      input = {
        label: "记忆变更",
        text: built.text,
        copyText: content,
        mono: false,
        kind: "diff",
        diffLines: built.lines,
        diffStats: built.stats,
      };
    } else if (content) {
      input = { label: "记忆内容", text: normalizeOutputText(content), copyText: content, mono: false };
    } else if (oldText) {
      input = { label: "匹配内容", text: normalizeOutputText(oldText), copyText: oldText, mono: false };
    }
  } else if (kind === "web" || kind === "browser") {
    const url = firstStringFromRecord(args, ["url", "href"]);
    if (url) meta.push({ label: "链接", value: url });
    if (Array.isArray(args?.urls)) {
      const urls = args.urls.filter((u): u is string => typeof u === "string" && u.trim().length > 0);
      if (urls.length) meta.push({ label: "链接", value: urls.join("\n") });
    }
    const selector = firstStringFromRecord(args, ["selector", "ref"]);
    if (selector) meta.push({ label: "目标", value: selector });
    const text = firstStringFromRecord(args, ["text", "value", "script"]);
    if (text) input = { label: "参数", text: normalizeOutputText(text), copyText: text, mono: true };
  } else if (args && Object.keys(args).length > 0) {
    const entries = Object.entries(args).filter(([, value]) => value !== undefined && value !== null && value !== "");
    const simpleEntries: ToolDetailMetaItem[] = [];
    const complexEntries: Record<string, unknown> = {};
    for (const [key, value] of entries) {
      const displayKey = localizeToolArgKey(key);
      if (typeof value === "string" && !value.includes("\n") && value.length <= 120) {
        simpleEntries.push({ label: displayKey, value });
      } else if (typeof value === "number" || typeof value === "boolean") {
        simpleEntries.push({ label: displayKey, value: String(value) });
      } else {
        complexEntries[key] = value;
      }
    }
    meta.push(...simpleEntries);
    const complexKeys = Object.keys(complexEntries);
    if (complexKeys.length === 1 && typeof complexEntries[complexKeys[0]!] === "string") {
      const key = complexKeys[0]!;
      const text = normalizeOutputText(complexEntries[key] as string);
      input = { label: localizeToolArgKey(key), text, copyText: text, mono: false };
    } else if (complexKeys.length > 0) {
      const text = JSON.stringify(complexEntries, null, 2);
      input = { label: "参数", text, copyText: text, mono: true };
    }
  }

  const rawBody = tool.summary ?? tool.preview;
  const parsedOutput = unwrapStructuredOutput(rawBody, kind);
  meta.push(...parsedOutput.meta);

  const rawToolError = extractErrorFromRaw(tool.error);
  const exitCode = parsedOutput.exitCode;
  const errorMessage =
    rawToolError ||
    parsedOutput.error ||
    (exitCode !== undefined && exitCode !== 0 ? `命令退出码 ${exitCode}` : undefined);

  let output: ToolDetailBlock | undefined;
  if (parsedOutput.text) {
    const parsedDiff = parsedOutput.isDiff ? parseUnifiedToolDiff(parsedOutput.text) : null;
    output = {
      label: kind === "terminal" ? "输出" : "结果",
      text: parsedOutput.text,
      copyText: parsedOutput.text,
      mono: parsedOutput.mono,
      isError: tool.status === "error" || (exitCode !== undefined && exitCode !== 0),
      ...(parsedDiff
        ? { kind: "diff" as const, diffLines: parsedDiff.lines, diffStats: parsedDiff.stats }
        : {}),
    };
  }

  const hasDetail = Boolean(
    input ||
    output ||
    errorMessage ||
    meta.length > 0 ||
    tool.images?.length,
  );

  return {
    kind,
    contextLabel,
    meta,
    input,
    output,
    errorMessage,
    exitCode,
    hasDetail,
  };
}
