/**
 * Unified desktop-native + browser-fallback file export helpers and lightweight
 * global export feedback notifications (rendered by `<FileExportToast />` in AppShell).
 *
 * In Tauri desktop (WKWebView / WebView2), `<a download href="blob:...">` silently
 * drops files into the OS default Downloads directory with no UI feedback.
 * Prefer `window.hermesDesktop.saveArtifactExport` (Rust native save dialog in
 * `src/commands/artifacts.rs`) and fall back to Blob URL download only when
 * running in a standard web browser without a desktop bridge.
 */

export type FileExportNotice =
  | {
      id: number;
      kind: "saved";
      mode: "desktop" | "browser";
      fileName: string;
      savedPath?: string;
    }
  | {
      id: number;
      kind: "error";
      message: string;
    };

type NoticeListener = (notice: FileExportNotice | null) => void;

let nextNoticeId = 1;
let currentNotice: FileExportNotice | null = null;
const noticeListeners = new Set<NoticeListener>();

function publishNotice(next: FileExportNotice | null): void {
  currentNotice = next;
  for (const listener of noticeListeners) {
    listener(currentNotice);
  }
}

export function getActiveFileExportNotice(): FileExportNotice | null {
  return currentNotice;
}

export function subscribeFileExportNotice(listener: NoticeListener): () => void {
  noticeListeners.add(listener);
  return () => {
    noticeListeners.delete(listener);
  };
}

export function dismissFileExportNotice(id?: number): void {
  if (!currentNotice) return;
  if (id !== undefined && currentNotice.id !== id) return;
  publishNotice(null);
}

export function emitFileExportSaved(input: {
  mode: "desktop" | "browser";
  fileName: string;
  savedPath?: string;
}): FileExportNotice {
  const notice: FileExportNotice = {
    id: nextNoticeId++,
    kind: "saved",
    mode: input.mode,
    fileName: input.fileName,
    ...(input.savedPath ? { savedPath: input.savedPath } : {}),
  };
  publishNotice(notice);
  return notice;
}

export function emitFileExportError(message: string): FileExportNotice {
  const notice: FileExportNotice = {
    id: nextNoticeId++,
    kind: "error",
    message: message.trim() || "导出文件失败",
  };
  publishNotice(notice);
  return notice;
}

export function encodeUtf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += 0x8000) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)));
  }
  return btoa(chunks.join(""));
}

export function decodeBase64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64.trim());
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * Save base64-encoded binary content via Tauri's native Save dialog when available,
 * otherwise trigger a browser Blob download. Emits a global export toast notice on
 * success (silent on user cancel).
 *
 * Resolves to the saved path / filename, or `null` if the user canceled or the
 * environment has no download surface.
 */
export async function saveExportFile(
  defaultFilename: string,
  contentBase64: string,
  mimeType = "application/octet-stream",
): Promise<string | null> {
  const fn = typeof window !== "undefined" ? window.hermesDesktop?.saveArtifactExport : undefined;
  if (typeof fn === "function") {
    const savedPath = await fn(defaultFilename, contentBase64);
    if (savedPath) {
      emitFileExportSaved({
        mode: "desktop",
        fileName: defaultFilename,
        savedPath,
      });
    }
    return savedPath;
  }
  if (typeof document === "undefined" || typeof URL === "undefined") return null;
  const bytes = decodeBase64ToBytes(contentBase64);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy], { type: mimeType });
  const objectUrl = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement("a");
    anchor.href = objectUrl;
    anchor.download = defaultFilename;
    anchor.rel = "noopener";
    document.body?.appendChild?.(anchor);
    anchor.click();
    anchor.remove?.();
    emitFileExportSaved({
      mode: "browser",
      fileName: defaultFilename,
    });
    return defaultFilename;
  } finally {
    // Defer revocation so Safari / WKWebView can finish initiating the download.
    globalThis.setTimeout(() => URL.revokeObjectURL(objectUrl), 1_000);
  }
}

export async function saveTextExport(
  defaultFilename: string,
  text: string,
  mimeType = "text/plain;charset=utf-8",
): Promise<string | null> {
  return saveExportFile(defaultFilename, encodeUtf8ToBase64(text), mimeType);
}
