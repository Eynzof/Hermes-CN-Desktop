// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider as JotaiProvider } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { activeArtifactSelectionAtom } from "@/hooks/use-artifacts";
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
  delete window.__HERMES_RUNTIME__;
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
});
