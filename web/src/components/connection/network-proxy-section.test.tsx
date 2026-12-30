// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NetworkProxyStatus } from "@/lib/tauri-bridge";
import { NetworkProxySection } from "./network-proxy-section";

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

function makeStatus(overrides: Partial<NetworkProxyStatus> = {}): NetworkProxyStatus {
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

function makeCoreStatus(overrides: Record<string, unknown> = {}) {
  return {
    managedVersion: "1",
    mode: "system",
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
    ...overrides,
  };
}

function mountBridge(overrides: Record<string, unknown> = {}) {
  const bridge = {
    windowType: "tauri" as const,
    proxyGetStatus: vi.fn().mockResolvedValue(makeStatus()),
    proxyTestDraft: vi.fn().mockImplementation(async ({ target }: { target: "duckduckgo" | "xai" }) => ({
      target,
      status: target === "xai" ? "target_responded_auth_or_limit" : "ok",
      elapsedMs: target === "xai" ? 112 : 64,
      route: "proxy" as const,
      httpStatus: target === "xai" ? 401 : 200,
    })),
    proxySaveConfig: vi.fn().mockResolvedValue(
      makeStatus({
        config: {
          schemaVersion: 1,
          mode: "manual",
          manual: { scheme: "http", host: "127.0.0.1", port: 7897, credentialRef: null },
          bypass: [".corp.local"],
        },
        savedVersion: 2,
        desktopVersion: 2,
        gatewayVersion: 1,
        gatewayRestartRequired: true,
      }),
    ),
    proxyResetToSystem: vi.fn().mockResolvedValue(makeStatus({ savedVersion: 3, desktopVersion: 3 })),
    ...overrides,
  };
  (window as any).hermesDesktop = bridge;
  return bridge;
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  runtimeState.platform = "tauri";
  runtimeState.connectionMode = "managed";
  runtimeState.backendReady = true;
  transportMocks.fetchJSON.mockReset();
});

afterEach(() => {
  cleanup();
  delete (window as any).hermesDesktop;
  vi.clearAllMocks();
});

describe("NetworkProxySection UI flows", () => {
  it("renders system summary with pacOrComplex notice and Core per-stack matrix with honest aiohttp status", async () => {
    mountBridge({
      proxyGetStatus: vi.fn().mockResolvedValue(
        makeStatus({
          system: {
            source: "macos",
            configured: true,
            scheme: "http",
            pacOrComplex: true,
          },
        }),
      ),
    });
    transportMocks.fetchJSON.mockResolvedValue(makeCoreStatus());

    render(
      <MemoryRouter initialEntries={["/connection#network-proxy"]}>
        <NetworkProxySection />
      </MemoryRouter>,
    );

    await screen.findByText(/检测到 PAC 或多协议系统代理/);
    expect(screen.getByText(/macOS 系统设置/)).toBeTruthy();
    expect(screen.getByText(/暂不支持托管代理/)).toBeTruthy();
    expect(screen.getByText(/模型与核心请求（httpx）/)).toBeTruthy();
    expect(screen.getByText(/免密钥搜索（ddgs）/)).toBeTruthy();
    expect(screen.getByText(/MCP 远程服务（mcpHttp）/)).toBeTruthy();
  });

  it("blocks credentials with @ in manual host input, allows draft test, save, restart banner, and rollback", async () => {
    const initial = makeStatus();
    const savedManual = makeStatus({
      config: {
        schemaVersion: 1,
        mode: "manual",
        manual: { scheme: "http", host: "127.0.0.1", port: 7897, credentialRef: null },
        bypass: [],
      },
      savedVersion: 2,
      desktopVersion: 2,
      gatewayVersion: 1,
      gatewayRestartRequired: true,
    });
    const reverted = makeStatus({
      config: initial.config,
      savedVersion: 3,
      desktopVersion: 3,
      gatewayVersion: 1,
      gatewayRestartRequired: true,
    });

    const bridge = mountBridge({
      proxyGetStatus: vi.fn().mockResolvedValue(initial),
      proxySaveConfig: vi
        .fn()
        .mockResolvedValueOnce(savedManual)
        .mockResolvedValueOnce(reverted),
    });
    transportMocks.fetchJSON.mockResolvedValue(makeCoreStatus());

    render(
      <MemoryRouter>
        <NetworkProxySection />
      </MemoryRouter>,
    );

    await screen.findByRole("radio", { name: "手动配置" });
    fireEvent.click(screen.getByRole("radio", { name: "手动配置" }));

    expect(screen.getByText("本机回环与内网本地模型始终直连")).toBeTruthy();

    const hostInput = screen.getByLabelText("代理主机") as HTMLInputElement;
    const portInput = screen.getByLabelText("代理端口") as HTMLInputElement;

    // Paste with userinfo -> blocked immediately without leaking credentials
    fireEvent.change(hostInput, { target: { value: "http://alice:mysecret@127.0.0.1:7897" } });
    const err = screen.getByTestId("proxy-validation-error");
    expect(err.textContent).toContain("无鉴权");
    expect(err.textContent).not.toContain("mysecret");
    expect((screen.getByRole("button", { name: "保存代理配置" }) as HTMLButtonElement).disabled).toBe(true);

    // Fix with valid address (smart paste auto-populates host + port)
    fireEvent.change(hostInput, { target: { value: "http://127.0.0.1:7897" } });
    expect(hostInput.value).toBe("127.0.0.1");
    expect(portInput.value).toBe("7897");
    expect(screen.queryByTestId("proxy-validation-error")).toBeNull();

    // Test draft before saving
    fireEvent.click(screen.getByRole("button", { name: "测试代理连通性" }));
    await screen.findByText(/代理已通（目标限流或需认证）/);
    expect(bridge.proxyTestDraft).toHaveBeenCalledTimes(2);
    expect(screen.getByText("HTTP 401")).toBeTruthy();

    // Save config -> shows restart banner with 3 actions
    fireEvent.click(screen.getByRole("button", { name: "保存代理配置" }));
    await screen.findByTestId("proxy-restart-banner");
    expect(screen.getByRole("button", { name: "立即重启内核生效" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "稍后重启" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "撤回到当前内核配置" })).toBeTruthy();

    // Rollback to running gateway config -> eliminates restart banner
    fireEvent.click(screen.getByRole("button", { name: "撤回到当前内核配置" }));
    await waitFor(() => {
      expect(screen.queryByTestId("proxy-restart-banner")).toBeNull();
    });
  });

  it("shows conflicts (keys only) and disables Core probe when conflicts exist", async () => {
    mountBridge();
    transportMocks.fetchJSON.mockResolvedValue(
      makeCoreStatus({
        conflicts: [
          { key: "HTTP_PROXY", source: "dotenv" },
          { key: "DDGS_PROXY", source: "environment" },
        ],
      }),
    );

    render(
      <MemoryRouter>
        <NetworkProxySection />
      </MemoryRouter>,
    );

    await screen.findByText(/检测到手动环境变量覆盖/);
    expect(screen.getByText("HTTP_PROXY")).toBeTruthy();
    expect(screen.getByText("DDGS_PROXY")).toBeTruthy();
    const probeBtn = screen.getByRole("button", { name: "内核侧联网自检" }) as HTMLButtonElement;
    expect(probeBtn.disabled).toBe(true);
  });

  it("silently degrades on legacy Core 404 without red alert and works in pure Web / offline modes", async () => {
    runtimeState.platform = "web";
    transportMocks.fetchJSON.mockRejectedValue(new Error("HTTP 404: Not Found"));

    render(
      <MemoryRouter>
        <NetworkProxySection />
      </MemoryRouter>,
    );

    await screen.findByText(/当前内核版本暂未上报按栈代理状态/);
    expect(screen.getByText(/当前处于浏览器模式/)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("offers remote gateway clarity and offline emergency direct/reset recovery", async () => {
    runtimeState.connectionMode = "remote";
    runtimeState.backendReady = false;
    mountBridge({
      proxyGetStatus: vi.fn().mockRejectedValue(new Error("proxy_invalid_config")),
    });

    render(
      <MemoryRouter>
        <NetworkProxySection />
      </MemoryRouter>,
    );

    await screen.findByText(/不会修改远程服务器上的内核网络配置/);
    expect(screen.getByTestId("proxy-corrupt-recovery")).toBeTruthy();
    expect(screen.getByRole("button", { name: "设为直连（应急恢复）" })).toBeTruthy();
  });

  it("supports Core-side probe execution and restart prompt dismissal into compact reminder", async () => {
    const initial = makeStatus();
    const savedDirect = makeStatus({
      config: { ...initial.config, mode: "direct" },
      savedVersion: 2,
      desktopVersion: 2,
      gatewayVersion: 1,
      gatewayRestartRequired: true,
    });
    mountBridge({
      proxyGetStatus: vi.fn().mockResolvedValue(initial),
      proxySaveConfig: vi.fn().mockResolvedValue(savedDirect),
    });
    transportMocks.fetchJSON
      .mockResolvedValueOnce(makeCoreStatus())
      .mockResolvedValueOnce({
        target: "duckduckgo",
        route: "proxy",
        status: "ok",
        elapsedMs: 53,
        httpStatus: 200,
      });

    render(
      <MemoryRouter>
        <NetworkProxySection />
      </MemoryRouter>,
    );

    const coreProbeBtn = await screen.findByRole("button", { name: "内核侧联网自检" });
    fireEvent.click(coreProbeBtn);
    await screen.findByTestId("core-proxy-probe-results");
    expect(screen.getByText("53 ms")).toBeTruthy();

    // Switch to direct and save -> restart banner appears -> click 稍后重启 -> compact reminder
    fireEvent.click(screen.getByRole("radio", { name: "直连" }));
    fireEvent.click(screen.getByRole("button", { name: "保存代理配置" }));
    await screen.findByTestId("proxy-restart-banner");

    fireEvent.click(screen.getByRole("button", { name: "稍后重启" }));
    expect(screen.queryByTestId("proxy-restart-banner")).toBeNull();
    expect(screen.getByTestId("proxy-restart-reminder")).toBeTruthy();
  });
});
