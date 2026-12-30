// Pure unified & split diff parser for the lightweight Git review pane (H284b).

import type { ReviewHighlightSegment } from "./review-highlight";

export type ReviewDiffLineKind = "ctx" | "add" | "del" | "hunk" | "meta";

export interface InlineChangeRange {
  start: number;
  end: number;
}

export interface ParsedDiffLine {
  kind: ReviewDiffLineKind;
  oldLine: number | null;
  newLine: number | null;
  /** Raw code content with leading `+` / `-` / ` ` stripped for code rows. */
  content: string;
  /** Optional inline changed character span inside `content` (for paired add/del edits). */
  emphasis?: InlineChangeRange | null;
}

export interface SplitDiffCell {
  kind: "ctx" | "add" | "del" | "empty";
  lineNumber: number | null;
  content: string;
  /** Index back into the parsed unified lines array (for syntax highlighting lookup). */
  sourceIndex: number | null;
  emphasis?: InlineChangeRange | null;
}

export type SplitDiffRow =
  | { type: "hunk"; content: string }
  | { type: "meta"; content: string }
  | { type: "pair"; left: SplitDiffCell; right: SplitDiffCell };

export interface EmphasizedHighlightSpan {
  text: string;
  role: ReviewHighlightSegment["role"];
  emphasized: boolean;
}

const HUNK_RE = /^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/;
const MAX_INLINE_DIFF_LEN = 400;

function computeInlineDiffRanges(
  oldText: string,
  newText: string,
): { oldRange: InlineChangeRange | null; newRange: InlineChangeRange | null } {
  if (!oldText || !newText) return { oldRange: null, newRange: null };
  if (oldText.length > MAX_INLINE_DIFF_LEN || newText.length > MAX_INLINE_DIFF_LEN) {
    return { oldRange: null, newRange: null };
  }
  if (oldText === newText) return { oldRange: null, newRange: null };

  const minLen = Math.min(oldText.length, newText.length);
  let prefix = 0;
  while (prefix < minLen && oldText.charCodeAt(prefix) === newText.charCodeAt(prefix)) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    oldText.charCodeAt(oldText.length - 1 - suffix) ===
      newText.charCodeAt(newText.length - 1 - suffix)
  ) {
    suffix += 1;
  }

  const oldEnd = oldText.length - suffix;
  const newEnd = newText.length - suffix;
  const unchanged = prefix + suffix;
  // Skip highlighting if almost the entire line changed — full-line tint is cleaner.
  if (unchanged < 2) return { oldRange: null, newRange: null };

  return {
    oldRange: oldEnd > prefix ? { start: prefix, end: oldEnd } : null,
    newRange: newEnd > prefix ? { start: prefix, end: newEnd } : null,
  };
}

function isFileMetaLine(line: string, inHunk: boolean): boolean {
  if (
    line.startsWith("diff --git") ||
    line.startsWith("index ") ||
    line.startsWith("new file mode") ||
    line.startsWith("deleted file mode") ||
    line.startsWith("old mode") ||
    line.startsWith("new mode") ||
    line.startsWith("similarity index") ||
    line.startsWith("rename from ") ||
    line.startsWith("rename to ") ||
    line.startsWith("copy from ") ||
    line.startsWith("copy to ") ||
    line.startsWith("Binary files ") ||
    line.startsWith("GIT binary patch") ||
    line.startsWith("\\ No newline at end of file")
  ) {
    return true;
  }
  if (!inHunk && (line.startsWith("--- ") || line.startsWith("+++ "))) {
    return true;
  }
  return false;
}

/**
 * Parse a unified git diff string into structured lines with old/new line numbers
 * and inline changed ranges for paired delete/add edits.
 */
export function parseReviewUnifiedDiff(raw: string): ParsedDiffLine[] {
  if (!raw) return [];
  const normalized = raw.replace(/\r\n?/g, "\n");
  const rawLines = normalized.endsWith("\n")
    ? normalized.slice(0, -1).split("\n")
    : normalized.split("\n");

  const parsed: ParsedDiffLine[] = [];
  let inHunk = false;
  let oldNum: number | null = null;
  let newNum: number | null = null;

  for (const line of rawLines) {
    if (line.startsWith("@@")) {
      inHunk = true;
      const match = line.match(HUNK_RE);
      if (match) {
        oldNum = Number(match[1]);
        newNum = Number(match[2]);
      }
      parsed.push({ kind: "hunk", oldLine: null, newLine: null, content: line });
      continue;
    }

    if (isFileMetaLine(line, inHunk)) {
      if (line.startsWith("diff --git")) inHunk = false;
      parsed.push({ kind: "meta", oldLine: null, newLine: null, content: line });
      continue;
    }

    if (inHunk && line.startsWith("+")) {
      parsed.push({
        kind: "add",
        oldLine: null,
        newLine: newNum,
        content: line.slice(1),
      });
      if (newNum !== null) newNum += 1;
      continue;
    }

    if (inHunk && line.startsWith("-")) {
      parsed.push({
        kind: "del",
        oldLine: oldNum,
        newLine: null,
        content: line.slice(1),
      });
      if (oldNum !== null) oldNum += 1;
      continue;
    }

    if (inHunk && (line.startsWith(" ") || line === "")) {
      parsed.push({
        kind: "ctx",
        oldLine: oldNum,
        newLine: newNum,
        content: line.startsWith(" ") ? line.slice(1) : "",
      });
      if (oldNum !== null) oldNum += 1;
      if (newNum !== null) newNum += 1;
      continue;
    }

    parsed.push({ kind: "meta", oldLine: null, newLine: null, content: line });
  }

  // Pair adjacent del+add blocks to attach subtle word/substring emphasis spans.
  let idx = 0;
  while (idx < parsed.length) {
    if (parsed[idx]!.kind !== "del") {
      idx += 1;
      continue;
    }
    const delStart = idx;
    while (idx < parsed.length && parsed[idx]!.kind === "del") idx += 1;
    const delEnd = idx;
    const addStart = idx;
    while (idx < parsed.length && parsed[idx]!.kind === "add") idx += 1;
    const addEnd = idx;

    const pairs = Math.min(delEnd - delStart, addEnd - addStart);
    for (let k = 0; k < pairs; k += 1) {
      const delLine = parsed[delStart + k]!;
      const addLine = parsed[addStart + k]!;
      const { oldRange, newRange } = computeInlineDiffRanges(delLine.content, addLine.content);
      delLine.emphasis = oldRange;
      addLine.emphasis = newRange;
    }
  }

  return parsed;
}

/**
 * Convert parsed unified diff lines into side-by-side split rows.
 */
export function buildSplitDiffRows(lines: readonly ParsedDiffLine[]): SplitDiffRow[] {
  const rows: SplitDiffRow[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    if (line.kind === "hunk") {
      rows.push({ type: "hunk", content: line.content });
      i += 1;
      continue;
    }
    if (line.kind === "meta") {
      rows.push({ type: "meta", content: line.content });
      i += 1;
      continue;
    }
    if (line.kind === "ctx") {
      rows.push({
        type: "pair",
        left: {
          kind: "ctx",
          lineNumber: line.oldLine,
          content: line.content,
          sourceIndex: i,
        },
        right: {
          kind: "ctx",
          lineNumber: line.newLine,
          content: line.content,
          sourceIndex: i,
        },
      });
      i += 1;
      continue;
    }

    const delIndices: number[] = [];
    while (i < lines.length && lines[i]!.kind === "del") {
      delIndices.push(i);
      i += 1;
    }
    const addIndices: number[] = [];
    while (i < lines.length && lines[i]!.kind === "add") {
      addIndices.push(i);
      i += 1;
    }

    const count = Math.max(delIndices.length, addIndices.length);
    for (let k = 0; k < count; k += 1) {
      const delIdx = delIndices[k];
      const addIdx = addIndices[k];
      const delLine = delIdx !== undefined ? lines[delIdx] : undefined;
      const addLine = addIdx !== undefined ? lines[addIdx] : undefined;
      rows.push({
        type: "pair",
        left: delLine
          ? {
              kind: "del",
              lineNumber: delLine.oldLine,
              content: delLine.content,
              sourceIndex: delIdx!,
              emphasis: delLine.emphasis,
            }
          : { kind: "empty", lineNumber: null, content: "", sourceIndex: null },
        right: addLine
          ? {
              kind: "add",
              lineNumber: addLine.newLine,
              content: addLine.content,
              sourceIndex: addIdx!,
              emphasis: addLine.emphasis,
            }
          : { kind: "empty", lineNumber: null, content: "", sourceIndex: null },
      });
    }
  }

  return rows;
}

/**
 * Split syntax-highlighted segments at an inline changed range `[start, end)`
 * so syntax colors and word-level change highlights compose cleanly.
 */
export function applyInlineEmphasis(
  segments: readonly ReviewHighlightSegment[],
  emphasis?: InlineChangeRange | null,
): EmphasizedHighlightSpan[] {
  if (!emphasis || emphasis.end <= emphasis.start) {
    return segments.map((seg) => ({ text: seg.text, role: seg.role, emphasized: false }));
  }

  const out: EmphasizedHighlightSpan[] = [];
  let offset = 0;

  for (const seg of segments) {
    const segStart = offset;
    const segEnd = offset + seg.text.length;
    offset = segEnd;

    if (segEnd <= emphasis.start || segStart >= emphasis.end) {
      out.push({ text: seg.text, role: seg.role, emphasized: false });
      continue;
    }

    if (segStart < emphasis.start) {
      out.push({
        text: seg.text.slice(0, emphasis.start - segStart),
        role: seg.role,
        emphasized: false,
      });
    }

    const midStart = Math.max(segStart, emphasis.start) - segStart;
    const midEnd = Math.min(segEnd, emphasis.end) - segStart;
    if (midEnd > midStart) {
      out.push({
        text: seg.text.slice(midStart, midEnd),
        role: seg.role,
        emphasized: true,
      });
    }

    if (segEnd > emphasis.end) {
      out.push({
        text: seg.text.slice(emphasis.end - segStart),
        role: seg.role,
        emphasized: false,
      });
    }
  }

  return out;
}
