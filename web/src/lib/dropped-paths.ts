export const WEB_DIRECTORY_DROP_ERROR = "网页端暂不支持直接拖入文件夹，请改选其中的具体文件。";

interface WebkitEntryLike {
  isDirectory?: boolean;
}

type DataTransferItemWithEntry = {
  webkitGetAsEntry?: () => WebkitEntryLike | null;
};

/**
 * Inspect HTML5 drop payload in Web mode so directories (which browsers expose
 * as 0-byte pseudo-files in `dataTransfer.files`) are detected via
 * `webkitGetAsEntry()?.isDirectory` and surfaced with a clear Chinese hint.
 */
export function splitBrowserDroppedFiles(dataTransfer: DataTransfer): {
  files: File[];
  hasDirectory: boolean;
} {
  const items = dataTransfer.items ? Array.from(dataTransfer.items) : [];
  if (items.length > 0) {
    const files: File[] = [];
    let hasDirectory = false;
    for (const item of items) {
      if (item.kind !== "file") continue;
      const entry = (item as DataTransferItemWithEntry).webkitGetAsEntry?.();
      if (entry?.isDirectory) {
        hasDirectory = true;
        continue;
      }
      const file = item.getAsFile?.();
      if (file) files.push(file);
    }
    if (hasDirectory || files.length > 0) {
      return { files, hasDirectory };
    }
  }
  return { files: Array.from(dataTransfer.files ?? []), hasDirectory: false };
}

export function validateBrowserDroppedFiles(
  files: File[] | FileList,
  maxBytes: number,
  extraError?: string,
): { accepted: File[]; error: string } {
  const accepted: File[] = [];
  const rejected: string[] = extraError ? [extraError] : [];
  for (const file of Array.from(files)) {
    if (file.size === 0) {
      rejected.push(`${file.name || "未命名文件"} 是空文件`);
      continue;
    }
    if (file.size > maxBytes) {
      rejected.push(`${file.name || "未命名文件"} 超过 50 MB`);
      continue;
    }
    accepted.push(file);
  }
  return { accepted, error: rejected.length ? rejected.slice(0, 2).join("；") : "" };
}

/**
 * Classify dropped filesystem paths via Tauri's native O(N) stat bridge when
 * available. Runs synchronously without creating a Promise when the bridge is
 * absent (browser mode or tests) so callers keep zero microtask latency.
 */
export function resolveDroppedPaths(
  paths: string[],
  onResolved: (dirs: ReadonlySet<string>) => void,
  isCurrent?: () => boolean,
): void {
  const classify = typeof window !== "undefined" ? window.hermesDesktop?.classifyDroppedPaths : undefined;
  if (typeof classify !== "function") {
    onResolved(new Set());
    return;
  }
  void classify(paths).then(
    (classified) => {
      if (isCurrent && !isCurrent()) return;
      onResolved(new Set((classified ?? []).filter((item) => item.isDirectory).map((item) => item.path)));
    },
    () => {
      if (isCurrent && !isCurrent()) return;
      onResolved(new Set());
    },
  );
}
