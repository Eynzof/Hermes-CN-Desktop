// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { getDefaultStore } from "jotai";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "@hermes/protocol";
import { chatRuntimeBySessionAtom, createEmptyChatRuntime } from "@/stores/chat";
import { cliDelegationsBySessionAtom } from "@/stores/cli-delegations";
import { subagentsBySessionAtom } from "@/stores/subagents";
import { rememberArchivedSession, resetArchiveUndoHistory } from "@/stores/archive-undo";
import { pinSession, unpinSessions } from "@/lib/session-ui-state";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import { ArchiveUndoToast } from "@/components/session-actions/archive-undo-toast";

const state = vi.hoisted(() => ({
  sessions: [] as SessionSummary[],
  prefetch: vi.fn(),
  archiveMutate: vi.fn(),
  unarchiveMutateAsync: vi.fn(),
}));

vi.mock("@/hooks/use-sessions", () => ({
  useAllProfilesSessions: () => ({
    data: { sessions: state.sessions, total: state.sessions.length, limit: 50, offset: 0 },
    complete: true,
  }),
  prefetchSessionMessages: state.prefetch,
  useArchiveSession: () => ({ mutate: state.archiveMutate }),
  useUnarchiveSession: () => ({ mutateAsync: state.unarchiveMutateAsync }),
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
}));

import { WorkbenchSidebar } from "./workbench-sidebar";

function row(
  id: string,
  title: string,
  profile = "default",
  overrides: Partial<SessionSummary> = {},
): SessionSummary {
  return {
    id,
    title,
    model: "claude-opus-4-6",
    started_at: Math.floor(Date.now() / 1000) - 90,
    ended_at: Math.floor(Date.now() / 1000) - 30,
    last_active: Math.floor(Date.now() / 1000) - 30,
    message_count: 2,
    input_tokens: 0,
    output_tokens: 0,
    estimated_cost_usd: null,
    profile,
    ...overrides,
  };
}

function Location() {
  const location = useLocation();
  return <div data-testid="location">{`${location.pathname}${location.search}`}</div>;
}

function renderSidebar(withUndoToast = false) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={["/"]}>
        <WorkbenchSidebar />
        {withUndoToast ? <ArchiveUndoToast /> : null}
        <Routes>
          <Route path="*" element={<Location />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function resetStores() {
  const store = getDefaultStore();
  store.set(chatRuntimeBySessionAtom, {});
  store.set(subagentsBySessionAtom, {});
  store.set(cliDelegationsBySessionAtom, {});
  resetArchiveUndoHistory();
  __resetUiStoreForTests();
}

describe("侧栏里的多档案对话", () => {
  afterEach(() => {
    cleanup();
    resetStores();
    state.sessions = [];
    state.prefetch.mockReset();
    state.archiveMutate.mockReset();
    state.unarchiveMutateAsync.mockReset();
  });

  it("别的档案的对话标上档案名，点开时带上 ?profile=，不切换当前档案", () => {
    state.sessions = [row("d1", "当前档案的对话", "default"), row("w1", "工作档案的对话", "work")];
    renderSidebar();

    expect(screen.getByTitle("档案 work")).toBeTruthy();
    expect(screen.queryByTitle("档案 default")).toBeNull();

    fireEvent.mouseEnter(screen.getByTitle("工作档案的对话"));
    expect(state.prefetch).toHaveBeenLastCalledWith(expect.anything(), "work", "w1");

    fireEvent.click(screen.getByTitle("工作档案的对话"));
    expect(screen.getByTestId("location").textContent).toBe("/tasks/w1?profile=work");

    fireEvent.click(screen.getByTitle("当前档案的对话"));
    expect(screen.getByTestId("location").textContent).toBe("/tasks/d1");
  });

  it("按 5 态语义图标渲染进行中、置顶与最近对话，并支持最近对话一键归档及撤销", async () => {
    const store = getDefaultStore();
    state.unarchiveMutateAsync.mockResolvedValue({ ok: true });
    state.archiveMutate.mockImplementation((sessionId: string) => {
      const target = state.sessions.find((item) => item.id === sessionId);
      rememberArchivedSession({
        sessionId,
        title: target?.title ?? sessionId,
      });
    });

    pinSession("s-pinned");
    state.sessions = [
      row("s-human", "待审批命令任务"),
      row("s-run", "正在分析性能瓶颈"),
      row("s-wait", "后台巡检测试状态"),
      row("s-pinned", "置顶发布总控"),
      row("s-err", "拉取镜像超时中断", "default", { end_reason: "interrupted" }),
      row("s-done", "整理本周社区纪要"),
    ];
    store.set(chatRuntimeBySessionAtom, {
      "s-human": {
        ...createEmptyChatRuntime(1),
        streamStatus: "streaming",
        pendingApprovals: [{ requestId: "req-1", sessionId: "s-human", command: "npm publish" }],
      },
      "s-run": {
        ...createEmptyChatRuntime(1),
        streamStatus: "streaming",
      },
      "s-wait": {
        ...createEmptyChatRuntime(1),
        streamStatus: "complete",
      },
    });
    store.set(subagentsBySessionAtom, {
      "s-wait": [
        {
          id: "sub-1",
          parentId: null,
          goal: "Check CI",
          status: "running",
          taskCount: 2,
          taskIndex: 0,
          startedAt: 1,
          updatedAt: 2,
          filesRead: [],
          filesWritten: [],
          stream: [],
        },
        {
          id: "sub-2",
          parentId: null,
          goal: "Check lint",
          status: "queued",
          taskCount: 2,
          taskIndex: 1,
          startedAt: 1,
          updatedAt: 2,
          filesRead: [],
          filesWritten: [],
          stream: [],
        },
      ],
    });

    const { container } = renderSidebar(true);

    // 5 states + pinnedCompleted icons present
    expect(container.querySelector('[data-session-status="needs_human"]')).not.toBeNull();
    expect(container.querySelector('[data-session-status="running"]')).not.toBeNull();
    expect(container.querySelector('[data-session-status="waiting"]')).not.toBeNull();
    expect(container.querySelector('[data-session-status="pinned_completed"]')).not.toBeNull();
    expect(container.querySelector('[data-session-status="error"]')).not.toBeNull();
    expect(container.querySelector('[data-session-status="completed"]')).not.toBeNull();

    // Secondary metadata lines match each status
    expect(screen.getByText("待人工确认 · 1 项审批")).toBeTruthy();
    expect(screen.getByText(/^进行中 · opus-4-6 · /)).toBeTruthy();
    expect(screen.getByText("后台等待中 · 2 个子任务")).toBeTruthy();
    expect(screen.getByText(/^已中断 · /)).toBeTruthy();

    // Only recent completed & error rows expose 1-click archive buttons (NOT active or pinned)
    const archiveButtons = screen.getAllByRole("button", { name: "归档对话" });
    expect(archiveButtons).toHaveLength(2);
    const pinnedRow = screen.getByTitle("置顶发布总控");
    expect(pinnedRow.querySelector('[data-archive-action="true"]')).toBeNull();

    // Clicking the 1-click archive button on a recent completed chat must stopPropagation & trigger undo toast
    const doneRow = screen.getByTitle("整理本周社区纪要");
    const doneArchiveBtn = doneRow.querySelector('button[data-archive-action="true"]') as HTMLButtonElement;
    expect(doneArchiveBtn.getAttribute("title")).toBe("点击直接归档");
    act(() => {
      fireEvent.click(doneArchiveBtn);
    });
    expect(state.archiveMutate).toHaveBeenCalledWith("s-done");
    expect(screen.getByTestId("location").textContent).toBe("/");

    // Archive undo toast appears and restores via real unarchive mutation
    const toast = screen.getByTestId("archive-undo-toast");
    expect(toast.textContent).toContain("已归档「整理本周社区纪要」");
    const undoBtn = toast.querySelector("button") as HTMLButtonElement;
    await act(async () => {
      fireEvent.click(undoBtn);
      await Promise.resolve();
    });
    expect(state.unarchiveMutateAsync).toHaveBeenCalledWith("s-done");
    expect(screen.queryByTestId("archive-undo-toast")).toBeNull();

    // Error row in Recent Chats also supports 1-click archive without navigating
    const errRow = screen.getByTitle("拉取镜像超时中断");
    const errArchiveBtn = errRow.querySelector('button[data-archive-action="true"]') as HTMLButtonElement;
    act(() => {
      fireEvent.click(errArchiveBtn);
    });
    expect(state.archiveMutate).toHaveBeenCalledWith("s-err");
    expect(screen.getByTestId("location").textContent).toBe("/");

    unpinSessions(["s-pinned"]);
  });
});
