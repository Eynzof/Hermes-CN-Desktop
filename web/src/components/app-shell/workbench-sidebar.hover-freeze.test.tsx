// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider as JotaiProvider } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "@hermes/protocol";
import { DEFAULT_FREEZE_LEAVE_DEBOUNCE_MS } from "@/hooks/use-hover-frozen-order";
import { setExperimentalFeatureOverride } from "@/lib/features";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import {
  sidebarCollapsedAtom,
  sidebarPeekingAtom,
  visibleSidebarSessionsAtom,
} from "@/stores/sidebar-collapse";

const mockState = vi.hoisted(() => ({
  sessions: [] as SessionSummary[],
}));

vi.mock("@/hooks/use-sessions", () => ({
  useAllProfilesSessions: () => ({
    data: {
      sessions: mockState.sessions,
      total: mockState.sessions.length,
      limit: 50,
      offset: 0,
    },
    complete: true,
  }),
  prefetchSessionMessages: vi.fn(),
  useArchiveSession: () => ({ mutate: vi.fn() }),
  useUnarchiveSession: () => ({ mutate: vi.fn(), mutateAsync: vi.fn() }),
  useDeleteSessions: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock("@/hooks/use-workspace-actions", () => ({
  useWorkspaceActions: () => ({
    verifyFolder: vi.fn(),
    changeSessionCwd: vi.fn(),
    moveSessionToProject: vi.fn(),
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
  useActiveProfileName: () => "default",
}));

import { WorkbenchSidebar } from "./workbench-sidebar";

function makeRow(id: string, title: string, lastActive: number, preview?: string): SessionSummary {
  return {
    id,
    title,
    preview,
    model: "claude-opus-5-5",
    started_at: lastActive - 60,
    ended_at: lastActive,
    last_active: lastActive,
    message_count: 2,
    input_tokens: 0,
    output_tokens: 0,
    estimated_cost_usd: null,
    profile: "default",
  };
}

function getRowOrder(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll<HTMLElement>("[data-session-id]")).map(
    (el) => el.getAttribute("data-session-id") ?? "",
  );
}

beforeEach(() => {
  __resetUiStoreForTests();
  mockState.sessions = [];
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  __resetUiStoreForTests();
});

describe("WorkbenchSidebar hover-frozen ordering & visible order sync (1.12a)", () => {
  it("freezes row order on pointer hover while updating live row content in place, syncs visibleSidebarSessionsAtom, and releases after 250ms leave debounce", () => {
    vi.useFakeTimers();
    const now = Math.floor(Date.now() / 1000);
    mockState.sessions = [
      makeRow("s-a", "对话 A", now - 10, "旧摘要 A"),
      makeRow("s-b", "对话 B", now - 20, "旧摘要 B"),
      makeRow("s-c", "对话 C", now - 30, "旧摘要 C"),
    ];

    const store = createStore();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const renderTree = () => (
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={["/"]}>
            <WorkbenchSidebar activeRailView="chats" />
          </MemoryRouter>
        </QueryClientProvider>
      </JotaiProvider>
    );

    const { container, rerender } = render(renderTree());
    const aside = container.querySelector("aside")!;
    expect(getRowOrder(container)).toEqual(["s-a", "s-b", "s-c"]);
    expect(store.get(visibleSidebarSessionsAtom).map((x) => x.id)).toEqual(["s-a", "s-b", "s-c"]);

    // Hover sidebar -> order freezes
    fireEvent.pointerEnter(aside, { pointerType: "mouse" });
    expect(aside.getAttribute("data-order-frozen")).toBe("true");

    // Background activity bumps s-c to most recent and updates s-b preview
    mockState.sessions = [
      makeRow("s-c", "对话 C", now, "最新回复 C"),
      makeRow("s-a", "对话 A", now - 10, "旧摘要 A"),
      makeRow("s-b", "对话 B", now - 20, "实时更新 B"),
    ];
    rerender(renderTree());

    // Visual order stays frozen [s-a, s-b, s-c], live content updates in place, and visible atom matches screen!
    expect(getRowOrder(container)).toEqual(["s-a", "s-b", "s-c"]);
    expect(store.get(visibleSidebarSessionsAtom).map((x) => x.id)).toEqual(["s-a", "s-b", "s-c"]);
    expect(container.textContent).toContain("最新回复 C");
    expect(container.textContent).toContain("实时更新 B");

    // Leave sidebar -> wait 250ms debounce -> releases smoothly to [s-c, s-a, s-b]
    fireEvent.pointerLeave(aside, { pointerType: "mouse" });
    act(() => {
      vi.advanceTimersByTime(DEFAULT_FREEZE_LEAVE_DEBOUNCE_MS - 50);
    });
    expect(getRowOrder(container)).toEqual(["s-a", "s-b", "s-c"]);

    act(() => {
      vi.advanceTimersByTime(50);
    });
    expect(aside.getAttribute("data-order-frozen")).toBeNull();
    expect(getRowOrder(container)).toEqual(["s-c", "s-a", "s-b"]);
    expect(store.get(visibleSidebarSessionsAtom).map((x) => x.id)).toEqual(["s-c", "s-a", "s-b"]);

    // Re-hover then turn off sidebarHoverFreeze switch -> immediately restores live reordering
    fireEvent.pointerEnter(aside, { pointerType: "mouse" });
    expect(aside.getAttribute("data-order-frozen")).toBe("true");
    act(() => {
      setExperimentalFeatureOverride("sidebarHoverFreeze", false);
    });
    expect(aside.getAttribute("data-order-frozen")).toBeNull();
  });

  it("P1-1: unfreezes when sidebar collapses out of view and stops publishing chat rows on non-chats rail views", () => {
    const now = Math.floor(Date.now() / 1000);
    mockState.sessions = [
      makeRow("s-a", "对话 A", now - 10),
      makeRow("s-b", "对话 B", now - 20),
    ];

    const store = createStore();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const renderTree = (railView: "chats" | "agents") => (
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={["/"]}>
            <WorkbenchSidebar activeRailView={railView} />
          </MemoryRouter>
        </QueryClientProvider>
      </JotaiProvider>
    );

    const { container, rerender } = render(renderTree("chats"));
    const aside = container.querySelector("aside")!;
    fireEvent.pointerEnter(aside, { pointerType: "mouse" });
    expect(aside.getAttribute("data-order-frozen")).toBe("true");

    // Collapsing sidebar without peeking unfreezes immediately
    act(() => {
      store.set(sidebarPeekingAtom, false);
      store.set(sidebarCollapsedAtom, true);
    });
    expect(aside.getAttribute("data-order-frozen")).toBeNull();

    // Switching to agents view stops publishing subsequent chat list changes to visibleSidebarSessionsAtom
    act(() => {
      store.set(sidebarCollapsedAtom, false);
    });
    rerender(renderTree("agents"));
    act(() => {
      store.set(visibleSidebarSessionsAtom, [{ id: "custom-sentinel", profile: "default" }]);
    });
    mockState.sessions = [makeRow("s-new", "新对话", now)];
    rerender(renderTree("agents"));
    expect(store.get(visibleSidebarSessionsAtom)).toEqual([
      { id: "custom-sentinel", profile: "default" },
    ]);
  });
});
