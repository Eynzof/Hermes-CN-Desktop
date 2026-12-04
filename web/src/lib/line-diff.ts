// 按行比较两段文本（LCS），给人格版本对比用。SOUL.md 软上限 2 万字符，
// 行数通常几百行，O(n·m) 的表完全够用；超大输入退化成「整段替换」。

export type DiffLineType = "same" | "add" | "del";

export interface DiffLine {
  type: DiffLineType;
  text: string;
  /** 旧文本行号（从 1 开始），新增行没有。 */
  oldNo?: number;
  /** 新文本行号（从 1 开始），删除行没有。 */
  newNo?: number;
}

const MAX_CELLS = 4_000_000;

function splitLines(text: string): string[] {
  if (text === "") return [];
  return text.replace(/\r\n?/g, "\n").split("\n");
}

export function diffLines(before: string, after: string): DiffLine[] {
  const a = splitLines(before);
  const b = splitLines(after);

  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }

  const out: DiffLine[] = [];
  for (let i = 0; i < start; i += 1) out.push({ type: "same", text: a[i], oldNo: i + 1, newNo: i + 1 });

  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const n = midA.length;
  const m = midB.length;

  if (n * m > MAX_CELLS) {
    midA.forEach((text, i) => out.push({ type: "del", text, oldNo: start + i + 1 }));
    midB.forEach((text, j) => out.push({ type: "add", text, newNo: start + j + 1 }));
  } else if (n > 0 || m > 0) {
    // lcs[i][j] = midA[i..] 与 midB[j..] 的最长公共子序列长度
    const width = m + 1;
    const lcs = new Uint32Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i -= 1) {
      for (let j = m - 1; j >= 0; j -= 1) {
        lcs[i * width + j] =
          midA[i] === midB[j]
            ? lcs[(i + 1) * width + j + 1] + 1
            : Math.max(lcs[(i + 1) * width + j], lcs[i * width + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && midA[i] === midB[j]) {
        out.push({ type: "same", text: midA[i], oldNo: start + i + 1, newNo: start + j + 1 });
        i += 1;
        j += 1;
      } else if (i < n && (j >= m || lcs[(i + 1) * width + j] >= lcs[i * width + j + 1])) {
        // 相同代价时先出删除行，改动的行显示为「− 旧 / + 新」。
        out.push({ type: "del", text: midA[i], oldNo: start + i + 1 });
        i += 1;
      } else {
        out.push({ type: "add", text: midB[j], newNo: start + j + 1 });
        j += 1;
      }
    }
  }

  const tailOffsetA = endA;
  const tailOffsetB = endB;
  for (let k = 0; k < a.length - endA; k += 1) {
    out.push({ type: "same", text: a[tailOffsetA + k], oldNo: tailOffsetA + k + 1, newNo: tailOffsetB + k + 1 });
  }
  return out;
}

export interface DiffStats {
  added: number;
  removed: number;
}

export function diffStats(lines: readonly DiffLine[]): DiffStats {
  let added = 0;
  let removed = 0;
  for (const line of lines) {
    if (line.type === "add") added += 1;
    else if (line.type === "del") removed += 1;
  }
  return { added, removed };
}

export type DiffBlock =
  | { kind: "lines"; lines: DiffLine[] }
  | { kind: "collapsed"; count: number; lines: DiffLine[] };

/** 把大段未改动的行折叠起来，只在改动附近保留 context 行。 */
export function collapseDiff(lines: readonly DiffLine[], context = 3): DiffBlock[] {
  const keep = new Array<boolean>(lines.length).fill(false);
  lines.forEach((line, index) => {
    if (line.type === "same") return;
    for (let k = Math.max(0, index - context); k <= Math.min(lines.length - 1, index + context); k += 1) {
      keep[k] = true;
    }
  });
  const blocks: DiffBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const kept = keep[i];
    let j = i;
    while (j < lines.length && keep[j] === kept) j += 1;
    const chunk = lines.slice(i, j);
    if (kept || chunk.length <= 1) blocks.push({ kind: "lines", lines: chunk });
    else blocks.push({ kind: "collapsed", count: chunk.length, lines: chunk });
    i = j;
  }
  return blocks;
}
