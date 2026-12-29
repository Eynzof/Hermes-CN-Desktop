import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { defaultRemarkPlugins, Streamdown } from "streamdown";
import { normalizeMarkdownImageDestinations } from "@/components/chat/markdown-stream-blocks";
import { isLikelyLocalFilePath, mediaImagePath } from "@/lib/message-images";

const SAFE_LINK_HREF_RE = /^(?:https?:|mailto:)/i;
const URI_SCHEME_RE = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const ALLOWED_IMAGE_SCHEME_RE = /^(?:https?|data):/i;
const ASCII_PUNCT_RE = /^[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]$/;
const CONTAINER_PREFIX_ONLY_RE = /^(?:[ \t]*>[ \t]?|[ \t]*(?:[-*+]|\d+[.)])[ \t]+)*[ \t]*$/;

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
  return (
    Boolean(trimmed) &&
    (Boolean(mediaImagePath(trimmed)) || isLikelyLocalFilePath(trimmed) || /^file:/i.test(trimmed))
  );
}

/**
 * 对齐聊天 UI `rehype-harden` 图片协议门禁（必须在 `/C:/... -> C:/...` 还原之前对原始 AST `url` 调用）：
 * 拦截所有非 `http:` / `https:` / `data:` 的带协议图片（如未规整的裸 Windows 盘符 `C:`、`file:`、`javascript:`、`tauri:`），
 * 而经 `normalizeMarkdownImageDestinations` 规整后的 `/C:/...` 与 POSIX `/Users/...` 以 `/` 开头正常放行。
 */
function isBlockedImageScheme(rawAstUrl: string): boolean {
  const trimmed = rawAstUrl.trim();
  return URI_SCHEME_RE.test(trimmed) && !ALLOWED_IMAGE_SCHEME_RE.test(trimmed);
}

/**
 * 仅做 Windows 盘符 POSIX 还原（`/C:/...` -> `C:/...`），严禁在此调用 `decodeURI`/`decodeURIComponent`：
 * 百分号解码统一交给下游共享的 `normalizeLocalFilePath` 单次执行，杜绝 `%2520` 被双重解码。
 */
function normalizeAstImageUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  const posixDrive = trimmed.match(/^\/([A-Za-z]):(\/.*)$/);
  if (posixDrive) return `${posixDrive[1]}:${posixDrive[2]}`;
  return trimmed;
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

function pushTrimmedEdit(
  orig: string,
  norm: string,
  baseOffset: number,
  pending: PendingEdit[],
): void {
  if (orig === norm) return;
  let prefix = 0;
  const minLen = Math.min(orig.length, norm.length);
  while (prefix < minLen && orig[prefix] === norm[prefix]) prefix += 1;
  let origEnd = orig.length;
  let normEnd = norm.length;
  while (origEnd > prefix && normEnd > prefix && orig[origEnd - 1] === norm[normEnd - 1]) {
    origEnd -= 1;
    normEnd -= 1;
  }
  pending.push({
    origStart: baseOffset + prefix,
    origEnd: baseOffset + origEnd,
    replacement: norm.slice(prefix, normEnd),
  });
}

/**
 * 对原始未遮罩的 `src` 与 `normRaw = normalizeMarkdownImageDestinations(src)` 按 `left + right === remNorm`
 * 不变量拆出逐图最小目的地 `PendingEdit`（仅覆盖 `(...)` 目的地改写区间，绝不改动 `alt`），
 * 随后丢弃任何与 Phase 1 `code`/`inlineCode` 区间重叠的编辑段，确保与聊天 UI 100% 边界一致。
 */
function collectNormalizedEdits(
  src: string,
  normRaw: string,
  pending: PendingEdit[],
): void {
  let segStart = 0;
  let remNorm = normRaw;
  while (segStart < src.length) {
    const remOrig = src.slice(segStart);
    if (remOrig === remNorm) break;

    let commonPrefix = 0;
    const minLen = Math.min(remOrig.length, remNorm.length);
    while (commonPrefix < minLen && remOrig[commonPrefix] === remNorm[commonPrefix]) {
      commonPrefix += 1;
    }

    let splitAt = -1;
    let pieceNorm = "";
    let tailNorm = "";
    let searchFrom = segStart + commonPrefix;
    while (searchFrom < src.length) {
      const closeParen = src.indexOf(")", searchFrom);
      if (closeParen === -1 || closeParen + 1 >= src.length) break;
      const cut = closeParen + 1;
      const left = normalizeMarkdownImageDestinations(src.slice(segStart, cut));
      const rightRaw = src.slice(cut);
      const right = rightRaw.includes("![") ? normalizeMarkdownImageDestinations(rightRaw) : rightRaw;
      if (left + right === remNorm) {
        splitAt = cut;
        pieceNorm = left;
        tailNorm = right;
        break;
      }
      searchFrom = cut;
    }

    if (splitAt === -1) {
      pushTrimmedEdit(remOrig, remNorm, segStart, pending);
      break;
    }
    pushTrimmedEdit(src.slice(segStart, splitAt), pieceNorm, segStart, pending);
    segStart = splitAt;
    remNorm = tailNorm;
  }
}

/**
 * 同源两阶段 AST 解析（零字符遮罩）：
 * 1) 先用 Streamdown 原样解析取得精确 CommonMark `code`/`inlineCode` 保护区间；
 * 2) 直接对原始未遮罩 `src` 调用聊天 UI 同源的 `normalizeMarkdownImageDestinations`，
 *    拆出最小目的地改写段并丢弃落在 `code`/`inlineCode` 内的段，既保持 `[^\]\n]*` 与聊天 UI 100% 一致，
 *    又保证代码块与行内代码 100% 字节级原样保留。
 */
function parseMarkdownToAst(src: string): { ast: MdastRoot; edits: OffsetEdit[] } {
  const pass1Ast = parseRawMdast(src);
  if (!src.includes("![")) {
    return { ast: pass1Ast, edits: [] };
  }

  const normRaw = normalizeMarkdownImageDestinations(src);
  if (normRaw === src) {
    return { ast: pass1Ast, edits: [] };
  }

  const codeSpans = collectCodeSpans(pass1Ast);
  const pending: PendingEdit[] = [];
  collectNormalizedEdits(src, normRaw, pending);
  if (pending.length === 0) {
    return { ast: pass1Ast, edits: [] };
  }

  pending.sort((a, b) => a.origStart - b.origStart || b.origEnd - a.origEnd);
  const edits: OffsetEdit[] = [];
  let normalized = "";
  let pos = 0;
  for (const edit of pending) {
    if (edit.origStart < pos || overlapsRange(codeSpans, edit.origStart, edit.origEnd)) continue;
    normalized += src.slice(pos, edit.origStart);
    const normStart = normalized.length;
    normalized += edit.replacement;
    const normEnd = normalized.length;
    edits.push({
      origStart: edit.origStart,
      origEnd: edit.origEnd,
      normStart,
      normEnd,
    });
    pos = edit.origEnd;
  }
  normalized += src.slice(pos);

  if (edits.length === 0) {
    return { ast: pass1Ast, edits: [] };
  }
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

/** 保留原始 AST `url`（未还原 `/C:/...`），确保 `isBlockedImageScheme` 与聊天 UI 协议门禁一致。 */
function collectRawDefinitionsMap(root: MdastRoot): Map<string, string> {
  const defs = new Map<string, string>();
  const walk = (node: MdastNode) => {
    if (node.type === "code" || node.type === "inlineCode") return;
    if (node.type === "definition" && typeof node.identifier === "string") {
      const id = normalizeIdentifier(node.identifier);
      if (id && !defs.has(id)) {
        defs.set(id, (node.url ?? "").trim());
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

function containsImageNode(node: MdastNode): boolean {
  if (node.type === "image" || node.type === "imageReference") return true;
  if (node.type === "code" || node.type === "inlineCode" || !node.children) return false;
  return node.children.some(containsImageNode);
}

function extractSanitizedInlineLabel(node: MdastNode): string {
  switch (node.type) {
    case "image":
    case "imageReference":
      return node.alt ?? "";
    case "text":
    case "inlineCode":
      return node.value ?? "";
    case "break":
      return "\n";
    default:
      return (node.children ?? []).map(extractSanitizedInlineLabel).join("");
  }
}

/** 收集全树所有图片引用（`imageReference`）及包裹图片的链接引用（`linkReference`）的规范化 `identifier`。 */
function collectSensitiveRefIds(root: MdastRoot): Set<string> {
  const ids = new Set<string>();
  const walk = (node: MdastNode) => {
    if (node.type === "code" || node.type === "inlineCode") return;
    if (node.type === "imageReference") {
      const id = normalizeIdentifier(node.identifier ?? node.label ?? "");
      if (id) ids.add(id);
      return;
    }
    if (node.type === "linkReference" && containsImageNode(node)) {
      const id = normalizeIdentifier(node.identifier ?? node.label ?? "");
      if (id) ids.add(id);
    }
    if (node.children) {
      for (const child of node.children) walk(child);
    }
  };
  walk(root);
  return ids;
}

/**
 * 仅用于富文本复制附带的 `text/plain` 分支：
 * 基于与聊天渲染器 100% 同源的 Streamdown `mdast` AST，按原串精确偏移替换本地/受拦截协议图片与对应链接/定义，
 * 完整保留代码块、行内代码、段首全角缩进、普通排版、外链包裹图片、纯链接定义与外链图片。
 */
export function stripLocalImagePathsFromPlainMarkdown(markdown: string): string {
  const src = String(markdown ?? "").replace(/\r\n?/g, "\n");
  if (!src) return src;
  const { ast, edits } = parseMarkdownToAst(src);
  const defs = collectRawDefinitionsMap(ast);
  const sensitiveRefIds = collectSensitiveRefIds(ast);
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
      const rawUrl = (node.url ?? "").trim();
      const id = normalizeIdentifier(node.identifier ?? node.label ?? "");
      const normalizedUrl = normalizeAstImageUrl(rawUrl);
      if (
        isLocalFilesystemTarget(normalizedUrl) ||
        (isBlockedImageScheme(rawUrl) && id !== "" && sensitiveRefIds.has(id))
      ) {
        const origStart = mapNormStartToOrig(normStart, edits);
        const origEnd = mapNormEndToOrig(normEnd, edits);
        const range = expandDefinitionLineDeletion(src, origStart, origEnd);
        replacements.push({ start: range.start, end: range.end, text: "" });
      }
      return;
    }

    if ((node.type === "link" || node.type === "linkReference") && hasPos && containsImageNode(node)) {
      const rawHref =
        node.type === "link"
          ? (node.url ?? "").trim()
          : (defs.get(normalizeIdentifier(node.identifier ?? node.label ?? "")) ?? "").trim();
      if (rawHref && (isLocalFilesystemTarget(rawHref) || isBlockedImageScheme(rawHref))) {
        const origStart = mapNormStartToOrig(normStart, edits);
        const origEnd = mapNormEndToOrig(normEnd, edits);
        replacements.push({
          start: origStart,
          end: origEnd,
          text: extractSanitizedInlineLabel(node),
        });
        return;
      }
    }

    if (node.type === "image" && hasPos) {
      const rawUrl = (node.url ?? "").trim();
      const alt = node.alt ?? "";
      const origStart = mapNormStartToOrig(normStart, edits);
      const origEnd = mapNormEndToOrig(normEnd, edits);
      if (isLocalFilesystemTarget(rawUrl) || isBlockedImageScheme(rawUrl)) {
        replacements.push({ start: origStart, end: origEnd, text: alt });
      } else {
        maybeStripNestedAltOnExternalImage(origStart, origEnd, alt);
      }
      return;
    }

    if (node.type === "imageReference" && hasPos) {
      const id = normalizeIdentifier(node.identifier ?? node.label ?? "");
      const rawUrl = defs.get(id);
      const alt = node.alt ?? "";
      const origStart = mapNormStartToOrig(normStart, edits);
      const origEnd = mapNormEndToOrig(normEnd, edits);
      if (rawUrl !== undefined && (isLocalFilesystemTarget(rawUrl) || isBlockedImageScheme(rawUrl))) {
        replacements.push({ start: origStart, end: origEnd, text: alt });
      } else if (rawUrl !== undefined) {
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

function renderImageHtmlFromRawAstUrl(rawUrl: string, alt: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  // 聊天 UI rehype-harden 拦截的协议绝不输出 <img>（0 次本地文件读取），仅保留安全纯文本 alt。
  if (isBlockedImageScheme(trimmed)) {
    return alt ? escapeHtmlTextLocal(alt) : "";
  }
  const src = normalizeAstImageUrl(trimmed);
  if (!src) return "";
  return `<img src="${escapeHtmlAttrLocal(src)}"${alt ? ` alt="${escapeHtmlAttrLocal(alt)}"` : ""}>`;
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
    case "image":
      return renderImageHtmlFromRawAstUrl(node.url ?? "", node.alt ?? "");
    case "imageReference": {
      const rawUrl = defs.get(normalizeIdentifier(node.identifier ?? node.label ?? "")) ?? "";
      return renderImageHtmlFromRawAstUrl(rawUrl, node.alt ?? "");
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

/** 基于与聊天渲染器同源的 Streamdown `mdast` AST + `normalizeMarkdownImageDestinations` + 协议门禁输出干净语义 HTML。 */
export function markdownToRichHtml(markdown: string): string {
  const src = String(markdown ?? "").replace(/\r\n?/g, "\n");
  if (!src || /^[ \t\n\r\f]*$/.test(src)) return "";
  const { ast } = parseMarkdownToAst(src);
  const defs = collectRawDefinitionsMap(ast);
  return renderMdastNode(ast, defs);
}
