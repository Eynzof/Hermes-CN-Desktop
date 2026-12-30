import { z } from "zod";

// Hermes Core global network proxy read-only status & fixed-target probe contracts.
// Ground truth: hermes_cli/web_routers/network_proxy.py & agent/network_proxy.py.

export const NETWORK_PROXY_STATUS_PATH = "/api/network-proxy/status" as const;
export const NETWORK_PROXY_PROBE_PATH = "/api/network-proxy/probe" as const;

export const NETWORK_PROXY_PROTOCOLS = ["http", "https", "socks5", "socks5h"] as const;
export const NetworkProxyProtocol = z.enum(NETWORK_PROXY_PROTOCOLS);
export type NetworkProxyProtocol = z.infer<typeof NetworkProxyProtocol>;

export const NETWORK_PROXY_MODES = ["system", "manual", "direct"] as const;
export const NetworkProxyMode = z.enum(NETWORK_PROXY_MODES);
export type NetworkProxyMode = z.infer<typeof NetworkProxyMode>;

export const NETWORK_PROXY_PROBE_TARGETS = ["duckduckgo", "xai"] as const;
export const NetworkProxyProbeTarget = z.enum(NETWORK_PROXY_PROBE_TARGETS);
export type NetworkProxyProbeTarget = z.infer<typeof NetworkProxyProbeTarget>;

export const NETWORK_PROXY_PROBE_ROUTES = ["direct", "proxy", "none"] as const;
export const NetworkProxyProbeRoute = z.enum(NETWORK_PROXY_PROBE_ROUTES);
export type NetworkProxyProbeRoute = z.infer<typeof NetworkProxyProbeRoute>;

export const NETWORK_PROXY_PROBE_STATUSES = [
  "ok",
  "target_responded_auth_or_limit",
  "proxy_unreachable",
  "protocol_mismatch",
  "proxy_auth_required",
  "tls_error",
  "timeout",
  "bypassed_direct",
  "conflict_blocked",
] as const;
export const NetworkProxyProbeStatus = z.enum(NETWORK_PROXY_PROBE_STATUSES);
export type NetworkProxyProbeStatus = z.infer<typeof NetworkProxyProbeStatus>;

export const KNOWN_CORE_NETWORK_PROXY_CONFLICT_SOURCES = [
  "admin",
  "dotenv",
  "environment",
  "security",
] as const;
export const CoreNetworkProxyConflictSource = z.union([
  z.enum(KNOWN_CORE_NETWORK_PROXY_CONFLICT_SOURCES),
  z.string(),
]);
export type CoreNetworkProxyConflictSource = z.infer<typeof CoreNetworkProxyConflictSource>;

export const CoreNetworkProxyConflict = z
  .object({
    key: z.string(),
    source: CoreNetworkProxyConflictSource,
  })
  .passthrough();
export type CoreNetworkProxyConflict = z.infer<typeof CoreNetworkProxyConflict>;

export const CoreNetworkProxyStackCapabilities = z
  .object({
    httpx: z.array(NetworkProxyProtocol).default([]),
    requests: z.array(NetworkProxyProtocol).default([]),
    ddgs: z.array(NetworkProxyProtocol).default([]),
    aiohttp: z.array(NetworkProxyProtocol).default([]),
    mcpHttp: z.array(NetworkProxyProtocol).default([]),
  })
  .passthrough();
export type CoreNetworkProxyStackCapabilities = z.infer<typeof CoreNetworkProxyStackCapabilities>;

export const CoreNetworkProxyStatus = z
  .object({
    managedVersion: z.string().nullable().default(null),
    mode: NetworkProxyMode,
    effectiveScheme: NetworkProxyProtocol.nullable().default(null),
    stackCapabilities: CoreNetworkProxyStackCapabilities,
    conflicts: z.array(CoreNetworkProxyConflict).default([]),
    loopbackEnforced: z.boolean().default(true),
  })
  .passthrough();
export type CoreNetworkProxyStatus = z.infer<typeof CoreNetworkProxyStatus>;

export const CoreNetworkProxyProbeRequest = z
  .object({
    target: NetworkProxyProbeTarget,
  })
  .strict();
export type CoreNetworkProxyProbeRequest = z.infer<typeof CoreNetworkProxyProbeRequest>;

export const CoreNetworkProxyProbeResult = z
  .object({
    target: NetworkProxyProbeTarget,
    route: NetworkProxyProbeRoute,
    status: NetworkProxyProbeStatus,
    elapsedMs: z.number().nonnegative(),
    httpStatus: z.number().int().min(100).max(599).optional(),
  })
  .passthrough();
export type CoreNetworkProxyProbeResult = z.infer<typeof CoreNetworkProxyProbeResult>;

export interface NetworkProxyParser<T> {
  parse(value: unknown): T;
}

export interface NetworkProxyJsonTransport {
  fetchJSON<T>(
    path: string,
    init?: { method?: string; body?: string; signal?: AbortSignal },
    parser?: NetworkProxyParser<T>,
  ): Promise<T>;
}

/**
 * Older Core releases (e.g. cn.17) do not expose `/api/network-proxy/*` and
 * respond with HTTP 404 or 405. Detect those cleanly for silent degradation.
 */
export function isNetworkProxyRouteUnsupportedError(error: unknown): boolean {
  if (!error) return false;
  if (typeof error === "object" && "status" in error) {
    const status = (error as { status?: unknown }).status;
    if (status === 404 || status === 405) return true;
  }
  const message = error instanceof Error ? error.message : String(error);
  return /\bHTTP\s+(?:404|405)\b/i.test(message);
}

/**
 * Fetch Core's read-only network proxy status & per-stack capabilities.
 * Returns `null` when connected to an older Core that returns 404/405.
 */
export async function getNetworkProxyStatus(
  transport: NetworkProxyJsonTransport,
  options?: { signal?: AbortSignal },
): Promise<CoreNetworkProxyStatus | null> {
  try {
    // Omit the throwing parser argument so incompatible or malformed 200
    // payloads degrade silently to null through safeParse instead of throwing.
    const raw = await transport.fetchJSON<unknown>(NETWORK_PROXY_STATUS_PATH, {
      method: "GET",
      signal: options?.signal,
    });
    const parsed = CoreNetworkProxyStatus.safeParse(raw);
    return parsed.success ? parsed.data : null;
  } catch (error) {
    if (isNetworkProxyRouteUnsupportedError(error)) {
      return null;
    }
    throw error;
  }
}

/**
 * Run a Core-side fixed-target probe (`duckduckgo` or `xai`).
 */
export async function probeNetworkProxy(
  transport: NetworkProxyJsonTransport,
  request: CoreNetworkProxyProbeRequest,
  options?: { signal?: AbortSignal },
): Promise<CoreNetworkProxyProbeResult> {
  const validated = CoreNetworkProxyProbeRequest.parse(request);
  return transport.fetchJSON(
    NETWORK_PROXY_PROBE_PATH,
    {
      method: "POST",
      body: JSON.stringify(validated),
      signal: options?.signal,
    },
    CoreNetworkProxyProbeResult,
  );
}
