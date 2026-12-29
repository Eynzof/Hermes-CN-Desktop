import { isDemoMode } from "@/demo/flag";
import { fetchExternalRawBytes, raceAbort } from "./transport";

interface Parser<T> {
  parse(value: unknown): T;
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

function decodeBase64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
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
 * Rust `external_request` or `transport.ts`'s `fetchExternalRawBytes` (`arrayBuffer()`).
 * Reads exact raw wire bytes BEFORE UTF-8 decoding (`ignoreBOM: true`, `fatal: true`),
 * strictly rejects missing raw wire bytes when `verifyRaw` is provided, and NEVER logs
 * errors or 304 responses to `debugBus`.
 */
export async function fetchExternalConditionalJSON<T>(
  url: string,
  options?: ExternalConditionalJSONOptions,
  parser?: Parser<T>,
): Promise<ExternalConditionalJSONResult<T>> {
  if (isDemoMode()) {
    throw new Error("演示模式已拦截外部远程配置请求");
  }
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
        rawBytes = decodeBase64ToBytes(result.rawBodyBase64!);
        if (result.rawBytesLen !== rawBytes.byteLength) {
          throw new Error(`Raw byte length mismatch (${rawBytes.byteLength} !== ${result.rawBytesLen})`);
        }
      } else if (hasRawBase64) {
        rawBytes = decodeBase64ToBytes(result.rawBodyBase64!);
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
    const browserRes = await fetchExternalRawBytes(url, headers, signal);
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
