// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { getDefaultStore } from "jotai";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { activeArtifactSelectionAtom, artifactKeys } from "@/hooks/use-artifacts";
import {
  __resetSessionProfilesForTests,
  advanceProfileSwitchGeneration,
  setExplicitProfileRouting,
} from "@/lib/session-profile";
import { activeProfileAtom } from "@/stores/ui";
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

import { deleteJSON, fetchJSON, postJSON } from "@/lib/transport";
import { UnifiedPreviewModal, resetPreviewSlotsForTests } from "@/features/preview";
import { ArtifactsLibrary } from "./artifacts-library";

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="router-search-probe" hidden>{loc.search}</div>;
}

function renderLibrary(initialUrl = "/artifacts") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[initialUrl]}>
        <LocationProbe />
        <ConfirmProvider>
          <ArtifactsLibrary />
          <UnifiedPreviewModal />
        </ConfirmProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  resetPreviewSlotsForTests();
  getDefaultStore().set(activeProfileAtom, "default");
  getDefaultStore().set(activeArtifactSelectionAtom, null);
  __resetSessionProfilesForTests();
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

    // Switch to Image grid & open unified preview modal with next/prev navigation
    fireEvent.click(screen.getByRole("tab", { name: /图片/ }));
    const thumb1 = await screen.findByRole("button", { name: /全屏查看图片：架构图 1/ });
    fireEvent.click(thumb1);

    const modal = await screen.findByTestId("unified-preview-modal");
    expect(modal.textContent).toContain("架构图 1");
    expect(modal.textContent).toContain("1 / 2");

    fireEvent.click(screen.getByRole("button", { name: "下一张图片" }));
    expect(modal.textContent).toContain("架构图 2");
    expect(modal.textContent).toContain("2 / 2");

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("unified-preview-modal")).toBeNull();
  });

  it("P1-6: syncs renewed sandbox grant URLs into an open UnifiedPreviewModal without closing it", async () => {
    let grantNonce = "11111111111111111111111111111111";
    const grantArtifactPreview = vi.fn(async (input: { profile: string; slug: string; version: number }) => ({
      baseUrl: "http://127.0.0.1:41234",
      pureOffline: false,
      nonce: grantNonce,
      profile: input.profile,
      slug: input.slug,
      version: input.version,
    }));
    window.__HERMES_RUNTIME__ = { platform: "tauri", backendReady: true };
    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(),
      grantArtifactPreview,
    };

    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      if (path.startsWith("/api/status")) {
        return {
          version: "1.0.8",
          release_date: "2026-12-31",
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
              slug: "grant-img-1",
              title: "续期图 1",
              kind: "image",
              source: "published",
              icon: "image",
              summary: "续期测试",
              project: null,
              session_id: "s1",
              session_title: "测试会话",
              profile: "default",
              entry_file: "pic.png",
              file_path: "/tmp/pic.png",
              url: null,
              language: null,
              current_version: 1,
              version_count: 1,
              size_bytes: 128,
              file_count: 1,
              created_at: "2026-12-31T00:00:00Z",
              updated_at: "2026-12-31T00:00:00Z",
            },
          ],
          total: 1,
          projects: [],
          counts_by_kind: { image: 1 },
          indexed_at: "2026-12-31T00:00:00Z",
        };
      }
      return {};
    });

    try {
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
      render(
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={["/artifacts"]}>
            <ConfirmProvider>
              <ArtifactsLibrary />
              <UnifiedPreviewModal />
            </ConfirmProvider>
          </MemoryRouter>
        </QueryClientProvider>,
      );

      fireEvent.click(await screen.findByRole("tab", { name: /图片/ }));
      const thumbBtn = await screen.findByRole("button", { name: /全屏查看图片：续期图 1/ });
      await waitFor(() => {
        expect(thumbBtn.querySelector("img")?.getAttribute("src")).toContain(grantNonce);
      });

      fireEvent.click(thumbBtn);
      const modal = await screen.findByTestId("unified-preview-modal");
      expect(modal.querySelector("img")?.getAttribute("src")).toContain(grantNonce);

      // Renew grant nonce and invalidate artifact sandbox grant queries (simulating 4-min renewal)
      grantNonce = "22222222222222222222222222222222";
      await qc.invalidateQueries({ queryKey: artifactKeys.sandbox });

      await waitFor(() => {
        expect(screen.getByTestId("unified-preview-modal").querySelector("img")?.getAttribute("src")).toContain(
          "22222222222222222222222222222222",
        );
      });
    } finally {
      delete window.__HERMES_RUNTIME__;
      delete window.hermesDesktop;
    }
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

  it("closes right detail panel on Escape, respects inner export popover & delete dialog first, ignores IME composition, and lets search input clear/blur first", async () => {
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
          capabilities: { artifacts: true, report_export: true },
        };
      }
      if (path.startsWith("/api/artifacts?")) {
        return {
          items: [
            {
              slug: "report-md",
              title: "季度研发复盘报告",
              kind: "markdown",
              source: "published",
              icon: "doc",
              summary: "包含导出报告菜单的 Markdown 产物",
              project: "hermes-v107",
              session_id: "s1",
              session_title: "复盘会话",
              profile: "default",
              entry_file: "report.md",
              file_path: "/tmp/report.md",
              url: null,
              language: null,
              current_version: 1,
              version_count: 1,
              size_bytes: 512,
              file_count: 1,
              created_at: "2026-12-28T01:00:00Z",
              updated_at: "2026-12-28T01:00:00Z",
            },
          ],
          total: 1,
          projects: ["hermes-v107"],
          counts_by_kind: { markdown: 1 },
          indexed_at: "2026-12-28T01:00:00Z",
        };
      }
      if (path === "/api/artifacts/report-md") {
        return {
          slug: "report-md",
          title: "季度研发复盘报告",
          kind: "markdown",
          source: "published",
          icon: "doc",
          summary: "包含导出报告菜单的 Markdown 产物",
          project: "hermes-v107",
          session_id: "s1",
          session_title: "复盘会话",
          profile: "default",
          entry_file: "report.md",
          file_path: "/tmp/report.md",
          url: null,
          language: null,
          current_version: 1,
          version_count: 1,
          size_bytes: 512,
          file_count: 1,
          created_at: "2026-12-28T01:00:00Z",
          updated_at: "2026-12-28T01:00:00Z",
          versions: [
            {
              version: 1,
              label: null,
              entry_file: "report.md",
              file_count: 1,
              size_bytes: 512,
              sha256: "r1",
              created_at: "2026-12-28T01:00:00Z",
            },
          ],
          current_files: [
            { path: "report.md", mime_type: "text/markdown", size_bytes: 512, sha256: "r1" },
          ],
        };
      }
      if (path.includes("/report-md/versions/1/content")) {
        return {
          slug: "report-md",
          version: 1,
          path: "report.md",
          mime_type: "text/markdown",
          size_bytes: 512,
          encoding: "utf-8",
          content: "# 季度研发复盘\n\n核心结论。",
          sha256: "r1",
        };
      }
      if (path.startsWith("/api/fs/export-report/preflight")) {
        return {
          formats: {
            md: { available: true },
            docx: { available: false, reason: "documents_env_missing" },
            pdf: { available: false, reason: "documents_env_missing" },
          },
        };
      }
      return {};
    });

    renderLibrary();

    const card = await screen.findByTestId("artifact-gallery-card-report-md");
    fireEvent.click(card);
    expect(await screen.findByTestId("artifacts-preview-drawer")).toBeTruthy();

    // 1. IME composition Escape (isComposing=true and keyCode=229) must NOT close the drawer.
    const composingEvent = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
      isComposing: true,
    });
    document.body.dispatchEvent(composingEvent);
    expect(screen.getByTestId("artifacts-preview-drawer")).toBeTruthy();

    const ime229Event = new KeyboardEvent("keydown", {
      key: "Escape",
      keyCode: 229,
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(ime229Event);
    expect(screen.getByTestId("artifacts-preview-drawer")).toBeTruthy();

    // 2. Escape when focused in search input clears text first, blurs next, without closing drawer.
    const searchInput = screen.getByPlaceholderText(/搜索产物标题/) as HTMLInputElement;
    searchInput.focus();
    fireEvent.change(searchInput, { target: { value: "复盘" } });
    expect(searchInput.value).toBe("复盘");
    fireEvent.keyDown(searchInput, { key: "Escape" });
    expect(searchInput.value).toBe("");
    expect(screen.getByTestId("artifacts-preview-drawer")).toBeTruthy();
    fireEvent.keyDown(searchInput, { key: "Escape" });
    expect(document.activeElement).not.toBe(searchInput);
    expect(screen.getByTestId("artifacts-preview-drawer")).toBeTruthy();

    // 3. Export dropdown open -> first Escape closes popover ONLY; second Escape closes drawer.
    const exportTrigger = await screen.findByTestId("markdown-report-export-trigger");
    fireEvent.click(exportTrigger);
    expect(await screen.findByRole("button", { name: /导出 Markdown/ })).toBeTruthy();

    fireEvent.keyDown(document.body, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /导出 Markdown/ })).toBeNull();
    });
    expect(screen.getByTestId("artifacts-preview-drawer")).toBeTruthy();

    // Second Escape closes the right detail drawer.
    fireEvent.keyDown(document.body, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByTestId("artifacts-preview-drawer")).toBeNull();
    });

    // 4. Re-open drawer, open delete confirmation dialog -> first Escape closes dialog ONLY; second closes drawer.
    fireEvent.click(screen.getByTestId("artifact-gallery-card-report-md"));
    expect(await screen.findByTestId("artifacts-preview-drawer")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "删除产物" }));
    expect(await screen.findByRole("button", { name: "确认删除" })).toBeTruthy();

    fireEvent.keyDown(document.body, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "确认删除" })).toBeNull();
    });
    expect(screen.getByTestId("artifacts-preview-drawer")).toBeTruthy();

    fireEvent.keyDown(document.body, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByTestId("artifacts-preview-drawer")).toBeNull();
    });
  });

  it("deletes the captured origin profile when soft-switching profiles before confirming a same-slug delete", async () => {
    setExplicitProfileRouting(true);
    getDefaultStore().set(activeProfileAtom, "default");

    const makeItem = (profile: string, title: string) => ({
      slug: "same",
      title,
      kind: "markdown",
      source: "published",
      icon: "doc",
      summary: `${profile} summary`,
      project: null,
      session_id: null,
      session_title: null,
      profile,
      entry_file: "doc.md",
      file_path: null,
      url: null,
      language: null,
      current_version: 1,
      version_count: 1,
      size_bytes: 32,
      file_count: 1,
      created_at: "2026-12-28T00:00:00Z",
      updated_at: "2026-12-28T00:00:00Z",
    });

    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      if (path.startsWith("/api/status")) {
        return {
          version: "1.0.7",
          release_date: "2026-12-28",
          gateway_running: true,
          gateway_state: "running",
          gateway_exit_reason: null,
          gateway_updated_at: null,
          active_sessions: 0,
          capabilities: { artifacts: true, report_export: false },
        };
      }
      const isWork = path.includes("profile=work");
      const prof = isWork ? "work" : "default";
      const title = isWork ? "工作档同名产物" : "默认档同名产物";
      if (path.startsWith("/api/artifacts?")) {
        return {
          items: [makeItem(prof, title)],
          total: 1,
          projects: [],
          counts_by_kind: { markdown: 1 },
          indexed_at: null,
        };
      }
      if (path.startsWith("/api/artifacts/same/versions/1/content")) {
        return {
          slug: "same",
          version: 1,
          path: "doc.md",
          mime_type: "text/markdown",
          size_bytes: 16,
          encoding: "utf-8",
          content: `# ${title}`,
          sha256: "sha",
        };
      }
      if (path.startsWith("/api/artifacts/same")) {
        return {
          ...makeItem(prof, title),
          versions: [
            { version: 1, label: null, entry_file: "doc.md", file_count: 1, size_bytes: 16, sha256: "sha", created_at: "2026-12-28T00:00:00Z" },
          ],
          current_files: [
            { path: "doc.md", mime_type: "text/markdown", size_bytes: 16, sha256: "sha" },
          ],
        };
      }
      return {};
    });

    vi.mocked(deleteJSON).mockResolvedValue({ deleted: true, slug: "same" } as never);

    renderLibrary();

    const defaultCard = await screen.findByTestId("artifact-gallery-card-same");
    expect(defaultCard.textContent).toContain("默认档同名产物");
    fireEvent.click(defaultCard);

    const deleteBtn = await screen.findByRole("button", { name: "删除产物" });
    fireEvent.click(deleteBtn);
    const confirmBtn = await screen.findByRole("button", { name: "确认删除" });

    // Soft-switch active profile to "work" while the delete confirmation dialog is open,
    // and select work's same-slug artifact in the global selection atom.
    getDefaultStore().set(activeProfileAtom, "work");
    advanceProfileSwitchGeneration();
    getDefaultStore().set(activeArtifactSelectionAtom, {
      slug: "same",
      profile: "work",
      view: "preview",
    });

    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(deleteJSON).toHaveBeenCalledTimes(1);
    });
    expect(vi.mocked(deleteJSON).mock.calls[0]?.[0]).toBe("/api/artifacts/same?profile=default");
    // Must not clear work's same-slug selection when default's copy is deleted.
    expect(getDefaultStore().get(activeArtifactSelectionAtom)).toEqual({
      slug: "same",
      profile: "work",
      view: "preview",
    });
  });

  it("ignores cloned manifest profile='origin' and deletes/fetches under the queried 'copy' profile (P0)", async () => {
    setExplicitProfileRouting(true);
    getDefaultStore().set(activeProfileAtom, "copy");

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
          active_sessions: 0,
          capabilities: { artifacts: true, report_export: false },
        };
      }
      const clonedItem = {
        slug: "same",
        title: "克隆来的产物",
        kind: "markdown",
        source: "published",
        icon: "doc",
        summary: "cloned from origin",
        project: null,
        session_id: null,
        session_title: null,
        // Cloned manifest still retains source profile name "origin"!
        profile: "origin",
        entry_file: "doc.md",
        file_path: null,
        url: null,
        language: null,
        current_version: 1,
        version_count: 1,
        size_bytes: 32,
        file_count: 1,
        created_at: "2026-12-28T00:00:00Z",
        updated_at: "2026-12-28T00:00:00Z",
      };
      if (path.startsWith("/api/artifacts?")) {
        return { items: [clonedItem], total: 1, projects: [], counts_by_kind: { markdown: 1 }, indexed_at: null };
      }
      if (path.startsWith("/api/artifacts/same/versions/1/content")) {
        return {
          slug: "same",
          version: 1,
          path: "doc.md",
          mime_type: "text/markdown",
          size_bytes: 16,
          encoding: "utf-8",
          content: "# Copy content",
          sha256: "sha",
        };
      }
      if (path.startsWith("/api/artifacts/same")) {
        return {
          ...clonedItem,
          versions: [
            { version: 1, label: null, entry_file: "doc.md", file_count: 1, size_bytes: 16, sha256: "sha", created_at: "2026-12-28T00:00:00Z" },
          ],
          current_files: [
            { path: "doc.md", mime_type: "text/markdown", size_bytes: 16, sha256: "sha" },
          ],
        };
      }
      return {};
    });

    vi.mocked(deleteJSON).mockResolvedValue({ deleted: true, slug: "same" } as never);

    renderLibrary();
    fireEvent.click(await screen.findByTestId("artifact-gallery-card-same"));
    fireEvent.click(await screen.findByRole("button", { name: "删除产物" }));
    fireEvent.click(await screen.findByRole("button", { name: "确认删除" }));

    await waitFor(() => {
      expect(deleteJSON).toHaveBeenCalledTimes(1);
    });
    expect(vi.mocked(deleteJSON).mock.calls[0]?.[0]).toBe("/api/artifacts/same?profile=copy");
    expect(requestedPaths.some((p) => p.includes("profile=origin"))).toBe(false);
  });

  it("honors ?profile=work&slug=same deep link from PreviewRail and resets version on A v2 -> cached B(v3) -> A", async () => {
    setExplicitProfileRouting(true);
    getDefaultStore().set(activeProfileAtom, "default");

    const requestedPaths: string[] = [];
    const makeDoc = (slug: string, title: string) => ({
      slug,
      title,
      kind: "markdown",
      source: "published",
      icon: "doc",
      summary: null,
      project: null,
      session_id: null,
      session_title: null,
      profile: "work",
      entry_file: "doc.md",
      file_path: null,
      url: null,
      language: null,
      current_version: 3,
      version_count: 3,
      size_bytes: 32,
      file_count: 1,
      created_at: "2026-12-28T00:00:00Z",
      updated_at: "2026-12-28T00:00:00Z",
      versions: [
        { version: 1, label: "v1", entry_file: "doc.md", file_count: 1, size_bytes: 16, sha256: "s1", created_at: "2026-12-28T00:00:00Z" },
        { version: 2, label: "v2", entry_file: "doc.md", file_count: 1, size_bytes: 16, sha256: "s2", created_at: "2026-12-28T00:00:00Z" },
        { version: 3, label: "v3", entry_file: "doc.md", file_count: 1, size_bytes: 16, sha256: "s3", created_at: "2026-12-28T00:00:00Z" },
      ],
      current_files: [{ path: "doc.md", mime_type: "text/markdown", size_bytes: 16, sha256: "s3" }],
    });

    const docA = makeDoc("doc-a", "文档 A");
    const docB = makeDoc("doc-b", "文档 B");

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
          active_sessions: 0,
          capabilities: { artifacts: true, report_export: false },
        };
      }
      if (path.startsWith("/api/artifacts?")) {
        return { items: [docA, docB], total: 2, projects: [], counts_by_kind: { markdown: 2 }, indexed_at: null };
      }
      if (path.includes("/api/artifacts/doc-a/versions/")) {
        const ver = path.includes("/versions/2/") ? 2 : 3;
        return { slug: "doc-a", version: ver, path: "doc.md", mime_type: "text/markdown", size_bytes: 16, encoding: "utf-8", content: `# A v${ver}`, sha256: `a${ver}` };
      }
      if (path.includes("/api/artifacts/doc-b/versions/")) {
        const ver = path.includes("/versions/2/") ? 2 : 3;
        return { slug: "doc-b", version: ver, path: "doc.md", mime_type: "text/markdown", size_bytes: 16, encoding: "utf-8", content: `# B v${ver}`, sha256: `b${ver}` };
      }
      if (path.startsWith("/api/artifacts/doc-a")) return docA;
      if (path.startsWith("/api/artifacts/doc-b")) return docB;
      return {};
    });

    renderLibrary("/artifacts?profile=work&slug=doc-a");

    // Deep link ?profile=work&slug=doc-a queries under profile=work
    await waitFor(() => {
      expect(requestedPaths.some((p) => p === "/api/artifacts/doc-a?profile=work")).toBe(true);
    });
    expect(screen.getByText(/档案 work/)).toBeTruthy();

    // Prime doc-b in cache first, then return to doc-a and pick v2
    fireEvent.click(await screen.findByTestId("artifact-gallery-card-doc-b"));
    await waitFor(() => {
      expect((screen.getByLabelText("切换产物版本") as HTMLSelectElement).value).toBe("3");
    });

    fireEvent.click(screen.getByTestId("artifact-gallery-card-doc-a"));
    await waitFor(() => {
      expect((screen.getByLabelText("切换产物版本") as HTMLSelectElement).value).toBe("3");
    });
    fireEvent.change(screen.getByLabelText("切换产物版本"), { target: { value: "2" } });
    await waitFor(() => {
      expect((screen.getByLabelText("切换产物版本") as HTMLSelectElement).value).toBe("2");
    });

    // Switch A v2 -> cached B(v3): MUST NEVER fetch B v2!
    requestedPaths.length = 0;
    fireEvent.click(screen.getByTestId("artifact-gallery-card-doc-b"));
    await waitFor(() => {
      expect((screen.getByLabelText("切换产物版本") as HTMLSelectElement).value).toBe("3");
    });
    expect(requestedPaths.some((p) => p.includes("/api/artifacts/doc-b/versions/2/"))).toBe(false);

    // Switch B(v3) -> back to A: MUST open at latest v3, NOT stale v2!
    fireEvent.click(screen.getByTestId("artifact-gallery-card-doc-a"));
    await waitFor(() => {
      expect((screen.getByLabelText("切换产物版本") as HTMLSelectElement).value).toBe("3");
    });
  });

  it("paginates >100 artifacts via limit+offset Load More, resets on filter change without stale page bleed, and isolates pagination cache across profiles", async () => {
    setExplicitProfileRouting(true);
    getDefaultStore().set(activeProfileAtom, "default");

    const makeBatch = (prefix: string, start: number, count: number, profile: string) =>
      Array.from({ length: count }, (_, idx) => {
        const n = start + idx + 1;
        return {
          slug: `${prefix}-item-${n}`,
          title: `${prefix} 产物 #${n}`,
          kind: "markdown" as const,
          source: "published" as const,
          icon: "doc",
          summary: `第 ${n} 条摘要`,
          project: prefix === "work" ? "work-proj" : "main-proj",
          session_id: null,
          session_title: null,
          profile,
          entry_file: `doc-${n}.md`,
          file_path: null,
          url: null,
          language: null,
          current_version: 1,
          version_count: 1,
          size_bytes: 128,
          file_count: 1,
          created_at: "2026-12-28T00:00:00Z",
          updated_at: "2026-12-28T00:00:00Z",
        };
      });

    const requestedPaths: string[] = [];
    const deferredRef: { resolve: (() => void) | null } = { resolve: null };
    let deferSecondPageOnce = false;

    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      requestedPaths.push(path);
      if (path.startsWith("/api/status")) {
        return {
          version: "1.0.8",
          release_date: "2026-12-29",
          gateway_running: true,
          gateway_state: "running",
          gateway_exit_reason: null,
          gateway_updated_at: null,
          active_sessions: 0,
          capabilities: { artifacts: true, report_export: false },
        };
      }
      if (path.startsWith("/api/artifacts?")) {
        const url = new URL(`http://local${path}`);
        const limit = Number(url.searchParams.get("limit") ?? "50");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        const profile = url.searchParams.get("profile") ?? "default";
        const source = url.searchParams.get("source");

        if (profile === "work") {
          const sliceCount = Math.max(0, Math.min(limit, 3 - offset));
          return {
            items: makeBatch("work", offset, sliceCount, "work"),
            total: 3,
            projects: ["work-proj"],
            counts_by_kind: { markdown: 3 },
            indexed_at: null,
          };
        }

        if (source === "auto") {
          return {
            items: makeBatch("auto", 0, 2, "default"),
            total: 2,
            projects: ["main-proj"],
            counts_by_kind: { markdown: 2 },
            indexed_at: null,
          };
        }

        const total = 125;
        const sliceCount = Math.max(0, Math.min(limit, total - offset));
        const response = {
          items: makeBatch("def", offset, sliceCount, "default"),
          total,
          projects: ["main-proj"],
          counts_by_kind: { markdown: total },
          indexed_at: null,
        };
        if (deferSecondPageOnce && offset > 0) {
          deferSecondPageOnce = false;
          return new Promise((resolve) => {
            deferredRef.resolve = () => resolve(response);
          });
        }
        return response;
      }
      return {};
    });

    renderLibrary();

    // Page 1: 50 items loaded out of 125, Load More visible.
    expect(await screen.findByTestId("artifact-gallery-card-def-item-1")).toBeTruthy();
    expect(screen.getByTestId("artifact-gallery-card-def-item-50")).toBeTruthy();
    expect(screen.queryByTestId("artifact-gallery-card-def-item-51")).toBeNull();
    expect(screen.getByTestId("artifacts-pagination-footer").textContent).toContain("50");
    expect(screen.getByTestId("artifacts-pagination-footer").textContent).toContain("125");

    // Page 2: Load More -> offset=50 -> 100 items loaded.
    fireEvent.click(screen.getByTestId("artifacts-load-more-btn"));
    expect(await screen.findByTestId("artifact-gallery-card-def-item-100")).toBeTruthy();
    expect(screen.getByTestId("artifacts-pagination-footer").textContent).toContain("100");

    // Page 3: Load More -> offset=100 -> breaks 100 limit and loads item #125!
    fireEvent.click(screen.getByTestId("artifacts-load-more-btn"));
    expect(await screen.findByTestId("artifact-gallery-card-def-item-125")).toBeTruthy();
    await waitFor(() => {
      expect(screen.queryByTestId("artifacts-load-more-btn")).toBeNull();
    });
    expect(requestedPaths.some((p) => p.includes("offset=0") && p.includes("profile=default"))).toBe(true);
    expect(requestedPaths.some((p) => p.includes("offset=50") && p.includes("profile=default"))).toBe(true);
    expect(requestedPaths.some((p) => p.includes("offset=100") && p.includes("profile=default"))).toBe(true);

    // Filter switch resets offset=0 and never mixes stale results.
    fireEvent.click(screen.getByRole("button", { name: "自动收纳" }));
    expect(await screen.findByTestId("artifact-gallery-card-auto-item-1")).toBeTruthy();
    expect(screen.queryByTestId("artifact-gallery-card-def-item-125")).toBeNull();
    expect(requestedPaths.some((p) => p.includes("source=auto") && p.includes("offset=0"))).toBe(true);

    // Switch to uncached "已发布" filter (starts at page 1 of 125), start deferred page 2,
    // then switch profile to "work" BEFORE stale page 2 resolves.
    fireEvent.click(screen.getByRole("button", { name: "已发布" }));
    expect(await screen.findByTestId("artifact-gallery-card-def-item-50")).toBeTruthy();
    deferSecondPageOnce = true;
    fireEvent.click(screen.getByTestId("artifacts-load-more-btn"));
    await waitFor(() => expect(deferredRef.resolve).not.toBeNull());

    getDefaultStore().set(activeProfileAtom, "work");
    advanceProfileSwitchGeneration();

    expect(await screen.findByTestId("artifact-gallery-card-work-item-1")).toBeTruthy();
    expect(screen.getByTestId("artifact-gallery-card-work-item-3")).toBeTruthy();
    expect(screen.queryByTestId("artifact-gallery-card-def-item-1")).toBeNull();
    expect(requestedPaths.some((p) => p.includes("offset=0") && p.includes("profile=work"))).toBe(true);

    deferredRef.resolve?.();
    await waitFor(() => {
      expect(screen.queryByTestId("artifact-gallery-card-def-item-51")).toBeNull();
      expect(screen.getByTestId("artifact-gallery-card-work-item-3")).toBeTruthy();
    });
  });

  it("surfaces Load More pagination error cleanly and retries without losing page 1", async () => {
    let shouldFailSecondPage = true;
    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      if (path.startsWith("/api/status")) {
        return {
          version: "1.0.8",
          release_date: "2026-12-29",
          gateway_running: true,
          gateway_state: "running",
          gateway_exit_reason: null,
          gateway_updated_at: null,
          active_sessions: 0,
          capabilities: { artifacts: true, report_export: false },
        };
      }
      if (path.startsWith("/api/artifacts?")) {
        const url = new URL(`http://local${path}`);
        const offset = Number(url.searchParams.get("offset") ?? "0");
        if (offset > 0 && shouldFailSecondPage) {
          throw new Error("HTTP 503: temporary index busy");
        }
        return {
          items: [
            {
              slug: offset === 0 ? "page1-a" : "page2-b",
              title: offset === 0 ? "第一页产物" : "第二页产物",
              kind: "markdown",
              source: "published",
              icon: "doc",
              summary: "摘要",
              project: null,
              session_id: null,
              session_title: null,
              profile: "default",
              entry_file: "doc.md",
              file_path: null,
              url: null,
              language: null,
              current_version: 1,
              version_count: 1,
              size_bytes: 64,
              file_count: 1,
              created_at: "2026-12-29T00:00:00Z",
              updated_at: "2026-12-29T00:00:00Z",
            },
          ],
          total: 2,
          projects: [],
          counts_by_kind: { markdown: 2 },
          indexed_at: null,
        };
      }
      return {};
    });

    renderLibrary();
    expect(await screen.findByTestId("artifact-gallery-card-page1-a")).toBeTruthy();

    fireEvent.click(screen.getByTestId("artifacts-load-more-btn"));
    expect(await screen.findByText(/加载更多失败：服务暂时不可用/)).toBeTruthy();
    expect(screen.queryByText(/temporary index busy/)).toBeNull();
    expect(screen.getByTestId("artifact-gallery-card-page1-a")).toBeTruthy();

    shouldFailSecondPage = false;
    fireEvent.click(screen.getByRole("button", { name: "重试加载更多" }));
    expect(await screen.findByTestId("artifact-gallery-card-page2-b")).toBeTruthy();
    expect(screen.getByTestId("artifact-gallery-card-page1-a")).toBeTruthy();
    await waitFor(() => expect(screen.queryByTestId("artifacts-load-more-btn")).toBeNull());
  });

  it("P1-2 & P2-5: disables Load More during post-delete refetch (preserves #101 & removes #65) and resets project filter synchronously on profile switch", async () => {
    setExplicitProfileRouting(true);
    getDefaultStore().set(activeProfileAtom, "default");

    const allSlugs = Array.from({ length: 125 }, (_, idx) => `art-${idx + 1}`);
    const makeSummary = (slug: string, project: string, profile: string) => ({
      slug,
      title: `产物 ${slug}`,
      kind: "markdown" as const,
      source: "published" as const,
      icon: "doc",
      summary: `摘要 ${slug}`,
      project,
      session_id: null,
      session_title: null,
      profile,
      entry_file: `${slug}.md`,
      file_path: null,
      url: null,
      language: null,
      current_version: 1,
      version_count: 1,
      size_bytes: 64,
      file_count: 1,
      created_at: "2026-12-29T00:00:00Z",
      updated_at: "2026-12-29T00:00:00Z",
    });

    let deleted65 = false;
    let deferPostDeletePage0 = false;
    const deferredPage0Ref: { resolve: (() => void) | null } = { resolve: null };
    const requestedPaths: string[] = [];

    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      requestedPaths.push(path);
      if (path.startsWith("/api/status")) {
        return {
          version: "1.0.8",
          release_date: "2026-12-29",
          gateway_running: true,
          gateway_state: "running",
          gateway_exit_reason: null,
          gateway_updated_at: null,
          active_sessions: 0,
          capabilities: { artifacts: true, report_export: false },
        };
      }
      if (path.startsWith("/api/artifacts?")) {
        const url = new URL(`http://local${path}`);
        const limit = Number(url.searchParams.get("limit") ?? "50");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        const profile = url.searchParams.get("profile") ?? "default";

        if (profile === "work") {
          return {
            items: [makeSummary("work-only", "proj-work", "work")],
            total: 1,
            projects: ["proj-work"],
            counts_by_kind: { markdown: 1 },
            indexed_at: null,
          };
        }

        const currentSlugs = deleted65 ? allSlugs.filter((slug) => slug !== "art-65") : allSlugs;
        const slice = currentSlugs.slice(offset, offset + limit);
        const resp = {
          items: slice.map((slug) => makeSummary(slug, "proj-a", "default")),
          total: currentSlugs.length,
          projects: ["proj-a"],
          counts_by_kind: { markdown: currentSlugs.length },
          indexed_at: null,
        };
        if (deferPostDeletePage0 && offset === 0) {
          deferPostDeletePage0 = false;
          return new Promise((resolve) => {
            deferredPage0Ref.resolve = () => resolve(resp);
          });
        }
        return resp;
      }
      if (path.startsWith("/api/artifacts/art-65/versions/1/content")) {
        return {
          slug: "art-65",
          version: 1,
          path: "art-65.md",
          mime_type: "text/markdown",
          size_bytes: 16,
          encoding: "utf-8",
          content: "# 65",
          sha256: "s65",
        };
      }
      if (path.startsWith("/api/artifacts/art-65")) {
        return {
          ...makeSummary("art-65", "proj-a", "default"),
          versions: [{ version: 1, label: null, entry_file: "art-65.md", file_count: 1, size_bytes: 16, sha256: "s65", created_at: "2026-12-29T00:00:00Z" }],
          current_files: [{ path: "art-65.md", mime_type: "text/markdown", size_bytes: 16, sha256: "s65" }],
        };
      }
      return {};
    });

    vi.mocked(deleteJSON).mockImplementation(async () => {
      deleted65 = true;
      deferPostDeletePage0 = true;
      return { deleted: true, slug: "art-65" } as never;
    });

    renderLibrary();
    expect(await screen.findByTestId("artifact-gallery-card-art-50")).toBeTruthy();

    // Load page 2 (items 51..100).
    fireEvent.click(screen.getByTestId("artifacts-load-more-btn"));
    expect(await screen.findByTestId("artifact-gallery-card-art-100")).toBeTruthy();

    // Delete item #65 -> triggers post-delete refetch starting at offset=0 (held pending).
    fireEvent.click(screen.getByTestId("artifact-gallery-card-art-65"));
    fireEvent.click(await screen.findByRole("button", { name: "删除产物" }));
    fireEvent.click(await screen.findByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(deferredPage0Ref.resolve).not.toBeNull());

    // P1-2: While refetch is in flight, Load More MUST be disabled so refetch is never cancelled!
    const loadMoreDuringRefetch = screen.getByTestId("artifacts-load-more-btn") as HTMLButtonElement;
    expect(loadMoreDuringRefetch.disabled).toBe(true);
    fireEvent.click(loadMoreDuringRefetch);
    expect(requestedPaths.some((p) => p.includes("offset=100"))).toBe(false);

    // Let post-delete refetch finish, then load final page -> full 124-item set includes #101 & #125, excludes #65.
    deferredPage0Ref.resolve?.();
    await waitFor(() => expect(screen.queryByTestId("artifact-gallery-card-art-65")).toBeNull());
    await waitFor(() => expect((screen.getByTestId("artifacts-load-more-btn") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId("artifacts-load-more-btn"));

    expect(await screen.findByTestId("artifact-gallery-card-art-125")).toBeTruthy();
    expect(screen.getByTestId("artifact-gallery-card-art-101")).toBeTruthy();
    expect(screen.queryByTestId("artifact-gallery-card-art-65")).toBeNull();

    // P2-5: Select project filter on default, then switch to work -> first work request MUST NOT carry project=proj-a!
    fireEvent.change(screen.getByLabelText("按项目筛选"), { target: { value: "proj-a" } });
    await waitFor(() => expect(requestedPaths.some((p) => p.includes("project=proj-a") && p.includes("profile=default"))).toBe(true));

    requestedPaths.length = 0;
    getDefaultStore().set(activeProfileAtom, "work");
    advanceProfileSwitchGeneration();
    expect(await screen.findByTestId("artifact-gallery-card-work-only")).toBeTruthy();
    expect(requestedPaths.some((p) => p.includes("profile=work") && p.includes("project=proj-a"))).toBe(false);
    expect((screen.getByLabelText("按项目筛选") as HTMLSelectElement).value).toBe("");
  });

  it("UI-06: caches counts_by_kind per profile during tab switches (no count drop/jitter) and auto-closes drawer when filter hides selected slug", async () => {
    const deferredSlidesRef: { resolve: (() => void) | null } = { resolve: null };

    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      if (path.startsWith("/api/status")) {
        return {
          version: "1.0.9",
          release_date: "2026-12-29",
          gateway_running: true,
          gateway_state: "running",
          gateway_exit_reason: null,
          gateway_updated_at: null,
          active_sessions: 1,
          capabilities: { artifacts: true, report_export: true },
        };
      }
      if (path.startsWith("/api/artifacts?")) {
        if (path.includes("kind=slides")) {
          return new Promise((resolve) => {
            deferredSlidesRef.resolve = () =>
              resolve({
                items: [],
                total: 0,
                projects: ["alpha"],
                counts_by_kind: { markdown: 4, page: 1, code: 1 },
                indexed_at: "2026-12-29T00:00:00Z",
              });
          });
        }
        return {
          items: [
            {
              slug: "doc-1",
              title: "技术方案文档",
              kind: "markdown",
              source: "published",
              icon: "doc",
              summary: "摘要",
              project: "alpha",
              session_id: "s1",
              session_title: "方案会话",
              profile: "default",
              entry_file: "doc.md",
              file_path: null,
              url: null,
              language: null,
              current_version: 1,
              version_count: 1,
              size_bytes: 256,
              file_count: 1,
              created_at: "2026-12-29T00:00:00Z",
              updated_at: "2026-12-29T00:00:00Z",
            },
          ],
          total: 6,
          projects: ["alpha"],
          counts_by_kind: { markdown: 4, page: 1, code: 1 },
          indexed_at: "2026-12-29T00:00:00Z",
        };
      }
      if (path === "/api/artifacts/doc-1") {
        return {
          slug: "doc-1",
          title: "技术方案文档",
          kind: "markdown",
          source: "published",
          icon: "doc",
          summary: "摘要",
          project: "alpha",
          session_id: "s1",
          session_title: "方案会话",
          profile: "default",
          entry_file: "doc.md",
          file_path: null,
          url: null,
          language: null,
          current_version: 1,
          version_count: 1,
          size_bytes: 256,
          file_count: 1,
          created_at: "2026-12-29T00:00:00Z",
          updated_at: "2026-12-29T00:00:00Z",
          versions: [{ version: 1, label: null, entry_file: "doc.md", file_count: 1, size_bytes: 256, sha256: "d1", created_at: "2026-12-29T00:00:00Z" }],
          current_files: [{ path: "doc.md", mime_type: "text/markdown", size_bytes: 256, sha256: "d1" }],
        };
      }
      if (path.includes("/doc-1/versions/1/content")) {
        return {
          slug: "doc-1",
          version: 1,
          path: "doc.md",
          mime_type: "text/markdown",
          size_bytes: 256,
          encoding: "utf-8",
          content: "# 技术方案",
          sha256: "d1",
        };
      }
      return {};
    });

    renderLibrary();

    // Wait for initial load and open drawer on doc-1
    fireEvent.click(await screen.findByTestId("artifact-gallery-card-doc-1"));
    expect(await screen.findByTestId("artifacts-preview-drawer")).toBeTruthy();

    const allTab = screen.getByRole("tab", { name: /全部/ });
    const docTab = screen.getByRole("tab", { name: /文档/ });
    expect(allTab.textContent).toContain("6");
    expect(docTab.textContent).toContain("4");

    // Switch to 幻灯片 while request is still pending -> cached counts MUST remain rendered (no -44px jump)
    fireEvent.click(screen.getByRole("tab", { name: /幻灯片/ }));
    await waitFor(() => expect(deferredSlidesRef.resolve).not.toBeNull());
    expect(allTab.textContent).toContain("6");
    expect(docTab.textContent).toContain("4");

    // Resolve empty slides response -> drawer auto-closes because doc-1 is no longer in filtered results
    deferredSlidesRef.resolve?.();
    await waitFor(() => {
      expect(screen.queryByTestId("artifacts-preview-drawer")).toBeNull();
    });
    expect(allTab.textContent).toContain("6");
    expect(docTab.textContent).toContain("4");
  });

  it("H307-3: aggregates artifacts across all profiles by default in multi-profile mode, carries immutable ownerProfile, and hides dropdown in single-profile mode", async () => {
    setExplicitProfileRouting(true);
    getDefaultStore().set(activeProfileAtom, "default");

    const requestedPaths: string[] = [];
    const deletedPaths: string[] = [];

    const makeProfile = (name: string, is_default: boolean) => ({
      name,
      path: `/tmp/.hermes/profiles/${name}`,
      is_default,
      model: null,
      provider: null,
      has_env: true,
      skill_count: 0,
    });

    const cosArtifact = {
      slug: "shared-report",
      title: "幕僚长调研报告",
      kind: "markdown" as const,
      source: "published" as const,
      icon: "doc",
      summary: "来自 chief-of-staff 档案的报告",
      project: "intel",
      session_id: "s-cos",
      session_title: "情报整理",
      // Deliberately stale manifest profile (e.g. cloned profile) — UI MUST ignore this and use queried ownerProfile!
      profile: "default",
      entry_file: "report.md",
      file_path: null,
      url: null,
      language: null,
      current_version: 1,
      version_count: 1,
      size_bytes: 512,
      file_count: 1,
      created_at: "2026-12-31T01:00:00Z",
      updated_at: "2026-12-31T02:00:00Z",
    };

    const defaultArtifact = {
      slug: "shared-report",
      title: "默认档案旧报告",
      kind: "markdown" as const,
      source: "published" as const,
      icon: "doc",
      summary: "来自 default 档案的同名产物",
      project: "main",
      session_id: "s-def",
      session_title: "默认对话",
      profile: "default",
      entry_file: "report.md",
      file_path: null,
      url: null,
      language: null,
      current_version: 1,
      version_count: 1,
      size_bytes: 256,
      file_count: 1,
      created_at: "2026-12-30T01:00:00Z",
      updated_at: "2026-12-30T02:00:00Z",
    };

    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      requestedPaths.push(path);
      if (path.startsWith("/api/profiles")) {
        return {
          profiles: [makeProfile("default", true), makeProfile("chief-of-staff", false)],
        };
      }
      if (path.startsWith("/api/status")) {
        return {
          version: "1.0.9",
          release_date: "2026-12-31",
          gateway_running: true,
          gateway_state: "running",
          gateway_exit_reason: null,
          gateway_updated_at: null,
          active_sessions: 1,
          capabilities: { artifacts: true, report_export: false },
        };
      }
      if (path.startsWith("/api/artifacts?")) {
        const url = new URL(`http://local${path}`);
        const prof = url.searchParams.get("profile") ?? "default";
        if (prof === "chief-of-staff") {
          return {
            items: [cosArtifact],
            total: 1,
            projects: ["intel"],
            counts_by_kind: { markdown: 1 },
            indexed_at: "2026-12-31T02:00:00Z",
          };
        }
        return {
          items: [defaultArtifact],
          total: 1,
          projects: ["main"],
          counts_by_kind: { markdown: 1 },
          indexed_at: "2026-12-30T02:00:00Z",
        };
      }
      if (path === "/api/artifacts/shared-report?profile=chief-of-staff") {
        return {
          ...cosArtifact,
          versions: [
            {
              version: 1,
              label: null,
              entry_file: "report.md",
              file_count: 1,
              size_bytes: 512,
              sha256: "cos1",
              created_at: "2026-12-31T02:00:00Z",
            },
          ],
          current_files: [
            { path: "report.md", mime_type: "text/markdown", size_bytes: 512, sha256: "cos1" },
          ],
        };
      }
      if (path.startsWith("/api/artifacts/shared-report/versions/1/content?path=report.md&profile=chief-of-staff")) {
        return {
          slug: "shared-report",
          version: 1,
          path: "report.md",
          mime_type: "text/markdown",
          size_bytes: 512,
          encoding: "utf-8",
          content: "# 幕僚长报告正文",
          sha256: "cos1",
        };
      }
      return {};
    });

    vi.mocked(deleteJSON).mockImplementation(async (path: string) => {
      deletedPaths.push(path);
      return { deleted: true, slug: "shared-report" } as never;
    });

    renderLibrary("/artifacts");

    // Profile selector appears and defaults to "全部档案"
    const profileSelect = (await screen.findByLabelText("按档案筛选")) as HTMLSelectElement;
    expect(profileSelect.value).toBe("__all__");

    // Both same-slug items appear, newest (chief-of-staff) first, with source profile badges
    const cards = await screen.findAllByTestId("artifact-gallery-card-shared-report");
    expect(cards).toHaveLength(2);
    expect(cards[0]!.textContent).toContain("幕僚长调研报告");
    expect(cards[0]!.textContent).toContain("chief-of-staff");
    expect(cards[1]!.textContent).toContain("默认档案旧报告");

    // Clicking chief-of-staff card fetches detail & deletes strictly with profile=chief-of-staff (ignoring stale manifest profile:"default")
    fireEvent.click(cards[0]!);
    await waitFor(() => {
      expect(requestedPaths).toContain("/api/artifacts/shared-report?profile=chief-of-staff");
    });

    fireEvent.click(await screen.findByRole("button", { name: "删除产物" }));
    fireEvent.click(await screen.findByRole("button", { name: "确认删除" }));
    await waitFor(() => {
      expect(deletedPaths).toContain("/api/artifacts/shared-report?profile=chief-of-staff");
    });

    // Filtering to default profile shows only default's artifact
    fireEvent.change(profileSelect, { target: { value: "default" } });
    await waitFor(() => {
      const filteredCards = screen.getAllByTestId("artifact-gallery-card-shared-report");
      expect(filteredCards).toHaveLength(1);
      expect(filteredCards[0]!.textContent).toContain("默认档案旧报告");
    });
  });

  it("H307-R2 P1-1: paginates all-profiles mode via per-profile offset cursors (limit<=200), preserves page 1 while loading/on next-page error, and reaches items 201-250", async () => {
    setExplicitProfileRouting(true);
    getDefaultStore().set(activeProfileAtom, "default");

    const makeProfile = (name: string, is_default: boolean) => ({
      name,
      path: `/tmp/.hermes/profiles/${name}`,
      is_default,
      model: null,
      provider: null,
      has_env: true,
      skill_count: 0,
    });

    const makeItem = (profile: string, idx: number, total: number) => {
      const ts = new Date(Date.UTC(2026, 11, 31, 0, 0, total - idx)).toISOString();
      return {
        slug: `${profile}-art-${idx}`,
        title: `${profile} 产物 #${idx}`,
        kind: "markdown" as const,
        source: "published" as const,
        icon: "doc",
        summary: `summary ${idx}`,
        project: null,
        session_id: null,
        session_title: null,
        profile,
        entry_file: "doc.md",
        file_path: null,
        url: null,
        language: null,
        current_version: 1,
        version_count: 1,
        size_bytes: 128,
        file_count: 1,
        created_at: ts,
        updated_at: ts,
      };
    };

    const defaultItems = Array.from({ length: 250 }, (_, i) => makeItem("default", i + 1, 250));
    const cosItems = Array.from({ length: 2 }, (_, i) => makeItem("chief-of-staff", i + 1, 2));
    const observedLimits: number[] = [];
    let failOffset50 = true;
    const offset50Gate: { resolve: (() => void) | null } = { resolve: null };
    let holdFirstOffset50 = true;

    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      if (path.startsWith("/api/profiles")) {
        return {
          profiles: [makeProfile("default", true), makeProfile("chief-of-staff", false)],
        };
      }
      if (path.startsWith("/api/status")) {
        return {
          version: "1.0.9",
          release_date: "2026-12-31",
          gateway_running: true,
          gateway_state: "running",
          gateway_exit_reason: null,
          gateway_updated_at: null,
          active_sessions: 0,
          capabilities: { artifacts: true, report_export: false },
        };
      }
      if (path.startsWith("/api/artifacts?")) {
        const url = new URL(`http://local${path}`);
        const prof = url.searchParams.get("profile") ?? "default";
        const rawLimit = Number(url.searchParams.get("limit") ?? "50");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        observedLimits.push(rawLimit);
        // Simulate Core index.py:477 clamp: max(1, min(limit, 200))
        const clampedLimit = Math.max(1, Math.min(rawLimit, 200));

        if (prof === "default" && offset === 50) {
          if (holdFirstOffset50) {
            holdFirstOffset50 = false;
            await new Promise<void>((resolve) => {
              offset50Gate.resolve = resolve;
            });
          }
          if (failOffset50) {
            throw new Error("HTTP 502: offset 50 boom");
          }
        }

        const pool = prof === "chief-of-staff" ? cosItems : defaultItems;
        return {
          items: pool.slice(offset, offset + clampedLimit),
          total: pool.length,
          projects: [],
          counts_by_kind: { markdown: pool.length },
          indexed_at: "2026-12-31T02:00:00Z",
        };
      }
      return {};
    });

    renderLibrary("/artifacts");

    // Page 1 loads 50 default + 2 chief-of-staff = 52 items (total 252).
    expect(await screen.findByTestId("artifact-gallery-card-default-art-1")).toBeTruthy();
    expect(screen.getByTestId("artifact-gallery-card-chief-of-staff-art-1")).toBeTruthy();
    const loadMoreBtn = screen.getByTestId("artifacts-load-more-btn");
    expect(loadMoreBtn.textContent).toContain("剩余 200 项");

    // Click Load More -> while offset=50 is pending, page 1 MUST remain mounted (no white flash).
    fireEvent.click(loadMoreBtn);
    await waitFor(() => expect(offset50Gate.resolve).not.toBeNull());
    expect(screen.getByTestId("artifact-gallery-card-default-art-1")).toBeTruthy();
    expect(screen.getByTestId("artifact-gallery-card-chief-of-staff-art-1")).toBeTruthy();
    expect(screen.getByTestId("artifacts-load-more-btn").textContent).toContain("正在加载更多");

    // Let offset=50 fail -> page 1 MUST remain mounted and next-page retry error must be surfaced.
    offset50Gate.resolve?.();
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("加载更多失败");
    });
    expect(screen.getByTestId("artifact-gallery-card-default-art-1")).toBeTruthy();
    expect(screen.getByTestId("artifacts-load-more-btn").textContent).toContain("重试加载更多");

    // Retry offset=50 and page all the way through offsets 50, 100, 150, 200 -> reaches item #250.
    failOffset50 = false;
    fireEvent.click(screen.getByTestId("artifacts-load-more-btn"));
    expect(await screen.findByTestId("artifact-gallery-card-default-art-100")).toBeTruthy();

    fireEvent.click(screen.getByTestId("artifacts-load-more-btn"));
    expect(await screen.findByTestId("artifact-gallery-card-default-art-150")).toBeTruthy();

    fireEvent.click(screen.getByTestId("artifacts-load-more-btn"));
    expect(await screen.findByTestId("artifact-gallery-card-default-art-200")).toBeTruthy();

    fireEvent.click(screen.getByTestId("artifacts-load-more-btn"));
    expect(await screen.findByTestId("artifact-gallery-card-default-art-250")).toBeTruthy();

    expect(screen.queryByTestId("artifacts-load-more-btn")).toBeNull();
    expect(screen.getByTestId("artifacts-pagination-footer").textContent).toContain("已加载全部 252 / 共 252 项");
    expect(observedLimits.every((lim) => lim <= 200)).toBe(true);
  });

  it("H307-R2 P2-4: preserves owner profile in URL on cross-profile selection and surfaces non-blocking partial-failure warning", async () => {
    setExplicitProfileRouting(true);
    getDefaultStore().set(activeProfileAtom, "default");

    const makeProfile = (name: string, is_default: boolean) => ({
      name,
      path: `/tmp/.hermes/profiles/${name}`,
      is_default,
      model: null,
      provider: null,
      has_env: true,
      skill_count: 0,
    });

    const cosItem = {
      slug: "shared-slug",
      title: "幕僚长专属简报",
      kind: "markdown" as const,
      source: "published" as const,
      icon: "doc",
      summary: "chief-of-staff 简报",
      project: null,
      session_id: null,
      session_title: null,
      profile: "default",
      entry_file: "brief.md",
      file_path: null,
      url: null,
      language: null,
      current_version: 1,
      version_count: 1,
      size_bytes: 200,
      file_count: 1,
      created_at: "2026-12-31T01:00:00Z",
      updated_at: "2026-12-31T02:00:00Z",
    };
    const defaultItem = {
      ...cosItem,
      title: "默认档案简报",
      summary: "default 简报",
      updated_at: "2026-12-30T02:00:00Z",
    };

    const requestedPaths: string[] = [];
    let failWorkProfile = true;

    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      requestedPaths.push(path);
      if (path.startsWith("/api/profiles")) {
        return {
          profiles: [
            makeProfile("default", true),
            makeProfile("chief-of-staff", false),
            makeProfile("work", false),
          ],
        };
      }
      if (path.startsWith("/api/status")) {
        return {
          version: "1.0.9",
          release_date: "2026-12-31",
          gateway_running: true,
          gateway_state: "running",
          gateway_exit_reason: null,
          gateway_updated_at: null,
          active_sessions: 0,
          capabilities: { artifacts: true, report_export: false },
        };
      }
      if (path.startsWith("/api/artifacts?")) {
        const url = new URL(`http://local${path}`);
        const prof = url.searchParams.get("profile") ?? "default";
        if (prof === "work" && failWorkProfile) {
          throw new Error("HTTP 500: work index locked");
        }
        if (prof === "chief-of-staff") {
          return {
            items: [cosItem],
            total: 1,
            projects: [],
            counts_by_kind: { markdown: 1 },
            indexed_at: "2026-12-31T02:00:00Z",
          };
        }
        if (prof === "work") {
          return {
            items: [],
            total: 0,
            projects: [],
            counts_by_kind: {},
            indexed_at: "2026-12-31T02:00:00Z",
          };
        }
        return {
          items: [defaultItem],
          total: 1,
          projects: [],
          counts_by_kind: { markdown: 1 },
          indexed_at: "2026-12-30T02:00:00Z",
        };
      }
      if (path === "/api/artifacts/shared-slug?profile=chief-of-staff") {
        return {
          ...cosItem,
          versions: [
            {
              version: 1,
              label: null,
              entry_file: "brief.md",
              file_count: 1,
              size_bytes: 200,
              sha256: "c1",
              created_at: "2026-12-31T02:00:00Z",
            },
          ],
          current_files: [
            { path: "brief.md", mime_type: "text/markdown", size_bytes: 200, sha256: "c1" },
          ],
        };
      }
      if (path.startsWith("/api/artifacts/shared-slug/versions/1/content?path=brief.md&profile=chief-of-staff")) {
        return {
          slug: "shared-slug",
          version: 1,
          path: "brief.md",
          mime_type: "text/markdown",
          size_bytes: 200,
          encoding: "utf-8",
          content: "# 幕僚长正文",
          sha256: "c1",
        };
      }
      return {};
    });

    const first = renderLibrary("/artifacts");

    // Healthy profiles render normally while failed "work" profile surfaces a non-blocking warning.
    const cards = await screen.findAllByTestId("artifact-gallery-card-shared-slug");
    expect(cards).toHaveLength(2);
    const partialWarn = await screen.findByTestId("artifacts-partial-error-banner");
    expect(partialWarn.textContent).toContain("work");

    // Selecting chief-of-staff artifact writes both slug & profile into URL while keeping "__all__" filter.
    fireEvent.click(cards[0]!);
    await waitFor(() => {
      const search = screen.getByTestId("router-search-probe").textContent ?? "";
      const params = new URLSearchParams(search);
      expect(params.get("slug")).toBe("shared-slug");
      expect(params.get("profile")).toBe("chief-of-staff");
    });
    expect((screen.getByLabelText("按档案筛选") as HTMLSelectElement).value).toBe("__all__");

    // Re-mounting / refreshing with `?slug=shared-slug&profile=chief-of-staff` restores the exact owner profile.
    first.unmount();
    requestedPaths.length = 0;
    failWorkProfile = false;
    renderLibrary("/artifacts?slug=shared-slug&profile=chief-of-staff");

    await waitFor(() => {
      expect(requestedPaths).toContain("/api/artifacts/shared-slug?profile=chief-of-staff");
    });
    expect(await screen.findByTestId("artifacts-preview-drawer")).toBeTruthy();
    expect((screen.getByLabelText("按档案筛选") as HTMLSelectElement).value).toBe("chief-of-staff");
  });
});
