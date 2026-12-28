import { runtime } from "./runtime";

declare global {
  interface Window {
    __HERMES_UI_SURFACE__?: string;
    __HERMES_AUTH_REQUIRED__?: boolean;
    __HERMES_BASE_PATH__?: string;
    __HERMES_INITIAL_PROFILE__?: string;
    __HERMES_DASHBOARD_PROFILE__?: string;
  }
}

export const GATEWAY_WS_BASE_PROTOCOL = "hermes-gateway-v1";
export const GATEWAY_WS_TICKET_PREFIX = "hermes-gateway-ticket.";
export const PLUGIN_WS_BASE_PROTOCOL = "hermes-plugin-v1";
export const PLUGIN_WS_TICKET_PREFIX = "hermes-plugin-ticket.";

export function isGatewayWebappSurface(): boolean {
  return typeof window !== "undefined" && window.__HERMES_UI_SURFACE__ === "webapp";
}

export function isWebappAuthRequired(): boolean {
  return typeof window !== "undefined" && window.__HERMES_AUTH_REQUIRED__ === true;
}

export function getWebappBasePath(): string {
  return normalizeWebappBasePath(typeof window !== "undefined" ? window.__HERMES_BASE_PATH__ : "");
}

// Aligns with Core `hermes_constants.PROFILE_ID_RE`: lowercase ASCII letters,
// digits, `-` or `_`, starting with letter/digit, max 64 chars (no dots `.`),
// and never the reserved `"current"` alias (case-insensitively) (#19).
const VALID_PROFILE_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
let activeWebappProfile: string | undefined;

export function normalizeWebappProfileName(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const normalized = raw.trim().toLowerCase();
  if (!normalized || normalized === "current") return undefined;
  return VALID_PROFILE_NAME_RE.test(normalized) ? normalized : undefined;
}

export function isValidWebappProfileName(raw: unknown): raw is string {
  return normalizeWebappProfileName(raw) !== undefined;
}

function readValidProfile(raw: unknown): string | undefined {
  return normalizeWebappProfileName(raw);
}

export function getWebappQueryProfile(): string | undefined {
  if (typeof window === "undefined") return undefined;
  try {
    const params = new URLSearchParams(window.location.search);
    return readValidProfile(params.get("profile"));
  } catch {
    return undefined;
  }
}

export function getWebappInitialProfile(): string | undefined {
  if (!isGatewayWebappSurface()) return undefined;
  return (
    getWebappQueryProfile() ||
    readValidProfile(window.__HERMES_INITIAL_PROFILE__) ||
    readValidProfile(window.__HERMES_DASHBOARD_PROFILE__) ||
    undefined
  );
}

/** Update the live active profile tracked by the browser Webapp surface after soft-switch (#19). */
export function setWebappActiveProfile(profile: string | null | undefined): void {
  activeWebappProfile = readValidProfile(profile);
}

/** Live profile for browser Webapp WS ticket minting (tracks soft-switches, falls back to initial). */
export function getWebappActiveProfile(): string | undefined {
  if (!isGatewayWebappSurface()) return undefined;
  return activeWebappProfile ?? getWebappInitialProfile();
}

export function resolveWebappApiUrl(path: string): string {
  const prefix = getWebappBasePath();
  const normalized = path.startsWith("/") ? path : `/${path}`;
  return prefix ? `${prefix}${normalized}` : normalized;
}

export type WebappSocketName =
  | "gateway"
  | "host-terminal"
  | "speak-stream"
  | "transcribe-stream"
  | "plugin";

/**
 * Normalize `window.__HERMES_BASE_PATH__` (reverse-proxy subpath prefix such as `/hermes`),
 * returning `""` for root mounts or a leading-slash path without trailing slash.
 */
export function normalizeWebappBasePath(raw: string | undefined | null): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed || trimmed === "/") return "";
  const withLeading = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return withLeading.replace(/\/+$/, "");
}

/**
 * Read the one-use launch handoff token Core's `/webapp/launch` page stores in `sessionStorage`
 * for unauthenticated loopback Webapp sessions. Matches Core `hermes_cli/web_routers/webapp.py`.
 */
export function readWebappLaunchSessionToken(): string | undefined {
  if (typeof window === "undefined") return undefined;
  try {
    const basePath = normalizeWebappBasePath(window.__HERMES_BASE_PATH__);
    const key = `hermes.webapp.session.v1:${JSON.stringify([window.location.origin, basePath])}`;
    const value = window.sessionStorage?.getItem(key)?.trim();
    return value || undefined;
  } catch {
    return undefined;
  }
}

export function buildGatewayWebappSubprotocols(ticket: string): string[] {
  return [GATEWAY_WS_BASE_PROTOCOL, `${GATEWAY_WS_TICKET_PREFIX}${ticket}`];
}

export function buildPluginWebappSubprotocols(ticket: string): string[] {
  return [PLUGIN_WS_BASE_PROTOCOL, `${PLUGIN_WS_TICKET_PREFIX}${ticket}`];
}

export async function connectWebappWithTicket(
  profile: string | undefined,
  hooks: {
    isClosed: () => boolean;
    dial: (protocols: string[]) => Promise<void>;
    onAuthDenied: () => void;
    onRetryableError: () => void;
  },
): Promise<void> {
  try {
    const { ticket } = await mintWebappSocketTicket("gateway", { profile });
    if (hooks.isClosed()) return;
    await hooks.dial(buildGatewayWebappSubprotocols(ticket));
  } catch (err) {
    const status = (err as { status?: number } | null)?.status;
    if (status === 401 || status === 403) {
      hooks.onAuthDenied();
    } else if (!hooks.isClosed()) {
      hooks.onRetryableError();
    }
    throw err;
  }
}

/**
 * Build a clean WebSocket URL targeting `/api/ws` under the current origin and reverse-proxy
 * base path with ZERO `?token=` query parameter.
 */
export function buildWebappWsTarget(path = "/api/ws"): string {
  const basePath = normalizeWebappBasePath(
    typeof window !== "undefined" ? window.__HERMES_BASE_PATH__ : "",
  );
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const url = new URL(`${basePath}${normalizedPath}`, window.location.href);
  url.protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  url.search = "";
  url.hash = "";
  return url.toString();
}

export class WebappSocketTicketError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "WebappSocketTicketError";
    this.status = status;
  }
}

const DEFAULT_TICKET_TIMEOUT_MS = 10_000;

/**
 * Mint one single-use browser WebSocket ticket via Core's `POST /api/webapp/socket-ticket`.
 * Uses same-origin HttpOnly cookies behind the auth gate, or the private launch-link session
 * token on an unauthenticated loopback Webapp listener.
 */
export async function mintWebappSocketTicket(
  socket: WebappSocketName,
  options?: {
    profile?: string | null;
    plugin?: string | null;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
  },
): Promise<{ ticket: string; ttlSeconds: number }> {
  const basePath = normalizeWebappBasePath(
    typeof window !== "undefined" ? window.__HERMES_BASE_PATH__ : "",
  );
  const params = new URLSearchParams({ socket });
  const profile = normalizeWebappProfileName(options?.profile);
  if (profile) {
    params.set("profile", profile);
  }
  const plugin = options?.plugin?.trim();
  if (plugin) {
    params.set("plugin", plugin);
  }

  const headers: Record<string, string> = {};
  if (!runtime.isAuthRequired()) {
    const token = runtime.getSessionToken();
    if (token) {
      headers["X-Hermes-Session-Token"] = token;
    }
  }

  const doFetch = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TICKET_TIMEOUT_MS;
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer =
    controller && timeoutMs > 0
      ? setTimeout(() => controller.abort(), timeoutMs)
      : null;

  // Keep the abort timer armed across BOTH response headers and body read
  // (`res.text()` / `res.json()`) so a stalled body cannot hang reconnect (#18).
  try {
    const res = await doFetch(`${basePath}/api/webapp/socket-ticket?${params.toString()}`, {
      method: "POST",
      credentials: "same-origin",
      headers,
      signal: controller?.signal,
    });

    if (!res.ok) {
      const body = await res.text().catch(() => "");
      handleWebappUnauthenticatedResponse(res.status, body);
      throw new WebappSocketTicketError(
        `Webapp socket ticket failed (HTTP ${res.status}): ${body}`,
        res.status,
      );
    }

    const payload = (await res.json()) as { ticket?: unknown; ttl_seconds?: unknown };
    if (typeof payload.ticket !== "string" || !payload.ticket.trim()) {
      throw new WebappSocketTicketError("Webapp socket ticket response missing ticket");
    }
    return {
      ticket: payload.ticket,
      ttlSeconds: typeof payload.ttl_seconds === "number" ? payload.ttl_seconds : 30,
    };
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

/** Validate that a server-supplied `login_url` is a safe same-origin relative path. */
export function resolveSafeLoginUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return null;
  if (/[\r\n\0]/.test(trimmed)) return null;
  return trimmed;
}

let loginRedirectInFlight = false;

/**
 * When running as the gateway-served Webapp behind the auth gate, redirect expired or
 * unauthenticated 401 API responses cleanly to Core's server-rendered `/login` page.
 */
export function handleWebappUnauthenticatedResponse(
  status: number,
  bodyText: string,
  navigate: (url: string) => void = (url) => window.location.assign(url),
): boolean {
  if (status !== 401) return false;
  if (!runtime.isGatewayWebapp() || !runtime.isAuthRequired()) return false;
  if (loginRedirectInFlight) return true;

  let loginUrl: string | null = null;
  try {
    const parsed = JSON.parse(bodyText) as { error?: unknown; login_url?: unknown };
    if (parsed.error === "unauthenticated" || parsed.error === "session_expired") {
      loginUrl = resolveSafeLoginUrl(parsed.login_url);
    }
  } catch {
    // Non-JSON 401 falls back to /login under basePath below.
  }

  const target = loginUrl ?? `${runtime.getBasePath()}/login`;
  loginRedirectInFlight = true;
  navigate(target);
  return true;
}

export function __resetWebappAuthRedirectForTests(): void {
  loginRedirectInFlight = false;
  activeWebappProfile = undefined;
}
