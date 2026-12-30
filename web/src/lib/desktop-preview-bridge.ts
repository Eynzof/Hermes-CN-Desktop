// Unified preview bridge for Tauri (H279a) and future Electron adapters.
//
// Strictly isolated from `web/src/lib/tauri-bridge.ts` so parallel frontend and
// Rust workstreams never collide. Every native call degrades gracefully to
// `null` (or a pure-Web fallback parser) when running in browser dev mode or
// before the corresponding Rust command is registered.

import { decodeBase64ToBytes, saveArtifactExportFile } from "@/hooks/use-artifacts";

export interface WorkspacePreviewRoot {
  baseUrl: string;
  nonce: string;
}

export interface ReadTabularPreviewInput {
  rootPath: string;
  relPath: string;
  maxRows?: number;
}

export interface TabularPreviewResult {
  encoding: string;
  delimiter: string;
  headers: string[];
  rows: string[][];
  totalRows: number;
  truncated: boolean;
  columnCount: number;
}

export interface CapturePreviewSnapshotInput {
  x: number;
  y: number;
  width: number;
  height: number;
  devicePixelRatio?: number;
}

export interface PreviewSnapshotResult {
  pngBase64: string;
  width: number;
  height: number;
}

/**
 * Shared adapter contract for both Tauri IPC (H279a) and future Electron
 * preload bridges (`webContents.capturePage`, local loopback preview server,
 * and native encoding-aware tabular reader).
 */
export interface DesktopPreviewBridgeAdapter {
  registerWorkspacePreviewRoot(rootPath: string): Promise<WorkspacePreviewRoot | null>;
  readTabularPreview(
    input: ReadTabularPreviewInput,
    fallback?: { text?: string; delimiter?: string },
  ): Promise<TabularPreviewResult | null>;
  capturePreviewSnapshot(input: CapturePreviewSnapshotInput): Promise<PreviewSnapshotResult | null>;
  readWorkspaceFileBytes(
    filePath: string,
    fallbackDataUrl?: string | null,
  ): Promise<ArrayBuffer | null>;
}

interface ElectronPreviewPreloadExtension {
  registerWorkspacePreviewRoot?(input: { rootPath: string }): Promise<WorkspacePreviewRoot | null>;
  readTabularPreview?(input: ReadTabularPreviewInput): Promise<TabularPreviewResult | null>;
  capturePreviewSnapshot?(input: CapturePreviewSnapshotInput): Promise<PreviewSnapshotResult | null>;
}

type InvokeFn = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

const DEFAULT_TABULAR_MAX_ROWS = 5000;
const rootCache = new Map<string, WorkspacePreviewRoot>();
let cachedInvoke: InvokeFn | null = null;
let testInvokeOverride: InvokeFn | null = null;

export function __setPreviewInvokeForTests(fn: InvokeFn | null): void {
  testInvokeOverride = fn;
}

export function __resetDesktopPreviewBridgeForTests(): void {
  testInvokeOverride = null;
  cachedInvoke = null;
  rootCache.clear();
}

function isTauriEnvironment(): boolean {
  return (
    typeof window !== "undefined" &&
    "__TAURI_INTERNALS__" in window &&
    Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__)
  );
}

function getElectronPreviewExtension(): ElectronPreviewPreloadExtension | null {
  if (typeof window === "undefined") return null;
  const desktop = window.hermesDesktop as (typeof window.hermesDesktop & ElectronPreviewPreloadExtension) | undefined;
  return desktop ?? null;
}

async function resolveInvoke(): Promise<InvokeFn | null> {
  if (testInvokeOverride) return testInvokeOverride;
  if (!isTauriEnvironment()) return null;
  if (!cachedInvoke) {
    try {
      const mod = await import("@tauri-apps/api/core");
      cachedInvoke = mod.invoke as InvokeFn;
    } catch {
      return null;
    }
  }
  return cachedInvoke;
}

async function safeInvoke<T>(cmd: string, args: Record<string, unknown>): Promise<T | null> {
  const invoke = await resolveInvoke();
  if (!invoke) return null;
  try {
    return (await invoke(cmd, args)) as T;
  } catch {
    return null;
  }
}

// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const ENCODED_TRAVERSAL_RE = /%(?:2e|2f|5c|00)/i;

function isUnsafePathSegment(seg: string): boolean {
  if (!seg || seg === "." || seg === "..") return true;
  if (CONTROL_CHAR_RE.test(seg) || ENCODED_TRAVERSAL_RE.test(seg)) return true;
  if (seg.includes("/") || seg.includes("\\")) return true;
  try {
    const decoded = decodeURIComponent(seg);
    if (
      !decoded ||
      decoded === "." ||
      decoded === ".." ||
      decoded.includes("/") ||
      decoded.includes("\\") ||
      CONTROL_CHAR_RE.test(decoded)
    ) {
      return true;
    }
  } catch {
    // Lone literal '%' (not matching %(2e|2f|5c|00)) is safely encoded downstream.
  }
  return false;
}

function normalizePathForCompare(rawPath: string): { normalized: string; isWindows: boolean } {
  const trimmed = rawPath.trim();
  const isWindows = /^[A-Za-z]:[\\/]/.test(trimmed);
  const slashed = trimmed.replace(/\\/g, "/").replace(/\/+$/, "");
  if (isWindows) {
    return { normalized: `${slashed[0]!.toLowerCase()}${slashed.slice(1)}`, isWindows: true };
  }
  return { normalized: slashed || "/", isWindows: false };
}

/**
 * Compute a POSIX-normalized relative path inside `rootPath`, or `null` if
 * `filePath` escapes `rootPath`, contains control characters, or carries
 * encoded traversal segments. Supports both POSIX and Windows paths.
 */
export function toWorkspaceRelativePath(rootPath: string, filePath: string): string | null {
  if (CONTROL_CHAR_RE.test(rootPath) || CONTROL_CHAR_RE.test(filePath)) return null;
  const root = normalizePathForCompare(rootPath);
  const target = normalizePathForCompare(filePath);
  if (!root.normalized || !target.normalized) return null;

  const rootCmp = root.isWindows ? root.normalized.toLowerCase() : root.normalized;
  const targetCmp = target.isWindows ? target.normalized.toLowerCase() : target.normalized;

  let rel: string;
  if (rootCmp === "/") {
    if (!target.normalized.startsWith("/")) return null;
    rel = target.normalized.slice(1);
  } else {
    if (targetCmp === rootCmp) return null;
    if (!targetCmp.startsWith(`${rootCmp}/`)) return null;
    rel = target.normalized.slice(root.normalized.length + 1);
  }

  if (!rel) return null;
  const segments = rel.split("/");
  if (segments.some((seg) => isUnsafePathSegment(seg))) {
    return null;
  }
  return rel;
}

/**
 * Segment-encode a POSIX relative `relPath` onto a workspace preview loopback
 * `baseUrl`, strictly rejecting control characters, leading `/` or `\`,
 * backslashes, Windows drive prefixes, and raw or percent-encoded traversal.
 */
export function buildWorkspacePreviewUrl(
  baseUrl: string,
  relPath: string,
  query?: Record<string, string | undefined>,
): string {
  const cleanBase = baseUrl.trim().replace(/\/+$/, "");
  if (!cleanBase || CONTROL_CHAR_RE.test(cleanBase)) {
    throw new Error("Workspace preview baseUrl is invalid");
  }
  if (!relPath || CONTROL_CHAR_RE.test(relPath)) {
    throw new Error("Control characters are forbidden in workspace preview path");
  }
  if (relPath.startsWith("/") || relPath.startsWith("\\") || relPath.includes("\\")) {
    throw new Error("Absolute paths and backslashes are forbidden in workspace preview path");
  }
  const trimmedRel = relPath.trim();
  if (
    !trimmedRel ||
    trimmedRel.startsWith("/") ||
    trimmedRel.startsWith("\\") ||
    /^[A-Za-z]:/.test(trimmedRel)
  ) {
    throw new Error("Invalid workspace relative path");
  }

  const rawSegments = trimmedRel.split("/");
  const encodedSegments: string[] = [];
  for (const seg of rawSegments) {
    if (isUnsafePathSegment(seg)) {
      throw new Error("Path traversal or unsafe segment is forbidden in workspace preview URL");
    }
    encodedSegments.push(encodeURIComponent(seg));
  }
  if (encodedSegments.length === 0) {
    throw new Error("Workspace preview relative path has no segments");
  }

  let url = `${cleanBase}/${encodedSegments.join("/")}`;
  if (query) {
    const sp = new URLSearchParams();
    for (const [key, val] of Object.entries(query)) {
      if (val !== undefined && val !== "") sp.set(key, val);
    }
    const qs = sp.toString();
    if (qs) url = `${url}?${qs}`;
  }
  return url;
}

/**
 * Build a workspace preview URL from `{ baseUrl, nonce }`. Handles both
 * `baseUrl = "http://127.0.0.1:<port>/w/<nonce>"` and origin-only
 * `baseUrl = "http://127.0.0.1:<port>"`, and validates the final URL with
 * `isSafeWorkspacePreviewUrl`.
 */
export function buildWorkspacePreviewUrlFromRoot(
  root: WorkspacePreviewRoot,
  relPath: string,
  query?: Record<string, string | undefined>,
): string {
  const cleanBase = root.baseUrl.trim().replace(/\/+$/, "");
  if (isUnsafePathSegment(root.nonce.trim())) {
    throw new Error("Invalid workspace preview nonce");
  }
  let resolvedBase = cleanBase;
  try {
    const parsed = new URL(cleanBase);
    if (!parsed.pathname || parsed.pathname === "/") {
      resolvedBase = `${parsed.origin}/w/${encodeURIComponent(root.nonce.trim())}`;
    }
  } catch {
    throw new Error("Invalid workspace preview baseUrl");
  }
  const url = buildWorkspacePreviewUrl(resolvedBase, relPath, query);
  if (!isSafeWorkspacePreviewUrl(url)) {
    throw new Error("Generated workspace preview URL failed loopback safety check");
  }
  return url;
}

export function isSafeWorkspacePreviewUrl(url: string): boolean {
  try {
    const parsed = new URL(url.trim());
    return (
      parsed.protocol === "http:" &&
      parsed.hostname === "127.0.0.1" &&
      /^\/w\/[^/]+\/.+/.test(parsed.pathname)
    );
  } catch {
    return false;
  }
}

export function dataUrlToArrayBuffer(dataUrl: string): ArrayBuffer {
  const comma = dataUrl.indexOf(",");
  if (comma < 0) {
    throw new Error("Invalid data URL payload");
  }
  const meta = dataUrl.slice(0, comma);
  const payload = dataUrl.slice(comma + 1);
  if (/;base64/i.test(meta)) {
    const bytes = decodeBase64ToBytes(payload);
    const out = new Uint8Array(bytes.byteLength);
    out.set(bytes);
    return out.buffer;
  }
  const decoded = decodeURIComponent(payload);
  const encoded = new TextEncoder().encode(decoded);
  const out = new Uint8Array(encoded.byteLength);
  out.set(encoded);
  return out.buffer;
}

export function dataUrlToUtf8Text(dataUrl: string): string {
  const buffer = dataUrlToArrayBuffer(dataUrl);
  return new TextDecoder("utf-8").decode(buffer);
}

function sniffDelimiter(sample: string): string {
  const firstLine = sample.split(/\r?\n/, 1)[0] ?? "";
  const candidates = [",", "\t", ";", "|"];
  let best = ",";
  let bestScore = 0;
  for (const delim of candidates) {
    let count = 0;
    let inQuotes = false;
    for (let i = 0; i < firstLine.length; i += 1) {
      const ch = firstLine[i];
      if (ch === '"') inQuotes = !inQuotes;
      else if (!inQuotes && ch === delim) count += 1;
    }
    if (count > bestScore) {
      bestScore = count;
      best = delim;
    }
  }
  return best;
}

/**
 * Pure-Web RFC-4180 fallback parser for UTF-8 CSV/TSV files when the native
 * Rust `read_tabular_preview` command is unavailable.
 */
export function parseTabularTextFallback(
  rawText: string,
  options?: { delimiter?: string; maxRows?: number; encoding?: string },
): TabularPreviewResult {
  const text = rawText.startsWith("\uFEFF") ? rawText.slice(1) : rawText;
  const maxRows = Math.max(1, options?.maxRows ?? DEFAULT_TABULAR_MAX_ROWS);
  const delimiter = options?.delimiter || sniffDelimiter(text);
  const encoding = options?.encoding || "UTF-8";

  const records: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      row.push(field);
      records.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    records.push(row);
  }

  // Drop trailing blank line produced by a final newline.
  while (
    records.length > 0 &&
    records[records.length - 1]!.length === 1 &&
    records[records.length - 1]![0] === ""
  ) {
    records.pop();
  }

  if (records.length === 0) {
    return {
      encoding,
      delimiter,
      headers: [],
      rows: [],
      totalRows: 0,
      truncated: false,
      columnCount: 0,
    };
  }

  const rawHeaders = records[0]!;
  const bodyRecords = records.slice(1);
  let columnCount = rawHeaders.length;
  for (const r of bodyRecords) {
    if (r.length > columnCount) columnCount = r.length;
  }

  const headers = Array.from({ length: columnCount }, (_, idx) => {
    const label = rawHeaders[idx]?.trim();
    return label ? rawHeaders[idx]! : `列 ${idx + 1}`;
  });

  const totalRows = bodyRecords.length;
  const truncated = totalRows > maxRows;
  const rows = bodyRecords.slice(0, maxRows).map((r) => {
    if (r.length >= columnCount) return r.slice(0, columnCount);
    return [...r, ...Array.from({ length: columnCount - r.length }, () => "")];
  });

  return {
    encoding,
    delimiter,
    headers,
    rows,
    totalRows,
    truncated,
    columnCount,
  };
}

export async function copyPngBase64ToClipboard(pngBase64: string): Promise<boolean> {
  if (
    typeof navigator === "undefined" ||
    !navigator.clipboard ||
    typeof navigator.clipboard.write !== "function" ||
    typeof ClipboardItem === "undefined"
  ) {
    return false;
  }
  try {
    const bytes = decodeBase64ToBytes(pngBase64);
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy], { type: "image/png" });
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
    return true;
  } catch {
    return false;
  }
}

export async function downloadPngBase64(
  filename: string,
  pngBase64: string,
): Promise<string | null> {
  const safeName = filename.toLowerCase().endsWith(".png") ? filename : `${filename}.png`;
  return saveArtifactExportFile(safeName, pngBase64, "image/png");
}

function isValidWorkspacePreviewRoot(value: unknown): value is WorkspacePreviewRoot {
  if (!value || typeof value !== "object") return false;
  const rec = value as Record<string, unknown>;
  return (
    typeof rec.baseUrl === "string" &&
    rec.baseUrl.trim().length > 0 &&
    typeof rec.nonce === "string" &&
    rec.nonce.trim().length > 0
  );
}

function isValidTabularResult(value: unknown): value is TabularPreviewResult {
  if (!value || typeof value !== "object") return false;
  const rec = value as Record<string, unknown>;
  return (
    typeof rec.encoding === "string" &&
    typeof rec.delimiter === "string" &&
    Array.isArray(rec.headers) &&
    Array.isArray(rec.rows) &&
    typeof rec.totalRows === "number" &&
    typeof rec.truncated === "boolean" &&
    typeof rec.columnCount === "number"
  );
}

function isValidSnapshotResult(value: unknown): value is PreviewSnapshotResult {
  if (!value || typeof value !== "object") return false;
  const rec = value as Record<string, unknown>;
  return (
    typeof rec.pngBase64 === "string" &&
    rec.pngBase64.length > 0 &&
    typeof rec.width === "number" &&
    typeof rec.height === "number"
  );
}

export const desktopPreviewBridge: DesktopPreviewBridgeAdapter = {
  async registerWorkspacePreviewRoot(rootPath: string): Promise<WorkspacePreviewRoot | null> {
    const trimmed = rootPath.trim();
    if (!trimmed) return null;
    const cached = rootCache.get(trimmed);
    if (cached) return cached;

    const electron = getElectronPreviewExtension();
    if (typeof electron?.registerWorkspacePreviewRoot === "function") {
      try {
        const res = await electron.registerWorkspacePreviewRoot({ rootPath: trimmed });
        if (isValidWorkspacePreviewRoot(res)) {
          rootCache.set(trimmed, res);
          return res;
        }
      } catch {
        // Fall through to Tauri / null degradation.
      }
    }

    const res = await safeInvoke<WorkspacePreviewRoot>("register_workspace_preview_root", {
      input: { rootPath: trimmed },
    });
    if (isValidWorkspacePreviewRoot(res)) {
      rootCache.set(trimmed, res);
      return res;
    }
    return null;
  },

  async readTabularPreview(
    input: ReadTabularPreviewInput,
    fallback?: { text?: string; delimiter?: string },
  ): Promise<TabularPreviewResult | null> {
    const normalizedInput: ReadTabularPreviewInput = {
      rootPath: input.rootPath,
      relPath: input.relPath,
      ...(typeof input.maxRows === "number" ? { maxRows: input.maxRows } : {}),
    };

    const electron = getElectronPreviewExtension();
    if (typeof electron?.readTabularPreview === "function") {
      try {
        const res = await electron.readTabularPreview(normalizedInput);
        if (isValidTabularResult(res)) return res;
      } catch {
        // Fall through to Tauri / pure-Web fallback.
      }
    }

    const res = await safeInvoke<TabularPreviewResult>("read_tabular_preview", {
      input: normalizedInput,
    });
    if (isValidTabularResult(res)) return res;

    if (typeof fallback?.text === "string") {
      return parseTabularTextFallback(fallback.text, {
        delimiter: fallback.delimiter,
        maxRows: input.maxRows,
      });
    }
    return null;
  },

  async capturePreviewSnapshot(
    input: CapturePreviewSnapshotInput,
  ): Promise<PreviewSnapshotResult | null> {
    const normalizedInput: CapturePreviewSnapshotInput = {
      x: Math.round(input.x),
      y: Math.round(input.y),
      width: Math.max(1, Math.round(input.width)),
      height: Math.max(1, Math.round(input.height)),
      ...(typeof input.devicePixelRatio === "number" && Number.isFinite(input.devicePixelRatio)
        ? { devicePixelRatio: input.devicePixelRatio }
        : {}),
    };

    const electron = getElectronPreviewExtension();
    if (typeof electron?.capturePreviewSnapshot === "function") {
      try {
        const res = await electron.capturePreviewSnapshot(normalizedInput);
        if (isValidSnapshotResult(res)) return res;
      } catch {
        // Fall through to Tauri / null degradation.
      }
    }

    const res = await safeInvoke<PreviewSnapshotResult>("capture_preview_snapshot", {
      input: normalizedInput,
    });
    return isValidSnapshotResult(res) ? res : null;
  },

  async readWorkspaceFileBytes(
    filePath: string,
    fallbackDataUrl?: string | null,
  ): Promise<ArrayBuffer | null> {
    if (fallbackDataUrl) {
      try {
        return dataUrlToArrayBuffer(fallbackDataUrl);
      } catch {
        // Fall through to bridge read.
      }
    }
    const readFileDataUrl =
      typeof window !== "undefined" ? window.hermesDesktop?.readFileDataUrl : undefined;
    if (typeof readFileDataUrl !== "function") return null;
    try {
      const dataUrl = await readFileDataUrl(filePath);
      if (!dataUrl) return null;
      return dataUrlToArrayBuffer(dataUrl);
    } catch {
      return null;
    }
  },
};
