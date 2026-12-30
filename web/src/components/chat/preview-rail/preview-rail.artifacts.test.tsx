// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, getDefaultStore, Provider as JotaiProvider } from "jotai";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { activeArtifactSelectionAtom } from "@/hooks/use-artifacts";
import {
  __resetSessionProfilesForTests,
  rememberSessionProfile,
  setExplicitProfileRouting,
} from "@/lib/session-profile";
import { activeProfileAtom } from "@/stores/ui";
import {
  __resetPreviewRailAutoOpenStateForTests,
  ARTIFACT_AUTO_OPEN_STORAGE_KEY,
} from "@/stores/preview-rail";
import { ConfirmProvider } from "@/lib/use-confirm";

vi.mock("@/lib/transport", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/transport")>();
  return {
    ...actual,
    fetchJSON: vi.fn(),
  };
});

import { fetchJSON } from "@/lib/transport";
import { PreviewRail } from "./preview-rail";

afterEach(() => {
  cleanup();
  __resetPreviewRailAutoOpenStateForTests();
  delete window.__HERMES_RUNTIME__;
  delete window.hermesDesktop;
  getDefaultStore().set(activeProfileAtom, "default");
  __resetSessionProfilesForTests();
  vi.clearAllMocks();
});

describe("PreviewRail artifacts tab", () => {
  it("keeps the 产物 tab enabled and usable in remote mode while local-only tabs stay disabled", async () => {
    window.__HERMES_RUNTIME__ = {
      platform: "web",
      connectionMode: "remote",
      backendReady: true,
    };

    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      if (path.startsWith("/api/status")) {
        return {
          version: "1.0.3",
          release_date: "2026-12-26",
          gateway_running: true,
          gateway_state: "running",
          gateway_exit_reason: null,
          gateway_updated_at: null,
          active_sessions: 1,
          capabilities: { artifacts: true, report_export: false },
        };
      }
      if (path.startsWith("/api/artifacts?")) {
        return {
          items: [
            {
              slug: "remote-doc",
              title: "远端产物文档",
              kind: "markdown",
              source: "published",
              icon: "doc",
              summary: null,
              project: null,
              session_id: "sess-remote",
              session_title: "远端对话",
              profile: "default",
              entry_file: "doc.md",
              file_path: null,
              url: null,
              language: null,
              current_version: 1,
              version_count: 1,
              size_bytes: 32,
              file_count: 1,
              created_at: "2026-12-26T10:00:00Z",
              updated_at: "2026-12-26T10:00:00Z",
            },
          ],
          total: 1,
          projects: [],
          counts_by_kind: { markdown: 1 },
          indexed_at: null,
        };
      }
      if (path === "/api/artifacts/remote-doc") {
        return {
          slug: "remote-doc",
          title: "远端产物文档",
          kind: "markdown",
          source: "published",
          icon: "doc",
          summary: null,
          project: null,
          session_id: "sess-remote",
          session_title: "远端对话",
          profile: "default",
          entry_file: "doc.md",
          file_path: null,
          url: null,
          language: null,
          current_version: 1,
          version_count: 1,
          size_bytes: 32,
          file_count: 1,
          created_at: "2026-12-26T10:00:00Z",
          updated_at: "2026-12-26T10:00:00Z",
          versions: [
            { version: 1, label: null, entry_file: "doc.md", file_count: 1, size_bytes: 32, sha256: "aaa", created_at: "2026-12-26T10:00:00Z" },
          ],
          current_files: [
            { path: "doc.md", mime_type: "text/markdown", size_bytes: 32, sha256: "aaa" },
          ],
        };
      }
      if (path.includes("/versions/1/content")) {
        return {
          slug: "remote-doc",
          version: 1,
          path: "doc.md",
          mime_type: "text/markdown",
          size_bytes: 32,
          encoding: "utf-8",
          content: "# 远端也能看产物",
          sha256: "aaa",
        };
      }
      return {};
    });

    const onSelect = vi.fn();
    const store = createStore();
    store.set(activeArtifactSelectionAtom, { slug: "remote-doc", view: "preview" });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <ConfirmProvider>
              <PreviewRail
                sessionId="sess-remote"
                workspaceRoot=""
                active="artifacts"
                onSelect={onSelect}
                onClose={vi.fn()}
              />
            </ConfirmProvider>
          </MemoryRouter>
        </QueryClientProvider>
      </JotaiProvider>,
    );

    const filesTab = screen.getByRole("tab", { name: "文件" }) as HTMLButtonElement;
    const reviewTab = screen.getByRole("tab", { name: "改动" }) as HTMLButtonElement;
    const terminalTab = screen.getByRole("tab", { name: "终端" }) as HTMLButtonElement;
    const artifactsTab = screen.getByRole("tab", { name: "产物" }) as HTMLButtonElement;

    expect(filesTab.disabled).toBe(true);
    expect(reviewTab.disabled).toBe(true);
    expect(terminalTab.disabled).toBe(true);
    expect(artifactsTab.disabled).toBe(false);
    expect(artifactsTab.getAttribute("aria-selected")).toBe("true");

    // Must NOT show the local-only warning banner for artifacts!
    expect(screen.queryByText(/无法读取或操作这台电脑上/)).toBeNull();

    await waitFor(() => {
      expect(screen.getByTestId("preview-rail-artifacts-tab")).toBeTruthy();
      expect(screen.getByText(/在产物库中查看/)).toBeTruthy();
    });
  });

  it("switches to artifacts tab when clicked from logs tab", () => {
    window.__HERMES_RUNTIME__ = {
      platform: "web",
      connectionMode: "remote",
      backendReady: true,
    };
    const onSelect = vi.fn();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <ConfirmProvider>
            <PreviewRail
              sessionId="sess-1"
              workspaceRoot=""
              active="logs"
              onSelect={onSelect}
              onClose={vi.fn()}
            />
          </ConfirmProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByRole("tab", { name: "产物" }));
    expect(onSelect).toHaveBeenCalledWith("artifacts");
  });

  it("defaults to current session and switches to all artifacts from empty state or header toggle", async () => {
    window.__HERMES_RUNTIME__ = {
      platform: "web",
      connectionMode: "local",
      backendReady: true,
    };

    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      if (path.startsWith("/api/status")) {
        return {
          version: "1.0.7",
          release_date: "2026-12-26",
          gateway_running: true,
          gateway_state: "running",
          gateway_exit_reason: null,
          gateway_updated_at: null,
          active_sessions: 1,
          capabilities: { artifacts: true, report_export: false },
        };
      }
      if (path.startsWith("/api/artifacts?") && path.includes("session_id=sess-empty")) {
        return {
          items: [],
          total: 0,
          projects: [],
          counts_by_kind: {},
          indexed_at: null,
        };
      }
      if (path.startsWith("/api/artifacts?")) {
        return {
          items: [
            {
              slug: "global-slides",
              title: "全局架构幻灯片",
              kind: "markdown",
              source: "published",
              icon: "doc",
              summary: null,
              project: null,
              session_id: "sess-other",
              session_title: "其他对话",
              profile: "default",
              entry_file: "deck.md",
              file_path: null,
              url: null,
              language: null,
              current_version: 2,
              version_count: 2,
              size_bytes: 48,
              file_count: 1,
              created_at: "2026-12-26T10:00:00Z",
              updated_at: "2026-12-26T10:00:00Z",
            },
          ],
          total: 1,
          projects: [],
          counts_by_kind: { markdown: 1 },
          indexed_at: null,
        };
      }
      if (path === "/api/artifacts/global-slides") {
        return {
          slug: "global-slides",
          title: "全局架构幻灯片",
          kind: "markdown",
          source: "published",
          icon: "doc",
          summary: null,
          project: null,
          session_id: "sess-other",
          session_title: "其他对话",
          profile: "default",
          entry_file: "deck.md",
          file_path: null,
          url: null,
          language: null,
          current_version: 2,
          version_count: 2,
          size_bytes: 48,
          file_count: 1,
          created_at: "2026-12-26T10:00:00Z",
          updated_at: "2026-12-26T10:00:00Z",
          versions: [
            { version: 2, label: null, entry_file: "deck.md", file_count: 1, size_bytes: 48, sha256: "bbb", created_at: "2026-12-26T10:00:00Z" },
          ],
          current_files: [
            { path: "deck.md", mime_type: "text/markdown", size_bytes: 48, sha256: "bbb" },
          ],
        };
      }
      if (path.includes("/versions/2/content")) {
        return {
          slug: "global-slides",
          version: 2,
          path: "deck.md",
          mime_type: "text/markdown",
          size_bytes: 48,
          encoding: "utf-8",
          content: "# 全局产物对照预览",
          sha256: "bbb",
        };
      }
      return {};
    });

    const store = createStore();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <ConfirmProvider>
              <PreviewRail
                sessionId="sess-empty"
                workspaceRoot=""
                active="artifacts"
                onSelect={vi.fn()}
                onClose={vi.fn()}
              />
            </ConfirmProvider>
          </MemoryRouter>
        </QueryClientProvider>
      </JotaiProvider>,
    );

    const sessionScopeTab = screen.getByRole("tab", { name: "当前会话" });
    const allScopeTab = screen.getByRole("tab", { name: "全部产物" });
    expect(sessionScopeTab.getAttribute("aria-selected")).toBe("true");
    expect(allScopeTab.getAttribute("aria-selected")).toBe("false");

    // Empty session shows CTA to switch to all artifacts.
    const emptyState = await screen.findByTestId("rail-artifacts-empty-session");
    expect(emptyState.textContent).toContain("这个对话里还没有已收纳或已发布的产物");
    fireEvent.click(screen.getByRole("button", { name: "查看全部产物" }));

    await waitFor(() => {
      expect(allScopeTab.getAttribute("aria-selected")).toBe("true");
      expect(screen.getByLabelText("切换全部产物")).toBeTruthy();
    });

    const select = screen.getByLabelText("切换全部产物") as HTMLSelectElement;
    expect(select.value).toBe("global-slides");
    expect(select.options[0]?.textContent).toContain("全局架构幻灯片");

    // Switching back to current session clears the cross-session selection cleanly.
    fireEvent.click(sessionScopeTab);
    await waitFor(() => {
      expect(sessionScopeTab.getAttribute("aria-selected")).toBe("true");
      expect(screen.getByTestId("rail-artifacts-empty-session")).toBeTruthy();
    });
  });

  it("immediately loads and displays a newly published slug when clicked before the session list refetches", async () => {
    window.__HERMES_RUNTIME__ = {
      platform: "web",
      connectionMode: "local",
      backendReady: true,
    };

    let sessionListCalls = 0;
    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      if (path.startsWith("/api/status")) {
        return {
          version: "1.0.7",
          release_date: "2026-12-28",
          gateway_running: true,
          gateway_state: "running",
          gateway_exit_reason: null,
          gateway_updated_at: null,
          active_sessions: 1,
          capabilities: { artifacts: true, report_export: false },
        };
      }
      if (path.startsWith("/api/artifacts?") && path.includes("session_id=sess-live")) {
        sessionListCalls += 1;
        // First fetch happened before publish_artifact finished -> empty stale list.
        if (sessionListCalls === 1) {
          return {
            items: [],
            total: 0,
            projects: [],
            counts_by_kind: {},
            indexed_at: null,
          };
        }
        return {
          items: [
            {
              slug: "fresh-report",
              title: "刚刚发布的报告",
              kind: "markdown",
              source: "published",
              icon: "doc",
              summary: null,
              project: null,
              session_id: "sess-live",
              session_title: "实时会话",
              profile: "default",
              entry_file: "report.md",
              file_path: null,
              url: null,
              language: null,
              current_version: 2,
              version_count: 2,
              size_bytes: 64,
              file_count: 1,
              created_at: "2026-12-28T03:00:00Z",
              updated_at: "2026-12-28T03:05:00Z",
            },
          ],
          total: 1,
          projects: [],
          counts_by_kind: { markdown: 1 },
          indexed_at: null,
        };
      }
      if (path === "/api/artifacts/fresh-report") {
        return {
          slug: "fresh-report",
          title: "刚刚发布的报告",
          kind: "markdown",
          source: "published",
          icon: "doc",
          summary: null,
          project: null,
          session_id: "sess-live",
          session_title: "实时会话",
          profile: "default",
          entry_file: "report.md",
          file_path: null,
          url: null,
          language: null,
          current_version: 2,
          version_count: 2,
          size_bytes: 64,
          file_count: 1,
          created_at: "2026-12-28T03:00:00Z",
          updated_at: "2026-12-28T03:05:00Z",
          versions: [
            { version: 1, label: null, entry_file: "report.md", file_count: 1, size_bytes: 32, sha256: "v1", created_at: "2026-12-28T03:00:00Z" },
            { version: 2, label: "v2", entry_file: "report.md", file_count: 1, size_bytes: 64, sha256: "v2", created_at: "2026-12-28T03:05:00Z" },
          ],
          current_files: [
            { path: "report.md", mime_type: "text/markdown", size_bytes: 64, sha256: "v2" },
          ],
        };
      }
      if (path.includes("/api/artifacts/fresh-report/versions/2/content")) {
        return {
          slug: "fresh-report",
          version: 2,
          path: "report.md",
          mime_type: "text/markdown",
          size_bytes: 64,
          encoding: "utf-8",
          content: "# 新发布的 V2 报告正文",
          sha256: "v2",
        };
      }
      return {};
    });

    const store = createStore();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <ConfirmProvider>
              <PreviewRail
                sessionId="sess-live"
                workspaceRoot=""
                active="artifacts"
                onSelect={vi.fn()}
                onClose={vi.fn()}
              />
            </ConfirmProvider>
          </MemoryRouter>
        </QueryClientProvider>
      </JotaiProvider>,
    );

    // Wait until the initial empty session list has resolved.
    await screen.findByTestId("rail-artifacts-empty-session");

    // Simulate clicking a PublishedArtifactCard for a newly published slug.
    store.set(activeArtifactSelectionAtom, {
      slug: "fresh-report",
      version: 2,
      view: "preview",
      selectedFile: "report.md",
    });

    await waitFor(() => {
      expect(screen.getByText(/新发布的 V2 报告正文/)).toBeTruthy();
    });
    const select = screen.getByLabelText("切换当前会话产物") as HTMLSelectElement;
    expect(select.value).toBe("fresh-report");
  });

  it("focuses a newly clicked published slug even when scope is already 'all' with a stale list", async () => {
    window.__HERMES_RUNTIME__ = {
      platform: "web",
      connectionMode: "local",
      backendReady: true,
    };

    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      if (path.startsWith("/api/status")) {
        return {
          version: "1.0.7",
          release_date: "2026-12-28",
          gateway_running: true,
          gateway_state: "running",
          gateway_exit_reason: null,
          gateway_updated_at: null,
          active_sessions: 1,
          capabilities: { artifacts: true, report_export: false },
        };
      }
      if (path.startsWith("/api/artifacts?") && path.includes("session_id=")) {
        return {
          items: [],
          total: 0,
          projects: [],
          counts_by_kind: {},
          indexed_at: null,
        };
      }
      if (path.startsWith("/api/artifacts?")) {
        return {
          items: [
            {
              slug: "older-doc",
              title: "旧产物",
              kind: "markdown",
              source: "published",
              icon: "doc",
              summary: null,
              project: null,
              session_id: "sess-other",
              session_title: "其他对话",
              profile: "default",
              entry_file: "old.md",
              file_path: null,
              url: null,
              language: null,
              current_version: 1,
              version_count: 1,
              size_bytes: 16,
              file_count: 1,
              created_at: "2026-12-27T10:00:00Z",
              updated_at: "2026-12-27T10:00:00Z",
            },
          ],
          total: 1,
          projects: [],
          counts_by_kind: { markdown: 1 },
          indexed_at: null,
        };
      }
      if (path === "/api/artifacts/older-doc") {
        return {
          slug: "older-doc",
          title: "旧产物",
          kind: "markdown",
          source: "published",
          icon: "doc",
          summary: null,
          project: null,
          session_id: "sess-other",
          session_title: "其他对话",
          profile: "default",
          entry_file: "old.md",
          file_path: null,
          url: null,
          language: null,
          current_version: 1,
          version_count: 1,
          size_bytes: 16,
          file_count: 1,
          created_at: "2026-12-27T10:00:00Z",
          updated_at: "2026-12-27T10:00:00Z",
          versions: [
            { version: 1, label: null, entry_file: "old.md", file_count: 1, size_bytes: 16, sha256: "old", created_at: "2026-12-27T10:00:00Z" },
          ],
          current_files: [
            { path: "old.md", mime_type: "text/markdown", size_bytes: 16, sha256: "old" },
          ],
        };
      }
      if (path === "/api/artifacts/new-while-in-all") {
        return {
          slug: "new-while-in-all",
          title: "跨视图新产物",
          kind: "markdown",
          source: "published",
          icon: "doc",
          summary: null,
          project: null,
          session_id: "sess-all-test",
          session_title: "当前对话",
          profile: "default",
          entry_file: "new.md",
          file_path: null,
          url: null,
          language: null,
          current_version: 1,
          version_count: 1,
          size_bytes: 32,
          file_count: 1,
          created_at: "2026-12-28T03:10:00Z",
          updated_at: "2026-12-28T03:10:00Z",
          versions: [
            { version: 1, label: null, entry_file: "new.md", file_count: 1, size_bytes: 32, sha256: "new", created_at: "2026-12-28T03:10:00Z" },
          ],
          current_files: [
            { path: "new.md", mime_type: "text/markdown", size_bytes: 32, sha256: "new" },
          ],
        };
      }
      if (path.includes("/api/artifacts/older-doc/versions/1/content")) {
        return {
          slug: "older-doc",
          version: 1,
          path: "old.md",
          mime_type: "text/markdown",
          size_bytes: 16,
          encoding: "utf-8",
          content: "# 旧产物内容",
          sha256: "old",
        };
      }
      if (path.includes("/api/artifacts/new-while-in-all/versions/1/content")) {
        return {
          slug: "new-while-in-all",
          version: 1,
          path: "new.md",
          mime_type: "text/markdown",
          size_bytes: 32,
          encoding: "utf-8",
          content: "# 跨视图点击立即聚焦的新产物",
          sha256: "new",
        };
      }
      return {};
    });

    const store = createStore();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <ConfirmProvider>
              <PreviewRail
                sessionId="sess-all-test"
                workspaceRoot=""
                active="artifacts"
                onSelect={vi.fn()}
                onClose={vi.fn()}
              />
            </ConfirmProvider>
          </MemoryRouter>
        </QueryClientProvider>
      </JotaiProvider>,
    );

    await screen.findByTestId("rail-artifacts-empty-session");
    fireEvent.click(screen.getByRole("tab", { name: "全部产物" }));
    await waitFor(() => {
      expect(screen.getByText(/旧产物内容/)).toBeTruthy();
    });

    store.set(activeArtifactSelectionAtom, {
      slug: "new-while-in-all",
      version: 1,
      view: "preview",
      selectedFile: "new.md",
    });

    await waitFor(() => {
      expect(screen.getByText(/跨视图点击立即聚焦的新产物/)).toBeTruthy();
    });
    const select = screen.getByLabelText("切换全部产物") as HTMLSelectElement;
    expect(select.value).toBe("new-while-in-all");
  });

  it("queries and previews a cross-profile session using its owner profile and never uses mismatched desktop sandbox", async () => {
    setExplicitProfileRouting(true);
    getDefaultStore().set(activeProfileAtom, "default");
    rememberSessionProfile("sess-work-rail", "work");

    window.__HERMES_RUNTIME__ = {
      platform: "tauri",
      connectionMode: "local",
      backendReady: true,
    };
    const sandboxInfoMock = vi.fn().mockResolvedValue({
      baseUrl: "http://127.0.0.1:45678",
      nonce: "0123456789abcdef0123456789abcdef",
      pureOffline: false,
    });
    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(),
      artifactSandboxInfo: sandboxInfoMock,
    };

    const requestedPaths: string[] = [];
    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      requestedPaths.push(path);
      if (path.startsWith("/api/status")) {
        return {
          version: "1.0.7",
          release_date: "2026-12-28",
          gateway_running: true,
          gateway_state: "running",
          gateway_exit_reason: null,
          gateway_updated_at: null,
          active_sessions: 1,
          capabilities: { artifacts: true, report_export: false },
        };
      }
      if (path.startsWith("/api/artifacts?")) {
        return {
          items: [
            {
              slug: "work-page",
              title: "工作档交互页面",
              kind: "page",
              source: "published",
              icon: "page",
              summary: null,
              project: null,
              session_id: "sess-work-rail",
              session_title: "工作会话",
              profile: "work",
              entry_file: "index.html",
              file_path: null,
              url: null,
              language: null,
              current_version: 1,
              version_count: 1,
              size_bytes: 64,
              file_count: 1,
              created_at: "2026-12-28T10:00:00Z",
              updated_at: "2026-12-28T10:00:00Z",
            },
          ],
          total: 1,
          projects: [],
          counts_by_kind: { page: 1 },
          indexed_at: null,
        };
      }
      if (path.startsWith("/api/artifacts/work-page/versions/1/content")) {
        return {
          slug: "work-page",
          version: 1,
          path: "index.html",
          mime_type: "text/html",
          size_bytes: 40,
          encoding: "utf-8",
          content: "<!DOCTYPE html><html><body><h1>WORK ONLY</h1></body></html>",
          sha256: "work-sha",
        };
      }
      if (path.startsWith("/api/artifacts/work-page")) {
        return {
          slug: "work-page",
          title: "工作档交互页面",
          kind: "page",
          source: "published",
          icon: "page",
          summary: null,
          project: null,
          session_id: "sess-work-rail",
          session_title: "工作会话",
          profile: "work",
          entry_file: "index.html",
          file_path: null,
          url: null,
          language: null,
          current_version: 1,
          version_count: 1,
          size_bytes: 64,
          file_count: 1,
          created_at: "2026-12-28T10:00:00Z",
          updated_at: "2026-12-28T10:00:00Z",
          versions: [
            { version: 1, label: null, entry_file: "index.html", file_count: 1, size_bytes: 64, sha256: "work-sha", created_at: "2026-12-28T10:00:00Z" },
          ],
          current_files: [
            { path: "index.html", mime_type: "text/html", size_bytes: 64, sha256: "work-sha" },
          ],
        };
      }
      return {};
    });

    const store = createStore();
    store.set(activeProfileAtom, "default");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={["/tasks/sess-work-rail?profile=work"]}>
            <ConfirmProvider>
              <PreviewRail
                sessionId="sess-work-rail"
                workspaceRoot=""
                active="artifacts"
                onSelect={vi.fn()}
                onClose={vi.fn()}
              />
            </ConfirmProvider>
          </MemoryRouter>
        </QueryClientProvider>
      </JotaiProvider>,
    );

    const iframe = (await screen.findByTestId("artifact-page-iframe")) as HTMLIFrameElement;
    // Must fetch list, detail, and content with profile=work (never default).
    expect(requestedPaths.some((p) => p.includes("/api/artifacts?") && p.includes("profile=work"))).toBe(true);
    expect(requestedPaths.some((p) => p === "/api/artifacts/work-page?profile=work")).toBe(true);
    expect(requestedPaths.some((p) => p.includes("/versions/1/content") && p.includes("profile=work"))).toBe(true);
    expect(requestedPaths.some((p) => p.includes("/api/artifacts") && p.includes("profile=default"))).toBe(false);
    // Must NOT point iframe src at active-profile's desktop loopback sandbox!
    expect(sandboxInfoMock).not.toHaveBeenCalled();
    expect(iframe.getAttribute("src")).toBeNull();
    expect(iframe.getAttribute("srcdoc")).toContain("WORK ONLY");
  });

  it("carries ?profile=work&slug= into 「在产物库中查看」, defers shared-ID transition until route aligns, and never leaks stale B v2 on session switch", async () => {
    setExplicitProfileRouting(true);
    getDefaultStore().set(activeProfileAtom, "default");
    rememberSessionProfile("sess-work-link", "work");
    // Shared session ID cached in BOTH default and work, with "work" most recently used.
    rememberSessionProfile("sess-shared-b", "default");
    rememberSessionProfile("sess-shared-b", "work");

    const requestedPaths: string[] = [];
    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      requestedPaths.push(path);
      if (path.startsWith("/api/status")) {
        return {
          version: "1.0.7",
          release_date: "2026-12-28",
          gateway_running: true,
          gateway_state: "running",
          gateway_exit_reason: null,
          gateway_updated_at: null,
          active_sessions: 1,
          capabilities: { artifacts: true, report_export: false },
        };
      }
      if (path.startsWith("/api/artifacts?")) {
        const isSharedB = path.includes("session_id=sess-shared-b");
        const slug = isSharedB ? "doc-b" : "same";
        return {
          items: [
            {
              slug,
              title: isSharedB ? "会话 B 文档" : "工作档产物",
              kind: "markdown",
              source: "published",
              icon: "doc",
              summary: null,
              project: null,
              session_id: isSharedB ? "sess-shared-b" : "sess-work-link",
              session_title: isSharedB ? "共享会话 B" : "工作会话",
              profile: isSharedB ? "default" : "work",
              entry_file: "doc.md",
              file_path: null,
              url: null,
              language: null,
              current_version: isSharedB ? 3 : 1,
              version_count: isSharedB ? 3 : 1,
              size_bytes: 32,
              file_count: 1,
              created_at: "2026-12-28T10:00:00Z",
              updated_at: "2026-12-28T10:00:00Z",
            },
          ],
          total: 1,
          projects: [],
          counts_by_kind: { markdown: 1 },
          indexed_at: null,
        };
      }
      if (path.startsWith("/api/artifacts/doc-b/versions/3/content")) {
        return { slug: "doc-b", version: 3, path: "doc.md", mime_type: "text/markdown", size_bytes: 16, encoding: "utf-8", content: "# B v3", sha256: "b3" };
      }
      if (path.startsWith("/api/artifacts/doc-b/versions/2/content")) {
        return { slug: "doc-b", version: 2, path: "doc.md", mime_type: "text/markdown", size_bytes: 16, encoding: "utf-8", content: "# B v2 STALE", sha256: "b2" };
      }
      if (path.startsWith("/api/artifacts/doc-b")) {
        return {
          slug: "doc-b",
          title: "会话 B 文档",
          kind: "markdown",
          source: "published",
          icon: "doc",
          summary: null,
          project: null,
          session_id: "sess-shared-b",
          session_title: "共享会话 B",
          profile: "default",
          entry_file: "doc.md",
          file_path: null,
          url: null,
          language: null,
          current_version: 3,
          version_count: 3,
          size_bytes: 32,
          file_count: 1,
          created_at: "2026-12-28T10:00:00Z",
          updated_at: "2026-12-28T10:00:00Z",
          versions: [
            { version: 1, label: "v1", entry_file: "doc.md", file_count: 1, size_bytes: 16, sha256: "b1", created_at: "2026-12-28T10:00:00Z" },
            { version: 2, label: "v2", entry_file: "doc.md", file_count: 1, size_bytes: 16, sha256: "b2", created_at: "2026-12-28T10:00:00Z" },
            { version: 3, label: "v3", entry_file: "doc.md", file_count: 1, size_bytes: 16, sha256: "b3", created_at: "2026-12-28T10:00:00Z" },
          ],
          current_files: [{ path: "doc.md", mime_type: "text/markdown", size_bytes: 16, sha256: "b3" }],
        };
      }
      if (path.startsWith("/api/artifacts/same/versions/1/content")) {
        return { slug: "same", version: 1, path: "doc.md", mime_type: "text/markdown", size_bytes: 16, encoding: "utf-8", content: "# Work doc", sha256: "w" };
      }
      if (path.startsWith("/api/artifacts/same")) {
        return {
          slug: "same",
          title: "工作档产物",
          kind: "markdown",
          source: "published",
          icon: "doc",
          summary: null,
          project: null,
          session_id: "sess-work-link",
          session_title: "工作会话",
          profile: "work",
          entry_file: "doc.md",
          file_path: null,
          url: null,
          language: null,
          current_version: 1,
          version_count: 1,
          size_bytes: 32,
          file_count: 1,
          created_at: "2026-12-28T10:00:00Z",
          updated_at: "2026-12-28T10:00:00Z",
          versions: [{ version: 1, label: null, entry_file: "doc.md", file_count: 1, size_bytes: 16, sha256: "w", created_at: "2026-12-28T10:00:00Z" }],
          current_files: [{ path: "doc.md", mime_type: "text/markdown", size_bytes: 16, sha256: "w" }],
        };
      }
      return {};
    });

    const store = createStore();
    store.set(activeProfileAtom, "default");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    function RailHarness({ sessionId }: { sessionId: string }) {
      const loc = useLocation();
      const navigate = useNavigate();
      return (
        <>
          <div data-testid="rail-loc">{`${loc.pathname}${loc.search}`}</div>
          <button
            type="button"
            data-testid="nav-default-b"
            onClick={() => navigate("/tasks/sess-shared-b?profile=default")}
          >
            nav-default-b
          </button>
          <button
            type="button"
            data-testid="nav-work-link"
            onClick={() => navigate("/tasks/sess-work-link?profile=work")}
          >
            nav-work-link
          </button>
          <ConfirmProvider>
            <PreviewRail
              sessionId={sessionId}
              workspaceRoot=""
              active="artifacts"
              onSelect={vi.fn()}
              onClose={vi.fn()}
            />
          </ConfirmProvider>
        </>
      );
    }

    const { rerender } = render(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={["/tasks/sess-work-link?profile=work"]}>
            <RailHarness sessionId="sess-work-link" />
          </MemoryRouter>
        </QueryClientProvider>
      </JotaiProvider>,
    );

    await waitFor(() => {
      expect(requestedPaths.some((p) => p === "/api/artifacts/same?profile=work")).toBe(true);
    });

    // Seed a legacy/unscoped stale selection `{ slug: "doc-b", version: 2 }` (simulating P1-4)
    // while still on sess-work-link, then switch to shared session B before router updates!
    store.set(activeArtifactSelectionAtom, {
      slug: "doc-b",
      version: 2,
      view: "preview",
    });

    // 1) Switch to shared session B while URL STILL points to /tasks/sess-work-link?profile=work:
    // must defer list/detail completely (ZERO requests to profile=work or doc-b v2!).
    requestedPaths.length = 0;
    rerender(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={["/tasks/sess-work-link?profile=work"]}>
            <RailHarness sessionId="sess-shared-b" />
          </MemoryRouter>
        </QueryClientProvider>
      </JotaiProvider>,
    );
    await new Promise((r) => window.setTimeout(r, 25));
    expect(requestedPaths.some((p) => p.includes("sess-shared-b") && p.includes("profile=work"))).toBe(false);
    expect(requestedPaths.some((p) => p.includes("/doc-b/versions/2/"))).toBe(false);

    // 2) Router commits /tasks/sess-shared-b?profile=default -> queries ONLY default and doc-b v3 (never v2!).
    fireEvent.click(screen.getByTestId("nav-default-b"));
    await waitFor(() => {
      expect(requestedPaths.some((p) => p.includes("session_id=sess-shared-b") && p.includes("profile=default"))).toBe(true);
      expect(requestedPaths.some((p) => p.includes("/api/artifacts/doc-b/versions/3/content") && p.includes("profile=default"))).toBe(true);
    });
    expect(requestedPaths.some((p) => p.includes("session_id=sess-shared-b") && p.includes("profile=work"))).toBe(false);
    expect(requestedPaths.some((p) => p.includes("/api/artifacts/doc-b/versions/2/content"))).toBe(false);

    // 3) Returning to sess-work-link and clicking "在产物库中查看" preserves ?profile=work&slug=same.
    fireEvent.click(screen.getByTestId("nav-work-link"));
    rerender(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={["/tasks/sess-work-link?profile=work"]}>
            <RailHarness sessionId="sess-work-link" />
          </MemoryRouter>
        </QueryClientProvider>
      </JotaiProvider>,
    );
    const openBtn = await screen.findByRole("button", { name: /在产物库中查看/ });
    fireEvent.click(openBtn);
    expect(screen.getByTestId("rail-loc").textContent).toBe("/artifacts?profile=work&slug=same");
  });

  it("toggles persistent auto-open preference in canvas toolbar and renders inline Mermaid canvas", async () => {
    window.__HERMES_RUNTIME__ = {
      platform: "web",
      connectionMode: "local",
      backendReady: true,
    };
    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      if (path.startsWith("/api/status")) {
        return {
          version: "1.0.8",
          release_date: "2026-12-30",
          gateway_running: true,
          gateway_state: "running",
          gateway_exit_reason: null,
          gateway_updated_at: null,
          active_sessions: 1,
          capabilities: { artifacts: true, report_export: false },
        };
      }
      if (path.startsWith("/api/artifacts?")) {
        return { items: [], total: 0, projects: [], counts_by_kind: {}, indexed_at: null };
      }
      return {};
    });

    const store = createStore();
    store.set(activeArtifactSelectionAtom, {
      slug: null,
      sessionId: "sess-mmd",
      profile: "default",
      view: "preview",
      inlineDraft: {
        id: "mmd-hash-1",
        title: "流程图 · Mermaid",
        kind: "markdown",
        language: "mermaid",
        entryFile: "diagram.mmd",
        content: "flowchart TD\n  A[开始] --> B[结束]",
        sessionId: "sess-mmd",
        profile: "default",
      },
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <ConfirmProvider>
              <PreviewRail
                sessionId="sess-mmd"
                workspaceRoot=""
                active="artifacts"
                onSelect={vi.fn()}
                onClose={vi.fn()}
              />
            </ConfirmProvider>
          </MemoryRouter>
        </QueryClientProvider>
      </JotaiProvider>,
    );

    const toggle = await screen.findByTestId("artifacts-auto-open-toggle");
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(window.localStorage.getItem(ARTIFACT_AUTO_OPEN_STORAGE_KEY)).toBe("false");

    expect(screen.getByTestId("artifact-mermaid-canvas")).toBeTruthy();
  });
});
