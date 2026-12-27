// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { getDefaultStore } from "jotai";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionSummary, SoftwareUpdateState } from "@hermes/protocol";
import { chatRuntimeBySessionAtom, createEmptyChatRuntime } from "@/stores/chat";
import { cliDelegationsBySessionAtom } from "@/stores/cli-delegations";
import { subagentsBySessionAtom } from "@/stores/subagents";
import { rememberArchivedSession, resetArchiveUndoHistory } from "@/stores/archive-undo";
import { pinSession, unpinSessions } from "@/lib/session-ui-state";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import { __resetProfileCustomLabelsForTests, setProfileCustomLabel } from "@/lib/profile-display";
import { INITIAL_UPDATE_STATE } from "@/lib/software-update";
import { createWorkspaceProject, rememberSessionWorkspace } from "@/lib/workspaces";
import { ArchiveUndoToast } from "@/components/session-actions/archive-undo-toast";

const state = vi.hoisted(() => ({
  sessions: [] as SessionSummary[],
  prefetch: vi.fn(),
  archiveMutate: vi.fn(),
  unarchiveMutateAsync: vi.fn(),
  restartGateway: vi.fn(),
  restartPhase: "idle" as "idle" | "restarting" | "success" | "error",
  restartBusy: false,
  updateState: null as SoftwareUpdateState | null,
  updateSupported: true,
}));

vi.mock("@/hooks/use-sessions", () => ({
  useAllProfilesSessions: (_limit?: number, opts?: { includeArchived?: boolean }) => {
    const filtered = opts?.includeArchived
      ? state.sessions
      : state.sessions.filter((item) => !item.archived);
    return {
      data: { sessions: filtered, total: filtered.length, limit: 50, offset: 0 },
      complete: true,
    };
  },
  prefetchSessionMessages: state.prefetch,
  useArchiveSession: () => ({ mutate: state.archiveMutate }),
  useUnarchiveSession: () => ({ mutateAsync: state.unarchiveMutateAsync }),
  useDeleteSessions: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/use-gateway", () => ({
  useGateway: () => ({ setSessionTitle: vi.fn(), resumeSession: vi.fn() }),
}));
vi.mock("@/hooks/use-gateway-restart", () => ({
  useGatewayRestartAction: () => ({
    restart: state.restartGateway,
    phase: state.restartPhase,
    busy: state.restartBusy,
    locked: state.restartBusy,
    message: null,
  }),
}));
vi.mock("@/hooks/use-software-update", () => ({
  useSoftwareUpdate: () => ({
    state: state.updateState ?? INITIAL_UPDATE_STATE,
    supported: state.updateSupported,
  }),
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
  const openCreateGroup = (location.state as { openCreateGroup?: number } | null)?.openCreateGroup;
  return (
    <>
      <div data-testid="location">{`${location.pathname}${location.search}`}</div>
      <div data-testid="location-state-open-create-group">
        {typeof openCreateGroup === "number" ? "1" : ""}
      </div>
    </>
  );
}

function renderSidebar(opts: { withUndoToast?: boolean; initialPath?: string; paneCollapsed?: boolean } = {}) {
  const { withUndoToast = false, initialPath = "/", paneCollapsed = false } = opts;
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[initialPath]}>
        <WorkbenchSidebar paneCollapsed={paneCollapsed} />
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
  __resetProfileCustomLabelsForTests();
}

describe("侧栏里的多档案对话与工作台双竖栏", () => {
  afterEach(() => {
    cleanup();
    resetStores();
    state.sessions = [];
    state.prefetch.mockReset();
    state.archiveMutate.mockReset();
    state.unarchiveMutateAsync.mockReset();
    state.restartGateway.mockReset();
    state.restartPhase = "idle";
    state.restartBusy = false;
    state.updateState = null;
    state.updateSupported = true;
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

  it("别的档案存在中文档案名时，行尾展示中文档案名", () => {
    setProfileCustomLabel("cfo", "财务官");
    state.sessions = [row("c1", "季度预算复盘", "cfo")];
    renderSidebar();

    const badge = screen.getByTitle("档案 财务官 (cfo)");
    expect(badge.textContent).toBe("财务官");
  });

  it("按 5 态语义图标渲染进行中、置顶与最近对话，渲染官方模型品牌图标，并支持一键归档及撤销", async () => {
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
      row("s-human", "待审批命令任务", "default", { model: "claude-opus-4-6" }),
      row("s-run", "正在分析性能瓶颈", "default", { model: "claude-opus-4-6" }),
      row("s-wait", "后台巡检测试状态", "default", { model: "deepseek-v4-flash" }),
      row("s-pinned", "置顶发布总控", "default", { model: "claude-opus-5-6" }),
      row("s-err", "拉取镜像超时中断", "default", { end_reason: "interrupted", model: "gpt-5.4" }),
      row("s-done", "整理本周社区纪要", "default", { model: "qwen3-32b" }),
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

    const { container } = renderSidebar({ withUndoToast: true });

    // 5 states + pinnedCompleted icons present
    expect(container.querySelector('[data-session-status="needs_human"]')).not.toBeNull();
    expect(container.querySelector('[data-session-status="running"]')).not.toBeNull();
    expect(container.querySelector('[data-session-status="waiting"]')).not.toBeNull();
    expect(container.querySelector('[data-session-status="pinned_completed"]')).not.toBeNull();
    expect(container.querySelector('[data-session-status="error"]')).not.toBeNull();
    expect(container.querySelector('[data-session-status="completed"]')).not.toBeNull();

    // Official model brand icons + compact short badges present
    expect(container.querySelector('svg[data-model-brand="claude"]')).not.toBeNull();
    expect(container.querySelector('svg[data-model-brand="deepseek"]')).not.toBeNull();
    expect(container.querySelector('svg[data-model-brand="openai"]')).not.toBeNull();
    expect(container.querySelector('svg[data-model-brand="qwen"]')).not.toBeNull();
    expect(screen.getByText("Opus 5.6")).toBeTruthy();
    expect(screen.getByText("DS-Flash")).toBeTruthy();
    expect(screen.getByText("GPT-5.4")).toBeTruthy();
    expect(screen.getByText("Qwen3-32B")).toBeTruthy();

    // Secondary metadata lines match each status (no duplicate date/time in meta)
    expect(screen.getByText("待人工确认 · 1 项审批")).toBeTruthy();
    expect(screen.getByText(/^进行中 · opus-4-6 · /)).toBeTruthy();
    expect(screen.getByText("后台等待中 · 2 个子任务")).toBeTruthy();
    expect(screen.getByText("已中断")).toBeTruthy();

    // Completed session row shows date/time only once (top-right), never duplicated on bottom-left
    const doneRowCheck = screen.getByTitle("整理本周社区纪要");
    expect(doneRowCheck.textContent?.match(/刚刚/g)).toHaveLength(1);

    // Bottom live status capsule displays active + pending counts and filters on click
    const livePill = screen.getByTestId("workbench-live-pill");
    expect(livePill.textContent).toContain("运行中 2 · 待确认 1");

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

  it("Rail 1 提供 6 大工作台主视图与左下角 3 枚快捷按钮（重启网关 / 软件更新红蓝点 / 设置）", () => {
    state.updateState = { ...INITIAL_UPDATE_STATE, phase: "available" };
    renderSidebar();

    // Upper 6 workbench view buttons with short Chinese labels
    for (const label of ["对话", "智能体", "群聊", "项目", "看板", "产物库"]) {
      const btn = screen.getByRole("button", { name: label });
      expect(btn).toBeTruthy();
      expect(btn.textContent).toContain(label);
    }

    // Lower 3 quick action buttons with concise labels and full tooltips
    const restartBtn = screen.getByRole("button", { name: "重启网关" });
    expect(restartBtn.textContent).toContain("重启");
    expect(restartBtn.getAttribute("title")).toBe("重启网关");
    fireEvent.click(restartBtn);
    expect(state.restartGateway).toHaveBeenCalledTimes(1);

    // Update badge dot appears when update is available
    expect(screen.getByTestId("rail-update-dot")).toBeTruthy();
    const updateBtn = screen.getByRole("button", { name: "软件更新" });
    expect(updateBtn.textContent).toContain("更新");
    fireEvent.click(updateBtn);
    expect(screen.getByTestId("location").textContent).toBe("/updates");

    const settingsBtn = screen.getByRole("button", { name: "设置" });
    expect(settingsBtn.textContent).toContain("设置");
    expect(settingsBtn.getAttribute("title")).toBe("偏好设置");
    fireEvent.click(settingsBtn);
    expect(screen.getByTestId("location").textContent).toBe("/settings");

    // Dedicated Rail 2 footer bar always reserves clearance for the sidebar collapse button
    expect(screen.getByTestId("workbench-pane-footer")).toBeTruthy();
  });

  it("Rail 2 支持实时搜索、状态筛选、按项目折叠分组，以及切到智能体/群聊视图与收起态", () => {
    const store = getDefaultStore();
    const proj = createWorkspaceProject("Hermes-CN-Desktop", ["/repo/hermes-desktop"]);
    rememberSessionWorkspace("s-proj", proj.path);

    state.sessions = [
      row("s-proj", "双竖栏架构设计", "default", { model: "claude-opus-5-6" }),
      row("s-live", "正在构建发布产物", "default", { model: "deepseek-v4-flash" }),
      row("s-arch", "已归档的旧方案", "default", { model: "gpt-5.4", archived: true }),
    ];
    store.set(chatRuntimeBySessionAtom, {
      "s-live": { ...createEmptyChatRuntime(1), streamStatus: "streaming" },
    });

    renderSidebar();

    // Project collapsible group renders and folds/expands cleanly
    const projectHeader = screen.getByTitle("Hermes-CN-Desktop");
    expect(projectHeader.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByTitle("双竖栏架构设计")).toBeTruthy();

    fireEvent.click(projectHeader);
    expect(projectHeader.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTitle("双竖栏架构设计")).toBeNull();
    fireEvent.click(projectHeader);
    expect(screen.getByTitle("双竖栏架构设计")).toBeTruthy();

    // Inline search matches model name & title
    const searchInput = screen.getByTestId("workbench-session-search");
    fireEvent.change(searchInput, { target: { value: "deepseek" } });
    expect(screen.getByTitle("正在构建发布产物")).toBeTruthy();
    expect(screen.queryByTitle("双竖栏架构设计")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "清空筛选" }));
    expect(screen.getByTitle("双竖栏架构设计")).toBeTruthy();

    // Archived filter tab displays archived sessions
    fireEvent.click(screen.getByRole("button", { name: "已归档" }));
    expect(screen.getByTitle("已归档的旧方案")).toBeTruthy();
    expect(screen.queryByTitle("双竖栏架构设计")).toBeNull();

    // Switch Rail 2 to Agents & Groups while Rail 1 remains docked
    fireEvent.click(screen.getByRole("button", { name: "智能体" }));
    expect(screen.getByTestId("workbench-agents-pane")).toBeTruthy();
    expect(screen.getByTestId("workbench-rail-nav")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "新建智能体" })[0]);
    expect(screen.getByTestId("location").textContent).toBe("/agents?new=1");

    fireEvent.click(screen.getByRole("button", { name: "群聊" }));
    expect(screen.getByTestId("workbench-groups-pane")).toBeTruthy();
    expect(screen.getByTestId("workbench-rail-nav")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "新建群聊" }));
    expect(screen.getByTestId("location").textContent).toBe("/groups");
    expect(screen.getByTestId("location-state-open-create-group").textContent).toBe("1");

    // Collapsed mode folds Rail 2 while preserving Rail 1
    cleanup();
    renderSidebar({ paneCollapsed: true });
    expect(screen.getByTestId("workbench-rail-nav")).toBeTruthy();
    expect(screen.queryByTestId("workbench-chats-pane")).toBeNull();
  });
});
