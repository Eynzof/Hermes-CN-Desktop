// 单行预览摘要 Markdown 清洗工具：把标题、粗斜体、删除线、行内代码、链接、
// 图片、引用、列表和多余换行（含后端截断导致的未闭合标记）洗成干净自然的单行文本。

const FENCE_LINE_RE = /^[ \t]{0,3}(?:`{3,}|~{3,})[^\n]*$/;
const HR_LINE_RE = /^[ \t]{0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const TABLE_SEPARATOR_RE = /^[ \t]*\|?(?:[ \t]*:?-{2,}:?[ \t]*\|)+[ \t]*:?-{2,}:?[ \t]*\|?[ \t]*$/;
const REF_LINK_DEF_RE = /^[ \t]{0,3}\[[^\]]+\]:[ \t]+\S+(?:[ \t]+(?:"[^"]*"|'[^']*'|\([^)]*\)))?[ \t]*$/;

// 桌面端发信前注入的 `[Hermes UI Workspace]...[/Hermes UI Workspace]` 系统上下文块，
// 含旧版 Core 在 80 字符处截断留下的未闭合残段，以及异常缺失首 `[` 的残留前缀。
const HERMES_UI_WORKSPACE_COMPLETE_RE =
  /\[Hermes UI Workspace\][\s\S]*?\[\/Hermes UI Workspace\]/gi;
const HERMES_UI_WORKSPACE_MISSING_OPEN_COMPLETE_RE =
  /^\s*Hermes UI Workspace\][\s\S]*?\[\/Hermes UI Workspace\]/i;
const HERMES_UI_WORKSPACE_TRUNCATED_RE =
  /\[Hermes UI Workspace\][\s\S]*$/i;
const HERMES_UI_WORKSPACE_MISSING_OPEN_TRUNCATED_RE =
  /^\s*Hermes UI Workspace\](?:\s*(?:workspace\b|instruction\b|\.{3}|…|$)[\s\S]*|\s+[a-z]{1,9}(?:\.{3}|…)$)/i;

function stripHermesUiWorkspaceBlocks(text: string): string {
  return text
    .replace(HERMES_UI_WORKSPACE_COMPLETE_RE, " ")
    .replace(HERMES_UI_WORKSPACE_MISSING_OPEN_COMPLETE_RE, " ")
    .replace(HERMES_UI_WORKSPACE_TRUNCATED_RE, "")
    .replace(HERMES_UI_WORKSPACE_MISSING_OPEN_TRUNCATED_RE, "");
}

function cleanMarkdownLine(line: string): string {
  const trimmed = line.trim();
  if (!trimmed) return "";
  if (FENCE_LINE_RE.test(trimmed)) return "";
  if (HR_LINE_RE.test(trimmed)) return "";
  if (TABLE_SEPARATOR_RE.test(trimmed)) return "";
  if (REF_LINK_DEF_RE.test(trimmed)) return "";

  let next = line;

  // 嵌套引用前缀：> > 文本
  next = next.replace(/^[ \t]*(?:>[ \t]*)+/, "");
  // ATX 标题：### 标题 ###
  next = next.replace(/^[ \t]*#{1,6}[ \t]+/, "");
  next = next.replace(/[ \t]+#+[ \t]*$/, "");
  // 任务列表与无序/有序列表前缀
  next = next.replace(/^[ \t]*[-*+][ \t]+\[[ xX]\][ \t]+/, "");
  next = next.replace(/^[ \t]*[-*+][ \t]+/, "");
  next = next.replace(/^[ \t]*\d+[.)][ \t]+/, "");

  // Markdown 表格数据行：| 维度 | 本地 | 云端 | → 维度 · 本地 · 云端
  const pipeTrimmed = next.trim();
  if (pipeTrimmed.startsWith("|") && pipeTrimmed.endsWith("|") && pipeTrimmed.length > 2) {
    const cells = pipeTrimmed
      .slice(1, -1)
      .split("|")
      .map((cell) => cell.trim())
      .filter(Boolean);
    next = cells.join(" · ");
  }

  return next.trim();
}

function cleanInlineMarkdown(text: string): string {
  let next = text;

  // 图片：完整语法、引用语法、或后端截断的半截图片语法 → [图片]
  next = next.replace(/!\[[^\]\n]*\]\([^)\n]*\)/g, "[图片]");
  next = next.replace(/!\[[^\]\n]*\]\[[^\]\n]*\]/g, "[图片]");
  next = next.replace(/!\[[^\]\n]*\]\([^)\n]*(?:\.{3}|…)?$/g, "[图片]");

  // 链接：完整语法、引用语法、或后端截断的半截链接语法 → label
  next = next.replace(/\[([^\]\n]+)\]\([^)\n]*\)/g, "$1");
  next = next.replace(/\[([^\]\n]+)\]\[[^\]\n]*\]/g, "$1");
  next = next.replace(/\[([^\]\n]+)\]\([^)\n]*(?:\.{3}|…)?$/g, "$1");
  next = next.replace(/<(https?:\/\/[^>\s]+)>/g, "$1");

  // 常见行内 HTML 标签（<small> / <span> / <mark> / <br> 等）
  next = next.replace(/<\/?[a-zA-Z][a-zA-Z0-9-]*(?:\s[^>\n]*)?\/?>/g, "");

  // 行内代码（双反引号与单反引号）
  next = next.replace(/``([^`\n]+)``/g, "$1");
  next = next.replace(/`([^`\n]+)`/g, "$1");

  // 迭代剥离粗斜体 / 粗体 / 斜体 / 删除线（兼容嵌套，如 **_文本_**）
  for (let pass = 0; pass < 3; pass += 1) {
    const prev = next;
    next = next.replace(/~~([^~\n]+?)~~/g, "$1");
    next = next.replace(/\*\*\*([^*\n]+?)\*\*\*/g, "$1");
    next = next.replace(/(?<![\w])___([^_\n]+?)___(?![\w])/g, "$1");
    next = next.replace(/\*\*([^*\n]+?)\*\*/g, "$1");
    next = next.replace(/(?<![\w])__([^_\n]+?)__(?![\w])/g, "$1");
    // 单星号/单下划线：避免误伤 2 * 3 * 4 与 snake_case_name
    next = next.replace(/\*([^\s*](?:[^*\n]*?[^\s*])?)\*/g, "$1");
    next = next.replace(/(?<![\w])_([^\s_](?:[^_\n]*?[^\s_])?)_(?![\w])/g, "$1");
    if (next === prev) break;
  }

  // 反斜杠转义标点
  next = next.replace(/\\([\\`*_{}[\]()#+\-.!|>~])/g, "$1");

  // 兜底清洗后端截断遗留的未闭合 Markdown 标记（如 "**研发组月度订阅审..."、
  // "**核心判断：6 人试..."、"归档完成：**《Q1..."、"核心判断**..."）
  next = next.replace(/^(?:\*{1,3}|_{2,3}|~~|`{1,3})(?=\S)/, "");
  next = next.replace(/(?<!\w)(?:\*{2,3}|~~)(?=\S)/g, "");
  next = next.replace(/(^|\s)_{2,3}(?=\S)/g, "$1");
  next = next.replace(/(?<=\S)(?:\*{2,3}|_{2,3}|~~)(?=(\.{3}|…)?(\s|$))/g, "");
  next = next.replace(/^`+/, "").replace(/`+(?=(\.{3}|…)?$)/, "");
  // 截断末尾残留的单星号（如 "标题*..."）
  next = next.replace(/(?<=\S)\*(?=(\.{3}|…)$)/, "");

  return next;
}

/**
 * 将可能包含 Markdown 标记的文本清洗为干净自然的单行摘要。
 * 传入 `maxLength` 时按字符数安全截断并追加 `…`。
 */
export function stripMarkdownPreview(
  raw: string | null | undefined,
  maxLength?: number,
): string {
  if (!raw) return "";
  const normalized = stripHermesUiWorkspaceBlocks(raw.replace(/\r\n?/g, "\n"));
  const lines = normalized
    .split("\n")
    .map(cleanMarkdownLine)
    .filter(Boolean);

  if (lines.length === 0) return "";

  const joined = cleanInlineMarkdown(lines.join(" "))
    .replace(/\s+/g, " ")
    .trim();

  if (!joined) return "";
  if (maxLength === undefined || maxLength <= 0) return joined;

  const chars = Array.from(joined);
  if (chars.length <= maxLength) return joined;
  return `${chars.slice(0, maxLength).join("").trimEnd()}…`;
}
