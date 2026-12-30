import { stripMarkdownPreview } from "./strip-markdown-preview";

/** Visual width budget for auto-generated titles (CJK=2, ASCII=1).
 *  Fits cleanly on 1 line in the 288px sidebar column without wrapping or ellipsis
 *  (~15 Chinese characters or ~30 ASCII characters). */
export const GENERATED_TITLE_MAX_WIDTH = 30;
const DISPLAY_TITLE_MAX = 60;

const SENTENCE_BREAK_RE = /[。！？；.!?]/;
const CLAUSE_BREAK_RE = /[，、：,:;]/;
const ASCII_WORD_CHAR_RE = /[A-Za-z0-9_-]/;
const TRAILING_PUNCT_RE = /[，。！？；：、,.;:!?\-—·…\s]+$/;

// 桌面端发信前注入的 `[Hermes UI Image]...[/Hermes UI Image]` 图片协议块，
// 含多图、带/不带 `description:`、被 SQLite 折叠为空格或任意位置截断的半截残段。
const HERMES_UI_IMAGE_COMPLETE_RE =
  /(?:^\s*Hermes UI Image\]|\[Hermes UI Image\])([\s\S]*?)\[\/Hermes UI Image\]/gi;
const HERMES_UI_IMAGE_TRUNCATED_RE = /\[Hermes UI Image\]([\s\S]*)$/i;
const HERMES_UI_IMAGE_MISSING_OPEN_TRUNCATED_RE =
  /^\s*Hermes UI Image\](?:\s*(?:name=|description:|\.{3}|…|$)([\s\S]*)|\s+[a-z]{1,4}(?:\.{3}|…)$)/i;
const IMAGE_FALLBACK_PREAMBLE_RE =
  /\[The user attached an image[\s\S]*?\]\s*(?:\[(?:If you need a closer look,? use|You can examine it with) vision_analyze (?:with |using )?image_url: [^\]\n]+\])?/gi;
const IMAGE_ATTACHED_AT_RE = /\[Image attached at: [^\]\n]+\]/gi;
const IMAGE_DIRECTIVE_LINE_RE = /^[ \t]*@image:(?:`[^`\n]+`|"[^"\n]+"|'[^'\n]+'|\S+)[ \t]*$/gm;
const SCREENSHOT_PLACEHOLDER_LINE_RE = /^[ \t]*\[screenshot\][ \t]*$/gm;

function compactText(value: string | null | undefined): string {
  return value?.replace(/\s+/g, " ").trim() ?? "";
}

function extractImageBlockName(body: string, isTruncated: boolean): string {
  const match = body.match(/(?:^|\s)name=([^\n]*)/i);
  if (!match) return "";
  let candidate = (match[1] ?? "").trim();
  if (!candidate || /^description:/i.test(candidate)) return "";
  candidate = candidate
    .replace(/\s*\[\/[^\]]*$/, "")
    .replace(/\s+description:[\s\S]*$/i, "");
  if (isTruncated) {
    candidate = candidate.replace(
      /\s+d(?:e(?:s(?:c(?:r(?:i(?:p(?:t(?:i(?:o(?:n:?)?)?)?)?)?)?)?)?)?)?(?:\.{3}|…)?$/i,
      "",
    );
  }
  candidate = candidate.replace(/(?:\.{3}|…)+$/, "").trim();
  if (!candidate || /^description:?$/i.test(candidate)) return "";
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
  let hadImageBlock = false;
  let firstImageName = "";
  const recordName = (body: string, isTruncated: boolean) => {
    if (!firstImageName) {
      firstImageName = extractImageBlockName(body, isTruncated);
    }
  };

  let text = value.replace(/\r\n?/g, "\n");
  text = text.replace(HERMES_UI_IMAGE_COMPLETE_RE, (_full, body: string) => {
    hadImageBlock = true;
    recordName(body, false);
    return "\n";
  });
  text = text.replace(HERMES_UI_IMAGE_TRUNCATED_RE, (_full, body: string) => {
    hadImageBlock = true;
    recordName(body, true);
    return "";
  });
  text = text.replace(HERMES_UI_IMAGE_MISSING_OPEN_TRUNCATED_RE, (full) => {
    hadImageBlock = true;
    const afterTag = full.replace(/^\s*Hermes UI Image\]/i, "");
    recordName(afterTag, true);
    return "";
  });

  if (hadImageBlock) {
    text = text
      .replace(IMAGE_FALLBACK_PREAMBLE_RE, " ")
      .replace(IMAGE_ATTACHED_AT_RE, " ")
      .replace(IMAGE_DIRECTIVE_LINE_RE, "")
      .replace(SCREENSHOT_PLACEHOLDER_LINE_RE, "");
  }

  return { hadImageBlock, firstImageName, text };
}

function previewText(value: string | null | undefined): string {
  const imageSanitized = sanitizeHermesUiImageText(value);
  if (imageSanitized.hadImageBlock) {
    const visible = stripMarkdownPreview(imageSanitized.text);
    if (visible) return visible;
    return imageSanitized.firstImageName
      ? `图片：${imageSanitized.firstImageName}`
      : "图片对话";
  }
  return stripMarkdownPreview(value) || compactText(value);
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
  return truncateText(
    previewText(session.title) || previewText(session.preview) || session.id,
    DISPLAY_TITLE_MAX,
  );
}
