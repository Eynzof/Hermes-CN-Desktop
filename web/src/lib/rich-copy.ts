import { isLikelyLocalFilePath, mediaImagePath, normalizeLocalFilePath, safeImageSrc } from "@/lib/message-images";
import { runtime } from "@/lib/runtime";
import { fetchMediaDataUrl } from "@/lib/transport";
import { formatClipboardError } from "./rich-copy.image";
import {
  EDITORIAL_STYLESHEET,
  extractAssistantProseHtml,
  hasMeaningfulRichContent,
  markdownToRichHtml,
  pickCopyRoot,
  sanitizeHtmlInTemplate,
  stripLocalImagePathsFromPlainMarkdown,
  trimOuterAsciiWs,
} from "./rich-copy.sanitize";
import {
  MAX_TOTAL_RICH_COPY_IMAGE_CHARS,
  RICH_COPY_PROPS,
  RICH_COPY_WIDTH,
  createBudgetedImageEmitter,
  serializeRichCopyHtml,
  serializeWithFallbackDom,
  type StyleLike,
} from "./rich-copy.serialize";

export {
  copyOriginalImageToClipboard,
  MAX_IMAGE_DIMENSION,
  MAX_IMAGE_ENCODED_BYTES,
  MAX_IMAGE_PIXELS,
  parseArtifactFileRoute,
  type CopyOriginalImageOptions,
  type CopyOriginalImageResult,
  type CopyOriginalImageSource,
  type NativeClipboardImageHandle,
  type TrustedArtifactTarget,
} from "./rich-copy.image";
export {
  buildAssistantRichCopySource,
  extractAssistantProseHtml,
  markdownToRichHtml,
  pickCopyRoot,
  sanitizeHtmlInTemplate,
  stripLocalImagePathsFromPlainMarkdown,
} from "./rich-copy.sanitize";
export {
  CENTERED_MARGIN_PX,
  INHERITED_COPY_PROPS,
  MAX_TOTAL_RICH_COPY_IMAGE_CHARS,
  RICH_COPY_PROPS,
  RICH_COPY_WIDTH,
  inlineStyleFor,
  serializeRichCopyHtml,
  type SerializeRichCopyOptions,
  type SerializeRichCopyResult,
  type StyleLike,
} from "./rich-copy.serialize";

export const MAX_SINGLE_IMAGE_DATA_URL_CHARS = 8 * 1024 * 1024;
export const DEFAULT_RICH_COPY_TIMEOUT_MS = 15_000;
const IFRAME_LOAD_TIMEOUT_MS = 4_000;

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

  let settled = false;
  const loaded = new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      settled = true;
      reject(new Error("富文本排版已取消"));
      return;
    }
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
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
      fn();
    };
    timer = window.setTimeout(() => finish(() => reject(new Error("富文本排版超时"))), IFRAME_LOAD_TIMEOUT_MS);
    onLoad = () => finish(resolve);
    onAbort = () => finish(() => reject(new Error("富文本排版已取消")));
    frame.addEventListener("load", onLoad, { once: true });
    signal?.addEventListener("abort", onAbort, { once: true });
  });

  try {
    frame.srcdoc = srcdoc;
    document.body.append(frame);
  } catch (err) {
    cleanup();
    loaded.catch(() => {});
    throw err;
  }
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

type LocalMediaFetcher = (
  path: string,
  ownerProfile?: string | null,
  gatewayOnly?: boolean,
) => Promise<string>;

async function resolveApprovedImages(
  rawSources: readonly string[],
  fetchLocalDataUrl: LocalMediaFetcher,
  hasCustomFetcher: boolean,
  mediaProfile: string | null | undefined,
  resolveRelativeAsset: ((src: string, signal?: AbortSignal) => Promise<string | null>) | undefined,
  policy: { allowLocalFilePaths: boolean; allowExternalHttpImages: boolean },
  signal: AbortSignal,
): Promise<Map<string, string>> {
  const imageMap = new Map<string, string>();
  let cachedDataChars = 0;

  const invokeFetchLocal = (path: string, gatewayOnly: boolean) => {
    if (hasCustomFetcher && !gatewayOnly && mediaProfile === undefined) {
      return fetchLocalDataUrl(path);
    }
    return fetchLocalDataUrl(path, mediaProfile, gatewayOnly);
  };

  const admitDataUrl = (rawSrc: string, dataUrl: string): boolean => {
    if (
      !safeImageSrc(dataUrl) ||
      !dataUrl.startsWith("data:image/") ||
      dataUrl.length > MAX_SINGLE_IMAGE_DATA_URL_CHARS ||
      cachedDataChars + dataUrl.length > MAX_TOTAL_RICH_COPY_IMAGE_CHARS
    ) {
      return false;
    }
    cachedDataChars += dataUrl.length;
    imageMap.set(rawSrc, dataUrl);
    return true;
  };

  for (const rawSrc of rawSources) {
    if (signal.aborted) throw new Error("富文本图片处理超时");
    if (!rawSrc || imageMap.has(rawSrc)) continue;

    if (/^data:image\/svg\+xml/i.test(rawSrc)) {
      imageMap.set(rawSrc, "");
      continue;
    }
    if (/^data:image\//i.test(rawSrc)) {
      if (!admitDataUrl(rawSrc, rawSrc)) imageMap.set(rawSrc, "");
      continue;
    }
    if (/^https?:\/\//i.test(rawSrc)) {
      imageMap.set(rawSrc, policy.allowExternalHttpImages ? rawSrc : "");
      continue;
    }
    // 累计缓存已达 16 MiB 上限时立即停止拉取剩余未解析图片源，避免无界内存占用。
    if (cachedDataChars >= MAX_TOTAL_RICH_COPY_IMAGE_CHARS) {
      imageMap.set(rawSrc, "");
      continue;
    }
    const gatewayPath = mediaImagePath(rawSrc);
    if (gatewayPath !== undefined) {
      if (policy.allowLocalFilePaths) {
        try {
          // Core 媒体 URL 强制走所属档案网关读取，忽略 URL 自带 foreign profile 并保持单次解码。
          const dataUrl = await raceSignal(invokeFetchLocal(gatewayPath, true), signal);
          if (admitDataUrl(rawSrc, dataUrl)) continue;
        } catch (err) {
          if (signal.aborted) throw err;
        }
      }
      imageMap.set(rawSrc, "");
      continue;
    }
    if (isLikelyLocalFilePath(rawSrc) || /^file:/i.test(rawSrc)) {
      if (policy.allowLocalFilePaths && isLikelyLocalFilePath(rawSrc)) {
        try {
          const dataUrl = await raceSignal(
            invokeFetchLocal(normalizeLocalFilePath(rawSrc), false),
            signal,
          );
          if (admitDataUrl(rawSrc, dataUrl)) continue;
        } catch (err) {
          if (signal.aborted) throw err;
        }
      }
      imageMap.set(rawSrc, "");
      continue;
    }
    if (resolveRelativeAsset && !/^[a-z][a-z0-9+.-]*:/i.test(rawSrc) && !rawSrc.startsWith("/")) {
      try {
        const resolved = await raceSignal(resolveRelativeAsset(rawSrc, signal), signal);
        if (resolved && admitDataUrl(rawSrc, resolved)) continue;
      } catch (err) {
        if (signal.aborted) throw err;
      }
    }
    imageMap.set(rawSrc, "");
  }

  return imageMap;
}

async function buildInlineStyledHtml(
  rawHtml: string,
  options: {
    allowStyleTags?: boolean;
    extractArticle?: boolean;
    allowLocalFilePaths: boolean;
    allowExternalHttpImages: boolean;
    fetchLocalDataUrl: LocalMediaFetcher;
    hasCustomFetcher: boolean;
    mediaProfile?: string | null;
    resolveRelativeAsset?: (src: string, signal?: AbortSignal) => Promise<string | null>;
    signal: AbortSignal;
  },
): Promise<{ html: string; dropped: number; missingImages: number; plainFallback: string }> {
  if (typeof document === "undefined" || !document.body) {
    return { html: "", dropped: 0, missingImages: 0, plainFallback: "" };
  }

  // 第一步：统一在惰性 <template> 内白名单清洗并剥离所有 src/url()/image-set()/script。
  const inert = sanitizeHtmlInTemplate(rawHtml, {
    allowStyleTags: options.allowStyleTags,
    extractArticle: options.extractArticle,
  });
  const imageMap = await resolveApprovedImages(
    inert.imageSources,
    options.fetchLocalDataUrl,
    options.hasCustomFetcher,
    options.mediaProfile,
    options.resolveRelativeAsset,
    {
      allowLocalFilePaths: options.allowLocalFilePaths,
      allowExternalHttpImages: options.allowExternalHttpImages,
    },
    options.signal,
  );

  const plainFromInert = (() => {
    const tpl = document.createElement("template");
    tpl.innerHTML = inert.bodyHtml;
    return trimOuterAsciiWs(String(tpl.content.textContent ?? "").replace(/[ \t\n\r\f]+/g, " "));
  })();

  const runFallback = () => {
    const emitter = createBudgetedImageEmitter(imageMap);
    const serialized = serializeWithFallbackDom(inert.bodyHtml, emitter.emit);
    return {
      html: serialized.html,
      dropped: inert.dropped + serialized.dropped,
      missingImages: emitter.getMissingCount(),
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

    const emitter = createBudgetedImageEmitter(imageMap);
    const serialized = serializeRichCopyHtml(root, {
      styleOf: (el) => pageWin.getComputedStyle(el),
      defaultStyleOf: createDefaultStyleReader(blankWin, blankDoc),
      imageSrc: emitter.emit,
      rootWidth: root.getBoundingClientRect?.().width || RICH_COPY_WIDTH,
    });
    return {
      html: serialized.html,
      dropped: inert.dropped + serialized.dropped,
      missingImages: emitter.getMissingCount(),
      plainFallback: trimOuterAsciiWs(String((root as HTMLElement).innerText || root.textContent || plainFromInert)),
    };
  } catch (err) {
    if (options.signal.aborted) throw err;
    return runFallback();
  } finally {
    page?.cleanup();
    blank?.cleanup();
  }
}

async function writeTauriHtmlChecked(
  html: string,
  plainText: string,
  input: CopyRichContentInput,
  signal: AbortSignal,
  assertStillValid: () => void,
): Promise<void> {
  if (input.writeTauriHtml) {
    assertStillValid();
    await raceSignal(input.writeTauriHtml(html, plainText), signal);
    return;
  }
  const { writeHtml } = await raceSignal(
    import("@tauri-apps/plugin-clipboard-manager"),
    signal,
  );
  // 动态 import 返回后紧邻写入前再次校验，阻断陈旧请求抢写。
  assertStillValid();
  await raceSignal(writeHtml(html, plainText), signal);
}

export interface CopyRichContentInput {
  container?: Element | null;
  html?: string;
  markdown?: string;
  plainText?: string;
  allowStyleTags?: boolean;
  extractArticle?: boolean;
  /** 是否允许读取本地绝对路径图片（默认聊天允许，产物页须设为 false）。 */
  allowLocalFilePaths?: boolean;
  /** 是否允许在富文本中保留外部 HTTP(S) 图片链接（默认聊天允许，产物页须设为 false）。 */
  allowExternalHttpImages?: boolean;
  /** 会话所属档案 ID（用于多档案网关媒体路由，缺省回退默认逻辑）。 */
  mediaProfile?: string | null;
  isTauri?: boolean;
  signal?: AbortSignal;
  shouldCommit?: () => boolean;
  timeoutMs?: number;
  fetchLocalDataUrl?: LocalMediaFetcher;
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
    const assertStillValid = () => {
      if (controller.signal.aborted || !isStillValid()) {
        throw new Error(timedOut ? "__RICH_COPY_TIMEOUT__" : "__RICH_COPY_ABORTED__");
      }
    };

    const prepare = async () => {
      const built = await buildInlineStyledHtml(extracted, {
        allowStyleTags: input.allowStyleTags,
        extractArticle: input.extractArticle,
        allowLocalFilePaths: input.allowLocalFilePaths ?? true,
        allowExternalHttpImages: input.allowExternalHttpImages ?? true,
        fetchLocalDataUrl: input.fetchLocalDataUrl ?? fetchMediaDataUrl,
        hasCustomFetcher: Boolean(input.fetchLocalDataUrl),
        mediaProfile: input.mediaProfile,
        resolveRelativeAsset: input.resolveRelativeAsset,
        signal: controller.signal,
      });
      assertStillValid();
      if (!built.html || !hasMeaningfulRichContent(built.html)) {
        throw new Error("没有可复制的有效正文内容");
      }
      const rawPlain = input.plainText ?? input.markdown;
      const safePlain = rawPlain !== undefined
        ? stripLocalImagePathsFromPlainMarkdown(rawPlain)
        : built.plainFallback;
      return { ...built, plainText: safePlain };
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
        assertStillValid();
        return new Blob([p.html], { type: "text/html" });
      });
      const plainBlobPromise = payloadPromise.then((p) => {
        assertStillValid();
        return new Blob([p.plainText], { type: "text/plain" });
      });
      htmlBlobPromise.catch(() => {});
      plainBlobPromise.catch(() => {});

      try {
        await raceSignal(
          navigator.clipboard.write([
            new ClipboardItem({
              "text/html": htmlBlobPromise as unknown as Blob,
              "text/plain": plainBlobPromise as unknown as Blob,
            }),
          ]),
          controller.signal,
        );
        const payload = await raceSignal(payloadPromise, controller.signal);
        assertStillValid();
        return {
          ok: true,
          html: payload.html,
          dropped: payload.dropped,
          missingImages: payload.missingImages,
        };
      } catch (err) {
        if (controller.signal.aborted || !isStillValid()) {
          return timedOut
            ? { ok: false, error: "富文本生成超时，请改用普通复制" }
            : { ok: false, aborted: true };
        }
        if (err instanceof TypeError) {
          const payload = await raceSignal(payloadPromise, controller.signal);
          assertStillValid();
          await raceSignal(
            navigator.clipboard.write([
              new ClipboardItem({
                "text/html": new Blob([payload.html], { type: "text/html" }),
                "text/plain": new Blob([payload.plainText], { type: "text/plain" }),
              }),
            ]),
            controller.signal,
          );
          assertStillValid();
          return {
            ok: true,
            html: payload.html,
            dropped: payload.dropped,
            missingImages: payload.missingImages,
          };
        }
        try {
          await raceSignal(payloadPromise, controller.signal);
        } catch (prepErr) {
          if (prepErr instanceof Error && prepErr.message === "__RICH_COPY_ABORTED__") {
            return { ok: false, aborted: true };
          }
          if (timedOut || (prepErr instanceof Error && prepErr.message === "__RICH_COPY_TIMEOUT__")) {
            return { ok: false, error: "富文本生成超时，请改用普通复制" };
          }
          return { ok: false, error: formatClipboardError(prepErr, "富文本生成失败，请改用普通复制") };
        }
        return { ok: false, error: formatClipboardError(err, "当前环境不支持富文本剪贴板") };
      }
    }

    const payload = await prepare();
    assertStillValid();

    if (isTauri) {
      try {
        await writeTauriHtmlChecked(payload.html, payload.plainText, input, controller.signal, assertStillValid);
        assertStillValid();
        return {
          ok: true,
          html: payload.html,
          dropped: payload.dropped,
          missingImages: payload.missingImages,
        };
      } catch (tauriErr) {
        if (controller.signal.aborted || !isStillValid()) {
          return timedOut
            ? { ok: false, error: "富文本生成超时，请改用普通复制" }
            : { ok: false, aborted: true };
        }
        try {
          if (input.writeWebRich) {
            await raceSignal(input.writeWebRich(payload.html, payload.plainText), controller.signal);
          } else if (typeof ClipboardItem === "function" && navigator.clipboard?.write) {
            await raceSignal(
              navigator.clipboard.write([
                new ClipboardItem({
                  "text/html": new Blob([payload.html], { type: "text/html" }),
                  "text/plain": new Blob([payload.plainText], { type: "text/plain" }),
                }),
              ]),
              controller.signal,
            );
          } else {
            throw tauriErr;
          }
          assertStillValid();
          return {
            ok: true,
            html: payload.html,
            dropped: payload.dropped,
            missingImages: payload.missingImages,
          };
        } catch {
          if (controller.signal.aborted || !isStillValid()) {
            return timedOut
              ? { ok: false, error: "富文本生成超时，请改用普通复制" }
              : { ok: false, aborted: true };
          }
          return { ok: false, error: formatClipboardError(tauriErr, "富文本写入剪贴板失败") };
        }
      }
    }

    await raceSignal(input.writeWebRich!(payload.html, payload.plainText), controller.signal);
    assertStillValid();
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
    if (timedOut || (error instanceof Error && error.message === "__RICH_COPY_TIMEOUT__")) {
      return { ok: false, error: "富文本生成超时，请改用普通复制" };
    }
    return { ok: false, error: formatClipboardError(error, "当前环境不支持富文本剪贴板") };
  } finally {
    cleanup();
  }
}
