// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetSessionProfilesForTests } from "@/lib/session-profile";
import { resetVersionCheck } from "@/lib/version-check";
import { activeProfileAtom } from "@/stores/ui";
import { useApprovePairing } from "./use-pairing";

vi.mock("@/lib/gateway-client", () => ({
  getGatewayClient: () => ({
    isCanonicalGateway: true,
    request: vi.fn(async () => ({ updated: 0 })),
  }),
  GatewayRpcError: class extends Error {
    constructor(readonly code: number, message: string) {
      super(message);
    }
  },
}));

const LOCAL_A = "http://127.0.0.1:49152";
const REMOTE_B = "https://remote-b.example.test";

describe("P1-5 pairing approval cross-backend fence (real transport)", () => {
  const originalRuntime = window.__HERMES_RUNTIME__;
  const originalDesktop = window.hermesDesktop;

  beforeEach(() => {
    __resetSessionProfilesForTests();
    resetVersionCheck();
    window.__HERMES_RUNTIME__ = {
      platform: "tauri",
      apiBaseUrl: LOCAL_A,
      dashboardApiBaseUrl: LOCAL_A,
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

  it("sends zero POST /api/pairing/approve to Remote B when connection switches Local A -> Remote B during /api/version check", async () => {
    const approvePostsByOrigin: Record<string, string[]> = {
      [LOCAL_A]: [],
      [REMOTE_B]: [],
    };
    let versionCalls = 0;
    let versionStartedResolve!: () => void;
    const versionStarted = new Promise<void>((r) => {
      versionStartedResolve = r;
    });
    let releaseVersion!: () => void;

    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(async (input) => {
        const method = (input.method ?? "GET").toUpperCase();
        const activeOrigin = window.__HERMES_RUNTIME__?.apiBaseUrl ?? LOCAL_A;
        const pathOnly = input.path.startsWith("http")
          ? new URL(input.path).pathname + new URL(input.path).search
          : input.path;

        if (method === "GET" && pathOnly === "/api/version") {
          versionCalls += 1;
          if (versionCalls === 1) {
            versionStartedResolve();
            await new Promise<void>((r) => {
              releaseVersion = r;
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
        if (method === "POST" && pathOnly.startsWith("/api/pairing/approve")) {
          approvePostsByOrigin[activeOrigin]!.push(pathOnly);
          return {
            ok: true,
            status: 200,
            statusText: "OK",
            headers: {},
            body: JSON.stringify({ ok: true }),
          };
        }
        throw new Error(`Unexpected request: ${method} ${input.path}`);
      }),
    } as unknown as typeof window.hermesDesktop;

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const store = createStore();
    store.set(activeProfileAtom, "default");
    const wrapper = ({ children }: { children: ReactNode }) => (
      <Provider store={store}>
        <QueryClientProvider client={qc}>{children}</QueryClientProvider>
      </Provider>
    );

    const { result } = renderHook(() => useApprovePairing("feishu"), { wrapper });

    let caught: unknown;
    const approvePromise = result.current.mutateAsync("req-local-a").catch((err) => {
      caught = err;
    });

    await versionStarted;
    // Switch destination from Local A to Remote B while /api/version check is pending:
    window.__HERMES_RUNTIME__ = {
      platform: "tauri",
      apiBaseUrl: REMOTE_B,
      dashboardApiBaseUrl: REMOTE_B,
      gatewayUrl: "wss://remote-b.example.test/api/ws",
      connectionMode: "remote",
      backendReady: true,
      currentProfile: "default",
    };
    resetVersionCheck();
    window.dispatchEvent(new Event("hermes-runtime-changed"));

    await act(async () => {
      releaseVersion();
      await approvePromise;
    });

    expect(caught).toBeInstanceOf(Error);
    expect(approvePostsByOrigin[LOCAL_A]).toEqual([]);
    expect(approvePostsByOrigin[REMOTE_B]).toEqual([]);
  });
});
