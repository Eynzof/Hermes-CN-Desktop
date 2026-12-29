import s from "./tool-diff-view.module.css";

export type ToolDiffLineKind = "add" | "remove" | "context" | "hunk" | "meta";

export interface ToolDiffLine {
  kind: ToolDiffLineKind;
  text: string;
  oldLine?: number;
  newLine?: number;
}

export interface ToolDiffStats {
  added: number;
  removed: number;
}

const MAX_LCS_CELLS = 40_000;
const HUNK_HEADER_RE = /^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/;

const UNIFIED_FILE_HEADER_RE = /^(?:\+\+\+|---)\s/;
const MULTI_FILE_HEADER_IN_HUNK_RE = /^(?:\+\+\+|---)\s+(?:[ab]\/|\/dev\/null)/;

export function classifyToolDiffLine(line: string, inHunk = false): ToolDiffLineKind {
  if (line.startsWith("@@")) return "hunk";
  if (
    line.startsWith("diff --git") ||
    line.startsWith("index ") ||
    line.startsWith("*** Begin Patch") ||
    line.startsWith("*** End Patch") ||
    line.startsWith("*** Update File:") ||
    line.startsWith("*** Add File:") ||
    line.startsWith("*** Delete File:")
  ) {
    return "meta";
  }
  if (!inHunk ? UNIFIED_FILE_HEADER_RE.test(line) : MULTI_FILE_HEADER_IN_HUNK_RE.test(line)) {
    return "meta";
  }
  if (line.startsWith("+")) return "add";
  if (line.startsWith("-")) return "remove";
  return "context";
}

/**
 * Parse a unified diff / patch payload into structured diff lines with line numbers and +/- stats.
 */
export function parseUnifiedToolDiff(raw: string): {
  lines: ToolDiffLine[];
  stats: ToolDiffStats;
} {
  if (!raw) return { lines: [], stats: { added: 0, removed: 0 } };
  const split = raw.replace(/\r\n?/g, "\n").split("\n");
  if (split.length > 1 && split[split.length - 1] === "") {
    split.pop();
  }

  const lines: ToolDiffLine[] = [];
  let added = 0;
  let removed = 0;
  let oldNum: number | undefined;
  let newNum: number | undefined;
  let inHunk = false;

  for (const text of split) {
    const kind = classifyToolDiffLine(text, inHunk);
    if (kind === "hunk") {
      inHunk = true;
      const match = text.match(HUNK_HEADER_RE);
      if (match) {
        oldNum = Number(match[1]);
        newNum = Number(match[2]);
      }
      lines.push({ kind, text });
    } else if (kind === "meta") {
      inHunk = false;
      lines.push({ kind, text });
    } else if (kind === "add") {
      added += 1;
      lines.push({ kind, text, newLine: newNum });
      if (newNum !== undefined) newNum += 1;
    } else if (kind === "remove") {
      removed += 1;
      lines.push({ kind, text, oldLine: oldNum });
      if (oldNum !== undefined) oldNum += 1;
    } else {
      lines.push({ kind, text, oldLine: oldNum, newLine: newNum });
      if (oldNum !== undefined) oldNum += 1;
      if (newNum !== undefined) newNum += 1;
    }
  }

  return { lines, stats: { added, removed } };
}

function splitCleanLines(text: string): string[] {
  if (text.length === 0) return [];
  const normalized = text.replace(/\r\n?/g, "\n");
  return normalized.split("\n");
}

/**
 * Build structured diff lines with unchanged surrounding context lines from `old_string` / `new_string`.
 * Uses exact line-level LCS for normal edits and falls back to common prefix/suffix framing on huge edits.
 */
export function buildToolDiffFromStrings(
  oldStr: string | undefined,
  newStr: string | undefined,
): { lines: ToolDiffLine[]; text: string; stats: ToolDiffStats } {
  const oldLines = oldStr !== undefined ? splitCleanLines(oldStr) : [];
  const newLines = newStr !== undefined ? splitCleanLines(newStr) : [];

  const ops: Array<{ kind: "context" | "remove" | "add"; content: string }> = [];

  if (oldLines.length === 0) {
    for (const line of newLines) ops.push({ kind: "add", content: line });
  } else if (newLines.length === 0) {
    for (const line of oldLines) ops.push({ kind: "remove", content: line });
  } else if (oldLines.length * newLines.length <= MAX_LCS_CELLS) {
    const m = oldLines.length;
    const n = newLines.length;
    const dp = new Int32Array((m + 1) * (n + 1));
    const stride = n + 1;
    for (let i = m - 1; i >= 0; i -= 1) {
      for (let j = n - 1; j >= 0; j -= 1) {
        dp[i * stride + j] =
          oldLines[i] === newLines[j]
            ? dp[(i + 1) * stride + (j + 1)]! + 1
            : Math.max(dp[(i + 1) * stride + j]!, dp[i * stride + (j + 1)]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (oldLines[i] === newLines[j]) {
        ops.push({ kind: "context", content: oldLines[i]! });
        i += 1;
        j += 1;
      } else if (dp[(i + 1) * stride + j]! >= dp[i * stride + (j + 1)]!) {
        ops.push({ kind: "remove", content: oldLines[i]! });
        i += 1;
      } else {
        ops.push({ kind: "add", content: newLines[j]! });
        j += 1;
      }
    }
    while (i < m) {
      ops.push({ kind: "remove", content: oldLines[i]! });
      i += 1;
    }
    while (j < n) {
      ops.push({ kind: "add", content: newLines[j]! });
      j += 1;
    }
  } else {
    let prefix = 0;
    while (
      prefix < oldLines.length &&
      prefix < newLines.length &&
      oldLines[prefix] === newLines[prefix]
    ) {
      prefix += 1;
    }
    let suffix = 0;
    while (
      suffix < oldLines.length - prefix &&
      suffix < newLines.length - prefix &&
      oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
    ) {
      suffix += 1;
    }
    for (let i = 0; i < prefix; i += 1) ops.push({ kind: "context", content: oldLines[i]! });
    for (let i = prefix; i < oldLines.length - suffix; i += 1) {
      ops.push({ kind: "remove", content: oldLines[i]! });
    }
    for (let j = prefix; j < newLines.length - suffix; j += 1) {
      ops.push({ kind: "add", content: newLines[j]! });
    }
    for (let i = oldLines.length - suffix; i < oldLines.length; i += 1) {
      ops.push({ kind: "context", content: oldLines[i]! });
    }
  }

  let oldNum = 1;
  let newNum = 1;
  let added = 0;
  let removed = 0;
  const lines: ToolDiffLine[] = [];

  for (const op of ops) {
    if (op.kind === "remove") {
      removed += 1;
      lines.push({ kind: "remove", text: `- ${op.content}`, oldLine: oldNum++ });
    } else if (op.kind === "add") {
      added += 1;
      lines.push({ kind: "add", text: `+ ${op.content}`, newLine: newNum++ });
    } else {
      lines.push({ kind: "context", text: `  ${op.content}`, oldLine: oldNum++, newLine: newNum++ });
    }
  }

  return {
    lines,
    text: lines.map((line) => line.text).join("\n"),
    stats: { added, removed },
  };
}

export function ToolDiffStatsBadge({ stats }: { stats: ToolDiffStats }) {
  if (stats.added === 0 && stats.removed === 0) return null;
  return (
    <span className={s.diffStats} aria-label={`新增 ${stats.added} 行，删除 ${stats.removed} 行`}>
      {stats.added > 0 ? <span className={s.diffStatAdd}>+{stats.added}</span> : null}
      {stats.removed > 0 ? <span className={s.diffStatRemove}>-{stats.removed}</span> : null}
    </span>
  );
}

export interface ToolDiffViewProps {
  lines: readonly ToolDiffLine[];
  unclamped?: boolean;
  showLineNumbers?: boolean;
  className?: string;
}

export function ToolDiffView({
  lines,
  unclamped = false,
  showLineNumbers = false,
  className,
}: ToolDiffViewProps) {
  const hasLineNums =
    showLineNumbers &&
    lines.some((line) => line.oldLine !== undefined || line.newLine !== undefined);

  return (
    <div
      className={className ? `${s.diffScroll} ${className}` : s.diffScroll}
      data-testid="tool-diff-view"
      data-unclamped={unclamped ? "true" : undefined}
      role="region"
      aria-label="代码变更差异"
    >
      <div className={s.diffLines}>
        {lines.map((line, index) => (
          <div key={index} className={s.diffLine} data-diff-kind={line.kind}>
            {hasLineNums ? (
              <span className={s.diffGutter} aria-hidden="true">
                <span className={s.diffLineNum}>{line.oldLine ?? ""}</span>
                <span className={s.diffLineNum}>{line.newLine ?? ""}</span>
              </span>
            ) : null}
            <code className={s.diffCode}>{line.text || " "}</code>
          </div>
        ))}
      </div>
    </div>
  );
}
