// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { getDefaultStore } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "@hermes/protocol";
import { chatRuntimeBySessionAtom, createEmptyChatRuntime } from "@/stores/chat";
import { cliDelegationsBySessionAtom } from "@/stores/cli-delegations";
import { subagentsBySessionAtom } from "@/stores/subagents";
import { pinSession, unpinSessions } from "@/lib/session-ui-state";
import { __resetUiStoreForTests } from "@/lib/ui-store";

const state = vi.hoisted(() => ({
  sessions: [] as SessionSummary[],
}));

vi.mock("@/hooks/use-sessions", () => ({
  useSessions: () => ({
    data: { sessions: state.sessions, total: state.sessions.length, limit: 200, offset: 0 },
    isLoading: false,
    isError: false,
  }),
  prefetchSessionMessages: vi.fn(),
  useArchiveSession: () => ({ mutate: vi.fn() }),
  useUnarchiveSession: () => ({ mutate: vi.fn() }),
  useDeleteSessions: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/use-gateway", () => ({
  useGateway: () => ({ setSessionTitle: vi.fn(), resumeSession: vi.fn() }),
}));
vi.mock("@/hooks/use-session-branch", () => ({
  useSessionBranch: () => ({ branchSession: vi.fn(), branchingSessionId: null, error: "", clearError: vi.fn() }),
}));
vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
  useProfiles: () => ({ data: [{ name: "default" }] }),
}));

import { HistoryRoute } from "./history";

function session(id: string, title: string, overrides: Partial<SessionSummary> = {}): SessionSummary {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    id,
    title,
    source: "web",
    model: "claude-opus-4-6",
    started_at: nowSec - 120,
    ended_at: nowSec - 60,
    last_active: nowSec - 60,
    message_count: 4,
    input_tokens: 100,
    output_tokens: 50,
    estimated_cost_usd: null,
    profile: "default",
    ...overrides,
  };
}

function renderHistory() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={["/history"]}>
        <HistoryRoute />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("HistoryRoute 5-state semantic icons", () => {
  afterEach(() => {
    cleanup();
    const store = getDefaultStore();
    store.set(chatRuntimeBySessionAtom, {});
    store.set(subagentsBySessionAtom, {});
    store.set(cliDelegationsBySessionAtom, {});
    state.sessions = [];
    __resetUiStoreForTests();
  });

  it("renders unified 5-state icons and preserves exact [data-status] row count for E2E", () => {
    const store = getDefaultStore();
    pinSession("h-pinned");
    state.sessions = [
      session("h-human", "命令待人工审批"),
      session("h-run", "正在生成分析报告"),
      session("h-wait", "后台巡检任务"),
      session("h-err", "超时失败任务", { end_reason: "error" }),
      session("h-done", "常规已完成任务"),
      session("h-pinned", "置顶总控任务"),
    ];
    store.set(chatRuntimeBySessionAtom, {
      "h-human": {
        ...createEmptyChatRuntime(1),
        streamStatus: "streaming",
        pendingApprovals: [{ requestId: "req-1", sessionId: "h-human", command: "deploy" }],
      },
      "h-run": {
        ...createEmptyChatRuntime(1),
        streamStatus: "streaming",
      },
      "h-wait": {
        ...createEmptyChatRuntime(1),
        streamStatus: "streaming",
        statusKind: "provider_wait",
      },
    });

    renderHistory();

    const main = screen.getByRole("main");
    // Critical E2E invariant: [data-status] matches ONLY the 6 session rows (never nested icons)
    expect(main.querySelectorAll("[data-status]")).toHaveLength(6);

    // Unified 5-state + pinnedCompleted glyphs rendered inside /history
    expect(main.querySelector('[data-session-status="needs_human"]')).not.toBeNull();
    expect(main.querySelector('[data-session-status="running"]')).not.toBeNull();
    expect(main.querySelector('[data-session-status="waiting"]')).not.toBeNull();
    expect(main.querySelector('[data-session-status="error"]')).not.toBeNull();
    expect(main.querySelector('[data-session-status="completed"]')).not.toBeNull();
    expect(main.querySelector('[data-session-status="pinned_completed"]')).not.toBeNull();

    // Filter tabs group active states into 运行中 (3), completed into 已完成 (2), error into 失败 (1)
    fireEvent.click(screen.getByRole("tab", { name: /^运行中/ }));
    expect(main.querySelectorAll("[data-status]")).toHaveLength(3);

    fireEvent.click(screen.getByRole("tab", { name: /^已完成/ }));
    expect(main.querySelectorAll("[data-status]")).toHaveLength(2);

    fireEvent.click(screen.getByRole("tab", { name: /^失败/ }));
    expect(main.querySelectorAll("[data-status]")).toHaveLength(1);

    unpinSessions(["h-pinned"]);
  });
});
