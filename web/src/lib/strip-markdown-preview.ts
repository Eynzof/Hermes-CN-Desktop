// 单行预览摘要 Markdown 清洗工具：把标题、粗斜体、删除线、行内代码、链接、
// 图片、引用、列表和多余换行（含后端截断导致的未闭合标记）洗成干净自然的单行文本。

const FENCE_LINE_RE = /^[ \t]{0,3}(?:`{3,}|~{3,})[^\n]*$/;
const HR_LINE_RE = /^[ \t]{0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const TABLE_SEPARATOR_RE = /^[ \t]*\|?(?:[ \t]*:?-{2,}:?[ \t]*\|)+[ \t]*:?-{2,}:?[ \t]*\|?[ \t]*$/;
const REF_LINK_DEF_RE = /^[ \t]{0,3}\[[^\]]+\]:[ \t]+\S+(?:[ \t]+(?:"[^"]*"|'[^']*'|\([^)]*\)))?[ \t]*$/;

// 桌面端发信前注入的 `[Hermes UI Workspace]...[/Hermes UI Workspace]` 与
// `[Hermes UI Image]...[/Hermes UI Image]` 协议上下文块（含截断未闭合与缺首 `[` 残段）。
// 全部采用严格 O(N) 单调线性扫描，避免未闭合/超长空格输入触发二次回溯，同时保留讨论该标签的正常正文。
const WORKSPACE_OPEN_TAG = "[hermes ui workspace]";
const WORKSPACE_MISSING_OPEN_TAG = "hermes ui workspace]";
const WORKSPACE_CLOSE_TAG = "[/hermes ui workspace]";
const IMAGE_OPEN_TAG = "[hermes ui image]";
const IMAGE_MISSING_OPEN_TAG = "hermes ui image]";
const IMAGE_CLOSE_TAG = "[/hermes ui image]";

const IMAGE_FALLBACK_PREAMBLE_RE =
  /\[The user attached an image[^\[\]]*\](?:\s*\[(?:If you need a closer look,? use|You can examine it with) vision_analyze (?:with |using )?image_url: [^\[\]\n]+\])?/gi;
const IMAGE_ATTACHED_AT_RE = /\[Image attached at: [^\[\]\n]+\]/gi;
const IMAGE_DIRECTIVE_LINE_RE = /^[ \t]*@image:(?:`[^`\n]+`|"[^"\n]+"|'[^'\n]+'|\S+)[ \t]*$/gm;
const SCREENSHOT_PLACEHOLDER_LINE_RE = /^[ \t]*\[screenshot\][ \t]*$/gm;

function isWhitespaceChar(ch: string | undefined): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f" || ch === "\v";
}

/**
 * 严格 1:1 保持 UTF-16 长度不变的 ASCII 小写转换（仅将 `0x41..0x5A` 转为 `0x61..0x7A`）。
 * 避免 `String.prototype.toLowerCase()` 对变长 Unicode 字符（如 `İ` U+0130 -> `i\u0307`）展开
 * 导致 `lower` 与原文下标错位。
 */
function toAsciiLower(value: string): string {
  const len = value.length;
  let firstUpper = -1;
  for (let i = 0; i < len; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0x41 && code <= 0x5a) {
      firstUpper = i;
      break;
    }
  }
  if (firstUpper === -1) return value;

  const chunkSize = 8192;
  const buf = new Uint16Array(Math.min(len - firstUpper, chunkSize));
  const chunks: string[] = firstUpper > 0 ? [value.slice(0, firstUpper)] : [];
  let pos = firstUpper;
  while (pos < len) {
    const count = Math.min(chunkSize, len - pos);
    for (let i = 0; i < count; i += 1) {
      const code = value.charCodeAt(pos + i);
      buf[i] = code >= 0x41 && code <= 0x5a ? code | 0x20 : code;
    }
    chunks.push(
      String.fromCharCode(...(count === buf.length ? buf : buf.subarray(0, count))),
    );
    pos += count;
  }
  return chunks.join("");
}

function skipWhitespace(text: string, start: number, end: number = text.length): number {
  let i = start;
  while (i < end && isWhitespaceChar(text[i])) i += 1;
  return i;
}

function findTrimmedEnd(text: string): number {
  let end = text.length;
  while (end > 0 && isWhitespaceChar(text[end - 1])) end -= 1;
  return end;
}

function hasNonWhitespaceRange(text: string, start: number, end: number): boolean {
  for (let i = start; i < end; i += 1) {
    if (!isWhitespaceChar(text[i])) return true;
  }
  return false;
}

function stripTrailingEllipsis(value: string): string {
  let end = value.length;
  while (end > 0) {
    if (value[end - 1] === "…") {
      end -= 1;
    } else if (
      end >= 3 &&
      value[end - 1] === "." &&
      value[end - 2] === "." &&
      value[end - 3] === "."
    ) {
      end -= 3;
    } else {
      break;
    }
  }
  return value.slice(0, end);
}

function isEllipsisOnlyRange(value: string, start: number, end: number): boolean {
  if (start >= end) return false;
  let hasEllipsis = false;
  for (let i = start; i < end; i += 1) {
    const ch = value[i]!;
    if (ch === "…") {
      hasEllipsis = true;
    } else if (ch === ".") {
      if (i + 1 < end && value[i + 1] === ".") hasEllipsis = true;
    } else if (!isWhitespaceChar(ch)) {
      return false;
    }
  }
  return hasEllipsis;
}

function isNumberedSuffixOrEmpty(text: string, start: number, trimmedEnd: number): boolean {
  if (start >= trimmedEnd) return true;
  if (text[start] === "#") {
    let i = start + 1;
    while (i < trimmedEnd && text[i]! >= "0" && text[i]! <= "9") i += 1;
    if (i > start + 1) {
      const afterDigits = skipWhitespace(text, i, trimmedEnd);
      return afterDigits >= trimmedEnd || isEllipsisOnlyRange(text, afterDigits, trimmedEnd);
    }
  }
  return isEllipsisOnlyRange(text, start, trimmedEnd);
}

function isTruncatedWorkspaceTail(
  text: string,
  lower: string,
  bodyStart: number,
  trimmedEnd: number,
  hasPrecedingContent: boolean,
): boolean {
  if (bodyStart >= trimmedEnd) return !hasPrecedingContent;
  const start = skipWhitespace(text, bodyStart, trimmedEnd);
  if (start >= trimmedEnd) return !hasPrecedingContent;
  if (lower.startsWith("workspace", start) || lower.startsWith("instruction", start)) {
    return true;
  }
  if (!hasPrecedingContent && isNumberedSuffixOrEmpty(text, start, trimmedEnd)) {
    return true;
  }
  if (trimmedEnd - start > 16) return false;
  const tail = lower.slice(start, trimmedEnd);
  if (isEllipsisOnlyRange(tail, 0, tail.length)) return true;
  const core = stripTrailingEllipsis(tail);
  return core.length > 0 && ("workspace=".startsWith(core) || "instruction=".startsWith(core));
}

function isTruncatedImageTail(
  text: string,
  lower: string,
  bodyStart: number,
  trimmedEnd: number,
  hasPrecedingContent: boolean,
): boolean {
  if (bodyStart >= trimmedEnd) return !hasPrecedingContent;
  const start = skipWhitespace(text, bodyStart, trimmedEnd);
  if (start >= trimmedEnd) return !hasPrecedingContent;
  if (lower.startsWith("name=", start) || lower.startsWith("description:", start)) {
    return true;
  }
  if (!hasPrecedingContent && isNumberedSuffixOrEmpty(text, start, trimmedEnd)) {
    return true;
  }
  if (trimmedEnd - start > 16) return false;
  const tail = lower.slice(start, trimmedEnd);
  if (isEllipsisOnlyRange(tail, 0, tail.length)) return true;
  const core = stripTrailingEllipsis(tail);
  return core.length > 0 && "name=".startsWith(core);
}

function stripHermesUiProtocolBlocks(normalized: string): string {
  const lower = toAsciiLower(normalized);
  const trimmedEnd = findTrimmedEnd(normalized);
  const firstNonWs = skipWhitespace(normalized, 0, trimmedEnd);
  if (firstNonWs >= trimmedEnd) return "";

  const parts: string[] = [];
  let pos = 0;
  let hasVisiblePrefix = false;
  let hadWorkspaceBlock = false;
  let hadImageBlock = false;

  // 1. 缺失首 `[` 的行首残留前缀（`Hermes UI Workspace]...` / `Hermes UI Image]...`）。
  if (lower.startsWith(WORKSPACE_MISSING_OPEN_TAG, firstNonWs)) {
    const bodyStart = firstNonWs + WORKSPACE_MISSING_OPEN_TAG.length;
    const closeIdx = lower.indexOf(WORKSPACE_CLOSE_TAG, bodyStart);
    if (closeIdx !== -1) {
      hadWorkspaceBlock = true;
      parts.push("\n");
      pos = closeIdx + WORKSPACE_CLOSE_TAG.length;
    } else if (isTruncatedWorkspaceTail(normalized, lower, bodyStart, trimmedEnd, false)) {
      hadWorkspaceBlock = true;
      pos = normalized.length;
    }
  } else if (lower.startsWith(IMAGE_MISSING_OPEN_TAG, firstNonWs)) {
    const bodyStart = firstNonWs + IMAGE_MISSING_OPEN_TAG.length;
    const closeIdx = lower.indexOf(IMAGE_CLOSE_TAG, bodyStart);
    if (closeIdx !== -1) {
      hadImageBlock = true;
      parts.push("\n");
      pos = closeIdx + IMAGE_CLOSE_TAG.length;
    } else if (isTruncatedImageTail(normalized, lower, bodyStart, trimmedEnd, false)) {
      hadImageBlock = true;
      pos = normalized.length;
    }
  }

  // 2. 严格 O(N) 单调指针配对 `[Hermes UI Workspace]` 与 `[Hermes UI Image]`。
  let nextWsOpen = pos < normalized.length ? lower.indexOf(WORKSPACE_OPEN_TAG, pos) : -1;
  let nextWsClose = pos < normalized.length ? lower.indexOf(WORKSPACE_CLOSE_TAG, pos) : -1;
  let nextImgOpen = pos < normalized.length ? lower.indexOf(IMAGE_OPEN_TAG, pos) : -1;
  let nextImgClose = pos < normalized.length ? lower.indexOf(IMAGE_CLOSE_TAG, pos) : -1;

  while (nextWsOpen !== -1 || nextImgOpen !== -1) {
    if (nextWsOpen !== -1 && nextWsOpen < pos) {
      nextWsOpen = lower.indexOf(WORKSPACE_OPEN_TAG, pos);
      continue;
    }
    if (nextImgOpen !== -1 && nextImgOpen < pos) {
      nextImgOpen = lower.indexOf(IMAGE_OPEN_TAG, pos);
      continue;
    }

    const isWorkspace =
      nextWsOpen !== -1 && (nextImgOpen === -1 || nextWsOpen < nextImgOpen);
    const openIdx = isWorkspace ? nextWsOpen : nextImgOpen;
    const openLen = isWorkspace ? WORKSPACE_OPEN_TAG.length : IMAGE_OPEN_TAG.length;
    const closeTag = isWorkspace ? WORKSPACE_CLOSE_TAG : IMAGE_CLOSE_TAG;
    const openTag = isWorkspace ? WORKSPACE_OPEN_TAG : IMAGE_OPEN_TAG;

    if (openIdx > pos) {
      parts.push(normalized.slice(pos, openIdx));
      if (!hasVisiblePrefix && hasNonWhitespaceRange(normalized, pos, openIdx)) {
        hasVisiblePrefix = true;
      }
    }

    const bodyStart = openIdx + openLen;
    let closeIdx = isWorkspace ? nextWsClose : nextImgClose;
    if (closeIdx !== -1 && closeIdx < bodyStart) {
      closeIdx = lower.indexOf(closeTag, bodyStart);
      if (isWorkspace) nextWsClose = closeIdx;
      else nextImgClose = closeIdx;
    }
    const followingOpen = lower.indexOf(openTag, bodyStart);

    if (closeIdx !== -1) {
      // 若同类型开标签在闭合标签前再次出现，且首个开标签后不以协议字段开头，则保留首个字面文本。
      if (followingOpen !== -1 && followingOpen < closeIdx) {
        const afterFirst = skipWhitespace(normalized, bodyStart, closeIdx);
        const looksLikeProtocol = isWorkspace
          ? lower.startsWith("workspace", afterFirst) || lower.startsWith("instruction", afterFirst)
          : lower.startsWith("name=", afterFirst) || lower.startsWith("description:", afterFirst);
        if (!looksLikeProtocol) {
          parts.push(normalized.slice(openIdx, bodyStart));
          hasVisiblePrefix = true;
          pos = bodyStart;
          if (isWorkspace) nextWsOpen = followingOpen;
          else nextImgOpen = followingOpen;
          continue;
        }
      }
      if (isWorkspace) hadWorkspaceBlock = true;
      else hadImageBlock = true;
      parts.push("\n");
      pos = closeIdx + closeTag.length;
      if (isWorkspace) nextWsOpen = lower.indexOf(WORKSPACE_OPEN_TAG, pos);
      else nextImgOpen = lower.indexOf(IMAGE_OPEN_TAG, pos);
      continue;
    }

    // 无后续闭合标签：仅满足截断协议块守卫时剥离到串尾，否则保留普通正文中的字面标签。
    const isTruncated = isWorkspace
      ? isTruncatedWorkspaceTail(normalized, lower, bodyStart, trimmedEnd, hasVisiblePrefix)
      : isTruncatedImageTail(normalized, lower, bodyStart, trimmedEnd, hasVisiblePrefix);

    if (isTruncated) {
      if (isWorkspace) hadWorkspaceBlock = true;
      else hadImageBlock = true;
      pos = normalized.length;
      break;
    }

    parts.push(normalized.slice(openIdx, bodyStart));
    hasVisiblePrefix = true;
    pos = bodyStart;
    if (isWorkspace) nextWsOpen = followingOpen;
    else nextImgOpen = followingOpen;
  }

  if (!hadWorkspaceBlock && !hadImageBlock) return normalized;

  if (pos < normalized.length) {
    parts.push(normalized.slice(pos));
  }

  let text = parts.join("");
  if (hadImageBlock) {
    text = text
      .replace(IMAGE_FALLBACK_PREAMBLE_RE, " ")
      .replace(IMAGE_ATTACHED_AT_RE, " ")
      .replace(IMAGE_DIRECTIVE_LINE_RE, "")
      .replace(SCREENSHOT_PLACEHOLDER_LINE_RE, "");
  }
  if (isEllipsisOnlyRange(text, 0, text.length)) return "";
  return text;
}

function cleanMarkdownLine(line: string): string {
  const trimmed = line.trim();
  if (!trimmed) return "";
  if (FENCE_LINE_RE.test(trimmed)) return "";
  if (HR_LINE_RE.test(trimmed)) return "";
  if (TABLE_SEPARATOR_RE.test(trimmed)) return "";
  if (REF_LINK_DEF_RE.test(trimmed)) return "";

  let next = trimmed;

  // 嵌套引用前缀：> > 文本
  next = next.replace(/^(?:>[ \t]*)+/, "");
  // ATX 标题：### 标题 ###
  next = next.replace(/^#{1,6}[ \t]+/, "");
  if (next.endsWith("#")) {
    next = next.replace(/[ \t]+#+$/, "");
  }
  // 任务列表与无序/有序列表前缀
  next = next.replace(/^[-*+][ \t]+\[[ xX]\][ \t]+/, "");
  next = next.replace(/^[-*+][ \t]+/, "");
  next = next.replace(/^\d+[.)][ \t]+/, "");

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
  const normalized = stripHermesUiProtocolBlocks(raw.replace(/\r\n?/g, "\n"));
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
