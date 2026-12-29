import { parseArtifactSandboxInfo, type ArtifactSandboxInfo } from "@hermes/protocol";
import { getArtifactContent } from "@/hooks/use-artifacts";
import { isLikelyLocalFilePath, normalizeLocalFilePath } from "@/lib/message-images";
import { runtime } from "@/lib/runtime";
import { downloadExternalImageFile, fetchMediaDataUrl } from "@/lib/transport";
import {
  MAX_IMAGE_DIMENSION,
  MAX_IMAGE_ENCODED_BYTES,
  MAX_IMAGE_PIXELS,
  assertImageBlobHeaderWithinBudget,
  assertPixelsWithinBudget,
} from "./rich-copy.image-header";

export { MAX_IMAGE_DIMENSION, MAX_IMAGE_ENCODED_BYTES, MAX_IMAGE_PIXELS };
export const DEFAULT_IMAGE_COPY_TIMEOUT_MS = 15_000;

export interface TrustedArtifactTarget {
  slug: string;
  version: number;
  path: string;
}

export interface CopyOriginalImageSource {
  src?: string;
  localPath?: string;
  blob?: Blob | null;
  /** 显式可信产物元信息（优先于 URL 路由解析）。 */
  artifact?: TrustedArtifactTarget | null;
  /** 仅采信调用方上下文中的可信档案名，绝不信任 URL `?profile=` 查询参数。 */
  profile?: string | null;
  sandboxInfo?: ArtifactSandboxInfo | null;
  imgElement?: HTMLImageElement | null;
}

export interface NativeClipboardImageHandle {
  close: () => Promise<void>;
}

export interface CopyOriginalImageOptions {
  isTauri?: boolean;
  signal?: AbortSignal;
  shouldCommit?: () => boolean;
  timeoutMs?: number;
  sandboxInfo?: ArtifactSandboxInfo | null;
  getSandboxInfo?: () => Promise<ArtifactSandboxInfo | null>;
  fetchLocalDataUrl?: (path: string) => Promise<string>;
  downloadExternalImage?: (url: string) => Promise<File>;
  fetchArtifactContent?: typeof getArtifactContent;
  decodeBlobToRgba?: (
    blob: Blob,
    signal?: AbortSignal,
  ) => Promise<{ rgba: Uint8Array; width: number; height: number }>;
  encodeBlobToPng?: (
    blob: Blob,
    signal?: AbortSignal,
  ) => Promise<{ blob: Blob; width: number; height: number }>;
  createTauriImage?: (rgba: Uint8Array, width: number, height: number) => Promise<NativeClipboardImageHandle>;
  writeTauriNativeImage?: (image: NativeClipboardImageHandle) => Promise<void>;
  writeTauriRgba?: (rgba: Uint8Array, width: number, height: number) => Promise<void>;
  writeWebImageBlob?: (blob: Blob) => Promise<void>;
}

export interface CopyOriginalImageResult {
  ok: boolean;
  aborted?: boolean;
  width?: number;
  height?: number;
  error?: string;
}

class CopyCancelledError extends Error {
  constructor() {
    super("COPY_CANCELLED");
    this.name = "CopyCancelledError";
  }
}

export function formatClipboardError(error: unknown, fallback: string): string {
  const err = error as { name?: string; message?: string } | null;
  if (err?.name === "NotAllowedError") {
    return "浏览器未授予剪贴板写入权限，请允许权限或改用普通复制";
  }
  const msg = String(err?.message ?? error ?? "").replace(/\s+/g, " ").trim();
  if (/permission|denied|not allowed/i.test(msg)) {
    return "剪贴板写入权限不足，请检查权限设置";
  }
  return msg ? msg.slice(0, 120) : fallback;
}

export function decodeBase64ToImageBlob(base64: string, mimeRaw: string): Blob | null {
  const mime = mimeRaw.split(";")[0]?.trim().toLowerCase() ?? "";
  if (!mime.startsWith("image/") || mime === "image/svg+xml") return null;
  const compact = base64.replace(/\s+/g, "");
  if (!compact) return null;
  const estimatedBytes = Math.floor((compact.length * 3) / 4);
  if (estimatedBytes > MAX_IMAGE_ENCODED_BYTES) {
    throw new Error("原图体积超过 20MB 安全上限，无法复制到剪贴板");
  }
  try {
    const bin = atob(compact);
    if (bin.length === 0) return null;
    if (bin.length > MAX_IMAGE_ENCODED_BYTES) {
      throw new Error("原图体积超过 20MB 安全上限，无法复制到剪贴板");
    }
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: mime });
  } catch (err) {
    if (err instanceof Error && err.message.includes("20MB")) throw err;
    return null;
  }
}

function decodeDataUrlToBlob(dataUrl: string): Blob | null {
  const comma = dataUrl.indexOf(",");
  if (comma < 0) return null;
  const parts = dataUrl.slice(5, comma).split(";").map((p) => p.trim().toLowerCase());
  const mime = parts[0] || "image/png";
  if (!mime.startsWith("image/") || mime === "image/svg+xml") return null;
  const payload = dataUrl.slice(comma + 1);
  if (parts.includes("base64")) {
    return decodeBase64ToImageBlob(payload, mime);
  }
  if (payload.length > MAX_IMAGE_ENCODED_BYTES) {
    throw new Error("原图体积超过 20MB 安全上限，无法复制到剪贴板");
  }
  try {
    const decoded = decodeURIComponent(payload);
    return new Blob([decoded], { type: mime });
  } catch {
    return null;
  }
}

export interface ParsedArtifactRoute {
  slug: string;
  version: number;
  path: string;
}

function decodeRouteSegments(rawPath: string): string | null {
  try {
    const decoded = rawPath
      .split("/")
      .map((seg) => decodeURIComponent(seg))
      .join("/");
    if (!decoded || decoded.startsWith("/") || decoded.split("/").includes("..")) return null;
    return decoded;
  } catch {
    return null;
  }
}

function getAppOriginHref(): string {
  if (typeof window !== "undefined" && window.location?.href && !window.location.href.startsWith("about:")) {
    return window.location.href;
  }
  return "http://localhost/";
}

function isLoopbackSandboxCandidate(rawSrc: string): boolean {
  try {
    const u = new URL(rawSrc, getAppOriginHref());
    return (
      (u.hostname === "127.0.0.1" || u.hostname === "localhost") &&
      /^\/p\/[^/]+\/a\/[^/]+\/v\/\d+\/.+$/.test(u.pathname)
    );
  } catch {
    return false;
  }
}

async function defaultGetSandboxInfo(): Promise<ArtifactSandboxInfo | null> {
  if (typeof window === "undefined" || typeof window.hermesDesktop?.artifactSandboxInfo !== "function") {
    return null;
  }
  try {
    const raw = await window.hermesDesktop.artifactSandboxInfo();
    return parseArtifactSandboxInfo(raw);
  } catch {
    return null;
  }
}

/**
 * 严格按应用配置的同源/基路径或当前会话沙箱 origin + nonce 识别可信产物 URL：
 * - 外部 origin 即使路径形如 `/api/artifacts/...` 或 `/p/.../a/...` 也一律返回 `null`；
 * - 绝不读取或信任 URL `?profile=` 查询参数（档案名一律取调用方 React 上下文状态）。
 */
export function parseArtifactFileRoute(
  rawSrc: string,
  context: { sandboxInfo?: ArtifactSandboxInfo | null } = {},
): ParsedArtifactRoute | null {
  try {
    const appOriginHref = getAppOriginHref();
    const candidate = new URL(rawSrc, appOriginHref);

    // 1. 匹配当前应用配置的 Core REST API origin + basePath
    const expectedApiBase = new URL(runtime.getApiUrl("/api/artifacts/"), appOriginHref);
    if (
      candidate.origin === expectedApiBase.origin &&
      candidate.pathname.startsWith(expectedApiBase.pathname)
    ) {
      const restSuffix = candidate.pathname.slice(expectedApiBase.pathname.length);
      const restMatch = /^([^/]+)\/versions\/(\d+)\/files\/(.+)$/.exec(restSuffix);
      if (restMatch) {
        const path = decodeRouteSegments(restMatch[3]!);
        if (path) {
          return {
            slug: decodeURIComponent(restMatch[1]!),
            version: Number(restMatch[2]),
            path,
          };
        }
      }
    }

    // 2. 匹配当前桌面预览沙箱的精确 loopback origin + 活体 nonce
    if (context.sandboxInfo?.baseUrl && context.sandboxInfo?.nonce) {
      const expectedSandboxBase = new URL(
        `/p/${encodeURIComponent(context.sandboxInfo.nonce)}/a/`,
        context.sandboxInfo.baseUrl,
      );
      if (
        candidate.origin === expectedSandboxBase.origin &&
        candidate.pathname.startsWith(expectedSandboxBase.pathname)
      ) {
        const sandboxSuffix = candidate.pathname.slice(expectedSandboxBase.pathname.length);
        const sandboxMatch = /^([^/]+)\/v\/(\d+)\/(.+)$/.exec(sandboxSuffix);
        if (sandboxMatch) {
          const path = decodeRouteSegments(sandboxMatch[3]!);
          if (path) {
            return {
              slug: decodeURIComponent(sandboxMatch[1]!),
              version: Number(sandboxMatch[2]),
              path,
            };
          }
        }
      }
    }
  } catch {
    // Not a valid trusted artifact URL
  }
  return null;
}

function waitImageLoaded(img: HTMLImageElement, signal?: AbortSignal): Promise<HTMLImageElement> {
  if (signal?.aborted) return Promise.reject(new CopyCancelledError());
  if (img.complete) {
    if (img.naturalWidth > 0) return Promise.resolve(img);
    // 已加载完成但 naturalWidth === 0 说明图片已损坏/加载失败：立即拒绝，绝不永久挂起。
    return Promise.reject(new Error("图片加载失败或已损坏，无法复制原图"));
  }
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      img.removeEventListener("load", onLoad);
      img.removeEventListener("error", onError);
      signal?.removeEventListener("abort", onAbort);
    };
    const onLoad = () => {
      cleanup();
      if (img.naturalWidth > 0) resolve(img);
      else reject(new Error("图片加载失败或已损坏，无法复制原图"));
    };
    const onError = () => {
      cleanup();
      reject(new Error("图片加载失败或已损坏，无法复制原图"));
    };
    const onAbort = () => {
      cleanup();
      reject(new CopyCancelledError());
    };
    img.addEventListener("load", onLoad);
    img.addEventListener("error", onError);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function canvasToPngBlob(canvas: HTMLCanvasElement, signal?: AbortSignal): Promise<Blob> {
  const work = new Promise<Blob>((resolve, reject) => {
    try {
      canvas.toBlob((out) => {
        if (out) resolve(out);
        else reject(new Error("原图编码 PNG 失败"));
      }, "image/png");
    } catch (err) {
      reject(err instanceof Error ? err : new Error("原图编码 PNG 失败"));
    }
  });
  return raceWithAbort(work, signal);
}

async function decodeImageSourceToCanvas(
  source: Blob | HTMLImageElement,
  signal?: AbortSignal,
): Promise<{ canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D; width: number; height: number }> {
  if (typeof document === "undefined") throw new Error("当前环境无法解码图片");
  if (signal?.aborted) throw new CopyCancelledError();

  let objectUrl: string | null = null;
  try {
    if (source instanceof Blob) {
      await raceWithAbort(assertImageBlobHeaderWithinBudget(source), signal);
      if (signal?.aborted) throw new CopyCancelledError();
      if (typeof createImageBitmap === "function") {
        // 挂起的 createImageBitmap 必须受 15s signal 竞速；若超时后晚到 resolve 仍须释放 bitmap。
        const guardedBitmap = createImageBitmap(source).then((bm) => {
          if (signal?.aborted) {
            bm.close();
            throw new CopyCancelledError();
          }
          return bm;
        });
        const bitmap = await raceWithAbort(guardedBitmap, signal);
        try {
          if (signal?.aborted) throw new CopyCancelledError();
          const { width, height } = bitmap;
          assertPixelsWithinBudget(width, height);
          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext("2d");
          if (!ctx) throw new Error("当前环境无法绘制原图");
          ctx.drawImage(bitmap, 0, 0, width, height);
          return { canvas, ctx, width, height };
        } finally {
          bitmap.close();
        }
      }

      objectUrl = URL.createObjectURL(source);
      const img = document.createElement("img");
      img.src = objectUrl;
      await waitImageLoaded(img, signal);
      assertPixelsWithinBudget(img.naturalWidth, img.naturalHeight);
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("当前环境无法绘制原图");
      ctx.drawImage(img, 0, 0, img.naturalWidth, img.naturalHeight);
      return { canvas, ctx, width: img.naturalWidth, height: img.naturalHeight };
    }

    await waitImageLoaded(source, signal);
    assertPixelsWithinBudget(source.naturalWidth, source.naturalHeight);
    const canvas = document.createElement("canvas");
    canvas.width = source.naturalWidth;
    canvas.height = source.naturalHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("当前环境无法绘制原图");
    ctx.drawImage(source, 0, 0, source.naturalWidth, source.naturalHeight);
    return { canvas, ctx, width: source.naturalWidth, height: source.naturalHeight };
  } finally {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}

async function defaultDecodeBlobToRgba(
  blob: Blob,
  signal?: AbortSignal,
): Promise<{ rgba: Uint8Array; width: number; height: number }> {
  const { ctx, width, height } = await decodeImageSourceToCanvas(blob, signal);
  const data = ctx.getImageData(0, 0, width, height).data;
  return { rgba: new Uint8Array(data.buffer.slice(0)), width, height };
}

async function defaultEncodeBlobToPng(
  blob: Blob,
  signal?: AbortSignal,
): Promise<{ blob: Blob; width: number; height: number }> {
  const { canvas, width, height } = await decodeImageSourceToCanvas(blob, signal);
  const pngBlob = await canvasToPngBlob(canvas, signal);
  return { blob: pngBlob, width, height };
}

async function writeTauriRgbaChecked(
  rgba: Uint8Array,
  width: number,
  height: number,
  options: CopyOriginalImageOptions,
  signal: AbortSignal,
  assertStillValid: () => void,
): Promise<void> {
  if (options.writeTauriRgba) {
    assertStillValid();
    await raceWithAbort(options.writeTauriRgba(rgba, width, height), signal);
    assertStillValid();
    return;
  }

  let createNative = options.createTauriImage;
  let writeNative = options.writeTauriNativeImage;
  if (!createNative || !writeNative) {
    const [{ Image }, { writeImage }] = await raceWithAbort(
      Promise.all([
        import("@tauri-apps/api/image"),
        import("@tauri-apps/plugin-clipboard-manager"),
      ]),
      signal,
    );
    assertStillValid();
    createNative ??= (bytes, w, h) => Image.new(bytes, w, h);
    writeNative ??= (img) => writeImage(img as Parameters<typeof writeImage>[0]);
  }

  assertStillValid();
  // Image.new 期间若请求被取消/超时，仍需在它晚到 resolve 时主动 close 且保证仅 close 一次。
  const guardedNative = createNative(rgba, width, height).then((img) => {
    if (signal.aborted) {
      void img.close().catch(() => {});
      throw new CopyCancelledError();
    }
    return img;
  });
  const nativeImage = await raceWithAbort(guardedNative, signal);
  let closeCalled = false;
  const closeOnce = () => {
    if (closeCalled) return Promise.resolve();
    closeCalled = true;
    return nativeImage.close().catch(() => {});
  };
  try {
    // 紧邻 writeImage 前最后一次校验最新序号与超时/取消状态，杜绝陈旧请求抢写。
    assertStillValid();
    await raceWithAbort(writeNative(nativeImage), signal);
  } finally {
    // 挂起的 close() 同样受 15s signal 竞速约束，防止无限阻塞调用方或超时后误报成功。
    await raceWithAbort(closeOnce(), signal).catch(() => {});
  }
  assertStillValid();
}

async function raceWithAbort<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  if (signal.aborted) {
    work.catch(() => {});
    throw new CopyCancelledError();
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new CopyCancelledError());
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (val) => {
        signal.removeEventListener("abort", onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

async function resolveOriginalImageBlob(
  source: CopyOriginalImageSource,
  options: CopyOriginalImageOptions,
  signal: AbortSignal,
): Promise<Blob> {
  if (source.blob instanceof Blob) {
    if (source.blob.size > MAX_IMAGE_ENCODED_BYTES) {
      throw new Error("原图体积超过 20MB 安全上限，无法复制到剪贴板");
    }
    return source.blob;
  }

  const rawSrc = source.src?.trim() ?? "";
  const localPath = source.localPath?.trim() ?? "";

  if (rawSrc.startsWith("data:image/")) {
    const decoded = decodeDataUrlToBlob(rawSrc);
    if (decoded) return decoded;
    throw new Error("不支持复制该图片格式");
  }

  if (localPath) {
    const dataUrl = await raceWithAbort(
      (options.fetchLocalDataUrl ?? fetchMediaDataUrl)(localPath),
      signal,
    );
    const decoded = decodeDataUrlToBlob(dataUrl);
    if (decoded) return decoded;
    throw new Error("无法解析本地原图数据");
  }

  if (rawSrc && isLikelyLocalFilePath(rawSrc)) {
    const dataUrl = await raceWithAbort(
      (options.fetchLocalDataUrl ?? fetchMediaDataUrl)(normalizeLocalFilePath(rawSrc)),
      signal,
    );
    const decoded = decodeDataUrlToBlob(dataUrl);
    if (decoded) return decoded;
    throw new Error("无法解析本地原图数据");
  }

  // 产物图片：仅采信显式强类型 artifact 元信息，或严格匹配同源 API 基路径 / 当前沙箱 origin+nonce；
  // profile 一律使用调用方可信上下文状态，绝不采信 URL 参数。
  let artifactRoute: ParsedArtifactRoute | null = source.artifact ?? null;
  if (!artifactRoute && rawSrc) {
    let sandboxInfo = source.sandboxInfo ?? options.sandboxInfo ?? null;
    if (!sandboxInfo && isLoopbackSandboxCandidate(rawSrc)) {
      sandboxInfo = await raceWithAbort(
        (options.getSandboxInfo ?? defaultGetSandboxInfo)(),
        signal,
      );
    }
    artifactRoute = parseArtifactFileRoute(rawSrc, { sandboxInfo });
  }
  if (artifactRoute) {
    const fetchArtifact = options.fetchArtifactContent ?? getArtifactContent;
    const res = await raceWithAbort(
      fetchArtifact(
        artifactRoute.slug,
        artifactRoute.version,
        artifactRoute.path,
        source.profile ?? undefined,
        signal,
      ),
      signal,
    );
    if (res.encoding !== "base64" || !res.content) {
      throw new Error("产物内容不是可复制的二进制图片");
    }
    const decoded = decodeBase64ToImageBlob(res.content, res.mime_type || "image/png");
    if (decoded) return decoded;
    throw new Error("不支持复制该产物图片格式");
  }

  // 外部 HTTP(S) 图片：仅走 transport.ts 的 downloadExternalImageFile，策略拒绝或失败直接中止不绕行。
  if (/^https?:\/\//i.test(rawSrc)) {
    const file = await raceWithAbort(
      (options.downloadExternalImage ?? downloadExternalImageFile)(rawSrc),
      signal,
    );
    if (file.size > MAX_IMAGE_ENCODED_BYTES) {
      throw new Error("原图体积超过 20MB 安全上限，无法复制到剪贴板");
    }
    return file;
  }

  // 本地已校验 blob: URL 或内存中的 <img> 元素
  if (source.imgElement && (!rawSrc || /^blob:/i.test(rawSrc))) {
    const { canvas } = await decodeImageSourceToCanvas(source.imgElement, signal);
    return canvasToPngBlob(canvas, signal);
  }

  throw new Error("没有可复制的原图来源");
}

function createBoundedController(
  parentSignal: AbortSignal | undefined,
  timeoutMs: number,
): { controller: AbortController; timedOut: () => boolean; cleanup: () => void } {
  const controller = new AbortController();
  let didTimeout = false;
  const onParentAbort = () => controller.abort();
  if (parentSignal) {
    if (parentSignal.aborted) controller.abort();
    else parentSignal.addEventListener("abort", onParentAbort, { once: true });
  }
  const timer = window.setTimeout(() => {
    didTimeout = true;
    controller.abort();
  }, timeoutMs);
  return {
    controller,
    timedOut: () => didTimeout,
    cleanup: () => {
      window.clearTimeout(timer);
      parentSignal?.removeEventListener("abort", onParentAbort);
    },
  };
}

/**
 * 复制完整原图字节 / Blob 到系统剪贴板（绝不使用缩略图尺寸）：
 * - 统一走 transport.ts / use-artifacts.ts 安全边界，无裸 XHR 绕行
 * - 分配前校验编码大小与像素预算，并在 finally 释放 ImageBitmap
 * - 支持请求失效取消（切图/卸载不覆写剪贴板）与有界总超时
 * - 浏览器端优先在同步手势中构造 Promise-backed ClipboardItem（兼容 Safari/WebKit），不支持时自动回退
 */
export async function copyOriginalImageToClipboard(
  source: CopyOriginalImageSource,
  options: CopyOriginalImageOptions = {},
): Promise<CopyOriginalImageResult> {
  const isStillValid = () =>
    !options.signal?.aborted && (options.shouldCommit ? options.shouldCommit() : true);
  if (!isStillValid()) return { ok: false, aborted: true };

  // 同步预检：空来源或已明确损坏的 <img> 立即拒绝（保留仅传强类型 { artifact, profile } 的直连路径）。
  const rawSrc = source.src?.trim() ?? "";
  const hasArtifact = Boolean(
    source.artifact?.slug?.trim() && source.artifact.version >= 1 && source.artifact.path?.trim(),
  );
  if (!source.blob && !rawSrc && !source.localPath?.trim() && !hasArtifact && !source.imgElement) {
    return { ok: false, error: "没有可复制的原图来源" };
  }
  if (
    source.imgElement?.complete &&
    source.imgElement.naturalWidth === 0 &&
    !source.blob &&
    !source.localPath?.trim() &&
    !hasArtifact &&
    (!rawSrc || /^blob:/i.test(rawSrc))
  ) {
    return { ok: false, error: "图片加载失败或已损坏，无法复制原图" };
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_IMAGE_COPY_TIMEOUT_MS;
  const bounded = createBoundedController(options.signal, timeoutMs);
  const { signal } = bounded.controller;
  const assertStillValid = () => {
    if (signal.aborted || !isStillValid()) throw new CopyCancelledError();
  };

  const isTauri = options.isTauri ?? runtime.platform === "tauri";
  const decodeRgba = options.decodeBlobToRgba ?? defaultDecodeBlobToRgba;
  const encodePng = options.encodeBlobToPng ?? defaultEncodeBlobToPng;

  try {
    // 浏览器原生 Web Clipboard 路径：在同步手势周期内发起 Promise-backed ClipboardItem，
    // 防止 WebKit 26.5 在 async 解码/下载完成后因用户手势过期拒绝写入。
    if (!isTauri && !options.writeWebImageBlob) {
      if (typeof ClipboardItem !== "function" || !navigator.clipboard?.write) {
        return { ok: false, error: "当前环境不支持复制图片到剪贴板" };
      }

      let dims: { width?: number; height?: number } = {};
      const preparePngBlob = async (): Promise<Blob> => {
        assertStillValid();
        const originalBlob = await resolveOriginalImageBlob(source, options, signal);
        assertStillValid();
        const headerDims = await raceWithAbort(assertImageBlobHeaderWithinBudget(originalBlob), signal);
        assertStillValid();
        // 仅当实测二进制头为 PNG 时才允许原字节直通；MIME 伪标为 image/png 的其他合法格式必须走转换。
        if (headerDims.format === "png") {
          dims = { width: headerDims.width, height: headerDims.height };
          return originalBlob.type === "image/png"
            ? originalBlob
            : new Blob([originalBlob], { type: "image/png" });
        }
        const encoded = await raceWithAbort(encodePng(originalBlob, signal), signal);
        assertStillValid();
        dims = { width: encoded.width, height: encoded.height };
        return encoded.blob;
      };

      const pngPromise = preparePngBlob();
      // 防止回退路径接管前出现未捕获 rejection。
      pngPromise.catch(() => {});

      let wroteWithPromise = false;
      try {
        const item = new ClipboardItem({ "image/png": pngPromise as unknown as Blob });
        await raceWithAbort(navigator.clipboard.write([item]), signal);
        await raceWithAbort(pngPromise, signal);
        assertStillValid();
        wroteWithPromise = true;
      } catch (err) {
        if (err instanceof CopyCancelledError || signal.aborted || !isStillValid()) {
          return bounded.timedOut()
            ? { ok: false, error: "复制原图超时，请重试" }
            : { ok: false, aborted: true };
        }
        // 仅当环境不支持 Promise-backed ClipboardItem（同步 TypeError）时，回退到先 resolve 再写 Blob。
        if (err instanceof TypeError) {
          const resolvedBlob = await raceWithAbort(pngPromise, signal);
          assertStillValid();
          await raceWithAbort(
            navigator.clipboard.write([new ClipboardItem({ "image/png": resolvedBlob })]),
            signal,
          );
          assertStillValid();
          wroteWithPromise = true;
        } else {
          // 若 pngPromise 自身带着业务错误（如坏图/超限），优先返回业务错误而非浏览器泛化错误。
          try {
            await raceWithAbort(pngPromise, signal);
          } catch (prepErr) {
            if (prepErr instanceof CopyCancelledError || signal.aborted) {
              return bounded.timedOut()
                ? { ok: false, error: "复制原图超时，请重试" }
                : { ok: false, aborted: true };
            }
            return { ok: false, error: formatClipboardError(prepErr, "读取原图失败") };
          }
          return { ok: false, error: formatClipboardError(err, "复制原图失败") };
        }
      }

      if (wroteWithPromise) return { ok: true, ...dims };
    }

    assertStillValid();
    const originalBlob = await resolveOriginalImageBlob(source, options, signal);
    assertStillValid();
    const headerDims = await raceWithAbort(assertImageBlobHeaderWithinBudget(originalBlob), signal);
    assertStillValid();

    if (isTauri) {
      try {
        const { rgba, width, height } = await raceWithAbort(decodeRgba(originalBlob, signal), signal);
        assertStillValid();
        await writeTauriRgbaChecked(rgba, width, height, options, signal, assertStillValid);
        assertStillValid();
        return { ok: true, width, height };
      } catch (tauriError) {
        if (tauriError instanceof CopyCancelledError || signal.aborted || !isStillValid()) {
          return bounded.timedOut()
            ? { ok: false, error: "复制原图超时，请重试" }
            : { ok: false, aborted: true };
        }
        // 尺寸超限/坏图等校验失败直接终止，不降级重试。
        if (tauriError instanceof Error && /尺寸过大|20MB|加载失败|损坏|合法原图尺寸/.test(tauriError.message)) {
          return { ok: false, error: tauriError.message };
        }
        try {
          const pngBlob =
            headerDims.format === "png"
              ? (originalBlob.type === "image/png" ? originalBlob : new Blob([originalBlob], { type: "image/png" }))
              : (await raceWithAbort(encodePng(originalBlob, signal), signal)).blob;
          assertStillValid();
          if (options.writeWebImageBlob) {
            await raceWithAbort(options.writeWebImageBlob(pngBlob), signal);
          } else if (typeof ClipboardItem === "function" && navigator.clipboard?.write) {
            await raceWithAbort(
              navigator.clipboard.write([new ClipboardItem({ "image/png": pngBlob })]),
              signal,
            );
          } else {
            throw tauriError;
          }
          assertStillValid();
          return { ok: true, width: headerDims.width, height: headerDims.height };
        } catch (fallbackErr) {
          if (fallbackErr instanceof CopyCancelledError || signal.aborted || !isStillValid()) {
            return bounded.timedOut()
              ? { ok: false, error: "复制原图超时，请重试" }
              : { ok: false, aborted: true };
          }
          return { ok: false, error: formatClipboardError(tauriError, "复制原图失败") };
        }
      }
    }

    // 自定义 writeWebImageBlob 路径（测试或外部注入）：同样以实测二进制头格式为准。
    if (headerDims.format === "png") {
      const pngOut = originalBlob.type === "image/png"
        ? originalBlob
        : new Blob([originalBlob], { type: "image/png" });
      assertStillValid();
      await raceWithAbort(options.writeWebImageBlob!(pngOut), signal);
      assertStillValid();
      return { ok: true, width: headerDims.width, height: headerDims.height };
    }
    const { blob: pngBlob, width, height } = await raceWithAbort(encodePng(originalBlob, signal), signal);
    assertStillValid();
    await raceWithAbort(options.writeWebImageBlob!(pngBlob), signal);
    assertStillValid();
    return { ok: true, width, height };
  } catch (error) {
    if (error instanceof CopyCancelledError) {
      return bounded.timedOut()
        ? { ok: false, error: "复制原图超时，请重试" }
        : { ok: false, aborted: true };
    }
    return { ok: false, error: formatClipboardError(error, "复制原图失败") };
  } finally {
    bounded.cleanup();
  }
}
