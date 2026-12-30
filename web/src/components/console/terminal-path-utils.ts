import type { HostOS } from "@/lib/runtime";

/**
 * Quote a filesystem path safely for POSIX or Windows shells so dragging files
 * or folders with spaces, quotes, or CJK characters inserts a clean argument.
 */
export function escapeShellPath(rawPath: string, hostOS: HostOS): string {
  const trimmed = rawPath.trim();
  if (!trimmed) return "";

  if (hostOS === "windows") {
    if (!/[\s"&|<>^()]/.test(trimmed)) return trimmed;
    return `"${trimmed.replace(/"/g, '\\"')}"`;
  }

  if (/^[A-Za-z0-9_./~:@%+-]+$/.test(trimmed)) {
    return trimmed;
  }
  return `'${trimmed.replace(/'/g, "'\\''")}'`;
}

export function formatDroppedPathsForTerminal(
  paths: readonly string[],
  hostOS: HostOS,
): string {
  const escaped = paths
    .map((item) => escapeShellPath(item, hostOS))
    .filter(Boolean);
  if (escaped.length === 0) return "";
  return `${escaped.join(" ")} `;
}

function decodeFileUri(uri: string): string | null {
  const trimmed = uri.trim();
  if (!trimmed.toLowerCase().startsWith("file://")) return null;
  try {
    const parsed = new URL(trimmed);
    let pathname = decodeURIComponent(parsed.pathname);
    // Windows file:///C:/Users/... -> C:/Users/...
    if (/^\/[A-Za-z]:\//.test(pathname)) {
      pathname = pathname.slice(1);
    }
    return pathname || null;
  } catch {
    return null;
  }
}

/**
 * Extract absolute or display file paths from a DOM `DragEvent.dataTransfer`.
 */
export function extractDroppedPathsFromDataTransfer(dt: DataTransfer | null): string[] {
  if (!dt) return [];
  const results: string[] = [];

  const files = Array.from(dt.files ?? []);
  for (const file of files) {
    const maybeNativePath = (file as File & { path?: string }).path;
    if (typeof maybeNativePath === "string" && maybeNativePath.trim()) {
      results.push(maybeNativePath.trim());
    }
  }
  if (results.length > 0) return results;

  const uriList = dt.getData("text/uri-list");
  if (uriList) {
    for (const line of uriList.split(/\r?\n/)) {
      if (!line || line.startsWith("#")) continue;
      const decoded = decodeFileUri(line);
      if (decoded) results.push(decoded);
    }
  }
  if (results.length > 0) return results;

  for (const file of files) {
    if (file.name.trim()) results.push(file.name.trim());
  }
  return results;
}

/**
 * Build a graceful display label for the bundled `hermes` CLI binary even when
 * talking to an older backend that hasn't added `hermesBin` yet.
 */
export function formatKernelBinDisplay(
  hermesBin: string | null | undefined,
  runtimeVersion: string | null | undefined,
  hermesReady?: boolean | null,
): string {
  if (hermesReady === false) {
    return "未检测到内置 hermes 可执行文件";
  }
  const cleanBin = hermesBin?.trim();
  const cleanVersion = runtimeVersion?.trim();
  if (cleanBin && cleanVersion) {
    return `${cleanBin} (${cleanVersion})`;
  }
  if (cleanBin) return cleanBin;
  if (cleanVersion) {
    return `runtime/venv/bin/hermes (${cleanVersion})`;
  }
  return "内置 hermes 已自动注入 PATH";
}
