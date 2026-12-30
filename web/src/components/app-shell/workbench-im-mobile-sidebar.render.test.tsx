// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { getDefaultStore } from "jotai";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "@hermes/protocol";
import { chatRuntimeBySessionAtom } from "@/stores/chat";
import { cliDelegationsBySessionAtom } from "@/stores/cli-delegations";
import {
  clearGatewayActiveSessions,
  gatewayActiveSessionsAtom,
} from "@/stores/gateway-active-sessions";
import { subagentsBySessionAtom } from "@/stores/subagents";
import { scopedSessionKey } from "@/lib/session-key";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import { __resetWorkbenchSessionOrderForTests } from "@/lib/workbench-session-order";
import { __resetWorkbenchViewPrefsForTests } from "@/lib/workbench-view-prefs";

const mocks = vi.hoisted(() => ({
  sessions: [] as SessionSummary[],
  statusData: {
    version: "1.0.9",
    release_date: "2026-12-29",
    gateway_running: true,
    gateway_state: "running",
    gateway_exit_reason: null,
    gateway_updated_at: null,
    active_sessions: 0,
    gateway_platforms: undefined as Record<string, { state: string; error_code: null; error_message: null; updated_at: null }> | undefined,
  },
  markSessionRead: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/hooks/use-sessions", () => ({
  useAllProfilesSessions: (_limit?: number, opts?: { includeArchived?: boolean }) => {
    const list = opts?.includeArchived
      ? mocks.sessions
      : mocks.sessions.filter((item) => !item.archived);
    return {
      data: { sessions: list, total: list.length, limit: 50, offset: 0 },
      complete: true,
    };
  },
  prefetchSessionMessages: vi.fn(),
  useArchiveSession: () => ({ mutate: vi.fn() }),
  useUnarchiveSession: () => ({ mutate: vi.fn(), mutateAsync: vi.fn() }),
  useDeleteSessions: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock("@/lib/session-unread", async () => {
  const actual = await vi.importActual<typeof import("@/lib/session-unread")>("@/lib/session-unread");
  return {
    ...actual,
    markSessionRead: mocks.markSessionRead,
  };
});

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
  useActiveProfileName: () => "default",
}));

import { WorkbenchSidebar } from "./workbench-sidebar";

function makeSession(
  id: string,
  title: string,
  overrides: Partial<SessionSummary> = {},
): SessionSummary {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    id,
    title,
    source: "gui",
    model: "gemini-4-neon",
    started_at: nowSec - 120,
    ended_at: nowSec - 60,
    last_active: nowSec - 60,
    message_count: 3,
    input_tokens: 0,
    output_tokens: 0,
    estimated_cost_usd: null,
    profile: "default",
    ...overrides,
  };
}

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="loc">{`${loc.pathname}${loc.search}`}</div>;
}

function renderSidebar(initialPath = "/") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(["status", "default"], mocks.statusData);
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[initialPath]}>
        <WorkbenchSidebar />
        <Routes>
          <Route path="*" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("侧栏 H200/H220 信息架构升级（来源筛选、渠道浮层、全部历史按钮、整理文字、手机端徽标、未读红点与远端活跃态）", () => {
  afterEach(() => {
    cleanup();
    const store = getDefaultStore();
    store.set(chatRuntimeBySessionAtom, {});
    store.set(subagentsBySessionAtom, {});
    store.set(cliDelegationsBySessionAtom, {});
    clearGatewayActiveSessions(store);
    __resetUiStoreForTests();
    __resetWorkbenchSessionOrderForTests();
    __resetWorkbenchViewPrefsForTests();
    mocks.sessions = [];
    mocks.statusData.gateway_platforms = undefined;
    mocks.markSessionRead.mockClear();
  });

  it("顶栏恢复「全部历史」直达按钮，侧栏不再暴露「整理」入口；无 IM 时隐藏来源筛选条", () => {
    mocks.sessions = [makeSession("local-1", "普通本地对话")];
    renderSidebar();

    // No IM sessions & no configured IM platforms -> origin filter hidden
    expect(screen.queryByTestId("workbench-origin-filter")).toBeNull();

    // Organize button is removed from the sidebar divider in v1.0.9 RC3
    expect(screen.queryByTestId("uncategorized-organize-btn")).toBeNull();

    // Topbar history button navigates straight to /history
    const historyBtn = screen.getByTestId("workbench-history-btn");
    fireEvent.click(historyBtn);
    expect(screen.getByTestId("loc").textContent).toBe("/history");

    // When IM platforms are configured even with zero IM sessions, origin filter bar appears
    cleanup();
    mocks.statusData.gateway_platforms = {
      feishu: { state: "connected", error_code: null, error_message: null, updated_at: null },
    };
    renderSidebar();
    expect(screen.getByTestId("workbench-origin-filter")).toBeTruthy();
  });

  it("存在 IM 会话或配置时展示「全部 | 本机 | 消息平台」筛选条（含本机与消息平台图标），筛选浮层支持按渠道（飞书/微信/手机端等）过滤", () => {
    mocks.sessions = [
      makeSession("local-1", "本地代码评审", { source: "gui" }),
      makeSession("feishu-1", "飞书群聊汇报", { source: "feishu", unread: true }),
      makeSession("wechat-1", "微信私聊咨询", { source: "weixin" }),
      makeSession("mobile-1", "手机端快速提问", {
        source: "web",
        initiated_client_kind: "mobile",
        last_client_kind: "mobile",
      }),
    ];

    const { container } = renderSidebar();

    // Origin filter bar appears with 全部 / 本机 / 消息平台 and no stale「本地」label
    const originBar = screen.getByTestId("workbench-origin-filter");
    expect(originBar).toBeTruthy();

    const allRadio = screen.getByRole("radio", { name: "全部" });
    const localRadio = screen.getByRole("radio", { name: "本机" });
    const imRadio = screen.getByRole("radio", { name: "消息平台" });
    expect(screen.queryByRole("radio", { name: "本地" })).toBeNull();

    expect(allRadio.querySelectorAll("svg")).toHaveLength(0);
    expect(localRadio.querySelectorAll('svg[aria-hidden="true"]')).toHaveLength(1);
    expect(imRadio.querySelectorAll('svg[aria-hidden="true"]')).toHaveLength(1);

    // Mobile session displays unified「手机端」badge
    const mobileRow = container.querySelector('[data-session-id="mobile-1"]') as HTMLElement;
    expect(mobileRow.querySelector('[data-mobile-badge="true"]')?.textContent).toContain("手机端");

    // 消息平台 filter shows only IM sessions
    fireEvent.click(imRadio);
    expect(container.querySelector('[data-session-id="feishu-1"]')).not.toBeNull();
    expect(container.querySelector('[data-session-id="wechat-1"]')).not.toBeNull();
    expect(container.querySelector('[data-session-id="local-1"]')).toBeNull();

    // Local filter shows local & mobile sessions, excludes IM
    fireEvent.click(localRadio);
    expect(container.querySelector('[data-session-id="local-1"]')).not.toBeNull();
    expect(container.querySelector('[data-session-id="mobile-1"]')).not.toBeNull();
    expect(container.querySelector('[data-session-id="feishu-1"]')).toBeNull();

    // Reset back to all, then filter by specific channel in filter popover (飞书 & 手机端)
    fireEvent.click(allRadio);
    fireEvent.click(screen.getByTestId("workbench-filter-trigger"));
    fireEvent.click(screen.getByRole("radio", { name: /飞书/ }));
    expect(container.querySelector('[data-session-id="feishu-1"]')).not.toBeNull();
    expect(container.querySelector('[data-session-id="wechat-1"]')).toBeNull();

    fireEvent.click(screen.getByRole("radio", { name: /手机端/ }));
    expect(container.querySelector('[data-session-id="mobile-1"]')).not.toBeNull();
    expect(container.querySelector('[data-session-id="feishu-1"]')).toBeNull();
  });

  it("IM 会话未读时展示未读红点并在打开后调用 markSessionRead，且按档案反映 session.active_list 实时状态点", async () => {
    const store = getDefaultStore();
    mocks.sessions = [
      makeSession("im-unread", "飞书未读消息", { source: "feishu", profile: "work", unread: true }),
      makeSession("im-legacy", "老内核无未读字段", { source: "feishu", profile: "default" }),
    ];
    store.set(gatewayActiveSessionsAtom, {
      [scopedSessionKey({ id: "im-unread", profile: "work" })]: "waiting",
    });

    const { container } = renderSidebar();

    const unreadRow = container.querySelector('[data-session-id="im-unread"]') as HTMLElement;
    const legacyRow = container.querySelector('[data-session-id="im-legacy"]') as HTMLElement;

    expect(unreadRow.querySelector('[data-testid="session-unread-dot"]')).not.toBeNull();
    expect(unreadRow.getAttribute("data-visual-status")).toBe("needs_human");
    expect(legacyRow.querySelector('[data-testid="session-unread-dot"]')).toBeNull();

    fireEvent.click(unreadRow);
    await waitFor(() => {
      expect(mocks.markSessionRead).toHaveBeenCalledWith(expect.anything(), {
        id: "im-unread",
        profile: "work",
      });
    });
    expect(screen.getByTestId("loc").textContent).toBe("/tasks/im-unread?profile=work");
  });

  it("来源筛选分段按钮采用三等分等宽网格布局，禁止 flex: 1 1 auto 不等宽回归", () => {
    const cssPath = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "workbench-chats-toolbar.module.css",
    );
    const css = readFileSync(cssPath, "utf8");
    const segRule = css.match(/\.originSegmented\s*\{([^}]*)\}/)?.[1] ?? "";
    const btnRule = css.match(/\.originSegBtn\s*\{([^}]*)\}/)?.[1] ?? "";

    expect(segRule).toMatch(/display:\s*grid;/);
    expect(segRule).toMatch(/grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\);/);
    expect(segRule).toMatch(/align-items:\s*center;/);

    expect(btnRule).toMatch(/width:\s*100%;/);
    expect(btnRule).toMatch(/min-width:\s*0;/);
    expect(btnRule).toMatch(/padding:\s*0;/);
    expect(btnRule).not.toMatch(/flex:\s*1\s+1\s+auto/);
  });
});
