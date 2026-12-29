// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "@hermes/protocol";
import { __resetSessionProfilesForTests } from "@/lib/session-profile";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import {
  createWorkspaceProject,
  moveSessionWorkspaces,
  rememberSessionWorkspace,
  replaceWorkspaceProjectFolder,
} from "@/lib/workspaces";

const mockSessions = vi.hoisted(() => ({ current: [] as SessionSummary[] }));
vi.mock("@/hooks/use-sessions", () => ({
  useSessions: () => ({ data: { sessions: mockSessions.current }, isLoading: false }),
}));
vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
}));
vi.mock("@/hooks/use-folder-status", () => ({
  useFolderStatuses: () => ({}),
}));
vi.mock("@/hooks/use-worktrees", () => ({
  useWorktrees: () => ({ isRepo: false, branches: [], worktrees: [] }),
}));
vi.mock("@/lib/use-confirm", () => ({
  useConfirm: () => ({ confirm: vi.fn(), prompt: vi.fn() }),
}));
vi.mock("@/components/projects/project-folders", () => ({ ProjectFolders: () => null }));
vi.mock("@/components/top-bar/top-bar", () => ({
  TopBar: ({ title, sub }: { title: unknown; sub?: string }) => (
    <header>
      <div>{typeof title === "string" ? title : "topbar"}</div>
      {sub ? <div data-testid="topbar-sub">{sub}</div> : null}
    </header>
  ),
}));

import { ProjectDetailRoute } from "./project-detail";
import { ProjectsRoute } from "./projects";

function makeSession(overrides: Partial<SessionSummary>): SessionSummary {
  return {
    id: "20261229_000000_swap01",
    profile: "default",
    title: "换之前的对话 e2e-swap",
    source: "web",
    model: "claude-opus-4-6",
    started_at: 1_798_550_000,
    ended_at: null,
    last_active: 1_798_550_100,
    message_count: 2,
    input_tokens: 100,
    output_tokens: 50,
    estimated_cost_usd: null,
    ...overrides,
  };
}

describe("ProjectDetailRoute & ProjectsRoute composite workspace-key resolution (PRJ-03 regression)", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    mockSessions.current = [];
    __resetUiStoreForTests();
    __resetSessionProfilesForTests();
    delete (window as Window & { __HERMES_RUNTIME__?: unknown }).__HERMES_RUNTIME__;
  });

  it("keeps relocated session visible in ProjectDetailRoute and counted in ProjectsRoute after moveSessionWorkspaces writes composite key and drops bare key", () => {
    (window as Window & { __HERMES_RUNTIME__?: Record<string, unknown> }).__HERMES_RUNTIME__ = {
      backendReady: true,
      connectionMode: "managed",
    };
    const project = createWorkspaceProject("swap-old", ["/tmp/swap-old"]);
    const sid = "20261229_000000_swap01";

    // Simulate PRJ-03: legacy bare workspace record followed by folder relocation
    // which writes only the composite key and deletes the obsolete bare key.
    rememberSessionWorkspace(sid, "/tmp/swap-old");
    replaceWorkspaceProjectFolder(project.id, "/tmp/swap-old", "/tmp/swap-new");
    moveSessionWorkspaces([sid], "/tmp/swap-new", "default");

    // Sibling profile session with the same id in a different folder must NOT match
    moveSessionWorkspaces([sid], "/tmp/alpha-other", "alpha");

    mockSessions.current = [
      makeSession({ id: sid, profile: "default", title: "e2e-swap 换之前的对话", cwd: "/tmp/swap-new" }),
      makeSession({ id: sid, profile: "alpha", title: "alpha 同名不同目录对话", cwd: "/tmp/alpha-other" }),
    ];

    const store = createStore();

    // 1. ProjectDetailRoute must list the relocated default session row (matching E2E PRJ-03 selector)
    //    and exclude alpha's same-id row from a different folder
    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={[`/projects/${encodeURIComponent(project.id)}`]}>
          <Routes>
            <Route path="/projects/:workspacePath" element={<ProjectDetailRoute />} />
          </Routes>
        </MemoryRouter>
      </Provider>,
    );
    expect(screen.getByRole("row", { name: /e2e-swap 换之前的对话/ })).toBeTruthy();
    expect(screen.queryByText("alpha 同名不同目录对话")).toBeNull();

    cleanup();

    // 2. ProjectsRoute must count each profile's session in its own project (1 each, never 0 or cross-bleeding)
    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={["/projects"]}>
          <Routes>
            <Route path="/projects" element={<ProjectsRoute />} />
          </Routes>
        </MemoryRouter>
      </Provider>,
    );
    expect(screen.getByTestId("topbar-sub").textContent).toContain("2 个项目 · 2 个对话");
    const rows = screen.getAllByTestId("project-row");
    const swapRow = rows.find((row) => row.textContent?.includes("swap-old"));
    const alphaRow = rows.find((row) => row.textContent?.includes("alpha-other"));
    expect(swapRow?.querySelectorAll("td")[2]?.textContent).toBe("1");
    expect(alphaRow?.querySelectorAll("td")[2]?.textContent).toBe("1");
  });

  it("matches sessions via composite key even when backend cwd was healed to parent dir (PRJ-07 missing folder)", () => {
    (window as Window & { __HERMES_RUNTIME__?: Record<string, unknown> }).__HERMES_RUNTIME__ = {
      backendReady: true,
      connectionMode: "managed",
    };
    const project = createWorkspaceProject("moving", ["/tmp/parent/moving"]);
    const sid = "20261229_000000_move07";
    rememberSessionWorkspace(sid, "/tmp/parent/moving", "default");

    // Backend healed missing dir to /tmp/parent, while composite local record still pins /tmp/parent/moving
    mockSessions.current = [
      makeSession({ id: sid, profile: "default", title: "e2e-relocate 挪之前的对话", cwd: "/tmp/parent" }),
    ];

    const store = createStore();
    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={[`/projects/${encodeURIComponent(project.id)}`]}>
          <Routes>
            <Route path="/projects/:workspacePath" element={<ProjectDetailRoute />} />
          </Routes>
        </MemoryRouter>
      </Provider>,
    );
    expect(screen.getByRole("row", { name: /e2e-relocate 挪之前的对话/ })).toBeTruthy();
  });
});
