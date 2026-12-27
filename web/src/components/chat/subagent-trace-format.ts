import { stripMarkdownPreview } from "@/lib/strip-markdown-preview";
import type { SubagentStatus, SubagentStreamEntry } from "@/stores/subagents";
import { formatSubagentSummary } from "./subagent-summary-format";
import { lookupToolCatalog, toolDisplayLabel } from "./tool-catalog";

export { formatSubagentSummary };

export type SubagentTraceCategory =
  | "batch"
  | "read"
  | "edit"
  | "terminal"
  | "search"
  | "web"
  | "browser"
  | "memory"
  | "skill"
  | "todo"
  | "agent"
  | "progress"
  | "tool";

export interface SubagentTraceItem {
  id: string;
  at: number;
  category: SubagentTraceCategory;
  verb: string;
  detail?: string;
  isError?: boolean;
  repeatCount: number;
  /** Coalesces immediately adjacent progress updates for the same batch set. */
  batchKey?: string;
}

export interface SubagentLiveActivity {
  kind: "thinking" | "tool" | "queued";
  text: string;
}

export interface PreparedSubagentTrace {
  items: SubagentTraceItem[];
  summaries: SubagentStreamEntry[];
  live: SubagentLiveActivity | null;
}

export const DEFAULT_VISIBLE_TRACE_COUNT = 5;

const FILLER_THINKING_RE =
  /^(?:(?:still|deeply|quietly|carefully|briefly|currently|now)\s+)?(?:reasoning|musing|mulling|brainstorming|pondering|thinking|deliberating|reflecting|contemplating|considering|ruminating|percolating|noodling|cogitating|analyzing|analysing|synthesizing|synthesising|working|processing|planning|ideating|evaluating|brewing|scheming|formulating|computing|loading|waiting|hatching|meditating|tinkering|conjuring|exploring|investigating|checking|reviewing|drafting|preparing)(?:\s+(?:it\s+over|things\s+over|ahead|next|through|step))?$|^正在思考(?:下一步)?$|^思考(?:中|下一步)$|^正在推理$|^推理中$|^正在分析$|^分析中$|^正在处理$|^处理中$|^准备中$|^等待中$/i;

// Leading decorative emojis, stars, hearts, sparkles, braille spinners, shuffle icon, etc.
const LEADING_DECORATION_RE =
  /^(?:[\p{Extended_Pictographic}\uFE0F\u200D\u20E3\u2800-\u28FF☆★♡♥♪♫✦✧❖◆◇•·◦▪▫▸▹→⇒⚡⚙🛠🔍🔎📖📝🧠💭🤔✨🚀✅❌🔀]+[\s]*)+/u;

const TRAILING_DECORATION_RE =
  /(?:[\s]*[\p{Extended_Pictographic}\uFE0F\u200D\u20E3☆★♡♥♪♫✦✧❖◆◇]+)+$/u;

// Leading kaomoji prefixes such as:
//   ヽ(>∀<☆)☆  /  (¬■_■)  /  ( •_•)>⌐■-■  /  ( ˘▽˘)っ  /  (⊙_⊙)  /  ( ˘͈ ᵕ ˘͈ )♡  /  ۹(⊙●ᴗ●⊙)۶  /  ʕ•ᴥ•ʔ
// Requires the inner face to avoid normal multi-letter words or CJK characters so
// parenthesized real text like "(auth) middleware" is never stripped.
const LEADING_KAOMOJI_PAREN_RE =
  /^(?:[ヽヾﾉ٩۹oOつづっ¯\\_~*☆♡♥♪♫✦✧°`´'.,^<>=-]{0,4})\s*[(（ʕ][^(）)\n]{1,28}[)）ʔ](?:[☆★♡♥♪♫✦✧۶وﾉづつっブ°*•_~\\/`'oOω^<>⌐■=-]{0,8})\s*/u;

// Standalone non-parenthesized kaomoji at the start, e.g. `¯\_(ツ)_/¯`, `ಠ_ಠ`, `>_<`, `^.^`, `o_O`, `T_T`.
const LEADING_KAOMOJI_BARE_RE =
  /^(?:¯\\_\(ツ\)_\/¯|ಠ_ಠ|[>^TToOòó•◉⊙°¬][_.▽ωᴗᵕoO-][<^TToOòó•◉⊙°¬]|\\o\/)\s*/u;

const BATCH_TRACE_RE =
  /^\[(?:set|batch)\s+(\d+)\s*[·•|/]\s*(\d+)\s*\/\s*(\d+)\]\s*(.+)$/i;

const TOOL_CALL_RE =
  /^([A-Za-z][A-Za-z0-9 _.-]{0,48}?)(?:\(\s*([\s\S]*?)\s*\))?$/;

const LONG_GOAL_VISUAL_THRESHOLD = 72;

function isKaomojiInner(inner: string): boolean {
  // Normal CJK prose or normal >=2-letter ASCII words inside parens are not kaomoji.
  if (/[\u4e00-\u9fff]/.test(inner)) return false;
  if (/[A-Za-z]{2,}/.test(inner)) return false;
  if (/^\d+(?:[./:-]\d+)*$/.test(inner.trim())) return false;
  // Must contain at least one symbol / non-ASCII face glyph / punctuation.
  return /[^A-Za-z0-9\s]/.test(inner);
}

/**
 * Strips leading/trailing kaomoji faces, decorative emojis, and redundant whitespace
 * without damaging meaningful filenames, paths, or CJK/ASCII prose.
 */
export function stripDecorativeNoise(raw: string): string {
  if (!raw) return "";
  let text = raw.replace(/\r\n?/g, " ").replace(/\s+/g, " ").trim();
  if (!text) return "";

  for (let pass = 0; pass < 5; pass += 1) {
    const prev = text;
    text = text.replace(LEADING_DECORATION_RE, "").trim();
    text = text.replace(LEADING_KAOMOJI_BARE_RE, "").trim();

    const parenMatch = text.match(LEADING_KAOMOJI_PAREN_RE);
    if (parenMatch) {
      const full = parenMatch[0];
      const openIdx = full.search(/[(（ʕ]/u);
      const closeIdx = Math.max(full.lastIndexOf(")"), full.lastIndexOf("）"), full.lastIndexOf("ʔ"));
      if (openIdx >= 0 && closeIdx > openIdx) {
        const inner = full.slice(openIdx + 1, closeIdx);
        if (isKaomojiInner(inner)) {
          text = text.slice(full.length).trim();
        }
      }
    }

    text = text.replace(TRAILING_DECORATION_RE, "").trim();
    if (text === prev) break;
  }

  return text;
}

/** Returns true when a trace message carries only filler thinking chatter. */
export function isFillerThinkingText(raw: string): boolean {
  const cleaned = stripDecorativeNoise(raw)
    .replace(/(?:\.{2,}|…+|。+|!+|！+|\?+|？+|:+|：+)$/g, "")
    .trim();
  if (!cleaned) return true;
  return FILLER_THINKING_RE.test(cleaned);
}

function unquoteArg(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function truncateText(text: string, maxChars: number): string {
  const chars = Array.from(text.trim());
  if (chars.length <= maxChars) return text.trim();
  return `${chars.slice(0, Math.max(1, maxChars - 1)).join("").trimEnd()}…`;
}

interface ParsedBatch {
  setNumber: number;
  done: number;
  total: number;
  totalCalls: number;
  verb: string;
  detail: string;
  batchKey: string;
}

/**
 * Parses parallel batch progress such as:
 *   `🔀 [set 1 · 3/3] read_file, read_file, read_file`
 * into `{ verb: "并行调用 3 项", detail: "read_file ×3", ... }`.
 */
export function parseBatchTrace(raw: string): ParsedBatch | null {
  const cleaned = stripDecorativeNoise(raw);
  const match = cleaned.match(BATCH_TRACE_RE);
  if (!match) return null;

  const setNumber = Number(match[1]);
  const done = Number(match[2]);
  const total = Number(match[3]);
  const rawNames = match[4]
    .split(/[,，、]/)
    .map((part) => part.trim())
    .filter(Boolean);

  if (rawNames.length === 0) return null;

  const counts = new Map<string, number>();
  for (const name of rawNames) {
    const label = toolDisplayLabel(name);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }

  const detail = Array.from(counts.entries())
    .map(([label, count]) => (count > 1 || counts.size === 1 ? `${label} ×${count}` : label))
    .join(" · ");

  return {
    setNumber,
    done,
    total,
    totalCalls: rawNames.length,
    verb: `并行调用 ${rawNames.length} 项`,
    detail,
    batchKey: `set:${setNumber}`,
  };
}

interface ToolSemantics {
  category: SubagentTraceCategory;
  verb: string;
  liveVerb: string;
}

function normalizeToolKey(name: string): string {
  return name.trim().toLowerCase().replace(/[\s-]+/g, "_");
}

function resolveToolSemantics(rawName: string): ToolSemantics {
  const key = normalizeToolKey(rawName);
  if (key === "read_file" || key === "file_read" || key === "read" || key === "view" || key === "cat") {
    return { category: "read", verb: "读取", liveVerb: "正在读取" };
  }
  if (key === "list_dir" || key === "ls" || key === "list_files") {
    return { category: "read", verb: "浏览目录", liveVerb: "正在浏览目录" };
  }
  if (key === "write_file" || key === "file_write" || key === "create_file") {
    return { category: "edit", verb: "写入", liveVerb: "正在写入" };
  }
  if (
    key === "patch" ||
    key === "apply_patch" ||
    key === "edit" ||
    key === "edit_file" ||
    key === "str_replace" ||
    key === "multi_edit"
  ) {
    return { category: "edit", verb: "修改", liveVerb: "正在修改" };
  }
  if (key === "terminal" || key === "bash" || key === "shell" || key === "command" || key === "process") {
    return { category: "terminal", verb: "执行", liveVerb: "正在执行" };
  }
  if (key === "execute_code" || key === "python" || key === "code_interpreter") {
    return { category: "terminal", verb: "运行代码", liveVerb: "正在运行代码" };
  }
  if (key === "web_search") {
    return { category: "search", verb: "网页搜索", liveVerb: "正在搜索" };
  }
  if (/(^|_)(search|grep|glob|find)(_|$)/.test(key)) {
    return { category: "search", verb: "搜索", liveVerb: "正在搜索" };
  }
  if (key === "web_fetch" || key === "web_extract" || key === "fetch" || key === "fetch_url") {
    return { category: "web", verb: "抓取网页", liveVerb: "正在抓取网页" };
  }
  if (key === "browser" || key.startsWith("browser_")) {
    return { category: "browser", verb: "浏览器", liveVerb: "正在操作浏览器" };
  }
  if (key === "memory" || key.includes("memory")) {
    return { category: "memory", verb: "记忆", liveVerb: "正在更新记忆" };
  }
  if (key.startsWith("skill")) {
    return { category: "skill", verb: "技能", liveVerb: "正在调用技能" };
  }
  if (key === "todo" || key.startsWith("todo_")) {
    return { category: "todo", verb: "待办", liveVerb: "正在更新待办" };
  }
  if (key === "delegate_task" || key === "spawn_agent" || key === "send_message") {
    return { category: "agent", verb: "委派", liveVerb: "正在委派" };
  }
  const catalog = lookupToolCatalog(rawName);
  if (catalog.known) {
    return { category: "tool", verb: catalog.label, liveVerb: catalog.singleRunning };
  }
  const readable = rawName.trim().replace(/[_-]+/g, " ") || "工具";
  return { category: "tool", verb: readable, liveVerb: `正在调用 ${readable}` };
}

interface ParsedToolCall {
  category: SubagentTraceCategory;
  verb: string;
  liveVerb: string;
  detail?: string;
}

export function parseToolTrace(raw: string): ParsedToolCall | null {
  const cleaned = stripDecorativeNoise(raw);
  if (!cleaned) return null;
  const match = cleaned.match(TOOL_CALL_RE);
  if (!match) return null;

  const rawName = match[1]?.trim() ?? "";
  if (!rawName) return null;
  const detail = match[2] !== undefined ? unquoteArg(match[2]) : undefined;
  const semantics = resolveToolSemantics(rawName);
  return {
    category: semantics.category,
    verb: semantics.verb,
    liveVerb: semantics.liveVerb,
    detail: detail || undefined,
  };
}

function pushTraceItem(items: SubagentTraceItem[], next: Omit<SubagentTraceItem, "repeatCount">) {
  const prev = items.at(-1);
  if (prev && next.batchKey && prev.batchKey === next.batchKey && prev.isError === next.isError) {
    items[items.length - 1] = { ...next, repeatCount: prev.repeatCount };
    return;
  }
  if (
    prev &&
    !next.batchKey &&
    !prev.batchKey &&
    prev.category === next.category &&
    prev.verb === next.verb &&
    prev.detail === next.detail &&
    prev.isError === next.isError
  ) {
    items[items.length - 1] = {
      ...prev,
      at: next.at,
      repeatCount: prev.repeatCount + 1,
    };
    return;
  }
  items.push({ ...next, repeatCount: 1 });
}

function resolveLiveActivity(
  stream: readonly SubagentStreamEntry[],
  status: SubagentStatus,
  currentTool?: string,
): SubagentLiveActivity | null {
  if (status === "queued") {
    return { kind: "queued", text: "排队等待启动…" };
  }
  if (status !== "running") return null;

  const last = stream.at(-1);
  if (last) {
    if (last.kind === "thinking") {
      const cleaned = stripDecorativeNoise(stripMarkdownPreview(last.text));
      if (!isFillerThinkingText(cleaned) && cleaned.length >= 4) {
        return { kind: "thinking", text: `正在思考 · ${truncateText(cleaned, 44)}` };
      }
      return { kind: "thinking", text: "正在思考下一步…" };
    }

    const batch = parseBatchTrace(last.text);
    if (batch) {
      return {
        kind: "tool",
        text: `正在${batch.verb} · ${truncateText(batch.detail, 36)}…`,
      };
    }

    if (last.kind === "tool") {
      const tool = parseToolTrace(last.text);
      if (tool) {
        return {
          kind: "tool",
          text: tool.detail
            ? `${tool.liveVerb} ${truncateText(tool.detail, 40)}…`
            : `${tool.liveVerb}…`,
        };
      }
    }

    if (last.kind === "progress") {
      const cleaned = stripDecorativeNoise(stripMarkdownPreview(last.text));
      if (isFillerThinkingText(cleaned)) {
        return { kind: "thinking", text: "正在思考下一步…" };
      }
      const tool = parseToolTrace(cleaned);
      if (tool && tool.category !== "tool") {
        return {
          kind: "tool",
          text: tool.detail
            ? `${tool.liveVerb} ${truncateText(tool.detail, 40)}…`
            : `${tool.liveVerb}…`,
        };
      }
      if (cleaned) {
        return { kind: "thinking", text: truncateText(cleaned, 48) };
      }
    }
  }

  if (currentTool) {
    const semantics = resolveToolSemantics(currentTool);
    return { kind: "tool", text: `${semantics.liveVerb}…` };
  }

  return { kind: "thinking", text: "正在思考下一步…" };
}

/**
 * Cleans and structures a subagent's raw stream:
 * - Drops kaomoji / emoji / filler English thinking chatter (`reasoning...`, `musing...`, `mulling...`)
 * - Formats `[set N · X/Y]` batches and `Read File("...")` calls into concise Chinese trace rows
 * - Collapses consecutive identical steps and adjacent updates to the same batch set
 * - Synthesizes a single bottom live-activity status line while running
 */
export function prepareSubagentTrace(
  stream: readonly SubagentStreamEntry[],
  status: SubagentStatus,
  currentTool?: string,
): PreparedSubagentTrace {
  const items: SubagentTraceItem[] = [];
  const summaries: SubagentStreamEntry[] = [];

  stream.forEach((entry, index) => {
    if (entry.kind === "summary") {
      const cleaned = formatSubagentSummary(entry.text);
      if (cleaned) summaries.push({ ...entry, text: cleaned });
      return;
    }

    // Thinking lines never spam historical traces; the latest thinking state is
    // represented by the single bottom live-activity indicator while running.
    if (entry.kind === "thinking") {
      return;
    }

    const batch = parseBatchTrace(entry.text);
    if (batch) {
      pushTraceItem(items, {
        id: `batch:${batch.setNumber}:${entry.at}:${index}`,
        at: entry.at,
        category: "batch",
        verb: batch.verb,
        detail: batch.detail,
        isError: entry.isError,
        batchKey: batch.batchKey,
      });
      return;
    }

    if (entry.kind === "tool") {
      const cleaned = stripDecorativeNoise(entry.text);
      if (!cleaned || isFillerThinkingText(cleaned)) return;
      const parsed = parseToolTrace(cleaned);
      if (parsed) {
        pushTraceItem(items, {
          id: `tool:${entry.at}:${index}`,
          at: entry.at,
          category: parsed.category,
          verb: parsed.verb,
          detail: parsed.detail,
          isError: entry.isError,
        });
      } else {
        pushTraceItem(items, {
          id: `tool:${entry.at}:${index}`,
          at: entry.at,
          category: "tool",
          verb: "调用",
          detail: cleaned,
          isError: entry.isError,
        });
      }
      return;
    }

    // `progress` entries: keep only real informative milestones, drop thinking chatter.
    const cleaned = stripDecorativeNoise(stripMarkdownPreview(entry.text));
    if (!cleaned || isFillerThinkingText(cleaned)) return;

    const maybeTool = parseToolTrace(cleaned);
    if (maybeTool && maybeTool.category !== "tool") {
      pushTraceItem(items, {
        id: `prog-tool:${entry.at}:${index}`,
        at: entry.at,
        category: maybeTool.category,
        verb: maybeTool.verb,
        detail: maybeTool.detail,
        isError: entry.isError,
      });
      return;
    }

    pushTraceItem(items, {
      id: `prog:${entry.at}:${index}`,
      at: entry.at,
      category: "progress",
      verb: "进展",
      detail: cleaned,
      isError: entry.isError,
    });
  });

  return {
    items,
    summaries,
    live: resolveLiveActivity(stream, status, currentTool),
  };
}

/**
 * Compacts noisy quantization/provider model identifiers for the single-line card
 * metadata bar while preserving short canonical IDs (e.g. `deepseek-v4-flash`).
 */
export function formatSubagentModelName(model: string | null | undefined): string {
  if (!model) return "";
  const raw = model.trim();
  if (!raw) return "";

  const base = raw
    .replace(/^(?:[^/]+\/)+/, "")
    .replace(/-\d{8}$/, "")
    .replace(/-latest$/i, "")
    .replace(/-preview$/i, "");
  if (!base) return raw;

  const lower = base.toLowerCase();
  const hasNoisySuffix =
    /(?:abliterated|gguf|mlx|4bit|8bit|fp8|bf16|int4|int8|q[2-8]_[a-z0-9_]+|ud[-_]q|instruct|awq|gptq|exl2)/i.test(
      base,
    ) || base.length > 24;

  if (!hasNoisySuffix) {
    return base;
  }

  const qwen = lower.match(/qwen(\d+(?:\.\d+)?)(?:[-_](?:coder|vl|omni|math|max|plus|turbo))?(?:[-_](\d+(?:\.\d+)?b))?/);
  if (qwen) {
    return `Qwen${qwen[1]}${qwen[2] ? `-${qwen[2].toUpperCase()}` : ""}`;
  }

  const claude = lower.match(/claude-(opus|sonnet|haiku)-(\d+)(?:[.-](\d+))?/);
  if (claude) {
    const tier = claude[1][0]!.toUpperCase() + claude[1].slice(1);
    return claude[3] ? `Claude ${tier} ${claude[2]}.${claude[3]}` : `Claude ${tier} ${claude[2]}`;
  }

  const deepseek = lower.match(/deepseek[-_](v\d+(?:\.\d+)?|r\d+)(?:[-_](flash|pro|lite|chat|reasoner))?/);
  if (deepseek) {
    const ver = deepseek[1].toUpperCase();
    const variant = deepseek[2] ? ` ${deepseek[2][0]!.toUpperCase()}${deepseek[2].slice(1)}` : "";
    return `DeepSeek ${ver}${variant}`;
  }

  const llama = lower.match(/llama[-_]?(\d+(?:\.\d+)?)(?:[-_](\d+b))?/);
  if (llama) {
    return `Llama ${llama[1]}${llama[2] ? `-${llama[2].toUpperCase()}` : ""}`;
  }

  const gemini = lower.match(/gemini[-_](\d+(?:\.\d+)?)(?:[-_](pro|flash|neon))?/);
  if (gemini) {
    const tier = gemini[2] ? ` ${gemini[2][0]!.toUpperCase()}${gemini[2].slice(1)}` : "";
    return `Gemini ${gemini[1]}${tier}`;
  }

  const stripped = base
    .replace(/[-_](?:abliterated|uncensored|instruct|chat|it|gguf|mlx|fp8|bf16|awq|gptq|exl2|ud|q\d+_[a-z0-9_]+|4bit|8bit)/gi, "")
    .replace(/[-_]{2,}/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "");

  const candidate = stripped || base;
  return candidate.length > 22 ? `${candidate.slice(0, 21)}…` : candidate;
}

/** Estimates whether a goal will exceed the 2-line card title clamp. */
export function isLongSubagentGoal(goal: string): boolean {
  const trimmed = goal.trim();
  if (!trimmed) return false;
  const lines = trimmed.split(/\r?\n/).filter(Boolean);
  if (lines.length > 2) return true;

  let visualUnits = 0;
  for (const ch of trimmed) {
    visualUnits += /[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/.test(ch) ? 2 : 1;
    if (visualUnits > LONG_GOAL_VISUAL_THRESHOLD) return true;
  }
  return false;
}

export function formatSubagentDuration(seconds: number | undefined): string {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return "";
  const total = Math.round(seconds);
  if (total < 60) return `${total}s`;
  const m = Math.floor(total / 60);
  const sec = total % 60;
  if (m < 60) return `${m}分${sec.toString().padStart(2, "0")}秒`;
  const h = Math.floor(m / 60);
  const remM = m % 60;
  return `${h}时${remM.toString().padStart(2, "0")}分`;
}

export function formatSubagentAge(updatedAt: number, now: number): string {
  const sec = Math.max(0, Math.round((now - updatedAt) / 1000));
  if (sec < 5) return "刚刚";
  if (sec < 60) return `${sec} 秒前`;
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m} 分钟前`;
  return `${Math.floor(m / 60)} 小时前`;
}
