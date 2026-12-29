import { fetchJSON, postJSON } from "./transport";

export type WebappAccessMode = "lan" | "public";

export interface WebappGatewayRuntimeState {
  state: "serving" | "starting" | "off" | "unavailable" | "stopped" | "unknown" | string;
  url?: string | null;
  reason?: string | null;
  bind_host?: string | null;
  public_url?: string | null;
  auth_required?: boolean;
  auth_providers?: string[];
  auth_verified?: boolean;
  multi_account_sign_in?: string[];
}

export interface WebappAccessStatus {
  enabled: boolean;
  mode: "lan" | "public" | "local" | null;
  port: number;
  gateway: WebappGatewayRuntimeState;
  lan_address: string | null;
  public_url: string;
  nous_signed_in: boolean;
  basic_auth_configured?: boolean;
  basic_auth_username?: string;
  managed_by_desktop?: boolean;
  restart_started?: boolean;
  restart_required?: boolean;
  restart_error?: string | null;
  restart_busy?: boolean;
  revoked?: {
    signed_out: boolean;
    serving: boolean;
    sign_in_gate: boolean;
    connections_closed: number;
  };
}

export interface StartWebappAccessInput {
  mode: WebappAccessMode;
  authMode?: "basic" | "nous";
  publicUrl?: string;
  port?: number;
  username?: string;
  password?: string;
  skipRestart?: boolean;
}

export interface SetWebappPasswordInput {
  username: string;
  password: string;
  rotateSessions?: boolean;
}

export async function fetchWebappAccessStatus(): Promise<WebappAccessStatus> {
  return fetchJSON<WebappAccessStatus>("/api/webapp-access/status");
}

export async function startWebappAccess(
  input: StartWebappAccessInput,
): Promise<WebappAccessStatus> {
  return postJSON<WebappAccessStatus>("/api/webapp-access/start?profile=default", {
    mode: input.mode,
    auth_mode: input.authMode ?? "basic",
    ...(input.publicUrl ? { public_url: input.publicUrl } : {}),
    ...(typeof input.port === "number" ? { port: input.port } : {}),
    ...(input.username ? { username: input.username } : {}),
    ...(input.password ? { password: input.password } : {}),
    skip_restart: input.skipRestart ?? true,
  });
}

export async function stopWebappAccess(options?: {
  skipRestart?: boolean;
  revokeSessions?: boolean;
}): Promise<WebappAccessStatus> {
  return postJSON<WebappAccessStatus>("/api/webapp-access/stop?profile=default", {
    skip_restart: options?.skipRestart ?? true,
    revoke_sessions: options?.revokeSessions ?? true,
  });
}

export async function setWebappAccessPassword(
  input: SetWebappPasswordInput,
): Promise<WebappAccessStatus & { ok: boolean }> {
  return postJSON<WebappAccessStatus & { ok: boolean }>(
    "/api/webapp-access/password?profile=default",
    {
      username: input.username,
      password: input.password,
      rotate_sessions: input.rotateSessions ?? true,
    },
  );
}

export async function signOutWebappAccess(): Promise<WebappAccessStatus & { ok: boolean }> {
  return postJSON<WebappAccessStatus & { ok: boolean }>(
    "/api/webapp-access/sign-out?profile=default",
    {},
  );
}

export async function resetWebappAccess(options?: {
  skipRestart?: boolean;
}): Promise<WebappAccessStatus & { ok: boolean }> {
  return postJSON<WebappAccessStatus & { ok: boolean }>(
    "/api/webapp-access/reset?profile=default",
    { skip_restart: options?.skipRestart ?? true },
  );
}

function effectiveUrlPort(parsed: URL): number {
  if (parsed.port) return Number(parsed.port);
  if (parsed.protocol === "https:") return 443;
  if (parsed.protocol === "http:") return 80;
  return Number.NaN;
}

function isLoopbackBindHost(raw: string): boolean {
  const host = raw.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return false;
  return (
    host === "127.0.0.1" ||
    host === "::1" ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.startsWith("127.")
  );
}

function normalizeShareablePublicUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    // Relative `./assets/...` references in the CN Webapp bundle resolve under
    // the parent directory when a subpath root lacks a trailing slash (`/hermes`
    // -> `/assets/...`). Ensure shareable subpath URLs carry a trailing `/`.
    if (parsed.pathname && parsed.pathname !== "/" && !parsed.pathname.endsWith("/")) {
      parsed.pathname = `${parsed.pathname}/`;
      return parsed.toString();
    }
  } catch {
    return trimmed;
  }
  return trimmed;
}

/**
 * Verify that the live Gateway listener actually serves the configured remote Webapp
 * with sign-in gate active and the expected provider loaded (never trusting config.yaml alone).
 */
export function verifyWebappServing(
  status: WebappAccessStatus | null | undefined,
  expectedProvider: "basic" | "nous" = "basic",
): boolean {
  if (!status || typeof status !== "object" || !status.enabled) return false;
  if (status.restart_required === true) return false;
  // Remote web access must explicitly be in a remote mode (`lan` or `public`);
  // never treat `local` or `null` modes as verified remote serving (#12).
  if (status.mode !== "lan" && status.mode !== "public") return false;
  const gateway = status.gateway;
  if (!gateway || typeof gateway !== "object") return false;
  if (gateway.state !== "serving" || typeof gateway.url !== "string" || !gateway.url) return false;
  try {
    const parsedPort = effectiveUrlPort(new URL(gateway.url));
    if (parsedPort !== status.port) return false;
  } catch {
    return false;
  }
  // Verify the live listener's bind_host and public_url actually match the
  // configured mode so a failed same-port `lan -> public` restart never shows
  // the new public URL over an old 0.0.0.0 LAN listener (#12).
  const liveBindHost = typeof gateway.bind_host === "string" ? gateway.bind_host.trim() : "";
  if (liveBindHost) {
    if (status.mode === "lan" && isLoopbackBindHost(liveBindHost)) return false;
    if (status.mode === "public" && !isLoopbackBindHost(liveBindHost)) return false;
  }
  if (typeof gateway.public_url === "string") {
    const livePub = gateway.public_url.trim().replace(/\/+$/, "");
    const cfgPub = (typeof status.public_url === "string" ? status.public_url : "").trim().replace(/\/+$/, "");
    if (status.mode === "public" && livePub !== cfgPub) return false;
    if (status.mode === "lan" && livePub !== "") return false;
  }
  // Fail closed (#12): never report LAN/public serving live unless Core
  // explicitly verified runtime auth is active with the expected provider.
  if (gateway.auth_verified === false) return false;
  if (gateway.auth_required !== true) return false;
  if (
    !Array.isArray(gateway.auth_providers) ||
    !gateway.auth_providers.includes(expectedProvider)
  ) {
    return false;
  }
  return true;
}

export function verifyWebappStopped(status: WebappAccessStatus | null | undefined): boolean {
  if (!status || typeof status !== "object" || status.enabled) return false;
  const state = status.gateway && typeof status.gateway === "object" ? status.gateway.state : null;
  // Fail closed (#12): `starting`, `unavailable`, `unknown`, or `serving` are NOT stopped.
  return state === "off" || state === "stopped";
}

export function resolveLiveWebappUrl(
  status: WebappAccessStatus | null | undefined,
): string | null {
  if (!status || !verifyWebappServing(status)) return null;
  if (status.mode === "public" && status.public_url) {
    return normalizeShareablePublicUrl(status.public_url);
  }
  if (status.mode === "lan" && status.lan_address) {
    return status.port === 80
      ? `http://${status.lan_address}`
      : `http://${status.lan_address}:${status.port}`;
  }
  return status.gateway.url ?? null;
}

export function extractApiErrorMessage(error: unknown, fallback: string): string {
  if (!(error instanceof Error)) return fallback;
  const raw = error.message;
  const jsonStart = raw.indexOf("{");
  if (jsonStart !== -1) {
    try {
      const parsed = JSON.parse(raw.slice(jsonStart)) as { detail?: unknown; error?: unknown };
      if (typeof parsed.detail === "string" && parsed.detail.trim()) return parsed.detail.trim();
      if (typeof parsed.error === "string" && parsed.error.trim()) return parsed.error.trim();
    } catch {
      // Fall through to raw message.
    }
  }
  return raw || fallback;
}
