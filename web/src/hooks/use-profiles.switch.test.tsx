// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Provider as JotaiProvider, createStore } from "jotai";
import type { ReactNode } from "react";
import type { SwitchProfileResult } from "@hermes/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { activeProfileAtom, profileSwitchingAtom } from "@/stores/ui";
import {
  chatRailDestination,
  rememberChatPath,
  resetAllNavMemoryForTests,
} from "@/lib/chat-route-memory";
import {
  __resetRuntimeTransitionForTests,
  getRuntimeTransitionSnapshot,
} from "@/lib/runtime-transition";
import { agentRosterKey } from "@/hooks/use-agents";
import { forceExistingGatewayReconnect } from "@/lib/gateway-client";
import { deleteJSON } from "@/lib/transport";
import { PROFILE_AWARE_QUERY_KEYS, useDeleteProfile, useSetActiveProfile } from "./use-profiles";

vi.mock("@/lib/transport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/transport")>()),
  deleteJSON: vi.fn(async () => ({ ok: true })),
}));

vi.mock("@/lib/gateway-client", () => ({
  forceExistingGatewayReconnect: vi.fn(),
  getGatewayClient: () => ({ isCanonicalGateway: false }),
}));
vi.mock("@/lib/ui-store", () => ({
  readUiValue: (_k: string, fallback: unknown) => fallback,
  writeUiValue: vi.fn(() => true),
  removeUiValue: vi.fn(() => true),
  flushUiStore: vi.fn(async () => {}),
  reloadUiStore: vi.fn(async () => {}),
  reloadUiStoreForProfile: vi.fn(async () => ({ ok: true })),
  isUiStoreReady: () => true,
  subscribeUiKey: () => () => {},
  subscribeUiStore: () => () => {},
}));
vi.mock("@/lib/version-check", () => ({
  verifyBackendVersion: vi.fn(async () => ({ kind: "ok" })),
  assertCompatible: vi.fn(),
  resetVersionCheck: vi.fn(),
}));

describe("useSetActiveProfile", () => {
  let store: ReturnType<typeof createStore>;
  let qc: QueryClient;

  beforeEach(() => {
    __resetRuntimeTransitionForTests();
    resetAllNavMemoryForTests();
    store = createStore();
    qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    window.__HERMES_RUNTIME__ = {
      platform: "tauri",
      connectionMode: "managed",
      backendReady: true,
      currentProfile: "default",
      apiBaseUrl: "http://127.0.0.1:9120",
      gatewayUrl: "ws://127.0.0.1:9120/api/ws",
      nativeGateway: true,
    };
  });

  afterEach(() => {
    cleanup();
    __resetRuntimeTransitionForTests();
    delete window.hermesDesktop;
    delete window.__HERMES_RUNTIME__;
  });

  function wrapper({ children }: { children: ReactNode }) {
    return (
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>{children}</QueryClientProvider>
      </JotaiProvider>
    );
  }

  it("keeps the existing renderer link after a native soft switch", async () => {
    vi.mocked(forceExistingGatewayReconnect).mockClear();
    window.hermesDesktop = {
      windowType: "tauri", request: vi.fn(),
      switchProfile: vi.fn(async () => ({ ok: true, softSwitched: true, profileName: "work" })),
    };
    const { result } = renderHook(() => useSetActiveProfile(), { wrapper });
    await act(async () => { await result.current.mutateAsync("work"); });
    expect(window.__HERMES_RUNTIME__?.currentProfile).toBe("work");
    expect(forceExistingGatewayReconnect).not.toHaveBeenCalled();
  });

  it("keeps the workspace ready while waiting for the new profile", async () => {
    let finish!: (res: SwitchProfileResult) => void;
    rememberChatPath("default", "/tasks/sess-before-switch");
    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(),
      switchProfile: vi.fn(() => new Promise<SwitchProfileResult>((resolve) => { finish = resolve; })),
    };

    const { result } = renderHook(() => useSetActiveProfile(), { wrapper });

    let promise!: Promise<unknown>;
    await act(async () => {
      promise = result.current.mutateAsync("work");
      await Promise.resolve();
    });

    expect(store.get(profileSwitchingAtom)).toEqual({ active: false });
    expect(getRuntimeTransitionSnapshot().status).toBe("idle");

    await act(async () => {
      finish({
        ok: true,
        profileName: "work",
        apiBaseUrl: "http://127.0.0.1:9120",
        softSwitched: true,
      });
      await promise;
    });

    expect(store.get(profileSwitchingAtom)).toEqual({ active: false });
    expect(getRuntimeTransitionSnapshot().status).toBe("idle");
    expect(store.get(activeProfileAtom)).toBe("work");
    expect(chatRailDestination("default", "/models")).toBe("/");
    expect(chatRailDestination("work", "/models")).toBe("/");
  });

  it("leaves the old profile and connection intact on failure", async () => {
    vi.mocked(forceExistingGatewayReconnect).mockClear();
    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(),
      switchProfile: vi.fn(async () => ({ ok: false, error: "找不到档案" })),
    };
    const { result } = renderHook(() => useSetActiveProfile(), { wrapper });
    await act(async () => {
      await expect(result.current.mutateAsync("work")).rejects.toThrow("找不到档案");
    });
    expect(window.__HERMES_RUNTIME__?.currentProfile).toBe("default");
    expect(forceExistingGatewayReconnect).not.toHaveBeenCalled();
    expect(getRuntimeTransitionSnapshot().status).toBe("idle");
  });

  it("registers and invalidates oauth-providers, moa-config, model-options, messaging-platforms, and artifacts on profile switch", async () => {
    expect(PROFILE_AWARE_QUERY_KEYS).toContain("oauth-providers");
    expect(PROFILE_AWARE_QUERY_KEYS).toContain("moa-config");
    expect(PROFILE_AWARE_QUERY_KEYS).toContain("model-options");
    expect(PROFILE_AWARE_QUERY_KEYS).toContain("messaging-platforms");
    expect(PROFILE_AWARE_QUERY_KEYS).toContain("artifacts");

    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
    qc.setQueryData(["oauth-providers", "default"], []);
    qc.setQueryData(["moa-config", "default"], { presets: {} });
    qc.setQueryData(["model-options", "managed:http%3A%2F%2F127.0.0.1%3A9120:default", "default"], { providers: [] });
    qc.setQueryData(["messaging-platforms", "default"], []);
    qc.setQueryData(["artifacts", "default"], []);

    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(),
      switchProfile: vi.fn(async () => ({
        ok: true,
        profileName: "work",
        apiBaseUrl: "http://127.0.0.1:9120",
        softSwitched: true,
      })),
    };

    const { result } = renderHook(() => useSetActiveProfile(), { wrapper });
    await act(async () => {
      await result.current.mutateAsync("work");
    });

    const invalidatedRoots = invalidateSpy.mock.calls.map((call) => call[0]?.queryKey?.[0]);
    expect(invalidatedRoots).toContain("oauth-providers");
    expect(invalidatedRoots).toContain("moa-config");
    expect(invalidatedRoots).toContain("model-options");
    expect(invalidatedRoots).toContain("messaging-platforms");
    expect(invalidatedRoots).toContain("artifacts");
  });

  it("invalidates agentRosterKey when deleting a profile to prevent ghost sidebar entries", async () => {
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
    const { result } = renderHook(() => useDeleteProfile(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync("work");
    });

    expect(vi.mocked(deleteJSON)).toHaveBeenCalledWith(
      "/api/profiles/work",
      undefined,
      expect.anything(),
    );
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["profiles"] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: agentRosterKey });
  });
});
