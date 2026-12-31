/**
 * Shared HEIC / HEIF detection, filename/MIME normalization, and browser-side
 * canvas transcoding helpers used by `transport.ts` and `composer-prompt.ts`.
 */

const HEIC_EXTENSION_RE = /\.(?:heic|heif)$/i;
const HEIC_MIME_RE = /^image\/hei[cf](?:-sequence)?$/i;
const MAX_BROWSER_HEIC_DIMENSION = 16_384;
const MAX_BROWSER_HEIC_PIXELS = 100_000_000;
const MAX_BROWSER_HEIC_OUTPUT_BYTES = 25 * 1024 * 1024;
const NON_HEIC_MAJOR_BRANDS = new Set([
  "avif",
  "avis",
  "mp41",
  "mp42",
  "isom",
  "iso2",
  "qt  ",
  "M4V ",
  "M4A ",
]);
const HEIC_BRANDS = new Set([
  "heic",
  "heix",
  "hevc",
  "hevx",
  "mif1",
  "msf1",
  "heim",
  "heis",
  "hevm",
  "hevs",
]);

export const HEIC_DESKTOP_UNSUPPORTED_ERROR =
  "当前系统暂不支持直接解码 HEIC 图片，请先转为 JPG/PNG 后重试";
export const HEIC_BROWSER_UNSUPPORTED_ERROR =
  "当前浏览器暂不支持直接解析 HEIC 图片，请先转为 JPG/PNG 后重试";
export const HEIC_TOO_LARGE_ERROR = "图片尺寸或体积过大，请先压缩或转为 JPG/PNG 后重试";

export function isHeicPath(path: string | undefined): boolean {
  if (!path) return false;
  const clean = path.split("?")[0]?.split("#")[0] ?? path;
  return HEIC_EXTENSION_RE.test(clean);
}

export function isHeicMime(mime: string | undefined): boolean {
  if (!mime) return false;
  const base = mime.split(";")[0]?.trim().toLowerCase() ?? "";
  return HEIC_MIME_RE.test(base);
}

function asciiFourCC(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset] ?? 0,
    bytes[offset + 1] ?? 0,
    bytes[offset + 2] ?? 0,
    bytes[offset + 3] ?? 0,
  );
}

export function hasHeicMagicBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 12 || asciiFourCC(bytes, 4) !== "ftyp") return false;
  const major = asciiFourCC(bytes, 8);
  if (NON_HEIC_MAJOR_BRANDS.has(major)) return false;
  const boxSize =
    (((bytes[0] ?? 0) << 24) >>> 0) +
    ((bytes[1] ?? 0) << 16) +
    ((bytes[2] ?? 0) << 8) +
    (bytes[3] ?? 0);
  const scanEnd = Math.min(bytes.length, 64, boxSize >= 12 ? boxSize : bytes.length);
  let hasHeicBrand = HEIC_BRANDS.has(major);
  for (let offset = 16; offset + 4 <= scanEnd; offset += 4) {
    const brand = asciiFourCC(bytes, offset);
    if (brand === "avif" || brand === "avis") return false;
    if (HEIC_BRANDS.has(brand)) hasHeicBrand = true;
  }
  return hasHeicBrand;
}

export function parseDataUrlImage(
  dataUrl: string,
): { mimeType: string; contentBase64: string } | null {
  const trimmed = dataUrl.trim();
  const match = /^data:(image\/[a-z0-9.+-]+)(?:;[^,]*)?,(.*)$/i.exec(trimmed);
  if (!match) return null;
  const mimeType = match[1]!.toLowerCase();
  const contentBase64 = match[2] ?? "";
  if (!contentBase64) return null;
  return { mimeType, contentBase64 };
}

export function rewriteImageFilenameForMime(filename: string, mimeType: string): string {
  const targetExt =
    mimeType === "image/jpeg" || mimeType === "image/jpg"
      ? "jpg"
      : mimeType === "image/png"
        ? "png"
        : null;
  if (!targetExt) return filename;

  const dot = filename.lastIndexOf(".");
  const ext = dot > 0 ? filename.slice(dot + 1).toLowerCase() : "";
  const alreadyMatches =
    (targetExt === "jpg" && (ext === "jpg" || ext === "jpeg")) ||
    (targetExt === "png" && ext === "png");
  if (alreadyMatches) return filename;

  return dot > 0 ? `${filename.slice(0, dot)}.${targetExt}` : `${filename}.${targetExt}`;
}

function readIpcErrorText(failure: unknown): string {
  if (failure instanceof Error) return failure.message;
  if (typeof failure === "string") return failure;
  if (failure && typeof failure === "object" && "message" in failure) {
    const value = (failure as { message?: unknown }).message;
    if (typeof value === "string") return value;
  }
  return "";
}

export function extractHeicIpcError(failure: unknown, path: string): Error | null {
  const cleaned = readIpcErrorText(failure)
    .replace(/^(?:请求参数无效|文件操作失败|请求地址超出允许范围)：/, "")
    .trim();
  if (!cleaned) return null;
  if (/(?:HEIC|HEIF|转码|解码|图片尺寸或体积过大)/i.test(cleaned)) {
    return new Error(cleaned);
  }
  if (isHeicPath(path) && /(?:文件过大|授权无效|已过期)/.test(cleaned)) {
    return new Error(cleaned);
  }
  return null;
}

export async function isHeicBrowserFile(file: File, declaredMime?: string): Promise<boolean> {
  if (isHeicMime(file.type) || isHeicMime(declaredMime) || isHeicPath(file.name)) {
    return true;
  }
  if (typeof file.slice === "function") {
    try {
      const head = await file.slice(0, 64).arrayBuffer();
      return hasHeicMagicBytes(new Uint8Array(head));
    } catch {
      return false;
    }
  }
  return false;
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function checkBrowserImageDimensions(width: number, height: number): void {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error(HEIC_BROWSER_UNSUPPORTED_ERROR);
  }
  if (
    width > MAX_BROWSER_HEIC_DIMENSION ||
    height > MAX_BROWSER_HEIC_DIMENSION ||
    width * height > MAX_BROWSER_HEIC_PIXELS
  ) {
    throw new Error(HEIC_TOO_LARGE_ERROR);
  }
}

async function decodeHeicWithImageElement(
  file: File,
): Promise<{ source: HTMLImageElement; width: number; height: number; cleanup(): void }> {
  if (
    typeof Image === "undefined" ||
    typeof URL === "undefined" ||
    typeof URL.createObjectURL !== "function"
  ) {
    throw new Error(HEIC_BROWSER_UNSUPPORTED_ERROR);
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.decoding = "async";
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error(HEIC_BROWSER_UNSUPPORTED_ERROR));
      el.src = objectUrl;
    });
    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    checkBrowserImageDimensions(width, height);
    return {
      source: img,
      width,
      height,
      cleanup: () => URL.revokeObjectURL(objectUrl),
    };
  } catch (error) {
    URL.revokeObjectURL(objectUrl);
    throw error;
  }
}

async function decodeBrowserHeicSource(
  file: File,
): Promise<{ source: CanvasImageSource; width: number; height: number; cleanup(): void }> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file);
      try {
        checkBrowserImageDimensions(bitmap.width, bitmap.height);
        return {
          source: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          cleanup: () => {
            if (typeof bitmap.close === "function") bitmap.close();
          },
        };
      } catch (error) {
        if (typeof bitmap.close === "function") bitmap.close();
        if (error instanceof Error && error.message === HEIC_TOO_LARGE_ERROR) {
          throw error;
        }
      }
    } catch (error) {
      if (error instanceof Error && error.message === HEIC_TOO_LARGE_ERROR) {
        throw error;
      }
      // Fall through to <img> decoding (Safari/WKWebView fallback).
    }
  }
  return decodeHeicWithImageElement(file);
}

function canvasHasTransparency(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  width: number,
  height: number,
): boolean {
  if (typeof ctx.getImageData !== "function" || width * height > 32_000_000) return false;
  try {
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData?.data;
    if (!data || data.length < width * height * 4) return false;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i]! < 255) return true;
    }
  } catch {
    return false;
  }
  return false;
}

export async function transcodeBrowserHeicFile(file: File): Promise<{
  contentBase64: string;
  mimeType: "image/jpeg" | "image/png";
  dataUrl: string;
  filename: string;
}> {
  const decoded = await decodeBrowserHeicSource(file);
  try {
    const { source, width, height } = decoded;
    let dataUrl = "";

    if (typeof document !== "undefined" && typeof document.createElement === "function") {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error(HEIC_BROWSER_UNSUPPORTED_ERROR);
      ctx.drawImage(source, 0, 0, width, height);
      const targetMime = canvasHasTransparency(ctx, width, height) ? "image/png" : "image/jpeg";
      dataUrl =
        targetMime === "image/png"
          ? canvas.toDataURL("image/png")
          : canvas.toDataURL("image/jpeg", 0.9);
    } else if (typeof OffscreenCanvas !== "undefined") {
      const canvas = new OffscreenCanvas(width, height);
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error(HEIC_BROWSER_UNSUPPORTED_ERROR);
      ctx.drawImage(source, 0, 0, width, height);
      const targetMime = canvasHasTransparency(ctx, width, height) ? "image/png" : "image/jpeg";
      const blob = await canvas.convertToBlob({
        type: targetMime,
        ...(targetMime === "image/jpeg" ? { quality: 0.9 } : {}),
      });
      if (blob.size > MAX_BROWSER_HEIC_OUTPUT_BYTES) {
        throw new Error(HEIC_TOO_LARGE_ERROR);
      }
      const outMime = blob.type === "image/png" ? "image/png" : "image/jpeg";
      const b64 = uint8ToBase64(new Uint8Array(await blob.arrayBuffer()));
      dataUrl = b64 ? `data:${outMime};base64,${b64}` : "";
    } else {
      throw new Error(HEIC_BROWSER_UNSUPPORTED_ERROR);
    }

    const match = /^data:(image\/(?:jpeg|png));base64,(.+)$/i.exec(dataUrl.trim());
    if (!match || !match[2]) {
      throw new Error(HEIC_BROWSER_UNSUPPORTED_ERROR);
    }
    const mimeType = match[1]!.toLowerCase() === "image/png" ? "image/png" : "image/jpeg";
    const contentBase64 = match[2]!;
    const padding = contentBase64.endsWith("==") ? 2 : contentBase64.endsWith("=") ? 1 : 0;
    const decodedBytes = Math.floor((contentBase64.length * 3) / 4) - padding;
    if (decodedBytes <= 0) {
      throw new Error(HEIC_BROWSER_UNSUPPORTED_ERROR);
    }
    if (decodedBytes > MAX_BROWSER_HEIC_OUTPUT_BYTES) {
      throw new Error(HEIC_TOO_LARGE_ERROR);
    }
    return {
      contentBase64,
      mimeType,
      dataUrl: `data:${mimeType};base64,${contentBase64}`,
      filename: rewriteImageFilenameForMime(file.name || "image.jpg", mimeType),
    };
  } finally {
    decoded.cleanup();
  }
}
