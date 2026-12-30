import { describe, expect, it, vi } from "vitest";
import {
  CoreNetworkProxyProbeRequest,
  CoreNetworkProxyProbeResult,
  CoreNetworkProxyStatus,
  NETWORK_PROXY_PROBE_PATH,
  NETWORK_PROXY_STATUS_PATH,
  getNetworkProxyStatus,
  isNetworkProxyRouteUnsupportedError,
  probeNetworkProxy,
} from "./network-proxy-api";

describe("Core network proxy API protocol contracts", () => {
  it("parses valid GET /api/network-proxy/status payload including aiohttp empty array and conflicts", () => {
    const parsed = CoreNetworkProxyStatus.parse({
      managedVersion: "3",
      mode: "manual",
      effectiveScheme: "socks5h",
      stackCapabilities: {
        httpx: ["http", "https", "socks5", "socks5h"],
        requests: ["http", "https", "socks5", "socks5h"],
        ddgs: ["http", "https", "socks5", "socks5h"],
        aiohttp: [],
        mcpHttp: ["http", "https", "socks5", "socks5h"],
      },
      conflicts: [
        { key: "HTTP_PROXY", source: "dotenv" },
        { key: "DDGS_PROXY", source: "environment" },
      ],
      loopbackEnforced: true,
    });

    expect(parsed.managedVersion).toBe("3");
    expect(parsed.mode).toBe("manual");
    expect(parsed.effectiveScheme).toBe("socks5h");
    expect(parsed.stackCapabilities.aiohttp).toEqual([]);
    expect(parsed.stackCapabilities.httpx).toEqual(["http", "https", "socks5", "socks5h"]);
    expect(parsed.conflicts).toHaveLength(2);
    expect(parsed.loopbackEnforced).toBe(true);
  });

  it("validates strict probe request whitelist and rejects arbitrary URLs or extra fields", () => {
    expect(CoreNetworkProxyProbeRequest.parse({ target: "duckduckgo" })).toEqual({
      target: "duckduckgo",
    });
    expect(CoreNetworkProxyProbeRequest.parse({ target: "xai" })).toEqual({ target: "xai" });
    expect(() =>
      CoreNetworkProxyProbeRequest.parse({ target: "https://example.com" }),
    ).toThrow();
    expect(() =>
      CoreNetworkProxyProbeRequest.parse({ target: "duckduckgo", extra: true }),
    ).toThrow();
  });

  it("parses all 9 probe result statuses", () => {
    const statuses = [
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

    for (const status of statuses) {
      const result = CoreNetworkProxyProbeResult.parse({
        target: "duckduckgo",
        route: status === "conflict_blocked" ? "none" : "proxy",
        status,
        elapsedMs: 42,
        ...(status === "target_responded_auth_or_limit" ? { httpStatus: 429 } : {}),
      });
      expect(result.status).toBe(status);
    }
  });

  it("degrades silently to null on legacy Core 404/405 in getNetworkProxyStatus", async () => {
    expect(isNetworkProxyRouteUnsupportedError(new Error("HTTP 404: Not Found"))).toBe(true);
    expect(isNetworkProxyRouteUnsupportedError(new Error("HTTP 405: Method Not Allowed"))).toBe(true);
    expect(isNetworkProxyRouteUnsupportedError(new Error("HTTP 500: Internal Error"))).toBe(false);

    const transport404 = {
      fetchJSON: vi.fn().mockRejectedValue(new Error("HTTP 404: Not Found")),
    };
    await expect(getNetworkProxyStatus(transport404)).resolves.toBeNull();
    expect(transport404.fetchJSON).toHaveBeenCalledWith(NETWORK_PROXY_STATUS_PATH, {
      method: "GET",
      signal: undefined,
    });

    const transport405 = {
      fetchJSON: vi.fn().mockRejectedValue(new Error("HTTP 405: Method Not Allowed")),
    };
    await expect(getNetworkProxyStatus(transport405)).resolves.toBeNull();

    const transport500 = {
      fetchJSON: vi.fn().mockRejectedValue(new Error("HTTP 500: Internal Error")),
    };
    await expect(getNetworkProxyStatus(transport500)).rejects.toThrow("HTTP 500");

    const transportMalformed = {
      fetchJSON: vi.fn().mockResolvedValue({}),
    };
    await expect(getNetworkProxyStatus(transportMalformed)).resolves.toBeNull();
  });

  it("silently degrades to null on malformed 200 payload even when transport invokes parser (P2-3)", async () => {
    const realisticTransport = {
      fetchJSON: vi.fn(async (_path, _init, parser) => {
        const raw = { unexpected: "legacy-non-proxy-payload" };
        return parser ? parser.parse(raw) : raw;
      }),
    };

    await expect(getNetworkProxyStatus(realisticTransport)).resolves.toBeNull();
  });

  it("sends strictly validated JSON body in probeNetworkProxy", async () => {
    const mockResult = {
      target: "xai" as const,
      route: "proxy" as const,
      status: "target_responded_auth_or_limit" as const,
      elapsedMs: 128,
      httpStatus: 401,
    };
    const transport = {
      fetchJSON: vi.fn().mockResolvedValue(mockResult),
    };

    const result = await probeNetworkProxy(transport, { target: "xai" });
    expect(result).toEqual(mockResult);
    expect(transport.fetchJSON).toHaveBeenCalledWith(
      NETWORK_PROXY_PROBE_PATH,
      {
        method: "POST",
        body: JSON.stringify({ target: "xai" }),
        signal: undefined,
      },
      CoreNetworkProxyProbeResult,
    );
  });
});
