// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "@hermes/protocol";

const state = vi.hoisted(() => ({
  sessions: [] as SessionSummary[],
  prefetch: vi.fn(),
}));

vi.mock("@/hooks/use-sessions", () => ({
  useAllProfilesSessions: () => ({
    data: { sessions: state.sessions, total: state.sessions.length, limit: 50, offset: 0 },
    complete: true,
  }),
  prefetchSessionMessages: state.prefetch,
  useArchiveSession: () => ({ mutate: vi.fn() }),
  useDeleteSessions: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/use-gateway", () => ({
  useGateway: () => ({ setSessionTitle: vi.fn(), resumeSession: vi.fn() }),
}));
vi.mock("@/hooks/use-session-branch", () => ({
  useSessionBranch: () => ({ branchSession: vi.fn(), branchingSessionId: null, error: "", clearError: vi.fn() }),
}));
vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
}));

import { WorkbenchSidebar } from "./workbench-sidebar";

function row(id: string, title: string, profile: string): SessionSummary {
  return {
    id,
    title,
    model: "m",
    started_at: 1_700_000_000,
    ended_at: 1_700_000_100,
    last_active: 1_700_000_100,
    message_count: 2,
    input_tokens: 0,
    output_tokens: 0,
    estimated_cost_usd: null,
    profile,
  };
}

function Location() {
  const location = useLocation();
  return <div data-testid="location">{`${location.pathname}${location.search}`}</div>;
}

function renderSidebar() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={["/"]}>
        <WorkbenchSidebar />
        <Routes>
          <Route path="*" element={<Location />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("侧栏里的多档案对话", () => {
  afterEach(() => {
    cleanup();
    state.sessions = [];
    state.prefetch.mockReset();
  });

  it("别的档案的对话标上档案名，点开时带上 ?profile=，不切换当前档案", () => {
    state.sessions = [row("d1", "当前档案的对话", "default"), row("w1", "工作档案的对话", "work")];
    renderSidebar();

    expect(screen.getByTitle("档案 work")).toBeTruthy();
    expect(screen.queryByTitle("档案 default")).toBeNull();

    fireEvent.mouseEnter(screen.getByTitle("工作档案的对话"));
    expect(state.prefetch).toHaveBeenLastCalledWith(expect.anything(), "work", "w1");

    fireEvent.click(screen.getByTitle("工作档案的对话"));
    expect(screen.getByTestId("location").textContent).toBe("/tasks/w1?profile=work");

    fireEvent.click(screen.getByTitle("当前档案的对话"));
    expect(screen.getByTestId("location").textContent).toBe("/tasks/d1");
  });
});
