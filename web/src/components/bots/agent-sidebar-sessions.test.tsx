// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { getDefaultStore } from "jotai";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionSummary, SessionsResponse } from "@hermes/protocol";
import { BOT_CHAT_TITLE, type CanonicalChat } from "@/lib/bots/roster";
import {
  __resetSessionProfilesForTests,
  newChatProfileAtom,
  sessionProfileOf,
  setExplicitProfileRouting,
} from "@/lib/session-profile";
import { activeProfileAtom, activeSessionIdAtom } from "@/stores/ui";
import { agentActivityText } from "./agent-roster-section";

const h = vi.hoisted(() => ({
  fetchSessionsList: vi.fn(),
}));

vi.mock("@/hooks/use-sessions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/use-sessions")>();
  return {
    ...actual,
    fetchSessionsList: (...args: unknown[]) => h.fetchSessionsList(...args),
  };
});

import {
  AGENT_SESSIONS_DEFAULT_VISIBLE,
  AGENT_SESSIONS_FETCH_LIMIT,
  AgentSidebarSessions,
  isAgentCanonicalSessionRow,
} from "./agent-sidebar-sessions";

function LocationProbe() {
  const loc = useLocation();
  const state = (loc.state as { railView?: string } | null)?.railView ?? "";
  return (
    <>
      <output data-testid="location">{`${loc.pathname}${loc.search}`}</output>
      <output data-testid="rail-state">{state}</output>
    </>
  );
}

function makeSession(overrides: Partial<SessionSummary> & { id: string }): SessionSummary {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    source: "gateway",
    user_id: null,
    model: "deepseek-v4-flash",
    title: `会话 ${overrides.id}`,
    preview: `摘要 ${overrides.id}`,
    started_at: nowSec - 600,
    ended_at: nowSec - 300,
    last_active: nowSec - 300,
    end_reason: "stop",
    message_count: 4,
    input_tokens: 100,
    output_tokens: 200,
    estimated_cost_usd: null,
    is_active: false,
    archived: false,
    profile: "researcher",
    ...overrides,
  };
}

function renderSubtree(
  props: {
    profileName?: string;
    label?: string;
    canonical?: CanonicalChat | null;
    expanded?: boolean;
    activeSessionId?: string | null;
    activeOwner?: string;
  } = {},
  seedCache?: { profile: string; data: SessionsResponse },
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  if (seedCache) {
    queryClient.setQueryData(
      ["sessions", seedCache.profile, AGENT_SESSIONS_FETCH_LIMIT, 0, "active"],
      seedCache.data,
    );
  }
  const renderEl = (overrideExpanded?: boolean) => (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/agents"]}>
        <Routes>
          <Route
            path="*"
            element={
              <>
                <AgentSidebarSessions
                  panelId="panel-researcher"
                  profileName={props.profileName ?? "researcher"}
                  label={props.label ?? "资料研究员"}
                  canonical={props.canonical === undefined ? null : props.canonical}
                  expanded={overrideExpanded ?? props.expanded ?? false}
                  activeSessionId={props.activeSessionId ?? null}
                  activeOwner={props.activeOwner ?? "default"}
                  formatTime={agentActivityText}
                />
                <LocationProbe />
              </>
            }
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
  const view = render(renderEl());
  return {
    queryClient,
    rerenderExpanded: (nextExpanded: boolean) => view.rerender(renderEl(nextExpanded)),
    ...view,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  __resetSessionProfilesForTests();
  setExplicitProfileRouting(true);
  const store = getDefaultStore();
  store.set(activeProfileAtom, "default");
  store.set(activeSessionIdAtom, null);
  store.set(newChatProfileAtom, null);
});

afterEach(() => {
  cleanup();
  __resetSessionProfilesForTests();
});

describe("AgentSidebarSessions", () => {
  it("收起态零请求且标记 aria-hidden 与 inert；展开后按准确档案懒加载并过滤重复常驻、已归档与空草稿", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    let resolveFetch!: (val: SessionsResponse) => void;
    h.fetchSessionsList.mockImplementation(
      () =>
        new Promise<SessionsResponse>((resolve) => {
          resolveFetch = resolve;
        }),
    );

    const { rerenderExpanded } = renderSubtree({
      profileName: "researcher",
      label: "资料研究员",
      expanded: false,
      canonical: {
        id: "canon-root",
        resolvedId: "canon-tip",
        preview: "常驻上下文",
        lastActive: nowSec - 60,
      },
    });

    const panel = screen.getByTestId("agent-sessions-panel-researcher");
    expect(panel.getAttribute("data-expanded")).toBe("false");
    expect(panel.getAttribute("aria-hidden")).toBe("true");
    expect(panel.hasAttribute("inert")).toBe(true);
    expect(h.fetchSessionsList).not.toHaveBeenCalled();

    // 展开触发懒加载
    rerenderExpanded(true);
    expect(panel.getAttribute("data-expanded")).toBe("true");
    expect(panel.getAttribute("aria-hidden")).toBeNull();
    expect(panel.hasAttribute("inert")).toBe(false);
    expect(screen.getByText("正在加载会话…")).toBeTruthy();
    expect(h.fetchSessionsList).toHaveBeenCalledTimes(1);
    expect(h.fetchSessionsList).toHaveBeenCalledWith(
      AGENT_SESSIONS_FETCH_LIMIT,
      0,
      expect.objectContaining({
        includeArchived: false,
        profile: "researcher",
      }),
    );

    await act(async () => {
      resolveFetch({
        sessions: [
          makeSession({
            id: "canon-tip",
            title: BOT_CHAT_TITLE,
            last_active: nowSec - 30,
          }),
          makeSession({
            id: "cli-bot-dup",
            title: BOT_CHAT_TITLE,
            last_active: nowSec - 40,
          }),
          makeSession({
            id: "archived-1",
            title: "已归档旧调研",
            archived: true,
            last_active: nowSec - 50,
          }),
          makeSession({
            id: "local-draft-empty",
            source: "gui",
            title: null,
            preview: "",
            started_at: nowSec - 600,
            ended_at: nowSec - 590,
            last_active: nowSec - 590,
            end_reason: "client_close",
            is_active: false,
            message_count: 0,
            input_tokens: 0,
            output_tokens: 0,
          }),
          makeSession({
            id: "older-chat",
            title: "较早的资料整理",
            last_active: nowSec - 3600,
          }),
          makeSession({
            id: "newest-chat",
            title: "**最新** 行业分析草稿",
            last_active: nowSec - 120,
          }),
        ],
        total: 6,
        limit: AGENT_SESSIONS_FETCH_LIMIT,
        offset: 0,
      });
    });

    await waitFor(() => {
      expect(screen.queryByText("正在加载会话…")).toBeNull();
    });

    expect(screen.queryByText("已归档旧调研")).toBeNull();
    expect(screen.queryByText(BOT_CHAT_TITLE)).toBeNull();
    expect(screen.queryByTestId("agent-regular-session-researcher-local-draft-empty")).toBeNull();

    const regularRows = screen.getAllByTestId(/^agent-regular-session-researcher-/);
    expect(regularRows).toHaveLength(2);
    expect(regularRows[0]!.textContent).toContain("最新 行业分析草稿");
    expect(regularRows[1]!.textContent).toContain("较早的资料整理");

    // 点击子会话：带 ?profile= 与 railView=agents 跳转，记录归属且不切换全局档案
    fireEvent.click(regularRows[0]!);
    expect(screen.getByTestId("location").textContent).toBe("/tasks/newest-chat?profile=researcher");
    expect(screen.getByTestId("rail-state").textContent).toBe("agents");
    expect(getDefaultStore().get(activeSessionIdAtom)).toBe("newest-chat");
    expect(sessionProfileOf("newest-chat")).toBe("researcher");
    expect(getDefaultStore().get(activeProfileAtom)).toBe("default");
  });

  it("仅当 activeSessionId 与 activeOwner 同时匹配当前档案时高亮子会话", async () => {
    h.fetchSessionsList.mockResolvedValue({
      sessions: [
        makeSession({ id: "s1", title: "目标对话" }),
        makeSession({ id: "s2", title: "其他对话" }),
      ],
      total: 2,
      limit: AGENT_SESSIONS_FETCH_LIMIT,
      offset: 0,
    });

    renderSubtree({
      profileName: "researcher",
      expanded: true,
      activeSessionId: "s1",
      activeOwner: "researcher",
    });

    await waitFor(() => {
      expect(screen.getByTestId("agent-regular-session-researcher-s1")).toBeTruthy();
    });
    expect(
      screen.getByTestId("agent-regular-session-researcher-s1").getAttribute("data-active"),
    ).toBe("true");
    expect(
      screen.getByTestId("agent-regular-session-researcher-s2").getAttribute("data-active"),
    ).toBeNull();

    cleanup();

    // 同 session ID 但归属其他档案时不误高亮
    renderSubtree({
      profileName: "researcher",
      expanded: true,
      activeSessionId: "s1",
      activeOwner: "other-agent",
    });
    await waitFor(() => {
      expect(screen.getByTestId("agent-regular-session-researcher-s1")).toBeTruthy();
    });
    expect(
      screen.getByTestId("agent-regular-session-researcher-s1").getAttribute("data-active"),
    ).toBeNull();
  });

  it("超过 6 条时默认展示 6 条，提供展开更多、查看全部与开新对话入口", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const sessions = Array.from({ length: 8 }, (_, idx) =>
      makeSession({
        id: `sess-${idx + 1}`,
        title: `专题对话 ${idx + 1}`,
        last_active: nowSec - (idx + 1) * 60,
      }),
    );
    h.fetchSessionsList.mockResolvedValue({
      sessions,
      total: 8,
      limit: AGENT_SESSIONS_FETCH_LIMIT,
      offset: 0,
    });

    renderSubtree({ profileName: "researcher", label: "资料研究员", expanded: true });

    await waitFor(() => {
      expect(screen.getAllByTestId(/^agent-regular-session-researcher-/)).toHaveLength(
        AGENT_SESSIONS_DEFAULT_VISIBLE,
      );
    });

    const moreBtn = screen.getByRole("button", { name: /展开更多/ });
    expect(moreBtn.textContent).toContain("2");
    fireEvent.click(moreBtn);
    expect(screen.getAllByTestId(/^agent-regular-session-researcher-/)).toHaveLength(8);
    expect(screen.queryByRole("button", { name: /展开更多/ })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "查看全部" }));
    expect(screen.getByTestId("location").textContent).toBe("/history?profile=researcher");

    fireEvent.click(screen.getByTestId("agent-sidebar-new-chat-researcher"));
    expect(getDefaultStore().get(newChatProfileAtom)).toBe("researcher");
    expect(getDefaultStore().get(activeProfileAtom)).toBe("default");
    expect(screen.getByTestId("location").textContent).toBe("/");
  });

  it("无其他普通会话时展示紧凑空态提示与「和 TA 开新对话」", async () => {
    h.fetchSessionsList.mockResolvedValue({
      sessions: [makeSession({ id: "canon-only", title: BOT_CHAT_TITLE })],
      total: 1,
      limit: AGENT_SESSIONS_FETCH_LIMIT,
      offset: 0,
    });

    renderSubtree({
      profileName: "chief-of-staff",
      label: "幕僚长",
      expanded: true,
      canonical: {
        id: "canon-only",
        resolvedId: "canon-only",
        preview: "常驻",
        lastActive: Math.floor(Date.now() / 1000) - 60,
      },
    });

    await waitFor(() => {
      expect(screen.getByText("暂无其他会话")).toBeTruthy();
    });

    const newBtn = screen.getByTestId("agent-sidebar-new-chat-chief-of-staff");
    expect(newBtn.textContent).toContain("和 TA 开新对话");
    fireEvent.click(newBtn);
    expect(getDefaultStore().get(newChatProfileAtom)).toBe("chief-of-staff");
    expect(screen.getByTestId("location").textContent).toBe("/");
  });

  it("加载失败时展示中文化错误与重试，重试成功后恢复列表", async () => {
    let resolveRetry!: (val: SessionsResponse) => void;
    h.fetchSessionsList
      .mockRejectedValueOnce(new Error("HTTP 502: Bad Gateway"))
      .mockImplementationOnce(
        () =>
          new Promise<SessionsResponse>((resolve) => {
            resolveRetry = resolve;
          }),
      );

    renderSubtree({ profileName: "reviewer", label: "审稿人", expanded: true });

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).not.toContain("Bad Gateway");
    expect(alert.textContent).toContain("读取会话列表");

    const retryBtn = within(alert).getByRole("button", { name: "重试" }) as HTMLButtonElement;
    fireEvent.click(retryBtn);

    await waitFor(() => {
      expect(retryBtn.disabled).toBe(true);
      expect(retryBtn.getAttribute("aria-busy")).toBe("true");
    });

    await act(async () => {
      resolveRetry({
        sessions: [makeSession({ id: "recovered-1", title: "重试后加载的会话" })],
        total: 1,
        limit: AGENT_SESSIONS_FETCH_LIMIT,
        offset: 0,
      });
    });

    await waitFor(() => {
      expect(screen.getByText("重试后加载的会话")).toBeTruthy();
    });
    expect(h.fetchSessionsList).toHaveBeenCalledTimes(2);
  });

  it("isAgentCanonicalSessionRow 准确识别 canonical、remembered 与 Bot Chat 标题", () => {
    const canon: CanonicalChat = {
      id: "c1",
      resolvedId: "c1-tip",
      preview: "",
      lastActive: 100,
    };
    expect(
      isAgentCanonicalSessionRow(makeSession({ id: "c1-tip", title: "自定义名" }), "alice", canon),
    ).toBe(true);
    expect(
      isAgentCanonicalSessionRow(makeSession({ id: "other", title: BOT_CHAT_TITLE }), "alice", null),
    ).toBe(true);
    expect(
      isAgentCanonicalSessionRow(makeSession({ id: "reg-1", title: "普通对话" }), "alice", canon),
    ).toBe(false);
  });
});
