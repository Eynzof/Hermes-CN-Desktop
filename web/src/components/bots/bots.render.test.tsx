// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createStore, getDefaultStore, Provider } from "jotai";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "@hermes/protocol";
import { parseRoster, toAgents, type Agent } from "@/lib/bots/roster";
import {
  __resetSessionProfilesForTests,
  setExplicitProfileRouting,
} from "@/lib/session-profile";
import { chatRuntimeBySessionAtom, createEmptyChatRuntime, type ChatRuntimeBySession } from "@/stores/chat";
import { subagentsBySessionAtom, type SubagentProgress } from "@/stores/subagents";
import { activeProfileAtom, activeSessionIdAtom } from "@/stores/ui";

const h = vi.hoisted(() => ({
  visible: [] as Agent[],
  hidden: [] as Agent[],
  open: { mutate: vi.fn(), isPending: false, variables: undefined as string | undefined, error: null as Error | null },
  update: { mutate: vi.fn() },
  fetchSessionsList: vi.fn(),
}));
vi.mock("@/hooks/use-agents", () => ({
  useAgents: () => ({ agents: [...h.visible, ...h.hidden], visible: h.visible, hidden: h.hidden }),
  useOpenAgentChat: () => h.open,
  useUpdateAgent: () => h.update,
  useAgentAvatar: () => ({ data: undefined }),
}));

vi.mock("@/hooks/use-sessions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/use-sessions")>();
  return {
    ...actual,
    fetchSessionsList: (...args: unknown[]) => h.fetchSessionsList(...args),
  };
});

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
  useProfiles: () => ({ data: [{ name: "alice", model: "m", provider: "p" }] }),
}));
vi.mock("@/components/profiles/profile-editors", () => ({
  ProfileSoulDialog: ({ profile }: { profile: { name: string } }) => <div role="dialog" aria-label="编辑 SOUL.md">{profile.name}</div>,
  ProfileModelDialog: ({ profile }: { profile: { name: string } }) => <div role="dialog" aria-label="改模型">{profile.name}</div>,
}));

import { AgentRosterSection } from "./agent-roster-section";
import { TeammateCard } from "./teammate-card";
import { BotChatNote } from "./bot-chat-note";
import { ChiefOfStaffWelcome } from "./chief-of-staff-welcome";
import { CHIEF_OF_STAFF_ICEBREAKERS } from "@/lib/bots/default-chief-of-staff";

const agents = toAgents(parseRoster({
  profiles: [
    { name: "alice", ui_meta: { "hermes-bots": { title: "研究员" } }, canonical_session: { id: "s1", resolved_id: "s2", preview: "资料找好了", last_active: 200 } },
    { name: "bob", ui_meta: { "hermes-bots": { title: "审稿人" } } },
    { name: "carol", ui_meta: { "hermes-bots": { hidden: true } } },
  ],
}));

beforeEach(() => {
  vi.clearAllMocks();
  __resetSessionProfilesForTests();
  setExplicitProfileRouting(true);
  getDefaultStore().set(activeProfileAtom, "default");
  getDefaultStore().set(activeSessionIdAtom, null);
  h.fetchSessionsList.mockResolvedValue({
    sessions: [],
    total: 0,
    limit: 50,
    offset: 0,
  });
  h.visible = agents.filter((a) => !a.hidden);
  h.hidden = agents.filter((a) => a.hidden);
  h.open.error = null;
});
afterEach(() => {
  cleanup();
  __resetSessionProfilesForTests();
});

const renderRoster = (activeSessionId: string | null = null) =>
  render(
    <MemoryRouter>
      <AgentRosterSection activeSessionId={activeSessionId} />
    </MemoryRouter>,
  );

describe("侧栏的智能体名册", () => {
  it("没有智能体时整段不显示", () => {
    h.visible = [];
    h.hidden = [];
    const { container } = renderRoster();
    expect(container.innerHTML).toBe("");
  });

  it("一个智能体一行：显示名、常驻对话预览；隐藏的只给个数", () => {
    renderRoster();
    expect(screen.getByRole("heading", { name: "智能体" })).toBeTruthy();
    expect(screen.getByText("研究员")).toBeTruthy();
    expect(screen.getByText("资料找好了")).toBeTruthy();
    expect(screen.getByText("审稿人")).toBeTruthy();
    expect(screen.getByText("还没聊过")).toBeTruthy();
    expect(screen.queryByText("carol")).toBeNull();
    expect(screen.getByText("已隐藏 1 个")).toBeTruthy();
  });

  it("摘要里的 Markdown 符号（含后端截断的未闭合星号）会被清洗干净", () => {
    h.visible = toAgents(parseRoster({
      profiles: [
        { name: "fin", ui_meta: { "hermes-bots": { title: "财务官" } }, canonical_session: { id: "s1", preview: "**研发组月度订阅审...", last_active: 200 } },
        { name: "res", ui_meta: { "hermes-bots": { title: "调研专家" } }, canonical_session: { id: "s2", preview: "**核心判断：6 人试...", last_active: 200 } },
      ],
    }));
    renderRoster();
    expect(screen.getByText("研发组月度订阅审...")).toBeTruthy();
    expect(screen.getByText("核心判断：6 人试...")).toBeTruthy();
    expect(screen.queryByText(/\*\*/)).toBeNull();
  });

  it("点一行打开它的常驻对话；正在看的那个高亮", () => {
    renderRoster("s2");
    const row = screen.getByTitle("和 研究员 的常驻对话");
    expect(row.getAttribute("data-active")).toBe("true");
    expect(screen.getByTitle("和 审稿人 的常驻对话").getAttribute("data-active")).toBeNull();
    fireEvent.click(row);
    expect(h.open.mutate).toHaveBeenCalledWith("alice");
  });

  it("打不开时在名册下面说原因", () => {
    h.open.error = new Error("找不到这个智能体");
    renderRoster();
    expect(screen.getByRole("alert").textContent).toContain("找不到这个智能体");
  });

  it("订阅实时运行态：在运行中、等待模型响应、等待审批与后台子任务时展示状态指示灯与紧凑状态文案", () => {
    const store = createStore();
    const runtimes: ChatRuntimeBySession = {
      s2: {
        ...createEmptyChatRuntime(100),
        streamStatus: "streaming",
      },
      s3: {
        ...createEmptyChatRuntime(100),
        streamStatus: "streaming",
        statusKind: "provider_wait",
        statusMessage: "仍在等待 demo-model 响应（已 30 秒）…",
      },
      s4: {
        ...createEmptyChatRuntime(100),
        streamStatus: "streaming",
        pendingApprovals: [
          {
            requestId: "req-1",
            sessionId: "s4",
            command: "rm -rf demo",
          },
        ],
      },
    };
    const subagents: Record<string, SubagentProgress[]> = {
      s5: [
        {
          id: "sub-1",
          parentId: null,
          goal: "分析日志",
          status: "running",
          taskCount: 1,
          taskIndex: 0,
          startedAt: 90,
          updatedAt: 100,
          filesRead: [],
          filesWritten: [],
          stream: [],
        },
      ],
    };
    store.set(chatRuntimeBySessionAtom, runtimes);
    store.set(subagentsBySessionAtom, subagents);

    h.visible = toAgents(parseRoster({
      profiles: [
        { name: "alice", ui_meta: { "hermes-bots": { title: "研究员" } }, canonical_session: { id: "s1", resolved_id: "s2", preview: "旧摘要", last_active: 200 } },
        { name: "cfo", ui_meta: { "hermes-bots": { title: "财务助手" } }, canonical_session: { id: "s3", preview: "[Hermes UI Workspace] workspace=/demo...", last_active: 200 } },
        { name: "ops", ui_meta: { "hermes-bots": { title: "运维助手" } }, canonical_session: { id: "s4", preview: "等待审批", last_active: 200 } },
        { name: "arch", ui_meta: { "hermes-bots": { title: "架构助手" } }, canonical_session: { id: "s5", preview: "后台子任务", last_active: 200 } },
        { name: "idle", ui_meta: { "hermes-bots": { title: "档案助手" } }, canonical_session: { id: "s6", preview: "Hermes UI Workspace] workspace...", last_active: 200 } },
      ],
    }));

    // Active session is unrelated ("other-session") — running bots must still stand out at a glance.
    render(
      <Provider store={store}>
        <MemoryRouter>
          <AgentRosterSection activeSessionId="other-session" />
        </MemoryRouter>
      </Provider>,
    );

    const runningRow = screen.getByTitle("和 研究员 的常驻对话");
    expect(runningRow.getAttribute("data-visual-status")).toBe("running");
    expect(runningRow.querySelector('[data-status="running"]')).not.toBeNull();
    expect(runningRow.textContent).toContain("正在回复…");

    const waitingRow = screen.getByTitle("和 财务助手 的常驻对话");
    expect(waitingRow.getAttribute("data-visual-status")).toBe("waiting");
    expect(waitingRow.querySelector('[data-status="waiting"]')).not.toBeNull();
    expect(waitingRow.textContent).toContain("仍在等待 demo-model 响应（已 30 秒）…");

    const approvalRow = screen.getByTitle("和 运维助手 的常驻对话");
    expect(approvalRow.getAttribute("data-visual-status")).toBe("needs_human");
    expect(approvalRow.querySelector('[data-status="needs_human"]')).not.toBeNull();
    expect(approvalRow.textContent).toContain("等待确认 · 1 项审批");

    const subagentRow = screen.getByTitle("和 架构助手 的常驻对话");
    expect(subagentRow.getAttribute("data-visual-status")).toBe("waiting");
    expect(subagentRow.querySelector('[data-status="waiting"]')).not.toBeNull();
    expect(subagentRow.textContent).toContain("等待后台子任务（1）…");

    const idleWorkspaceRow = screen.getByTitle("和 档案助手 的常驻对话");
    expect(idleWorkspaceRow.getAttribute("data-visual-status")).toBe("completed");
    expect(idleWorkspaceRow.querySelector("[data-status]")).toBeNull();
    expect(idleWorkspaceRow.textContent).not.toContain("Hermes UI Workspace");
    expect(idleWorkspaceRow.textContent).toContain("常驻对话");
  });

  it("点击智能体左侧箭头原地展开该档案会话，不触发打开常驻对话，点击子会话带 ?profile= 跳转且保持多行独立", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const makeSubSession = (overrides: Partial<SessionSummary> & { id: string }): SessionSummary => ({
      source: "gateway",
      user_id: null,
      model: "gpt-4o",
      title: `会话 ${overrides.id}`,
      preview: `摘要 ${overrides.id}`,
      started_at: nowSec - 600,
      ended_at: nowSec - 120,
      last_active: nowSec - 120,
      end_reason: "stop",
      message_count: 2,
      input_tokens: 100,
      output_tokens: 120,
      estimated_cost_usd: null,
      is_active: false,
      archived: false,
      ...overrides,
    });

    h.fetchSessionsList.mockImplementation(
      async (_limit: number, _offset: number, opts?: { profile?: string }) => {
        if (opts?.profile === "alice") {
          return {
            sessions: [
              makeSubSession({ id: "alice-sub-1", profile: "alice", title: "季度资料梳理" }),
            ],
            total: 1,
            limit: 50,
            offset: 0,
          };
        }
        return { sessions: [], total: 0, limit: 50, offset: 0 };
      },
    );

    function RosterRouteHarness() {
      const loc = useLocation();
      const currentId = loc.pathname.startsWith("/tasks/")
        ? decodeURIComponent(loc.pathname.slice("/tasks/".length))
        : null;
      return (
        <>
          <AgentRosterSection activeSessionId={currentId} />
          <output data-testid="roster-location">{`${loc.pathname}${loc.search}`}</output>
          <output data-testid="roster-rail-state">
            {(loc.state as { railView?: string } | null)?.railView ?? ""}
          </output>
        </>
      );
    }

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/agents"]}>
          <Routes>
            <Route path="*" element={<RosterRouteHarness />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    // 初始全部折叠，零额外会话查询
    const aliceChevron = screen.getByTestId("agent-sessions-toggle-alice");
    const bobChevron = screen.getByTestId("agent-sessions-toggle-bob");
    expect(aliceChevron.getAttribute("aria-expanded")).toBe("false");
    expect(bobChevron.getAttribute("aria-expanded")).toBe("false");
    expect(h.fetchSessionsList).not.toHaveBeenCalled();

    // 点击左侧箭头：仅展开 alice，严禁触发打开常驻对话
    fireEvent.click(aliceChevron);
    expect(h.open.mutate).not.toHaveBeenCalled();
    expect(aliceChevron.getAttribute("aria-expanded")).toBe("true");
    expect(bobChevron.getAttribute("aria-expanded")).toBe("false");

    await waitFor(() => {
      expect(screen.getByText("季度资料梳理")).toBeTruthy();
    });
    expect(h.fetchSessionsList).toHaveBeenCalledTimes(1);

    // 点击子会话：跳转到 /tasks/alice-sub-1?profile=alice，高亮子行且不高亮父常驻行
    fireEvent.click(screen.getByTestId("agent-regular-session-alice-alice-sub-1"));
    expect(screen.getByTestId("roster-location").textContent).toBe("/tasks/alice-sub-1?profile=alice");
    expect(screen.getByTestId("roster-rail-state").textContent).toBe("agents");
    expect(
      screen.getByTestId("agent-regular-session-alice-alice-sub-1").getAttribute("data-active"),
    ).toBe("true");
    expect(screen.getByTitle("和 研究员 的常驻对话").getAttribute("data-active")).toBeNull();
    expect(getDefaultStore().get(activeProfileAtom)).toBe("default");

    // 同时展开 bob 显示空态，互不干扰
    fireEvent.click(bobChevron);
    await waitFor(() => {
      expect(screen.getByText("暂无其他会话")).toBeTruthy();
    });
    expect(aliceChevron.getAttribute("aria-expanded")).toBe("true");

    // 再次点击主体行：仍然打开常驻对话
    fireEvent.click(screen.getByTitle("和 研究员 的常驻对话"));
    expect(h.open.mutate).toHaveBeenCalledWith("alice");

    // 收起 alice
    fireEvent.click(aliceChevron);
    expect(aliceChevron.getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByTestId("agent-sessions-panel-alice").getAttribute("data-expanded")).toBe("false");
    expect(screen.getByTestId("agent-sessions-panel-alice").hasAttribute("inert")).toBe(true);
  });
});

describe("互发消息的署名卡片", () => {
  it("收到的消息写明是谁发来的", () => {
    render(<TeammateCard message={{ kind: "incoming", name: "Alice", handle: "alice", body: "帮我看看", notifyOnly: true }} />);
    expect(screen.getByText("Alice")).toBeTruthy();
    expect(screen.getByText("@alice")).toBeTruthy();
    expect(screen.getByText("帮我看看")).toBeTruthy();
    expect(screen.getByText(/不用回复/)).toBeTruthy();
  });

  it("对方的回复按名册显示名字", () => {
    render(<TeammateCard message={{ kind: "reply", handle: "bob", reply: "改好了", failed: false, outcome: "@bob answered." }} />);
    expect(screen.getByText("审稿人")).toBeTruthy();
    expect(screen.getByText(/回复了/)).toBeTruthy();
    expect(screen.getByText("改好了")).toBeTruthy();
  });

  it("一次发给几个智能体：每人一张卡片，回了的显示回复，没回完的说原因", () => {
    render(
      <TeammateCard
        message={{
          kind: "replies",
          replies: [
            { kind: "reply", handle: "bob", reply: "改好了", failed: false, outcome: "answered." },
            { kind: "reply", handle: "alice", reply: "", failed: true, outcome: "never answered within the wait." },
          ],
        }}
      />,
    );
    expect(screen.getByText("审稿人")).toBeTruthy();
    expect(screen.getByText("改好了")).toBeTruthy();
    expect(screen.getByText("研究员")).toBeTruthy();
    expect(screen.getByText(/对方还没回完/)).toBeTruthy();
  });

  it("支持完整 Markdown 渲染：加粗、标题、表格不再裸露符号", () => {
    const markdownReply = [
      "**核心判断：6 人试点期不建议专门采购 GPU。**",
      "",
      "## 六维对比",
      "",
      "| 维度 | 本地开源 | 云端闭源 |",
      "|---|---|---|",
      "| 成本 | 前期重投入 | 按量计费 |",
    ].join("\n");

    const { container } = render(
      <TeammateCard
        message={{ kind: "reply", handle: "bob", reply: markdownReply, failed: false, outcome: "@bob answered." }}
      />,
    );

    expect(container.querySelector("strong")?.textContent).toBe("核心判断：6 人试点期不建议专门采购 GPU。");
    expect(container.querySelector("h2")?.textContent).toBe("六维对比");
    expect(container.querySelector("table")).toBeTruthy();
    expect(Array.from(container.querySelectorAll("th")).map((th) => th.textContent)).toEqual([
      "维度",
      "本地开源",
      "云端闭源",
    ]);
    expect(container.textContent).not.toContain("**");
    expect(container.textContent).not.toContain("## ");

    cleanup();
    const incoming = render(
      <TeammateCard
        message={{ kind: "incoming", name: "Alice", handle: "alice", body: "## 需求\n请看 **重点**", notifyOnly: false }}
      />,
    );
    expect(incoming.container.querySelector("h2")?.textContent).toBe("需求");
    expect(incoming.container.querySelector("strong")?.textContent).toBe("重点");
  });

  it("没送到的说原因", () => {
    render(<TeammateCard message={{ kind: "reply", handle: "bob", reply: "", failed: true, outcome: "@bob never answered: profile authority is not ready — NOT sent." }} />);
    expect(screen.getByText(/没有回复/)).toBeTruthy();
    expect(screen.getByText(/内核网关没在运行/)).toBeTruthy();
  });
});

describe("常驻对话顶部的说明", () => {
  it("说明 /new 的变化和后台审批会自动拒绝，点「知道了」后不再出现", () => {
    const { container } = render(<BotChatNote label="研究员" />);
    expect(container.textContent).toContain("和 研究员 的常驻对话");
    expect(container.textContent).toContain("/new 会压缩上下文");
    expect(container.textContent).toContain("5 分钟后会自动拒绝");
    fireEvent.click(screen.getByRole("button", { name: "知道了" }));
    expect(container.innerHTML).toBe("");
    cleanup();
    const again = render(<BotChatNote label="研究员" />);
    expect(again.container.innerHTML).toBe("");
  });
});

describe("侧栏智能体行的菜单", () => {
  it("「编辑人格」「模型设置」打开这个智能体档案自己的编辑框", () => {
    render(
      <MemoryRouter>
        <AgentRosterSection activeSessionId={null} />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("button", { name: "研究员 的操作" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /编辑人格/ }));
    expect(screen.getByRole("dialog", { name: "编辑 SOUL.md" }).textContent).toBe("alice");
    fireEvent.click(screen.getByRole("button", { name: "研究员 的操作" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /模型设置/ }));
    expect(screen.getByRole("dialog", { name: "改模型" }).textContent).toBe("alice");
  });
});

describe("默认幕僚长 0-Token 空态破冰卡片", () => {
  it("展示自定义称呼、开场白与 4 条破冰建议词，点击预填到输入框", () => {
    const onSelectPrompt = vi.fn();
    const [chief] = toAgents(parseRoster({
      profiles: [
        {
          name: "chief-of-staff",
          ui_meta: {
            "hermes-bots": {
              title: "大总管",
              blob: "blob-20",
              builtinTemplate: "chief-of-staff",
              followDefaultModel: true,
            },
          },
        },
      ],
    }));

    render(<ChiefOfStaffWelcome agent={chief!} onSelectPrompt={onSelectPrompt} />);
    expect(screen.getByTestId("chief-of-staff-welcome")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "大总管" })).toBeTruthy();
    expect(screen.getByText("长期个人幕僚 · 记住你的工作背景与偏好")).toBeTruthy();

    for (const item of CHIEF_OF_STAFF_ICEBREAKERS) {
      const btn = screen.getByTestId(`chief-of-staff-icebreaker-${item.id}`);
      expect(btn.textContent).toContain(item.label);
      fireEvent.click(btn);
      expect(onSelectPrompt).toHaveBeenCalledWith(item.prompt);
    }
    expect(onSelectPrompt).toHaveBeenCalledTimes(4);
  });
});
