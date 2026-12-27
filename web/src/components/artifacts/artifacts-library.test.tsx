// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/lib/use-confirm";

vi.mock("@/lib/transport", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/transport")>();
  return {
    ...actual,
    fetchJSON: vi.fn(),
    postJSON: vi.fn(),
    deleteJSON: vi.fn(),
  };
});

import { fetchJSON, postJSON } from "@/lib/transport";
import { ArtifactsLibrary } from "./artifacts-library";

function renderLibrary(initialUrl = "/artifacts") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[initialUrl]}>
        <ConfirmProvider>
          <ArtifactsLibrary />
        </ConfirmProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ArtifactsLibrary (/artifacts)", () => {
  it("gracefully shows kernel upgrade guidance when old kernel returns 404 without crashing", async () => {
    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      if (path.startsWith("/api/status")) {
        return {
          version: "1.0.3-cn.13",
          release_date: "2026-11-01",
          gateway_running: true,
          gateway_state: "running",
          gateway_exit_reason: null,
          gateway_updated_at: null,
          active_sessions: 0,
        };
      }
      if (path.startsWith("/api/artifacts")) {
        throw new Error("HTTP 404: Not Found");
      }
      return {};
    });

    renderLibrary();

    const notice = await screen.findByTestId("artifacts-kernel-upgrade-notice");
    expect(notice.textContent).toContain("当前内核暂不支持产物库");
    expect(notice.textContent).toContain("升级至最新 Hermes CN 内核");
  });

  it("supports category/source/project filters, FTS5 search, reindex, and image Lightbox navigation", async () => {
    const requestedPaths: string[] = [];
    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      requestedPaths.push(path);
      if (path.startsWith("/api/status")) {
        return {
          version: "1.0.3",
          release_date: "2026-12-26",
          gateway_running: true,
          gateway_state: "running",
          gateway_exit_reason: null,
          gateway_updated_at: null,
          active_sessions: 2,
          capabilities: { artifacts: true, report_export: true },
        };
      }
      if (path.startsWith("/api/artifacts?")) {
        if (path.includes("kind=image")) {
          return {
            items: [
              {
                slug: "img-1",
                title: "架构图 1",
                kind: "image",
                source: "published",
                icon: "image",
                summary: null,
                project: "alpha",
                session_id: "s1",
                session_title: "设计讨论",
                profile: "default",
                entry_file: "arch1.png",
                file_path: null,
                url: null,
                language: null,
                current_version: 1,
                version_count: 1,
                size_bytes: 1024,
                file_count: 1,
                created_at: "2026-12-26T10:00:00Z",
                updated_at: "2026-12-26T10:00:00Z",
              },
              {
                slug: "img-2",
                title: "架构图 2",
                kind: "image",
                source: "auto",
                icon: "image",
                summary: null,
                project: "alpha",
                session_id: "s1",
                session_title: "设计讨论",
                profile: "default",
                entry_file: "arch2.png",
                file_path: null,
                url: null,
                language: null,
                current_version: 1,
                version_count: 1,
                size_bytes: 2048,
                file_count: 1,
                created_at: "2026-12-26T11:00:00Z",
                updated_at: "2026-12-26T11:00:00Z",
              },
            ],
            total: 2,
            projects: ["alpha", "beta"],
            counts_by_kind: { slides: 1, image: 2 },
            indexed_at: "2026-12-26T12:00:00Z",
          };
        }
        return {
          items: [
            {
              slug: "deck-1",
              title: "年度规划幻灯片",
              kind: "slides",
              source: "published",
              icon: "slides",
              summary: "年度架构与路线图",
              project: "alpha",
              session_id: "s1",
              session_title: "规划会话",
              profile: "default",
              entry_file: "slides.md",
              file_path: null,
              url: null,
              language: null,
              current_version: 2,
              version_count: 2,
              size_bytes: 4096,
              file_count: 1,
              created_at: "2026-12-26T10:00:00Z",
              updated_at: "2026-12-26T12:00:00Z",
            },
          ],
          total: 3,
          projects: ["alpha", "beta"],
          counts_by_kind: { slides: 1, image: 2 },
          indexed_at: "2026-12-26T12:00:00Z",
        };
      }
      return {};
    });

    vi.mocked(postJSON).mockResolvedValue({
      scanned_sessions: 12,
      indexed_artifacts: 3,
      duration_ms: 42,
    });

    renderLibrary();

    const deckCard = await screen.findByTestId("artifact-gallery-card-deck-1");
    expect(deckCard.textContent).toContain("年度规划幻灯片");

    // Filter by source
    fireEvent.click(screen.getByRole("button", { name: "已发布" }));
    await waitFor(() => {
      expect(requestedPaths.some((p) => p.includes("source=published"))).toBe(true);
    });

    // Filter by project (wait until dropdown options are populated)
    await waitFor(() => {
      expect(screen.getByRole("option", { name: "beta" })).toBeTruthy();
    });
    fireEvent.change(screen.getByLabelText("按项目筛选"), { target: { value: "beta" } });
    await waitFor(() => {
      expect(requestedPaths.some((p) => p.includes("project=beta"))).toBe(true);
    });

    // Search filter
    fireEvent.change(screen.getByPlaceholderText(/搜索产物标题/), { target: { value: "路线图" } });
    await waitFor(() => {
      expect(requestedPaths.some((p) => p.includes("q=%E8%B7%AF%E7%BA%BF%E5%9B%BE"))).toBe(true);
    });

    // Reindex button
    fireEvent.click(screen.getByRole("button", { name: /重建索引/ }));
    expect(await screen.findByText(/索引重建完成：扫描 12 个会话/)).toBeTruthy();

    // Switch to Image grid & open Lightbox with next/prev navigation
    fireEvent.click(screen.getByRole("tab", { name: /图片/ }));
    const thumb1 = await screen.findByRole("button", { name: /全屏查看图片：架构图 1/ });
    fireEvent.click(thumb1);

    const lightbox = await screen.findByTestId("artifact-image-lightbox");
    expect(lightbox.textContent).toContain("架构图 1 (1 / 2)");

    fireEvent.click(screen.getByRole("button", { name: "下一张图片" }));
    expect(lightbox.textContent).toContain("架构图 2 (2 / 2)");

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("artifact-image-lightbox")).toBeNull();
  });

  it("always resets drawer to 预览 tab when switching between gallery cards and toggles split layout", async () => {
    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      if (path.startsWith("/api/status")) {
        return {
          version: "1.0.7",
          release_date: "2026-12-27",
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
              slug: "doc-a",
              title: "方案文档 A",
              kind: "markdown",
              source: "published",
              icon: "doc",
              summary: "第一份架构方案",
              project: "hermes-v107",
              session_id: "s1",
              session_title: "方案讨论",
              profile: "default",
              entry_file: "a.md",
              file_path: null,
              url: null,
              language: null,
              current_version: 2,
              version_count: 2,
              size_bytes: 512,
              file_count: 1,
              created_at: "2026-12-27T02:00:00Z",
              updated_at: "2026-12-27T03:00:00Z",
            },
            {
              slug: "deck-b",
              title: "演示幻灯片 B",
              kind: "slides",
              source: "auto",
              icon: "slides",
              summary: null,
              project: "hermes-v107",
              session_id: "s1",
              session_title: "方案讨论",
              profile: "default",
              entry_file: "slides.md",
              file_path: null,
              url: null,
              language: null,
              current_version: 1,
              version_count: 1,
              size_bytes: 1024,
              file_count: 1,
              created_at: "2026-12-27T02:30:00Z",
              updated_at: "2026-12-27T03:30:00Z",
            },
          ],
          total: 2,
          projects: ["hermes-v107"],
          counts_by_kind: { markdown: 1, slides: 1 },
          indexed_at: "2026-12-27T04:00:00Z",
        };
      }
      if (path === "/api/artifacts/doc-a") {
        return {
          slug: "doc-a",
          title: "方案文档 A",
          kind: "markdown",
          source: "published",
          icon: "doc",
          summary: "第一份架构方案",
          project: "hermes-v107",
          session_id: "s1",
          session_title: "方案讨论",
          profile: "default",
          entry_file: "a.md",
          file_path: null,
          url: null,
          language: null,
          current_version: 2,
          version_count: 2,
          size_bytes: 512,
          file_count: 1,
          created_at: "2026-12-27T02:00:00Z",
          updated_at: "2026-12-27T03:00:00Z",
          versions: [
            { version: 2, label: null, entry_file: "a.md", file_count: 1, size_bytes: 512, sha256: "a2", created_at: "2026-12-27T03:00:00Z" },
          ],
          current_files: [
            { path: "a.md", mime_type: "text/markdown", size_bytes: 512, sha256: "a2" },
          ],
        };
      }
      if (path === "/api/artifacts/deck-b") {
        return {
          slug: "deck-b",
          title: "演示幻灯片 B",
          kind: "slides",
          source: "auto",
          icon: "slides",
          summary: null,
          project: "hermes-v107",
          session_id: "s1",
          session_title: "方案讨论",
          profile: "default",
          entry_file: "slides.md",
          file_path: null,
          url: null,
          language: null,
          current_version: 1,
          version_count: 1,
          size_bytes: 1024,
          file_count: 1,
          created_at: "2026-12-27T02:30:00Z",
          updated_at: "2026-12-27T03:30:00Z",
          versions: [
            { version: 1, label: null, entry_file: "slides.md", file_count: 1, size_bytes: 1024, sha256: "b1", created_at: "2026-12-27T03:30:00Z" },
          ],
          current_files: [
            { path: "slides.md", mime_type: "text/markdown", size_bytes: 1024, sha256: "b1" },
          ],
        };
      }
      if (path.includes("/doc-a/versions/2/content")) {
        return {
          slug: "doc-a",
          version: 2,
          path: "a.md",
          mime_type: "text/markdown",
          size_bytes: 512,
          encoding: "utf-8",
          content: "# 方案 A 正文\n\n详细说明。",
          sha256: "a2",
        };
      }
      if (path.includes("/deck-b/versions/1/content")) {
        return {
          slug: "deck-b",
          version: 1,
          path: "slides.md",
          mime_type: "text/markdown",
          size_bytes: 1024,
          encoding: "utf-8",
          content: "# 演示 B 封面\n\n---\n\n## 第二页",
          sha256: "b1",
        };
      }
      return {};
    });

    renderLibrary();

    const grid = await screen.findByTestId("artifacts-card-grid");
    expect(grid.getAttribute("data-split")).toBeNull();

    const cardA = screen.getByTestId("artifact-gallery-card-doc-a");
    const cardB = screen.getByTestId("artifact-gallery-card-deck-b");
    expect(cardB.textContent).toContain("自动");
    expect(cardB.textContent).toContain("slides.md");

    // Click card A -> drawer opens on 预览 tab and grid enters split mode.
    fireEvent.click(cardA);
    expect(grid.getAttribute("data-split")).toBe("true");

    const previewTabA = await screen.findByRole("tab", { name: /预览/ });
    const sourceTabA = screen.getByRole("tab", { name: /源码/ });
    expect(previewTabA.getAttribute("aria-selected")).toBe("true");

    // Switch to 源码 tab on card A.
    fireEvent.click(sourceTabA);
    expect(sourceTabA.getAttribute("aria-selected")).toBe("true");

    // Click card B -> drawer MUST reset back to 预览 tab!
    fireEvent.click(cardB);
    await waitFor(() => {
      expect(screen.getByTestId("artifacts-preview-drawer").textContent).toContain("演示幻灯片 B");
      expect(screen.getByRole("tab", { name: /预览/ }).getAttribute("aria-selected")).toBe("true");
      expect(screen.getByRole("tab", { name: /源码/ }).getAttribute("aria-selected")).toBe("false");
    });

    // Closing drawer restores full-width gallery grid.
    fireEvent.click(screen.getByRole("button", { name: "关闭预览抽屉" }));
    expect(grid.getAttribute("data-split")).toBeNull();
  });
});
