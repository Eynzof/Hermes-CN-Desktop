// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { createStore, Provider as JotaiProvider } from "jotai";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gwConnectionAtom } from "@/stores/chat";

const transportMocks = vi.hoisted(() => ({
  fetchJSON: vi.fn(),
  postJSON: vi.fn(),
}));

const remoteConfigMocks = vi.hoisted(() => ({
  refreshRemoteConfig: vi.fn(async () => ({ status: "not-modified" as const, revision: "r1", verified: true })),
  isCommunityFeaturesEnabled: vi.fn(() => true),
}));

const gatewayRestartMock = vi.hoisted(() => ({
  phase: "idle" as const,
  message: null as string | null,
  busy: false,
  locked: false,
  restart: vi.fn(async () => {}),
  reset: vi.fn(),
}));

vi.mock("@/lib/transport", () => ({
  fetchJSON: transportMocks.fetchJSON,
  postJSON: transportMocks.postJSON,
  raceAbort: <T,>(p: Promise<T>) => p,
}));

vi.mock("@/lib/remote-config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/remote-config")>();
  return {
    ...actual,
    refreshRemoteConfig: remoteConfigMocks.refreshRemoteConfig,
    isCommunityFeaturesEnabled: remoteConfigMocks.isCommunityFeaturesEnabled,
  };
});

vi.mock("@/hooks/use-gateway-restart", () => ({
  useGatewayRestartAction: () => gatewayRestartMock,
}));

import { useCommunityDoctor } from "./use-community-doctor";

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const store = createStore();
  store.set(gwConnectionAtom, "open");
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <JotaiProvider store={store}>
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      </JotaiProvider>
    );
  };
}

describe("useCommunityDoctor", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.__HERMES_RUNTIME__ = {
      platform: "tauri",
      connectionMode: "managed",
      backendReady: true,
      apiBaseUrl: "http://127.0.0.1:9120",
      currentProfile: "default",
    };
    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(),
      proxyGetStatus: vi.fn(async () => ({
        config: {
          schemaVersion: 1 as const,
          mode: "system" as const,
          manual: { scheme: "http" as const, host: "127.0.0.1", port: 7890, credentialRef: null },
          bypass: [],
        },
        savedVersion: 1,
        desktopVersion: 1,
        system: { source: "macos" as const, configured: false, scheme: null, pacOrComplex: false },
        conflicts: [],
        managed: true,
        gatewayRunning: true,
        gatewayVersion: 1,
        gatewayRestartRequired: false,
        gatewayError: null,
        excludedTransports: [],
      })),
      proxyTestDraft: vi.fn(),
      proxySaveConfig: vi.fn(),
      proxyResetToSystem: vi.fn(),
      environmentCheck: vi.fn(async () => ({
        generatedAtMs: Date.now(),
        platform: "macos",
        arch: "aarch64",
        runtimeRoot: "/Users/alice/runtime",
        hermesHome: "/Users/alice/.hermes",
        currentProfile: "default",
        items: [
          {
            id: "hermes-home",
            category: "core" as const,
            label: "HERMES_HOME",
            status: "ok" as const,
            required: true,
            summary: "HERMES_HOME 可写",
          },
        ],
      })),
      getRuntimeInfo: vi.fn(async () => ({
        mode: "managed",
        packaged: true,
        platform: "macos",
        arch: "arm64",
        runtimeRoot: "/Users/alice/runtime",
        currentRecordPath: "/Users/alice/runtime/current.json",
        versionsDir: "/Users/alice/runtime/versions",
        downloadsDir: "/Users/alice/runtime/downloads",
        gatewayRuntimeDir: "/Users/alice/runtime/gateway",
        updatesConfigured: true,
        current: {
          runtimeVersion: "1.0.3-cn.18",
          kernelVersion: "1.0.3",
          runtimeFlavor: "cn",
          runtimeRevision: "18",
          executablePath: "/Users/alice/runtime/hermes",
          installedAt: "2026-12-30T00:00:00Z",
        },
      })),
      revealInFileManager: vi.fn(async () => {}),
      openWorkspacePath: vi.fn(async () => ({ ok: true, status: 200, statusText: "OK", headers: {}, body: "" })),
    } as unknown as Window["hermesDesktop"];

    transportMocks.fetchJSON.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/config/issues")) {
        return {
          issues: [
            {
              severity: "error",
              message: "agent.max_turns 必须为正整数",
              hint: "请在高级参数中修改",
              field_path: "agent.max_turns",
              line: 7,
            },
          ],
        };
      }
      if (path.startsWith("/api/config/raw")) {
        return { yaml: "agent:\n  max_turns: -1\n  api_key: sk-secret-12345678901234\n" };
      }
      if (path.startsWith("/api/status")) {
        return {
          version: "1.0.3",
          release_date: "2026-12-30",
          hermes_home: "/Users/alice/.hermes",
          config_path: "/Users/alice/.hermes/config.yaml",
          env_path: "/Users/alice/.hermes/.env",
          gateway_running: true,
          gateway_state: "running",
          gateway_exit_reason: null,
          gateway_updated_at: null,
          active_sessions: 1,
        };
      }
      if (path.startsWith("/api/model/info")) {
        return { model: "deepseek-chat", provider: "deepseek", effective_context_length: 128000 };
      }
      if (path.startsWith("/api/config")) {
        return { model: { default: "deepseek-chat", provider: "deepseek" } };
      }
      if (path.startsWith("/api/env")) {
        return {
          DEEPSEEK_API_KEY: {
            value: "***",
            is_set: true,
            category: "provider",
            description: "",
            tools: [],
            url: "",
            advanced: false,
            is_password: true,
          },
        };
      }
      if (path.startsWith("/api/providers/oauth")) return { providers: [] };
      if (path.startsWith("/api/skills/hub/sources")) {
        return { sources: [{ id: "cn-registry", name: "中文社区技能源", available: true }], installed: {} };
      }
      if (path.startsWith("/api/skills")) return [];
      if (path.startsWith("/api/mcp-servers")) {
        return { servers: [], summary: { total: 0, enabled: 0, configured: 0 } };
      }
      if (path.startsWith("/api/network-proxy/status")) {
        return {
          managedVersion: "1",
          mode: "system",
          effectiveScheme: null,
          stackCapabilities: { httpx: [], requests: [], ddgs: [], aiohttp: [], mcpHttp: [] },
          conflicts: [],
          loopbackEnforced: true,
        };
      }
      return {};
    });
  });

  afterEach(() => {
    delete window.__HERMES_RUNTIME__;
    delete window.hermesDesktop;
  });

  it("fetches GET /api/config/issues with P-230 field_path & line and redacts config preview", async () => {
    const { result } = renderHook(() => useCommunityDoctor(), { wrapper: createWrapper() });

    await waitFor(() => {
      const check = result.current.model.checks.find((c) => c.id === "config-issues");
      expect(check?.status).toBe("err");
    });

    const configCheck = result.current.model.checks.find((c) => c.id === "config-issues");
    expect(configCheck?.configIssues?.[0]).toMatchObject({
      fieldPath: "agent.max_turns",
      line: 7,
    });

    const preview = await result.current.loadConfigYamlPreview();
    expect(preview.ok).toBe(true);
    expect(preview.pathLabel).toBe("~/.hermes/config.yaml");
    expect(preview.yaml).toContain("max_turns: -1");
    expect(preview.yaml).not.toContain("sk-secret-12345678901234");
    expect(preview.yaml).toContain("[已脱敏]");
  });

  it("supports parallel re-scan and clean cancellation", async () => {
    let releaseIssues: (() => void) | null = null;
    transportMocks.fetchJSON.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/config/issues")) {
        return new Promise((resolve) => {
          releaseIssues = () => resolve({ issues: [] });
        });
      }
      if (path.startsWith("/api/status")) {
        return {
          version: "1.0.3",
          release_date: "2026-12-30",
          gateway_running: true,
          gateway_state: "running",
          gateway_exit_reason: null,
          gateway_updated_at: null,
          active_sessions: 0,
        };
      }
      if (path.startsWith("/api/providers/oauth")) return { providers: [] };
      if (path.startsWith("/api/skills/hub/sources")) return { sources: [], installed: {} };
      if (path.startsWith("/api/skills")) return [];
      if (path.startsWith("/api/mcp-servers")) {
        return { servers: [], summary: { total: 0, enabled: 0, configured: 0 } };
      }
      return {};
    });

    const { result } = renderHook(() => useCommunityDoctor(), { wrapper: createWrapper() });

    act(() => {
      void result.current.runScan();
    });
    expect(result.current.model.isScanning).toBe(true);

    act(() => {
      result.current.cancelScan();
    });
    expect(result.current.wasCancelled).toBe(true);
    if (releaseIssues) (releaseIssues as () => void)();
  });

  it("degrades gracefully when GET /api/config/issues returns HTTP 404 on older kernels", async () => {
    const baseImpl = transportMocks.fetchJSON.getMockImplementation()!;
    transportMocks.fetchJSON.mockImplementation(async (path: string, ...rest: unknown[]) => {
      if (path.startsWith("/api/config/issues")) {
        throw new Error("HTTP 404: Not Found");
      }
      return baseImpl(path, ...rest);
    });

    const { result } = renderHook(() => useCommunityDoctor(), { wrapper: createWrapper() });

    await waitFor(() => {
      const check = result.current.model.checks.find((c) => c.id === "config-issues");
      expect(check?.status).toBe("ok");
      expect(check?.summary).toContain("暂未提供");
    });
  });
});
