// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { getDefaultStore } from "jotai";
import { MemoryRouter, Route, Routes, useLocation, useParams } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "@hermes/protocol";
import { parseRoster, type RosterProfile } from "@/lib/bots/roster";
import { chatAgentOf } from "@/lib/bots/bot-chat";
import { toAgents } from "@/lib/bots/roster";
import { agentRosterKey } from "@/hooks/use-agents";
import { chatRuntimeBySessionAtom, createEmptyChatRuntime } from "@/stores/chat";
import { cliDelegationsBySessionAtom } from "@/stores/cli-delegations";
import { subagentsBySessionAtom } from "@/stores/subagents";
import { __resetRailNavOrderForTests } from "@/lib/rail-nav-order";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import { __resetWorkbenchSessionOrderForTests } from "@/lib/workbench-session-order";
import { __resetWorkbenchViewPrefsForTests } from "@/lib/workbench-view-prefs";
import { BotChatIdentityBar } from "@/components/bots/bot-chat-identity-bar";
import { ChatFrostedHeader } from "@/components/chat/chat-frosted-header";
import { ShellToolbarSlotProvider } from "./shell-toolbar-slot-context";
import { resetTopTabMemoryForTests } from "./use-active-top-tab";

const h = vi.hoisted(() => ({
  sessions: [] as SessionSummary[],
  rosterProfiles: [] as RosterProfile[],
  updateAgentMutate: vi.fn(),
}));

vi.mock("@/hooks/use-sessions", () => ({
  useAllProfilesSessions: (_limit?: number, opts?: { includeArchived?: boolean }) => {
    const filtered = opts?.includeArchived
      ? h.sessions
      : h.sessions.filter((item) => !item.archived);
    return {
      data: { sessions: filtered, total: filtered.length, limit: 50, offset: 0 },
      complete: true,
    };
  },
  prefetchSessionMessages: vi.fn(),
  useArchiveSession: () => ({ mutate: vi.fn() }),
  useUnarchiveSession: () => ({ mutateAsync: vi.fn() }),
  useDeleteSessions: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock("@/hooks/use-agents", async () => {
  const roster = await import("@/lib/bots/roster");
  return {
    agentRosterKey: ["agents", "roster"] as const,
    useAgents: () => {
      const agents = roster.toAgents(h.rosterProfiles);
      return {
        profiles: h.rosterProfiles,
        agents,
        visible: agents.filter((a) => !a.hidden),
        hidden: agents.filter((a) => a.hidden),
        others: h.rosterProfiles.filter((p) => !roster.botMetaOf(p)),
        isLoading: false,
        isError: false,
        error: null,
        refetch: vi.fn(),
      };
    },
    useOpenAgentChat: () => ({ mutate: vi.fn(), isPending: false, error: null }),
    useUpdateAgent: () => ({ mutate: h.updateAgentMutate, isPending: false }),
    useEditAgent: () => ({ mutate: vi.fn(), isPending: false }),
    useAgentAvatar: () => ({ data: undefined }),
  };
});

vi.mock("@/hooks/use-gateway", () => ({
  useGateway: () => ({ setSessionTitle: vi.fn(), resumeSession: vi.fn() }),
}));

vi.mock("@/hooks/use-gateway-restart", () => ({
  useGatewayRestartAction: () => ({
    restart: vi.fn(),
    phase: "idle",
    busy: false,
    locked: false,
    message: null,
  }),
}));

vi.mock("@/hooks/use-status", () => ({
  useStatus: () => ({ data: { version: "1.0.7" }, isError: false }),
}));

vi.mock("@/hooks/use-memory-pending", () => ({
  useMemoryPendingSummary: () => ({ data: { pendingCount: 0 } }),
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
  useActiveProfileName: () => "default",
  useProfiles: () => ({
    data: [
      { name: "default", model: "claude-opus-4-6", provider: "anthropic" },
      { name: "memo", model: "claude-sonnet-4-6", provider: "anthropic" },
      { name: "reviewer", model: "gpt-5.4", provider: "openai" },
    ],
  }),
}));

vi.mock("@/components/profiles/profile-editors", () => ({
  ProfileSoulDialog: () => null,
  ProfileModelDialog: () => null,
}));

import { AppSidebar } from "./app-sidebar";

function makeSession(
  id: string,
  title: string,
  profile = "default",
  overrides: Partial<SessionSummary> = {},
): SessionSummary {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    id,
    title,
    model: "claude-opus-4-6",
    started_at: nowSec - 120,
    ended_at: nowSec - 60,
    last_active: nowSec - 60,
    message_count: 4,
    input_tokens: 0,
    output_tokens: 0,
    estimated_cost_usd: null,
    profile,
    ...overrides,
  };
}

function TaskDetailHarness() {
  const { taskId } = useParams();
  const location = useLocation();
  const ownerProfile = new URLSearchParams(location.search).get("profile") ?? "default";
  const agents = toAgents(h.rosterProfiles);
  const matched = h.sessions.find((s) => s.id === taskId);
  const chatAgent = chatAgentOf(agents, {
    profile: ownerProfile,
    title: matched?.title,
    sessionIds: [taskId],
  });

  return (
    <main data-testid="task-detail-main">
      <ChatFrostedHeader
        title={chatAgent ? chatAgent.label : matched?.title ?? "对话详情"}
        sub={!chatAgent && ownerProfile !== "default" ? `档案 ${ownerProfile}` : undefined}
        botIdentity={chatAgent ? <BotChatIdentityBar agent={chatAgent} /> : undefined}
        previewOpen={false}
        previewToggleTitle="预览面板"
        subagentActive={0}
        onTogglePreview={vi.fn()}
        sessionYolo={{
          sessionYolo: false,
          globalYolo: false,
          busy: false,
          unsupported: false,
          onToggle: vi.fn(),
          onOpenGlobalSettings: vi.fn(),
        }}
        conversationWidthMode="large"
        onConversationWidthChange={vi.fn()}
        checkpointsOpen={false}
        onToggleCheckpoints={vi.fn()}
      />
    </main>
  );
}

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{`${location.pathname}${location.search}`}</div>;
}

function renderWorkbench(initialPath = "/") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(agentRosterKey, h.rosterProfiles);
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[initialPath]}>
        <ShellToolbarSlotProvider>
          <AppSidebar />
          <LocationProbe />
          <Routes>
            <Route path="/" element={<div data-testid="home-view">首页</div>} />
            <Route path="/tasks/:taskId" element={<TaskDetailHarness />} />
            <Route path="/agents" element={<div data-testid="agents-page">智能体目录页</div>} />
          </Routes>
        </ShellToolbarSlotProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function resetStores() {
  const store = getDefaultStore();
  store.set(chatRuntimeBySessionAtom, {});
  store.set(subagentsBySessionAtom, {});
  store.set(cliDelegationsBySessionAtom, {});
  __resetRailNavOrderForTests();
  __resetUiStoreForTests();
  __resetWorkbenchSessionOrderForTests();
  __resetWorkbenchViewPrefsForTests();
  resetTopTabMemoryForTests();
}

describe("H116 Option A — In-place Bot chats inside「对话」", () => {
  beforeEach(() => {
    resetStores();
    h.updateAgentMutate.mockReset();
    const nowSec = Math.floor(Date.now() / 1000);
    h.rosterProfiles = parseRoster({
      profiles: [
        { name: "default", is_default: true },
        {
          name: "memo",
          description: "记录日程与会议待办",
          model: "claude-sonnet-4-6",
          ui_meta: { "hermes-bots": { title: "备忘官", blob: "blob-02" } },
          canonical_session: {
            id: "bot-memo-1",
            resolved_id: "bot-memo-2",
            preview: "明天的评审议程已整理好",
            last_active: nowSec - 30,
          },
        },
        {
          name: "reviewer",
          description: "代码审查与边界校验",
          model: "gpt-5.4",
          ui_meta: { "hermes-bots": { title: "审稿人", blob: "blob-05" } },
          canonical_session: {
            id: "bot-rev-1",
            resolved_id: "bot-rev-1",
            preview: "上周遗留的 2 项边界校验均已合入",
            last_active: nowSec - 180,
          },
        },
        {
          name: "freshbot",
          description: "未开聊的新智能体",
          model: "deepseek-v4-flash",
          ui_meta: { "hermes-bots": { title: "新助手" } },
        },
        {
          name: "secretbot",
          description: "隐藏的智能体",
          model: "claude-sonnet-4-6",
          ui_meta: { "hermes-bots": { title: "隐藏助手", hidden: true } },
          canonical_session: {
            id: "bot-hid-1",
            resolved_id: "bot-hid-1",
            preview: "历史记录",
            last_active: nowSec - 600,
          },
        },
      ],
    });
    h.sessions = [
      makeSession("s-reg-1", "重构侧边栏路由状态管理", "default", {
        preview: "已定位 routeRailView 强切逻辑",
      }),
    ];
  });

  afterEach(() => {
    cleanup();
    resetStores();
  });

  it("opens a Bot session in-place at /tasks/:id, keeps「对话」active & highlighted, shows BotChatIdentityBar, and hides it on regular sessions", () => {
    const { container } = renderWorkbench("/");

    // Unchatted bot & hidden idle bot do NOT flood the「对话」sidebar
    expect(container.querySelector('[data-agent-name="freshbot"]')).toBeNull();
    expect(container.querySelector('[data-agent-name="secretbot"]')).toBeNull();

    // Active/recent bots appear cleanly with Bot display name and「常驻」badge
    const memoRow = container.querySelector(
      '[data-session-id="bot-memo-2"][data-bot-session="true"]',
    ) as HTMLElement;
    expect(memoRow).not.toBeNull();
    expect(memoRow.textContent).toContain("备忘官");
    expect(memoRow.textContent).toContain("常驻");

    // Clicking the Bot row navigates to /tasks/:id?profile=memo (NOT /agents/...)
    fireEvent.click(memoRow);
    expect(screen.getByTestId("location").textContent).toBe("/tasks/bot-memo-2?profile=memo");

    // Left rail MUST stay on「对话」, NEVER force-jumping to「智能体」
    const chatsNavBtn = screen.getByRole("button", { name: "对话" });
    const agentsNavBtn = screen.getByRole("button", { name: "智能体" });
    expect(chatsNavBtn.getAttribute("data-active")).toBe("true");
    expect(chatsNavBtn.getAttribute("aria-current")).toBe("page");
    expect(agentsNavBtn.getAttribute("data-active")).toBeNull();

    // Rail 2「对话」pane remains visible and highlights the active Bot row
    expect(screen.getByTestId("workbench-chats-pane")).toBeTruthy();
    expect(screen.queryByTestId("workbench-agents-pane")).toBeNull();
    expect(memoRow.getAttribute("data-active")).toBe("true");

    // Lightweight Bot identity header is visible in the chat header
    const identityBar = screen.getByTestId("bot-chat-identity-bar");
    expect(identityBar.textContent).toContain("备忘官");
    expect(identityBar.textContent).toContain("@memo");
    expect(screen.getByTestId("bot-chat-profile-pill").textContent).toBe("档案 memo");

    // Clicking a regular session opens /tasks/s-reg-1 and does NOT render BotChatIdentityBar
    const regRow = container.querySelector('[data-session-id="s-reg-1"]') as HTMLElement;
    fireEvent.click(regRow);
    expect(screen.getByTestId("location").textContent).toBe("/tasks/s-reg-1");
    expect(screen.queryByTestId("bot-chat-identity-bar")).toBeNull();
    expect(screen.getByRole("heading", { name: "重构侧边栏路由状态管理" })).toBeTruthy();
  });

  it("links the Bot header config shortcut cleanly to /agents", () => {
    renderWorkbench("/tasks/bot-memo-2?profile=memo");

    expect(screen.getByTestId("bot-chat-identity-bar")).toBeTruthy();
    expect(screen.getByRole("button", { name: "对话" }).getAttribute("data-active")).toBe("true");

    fireEvent.click(screen.getByTestId("bot-chat-manage-agents-link"));
    expect(screen.getByTestId("location").textContent).toBe("/agents");
    expect(screen.getByTestId("agents-page")).toBeTruthy();
    expect(screen.getByRole("button", { name: "智能体" }).getAttribute("data-active")).toBe("true");
  });

  it("eliminates ghost rows: streaming Bot shows once in 进行中 with Bot label and stays smoothly in 最近对话 after finishing", () => {
    const store = getDefaultStore();
    store.set(chatRuntimeBySessionAtom, {
      "bot-memo-2": {
        ...createEmptyChatRuntime(Math.floor(Date.now() / 1000)),
        streamStatus: "streaming",
        messages: [
          {
            id: "u1",
            sessionId: "bot-memo-2",
            role: "user",
            status: "complete",
            createdAt: 1,
            parts: [{ type: "text", text: "备忘，你在吗" }],
          },
        ],
      },
    });

    const { container } = renderWorkbench("/");

    // Exactly ONE row for bot-memo-2, placed in 进行中 with Bot display name (not "备忘，你在吗")
    const memoRows = container.querySelectorAll('[data-session-id="bot-memo-2"]');
    expect(memoRows).toHaveLength(1);
    const activeGroup = container.querySelector('[data-group-key="active"]') as HTMLElement;
    expect(activeGroup).not.toBeNull();
    const runningMemo = activeGroup.querySelector('[data-session-id="bot-memo-2"]') as HTMLElement;
    expect(runningMemo).not.toBeNull();
    expect(runningMemo.getAttribute("data-visual-status")).toBe("running");
    expect(runningMemo.getAttribute("aria-label")).toBe("备忘官");

    // Once streaming completes, the Bot row does NOT vanish — it settles into 最近对话
    act(() => {
      store.set(chatRuntimeBySessionAtom, {
        "bot-memo-2": {
          ...createEmptyChatRuntime(Math.floor(Date.now() / 1000)),
          streamStatus: "complete",
          messages: [
            {
              id: "u1",
              sessionId: "bot-memo-2",
              role: "user",
              status: "complete",
              createdAt: 1,
              parts: [{ type: "text", text: "备忘，你在吗" }],
            },
            {
              id: "a1",
              sessionId: "bot-memo-2",
              role: "assistant",
              status: "complete",
              createdAt: 2,
              parts: [{ type: "text", text: "在的，两件事都已处理好。" }],
            },
          ],
        },
      });
    });

    expect(container.querySelector('[data-group-key="active"]')).toBeNull();
    const recentGroup = container.querySelector('[data-group-key="recent"]') as HTMLElement;
    const settledMemo = recentGroup.querySelector('[data-session-id="bot-memo-2"]') as HTMLElement;
    expect(settledMemo).not.toBeNull();
    expect(settledMemo.getAttribute("aria-label")).toBe("备忘官");
    expect(settledMemo.textContent).toContain("在的，两件事都已处理好。");
  });

  it("supports session type filter (全部 / 普通 / 智能体), @handle search, and Bot-safe right-click context menu", () => {
    const { container } = renderWorkbench("/");

    // Filter popover: 智能体 only
    fireEvent.click(screen.getByTestId("workbench-filter-trigger"));
    fireEvent.click(screen.getByRole("radio", { name: "智能体" }));
    expect(container.querySelector('[data-session-id="bot-memo-2"]')).not.toBeNull();
    expect(container.querySelector('[data-session-id="s-reg-1"]')).toBeNull();

    // Filter popover: 普通 only
    fireEvent.click(screen.getByRole("radio", { name: "普通" }));
    expect(container.querySelector('[data-session-id="s-reg-1"]')).not.toBeNull();
    expect(container.querySelector('[data-session-id="bot-memo-2"]')).toBeNull();

    // Reset back to 全部
    fireEvent.click(screen.getByRole("radio", { name: "全部" }));
    expect(container.querySelector('[data-session-id="bot-memo-2"]')).not.toBeNull();

    // Search by @handle matches Bot canonical session
    fireEvent.click(screen.getByTestId("workbench-search-toggle"));
    fireEvent.change(screen.getByTestId("workbench-session-search"), {
      target: { value: "@reviewer" },
    });
    expect(container.querySelector('[data-session-id="bot-rev-1"]')).not.toBeNull();
    expect(container.querySelector('[data-session-id="bot-memo-2"]')).toBeNull();
    expect(container.querySelector('[data-session-id="s-reg-1"]')).toBeNull();

    // Right-click menu on Bot canonical chat hides 分叉/重命名/删除 and offers 管理智能体 + 从列表收起
    const revRow = container.querySelector('[data-session-id="bot-rev-1"]') as HTMLElement;
    fireEvent.contextMenu(revRow, { clientX: 160, clientY: 220 });
    expect(screen.queryByRole("menuitem", { name: /分叉/ })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: /重命名/ })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: /删除/ })).toBeNull();
    expect(screen.getByRole("menuitem", { name: /管理智能体/ })).toBeTruthy();

    fireEvent.click(screen.getByRole("menuitem", { name: /从列表收起/ }));
    expect(h.updateAgentMutate).toHaveBeenCalledWith({
      name: "reviewer",
      patch: { hidden: true },
    });
  });
});
