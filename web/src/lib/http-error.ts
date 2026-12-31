export interface ParsedHttpErrorBody {
  detail?: string;
  errorCode?: string;
}

const HTML_BODY_RE = /^\s*<(?:!doctype\s+html|html\b|head\b|body\b)/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function firstNonEmptyString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed) return trimmed;
    }
  }
  return undefined;
}

/**
 * Parse FastAPI / Gateway HTTP error response bodies into structured `detail` and `errorCode`.
 * Supports:
 * - `{"detail": "..."}`
 * - `{"detail": {"message": "...", "code": "..."}}` / `{"detail": {"error": "..."}}`
 * - `{"detail": [{"loc": [...], "msg": "..."}]}` (FastAPI 422 validation errors)
 * - `{"error": "...", "code": "..."}` / `{"message": "..."}`
 * - Plain text bodies (ignoring raw HTML error pages)
 */
export function parseHttpErrorBody(rawBody: string): ParsedHttpErrorBody {
  const trimmed = rawBody.trim();
  if (!trimmed || HTML_BODY_RE.test(trimmed)) return {};

  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (typeof parsed === "string") {
      const text = parsed.trim();
      return text ? { detail: text } : {};
    }
    if (isRecord(parsed)) {
      const topCode = firstNonEmptyString(parsed.code, parsed.error_code, parsed.reason);
      const rawDetail = parsed.detail;
      if (typeof rawDetail === "string") {
        return {
          detail: rawDetail.trim() || undefined,
          errorCode: topCode,
        };
      }
      if (isRecord(rawDetail)) {
        return {
          detail: firstNonEmptyString(rawDetail.message, rawDetail.error, rawDetail.detail),
          errorCode: firstNonEmptyString(rawDetail.code, rawDetail.error_code, rawDetail.reason, topCode),
        };
      }
      if (Array.isArray(rawDetail)) {
        const messages = rawDetail
          .map((item) => {
            if (typeof item === "string") return item.trim();
            if (!isRecord(item)) return "";
            const msg = firstNonEmptyString(item.msg, item.message);
            const loc = Array.isArray(item.loc)
              ? item.loc.map((part) => String(part)).filter((part) => part !== "body").join(".")
              : "";
            if (loc && msg) return `${loc}: ${msg}`;
            return msg ?? "";
          })
          .filter(Boolean);
        return {
          detail: messages.length > 0 ? messages.join("; ") : undefined,
          errorCode: topCode ?? "validation_error",
        };
      }
      const fallbackText = firstNonEmptyString(parsed.message, parsed.error);
      if (fallbackText || topCode) {
        return { detail: fallbackText, errorCode: topCode };
      }
      return {};
    }
  } catch {
    // Non-JSON plain-text error body.
  }

  return { detail: trimmed.slice(0, 600) };
}

export interface HttpErrorOptions {
  status: number;
  method: string;
  path: string;
  rawBody?: string;
}

/**
 * Structured HTTP transport error.
 *
 * Preserves the legacy `HTTP ${status}: ${rawBody}` message format for wire
 * compatibility while callers migrate off regex matching onto `httpStatusOf()`.
 */
export class HttpError extends Error {
  readonly status: number;
  readonly method: string;
  readonly path: string;
  readonly rawBody: string;
  readonly detail?: string;
  readonly errorCode?: string;

  constructor({ status, method, path, rawBody = "" }: HttpErrorOptions) {
    super(rawBody ? `HTTP ${status}: ${rawBody}` : `HTTP ${status}`);
    this.name = "HttpError";
    this.status = status;
    this.method = method;
    this.path = path;
    this.rawBody = rawBody;
    const parsed = parseHttpErrorBody(rawBody);
    this.detail = parsed.detail;
    this.errorCode = parsed.errorCode;
  }
}

// copy-allow: structured carrier fallback for legacy test doubles throwing plain Error("HTTP NNN: ...")
const LEGACY_HTTP_PREFIX_RE = /^HTTP\s+(\d{3})\b/;

/** Extract an HTTP status code from a structured `HttpError` (or legacy `HTTP NNN` Error). */
export function httpStatusOf(error: unknown): number | null {
  if (error instanceof HttpError) return error.status;
  if (error && typeof error === "object" && "status" in error) {
    const candidate = (error as { status?: unknown }).status;
    if (typeof candidate === "number" && Number.isInteger(candidate) && candidate >= 100 && candidate <= 599) {
      return candidate;
    }
  }
  if (error instanceof Error) {
    const match = LEGACY_HTTP_PREFIX_RE.exec(error.message.trim());
    if (match) return Number(match[1]);
  }
  return null;
}

/** True when `error` carries one of the given HTTP status codes. */
export function isHttpStatus(error: unknown, ...statuses: number[]): boolean {
  const status = httpStatusOf(error);
  return status !== null && statuses.includes(status);
}

/** True when an endpoint returned 404, 405, or 501 (older Core lacks the route). */
export function isRouteUnsupportedError(error: unknown): boolean {
  return isHttpStatus(error, 404, 405, 501);
}

/** Extract the parsed HTTP error body detail from a structured `HttpError` or legacy `HTTP NNN: body` Error. */
export function httpErrorDetailOf(error: unknown): string | undefined {
  if (error instanceof HttpError) return error.detail;
  if (error instanceof Error && httpStatusOf(error) !== null) {
    const colon = error.message.indexOf(":");
    if (colon !== -1) {
      return parseHttpErrorBody(error.message.slice(colon + 1)).detail;
    }
  }
  return undefined;
}
