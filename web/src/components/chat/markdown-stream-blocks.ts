import { parseMarkdownIntoBlocks } from "streamdown";
import { isImageReference } from "@/lib/message-images";

const MARKDOWN_IMAGE_DEST_RE =
  /!\[([^\]\n]*)\]\(\s*(?:<([A-Za-z]:[\\/][^<>\n]+)>|([^<\n)]*?\.(?:apng|avif|bmp|gif|heic|heif|jpe?g|png|tiff?|webp)(?:[?#][^\n)]*)?))\s*\)/gi;

const REFERENCE_DEF_RE = /^[ \t]{0,3}\[[^\]\n]+\]:[ \t]*\S/m;
const SINGLE_TILDE_RE = /([\p{L}\p{N}_])~(?!~)(?=[\p{L}\p{N}_])/gu;
const FENCE_LINE_RE = /^[ \t]{0,3}(`{3,}|~{3,})/;

function isEscaped(text: string, index: number): boolean {
  let slashCount = 0;
  for (let cursor = index - 1; cursor >= 0 && text[cursor] === "\\"; cursor -= 1) {
    slashCount += 1;
  }
  return slashCount % 2 === 1;
}

function countCharRun(text: string, index: number, ch: string): number {
  let length = 0;
  while (index + length < text.length && text[index + length] === ch) {
    length += 1;
  }
  return length;
}

function findUnescaped(text: string, needle: string, from: number): number {
  let index = from;
  while (index < text.length) {
    const found = text.indexOf(needle, index);
    if (found === -1) return -1;
    if (!isEscaped(text, found)) return found;
    index = found + needle.length;
  }
  return -1;
}

/**
 * Single-pass O(N) converter from LaTeX `\(...\)` / `\[...\]` delimiters to
 * `$...$` / `$$...$$`, skipping fenced code blocks and inline code spans.
 */
export function normalizeTexMathDelimiters(text: string): string {
  // Fast O(1) bailout: most replies contain no LaTeX \(...\) or \[...\] delimiters.
  if (!text.includes("\\(") && !text.includes("\\[")) return text;

  const parts: string[] = [];
  let flushStart = 0;
  let index = 0;
  let fence: { marker: "`" | "~"; length: number } | null = null;
  let inlineTicks = 0;
  // Leading spaces/tabs on current line (0..3); -1 once non-indent char is seen.
  let lineIndent = 0;
  let noMoreInlineClose = false;
  let noMoreBlockClose = false;

  while (index < text.length) {
    const ch = text[index]!;
    if (ch === "\n") {
      lineIndent = 0;
      index += 1;
      continue;
    }

    if (inlineTicks === 0 && lineIndent >= 0 && (ch === "`" || ch === "~")) {
      const runLen = countCharRun(text, index, ch);
      if (runLen >= 3) {
        if (fence) {
          if (fence.marker === ch && runLen >= fence.length) fence = null;
        } else {
          fence = { marker: ch, length: runLen };
        }
        lineIndent = -1;
        index += runLen;
        continue;
      }
    }

    if (lineIndent >= 0) {
      if ((ch === " " || ch === "\t") && lineIndent < 3) {
        lineIndent += 1;
      } else {
        lineIndent = -1;
      }
    }

    if (!fence && ch === "`") {
      const runLen = countCharRun(text, index, "`");
      if (inlineTicks === 0) inlineTicks = runLen;
      else if (runLen === inlineTicks) inlineTicks = 0;
      index += runLen;
      continue;
    }

    if (!fence && inlineTicks === 0 && ch === "\\" && !isEscaped(text, index)) {
      const next = text[index + 1];
      if (next === "(" && !noMoreInlineClose) {
        const close = findUnescaped(text, "\\)", index + 2);
        if (close !== -1) {
          if (index > flushStart) parts.push(text.slice(flushStart, index));
          parts.push(`$${text.slice(index + 2, close)}$`);
          index = close + 2;
          flushStart = index;
          lineIndent = text[index - 1] === "\n" ? 0 : -1;
          continue;
        }
        noMoreInlineClose = true;
      } else if (next === "[" && !noMoreBlockClose) {
        const close = findUnescaped(text, "\\]", index + 2);
        if (close !== -1) {
          if (index > flushStart) parts.push(text.slice(flushStart, index));
          parts.push(`\n\n$$\n${text.slice(index + 2, close).trim()}\n$$\n\n`);
          index = close + 2;
          flushStart = index;
          lineIndent = text[index - 1] === "\n" ? 0 : -1;
          continue;
        }
        noMoreBlockClose = true;
      }
    }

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

function hasUnclosedCodeFence(text: string): boolean {
  let openMarker: string | null = null;
  let openLen = 0;
  for (const line of text.split("\n")) {
    const match = FENCE_LINE_RE.exec(line);
    if (!match) continue;
    const marker = match[1]![0]!;
    const len = match[1]!.length;
    if (openMarker === null) {
      openMarker = marker;
      openLen = len;
    } else if (marker === openMarker && len >= openLen) {
      openMarker = null;
      openLen = 0;
    }
  }
  return openMarker !== null;
}

function isInsideCodeSpanOrFence(text: string, targetIndex: number): boolean {
  let fence: { marker: "`" | "~"; length: number } | null = null;
  let inTicks = 0;
  let lineIndent = 0;
  let i = 0;
  while (i < targetIndex) {
    const ch = text[i]!;
    if (ch === "\n") {
      lineIndent = 0;
      i += 1;
      continue;
    }
    if (inTicks === 0 && lineIndent >= 0 && (ch === "`" || ch === "~")) {
      const run = countCharRun(text, i, ch);
      if (run >= 3) {
        if (fence) {
          if (fence.marker === ch && run >= fence.length) fence = null;
        } else {
          fence = { marker: ch, length: run };
        }
        lineIndent = -1;
        i += run;
        continue;
      }
    }
    if (lineIndent >= 0) {
      if ((ch === " " || ch === "\t") && lineIndent < 3) lineIndent += 1;
      else lineIndent = -1;
    }
    if (!fence && ch === "`") {
      const run = countCharRun(text, i, "`");
      if (inTicks === 0) inTicks = run;
      else if (run === inTicks) inTicks = 0;
      i += run;
      continue;
    }
    i += 1;
  }
  return fence !== null || inTicks !== 0;
}

/**
 * Safari-15-safe (zero lookbehind) incomplete-Markdown repair for the single
 * active streaming tail block so synchronous `<Streamdown mode="static">`
 * blocks avoid half-token flicker without invoking Streamdown's `useTransition`.
 */
export function repairStreamingTail(raw: string): string {
  if (!raw) return raw;
  let out = raw;
  if (hasUnclosedCodeFence(out)) return out;

  // Escape single `~` inside word/CJK spans so remark-gfm does not turn `a~b~c` into <del>.
  if (out.includes("~")) {
    out = out.replace(SINGLE_TILDE_RE, (match, lead: string, offset: number) =>
      isInsideCodeSpanOrFence(out, offset + lead.length) ? match : `${lead}\\~`,
    );
  }

  // Prevent trailing `-`/`--`/`=`/`==` under prose from flashing as a setext heading.
  const lastNl = out.lastIndexOf("\n");
  if (lastNl > 0) {
    const tailLine = out.slice(lastNl + 1);
    const trimmed = tailLine.trim();
    if (
      (trimmed === "-" || trimmed === "--" || trimmed === "=" || trimmed === "==") &&
      !/\s+$/.test(tailLine)
    ) {
      const prevLine = out.slice(0, lastNl).split("\n").at(-1);
      if (prevLine && prevLine.trim().length > 0) out = `${out}\u200B`;
    }
  }

  // Handle incomplete trailing link `[label](url` or image `![alt](url` on last line.
  const lineStart = out.lastIndexOf("\n") + 1;
  const lastOpenLink = out.lastIndexOf("](");
  if (
    lastOpenLink >= lineStart &&
    !out.slice(lastOpenLink + 2).includes(")") &&
    !isInsideCodeSpanOrFence(out, lastOpenLink)
  ) {
    const openBracket = out.lastIndexOf("[", lastOpenLink);
    if (openBracket >= lineStart) {
      const isImg = openBracket > 0 && out[openBracket - 1] === "!";
      if (isImg) {
        out = out.slice(0, openBracket - 1);
      } else {
        out = `${out.slice(0, openBracket)}[${out.slice(openBracket + 1, lastOpenLink)}](streamdown:incomplete-link)`;
      }
    }
  }

  // Close odd display math `$$`, inline backticks, bold `**`, or strikethrough `~~`
  // (ignoring delimiters inside inline code spans or fenced code blocks).
  let ddCount = 0;
  for (let i = 0; i < out.length - 1; i += 1) {
    if (out[i] === "$" && out[i + 1] === "$" && !isInsideCodeSpanOrFence(out, i)) {
      ddCount += 1;
      i += 1;
    }
  }
  if (ddCount % 2 === 1) return `${out}\n$$`;

  const tailOffset = out.lastIndexOf("\n") + 1;
  const tailSlice = out.slice(tailOffset);
  let tickCount = 0;
  for (let i = 0; i < tailSlice.length; i += 1) {
    if (tailSlice[i] === "`") tickCount += 1;
  }
  if (tickCount % 2 === 1 && !tailSlice.endsWith("`")) return `${out}\``;

  let boldCount = 0;
  let strikeCount = 0;
  let inTailTicks = 0;
  for (let i = 0; i < tailSlice.length; i += 1) {
    const ch = tailSlice[i]!;
    if (ch === "`") {
      const run = countCharRun(tailSlice, i, "`");
      if (inTailTicks === 0) inTailTicks = run;
      else if (run === inTailTicks) inTailTicks = 0;
      i += run - 1;
      continue;
    }
    if (inTailTicks !== 0) continue;
    if (ch === "*" && tailSlice[i + 1] === "*") {
      boldCount += 1;
      i += 1;
    } else if (ch === "~" && tailSlice[i + 1] === "~") {
      strikeCount += 1;
      i += 1;
    }
  }
  if (boldCount % 2 === 1 && !tailSlice.endsWith("**")) {
    out = `${out}**`;
  }
  if (strikeCount % 2 === 1 && !tailSlice.endsWith("~~")) {
    out = `${out}~~`;
  }
  return out;
}

export function splitStableMarkdownBlocks(text: string): string[] {
  if (!text) return [];
  // Keep footnote / link-reference documents together so definitions resolve.
  if (REFERENCE_DEF_RE.test(text)) return [text];
  const rawBlocks = parseMarkdownIntoBlocks(text);
  const blocks: string[] = [];
  for (const block of rawBlocks) {
    if (!block.trim()) continue;
    blocks.push(block.replace(/\n+$/, ""));
  }
  return blocks.length > 0 ? blocks : [text];
}
