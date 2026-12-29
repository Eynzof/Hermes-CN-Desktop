import { isLikelyImageUrl, isSingleUrl } from "@/lib/composer-url";
import { runtime, type ClipboardImagePayload, type ClipboardMediaResult } from "@/lib/runtime";

export interface NativeClipboardImage {
  rgba(): Promise<Uint8Array>;
  size(): Promise<{ width: number; height: number }>;
  close?(): Promise<void> | void;
}

export interface ReadClipboardImageOptions {
  nativeFallback?: boolean;
  readNativeImage?: () => Promise<NativeClipboardImage>;
  encodeRgbaToPngFile?: (
    rgba: Uint8Array,
    width: number,
    height: number,
    filename: string,
  ) => Promise<File>;
  now?: () => Date;
}

export interface ClipboardPasteSnapshot {
  files: File[];
  text: string;
  html: string;
  types: string[];
}

export type ResolvedPasteMedia =
  | { kind: "files"; files: File[] }
  | { kind: "paths"; paths: string[] }
  | { kind: "bundle"; paths: string[]; files: File[] }
  | { kind: "none" };

export interface ResolvePasteMediaOptions extends ReadClipboardImageOptions {
  readClipboardMedia?: () => Promise<ClipboardMediaResult | null | undefined>;
  readWebClipboard?: () => Promise<readonly ClipboardItem[]>;
}

export interface ComposerPasteHandlers {
  onFiles: (files: File[]) => void;
  onPaths: (paths: string[]) => void | Promise<void>;
  onFallbackText?: (text: string) => void;
}

export interface HandleComposerPasteResult {
  handled: boolean;
  pending?: Promise<void>;
}

const MAX_CLIPBOARD_IMAGE_BYTES = 25 * 1024 * 1024;
const MAX_CLIPBOARD_MEDIA_ITEMS = 16;
const MAX_IMAGE_TEXT_LINES = 20;
const MAX_BARE_FILENAME_LENGTH = 260;

const IMAGE_FILE_EXT_RE = /\.(?:png|jpe?g|webp|gif|bmp|tiff?|heic|heif|avif|apng)$/i;
const SENTENCE_PUNCT_RE = /[，。！？；,;!?]/;
const NATIVE_IMAGE_CLIPBOARD_TYPES = new Set([
  "files",
  "public.png",
  "public.jpeg",
  "public.tiff",
  "public.heic",
  "public.heif",
  "public.file-url",
  "org.webmproject.webp",
  "com.compuserve.gif",
  "com.microsoft.bmp",
  "nsfilenamespboardtype",
  "text/uri-list",
]);

const SAFE_RASTER_MIME_EXT: Record<string, { mime: string; ext: string }> = {
  "image/png": { mime: "image/png", ext: "png" },
  "image/jpeg": { mime: "image/jpeg", ext: "jpg" },
  "image/jpg": { mime: "image/jpeg", ext: "jpg" },
  "image/webp": { mime: "image/webp", ext: "webp" },
  "image/gif": { mime: "image/gif", ext: "gif" },
  "image/bmp": { mime: "image/bmp", ext: "bmp" },
  "image/x-ms-bmp": { mime: "image/bmp", ext: "bmp" },
  "image/avif": { mime: "image/avif", ext: "avif" },
};

const WEB_CLIPBOARD_IMAGE_MIMES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/bmp",
  "image/avif",
] as const;

function timestampName(now: () => Date, ext = "png", index = 0): string {
  const stamp = now().toISOString().replace(/[:.]/g, "-");
  return index > 0 ? `clipboard-${stamp}-${index + 1}.${ext}` : `clipboard-${stamp}.${ext}`;
}

function isImageFile(file: File): boolean {
  return file.type.startsWith("image/") || isLikelyImageUrl(file.name);
}

function safeGetClipboardData(clipboardData: DataTransfer | null | undefined, format: string): string {
  if (!clipboardData || typeof clipboardData.getData !== "function") return "";
  try {
    return clipboardData.getData(format) ?? "";
  } catch {
    return "";
  }
}

export function filesFromClipboardData(clipboardData?: DataTransfer | null): File[] {
  if (!clipboardData) return [];

  // WebView2 会把同一张图同时放进 files 和 items，修改时间还可能差 1 毫秒，
  // 跨来源无法可靠去重，所以只取一个来源。
  let candidates: Array<File | null> = Array.from(clipboardData.files ?? []);
  if (candidates.length === 0) {
    candidates = Array.from(clipboardData.items ?? [])
      .filter((item) => item.kind === "file")
      .map((item) => item.getAsFile());
  }

  const unique = new Map<string, File>();
  for (const file of candidates) {
    if (!file) continue;
    const key = [file.name, file.size, file.lastModified, file.type].join(":");
    if (!unique.has(key)) unique.set(key, file);
  }
  return [...unique.values()];
}

export function imageFileFromClipboardData(clipboardData?: DataTransfer | null): File | null {
  if (!clipboardData) return null;

  for (const file of filesFromClipboardData(clipboardData)) {
    if (isImageFile(file)) return file;
  }

  return null;
}

export function snapshotClipboardData(clipboardData?: DataTransfer | null): ClipboardPasteSnapshot {
  return {
    files: filesFromClipboardData(clipboardData),
    text: safeGetClipboardData(clipboardData, "text/plain"),
    html: safeGetClipboardData(clipboardData, "text/html"),
    types: Array.from(clipboardData?.types ?? []),
  };
}

function isSnapshot(value: unknown): value is ClipboardPasteSnapshot {
  return (
    typeof value === "object" &&
    value !== null &&
    Array.isArray((value as ClipboardPasteSnapshot).files) &&
    typeof (value as ClipboardPasteSnapshot).text === "string" &&
    typeof (value as ClipboardPasteSnapshot).html === "string" &&
    Array.isArray((value as ClipboardPasteSnapshot).types)
  );
}

function stripMatchingQuotes(value: string): string {
  if (
    value.length >= 2 &&
    ((value.startsWith("\"") && value.endsWith("\"")) ||
      (value.startsWith("'") && value.endsWith("'")))
  ) {
    return value.slice(1, -1).trim();
  }
  return value;
}

function isSingleImageFileLine(rawLine: string): boolean {
  const line = stripMatchingQuotes(rawLine.trim());
  if (!line || line.includes("\t")) return false;

  if (/^file:\/\//i.test(line)) {
    try {
      const parsed = new URL(line);
      const decodedPath = decodeURIComponent(parsed.pathname);
      return IMAGE_FILE_EXT_RE.test(decodedPath);
    } catch {
      return IMAGE_FILE_EXT_RE.test(line);
    }
  }

  // HTTP(S) and other URL schemes are handled by the URL paste flow unless
  // clipboard HTML or native types independently signal an image copy.
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(line)) {
    return false;
  }

  // Local POSIX, home-relative, Windows drive, or UNC image path.
  if (
    line.startsWith("/") ||
    line.startsWith("~/") ||
    /^[A-Za-z]:[\\/]/.test(line) ||
    line.startsWith("\\\\")
  ) {
    const filename = line.replace(/\\/g, "/").split("/").pop() ?? "";
    return filename.length > 0 && IMAGE_FILE_EXT_RE.test(filename) && !filename.startsWith(".");
  }

  // Bare image filename placed in text/plain by Finder, WeChat, Snipaste, CleanShot, etc.
  if (line.length > MAX_BARE_FILENAME_LENGTH) return false;
  if (line.includes("/") || line.includes("\\") || line.includes(":")) return false;
  if (SENTENCE_PUNCT_RE.test(line)) return false;
  if (line.includes(" ") && line.length > 80) return false;
  if (!IMAGE_FILE_EXT_RE.test(line)) return false;

  const dot = line.lastIndexOf(".");
  return dot > 0;
}

/**
 * Returns true when `text/plain` looks like one or more image filenames, local
 * image paths, or `file://` image URLs (the "pseudo-text" pattern written by
 * Finder, Explorer, WeChat, Snipaste, CleanShot X, etc.).
 */
export function isLikelyImagePasteText(text: string): boolean {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0 || lines.length > MAX_IMAGE_TEXT_LINES) return false;
  return lines.every(isSingleImageFileLine);
}

function decodeHtmlAttrEntities(value: string): string {
  return value
    .replace(/&amp;/gi, "&")
    .replace(/&#38;/g, "&")
    .replace(/&#x26;/gi, "&")
    .replace(/&quot;/gi, "\"")
    .replace(/&#39;|&apos;/gi, "'");
}

function htmlVisibleTextOutsideImg(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(head|style|script|title)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * True when clipboard HTML carries an `<img>` payload without substantial
 * surrounding prose text (e.g. browser "Copy Image", WeChat/Feishu image copy,
 * rich editor inline image copy). Prevents hijacking regular article copies
 * that merely include an inline emoji or icon `<img>`.
 */
export function htmlHasStandaloneImage(html: string, plainText: string): boolean {
  if (!html || !/<img\b/i.test(html)) return false;
  const trimmedText = plainText.trim();
  if (!trimmedText) return true;
  if (isLikelyImagePasteText(trimmedText)) return true;
  if (isSingleUrl(trimmedText)) return true;
  return htmlVisibleTextOutsideImg(html).length === 0;
}

function base64ToUint8Array(base64: string): Uint8Array | null {
  const compact = base64.replace(/\s+/g, "");
  if (!compact) return null;
  const maxB64Len = Math.ceil(MAX_CLIPBOARD_IMAGE_BYTES / 3) * 4 + 4;
  if (compact.length > maxB64Len) return null;
  try {
    const binary = atob(compact);
    if (binary.length === 0 || binary.length > MAX_CLIPBOARD_IMAGE_BYTES) return null;
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  } catch {
    return null;
  }
}

function payloadToFile(payload: ClipboardImagePayload, fallbackNow: () => Date, index: number): File | null {
  const normalizedMime = payload.mime.split(";")[0]?.trim().toLowerCase() ?? "";
  const safe = SAFE_RASTER_MIME_EXT[normalizedMime];
  if (!safe) return null;
  const bytes = base64ToUint8Array(payload.dataBase64);
  if (!bytes) return null;
  const filename = payload.filename?.trim() || timestampName(fallbackNow, safe.ext, index);
  return new File([bytes as BlobPart], filename, { type: safe.mime });
}

/**
 * Extract safe raster `<img src="data:image/...;base64,...">` images from
 * clipboard HTML, rejecting non-image MIME types, SVG, malformed base64, and
 * oversized payloads.
 */
export function extractDataUrlImagesFromHtml(
  html: string,
  options: { now?: () => Date; maxCount?: number } = {},
): File[] {
  if (!html || !/<img\b/i.test(html)) return [];
  const now = options.now ?? (() => new Date());
  const maxCount = options.maxCount ?? MAX_CLIPBOARD_MEDIA_ITEMS;
  const files: File[] = [];

  for (const tagMatch of html.matchAll(/<img\b[^>]*>/gi)) {
    if (files.length >= maxCount) break;
    const srcMatch = tagMatch[0].match(/\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i);
    const rawSrc = srcMatch?.[1] ?? srcMatch?.[2] ?? srcMatch?.[3] ?? "";
    const src = decodeHtmlAttrEntities(rawSrc.trim());
    if (!/^data:/i.test(src)) continue;

    const comma = src.indexOf(",");
    if (comma < 0) continue;
    const meta = src.slice(5, comma);
    const payload = src.slice(comma + 1);
    const parts = meta.split(";").map((part) => part.trim().toLowerCase());
    const mime = parts[0] ?? "";
    const isBase64 = parts.slice(1).includes("base64");
    const safe = SAFE_RASTER_MIME_EXT[mime];
    if (!safe || !isBase64) continue;

    const bytes = base64ToUint8Array(payload);
    if (!bytes) continue;

    files.push(
      new File([bytes as BlobPart], timestampName(now, safe.ext, files.length), {
        type: safe.mime,
      }),
    );
  }

  return files;
}

export function hasNativeImageClipboardType(types: readonly string[]): boolean {
  return types.some((type) => {
    const normalized = type.trim().toLowerCase();
    return normalized.startsWith("image/") || NATIVE_IMAGE_CLIPBOARD_TYPES.has(normalized);
  });
}

function resolveDesktopClipboardMediaReader(
  options?: ResolvePasteMediaOptions,
): (() => Promise<ClipboardMediaResult | null | undefined>) | undefined {
  if (options?.readClipboardMedia) return options.readClipboardMedia;
  if (typeof window !== "undefined" && typeof window.hermesDesktop?.readClipboardMedia === "function") {
    return () => window.hermesDesktop!.readClipboardMedia!();
  }
  return undefined;
}

function hasTauriRuntime(): boolean {
  return typeof window !== "undefined" && Boolean(window.__TAURI_INTERNALS__);
}

const FILE_SELECTION_TYPES = new Set(["files", "public.file-url", "nsfilenamespboardtype", "text/uri-list"]);

function localFileReader(snapshot: ClipboardPasteSnapshot) {
  if (typeof window === "undefined" || runtime.platform !== "tauri" || runtime.isRemote()) return;
  // Empty events occur in WebKit. A string alone, even a filename or a file:
  // URL, is never evidence of a file selection. Browser links also use uri-list.
  const selection = snapshot.types.some((type) => FILE_SELECTION_TYPES.has(type.toLowerCase()));
  if (!selection && (snapshot.text || snapshot.html || snapshot.types.length)) return;
  if (/^https?:\/\//i.test(snapshot.text.trim())) return;
  return window.hermesDesktop?.readClipboardFiles;
}

function distinctPaths(paths: string[]): string[] {
  const seen = new Set<string>();
  return paths.filter((path) => {
    const key = /^[a-z]:[\\/]/i.test(path) ? path.replace(/\\/g, "/").toLowerCase() : path;
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, MAX_CLIPBOARD_MEDIA_ITEMS);
}

async function resolveSelectedFiles(
  snapshot: ClipboardPasteSnapshot,
  options: ResolvePasteMediaOptions,
): Promise<ResolvedPasteMedia | null> {
  const read = localFileReader(snapshot);
  if (!read) return null;
  const selected = await read().catch(() => []);
  if (runtime.isRemote()) return { kind: "none" };
  if (!selected.length) return null;
  // A real selection is authoritative. Never also attach its icon or the
  // overlapping image paths from the older media reader.
  const paths = distinctPaths(selected.map((file) => file.path));
  const convert = /\.(?:heic|heif|tiff?)$/i;
  const mediaReader = resolveDesktopClipboardMediaReader(options);
  if (!mediaReader || !paths.some((path) => convert.test(path))) return { kind: "paths", paths };

  // Keep the existing PNG conversion for non-web image formats in a mixed
  // selection. Match only converted items from this selection, once each.
  const media = await mediaReader().catch(() => null);
  if (runtime.isRemote()) return { kind: "none" };
  const images = media?.kind === "bundle" ? [...media.images] : media?.kind === "image" ? [media] : [];
  const files: File[] = [];
  const remaining = paths.filter((path) => {
    if (!convert.test(path)) return true;
    const filename = path.split(/[\\/]/).pop()!.replace(convert, ".png");
    const index = images.findIndex((item) => item.filename === filename);
    if (index < 0) return true;
    const file = payloadToFile(images.splice(index, 1)[0], options.now ?? (() => new Date()), files.length);
    if (!file) return true;
    files.push(file);
    return false;
  });
  if (!files.length) return { kind: "paths", paths };
  return remaining.length ? { kind: "bundle", paths: remaining, files } : { kind: "files", files };
}

/**
 * Decides whether a paste event with no direct `clipboardData.files` and no
 * inline HTML data-URL image should be intercepted for an async native
 * clipboard probe. Normal text/code pastes return `false` for zero latency.
 */
export function shouldProbeNativeClipboard(
  snapshot: ClipboardPasteSnapshot,
  options: ResolvePasteMediaOptions = {},
): boolean {
  if (options.nativeFallback === false) return false;
  if (!snapshot.text.trim() || localFileReader(snapshot)) return true;

  const hasDesktopBridge = Boolean(resolveDesktopClipboardMediaReader(options));
  if (hasDesktopBridge) {
    return (
      isLikelyImagePasteText(snapshot.text) ||
      hasNativeImageClipboardType(snapshot.types) ||
      htmlHasStandaloneImage(snapshot.html, snapshot.text)
    );
  }

  // Outside the desktop shell (plain browser), avoid prompting for clipboard
  // read permissions on ordinary filename text unless explicit image/* types
  // or a custom test reader is configured.
  if (options.readNativeImage || options.readWebClipboard) {
    return (
      isLikelyImagePasteText(snapshot.text) ||
      hasNativeImageClipboardType(snapshot.types) ||
      htmlHasStandaloneImage(snapshot.html, snapshot.text)
    );
  }

  return snapshot.types.some((type) => type.trim().toLowerCase().startsWith("image/"));
}

async function defaultReadNativeImage(): Promise<NativeClipboardImage> {
  const { readImage } = await import("@tauri-apps/plugin-clipboard-manager");
  return readImage();
}

function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) {
        resolve(blob);
      } else {
        reject(new Error("剪贴板图片转换失败"));
      }
    }, "image/png");
  });
}

export async function encodeRgbaToPngFile(
  rgba: Uint8Array,
  width: number,
  height: number,
  filename: string,
): Promise<File> {
  if (typeof document === "undefined") {
    throw new Error("当前环境不支持读取剪贴板图片");
  }
  if (width <= 0 || height <= 0 || rgba.length < width * height * 4) {
    throw new Error("剪贴板图片数据无效");
  }

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("当前环境不支持读取剪贴板图片");
  context.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);
  const blob = await canvasToBlob(canvas);
  return new File([blob], filename, { type: "image/png" });
}

export async function readClipboardImageAsFile(
  clipboardData?: DataTransfer | null,
  options: ReadClipboardImageOptions = {},
): Promise<File | null> {
  const fromPasteEvent = imageFileFromClipboardData(clipboardData);
  if (fromPasteEvent) return fromPasteEvent;

  if (options.nativeFallback === false) return null;

  const readNativeImage = options.readNativeImage ?? defaultReadNativeImage;
  const encode = options.encodeRgbaToPngFile ?? encodeRgbaToPngFile;
  let image: NativeClipboardImage | null = null;
  try {
    image = await readNativeImage();
    const [{ width, height }, rgba] = await Promise.all([image.size(), image.rgba()]);
    return encode(rgba, width, height, timestampName(options.now ?? (() => new Date())));
  } catch {
    return null;
  } finally {
    try {
      await image?.close?.();
    } catch {
      // Closing a Tauri resource is best-effort only.
    }
  }
}

async function readImageFilesFromWebClipboard(options: ResolvePasteMediaOptions): Promise<File[]> {
  const reader =
    options.readWebClipboard ??
    (typeof navigator !== "undefined" && typeof navigator.clipboard?.read === "function"
      ? () => navigator.clipboard.read()
      : undefined);
  if (!reader) return [];

  const now = options.now ?? (() => new Date());
  try {
    const items = await reader();
    const files: File[] = [];
    for (const item of items) {
      if (files.length >= MAX_CLIPBOARD_MEDIA_ITEMS) break;
      const mime = WEB_CLIPBOARD_IMAGE_MIMES.find((candidate) => item.types.includes(candidate));
      if (!mime) continue;
      const blob = await item.getType(mime);
      if (!blob || blob.size === 0 || blob.size > MAX_CLIPBOARD_IMAGE_BYTES) continue;
      const safe = SAFE_RASTER_MIME_EXT[mime];
      if (!safe) continue;
      files.push(new File([blob], timestampName(now, safe.ext, files.length), { type: safe.mime }));
    }
    return files;
  } catch {
    return [];
  }
}

/**
 * Multi-path clipboard paste resolver supporting:
 * 1. Direct `DataTransfer.files` / `items` (with WebView2 deduplication)
 * 2. HTML `<img src="data:image/...">` inline raster images
 * 3. Desktop native `readClipboardMedia()` (Finder/Explorer/WeChat/QQ/Snipaste/CleanShot
 *    file references, raw PNG/JPEG/WebP/GIF, TIFF/HEIC -> PNG, HTML `file:///` refs)
 * 4. Fallback to `tauri-plugin-clipboard-manager` / `navigator.clipboard.read()`
 */
export async function resolvePasteClipboardMedia(
  clipboardData?: DataTransfer | ClipboardPasteSnapshot | null,
  options: ResolvePasteMediaOptions = {},
): Promise<ResolvedPasteMedia> {
  const snapshot = isSnapshot(clipboardData)
    ? clipboardData
    : snapshotClipboardData(clipboardData);
  const now = options.now ?? (() => new Date());

  if (snapshot.files.length > 0) {
    return { kind: "files", files: snapshot.files };
  }

  if (htmlHasStandaloneImage(snapshot.html, snapshot.text)) {
    const dataUrlFiles = extractDataUrlImagesFromHtml(snapshot.html, { now });
    if (dataUrlFiles.length > 0) {
      return { kind: "files", files: dataUrlFiles };
    }
  }

  if (!shouldProbeNativeClipboard(snapshot, options)) {
    return { kind: "none" };
  }

  const selection = await resolveSelectedFiles(snapshot, options);
  if (selection) return selection;

  const desktopReader = resolveDesktopClipboardMediaReader(options);
  if (desktopReader) {
    try {
      const native = await desktopReader();
      if (native) {
        // Older shells also report paths from the image command. Never
        // reintroduce a local path through that fallback in remote mode.
        if (runtime.platform === "tauri" && runtime.isRemote()
            && (native.kind === "files" || native.kind === "bundle")) return { kind: "none" };
        if (native.kind === "files" && native.paths.length > 0) {
          return { kind: "paths", paths: distinctPaths(native.paths) };
        }
        if (native.kind === "image") {
          const file = payloadToFile(native, now, 0);
          if (file) return { kind: "files", files: [file] };
        }
        if (native.kind === "bundle") {
          const files = native.images
            .map((item, index) => payloadToFile(item, now, index))
            .filter((file): file is File => file !== null);
          if (native.paths.length > 0 && files.length > 0) {
            return { kind: "bundle", paths: distinctPaths(native.paths), files };
          }
          if (native.paths.length > 0) {
            return { kind: "paths", paths: distinctPaths(native.paths) };
          }
          if (files.length > 0) {
            return { kind: "files", files };
          }
        }
        if (native.kind === "none" && !options.readNativeImage) {
          // Rust `read_clipboard_media` already performed the plugin RGBA fallback
          // and explicitly guarded against Finder/Explorer non-image file icons.
          return { kind: "none" };
        }
      }
    } catch {
      // Fall through to legacy plugin / Web Clipboard fallback if IPC fails.
    }
  }

  if (options.readNativeImage || hasTauriRuntime()) {
    const legacyImage = await readClipboardImageAsFile(null, options);
    if (legacyImage) {
      return { kind: "files", files: [legacyImage] };
    }
  }

  const webFiles = await readImageFilesFromWebClipboard(options);
  if (webFiles.length > 0) {
    return { kind: "files", files: webFiles };
  }

  return { kind: "none" };
}

export function insertTextAtSelection(
  current: string,
  start: number,
  end: number,
  inserted: string,
): { text: string; cursor: number } {
  const safeStart = Math.max(0, Math.min(start, current.length));
  const safeEnd = Math.max(safeStart, Math.min(end, current.length));
  return {
    text: `${current.slice(0, safeStart)}${inserted}${current.slice(safeEnd)}`,
    cursor: safeStart + inserted.length,
  };
}

/**
 * Unified paste handler shared by `GooseComposer` and `GroupComposer`.
 * Synchronously passes through normal text/code pastes without interception;
 * intercepts direct files, HTML data-URL images, and candidate native-image
 * pastes (restoring original text at the caret if native probing finds none).
 */
export function handleComposerPaste(
  event: {
    clipboardData: DataTransfer | null;
    preventDefault: () => void;
  },
  handlers: ComposerPasteHandlers,
  options: ResolvePasteMediaOptions = {},
): HandleComposerPasteResult {
  const snapshot = snapshotClipboardData(event.clipboardData);
  const now = options.now ?? (() => new Date());

  if (snapshot.files.length > 0) {
    event.preventDefault();
    handlers.onFiles(snapshot.files);
    return { handled: true };
  }

  if (htmlHasStandaloneImage(snapshot.html, snapshot.text)) {
    const dataUrlFiles = extractDataUrlImagesFromHtml(snapshot.html, { now });
    if (dataUrlFiles.length > 0) {
      event.preventDefault();
      handlers.onFiles(dataUrlFiles);
      return { handled: true };
    }
  }

  if (!shouldProbeNativeClipboard(snapshot, options)) {
    return { handled: false };
  }

  event.preventDefault();
  const pending = resolvePasteClipboardMedia(snapshot, options).then(async (resolved) => {
    if (resolved.kind === "files") {
      handlers.onFiles(resolved.files);
      return;
    }
    if (resolved.kind === "paths") {
      await handlers.onPaths(resolved.paths);
      return;
    }
    if (resolved.kind === "bundle") {
      if (resolved.paths.length > 0) await handlers.onPaths(resolved.paths);
      if (resolved.files.length > 0) handlers.onFiles(resolved.files);
      return;
    }
    if (snapshot.text) {
      handlers.onFallbackText?.(snapshot.text);
    }
  });

  return { handled: true, pending };
}
