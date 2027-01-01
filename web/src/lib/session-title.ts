import { stripMarkdownPreview } from "./strip-markdown-preview";
import {
  formatAttachmentFallbackSummary,
  sanitizeAttachmentMarkersForPreview,
} from "./user-attachments";

/** Visual width budget for auto-generated titles (CJK=2, ASCII=1).
 *  Fits cleanly on 1 line in the 288px sidebar column without wrapping or ellipsis
 *  (~15 Chinese characters or ~30 ASCII characters). */
export const GENERATED_TITLE_MAX_WIDTH = 30;
const DISPLAY_TITLE_MAX = 60;
const PREVIEW_MARKDOWN_WINDOW = 2048;

const SENTENCE_BREAK_RE = /[。！？；.!?]/;
const CLAUSE_BREAK_RE = /[，、：,:;]/;
const ASCII_WORD_CHAR_RE = /[A-Za-z0-9_-]/;
const TRAILING_PUNCT_RE = /[，。！？；：、,.;:!?\-—·…\s]+$/;

// 桌面端发信前注入的 `[Hermes UI Image]...[/Hermes UI Image]` 图片协议块，
// 含多图、带/不带 `description:`、被 SQLite 折叠为空格或任意位置截断的半截残段。
// 全部采用严格 O(N) 线性扫描与无回溯字符类，避免未闭合/超长空格输入触发 ReDoS。
const IMAGE_OPEN_TAG = "[hermes ui image]";
const IMAGE_MISSING_OPEN_TAG = "hermes ui image]";
const IMAGE_CLOSE_TAG = "[/hermes ui image]";
const WORKSPACE_OPEN_TAG = "[hermes ui workspace]";
const WORKSPACE_MISSING_OPEN_TAG = "hermes ui workspace]";
const WORKSPACE_CLOSE_TAG = "[/hermes ui workspace]";

const IMAGE_FALLBACK_PREAMBLE_RE =
  /\[The user attached an image[^\[\]]*\](?:\s*\[(?:If you need a closer look,? use|You can examine it with) vision_analyze (?:with |using )?image_url: [^\[\]\n]+\])?/gi;
const IMAGE_ATTACHED_AT_RE = /\[Image attached at: [^\[\]\n]+\]/gi;
const IMAGE_DIRECTIVE_LINE_RE = /^[ \t]*@image:(?:`[^`\n]+`|"[^"\n]+"|'[^'\n]+'|\S+)[ \t]*$/gm;
const SCREENSHOT_PLACEHOLDER_LINE_RE = /^[ \t]*\[screenshot\][ \t]*$/gm;

function compactText(value: string | null | undefined): string {
  return value?.replace(/\s+/g, " ").trim() ?? "";
}

function isWhitespaceChar(ch: string | undefined): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f" || ch === "\v";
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

function hasNonWhitespace(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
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

function isEllipsisOnly(value: string): boolean {
  return isEllipsisOnlyRange(value, 0, value.length);
}

/** 严格线性（非匹配 O(1) 短路）守卫：判定 `[start, trimmedEnd)` 是否仅为可选 `#<digits>`、省略号或空白。 */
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

/** 统一未闭合工作区标签尾段守卫：仅匹配空白、`#<digits>`、省略号或 `workspace*`/`instruction*` 截断前缀。 */
function isTruncatedWorkspaceTail(
  text: string,
  lower: string,
  bodyStart: number,
  trimmedEnd: number,
): boolean {
  if (bodyStart >= trimmedEnd) return true;
  const start = skipWhitespace(text, bodyStart, trimmedEnd);
  if (isNumberedSuffixOrEmpty(text, start, trimmedEnd)) return true;
  if (lower.startsWith("workspace", start) || lower.startsWith("instruction", start)) {
    return true;
  }
  if (trimmedEnd - start > 16) return false;
  const core = stripTrailingEllipsis(lower.slice(start, trimmedEnd));
  return core.length > 0 && ("workspace=".startsWith(core) || "instruction=".startsWith(core));
}

/**
 * 线性跳过任意长度前置 `[Hermes UI Workspace]` 块、历史裸标签（含 `#2` 序号）
 * 及无闭合标签的截断残段，避免 `compactText` 兜底回显脏协议标题，同时不误杀真实标题。
 */
function stripLeadingHermesUiWorkspaceBlocks(value: string): {
  hadWorkspaceBlock: boolean;
  text: string;
} {
  const normalized = value.replace(/\r\n?/g, "\n");
  const lower = normalized.toLowerCase();
  const trimmedEnd = findTrimmedEnd(normalized);
  const firstNonWs = skipWhitespace(normalized, 0, trimmedEnd);
  if (firstNonWs >= trimmedEnd) {
    return { hadWorkspaceBlock: false, text: "" };
  }
  let start = firstNonWs;
  let hadWorkspaceBlock = false;

  while (start < trimmedEnd) {
    if (lower.startsWith(WORKSPACE_OPEN_TAG, start)) {
      const bodyStart = start + WORKSPACE_OPEN_TAG.length;
      const closeIdx = lower.indexOf(WORKSPACE_CLOSE_TAG, bodyStart);
      if (closeIdx !== -1) {
        hadWorkspaceBlock = true;
        start = skipWhitespace(normalized, closeIdx + WORKSPACE_CLOSE_TAG.length, trimmedEnd);
        continue;
      }
      if (isTruncatedWorkspaceTail(normalized, lower, bodyStart, trimmedEnd)) {
        return { hadWorkspaceBlock: true, text: "" };
      }
      break;
    }
    if (start === firstNonWs && lower.startsWith(WORKSPACE_MISSING_OPEN_TAG, start)) {
      const bodyStart = start + WORKSPACE_MISSING_OPEN_TAG.length;
      const closeIdx = lower.indexOf(WORKSPACE_CLOSE_TAG, bodyStart);
      if (closeIdx !== -1) {
        hadWorkspaceBlock = true;
        start = skipWhitespace(normalized, closeIdx + WORKSPACE_CLOSE_TAG.length, trimmedEnd);
        continue;
      }
      if (isTruncatedWorkspaceTail(normalized, lower, bodyStart, trimmedEnd)) {
        return { hadWorkspaceBlock: true, text: "" };
      }
    }
    break;
  }

  if (!hadWorkspaceBlock) {
    return { hadWorkspaceBlock: false, text: normalized.slice(firstNonWs, trimmedEnd) };
  }
  if (start >= trimmedEnd || isEllipsisOnlyRange(normalized, start, trimmedEnd)) {
    return { hadWorkspaceBlock: true, text: "" };
  }
  return { hadWorkspaceBlock: true, text: normalized.slice(start, trimmedEnd) };
}

/** O(1) 守卫（复用预计算 `trimmedEnd`）：仅当未闭合标签后为协议字段/序号/省略号/截断前缀时才剥离。 */
function isTruncatedImageBlockTail(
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
  const trimmed = lower.slice(start, trimmedEnd);
  if (isEllipsisOnlyRange(trimmed, 0, trimmed.length)) return true;
  const core = stripTrailingEllipsis(trimmed);
  return core.length > 0 && "name=".startsWith(core);
}

function extractImageBlockName(body: string, isTruncated: boolean): string {
  const lower = body.toLowerCase();
  let searchPos = 0;
  let nameIdx = -1;
  while (searchPos < lower.length) {
    const found = lower.indexOf("name=", searchPos);
    if (found === -1) break;
    if (found === 0 || isWhitespaceChar(body[found - 1])) {
      nameIdx = found;
      break;
    }
    searchPos = found + 5;
  }
  if (nameIdx === -1) return "";

  const valueStart = nameIdx + 5;
  const newlineIdx = body.indexOf("\n", valueStart);
  let candidate = body
    .slice(valueStart, newlineIdx === -1 ? body.length : newlineIdx)
    .trim();
  if (!candidate || candidate.toLowerCase().startsWith("description:")) return "";

  const closeTagStart = candidate.lastIndexOf("[/");
  if (closeTagStart !== -1 && candidate.indexOf("]", closeTagStart) === -1) {
    candidate = candidate.slice(0, closeTagStart).trimEnd();
  }

  const lowerCand = candidate.toLowerCase();
  let descSearch = 0;
  while (descSearch < lowerCand.length) {
    const descIdx = lowerCand.indexOf("description:", descSearch);
    if (descIdx === -1) break;
    if (descIdx > 0 && isWhitespaceChar(candidate[descIdx - 1])) {
      candidate = candidate.slice(0, descIdx).trimEnd();
      break;
    }
    descSearch = descIdx + 12;
  }

  if (isTruncated) {
    let lastSpace = -1;
    for (let i = candidate.length - 1; i >= 0; i -= 1) {
      if (isWhitespaceChar(candidate[i])) {
        lastSpace = i;
        break;
      }
    }
    if (lastSpace > 0) {
      const tokenCore = stripTrailingEllipsis(candidate.slice(lastSpace + 1)).toLowerCase();
      if (tokenCore.length > 0 && "description:".startsWith(tokenCore)) {
        candidate = candidate.slice(0, lastSpace).trimEnd();
      }
    }
  }

  candidate = stripTrailingEllipsis(candidate).trim();
  const lowerFinal = candidate.toLowerCase();
  if (!candidate || lowerFinal === "description" || lowerFinal === "description:") return "";
  return candidate;
}

function sanitizeHermesUiImageText(value: string | null | undefined): {
  hadImageBlock: boolean;
  firstImageName: string;
  text: string;
} {
  if (!value) {
    return { hadImageBlock: false, firstImageName: "", text: "" };
  }
  const normalized = value.replace(/\r\n?/g, "\n");
  const lower = normalized.toLowerCase();
  const trimmedEnd = findTrimmedEnd(normalized);

  let hadImageBlock = false;
  let firstImageName = "";
  const recordName = (body: string, isTruncated: boolean) => {
    if (!firstImageName) {
      firstImageName = extractImageBlockName(body, isTruncated);
    }
  };

  const parts: string[] = [];
  let hasVisiblePrefix = false;
  let pos = 0;

  // 处理偶发缺失首 `[` 的行首残留前缀（`Hermes UI Image]...`）。
  const firstNonWs = skipWhitespace(normalized, 0, trimmedEnd);
  if (lower.startsWith(IMAGE_MISSING_OPEN_TAG, firstNonWs)) {
    const bodyStart = firstNonWs + IMAGE_MISSING_OPEN_TAG.length;
    const closeIdx = lower.indexOf(IMAGE_CLOSE_TAG, bodyStart);
    if (closeIdx !== -1) {
      hadImageBlock = true;
      recordName(normalized.slice(bodyStart, closeIdx), false);
      parts.push("\n");
      pos = closeIdx + IMAGE_CLOSE_TAG.length;
    } else if (isTruncatedImageBlockTail(normalized, lower, bodyStart, trimmedEnd, false)) {
      hadImageBlock = true;
      recordName(normalized.slice(bodyStart), true);
      pos = normalized.length;
    }
  }

  // 严格 O(N) 单调指针配对 `[Hermes UI Image]` 与 `[/Hermes UI Image]`。
  let openIdx = pos < normalized.length ? lower.indexOf(IMAGE_OPEN_TAG, pos) : -1;
  let nextCloseIdx = pos < normalized.length ? lower.indexOf(IMAGE_CLOSE_TAG, pos) : -1;

  while (openIdx !== -1) {
    const before = normalized.slice(pos, openIdx);
    if (before) {
      parts.push(before);
      if (!hasVisiblePrefix && hasNonWhitespace(before)) hasVisiblePrefix = true;
    }
    const bodyStart = openIdx + IMAGE_OPEN_TAG.length;
    if (nextCloseIdx !== -1 && nextCloseIdx < bodyStart) {
      nextCloseIdx = lower.indexOf(IMAGE_CLOSE_TAG, bodyStart);
    }
    const nextOpenIdx = lower.indexOf(IMAGE_OPEN_TAG, bodyStart);

    if (nextCloseIdx !== -1) {
      // 若两个开标签在闭合标签之前出现，且首个开标签后不以协议字段开头，则保留首个字面文本。
      if (nextOpenIdx !== -1 && nextOpenIdx < nextCloseIdx) {
        const afterFirst = skipWhitespace(normalized, bodyStart);
        if (
          !lower.startsWith("name=", afterFirst) &&
          !lower.startsWith("description:", afterFirst)
        ) {
          const literal = normalized.slice(openIdx, bodyStart);
          parts.push(literal);
          hasVisiblePrefix = true;
          pos = bodyStart;
          openIdx = nextOpenIdx;
          continue;
        }
      }
      hadImageBlock = true;
      recordName(normalized.slice(bodyStart, nextCloseIdx), false);
      parts.push("\n");
      pos = nextCloseIdx + IMAGE_CLOSE_TAG.length;
      openIdx = lower.indexOf(IMAGE_OPEN_TAG, pos);
      continue;
    }

    // 无后续闭合标签：仅满足截断协议块守卫时才剥离到串尾，否则保留原字面。
    if (isTruncatedImageBlockTail(normalized, lower, bodyStart, trimmedEnd, hasVisiblePrefix)) {
      hadImageBlock = true;
      recordName(normalized.slice(bodyStart), true);
      pos = normalized.length;
      break;
    }

    parts.push(normalized.slice(openIdx, bodyStart));
    hasVisiblePrefix = true;
    pos = bodyStart;
    openIdx = nextOpenIdx;
  }

  if (pos < normalized.length) {
    parts.push(normalized.slice(pos));
  }

  let text = hadImageBlock ? parts.join("") : normalized;
  if (hadImageBlock) {
    text = text
      .replace(IMAGE_FALLBACK_PREAMBLE_RE, " ")
      .replace(IMAGE_ATTACHED_AT_RE, " ")
      .replace(IMAGE_DIRECTIVE_LINE_RE, "")
      .replace(SCREENSHOT_PLACEHOLDER_LINE_RE, "");
  }

  return { hadImageBlock, firstImageName, text };
}

interface AnalyzedPreviewText {
  text: string;
  hadImageBlock: boolean;
  firstImageName: string;
  attachmentFallback: string;
}

function analyzePreviewText(value: string | null | undefined): AnalyzedPreviewText {
  if (!value) {
    return { text: "", hadImageBlock: false, firstImageName: "", attachmentFallback: "" };
  }
  const workspaceSanitized = stripLeadingHermesUiWorkspaceBlocks(value);
  if (workspaceSanitized.hadWorkspaceBlock && !workspaceSanitized.text) {
    return { text: "", hadImageBlock: false, firstImageName: "", attachmentFallback: "" };
  }

  const imageSanitized = sanitizeHermesUiImageText(workspaceSanitized.text);
  const attachSanitized = sanitizeAttachmentMarkersForPreview(imageSanitized.text);
  const attachmentFallback = attachSanitized.hasAttachments
    ? formatAttachmentFallbackSummary(attachSanitized.attachments)
    : "";

  if (imageSanitized.hadImageBlock || attachSanitized.hasAttachments) {
    if (attachSanitized.text && !isEllipsisOnly(attachSanitized.text)) {
      const afterWorkspace = stripLeadingHermesUiWorkspaceBlocks(attachSanitized.text);
      const bounded = afterWorkspace.text.slice(0, PREVIEW_MARKDOWN_WINDOW);
      const visible = stripMarkdownPreview(bounded);
      if (visible && !isEllipsisOnly(visible)) {
        return {
          text: visible,
          hadImageBlock: imageSanitized.hadImageBlock,
          firstImageName: imageSanitized.firstImageName,
          attachmentFallback,
        };
      }
    }
    return {
      text: "",
      hadImageBlock: imageSanitized.hadImageBlock,
      firstImageName: imageSanitized.firstImageName,
      attachmentFallback,
    };
  }

  const bounded = workspaceSanitized.text.slice(0, PREVIEW_MARKDOWN_WINDOW);
  const cleaned = stripMarkdownPreview(bounded);
  const text = cleaned || compactText(bounded);
  return { text, hadImageBlock: false, firstImageName: "", attachmentFallback: "" };
}

function previewText(value: string | null | undefined): string {
  const analyzed = analyzePreviewText(value);
  if (analyzed.text) return analyzed.text;
  if (analyzed.hadImageBlock) {
    return analyzed.firstImageName ? `图片：${analyzed.firstImageName}` : "图片对话";
  }
  if (analyzed.attachmentFallback) return analyzed.attachmentFallback;
  return "";
}

/** CJK / fullwidth / wide Unicode code points count as 2 visual units; ASCII/halfwidth as 1. */
export function charVisualWidth(char: string): number {
  const code = char.codePointAt(0);
  if (code === undefined) return 0;
  if (
    code > 0xffff ||
    (code >= 0x1100 &&
      (code <= 0x115f ||
        code === 0x2329 ||
        code === 0x232a ||
        (code >= 0x2e80 && code <= 0xa4cf && code !== 0x303f) ||
        (code >= 0xac00 && code <= 0xd7a3) ||
        (code >= 0xf900 && code <= 0xfaff) ||
        (code >= 0xfe10 && code <= 0xfe19) ||
        (code >= 0xfe30 && code <= 0xfe6f) ||
        (code >= 0xff00 && code <= 0xff60) ||
        (code >= 0xffe0 && code <= 0xffe6)))
  ) {
    return 2;
  }
  return 1;
}

export function textVisualWidth(value: string): number {
  let width = 0;
  for (const ch of Array.from(value)) {
    width += charVisualWidth(ch);
  }
  return width;
}

/**
 * Trim a prompt into a concise single-line title within `maxWidth` visual units,
 * preferring Chinese/ASCII punctuation or word-space boundaries and never
 * appending hard-cut `...` ellipsis.
 */
function truncateNaturalByVisualWidth(value: string, maxWidth: number): string {
  const clean = compactText(value);
  if (!clean || maxWidth <= 0) return "";

  const chars = Array.from(clean);
  const widths: number[] = [];
  let totalWidth = 0;
  for (const ch of chars) {
    const w = charVisualWidth(ch);
    widths.push(w);
    totalWidth += w;
  }
  if (totalWidth <= maxWidth) return clean;

  // Largest prefix fitting strictly within `maxWidth`.
  let fitEnd = 0;
  let prefixWidth = 0;
  while (fitEnd < chars.length && prefixWidth + widths[fitEnd]! <= maxWidth) {
    prefixWidth += widths[fitEnd]!;
    fitEnd += 1;
  }
  if (fitEnd === 0) return chars[0] ?? "";

  const minNaturalWidth = Math.max(8, Math.floor(maxWidth * 0.4));

  // 1. Prefer the first sentence break with enough substance before it
  //    (e.g. "这是一次调度连通性测试。请调用..." -> "这是一次调度连通性测试").
  let accWidth = 0;
  let bestSentenceEnd = -1;
  let bestClauseEnd = -1;
  let bestSpaceEnd = -1;

  for (let i = 0; i < fitEnd; i += 1) {
    const ch = chars[i]!;
    if (accWidth >= minNaturalWidth) {
      if (SENTENCE_BREAK_RE.test(ch) && bestSentenceEnd === -1) {
        bestSentenceEnd = i;
      } else if (CLAUSE_BREAK_RE.test(ch)) {
        bestClauseEnd = i;
      } else if (ch === " ") {
        bestSpaceEnd = i;
      }
    }
    accWidth += widths[i]!;
  }

  let cutEnd = fitEnd;
  if (bestSentenceEnd > 0) {
    cutEnd = bestSentenceEnd;
  } else if (bestClauseEnd > 0) {
    cutEnd = bestClauseEnd;
  } else if (
    bestSpaceEnd > 0 &&
    fitEnd < chars.length &&
    ASCII_WORD_CHAR_RE.test(chars[fitEnd - 1]!) &&
    ASCII_WORD_CHAR_RE.test(chars[fitEnd]!)
  ) {
    // Avoid splitting an English / identifier token in half.
    cutEnd = bestSpaceEnd;
  }

  const candidate = chars.slice(0, cutEnd).join("").replace(TRAILING_PUNCT_RE, "").trim();
  return candidate || chars.slice(0, fitEnd).join("").trim();
}

function truncateText(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value;
  if (maxLength <= 3) return value.slice(0, maxLength);
  return `${value.slice(0, maxLength - 3).trimEnd()}...`;
}

export function titleFromPrompt(prompt: string): string {
  return truncateNaturalByVisualWidth(previewText(prompt), GENERATED_TITLE_MAX_WIDTH);
}

export function titleWithSessionSuffix(title: string, sessionId: string): string {
  const clean = compactText(title);
  const suffix = compactText(sessionId).slice(-6);
  if (!clean || !suffix) return clean;

  const suffixText = ` ${suffix}`;
  const baseMaxWidth = Math.max(2, GENERATED_TITLE_MAX_WIDTH - textVisualWidth(suffixText));
  return `${truncateNaturalByVisualWidth(clean, baseMaxWidth)}${suffixText}`;
}

export function sessionDisplayTitle(session: {
  id: string;
  title?: string | null;
  preview?: string | null;
}): string {
  const title = analyzePreviewText(session.title);
  if (title.text) {
    return truncateText(title.text, DISPLAY_TITLE_MAX);
  }
  const preview = analyzePreviewText(session.preview);
  const resolved =
    preview.text ||
    (title.firstImageName ? `图片：${title.firstImageName}` : "") ||
    (preview.firstImageName ? `图片：${preview.firstImageName}` : "") ||
    title.attachmentFallback ||
    preview.attachmentFallback ||
    (title.hadImageBlock || preview.hadImageBlock ? "图片对话" : "") ||
    session.id;
  return truncateText(resolved, DISPLAY_TITLE_MAX);
}
