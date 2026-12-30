// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NetworkProxyConfig, NetworkProxyStatus } from "@/lib/tauri-bridge";
import { useNetworkProxy } from "./use-network-proxy";

const transportMocks = vi.hoisted(() => ({
  fetchJSON: vi.fn(),
}));

const runtimeState = vi.hoisted(() => ({
  platform: "tauri" as "tauri" | "web",
  connectionMode: "managed" as "managed" | "local" | "remote",
  backendReady: true,
  refreshGatewayUrl: vi.fn().mockResolvedValue("ws://127.0.0.1:9120/api/ws"),
}));

vi.mock("@/lib/transport", () => ({
  fetchJSON: (...args: unknown[]) => transportMocks.fetchJSON(...args),
}));

vi.mock("@/lib/runtime", () => ({
  runtime: {
    get platform() {
      return runtimeState.platform;
    },
    getConnectionMode: () => runtimeState.connectionMode,
    isBackendReady: () => runtimeState.backendReady,
    isRemote: () => runtimeState.connectionMode === "remote",
    isLocalConnection: () => runtimeState.connectionMode === "local",
    isManaged: () => runtimeState.connectionMode === "managed",
    isGatewayWebapp: () => false,
    refreshGatewayUrl: () => runtimeState.refreshGatewayUrl(),
  },
}));

function makeDesktopStatus(overrides: Partial<NetworkProxyStatus> = {}): NetworkProxyStatus {
  return {
    config: {
      schemaVersion: 1,
      mode: "system",
      manual: {
        scheme: "http",
        host: "127.0.0.1",
        port: 7890,
        credentialRef: null,
      },
      bypass: [],
    },
    savedVersion: 1,
    desktopVersion: 1,
    system: {
      source: "macos",
      configured: true,
      scheme: "http",
      pacOrComplex: false,
    },
    conflicts: [],
    managed: true,
    gatewayRunning: true,
    gatewayVersion: 1,
    gatewayRestartRequired: false,
    gatewayError: null,
    excludedTransports: ["tauriUpdater", "webView", "remoteGateway", "webSocket"],
    ...overrides,
  };
}

function makeManualConfig(): NetworkProxyConfig {
  return {
    schemaVersion: 1,
    mode: "manual",
    manual: {
      scheme: "http",
      host: "127.0.0.1",
      port: 7897,
      credentialRef: null,
    },
    bypass: [".corp.local"],
  };
}

function installDesktopBridge(overrides: Record<string, unknown> = {}) {
  const bridge = {
    windowType: "tauri" as const,
    proxyGetStatus: vi.fn().mockResolvedValue(makeDesktopStatus()),
    proxyTestDraft: vi.fn().mockResolvedValue({
      target: "duckduckgo",
      status: "ok",
      elapsedMs: 65,
      route: "proxy",
      httpStatus: 200,
    }),
    proxySaveConfig: vi.fn().mockResolvedValue(
      makeDesktopStatus({
        config: makeManualConfig(),
        savedVersion: 2,
        desktopVersion: 2,
        gatewayVersion: 1,
        gatewayRestartRequired: true,
      }),
    ),
    proxyResetToSystem: vi.fn().mockResolvedValue(makeDesktopStatus({ savedVersion: 3, desktopVersion: 3 })),
    ...overrides,
  };
  (window as any).hermesDesktop = bridge;
  return bridge;
}

beforeEach(() => {
  runtimeState.platform = "tauri";
  runtimeState.connectionMode = "managed";
  runtimeState.backendReady = true;
  runtimeState.refreshGatewayUrl.mockClear();
  transportMocks.fetchJSON.mockReset();
});

afterEach(() => {
  delete (window as any).hermesDesktop;
  delete (window as any).__HERMES_RUNTIME__;
  vi.clearAllMocks();
});

describe("useNetworkProxy", () => {
  it("silently degrades Core status to unsupported when older Core returns 404/405", async () => {
    installDesktopBridge();
    transportMocks.fetchJSON.mockRejectedValue(new Error("HTTP 404: Not Found"));

    const { result } = renderHook(() => useNetworkProxy());

    await waitFor(() => {
      expect(result.current.desktopLoading).toBe(false);
      expect(result.current.coreState.kind).toBe("unsupported");
    });

    expect(result.current.desktopStatus?.config.mode).toBe("system");
    expect(result.current.desktopError).toBeNull();
  });

  it("tracks version delta restartRequired, supports revertTarget rollback, and clears prompt", async () => {
    const initialStatus = makeDesktopStatus();
    const manualConfig = makeManualConfig();
    const bridge = installDesktopBridge({
      proxyGetStatus: vi.fn().mockResolvedValue(initialStatus),
      proxySaveConfig: vi
        .fn()
        .mockResolvedValueOnce(
          makeDesktopStatus({
            config: manualConfig,
            savedVersion: 2,
            desktopVersion: 2,
            gatewayVersion: 1,
            gatewayRestartRequired: true,
          }),
        )
        .mockResolvedValueOnce(
          makeDesktopStatus({
            config: initialStatus.config,
            savedVersion: 3,
            desktopVersion: 3,
            gatewayVersion: 1,
            gatewayRestartRequired: true,
          }),
        ),
    });
    transportMocks.fetchJSON.mockResolvedValue({
      managedVersion: "1",
      mode: "system",
      effectiveScheme: null,
      stackCapabilities: {
        httpx: ["http", "https", "socks5", "socks5h"],
        requests: ["http", "https", "socks5", "socks5h"],
        ddgs: ["http", "https", "socks5", "socks5h"],
        aiohttp: [],
        mcpHttp: ["http", "https", "socks5", "socks5h"],
      },
      conflicts: [],
      loopbackEnforced: true,
    });

    const { result } = renderHook(() => useNetworkProxy());

    await waitFor(() => {
      expect(result.current.desktopStatus?.savedVersion).toBe(1);
    });
    expect(result.current.restartRequired).toBe(false);

    // Save manual config without restart -> triggers restartRequired & exposes revertTarget
    await act(async () => {
      await result.current.saveConfig(manualConfig);
    });

    expect(result.current.restartRequired).toBe(true);
    expect(result.current.canRevertToRunning).toBe(true);

    // Revert back to running gateway config -> saves original config and clears restart banner
    await act(async () => {
      await result.current.revertToRunningGatewayConfig();
    });

    expect(bridge.proxySaveConfig).toHaveBeenNthCalledWith(2, {
      config: initialStatus.config,
      restartGateway: false,
    });
    expect(result.current.restartRequired).toBe(false);
    expect(result.current.actionMessage).toContain("撤回");
  });

  it("restarts managed gateway through proxySaveConfig({ restartGateway: true }) and refreshes Core status", async () => {
    const manualConfig = makeManualConfig();
    const bridge = installDesktopBridge({
      proxyGetStatus: vi.fn().mockResolvedValue(
        makeDesktopStatus({
          config: manualConfig,
          savedVersion: 2,
          desktopVersion: 2,
          gatewayVersion: 1,
          gatewayRestartRequired: true,
        }),
      ),
      proxySaveConfig: vi.fn().mockResolvedValue(
        makeDesktopStatus({
          config: manualConfig,
          savedVersion: 2,
          desktopVersion: 2,
          gatewayVersion: 2,
          gatewayRestartRequired: false,
        }),
      ),
    });
    transportMocks.fetchJSON.mockResolvedValue({
      managedVersion: "2",
      mode: "manual",
      effectiveScheme: "http",
      stackCapabilities: {
        httpx: ["http", "https", "socks5", "socks5h"],
        requests: ["http", "https", "socks5", "socks5h"],
        ddgs: ["http", "https", "socks5", "socks5h"],
        aiohttp: [],
        mcpHttp: ["http", "https", "socks5", "socks5h"],
      },
      conflicts: [],
      loopbackEnforced: true,
    });

    const { result } = renderHook(() => useNetworkProxy());

    await waitFor(() => {
      expect(result.current.restartRequired).toBe(true);
    });

    await act(async () => {
      await result.current.restartManagedGateway();
    });

    expect(bridge.proxySaveConfig).toHaveBeenCalledWith({
      config: manualConfig,
      restartGateway: true,
    });
    expect(runtimeState.refreshGatewayUrl).toHaveBeenCalledTimes(1);
    expect(result.current.restartRequired).toBe(false);
  });

  it("handles corrupt config detection and emergency direct / reset recovery", async () => {
    const directConfig: NetworkProxyConfig = {
      schemaVersion: 1,
      mode: "direct",
      manual: { scheme: "http", host: "127.0.0.1", port: 7890, credentialRef: null },
      bypass: [],
    };
    const bridge = installDesktopBridge({
      proxyGetStatus: vi.fn().mockRejectedValue(new Error("proxy_invalid_config")),
      proxyResetToSystem: vi.fn().mockResolvedValue(makeDesktopStatus({ savedVersion: 2 })),
      proxySaveConfig: vi
        .fn()
        .mockResolvedValue(makeDesktopStatus({ config: directConfig, savedVersion: 3 })),
    });
    runtimeState.backendReady = false;

    const { result } = renderHook(() => useNetworkProxy());

    await waitFor(() => {
      expect(result.current.configCorrupt).toBe(true);
      expect(result.current.coreState.kind).toBe("offline");
    });

    // Emergency direct on a corrupt file repairs via reset first, then writes direct
    await act(async () => {
      await result.current.applyEmergencyDirect();
    });

    expect(bridge.proxyResetToSystem).toHaveBeenCalledWith({ restartGateway: false });
    expect(bridge.proxySaveConfig).toHaveBeenCalledWith({
      config: directConfig,
      restartGateway: false,
    });
    expect(result.current.configCorrupt).toBe(false);
    expect(result.current.desktopStatus?.config.mode).toBe("direct");
  });

  it("detects Core conflicts and blocks/reports Core probe cleanly", async () => {
    installDesktopBridge();
    transportMocks.fetchJSON
      .mockResolvedValueOnce({
        managedVersion: "2",
        mode: "manual",
        effectiveScheme: "http",
        stackCapabilities: {
          httpx: ["http", "https"],
          requests: ["http", "https"],
          ddgs: ["http", "https"],
          aiohttp: [],
          mcpHttp: ["http", "https"],
        },
        conflicts: [{ key: "HTTP_PROXY", source: "dotenv" }],
        loopbackEnforced: true,
      })
      .mockResolvedValueOnce({
        target: "duckduckgo",
        route: "none",
        status: "conflict_blocked",
        elapsedMs: 1,
      });

    const { result } = renderHook(() => useNetworkProxy());

    await waitFor(() => {
      expect(result.current.coreState.kind).toBe("ready");
    });
    expect(result.current.hasCoreConflicts).toBe(true);

    await act(async () => {
      await result.current.probeCore("duckduckgo");
    });

    expect(result.current.coreProbeResults.duckduckgo?.status).toBe("conflict_blocked");
  });

  it("degrades gracefully in pure Web mode without Desktop bridge", async () => {
    runtimeState.platform = "web";
    transportMocks.fetchJSON.mockResolvedValue({
      managedVersion: null,
      mode: "system",
      effectiveScheme: null,
      stackCapabilities: {
        httpx: ["http", "https"],
        requests: ["http", "https"],
        ddgs: [],
        aiohttp: [],
        mcpHttp: ["http", "https"],
      },
      conflicts: [],
      loopbackEnforced: true,
    });

    const { result } = renderHook(() => useNetworkProxy());

    await waitFor(() => {
      expect(result.current.coreState.kind).toBe("ready");
    });
    expect(result.current.desktopSupported).toBe(false);
    expect(result.current.desktopLoading).toBe(false);
  });

  it("prevents an in-flight slow refreshDesktop from overwriting a newer save/reset write (P2-2)", async () => {
    let resolveSlowGet!: (status: NetworkProxyStatus) => void;
    const slowGetPromise = new Promise<NetworkProxyStatus>((resolve) => {
      resolveSlowGet = resolve;
    });
    const manualConfig = makeManualConfig();
    const savedStatus = makeDesktopStatus({
      config: manualConfig,
      savedVersion: 2,
      desktopVersion: 2,
      gatewayVersion: 1,
      gatewayRestartRequired: true,
    });
    installDesktopBridge({
      proxyGetStatus: vi.fn().mockReturnValueOnce(slowGetPromise),
      proxySaveConfig: vi.fn().mockResolvedValueOnce(savedStatus),
    });
    transportMocks.fetchJSON.mockRejectedValue(new Error("HTTP 404: Not Found"));

    const { result } = renderHook(() => useNetworkProxy());
    expect(result.current.desktopLoading).toBe(true);

    // Perform write BEFORE slow initial proxyGetStatus resolves
    await act(async () => {
      await result.current.saveConfig(manualConfig);
    });
    expect(result.current.desktopStatus?.savedVersion).toBe(2);
    expect(result.current.desktopStatus?.config.mode).toBe("manual");
    expect(result.current.desktopLoading).toBe(false);

    // Now the stale initial refresh resolves -> MUST NOT clobber v2 manual status
    await act(async () => {
      resolveSlowGet(makeDesktopStatus({ savedVersion: 1 }));
      await slowGetPromise;
    });

    expect(result.current.desktopStatus?.savedVersion).toBe(2);
    expect(result.current.desktopStatus?.config.mode).toBe("manual");
  });
});
