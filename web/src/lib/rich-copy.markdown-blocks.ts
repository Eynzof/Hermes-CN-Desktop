const HEADING_LINE_RE = /^#{1,6}(?:[ \t]+|$)/;
const THEMATIC_BREAK_RE = /^(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;

export function isHorizontalWs(ch: string | undefined): boolean {
  return ch === " " || ch === "\t";
}

interface LineCursor {
  pos: number;
  absCol: number;
  virtualSpaces: number;
}

function advanceColumns(line: string, cur: LineCursor, maxCols: number): number {
  let consumed = 0;
  while (consumed < maxCols && cur.virtualSpaces > 0) {
    cur.virtualSpaces -= 1;
    cur.absCol += 1;
    consumed += 1;
  }
  while (consumed < maxCols && cur.pos < line.length && isHorizontalWs(line[cur.pos])) {
    const step = line[cur.pos] === "\t" ? 4 - (cur.absCol % 4) : 1;
    cur.pos += 1;
    if (consumed + step > maxCols) {
      const take = maxCols - consumed;
      cur.absCol += take;
      cur.virtualSpaces = step - take;
      consumed += take;
      break;
    }
    cur.absCol += step;
    consumed += step;
  }
  return consumed;
}

function measureLeadingIndent(
  line: string,
  cur: LineCursor,
): { indentCols: number; contentPos: number; contentCol: number; isBlank: boolean } {
  let indentCols = cur.virtualSpaces;
  let col = cur.absCol + cur.virtualSpaces;
  let pos = cur.pos;
  while (pos < line.length && isHorizontalWs(line[pos])) {
    const step = line[pos] === "\t" ? 4 - (col % 4) : 1;
    indentCols += step;
    col += step;
    pos += 1;
  }
  return {
    indentCols,
    contentPos: pos,
    contentCol: col,
    isBlank: pos >= line.length || line[pos] === "\r",
  };
}

function sliceAfterStrippingColumns(line: string, cur: LineCursor, colsToStrip: number): string {
  const copy: LineCursor = { ...cur };
  advanceColumns(line, copy, colsToStrip);
  const rest = line.slice(copy.pos);
  return copy.virtualSpaces > 0 ? " ".repeat(copy.virtualSpaces) + rest : rest;
}

/** 尝试在当前游标处匹配 `0..3` 列前导空白 + `>` + 可选 1 空格（含 `>\t` 虚拟空格折算）。 */
function tryConsumeBlockquote(line: string, cur: LineCursor): { afterBqPos: number } | null {
  const probe: LineCursor = { ...cur };
  let leadCols = 0;
  while (leadCols < 4 && probe.virtualSpaces > 0) {
    probe.virtualSpaces -= 1;
    probe.absCol += 1;
    leadCols += 1;
  }
  while (leadCols < 4 && probe.pos < line.length && isHorizontalWs(line[probe.pos])) {
    const step = line[probe.pos] === "\t" ? 4 - (probe.absCol % 4) : 1;
    if (leadCols + step >= 4) return null;
    leadCols += step;
    probe.absCol += step;
    probe.pos += 1;
  }
  if (leadCols >= 4 || probe.pos >= line.length || line[probe.pos] !== ">") return null;

  probe.pos += 1;
  probe.absCol += 1;
  if (probe.pos < line.length && line[probe.pos] === " ") {
    probe.pos += 1;
    probe.absCol += 1;
  } else if (probe.pos < line.length && line[probe.pos] === "\t") {
    const tabWidth = 4 - (probe.absCol % 4);
    probe.pos += 1;
    probe.absCol += 1;
    probe.virtualSpaces = tabWidth - 1;
  }

  cur.pos = probe.pos;
  cur.absCol = probe.absCol;
  cur.virtualSpaces = probe.virtualSpaces;
  return { afterBqPos: probe.pos };
}

/** 尝试在当前游标处匹配 `0..3` 列前导空白 + 列表标记（`-`/`*`/`+`/`1.`/`1)`）。 */
function tryConsumeListMarker(
  line: string,
  cur: LineCursor,
): { indent: number } | null {
  const lead = measureLeadingIndent(line, cur);
  if (lead.isBlank || lead.indentCols > 3) return null;
  const pos = lead.contentPos;
  const len = line.length;
  const ch = line[pos]!;
  let markerEnd = -1;

  if ((ch === "-" || ch === "*" || ch === "+") && (pos + 1 === len || isHorizontalWs(line[pos + 1]))) {
    markerEnd = pos + 1;
  } else if (ch >= "0" && ch <= "9") {
    let digits = pos;
    while (digits < len && digits - pos < 9 && line[digits]! >= "0" && line[digits]! <= "9") digits += 1;
    if (
      digits < len &&
      (line[digits] === "." || line[digits] === ")") &&
      (digits + 1 === len || isHorizontalWs(line[digits + 1]))
    ) {
      markerEnd = digits + 1;
    }
  }
  if (markerEnd === -1) return null;
  if (THEMATIC_BREAK_RE.test(line.slice(pos).trim())) return null;

  const markerWidth = markerEnd - pos;
  let afterPos = markerEnd;
  let afterCol = lead.contentCol + markerWidth;
  let spaceCols = 0;
  while (afterPos < len && isHorizontalWs(line[afterPos])) {
    const step = line[afterPos] === "\t" ? 4 - (afterCol % 4) : 1;
    afterCol += step;
    spaceCols += step;
    afterPos += 1;
  }

  // CommonMark §5.2：标记后为空行或 >= 5 列空白时，仅消耗 1 列作为列表项间隔，其余空白保留为缩进代码。
  if (afterPos >= len || spaceCols === 0 || spaceCols > 4) {
    const afterMarker: LineCursor = {
      pos: markerEnd,
      absCol: lead.contentCol + markerWidth,
      virtualSpaces: 0,
    };
    if (spaceCols > 4) {
      advanceColumns(line, afterMarker, 1);
    }
    cur.pos = afterMarker.pos;
    cur.absCol = afterMarker.absCol;
    cur.virtualSpaces = afterMarker.virtualSpaces;
    return { indent: lead.indentCols + markerWidth + 1 };
  }

  cur.pos = afterPos;
  cur.absCol = afterCol;
  cur.virtualSpaces = 0;
  return { indent: lead.indentCols + markerWidth + spaceCols };
}

export interface LinePrefixInfo {
  blockquoteDepth: number;
  indentCols: number;
  contentPos: number;
  contentCol: number;
  afterBqPos: number;
  isBlank: boolean;
}

/**
 * CommonMark §2.2 + §5.1 精确列宽前缀解析：
 * 正确处理 `>\t`（消耗 1 个虚拟空格后仅余 2–3 列，不误判为缩进代码块）与多层嵌套 `>>`。
 */
export function parseCommonMarkLinePrefix(line: string): LinePrefixInfo {
  const cur: LineCursor = { pos: 0, absCol: 0, virtualSpaces: 0 };
  let blockquoteDepth = 0;
  let afterBqPos = 0;
  for (;;) {
    const bq = tryConsumeBlockquote(line, cur);
    if (!bq) break;
    blockquoteDepth += 1;
    afterBqPos = bq.afterBqPos;
  }
  const lead = measureLeadingIndent(line, cur);
  return {
    blockquoteDepth,
    indentCols: lead.indentCols,
    contentPos: lead.contentPos,
    contentCol: lead.contentCol,
    afterBqPos,
    isBlank: lead.isBlank,
  };
}

/** 剥离指定列数的前导空白（支持 4 列制表符展开）。 */
export function stripLeadingColumns(text: string, colsToStrip: number): string {
  return sliceAfterStrippingColumns(text, { pos: 0, absCol: 0, virtualSpaces: 0 }, colsToStrip);
}

export interface CodeBlockLineState {
  inCode: boolean;
  kind: "none" | "fence-open" | "fence-body" | "fence-close" | "indented";
  bqDepth: number;
  contentPos: number;
  contentRest: string;
  /** 仅对 `fence-body` / `indented` 有效：剥离所属代码块容器前缀后的精确代码行文本。 */
  codeText: string;
  afterBqPos: number;
  hasListMarker: boolean;
  isBlank: boolean;
}

type ContainerFrame =
  | { kind: "bq" }
  | { kind: "list"; indent: number };

interface ActiveFence {
  marker: "`" | "~";
  length: number;
  containerDepth: number;
  bqDepth: number;
  fenceIndent: number;
}

interface ActiveIndentedCode {
  containerDepth: number;
  bqDepth: number;
}

function matchOpenFenceAt(
  line: string,
  pos: number,
): { marker: "`" | "~"; length: number } | null {
  const ch = line[pos];
  if (ch !== "`" && ch !== "~") return null;
  let run = 0;
  while (pos + run < line.length && line[pos + run] === ch) run += 1;
  if (run < 3) return null;
  if (ch === "`" && line.slice(pos + run).includes("`")) return null;
  return { marker: ch, length: run };
}

function matchExistingContainers(
  line: string,
  stack: readonly ContainerFrame[],
  limit = stack.length,
): {
  cur: LineCursor;
  matchedDepth: number;
  matchedBqDepth: number;
  afterBqPos: number;
} {
  const cur: LineCursor = { pos: 0, absCol: 0, virtualSpaces: 0 };
  let matchedDepth = 0;
  let matchedBqDepth = 0;
  let afterBqPos = 0;

  for (let k = 0; k < limit; k += 1) {
    const frame = stack[k]!;
    if (frame.kind === "bq") {
      const bq = tryConsumeBlockquote(line, cur);
      if (!bq) break;
      matchedBqDepth += 1;
      afterBqPos = bq.afterBqPos;
      matchedDepth += 1;
    } else {
      const lead = measureLeadingIndent(line, cur);
      if (lead.isBlank) {
        // 空行保持外层列表容器存活，不消耗其后尚未出现的块标记。
        matchedDepth += 1;
        continue;
      }
      if (lead.indentCols < frame.indent) break;
      advanceColumns(line, cur, frame.indent);
      matchedDepth += 1;
    }
  }

  return { cur, matchedDepth, matchedBqDepth, afterBqPos };
}

/**
 * 统一 CommonMark §5 容器栈 + §4.4 缩进代码 + §4.5 围栏代码块扫描器：
 * - 任意交错嵌套的引用与列表（`> -`、`- >`、`1.  \n\n    > \`\`\``、`>\t`）统一追踪；
 * - 闭合围栏严格要求容器栈精确匹配且 `0 <= relIndent <= 3`，任意更深 `>`（如 `> \`\`\`\`` 或 `>> \`\`\`\``）
 *   均按围栏内字面代码处理；
 * - 保护非段落延续态下的 CommonMark §4.4 缩进代码块（顶层、引用内、列表项内含 `-     code`），
 *   其内不开围栏、不注册引用定义、不解析图片。
 */
export function computeCodeFenceLineStates(lines: readonly string[]): CodeBlockLineState[] {
  const states: CodeBlockLineState[] = [];
  const containerStack: ContainerFrame[] = [];
  let activeFence: ActiveFence | null = null;
  let indentedCode: ActiveIndentedCode | null = null;
  let inParagraph = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;

    if (activeFence) {
      const matched = matchExistingContainers(line, containerStack, activeFence.containerDepth);
      if (matched.matchedDepth < activeFence.containerDepth) {
        activeFence = null;
        containerStack.length = matched.matchedDepth;
        inParagraph = false;
      } else {
        const lead = measureLeadingIndent(line, matched.cur);
        if (
          !lead.isBlank &&
          lead.indentCols <= 3 &&
          line[lead.contentPos] === activeFence.marker
        ) {
          let run = 0;
          while (
            lead.contentPos + run < line.length &&
            line[lead.contentPos + run] === activeFence.marker
          ) {
            run += 1;
          }
          if (run >= activeFence.length && /^[ \t]*$/.test(line.slice(lead.contentPos + run))) {
            states.push({
              inCode: true,
              kind: "fence-close",
              bqDepth: activeFence.bqDepth,
              contentPos: lead.contentPos,
              contentRest: line.slice(lead.contentPos),
              codeText: "",
              afterBqPos: matched.afterBqPos,
              hasListMarker: false,
              isBlank: false,
            });
            activeFence = null;
            inParagraph = false;
            continue;
          }
        }
        states.push({
          inCode: true,
          kind: "fence-body",
          bqDepth: activeFence.bqDepth,
          contentPos: lead.contentPos,
          contentRest: line.slice(lead.contentPos),
          codeText: lead.isBlank
            ? ""
            : sliceAfterStrippingColumns(line, matched.cur, activeFence.fenceIndent),
          afterBqPos: matched.afterBqPos,
          hasListMarker: false,
          isBlank: lead.isBlank,
        });
        continue;
      }
    }

    const matched = matchExistingContainers(line, containerStack);
    const matchedLead = measureLeadingIndent(line, matched.cur);

    if (indentedCode) {
      if (matchedLead.isBlank) {
        if (matched.matchedDepth < indentedCode.containerDepth) {
          indentedCode = null;
        }
        containerStack.length = matched.matchedDepth;
        inParagraph = false;
        states.push({
          inCode: false,
          kind: "none",
          bqDepth: matched.matchedBqDepth,
          contentPos: matchedLead.contentPos,
          contentRest: "",
          codeText: "",
          afterBqPos: matched.afterBqPos,
          hasListMarker: false,
          isBlank: true,
        });
        continue;
      }
      if (matched.matchedDepth >= indentedCode.containerDepth && matchedLead.indentCols >= 4) {
        states.push({
          inCode: true,
          kind: "indented",
          bqDepth: indentedCode.bqDepth,
          contentPos: matchedLead.contentPos,
          contentRest: line.slice(matchedLead.contentPos),
          codeText: sliceAfterStrippingColumns(line, matched.cur, 4),
          afterBqPos: matched.afterBqPos,
          hasListMarker: false,
          isBlank: false,
        });
        inParagraph = false;
        continue;
      }
      indentedCode = null;
    }

    if (matchedLead.isBlank) {
      containerStack.length = matched.matchedDepth;
      inParagraph = false;
      states.push({
        inCode: false,
        kind: "none",
        bqDepth: matched.matchedBqDepth,
        contentPos: matchedLead.contentPos,
        contentRest: "",
        codeText: "",
        afterBqPos: matched.afterBqPos,
        hasListMarker: false,
        isBlank: true,
      });
      continue;
    }

    containerStack.length = matched.matchedDepth;
    const cur: LineCursor = { ...matched.cur };
    let bqDepth = matched.matchedBqDepth;
    let afterBqPos = matched.afterBqPos;
    let hasListMarker = false;
    let openedContainer = false;

    for (;;) {
      const bq = tryConsumeBlockquote(line, cur);
      if (bq) {
        containerStack.push({ kind: "bq" });
        bqDepth += 1;
        afterBqPos = bq.afterBqPos;
        openedContainer = true;
        inParagraph = false;
        continue;
      }
      const lm = tryConsumeListMarker(line, cur);
      if (lm) {
        containerStack.push({ kind: "list", indent: lm.indent });
        hasListMarker = true;
        openedContainer = true;
        inParagraph = false;
        // 若列表标记后剩余 >= 4 列缩进（如 `-     code`），跳出循环立即进入缩进代码块判定。
        if (measureLeadingIndent(line, cur).indentCols >= 4) break;
        continue;
      }
      break;
    }

    const lead = measureLeadingIndent(line, cur);

    if (lead.isBlank) {
      inParagraph = false;
      states.push({
        inCode: false,
        kind: "none",
        bqDepth,
        contentPos: lead.contentPos,
        contentRest: "",
        codeText: "",
        afterBqPos,
        hasListMarker,
        isBlank: true,
      });
      continue;
    }

    if ((!inParagraph || openedContainer) && lead.indentCols >= 4) {
      indentedCode = { containerDepth: containerStack.length, bqDepth };
      states.push({
        inCode: true,
        kind: "indented",
        bqDepth,
        contentPos: lead.contentPos,
        contentRest: line.slice(lead.contentPos),
        codeText: sliceAfterStrippingColumns(line, cur, 4),
        afterBqPos,
        hasListMarker,
        isBlank: false,
      });
      inParagraph = false;
      continue;
    }

    if (lead.indentCols <= 3) {
      const open = matchOpenFenceAt(line, lead.contentPos);
      if (open) {
        activeFence = {
          marker: open.marker,
          length: open.length,
          containerDepth: containerStack.length,
          bqDepth,
          fenceIndent: lead.indentCols,
        };
        states.push({
          inCode: true,
          kind: "fence-open",
          bqDepth,
          contentPos: lead.contentPos,
          contentRest: line.slice(lead.contentPos),
          codeText: "",
          afterBqPos,
          hasListMarker,
          isBlank: false,
        });
        inParagraph = false;
        continue;
      }
    }

    const contentRest = line.slice(lead.contentPos);
    states.push({
      inCode: false,
      kind: "none",
      bqDepth,
      contentPos: lead.contentPos,
      contentRest,
      codeText: "",
      afterBqPos,
      hasListMarker,
      isBlank: false,
    });

    const trimmedRest = contentRest.trim();
    inParagraph = Boolean(
      trimmedRest &&
        !HEADING_LINE_RE.test(trimmedRest) &&
        !THEMATIC_BREAK_RE.test(trimmedRest),
    );
  }

  return states;
}
