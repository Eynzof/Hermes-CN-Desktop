import { isLikelyLocalFilePath, normalizeLocalFilePath } from "@/lib/message-images";
import { runtime } from "@/lib/runtime";
import { downloadExternalImageFile, fetchMediaDataUrl } from "@/lib/transport";

export interface CopyOriginalImageSource {
  src?: string;
  localPath?: string;
  imgElement?: HTMLImageElement | null;
}

export interface CopyOriginalImageOptions {
  isTauri?: boolean;
  fetchLocalDataUrl?: (path: string) => Promise<string>;
  downloadExternalImage?: (url: string) => Promise<File>;
  decodeBlobToRgba?: (blob: Blob) => Promise<{ rgba: Uint8Array; width: number; height: number }>;
  encodeBlobToPng?: (blob: Blob) => Promise<{ blob: Blob; width: number; height: number }>;
  writeTauriRgba?: (rgba: Uint8Array, width: number, height: number) => Promise<void>;
  writeWebImageBlob?: (blob: Blob) => Promise<void>;
}

export interface CopyOriginalImageResult {
  ok: boolean;
  width?: number;
  height?: number;
  error?: string;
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

function decodeDataUrlToBlob(dataUrl: string): Blob | null {
  const comma = dataUrl.indexOf(",");
  if (comma < 0) return null;
  const parts = dataUrl
    .slice(5, comma)
    .split(";")
    .map((p) => p.trim().toLowerCase());
  const mime = parts[0] || "image/png";
  if (!mime.startsWith("image/") || mime === "image/svg+xml") return null;
  const payload = dataUrl.slice(comma + 1);
  try {
    if (parts.includes("base64")) {
      const bin = atob(payload.replace(/\s+/g, ""));
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
      return new Blob([bytes], { type: mime });
    }
    return new Blob([decodeURIComponent(payload)], { type: mime });
  } catch {
    return null;
  }
}

function loadBlobViaXhr(url: string): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("GET", url, true);
    xhr.responseType = "blob";
    if (url.startsWith("/api/")) {
      const token = runtime.getSessionToken();
      if (token) {
        xhr.setRequestHeader("Authorization", `Bearer ${token}`);
        xhr.setRequestHeader("X-Hermes-Session-Token", token);
      }
    }
    xhr.onload = () => {
      if (
        (xhr.status >= 200 && xhr.status < 300) ||
        (xhr.status === 0 && xhr.response instanceof Blob)
      ) {
        const blob = xhr.response as Blob;
        if (blob && blob.size > 0) {
          resolve(blob);
          return;
        }
      }
      reject(new Error(`读取原图失败（HTTP ${xhr.status}）`));
    };
    xhr.onerror = () => reject(new Error("无法读取原图数据"));
    xhr.send();
  });
}

function waitImageLoaded(img: HTMLImageElement): Promise<HTMLImageElement> {
  if (img.complete && img.naturalWidth > 0) return Promise.resolve(img);
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      img.removeEventListener("load", onLoad);
      img.removeEventListener("error", onError);
    };
    const onLoad = () => {
      cleanup();
      resolve(img);
    };
    const onError = () => {
      cleanup();
      reject(new Error("图片尚未加载完成"));
    };
    img.addEventListener("load", onLoad);
    img.addEventListener("error", onError);
  });
}

async function decodeImageSourceToCanvas(
  source: Blob | HTMLImageElement,
): Promise<{ canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D; width: number; height: number }> {
  if (typeof document === "undefined") throw new Error("当前环境无法解码图片");
  let objectUrl: string | null = null;
  try {
    let drawable: CanvasImageSource;
    let width = 0;
    let height = 0;
    if (source instanceof Blob) {
      if (typeof createImageBitmap === "function") {
        const bitmap = await createImageBitmap(source);
        width = bitmap.width;
        height = bitmap.height;
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          bitmap.close();
          throw new Error("当前环境无法绘制原图");
        }
        ctx.drawImage(bitmap, 0, 0, width, height);
        bitmap.close();
        return { canvas, ctx, width, height };
      }
      objectUrl = URL.createObjectURL(source);
      const img = document.createElement("img");
      img.src = objectUrl;
      await waitImageLoaded(img);
      drawable = img;
      width = img.naturalWidth;
      height = img.naturalHeight;
    } else {
      await waitImageLoaded(source);
      drawable = source;
      width = source.naturalWidth;
      height = source.naturalHeight;
    }
    if (!(width > 0 && height > 0)) throw new Error("无法获取原图尺寸");
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("当前环境无法绘制原图");
    ctx.drawImage(drawable, 0, 0, width, height);
    return { canvas, ctx, width, height };
  } finally {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}

async function defaultDecodeBlobToRgba(
  blob: Blob,
): Promise<{ rgba: Uint8Array; width: number; height: number }> {
  const { ctx, width, height } = await decodeImageSourceToCanvas(blob);
  const data = ctx.getImageData(0, 0, width, height).data;
  return { rgba: new Uint8Array(data.buffer.slice(0)), width, height };
}

async function defaultEncodeBlobToPng(
  blob: Blob,
): Promise<{ blob: Blob; width: number; height: number }> {
  const { canvas, width, height } = await decodeImageSourceToCanvas(blob);
  const pngBlob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (out) => (out ? resolve(out) : reject(new Error("原图编码 PNG 失败"))),
      "image/png",
    );
  });
  return { blob: pngBlob, width, height };
}

async function defaultWriteTauriRgba(
  rgba: Uint8Array,
  width: number,
  height: number,
): Promise<void> {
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

async function defaultWriteWebImageBlob(blob: Blob): Promise<void> {
  if (typeof ClipboardItem !== "function" || !navigator.clipboard?.write) {
    throw new Error("当前环境不支持复制图片到剪贴板");
  }
  await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
}

async function resolveOriginalImageBlob(
  source: CopyOriginalImageSource,
  options: CopyOriginalImageOptions,
): Promise<Blob> {
  const rawSrc = source.src?.trim() ?? "";
  const localPath = source.localPath?.trim() ?? "";

  if (rawSrc.startsWith("data:image/")) {
    const decoded = decodeDataUrlToBlob(rawSrc);
    if (decoded) return decoded;
  }
  if (localPath) {
    const decoded = decodeDataUrlToBlob(
      await (options.fetchLocalDataUrl ?? fetchMediaDataUrl)(localPath),
    );
    if (decoded) return decoded;
  }
  if (rawSrc && isLikelyLocalFilePath(rawSrc)) {
    const decoded = decodeDataUrlToBlob(
      await (options.fetchLocalDataUrl ?? fetchMediaDataUrl)(normalizeLocalFilePath(rawSrc)),
    );
    if (decoded) return decoded;
  }
  if (/^https?:\/\//i.test(rawSrc)) {
    try {
      return await (options.downloadExternalImage ?? downloadExternalImageFile)(rawSrc);
    } catch {
      try {
        return await loadBlobViaXhr(rawSrc);
      } catch {
        // Fall through to full natural-resolution img rasterization
      }
    }
  } else if (rawSrc) {
    try {
      return await loadBlobViaXhr(rawSrc);
    } catch {
      // Fall through to full natural-resolution img rasterization
    }
  }
  if (source.imgElement) {
    const { canvas } = await decodeImageSourceToCanvas(source.imgElement);
    return new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error("无法读取原图数据"))),
        "image/png",
      );
    });
  }
  throw new Error("没有可复制的原图来源");
}

/**
 * 复制完整原图字节 / Blob 到系统剪贴板（绝不使用缩略图尺寸）：
 * - Tauri 桌面端：解码原图 naturalWidth×naturalHeight RGBA 写入 `tauri-plugin-clipboard-manager`
 * - 浏览器端：原始 PNG 直接写入完整原字节 Blob；其他格式按原分辨率无损转 PNG 写入 `ClipboardItem`
 */
export async function copyOriginalImageToClipboard(
  source: CopyOriginalImageSource,
  options: CopyOriginalImageOptions = {},
): Promise<CopyOriginalImageResult> {
  let originalBlob: Blob;
  try {
    originalBlob = await resolveOriginalImageBlob(source, options);
  } catch (error) {
    return { ok: false, error: formatClipboardError(error, "读取原图失败") };
  }

  const isTauri = options.isTauri ?? runtime.platform === "tauri";
  const decodeRgba = options.decodeBlobToRgba ?? defaultDecodeBlobToRgba;
  const encodePng = options.encodeBlobToPng ?? defaultEncodeBlobToPng;
  const writeWeb = options.writeWebImageBlob ?? defaultWriteWebImageBlob;

  if (isTauri) {
    try {
      const { rgba, width, height } = await decodeRgba(originalBlob);
      await (options.writeTauriRgba ?? defaultWriteTauriRgba)(rgba, width, height);
      return { ok: true, width, height };
    } catch (tauriError) {
      try {
        await writeWeb(
          originalBlob.type === "image/png" ? originalBlob : (await encodePng(originalBlob)).blob,
        );
        return { ok: true };
      } catch {
        return { ok: false, error: formatClipboardError(tauriError, "复制原图失败") };
      }
    }
  }

  try {
    if (originalBlob.type === "image/png") {
      await writeWeb(originalBlob);
      return { ok: true };
    }
    const { blob: pngBlob, width, height } = await encodePng(originalBlob);
    await writeWeb(pngBlob);
    return { ok: true, width, height };
  } catch (error) {
    return { ok: false, error: formatClipboardError(error, "复制原图失败") };
  }
}
