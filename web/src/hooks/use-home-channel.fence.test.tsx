// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetSessionProfilesForTests } from "@/lib/session-profile";
import { resetVersionCheck } from "@/lib/version-check";
import { activeProfileAtom } from "@/stores/ui";
import {
  useClearHomeChannel,
  useDisconnectMessagingPlatform,
  useSetHomeChannel,
} from "./use-home-channel";

const ORIGIN_A = "http://127.0.0.1:49152";
const ORIGIN_B = "http://127.0.0.1:49200";

function createWrapper(profile = "default") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const store = createStore();
  store.set(activeProfileAtom, profile);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <Provider store={store}>
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    </Provider>
  );
  return { qc, store, wrapper };
}

describe("P0 cross-backend native & version-check write fences (real transport)", () => {
  const originalRuntime = window.__HERMES_RUNTIME__;
  const originalDesktop = window.hermesDesktop;

  beforeEach(() => {
    __resetSessionProfilesForTests();
    resetVersionCheck();
    window.__HERMES_RUNTIME__ = {
      platform: "tauri",
      apiBaseUrl: ORIGIN_A,
      dashboardApiBaseUrl: ORIGIN_A,
      gatewayUrl: "ws://127.0.0.1:49152/api/ws",
      connectionMode: "managed",
      nativeGateway: true,
      backendReady: true,
      currentProfile: "default",
    };
  });

  afterEach(() => {
    window.__HERMES_RUNTIME__ = originalRuntime;
    window.hermesDesktop = originalDesktop;
    __resetSessionProfilesForTests();
    resetVersionCheck();
    vi.clearAllMocks();
  });

  it("sends zero writes to Backend B when native destination switches A -> B before renderer reload during disconnect", async () => {
    let nativeOrigin = ORIGIN_A;
    let nativeMode: "managed" | "local" = "managed";
    const writesByBackend: Record<string, Array<{ method: string; path: string }>> = {
      [ORIGIN_A]: [],
      [ORIGIN_B]: [],
    };
    let resolveStep1!: () => void;
    const step1Started = new Promise<void>((resolve) => {
      resolveStep1 = resolve;
    });
    let releaseStep1!: () => void;
    const step1Gate = new Promise<void>((resolve) => {
      releaseStep1 = resolve;
    });

    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(async (input) => {
        const method = (input.method ?? "GET").toUpperCase();
        // Model Rust api_proxy.rs origin validation when caller pins absolute URL:
        if (input.path.startsWith("http://") || input.path.startsWith("https://")) {
          const targetOrigin = new URL(input.path).origin;
          if (targetOrigin !== nativeOrigin) {
            throw new Error(`OriginViolation: expected ${nativeOrigin}, got ${targetOrigin}`);
          }
        }
        const pathOnly = input.path.startsWith("http")
          ? new URL(input.path).pathname + new URL(input.path).search
          : input.path;

        if (method === "GET" && pathOnly === "/api/version") {
          return {
            ok: true,
            status: 200,
            statusText: "OK",
            headers: {},
            body: JSON.stringify({ version: "1.0.9" }),
          };
        }
        if (method === "PUT" && pathOnly.startsWith("/api/messaging/platforms/")) {
          writesByBackend[nativeOrigin]!.push({ method, path: pathOnly });
          resolveStep1();
          await step1Gate;
          return {
            ok: true,
            status: 200,
            statusText: "OK",
            headers: {},
            body: JSON.stringify({
              ok: true,
              platform: "feishu",
              hot_served: true,
              live: { applied: true, state: "disabled" },
            }),
          };
        }
        if (method === "DELETE" && pathOnly.startsWith("/api/messaging/home-channel")) {
          writesByBackend[nativeOrigin]!.push({ method, path: pathOnly });
          return {
            ok: true,
            status: 200,
            statusText: "OK",
            headers: {},
            body: JSON.stringify({
              ok: true,
              profile: "default",
              platform: "feishu",
              home_channel: null,
              reachability: { cron: false, send_message: false, notices: false },
              reasons: { cron: "home_unset", send_message: "home_unset", notices: "home_unset" },
              hot_served: true,
              live: { applied: true },
            }),
          };
        }
        throw new Error(`Unexpected IPC request: ${method} ${input.path}`);
      }),
      // Also test the case where fetchRuntimeConfig is absent (relying on Rust origin pinning)
      // AND verify with fetchRuntimeConfig present in the next assertion.
    } as unknown as typeof window.hermesDesktop;

    const { wrapper } = createWrapper("default");
    const { result } = renderHook(() => useDisconnectMessagingPlatform("feishu"), { wrapper });

    let caught: unknown;
    const mutationPromise = result.current.mutateAsync({}).catch((err) => {
      caught = err;
    });

    await step1Started;
    // Native Rust AppState switches from A to B while renderer window.__HERMES_RUNTIME__ STILL says A!
    nativeOrigin = ORIGIN_B;
    nativeMode = "local";
    void nativeMode;
    await act(async () => {
      releaseStep1();
      await mutationPromise;
    });

    expect(caught).toBeInstanceOf(Error);
    expect(writesByBackend[ORIGIN_A]).toEqual([
      { method: "PUT", path: "/api/messaging/platforms/feishu?profile=default" },
    ]);
    expect(writesByBackend[ORIGIN_B]).toEqual([]);
  });

  it("aborts before IPC dispatch via fetchRuntimeConfig when native AppState switches A -> B before renderer reload", async () => {
    let nativeConfig = {
      connectionMode: "managed" as "managed" | "local",
      apiBaseUrl: ORIGIN_A,
      dashboardApiBaseUrl: ORIGIN_A,
      gatewayUrl: "ws://127.0.0.1:49152/api/ws",
    };
    const requestsSent: Array<{ method: string; path: string }> = [];
    let step1StartedResolve!: () => void;
    const step1Started = new Promise<void>((r) => {
      step1StartedResolve = r;
    });
    let releaseStep1!: () => void;
    const step1Gate = new Promise<void>((r) => {
      releaseStep1 = r;
    });

    window.hermesDesktop = {
      windowType: "tauri",
      fetchRuntimeConfig: vi.fn(async () => ({ ...nativeConfig })),
      request: vi.fn(async (input) => {
        const method = (input.method ?? "GET").toUpperCase();
        const pathOnly = input.path.startsWith("http")
          ? new URL(input.path).pathname + new URL(input.path).search
          : input.path;
        if (method === "GET" && pathOnly === "/api/version") {
          return {
            ok: true,
            status: 200,
            statusText: "OK",
            headers: {},
            body: JSON.stringify({ version: "1.0.9" }),
          };
        }
        requestsSent.push({ method, path: pathOnly });
        if (method === "PUT") {
          step1StartedResolve();
          await step1Gate;
          return {
            ok: true,
            status: 200,
            statusText: "OK",
            headers: {},
            body: JSON.stringify({ ok: true, platform: "feishu", hot_served: true, live: { applied: true } }),
          };
        }
        throw new Error("Step 2 DELETE should never be dispatched after native switch");
      }),
    } as unknown as typeof window.hermesDesktop;

    const { wrapper } = createWrapper("default");
    const { result } = renderHook(() => useDisconnectMessagingPlatform("feishu"), { wrapper });

    let caught: unknown;
    const promise = result.current.mutateAsync({}).catch((err) => {
      caught = err;
    });

    await step1Started;
    // Rust AppState switches to Backend B while renderer window.__HERMES_RUNTIME__ still says A.
    nativeConfig = {
      connectionMode: "local",
      apiBaseUrl: ORIGIN_B,
      dashboardApiBaseUrl: ORIGIN_B,
      gatewayUrl: "ws://127.0.0.1:49200/api/ws",
    };
    await act(async () => {
      releaseStep1();
      await promise;
    });

    expect(caught).toBeInstanceOf(Error);
    expect(requestsSent).toEqual([
      { method: "PUT", path: "/api/messaging/platforms/feishu?profile=default" },
    ]);
  });

  it("sends zero writes to Backend B when connection switches A -> B while /api/version check is pending for PUT and DELETE", async () => {
    const writesByBackend: Record<string, Array<{ method: string; path: string }>> = {
      [ORIGIN_A]: [],
      [ORIGIN_B]: [],
    };
    let versionGateResolve: (() => void) | null = null;
    let versionStartedResolve: (() => void) | null = null;
    let versionCalls = 0;

    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(async (input) => {
        const method = (input.method ?? "GET").toUpperCase();
        const activeOrigin = window.__HERMES_RUNTIME__?.apiBaseUrl ?? ORIGIN_A;
        const pathOnly = input.path.startsWith("http")
          ? new URL(input.path).pathname + new URL(input.path).search
          : input.path;

        if (method === "GET" && pathOnly === "/api/version") {
          versionCalls += 1;
          if (versionCalls === 1) {
            versionStartedResolve?.();
            await new Promise<void>((resolve) => {
              versionGateResolve = resolve;
            });
          }
          return {
            ok: true,
            status: 200,
            statusText: "OK",
            headers: {},
            body: JSON.stringify({ version: "1.0.9" }),
          };
        }
        writesByBackend[activeOrigin]!.push({ method, path: pathOnly });
        return {
          ok: true,
          status: 200,
          statusText: "OK",
          headers: {},
          body: JSON.stringify({
            ok: true,
            profile: "default",
            platform: "feishu",
            home_channel: null,
            reachability: { cron: false, send_message: false, notices: false },
            reasons: {},
            hot_served: true,
            live: { applied: true },
          }),
        };
      }),
    } as unknown as typeof window.hermesDesktop;

    const { wrapper } = createWrapper("default");
    const { result } = renderHook(
      () => ({
        setHome: useSetHomeChannel(),
        clearHome: useClearHomeChannel(),
      }),
      { wrapper },
    );

    // 1) PUT Home paused on /api/version -> switch to Backend B -> 0 writes on B!
    const v1Started = new Promise<void>((resolve) => {
      versionStartedResolve = resolve;
    });
    let putErr: unknown;
    const putPromise = result.current.setHome
      .mutateAsync({ platform: "feishu", chat_id: "oc_a" })
      .catch((err) => {
        putErr = err;
      });
    await v1Started;
    window.__HERMES_RUNTIME__ = {
      ...window.__HERMES_RUNTIME__,
      connectionMode: "local",
      apiBaseUrl: ORIGIN_B,
      dashboardApiBaseUrl: ORIGIN_B,
      gatewayUrl: "ws://127.0.0.1:49200/api/ws",
    };
    resetVersionCheck();
    window.dispatchEvent(new Event("hermes-runtime-changed"));
    await act(async () => {
      versionGateResolve?.();
      await putPromise;
    });
    expect(putErr).toBeInstanceOf(Error);
    expect(writesByBackend[ORIGIN_B]).toEqual([]);

    // 2) DELETE Home paused on /api/version -> switch back to Backend A -> 0 writes on A!
    versionCalls = 0;
    resetVersionCheck();
    const v2Started = new Promise<void>((resolve) => {
      versionStartedResolve = resolve;
    });
    let delErr: unknown;
    const delPromise = result.current.clearHome
      .mutateAsync({ platform: "feishu" })
      .catch((err) => {
        delErr = err;
      });
    await v2Started;
    window.__HERMES_RUNTIME__ = {
      ...window.__HERMES_RUNTIME__,
      connectionMode: "managed",
      apiBaseUrl: ORIGIN_A,
      dashboardApiBaseUrl: ORIGIN_A,
      gatewayUrl: "ws://127.0.0.1:49152/api/ws",
    };
    resetVersionCheck();
    window.dispatchEvent(new Event("hermes-runtime-changed"));
    await act(async () => {
      versionGateResolve?.();
      await delPromise;
    });
    expect(delErr).toBeInstanceOf(Error);
    await waitFor(() => {
      expect(writesByBackend[ORIGIN_A]).toEqual([]);
      expect(writesByBackend[ORIGIN_B]).toEqual([]);
    });
  });

  it("P2-2: disconnect only patches the originating profile status cache and leaves unrelated profiles untouched", async () => {
    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(async (input) => {
        const method = (input.method ?? "GET").toUpperCase();
        const pathOnly = input.path.startsWith("http")
          ? new URL(input.path).pathname + new URL(input.path).search
          : input.path;
        if (method === "GET" && pathOnly === "/api/version") {
          return { ok: true, status: 200, statusText: "OK", headers: {}, body: JSON.stringify({ version: "1.0.9" }) };
        }
        if (method === "PUT") {
          return {
            ok: true,
            status: 200,
            statusText: "OK",
            headers: {},
            body: JSON.stringify({ ok: true, platform: "feishu", hot_served: true, live: { applied: true } }),
          };
        }
        return {
          ok: true,
          status: 200,
          statusText: "OK",
          headers: {},
          body: JSON.stringify({
            ok: true,
            profile: "alice",
            platform: "feishu",
            home_channel: null,
            reachability: { cron: false, send_message: false, notices: false },
            reasons: {},
            hot_served: true,
            live: { applied: true },
          }),
        };
      }),
    } as unknown as typeof window.hermesDesktop;

    const { qc, wrapper } = createWrapper("alice");
    const connectedStatus = {
      version: "1.0.9",
      release_date: "today",
      gateway_running: true,
      gateway_pid: 100,
      gateway_health_url: null,
      gateway_state: "running",
      gateway_platforms: {
        feishu: { state: "connected", error_code: null, error_message: null, updated_at: "2026-12-29T10:00:00Z" },
      },
      gateway_exit_reason: null,
      gateway_updated_at: "2026-12-29T10:00:00Z",
      active_sessions: 0,
    };
    qc.setQueryData(["status", "default"], structuredClone(connectedStatus));
    qc.setQueryData(["status", "alice"], structuredClone(connectedStatus));

    const { result } = renderHook(() => useDisconnectMessagingPlatform("feishu"), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({ profile: "alice" });
    });

    const aliceStatus = qc.getQueryData<typeof connectedStatus>(["status", "alice"]);
    const defaultStatus = qc.getQueryData<typeof connectedStatus>(["status", "default"]);
    expect(aliceStatus?.gateway_platforms?.feishu?.state).toBe("disabled");
    expect(defaultStatus?.gateway_platforms?.feishu?.state).toBe("connected");
  });

  it("P2-3: managed Tauri Vite dev shape (hidden apiBaseUrl/gatewayUrl, retained dashboardApiBaseUrl) allows writes when unchanged and blocks genuine backend switch", async () => {
    // Model tauri-bridge.ts:753-771 in Vite dev mode: apiBaseUrl & gatewayUrl are hidden,
    // dashboardApiBaseUrl holds ORIGIN_A, while Rust fetchRuntimeConfig returns raw URLs.
    window.__HERMES_RUNTIME__ = {
      platform: "tauri",
      apiBaseUrl: undefined,
      dashboardApiBaseUrl: ORIGIN_A,
      gatewayUrl: undefined,
      connectionMode: "managed",
      nativeGateway: true,
      backendReady: true,
      currentProfile: "default",
    };

    let liveOrigin = ORIGIN_A;
    window.hermesDesktop = {
      windowType: "tauri",
      fetchRuntimeConfig: vi.fn(async () => ({
        connectionMode: "managed" as const,
        apiBaseUrl: liveOrigin,
        gatewayUrl: `${liveOrigin.replace("http", "ws")}/api/ws?token=dev`,
        currentProfile: "default",
      })),
      request: vi.fn(async (input) => {
        const method = (input.method ?? "GET").toUpperCase();
        const pathOnly = input.path.startsWith("http")
          ? new URL(input.path).pathname + new URL(input.path).search
          : input.path;
        if (method === "GET" && pathOnly === "/api/version") {
          return { ok: true, status: 200, statusText: "OK", headers: {}, body: JSON.stringify({ version: "1.0.9" }) };
        }
        return {
          ok: true,
          status: 200,
          statusText: "OK",
          headers: {},
          body: JSON.stringify({
            ok: true,
            profile: "default",
            platform: "feishu",
            home_channel: { chat_id: "oc_dev", name: "Dev群", thread_id: null, source: "explicit" },
            reachability: { cron: true, send_message: true, notices: true },
            reasons: {},
            hot_served: true,
            live: { applied: true },
          }),
        };
      }),
    } as unknown as typeof window.hermesDesktop;

    const { wrapper } = createWrapper("default");
    const { result } = renderHook(
      () => ({
        setHome: useSetHomeChannel(),
        clearHome: useClearHomeChannel(),
      }),
      { wrapper },
    );

    // 1. Unchanged managed dev backend MUST succeed (no false AbortError):
    await act(async () => {
      await result.current.setHome.mutateAsync({ platform: "feishu", chat_id: "oc_dev" });
      await result.current.clearHome.mutateAsync({ platform: "feishu" });
    });

    // 2. Genuine native backend switch ORIGIN_A -> ORIGIN_B MUST still abort:
    liveOrigin = ORIGIN_B;
    await expect(
      result.current.setHome.mutateAsync({ platform: "feishu", chat_id: "oc_dev" }),
    ).rejects.toThrow(/已切换/);
  });
});
