import { parseMarkdownIntoBlocks } from "streamdown";
import { isImageReference } from "@/lib/message-images";

const MARKDOWN_IMAGE_DEST_RE =
  /!\[([^\]\n]*)\]\(\s*(?:<([A-Za-z]:[\\/][^<>\n]+)>|([^<\n)]*?\.(?:apng|avif|bmp|gif|heic|heif|jpe?g|png|tiff?|webp)(?:[?#][^\n)]*)?))\s*\)/gi;

const WORD_CHAR_RE = /[\p{L}\p{N}_]/u;

interface ActiveFence {
  marker: "`" | "~";
  length: number;
}

interface FenceMatch {
  kind: "open" | "close";
  marker: "`" | "~";
  length: number;
  lineEnd: number;
}

function countCharRun(text: string, index: number, ch: string): number {
  let length = 0;
  while (index + length < text.length && text[index + length] === ch) {
    length += 1;
  }
  return length;
}

function findLineEnd(text: string, from: number): number {
  const nl = text.indexOf("\n", from);
  return nl === -1 ? text.length : nl;
}

function isHorizontalWhitespace(ch: string | undefined): boolean {
  return ch === " " || ch === "\t";
}

function isWordCharAt(text: string, index: number): boolean {
  if (index < 0 || index >= text.length) return false;
  const code = text.charCodeAt(index);
  // Fast path for ASCII letters/digits/underscore.
  if (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95
  ) {
    return true;
  }
  if (code < 0x80) return false;
  // Handle UTF-16 surrogate pairs cleanly.
  if (code >= 0xdc00 && code <= 0xdfff && index > 0) {
    const cp = text.codePointAt(index - 1);
    return cp !== undefined && WORD_CHAR_RE.test(String.fromCodePoint(cp));
  }
  const cp = text.codePointAt(index);
  return cp !== undefined && WORD_CHAR_RE.test(String.fromCodePoint(cp));
}

function skipBlockquotePrefixes(text: string, from: number): number {
  const len = text.length;
  let i = from;
  for (;;) {
    let spaces = 0;
    while (i < len && spaces < 3 && isHorizontalWhitespace(text[i])) {
      i += 1;
      spaces += 1;
    }
    if (i < len && text[i] === ">") {
      i += 1;
      if (i < len && isHorizontalWhitespace(text[i])) i += 1;
      continue;
    }
    return i;
  }
}

/**
 * Skip optional blockquote prefixes (`> `) and list markers (`- `, `* `, `+ `,
 * `1. `, `1) `) plus horizontal indentation on a line start to recognize fenced
 * code blocks both at top-level and nested inside lists/blockquotes.
 */
function matchFenceLine(
  text: string,
  lineStart: number,
  activeFence: ActiveFence | null,
): FenceMatch | null {
  const len = text.length;
  let i = skipBlockquotePrefixes(text, lineStart);

  // Allow any horizontal indentation for list-nested fences (e.g. `  ```ts` or `    ```ts`).
  while (i < len && isHorizontalWhitespace(text[i])) i += 1;

  // On an opening fence line, also allow a list item marker right before the fence
  // (e.g. `- ```ts` or `1. ```ts`).
  if (!activeFence && i < len) {
    const ch = text[i]!;
    if ((ch === "-" || ch === "*" || ch === "+") && isHorizontalWhitespace(text[i + 1])) {
      i += 2;
      while (i < len && isHorizontalWhitespace(text[i])) i += 1;
    } else if (ch >= "0" && ch <= "9") {
      let digits = i;
      while (digits < len && digits - i < 9 && text[digits]! >= "0" && text[digits]! <= "9") {
        digits += 1;
      }
      if (
        digits < len &&
        (text[digits] === "." || text[digits] === ")") &&
        isHorizontalWhitespace(text[digits + 1])
      ) {
        i = digits + 2;
        while (i < len && isHorizontalWhitespace(text[i])) i += 1;
      }
    }
  }

  if (i >= len) return null;
  const marker = text[i];
  if (marker !== "`" && marker !== "~") return null;

  const run = countCharRun(text, i, marker);
  if (run < 3) return null;

  const lineEnd = findLineEnd(text, i + run);

  if (activeFence) {
    if (marker !== activeFence.marker || run < activeFence.length) return null;
    for (let j = i + run; j < lineEnd; j += 1) {
      if (!isHorizontalWhitespace(text[j]) && text[j] !== "\r") return null;
    }
    return { kind: "close", marker, length: run, lineEnd };
  }

  // CommonMark: backtick fence info strings cannot contain backticks
  // (distinguishes inline ```code``` from an opening fence).
  if (marker === "`") {
    for (let j = i + run; j < lineEnd; j += 1) {
      if (text[j] === "`") return null;
    }
  }

  return { kind: "open", marker, length: run, lineEnd };
}

function isThematicBreakLine(text: string, lineStart: number): boolean {
  const lineEnd = findLineEnd(text, lineStart);
  let i = lineStart;
  while (i < lineEnd && isHorizontalWhitespace(text[i])) i += 1;
  if (i >= lineEnd) return false;
  const ch = text[i]!;
  if (ch !== "*" && ch !== "-" && ch !== "_") return false;
  let count = 0;
  for (let j = i; j < lineEnd; j += 1) {
    const c = text[j]!;
    if (c === ch) {
      count += 1;
    } else if (!isHorizontalWhitespace(c) && c !== "\r") {
      return false;
    }
  }
  return count >= 3;
}

/**
 * Find the next unescaped occurrence of `needle` (starting with `\\`) in
 * amortized O(N) total across the entire string: if a match is preceded by an
 * odd number of backslashes, search resumes strictly past that backslash run so
 * no backslash is ever inspected more than twice.
 */
function findUnescapedClosing(text: string, needle: string, from: number): number {
  let index = from;
  while (index < text.length) {
    const found = text.indexOf(needle, index);
    if (found === -1) return -1;
    let slashes = 0;
    for (let cursor = found - 1; cursor >= from && text[cursor] === "\\"; cursor -= 1) {
      slashes += 1;
    }
    if ((slashes & 1) === 0) return found;
    index = found + needle.length;
  }
  return -1;
}

/**
 * Strictly single-pass O(N) converter from LaTeX `\(...\)` / `\[...\]`
 * delimiters to `$...$` / `$$...$$`, skipping fenced code blocks (including
 * list/blockquote-indented fences) and inline code spans.
 */
export function normalizeTexMathDelimiters(text: string): string {
  if (!text.includes("\\(") && !text.includes("\\[")) return text;

  const parts: string[] = [];
  let flushStart = 0;
  let index = 0;
  let fence: ActiveFence | null = null;
  let inlineTicks = 0;
  let atLineStart = true;
  let trailingSlashes = 0;
  let noMoreInlineClose = false;
  let noMoreBlockClose = false;

  while (index < text.length) {
    if (atLineStart && inlineTicks === 0) {
      const fenceMatch = matchFenceLine(text, index, fence);
      if (fenceMatch) {
        fence =
          fenceMatch.kind === "open"
            ? { marker: fenceMatch.marker, length: fenceMatch.length }
            : null;
        index = fenceMatch.lineEnd < text.length ? fenceMatch.lineEnd + 1 : text.length;
        atLineStart = true;
        trailingSlashes = 0;
        continue;
      }
    }

    const ch = text[index]!;
    if (ch === "\n") {
      atLineStart = true;
      trailingSlashes = 0;
      index += 1;
      continue;
    }
    atLineStart = false;

    if (fence) {
      const lineEnd = findLineEnd(text, index);
      index = lineEnd < text.length ? lineEnd + 1 : text.length;
      atLineStart = true;
      trailingSlashes = 0;
      continue;
    }

    if (ch === "`") {
      const runLen = countCharRun(text, index, "`");
      if (inlineTicks === 0) inlineTicks = runLen;
      else if (runLen === inlineTicks) inlineTicks = 0;
      trailingSlashes = 0;
      index += runLen;
      continue;
    }

    if (inlineTicks === 0 && ch === "\\") {
      const escaped = (trailingSlashes & 1) === 1;
      if (!escaped) {
        const next = text[index + 1];
        if (next === "(" && !noMoreInlineClose) {
          const close = findUnescapedClosing(text, "\\)", index + 2);
          if (close !== -1) {
            if (index > flushStart) parts.push(text.slice(flushStart, index));
            parts.push(`$${text.slice(index + 2, close)}$`);
            index = close + 2;
            flushStart = index;
            atLineStart = text[index - 1] === "\n";
            trailingSlashes = 0;
            continue;
          }
          noMoreInlineClose = true;
        } else if (next === "[" && !noMoreBlockClose) {
          const close = findUnescapedClosing(text, "\\]", index + 2);
          if (close !== -1) {
            if (index > flushStart) parts.push(text.slice(flushStart, index));
            parts.push(`\n\n$$\n${text.slice(index + 2, close).trim()}\n$$\n\n`);
            index = close + 2;
            flushStart = index;
            atLineStart = text[index - 1] === "\n";
            trailingSlashes = 0;
            continue;
          }
          noMoreBlockClose = true;
        }
      }
      trailingSlashes += 1;
      index += 1;
      continue;
    }

    trailingSlashes = 0;
    index += 1;
  }

  if (flushStart === 0) return text;
  if (flushStart < text.length) parts.push(text.slice(flushStart));
  return parts.join("");
}

function toMarkdownSafeImageDestination(url: string): string {
  // Windows absolute paths (D:\foo or D:/foo) parse as an unknown URL scheme
  // ("d:") in rehype-harden and get blocked → "[Image blocked]" before the
  // local-path handling in MessageImage ever runs. Convert them to a
  // POSIX-style /D:/foo so the harden pass keeps them as relative paths;
  // MessageImage maps them back to the real path in normalizeLocalFilePath.
  const drive = url.match(/^([A-Za-z]):[\\/](.*)$/);
  if (!drive) return url;
  return `/${drive[1]}:/${drive[2].replace(/\\/g, "/")}`;
}

export function normalizeMarkdownImageDestinations(text: string): string {
  if (!text.includes("![")) return text;
  return text.replace(
    MARKDOWN_IMAGE_DEST_RE,
    (match, alt: string, bracketedDrive: string | undefined, rawUrl: string) => {
      const url = (bracketedDrive ?? rawUrl).trim();
      if (!isImageReference(url)) return match;
      const normalized = toMarkdownSafeImageDestination(url);
      if (normalized !== url) {
        return bracketedDrive || /\s/.test(normalized)
          ? `![${alt}](<${normalized}>)`
          : `![${alt}](${normalized})`;
      }
      if (/\s/.test(url)) return `![${alt}](<${url}>)`;
      return match;
    },
  );
}

/**
 * Safari-15-safe (zero lookbehind), strictly single-pass O(N) incomplete-Markdown
 * repair for the single active streaming tail block:
 * - Tracks fenced code blocks across top-level, blockquotes, and list-indented
 *   fences (`- item\n  ```ts\n  const s = "**"`), returning unclosed fences untouched.
 * - Escapes single `~` inside word/CJK spans (`a~b` -> `a\~b`) in O(1) per char.
 * - Tracks inline backticks, display math `$$`, bold `**`, and strikethrough `~~`
 *   across the ENTIRE block (not just the last line) so multi-line bold
 *   (`**strong\nok** next`) is never corrupted.
 */
export function repairStreamingTail(raw: string): string {
  if (!raw) return raw;

  const parts: string[] = [];
  let flushStart = 0;
  let addedBackslashes = 0;

  let fence: ActiveFence | null = null;
  let inlineTicks = 0;
  let displayMathOpen = false;
  let boldOpen = false;
  let strikeOpen = false;
  let escaped = false;
  let atLineStart = true;

  // Track an unclosed `](` link/image token on the current line (in output coords).
  let lastLineOpenLinkOutIdx = -1;
  let lastLineOpenBracketOutIdx = -1;
  let linkParenDepth = 0;

  const resetLineLink = () => {
    atLineStart = true;
    escaped = false;
    lastLineOpenLinkOutIdx = -1;
    lastLineOpenBracketOutIdx = -1;
    linkParenDepth = 0;
  };

  let i = 0;
  while (i < raw.length) {
    if (atLineStart && inlineTicks === 0 && !displayMathOpen) {
      const fenceMatch = matchFenceLine(raw, i, fence);
      if (fenceMatch) {
        fence =
          fenceMatch.kind === "open"
            ? { marker: fenceMatch.marker, length: fenceMatch.length }
            : null;
        i = fenceMatch.lineEnd < raw.length ? fenceMatch.lineEnd + 1 : raw.length;
        resetLineLink();
        continue;
      }

      if (!fence && isThematicBreakLine(raw, i)) {
        const lineEnd = findLineEnd(raw, i);
        i = lineEnd < raw.length ? lineEnd + 1 : raw.length;
        resetLineLink();
        continue;
      }
    }

    const ch = raw[i]!;
    if (ch === "\n") {
      resetLineLink();
      i += 1;
      continue;
    }
    atLineStart = false;

    if (fence) {
      const lineEnd = findLineEnd(raw, i);
      i = lineEnd < raw.length ? lineEnd + 1 : raw.length;
      atLineStart = true;
      escaped = false;
      continue;
    }

    if (inlineTicks > 0) {
      if (ch === "`") {
        const run = countCharRun(raw, i, "`");
        if (run === inlineTicks) inlineTicks = 0;
        i += run;
      } else {
        i += 1;
      }
      continue;
    }

    if (escaped) {
      escaped = false;
      i += 1;
      continue;
    }

    if (ch === "\\") {
      escaped = true;
      i += 1;
      continue;
    }

    if (ch === "`") {
      const run = countCharRun(raw, i, "`");
      inlineTicks = run;
      i += run;
      continue;
    }

    if (ch === "$" && raw[i + 1] === "$") {
      displayMathOpen = !displayMathOpen;
      i += 2;
      continue;
    }

    if (displayMathOpen) {
      i += 1;
      continue;
    }

    if (ch === "*") {
      const run = countCharRun(raw, i, "*");
      if (run === 2 || run === 3) {
        boldOpen = !boldOpen;
      }
      i += run;
      continue;
    }

    if (ch === "~") {
      const run = countCharRun(raw, i, "~");
      if (run === 1) {
        // Protect single `~` inside word/CJK spans (`a~b` -> `a\~b`) so remark-gfm
        // does not convert it to `<del>`.
        if (isWordCharAt(raw, i - 1) && isWordCharAt(raw, i + 1)) {
          if (i > flushStart) parts.push(raw.slice(flushStart, i));
          parts.push("\\~");
          flushStart = i + 1;
          addedBackslashes += 1;
        }
      } else if (run === 2) {
        strikeOpen = !strikeOpen;
      }
      i += run;
      continue;
    }

    if (ch === "[") {
      if (lastLineOpenLinkOutIdx === -1) {
        lastLineOpenBracketOutIdx = i + addedBackslashes;
      }
      i += 1;
      continue;
    }

    if (ch === "]" && raw[i + 1] === "(" && lastLineOpenBracketOutIdx !== -1) {
      lastLineOpenLinkOutIdx = i + addedBackslashes;
      linkParenDepth = 0;
      i += 2;
      continue;
    }

    if (lastLineOpenLinkOutIdx !== -1) {
      if (ch === "(") {
        linkParenDepth += 1;
      } else if (ch === ")") {
        if (linkParenDepth === 0) {
          lastLineOpenLinkOutIdx = -1;
          lastLineOpenBracketOutIdx = -1;
        } else {
          linkParenDepth -= 1;
        }
      }
    }

    i += 1;
  }

  // Never alter text inside an unclosed fenced code block.
  if (fence !== null) return raw;

  let out: string;
  if (flushStart === 0) {
    out = raw;
  } else {
    if (flushStart < raw.length) parts.push(raw.slice(flushStart));
    out = parts.join("");
  }

  // Prevent trailing `-`/`--`/`=`/`==` under prose from flashing as a setext heading.
  if (inlineTicks === 0 && !displayMathOpen) {
    const lastNl = out.lastIndexOf("\n");
    if (lastNl > 0) {
      const tailLine = out.slice(lastNl + 1);
      const trimmed = tailLine.trim();
      if (
        (trimmed === "-" || trimmed === "--" || trimmed === "=" || trimmed === "==") &&
        !/\s+$/.test(tailLine)
      ) {
        const prevNl = out.lastIndexOf("\n", lastNl - 1);
        const prevLine = out.slice(prevNl + 1, lastNl);
        if (prevLine.trim().length > 0) out = `${out}\u200B`;
      }
    }
  }

  // Handle incomplete trailing link `[label](url` or image `![alt](url` on last line.
  if (
    inlineTicks === 0 &&
    !displayMathOpen &&
    lastLineOpenLinkOutIdx !== -1 &&
    lastLineOpenBracketOutIdx !== -1 &&
    lastLineOpenBracketOutIdx < lastLineOpenLinkOutIdx
  ) {
    const isImg =
      lastLineOpenBracketOutIdx > 0 && out[lastLineOpenBracketOutIdx - 1] === "!";
    if (isImg) {
      out = out.slice(0, lastLineOpenBracketOutIdx - 1);
    } else {
      out = `${out.slice(0, lastLineOpenBracketOutIdx)}[${out.slice(lastLineOpenBracketOutIdx + 1, lastLineOpenLinkOutIdx)}](streamdown:incomplete-link)`;
    }
  }

  if (displayMathOpen) return `${out}\n$$`;

  if (inlineTicks > 0) {
    const closingTicks = "`".repeat(inlineTicks);
    if (!out.endsWith(closingTicks)) return `${out}${closingTicks}`;
    return out;
  }

  if (boldOpen && !out.endsWith("**")) {
    out = `${out}**`;
  }
  if (strikeOpen && !out.endsWith("~~")) {
    out = `${out}~~`;
  }
  return out;
}

function isTaskListCheckbox(text: string, lineStart: number, bracketStart: number, bracketEnd: number): boolean {
  if (bracketEnd - bracketStart !== 2) return false;
  const inner = text[bracketStart + 1];
  if (inner !== " " && inner !== "x" && inner !== "X") return false;
  let i = lineStart;
  while (i < bracketStart && isHorizontalWhitespace(text[i])) i += 1;
  if (i >= bracketStart) return false;
  const marker = text[i]!;
  if (marker === "-" || marker === "*" || marker === "+") {
    i += 1;
  } else if (marker >= "0" && marker <= "9") {
    while (i < bracketStart && text[i]! >= "0" && text[i]! <= "9") i += 1;
    if (i >= bracketStart || (text[i] !== "." && text[i] !== ")")) return false;
    i += 1;
  } else {
    return false;
  }
  if (i >= bracketStart || !isHorizontalWhitespace(text[i])) return false;
  while (i < bracketStart && isHorizontalWhitespace(text[i])) i += 1;
  return i === bracketStart;
}

function hasWhitespaceBetween(text: string, start: number, end: number): boolean {
  for (let i = start; i < end; i += 1) {
    const ch = text[i]!;
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") return true;
  }
  return false;
}

/**
 * Single-pass O(N) detector for any CommonMark/GFM reference link, footnote
 * reference (ASCII or non-ASCII/CJK like `[^脚注]`), or single/multiline
 * reference/footnote definition (`[id]:\n  url`, `[^脚注]:\n    hello`, or
 * streaming partial `[id]:`) outside fenced code blocks and inline code spans.
 *
 * When true, the segment renders in a single `<Streamdown mode="static">` scope
 * from the first occurrence so cross-block references resolve identically to
 * baseline and late-arriving definitions never collapse mounted blocks or clear
 * text selection.
 */
export function hasReferenceOrFootnoteConstruct(text: string): boolean {
  if (!text.includes("[")) return false;

  let fence: ActiveFence | null = null;
  let inlineTicks = 0;
  let escaped = false;
  let lineStart = 0;
  let atLineStart = true;
  let seenNonDefPrefix = false;

  let bracketStart = -1;
  let bracketAtDefStart = false;
  let bracketIsFootnote = false;
  let bracketPrevIsWord = false;
  let expectRefLabel = false;
  let inSecondBracket = false;

  const resetRefLine = (nextPos: number) => {
    i = nextPos;
    lineStart = nextPos;
    atLineStart = true;
    seenNonDefPrefix = false;
    escaped = false;
    bracketStart = -1;
    expectRefLabel = false;
    inSecondBracket = false;
  };

  let i = 0;
  while (i < text.length) {
    if (atLineStart && inlineTicks === 0) {
      const fenceMatch = matchFenceLine(text, i, fence);
      if (fenceMatch) {
        fence =
          fenceMatch.kind === "open"
            ? { marker: fenceMatch.marker, length: fenceMatch.length }
            : null;
        resetRefLine(fenceMatch.lineEnd < text.length ? fenceMatch.lineEnd + 1 : text.length);
        continue;
      }
    }

    const ch = text[i]!;
    if (ch === "\n") {
      resetRefLine(i + 1);
      continue;
    }

    if (fence) {
      const lineEnd = findLineEnd(text, i);
      resetRefLine(lineEnd < text.length ? lineEnd + 1 : text.length);
      continue;
    }

    if (inlineTicks > 0) {
      if (ch === "`") {
        const run = countCharRun(text, i, "`");
        if (run === inlineTicks) inlineTicks = 0;
        i += run;
      } else {
        i += 1;
      }
      atLineStart = false;
      seenNonDefPrefix = true;
      continue;
    }

    if (atLineStart) {
      const nextPos = skipBlockquotePrefixes(text, i);
      atLineStart = false;
      if (nextPos > i) {
        i = nextPos;
        continue;
      }
    }

    if (escaped) {
      escaped = false;
      seenNonDefPrefix = true;
      expectRefLabel = false;
      i += 1;
      continue;
    }

    if (ch === "\\") {
      escaped = true;
      seenNonDefPrefix = true;
      expectRefLabel = false;
      i += 1;
      continue;
    }

    if (ch === "`") {
      const run = countCharRun(text, i, "`");
      inlineTicks = run;
      seenNonDefPrefix = true;
      expectRefLabel = false;
      inSecondBracket = false;
      bracketStart = -1;
      i += run;
      continue;
    }

    if (ch === "[") {
      if (expectRefLabel) {
        expectRefLabel = false;
        inSecondBracket = true;
      } else {
        bracketStart = i;
        bracketAtDefStart = !seenNonDefPrefix;
        bracketIsFootnote = text[i + 1] === "^";
        bracketPrevIsWord = i > 0 && isWordCharAt(text, i - 1);
      }
      seenNonDefPrefix = true;
      i += 1;
      continue;
    }

    expectRefLabel = false;

    if (ch === "]") {
      if (inSecondBracket) {
        // Completed full `[text][label]` or collapsed `[label][]` reference link.
        return true;
      }
      if (bracketStart !== -1) {
        const innerLen = i - bracketStart - 1;
        const next = text[i + 1];
        if (innerLen > 0) {
          // 1. Single-line, multiline (`[id]:\n  url`), non-ASCII (`[^脚注]:\n  hello`),
          //    or streaming partial (`[id]:`) reference/footnote definition.
          if (bracketAtDefStart && next === ":") {
            return true;
          }
          // 2. Footnote reference (`[^1]`, `[^脚注]`, etc.).
          if (
            bracketIsFootnote &&
            innerLen >= 2 &&
            !hasWhitespaceBetween(text, bracketStart + 2, i)
          ) {
            return true;
          }
          // 3. Full/collapsed reference link opening (`[open][doc]` or `[open][]`).
          if (!bracketPrevIsWord && next === "[") {
            expectRefLabel = true;
            bracketStart = -1;
            seenNonDefPrefix = true;
            i += 1;
            continue;
          }
          // 4. Shortcut reference link (`[doc]` followed by non-`(` / non-`[`,
          //    excluding GFM task list checkboxes `- [x]` and identifier indexing `a[0]`).
          if (
            !bracketPrevIsWord &&
            !isTaskListCheckbox(text, lineStart, bracketStart, i) &&
            i + 1 < text.length &&
            next !== "(" &&
            next !== "["
          ) {
            return true;
          }
        }
        bracketStart = -1;
      }
      seenNonDefPrefix = true;
      i += 1;
      continue;
    }

    seenNonDefPrefix = true;
    i += 1;
  }

  return false;
}

export function splitStableMarkdownBlocks(text: string): string[] {
  if (!text) return [];
  // Keep reference-link and footnote documents in one scope from first hit so
  // definitions resolve across blocks and never collapse mounted blocks later.
  if (hasReferenceOrFootnoteConstruct(text)) return [text];
  const rawBlocks = parseMarkdownIntoBlocks(text);
  const blocks: string[] = [];
  for (const block of rawBlocks) {
    if (!block.trim()) continue;
    blocks.push(block.replace(/\n+$/, ""));
  }
  return blocks.length > 0 ? blocks : [text];
}
