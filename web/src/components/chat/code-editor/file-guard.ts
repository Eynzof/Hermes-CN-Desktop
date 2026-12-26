import { isMarkdownPath } from "@/lib/preview-rail";
import type { FilePreview } from "@/lib/runtime";

/** Files larger than 2 MB enter read-only large-file protection to prevent WebView jank. */
export const LARGE_FILE_READONLY_BYTES = 2 * 1024 * 1024;

/** Maximum characters rendered in large-file protection mode if a bridge returns more. */
export const LARGE_FILE_DISPLAY_MAX_CHARS = 512 * 1024;

export type FilePreviewClassification =
  | { kind: "image"; dataUrl: string; byteSize: number }
  | { kind: "binary"; byteSize: number }
  | { kind: "non-utf8"; byteSize: number; lossyText: string; truncated: boolean }
  | {
      kind: "large-readonly";
      byteSize: number;
      text: string;
      truncated: boolean;
      textSliced: boolean;
    }
  | { kind: "truncated-readonly"; byteSize: number; text: string }
  | { kind: "empty"; byteSize: number; editable: boolean }
  | {
      kind: "text";
      byteSize: number;
      text: string;
      editable: boolean;
      isMarkdown: boolean;
    };

/** Defensive check for NUL bytes in text returned by an external or mock bridge. */
export function containsBinaryControlBytes(text: string): boolean {
  const sampleLen = Math.min(text.length, 4096);
  for (let i = 0; i < sampleLen; i += 1) {
    if (text.charCodeAt(i) === 0) return true;
  }
  return false;
}

/** Slice a string without breaking a UTF-16 surrogate pair at the cut boundary. */
function safeSliceChars(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  let end = maxChars;
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) {
    end -= 1;
  }
  return text.slice(0, end);
}

/**
 * Classify a `FilePreview` payload into an explicit rendering & safety mode.
 * Ensures binary, non-UTF-8, truncated, and oversized (> 2 MB) files can never
 * be accidentally edited or freeze the WebView.
 */
export function classifyFilePreview(
  preview: FilePreview | null,
  filePath: string,
): FilePreviewClassification | null {
  if (!preview) return null;

  if (preview.dataUrl) {
    return {
      kind: "image",
      dataUrl: preview.dataUrl,
      byteSize: preview.byteSize,
    };
  }

  if (preview.binary) {
    return {
      kind: "binary",
      byteSize: preview.byteSize,
    };
  }

  const text = preview.text ?? "";

  if (containsBinaryControlBytes(text)) {
    return {
      kind: "binary",
      byteSize: preview.byteSize,
    };
  }

  if (preview.lossyUtf8) {
    const textSliced = text.length > LARGE_FILE_DISPLAY_MAX_CHARS;
    return {
      kind: "non-utf8",
      byteSize: preview.byteSize,
      lossyText: textSliced ? safeSliceChars(text, LARGE_FILE_DISPLAY_MAX_CHARS) : text,
      truncated: Boolean(preview.truncated || textSliced),
    };
  }

  const oversized =
    preview.byteSize > LARGE_FILE_READONLY_BYTES ||
    text.length > LARGE_FILE_READONLY_BYTES;

  if (oversized) {
    const textSliced = text.length > LARGE_FILE_DISPLAY_MAX_CHARS;
    return {
      kind: "large-readonly",
      byteSize: preview.byteSize,
      text: textSliced ? safeSliceChars(text, LARGE_FILE_DISPLAY_MAX_CHARS) : text,
      truncated: Boolean(preview.truncated || textSliced),
      textSliced,
    };
  }

  if (preview.truncated) {
    return {
      kind: "truncated-readonly",
      byteSize: preview.byteSize,
      text,
    };
  }

  if (text.length === 0) {
    return {
      kind: "empty",
      byteSize: preview.byteSize,
      editable: preview.text !== undefined,
    };
  }

  return {
    kind: "text",
    byteSize: preview.byteSize,
    text,
    editable: true,
    isMarkdown: isMarkdownPath(filePath),
  };
}

export function canEditClassification(
  classification: FilePreviewClassification | null,
  hasWriteBridge: boolean,
): boolean {
  if (!hasWriteBridge || !classification) return false;
  if (classification.kind === "text" || classification.kind === "empty") {
    return classification.editable;
  }
  return false;
}
