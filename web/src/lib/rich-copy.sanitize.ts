import type { ChatImageItem, ChatMessage } from "@/components/chat/chat-types";
import {
  computeCodeFenceLineStates,
  extractMarkdownReferenceDefs,
  renderMarkdownInlineToHtml,
  stripLocalImagePathsFromPlainMarkdown,
} from "./rich-copy.markdown";

export { stripLocalImagePathsFromPlainMarkdown };

export const SAFE_HREF_RE = /^(?:https?:|mailto:)/i;

export const DROP_TAGS = new Set([
  "script", "style", "link", "meta", "title", "head", "noscript", "template",
  "iframe", "frame", "object", "embed", "video", "audio", "source", "track",
  "canvas", "form", "input", "button", "select", "option", "textarea", "dialog",
]);

const SVG_DROP_TAGS = new Set(["script", "foreignobject", "image", "use", "animate", "set", "a"]);
const FORBIDDEN_ATTRS = new Set(["srcset", "poster", "background", "ping", "action", "formaction"]);
const UNSAFE_CSS_VALUE_RE =
  /url\s*\(|(?:-(?:webkit|moz)-)?image-set\s*\(|expression\s*\(|@import|javascript:|behavior\s*:|-moz-binding/i;

export function trimOuterAsciiWs(text: string): string {
  return text.replace(/^[ \t\n\r\f]+|[ \t\n\r\f]+$/g, "");
}

export function escapeHtmlText(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\u00A0/g, "&nbsp;");
}

export function escapeHtmlAttr(value: string): string {
  return escapeHtmlText(value).replace(/"/g, "&quot;");
}

function stripCssFunctionCall(cssText: string, fnPattern: RegExp, replacement: string): string {
  let out = "";
  let pos = 0;
  while (pos < cssText.length) {
    fnPattern.lastIndex = pos;
    const match = fnPattern.exec(cssText);
    if (!match) {
      out += cssText.slice(pos);
      break;
    }
    out += cssText.slice(pos, match.index);
    let depth = 1;
    let cursor = match.index + match[0].length;
    while (cursor < cssText.length && depth > 0) {
      const ch = cssText[cursor];
      if (ch === "(") depth += 1;
      else if (ch === ")") depth -= 1;
      cursor += 1;
    }
    out += replacement;
    pos = cursor;
  }
  return out;
}

export function stripUnsafeCss(cssText: string): string {
  let out = cssText.replace(/@import[^;]*;?/gi, "");
  out = stripCssFunctionCall(out, /(?:-(?:webkit|moz)-)?image-set\s*\(/gi, "none");
  out = stripCssFunctionCall(out, /url\s*\(/gi, "none");
  out = stripCssFunctionCall(out, /expression\s*\(/gi, "");
  return out.replace(/javascript\s*:/gi, "");
}

function sanitizeInlineStyleAttr(raw: string): string {
  const safe: string[] = [];
  for (const part of raw.split(";")) {
    const idx = part.indexOf(":");
    if (idx <= 0) continue;
    const prop = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!prop || !val) continue;
    if (UNSAFE_CSS_VALUE_RE.test(val) || UNSAFE_CSS_VALUE_RE.test(prop)) continue;
    safe.push(`${prop}:${val}`);
  }
  return safe.join(";");
}

function sanitizeSvgTreeInPlace(svg: Element): void {
  const sanitizeAttrs = (el: Element) => {
    for (const attr of Array.from(el.attributes)) {
      const lower = attr.name.toLowerCase();
      if (
        lower.startsWith("on") ||
        lower === "href" ||
        lower === "xlink:href" ||
        FORBIDDEN_ATTRS.has(lower) ||
        UNSAFE_CSS_VALUE_RE.test(attr.value)
      ) {
        el.removeAttribute(attr.name);
      } else if (lower === "style") {
        const cleaned = sanitizeInlineStyleAttr(attr.value);
        if (cleaned) el.setAttribute("style", cleaned);
        else el.removeAttribute("style");
      }
    }
  };
  sanitizeAttrs(svg);
  const stack: Element[] = Array.from(svg.children);
  while (stack.length > 0) {
    const child = stack.pop()!;
    if (SVG_DROP_TAGS.has(child.tagName.toLowerCase())) {
      child.remove();
      continue;
    }
    sanitizeAttrs(child);
    for (const next of Array.from(child.children)) stack.push(next);
  }
}

export interface InertSanitizeOptions {
  allowStyleTags?: boolean;
  extractArticle?: boolean;
}

export interface InertSanitizeResult {
  bodyHtml: string;
  styleCss: string;
  imageSources: string[];
  dropped: number;
}

/**
 * 惰性 `<template>` 白名单清洗（沙箱主路径与回退路径共用）：
 * 在任何节点进入活文档或 iframe 之前，剥离脚本/事件/CSS `url()`/SVG 外部引用与所有
 * `<img src|srcset>`（原地址暂存至 `data-rich-copy-src`），杜绝白名单检查前提前发起网络或同源请求。
 */
export function sanitizeHtmlInTemplate(
  rawHtml: string,
  options: InertSanitizeOptions = {},
): InertSanitizeResult {
  if (typeof document === "undefined") {
    return { bodyHtml: "", styleCss: "", imageSources: [], dropped: 0 };
  }

  let dropped = 0;
  const collectedStyles: string[] = [];
  const imageSources = new Set<string>();
  const { allowStyleTags = false, extractArticle = false } = options;

  // 若传入完整 HTML 文档，先在纯文本阶段安全抽取 <style> 与 <body>，再交惰性 <template> 解析。
  let source = String(rawHtml ?? "");
  if (allowStyleTags) {
    source = source.replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (_m, css: string) => {
      const cleaned = stripUnsafeCss(css).trim();
      if (cleaned) collectedStyles.push(cleaned);
      return "";
    });
  }
  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(source);
  if (bodyMatch) {
    source = bodyMatch[1] ?? "";
  }

  const tpl = document.createElement("template");
  tpl.innerHTML = source;
  const root: DocumentFragment | Element = (() => {
    if (!extractArticle) return tpl.content;
    const articles = Array.from(tpl.content.querySelectorAll("article"));
    if (articles.length === 1) {
      const art = articles[0]!;
      return art;
    }
    return tpl.content;
  })();

  const sanitizeElementAttrs = (el: Element, tag: string) => {
    for (const attr of Array.from(el.attributes)) {
      const lower = attr.name.toLowerCase();
      if (lower.startsWith("on") || FORBIDDEN_ATTRS.has(lower)) {
        el.removeAttribute(attr.name);
        continue;
      }
      if (lower === "style") {
        const cleaned = sanitizeInlineStyleAttr(attr.value);
        if (cleaned) el.setAttribute("style", cleaned);
        else el.removeAttribute("style");
        continue;
      }
      if (lower === "href" || lower === "xlink:href") {
        if (tag !== "a" || !SAFE_HREF_RE.test(attr.value.trim())) {
          el.removeAttribute(attr.name);
        }
        continue;
      }
      if (lower === "src") {
        if (tag === "img") {
          const rawSrc = attr.value.trim();
          if (rawSrc) {
            el.setAttribute("data-rich-copy-src", rawSrc);
            imageSources.add(rawSrc);
          }
        }
        el.removeAttribute("src");
      }
    }
  };

  const walk = (container: ParentNode) => {
    for (const child of Array.from(container.childNodes)) {
      if (child.nodeType !== 1) continue;
      const el = child as Element;
      const tag = el.tagName.toLowerCase();

      if (tag === "style") {
        if (allowStyleTags) {
          const cleaned = stripUnsafeCss(el.textContent ?? "").trim();
          if (cleaned) collectedStyles.push(cleaned);
        } else {
          dropped += 1;
        }
        el.remove();
        continue;
      }

      if (tag === "svg") {
        sanitizeSvgTreeInPlace(el);
        continue;
      }

      if (DROP_TAGS.has(tag)) {
        dropped += 1;
        el.remove();
        continue;
      }

      if (
        el.getAttribute("data-image-fallback") === "true" ||
        el.getAttribute("data-image-copy-control") === "true" ||
        el.getAttribute("data-find-ignore") === "true" ||
        el.getAttribute("data-testid") === "moa-turn-panel"
      ) {
        el.remove();
        continue;
      }

      sanitizeElementAttrs(el, tag);
      walk(el);
    }
  };

  // 若抽取了单个 <article> 根节点，必须对根节点自身同样执行属性清洗（防 onclick / image-set）。
  if (root instanceof Element) {
    sanitizeElementAttrs(root, root.tagName.toLowerCase());
  }
  walk(root);

  const bodyHtml =
    root instanceof DocumentFragment
      ? (() => {
          const holder = document.createElement("template");
          holder.content.append(root.cloneNode(true));
          return holder.innerHTML;
        })()
      : root.outerHTML;

  return {
    bodyHtml,
    styleCss: collectedStyles.join("\n"),
    imageSources: Array.from(imageSources),
    dropped,
  };
}

// ── 浅色背景低对比白字规范化（P2-6） ─────────────────────────────────────────

interface RgbaColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

export function parseCssColor(value: string): RgbaColor | null {
  const s = value.trim().toLowerCase();
  if (!s || s === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
  if (s === "white") return { r: 255, g: 255, b: 255, a: 1 };
  if (s === "black") return { r: 0, g: 0, b: 0, a: 1 };

  const rgb = /^rgba?\(\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*[, ]\s*(\d{1,3})(?:\s*[,/]\s*([0-9.]+%?))?\s*\)$/.exec(s);
  if (rgb) {
    const rawAlpha = rgb[4];
    const a = rawAlpha === undefined
      ? 1
      : rawAlpha.endsWith("%")
        ? Number.parseFloat(rawAlpha) / 100
        : Number.parseFloat(rawAlpha);
    return {
      r: Math.min(255, Number(rgb[1])),
      g: Math.min(255, Number(rgb[2])),
      b: Math.min(255, Number(rgb[3])),
      a: Number.isFinite(a) ? Math.max(0, Math.min(1, a)) : 1,
    };
  }

  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(s);
  if (hex) {
    const h = hex[1]!;
    if (h.length === 3) {
      return {
        r: Number.parseInt(h[0]! + h[0]!, 16),
        g: Number.parseInt(h[1]! + h[1]!, 16),
        b: Number.parseInt(h[2]! + h[2]!, 16),
        a: 1,
      };
    }
    return {
      r: Number.parseInt(h.slice(0, 2), 16),
      g: Number.parseInt(h.slice(2, 4), 16),
      b: Number.parseInt(h.slice(4, 6), 16),
      a: 1,
    };
  }
  return null;
}

function relativeLuminance(c: RgbaColor): number {
  return (0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b) / 255;
}

export function resolveEffectiveBgLuminance(bgCss: string, parentBgLuminance: number): number {
  const parsed = parseCssColor(bgCss);
  if (!parsed || parsed.a < 0.25) return parentBgLuminance;
  const own = relativeLuminance(parsed);
  return parsed.a >= 0.95 ? own : own * parsed.a + parentBgLuminance * (1 - parsed.a);
}

/** 浅色背景上若文字色接近纯白（如暗色主题色值或显式 `color:#fff`），规范化为深墨色避免白底白字。 */
export function normalizeTextColorForSurface(colorCss: string, bgLuminance: number): string {
  if (bgLuminance <= 0.7) return colorCss;
  const parsed = parseCssColor(colorCss);
  if (!parsed || parsed.a < 0.5) return colorCss;
  return relativeLuminance(parsed) > 0.82 ? "rgb(24, 24, 27)" : colorCss;
}

// ── Markdown → 语义 HTML（P2-4 保证游标严格递增，永不死循环） ──────────────────

const HEADING_RE = /^\s*(#{1,6})\s+(\S.*)$/;
const HR_RE = /^\s*(?:[-*_]\s*){3,}$/;
const QUOTE_RE = /^\s*>\s?/;
const UL_ITEM_RE = /^\s*[-*+]\s+(\S.*)$/;
const OL_ITEM_RE = /^\s*(\d+)[.)]\s+(\S.*)$/;
const TABLE_SEP_RE = /^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$/;

const splitTableCells = (line: string) =>
  line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());

function startsSpecialBlock(
  lines: string[],
  idx: number,
  defLines: ReadonlyMap<number, string>,
  inCode: boolean,
): boolean {
  if (inCode || defLines.has(idx)) return true;
  const line = lines[idx]!;
  return (
    HEADING_RE.test(line) ||
    HR_RE.test(line) ||
    QUOTE_RE.test(line) ||
    UL_ITEM_RE.test(line) ||
    OL_ITEM_RE.test(line) ||
    (line.includes("|") && idx + 1 < lines.length && TABLE_SEP_RE.test(lines[idx + 1]!))
  );
}

/** 轻量 Markdown → 语义 HTML（共用容器感知代码块/缩进代码保护、引用定义消费与完整段落跨行行内渲染）。 */
export function markdownToRichHtml(markdown: string): string {
  const lines = String(markdown ?? "").replace(/\r\n?/g, "\n").split("\n");
  const blockStates = computeCodeFenceLineStates(lines);
  const { defs, defLines } = extractMarkdownReferenceDefs(lines, blockStates);
  const inline = (segment: string) => renderMarkdownInlineToHtml(segment, defs);
  const out: string[] = [];

  for (let i = 0; i < lines.length; ) {
    const line = lines[i]!;
    const state = blockStates[i]!;

    // 围栏代码块（顶层或列表项缩进围栏）
    if (state.kind === "fence-open" && state.bqDepth === 0) {
      i += 1;
      const codeLines: string[] = [];
      while (i < lines.length && blockStates[i]!.kind === "fence-body") {
        codeLines.push(blockStates[i]!.codeText);
        i += 1;
      }
      if (i < lines.length && blockStates[i]!.kind === "fence-close") i += 1;
      out.push(`<pre><code>${escapeHtmlText(codeLines.join("\n"))}</code></pre>`);
      continue;
    }

    // CommonMark §4.4 缩进代码块（顶层或列表容器内相对缩进 >= 4 列）
    if (state.kind === "indented" && state.bqDepth === 0) {
      const codeLines: string[] = [];
      while (i < lines.length) {
        const cur = blockStates[i]!;
        if (cur.kind === "indented" && cur.bqDepth === 0) {
          codeLines.push(cur.codeText);
          i += 1;
          continue;
        }
        if (cur.isBlank) {
          let look = i + 1;
          while (look < lines.length && blockStates[look]!.isBlank) look += 1;
          if (look < lines.length && blockStates[look]!.kind === "indented" && blockStates[look]!.bqDepth === 0) {
            codeLines.push("");
            i += 1;
            continue;
          }
        }
        break;
      }
      out.push(`<pre><code>${escapeHtmlText(codeLines.join("\n"))}</code></pre>`);
      continue;
    }

    if (state.isBlank || defLines.has(i)) {
      i += 1;
      continue;
    }

    const heading = HEADING_RE.exec(line);
    if (heading) {
      const level = heading[1]!.length;
      out.push(`<h${level}>${inline(heading[2]!.trim())}</h${level}>`);
      i += 1;
      continue;
    }

    if (HR_RE.test(line)) {
      out.push("<hr>");
      i += 1;
      continue;
    }

    if (line.includes("|") && i + 1 < lines.length && TABLE_SEP_RE.test(lines[i + 1]!)) {
      const headers = splitTableCells(line);
      const alignments = splitTableCells(lines[i + 1]!).map((cell) => {
        const c = cell.replace(/\s+/g, "");
        if (c.startsWith(":") && c.endsWith(":")) return "center";
        if (c.endsWith(":")) return "right";
        return "";
      });
      const alignAttr = (idx: number) =>
        alignments[idx] ? ` style="text-align:${alignments[idx]}"` : "";
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && !blockStates[i]!.inCode && !defLines.has(i) && lines[i]!.includes("|") && lines[i]!.trim()) {
        rows.push(splitTableCells(lines[i]!));
        i += 1;
      }
      const thead = `<thead><tr>${headers.map((h, idx) => `<th${alignAttr(idx)}>${inline(h)}</th>`).join("")}</tr></thead>`;
      const tbody = rows.length
        ? `<tbody>${rows.map((r) => `<tr>${r.map((c, idx) => `<td${alignAttr(idx)}>${inline(c)}</td>`).join("")}</tr>`).join("")}</tbody>`
        : "";
      out.push(`<table>${thead}${tbody}</table>`);
      continue;
    }

    if (state.bqDepth > 0 || QUOTE_RE.test(line)) {
      const parts: string[] = [];
      const textLines: string[] = [];
      const flushQuoteText = () => {
        if (textLines.length > 0) {
          parts.push(`<p>${inline(textLines.join("\n"))}</p>`);
          textLines.length = 0;
        }
      };
      while (i < lines.length && (blockStates[i]!.bqDepth > 0 || QUOTE_RE.test(lines[i]!))) {
        const cur = blockStates[i]!;
        if (cur.kind === "fence-open") {
          flushQuoteText();
          i += 1;
          const codeLines: string[] = [];
          while (i < lines.length && blockStates[i]!.kind === "fence-body") {
            codeLines.push(blockStates[i]!.codeText);
            i += 1;
          }
          if (i < lines.length && blockStates[i]!.kind === "fence-close") i += 1;
          parts.push(`<pre><code>${escapeHtmlText(codeLines.join("\n"))}</code></pre>`);
          continue;
        }
        if (cur.kind === "indented") {
          flushQuoteText();
          const codeLines: string[] = [];
          while (i < lines.length && blockStates[i]!.kind === "indented") {
            codeLines.push(blockStates[i]!.codeText);
            i += 1;
          }
          parts.push(`<pre><code>${escapeHtmlText(codeLines.join("\n"))}</code></pre>`);
          continue;
        }
        if (defLines.has(i)) {
          i += 1;
          continue;
        }
        const stripped = lines[i]!.slice(cur.afterBqPos);
        if (stripped.trim()) textLines.push(stripped);
        else flushQuoteText();
        i += 1;
      }
      flushQuoteText();
      if (parts.length > 0) out.push(`<blockquote>${parts.join("")}</blockquote>`);
      continue;
    }

    if (UL_ITEM_RE.test(line)) {
      const items: string[] = [];
      while (i < lines.length && !blockStates[i]!.inCode && !defLines.has(i)) {
        const m = UL_ITEM_RE.exec(lines[i]!);
        if (!m) break;
        const itemLines = [m[1]!];
        i += 1;
        while (
          i < lines.length &&
          !blockStates[i]!.isBlank &&
          !startsSpecialBlock(lines, i, defLines, blockStates[i]!.inCode)
        ) {
          itemLines.push(lines[i]!);
          i += 1;
        }
        items.push(`<li>${inline(itemLines.join("\n"))}</li>`);
      }
      if (items.length > 0) out.push(`<ul>${items.join("")}</ul>`);
      continue;
    }

    const ordered = OL_ITEM_RE.exec(line);
    if (ordered) {
      const start = Number(ordered[1]);
      const items: string[] = [];
      while (i < lines.length && !blockStates[i]!.inCode && !defLines.has(i)) {
        const m = OL_ITEM_RE.exec(lines[i]!);
        if (!m) break;
        const itemLines = [m[2]!];
        i += 1;
        while (
          i < lines.length &&
          !blockStates[i]!.isBlank &&
          !startsSpecialBlock(lines, i, defLines, blockStates[i]!.inCode)
        ) {
          itemLines.push(lines[i]!);
          i += 1;
        }
        items.push(`<li>${inline(itemLines.join("\n"))}</li>`);
      }
      if (items.length > 0) out.push(`<ol${start !== 1 ? ` start="${start}"` : ""}>${items.join("")}</ol>`);
      continue;
    }

    const para: string[] = [];
    while (
      i < lines.length &&
      !blockStates[i]!.isBlank &&
      !startsSpecialBlock(lines, i, defLines, blockStates[i]!.inCode)
    ) {
      para.push(lines[i]!);
      i += 1;
    }
    if (para.length === 0) {
      para.push(lines[i]!);
      i += 1;
    }
    out.push(`<p>${inline(para.join("\n"))}</p>`);
  }

  return out.join("\n");
}

// ── 助手消息权威模型富文本构建（P1-1 / P1-3） ────────────────────────────────

function imageBlockHtml(image: ChatImageItem): string {
  const src = image.url?.trim();
  if (!src) return "";
  const alt = image.alt || image.name || image.title || "";
  return `<p><img src="${escapeHtmlAttr(src)}"${alt ? ` alt="${escapeHtmlAttr(alt)}"` : ""}></p>`;
}

/**
 * 基于助手回复数据模型生成权威富文本 HTML 与纯文本：
 * - 完整保留超长折叠代码块的原始 Markdown 围栏源码（不被 ArtifactCard 折叠丢失）
 * - 自动纳入独立 `image` 块（不泄露加载占位符里的本地路径）
 * - 彻底排除 `moa_reference`、`reasoning`、`tool`、`progress`、`steer`
 * - 附带 `plainText` 剥离本地图片路径，避免 `text/plain` 分支泄露路径
 */
export function buildAssistantRichCopySource(message: ChatMessage): {
  html: string;
  plainText: string;
} {
  const htmlParts: string[] = [];
  const plainParts: string[] = [];

  if (message.blocks?.length) {
    for (const block of message.blocks) {
      if (block.type === "text") {
        if (!/^[ \t\n\r\f]*$/.test(block.text)) {
          htmlParts.push(markdownToRichHtml(block.text));
          plainParts.push(stripLocalImagePathsFromPlainMarkdown(block.text));
        }
      } else if (block.type === "image") {
        const tag = imageBlockHtml(block.image);
        if (tag) htmlParts.push(tag);
      }
    }
  } else {
    if (message.text && !/^[ \t\n\r\f]*$/.test(message.text)) {
      htmlParts.push(markdownToRichHtml(message.text));
      plainParts.push(stripLocalImagePathsFromPlainMarkdown(message.text));
    }
    for (const img of message.images ?? []) {
      const tag = imageBlockHtml(img);
      if (tag) htmlParts.push(tag);
    }
  }

  return {
    html: htmlParts.filter(Boolean).join("\n"),
    plainText: plainParts.join("\n\n"),
  };
}

export function pickCopyRoot(doc: Document | null | undefined): Element | null {
  if (!doc) return null;
  const articles = Array.from(doc.getElementsByTagName("article"));
  if (articles.length === 1) return articles[0] ?? null;
  return doc.body ?? doc.documentElement ?? null;
}

export function serializeSvgMarkup(node: Node): string {
  if (node.nodeType === 3) return escapeHtmlText(node.nodeValue ?? "");
  if (node.nodeType !== 1) return "";
  const el = node as Element;
  if (/^(?:script|foreignobject|image|use|animate|set|a)$/i.test(el.tagName)) return "";
  const attrs = Array.from(el.attributes)
    .filter(
      (a) =>
        !/^on/i.test(a.name) &&
        !/^(?:xlink:)?href$/i.test(a.name) &&
        !/(?:url|image-set)\s*\(|javascript:/i.test(a.value),
    )
    .map((a) => ` ${a.name}="${escapeHtmlAttr(a.value)}"`)
    .join("");
  return `<${el.tagName}${attrs}>${Array.from(el.childNodes).map(serializeSvgMarkup).join("")}</${el.tagName}>`;
}

export function hasMeaningfulRichContent(html: string): boolean {
  if (!html) return false;
  if (/<(?:img|svg|hr)\b/i.test(html)) return true;
  const text = html
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, "\u00A0")
    .replace(/&(?:amp|lt|gt|quot);/gi, "x");
  return !/^[\s\u00A0\u3000\u200B-\u200D\uFEFF]*$/.test(text);
}

/**
 * 从助手消息气泡 DOM 提取纯净正文 HTML：
 * 优先仅取 `[data-rich-copy-surface="reply"]` 最终正文容器，彻底排除 MoA 参考席位、
 * 用户补充区、加载中图片占位符（防本地路径泄露）与代码块头部按钮。
 */
export function extractAssistantProseHtml(container: Element | null | undefined): string {
  if (!container) return "";
  const replyScopes = Array.from(container.querySelectorAll('[data-rich-copy-surface="reply"]'));
  const surfaces = replyScopes.length > 0
    ? replyScopes.flatMap((scope) => {
        const inner = Array.from(scope.querySelectorAll('[data-markdown-surface="message"]'));
        return inner.length > 0 ? inner : [scope];
      })
    : Array.from(container.querySelectorAll('[data-markdown-surface="message"]'));

  const parts: string[] = [];
  for (const surface of surfaces) {
    if (
      surface.closest('[data-role="user"]') ||
      surface.closest('[data-find-ignore="true"]') ||
      surface.closest('[data-testid="moa-turn-panel"]')
    ) {
      continue;
    }
    const clone = surface.cloneNode(true) as Element;
    const removable = clone.querySelectorAll(
      '[data-streamdown="code-block-header"],[data-streamdown="code-block-copy-button"],[data-image-copy-control="true"],[data-image-fallback="true"],[data-find-ignore="true"],[data-testid="moa-turn-panel"],.katex-mathml,button,script,style',
    );
    for (const node of removable) node.remove();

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

// 严格遵守 4px 栅格与柔和圆角范围，避免触发 check-4px-grid。
export const EDITORIAL_STYLESHEET = [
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

export const FALLBACK_TAG_STYLES: Record<string, Record<string, string>> = {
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
