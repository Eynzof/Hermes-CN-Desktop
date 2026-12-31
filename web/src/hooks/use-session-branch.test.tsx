// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider } from "jotai";
import type { ReactNode } from "react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "@hermes/protocol";
import { __resetSessionProfilesForTests } from "@/lib/session-profile";
import { useSessionBranch } from "./use-session-branch";

const fetchSessionMessagesMock = vi.fn();
const createBranchSessionMock = vi.fn();

vi.mock("@/hooks/use-sessions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/use-sessions")>();
  return {
    ...actual,
    fetchSessionMessages: (...args: unknown[]) => fetchSessionMessagesMock(...args),
  };
});

vi.mock("@/hooks/use-gateway", () => ({
  useGateway: () => ({
    createBranchSession: (...args: unknown[]) => createBranchSessionMock(...args),
  }),
}));

afterEach(() => {
  fetchSessionMessagesMock.mockReset();
  createBranchSessionMock.mockReset();
  __resetSessionProfilesForTests();
});

function makeSession(overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id: "sess-a",
    parent_session_id: null,
    model: "gpt-5.4",
    title: "原会话 A",
    cwd: "/workspace/demo",
    started_at: 1000,
    ended_at: null,
    message_count: 2,
    input_tokens: 0,
    output_tokens: 0,
    estimated_cost_usd: null,
    ...overrides,
  };
}

describe("useSessionBranch (H319)", () => {
  it("passes non-default owner profile to fetchSessionMessages, createBranchSession, and route navigation", async () => {
    const store = createStore();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    fetchSessionMessagesMock.mockResolvedValueOnce({
      session_id: "sess-a",
      messages: [
        { id: 11, session_id: "sess-a", role: "user", content: "工作档案提问", timestamp: 1 },
        { id: 12, session_id: "sess-a", role: "assistant", content: "工作档案回复", timestamp: 2 },
      ],
    });
    createBranchSessionMock.mockResolvedValueOnce({
      runtimeSessionId: "gw-b",
      storedSessionId: "sess-b",
    });

    const wrapper = ({ children }: { children: ReactNode }) => (
      <Provider store={store}>
        <MemoryRouter initialEntries={["/tasks/sess-a?profile=work"]}>
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        </MemoryRouter>
      </Provider>
    );

    const { result } = renderHook(
      () => ({
        branch: useSessionBranch(),
        location: useLocation(),
      }),
      { wrapper },
    );

    let childId: string | null = null;
    await act(async () => {
      childId = await result.current.branch.branchSession(makeSession({ id: "sess-a", profile: "work" }));
    });

    expect(childId).toBe("sess-b");
    expect(fetchSessionMessagesMock).toHaveBeenCalledWith("sess-a", undefined, "work");
    expect(createBranchSessionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        parentSessionId: "sess-a",
        profile: "work",
      }),
    );
    expect(result.current.location.pathname).toBe("/tasks/sess-b");
    expect(result.current.location.search).toBe("?profile=work");
  });

  it("supports immediate consecutive sidebar fork A -> B -> C before B sends any new message", async () => {
    const store = createStore();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    fetchSessionMessagesMock
      .mockResolvedValueOnce({
        session_id: "sess-a",
        messages: [
          { id: 1, session_id: "sess-a", role: "user", content: "问题 1", timestamp: 1 },
          { id: 2, session_id: "sess-a", role: "assistant", content: "回答 1", timestamp: 2 },
        ],
      })
      .mockResolvedValueOnce({
        session_id: "sess-b",
        messages: [
          { id: 201, session_id: "sess-b", role: "user", content: "问题 1", timestamp: 1 },
          { id: 202, session_id: "sess-b", role: "assistant", content: "回答 1", timestamp: 2 },
        ],
      });
    createBranchSessionMock
      .mockResolvedValueOnce({ runtimeSessionId: "gw-b", storedSessionId: "sess-b" })
      .mockResolvedValueOnce({ runtimeSessionId: "gw-c", storedSessionId: "sess-c" });

    const wrapper = ({ children }: { children: ReactNode }) => (
      <Provider store={store}>
        <MemoryRouter>
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        </MemoryRouter>
      </Provider>
    );

    const { result } = renderHook(() => useSessionBranch(), { wrapper });

    let bId: string | null = null;
    await act(async () => {
      bId = await result.current.branchSession(makeSession({ id: "sess-a", profile: "default" }));
    });
    expect(bId).toBe("sess-b");

    let cId: string | null = null;
    await act(async () => {
      cId = await result.current.branchSession(
        makeSession({ id: "sess-b", parent_session_id: "sess-a", profile: "default" }),
      );
    });
    expect(cId).toBe("sess-c");
    expect(result.current.error).toBe("");
    expect(fetchSessionMessagesMock).toHaveBeenNthCalledWith(2, "sess-b", undefined, "default");
  });
});
