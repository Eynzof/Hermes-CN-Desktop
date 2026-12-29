import { getArtifactContent } from "@/hooks/use-artifacts";
import { isLikelyLocalFilePath, normalizeLocalFilePath } from "@/lib/message-images";
import { runtime } from "@/lib/runtime";
import { downloadExternalImageFile, fetchMediaDataUrl } from "@/lib/transport";

/** 编码字节上限（20 MiB），在 base64 解码与画布分配前执行。 */
export const MAX_IMAGE_ENCODED_BYTES = 20 * 1024 * 1024;
/** 单边像素上限与总像素上限（16M 像素 ≈ 64 MiB RGBA），防范超大解码图 OOM。 */
export const MAX_IMAGE_DIMENSION = 8192;
export const MAX_IMAGE_PIXELS = 16_777_216;
export const DEFAULT_IMAGE_COPY_TIMEOUT_MS = 15_000;

export interface CopyOriginalImageSource {
  src?: string;
  localPath?: string;
  blob?: Blob | null;
  profile?: string | null;
  imgElement?: HTMLImageElement | null;
}

export interface CopyOriginalImageOptions {
  isTauri?: boolean;
  signal?: AbortSignal;
  shouldCommit?: () => boolean;
  timeoutMs?: number;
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

function assertPixelsWithinBudget(width: number, height: number): void {
  if (!(width > 0 && height > 0)) {
    throw new Error("无法获取原图尺寸");
  }
  if (width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION || width * height > MAX_IMAGE_PIXELS) {
    throw new Error(`原图尺寸过大（${width}×${height}），超出安全解码上限`);
  }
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
  profile?: string;
}

/**
 * 识别产物沙箱 URL（`/p/<nonce>/a/<slug>/v/<ver>/<path>`）与 Core REST 文件 URL
 * （`.../api/artifacts/<slug>/versions/<ver>/files/<path>?profile=...`），统一走
 * `getArtifactContent` 档案感知安全读取，杜绝裸 XHR 绕过 transport 边界。
 */
export function parseArtifactFileRoute(rawSrc: string): ParsedArtifactRoute | null {
  try {
    const parsed = new URL(rawSrc, "http://hermes.local");
    const profileParam = parsed.searchParams.get("profile")?.trim() || undefined;

    const restMatch = /\/api\/artifacts\/([^/]+)\/versions\/(\d+)\/files\/(.+)$/.exec(parsed.pathname);
    if (restMatch) {
      return {
        slug: decodeURIComponent(restMatch[1]!),
        version: Number(restMatch[2]),
        path: restMatch[3]!.split("/").map((seg) => decodeURIComponent(seg)).join("/"),
        profile: profileParam,
      };
    }

    const sandboxMatch = /^\/p\/[^/]+\/a\/([^/]+)\/v\/(\d+)\/(.+)$/.exec(parsed.pathname);
    if (sandboxMatch) {
      return {
        slug: decodeURIComponent(sandboxMatch[1]!),
        version: Number(sandboxMatch[2]),
        path: sandboxMatch[3]!.split("/").map((seg) => decodeURIComponent(seg)).join("/"),
        profile: profileParam,
      };
    }
  } catch {
    // Not a valid artifact URL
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

function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob((out) => {
        if (out) resolve(out);
        else reject(new Error("原图编码 PNG 失败"));
      }, "image/png");
    } catch (err) {
      reject(err instanceof Error ? err : new Error("原图编码 PNG 失败"));
    }
  });
}

function readBlobHeadBytes(blob: Blob, maxBytes = 32): Promise<Uint8Array | null> {
  const slice = blob.slice(0, maxBytes);
  if (typeof slice.arrayBuffer === "function") {
    return slice.arrayBuffer().then((buf) => new Uint8Array(buf)).catch(() => null);
  }
  if (typeof FileReader === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () =>
      resolve(reader.result instanceof ArrayBuffer ? new Uint8Array(reader.result) : null);
    reader.onerror = () => resolve(null);
    reader.readAsArrayBuffer(slice);
  });
}

async function assertBlobHeaderWithinBudget(blob: Blob): Promise<void> {
  const head = await readBlobHeadBytes(blob, 32);
  if (!head || head.length < 10) return;
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  // PNG IHDR: magic 89 50 4E 47 0D 0A 1A 0A + chunk type 'IHDR' @ 12..15, width/height BE u32 @ 16/20
  if (
    head.length >= 24 &&
    head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47 &&
    head[12] === 0x49 && head[13] === 0x48 && head[14] === 0x44 && head[15] === 0x52
  ) {
    assertPixelsWithinBudget(view.getUint32(16, false), view.getUint32(20, false));
    return;
  }
  // GIF87a / GIF89a: width/height LE u16 @ 6/8
  if (head[0] === 0x47 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x38) {
    assertPixelsWithinBudget(view.getUint16(6, true), view.getUint16(8, true));
    return;
  }
  // BMP: 'BM', width/height LE i32 @ 18/22
  if (head.length >= 26 && head[0] === 0x42 && head[1] === 0x4d) {
    assertPixelsWithinBudget(Math.abs(view.getInt32(18, true)), Math.abs(view.getInt32(22, true)));
  }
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
      if (source.size > MAX_IMAGE_ENCODED_BYTES) {
        throw new Error("原图体积超过 20MB 安全上限，无法复制到剪贴板");
      }
      await assertBlobHeaderWithinBudget(source);
      if (signal?.aborted) throw new CopyCancelledError();
      if (typeof createImageBitmap === "function") {
        const bitmap = await createImageBitmap(source);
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
  const pngBlob = await canvasToPngBlob(canvas);
  return { blob: pngBlob, width, height };
}

async function defaultWriteTauriRgba(rgba: Uint8Array, width: number, height: number): Promise<void> {
  const [{ Image }, { writeImage }] = await Promise.all([
    import("@tauri-apps/api/image"),
    import("@tauri-apps/plugin-clipboard-manager"),
  ]);
  const nativeImage = await Image.new(rgba, width, height);
  try {
    await writeImage(nativeImage);
  } finally {
    await nativeImage.close().catch(() => {});
  }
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

  // 产物图片（沙箱 URL 或 /api/artifacts/.../files/...）：统一走档案感知的 getArtifactContent。
  const artifactRoute = rawSrc ? parseArtifactFileRoute(rawSrc) : null;
  if (artifactRoute) {
    const fetchArtifact = options.fetchArtifactContent ?? getArtifactContent;
    const res = await fetchArtifact(
      artifactRoute.slug,
      artifactRoute.version,
      artifactRoute.path,
      artifactRoute.profile ?? source.profile ?? undefined,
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
    return canvasToPngBlob(canvas);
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

  // 同步预检：空来源或已明确损坏的 <img> 立即拒绝，避免无效调用剪贴板 API。
  const rawSrc = source.src?.trim() ?? "";
  if (!source.blob && !rawSrc && !source.localPath?.trim() && !source.imgElement) {
    return { ok: false, error: "没有可复制的原图来源" };
  }
  if (
    source.imgElement?.complete &&
    source.imgElement.naturalWidth === 0 &&
    !source.blob &&
    !source.localPath?.trim() &&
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
        if (originalBlob.type === "image/png") return originalBlob;
        const encoded = await encodePng(originalBlob, signal);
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
        await navigator.clipboard.write([item]);
        await pngPromise;
        wroteWithPromise = true;
      } catch (err) {
        if (err instanceof CopyCancelledError || !isStillValid()) {
          return { ok: false, aborted: !bounded.timedOut(), error: bounded.timedOut() ? "复制原图超时，请重试" : undefined };
        }
        // 仅当环境不支持 Promise-backed ClipboardItem（同步 TypeError）时，回退到先 resolve 再写 Blob。
        if (err instanceof TypeError) {
          const resolvedBlob = await pngPromise;
          assertStillValid();
          await navigator.clipboard.write([new ClipboardItem({ "image/png": resolvedBlob })]);
          wroteWithPromise = true;
        } else {
          // 若 pngPromise 自身带着业务错误（如坏图/超限），优先返回业务错误而非浏览器泛化错误。
          try {
            await pngPromise;
          } catch (prepErr) {
            if (prepErr instanceof CopyCancelledError) {
              return { ok: false, aborted: !bounded.timedOut(), error: bounded.timedOut() ? "复制原图超时，请重试" : undefined };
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

    if (isTauri) {
      try {
        const { rgba, width, height } = await decodeRgba(originalBlob, signal);
        assertStillValid();
        await (options.writeTauriRgba ?? defaultWriteTauriRgba)(rgba, width, height);
        return { ok: true, width, height };
      } catch (tauriError) {
        if (tauriError instanceof CopyCancelledError || !isStillValid()) {
          return { ok: false, aborted: !bounded.timedOut(), error: bounded.timedOut() ? "复制原图超时，请重试" : undefined };
        }
        // 尺寸超限/坏图等校验失败直接终止，不降级重试。
        if (tauriError instanceof Error && /尺寸过大|20MB|加载失败|损坏/.test(tauriError.message)) {
          return { ok: false, error: tauriError.message };
        }
        try {
          const pngBlob =
            originalBlob.type === "image/png"
              ? originalBlob
              : (await encodePng(originalBlob, signal)).blob;
          assertStillValid();
          if (options.writeWebImageBlob) {
            await options.writeWebImageBlob(pngBlob);
          } else if (typeof ClipboardItem === "function" && navigator.clipboard?.write) {
            await navigator.clipboard.write([new ClipboardItem({ "image/png": pngBlob })]);
          } else {
            throw tauriError;
          }
          return { ok: true };
        } catch (fallbackErr) {
          if (fallbackErr instanceof CopyCancelledError || !isStillValid()) {
            return { ok: false, aborted: !bounded.timedOut(), error: bounded.timedOut() ? "复制原图超时，请重试" : undefined };
          }
          return { ok: false, error: formatClipboardError(tauriError, "复制原图失败") };
        }
      }
    }

    // 自定义 writeWebImageBlob 路径（测试或外部注入）
    if (originalBlob.type === "image/png") {
      assertStillValid();
      await options.writeWebImageBlob!(originalBlob);
      return { ok: true };
    }
    const { blob: pngBlob, width, height } = await encodePng(originalBlob, signal);
    assertStillValid();
    await options.writeWebImageBlob!(pngBlob);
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
