// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { getDefaultStore } from "jotai";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "@hermes/protocol";
import { chatRuntimeBySessionAtom } from "@/stores/chat";
import { cliDelegationsBySessionAtom } from "@/stores/cli-delegations";
import { subagentsBySessionAtom } from "@/stores/subagents";
import { scopedSessionKey } from "@/lib/session-key";
import {
  assignSessionToFolder,
  createSessionFolder,
  readSessionGroupingState,
  saveFolderGroupSessionOrder,
} from "@/lib/session-folders";
import { readUncategorizedCollapsed } from "@/lib/session-folders-organize";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import { __resetWorkbenchViewPrefsForTests } from "@/lib/workbench-view-prefs";

const mocks = vi.hoisted(() => ({
  sessions: [] as SessionSummary[],
  fetchJSON: vi.fn(),
}));

vi.mock("@/lib/transport", () => ({
  fetchJSON: mocks.fetchJSON,
}));

vi.mock("@/hooks/use-sessions", () => ({
  useAllProfilesSessions: () => ({
    data: {
      sessions: mocks.sessions,
      total: mocks.sessions.length,
      limit: 50,
      offset: 0,
    },
    complete: true,
  }),
  prefetchSessionMessages: vi.fn(),
  useArchiveSession: () => ({ mutate: vi.fn() }),
  useUnarchiveSession: () => ({ mutateAsync: vi.fn() }),
  useDeleteSessions: () => ({ mutateAsync: vi.fn(), isPending: false }),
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

function renderSidebar() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={["/tasks/s1"]}>
        <WorkbenchSidebar />
        <Routes>
          <Route path="*" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("侧栏未归类分割线、折叠胶囊与基础对话能力（一键整理入口下架）", () => {
  afterEach(() => {
    cleanup();
    const store = getDefaultStore();
    store.set(chatRuntimeBySessionAtom, {});
    store.set(subagentsBySessionAtom, {});
    store.set(cliDelegationsBySessionAtom, {});
    __resetUiStoreForTests();
    __resetWorkbenchViewPrefsForTests();
    mocks.sessions = [];
    mocks.fetchJSON.mockReset();
  });

  it("支持点击分割线折叠为「未归类 N」胶囊并持久化、含异常状态提示与新建对话按钮，且不再暴露「整理」入口", () => {
    mocks.sessions = [
      makeSession("s1", "Codex 6.3 Astra 降质核验", { end_reason: "interrupted" }),
      makeSession("s2", "Astra 与 Opus 5.6 决策评估"),
      makeSession("s3", "Monoid 远程桌面串流技术调研"),
    ];

    const { unmount } = renderSidebar();
    const divider = screen.getByTestId("uncategorized-divider");
    expect(divider.getAttribute("data-collapsed")).toBe("false");
    expect(screen.queryByTestId("uncategorized-organize-btn")).toBeNull();
    expect(screen.getByTitle("Codex 6.3 Astra 降质核验")).toBeTruthy();

    // Collapse by clicking divider hairline area
    fireEvent.click(screen.getByTestId("uncategorized-divider-toggle"));
    expect(screen.getByTestId("uncategorized-divider").getAttribute("data-collapsed")).toBe("true");
    expect(screen.queryByTestId("uncategorized-organize-btn")).toBeNull();
    expect(screen.getByTestId("uncategorized-count").textContent).toBe("3");
    expect(screen.getByTestId("uncategorized-alert-badge")).toBeTruthy();
    expect(screen.queryByTitle("Codex 6.3 Astra 降质核验")).toBeNull();
    expect(readUncategorizedCollapsed()).toBe(true);

    // Persists across remount
    unmount();
    renderSidebar();
    expect(screen.getByTestId("uncategorized-divider").getAttribute("data-collapsed")).toBe("true");
    expect(screen.queryByTestId("uncategorized-organize-btn")).toBeNull();

    // Clicking '+' starts a new chat without expanding
    fireEvent.click(screen.getByTestId("uncategorized-new-chat-btn"));
    expect(screen.getByTestId("loc").textContent).toBe("/");

    // Clicking chevron expands back (P0-3: uses unified CollapsibleChevron)
    const chevronBtn = screen.getByTestId("uncategorized-chevron-btn");
    const chevronIcon = chevronBtn.querySelector('[data-collapsible-chevron="true"]');
    expect(chevronIcon?.getAttribute("data-open")).toBe("false");
    fireEvent.click(chevronBtn);
    expect(screen.getByTestId("uncategorized-divider").getAttribute("data-collapsed")).toBe("false");
    expect(chevronIcon?.getAttribute("data-open")).toBe("true");
    expect(screen.getByTitle("Codex 6.3 Astra 降质核验")).toBeTruthy();
  });

  it("保留文件夹分组、未归类自定义排序重置（「按时间排序」）与新建对话，不暴露「整理」入口", () => {
    const folder = createSessionFolder({ name: "Monoid 与 Agent 架构" })!;
    assignSessionToFolder("s3", folder.id, "default");

    mocks.sessions = [
      makeSession("s1", "Codex 6.3 Astra 降质核验"),
      makeSession("s2", "Astra 与 Opus 5.6 决策评估"),
      makeSession("s3", "Claude-A12 接入 Monoid 规划"),
    ];
    saveFolderGroupSessionOrder("recent", [
      scopedSessionKey({ id: "s2", profile: "default" }),
      scopedSessionKey({ id: "s1", profile: "default" }),
    ]);

    renderSidebar();

    // No visible organize entry anywhere in the sidebar
    expect(screen.queryByTestId("uncategorized-organize-btn")).toBeNull();
    expect(screen.queryByRole("button", { name: /整理/ })).toBeNull();
    expect(screen.queryByTestId("organize-sessions-modal")).toBeNull();

    // Existing folder and sessions still render normally
    expect(screen.getAllByText("Monoid 与 Agent 架构").length).toBeGreaterThan(0);
    expect(screen.getByTitle("Codex 6.3 Astra 降质核验")).toBeTruthy();
    expect(screen.getByTitle("Astra 与 Opus 5.6 决策评估")).toBeTruthy();

    // Resetting custom order via "按时间排序" works
    const resetBtn = screen.getByRole("button", { name: "按时间排序" });
    fireEvent.click(resetBtn);
    expect(readSessionGroupingState().groupSessionOrder.recent).toBeUndefined();
    expect(screen.queryByRole("button", { name: "按时间排序" })).toBeNull();
    expect(mocks.fetchJSON).not.toHaveBeenCalled();
  });
});
