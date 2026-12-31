export type PreviewContentCategory =
  | "image"
  | "video"
  | "audio"
  | "mermaid"
  | "pdf"
  | "markdown"
  | "code"
  | "html"
  | "slides"
  | "table"
  | "text"
  | "binary";

export type PreviewSource =
  | {
      kind: "media";
      src: string;
      localPath?: string;
      gatewayOnly?: boolean;
      alt?: string;
      mimeType?: string;
      blob?: Blob | null;
    }
  | {
      kind: "composer";
      attachmentId: string;
      src?: string;
      path?: string;
      file?: File;
      mimeType?: string;
      size?: number;
      revocableObjectUrl?: boolean;
    }
  | {
      kind: "artifact";
      slug?: string;
      version?: number;
      path?: string;
      src: string;
      mimeType?: string;
      artifactKind?: string;
      filePath?: string;
    }
  | {
      kind: "local-workspace";
      path: string;
      sessionId?: string;
      grant?: string;
      mimeType?: string;
      src?: string;
    }
  | {
      kind: "inline-text";
      text: string;
      language?: string;
      mimeType?: string;
    }
  | {
      kind: "tool-output";
      toolId?: string;
      toolName?: string;
      content: string;
      mimeType?: string;
    }
  | {
      kind: "group-attachment";
      roomId?: string;
      attachmentId?: string;
      path?: string;
      src?: string;
      mimeType?: string;
      size?: number;
    };

export interface PreviewItem {
  /** Stable identifier used for gallery sync and snapshot handoff. */
  id: string;
  title: string;
  subtitle?: string;
  /** Verified owner profile context; never inferred from untrusted URL query params. */
  ownerProfile: string;
  category: PreviewContentCategory;
  source: PreviewSource;
  fileName?: string;
  mimeType?: string;
  /** Optional custom save-as handler (e.g. artifact export flow). */
  onSaveAs?: () => void | Promise<void>;
  /** Optional verified local filesystem path eligible for OS file-manager reveal. */
  onRevealPath?: string;
}

export interface PreviewGalleryContext {
  items: readonly PreviewItem[];
  activeIndex: number;
  originKey?: string;
}

const IMAGE_EXT_RE = /\.(?:png|jpe?g|gif|webp|bmp|ico|avif|heic|heif|svg)$/i;
const VIDEO_EXT_RE = /\.(?:mp4|webm|mov|m4v|ogv|mkv)$/i;
const AUDIO_EXT_RE = /\.(?:mp3|wav|ogg|m4a|flac|aac|opus)$/i;
const MARKDOWN_EXT_RE = /\.(?:md|mdx|markdown)$/i;
const HTML_EXT_RE = /\.html?$/i;
const TABLE_EXT_RE = /\.(?:csv|tsv|xlsx?|ods)$/i;
const CODE_EXT_RE =
  /\.(?:[cm]?[jt]sx?|py|rs|go|java|kt|swift|rb|php|sh|zsh|bash|sql|css|scss|less|json|ya?ml|toml|xml|ini|conf|c|cc|cpp|h|hpp)$/i;

export function inferPreviewCategoryFromName(
  nameOrPath?: string | null,
  mimeType?: string | null,
): PreviewContentCategory {
  const mime = mimeType?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  if (mime === "application/pdf") return "pdf";
  if (mime === "text/markdown") return "markdown";
  if (mime === "text/html") return "html";
  if (mime === "text/csv" || mime === "text/tab-separated-values") return "table";

  const candidate = nameOrPath?.trim() ?? "";
  if (IMAGE_EXT_RE.test(candidate)) return "image";
  if (VIDEO_EXT_RE.test(candidate)) return "video";
  if (AUDIO_EXT_RE.test(candidate)) return "audio";
  if (/\.pdf$/i.test(candidate)) return "pdf";
  if (MARKDOWN_EXT_RE.test(candidate)) return "markdown";
  if (HTML_EXT_RE.test(candidate)) return "html";
  if (TABLE_EXT_RE.test(candidate)) return "table";
  if (CODE_EXT_RE.test(candidate)) return "code";
  if (mime.startsWith("text/") || /\.(?:txt|log)$/i.test(candidate)) return "text";
  return "binary";
}

const SAFE_RASTER_IMAGE_DATA_URL_RE = /^data:image\/(?!svg(?:\+xml)?\b)[a-z0-9.+-]+(?:;[^,]*)?,/i;

/** Accepts raster `data:image/*` URLs while excluding SVG data URLs. */
export function isSafeRasterImageDataUrl(value: unknown): value is string {
  return typeof value === "string" && SAFE_RASTER_IMAGE_DATA_URL_RE.test(value.trim());
}

export function clampGalleryIndex(index: number, length: number): number {
  if (length <= 0 || !Number.isFinite(index)) return 0;
  return Math.max(0, Math.min(Math.trunc(index), length - 1));
}

export function resolvePreviewImageSrc(item: PreviewItem): string | undefined {
  switch (item.source.kind) {
    case "media":
    case "artifact":
      return item.source.src || undefined;
    case "composer":
    case "local-workspace":
    case "group-attachment":
      return item.source.src || undefined;
    default:
      return undefined;
  }
}

function extensionFromMime(mime?: string | null): string {
  const normalized = mime?.split(";")[0]?.trim().toLowerCase() ?? "";
  switch (normalized) {
    case "image/png":
      return "png";
    case "image/jpeg":
    case "image/jpg":
      return "jpg";
    case "image/webp":
      return "webp";
    case "image/gif":
      return "gif";
    case "image/bmp":
      return "bmp";
    case "image/avif":
      return "avif";
    case "image/svg+xml":
      return "svg";
    default:
      return "png";
  }
}

export function derivePreviewDownloadFilename(item: PreviewItem, resolvedMime?: string | null): string {
  const rawBase = (item.fileName || item.title || "image")
    .replace(/[\\/:*?"<>|]+/g, "_")
    .replace(/\s+/g, " ")
    .trim();
  const base = rawBase || "image";
  if (/\.[a-z0-9]{2,5}$/i.test(base)) return base;
  const ext = extensionFromMime(resolvedMime ?? item.mimeType);
  return `${base}.${ext}`;
}
