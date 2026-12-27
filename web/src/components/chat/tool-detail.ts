import type { ChatToolItem } from "./chat-types";

export type ToolSemanticKind =
  | "terminal"
  | "read"
  | "edit"
  | "search"
  | "memory"
  | "web"
  | "browser"
  | "skill"
  | "todo"
  | "agent"
  | "generic";

export interface ToolSemanticMeta {
  kind: ToolSemanticKind;
  label: string;
}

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

const TERMINAL_NAMES = new Set(["terminal", "bash", "shell", "command", "process"]);
const READ_NAMES = new Set(["read_file", "file_read", "read", "view", "cat", "list_dir", "ls"]);
const EDIT_NAMES = new Set([
  "write_file",
  "file_write",
  "patch",
  "apply_patch",
  "edit",
  "edit_file",
  "str_replace",
  "multi_edit",
]);
const WEB_NAMES = new Set(["web", "web_extract", "web_fetch", "fetch", "fetch_url"]);
const MEMORY_NAMES = new Set(["memory", "add_memory", "save_memory", "update_memory", "delete_memory"]);
const TODO_NAMES = new Set(["todo", "todo_write", "todos", "create_todo", "update_todo"]);
const AGENT_NAMES = new Set(["delegate_task", "send_message", "message_agent", "spawn_agent"]);

function normalizeToolName(name: string): string {
  return name.trim().toLowerCase().replace(/[\s-]+/g, "_");
}

function fallbackDisplayName(name: string): string {
  const trimmed = name.trim();
  return trimmed ? trimmed.replace(/[_-]+/g, " ") : "工具";
}

/** 将底层工具名映射为克制、人性化的中文动作标签与语义分类。 */
export function toolSemanticMeta(name: string): ToolSemanticMeta {
  const lower = normalizeToolName(name);
  if (TERMINAL_NAMES.has(lower)) return { kind: "terminal", label: "运行命令" };
  if (lower === "execute_code" || lower === "python" || lower === "code_interpreter") {
    return { kind: "terminal", label: "运行代码" };
  }
  if (READ_NAMES.has(lower)) return { kind: "read", label: "读取文件" };
  if (EDIT_NAMES.has(lower)) return { kind: "edit", label: "修改文件" };
  if (/(^|_)(search|grep|glob|find)(_|$)/.test(lower)) {
    if (lower.startsWith("web_")) return { kind: "search", label: "网页搜索" };
    if (lower.includes("session")) return { kind: "search", label: "检索对话" };
    if (lower.includes("memory")) return { kind: "search", label: "检索记忆" };
    return { kind: "search", label: "搜索" };
  }
  if (MEMORY_NAMES.has(lower) || lower.startsWith("memory_")) {
    return { kind: "memory", label: "记忆" };
  }
  if (WEB_NAMES.has(lower)) return { kind: "web", label: "读取网页" };
  if (lower === "browser" || lower.startsWith("browser_")) {
    return { kind: "browser", label: "浏览器" };
  }
  if (lower.startsWith("skill")) return { kind: "skill", label: "技能" };
  if (TODO_NAMES.has(lower)) return { kind: "todo", label: "待办" };
  if (AGENT_NAMES.has(lower)) return { kind: "agent", label: "智能体协作" };
  return { kind: "generic", label: fallbackDisplayName(name) };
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
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (ch !== "\\" || i + 1 >= raw.length) {
      out += ch;
      continue;
    }
    const next = raw[i + 1]!;
    switch (next) {
      case "n":
        out += "\n";
        i += 1;
        break;
      case "r":
        out += "\r";
        i += 1;
        break;
      case "t":
        out += "\t";
        i += 1;
        break;
      case '"':
        out += '"';
        i += 1;
        break;
      case "\\":
        out += "\\";
        i += 1;
        break;
      case "/":
        out += "/";
        i += 1;
        break;
      case "u": {
        const hex = raw.slice(i + 2, i + 6);
        if (/^[0-9a-fA-F]{4}$/.test(hex)) {
          out += String.fromCharCode(parseInt(hex, 16));
          i += 5;
        } else {
          out += ch;
        }
        break;
      }
      default:
        out += ch;
        break;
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
  return text.replace(/\r\n?/g, "\n").replace(/\n+$/, "");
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

function shortBasenameOrPath(rawPath: string): string {
  const clean = rawPath.trim();
  if (!clean) return "";
  return clean;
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

/** 为单条工具行生成人类可读的一行摘要（无 JSON 壳、无换行）。 */
export function formatToolRowSummary(tool: ChatToolItem): string | undefined {
  const { kind } = toolSemanticMeta(tool.name);
  const args = tool.arguments;

  if (kind === "terminal") {
    const cmd = firstStringFromRecord(args, ["command", "cmd", "code", "raw"]);
    if (cmd) return collapseOneLine(cmd);
  } else if (kind === "read" || kind === "edit") {
    const path = firstStringFromRecord(args, ["path", "file_path", "file", "directory", "target_file"]);
    if (path) {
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
    if (query && scope) return `${collapseOneLine(query)} · ${scope}`;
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
    if (text) return collapseOneLine(text);
  } else if (kind === "skill") {
    const skillName = firstStringFromRecord(args, ["name", "skill", "category"]);
    if (skillName) return collapseOneLine(skillName);
  } else if (kind === "agent") {
    const target = firstStringFromRecord(args, ["to", "target", "agent", "handle", "goal", "task"]);
    if (target) return collapseOneLine(target);
  }

  if (tool.context?.trim()) {
    return collapseOneLine(tool.context);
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
        return { text: normalizeOutputText(diff), error, meta, mono: true };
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
    return { label: "变更内容", text: normalizeOutputText(patch), copyText: patch, mono: true };
  }
  const oldStr = asRawString(args.old_string ?? args.old_text);
  const newStr = asRawString(args.new_string ?? args.new_text);
  if (oldStr !== undefined || newStr !== undefined) {
    const parts: string[] = [];
    if (oldStr) {
      parts.push(
        oldStr
          .replace(/\r\n?/g, "\n")
          .split("\n")
          .map((line) => `- ${line}`)
          .join("\n"),
      );
    }
    if (newStr) {
      parts.push(
        newStr
          .replace(/\r\n?/g, "\n")
          .split("\n")
          .map((line) => `+ ${line}`)
          .join("\n"),
      );
    }
    const text = parts.join("\n");
    if (text) {
      return { label: "替换内容", text, copyText: newStr ?? text, mono: true };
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
      const diffText = `- ${oldText}\n+ ${content}`;
      input = { label: "记忆变更", text: diffText, copyText: content, mono: false };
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
      if (typeof value === "string" && !value.includes("\n") && value.length <= 120) {
        simpleEntries.push({ label: key, value });
      } else if (typeof value === "number" || typeof value === "boolean") {
        simpleEntries.push({ label: key, value: String(value) });
      } else {
        complexEntries[key] = value;
      }
    }
    meta.push(...simpleEntries);
    const complexKeys = Object.keys(complexEntries);
    if (complexKeys.length === 1 && typeof complexEntries[complexKeys[0]!] === "string") {
      const key = complexKeys[0]!;
      const text = normalizeOutputText(complexEntries[key] as string);
      input = { label: key, text, copyText: text, mono: false };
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
    output = {
      label: kind === "terminal" ? "输出" : "结果",
      text: parsedOutput.text,
      copyText: parsedOutput.text,
      mono: parsedOutput.mono,
      isError: tool.status === "error" || (exitCode !== undefined && exitCode !== 0),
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
