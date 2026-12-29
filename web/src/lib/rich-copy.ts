import { isLikelyLocalFilePath, normalizeLocalFilePath, safeImageSrc } from "@/lib/message-images";
import { runtime } from "@/lib/runtime";
import { fetchMediaDataUrl } from "@/lib/transport";
import { formatClipboardError } from "./rich-copy.image";

export {
  copyOriginalImageToClipboard,
  type CopyOriginalImageOptions,
  type CopyOriginalImageResult,
  type CopyOriginalImageSource,
} from "./rich-copy.image";

/** 公众号 / 小红书富文本排版列宽（4px 网格对齐，贴近公众号正文约 578px 列宽）。 */
export const RICH_COPY_WIDTH = 576;
/** 左右外边距相等且 ≥ 40px 的块级元素视作居中窄块，写回 `margin: auto` + `max-width`。 */
export const CENTERED_MARGIN_PX = 40;

const MAX_IMAGE_DATA_URL_CHARS = 11_000_000;
const IFRAME_LOAD_TIMEOUT_MS = 3_000;

/** 写回元素行内 style 的非简写排版属性（仅保留公众号/小红书/飞书/Word 识别项）。 */
export const RICH_COPY_PROPS = Object.freeze([
  "color", "font-size", "font-weight", "font-style", "font-family", "line-height", "letter-spacing",
  "text-align", "text-indent", "text-transform", "text-shadow", "white-space", "word-break", "overflow-wrap",
  "text-decoration-line", "text-decoration-color", "text-decoration-style",
  "display", "max-width", "vertical-align", "opacity",
  "margin-top", "margin-right", "margin-bottom", "margin-left",
  "padding-top", "padding-right", "padding-bottom", "padding-left",
  "border-top-width", "border-top-style", "border-top-color",
  "border-right-width", "border-right-style", "border-right-color",
  "border-bottom-width", "border-bottom-style", "border-bottom-color",
  "border-left-width", "border-left-style", "border-left-color",
  "border-top-left-radius", "border-top-right-radius", "border-bottom-right-radius", "border-bottom-left-radius",
  "background-color", "background-image", "box-shadow",
  "list-style-type", "border-collapse",
  "flex-direction", "flex-wrap", "justify-content", "align-items", "flex-grow", "flex-shrink", "flex-basis",
] as const);

/** 可由父元素继承的属性：与父节点计算值一致时不重复内联，避免每个 span 膨胀。 */
export const INHERITED_COPY_PROPS = new Set<string>([
  "color", "font-size", "font-weight", "font-style", "font-family", "line-height", "letter-spacing",
  "text-align", "text-indent", "text-transform", "text-shadow", "white-space", "word-break", "overflow-wrap",
  "list-style-type", "border-collapse",
]);

const KEEP_TAGS = new Set([
  "section", "p", "span", "strong", "b", "em", "i", "u", "s", "del", "mark", "sub", "sup", "br", "hr",
  "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "blockquote", "pre", "code",
  "table", "thead", "tbody", "tfoot", "tr", "th", "td", "img", "a",
]);
const DROP_TAGS = new Set([
  "script", "style", "link", "meta", "title", "head", "noscript", "template", "iframe", "frame", "object",
  "embed", "video", "audio", "source", "track", "canvas", "form", "input", "button", "select", "option",
  "textarea", "dialog",
]);
const VOID_TAGS = new Set(["br", "hr", "img"]);
const INLINE_DEFAULT_TAGS = new Set(["span", "strong", "b", "em", "i", "u", "s", "del", "mark", "sub", "sup", "a", "code"]);
const SAFE_HREF_RE = /^(?:https?:|mailto:)/i;

/**
 * 仅折叠 ASCII 空白（空格 / Tab / 换行 / 回车 / 换页）。
 * 严禁使用 `\s+`：JS `\s` 会把中文段首全角空格 U+3000 (`　　`) 与不换行空格 U+00A0 (`&nbsp;`)
 * 折叠成半角空格，导致公众号首行缩进和手工留白丢失。
 */
const COLLAPSIBLE_ASCII_WS = /[ \t\n\r\f]+/g;

export type StyleLike = Pick<CSSStyleDeclaration, "getPropertyValue"> | Record<string, string>;

export interface SerializeRichCopyOptions {
  styleOf: (el: Element) => StyleLike;
  defaultStyleOf?: (tag: string) => StyleLike;
  imageSrc?: (src: string) => string;
  rootWidth?: number;
}

export interface SerializeRichCopyResult {
  html: string;
  dropped: number;
}

function escapeHtmlText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\u00A0/g, "&nbsp;");
}

function escapeHtmlAttr(value: string): string {
  return escapeHtmlText(value).replace(/"/g, "&quot;");
}

function tagOf(node: Element | null | undefined): string {
  return String(node?.tagName ?? "").toLowerCase();
}

function readStyleProp(cs: StyleLike | null | undefined, prop: string): string {
  if (!cs) return "";
  if (typeof (cs as CSSStyleDeclaration).getPropertyValue === "function") {
    return String((cs as CSSStyleDeclaration).getPropertyValue(prop) ?? "").trim();
  }
  return String((cs as Record<string, string>)[prop] ?? "").trim();
}

function parsePx(value: string): number {
  const n = Number.parseFloat(value);
  return Number.isFinite(n) ? n : 0;
}

export function pickCopyRoot(doc: Document | null | undefined): Element | null {
  if (!doc) return null;
  const articles = Array.from(doc.getElementsByTagName("article"));
  if (articles.length === 1) return articles[0] ?? null;
  return doc.body ?? doc.documentElement ?? null;
}

export function inlineStyleFor(
  el: Element,
  cs: StyleLike,
  parentCs: StyleLike | null,
  defaults: StyleLike,
): string[] {
  const decls: string[] = [];
  const tag = tagOf(el);
  const sideOff = (side: string) =>
    readStyleProp(cs, `border-${side}-style`) === "none" || parsePx(readStyleProp(cs, `border-${side}-width`)) === 0;
  const ml = readStyleProp(cs, "margin-left");
  const mr = readStyleProp(cs, "margin-right");
  const centered =
    Boolean(parentCs) &&
    tag !== "img" &&
    /^(?:block|flex|table|list-item)$/.test(readStyleProp(cs, "display")) &&
    ml !== "" &&
    ml === mr &&
    parsePx(ml) >= CENTERED_MARGIN_PX;

  for (const prop of RICH_COPY_PROPS) {
    const val = readStyleProp(cs, prop);
    if (!val) continue;
    if (centered && (prop === "margin-left" || prop === "margin-right")) {
      decls.push(`${prop}:auto`);
      continue;
    }
    if (centered && prop === "max-width" && val === "none") {
      const widthPx = Math.round(parsePx(readStyleProp(cs, "width")));
      if (widthPx > 0) decls.push(`max-width:${widthPx}px`);
      continue;
    }
    const borderMatch = /^border-(top|right|bottom|left)-(width|style|color)$/.exec(prop);
    if (borderMatch && sideOff(borderMatch[1]!)) continue;
    if (
      prop.startsWith("text-decoration-") &&
      prop !== "text-decoration-line" &&
      readStyleProp(cs, "text-decoration-line") === "none"
    ) continue;
    if ((prop === "background-image" || prop === "box-shadow" || prop === "text-shadow") && val === "none") continue;

    if (INHERITED_COPY_PROPS.has(prop)) {
      if (parentCs) {
        if (val === readStyleProp(parentCs, prop)) continue;
      } else if (val === readStyleProp(defaults, prop) && prop !== "color" && prop !== "font-size" && prop !== "line-height") {
        continue;
      }
    } else if (val === readStyleProp(defaults, prop)) {
      continue;
    }

    if (prop === "display" && (tag === "li" || /^table/.test(val))) continue;
    decls.push(`${prop}:${val}`);
  }
  return decls;
}

function imageSizingDecls(cs: StyleLike, rootWidth: number): string[] {
  const widthPx = parsePx(readStyleProp(cs, "width"));
  const sized = widthPx > 0 && rootWidth > 0 && widthPx < rootWidth * 0.9 ? `width:${Math.round(widthPx)}px` : "width:100%";
  return [sized, "max-width:100%", "height:auto"];
}

function serializeSvgMarkup(node: Node): string {
  if (node.nodeType === 3) return escapeHtmlText(node.nodeValue ?? "");
  if (node.nodeType !== 1) return "";
  const el = node as Element;
  if (/^(?:script|foreignobject)$/i.test(el.tagName)) return "";
  const attrs = Array.from(el.attributes)
    .filter((a) => !/^on/i.test(a.name) && !(/href$/i.test(a.name) && /^\s*javascript:/i.test(a.value)))
    .map((a) => ` ${a.name}="${escapeHtmlAttr(a.value)}"`)
    .join("");
  return `<${el.tagName}${attrs}>${Array.from(el.childNodes).map(serializeSvgMarkup).join("")}</${el.tagName}>`;
}

export function serializeRichCopyHtml(
  root: Element | null | undefined,
  options: SerializeRichCopyOptions,
): SerializeRichCopyResult {
  let dropped = 0;
  if (!root || typeof options?.styleOf !== "function") return { html: "", dropped };

  const { styleOf, defaultStyleOf, imageSrc = (src: string) => src, rootWidth = RICH_COPY_WIDTH } = options;
  const defaultsCache = new Map<string, StyleLike>();
  const defaultsFor = (tag: string): StyleLike => {
    if (!defaultsCache.has(tag)) defaultsCache.set(tag, defaultStyleOf ? defaultStyleOf(tag) : {});
    return defaultsCache.get(tag)!;
  };

  const walk = (node: Node, parentCs: StyleLike): string => {
    if (node.nodeType === 3) {
      const text = node.nodeValue ?? "";
      return /^pre/.test(readStyleProp(parentCs, "white-space"))
        ? escapeHtmlText(text)
        : escapeHtmlText(text.replace(COLLAPSIBLE_ASCII_WS, " "));
    }
    if (node.nodeType !== 1) return "";
    const el = node as Element;
    const tag = tagOf(el);
    if (tag === "svg") return serializeSvgMarkup(el);
    if (DROP_TAGS.has(tag)) {
      dropped += 1;
      return "";
    }
    const cs = styleOf(el);
    const display = readStyleProp(cs, "display");
    if (display === "none" || readStyleProp(cs, "visibility") === "hidden") return "";

    const outTag = KEEP_TAGS.has(tag)
      ? tag
      : /^(?:inline|inline-block|inline-flex|contents)$/.test(display)
        ? "span"
        : "section";
    const decls = inlineStyleFor(el, cs, parentCs, defaultsFor(tag));
    let attrs = "";

    if (tag === "img") {
      const resolvedSrc = imageSrc(el.getAttribute("src") ?? "");
      if (!resolvedSrc) return "";
      const alt = el.getAttribute("alt") ?? "";
      attrs += ` src="${escapeHtmlAttr(resolvedSrc)}"${alt ? ` alt="${escapeHtmlAttr(alt)}"` : ""}`;
      decls.push(...imageSizingDecls(cs, rootWidth));
    } else if (tag === "a") {
      const href = el.getAttribute("href") ?? "";
      if (SAFE_HREF_RE.test(href)) attrs += ` href="${escapeHtmlAttr(href)}"`;
    } else if (tag === "td" || tag === "th") {
      for (const attrName of ["colspan", "rowspan"]) {
        const val = el.getAttribute(attrName);
        if (val && /^\d+$/.test(val)) attrs += ` ${attrName}="${val}"`;
      }
    } else if (tag === "ol") {
      const start = el.getAttribute("start");
      if (start && /^-?\d+$/.test(start)) attrs += ` start="${start}"`;
    }

    const styleAttr = decls.length > 0 ? ` style="${escapeHtmlAttr(decls.join(";"))}"` : "";
    if (VOID_TAGS.has(outTag)) return `<${outTag}${attrs}${styleAttr}>`;
    const children = Array.from(el.childNodes).map((child) => walk(child, cs)).join("");
    return `<${outTag}${attrs}${styleAttr}>${children}</${outTag}>`;
  };

  const rootCs = styleOf(root);
  const rootDecls = inlineStyleFor(root, rootCs, null, defaultsFor(tagOf(root)));
  const inner = Array.from(root.childNodes).map((child) => walk(child, rootCs)).join("");
  const styleAttr = rootDecls.length > 0 ? ` style="${escapeHtmlAttr(rootDecls.join(";"))}"` : "";
  return { html: `<section${styleAttr}>${inner}</section>`, dropped };
}

/** 从助手消息气泡 DOM 提取纯净正文 HTML（排除用户补充区、思考块、代码块头与悬浮控件）。 */
export function extractAssistantProseHtml(container: Element | null | undefined): string {
  if (!container) return "";
  const surfaces = Array.from(container.querySelectorAll('[data-markdown-surface="message"]'));
  const parts: string[] = [];

  for (const surface of surfaces) {
    if (surface.closest('[data-role="user"]') || surface.closest('[data-find-ignore="true"]')) continue;
    const clone = surface.cloneNode(true) as Element;
    const removable = clone.querySelectorAll(
      '[data-streamdown="code-block-header"],[data-streamdown="code-block-copy-button"],[data-image-copy-control="true"],[data-find-ignore="true"],.katex-mathml,button,script,style',
    );
    for (const node of removable) node.remove();

    // 还原 Shiki/Lezer 行级 <span> 之间的显式换行，避免粘贴到公众号后代码挤成一行。
    for (const codeEl of clone.querySelectorAll("pre code")) {
      const children = Array.from(codeEl.children);
      if (children.length > 1 && children.every((child) => child.tagName === "SPAN")) {
        codeEl.textContent = children.map((child) => child.textContent ?? "").join("\n");
      }
    }
    const html = clone.innerHTML.trim();
    if (html) parts.push(html);
  }
  return parts.join("\n");
}

function escapeMarkdownInline(text: string): string {
  const NBSP_TOKEN = "\uE000NBSP\uE001";
  let escaped = escapeHtmlText(text.replace(/&nbsp;/gi, NBSP_TOKEN)).replaceAll(NBSP_TOKEN, "&nbsp;");
  const codeTokens: string[] = [];
  escaped = escaped.replace(/`([^`\n]+)`/g, (_, code: string) => `\uE000CODE${codeTokens.push(`<code>${code}</code>`) - 1}\uE001`);
  escaped = escaped.replace(/!\[([^\]\n]*)\]\(([^)\n]+)\)/g, (_, alt: string, url: string) =>
    `<img src="${escapeHtmlAttr(url.trim())}" alt="${escapeHtmlAttr(alt)}">`);
  escaped = escaped.replace(/\[([^\]\n]+)\]\(([^)\n]+)\)/g, (_, label: string, url: string) =>
    SAFE_HREF_RE.test(url.trim()) ? `<a href="${escapeHtmlAttr(url.trim())}">${label}</a>` : label);
  escaped = escaped.replace(/\*\*([^*\n]+?)\*\*/g, "<strong>$1</strong>");
  escaped = escaped.replace(/~~([^~\n]+?)~~/g, "<del>$1</del>");
  escaped = escaped.replace(/(^|[^\w*])\*([^\s*](?:[^*\n]*?[^\s*])?)\*(?!\w)/g, "$1<em>$2</em>");
  return escaped.replace(/\uE000CODE(\d+)\uE001/g, (_, idx: string) => codeTokens[Number(idx)] ?? "");
}

const isTableSep = (line: string) => /^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$/.test(line);
const splitTableCells = (line: string) => line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());

/** 轻量 Markdown → 语义 HTML（保留全角空格 `　　`、`&nbsp;`、表格、引用、列表与代码块）。 */
export function markdownToRichHtml(markdown: string): string {
  const lines = String(markdown ?? "").replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; ) {
    const line = lines[i]!;
    if (!line.trim()) { i += 1; continue; }

    const fence = /^\s*(```|~~~)/.exec(line);
    if (fence) {
      i += 1;
      const codeLines: string[] = [];
      while (i < lines.length && !lines[i]!.trim().startsWith(fence[1]!)) { codeLines.push(lines[i]!); i += 1; }
      if (i < lines.length) i += 1;
      out.push(`<pre><code>${escapeHtmlText(codeLines.join("\n"))}</code></pre>`);
      continue;
    }
    const heading = /^\s*(#{1,6})\s+(.+)$/.exec(line);
    if (heading) {
      out.push(`<h${heading[1]!.length}>${escapeMarkdownInline(heading[2]!.trim())}</h${heading[1]!.length}>`);
      i += 1;
      continue;
    }
    if (/^\s*(?:[-*_]\s*){3,}$/.test(line)) { out.push("<hr>"); i += 1; continue; }

    if (line.includes("|") && i + 1 < lines.length && isTableSep(lines[i + 1]!)) {
      const headers = splitTableCells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.includes("|") && lines[i]!.trim()) { rows.push(splitTableCells(lines[i]!)); i += 1; }
      const thead = `<thead><tr>${headers.map((h) => `<th>${escapeMarkdownInline(h)}</th>`).join("")}</tr></thead>`;
      const tbody = rows.length ? `<tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${escapeMarkdownInline(c)}</td>`).join("")}</tr>`).join("")}</tbody>` : "";
      out.push(`<table>${thead}${tbody}</table>`);
      continue;
    }
    if (/^\s*>\s?/.test(line)) {
      const q: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i]!)) { q.push(lines[i]!.replace(/^\s*>\s?/, "")); i += 1; }
      out.push(`<blockquote><p>${q.map(escapeMarkdownInline).join("<br>")}</p></blockquote>`);
      continue;
    }
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i]!)) { items.push(`<li>${escapeMarkdownInline(lines[i]!.replace(/^\s*[-*+]\s+/, ""))}</li>`); i += 1; }
      out.push(`<ul>${items.join("")}</ul>`);
      continue;
    }
    const ordered = /^\s*(\d+)\.\s+/.exec(line);
    if (ordered) {
      const start = Number(ordered[1]);
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i]!)) { items.push(`<li>${escapeMarkdownInline(lines[i]!.replace(/^\s*\d+\.\s+/, ""))}</li>`); i += 1; }
      out.push(`<ol${start !== 1 ? ` start="${start}"` : ""}>${items.join("")}</ol>`);
      continue;
    }
    const para: string[] = [];
    while (
      i < lines.length && lines[i]!.trim() &&
      !/^\s*(?:```|~~~|#{1,6}\s+|>\s?|[-*+]\s+|\d+\.\s+|(?:[-*_]\s*){3,}$)/.test(lines[i]!) &&
      !(lines[i]!.includes("|") && i + 1 < lines.length && isTableSep(lines[i + 1]!))
    ) { para.push(lines[i]!); i += 1; }
    out.push(`<p>${para.map(escapeMarkdownInline).join("<br>")}</p>`);
  }
  return out.join("\n");
}

// 严格遵守 4px 栅格与柔和圆角范围，避免触发 check-4px-grid。
const EDITORIAL_STYLESHEET = [
  "body{margin:0;padding:0;color:#18181b;background-color:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'PingFang SC','Hiragino Sans GB','Microsoft YaHei',sans-serif;font-size:15px;line-height:1.75;word-break:break-word;overflow-wrap:anywhere;}",
  "h1{margin:20px 0 12px 0;font-size:22px;font-weight:700;line-height:1.35;color:#111111;}",
  "h2{margin:20px 0 12px 0;font-size:18px;font-weight:700;line-height:1.4;color:#111111;}",
  "h3,h4,h5,h6{margin:16px 0 8px 0;font-size:16px;font-weight:600;line-height:1.45;color:#18181b;}",
  "p{margin:0 0 12px 0;}",
  "blockquote{margin:12px 0;padding:8px 12px;border-left:3px solid #d4d4d8;background-color:#f8f9fa;color:#52525b;}",
  "ul,ol{margin:0 0 12px 0;padding-left:24px;} li{margin:4px 0;}",
  "pre{margin:12px 0;padding:12px;border:1px solid #e4e4e7;border-radius:6px;background-color:#f4f5f7;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:13px;line-height:1.6;white-space:pre-wrap;overflow-wrap:anywhere;}",
  "code{padding:0 4px;border-radius:4px;background-color:#f4f5f7;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:13px;}",
  "pre code{padding:0;border-radius:0;background-color:transparent;white-space:pre-wrap;}",
  "table{width:100%;margin:12px 0;border-collapse:collapse;font-size:14px;}",
  "th,td{padding:8px 12px;border:1px solid #e4e4e7;text-align:left;vertical-align:top;}",
  "th{background-color:#f5f6f8;font-weight:600;color:#18181b;}",
  "hr{margin:16px 0;border:0;border-top:1px solid #e4e4e7;}",
  "a{color:#1d67f2;text-decoration:underline;}",
  "img{display:block;max-width:100%;height:auto;margin:12px 0;border-radius:6px;}",
].join("\n");

function allBorders(color: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const side of ["top", "right", "bottom", "left"]) {
    out[`border-${side}-width`] = "1px";
    out[`border-${side}-style`] = "solid";
    out[`border-${side}-color`] = color;
  }
  return out;
}

const CELL_BASE: Record<string, string> = {
  "padding-top": "8px", "padding-right": "12px", "padding-bottom": "8px", "padding-left": "12px",
  display: "table-cell", ...allBorders("rgb(228, 228, 231)"),
};

const FALLBACK_TAG_STYLES: Record<string, Record<string, string>> = {
  body: { color: "rgb(24, 24, 27)", "font-size": "15px", "line-height": "26px", display: "block" },
  h1: { "font-size": "22px", "font-weight": "700", "margin-top": "20px", "margin-bottom": "12px", display: "block" },
  h2: { "font-size": "18px", "font-weight": "700", "margin-top": "20px", "margin-bottom": "12px", display: "block" },
  h3: { "font-size": "16px", "font-weight": "600", "margin-top": "16px", "margin-bottom": "8px", display: "block" },
  p: { "margin-top": "0px", "margin-bottom": "12px", display: "block" },
  blockquote: {
    "margin-top": "12px", "margin-bottom": "12px", "padding-top": "8px", "padding-right": "12px",
    "padding-bottom": "8px", "padding-left": "12px", "border-left-width": "3px", "border-left-style": "solid",
    "border-left-color": "rgb(212, 212, 216)", "background-color": "rgb(248, 249, 250)", color: "rgb(82, 82, 91)", display: "block",
  },
  ul: { "margin-bottom": "12px", "padding-left": "24px", display: "block" },
  ol: { "margin-bottom": "12px", "padding-left": "24px", display: "block" },
  li: { "margin-top": "4px", "margin-bottom": "4px", display: "list-item" },
  pre: {
    "margin-top": "12px", "margin-bottom": "12px", "padding-top": "12px", "padding-right": "12px",
    "padding-bottom": "12px", "padding-left": "12px", "background-color": "rgb(244, 245, 247)",
    "white-space": "pre-wrap", display: "block",
  },
  code: { "background-color": "rgb(244, 245, 247)", "white-space": "pre-wrap", display: "inline" },
  table: { "margin-top": "12px", "margin-bottom": "12px", "border-collapse": "collapse", display: "table" },
  th: { ...CELL_BASE, "background-color": "rgb(245, 246, 248)", "font-weight": "600" },
  td: CELL_BASE,
};

function createHiddenSandboxFrame(srcdoc: string): { frame: HTMLIFrameElement; loaded: Promise<void> } {
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-same-origin");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  Object.assign(frame.style, {
    position: "fixed", left: "-30000px", top: "0px", width: `${RICH_COPY_WIDTH}px`,
    height: "2000px", border: "0", opacity: "0", pointerEvents: "none",
  });
  const loaded = new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error("富文本排版超时")), IFRAME_LOAD_TIMEOUT_MS);
    frame.addEventListener("load", () => { window.clearTimeout(timer); resolve(); }, { once: true });
  });
  frame.srcdoc = srcdoc;
  document.body.append(frame);
  return { frame, loaded };
}

function createDefaultStyleReader(win: Window, doc: Document): (tag: string) => StyleLike {
  const cache = new Map<string, StyleLike>();
  const props = [...RICH_COPY_PROPS, "width", "visibility"];
  return (tag: string) => {
    if (cache.has(tag)) return cache.get(tag)!;
    const snap: Record<string, string> = {};
    try {
      const el = doc.createElement(tag || "span");
      doc.body.append(el);
      const cs = win.getComputedStyle(el);
      for (const prop of props) snap[prop] = cs.getPropertyValue(prop);
      el.remove();
    } catch { /* Unknown tag: fallback empty defaults */ }
    cache.set(tag, snap);
    return snap;
  };
}

async function resolveImagesForRichCopy(
  root: Element,
  fetchLocalDataUrl: (path: string) => Promise<string>,
): Promise<{ imageMap: Map<string, string>; missingImages: number }> {
  const imageMap = new Map<string, string>();
  let missingImages = 0;

  for (const img of Array.from(root.getElementsByTagName("img"))) {
    const rawSrc = (img.getAttribute("src") ?? "").trim();
    if (!rawSrc || imageMap.has(rawSrc)) continue;
    if (/^data:image\/svg\+xml/i.test(rawSrc)) {
      imageMap.set(rawSrc, ""); missingImages += 1; continue;
    }
    if (/^data:image\//i.test(rawSrc)) {
      imageMap.set(rawSrc, rawSrc.length <= MAX_IMAGE_DATA_URL_CHARS ? rawSrc : "");
      if (rawSrc.length > MAX_IMAGE_DATA_URL_CHARS) missingImages += 1;
      continue;
    }
    if (/^https?:\/\//i.test(rawSrc)) { imageMap.set(rawSrc, rawSrc); continue; }
    if (isLikelyLocalFilePath(rawSrc)) {
      try {
        const dataUrl = await fetchLocalDataUrl(normalizeLocalFilePath(rawSrc));
        if (safeImageSrc(dataUrl) && dataUrl.startsWith("data:image/") && dataUrl.length <= MAX_IMAGE_DATA_URL_CHARS) {
          imageMap.set(rawSrc, dataUrl);
          continue;
        }
      } catch { /* mark missing below */ }
      imageMap.set(rawSrc, ""); missingImages += 1; continue;
    }
    const safe = safeImageSrc(rawSrc);
    imageMap.set(rawSrc, safe ?? "");
    if (!safe) missingImages += 1;
  }
  return { imageMap, missingImages };
}

function serializeWithFallbackDom(bodyHtml: string, imageMap: Map<string, string>): SerializeRichCopyResult {
  const wrapper = document.createElement("div");
  wrapper.innerHTML = bodyHtml;
  return serializeRichCopyHtml(wrapper, {
    styleOf: (el) => {
      const tag = tagOf(el);
      const base = el === wrapper
        ? FALLBACK_TAG_STYLES.body!
        : (FALLBACK_TAG_STYLES[tag] ?? { display: INLINE_DEFAULT_TAGS.has(tag) ? "inline" : "block" });
      const merged: Record<string, string> = { ...base };
      const htmlEl = el as HTMLElement;
      if (htmlEl.style) {
        for (const prop of RICH_COPY_PROPS) {
          const val = htmlEl.style.getPropertyValue(prop);
          if (val) merged[prop] = val;
        }
      }
      return merged;
    },
    defaultStyleOf: (tag) => ({ display: INLINE_DEFAULT_TAGS.has(tag) ? "inline" : "block" }),
    imageSrc: (src) => (imageMap.has(src) ? imageMap.get(src)! : src),
    rootWidth: RICH_COPY_WIDTH,
  });
}

async function buildInlineStyledHtml(
  bodyHtml: string,
  fetchLocalDataUrl: (path: string) => Promise<string>,
): Promise<{ html: string; dropped: number; missingImages: number }> {
  if (typeof document === "undefined" || !document.body) return { html: "", dropped: 0, missingImages: 0 };

  const fallback = async () => {
    const temp = document.createElement("div");
    temp.innerHTML = bodyHtml;
    const { imageMap, missingImages } = await resolveImagesForRichCopy(temp, fetchLocalDataUrl);
    return { ...serializeWithFallbackDom(bodyHtml, imageMap), missingImages };
  };

  if (typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent ?? "")) return fallback();

  const page = createHiddenSandboxFrame(
    `<!doctype html><html><head><meta charset="utf-8"><style>${EDITORIAL_STYLESHEET}</style></head><body>${bodyHtml}</body></html>`,
  );
  const blank = createHiddenSandboxFrame('<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>');
  try {
    await Promise.all([page.loaded, blank.loaded]);
    const pageWin = page.frame.contentWindow;
    const pageDoc = page.frame.contentDocument;
    const blankWin = blank.frame.contentWindow;
    const blankDoc = blank.frame.contentDocument;
    const root = pickCopyRoot(pageDoc);
    if (!pageWin || !pageDoc || !blankWin || !blankDoc || !root) return fallback();

    const { imageMap, missingImages } = await resolveImagesForRichCopy(root, fetchLocalDataUrl);
    const serialized = serializeRichCopyHtml(root, {
      styleOf: (el) => pageWin.getComputedStyle(el),
      defaultStyleOf: createDefaultStyleReader(blankWin, blankDoc),
      imageSrc: (src) => (imageMap.has(src) ? imageMap.get(src)! : src),
      rootWidth: root.getBoundingClientRect?.().width || RICH_COPY_WIDTH,
    });
    return { ...serialized, missingImages };
  } catch {
    return fallback();
  } finally {
    page.frame.remove();
    blank.frame.remove();
  }
}

async function defaultWriteTauriHtml(html: string, plainText: string): Promise<void> {
  const { writeHtml } = await import("@tauri-apps/plugin-clipboard-manager");
  await writeHtml(html, plainText);
}

async function defaultWriteWebRich(html: string, plainText: string): Promise<void> {
  if (typeof ClipboardItem !== "function" || !navigator.clipboard?.write) {
    throw new Error("当前浏览器环境不支持富文本剪贴板，请改用普通复制");
  }
  await navigator.clipboard.write([
    new ClipboardItem({
      "text/html": new Blob([html], { type: "text/html" }),
      "text/plain": new Blob([plainText], { type: "text/plain" }),
    }),
  ]);
}

export interface CopyRichContentInput {
  container?: Element | null;
  html?: string;
  markdown?: string;
  plainText?: string;
  isTauri?: boolean;
  fetchLocalDataUrl?: (path: string) => Promise<string>;
  writeTauriHtml?: (html: string, plainText: string) => Promise<void>;
  writeWebRich?: (html: string, plainText: string) => Promise<void>;
}

export interface CopyRichContentResult {
  ok: boolean;
  html?: string;
  dropped?: number;
  missingImages?: number;
  error?: string;
}

export async function copyRichContentToClipboard(input: CopyRichContentInput): Promise<CopyRichContentResult> {
  const extracted = input.html?.trim()
    || extractAssistantProseHtml(input.container)
    || (input.markdown ? markdownToRichHtml(input.markdown) : "");
  if (!extracted) return { ok: false, error: "没有可复制的正文内容" };

  const { html, dropped, missingImages } = await buildInlineStyledHtml(
    extracted,
    input.fetchLocalDataUrl ?? fetchMediaDataUrl,
  );
  if (!html) return { ok: false, error: "富文本生成失败，请改用普通复制" };

  const plainText = input.plainText ?? input.markdown ?? "";
  const isTauri = input.isTauri ?? runtime.platform === "tauri";
  const writeWeb = input.writeWebRich ?? defaultWriteWebRich;

  if (isTauri) {
    try {
      await (input.writeTauriHtml ?? defaultWriteTauriHtml)(html, plainText);
      return { ok: true, html, dropped, missingImages };
    } catch (tauriErr) {
      try {
        await writeWeb(html, plainText);
        return { ok: true, html, dropped, missingImages };
      } catch {
        return { ok: false, error: formatClipboardError(tauriErr, "富文本写入剪贴板失败") };
      }
    }
  }

  try {
    await writeWeb(html, plainText);
    return { ok: true, html, dropped, missingImages };
  } catch (error) {
    return { ok: false, error: formatClipboardError(error, "当前环境不支持富文本剪贴板") };
  }
}
