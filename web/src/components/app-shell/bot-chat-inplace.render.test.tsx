// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { getDefaultStore } from "jotai";
import { MemoryRouter, Route, Routes, useLocation, useNavigate, useParams } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "@hermes/protocol";
import { parseRoster, toAgents, type RosterProfile } from "@/lib/bots/roster";
import { chatAgentOf } from "@/lib/bots/bot-chat";
import { agentRosterKey } from "@/hooks/use-agents";
import { chatRuntimeBySessionAtom, createEmptyChatRuntime } from "@/stores/chat";
import { cliDelegationsBySessionAtom } from "@/stores/cli-delegations";
import { subagentsBySessionAtom } from "@/stores/subagents";
import { __resetRailNavOrderForTests } from "@/lib/rail-nav-order";
import { __resetSessionProfilesForTests, rememberSessionProfile } from "@/lib/session-profile";
import { rememberSessionTitleOverride } from "@/lib/session-ui-state";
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
    useOpenAgentChat: () => {
      const navigate = useNavigate();
      return {
        mutate: (name: string) => {
          const agents = roster.toAgents(h.rosterProfiles);
          const target = agents.find((a) => a.name === name);
          const sid = target?.canonical?.resolvedId ?? `bot-${name}-new`;
          roster.rememberAgentCanonicalSession(name, sid);
          navigate(`/tasks/${sid}?profile=${encodeURIComponent(name)}`);
        },
        isPending: false,
        error: null,
      };
    },
    useUpdateAgent: () => ({ mutate: h.updateAgentMutate, isPending: false }),
    useEditAgent: () => ({ mutate: vi.fn(), isPending: false }),
    useAgentAvatar: () => ({ data: undefined }),
  };
});

vi.mock("@/hooks/use-gateway", () => ({
  useGateway: () => ({ setSessionTitle: vi.fn(), resumeSession: vi.fn() }),
}));

vi.mock("@/hooks/use-status", () => ({
  useStatus: () => ({ data: { version: "1.0.9", gateway_state: "running" }, isError: false }),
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

function renderWorkbench(initialPath = "/", seedRoster = true) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (seedRoster) {
    qc.setQueryData(agentRosterKey, h.rosterProfiles);
  }
  const view = render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[initialPath]}>
        <ShellToolbarSlotProvider>
          <AppSidebar />
          <LocationProbe />
          <Routes>
            <Route path="/" element={<div data-testid="home-view">首页</div>} />
            <Route path="/tasks/:taskId" element={<TaskDetailHarness />} />
            <Route path="/agents" element={<div data-testid="agents-page">智能体目录页</div>} />
            <Route path="/models" element={<div data-testid="models-page">模型页</div>} />
          </Routes>
        </ShellToolbarSlotProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...view, qc };
}

function resetStores() {
  const store = getDefaultStore();
  store.set(chatRuntimeBySessionAtom, {});
  store.set(subagentsBySessionAtom, {});
  store.set(cliDelegationsBySessionAtom, {});
  __resetRailNavOrderForTests();
  __resetSessionProfilesForTests();
  __resetUiStoreForTests();
  __resetWorkbenchSessionOrderForTests();
  __resetWorkbenchViewPrefsForTests();
  resetTopTabMemoryForTests();
}

describe("H241 Complete UI-Level Decoupling between「对话」and「智能体」", () => {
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
      // Even if backend returns a Bot Chat row,「对话」must strictly exclude it.
      makeSession("bot-memo-2", "Bot Chat", "memo", {
        preview: "明天的评审议程已整理好",
      }),
      // A regular non-canonical session under an agent's profile still belongs in「对话」.
      makeSession("s-memo-regular", "备忘档案里的临时普通对话", "memo"),
    ];
  });

  afterEach(() => {
    cleanup();
    resetStores();
  });

  it("strictly excludes Agent persistent sessions (including streaming ones) from「对话」sidebar and hides dead 会话类型 filter", () => {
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

    // Zero agent persistent sessions in「对话」— neither canonical, synthetic, hidden, nor streaming
    expect(container.querySelector('[data-session-id="bot-memo-2"]')).toBeNull();
    expect(container.querySelector('[data-session-id="bot-rev-1"]')).toBeNull();
    expect(container.querySelector('[data-session-id="bot-hid-1"]')).toBeNull();
    expect(container.querySelector('[data-bot-session="true"]')).toBeNull();

    // Regular conversations (both default profile and non-canonical under memo profile) remain cleanly visible
    expect(container.querySelector('[data-session-id="s-reg-1"]')).not.toBeNull();
    expect(container.querySelector('[data-session-id="s-memo-regular"]')).not.toBeNull();

    // Streaming agent lights up「智能体」activity dot rather than「对话」dot
    expect(screen.queryByTestId("rail-chats-live-dot")).toBeNull();
    expect(screen.getByTestId("rail-agents-live-dot")).toBeTruthy();

    // Filter popover no longer shows the obsolete 会话类型 (全部 / 普通 / 智能体) row
    fireEvent.click(screen.getByTestId("workbench-filter-trigger"));
    expect(screen.queryByRole("radiogroup", { name: "会话类型" })).toBeNull();
  });

  it("opens Agent persistent chat in-place inside「智能体」rail with zero jump back to「对话」, and preserves independent route memory", () => {
    const { container } = renderWorkbench("/");

    // Open a regular chat first in「对话」
    fireEvent.click(container.querySelector('[data-session-id="s-reg-1"]') as HTMLElement);
    expect(screen.getByTestId("location").textContent).toBe("/tasks/s-reg-1");
    expect(screen.getByRole("button", { name: "对话" }).getAttribute("data-active")).toBe("true");
    expect(screen.queryByTestId("bot-chat-identity-bar")).toBeNull();

    // Switch to「智能体」rail
    fireEvent.click(screen.getByRole("button", { name: "智能体" }));
    expect(screen.getByTestId("location").textContent).toBe("/agents");
    expect(screen.getByTestId("workbench-agents-pane")).toBeTruthy();
    expect(screen.getByRole("button", { name: "智能体" }).getAttribute("data-active")).toBe("true");

    // Click 备忘官 in workbench-agents-pane -> opens /tasks/bot-memo-2?profile=memo IN PLACE under「智能体」
    fireEvent.click(screen.getByTitle("和 备忘官 的常驻对话"));
    expect(screen.getByTestId("location").textContent).toBe("/tasks/bot-memo-2?profile=memo");

    // Rail 1 MUST stay on「智能体」(ZERO bounce back to「对话」!)
    const agentsNavBtn = screen.getByRole("button", { name: "智能体" });
    const chatsNavBtn = screen.getByRole("button", { name: "对话" });
    expect(agentsNavBtn.getAttribute("data-active")).toBe("true");
    expect(agentsNavBtn.getAttribute("aria-current")).toBe("page");
    expect(chatsNavBtn.getAttribute("data-active")).toBeNull();

    // Rail 2 stays on workbench-agents-pane with 备忘官 highlighted, and BotChatIdentityBar shows
    expect(screen.getByTestId("workbench-agents-pane")).toBeTruthy();
    expect(screen.queryByTestId("workbench-chats-pane")).toBeNull();
    expect(screen.getByTitle("和 备忘官 的常驻对话").getAttribute("data-active")).toBe("true");
    expect(screen.getByTestId("bot-chat-identity-bar")).toBeTruthy();
    expect(screen.getByTestId("bot-chat-profile-pill").textContent).toBe("档案 memo");

    // Clicking「对话」returns cleanly to the last regular chat (/tasks/s-reg-1), NOT stuck on bot-memo-2
    fireEvent.click(chatsNavBtn);
    expect(screen.getByTestId("location").textContent).toBe("/tasks/s-reg-1");
    expect(chatsNavBtn.getAttribute("data-active")).toBe("true");
    expect(screen.getByTestId("workbench-chats-pane")).toBeTruthy();

    // Switching back to「智能体」restores 备忘官's persistent chat cleanly
    fireEvent.click(agentsNavBtn);
    expect(screen.getByTestId("location").textContent).toBe("/tasks/bot-memo-2?profile=memo");
    expect(agentsNavBtn.getAttribute("data-active")).toBe("true");
    expect(screen.getByTestId("workbench-agents-pane")).toBeTruthy();

    // Clicking「管理」in workbench-agents-pane header returns to /agents directory while staying on「智能体」
    fireEvent.click(screen.getByTestId("workbench-agents-manage-btn"));
    expect(screen.getByTestId("location").textContent).toBe("/agents");
    expect(screen.getByTestId("agents-page")).toBeTruthy();
    expect(agentsNavBtn.getAttribute("data-active")).toBe("true");
  });

  it("keeps direct URL /tasks/bot-memo-2?profile=memo anchored in「智能体」and links Bot header shortcut cleanly to /agents", () => {
    renderWorkbench("/tasks/bot-memo-2?profile=memo");

    expect(screen.getByTestId("bot-chat-identity-bar")).toBeTruthy();
    expect(screen.getByRole("button", { name: "智能体" }).getAttribute("data-active")).toBe("true");
    expect(screen.getByRole("button", { name: "对话" }).getAttribute("data-active")).toBeNull();
    expect(screen.getByTestId("workbench-agents-pane")).toBeTruthy();

    fireEvent.click(screen.getByTestId("bot-chat-manage-agents-link"));
    expect(screen.getByTestId("location").textContent).toBe("/agents");
    expect(screen.getByTestId("agents-page")).toBeTruthy();
    expect(screen.getByRole("button", { name: "智能体" }).getAttribute("data-active")).toBe("true");

    // Verify switching away to 模型 and back doesn't break anything
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "模型" }));
    });
    expect(screen.getByTestId("location").textContent).toBe("/models");
    expect(screen.getByRole("button", { name: "模型" }).getAttribute("data-active")).toBe("true");
  });

  it("recovers cleanly when cold-refreshing directly on an agent /tasks/:id before roster loads and then clicking 对话", () => {
    const savedRoster = h.rosterProfiles;
    h.rosterProfiles = [];

    const { qc } = renderWorkbench("/tasks/bot-memo-2?profile=memo", false);

    // Before roster hydrates, route is temporarily treated as a regular chat.
    expect(screen.getByTestId("location").textContent).toBe("/tasks/bot-memo-2?profile=memo");

    // Roster arrives asynchronously.
    act(() => {
      h.rosterProfiles = savedRoster;
      qc.setQueryData(agentRosterKey, savedRoster);
    });

    // Rail immediately switches to 智能体 and purges the wrongly remembered agent session from 对话 memory.
    expect(screen.getByRole("button", { name: "智能体" }).getAttribute("data-active")).toBe("true");
    expect(screen.getByRole("button", { name: "对话" }).getAttribute("data-active")).toBeNull();
    expect(screen.getByTestId("workbench-agents-pane")).toBeTruthy();

    // Clicking 对话 MUST navigate cleanly to "/" with ONLY 对话 highlighted (never locked on bot-memo-2).
    fireEvent.click(screen.getByRole("button", { name: "对话" }));
    expect(screen.getByTestId("location").textContent).toBe("/");
    expect(screen.getByRole("button", { name: "对话" }).getAttribute("data-active")).toBe("true");
    expect(screen.getByRole("button", { name: "智能体" }).getAttribute("data-active")).toBeNull();
    expect(screen.getByTestId("workbench-chats-pane")).toBeTruthy();
  });

  it("resolves queryless /tasks/:id agent ownership via sessionProfileOf fallback", () => {
    rememberSessionProfile("bot-memo-2", "memo");
    renderWorkbench("/tasks/bot-memo-2");

    expect(screen.getByRole("button", { name: "智能体" }).getAttribute("data-active")).toBe("true");
    expect(screen.getByRole("button", { name: "对话" }).getAttribute("data-active")).toBeNull();
    expect(screen.getByTestId("workbench-agents-pane")).toBeTruthy();
  });

  it("keeps regular chats visible in 对话 even when renamed to 'Bot Chat' or titled 'Bot Chat' under a non-agent profile", () => {
    rememberSessionTitleOverride("s-reg-1", "Bot Chat", "default");
    h.sessions = [
      ...h.sessions,
      makeSession("s-default-bot-title", "Bot Chat", "default"),
    ];

    const { container } = renderWorkbench("/");

    expect(container.querySelector('[data-session-id="s-reg-1"]')).not.toBeNull();
    expect(container.querySelector('[data-session-id="s-default-bot-title"]')).not.toBeNull();
    // Genuine agent canonical session under memo remains strictly excluded.
    expect(container.querySelector('[data-session-id="bot-memo-2"]')).toBeNull();
  });
});
