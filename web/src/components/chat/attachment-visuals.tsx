import type { ReactNode } from "react";
import {
  AiAudioIcon,
  AiVideoIcon,
  ChatDescIcon,
  DocBundleIcon,
  DocCodeIcon,
  DocFileConfigIcon,
  DocFileIcon,
  DocFolderIcon,
  DocHtmlIcon,
  DocImageIcon,
  DocMarkdownIcon,
  DocPdfIcon,
  DocSlidesIcon,
  DocSvgIcon,
} from "@hermes/icons";
import { fileExtension } from "@/lib/preview-rail";
import {
  compactAttachmentParentPath,
  formatAttachmentBytes,
  type UserAttachmentKind,
} from "@/lib/user-attachments";

export type AttachmentIconTone =
  | "neutral"
  | "folder"
  | "pdf"
  | "code"
  | "markdown"
  | "media"
  | "archive"
  | "paste";

const CODE_EXTENSIONS = new Set([
  "ts", "tsx", "js", "jsx", "mjs", "cjs", "py", "rs", "go", "java", "kt",
  "swift", "c", "h", "cc", "cpp", "hpp", "cs", "rb", "php", "sh", "zsh",
  "bash", "fish", "sql", "css", "scss", "less", "vue", "svelte", "lua",
]);

const CONFIG_EXTENSIONS = new Set([
  "json", "jsonc", "yaml", "yml", "toml", "ini", "conf", "env", "xml",
]);

const ARCHIVE_EXTENSIONS = new Set([
  "zip", "tar", "gz", "tgz", "bz2", "xz", "zst", "7z", "rar",
]);

const MARKDOWN_EXTENSIONS = new Set(["md", "mdx", "markdown"]);
const HTML_EXTENSIONS = new Set(["html", "htm"]);
const SLIDES_EXTENSIONS = new Set(["ppt", "pptx", "key"]);
const VIDEO_EXTENSIONS = new Set(["mp4", "m4v", "webm", "mov", "mkv", "avi", "ogv"]);
const AUDIO_EXTENSIONS = new Set(["mp3", "m4a", "wav", "flac", "ogg", "aac", "opus"]);
const IMAGE_EXTENSIONS = new Set([
  "png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "ico", "heic", "heif",
]);

export function resolveAttachmentVisualMeta(
  kind: UserAttachmentKind | "pasted-text",
  name: string,
): { tone: AttachmentIconTone; extBadge: string } {
  if (kind === "directory") return { tone: "folder", extBadge: "文件夹" };
  if (kind === "pasted-text") return { tone: "paste", extBadge: "长文本" };
  if (kind === "image") return { tone: "media", extBadge: "图片" };

  const ext = fileExtension(name);
  if (!ext) return { tone: "neutral", extBadge: "文件" };
  if (ext === "pdf") return { tone: "pdf", extBadge: "PDF" };
  if (ext === "svg") return { tone: "media", extBadge: "SVG" };
  if (IMAGE_EXTENSIONS.has(ext)) return { tone: "media", extBadge: ext.toUpperCase() };
  if (VIDEO_EXTENSIONS.has(ext) || AUDIO_EXTENSIONS.has(ext)) {
    return { tone: "media", extBadge: ext.toUpperCase() };
  }
  if (MARKDOWN_EXTENSIONS.has(ext)) return { tone: "markdown", extBadge: "MD" };
  if (HTML_EXTENSIONS.has(ext)) return { tone: "code", extBadge: "HTML" };
  if (SLIDES_EXTENSIONS.has(ext)) return { tone: "pdf", extBadge: ext.toUpperCase() };
  if (ARCHIVE_EXTENSIONS.has(ext)) return { tone: "archive", extBadge: ext.toUpperCase() };
  if (CONFIG_EXTENSIONS.has(ext)) return { tone: "code", extBadge: ext.toUpperCase() };
  if (CODE_EXTENSIONS.has(ext)) return { tone: "code", extBadge: ext.toUpperCase() };
  return { tone: "neutral", extBadge: ext.length <= 6 ? ext.toUpperCase() : "文件" };
}

export function renderAttachmentSemanticIcon(
  kind: UserAttachmentKind | "pasted-text",
  name: string,
  size = 16,
): ReactNode {
  if (kind === "directory") return <DocFolderIcon size={size} aria-hidden="true" />;
  if (kind === "pasted-text") return <ChatDescIcon size={size} aria-hidden="true" />;
  if (kind === "image") return <DocImageIcon size={size} aria-hidden="true" />;

  const ext = fileExtension(name);
  if (ext === "pdf") return <DocPdfIcon size={size} aria-hidden="true" />;
  if (ext === "svg") return <DocSvgIcon size={size} aria-hidden="true" />;
  if (IMAGE_EXTENSIONS.has(ext)) return <DocImageIcon size={size} aria-hidden="true" />;
  if (VIDEO_EXTENSIONS.has(ext)) return <AiVideoIcon size={size} aria-hidden="true" />;
  if (AUDIO_EXTENSIONS.has(ext)) return <AiAudioIcon size={size} aria-hidden="true" />;
  if (MARKDOWN_EXTENSIONS.has(ext)) return <DocMarkdownIcon size={size} aria-hidden="true" />;
  if (HTML_EXTENSIONS.has(ext)) return <DocHtmlIcon size={size} aria-hidden="true" />;
  if (SLIDES_EXTENSIONS.has(ext)) return <DocSlidesIcon size={size} aria-hidden="true" />;
  if (ARCHIVE_EXTENSIONS.has(ext)) return <DocBundleIcon size={size} aria-hidden="true" />;
  if (CONFIG_EXTENSIONS.has(ext)) return <DocFileConfigIcon size={size} aria-hidden="true" />;
  if (CODE_EXTENSIONS.has(ext)) return <DocCodeIcon size={size} aria-hidden="true" />;
  return <DocFileIcon size={size} aria-hidden="true" />;
}

/** Build a crisp single-line muted subtitle for a sent attachment card. */
export function formatSentAttachmentSubtitle(input: {
  kind: UserAttachmentKind;
  name: string;
  path?: string;
  sizeText?: string;
  size?: number;
}): string {
  const { extBadge } = resolveAttachmentVisualMeta(input.kind, input.name);
  if (input.kind === "directory") {
    const parent = compactAttachmentParentPath(input.path);
    return parent ? `文件夹 · ${parent}` : "文件夹";
  }
  const sizeLabel = input.sizeText || formatAttachmentBytes(input.size);
  if (sizeLabel) {
    return extBadge && extBadge !== "文件" ? `${extBadge} · ${sizeLabel}` : sizeLabel;
  }
  const parent = compactAttachmentParentPath(input.path);
  if (parent) {
    return extBadge && extBadge !== "文件" ? `${extBadge} · ${parent}` : parent;
  }
  return extBadge || "文件";
}
