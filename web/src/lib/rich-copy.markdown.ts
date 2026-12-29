import { isImageReference, isLikelyLocalFilePath } from "@/lib/message-images";
import {
  computeCodeFenceLineStates,
  isHorizontalWs,
  parseCommonMarkLinePrefix,
  stripLeadingColumns,
  type CodeBlockLineState,
  type LinePrefixInfo,
} from "./rich-copy.markdown-blocks";

export {
  computeCodeFenceLineStates,
  parseCommonMarkLinePrefix,
  stripLeadingColumns,
  type CodeBlockLineState,
  type LinePrefixInfo,
};

const SAFE_LINK_HREF_RE = /^(?:https?:|mailto:)/i;
const WINDOWS_PATH_PREFIX_RE = /^(?:[A-Za-z]:[\\/]|\\\\)/;
const ASCII_PUNCT_RE = /^[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]$/;
const TRAILING_QUOTED_TITLE_RE = /\s+(?:"[^"\n]*"|'[^'\n]*')\s*$/;

export function isLocalFilesystemTarget(target: string): boolean {
  const trimmed = target.trim();
  return Boolean(trimmed) && (isLikelyLocalFilePath(trimmed) || /^file:/i.test(trimmed));
}

function escapeHtmlTextLocal(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\u00A0/g, "&nbsp;");
}

function escapeHtmlAttrLocal(value: string): string {
  return escapeHtmlTextLocal(value).replace(/"/g, "&quot;");
}

function normalizeRefLabel(label: string): string {
  return label.trim().replace(/\s+/g, " ").toLowerCase();
}

/** 跳过行内允许的水平空白及至多一个换行符（CommonMark §6.3：不跨空行）。 */
function skipInlineWs(text: string, start: number): number {
  let pos = start;
  let sawNewline = false;
  while (pos < text.length) {
    const ch = text[pos];
    if (ch === " " || ch === "\t") {
      pos += 1;
      continue;
    }
    if (ch === "\n" && !sawNewline) {
      // 若下一行仍是空行则不越过段落边界
      let probe = pos + 1;
      while (probe < text.length && isHorizontalWs(text[probe])) probe += 1;
      if (probe < text.length && text[probe] === "\n") break;
      sawNewline = true;
      pos += 1;
      continue;
    }
    break;
  }
  return pos;
}

/** 扫描 CommonMark 行内代码跨度（支持任意长度反引号序列），找不到配对则返回 -1。 */
function findCodeSpanEnd(text: string, start: number): number {
  let ticks = 0;
  while (start + ticks < text.length && text[start + ticks] === "`") ticks += 1;
  if (ticks === 0) return -1;
  let pos = start + ticks;
  while (pos < text.length) {
    if (text[pos] === "`") {
      let run = 0;
      while (pos + run < text.length && text[pos + run] === "`") run += 1;
      if (run === ticks) return pos + run;
      pos += run;
    } else {
      pos += 1;
    }
  }
  return -1;
}

/** 从 `start`（指向 `[`）扫描平衡方括号内容，支持嵌套 `[...]` 与跨行（不越空行）。 */
function parseBalancedBrackets(text: string, start: number): { content: string; end: number } | null {
  if (text[start] !== "[") return null;
  let depth = 0;
  let pos = start;
  while (pos < text.length) {
    const ch = text[pos]!;
    if (ch === "\n") {
      let probe = pos + 1;
      while (probe < text.length && isHorizontalWs(text[probe])) probe += 1;
      if (probe < text.length && text[probe] === "\n") return null;
    }
    if (ch === "\\" && pos + 1 < text.length && ASCII_PUNCT_RE.test(text[pos + 1]!)) {
      pos += 2;
      continue;
    }
    if (ch === "`") {
      const codeEnd = findCodeSpanEnd(text, pos);
      if (codeEnd > pos) {
        pos = codeEnd;
        continue;
      }
    }
    if (ch === "[") {
      depth += 1;
    } else if (ch === "]") {
      depth -= 1;
      if (depth === 0) {
        return { content: text.slice(start + 1, pos), end: pos + 1 };
      }
    }
    pos += 1;
  }
  return null;
}

/**
 * 解析 CommonMark 链接/图片 destination：
 * - 允许前导空格与单个换行（`(\n  /Users/demo/b.png\n)`）；
 * - 完整保留 Windows 路径（`C:\图片\生成.png`、`<C:\图片\生成.png>`）中的反斜杠；
 * - 对非 Windows 路径仅按 CommonMark §2.4 反转义 ASCII 标点，支持平衡括号路径。
 */
function parseDestination(
  text: string,
  start: number,
  stopAtCloseParen: boolean,
): { destination: string; end: number } | null {
  const pos = stopAtCloseParen ? skipInlineWs(text, start) : (() => {
    let p = start;
    while (p < text.length && isHorizontalWs(text[p])) p += 1;
    return p;
  })();
  if (pos >= text.length) return null;

  if (text[pos] === "<") {
    const isWin = WINDOWS_PATH_PREFIX_RE.test(text.slice(pos + 1));
    let cur = pos + 1;
    let out = "";
    while (cur < text.length) {
      const ch = text[cur]!;
      if (!isWin && ch === "\\" && cur + 1 < text.length && ASCII_PUNCT_RE.test(text[cur + 1]!)) {
        out += text[cur + 1]!;
        cur += 2;
        continue;
      }
      if (ch === ">") {
        const dest = out.trim();
        return dest ? { destination: dest, end: cur + 1 } : null;
      }
      if (ch === "\n" || ch === "\r" || ch === "<") return null;
      out += ch;
      cur += 1;
    }
    return null;
  }

  const isWin = WINDOWS_PATH_PREFIX_RE.test(text.slice(pos));
  let cur = pos;
  let parenDepth = 0;
  let out = "";
  while (cur < text.length) {
    const ch = text[cur]!;
    if (!isWin && ch === "\\" && cur + 1 < text.length && ASCII_PUNCT_RE.test(text[cur + 1]!)) {
      out += text[cur + 1]!;
      cur += 2;
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") break;
    if (ch === "(") {
      parenDepth += 1;
      out += ch;
      cur += 1;
      continue;
    }
    if (ch === ")") {
      if (parenDepth === 0) {
        if (stopAtCloseParen) break;
        out += ch;
        cur += 1;
        continue;
      }
      parenDepth -= 1;
      out += ch;
      cur += 1;
      continue;
    }
    out += ch;
    cur += 1;
  }

  if (!out || parenDepth !== 0) return null;
  return { destination: out, end: cur };
}

/** 跳过可选引号/括号包裹的 title（允许内部单换行，不跨空行）。 */
function skipOptionalTitle(text: string, start: number, allowNewline = true): number {
  const pos = allowNewline ? skipInlineWs(text, start) : (() => {
    let p = start;
    while (p < text.length && isHorizontalWs(text[p])) p += 1;
    return p;
  })();
  if (pos >= text.length) return start;
  const open = text[pos];
  if (open !== "\"" && open !== "'" && open !== "(") return start;
  const close = open === "(" ? ")" : open;
  let cur = pos + 1;
  while (cur < text.length) {
    const ch = text[cur]!;
    if (ch === "\n") {
      if (!allowNewline) return start;
      let probe = cur + 1;
      while (probe < text.length && isHorizontalWs(text[probe])) probe += 1;
      if (probe < text.length && text[probe] === "\n") return start;
    }
    if (ch === "\\" && cur + 1 < text.length && ASCII_PUNCT_RE.test(text[cur + 1]!)) {
      cur += 2;
      continue;
    }
    if (ch === close) return cur + 1;
    cur += 1;
  }
  return start;
}

function isStandaloneTitleLine(rest: string): boolean {
  const trimmed = rest.trim();
  if (!trimmed) return false;
  const end = skipOptionalTitle(trimmed, 0, false);
  return end > 0 && end === trimmed.length;
}

/**
 * 解析行内 `(destination [title])`（CommonMark §6.3）：
 * 支持 `(` 后、目标与标题间、标题与 `)` 间及多行标题内换行，以及含裸空格的本地图片路径。
 */
function parseInlineTarget(
  text: string,
  start: number,
  isImage: boolean,
): { destination: string; end: number } | null {
  if (text[start] !== "(") return null;

  const dest = parseDestination(text, start + 1, true);
  if (dest) {
    let pos = skipInlineWs(text, dest.end);
    if (pos < text.length && text[pos] !== ")") {
      // CommonMark §6.3: 目标与标题之间必须有空白（含换行）
      if (pos > dest.end) {
        const afterTitle = skipOptionalTitle(text, pos, true);
        if (afterTitle > pos) {
          pos = skipInlineWs(text, afterTitle);
        }
      }
    }
    if (text[pos] === ")") {
      return { destination: dest.destination, end: pos + 1 };
    }
  }

  // 含空格裸本地图片路径兜底（如 `![a](C:/图片/生成 结果.png)`、`![b](/Users/demo/my photo.png)`）
  if (isImage) {
    let cur = start + 1;
    let depth = 0;
    while (cur < text.length) {
      const ch = text[cur]!;
      if (ch === "\n") {
        let probe = cur + 1;
        while (probe < text.length && isHorizontalWs(text[probe])) probe += 1;
        if (probe < text.length && text[probe] === "\n") return null;
      }
      if (ch === "(") {
        depth += 1;
      } else if (ch === ")") {
        if (depth === 0) break;
        depth -= 1;
      }
      cur += 1;
    }
    if (text[cur] !== ")") return null;
    const rawInside = text.slice(start + 1, cur).trim();
    if (!rawInside || rawInside.startsWith("<")) return null;
    const candidate = rawInside.replace(TRAILING_QUOTED_TITLE_RE, "").trim();
    if (candidate && !candidate.includes("\n") && (isLocalFilesystemTarget(candidate) || isImageReference(candidate))) {
      return { destination: candidate, end: cur + 1 };
    }
  }

  return null;
}

function parseRefDefDestinationOnLine(raw: string): { destination: string; hasTitle: boolean } | null {
  const dest = parseDestination(raw, 0, false);
  if (dest) {
    let rest = dest.end;
    while (rest < raw.length && isHorizontalWs(raw[rest])) rest += 1;
    if (rest === raw.length) return { destination: dest.destination, hasTitle: false };
    const afterTitle = skipOptionalTitle(raw, rest, false);
    if (afterTitle > rest) {
      let tail = afterTitle;
      while (tail < raw.length && isHorizontalWs(raw[tail])) tail += 1;
      if (tail === raw.length) return { destination: dest.destination, hasTitle: true };
    }
  }

  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith("<")) return null;
  const withoutTitle = trimmed.replace(TRAILING_QUOTED_TITLE_RE, "").trim();
  if (withoutTitle && (isLocalFilesystemTarget(withoutTitle) || isImageReference(withoutTitle))) {
    return { destination: withoutTitle, hasTitle: withoutTitle.length !== trimmed.length };
  }
  return null;
}

export interface MarkdownReferenceDefs {
  defs: Map<string, string>;
  defLines: Map<number, string>;
}

/**
 * 扫描全部非代码行中的 CommonMark 引用定义：
 * 支持顶层、带 Tab 引用（`>\t[pic]: ...`）、列表内（`- [pic]:\n  ...`）、嵌套引用列表（`> - [pic]: ...`）与多行定义。
 */
export function extractMarkdownReferenceDefs(
  lines: readonly string[],
  blockStates: readonly CodeBlockLineState[] = computeCodeFenceLineStates(lines),
): MarkdownReferenceDefs {
  const defs = new Map<string, string>();
  const defLines = new Map<number, string>();

  for (let i = 0; i < lines.length; i += 1) {
    const state = blockStates[i];
    if (!state || state.inCode || state.isBlank) continue;

    const rest = state.contentRest;
    if (!rest.startsWith("[")) continue;

    const labelBracket = parseBalancedBrackets(rest, 0);
    if (!labelBracket) continue;
    const normLabel = normalizeRefLabel(labelBracket.content);
    if (!normLabel || rest[labelBracket.end] !== ":") continue;

    const afterColon = rest.slice(labelBracket.end + 1);
    let parsed: { destination: string; hasTitle: boolean } | null = null;
    const consumed: number[] = [];

    if (afterColon.trim()) {
      parsed = parseRefDefDestinationOnLine(afterColon);
      if (parsed) consumed.push(i);
    } else if (i + 1 < lines.length) {
      const next = blockStates[i + 1];
      if (
        next &&
        !next.inCode &&
        !next.isBlank &&
        !next.hasListMarker &&
        next.bqDepth === state.bqDepth &&
        next.contentRest.trim()
      ) {
        parsed = parseRefDefDestinationOnLine(next.contentRest);
        if (parsed) consumed.push(i, i + 1);
      }
    }

    if (!parsed || consumed.length === 0) continue;

    const lastIdx = consumed[consumed.length - 1]!;
    if (!parsed.hasTitle && lastIdx + 1 < lines.length) {
      const maybeTitle = blockStates[lastIdx + 1];
      if (
        maybeTitle &&
        !maybeTitle.inCode &&
        !maybeTitle.isBlank &&
        !maybeTitle.hasListMarker &&
        maybeTitle.bqDepth === state.bqDepth &&
        isStandaloneTitleLine(maybeTitle.contentRest)
      ) {
        consumed.push(lastIdx + 1);
      }
    }

    if (!defs.has(normLabel)) defs.set(normLabel, parsed.destination);
    for (const lineIdx of consumed) defLines.set(lineIdx, parsed.destination);
    i = consumed[consumed.length - 1]!;
  }

  return { defs, defLines };
}

interface ScannedMediaNode {
  isImage: boolean;
  start: number;
  end: number;
  label: string;
  destination: string;
}

/** 从 `pos`（指向 `![` 或 `[`）解析 CommonMark 图片或链接节点（行内 / 完整引用 / 折叠引用 / 快捷引用）。 */
function parseMediaAt(
  text: string,
  pos: number,
  defs: ReadonlyMap<string, string>,
): ScannedMediaNode | null {
  const isImage = text[pos] === "!" && text[pos + 1] === "[";
  const bracketStart = isImage ? pos + 1 : pos;
  if (text[bracketStart] !== "[") return null;

  const altBracket = parseBalancedBrackets(text, bracketStart);
  if (!altBracket) return null;

  const nextChar = text[altBracket.end];
  if (nextChar === "(") {
    const inline = parseInlineTarget(text, altBracket.end, isImage);
    if (inline) {
      return {
        isImage,
        start: pos,
        end: inline.end,
        label: altBracket.content,
        destination: inline.destination,
      };
    }
  }

  if (nextChar === "[") {
    const refBracket = parseBalancedBrackets(text, altBracket.end);
    if (refBracket) {
      const key = normalizeRefLabel(refBracket.content || altBracket.content);
      const dest = key ? defs.get(key) : undefined;
      if (dest !== undefined) {
        return {
          isImage,
          start: pos,
          end: refBracket.end,
          label: altBracket.content,
          destination: dest,
        };
      }
    }
  }

  const shortcutKey = normalizeRefLabel(altBracket.content);
  const shortcutDest = shortcutKey ? defs.get(shortcutKey) : undefined;
  if (shortcutDest !== undefined) {
    return {
      isImage,
      start: pos,
      end: altBracket.end,
      label: altBracket.content,
      destination: shortcutDest,
    };
  }

  return null;
}

/**
 * CommonMark §6.4 图片纯文本 alt 提取：
 * 递归剥离标签内嵌套图片与链接语法，仅提取纯文本（绝不触发内层图片读取，杜绝 alt 泄露本地路径）。
 */
export function extractPlainAltText(
  rawLabel: string,
  defs: ReadonlyMap<string, string>,
  depth = 0,
): string {
  if (!rawLabel) return "";
  if (depth >= 6) return rawLabel.replace(/\s+/g, " ").trim();

  let out = "";
  let pos = 0;
  while (pos < rawLabel.length) {
    const ch = rawLabel[pos]!;
    if (ch === "\\" && pos + 1 < rawLabel.length && ASCII_PUNCT_RE.test(rawLabel[pos + 1]!)) {
      out += rawLabel[pos + 1]!;
      pos += 2;
      continue;
    }
    if (ch === "`") {
      const codeEnd = findCodeSpanEnd(rawLabel, pos);
      if (codeEnd > pos) {
        let ticks = 0;
        while (pos + ticks < codeEnd && rawLabel[pos + ticks] === "`") ticks += 1;
        out += rawLabel.slice(pos + ticks, codeEnd - ticks);
        pos = codeEnd;
        continue;
      }
    }
    if ((ch === "!" && rawLabel[pos + 1] === "[") || ch === "[") {
      const node = parseMediaAt(rawLabel, pos, defs);
      if (node) {
        out += extractPlainAltText(node.label, defs, depth + 1);
        pos = node.end;
        continue;
      }
    }
    out += ch === "\n" ? " " : ch;
    pos += 1;
  }

  return out
    .replace(/\*\*([^*\n]+?)\*\*/g, "$1")
    .replace(/~~([^~\n]+?)~~/g, "$1")
    .replace(/(^|[^\w*])\*([^\s*](?:[^*\n]*?[^\s*])?)\*(?!\w)/g, "$1$2")
    .replace(/[ \t]+/g, " ")
    .trim();
}

function stripLocalImagesInSpan(span: string, defs: ReadonlyMap<string, string>): string {
  let out = "";
  let pos = 0;
  while (pos < span.length) {
    if (span[pos] === "`") {
      const codeEnd = findCodeSpanEnd(span, pos);
      if (codeEnd > pos) {
        out += span.slice(pos, codeEnd);
        pos = codeEnd;
        continue;
      }
    }
    if (span[pos] === "!" && span[pos + 1] === "[") {
      const node = parseMediaAt(span, pos, defs);
      if (node && node.isImage) {
        if (isLocalFilesystemTarget(node.destination)) {
          out += extractPlainAltText(node.label, defs);
          pos = node.end;
          continue;
        }
        // 外链图片若 alt 内嵌本地图片或链接，同样剥离内层本地路径
        const safeAlt = extractPlainAltText(node.label, defs);
        if (safeAlt !== node.label && node.label.includes("[")) {
          out += `![${safeAlt}](${node.destination})`;
          pos = node.end;
          continue;
        }
      }
    }
    out += span[pos]!;
    pos += 1;
  }
  return out;
}

/**
 * 仅用于富文本复制附带的 `text/plain` 分支：
 * - 共用统一容器感知代码块保护（围栏 + 列表围栏 + 缩进代码块）；
 * - 按完整段落跨度剥离跨行/单行/引用式/嵌套 alt 本地图片路径并移除本地路径定义行；
 * - 完整保留围栏代码块、缩进代码块、行内代码、段首全角缩进与外链图片。
 */
export function stripLocalImagePathsFromPlainMarkdown(markdown: string): string {
  const lines = String(markdown ?? "").replace(/\r\n?/g, "\n").split("\n");
  const blockStates = computeCodeFenceLineStates(lines);
  const { defs, defLines } = extractMarkdownReferenceDefs(lines, blockStates);
  const out: string[] = [];

  for (let i = 0; i < lines.length; ) {
    const state = blockStates[i]!;
    const line = lines[i]!;

    if (state.inCode) {
      out.push(line);
      i += 1;
      continue;
    }

    const defTarget = defLines.get(i);
    if (defTarget !== undefined && isLocalFilesystemTarget(defTarget)) {
      i += 1;
      continue;
    }

    if (state.isBlank) {
      out.push(line);
      i += 1;
      continue;
    }

    // 同一 blockquote 深度下连续的非空正文行合并成完整段落跨度处理，覆盖跨行目标/标题。
    const bqDepth = state.bqDepth;
    const chunkLines: Array<{ prefix: string; body: string }> = [];
    while (i < lines.length) {
      const cur = blockStates[i]!;
      const curDef = defLines.get(i);
      if (
        cur.inCode ||
        cur.isBlank ||
        cur.bqDepth !== bqDepth ||
        (curDef !== undefined && isLocalFilesystemTarget(curDef))
      ) {
        break;
      }
      const raw = lines[i]!;
      const bqPrefix = bqDepth > 0 ? raw.slice(0, cur.afterBqPos) : "";
      const body = bqDepth > 0 ? raw.slice(cur.afterBqPos) : raw;
      chunkLines.push({ prefix: bqPrefix, body });
      i += 1;
    }

    if (bqDepth === 0) {
      out.push(stripLocalImagesInSpan(chunkLines.map((c) => c.body).join("\n"), defs));
    } else {
      const stripped = stripLocalImagesInSpan(chunkLines.map((c) => c.body).join("\n"), defs);
      const leadPrefix = chunkLines[0]?.prefix ?? "> ";
      out.push(
        stripped
          .split("\n")
          .map((seg, idx) => `${chunkLines[idx]?.prefix ?? leadPrefix}${seg}`)
          .join("\n"),
      );
    }
  }

  return out.join("\n");
}

function formatPlainTextSegment(segment: string): string {
  const NBSP_TOKEN = "\uE000NBSP\uE001";
  let escaped = escapeHtmlTextLocal(segment.replace(/&nbsp;/gi, NBSP_TOKEN)).replaceAll(NBSP_TOKEN, "&nbsp;");
  escaped = escaped.replace(/\*\*([^*\n]+?)\*\*/g, "<strong>$1</strong>");
  escaped = escaped.replace(/~~([^~\n]+?)~~/g, "<del>$1</del>");
  escaped = escaped.replace(/(^|[^\w*])\*([^\s*](?:[^*\n]*?[^\s*])?)\*(?!\w)/g, "$1<em>$2</em>");
  return escaped.replace(/\n/g, "<br>");
}

/**
 * CommonMark 行内渲染（支持完整段落跨度、跨行目标/标题、链接包裹图片与 CommonMark §6.4 纯文本 alt 提取）。
 */
export function renderMarkdownInlineToHtml(
  text: string,
  defs: ReadonlyMap<string, string>,
  depth = 0,
): string {
  let out = "";
  let textBuf = "";
  const flushText = () => {
    if (textBuf) {
      out += formatPlainTextSegment(textBuf);
      textBuf = "";
    }
  };

  let pos = 0;
  while (pos < text.length) {
    if (text[pos] === "`") {
      const codeEnd = findCodeSpanEnd(text, pos);
      if (codeEnd > pos) {
        flushText();
        let ticks = 0;
        while (pos + ticks < codeEnd && text[pos + ticks] === "`") ticks += 1;
        const inner = text.slice(pos + ticks, codeEnd - ticks);
        out += `<code>${escapeHtmlTextLocal(inner)}</code>`;
        pos = codeEnd;
        continue;
      }
    }

    if ((text[pos] === "!" && text[pos + 1] === "[") || text[pos] === "[") {
      const node = parseMediaAt(text, pos, defs);
      if (node) {
        flushText();
        if (node.isImage) {
          const safeAlt = extractPlainAltText(node.label, defs);
          out += `<img src="${escapeHtmlAttrLocal(node.destination)}" alt="${escapeHtmlAttrLocal(safeAlt)}">`;
        } else {
          const innerHtml = depth < 4
            ? renderMarkdownInlineToHtml(node.label, defs, depth + 1)
            : formatPlainTextSegment(node.label);
          if (depth === 0 && SAFE_LINK_HREF_RE.test(node.destination)) {
            out += `<a href="${escapeHtmlAttrLocal(node.destination)}">${innerHtml}</a>`;
          } else {
            out += innerHtml;
          }
        }
        pos = node.end;
        continue;
      }
    }

    textBuf += text[pos]!;
    pos += 1;
  }

  flushText();
  return out;
}
