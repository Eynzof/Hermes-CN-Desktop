// @vitest-environment jsdom
import { Profiler } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { getDefaultStore } from "jotai";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DragEndEvent, DragStartEvent } from "@dnd-kit/core";
import type { MessagesResponse, SessionSummary } from "@hermes/protocol";
import { chatRuntimeBySessionAtom, createEmptyChatRuntime } from "@/stores/chat";
import { cliDelegationsBySessionAtom } from "@/stores/cli-delegations";
import { subagentRosterByKeyAtom } from "@/stores/subagent-roster";
import { subagentsBySessionAtom } from "@/stores/subagents";
import { scopedSessionKey } from "@/lib/session-key";
import { resetArchiveUndoHistory } from "@/stores/archive-undo";
import { pinSession, unpinSessions } from "@/lib/session-ui-state";
import {
  assignSessionToFolder,
  createSessionFolder,
  getSessionFolderId,
} from "@/lib/session-folders";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import { __resetProfileCustomLabelsForTests, setProfileCustomLabel } from "@/lib/profile-display";
import { __resetWorkbenchSessionOrderForTests } from "@/lib/workbench-session-order";
import { __resetWorkbenchViewPrefsForTests } from "@/lib/workbench-view-prefs";
import { ArchiveUndoToast } from "@/components/session-actions/archive-undo-toast";
import {
  ARCHIVE_COLLAPSE_MS,
  ARCHIVE_COUNTDOWN_MS,
} from "./use-pending-archive-queue";
import {
  RECENT_DROP_ID,
  folderDropId,
  sessionDragId,
  type FolderDropData,
  type RecentDropData,
  type SessionDragData,
} from "./workbench-dnd-wrappers";
import type { WorkbenchRailView } from "./workbench-chat-helpers";

const state = vi.hoisted(() => ({
  activeProfile: "default",
  sessions: [] as SessionSummary[],
  prefetch: vi.fn(),
  archiveMutate: vi.fn(),
  unarchiveMutateAsync: vi.fn(),
  moveSessionToProject: vi.fn(),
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
  useUnarchiveSession: () => ({ mutate: state.unarchiveMutateAsync, mutateAsync: state.unarchiveMutateAsync }),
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
vi.mock("@/hooks/use-session-branch", () => ({
  useSessionBranch: () => ({
    branchSession: vi.fn(),
    branchingSessionId: null,
    error: "",
    clearError: vi.fn(),
  }),
}));
vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => state.activeProfile,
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
  opts: {
    withUndoToast?: boolean;
    initialPath?: string;
    activeRailView?: WorkbenchRailView;
    queryClient?: QueryClient;
  } = {},
) {
  const { withUndoToast = false, initialPath = "/", activeRailView } = opts;
  const qc = opts.queryClient ?? new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[initialPath]}>
        <WorkbenchSidebar activeRailView={activeRailView} />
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
  store.set(subagentRosterByKeyAtom, {});
  store.set(cliDelegationsBySessionAtom, {});
  resetArchiveUndoHistory();
  __resetUiStoreForTests();
  __resetProfileCustomLabelsForTests();
  __resetWorkbenchSessionOrderForTests();
  __resetWorkbenchViewPrefsForTests();
}

describe("侧栏：已固定虚拟文件夹、零副作用拖拽与右键菜单", () => {
  afterEach(() => {
    cleanup();
    resetStores();
    state.activeProfile = "default";
    state.sessions = [];
    state.prefetch.mockReset();
    state.archiveMutate.mockReset();
    state.unarchiveMutateAsync.mockReset();
    state.moveSessionToProject.mockReset();
    state.lastDndProps = null;
  });

  it("不展示已关闭的 Home 空草稿，保留使用中、固定、分组和有内容的对话", () => {
    const draft = (id: string, overrides: Partial<SessionSummary> = {}) =>
      row(id, "", "default", {
        source: "gui", title: null, message_count: 0, end_reason: "client_close",
        is_active: false, ...overrides,
      });
    pinSession("local-pin");
    const folder = createSessionFolder({ name: "任务", color: "violet", icon: "spark" })!;
    assignSessionToFolder("local-filed", folder.id, "default");
    state.sessions = [
      draft("local-unused"), draft("local-pin"), draft("local-filed"), draft("local-open"),
      draft("local-live", { is_active: true }), draft("local-title", { title: "保留" }),
      draft("local-used", { message_count: 1 }), draft("local-error", { end_reason: "error" }),
      draft("local-other", { source: "local" }), draft("local-branch", { parent_session_id: "parent" }),
    ];
    const { container } = renderSidebar({ initialPath: "/tasks/local-open" });
    expect(container.querySelector('[data-session-id="local-unused"]')).toBeNull();
    for (const { id } of state.sessions.slice(1)) {
      expect(container.querySelector(`[data-session-id="${id}"]`), id).toBeTruthy();
    }
    expect(screen.getByTestId("workbench-live-pill")).toBeTruthy();
  });

  it("别的档案的对话标上档案名，点开时带上 ?profile=，不切换当前档案", () => {
    vi.useFakeTimers();
    try {
      state.sessions = [row("d1", "当前档案的对话", "default"), row("w1", "工作档案的对话", "work")];
      renderSidebar();

      expect(screen.getByTitle("档案 work")).toBeTruthy();
      expect(screen.queryByTitle("档案 default")).toBeNull();

      fireEvent.mouseEnter(screen.getByTitle("工作档案的对话"));
      expect(state.prefetch).not.toHaveBeenCalled();
      act(() => {
        vi.advanceTimersByTime(150);
      });
      expect(state.prefetch).toHaveBeenLastCalledWith(expect.anything(), "work", "w1");

      fireEvent.click(screen.getByTitle("工作档案的对话"));
      expect(screen.getByTestId("location").textContent).toBe("/tasks/w1?profile=work");

      fireEvent.click(screen.getByTitle("当前档案的对话"));
      expect(screen.getByTestId("location").textContent).toBe("/tasks/d1");
    } finally {
      vi.useRealTimers();
    }
  });

  it("别的档案存在中文档案名时，行尾展示中文档案名", () => {
    setProfileCustomLabel("cfo", "财务官");
    state.sessions = [row("c1", "季度预算复盘", "cfo")];
    renderSidebar();

    const badge = screen.getByTitle("档案 财务官 (cfo)");
    expect(badge.textContent).toBe("财务官");
  });

  it("会话行移除常驻三点按钮，悬停仅显示一键归档；右键在光标处弹出完整菜单支持复制会话 ID 与移动到文件夹", async () => {
    const store = getDefaultStore();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    pinSession("s-pinned");
    const folder = createSessionFolder({ name: "产品研究", color: "violet", icon: "spark" })!;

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
      ],
    });

    const { container } = renderSidebar({ withUndoToast: true });

    // 5-state + recommended archive icons all render cleanly
    expect(container.querySelector('[data-session-status="needs_human"]')).not.toBeNull();
    expect(container.querySelector('[data-session-status="running"]')).not.toBeNull();
    expect(container.querySelector('[data-session-status="waiting"]')).not.toBeNull();
    expect(container.querySelector('[data-session-status="pinned"]')).not.toBeNull();
    expect(container.querySelector('[data-session-status="error"]')).not.toBeNull();
    expect(container.querySelector('[data-session-status="recommended_archive"]')).not.toBeNull();

    // ZERO `...` ("对话操作") buttons on any session row!
    expect(container.querySelector('button[aria-label="对话操作"]')).toBeNull();

    // Quick archive + explicit three-dot ("更多操作") hover buttons on non-active rows
    const doneRow = container.querySelector('[data-session-id="s-done"]') as HTMLElement;
    expect(doneRow).toBeTruthy();
    const doneArchiveBtn = doneRow.querySelector('button[data-archive-action="true"]') as HTMLButtonElement;
    const doneMoreBtn = doneRow.querySelector('button[aria-label="更多操作"]') as HTMLButtonElement;
    expect(doneArchiveBtn).toBeTruthy();
    expect(doneMoreBtn).toBeTruthy();
    expect(doneRow.querySelectorAll("button")).toHaveLength(2);

    // Quick archive enters in-place countdown undo without calling backend archive immediately
    act(() => {
      fireEvent.click(doneArchiveBtn);
    });
    expect(state.archiveMutate).not.toHaveBeenCalled();
    expect(screen.queryByTestId("archive-undo-toast")).toBeNull();

    const undoTray = container.querySelector(
      '[data-archive-undo-tray="true"][data-archive-session-id="s-done"]',
    ) as HTMLElement;
    expect(undoTray).toBeTruthy();
    expect(undoTray.textContent).toContain("即将归档");

    const undoBtn = undoTray.querySelector('button[data-archive-undo-btn="true"]') as HTMLButtonElement;
    act(() => {
      fireEvent.click(undoBtn);
    });
    expect(container.querySelector('[data-archive-undo-tray="true"]')).toBeNull();
    expect(state.archiveMutate).not.toHaveBeenCalled();
    expect(state.unarchiveMutateAsync).not.toHaveBeenCalled();

    // Right-click opens cursor-anchored context menu with Copy ID and Move to Folder
    fireEvent.contextMenu(doneRow, { clientX: 180, clientY: 240 });
    const ctxMenu = screen.getByTestId("workbench-session-context-menu");
    expect(ctxMenu).toBeTruthy();

    fireEvent.click(screen.getByRole("menuitem", { name: /复制会话 ID/ }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith("s-done");
      expect(screen.getByTestId("workbench-feedback-toast").textContent).toContain("已复制会话 ID");
    });

    // Right-click again -> Move to Folder ("产品研究") with 0 RPC
    fireEvent.contextMenu(doneRow, { clientX: 180, clientY: 240 });
    fireEvent.click(screen.getByRole("menuitem", { name: /移动到文件夹/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: "产品研究" }));
    expect(getSessionFolderId("s-done", "default")).toBe(folder.id);
    expect(state.moveSessionToProject).not.toHaveBeenCalled();

    unpinSessions(["s-pinned"]);
  });

  it("支持「已固定 +」新建虚拟文件夹、零 RPC 拖放运行中会话与拖回最近对话", async () => {
    const store = getDefaultStore();
    const nowSec = Math.floor(Date.now() / 1000);
    const sRun = row("s-run", "正在跑长任务", "default", { last_active: nowSec - 5 });
    const s1 = row("s-1", "最近对话一", "default", { last_active: nowSec - 10 });
    const s2 = row("s-2", "最近对话二", "default", { last_active: nowSec - 60 });
    const s3 = row("s-3", "最近对话三", "default", { last_active: nowSec - 120 });
    state.sessions = [sRun, s1, s2, s3];
    store.set(chatRuntimeBySessionAtom, {
      "s-run": { ...createEmptyChatRuntime(1), streamStatus: "streaming" },
    });

    const { container } = renderSidebar();

    // Global "展开/折叠" button is gone; replaced by "+" inside "已固定" header
    expect(screen.queryByRole("button", { name: "折叠" })).toBeNull();
    expect(screen.queryByRole("button", { name: "展开" })).toBeNull();

    fireEvent.click(screen.getByTestId("workbench-new-folder-btn"));
    expect(screen.getByTestId("workbench-folder-modal")).toBeTruthy();

    fireEvent.change(screen.getByTestId("folder-modal-name-input"), {
      target: { value: "本周重点" },
    });
    fireEvent.click(screen.getByRole("radio", { name: "颜色：钴蓝" }));
    fireEvent.click(screen.getByTestId("folder-modal-submit"));

    await waitFor(() => {
      expect(screen.getByText("本周重点")).toBeTruthy();
    });

    // Empty folder stays persistently visible (no temporary "拖入空项目" patch slot)
    const folderEl = container.querySelector("[data-folder-id]") as HTMLElement;
    const folderId = folderEl.getAttribute("data-folder-id")!;
    expect(screen.getByTestId(`folder-empty-${folderId}`)).toBeTruthy();

    // Drag a RUNNING session into the virtual folder -> succeeds locally with ZERO RPC!
    const runningDragData: SessionDragData = {
      type: "session",
      sessionId: sRun.id,
      groupKey: "active",
      currentFolderId: null,
      session: sRun,
    };
    const folderDropData: FolderDropData = {
      type: "folder-drop",
      folder: {
        id: folderId,
        name: "本周重点",
        icon: "folder",
        color: "blue",
        defaultCwd: null,
        createdAt: 1,
        updatedAt: 1,
      },
    };
    act(() => {
      state.lastDndProps?.onDragEnd?.({
        active: { id: sessionDragId(sRun.id), data: { current: runningDragData } },
        over: { id: folderDropId(folderId), data: { current: folderDropData } },
      } as unknown as DragEndEvent);
    });
    expect(getSessionFolderId("s-run", "default")).toBe(folderId);
    expect(state.moveSessionToProject).not.toHaveBeenCalled();
    expect(screen.getByTestId("workbench-feedback-toast").textContent).toContain("已移入文件夹「本周重点」");

    // Drag recent session s-3 above s-1 for manual reorder, then reset to chronological order
    const dragS3: SessionDragData = {
      type: "session",
      sessionId: s3.id,
      groupKey: "recent",
      currentFolderId: null,
      session: s3,
    };
    const overS1: SessionDragData = {
      type: "session",
      sessionId: s1.id,
      groupKey: "recent",
      currentFolderId: null,
      session: s1,
    };
    act(() => {
      state.lastDndProps?.onDragEnd?.({
        active: { id: sessionDragId(s3.id), data: { current: dragS3 } },
        over: { id: sessionDragId(s1.id), data: { current: overS1 } },
      } as unknown as DragEndEvent);
    });
    const recentSection = container.querySelector('[data-group-key="recent"]') as HTMLElement;
    expect(
      Array.from(recentSection.querySelectorAll("[data-session-id]")).map((el) =>
        el.getAttribute("data-session-id"),
      ),
    ).toEqual(["s-3", "s-1", "s-2"]);

    fireEvent.click(screen.getByRole("button", { name: "按时间排序" }));
    expect(
      Array.from(recentSection.querySelectorAll("[data-session-id]")).map((el) =>
        el.getAttribute("data-session-id"),
      ),
    ).toEqual(["s-1", "s-2", "s-3"]);

    // Assign s-1 into folder, then drag it back onto Recent section -> automatically unassigned
    act(() => {
      assignSessionToFolder(s1.id, folderId, "default");
    });
    expect(getSessionFolderId(s1.id, "default")).toBe(folderId);

    const dragFromFolder: SessionDragData = {
      type: "session",
      sessionId: s1.id,
      groupKey: `folder:${folderId}`,
      currentFolderId: folderId,
      session: s1,
    };
    const overRecent: RecentDropData = { type: "recent-drop" };
    act(() => {
      state.lastDndProps?.onDragEnd?.({
        active: { id: sessionDragId(s1.id), data: { current: dragFromFolder } },
        over: { id: RECENT_DROP_ID, data: { current: overRecent } },
      } as unknown as DragEndEvent);
    });
    expect(getSessionFolderId(s1.id, "default")).toBeNull();
  });

  it("单行顶栏默认收起搜索框，支持按虚拟文件夹名检索、切换简洁模式与已归档筛选", () => {
    const store = getDefaultStore();
    const folder = createSessionFolder({ name: "桌面端架构", color: "blue" })!;
    assignSessionToFolder("s-fld", folder.id, "default");

    state.sessions = [
      row("s-fld", "双竖栏架构设计", "default", { model: "claude-opus-5-6", preview: "这是一段摘要" }),
      row("s-live", "正在构建发布产物", "default", { model: "deepseek-v4-flash" }),
      row("s-arch", "已归档的旧方案", "B", { model: "gpt-5.4", archived: true }),
    ];
    store.set(chatRuntimeBySessionAtom, {
      "s-live": { ...createEmptyChatRuntime(1), streamStatus: "streaming" },
    });

    const { container } = renderSidebar();

    expect(screen.queryByTestId("workbench-session-search")).toBeNull();
    expect(screen.getByRole("button", { name: "新建对话" })).toBeTruthy();

    // Search by virtual folder name matches sessions inside that folder
    fireEvent.click(screen.getByTestId("workbench-search-toggle"));
    const searchInput = screen.getByTestId("workbench-session-search");
    fireEvent.change(searchInput, { target: { value: "桌面端架构" } });
    expect(screen.getByTitle("双竖栏架构设计")).toBeTruthy();
    expect(screen.queryByTitle("正在构建发布产物")).toBeNull();

    // Clear search and press Esc to collapse search input
    fireEvent.click(screen.getByRole("button", { name: "清空筛选" }));
    fireEvent.keyDown(searchInput, { key: "Escape" });
    expect(screen.queryByTestId("workbench-session-search")).toBeNull();

    // Switch display mode to "简洁" (compact 1-row) via filter popover
    fireEvent.click(screen.getByTestId("workbench-filter-trigger"));
    fireEvent.click(screen.getByRole("radio", { name: "简洁" }));
    expect(screen.getByTestId("workbench-filter-active-dot")).toBeTruthy();
    expect(container.querySelector('[data-display-mode="compact"]')).not.toBeNull();
    expect(screen.queryByText("这是一段摘要")).toBeNull();
    // Compact mode also has ZERO three-dot buttons
    expect(container.querySelector('button[aria-label="对话操作"]')).toBeNull();

    // Switch to 已归档 via filter popover
    fireEvent.click(screen.getByRole("button", { name: "已归档" }));
    expect(screen.getByTestId("workbench-archived-banner")).toBeTruthy();
    expect(screen.getByTitle("已归档的旧方案")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "取消归档" }));
    fireEvent.contextMenu(screen.getByTitle("已归档的旧方案"));
    fireEvent.click(screen.getByRole("menuitem", { name: "取消归档" }));
    expect(state.unarchiveMutateAsync.mock.calls).toEqual([
      [{ id: "s-arch", profile: "B" }], [{ id: "s-arch", profile: "B" }],
    ]);
    fireEvent.click(screen.getByRole("button", { name: "返回全部" }));
    expect(screen.getByTitle("双竖栏架构设计")).toBeTruthy();

    // Agents & Groups panes still render cleanly
    cleanup();
    renderSidebar({ activeRailView: "agents" });
    expect(screen.getByTestId("workbench-agents-pane")).toBeTruthy();

    cleanup();
    renderSidebar({ activeRailView: "groups" });
    expect(screen.getByTestId("workbench-groups-pane")).toBeTruthy();
    const newGroupBtn = screen.getByRole("button", { name: "新建群聊" });
    fireEvent.click(newGroupBtn);
    expect(screen.getByTestId("location").textContent).toBe("/groups");
    expect(newGroupBtn.getAttribute("data-active")).toBe("true");
  });

  it("鼠标划过多个会话行触发 prefetchSessionMessages 写入缓存后，第二行摘要 0 跳变且零全栏重渲染", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const prefetchedReplies: Record<string, string> = {
      "s-a": "看你想听哪个版本：生理学版是苯基乙胺。",
      "s-b": "已检索群内发言，最近一条是误触输入。",
      "s-c": "预取到的最新助手回复，不应改写侧栏摘要。",
    };

    state.sessions = [
      row("s-a", "爱为何物? 9d558e", "default", { preview: "爱为何物?", message_count: 2 }),
      row("s-b", "检索最近一次发布检查记录", "default", {
        preview: "检索最近一次发布检查记录",
        message_count: 19,
      }),
      row("s-c", "发布前架构评审", "default", {
        preview: "已完成双竖栏与摘要核对",
        message_count: 6,
      }),
    ];

    state.prefetch.mockImplementation((client: QueryClient, owner: string, id: string) => {
      const payload: MessagesResponse = {
        session_id: id,
        messages: [
          { id: 1, session_id: id, role: "user", content: "测试问题", timestamp: 1_700_000_001 },
          {
            id: 2,
            session_id: id,
            role: "assistant",
            content: prefetchedReplies[id] ?? "默认回复",
            timestamp: 1_700_000_002,
          },
        ],
      };
      client.setQueryData(["session-messages", owner, id], payload);
    });

    const onSidebarRender = vi.fn();
    const { container } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/"]}>
          <Profiler id="workbench-sidebar" onRender={onSidebarRender}>
            <WorkbenchSidebar />
          </Profiler>
          <Routes>
            <Route path="*" element={<Location />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const readRowSummaries = () =>
      Object.fromEntries(
        state.sessions.map((sess) => {
          const el = container.querySelector(
            `[data-session-id="${sess.id}"] [data-row-summary="true"]`,
          );
          return [sess.id, el?.textContent ?? ""];
        }),
      );

    const before = readRowSummaries();
    expect(before).toEqual({
      "s-a": "爱为何物?",
      "s-b": "共 19 条消息",
      "s-c": "已完成双竖栏与摘要核对",
    });

    onSidebarRender.mockClear();

    // Rapid hover + leave <150ms triggers 0 prefetch calls.
    vi.useFakeTimers();
    try {
      for (const sess of state.sessions) {
        const rowEl = container.querySelector(`[data-session-id="${sess.id}"]`) as HTMLElement;
        act(() => {
          fireEvent.mouseEnter(rowEl);
          vi.advanceTimersByTime(100);
          fireEvent.mouseLeave(rowEl);
        });
      }
      act(() => {
        vi.advanceTimersByTime(200);
      });
      expect(state.prefetch).toHaveBeenCalledTimes(0);

      // Dwelling 150ms on each row triggers prefetchSessionMessages to populate TanStack Query cache.
      for (const sess of state.sessions) {
        const rowEl = container.querySelector(`[data-session-id="${sess.id}"]`) as HTMLElement;
        act(() => {
          fireEvent.mouseEnter(rowEl);
          vi.advanceTimersByTime(150);
        });
      }
    } finally {
      vi.useRealTimers();
    }

    // Prefetch did populate queryClient cache for fast click-to-open.
    for (const sess of state.sessions) {
      expect(qc.getQueryData(["session-messages", "default", sess.id])).toBeTruthy();
    }

    // Zero sidebar re-renders caused by session-messages cache writes, and 0 summary jumps.
    expect(onSidebarRender).toHaveBeenCalledTimes(0);
    expect(readRowSummaries()).toEqual(before);

    // Even after clicking another row (triggering a genuine sidebar re-render),
    // none of the hovered rows adopt the prefetched session-messages cache.
    act(() => {
      fireEvent.click(container.querySelector('[data-session-id="s-c"]') as HTMLElement);
    });
    expect(screen.getByTestId("location").textContent).toBe("/tasks/s-c");
    expect(readRowSummaries()).toEqual(before);

    // Live runtime state transitions (actual turn running / completing) still update row 2.
    const store = getDefaultStore();
    act(() => {
      store.set(chatRuntimeBySessionAtom, {
        "s-c": {
          ...createEmptyChatRuntime(1),
          streamStatus: "complete",
          messages: [
            {
              id: "m-u",
              sessionId: "s-c",
              role: "user",
              status: "complete",
              createdAt: 1,
              parts: [{ type: "text", text: "继续复核" }],
            },
            {
              id: "m-a",
              sessionId: "s-c",
              role: "assistant",
              status: "complete",
              createdAt: 2,
              parts: [{ type: "text", text: "实时回复已完成，检查全部通过。" }],
            },
          ],
        },
      });
    });

    expect(readRowSummaries()).toEqual({
      "s-a": "爱为何物?",
      "s-b": "共 19 条消息",
      "s-c": "实时回复已完成，检查全部通过。",
    });
  });

  it("归档交互支持行内右键与一键归档原地倒计时撤销、延迟提交、激活态仅提交时跳离及多条并行互不干扰", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 27, 18, 0, 0));
    try {
      const nowSec = Math.floor(Date.now() / 1000);
      state.sessions = [
        row("s-active", "当前正在阅读的对话", "default", { last_active: nowSec - 60 }),
        row("s-active", "待归档会话甲", "B", { last_active: nowSec - 120 }),
        row("s-peer-2", "待归档会话乙", "   ", { last_active: nowSec - 180 }),
      ];

      const { container, unmount } = renderSidebar({
        initialPath: "/tasks/s-active",
        withUndoToast: true,
      });

      // 1. Archive active session via hover quick-archive button -> stays on /tasks/s-active & zero backend calls
      const activeRow = screen.getByRole("button", { name: "当前正在阅读的对话" });
      fireEvent.click(activeRow.querySelector('button[data-archive-action="true"]') as HTMLButtonElement);
      expect(state.archiveMutate).not.toHaveBeenCalled();
      expect(screen.getByTestId("location").textContent).toBe("/tasks/s-active");
      const activeUndoTray = container.querySelector(
        '[data-archive-undo-tray="true"][data-archive-session-id="s-active"]',
      ) as HTMLElement;
      expect(activeUndoTray).not.toBeNull();
      // Sortable wrapper disables drag while pending without leaking aria-disabled onto the undo button tree
      expect(activeUndoTray.closest('[aria-disabled="true"]')).toBeNull();

      // Undo active session -> restores row cleanly, never interrupts reading, zero backend calls
      fireEvent.click(
        container.querySelector(
          '[data-archive-session-id="s-active"] button[data-archive-undo-btn="true"]',
        ) as HTMLButtonElement,
      );
      expect(container.querySelector('[data-archive-session-id="s-active"]')).toBeNull();
      expect(screen.getByTestId("location").textContent).toBe("/tasks/s-active");
      expect(state.archiveMutate).not.toHaveBeenCalled();

      // 2. Archive B's copy of s-active via the context menu, then quick-archive s-peer-2.
      const peer1Row = screen.getByRole("button", { name: "待归档会话甲" });
      fireEvent.contextMenu(peer1Row, { clientX: 120, clientY: 180 });
      fireEvent.click(screen.getByRole("menuitem", { name: "归档" }));
      expect(screen.queryByRole("button", { name: "撤销归档「当前正在阅读的对话」" })).toBeNull();
      expect(screen.getByRole("button", { name: "撤销归档「待归档会话甲」" })).toBeTruthy();
      expect(state.archiveMutate).not.toHaveBeenCalled();

      act(() => {
        vi.advanceTimersByTime(2_000);
      });

      const peer2Row = container.querySelector('[data-session-id="s-peer-2"]') as HTMLElement;
      fireEvent.click(peer2Row.querySelector('button[data-archive-action="true"]') as HTMLButtonElement);
      expect(container.querySelectorAll('[data-archive-undo-tray="true"]')).toHaveLength(2);

      // Cancel s-peer-2 while B's countdown continues.
      fireEvent.click(
        container.querySelector(
          '[data-archive-session-id="s-peer-2"] button[data-archive-undo-btn="true"]',
        ) as HTMLButtonElement,
      );
      expect(container.querySelectorAll('[data-archive-undo-tray="true"]')).toHaveLength(1);

      // B enters the collapsing phase before committing.
      act(() => {
        vi.advanceTimersByTime(ARCHIVE_COUNTDOWN_MS - 2_000);
      });
      const collapsingTray = container.querySelector(
        '[data-archive-undo-tray="true"][data-archive-session-id="s-active"]',
      );
      expect(collapsingTray?.getAttribute("data-archive-phase")).toBe("collapsing");
      expect(state.archiveMutate).not.toHaveBeenCalled();

      // Archiving B must leave the same id in the default profile open.
      act(() => {
        vi.advanceTimersByTime(ARCHIVE_COLLAPSE_MS);
      });
      expect(state.archiveMutate).toHaveBeenCalledTimes(1);
      expect(state.archiveMutate).toHaveBeenCalledWith({ id: "s-active", profile: "B" });
      expect(screen.getByTestId("location").textContent).toBe("/tasks/s-active");

      // 3. Archive active session and let full countdown + collapse expire -> commits & navigates away to /
      fireEvent.click(activeRow.querySelector('button[data-archive-action="true"]') as HTMLButtonElement);
      act(() => {
        vi.advanceTimersByTime(ARCHIVE_COUNTDOWN_MS + ARCHIVE_COLLAPSE_MS);
      });
      expect(state.archiveMutate).toHaveBeenCalledTimes(2);
      expect(state.archiveMutate).toHaveBeenLastCalledWith({ id: "s-active", profile: "default" });
      expect(screen.getByTestId("location").textContent).toBe("/");

      // 4. Unmounting with an un-cancelled pending archive flushes once
      fireEvent.click(peer2Row.querySelector('button[data-archive-action="true"]') as HTMLButtonElement);
      expect(state.archiveMutate).toHaveBeenCalledTimes(2);
      unmount();
      expect(state.archiveMutate).toHaveBeenCalledTimes(3);
      expect(state.archiveMutate).toHaveBeenLastCalledWith({ id: "s-peer-2", profile: "default" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("最近对话按 Monoid 时间桶轻量分组（今天不打标、昨天/星期/月日分段），文件夹内不插日期标，且行上不显示相对时间", () => {
    vi.useFakeTimers();
    // Sunday 2026-12-27 18:00 local
    vi.setSystemTime(new Date(2026, 11, 27, 18, 0, 0));
    try {
      const ts = (y: number, m: number, d: number, h: number) =>
        Math.floor(new Date(y, m, d, h, 0, 0).getTime() / 1000);

      const folder = createSessionFolder({ name: "专项研究", color: "blue" })!;
      assignSessionToFolder("s-folder-old", folder.id, "default");

      state.sessions = [
        row("s-today", "今天的调研对话", "default", { last_active: ts(2026, 11, 27, 17) }),
        row("s-yest-1", "昨天的排查对话一", "default", { last_active: ts(2026, 11, 26, 21) }),
        row("s-yest-2", "昨天的排查对话二", "default", { last_active: ts(2026, 11, 26, 10) }),
        row("s-fri", "本周五的需求讨论", "default", { last_active: ts(2026, 11, 25, 15) }),
        row("s-old", "十二月中旬归档候选", "default", { last_active: ts(2026, 11, 18, 12) }),
        row("s-folder-old", "文件夹里的旧会话", "default", { last_active: ts(2026, 11, 10, 12) }),
      ];

      const { container } = renderSidebar();

      // Zero row-level hover relative time elements anywhere
      expect(container.querySelector("[data-hover-time]")).toBeNull();
      expect(container.textContent).not.toMatch(/分钟前|小时前|刚刚/);

      // Recent section renders Monoid time-bucket headings: omits 今天, renders 昨天 / 星期五 / 12月18日
      const recentSection = container.querySelector('[data-group-key="recent"]') as HTMLElement;
      const headings = Array.from(recentSection.querySelectorAll('[data-recent-day-heading="true"]')).map(
        (el) => el.textContent,
      );
      expect(headings).toEqual(["昨天", "星期五", "12月18日"]);

      // Folder section never renders day sub-headings
      const folderEl = container.querySelector(`[data-folder-id="${folder.id}"]`) as HTMLElement;
      expect(folderEl.querySelector('[data-recent-day-heading="true"]')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("H269: 已固定栏头含后置小图钉与「新建文件夹」文字按钮，标准与简洁模式行右侧三点菜单支持「固定到上方」与「取消固定」", () => {
    const nowSec = Math.floor(Date.now() / 1000);
    state.sessions = [
      row("s-pin-me", "待固定到上方的对话", "default", { last_active: nowSec - 10 }),
      row("s-other", "另一条未归类对话", "default", { last_active: nowSec - 60 }),
    ];

    const { container } = renderSidebar();

    // 1. 「已固定」 heading has trailing pin icon + 「新建文件夹」 text button
    const pinnedSection = container.querySelector('[data-group-key="pinned-top"]') as HTMLElement;
    const heading = pinnedSection.querySelector("h2") as HTMLElement;
    expect(heading.textContent).toBe("已固定");
    const headingChildren = Array.from(heading.children);
    expect(headingChildren[0]?.tagName.toLowerCase()).toBe("span");
    expect(headingChildren[0]?.textContent).toBe("已固定");
    expect(headingChildren[1]?.tagName.toLowerCase()).toBe("svg");

    const newFolderBtn = screen.getByTestId("workbench-new-folder-btn");
    expect(newFolderBtn.textContent?.trim()).toBe("新建文件夹");
    expect(newFolderBtn.getAttribute("aria-label")).toBe("新建文件夹");

    // 2. Standard mode: click three-dot button -> opens menu without navigating -> 「固定到上方」
    const recentRow = container.querySelector('[data-session-id="s-pin-me"]') as HTMLElement;
    const moreBtn = recentRow.querySelector('button[aria-label="更多操作"]') as HTMLButtonElement;
    expect(moreBtn).toBeTruthy();
    fireEvent.click(moreBtn);
    expect(screen.getByTestId("location").textContent).toBe("/");
    expect(screen.getByTestId("workbench-session-context-menu")).toBeTruthy();
    expect(recentRow.getAttribute("data-menu-open")).toBe("true");

    fireEvent.click(screen.getByRole("menuitem", { name: "固定到上方" }));
    expect(pinnedSection.querySelector('[data-session-id="s-pin-me"]')).toBeTruthy();

    // 3. Click three-dot button on pinned row -> 「取消固定」 returns it to recent
    const pinnedRow = pinnedSection.querySelector('[data-session-id="s-pin-me"]') as HTMLElement;
    fireEvent.click(pinnedRow.querySelector('button[aria-label="更多操作"]') as HTMLButtonElement);
    fireEvent.click(screen.getByRole("menuitem", { name: "取消固定" }));
    expect(pinnedSection.querySelector('[data-session-id="s-pin-me"]')).toBeNull();
    expect(
      container.querySelector('[data-group-key="recent"] [data-session-id="s-pin-me"]'),
    ).toBeTruthy();

    // 4. Compact mode also exposes 「更多操作」 button and pins without navigating
    fireEvent.click(screen.getByTestId("workbench-filter-trigger"));
    fireEvent.click(screen.getByRole("radio", { name: "简洁" }));
    const compactRow = container.querySelector(
      '[data-display-mode="compact"][data-session-id="s-pin-me"]',
    ) as HTMLElement;
    expect(compactRow).toBeTruthy();
    fireEvent.click(compactRow.querySelector('button[aria-label="更多操作"]') as HTMLButtonElement);
    expect(screen.getByTestId("location").textContent).toBe("/");
    fireEvent.click(screen.getByRole("menuitem", { name: "固定到上方" }));
    expect(pinnedSection.querySelector('[data-session-id="s-pin-me"]')).toBeTruthy();
  });

  it("H269 P1: 真实派发 pointerdown + click 二次点击同一行「更多操作」按钮可干净收起菜单，不会关闭后立刻重开", () => {
    const nowSec = Math.floor(Date.now() / 1000);
    state.sessions = [
      row("s-toggle-a", "测试二次点击关闭甲", "default", { last_active: nowSec - 10 }),
      row("s-toggle-b", "测试二次点击关闭乙", "default", { last_active: nowSec - 60 }),
    ];

    const { container } = renderSidebar();
    const rowA = container.querySelector('[data-session-id="s-toggle-a"]') as HTMLElement;
    const rowB = container.querySelector('[data-session-id="s-toggle-b"]') as HTMLElement;
    const moreA = rowA.querySelector('button[aria-label="更多操作"]') as HTMLButtonElement;
    const moreB = rowB.querySelector('button[aria-label="更多操作"]') as HTMLButtonElement;

    // 1st click: pointerdown + click opens menu on rowA
    act(() => {
      moreA.dispatchEvent(new Event("pointerdown", { bubbles: true, cancelable: true }));
    });
    act(() => {
      fireEvent.click(moreA);
    });
    expect(screen.getByTestId("workbench-session-context-menu")).toBeTruthy();
    expect(moreA.getAttribute("data-state")).toBe("open");

    // 2nd click on the same open trigger (separate pointerdown tick then click tick, mirroring Chromium):
    // must keep menu open across pointerdown and cleanly close it on click (NOT reopen!).
    const svgInsideA = moreA.querySelector("svg") as SVGElement;
    act(() => {
      svgInsideA.dispatchEvent(new Event("pointerdown", { bubbles: true, cancelable: true }));
    });
    expect(screen.getByTestId("workbench-session-context-menu")).toBeTruthy();
    act(() => {
      fireEvent.click(moreA);
    });
    expect(screen.queryByTestId("workbench-session-context-menu")).toBeNull();
    expect(moreA.getAttribute("data-state")).toBeNull();

    // Re-open on rowA, then click rowB's trigger -> switches cleanly to rowB
    act(() => {
      moreA.dispatchEvent(new Event("pointerdown", { bubbles: true, cancelable: true }));
    });
    act(() => {
      fireEvent.click(moreA);
    });
    expect(rowA.getAttribute("data-menu-open")).toBe("true");
    act(() => {
      moreB.dispatchEvent(new Event("pointerdown", { bubbles: true, cancelable: true }));
    });
    act(() => {
      fireEvent.click(moreB);
    });
    expect(screen.getByTestId("workbench-session-context-menu")).toBeTruthy();
    expect(rowA.getAttribute("data-menu-open")).toBeNull();
    expect(rowB.getAttribute("data-menu-open")).toBe("true");
  });

  it("H272: 左侧会话栏按 subagent.roster 与实时子会话展示紧凑运行/异常角标，绝不展开缩进子会话行", () => {
    const store = getDefaultStore();
    const nowSec = Math.floor(Date.now() / 1000);
    state.sessions = [
      row("s-bg-run", "Windows 签名链路排查", "default", { last_active: nowSec - 10 }),
      row("s-bg-err", "v1.0.9 启动耗时与缓存排查", "default", { last_active: nowSec - 20 }),
      row("s-bg-idle", "普通单会话对话", "default", { last_active: nowSec - 30 }),
    ];

    store.set(subagentRosterByKeyAtom, {
      [scopedSessionKey({ id: "s-bg-run", profile: "default" })]: {
        session_id: "s-bg-run",
        subagents: 2,
        background: 0,
      },
      [scopedSessionKey({ id: "s-bg-err", profile: "default" })]: {
        session_id: "s-bg-err",
        subagents: 2,
        background: 0,
      },
    });
    store.set(subagentsBySessionAtom, {
      "s-bg-err": [
        {
          id: "sa-err-1",
          parentId: null,
          goal: "检查 CI 打包与公证耗时",
          status: "failed",
          taskCount: 3,
          taskIndex: 0,
          startedAt: 1,
          updatedAt: 2,
          filesRead: [],
          filesWritten: [],
          stream: [],
        },
        {
          id: "sa-run-2",
          parentId: null,
          goal: "分析桌面端启动链路",
          status: "running",
          taskCount: 3,
          taskIndex: 1,
          startedAt: 1,
          updatedAt: 2,
          filesRead: [],
          filesWritten: [],
          stream: [],
        },
      ],
    });

    const { container } = renderSidebar();

    // Only the 3 parent sessions exist — ZERO indented child subagent rows in the sidebar!
    expect(container.querySelectorAll("[data-session-id]")).toHaveLength(3);
    expect(screen.queryByText("检查 CI 打包与公证耗时")).toBeNull();
    expect(screen.queryByText("分析桌面端启动链路")).toBeNull();

    const runRow = container.querySelector('[data-session-id="s-bg-run"]') as HTMLElement;
    const runBadge = runRow.querySelector('[data-testid="session-roster-badge"]') as HTMLElement;
    expect(runBadge).not.toBeNull();
    expect(runBadge.getAttribute("data-tone")).toBe("run");
    expect(runBadge.textContent).toContain("2 运行");

    const errRow = container.querySelector('[data-session-id="s-bg-err"]') as HTMLElement;
    const errBadge = errRow.querySelector('[data-testid="session-roster-badge"]') as HTMLElement;
    expect(errBadge).not.toBeNull();
    expect(errBadge.getAttribute("data-tone")).toBe("err");
    expect(errBadge.textContent).toContain("1 异常 · 2");

    const idleRow = container.querySelector('[data-session-id="s-bg-idle"]') as HTMLElement;
    expect(idleRow.querySelector('[data-testid="session-roster-badge"]')).toBeNull();
  });

  it("H320 Item 6: 多档案切至非默认档案时，非默认会话（含文件夹内）仍常显档案标识，默认档案留白", () => {
    state.activeProfile = "master";
    setProfileCustomLabel("master", "马库斯");
    const folder = createSessionFolder({ name: "核心课题", color: "violet", icon: "spark" })!;
    assignSessionToFolder("m-folder", folder.id, "master");
    state.sessions = [
      row("d-1", "默认档案历史会话", "default"),
      row("m-1", "马库斯的普通对话", "master"),
      row("m-folder", "文件夹里的马库斯对话", "master"),
    ];

    const { container } = renderSidebar();

    // Default profile session stays blank (no noise) even when activeProfile === "master".
    const defaultRow = container.querySelector('[data-session-id="d-1"]') as HTMLElement;
    expect(defaultRow).not.toBeNull();
    expect(defaultRow.querySelector('[data-profile-badge="true"]')).toBeNull();
    expect(screen.queryByTitle(/档案 default|档案 默认档案/)).toBeNull();

    // Non-default sessions (both ungrouped and inside folders) ALWAYS show the profile badge!
    const masterRow = container.querySelector('[data-session-id="m-1"]') as HTMLElement;
    const masterBadge = masterRow.querySelector('[data-profile-badge="true"]') as HTMLElement;
    expect(masterBadge).not.toBeNull();
    expect(masterBadge.textContent).toBe("马库斯");
    expect(masterBadge.getAttribute("title")).toBe("档案 马库斯 (master)");
    expect(masterBadge.closest('[data-hide-on-hover="true"]')).toBeNull();

    const folderRow = container.querySelector('[data-session-id="m-folder"]') as HTMLElement;
    const folderBadge = folderRow.querySelector('[data-profile-badge="true"]') as HTMLElement;
    expect(folderBadge).not.toBeNull();
    expect(folderBadge.textContent).toBe("马库斯");
  });

  it("H320 Item 6: 单档案（仅 default）下不展示任何档案标识", () => {
    state.activeProfile = "default";
    state.sessions = [row("d-only-1", "普通默认会话", "default")];

    const { container } = renderSidebar();
    expect(container.querySelector('[data-profile-badge="true"]')).toBeNull();
  });

  it("H331: 点击快捷归档后右侧出现「立即归档」且左侧为「撤销」，点击立即归档直接收起并只提交一次", () => {
    vi.useFakeTimers();
    try {
      const nowSec = Math.floor(Date.now() / 1000);
      state.sessions = [
        row("s-fast-1", "双击立即归档目标", "default", { last_active: nowSec - 10 }),
        row("s-fast-2", "另一条正常会话", "default", { last_active: nowSec - 20 }),
      ];

      const { container } = renderSidebar({ initialPath: "/tasks/s-fast-1" });
      const targetRow = container.querySelector('[data-session-id="s-fast-1"]') as HTMLElement;
      fireEvent.click(targetRow.querySelector('button[data-archive-action="true"]') as HTMLButtonElement);

      const tray = container.querySelector(
        '[data-archive-undo-tray="true"][data-archive-session-id="s-fast-1"]',
      ) as HTMLElement;
      expect(tray).not.toBeNull();
      const undoBtn = tray.querySelector('button[data-archive-undo-btn="true"]') as HTMLButtonElement;
      const commitNowBtn = tray.querySelector('button[data-archive-commit-now-btn="true"]') as HTMLButtonElement;
      expect(undoBtn.textContent?.trim()).toBe("撤销");
      expect(commitNowBtn.textContent?.trim()).toBe("立即归档");
      expect(undoBtn.compareDocumentPosition(commitNowBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

      fireEvent.click(commitNowBtn);
      expect(tray.getAttribute("data-archive-phase")).toBe("collapsing");
      expect(undoBtn.disabled).toBe(true);
      expect(commitNowBtn.disabled).toBe(true);
      expect(state.archiveMutate).not.toHaveBeenCalled();

      act(() => {
        vi.advanceTimersByTime(ARCHIVE_COLLAPSE_MS);
      });
      expect(state.archiveMutate).toHaveBeenCalledTimes(1);
      expect(state.archiveMutate).toHaveBeenCalledWith({ id: "s-fast-1", profile: "default" });
      expect(screen.getByTestId("location").textContent).toBe("/");
      expect(container.querySelector('[data-session-id="s-fast-2"]')).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
