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
  setExplicitProfileRouting,
} from "@/lib/session-profile";
import { activeProfileAtom, activeSessionIdAtom } from "@/stores/ui";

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
  AgentSessionsDropdown,
} from "./agent-sessions-dropdown";

function LocationProbe() {
  const loc = useLocation();
  return <output data-testid="location">{`${loc.pathname}${loc.search}`}</output>;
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

function renderDropdown(
  props: {
    profileName?: string;
    label?: string;
    canonical?: CanonicalChat | null;
    isAgent?: boolean;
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
  const view = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/agents"]}>
        <Routes>
          <Route
            path="*"
            element={
              <>
                <AgentSessionsDropdown
                  profileName={props.profileName ?? "researcher"}
                  label={props.label ?? "资料研究员"}
                  canonical={props.canonical === undefined ? null : props.canonical}
                  isAgent={props.isAgent ?? true}
                />
                <LocationProbe />
              </>
            }
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { queryClient, ...view };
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

describe("AgentSessionsDropdown", () => {
  it("默认收起时不触发任何会话列表查询；命中缓存时直接显示总数且不重拉", () => {
    renderDropdown({
      profileName: "researcher",
      canonical: {
        id: "canon-1",
        resolvedId: "canon-1-tip",
        preview: "常驻上下文",
        lastActive: Math.floor(Date.now() / 1000) - 120,
      },
    });

    const toggle = screen.getByTestId("agent-sessions-toggle-researcher");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(h.fetchSessionsList).not.toHaveBeenCalled();
    expect(screen.queryByTestId("agent-sessions-panel-researcher")).toBeNull();

    cleanup();

    // 预置侧栏同 key 缓存时，未展开即显示精准总条数（1 条常驻 + 2 条普通 = 3 条），且仍零请求
    renderDropdown(
      {
        profileName: "researcher",
        canonical: {
          id: "canon-1",
          resolvedId: "canon-1-tip",
          preview: "常驻上下文",
          lastActive: Math.floor(Date.now() / 1000) - 120,
        },
      },
      {
        profile: "researcher",
        data: {
          sessions: [
            makeSession({ id: "s1", title: "第一轮调研" }),
            makeSession({ id: "s2", title: "第二轮调研" }),
          ],
          total: 2,
          limit: AGENT_SESSIONS_FETCH_LIMIT,
          offset: 0,
        },
      },
    );
    expect(h.fetchSessionsList).not.toHaveBeenCalled();
    expect(screen.getByTestId("agent-sessions-toggle-researcher").textContent).toContain("对话 · 3 条");
  });

  it("点击展开后按准确 profile 懒加载，置顶展示常驻对话，过滤重复常驻与已归档会话并按活跃倒序展示", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    let resolveFetch!: (val: SessionsResponse) => void;
    h.fetchSessionsList.mockImplementation(
      () =>
        new Promise<SessionsResponse>((resolve) => {
          resolveFetch = resolve;
        }),
    );

    renderDropdown({
      profileName: "researcher",
      label: "资料研究员",
      canonical: {
        id: "canon-root",
        resolvedId: "canon-tip",
        preview: "**整理了** 本周竞品要点",
        lastActive: nowSec - 60,
      },
    });

    fireEvent.click(screen.getByTestId("agent-sessions-toggle-researcher"));

    expect(h.fetchSessionsList).toHaveBeenCalledTimes(1);
    expect(h.fetchSessionsList).toHaveBeenCalledWith(
      AGENT_SESSIONS_FETCH_LIMIT,
      0,
      expect.objectContaining({
        includeArchived: false,
        profile: "researcher",
      }),
    );

    // 加载态可见，同时常驻入口已经立即可见
    expect(screen.getByText("正在读取对话列表…")).toBeTruthy();
    expect(screen.getByTestId("agent-canonical-session-researcher")).toBeTruthy();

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
        total: 5,
        limit: AGENT_SESSIONS_FETCH_LIMIT,
        offset: 0,
      });
    });

    await waitFor(() => {
      expect(screen.queryByText("正在读取对话列表…")).toBeNull();
    });

    // 总数扣除被过滤的 3 条（2 条重复常驻 + 1 条已归档），剩余 2 条普通 + 1 条常驻 = 3 条
    expect(screen.getByTestId("agent-sessions-toggle-researcher").textContent).toContain("对话 · 3 条");

    const canonicalRow = screen.getByTestId("agent-canonical-session-researcher");
    expect(canonicalRow.textContent).toContain("常驻");
    expect(canonicalRow.textContent).toContain("支持跨智能体 @ 协作");
    expect(canonicalRow.textContent).toContain("整理了 本周竞品要点");

    // 已归档和重复 Bot Chat 均不出现在普通列表里
    expect(screen.queryByText("已归档旧调研")).toBeNull();
    expect(screen.queryByText(BOT_CHAT_TITLE)).toBeNull();

    const regularRows = screen.getAllByTestId(/^agent-regular-session-researcher-/);
    expect(regularRows).toHaveLength(2);
    // 倒序排列，且清洗了 Markdown 标记
    expect(regularRows[0]!.textContent).toContain("最新 行业分析草稿");
    expect(regularRows[1]!.textContent).toContain("较早的资料整理");

    // 点击普通会话：携带 ?profile=researcher 导航，同步写入 activeSessionIdAtom 且不切换右上角全局档案
    fireEvent.click(regularRows[0]!);
    expect(screen.getByTestId("location").textContent).toBe("/tasks/newest-chat?profile=researcher");
    expect(getDefaultStore().get(activeSessionIdAtom)).toBe("newest-chat");
    expect(getDefaultStore().get(activeProfileAtom)).toBe("default");

    // 点击常驻会话：携带 ?profile=researcher 跳转到 resolvedId 并同步写入 activeSessionIdAtom
    fireEvent.click(canonicalRow);
    expect(screen.getByTestId("location").textContent).toBe("/tasks/canon-tip?profile=researcher");
    expect(getDefaultStore().get(activeSessionIdAtom)).toBe("canon-tip");
    expect(getDefaultStore().get(activeProfileAtom)).toBe("default");
  });

  it("默认展示最近 6 条普通会话，超过时支持展开更多与跳转历史记录", async () => {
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

    renderDropdown({ profileName: "researcher" });
    fireEvent.click(screen.getByTestId("agent-sessions-toggle-researcher"));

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

    fireEvent.click(screen.getByRole("button", { name: "在历史记录中查看全部" }));
    expect(screen.getByTestId("location").textContent).toBe("/history?profile=researcher");
  });

  it("点击「和 TA 开新对话」写入 newChatProfileAtom 并跳转首页，不切走全局档案", async () => {
    h.fetchSessionsList.mockResolvedValue({
      sessions: [makeSession({ id: "s1", title: "已有对话" })],
      total: 1,
      limit: AGENT_SESSIONS_FETCH_LIMIT,
      offset: 0,
    });

    renderDropdown({ profileName: "chief-of-staff", label: "幕僚长" });
    fireEvent.click(screen.getByTestId("agent-sessions-toggle-chief-of-staff"));

    await waitFor(() => {
      expect(screen.getByText("已有对话")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "和 TA 开新对话" }));
    expect(getDefaultStore().get(newChatProfileAtom)).toBe("chief-of-staff");
    expect(getDefaultStore().get(activeProfileAtom)).toBe("default");
    expect(screen.getByTestId("location").textContent).toBe("/");
  });

  it("完整覆盖两种空态：仅有常驻对话，以及零常驻零普通会话", async () => {
    h.fetchSessionsList.mockResolvedValue({
      sessions: [],
      total: 0,
      limit: AGENT_SESSIONS_FETCH_LIMIT,
      offset: 0,
    });

    // 空态 A：仅有常驻对话
    renderDropdown({
      profileName: "chief-of-staff",
      label: "幕僚长",
      canonical: {
        id: "cos-canon",
        resolvedId: "cos-canon",
        preview: "随时待命",
        lastActive: Math.floor(Date.now() / 1000) - 300,
      },
    });
    fireEvent.click(screen.getByTestId("agent-sessions-toggle-chief-of-staff"));

    await waitFor(() => {
      expect(screen.getByText(/还没有普通多轮对话/)).toBeTruthy();
    });
    expect(screen.getByTestId("agent-canonical-session-chief-of-staff")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "和 TA 开新对话" })).toHaveLength(1);

    cleanup();

    // 空态 B：无常驻对话且零普通会话
    renderDropdown({
      profileName: "writer",
      label: "文案助理",
      canonical: null,
    });
    fireEvent.click(screen.getByTestId("agent-sessions-toggle-writer"));

    await waitFor(() => {
      expect(screen.getByText(/还没有与 文案助理 的对话记录/)).toBeTruthy();
    });
    const newBtn = screen.getByRole("button", { name: "和 TA 开新对话" });
    fireEvent.click(newBtn);
    expect(getDefaultStore().get(newChatProfileAtom)).toBe("writer");
    expect(screen.getByTestId("location").textContent).toBe("/");
  });

  it("请求失败时展示中文化失败提示（不直出英文原错），重试期间显示加载态防连点并恢复", async () => {
    let resolveRetry!: (val: SessionsResponse) => void;
    h.fetchSessionsList
      .mockRejectedValueOnce(new Error("HTTP 502: Bad Gateway"))
      .mockImplementationOnce(
        () =>
          new Promise<SessionsResponse>((resolve) => {
            resolveRetry = resolve;
          }),
      );

    renderDropdown({ profileName: "reviewer", label: "审稿人" });
    fireEvent.click(screen.getByTestId("agent-sessions-toggle-reviewer"));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).not.toContain("Bad Gateway");
    expect(alert.textContent).toContain("读取对话列表");

    const retryBtn = within(alert).getByRole("button", { name: "重试" }) as HTMLButtonElement;
    fireEvent.click(retryBtn);

    await waitFor(() => {
      expect(retryBtn.disabled).toBe(true);
      expect(retryBtn.getAttribute("aria-busy")).toBe("true");
    });

    await act(async () => {
      resolveRetry({
        sessions: [makeSession({ id: "recovered-1", title: "重试后加载的对话" })],
        total: 1,
        limit: AGENT_SESSIONS_FETCH_LIMIT,
        offset: 0,
      });
    });

    await waitFor(() => {
      expect(screen.getByText("重试后加载的对话")).toBeTruthy();
    });
    expect(h.fetchSessionsList).toHaveBeenCalledTimes(2);
  });

  it("过滤 isClosedHomeDraft 废弃空草稿且不计入总数；canonical 为空时不盲目隐藏 Bot Chat", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    h.fetchSessionsList.mockResolvedValue({
      sessions: [
        makeSession({
          id: "local-draft-1",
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
          archived: false,
        }),
        makeSession({
          id: "fresh-bot-chat",
          title: BOT_CHAT_TITLE,
          preview: "新建常驻首条消息",
          last_active: nowSec - 120,
        }),
        makeSession({
          id: "normal-1",
          title: "常规任务对话",
          last_active: nowSec - 240,
        }),
      ],
      total: 3,
      limit: AGENT_SESSIONS_FETCH_LIMIT,
      offset: 0,
    });

    renderDropdown({
      profileName: "researcher",
      label: "资料研究员",
      canonical: null,
      isAgent: true,
    });
    fireEvent.click(screen.getByTestId("agent-sessions-toggle-researcher"));

    await waitFor(() => {
      expect(screen.getByText("常规任务对话")).toBeTruthy();
    });

    // 废弃空草稿被过滤且从总数中扣除（3 - 1 = 2）
    expect(screen.queryByTestId("agent-regular-session-researcher-local-draft-1")).toBeNull();
    expect(screen.getByTestId("agent-sessions-toggle-researcher").textContent).toContain("对话 · 2 条");

    // canonical 为 null 时，名册尚未回填的 Bot Chat 不应隐身
    expect(screen.getByTestId("agent-regular-session-researcher-fresh-bot-chat")).toBeTruthy();
  });
});
