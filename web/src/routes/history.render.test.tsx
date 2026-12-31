// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import fs from "node:fs";
import path from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { getDefaultStore } from "jotai";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "@hermes/protocol";
import { chatRuntimeBySessionAtom, createEmptyChatRuntime } from "@/stores/chat";
import { cliDelegationsBySessionAtom } from "@/stores/cli-delegations";
import { subagentsBySessionAtom } from "@/stores/subagents";
import { pinSession, readPinnedSessionIds, unpinSessions } from "@/lib/session-ui-state";
import { __resetProfileCustomLabelsForTests, setProfileCustomLabel } from "@/lib/profile-display";
import { __resetUiStoreForTests } from "@/lib/ui-store";

const state = vi.hoisted(() => ({
  sessionsByProfile: { default: [] as SessionSummary[] } as Record<string, SessionSummary[]>,
  profiles: [{ name: "default" }] as Array<{ name: string }>,
  prefetchSpy: vi.fn(),
}));

vi.mock("@/hooks/use-sessions", () => ({
  useSessions: (_limit?: number, _offset?: number, opts?: { profile?: string }) => {
    const list = state.sessionsByProfile[opts?.profile ?? "default"] ?? [];
    return {
      data: { sessions: list, total: list.length, limit: 200, offset: 0 },
      isLoading: false,
      isError: false,
    };
  },
  useAllProfilesSessions: () => {
    const list = Object.values(state.sessionsByProfile).flat();
    return {
      data: { sessions: list, total: list.length, limit: 200, offset: 0 },
      isLoading: false,
      isError: false,
      complete: true,
    };
  },
  prefetchSessionMessages: (...args: unknown[]) => state.prefetchSpy(...args),
  useArchiveSession: () => ({ mutate: vi.fn() }),
  useUnarchiveSession: () => ({ mutate: vi.fn() }),
  useBulkArchiveSessions: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDeleteSessions: () => ({ mutateAsync: vi.fn(), isPending: false }),
  describeArchiveFailure: () => null,
}));
vi.mock("@/hooks/use-gateway", () => ({
  useGateway: () => ({ setSessionTitle: vi.fn(), resumeSession: vi.fn() }),
}));
vi.mock("@/hooks/use-session-branch", () => ({
  useSessionBranch: () => ({ branchSession: vi.fn(), branchingSessionId: null, error: "", clearError: vi.fn() }),
}));
vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
  useProfiles: () => ({ data: state.profiles }),
}));

import { runtime as desktopRuntime } from "@/lib/runtime";
import { addWorkspaceProjectFolder, rememberSessionWorkspace, rememberWorkspaceProject } from "@/lib/workspaces";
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

function CurrentSearch() {
  return <output data-testid="search">{useLocation().search}</output>;
}

function renderHistory(entry = "/history") {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[entry]}>
        <CurrentSearch />
        <HistoryRoute />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("HistoryRoute 5-state semantic icons", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    const store = getDefaultStore();
    store.set(chatRuntimeBySessionAtom, {});
    store.set(subagentsBySessionAtom, {});
    store.set(cliDelegationsBySessionAtom, {});
    state.sessionsByProfile = { default: [] };
    state.profiles = [{ name: "default" }];
    state.prefetchSpy.mockReset();
    __resetUiStoreForTests();
    __resetProfileCustomLabelsForTests();
  });

  it("按项目的所有文件夹筛选，清除工作区后保留其他查询参数", () => {
    const path = "/文档/A+B 100%";
    const project = rememberWorkspaceProject(path)!;
    addWorkspaceProjectFolder(project.id, "/src/other");
    rememberSessionWorkspace("one", path);
    rememberSessionWorkspace("two", "/src/other");
    rememberSessionWorkspace("three", "/outside");
    state.sessionsByProfile.default = [
      session("one", "主目录任务"), session("two", "关联目录任务"), session("three", "无关任务"),
    ];
    renderHistory(`/history?keep=yes&workspace=${encodeURIComponent(path + "/")}`);
    expect(screen.getByText("主目录任务")).toBeTruthy();
    expect(screen.getByText("关联目录任务")).toBeTruthy();
    expect(screen.queryByText("无关任务")).toBeNull();
    expect(screen.queryByText(/显示前.*条/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /清除工作区筛选/ }));
    expect(screen.getByText("无关任务")).toBeTruthy();
    expect(screen.getByTestId("search").textContent).toBe("?keep=yes");
  });

  it("keeps an empty workspace filter removable", () => {
    state.sessionsByProfile.default = [session("outside", "其他项目")];
    renderHistory("/history?workspace=%2Fempty");
    expect(screen.queryByText("其他项目")).toBeNull();
    expect(screen.getByText("没有符合筛选条件的对话")).toBeTruthy();
    expect(screen.queryByText("还没有对话")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /清除工作区筛选/ }));
    expect(screen.getByText("其他项目")).toBeTruthy();
  });

  it("renders unified 5-state icons, legend pills, no ID/daily-token clutter, and preserves exact [data-status] row count", () => {
    const store = getDefaultStore();
    pinSession("h-pinned");
    state.sessionsByProfile = {
      default: [
        session("h-human", "命令待人工审批"),
        session("h-run", "正在生成分析报告"),
        session("h-wait", "后台巡检任务"),
        session("h-err", "超时失败任务", { end_reason: "error" }),
        session("h-done", "常规已完成任务"),
        session("h-pinned", "置顶总控任务"),
      ],
    };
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

    // ID column and daily token counter removed (P1-7)
    expect(main.textContent).not.toContain("tokens");
    expect(main.querySelector('[class*="headerStat"]')).toBeNull();
    expect(main.textContent).not.toMatch(/今天\s*[\d.,]+\s*[kKmM]?\s*Token/);
    const colHeaders = Array.from(main.querySelectorAll('[aria-hidden="true"] > span')).map((el) => el.textContent);
    expect(colHeaders).not.toContain("ID");

    // Inline legend icons rendered inside 运行中 / 已完成 / 失败 filter pills (UI-11: decorative running icon must not spin)
    const runningTab = screen.getByRole("tab", { name: /^运行中/ });
    const doneTab = screen.getByRole("tab", { name: /^已完成/ });
    const failedTab = screen.getByRole("tab", { name: /^失败/ });
    const runningTabIcon = runningTab.querySelector('[data-session-status="running"]');
    expect(runningTabIcon).not.toBeNull();
    expect(runningTabIcon?.getAttribute("data-animated")).toBe("false");
    expect(doneTab.querySelector('[data-session-status="completed"]')).not.toBeNull();
    expect(failedTab.querySelector('[data-session-status="error"]')).not.toBeNull();

    // Unified 5-state + pinnedCompleted glyphs rendered inside /history rows
    expect(main.querySelector('[data-session-status="needs_human"]')).not.toBeNull();
    expect(main.querySelector('[data-session-status="running"]')).not.toBeNull();
    expect(main.querySelector('[data-session-status="waiting"]')).not.toBeNull();
    expect(main.querySelector('[data-session-status="error"]')).not.toBeNull();
    expect(main.querySelector('[data-session-status="completed"]')).not.toBeNull();
    expect(main.querySelector('[data-session-status="pinned_completed"]')).not.toBeNull();

    // Filter tabs group active states into 运行中 (3), completed into 已完成 (2), error into 失败 (1)
    fireEvent.click(runningTab);
    expect(main.querySelectorAll("[data-status]")).toHaveLength(3);

    fireEvent.click(doneTab);
    expect(main.querySelectorAll("[data-status]")).toHaveLength(2);

    fireEvent.click(failedTab);
    expect(main.querySelectorAll("[data-status]")).toHaveLength(1);

    unpinSessions(["h-pinned"]);
  });

  it("keeps top filter bar and profile tabs visible when selecting an empty profile and lets user switch back", () => {
    vi.spyOn(desktopRuntime, "isManaged").mockReturnValue(true);
    state.profiles = [{ name: "default" }, { name: "sandbox" }];
    state.sessionsByProfile = {
      default: [session("s-1", "默认档案会话")],
      sandbox: [],
    };

    renderHistory();

    expect(screen.getByText("默认档案会话")).toBeTruthy();
    const sandboxTab = screen.getByRole("tab", { name: "sandbox" });
    fireEvent.click(sandboxTab);

    // Filter bar & profile switcher stay visible; empty state renders only in list area
    expect(screen.getByRole("tablist", { name: "档案筛选" })).toBeTruthy();
    expect(screen.getByRole("tablist", { name: "状态筛选" })).toBeTruthy();
    expect(screen.getByText("档案「sandbox」还没有对话")).toBeTruthy();

    // Switching back via top profile tab restores default sessions
    fireEvent.click(screen.getByRole("tab", { name: "默认档案" }));
    expect(screen.getByText("默认档案会话")).toBeTruthy();
  });

  it("mounts row action Popover on demand and debounces hover prefetch by 120ms", () => {
    vi.useFakeTimers();
    state.sessionsByProfile = {
      default: [session("s-a", "对话 A"), session("s-b", "对话 B")],
    };

    renderHistory();

    // No menu mounted until trigger is clicked
    expect(screen.queryByRole("menu")).toBeNull();
    const moreButtons = screen.getAllByRole("button", { name: "对话操作" });
    fireEvent.click(moreButtons[0]!);
    expect(screen.getByRole("menu")).toBeTruthy();

    // Rapid hover across rows cancels previous timer; only settled hover >=120ms prefetches
    const rowA = screen.getByText("对话 A").closest("[data-status]")!;
    const rowB = screen.getByText("对话 B").closest("[data-status]")!;
    fireEvent.mouseEnter(rowA);
    vi.advanceTimersByTime(60);
    fireEvent.mouseLeave(rowA);
    fireEvent.mouseEnter(rowB);
    vi.advanceTimersByTime(119);
    expect(state.prefetchSpy).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(state.prefetchSpy).toHaveBeenCalledTimes(1);
    expect(state.prefetchSpy).toHaveBeenCalledWith(expect.anything(), "default", "s-b");
  });

  it("never prunes cross-profile or Chief of Staff pinned sessions when opening /history or switching profile tabs", () => {
    vi.spyOn(desktopRuntime, "isManaged").mockReturnValue(true);
    state.profiles = [
      { name: "default" },
      { name: "chief-of-staff" },
      { name: "sandbox" },
    ];
    state.sessionsByProfile = {
      default: [session("default-pinned", "默认置顶会话"), session("default-other", "普通会话")],
      "chief-of-staff": [session("chief-bot-chat", "幕僚长常驻对话", { profile: "chief-of-staff" })],
      sandbox: [],
    };
    pinSession("default-pinned");
    pinSession("chief-bot-chat");
    pinSession("sandbox-pinned");

    renderHistory();

    // Viewing default profile must keep chief-of-staff and sandbox pins intact.
    expect(Array.from(readPinnedSessionIds())).toEqual([
      "default-pinned",
      "chief-bot-chat",
      "sandbox-pinned",
    ]);

    // Switching to an empty profile tab must still preserve all pinned sessions across profiles.
    fireEvent.click(screen.getByRole("tab", { name: "sandbox" }));
    expect(screen.getByText("档案「sandbox」还没有对话")).toBeTruthy();
    expect(Array.from(readPinnedSessionIds())).toEqual([
      "default-pinned",
      "chief-bot-chat",
      "sandbox-pinned",
    ]);
  });

  it("H269: places search box on its own row below filter rows, merges duplicate 桌面端 sources, keeps QQ inline, and shows Chinese profile labels", () => {
    vi.spyOn(desktopRuntime, "isManaged").mockReturnValue(true);
    setProfileCustomLabel("cfo", "财务官");
    setProfileCustomLabel("researcher", "研究员");
    state.profiles = [
      { name: "default" },
      { name: "cfo" },
      { name: "researcher" },
      { name: "sandbox" },
    ];
    state.sessionsByProfile = {
      default: [
        session("s-gui", "GUI 会话", { source: "gui" }),
        session("s-gw", "Gateway 会话", { source: "gateway" }),
        session("s-desk", "Desktop 会话", { source: "desktop" }),
        session("s-wechat", "微信会话", { source: "weixin" }),
        session("s-feishu", "飞书会话", { source: "feishu" }),
        session("s-web", "网页会话", { source: "web" }),
        session("s-cli", "CLI 会话", { source: "cli" }),
        session("s-qq", "QQ 群机器人会话", { source: "qqbot" }),
        session("s-cron", "定时任务会话", { source: "cron" }),
      ],
      cfo: [],
      researcher: [],
      sandbox: [],
    };

    renderHistory();

    // 1. Search row lives below both status/source row and archive/profile row
    const statusTablist = screen.getByRole("tablist", { name: "状态筛选" });
    const archiveTablist = screen.getByRole("tablist", { name: "归档筛选" });
    const searchRow = screen.getByTestId("history-search-row");
    const searchInput = screen.getByPlaceholderText("搜索标题或会话 ID…");
    expect(searchRow.contains(searchInput)).toBe(true);
    expect(statusTablist.parentElement?.contains(searchInput)).toBe(false);
    expect(
      Boolean(
        statusTablist.compareDocumentPosition(searchRow) & Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);
    expect(
      Boolean(
        archiveTablist.compareDocumentPosition(searchRow) & Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);

    // 2. gui + gateway + desktop merge into ONE single 桌面端 radio pill with count 3
    const desktopRadios = screen.getAllByRole("radio", { name: /^桌面端/ });
    expect(desktopRadios).toHaveLength(1);
    expect(desktopRadios[0]?.textContent).toContain("3");

    // 3. QQ renders directly inline (INLINE_SOURCE_LIMIT >= 8) rather than hidden in 更多
    expect(screen.getByRole("radio", { name: /^QQ/ })).toBeTruthy();

    // 4. Profile tabs show Chinese display labels and safely fall back to raw slug when unnamed
    const profileTablist = screen.getByRole("tablist", { name: "档案筛选" });
    const tabLabels = Array.from(profileTablist.querySelectorAll('[role="tab"]')).map(
      (el) => el.textContent?.trim(),
    );
    expect(tabLabels).toEqual(["全部档案", "默认档案", "财务官", "研究员", "sandbox"]);
  });

  it("H278: keeps /history bulk toolbar 28px buttons single-line and wrappable at narrow viewports without overflow", () => {
    const cssPath = path.resolve(process.cwd(), "src/routes/history.module.css");
    const css = fs.readFileSync(cssPath, "utf8");

    const bulkBarMatch = css.match(/\.bulkBar\s*\{([^}]*)\}/);
    expect(bulkBarMatch?.[1]).toContain("flex-wrap: wrap");

    const bulkButtonMatch = css.match(/\.bulkBar button\s*\{([^}]*)\}/);
    expect(bulkButtonMatch?.[1]).toContain("white-space: nowrap");
    expect(bulkButtonMatch?.[1]).toContain("flex-shrink: 0");
    expect(bulkButtonMatch?.[1]).toContain("display: inline-flex");
    expect(bulkButtonMatch?.[1]).toContain("align-items: center");
    expect(bulkButtonMatch?.[1]).toContain("line-height: 1");

    state.sessionsByProfile = {
      default: [session("s-bulk-1", "批量操作会话")],
    };
    renderHistory();
    fireEvent.click(screen.getByRole("button", { name: "批量操作" }));
    expect(screen.getByRole("button", { name: "全选筛选结果" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "退出批量操作" })).toBeTruthy();
  });

  it("H323: 消费 /history?profile=<非默认档案> 与 __all__，非法档案安全回退，切 Tab 同步 URL 且不干扰 workspace", () => {
    vi.spyOn(desktopRuntime, "isManaged").mockReturnValue(true);
    setProfileCustomLabel("researcher", "研究员");
    setProfileCustomLabel("reviewer", "审稿人");
    state.profiles = [
      { name: "default" },
      { name: "researcher" },
      { name: "reviewer" },
    ];
    state.sessionsByProfile = {
      default: [session("def-1", "默认档案任务", { profile: "default" })],
      researcher: [session("res-1", "研究员专题调研", { profile: "researcher" })],
      reviewer: [session("rev-1", "审稿人终审记录", { profile: "reviewer" })],
    };

    // 1. 直接打开 /history?profile=researcher：展示研究员会话并高亮对应 Tab
    renderHistory("/history?profile=researcher");
    expect(screen.getByText("研究员专题调研")).toBeTruthy();
    expect(screen.queryByText("默认档案任务")).toBeNull();
    expect(screen.getByRole("tab", { name: "研究员" }).getAttribute("aria-selected")).toBe("true");

    // 2. 切到全部档案与默认档案时同步更新/清理 URL 中的 profile 参数
    fireEvent.click(screen.getByRole("tab", { name: "全部档案" }));
    expect(screen.getByTestId("search").textContent).toBe("?profile=__all__");
    expect(screen.getByText("默认档案任务")).toBeTruthy();
    expect(screen.getByText("研究员专题调研")).toBeTruthy();
    expect(screen.getByText("审稿人终审记录")).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "默认档案" }));
    expect(screen.getByTestId("search").textContent).toBe("");
    expect(screen.getByText("默认档案任务")).toBeTruthy();
    expect(screen.queryByText("研究员专题调研")).toBeNull();

    cleanup();

    // 3. ?profile=__all__ 初始直达全部档案
    renderHistory("/history?profile=__all__");
    expect(screen.getByRole("tab", { name: "全部档案" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("默认档案任务")).toBeTruthy();
    expect(screen.getByText("研究员专题调研")).toBeTruthy();

    cleanup();

    // 4. 非法 profile 参数不落空，安全回退到当前活跃档案（default）
    renderHistory("/history?profile=deleted-ghost");
    expect(screen.getByText("默认档案任务")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "默认档案" }).getAttribute("aria-selected")).toBe("true");

    cleanup();

    // 5. 同时带 ?workspace= 与 ?profile= 时，切换档案 Tab 不干扰 workspace 参数
    const wsPath = "/proj/demo";
    rememberSessionWorkspace("res-1", wsPath, "researcher");
    rememberSessionWorkspace("rev-1", wsPath, "reviewer");
    renderHistory(`/history?workspace=${encodeURIComponent(wsPath)}&profile=researcher`);
    expect(screen.getByText("研究员专题调研")).toBeTruthy();
    expect(screen.queryByText("审稿人终审记录")).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "审稿人" }));
    expect(screen.getByText("审稿人终审记录")).toBeTruthy();
    const afterSwitchParams = new URLSearchParams(screen.getByTestId("search").textContent || "");
    expect(afterSwitchParams.get("workspace")).toBe(wsPath);
    expect(afterSwitchParams.get("profile")).toBe("reviewer");

    fireEvent.click(screen.getByRole("tab", { name: "默认档案" }));
    const afterResetParams = new URLSearchParams(screen.getByTestId("search").textContent || "");
    expect(afterResetParams.get("workspace")).toBe(wsPath);
    expect(afterResetParams.get("profile")).toBeNull();
  });

  it("H323: profiles 延迟加载就绪及路由 URL 变更时均正确同步 ?profile=", () => {
    vi.spyOn(desktopRuntime, "isManaged").mockReturnValue(true);
    setProfileCustomLabel("researcher", "研究员");
    setProfileCustomLabel("reviewer", "审稿人");
    state.sessionsByProfile = {
      default: [session("def-1", "默认档案任务", { profile: "default" })],
      researcher: [session("res-1", "研究员专题调研", { profile: "researcher" })],
      reviewer: [session("rev-1", "审稿人终审记录", { profile: "reviewer" })],
    };
    state.profiles = [];

    function NavControls() {
      const navigate = useNavigate();
      return (
        <button type="button" onClick={() => navigate("/history?profile=reviewer")}>
          跳去审稿人历史
        </button>
      );
    }

    const qc = new QueryClient();
    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/history?profile=researcher"]}>
          <CurrentSearch />
          <NavControls />
          <HistoryRoute />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    // profiles 加载完成后自动生效到 URL 指定的 researcher
    state.profiles = [{ name: "default" }, { name: "researcher" }, { name: "reviewer" }];
    rerender(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/history?profile=researcher"]}>
          <CurrentSearch />
          <NavControls />
          <HistoryRoute />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByText("研究员专题调研")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "研究员" }).getAttribute("aria-selected")).toBe("true");

    // 已挂载状态下 URL ?profile= 变更时同步切换
    fireEvent.click(screen.getByRole("button", { name: "跳去审稿人历史" }));
    expect(screen.getByText("审稿人终审记录")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "审稿人" }).getAttribute("aria-selected")).toBe("true");
  });
});
