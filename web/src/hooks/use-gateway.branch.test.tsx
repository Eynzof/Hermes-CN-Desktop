// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider } from "jotai";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { chatRuntimeBySessionAtom } from "@/stores/chat";
import { __resetSessionProfilesForTests } from "@/lib/session-profile";
import { useGateway } from "./use-gateway";

let mockCanonical = true;
const mockRequest = vi.fn();
const mockRequestResilientBranch = vi.fn();

vi.mock("@/lib/gateway-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/gateway-client")>();
  return {
    ...actual,
    getGatewayClient: () => ({
      ...actual.getGatewayClient(),
      get isCanonicalGateway() {
        return mockCanonical;
      },
      request: (...args: unknown[]) => mockRequest(...args),
    }),
  };
});

vi.mock("@/lib/gateway-runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/gateway-runtime")>();
  return {
    ...actual,
    acquireGatewayRuntime: () => () => {},
    ensureGatewayRuntime: () => {},
  };
});

vi.mock("@/lib/session-rewind-rpc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/session-rewind-rpc")>();
  return {
    ...actual,
    requestResilientBranch: (...args: unknown[]) => mockRequestResilientBranch(...args),
  };
});

afterEach(() => {
  mockCanonical = true;
  mockRequest.mockReset();
  mockRequestResilientBranch.mockReset();
  __resetSessionProfilesForTests();
});

const sampleBranchMessages = [
  {
    role: "user" as const,
    content: "第一问",
    source: {
      id: "m-1",
      sessionId: "sess-a",
      role: "user" as const,
      createdAt: 1000,
      status: "complete" as const,
      parts: [{ type: "text" as const, text: "第一问" }],
      metadata: { persistedId: 101, gatewayTurnId: "t-1" },
    },
  },
];

describe("useGateway createBranchSession (H319)", () => {
  it("resets runtime and invalidates session-messages on canonical gateway instead of seeding stale optimistic rows", async () => {
    mockCanonical = true;
    mockRequestResilientBranch.mockResolvedValueOnce({
      session_id: "sess-b",
      stored_session_id: "sess-b",
      title: "分叉 B",
      parent: "sess-a",
    });

    const store = createStore();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidateSpy = vi.spyOn(client, "invalidateQueries");

    const wrapper = ({ children }: { children: ReactNode }) => (
      <Provider store={store}>
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      </Provider>
    );

    const { result } = renderHook(() => useGateway(), { wrapper });

    let created: { runtimeSessionId: string; storedSessionId: string } | undefined;
    await act(async () => {
      created = await result.current.createBranchSession({
        parentSessionId: "sess-a",
        cwd: "/repo",
        messages: sampleBranchMessages,
        profile: "work",
      });
    });

    expect(created).toEqual({ runtimeSessionId: "sess-b", storedSessionId: "sess-b" });
    expect(mockRequestResilientBranch).toHaveBeenCalledWith("sess-a", { profile: "work" });
    expect(store.get(chatRuntimeBySessionAtom)["sess-b"]?.messages).toEqual([]);
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: ["session-messages", "work", "sess-b"],
    });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: ["session-messages", "sess-b"],
    });
  });

  it("strips parent persistedId from optimistic branchRuntimeMessages on legacy gateway", async () => {
    mockCanonical = false;
    mockRequest.mockResolvedValueOnce({
      session_id: "gw-b",
      stored_session_id: "sess-b",
    });

    const store = createStore();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <Provider store={store}>
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      </Provider>
    );

    const { result } = renderHook(() => useGateway(), { wrapper });

    await act(async () => {
      await result.current.createBranchSession({
        parentSessionId: "sess-a",
        cwd: "/repo",
        messages: sampleBranchMessages,
      });
    });

    const runtimeMessages = store.get(chatRuntimeBySessionAtom)["gw-b"]?.messages ?? [];
    expect(runtimeMessages).toHaveLength(1);
    expect(runtimeMessages[0]?.metadata?.persistedId).toBeUndefined();
    expect(runtimeMessages[0]?.metadata?.gatewayTurnId).toBeUndefined();
  });
});
