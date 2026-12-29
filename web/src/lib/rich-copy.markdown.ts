import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { defaultRemarkPlugins, Streamdown } from "streamdown";
import { isImageReference, isLikelyLocalFilePath } from "@/lib/message-images";

const SAFE_LINK_HREF_RE = /^(?:https?:|mailto:)/i;
const WINDOWS_PATH_PREFIX_RE = /^(?:[A-Za-z]:[\\/]|\\\\)/;
const ASCII_PUNCT_RE = /^[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]$/;
const WIN_PUNCT_ESCAPE_RE = /\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g;
const TRAILING_QUOTED_TITLE_RE = /\s+(?:"[^"]*"|'[^']*')\s*$/;
const CONTAINER_PREFIX_ONLY_RE = /^(?:[ \t]*>[ \t]?|[ \t]*(?:[-*+]|\d+[.)])[ \t]+)*[ \t]*$/;
const CONTAINER_PREFIX_HEAD_RE = /^(?:[ \t]*>[ \t]?|[ \t]*(?:[-*+]|\d+[.)])[ \t]+)*/;

interface MdastOffsetPoint {
  offset?: number;
}

interface MdastPosition {
  start?: MdastOffsetPoint;
  end?: MdastOffsetPoint;
}

interface MdastNode {
  type: string;
  value?: string;
  url?: string;
  alt?: string | null;
  title?: string | null;
  identifier?: string;
  label?: string | null;
  depth?: number;
  ordered?: boolean | null;
  start?: number | null;
  checked?: boolean | null;
  align?: Array<"left" | "center" | "right" | null> | null;
  children?: MdastNode[];
  position?: MdastPosition;
}

interface MdastRoot extends MdastNode {
  type: "root";
  children: MdastNode[];
}

interface OffsetRange {
  start: number;
  end: number;
}

interface PendingEdit {
  origStart: number;
  origEnd: number;
  replacement: string;
}

interface OffsetEdit {
  origStart: number;
  origEnd: number;
  normStart: number;
  normEnd: number;
}

// 模块级单例捕获插件：复用 Streamdown 自身 processor 缓存，清空 children 保证零渲染、零 preload、零 DOM 副作用。
let capturedAst: MdastRoot | null = null;
const captureAndClearAstPlugin = () => (tree: MdastRoot) => {
  capturedAst = { ...tree, children: tree.children };
  tree.children = [];
};

const STATIC_REMARK_PLUGINS = [
  ...Object.values(defaultRemarkPlugins),
  captureAndClearAstPlugin,
] as unknown as ComponentProps<typeof Streamdown>["remarkPlugins"];
const EMPTY_REHYPE_PLUGINS: NonNullable<ComponentProps<typeof Streamdown>["rehypePlugins"]> = [];
const STATIC_LINK_SAFETY = { enabled: false } as const;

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

function normalizeIdentifier(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

function decodeAstImageUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  if (isLocalFilesystemTarget(trimmed)) {
    try {
      return decodeURI(trimmed);
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}

function parseRawMdast(markdown: string): MdastRoot {
  if (!markdown || /^[ \t\n\r\f]*$/.test(markdown)) {
    return { type: "root", children: [] };
  }
  capturedAst = null;
  try {
    renderToStaticMarkup(
      createElement(
        Streamdown,
        {
          mode: "static",
          isAnimating: false,
          parseIncompleteMarkdown: false,
          controls: false,
          linkSafety: STATIC_LINK_SAFETY,
          remarkPlugins: STATIC_REMARK_PLUGINS,
          rehypePlugins: EMPTY_REHYPE_PLUGINS,
        },
        markdown,
      ),
    );
    return capturedAst ?? { type: "root", children: [] };
  } finally {
    capturedAst = null;
  }
}

function collectCodeSpans(root: MdastRoot): OffsetRange[] {
  const spans: OffsetRange[] = [];
  const walk = (node: MdastNode) => {
    if (node.type === "code" || node.type === "inlineCode") {
      const start = node.position?.start?.offset;
      const end = node.position?.end?.offset;
      if (typeof start === "number" && typeof end === "number" && end > start) {
        spans.push({ start, end });
      }
      return;
    }
    if (node.children) {
      for (const child of node.children) walk(child);
    }
  };
  walk(root);
  spans.sort((a, b) => a.start - b.start);
  return spans;
}

function overlapsRange(spans: readonly OffsetRange[], start: number, end: number): boolean {
  for (const span of spans) {
    if (span.start >= end) break;
    if (span.end > start) return true;
  }
  return false;
}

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

function findBalancedBracketEnd(text: string, openPos: number): number {
  if (text[openPos] !== "[") return -1;
  let depth = 0;
  let pos = openPos;
  while (pos < text.length) {
    const ch = text[pos]!;
    if (ch === "\n") {
      let probe = pos + 1;
      while (probe < text.length && (text[probe] === " " || text[probe] === "\t")) probe += 1;
      if (probe < text.length && text[probe] === "\n") return -1;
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
    if (ch === "[") depth += 1;
    else if (ch === "]") {
      depth -= 1;
      if (depth === 0) return pos;
    }
    pos += 1;
  }
  return -1;
}

function findBalancedParenEnd(text: string, openPos: number): number {
  if (text[openPos] !== "(") return -1;
  let depth = 0;
  let pos = openPos;
  let quote: string | null = null;
  while (pos < text.length) {
    const ch = text[pos]!;
    if (ch === "\n") {
      let probe = pos + 1;
      while (probe < text.length && (text[probe] === " " || text[probe] === "\t")) probe += 1;
      if (probe < text.length && text[probe] === "\n") return -1;
    }
    if (ch === "\\" && pos + 1 < text.length && ASCII_PUNCT_RE.test(text[pos + 1]!)) {
      pos += 2;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
      pos += 1;
      continue;
    }
    if ((ch === "\"" || ch === "'") && pos > openPos && /\s/.test(text[pos - 1]!)) {
      quote = ch;
      pos += 1;
      continue;
    }
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) return pos;
    }
    pos += 1;
  }
  return -1;
}

/** 仅对代码区间外的含空格裸本地路径或含转义冲突的 Windows 路径做最小预处理，使 remark-parse 精确识别。 */
function computeDestReplacement(rawSlice: string, alreadyBracketed: boolean): string | null {
  if (!rawSlice || /[\n\r<>]/.test(rawSlice)) return null;
  const isWin = WINDOWS_PATH_PREFIX_RE.test(rawSlice);
  const isLocal = isLocalFilesystemTarget(rawSlice) || (isWin && isImageReference(rawSlice));
  if (!isLocal) return null;
  const escaped = isWin ? rawSlice.replace(WIN_PUNCT_ESCAPE_RE, "\\\\$1") : rawSlice;
  if (alreadyBracketed) {
    return escaped !== rawSlice ? escaped : null;
  }
  const needsAngle = /[ \t]/.test(escaped);
  if (!needsAngle && escaped === rawSlice) return null;
  return needsAngle ? `<${escaped}>` : escaped;
}

function inspectDestinationFragment(
  src: string,
  fragStart: number,
  fragEnd: number,
  edits: PendingEdit[],
): void {
  let start = fragStart;
  while (start < fragEnd && (src[start] === " " || src[start] === "\t" || src[start] === "\n")) start += 1;
  let end = fragEnd;
  while (end > start && (src[end - 1] === " " || src[end - 1] === "\t" || src[end - 1] === "\n")) end -= 1;
  if (start >= end) return;

  if (src[start] === "<") {
    const closeGt = src.indexOf(">", start + 1);
    if (closeGt > start + 1 && closeGt < end) {
      const inner = src.slice(start + 1, closeGt);
      const rep = computeDestReplacement(inner, true);
      if (rep !== null) {
        edits.push({ origStart: start + 1, origEnd: closeGt, replacement: rep });
      }
    }
    return;
  }

  const rawText = src.slice(start, end);
  const titleMatch = TRAILING_QUOTED_TITLE_RE.exec(rawText);
  const destEnd = titleMatch ? start + titleMatch.index : end;
  let trimmedEnd = destEnd;
  while (trimmedEnd > start && (src[trimmedEnd - 1] === " " || src[trimmedEnd - 1] === "\t")) {
    trimmedEnd -= 1;
  }
  if (trimmedEnd <= start) return;
  const destSlice = src.slice(start, trimmedEnd);
  const rep = computeDestReplacement(destSlice, false);
  if (rep !== null) {
    edits.push({ origStart: start, origEnd: trimmedEnd, replacement: rep });
  }
}

/**
 * 同源两阶段 AST 解析：
 * 1) 先用 Streamdown 原样解析取得精确 CommonMark `code`/`inlineCode` 区间；
 * 2) 仅在代码区间外为含空格本地图片路径与 Windows 标点反斜杠做偏移可逆预处理，
 *    无须改写时零二次解析；发生改写时记录精确 `OffsetEdit` 表供 `text/plain` 零偏移回写。
 */
function parseMarkdownToAst(src: string): { ast: MdastRoot; edits: OffsetEdit[] } {
  const pass1Ast = parseRawMdast(src);
  if (!src.includes("![") && !src.includes("]:")) {
    return { ast: pass1Ast, edits: [] };
  }

  const codeSpans = collectCodeSpans(pass1Ast);
  const pending: PendingEdit[] = [];

  // 1) 扫描代码区间外的行内图片 `![...](...)`（含嵌套在 alt 内的图片）
  for (let i = 0; i < src.length - 1; i += 1) {
    if (src[i] !== "!" || src[i + 1] !== "[") continue;
    if (overlapsRange(codeSpans, i, i + 2)) continue;
    const closeBracket = findBalancedBracketEnd(src, i + 1);
    if (closeBracket === -1 || src[closeBracket + 1] !== "(") continue;
    const closeParen = findBalancedParenEnd(src, closeBracket + 1);
    if (closeParen === -1) continue;
    if (overlapsRange(codeSpans, closeBracket + 1, closeParen + 1)) continue;
    inspectDestinationFragment(src, closeBracket + 2, closeParen, pending);
  }

  // 2) 扫描代码区间外的引用定义 `[label]: dest`（支持单行、次行、引用与列表容器内定义）
  const lineStarts: number[] = [0];
  for (let i = 0; i < src.length; i += 1) {
    if (src[i] === "\n") lineStarts.push(i + 1);
  }
  for (let li = 0; li < lineStarts.length; li += 1) {
    const lineStart = lineStarts[li]!;
    const lineEnd = li + 1 < lineStarts.length ? lineStarts[li + 1]! - 1 : src.length;
    if (overlapsRange(codeSpans, lineStart, lineEnd)) continue;
    const line = src.slice(lineStart, lineEnd);
    const prefixMatch = CONTAINER_PREFIX_HEAD_RE.exec(line);
    const contentStart = lineStart + (prefixMatch ? prefixMatch[0].length : 0);
    if (src[contentStart] !== "[") continue;
    const closeBracket = findBalancedBracketEnd(src, contentStart);
    if (closeBracket === -1 || closeBracket >= lineEnd || src[closeBracket + 1] !== ":") continue;

    const afterColonStart = closeBracket + 2;
    if (src.slice(afterColonStart, lineEnd).trim()) {
      inspectDestinationFragment(src, afterColonStart, lineEnd, pending);
    } else if (li + 1 < lineStarts.length) {
      const nextStart = lineStarts[li + 1]!;
      const nextEnd = li + 2 < lineStarts.length ? lineStarts[li + 2]! - 1 : src.length;
      if (!overlapsRange(codeSpans, nextStart, nextEnd)) {
        const nextLine = src.slice(nextStart, nextEnd);
        const nextPrefix = CONTAINER_PREFIX_HEAD_RE.exec(nextLine);
        const nextContent = nextStart + (nextPrefix ? nextPrefix[0].length : 0);
        inspectDestinationFragment(src, nextContent, nextEnd, pending);
      }
    }
  }

  if (pending.length === 0) {
    return { ast: pass1Ast, edits: [] };
  }

  pending.sort((a, b) => a.origStart - b.origStart || b.origEnd - a.origEnd);
  const edits: OffsetEdit[] = [];
  let normalized = "";
  let cursor = 0;
  for (const edit of pending) {
    if (edit.origStart < cursor) continue;
    normalized += src.slice(cursor, edit.origStart);
    const normStart = normalized.length;
    normalized += edit.replacement;
    const normEnd = normalized.length;
    edits.push({
      origStart: edit.origStart,
      origEnd: edit.origEnd,
      normStart,
      normEnd,
    });
    cursor = edit.origEnd;
  }
  normalized += src.slice(cursor);

  return { ast: parseRawMdast(normalized), edits };
}

function mapNormStartToOrig(normOffset: number, edits: readonly OffsetEdit[]): number {
  let delta = 0;
  for (const edit of edits) {
    if (normOffset < edit.normStart) break;
    if (normOffset < edit.normEnd) return edit.origStart;
    delta += (edit.normEnd - edit.normStart) - (edit.origEnd - edit.origStart);
  }
  return normOffset - delta;
}

function mapNormEndToOrig(normOffset: number, edits: readonly OffsetEdit[]): number {
  let delta = 0;
  for (const edit of edits) {
    if (normOffset <= edit.normStart) break;
    if (normOffset <= edit.normEnd) return edit.origEnd;
    delta += (edit.normEnd - edit.normStart) - (edit.origEnd - edit.origStart);
  }
  return normOffset - delta;
}

function collectDefinitionsMap(root: MdastRoot): Map<string, string> {
  const defs = new Map<string, string>();
  const walk = (node: MdastNode) => {
    if (node.type === "code" || node.type === "inlineCode") return;
    if (node.type === "definition" && typeof node.identifier === "string") {
      const id = normalizeIdentifier(node.identifier);
      if (id && !defs.has(id)) {
        defs.set(id, decodeAstImageUrl(node.url ?? ""));
      }
      return;
    }
    if (node.children) {
      for (const child of node.children) walk(child);
    }
  };
  walk(root);
  return defs;
}

function expandDefinitionLineDeletion(src: string, origStart: number, origEnd: number): OffsetRange {
  const prevNl = src.lastIndexOf("\n", Math.max(0, origStart - 1));
  const lineStart = prevNl === -1 ? 0 : prevNl + 1;
  const nextNl = src.indexOf("\n", origEnd);
  const lineEnd = nextNl === -1 ? src.length : nextNl;
  const leadPrefix = src.slice(lineStart, origStart);
  const trailSuffix = src.slice(origEnd, lineEnd);
  if (CONTAINER_PREFIX_ONLY_RE.test(leadPrefix) && /^[ \t]*$/.test(trailSuffix)) {
    return {
      start: lineStart,
      end: lineEnd < src.length && src[lineEnd] === "\n" ? lineEnd + 1 : lineEnd,
    };
  }
  return { start: origStart, end: origEnd };
}

/**
 * 仅用于富文本复制附带的 `text/plain` 分支：
 * 基于与聊天渲染器 100% 同源的 Streamdown `mdast` AST，按原串精确偏移替换本地图片与删除本地路径定义，
 * 完整保留代码块、行内代码、段首全角缩进、普通排版与外链图片（外链图片 alt 若内嵌本地路径亦安全剥离）。
 */
export function stripLocalImagePathsFromPlainMarkdown(markdown: string): string {
  const src = String(markdown ?? "").replace(/\r\n?/g, "\n");
  if (!src) return src;
  const { ast, edits } = parseMarkdownToAst(src);
  const defs = collectDefinitionsMap(ast);
  const replacements: Array<{ start: number; end: number; text: string }> = [];

  const maybeStripNestedAltOnExternalImage = (origStart: number, origEnd: number, alt: string) => {
    if (origStart + 1 >= origEnd || src[origStart] !== "!" || src[origStart + 1] !== "[") return;
    const closeBracket = findBalancedBracketEnd(src, origStart + 1);
    if (closeBracket === -1 || closeBracket >= origEnd) return;
    const rawLabel = src.slice(origStart + 2, closeBracket);
    if (
      rawLabel !== alt &&
      (rawLabel.includes("![") || rawLabel.includes("](") || rawLabel.includes("]["))
    ) {
      replacements.push({ start: origStart + 2, end: closeBracket, text: alt });
    }
  };

  const walk = (node: MdastNode) => {
    if (node.type === "code" || node.type === "inlineCode") return;

    const normStart = node.position?.start?.offset;
    const normEnd = node.position?.end?.offset;
    const hasPos = typeof normStart === "number" && typeof normEnd === "number" && normEnd > normStart;

    if (node.type === "definition" && hasPos) {
      const url = decodeAstImageUrl(node.url ?? "");
      if (isLocalFilesystemTarget(url)) {
        const origStart = mapNormStartToOrig(normStart, edits);
        const origEnd = mapNormEndToOrig(normEnd, edits);
        const range = expandDefinitionLineDeletion(src, origStart, origEnd);
        replacements.push({ start: range.start, end: range.end, text: "" });
      }
      return;
    }

    if (node.type === "image" && hasPos) {
      const url = decodeAstImageUrl(node.url ?? "");
      const alt = node.alt ?? "";
      const origStart = mapNormStartToOrig(normStart, edits);
      const origEnd = mapNormEndToOrig(normEnd, edits);
      if (isLocalFilesystemTarget(url)) {
        replacements.push({ start: origStart, end: origEnd, text: alt });
      } else {
        maybeStripNestedAltOnExternalImage(origStart, origEnd, alt);
      }
      return;
    }

    if (node.type === "imageReference" && hasPos) {
      const id = normalizeIdentifier(node.identifier ?? node.label ?? "");
      const targetUrl = defs.get(id);
      const alt = node.alt ?? "";
      const origStart = mapNormStartToOrig(normStart, edits);
      const origEnd = mapNormEndToOrig(normEnd, edits);
      if (targetUrl !== undefined && isLocalFilesystemTarget(targetUrl)) {
        replacements.push({ start: origStart, end: origEnd, text: alt });
      } else if (targetUrl !== undefined) {
        maybeStripNestedAltOnExternalImage(origStart, origEnd, alt);
      }
      return;
    }

    if (node.children) {
      for (const child of node.children) walk(child);
    }
  };

  walk(ast);
  if (replacements.length === 0) return src;

  replacements.sort((a, b) => b.start - a.start || b.end - a.end);
  let out = src;
  let lastAppliedStart = Number.POSITIVE_INFINITY;
  for (const rep of replacements) {
    if (rep.end > lastAppliedStart) continue;
    out = out.slice(0, rep.start) + rep.text + out.slice(rep.end);
    lastAppliedStart = rep.start;
  }
  return out;
}

function renderMdastChildren(
  children: readonly MdastNode[] | undefined,
  defs: ReadonlyMap<string, string>,
  joiner = "",
): string {
  if (!children?.length) return "";
  const parts: string[] = [];
  for (const child of children) {
    const rendered = renderMdastNode(child, defs);
    if (rendered) parts.push(rendered);
  }
  return parts.join(joiner);
}

function renderMdastNode(node: MdastNode, defs: ReadonlyMap<string, string>): string {
  switch (node.type) {
    case "root":
      return renderMdastChildren(node.children, defs, "\n");
    case "heading": {
      const level = Math.min(6, Math.max(1, node.depth ?? 1));
      const inner = renderMdastChildren(node.children, defs);
      return inner ? `<h${level}>${inner}</h${level}>` : "";
    }
    case "paragraph": {
      const inner = renderMdastChildren(node.children, defs);
      return inner ? `<p>${inner}</p>` : "";
    }
    case "blockquote": {
      const inner = renderMdastChildren(node.children, defs);
      return inner ? `<blockquote>${inner}</blockquote>` : "";
    }
    case "list": {
      const inner = renderMdastChildren(node.children, defs);
      if (!inner) return "";
      if (node.ordered) {
        const startAttr = typeof node.start === "number" && node.start !== 1 ? ` start="${node.start}"` : "";
        return `<ol${startAttr}>${inner}</ol>`;
      }
      return `<ul>${inner}</ul>`;
    }
    case "listItem": {
      const kids = node.children ?? [];
      const nonDefKids = kids.filter((k) => k.type !== "definition");
      const inner =
        nonDefKids.length === 1 && nonDefKids[0]!.type === "paragraph"
          ? renderMdastChildren(nonDefKids[0]!.children, defs)
          : renderMdastChildren(nonDefKids, defs);
      if (!inner && typeof node.checked !== "boolean") return "";
      const prefix = typeof node.checked === "boolean" ? (node.checked ? "☑ " : "☐ ") : "";
      return `<li>${prefix}${inner}</li>`;
    }
    case "thematicBreak":
      return "<hr>";
    case "code":
      return `<pre><code>${escapeHtmlTextLocal(node.value ?? "")}</code></pre>`;
    case "table": {
      const rows = (node.children ?? []).filter((r) => r.type === "tableRow");
      if (rows.length === 0) return "";
      const align = node.align ?? [];
      const alignAttr = (idx: number) =>
        align[idx] === "center" || align[idx] === "right" ? ` style="text-align:${align[idx]}"` : "";
      const renderCells = (row: MdastNode, tag: "th" | "td") =>
        (row.children ?? [])
          .map((cell, idx) => `<${tag}${alignAttr(idx)}>${renderMdastChildren(cell.children, defs)}</${tag}>`)
          .join("");
      const thead = `<thead><tr>${renderCells(rows[0]!, "th")}</tr></thead>`;
      const bodyRows = rows.slice(1);
      const tbody = bodyRows.length
        ? `<tbody>${bodyRows.map((r) => `<tr>${renderCells(r, "td")}</tr>`).join("")}</tbody>`
        : "";
      return `<table>${thead}${tbody}</table>`;
    }
    case "strong":
      return `<strong>${renderMdastChildren(node.children, defs)}</strong>`;
    case "emphasis":
      return `<em>${renderMdastChildren(node.children, defs)}</em>`;
    case "delete":
      return `<del>${renderMdastChildren(node.children, defs)}</del>`;
    case "inlineCode":
      return `<code>${escapeHtmlTextLocal(node.value ?? "")}</code>`;
    case "break":
      return "<br>";
    case "text":
      return escapeHtmlTextLocal(node.value ?? "").replace(/\n/g, "<br>");
    case "link": {
      const inner = renderMdastChildren(node.children, defs);
      const href = (node.url ?? "").trim();
      return SAFE_LINK_HREF_RE.test(href) ? `<a href="${escapeHtmlAttrLocal(href)}">${inner}</a>` : inner;
    }
    case "linkReference": {
      const inner = renderMdastChildren(node.children, defs);
      const href = (defs.get(normalizeIdentifier(node.identifier ?? node.label ?? "")) ?? "").trim();
      return SAFE_LINK_HREF_RE.test(href) ? `<a href="${escapeHtmlAttrLocal(href)}">${inner}</a>` : inner;
    }
    case "image": {
      const src = decodeAstImageUrl(node.url ?? "");
      if (!src) return "";
      const alt = node.alt ?? "";
      return `<img src="${escapeHtmlAttrLocal(src)}"${alt ? ` alt="${escapeHtmlAttrLocal(alt)}"` : ""}>`;
    }
    case "imageReference": {
      const src = defs.get(normalizeIdentifier(node.identifier ?? node.label ?? "")) ?? "";
      if (!src) return "";
      const alt = node.alt ?? "";
      return `<img src="${escapeHtmlAttrLocal(src)}"${alt ? ` alt="${escapeHtmlAttrLocal(alt)}"` : ""}>`;
    }
    case "definition":
      return "";
    case "html": {
      const raw = node.value ?? "";
      const trimmed = raw.trim();
      if (/^<br\s*\/?>$/i.test(trimmed)) return "<br>";
      if (/^(?:&nbsp;)+$/i.test(trimmed)) return trimmed;
      return escapeHtmlTextLocal(raw);
    }
    case "footnoteReference":
      return `<sup>[${escapeHtmlTextLocal(node.label ?? node.identifier ?? "")}]</sup>`;
    case "footnoteDefinition": {
      const inner = renderMdastChildren(node.children, defs);
      return inner ? `<section>${inner}</section>` : "";
    }
    default:
      return node.children ? renderMdastChildren(node.children, defs) : "";
  }
}

/** 基于与聊天渲染器同源的 Streamdown `mdast` AST 输出干净语义 HTML（零手写 CommonMark 扫描器偏差）。 */
export function markdownToRichHtml(markdown: string): string {
  const src = String(markdown ?? "").replace(/\r\n?/g, "\n");
  if (!src || /^[ \t\n\r\f]*$/.test(src)) return "";
  const { ast } = parseMarkdownToAst(src);
  const defs = collectDefinitionsMap(ast);
  return renderMdastNode(ast, defs);
}
