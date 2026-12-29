import { getDefaultStore } from "jotai";
import { runtime } from "./runtime";
import { debugBus } from "./debug-bus";
import { handleWebappUnauthenticatedResponse } from "./webapp-auth";
import { activeProfileAtom } from "@/stores/ui";
import { AttachmentUploadResult } from "@hermes/protocol";
import { ensureBackendCompatible } from "./version-check";
import { getDemoTransportHooks, isDemoMode } from "@/demo/flag";
import type { DownloadExternalImageInput, DownloadedImageResult } from "./runtime";

interface Parser<T> {
  parse(value: unknown): T;
}

function profileHeader(): string | null {
  // 读 atom 的当前值（不订阅变化，每次请求时取最新）。"default" 不发 header，
  // 避免给 dashboard 看到无意义的标记。当前上游 dashboard 不读这个 header，
  // 是为支持 multi-profile 路由的 fork 提前布的桩。
  try {
    const profile = getDefaultStore().get(activeProfileAtom);
    if (profile && profile !== "default") return profile;
  } catch {
    // SSR / 测试环境拿不到 store 就忽略
  }
  return null;
}

function authHeaders(extra?: Record<string, string>): Record<string, string> {
  const h: Record<string, string> = { "Content-Type": "application/json", ...extra };
  const token = runtime.getSessionToken();
  if (token) {
    h["Authorization"] = `Bearer ${token}`;
    h["X-Hermes-Session-Token"] = token;
  }
  const profile = profileHeader();
  if (profile) h["X-Hermes-Profile"] = profile;
  return h;
}

function authOnlyHeaders(extra?: Record<string, string>): Record<string, string> {
  const h: Record<string, string> = { ...extra };
  const token = runtime.getSessionToken();
  if (token) {
    h["Authorization"] = `Bearer ${token}`;
    h["X-Hermes-Session-Token"] = token;
  }
  const profile = profileHeader();
  if (profile) h["X-Hermes-Profile"] = profile;
  return h;
}


function abortError(): DOMException | Error {
  if (typeof DOMException !== "undefined") {
    return new DOMException("操作已取消。", "AbortError");
  }
  const error = new Error("操作已取消。");
  error.name = "AbortError";
  return error;
}

function throwIfAborted(signal?: AbortSignal | null): void {
  if (signal?.aborted) {
    throw abortError();
  }
}

function abortPromise(signal?: AbortSignal | null): Promise<never> | null {
  if (!signal) return null;
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(abortError()), { once: true });
  });
}

export async function raceAbort<T>(work: Promise<T>, signal?: AbortSignal | null): Promise<T> {
  const aborted = abortPromise(signal);
  if (!aborted) return work;
  // abort 胜出后底层（原生 IPC）的 work 仍在后台跑，若它随后 reject 会变成
  // unhandled rejection——在“快速切换”这一高频场景里尤其刷屏。兜底吞掉它。
  work.catch(() => {});
  return Promise.race([work, aborted]);
}

function shouldUseNativeIpc(path: string): boolean {
  const isLocalDesktopRoute =
    path.startsWith("/__hermes_session_log/") || path.startsWith("/__hermes_cron_runs/");

  if (runtime.platform === "tauri") {
    if (!window.hermesDesktop?.request) return false;
    if (isLocalDesktopRoute) return true;
    if (!window.__HERMES_RUNTIME__?.apiBaseUrl && window.__HERMES_RUNTIME__?.backendReady !== true) {
      return false;
    }
    return true;
  }
  if (runtime.platform !== "electron") return false;
  if (!window.hermesDesktop?.request) return false;
  if (isLocalDesktopRoute) return true;
  if (!window.__HERMES_RUNTIME__?.apiBaseUrl) return false;
  return !path.startsWith("/__hermes_");
}

function reportRestFailure(method: string, target: string, status: number, body: string): void {
  debugBus.push({
    type: "rest",
    level: "error",
    summary: `${method} ${target} → ${status}`,
    payload: { method, url: target, status, body: body.slice(0, 800) },
  });
}

async function fetchViaElectron<T>(
  path: string,
  init?: RequestInit,
  parser?: Parser<T>,
): Promise<T> {
  const signal = init?.signal ?? null;
  throwIfAborted(signal);

  const result = await raceAbort(window.hermesDesktop!.request({
    path,
    method: init?.method,
    headers: authHeaders(init?.headers as Record<string, string>),
    body: typeof init?.body === "string" ? init.body : null,
  }), signal);

  throwIfAborted(signal);

  if (!result.ok) {
    reportRestFailure(init?.method ?? "GET", path, result.status, result.body);
    throw new Error(`HTTP ${result.status}: ${result.body}`);
  }

  const data = result.body ? JSON.parse(result.body) : null;
  return parser ? parser.parse(data) : data as T;
}

export async function fetchJSON<T>(
  path: string,
  init?: RequestInit,
  parser?: Parser<T>,
): Promise<T> {
  if (isDemoMode()) {
    throwIfAborted(init?.signal ?? null);
    const demo = getDemoTransportHooks();
    if (!demo) {
      throw new Error("演示模式网络路由尚未就绪");
    }
    return demo.fetchJSON(path, init, parser);
  }
  await ensureBackendCompatible();
  if (shouldUseNativeIpc(path)) {
    return fetchViaElectron(path, init, parser);
  }

  const res = await fetch(runtime.getApiUrl(path), {
    credentials: "same-origin",
    ...init,
    headers: authHeaders(init?.headers as Record<string, string>),
  });
  if (!res.ok) {
    const body = await res.text();
    handleWebappUnauthenticatedResponse(res.status, body);
    reportRestFailure(init?.method ?? "GET", path, res.status, body);
    throw new Error(`HTTP ${res.status}: ${body}`);
  }
  const data = await res.json();
  return parser ? parser.parse(data) : data as T;
}

/**
 * Resolve an image path on the gateway into a browser-safe data URL.
 *
 * Chat history stores the path returned by `image.attach(_bytes)`. A webview
 * cannot load that absolute path directly (and must not be given broad
 * `file://` access), so route it through Core's authenticated, media-root
 * confined `/api/media` endpoint.
 */
export async function fetchMediaDataUrl(
  path: string,
  ownerProfile?: string | null,
  gatewayOnly = false,
): Promise<string> {
  if (isDemoMode()) {
    const demo = getDemoTransportHooks();
    if (!demo) throw new Error("演示模式媒体服务尚未就绪");
    return demo.fetchMediaDataUrl(path, ownerProfile);
  }
  const profile = ownerProfile?.trim() || profileHeader();
  const readFileDataUrl = window.hermesDesktop?.readFileDataUrl;
  if (!gatewayOnly && (!profile || profile === "default") && !isRemoteConnection() && readFileDataUrl) {
    try {
      const dataUrl = await readFileDataUrl(path);
      if (typeof dataUrl === "string" && dataUrl.startsWith("data:image/")) {
        return dataUrl;
      }
    } catch {
      // Let the local Core resolve paths the desktop reader cannot open.
    }
  }

  const result = await fetchJSON<{ data_url?: unknown }>(
    `/api/media?path=${encodeURIComponent(path)}${profile ? `&profile=${encodeURIComponent(profile)}` : ""}`,
  );
  if (typeof result.data_url !== "string" || !result.data_url.startsWith("data:image/")) {
    throw new Error("Media response did not contain an image data URL");
  }
  return result.data_url;
}

export async function readFileDataUrl(path: string): Promise<string | null> {
  const reader = window.hermesDesktop?.readFileDataUrl;
  if (!reader) return null;
  try {
    const dataUrl = await reader(path);
    return dataUrl || null;
  } catch {
    return null;
  }
}

const EXTERNAL_FETCH_TIMEOUT_MS = 15_000;

// Safari 15 has AbortController, but lacks AbortSignal.timeout and AbortSignal.any.
function timeoutSignal(parent?: AbortSignal | null) {
  throwIfAborted(parent);
  const controller = new AbortController();
  const cancel = () => controller.abort(parent?.reason);
  parent?.addEventListener("abort", cancel, { once: true });
  let timeoutError: DOMException | undefined;
  const timer = setTimeout(() => {
    if (controller.signal.aborted) return;
    timeoutError = new DOMException("Request timed out", "TimeoutError");
    controller.abort(timeoutError);
  }, EXTERNAL_FETCH_TIMEOUT_MS);
  return {
    signal: controller.signal,
    get timeoutError() { return timeoutError; },
    cleanup() {
      clearTimeout(timer);
      parent?.removeEventListener("abort", cancel);
    },
  };
}

async function fetchExternalBrowser<T>(
  url: string, init: RequestInit, read: (response: Response) => Promise<T>,
): Promise<T> {
  const timeout = timeoutSignal(init.signal);
  try {
    const response = await fetch(url, { ...init, signal: timeout.signal });
    // Keep cancellation live while the response body is still being read.
    return await read(response);
  } catch (error) {
    // Older WebKit may report AbortError even if abort() was given a TimeoutError.
    throw timeout.timeoutError ?? error;
  } finally {
    timeout.cleanup();
  }
}

/** Vite-only bootstrap. No session or compatible backend is required yet. */
export async function fetchDevSessionToken(): Promise<string | undefined> {
  if (isDemoMode()) return undefined;
  return fetchExternalBrowser("/__hermes_token", { credentials: "same-origin" }, async (response) => {
    if (!response.ok) return undefined;
    const { token } = await response.json();
    return typeof token === "string" ? token : undefined;
  });
}

export interface ExternalRequestInit extends RequestInit {
  redactSecrets?: readonly string[];
  omitErrorBody?: boolean;
}

/** Diagnostics must inspect non-JSON/failed replies without logging provider data to debugBus. */
export async function fetchExternalProbe(
  path: string,
  init: { method: "GET" | "POST"; headers: Record<string, string>; body?: string; signal?: AbortSignal },
) {
  if (isDemoMode()) {
    throw new Error("演示模式已拦截外部探测请求");
  }
  const { signal, method, headers, body } = init;
  throwIfAborted(signal);
  const externalRequest = window.hermesDesktop?.externalRequest;
  if (externalRequest) {
    const result = await raceAbort(externalRequest({ path, method, headers, body: body ?? null }), signal);
    return { status: result.status, headers: result.headers, body: result.body };
  }
  return fetchExternalBrowser(path, {
    method, headers, body, signal,
    credentials: "omit", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer",
  }, async response => ({
    status: response.status, headers: Object.fromEntries(response.headers), body: await response.text(),
  }));
}

export interface ExternalConditionalJSONOptions {
  etag?: string;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  maxBytes?: number;
  /**
   * Optional raw-bytes verifier executed BEFORE UTF-8 decoding and JSON.parse
   * (e.g. exact SHA-256 + byte length verification over wire bytes).
   */
  verifyRaw?: (rawBytes: Uint8Array, rawSha256Hint?: string) => Promise<void> | void;
}

export type ExternalConditionalJSONResult<T> =
  | { status: 304; etag?: string }
  | {
      status: 200;
      data: T;
      rawBody: string;
      rawBytes: Uint8Array;
      rawBase64: string;
      bytes: number;
      etag?: string;
    };

function readHeaderCaseInsensitive(
  headers: Record<string, string> | undefined,
  name: string,
): string | undefined {
  if (!headers) return undefined;
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target && value.trim()) return value.trim();
  }
  return undefined;
}

function encodeBytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

/**
 * Conditional external JSON fetch (`If-None-Match` -> `304 Not Modified`) built on
 * Rust `external_request` or browser `fetch(..., arrayBuffer())`.
 * Reads exact raw wire bytes BEFORE UTF-8 decoding (`ignoreBOM: true`, `fatal: true`),
 * and NEVER logs errors or 304 responses to `debugBus`.
 */
export async function fetchExternalConditionalJSON<T>(
  url: string,
  options?: ExternalConditionalJSONOptions,
  parser?: Parser<T>,
): Promise<ExternalConditionalJSONResult<T>> {
  const signal = options?.signal;
  throwIfAborted(signal);
  const headers: Record<string, string> = { Accept: "application/json", ...(options?.headers ?? {}) };
  if (options?.etag?.trim()) headers["If-None-Match"] = options.etag.trim();

  let status: number;
  let responseHeaders: Record<string, string>;
  let rawBytes: Uint8Array | null = null;
  let rawSha256Hint: string | undefined;

  const externalRequest = window.hermesDesktop?.externalRequest;
  if (externalRequest) {
    const result = await raceAbort(
      externalRequest({ path: url, method: "GET", headers, body: null }),
      signal,
    );
    throwIfAborted(signal);
    status = result.status;
    responseHeaders = result.headers;
    rawSha256Hint = result.rawSha256;

    if (status >= 200 && status < 300) {
      const hasRawBase64 = typeof result.rawBodyBase64 === "string";
      const hasRawLen = typeof result.rawBytesLen === "number" && Number.isFinite(result.rawBytesLen);
      const hasRawSha =
        typeof result.rawSha256 === "string" && /^[0-9a-f]{64}$/i.test(result.rawSha256);

      if (options?.verifyRaw) {
        // Strict raw-byte integrity mode: NEVER re-encode decoded UTF-8 text (an older
        // bridge could have stripped a 3-byte UTF-8 BOM or lossily replaced invalid bytes).
        if (!hasRawBase64 || !hasRawLen || !hasRawSha) {
          throw new Error("Raw wire bytes unavailable for integrity verification");
        }
        rawBytes = new Uint8Array(base64ToArrayBuffer(result.rawBodyBase64!));
        if (result.rawBytesLen !== rawBytes.byteLength) {
          throw new Error(`Raw byte length mismatch (${rawBytes.byteLength} !== ${result.rawBytesLen})`);
        }
      } else if (hasRawBase64) {
        rawBytes = new Uint8Array(base64ToArrayBuffer(result.rawBodyBase64!));
        if (hasRawLen && result.rawBytesLen !== rawBytes.byteLength) {
          throw new Error(`Raw byte length mismatch (${rawBytes.byteLength} !== ${result.rawBytesLen})`);
        }
      } else if (hasRawLen) {
        if (options?.maxBytes !== undefined && result.rawBytesLen! > options.maxBytes) {
          throw new Error(`Payload exceeds limit (${result.rawBytesLen} > ${options.maxBytes} bytes)`);
        }
        rawBytes = new TextEncoder().encode(result.body ?? "");
      } else {
        rawBytes = new TextEncoder().encode(result.body ?? "");
      }
    }
  } else {
    const browserRes = await fetchExternalBrowser(
      url,
      {
        method: "GET",
        headers,
        signal,
        credentials: "omit",
        redirect: "error",
        cache: "no-store",
        referrerPolicy: "no-referrer",
      },
      async (response) => ({
        status: response.status,
        headers: Object.fromEntries(response.headers),
        rawBytes: response.status === 304 ? new Uint8Array(0) : new Uint8Array(await response.arrayBuffer()),
      }),
    );
    status = browserRes.status;
    responseHeaders = browserRes.headers;
    rawBytes = browserRes.rawBytes;
  }

  const nextEtag = readHeaderCaseInsensitive(responseHeaders, "etag") ?? options?.etag;
  if (status === 304) return { status: 304, etag: nextEtag };
  if (status < 200 || status >= 300 || !rawBytes) throw new Error(`HTTP ${status}`);

  if (options?.maxBytes !== undefined && rawBytes.byteLength > options.maxBytes) {
    throw new Error(`Payload exceeds limit (${rawBytes.byteLength} > ${options.maxBytes} bytes)`);
  }
  if (options?.verifyRaw) await options.verifyRaw(rawBytes, rawSha256Hint);

  // Decode strictly AFTER raw byte length + SHA-256 checks (`ignoreBOM: true` keeps UTF-8 BOM visible).
  const rawBody = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(rawBytes);
  const parsed = rawBody ? JSON.parse(rawBody) : null;
  const data = parser ? parser.parse(parsed) : (parsed as T);
  return {
    status: 200,
    data,
    rawBody,
    rawBytes,
    rawBase64: encodeBytesToBase64(rawBytes),
    bytes: rawBytes.byteLength,
    etag: nextEtag,
  };
}

function sanitizeTransportText(text: string, redactSecrets?: readonly string[]): string {
  if (!text || !redactSecrets?.length) return text;
  let sanitized = text;
  for (const raw of redactSecrets) {
    const trimmed = raw?.trim();
    if (!trimmed) continue;
    sanitized = sanitized.split(trimmed).join("[REDACTED]");
    const encoded = encodeURIComponent(trimmed);
    if (encoded !== trimmed) {
      sanitized = sanitized.split(encoded).join("[REDACTED]");
    }
  }
  return sanitized;
}

function sanitizeErrorBody(body: string, init?: ExternalRequestInit): string {
  if (init?.omitErrorBody) return "[omitted]";
  return sanitizeTransportText(body, init?.redactSecrets);
}

export async function fetchExternalJSON<T>(
  url: string,
  init?: ExternalRequestInit,
  parser?: Parser<T>,
): Promise<T> {
  if (isDemoMode()) {
    throw new Error("演示模式已拦截外部网络请求");
  }
  const { redactSecrets, omitErrorBody, ...fetchInit } = init ?? {};
  const headers = (fetchInit.headers as Record<string, string>) ?? {};
  const safeUrl = sanitizeTransportText(url, redactSecrets);
  const externalRequest = window.hermesDesktop?.externalRequest;
  if (externalRequest) {
    const signal = fetchInit.signal ?? null;
    throwIfAborted(signal);
    const result = await raceAbort(
      externalRequest({
        path: url,
        method: fetchInit.method,
        headers,
        body: typeof fetchInit.body === "string" ? fetchInit.body : null,
      }),
      signal,
    );
    throwIfAborted(signal);
    if (!result.ok) {
      const safeBody = sanitizeErrorBody(result.body, { redactSecrets, omitErrorBody });
      reportRestFailure(fetchInit.method ?? "GET", safeUrl, result.status, safeBody);
      throw new Error(`HTTP ${result.status}: ${safeBody}`);
    }
    const data = result.body ? JSON.parse(result.body) : null;
    return parser ? parser.parse(data) : data as T;
  }
  let receivedResponse = false;
  try {
    return await fetchExternalBrowser(url, { ...fetchInit, headers }, async res => {
      receivedResponse = true;
      if (!res.ok) {
        const safeBody = sanitizeErrorBody(await res.text(), { redactSecrets, omitErrorBody });
        reportRestFailure(fetchInit.method ?? "GET", safeUrl, res.status, safeBody);
        throw new Error(`HTTP ${res.status}: ${safeBody}`);
      }
      const data = await res.json();
      return parser ? parser.parse(data) : data as T;
    });
  } catch (error) {
    const name = error instanceof DOMException || error instanceof Error ? error.name : "";
    if (name === "TimeoutError") {
      reportRestFailure(fetchInit.method ?? "GET", safeUrl, 0, "request timed out");
      throw new Error(`请求 ${safeUrl} 超时（超过 ${EXTERNAL_FETCH_TIMEOUT_MS / 1000} 秒）`);
    }
    // Do not log parser failures or report an HTTP error again as a network error.
    if (receivedResponse || name === "AbortError" || fetchInit.signal?.aborted) throw error;
    const rawMessage = error instanceof Error ? error.message : String(error);
    const safeMessage = sanitizeErrorBody(rawMessage, { redactSecrets, omitErrorBody });
    reportRestFailure(fetchInit.method ?? "GET", safeUrl, 0, safeMessage);
    throw safeMessage === rawMessage ? error : new Error(safeMessage);
  }
}

/**
 * Fetch an external URL and return its raw response body as text (no JSON
 * parsing). Routes through the Rust `external_request` proxy when available
 * (avoids webview CSP / CORS), otherwise a plain fetch. Used for lightweight
 * metadata scrapes like reading a page's <title>.
 */
export async function fetchExternalText(url: string, init?: RequestInit): Promise<string> {
  if (isDemoMode()) {
    throw new Error("演示模式已拦截外部文本请求");
  }
  const headers = (init?.headers as Record<string, string>) ?? {};
  const externalRequest = window.hermesDesktop?.externalRequest;
  if (externalRequest) {
    const result = await externalRequest({
      path: url,
      method: init?.method,
      headers,
      body: typeof init?.body === "string" ? init.body : null,
    });
    if (!result.ok) throw new Error(`HTTP ${result.status}: ${result.body}`);
    return result.body ?? "";
  }
  return fetchExternalBrowser(url, { ...init, headers }, async res => {
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.text();
  });
}

function base64ToArrayBuffer(value: string): ArrayBuffer {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

function filenameFromUrl(url: string, mimeType?: string): string {
  const extFromMime = mimeType?.toLowerCase().includes("png")
    ? "png"
    : mimeType?.toLowerCase().includes("jpeg") || mimeType?.toLowerCase().includes("jpg")
      ? "jpg"
      : mimeType?.toLowerCase().includes("gif")
        ? "gif"
        : mimeType?.toLowerCase().includes("webp")
          ? "webp"
          : "png";
  try {
    const pathname = new URL(url).pathname;
    const last = decodeURIComponent(pathname.split("/").filter(Boolean).pop() ?? "");
    if (last && /\.[a-z0-9]{2,8}$/i.test(last)) return last;
  } catch {
    // Fall through to timestamped filename.
  }
  return `external-image-${Date.now()}.${extFromMime}`;
}

export async function downloadExternalImageFile(url: string): Promise<File> {
  if (isDemoMode()) {
    throw new Error("演示模式已拦截外部图片下载");
  }
  const input: DownloadExternalImageInput = { url };
  const nativeDownload = window.hermesDesktop?.downloadExternalImage;
  if (nativeDownload) {
    const result: DownloadedImageResult = await nativeDownload(input);
    const data = base64ToArrayBuffer(result.dataBase64);
    return new File([data], result.filename, { type: result.mimeType });
  }

  const blob = await fetchExternalBrowser(url, {
    headers: { Accept: "image/avif,image/webp,image/png,image/jpeg,image/gif,image/*;q=0.8,*/*;q=0.3" },
  }, async res => {
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.blob();
  });
  if (!blob.type.startsWith("image/")) {
    throw new Error("URL 返回的不是图片内容");
  }
  return new File([blob], filenameFromUrl(url, blob.type), { type: blob.type });
}

export async function putJSON<T>(path: string, body: unknown, parser?: Parser<T>): Promise<T> {
  if (!isDemoMode()) await ensureBackendCompatible();
  return fetchJSON<T>(path, { method: "PUT", body: JSON.stringify(body) }, parser);
}

export async function postJSON<T>(path: string, body: unknown, parser?: Parser<T>): Promise<T> {
  if (!isDemoMode()) await ensureBackendCompatible();
  return fetchJSON<T>(path, { method: "POST", body: JSON.stringify(body) }, parser);
}

export async function patchJSON<T>(path: string, body: unknown, parser?: Parser<T>): Promise<T> {
  if (!isDemoMode()) await ensureBackendCompatible();
  return fetchJSON<T>(path, { method: "PATCH", body: JSON.stringify(body) }, parser);
}

export async function deleteJSON<T>(path: string, body?: unknown, parser?: Parser<T>): Promise<T> {
  if (!isDemoMode()) await ensureBackendCompatible();
  return fetchJSON<T>(path, {
    method: "DELETE",
    ...(body !== undefined && { body: JSON.stringify(body) }),
  }, parser);
}

export async function uploadAttachmentFile(
  sessionId: string,
  file: File,
  onProgress?: (percent: number) => void,
  profile?: string | null,
): Promise<AttachmentUploadResult> {
  if (isDemoMode()) {
    const demo = getDemoTransportHooks();
    if (!demo) throw new Error("演示模式上传服务尚未就绪");
    return demo.uploadAttachmentFile(sessionId, file, onProgress, profile);
  }
  await ensureBackendCompatible();
  const explicitTargetProfile = profile?.trim() || undefined;
  const uploadFile = window.hermesDesktop?.uploadFile;
  if (uploadFile) {
    return file.arrayBuffer().then(async (data) => {
      onProgress?.(0);
      const result = await uploadFile({
        sessionId,
        name: file.name,
        type: file.type || undefined,
        data,
        ...(explicitTargetProfile ? { profile: explicitTargetProfile } : {}),
      });
      if (!result.ok) {
        throw new Error(`HTTP ${result.status}: ${result.body}`);
      }
      onProgress?.(100);
      return AttachmentUploadResult.parse(JSON.parse(result.body));
    });
  }

  return new Promise((resolve, reject) => {
    const form = new FormData();
    form.append("session_id", sessionId);
    if (explicitTargetProfile) form.append("profile", explicitTargetProfile);
    form.append("file", file, file.name);

    const xhr = new XMLHttpRequest();
    const baseUploadRoute = runtime.isGatewayWebapp() ? "/api/chat/file-upload" : "/api/upload";
    const uploadPath = explicitTargetProfile
      ? `${baseUploadRoute}?profile=${encodeURIComponent(explicitTargetProfile)}`
      : baseUploadRoute;
    xhr.open("POST", runtime.getApiUrl(uploadPath));
    if (runtime.isGatewayWebapp()) {
      xhr.withCredentials = true;
    }
    const headers = authOnlyHeaders();
    Object.entries(headers).forEach(([key, value]) => xhr.setRequestHeader(key, value));

    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable || !onProgress) return;
      onProgress(Math.round((event.loaded / event.total) * 100));
    };
    xhr.onerror = () => reject(new Error("附件上传失败"));
    xhr.onload = () => {
      if (xhr.status < 200 || xhr.status >= 300) {
        handleWebappUnauthenticatedResponse(xhr.status, xhr.responseText);
        reject(new Error(`HTTP ${xhr.status}: ${xhr.responseText}`));
        return;
      }
      try {
        resolve(AttachmentUploadResult.parse(JSON.parse(xhr.responseText)));
      } catch (error) {
        reject(error);
      }
    };
    xhr.send(form);
  });
}

/**
 * 看板任务附件上传（内核看板插件的 multipart 接口）。打包态走 Rust 的 upload_file
 * （带会话令牌）；浏览器 / 开发态直接 POST。返回内核的 JSON。
 */
export async function uploadKanbanAttachment(
  taskId: string,
  board: string,
  file: File,
): Promise<unknown> {
  if (isDemoMode()) {
    const demo = getDemoTransportHooks();
    if (!demo) throw new Error("演示模式看板附件服务尚未就绪");
    return demo.uploadKanbanAttachment(taskId, board, file);
  }
  await ensureBackendCompatible();
  const uploadFile = window.hermesDesktop?.uploadFile;
  if (uploadFile) {
    const result = await uploadFile({
      sessionId: "",
      name: file.name,
      type: file.type || undefined,
      data: await file.arrayBuffer(),
      kanbanTask: taskId,
      kanbanBoard: board || undefined,
    });
    if (!result.ok) throw new Error(`HTTP ${result.status}: ${result.body}`);
    return result.body ? JSON.parse(result.body) : null;
  }
  const form = new FormData();
  form.append("file", file, file.name);
  const query = board ? `?board=${encodeURIComponent(board)}` : "";
  const path = `/api/plugins/kanban/tasks/${encodeURIComponent(taskId)}/attachments${query}`;
  const res = await fetch(runtime.getApiUrl(path), {
    method: "POST",
    credentials: runtime.isGatewayWebapp() ? "same-origin" : undefined,
    headers: authOnlyHeaders(),
    body: form,
  });
  if (!res.ok) {
    const body = await res.text();
    handleWebappUnauthenticatedResponse(res.status, body);
    reportRestFailure("POST", path, res.status, body);
    throw new Error(`HTTP ${res.status}: ${body}`);
  }
  return res.json();
}

/** True when attached to a remote gateway (a different machine's filesystem). */
export function isRemoteConnection(): boolean {
  return runtime.isRemote();
}

function attachmentParentDir(path: string): string {
  const i = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return i > 0 ? path.slice(0, i) : path;
}

function attachmentFileName(path: string): string {
  const i = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return i >= 0 ? path.slice(i + 1) : path;
}

// Read a local image file's bytes (base64) via the desktop bridge, for attaching
// to a REMOTE gateway that can't see this machine's filesystem. Mirrors the
// official desktop's readImageForRemoteAttach. The desktop's read_workspace_file
// command confines reads to a root, so we pass the image's own directory; it
// caps inline images at 8 MB and returns null above that. Returns null when the
// bridge is unavailable or the file can't be read as an image.
export async function readImageBytesFromPath(
  path: string,
): Promise<{ contentBase64: string; filename: string } | null> {
  const dataUrl = await readFileDataUrl(path);
  if (dataUrl?.startsWith("data:image/")) {
    const comma = dataUrl.indexOf(",");
    const contentBase64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
    return contentBase64
      ? { contentBase64, filename: attachmentFileName(path) }
      : null;
  }

  const read = window.hermesDesktop?.readWorkspaceFile;
  if (!read) return null;
  try {
    const preview = await read({ path, root: attachmentParentDir(path) });
    const dataUrl = preview?.dataUrl;
    if (!dataUrl) return null;
    const comma = dataUrl.indexOf(",");
    const contentBase64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
    return contentBase64
      ? { contentBase64, filename: attachmentFileName(path) }
      : null;
  } catch {
    return null;
  }
}
