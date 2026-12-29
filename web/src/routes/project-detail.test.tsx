// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { newChatProfileAtom } from "@/lib/session-profile";
import { ProjectDetailRoute } from "./project-detail";

vi.mock("@/hooks/use-sessions", () => ({ useSessions: () => ({}) }));
vi.mock("@/lib/use-confirm", () => ({ useConfirm: () => ({}) }));
vi.mock("@/components/projects/project-folders", () => ({ ProjectFolders: () => null }));
vi.mock("@/components/top-bar/top-bar", () => ({ TopBar: () => null }));
vi.mock("@/lib/workspaces", () => ({
  readWorkspaceProjects: () => [],
  readSessionWorkspaceMap: () => ({}),
  subscribeWorkspaceChanges: () => () => {},
  findWorkspaceProject: () => ({ name: "repo", path: "/repo", folders: [], createdAt: 0, updatedAt: 0 }),
}));
const branchPath = "/repo 2/测试 + #100%";
vi.mock("@/hooks/use-worktrees", () => ({
  useWorktrees: () => ({
    isRepo: true, branches: [],
    worktrees: [{ path: "/repo", isMain: true }, { path: branchPath, branch: "feature" }],
  }),
}));

afterEach(() => { cleanup(); delete window.hermesDesktop; });

function Home() {
  return <output>{useLocation().search}</output>;
}

it("opens the selected worktree through Home without reusing the last cross-profile recipient", () => {
  window.hermesDesktop = { git: {} } as typeof window.hermesDesktop;
  const store = createStore();
  store.set(newChatProfileAtom, "elsewhere");
  render(<Provider store={store}><MemoryRouter initialEntries={["/projects/repo"]}>
    <Routes>
      <Route path="/projects/:workspacePath" element={<ProjectDetailRoute />} />
      <Route path="/" element={<Home />} />
    </Routes>
  </MemoryRouter></Provider>);
  const buttons = screen.getAllByRole("button", { name: "新建对话" });
  expect(buttons).toHaveLength(2);
  fireEvent.click(buttons[1]);
  expect(screen.getByRole("status").textContent).toBe(`?workspace=${encodeURIComponent(branchPath)}`);
  expect(store.get(newChatProfileAtom)).toBeNull();
});
