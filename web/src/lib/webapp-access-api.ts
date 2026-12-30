import { fetchJSON, postJSON } from "./transport";
import { recordFeatureUsed } from "./telemetry-features";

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

let lastKnownWebappAccessStatus: WebappAccessStatus | null = null;

function rememberWebappAccessStatus<T extends WebappAccessStatus>(status: T): T {
  lastKnownWebappAccessStatus = status;
  return status;
}

/** Read-only cache of the latest already-fetched Webapp access status (zero extra network calls). */
export function getLastKnownWebappAccessStatus(): WebappAccessStatus | null {
  return lastKnownWebappAccessStatus;
}

export function __resetWebappAccessStatusForTests(): void {
  lastKnownWebappAccessStatus = null;
}

export async function fetchWebappAccessStatus(): Promise<WebappAccessStatus> {
  return rememberWebappAccessStatus(await fetchJSON<WebappAccessStatus>("/api/webapp-access/status"));
}

export async function startWebappAccess(
  input: StartWebappAccessInput,
): Promise<WebappAccessStatus> {
  const result = rememberWebappAccessStatus(await postJSON<WebappAccessStatus>("/api/webapp-access/start?profile=default", {
    mode: input.mode,
    auth_mode: input.authMode ?? "basic",
    ...(input.publicUrl ? { public_url: input.publicUrl } : {}),
    ...(typeof input.port === "number" ? { port: input.port } : {}),
    ...(input.username ? { username: input.username } : {}),
    ...(input.password ? { password: input.password } : {}),
    skip_restart: input.skipRestart ?? true,
  }));
  recordFeatureUsed("mobile_web_access");
  return result;
}

export async function stopWebappAccess(options?: {
  skipRestart?: boolean;
  revokeSessions?: boolean;
}): Promise<WebappAccessStatus> {
  return rememberWebappAccessStatus(await postJSON<WebappAccessStatus>("/api/webapp-access/stop?profile=default", {
    skip_restart: options?.skipRestart ?? true,
    revoke_sessions: options?.revokeSessions ?? true,
  }));
}

export async function setWebappAccessPassword(
  input: SetWebappPasswordInput,
): Promise<WebappAccessStatus & { ok: boolean }> {
  return rememberWebappAccessStatus(await postJSON<WebappAccessStatus & { ok: boolean }>(
    "/api/webapp-access/password?profile=default",
    {
      username: input.username,
      password: input.password,
      rotate_sessions: input.rotateSessions ?? true,
    },
  ));
}

export async function signOutWebappAccess(): Promise<WebappAccessStatus & { ok: boolean }> {
  return rememberWebappAccessStatus(await postJSON<WebappAccessStatus & { ok: boolean }>(
    "/api/webapp-access/sign-out?profile=default",
    {},
  ));
}

export async function resetWebappAccess(options?: {
  skipRestart?: boolean;
}): Promise<WebappAccessStatus & { ok: boolean }> {
  return rememberWebappAccessStatus(await postJSON<WebappAccessStatus & { ok: boolean }>(
    "/api/webapp-access/reset?profile=default",
    { skip_restart: options?.skipRestart ?? true },
  ));
}

function effectiveUrlPort(parsed: URL): number {
  if (parsed.port) return Number(parsed.port);
  if (parsed.protocol === "https:") return 443;
  if (parsed.protocol === "http:") return 80;
  return Number.NaN;
}

function normalizeHostToken(raw: string): string {
  const noBrackets = raw.trim().toLowerCase().replace(/^\[|\]$/g, "");
  const noZone = noBrackets.split("%", 1)[0] ?? "";
  return noZone.replace(/\.+$/, "");
}

function parseIpv4Octets(host: string): [number, number, number, number] | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const value = Number(part);
    if (!Number.isInteger(value) || value < 0 || value > 255) return null;
    octets.push(value);
  }
  return [octets[0]!, octets[1]!, octets[2]!, octets[3]!];
}

function parseIpv6Groups(host: string): number[] | null {
  if (!host.includes(":")) return null;
  const halves = host.split("::");
  if (halves.length > 2) return null;

  const parseSegment = (segment: string): number[] | null => {
    if (!segment) return [];
    const tokens = segment.split(":");
    const groups: number[] = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i]!;
      if (i === tokens.length - 1 && token.includes(".")) {
        const octets = parseIpv4Octets(token);
        if (!octets) return null;
        groups.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/i.test(token)) return null;
        groups.push(parseInt(token, 16));
      }
    }
    return groups;
  };

  const left = parseSegment(halves[0]!);
  if (!left) return null;
  if (halves.length === 1) {
    return left.length === 8 ? left : null;
  }
  const right = parseSegment(halves[1]!);
  if (!right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...Array<number>(missing).fill(0), ...right];
}

function embeddedIpv4FirstOctet(groups: readonly number[]): number | null {
  const isV4Mapped =
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0xffff;
  const isV4Translated =
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0xffff &&
    groups[5] === 0;
  const isV4Compatible =
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0 &&
    (groups[6] !== 0 || (groups[7] !== 0 && groups[7] !== 1));
  if (!isV4Mapped && !isV4Translated && !isV4Compatible) return null;
  return (groups[6]! >> 8) & 0xff;
}

function isLoopbackBindHost(raw: string): boolean {
  const host = normalizeHostToken(raw);
  if (!host) return false;
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  const ipv4 = parseIpv4Octets(host);
  if (ipv4) return ipv4[0] === 127;
  if (host.startsWith("127.")) return true;
  const ipv6 = parseIpv6Groups(host);
  if (ipv6) {
    const isIpv6Loopback = ipv6.slice(0, 7).every((g) => g === 0) && ipv6[7] === 1;
    if (isIpv6Loopback) return true;
    return embeddedIpv4FirstOctet(ipv6) === 127;
  }
  return false;
}

/**
 * True for any loopback or unspecified host (including trailing-dot DNS root
 * `localhost.`, IPv4 `127.0.0.0/8` & `0.0.0.0/8`, IPv6 `::1` & `::`, and
 * IPv4-mapped/translated/compatible IPv6 forms such as `::ffff:7f00:1`,
 * `::ffff:127.0.0.1`, `::ffff:0:0`, `::ffff:0.0.0.0`).
 */
export function isLoopbackOrUnspecifiedHost(raw: string): boolean {
  const host = normalizeHostToken(raw);
  if (!host) return true;
  if (isLoopbackBindHost(host)) return true;
  const ipv4 = parseIpv4Octets(host);
  if (ipv4) return ipv4[0] === 0;
  if (host === "0.0.0.0" || host.startsWith("0.")) return true;
  const ipv6 = parseIpv6Groups(host);
  if (ipv6) {
    if (ipv6.every((g) => g === 0)) return true;
    const firstOctet = embeddedIpv4FirstOctet(ipv6);
    if (firstOctet === 0 || firstOctet === 127) return true;
  }
  return false;
}

function formatHostForUrl(rawHost: string): string {
  const trimmed = rawHost.trim().replace(/^\[|\]$/g, "");
  return trimmed.includes(":") ? `[${trimmed}]` : trimmed;
}

export type ShareableWebappUrlIssue =
  | "none"
  | "lan-missing"
  | "public-non-https"
  | "restart-required"
  | "malformed"
  | "unverified"
  | "disabled";

export interface ShareableWebappUrlResolution {
  url: string | null;
  isLiveServing: boolean;
  isHttps: boolean;
  isLanHttp: boolean;
  issue: ShareableWebappUrlIssue;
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

/**
 * Resolve a phone/remote-shareable URL without ever falling back to local
 * loopback or unspecified addresses (`127.0.0.1`, `localhost.`, `[::ffff:7f00:1]`,
 * `0.0.0.0`, `::`, etc.). Enforces non-loopback `https://` for `public` mode
 * and a concrete non-loopback `lan_address` for `lan` mode.
 */
export function resolveShareableWebappUrl(
  status: WebappAccessStatus | null | undefined,
  options: { fetchError?: string | null; expectedProvider?: "basic" | "nous" } = {},
): ShareableWebappUrlResolution {
  const { fetchError = null, expectedProvider = "basic" } = options;
  if (fetchError === "malformed_response") {
    return { url: null, isLiveServing: false, isHttps: false, isLanHttp: false, issue: "malformed" };
  }
  if (
    !status ||
    typeof status !== "object" ||
    !status.gateway ||
    typeof status.gateway !== "object"
  ) {
    return {
      url: null,
      isLiveServing: false,
      isHttps: false,
      isLanHttp: false,
      issue: fetchError ? "unverified" : "disabled",
    };
  }
  if (status.restart_required === true) {
    return {
      url: null,
      isLiveServing: false,
      isHttps: false,
      isLanHttp: false,
      issue: "restart-required",
    };
  }
  if (!verifyWebappServing(status, expectedProvider)) {
    return {
      url: null,
      isLiveServing: false,
      isHttps: false,
      isLanHttp: false,
      issue: status.enabled ? "unverified" : "disabled",
    };
  }

  if (status.mode === "public") {
    const rawPublic = typeof status.public_url === "string" ? status.public_url.trim() : "";
    try {
      const parsed = new URL(rawPublic);
      if (parsed.protocol !== "https:" || isLoopbackOrUnspecifiedHost(parsed.hostname)) {
        return {
          url: null,
          isLiveServing: true,
          isHttps: false,
          isLanHttp: false,
          issue: "public-non-https",
        };
      }
      return {
        url: normalizeShareablePublicUrl(rawPublic),
        isLiveServing: true,
        isHttps: true,
        isLanHttp: false,
        issue: "none",
      };
    } catch {
      return {
        url: null,
        isLiveServing: true,
        isHttps: false,
        isLanHttp: false,
        issue: "public-non-https",
      };
    }
  }

  if (status.mode === "lan") {
    const rawLan = typeof status.lan_address === "string" ? status.lan_address.trim() : "";
    if (!rawLan || isLoopbackOrUnspecifiedHost(rawLan)) {
      return {
        url: null,
        isLiveServing: true,
        isHttps: false,
        isLanHttp: false,
        issue: "lan-missing",
      };
    }
    const hostPart = formatHostForUrl(rawLan);
    const candidate = status.port === 80 ? `http://${hostPart}` : `http://${hostPart}:${status.port}`;
    try {
      const parsed = new URL(candidate);
      if (
        parsed.protocol !== "http:" ||
        parsed.username ||
        parsed.password ||
        parsed.pathname !== "/" ||
        parsed.search ||
        parsed.hash ||
        isLoopbackOrUnspecifiedHost(parsed.hostname)
      ) {
        return {
          url: null,
          isLiveServing: true,
          isHttps: false,
          isLanHttp: false,
          issue: "lan-missing",
        };
      }
      return {
        url: candidate,
        isLiveServing: true,
        isHttps: false,
        isLanHttp: true,
        issue: "none",
      };
    } catch {
      return {
        url: null,
        isLiveServing: true,
        isHttps: false,
        isLanHttp: false,
        issue: "lan-missing",
      };
    }
  }

  return { url: null, isLiveServing: false, isHttps: false, isLanHttp: false, issue: "disabled" };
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
