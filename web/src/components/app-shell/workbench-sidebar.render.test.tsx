// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { getDefaultStore } from "jotai";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DragEndEvent, DragStartEvent } from "@dnd-kit/core";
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
import { __resetWorkbenchSessionOrderForTests } from "@/lib/workbench-session-order";
import { ArchiveUndoToast } from "@/components/session-actions/archive-undo-toast";
import {
  projectDropId,
  sessionDragId,
  type ProjectDropData,
  type SessionDragData,
} from "./workbench-dnd-wrappers";

const state = vi.hoisted(() => ({
  sessions: [] as SessionSummary[],
  prefetch: vi.fn(),
  archiveMutate: vi.fn(),
  unarchiveMutateAsync: vi.fn(),
  moveSessionToProject: vi.fn(),
  restartGateway: vi.fn(),
  restartPhase: "idle" as "idle" | "restarting" | "success" | "error",
  restartBusy: false,
  updateState: null as SoftwareUpdateState | null,
  updateSupported: true,
  lastDndProps: null as null | {
    onDragStart?: (event: DragStartEvent) => void;
    onDragEnd?: (event: DragEndEvent) => void;
  },
}));

vi.mock("@dnd-kit/core", async () => {
  const actual = await vi.importActual<typeof import("@dnd-kit/core")>("@dnd-kit/core");
  return {
    ...actual,
    DndContext: (props: React.ComponentProps<typeof actual.DndContext>) => {
      state.lastDndProps = {
        onDragStart: props.onDragStart,
        onDragEnd: props.onDragEnd,
      };
      return <actual.DndContext {...props} />;
    },
  };
});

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
vi.mock("@/hooks/use-workspace-actions", () => ({
  useWorkspaceActions: () => ({
    verifyFolder: vi.fn(),
    changeSessionCwd: vi.fn(),
    moveSessionToProject: state.moveSessionToProject,
    relocateProjectFolder: vi.fn(),
    refreshFolders: vi.fn(),
  }),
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

function renderSidebar(
  opts: { withUndoToast?: boolean; initialPath?: string; paneCollapsed?: boolean; queryClient?: QueryClient } = {},
) {
  const { withUndoToast = false, initialPath = "/", paneCollapsed = false } = opts;
  const qc = opts.queryClient ?? new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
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
  __resetWorkbenchSessionOrderForTests();
}

describe("侧栏里的多档案对话与工作台双竖栏", () => {
  afterEach(() => {
    cleanup();
    resetStores();
    state.sessions = [];
    state.prefetch.mockReset();
    state.archiveMutate.mockReset();
    state.unarchiveMutateAsync.mockReset();
    state.moveSessionToProject.mockReset();
    state.restartGateway.mockReset();
    state.restartPhase = "idle";
    state.restartBusy = false;
    state.updateState = null;
    state.updateSupported = true;
    state.lastDndProps = null;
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

  it("按现代两行结构渲染 5 态 + 推荐归档不可点击状态图标，悬停右侧一键归档 + 撤销，并支持复制会话 ID", async () => {
    const store = getDefaultStore();
    state.unarchiveMutateAsync.mockResolvedValue({ ok: true });
    state.archiveMutate.mockImplementation((sessionId: string) => {
      const target = state.sessions.find((item) => item.id === sessionId);
      rememberArchivedSession({
        sessionId,
        title: target?.title ?? sessionId,
      });
    });

    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    pinSession("s-pinned");
    state.sessions = [
      row("s-human", "待审批命令任务", "default", { model: "claude-opus-4-6" }),
      row("s-run", "正在分析性能瓶颈", "default", { model: "claude-opus-4-6" }),
      row("s-wait", "后台巡检测试状态", "default", { model: "deepseek-v4-flash" }),
      row("s-pinned", "置顶发布总控", "default", { model: "claude-opus-5-6", preview: "准备执行发版预检" }),
      row("s-err", "拉取镜像超时中断", "default", { end_reason: "interrupted", model: "gpt-5.4" }),
      row("s-done", "整理本周社区纪要", "default", { model: "qwen3-32b", preview: "已汇总 12 项高优社区反馈" }),
      row("s-fresh", "刚新建的空会话", "default", { model: "gemini-4-neon", message_count: 1, ended_at: null }),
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

    // All semantic status icons present (including recommended_archive, pinned, neutral completed)
    expect(container.querySelector('[data-session-status="needs_human"]')).not.toBeNull();
    expect(container.querySelector('[data-session-status="running"]')).not.toBeNull();
    expect(container.querySelector('[data-session-status="waiting"]')).not.toBeNull();
    expect(container.querySelector('[data-session-status="pinned"]')).not.toBeNull();
    expect(container.querySelector('[data-session-status="error"]')).not.toBeNull();
    expect(container.querySelector('[data-session-status="recommended_archive"]')).not.toBeNull();
    expect(container.querySelector('[data-session-status="completed"]')).not.toBeNull();

    // Left status icon MUST be non-clickable <span> (never triggers archive on click!)
    const recIcon = container.querySelector('[data-session-status="recommended_archive"]') as HTMLElement;
    expect(recIcon.tagName).toBe("SPAN");
    expect(recIcon.getAttribute("title")).toBe("推荐归档");
    expect(recIcon.getAttribute("data-archive-action")).toBeNull();
    fireEvent.click(recIcon);
    expect(state.archiveMutate).not.toHaveBeenCalled();

    // Official model brand icons present in bottom-right default slot
    expect(container.querySelector('svg[data-model-brand="claude"]')).not.toBeNull();
    expect(container.querySelector('svg[data-model-brand="deepseek"]')).not.toBeNull();
    expect(container.querySelector('svg[data-model-brand="openai"]')).not.toBeNull();
    expect(container.querySelector('svg[data-model-brand="qwen"]')).not.toBeNull();
    expect(container.querySelector('svg[data-model-brand="gemini"]')).not.toBeNull();

    // Row 2 displays semantic live status / latest summary (never timestamps)
    expect(screen.getByText("等待你的确认 · 1 项审批")).toBeTruthy();
    expect(screen.getByText("正在回复…")).toBeTruthy();
    expect(screen.getByText("等待后台子任务（2）…")).toBeTruthy();
    const errRow = screen.getByTitle("拉取镜像超时中断");
    expect(errRow.querySelector('[data-status-tone="error"]')?.textContent).toBe("已中断");
    expect(screen.getByText("已汇总 12 项高优社区反馈")).toBeTruthy();

    // Hover relative time element exists for smooth swap on hover
    const doneRow = screen.getByTitle("整理本周社区纪要");
    expect(doneRow.querySelector('[data-hover-time="true"]')?.textContent).toBe("刚刚");

    // Hover right-side 1-click archive button triggers archive + real undo toast without navigating
    const doneArchiveBtn = doneRow.querySelector('button[data-archive-action="true"]') as HTMLButtonElement;
    expect(doneArchiveBtn).not.toBeNull();
    act(() => {
      fireEvent.click(doneArchiveBtn);
    });
    expect(state.archiveMutate).toHaveBeenCalledWith("s-done");

    const toast = screen.getByTestId("archive-undo-toast");
    expect(toast.textContent).toContain("已归档「整理本周社区纪要」");
    const undoBtn = toast.querySelector("button") as HTMLButtonElement;
    await act(async () => {
      fireEvent.click(undoBtn);
      await Promise.resolve();
    });
    expect(state.unarchiveMutateAsync).toHaveBeenCalledWith("s-done");
    expect(screen.queryByTestId("archive-undo-toast")).toBeNull();

    // Open `...` menu on a session row and click "复制会话 ID"
    // Regression guard (PRJ-06): outer sortable wrapper must not add a nested
    // role="button", and the row's own accessible name must not match "对话操作".
    const matchingRowButtons = screen
      .getAllByRole("button")
      .filter((el) => el.textContent?.includes("整理本周社区纪要"));
    expect(matchingRowButtons).toHaveLength(1);
    expect(matchingRowButtons[0]).toBe(doneRow);
    const nestedActionButtons = Array.from(doneRow.querySelectorAll('[role="button"], button')).filter(
      (el) => el.getAttribute("aria-label") === "对话操作",
    );
    expect(nestedActionButtons).toHaveLength(1);

    const moreBtn = nestedActionButtons[0] as HTMLButtonElement;
    fireEvent.click(moreBtn);
    const copyMenuItem = screen.getByRole("menuitem", { name: /复制会话 ID/ });
    fireEvent.click(copyMenuItem);
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith("s-done");
      expect(screen.getByTestId("workbench-feedback-toast").textContent).toContain("已复制会话 ID");
    });

    unpinSessions(["s-pinned"]);
  });

  it("支持 @dnd-kit 拖入项目文件夹（调用 moveSessionToProject）与组内自由重排及按时间排序重置", async () => {
    const projA = createWorkspaceProject("Alpha", ["/repo/alpha"]);
    const projEmpty = createWorkspaceProject("EmptySlot", ["/repo/empty"]);
    rememberSessionWorkspace("s-proj", projA.path);

    const nowSec = Math.floor(Date.now() / 1000);
    const s1 = row("s-1", "最近对话一", "default", { last_active: nowSec - 10 });
    const s2 = row("s-2", "最近对话二", "default", { last_active: nowSec - 60 });
    const s3 = row("s-3", "最近对话三", "default", { last_active: nowSec - 120 });
    const sProj = row("s-proj", "项目内对话", "default", { last_active: nowSec - 30 });
    state.sessions = [s1, s2, s3, sProj];
    state.moveSessionToProject.mockResolvedValue({ cwd: projEmpty.path });

    const { container } = renderSidebar();

    // 1. In-group drag reorder in "recent": move s-3 above s-1
    const activeData: SessionDragData = {
      type: "session",
      sessionId: s3.id,
      groupKey: "recent",
      currentProjectId: null,
      session: s3,
    };
    const overSessionData: SessionDragData = {
      type: "session",
      sessionId: s1.id,
      groupKey: "recent",
      currentProjectId: null,
      session: s1,
    };

    act(() => {
      state.lastDndProps?.onDragEnd?.({
        active: { id: sessionDragId(s3.id), data: { current: activeData } },
        over: { id: sessionDragId(s1.id), data: { current: overSessionData } },
      } as unknown as DragEndEvent);
    });

    const recentSection = container.querySelector('[data-group-key="recent"]') as HTMLElement;
    const orderedIds = Array.from(recentSection.querySelectorAll("[data-session-id]")).map((el) =>
      el.getAttribute("data-session-id"),
    );
    expect(orderedIds).toEqual(["s-3", "s-1", "s-2"]);

    // "按时间排序" reset button appears and restores default recency order
    const resetBtn = screen.getByRole("button", { name: "按时间排序" });
    fireEvent.click(resetBtn);
    const restoredIds = Array.from(recentSection.querySelectorAll("[data-session-id]")).map((el) =>
      el.getAttribute("data-session-id"),
    );
    expect(restoredIds).toEqual(["s-1", "s-2", "s-3"]);

    // 2. Dragging a session reveals empty project drop slots dynamically
    act(() => {
      state.lastDndProps?.onDragStart?.({
        active: { id: sessionDragId(s1.id), data: { current: { ...activeData, sessionId: s1.id, session: s1 } } },
      } as unknown as DragStartEvent);
    });
    expect(container.querySelector(`[data-empty-project-slot="${projEmpty.id}"]`)).not.toBeNull();

    // 3. Dropping onto a project folder triggers real moveSessionToProject + success toast
    const overProjectData: ProjectDropData = {
      type: "project",
      project: projEmpty,
      groupKey: projEmpty.id,
    };
    act(() => {
      state.lastDndProps?.onDragEnd?.({
        active: { id: sessionDragId(s1.id), data: { current: { ...activeData, sessionId: s1.id, session: s1 } } },
        over: { id: projectDropId(projEmpty.id), data: { current: overProjectData } },
      } as unknown as DragEndEvent);
    });

    expect(state.moveSessionToProject).toHaveBeenCalledWith(
      { sessionId: "s-1", profile: "default", busy: false },
      projEmpty,
    );
    await waitFor(() => {
      expect(screen.getByTestId("workbench-feedback-toast").textContent).toContain("已移入项目「EmptySlot」");
    });
  });

  it("Rail 1 提供 6 大工作台主视图与左下角 3 枚快捷按钮（重启网关 / 软件更新红蓝点 / 设置）", () => {
    state.updateState = { ...INITIAL_UPDATE_STATE, phase: "available" };
    renderSidebar();

    for (const label of ["对话", "智能体", "群聊", "项目", "看板", "产物库"]) {
      const btn = screen.getByRole("button", { name: label });
      expect(btn).toBeTruthy();
      expect(btn.textContent).toContain(label);
    }

    const restartBtn = screen.getByRole("button", { name: "重启网关" });
    expect(restartBtn.textContent).toContain("重启");
    expect(restartBtn.getAttribute("title")).toBe("重启网关");
    fireEvent.click(restartBtn);
    expect(state.restartGateway).toHaveBeenCalledTimes(1);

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

    const projectHeader = screen.getByTitle("Hermes-CN-Desktop");
    expect(projectHeader.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByTitle("双竖栏架构设计")).toBeTruthy();

    fireEvent.click(projectHeader);
    expect(projectHeader.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTitle("双竖栏架构设计")).toBeNull();
    fireEvent.click(projectHeader);
    expect(screen.getByTitle("双竖栏架构设计")).toBeTruthy();

    const searchInput = screen.getByTestId("workbench-session-search");
    fireEvent.change(searchInput, { target: { value: "deepseek" } });
    expect(screen.getByTitle("正在构建发布产物")).toBeTruthy();
    expect(screen.queryByTitle("双竖栏架构设计")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "清空筛选" }));
    expect(screen.getByTitle("双竖栏架构设计")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "已归档" }));
    expect(screen.getByTitle("已归档的旧方案")).toBeTruthy();
    expect(screen.queryByTitle("双竖栏架构设计")).toBeNull();
    // Archived row exposes 1-click unarchive button
    const archivedRow = screen.getByTitle("已归档的旧方案");
    expect(archivedRow.querySelector('button[data-unarchive-action="true"]')).not.toBeNull();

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

    cleanup();
    renderSidebar({ paneCollapsed: true });
    expect(screen.getByTestId("workbench-rail-nav")).toBeTruthy();
    expect(screen.queryByTestId("workbench-chats-pane")).toBeNull();
  });
});
