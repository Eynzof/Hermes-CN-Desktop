import {
  DROP_TAGS,
  FALLBACK_TAG_STYLES,
  SAFE_HREF_RE,
  escapeHtmlAttr,
  escapeHtmlText,
  normalizeTextColorForSurface,
  resolveEffectiveBgLuminance,
  serializeSvgMarkup,
} from "./rich-copy.sanitize";

/** 公众号 / 小红书富文本排版列宽（4px 网格对齐，贴近公众号正文约 578px 列宽）。 */
export const RICH_COPY_WIDTH = 576;
/** 左右外边距相等且 ≥ 40px 的块级元素视作居中窄块，写回 `margin: auto` + `max-width`。 */
export const CENTERED_MARGIN_PX = 40;
export const MAX_TOTAL_RICH_COPY_IMAGE_CHARS = 16 * 1024 * 1024;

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
const VOID_TAGS = new Set(["br", "hr", "img"]);
const INLINE_DEFAULT_TAGS = new Set([
  "span", "strong", "b", "em", "i", "u", "s", "del", "mark", "sub", "sup", "a", "code",
]);

/** 仅折叠 ASCII 空白，完整保留段首全角空格 U+3000 (`　　`) 与不换行空格 U+00A0 (`&nbsp;`)。 */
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

export function inlineStyleFor(
  el: Element,
  cs: StyleLike,
  parentCs: StyleLike | null,
  defaults: StyleLike,
  effectiveBgLuminance = 1,
  parentBgLuminance = effectiveBgLuminance,
): string[] {
  const decls: string[] = [];
  const tag = tagOf(el);
  const sideOff = (side: string) =>
    readStyleProp(cs, `border-${side}-style`) === "none" ||
    parsePx(readStyleProp(cs, `border-${side}-width`)) === 0;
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
    let val = readStyleProp(cs, prop);
    if (!val) continue;
    if (prop === "background-image" && /(?:url|image-set)\s*\(/i.test(val)) continue;
    if (prop === "color") {
      val = normalizeTextColorForSurface(val, effectiveBgLuminance);
    }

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
    if ((prop === "background-image" || prop === "box-shadow" || prop === "text-shadow") && val === "none") {
      continue;
    }

    if (INHERITED_COPY_PROPS.has(prop)) {
      const parentVal = parentCs
        ? (prop === "color"
            ? normalizeTextColorForSurface(readStyleProp(parentCs, prop), parentBgLuminance)
            : readStyleProp(parentCs, prop))
        : "";
      if (parentCs) {
        if (val === parentVal) continue;
      } else if (
        val === readStyleProp(defaults, prop) &&
        prop !== "color" &&
        prop !== "font-size" &&
        prop !== "line-height"
      ) {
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
  const sized =
    widthPx > 0 && rootWidth > 0 && widthPx < rootWidth * 0.9
      ? `width:${Math.round(widthPx)}px`
      : "width:100%";
  return [sized, "max-width:100%", "height:auto"];
}

export function serializeRichCopyHtml(
  root: Element | null | undefined,
  options: SerializeRichCopyOptions,
): SerializeRichCopyResult {
  let dropped = 0;
  if (!root || typeof options?.styleOf !== "function") return { html: "", dropped };

  const {
    styleOf,
    defaultStyleOf,
    imageSrc = (src: string) => src,
    rootWidth = RICH_COPY_WIDTH,
  } = options;
  const defaultsCache = new Map<string, StyleLike>();
  const defaultsFor = (tag: string): StyleLike => {
    if (!defaultsCache.has(tag)) defaultsCache.set(tag, defaultStyleOf ? defaultStyleOf(tag) : {});
    return defaultsCache.get(tag)!;
  };

  const walk = (node: Node, parentCs: StyleLike, parentBgLum: number): string => {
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

    const bgLum = resolveEffectiveBgLuminance(readStyleProp(cs, "background-color"), parentBgLum);
    const outTag = KEEP_TAGS.has(tag)
      ? tag
      : /^(?:inline|inline-block|inline-flex|contents)$/.test(display)
        ? "span"
        : "section";
    const decls = inlineStyleFor(el, cs, parentCs, defaultsFor(tag), bgLum, parentBgLum);
    let attrs = "";

    if (tag === "img") {
      const stashed = el.getAttribute("data-rich-copy-src") ?? el.getAttribute("src") ?? "";
      const alt = el.getAttribute("alt") ?? "";
      const resolvedSrc = imageSrc(stashed);
      if (!resolvedSrc) {
        // 链接包裹未批准/加载中图片时回退安全 alt 文本，避免产生空 <a> 或泄露路径。
        return el.parentElement?.tagName.toLowerCase() === "a" && alt.trim()
          ? escapeHtmlText(alt.trim())
          : "";
      }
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
    const children = Array.from(el.childNodes).map((child) => walk(child, cs, bgLum)).join("");
    return `<${outTag}${attrs}${styleAttr}>${children}</${outTag}>`;
  };

  const rootCs = styleOf(root);
  const rootBgLum = resolveEffectiveBgLuminance(readStyleProp(rootCs, "background-color"), 1);
  const rootDecls = inlineStyleFor(root, rootCs, null, defaultsFor(tagOf(root)), rootBgLum);
  const inner = Array.from(root.childNodes).map((child) => walk(child, rootCs, rootBgLum)).join("");
  const styleAttr = rootDecls.length > 0 ? ` style="${escapeHtmlAttr(rootDecls.join(";"))}"` : "";
  return { html: `<section${styleAttr}>${inner}</section>`, dropped };
}

/**
 * 每次 `<img>` 序列化写入时按实际注入字节计入 16 MiB 累计上限，
 * 防止同一张 data URL 被重复引用多次而绕过总预算。
 */
export function createBudgetedImageEmitter(resolvedMap: Map<string, string>) {
  let emittedDataChars = 0;
  let missingImages = 0;
  return {
    emit(rawSrc: string): string {
      const resolved = resolvedMap.get(rawSrc) ?? "";
      if (!resolved) {
        missingImages += 1;
        return "";
      }
      if (resolved.startsWith("data:")) {
        if (emittedDataChars + resolved.length > MAX_TOTAL_RICH_COPY_IMAGE_CHARS) {
          missingImages += 1;
          return "";
        }
        emittedDataChars += resolved.length;
      }
      return resolved;
    },
    getMissingCount: () => missingImages,
  };
}

export function serializeWithFallbackDom(
  sanitizedBodyHtml: string,
  imageSrc: (src: string) => string,
): SerializeRichCopyResult {
  // 此时 sanitizedBodyHtml 已通过惰性 <template> 剥离全部 src/url()/script，绝不会发起任何请求。
  const tpl = document.createElement("template");
  tpl.innerHTML = sanitizedBodyHtml;
  const wrapper = document.createElement("div");
  wrapper.append(tpl.content);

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
    imageSrc,
    rootWidth: RICH_COPY_WIDTH,
  });
}
