import { isLikelyLocalFilePath, normalizeLocalFilePath, safeImageSrc } from "@/lib/message-images";
import { runtime } from "@/lib/runtime";
import { fetchMediaDataUrl } from "@/lib/transport";
import { formatClipboardError } from "./rich-copy.image";
import {
  DROP_TAGS,
  EDITORIAL_STYLESHEET,
  FALLBACK_TAG_STYLES,
  SAFE_HREF_RE,
  buildAssistantRichCopySource,
  escapeHtmlAttr,
  escapeHtmlText,
  extractAssistantProseHtml,
  hasMeaningfulRichContent,
  markdownToRichHtml,
  normalizeTextColorForSurface,
  pickCopyRoot,
  resolveEffectiveBgLuminance,
  sanitizeHtmlInTemplate,
  serializeSvgMarkup,
} from "./rich-copy.sanitize";

export {
  copyOriginalImageToClipboard,
  MAX_IMAGE_DIMENSION,
  MAX_IMAGE_ENCODED_BYTES,
  MAX_IMAGE_PIXELS,
  parseArtifactFileRoute,
  type CopyOriginalImageOptions,
  type CopyOriginalImageResult,
  type CopyOriginalImageSource,
} from "./rich-copy.image";
export {
  buildAssistantRichCopySource,
  extractAssistantProseHtml,
  markdownToRichHtml,
  pickCopyRoot,
  sanitizeHtmlInTemplate,
} from "./rich-copy.sanitize";

/** 公众号 / 小红书富文本排版列宽（4px 网格对齐，贴近公众号正文约 578px 列宽）。 */
export const RICH_COPY_WIDTH = 576;
/** 左右外边距相等且 ≥ 40px 的块级元素视作居中窄块，写回 `margin: auto` + `max-width`。 */
export const CENTERED_MARGIN_PX = 40;

export const MAX_SINGLE_IMAGE_DATA_URL_CHARS = 8 * 1024 * 1024;
export const MAX_TOTAL_RICH_COPY_IMAGE_CHARS = 16 * 1024 * 1024;
export const DEFAULT_RICH_COPY_TIMEOUT_MS = 15_000;
const IFRAME_LOAD_TIMEOUT_MS = 4_000;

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
    if (prop === "background-image" && /url\s*\(/i.test(val)) continue;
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
            ? normalizeTextColorForSurface(readStyleProp(parentCs, prop), effectiveBgLuminance)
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
    const decls = inlineStyleFor(el, cs, parentCs, defaultsFor(tag), bgLum);
    let attrs = "";

    if (tag === "img") {
      const stashed = el.getAttribute("data-rich-copy-src") ?? el.getAttribute("src") ?? "";
      const resolvedSrc = imageSrc(stashed);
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

const IFRAME_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src 'none'; connect-src 'none';";

interface ManagedSandboxFrame {
  frame: HTMLIFrameElement;
  loaded: Promise<void>;
  cleanup: () => void;
}

function createHiddenSandboxFrame(srcdoc: string, signal?: AbortSignal): ManagedSandboxFrame {
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-same-origin");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  Object.assign(frame.style, {
    position: "fixed", left: "-30000px", top: "0px", width: `${RICH_COPY_WIDTH}px`,
    height: "2000px", border: "0", opacity: "0", pointerEvents: "none",
  });

  let timer: number | null = null;
  let onLoad: (() => void) | null = null;
  let onAbort: (() => void) | null = null;
  const cleanup = () => {
    if (timer !== null) {
      window.clearTimeout(timer);
      timer = null;
    }
    if (onLoad) {
      frame.removeEventListener("load", onLoad);
      onLoad = null;
    }
    if (onAbort && signal) {
      signal.removeEventListener("abort", onAbort);
      onAbort = null;
    }
    frame.remove();
  };

  const loaded = new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("富文本排版已取消"));
      return;
    }
    timer = window.setTimeout(() => {
      timer = null;
      reject(new Error("富文本排版超时"));
    }, IFRAME_LOAD_TIMEOUT_MS);
    onLoad = () => {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
      if (onAbort && signal) signal.removeEventListener("abort", onAbort);
      resolve();
    };
    onAbort = () => {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
      if (onLoad) frame.removeEventListener("load", onLoad);
      reject(new Error("富文本排版已取消"));
    };
    frame.addEventListener("load", onLoad, { once: true });
    signal?.addEventListener("abort", onAbort, { once: true });
  });

  frame.srcdoc = srcdoc;
  document.body.append(frame);
  return { frame, loaded, cleanup };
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

function raceSignal<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  if (signal.aborted) {
    work.catch(() => {});
    return Promise.reject(new Error("富文本准备超时"));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error("富文本准备超时"));
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
}

async function resolveApprovedImages(
  rawSources: readonly string[],
  fetchLocalDataUrl: (path: string) => Promise<string>,
  resolveRelativeAsset: ((src: string, signal?: AbortSignal) => Promise<string | null>) | undefined,
  signal: AbortSignal,
): Promise<{ imageMap: Map<string, string>; missingImages: number }> {
  const imageMap = new Map<string, string>();
  let missingImages = 0;
  let totalDataChars = 0;

  const admitDataUrl = (rawSrc: string, dataUrl: string): boolean => {
    if (
      !safeImageSrc(dataUrl) ||
      !dataUrl.startsWith("data:image/") ||
      dataUrl.length > MAX_SINGLE_IMAGE_DATA_URL_CHARS ||
      totalDataChars + dataUrl.length > MAX_TOTAL_RICH_COPY_IMAGE_CHARS
    ) {
      return false;
    }
    totalDataChars += dataUrl.length;
    imageMap.set(rawSrc, dataUrl);
    return true;
  };

  for (const rawSrc of rawSources) {
    if (signal.aborted) throw new Error("富文本图片处理超时");
    if (!rawSrc || imageMap.has(rawSrc)) continue;

    if (/^data:image\/svg\+xml/i.test(rawSrc)) {
      imageMap.set(rawSrc, "");
      missingImages += 1;
      continue;
    }
    if (/^data:image\//i.test(rawSrc)) {
      if (!admitDataUrl(rawSrc, rawSrc)) {
        imageMap.set(rawSrc, "");
        missingImages += 1;
      }
      continue;
    }
    if (/^https?:\/\//i.test(rawSrc)) {
      imageMap.set(rawSrc, rawSrc);
      continue;
    }
    if (isLikelyLocalFilePath(rawSrc)) {
      try {
        const dataUrl = await raceSignal(
          fetchLocalDataUrl(normalizeLocalFilePath(rawSrc)),
          signal,
        );
        if (admitDataUrl(rawSrc, dataUrl)) continue;
      } catch (err) {
        if (signal.aborted) throw err;
      }
      imageMap.set(rawSrc, "");
      missingImages += 1;
      continue;
    }
    if (resolveRelativeAsset && !/^[a-z][a-z0-9+.-]*:/i.test(rawSrc)) {
      try {
        const resolved = await raceSignal(resolveRelativeAsset(rawSrc, signal), signal);
        if (resolved && admitDataUrl(rawSrc, resolved)) continue;
      } catch (err) {
        if (signal.aborted) throw err;
      }
    }
    imageMap.set(rawSrc, "");
    missingImages += 1;
  }

  return { imageMap, missingImages };
}

function serializeWithFallbackDom(
  sanitizedBodyHtml: string,
  imageMap: Map<string, string>,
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
    imageSrc: (src) => (imageMap.has(src) ? imageMap.get(src)! : ""),
    rootWidth: RICH_COPY_WIDTH,
  });
}

async function buildInlineStyledHtml(
  rawHtml: string,
  options: {
    allowStyleTags?: boolean;
    extractArticle?: boolean;
    fetchLocalDataUrl: (path: string) => Promise<string>;
    resolveRelativeAsset?: (src: string, signal?: AbortSignal) => Promise<string | null>;
    signal: AbortSignal;
  },
): Promise<{ html: string; dropped: number; missingImages: number; plainFallback: string }> {
  if (typeof document === "undefined" || !document.body) {
    return { html: "", dropped: 0, missingImages: 0, plainFallback: "" };
  }

  // 第一步：统一在惰性 <template> 内白名单清洗并剥离所有 src/url()/script。
  const inert = sanitizeHtmlInTemplate(rawHtml, {
    allowStyleTags: options.allowStyleTags,
    extractArticle: options.extractArticle,
  });
  const { imageMap, missingImages } = await resolveApprovedImages(
    inert.imageSources,
    options.fetchLocalDataUrl,
    options.resolveRelativeAsset,
    options.signal,
  );

  const plainFromInert = (() => {
    const tpl = document.createElement("template");
    tpl.innerHTML = inert.bodyHtml;
    return String(tpl.content.textContent ?? "").replace(/[ \t\n\r\f]+/g, " ").trim();
  })();

  const runFallback = () => {
    const serialized = serializeWithFallbackDom(inert.bodyHtml, imageMap);
    return {
      html: serialized.html,
      dropped: inert.dropped + serialized.dropped,
      missingImages,
      plainFallback: plainFromInert,
    };
  };

  if (typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent ?? "")) {
    return runFallback();
  }

  const combinedCss = inert.styleCss
    ? `${EDITORIAL_STYLESHEET}\n${inert.styleCss}`
    : EDITORIAL_STYLESHEET;

  let page: ManagedSandboxFrame | null = null;
  let blank: ManagedSandboxFrame | null = null;
  try {
    page = createHiddenSandboxFrame(
      `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${IFRAME_CSP}"><style>${combinedCss}</style></head><body>${inert.bodyHtml}</body></html>`,
      options.signal,
    );
    blank = createHiddenSandboxFrame(
      `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${IFRAME_CSP}"></head><body></body></html>`,
      options.signal,
    );
    await Promise.all([page.loaded, blank.loaded]);
    const pageWin = page.frame.contentWindow;
    const pageDoc = page.frame.contentDocument;
    const blankWin = blank.frame.contentWindow;
    const blankDoc = blank.frame.contentDocument;
    const root = pickCopyRoot(pageDoc);
    if (!pageWin || !pageDoc || !blankWin || !blankDoc || !root) return runFallback();

    const serialized = serializeRichCopyHtml(root, {
      styleOf: (el) => pageWin.getComputedStyle(el),
      defaultStyleOf: createDefaultStyleReader(blankWin, blankDoc),
      imageSrc: (src) => (imageMap.has(src) ? imageMap.get(src)! : ""),
      rootWidth: root.getBoundingClientRect?.().width || RICH_COPY_WIDTH,
    });
    return {
      html: serialized.html,
      dropped: inert.dropped + serialized.dropped,
      missingImages,
      plainFallback: String((root as HTMLElement).innerText || root.textContent || plainFromInert).trim(),
    };
  } catch (err) {
    if (options.signal.aborted) throw err;
    return runFallback();
  } finally {
    page?.cleanup();
    blank?.cleanup();
  }
}

async function defaultWriteTauriHtml(html: string, plainText: string): Promise<void> {
  const { writeHtml } = await import("@tauri-apps/plugin-clipboard-manager");
  await writeHtml(html, plainText);
}

export interface CopyRichContentInput {
  container?: Element | null;
  html?: string;
  markdown?: string;
  plainText?: string;
  allowStyleTags?: boolean;
  extractArticle?: boolean;
  isTauri?: boolean;
  signal?: AbortSignal;
  shouldCommit?: () => boolean;
  timeoutMs?: number;
  fetchLocalDataUrl?: (path: string) => Promise<string>;
  resolveRelativeAsset?: (src: string, signal?: AbortSignal) => Promise<string | null>;
  writeTauriHtml?: (html: string, plainText: string) => Promise<void>;
  writeWebRich?: (html: string, plainText: string) => Promise<void>;
}

export interface CopyRichContentResult {
  ok: boolean;
  aborted?: boolean;
  html?: string;
  dropped?: number;
  missingImages?: number;
  error?: string;
}

export async function copyRichContentToClipboard(
  input: CopyRichContentInput,
): Promise<CopyRichContentResult> {
  const isStillValid = () =>
    !input.signal?.aborted && (input.shouldCommit ? input.shouldCommit() : true);
  if (!isStillValid()) return { ok: false, aborted: true };

  const extracted =
    input.html?.trim() ||
    (input.markdown ? markdownToRichHtml(input.markdown) : "") ||
    extractAssistantProseHtml(input.container);
  if (!extracted) return { ok: false, error: "没有可复制的正文内容" };

  const controller = new AbortController();
  let timedOut = false;
  const onParentAbort = () => controller.abort();
  if (input.signal) {
    if (input.signal.aborted) controller.abort();
    else input.signal.addEventListener("abort", onParentAbort, { once: true });
  }
  const timer = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, input.timeoutMs ?? DEFAULT_RICH_COPY_TIMEOUT_MS);

  const cleanup = () => {
    window.clearTimeout(timer);
    input.signal?.removeEventListener("abort", onParentAbort);
  };

  try {
    const prepare = async () => {
      const built = await buildInlineStyledHtml(extracted, {
        allowStyleTags: input.allowStyleTags,
        extractArticle: input.extractArticle,
        fetchLocalDataUrl: input.fetchLocalDataUrl ?? fetchMediaDataUrl,
        resolveRelativeAsset: input.resolveRelativeAsset,
        signal: controller.signal,
      });
      if (!isStillValid()) throw new Error("__RICH_COPY_ABORTED__");
      if (!built.html || !hasMeaningfulRichContent(built.html)) {
        throw new Error("没有可复制的有效正文内容");
      }
      return {
        ...built,
        plainText: input.plainText ?? input.markdown ?? built.plainFallback,
      };
    };

    const isTauri = input.isTauri ?? runtime.platform === "tauri";

    // 浏览器原生 Web Clipboard 路径：在同步点击手势中构造 Promise-backed ClipboardItem（兼容 Safari/WebKit）。
    if (!isTauri && !input.writeWebRich) {
      if (typeof ClipboardItem !== "function" || !navigator.clipboard?.write) {
        return { ok: false, error: "当前浏览器环境不支持富文本剪贴板，请改用普通复制" };
      }
      const payloadPromise = prepare();
      payloadPromise.catch(() => {});
      const htmlBlobPromise = payloadPromise.then((p) => {
        if (!isStillValid()) throw new Error("__RICH_COPY_ABORTED__");
        return new Blob([p.html], { type: "text/html" });
      });
      const plainBlobPromise = payloadPromise.then((p) => {
        if (!isStillValid()) throw new Error("__RICH_COPY_ABORTED__");
        return new Blob([p.plainText], { type: "text/plain" });
      });
      htmlBlobPromise.catch(() => {});
      plainBlobPromise.catch(() => {});

      try {
        await navigator.clipboard.write([
          new ClipboardItem({
            "text/html": htmlBlobPromise as unknown as Blob,
            "text/plain": plainBlobPromise as unknown as Blob,
          }),
        ]);
        const payload = await payloadPromise;
        return {
          ok: true,
          html: payload.html,
          dropped: payload.dropped,
          missingImages: payload.missingImages,
        };
      } catch (err) {
        if (err instanceof TypeError) {
          const payload = await payloadPromise;
          if (!isStillValid()) return { ok: false, aborted: true };
          await navigator.clipboard.write([
            new ClipboardItem({
              "text/html": new Blob([payload.html], { type: "text/html" }),
              "text/plain": new Blob([payload.plainText], { type: "text/plain" }),
            }),
          ]);
          return {
            ok: true,
            html: payload.html,
            dropped: payload.dropped,
            missingImages: payload.missingImages,
          };
        }
        try {
          await payloadPromise;
        } catch (prepErr) {
          if (prepErr instanceof Error && prepErr.message === "__RICH_COPY_ABORTED__") {
            return { ok: false, aborted: true };
          }
          if (timedOut) return { ok: false, error: "富文本生成超时，请改用普通复制" };
          return { ok: false, error: formatClipboardError(prepErr, "富文本生成失败，请改用普通复制") };
        }
        return { ok: false, error: formatClipboardError(err, "当前环境不支持富文本剪贴板") };
      }
    }

    const payload = await prepare();
    if (!isStillValid()) return { ok: false, aborted: true };

    if (isTauri) {
      try {
        await (input.writeTauriHtml ?? defaultWriteTauriHtml)(payload.html, payload.plainText);
        return {
          ok: true,
          html: payload.html,
          dropped: payload.dropped,
          missingImages: payload.missingImages,
        };
      } catch (tauriErr) {
        if (!isStillValid()) return { ok: false, aborted: true };
        try {
          if (input.writeWebRich) {
            await input.writeWebRich(payload.html, payload.plainText);
          } else if (typeof ClipboardItem === "function" && navigator.clipboard?.write) {
            await navigator.clipboard.write([
              new ClipboardItem({
                "text/html": new Blob([payload.html], { type: "text/html" }),
                "text/plain": new Blob([payload.plainText], { type: "text/plain" }),
              }),
            ]);
          } else {
            throw tauriErr;
          }
          return {
            ok: true,
            html: payload.html,
            dropped: payload.dropped,
            missingImages: payload.missingImages,
          };
        } catch {
          return { ok: false, error: formatClipboardError(tauriErr, "富文本写入剪贴板失败") };
        }
      }
    }

    await input.writeWebRich!(payload.html, payload.plainText);
    return {
      ok: true,
      html: payload.html,
      dropped: payload.dropped,
      missingImages: payload.missingImages,
    };
  } catch (error) {
    if (error instanceof Error && error.message === "__RICH_COPY_ABORTED__") {
      return { ok: false, aborted: true };
    }
    if (timedOut) return { ok: false, error: "富文本生成超时，请改用普通复制" };
    return { ok: false, error: formatClipboardError(error, "当前环境不支持富文本剪贴板") };
  } finally {
    cleanup();
  }
}
