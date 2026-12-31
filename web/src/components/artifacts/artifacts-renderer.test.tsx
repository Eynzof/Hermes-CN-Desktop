// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider as JotaiProvider } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_THEME_CONFIG, themeAtom, type ThemeVariant } from "@hermes/shared-ui";
import type { ArtifactDetail, ArtifactSandboxInfo } from "@hermes/protocol";
import {
  __resetSessionProfilesForTests,
  setExplicitProfileRouting,
} from "@/lib/session-profile";
import {
  ALL_ARTIFACT_THEMES,
  buildArtifactThemeMessage,
} from "./artifact-theme";
import { ARTIFACT_IFRAME_SANDBOX, PageRenderer } from "./page-renderer";
import { SlidesRenderer } from "./slides-renderer";
import { sanitizeSvgMarkup, SvgRenderer } from "./svg-renderer";
import { FilesRenderer } from "./files-renderer";
import { LinkRenderer } from "./link-renderer";
import { MarkdownRendererView } from "./markdown-renderer-view";
import { PdfRenderer } from "./pdf-renderer";
import { ArtifactRenderer } from "./artifact-renderer";

vi.mock("@/lib/transport", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/transport")>();
  return {
    ...actual,
    fetchJSON: vi.fn(),
    postJSON: vi.fn(),
    patchJSON: vi.fn(),
    deleteJSON: vi.fn(),
  };
});

import { fetchJSON, postJSON } from "@/lib/transport";

const SAMPLE_SANDBOX: ArtifactSandboxInfo = {
  baseUrl: "http://127.0.0.1:45678",
  nonce: "0123456789abcdef0123456789abcdef",
  profile: "default",
  pureOffline: false,
};

function renderWithProviders(
  ui: React.ReactElement,
  options?: { theme?: ThemeVariant },
) {
  const store = createStore();
  if (options?.theme) {
    store.set(themeAtom, { ...DEFAULT_THEME_CONFIG, theme: options.theme });
  }
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const result = render(
    <JotaiProvider store={store}>
      <QueryClientProvider client={qc}>
        <MemoryRouter>{ui}</MemoryRouter>
      </QueryClientProvider>
    </JotaiProvider>,
  );
  return { ...result, store, qc };
}

afterEach(() => {
  cleanup();
  delete window.__HERMES_RUNTIME__;
  delete window.hermesDesktop;
  __resetSessionProfilesForTests();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("PageRenderer security sandbox and 2-theme postMessage sync", () => {
  it("sets strict iframe sandbox without allow-same-origin/top-navigation/modals/popups", () => {
    renderWithProviders(
      <PageRenderer
        title="互动看板"
        slug="demo-page"
        version={2}
        entryFile="index.html"
        sandboxInfo={{ ...SAMPLE_SANDBOX, slug: "demo-page", version: 2 }}
      />,
      { theme: "dark-modern" },
    );

    const iframe = screen.getByTestId("artifact-page-iframe") as HTMLIFrameElement;
    const sandboxAttr = iframe.getAttribute("sandbox") ?? "";

    expect(sandboxAttr).toBe(ARTIFACT_IFRAME_SANDBOX);
    expect(sandboxAttr).toContain("allow-scripts");
    expect(sandboxAttr).toContain("allow-forms");
    expect(sandboxAttr).not.toContain("allow-same-origin");
    expect(sandboxAttr).not.toContain("allow-top-navigation");
    expect(sandboxAttr).not.toContain("allow-modals");
    expect(sandboxAttr).not.toContain("allow-popups");
    expect(iframe.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(iframe.src).toContain(
      "http://127.0.0.1:45678/p/0123456789abcdef0123456789abcdef/index.html",
    );
    expect(iframe.src).toContain("mode=dark");
    expect(iframe.src).toContain("theme=dark-modern");
  });

  it("pushes live hermes:theme postMessage for both community themes without recreating iframe", async () => {
    const { store } = renderWithProviders(
      <PageRenderer
        title="主题联调页面"
        slug="theme-demo"
        version={1}
        entryFile="index.html"
        sandboxInfo={{ ...SAMPLE_SANDBOX, slug: "theme-demo", version: 1 }}
      />,
      { theme: "light-modern" },
    );

    const iframe = screen.getByTestId("artifact-page-iframe") as HTMLIFrameElement;
    const postMessage = vi.fn();
    Object.defineProperty(iframe, "contentWindow", {
      value: { postMessage },
      configurable: true,
    });

    fireEvent.load(iframe);
    expect(postMessage).toHaveBeenLastCalledWith(
      buildArtifactThemeMessage("light-modern"),
      "*",
    );

    for (const nextTheme of ALL_ARTIFACT_THEMES) {
      store.set(themeAtom, { ...DEFAULT_THEME_CONFIG, theme: nextTheme });
      await waitFor(() => {
        expect(postMessage).toHaveBeenLastCalledWith(
          expect.objectContaining({
            type: "hermes:theme",
            theme: nextTheme,
            mode: nextTheme === "light-modern" ? "light" : "dark",
            tokens: expect.objectContaining({
              bg: expect.any(String),
              fg: expect.any(String),
              surface: expect.any(String),
              accent: expect.any(String),
              border: expect.any(String),
            }),
          }),
          "*",
        );
      });
    }

    // Switching themes must never remount or reload the iframe element.
    expect(screen.getByTestId("artifact-page-iframe")).toBe(iframe);
  });

  it("switches between desktop and mobile 390px viewports", () => {
    renderWithProviders(
      <PageRenderer
        title="响应式页面"
        slug="resp-page"
        version={1}
        entryFile="index.html"
        sandboxInfo={{ ...SAMPLE_SANDBOX, slug: "resp-page", version: 1 }}
      />,
    );

    const iframe = screen.getByTestId("artifact-page-iframe");
    expect(iframe.getAttribute("data-viewport")).toBe("desktop");

    fireEvent.click(screen.getByRole("button", { name: /移动端 390px/ }));
    expect(iframe.getAttribute("data-viewport")).toBe("mobile");
  });
});

describe("SlidesRenderer navigation, speaker notes, and fullscreen presentation", () => {
  const sampleDeck = [
    "<!-- aspect: 4:3 -->",
    "# 产品演示封面",
    "",
    "Note: 第一页演讲备注内容",
    "",
    "---",
    "",
    "## 第二页架构",
    "",
    "- 节点 A",
    "",
    "Note: 第二页演讲备注内容",
  ].join("\n");

  it("navigates with keyboard arrows/Space, toggles notes, and exits fullscreen on Escape", () => {
    renderWithProviders(<SlidesRenderer title="演示文稿" markdown={sampleDeck} />);

    const root = screen.getByTestId("artifact-slides-renderer");
    const canvas = screen.getByTestId("slides-current-canvas");
    expect(canvas.getAttribute("data-aspect")).toBe("4:3");
    expect(canvas.getAttribute("data-cover")).toBe("true");
    expect(screen.getByTestId("slides-page-counter").textContent).toBe("1 / 2");

    // Toggle speaker notes
    expect(screen.queryByTestId("slides-speaker-notes")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /演讲备注/ }));
    expect(screen.getByTestId("slides-speaker-notes").textContent).toContain("第一页演讲备注内容");

    // ArrowRight advances to slide 2
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(screen.getByTestId("slides-page-counter").textContent).toBe("2 / 2");
    expect(screen.getByTestId("slides-speaker-notes").textContent).toContain("第二页演讲备注内容");
    expect(screen.getByTestId("slides-current-canvas").getAttribute("data-cover")).toBeNull();

    // ArrowLeft goes back to slide 1
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    expect(screen.getByTestId("slides-page-counter").textContent).toBe("1 / 2");

    // Enter fullscreen, advance via Space, exit via Escape
    fireEvent.click(screen.getByRole("button", { name: /全屏放映/ }));
    expect(root.getAttribute("data-fullscreen")).toBe("true");
    fireEvent.keyDown(window, { key: " " });
    expect(screen.getByTestId("slides-page-counter").textContent).toBe("2 / 2");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(root.getAttribute("data-fullscreen")).toBeNull();
  });

  it("prints slides via a non-null window without noopener/noreferrer, clears popup.opener, and closes on afterprint", () => {
    vi.useFakeTimers();
    try {
      const writeLog: string[] = [];
      let openerAtWrite: unknown = "unset";
      const listeners = new Map<string, () => void>();
      const fakePopup = {
        opener: window as unknown,
        document: {
          open: vi.fn(),
          write: vi.fn((html: string) => {
            openerAtWrite = fakePopup.opener;
            writeLog.push(html);
          }),
          close: vi.fn(),
        },
        addEventListener: vi.fn((ev: string, cb: () => void) => {
          listeners.set(ev, cb);
        }),
        focus: vi.fn(),
        print: vi.fn(),
        close: vi.fn(),
      };
      const openSpy = vi
        .spyOn(window, "open")
        .mockReturnValue(fakePopup as unknown as Window);
      const hostPrintSpy = vi.spyOn(window, "print").mockImplementation(() => {});

      renderWithProviders(<SlidesRenderer title="演示文稿" markdown={sampleDeck} />);
      fireEvent.click(screen.getByRole("button", { name: /打印 PDF/ }));

      expect(openSpy).toHaveBeenCalledWith("", "_blank");
      expect(fakePopup.opener).toBeNull();
      expect(openerAtWrite).toBeNull();
      expect(fakePopup.document.open).toHaveBeenCalledTimes(1);
      expect(fakePopup.document.write).toHaveBeenCalledTimes(1);
      expect(writeLog[0]).toContain("产品演示封面");
      expect(fakePopup.document.close).toHaveBeenCalledTimes(1);
      expect(fakePopup.focus).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(250);
      expect(fakePopup.print).toHaveBeenCalledTimes(1);
      expect(hostPrintSpy).not.toHaveBeenCalled();

      listeners.get("afterprint")?.();
      expect(fakePopup.close).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("fail-closes popup and notifies error when popup.opener cannot be cleared (never writes or prints shell)", () => {
    const closeSpy = vi.fn();
    const writeSpy = vi.fn();
    const fakePopup: Record<string, unknown> = {
      document: { open: vi.fn(), write: writeSpy, close: vi.fn() },
      close: closeSpy,
      print: vi.fn(),
    };
    Object.defineProperty(fakePopup, "opener", {
      get: () => window,
      set: () => {
        throw new Error("readonly opener");
      },
    });
    vi.spyOn(window, "open").mockReturnValue(fakePopup as unknown as Window);
    const hostPrintSpy = vi.spyOn(window, "print").mockImplementation(() => {});
    const onNotice = vi.fn();

    renderWithProviders(<SlidesRenderer title="演示文稿" markdown={sampleDeck} onNotice={onNotice} />);
    fireEvent.click(screen.getByRole("button", { name: /打印 PDF/ }));

    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(writeSpy).not.toHaveBeenCalled();
    expect(hostPrintSpy).not.toHaveBeenCalled();
    expect(onNotice).toHaveBeenCalledWith("error", expect.stringContaining("导出 HTML"));
  });

  it("exports print-ready standalone HTML with browser guidance on Tauri desktop instead of silent print()", async () => {
    window.__HERMES_RUNTIME__ = {
      platform: "tauri",
      connectionMode: "local",
      backendReady: true,
    };
    const saveMock = vi.fn().mockResolvedValue("/Users/demo/Desktop/deck.html");
    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(),
      saveArtifactExport: saveMock,
    };
    const openSpy = vi.spyOn(window, "open");
    const hostPrintSpy = vi.spyOn(window, "print");
    const onNotice = vi.fn();

    renderWithProviders(<SlidesRenderer title="演示文稿" markdown={sampleDeck} onNotice={onNotice} />);
    fireEvent.click(screen.getByRole("button", { name: /打印 PDF/ }));

    await waitFor(() => {
      expect(saveMock).toHaveBeenCalledTimes(1);
    });
    expect(saveMock.mock.calls[0]?.[0]).toMatch(/\.html$/);
    expect(openSpy).not.toHaveBeenCalled();
    expect(hostPrintSpy).not.toHaveBeenCalled();
    expect(onNotice).toHaveBeenCalledWith(
      "ok",
      expect.stringContaining("在系统浏览器中打开该文件后打印或另存为 PDF"),
    );
  });

  it("handles window.open throwing gracefully without uncaught error or host window.print", () => {
    vi.spyOn(window, "open").mockImplementation(() => {
      throw new Error("popup API blocked by policy");
    });
    const hostPrintSpy = vi.spyOn(window, "print").mockImplementation(() => {});
    const onNotice = vi.fn();

    renderWithProviders(<SlidesRenderer title="演示文稿" markdown={sampleDeck} onNotice={onNotice} />);
    expect(() => fireEvent.click(screen.getByRole("button", { name: /打印 PDF/ }))).not.toThrow();
    expect(hostPrintSpy).not.toHaveBeenCalled();
  });

  it("falls back to a hidden print iframe instead of host window.print when popup is blocked", () => {
    vi.useFakeTimers();
    try {
      vi.spyOn(window, "open").mockReturnValue(null);
      const hostPrintSpy = vi.spyOn(window, "print").mockImplementation(() => {});
      const framePrintSpy = vi.fn();
      const origCreateElement = document.createElement.bind(document);
      vi.spyOn(document, "createElement").mockImplementation(((tagName: string) => {
        const el = origCreateElement(tagName);
        if (tagName.toLowerCase() === "iframe") {
          const fakeFrameDoc = {
            open: vi.fn(),
            write: vi.fn(),
            close: vi.fn(),
          };
          Object.defineProperty(el, "contentWindow", {
            value: {
              document: fakeFrameDoc,
              focus: vi.fn(),
              print: framePrintSpy,
              addEventListener: vi.fn(),
            },
            configurable: true,
          });
          Object.defineProperty(el, "contentDocument", {
            value: fakeFrameDoc,
            configurable: true,
          });
        }
        return el;
      }) as typeof document.createElement);

      renderWithProviders(<SlidesRenderer title="演示文稿" markdown={sampleDeck} />);
      fireEvent.click(screen.getByRole("button", { name: /打印 PDF/ }));

      vi.advanceTimersByTime(250);
      expect(framePrintSpy).toHaveBeenCalledTimes(1);
      expect(hostPrintSpy).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("PdfRenderer system open gating", () => {
  it("hides 系统打开 when sandboxInfo is unavailable (Webapp mode)", () => {
    renderWithProviders(
      <PdfRenderer
        title="研究报告"
        streamUrl="/api/artifacts/report/versions/1/files/report.pdf"
        sandboxInfo={null}
      />,
    );

    expect(screen.queryByRole("button", { name: /系统打开/ })).toBeNull();
    expect(screen.getByTestId("artifact-pdf-iframe")).toBeTruthy();
  });

  it("keeps preview capabilities out of the system browser", () => {
    renderWithProviders(
      <PdfRenderer
        title="研究报告"
        streamUrl="http://127.0.0.1:45678/p/0123456789abcdef0123456789abcdef/report.pdf"
        sandboxInfo={{ ...SAMPLE_SANDBOX, slug: "report", version: 1 }}
      />,
    );

    expect(screen.queryByRole("button", { name: /系统打开/ })).toBeNull();
  });
});

describe("SvgRenderer DOMPurify sanitization", () => {
  it("strips script tags, foreignObject, and event handlers while preserving safe SVG shapes", () => {
    const hostileSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" onload="alert(1)"><script>alert('xss')</script><foreignObject><body>bad</body></foreignObject><circle cx="50" cy="50" r="40" onclick="evil()" fill="currentColor" /></svg>`;
    const clean = sanitizeSvgMarkup(hostileSvg);
    expect(clean).not.toContain("<script");
    expect(clean).not.toContain("foreignObject");
    expect(clean).not.toContain("onload");
    expect(clean).not.toContain("onclick");
    expect(clean).toContain("<circle");

    renderWithProviders(<SvgRenderer title="安全矢量图" svgContent={hostileSvg} />);
    const canvas = screen.getByTestId("artifact-svg-canvas");
    expect(canvas.querySelector("script")).toBeNull();
    expect(canvas.querySelector("circle")).not.toBeNull();
  });
});

describe("MarkdownRendererView report export menu", () => {
  it("always keeps MD export enabled and shows clear Chinese hint when documents env is missing", async () => {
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
          capabilities: { artifacts: true, report_export: true },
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

    renderWithProviders(
      <MarkdownRendererView
        title="分析报告"
        markdown="# 季度总结\n\n正文内容"
        filePath="/tmp/report.md"
      />,
    );

    fireEvent.click(screen.getByTestId("markdown-report-export-trigger"));

    const mdBtn = await screen.findByRole("button", { name: /导出 Markdown/ });
    expect((mdBtn as HTMLButtonElement).disabled).toBe(false);

    await waitFor(() => {
      const docxBtn = screen.getByRole("button", { name: /导出 Word/ }) as HTMLButtonElement;
      expect(docxBtn.disabled).toBe(true);
      expect(docxBtn.textContent).toContain("documents");
    });
  });
});

describe("FilesRenderer, LinkRenderer, and ArtifactRenderer unified action bar", () => {
  it("parses asset.json guidelines and lists bundle files", () => {
    renderWithProviders(
      <FilesRenderer
        slug="brand-pack"
        version={1}
        icon="brand"
        assetJsonContent={JSON.stringify({
          category: "brand",
          description: "品牌 Logo 套件",
          usage: "浅色背景使用深色版本，禁止拉伸比例",
          files: [{ path: "logo-dark.svg", label: "深色 Logo", spec: "SVG 矢量" }],
        })}
        files={[
          { path: "asset.json", mime_type: "application/json", size_bytes: 256, sha256: "aaa" },
          { path: "logo-dark.svg", mime_type: "image/svg+xml", size_bytes: 2048, sha256: "bbb" },
        ]}
      />,
    );

    expect(screen.getByText("品牌资产")).toBeTruthy();
    expect(screen.getByText(/禁止拉伸比例/)).toBeTruthy();
    expect(screen.getByText("logo-dark.svg")).toBeTruthy();
  });

  it("blocks non-https schemes in LinkRenderer", () => {
    renderWithProviders(
      <LinkRenderer title="不安全链接" url="javascript:alert(1)" />,
    );
    const openBtn = screen.getByRole("button", { name: /在浏览器中打开/ }) as HTMLButtonElement;
    expect(openBtn.disabled).toBe(true);
  });

  it("renders version switcher with labels and preview/source tabs in ArtifactRenderer", async () => {
    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      if (path.includes("/versions/2/content")) {
        return {
          slug: "report-1",
          version: 2,
          path: "doc.md",
          mime_type: "text/markdown",
          size_bytes: 16,
          encoding: "utf-8",
          content: "# 第二版内容",
          sha256: "sha2",
        };
      }
      if (path.includes("/versions/1/content")) {
        return {
          slug: "report-1",
          version: 1,
          path: "doc.md",
          mime_type: "text/markdown",
          size_bytes: 16,
          encoding: "utf-8",
          content: "# 第一版内容",
          sha256: "sha1",
        };
      }
      return {};
    });

    const artifact: ArtifactDetail = {
      slug: "report-1",
      title: "季度报告",
      kind: "markdown",
      source: "published",
      icon: "doc",
      summary: "摘要",
      project: "hermes",
      session_id: "sess-1",
      session_title: "测试会话",
      profile: "default",
      entry_file: "doc.md",
      file_path: null,
      url: null,
      language: null,
      current_version: 2,
      version_count: 2,
      size_bytes: 16,
      file_count: 1,
      created_at: "2026-12-26T10:00:00Z",
      updated_at: "2026-12-26T12:00:00Z",
      versions: [
        { version: 1, label: "初稿", entry_file: "doc.md", file_count: 1, size_bytes: 16, sha256: "sha1", created_at: "2026-12-26T10:00:00Z" },
        { version: 2, label: "终稿修订", entry_file: "doc.md", file_count: 1, size_bytes: 16, sha256: "sha2", created_at: "2026-12-26T12:00:00Z" },
      ],
      current_files: [
        { path: "doc.md", mime_type: "text/markdown", size_bytes: 16, sha256: "sha2" },
      ],
    };

    const onVersionChange = vi.fn();
    renderWithProviders(
      <ArtifactRenderer artifact={artifact} onVersionChange={onVersionChange} />,
    );

    const versionSelect = screen.getByLabelText("切换产物版本") as HTMLSelectElement;
    expect(versionSelect.options[0]?.textContent).toContain("v2 · 终稿修订");
    expect(versionSelect.options[1]?.textContent).toContain("v1 · 初稿");

    fireEvent.change(versionSelect, { target: { value: "1" } });
    expect(onVersionChange).toHaveBeenCalledWith(1);

    expect(screen.getByRole("tab", { name: /预览/ })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /源码/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /回到原对话/ })).toBeTruthy();
  });

  it("resets uncontrolled view tab back to 预览 when switching artifact prop", async () => {
    vi.mocked(fetchJSON).mockResolvedValue({
      slug: "doc-1",
      version: 1,
      path: "doc.md",
      mime_type: "text/markdown",
      size_bytes: 16,
      encoding: "utf-8",
      content: "# 内容",
      sha256: "sha",
    });

    const artifactA: ArtifactDetail = {
      slug: "doc-1",
      title: "文档一",
      kind: "markdown",
      source: "published",
      icon: "doc",
      summary: null,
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
      size_bytes: 16,
      file_count: 1,
      created_at: "2026-12-27T01:00:00Z",
      updated_at: "2026-12-27T01:00:00Z",
      versions: [{ version: 1, label: null, entry_file: "doc.md", file_count: 1, size_bytes: 16, sha256: "sha", created_at: "2026-12-27T01:00:00Z" }],
      current_files: [{ path: "doc.md", mime_type: "text/markdown", size_bytes: 16, sha256: "sha" }],
    };
    const artifactB: ArtifactDetail = {
      ...artifactA,
      slug: "doc-2",
      title: "文档二",
    };

    const { rerender, store, qc } = renderWithProviders(<ArtifactRenderer artifact={artifactA} />);
    fireEvent.click(screen.getByRole("tab", { name: /源码/ }));
    expect(screen.getByRole("tab", { name: /源码/ }).getAttribute("aria-selected")).toBe("true");

    rerender(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <ArtifactRenderer artifact={artifactB} />
          </MemoryRouter>
        </QueryClientProvider>
      </JotaiProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole("tab", { name: /预览/ }).getAttribute("aria-selected")).toBe("true");
    });
  });

  it("uses the selected version's files list on older multi-file versions instead of current_files", async () => {
    const requestedPaths: string[] = [];
    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      requestedPaths.push(path);
      return {
        slug: "multi-page",
        version: path.includes("/versions/1/") ? 1 : 2,
        path: "index.html",
        mime_type: "text/html",
        size_bytes: 32,
        encoding: "utf-8",
        content: "<h1>Demo</h1>",
        sha256: "sha",
      };
    });

    const multiFileArtifact: ArtifactDetail = {
      slug: "multi-page",
      title: "多文件页面",
      kind: "page",
      source: "published",
      icon: null,
      summary: null,
      project: null,
      session_id: null,
      session_title: null,
      profile: "default",
      entry_file: "index.html",
      file_path: null,
      url: null,
      language: null,
      current_version: 2,
      version_count: 2,
      size_bytes: 64,
      file_count: 2,
      created_at: "2026-12-26T10:00:00Z",
      updated_at: "2026-12-27T10:00:00Z",
      versions: [
        {
          version: 1,
          label: "v1",
          entry_file: "legacy.html",
          file_count: 2,
          size_bytes: 32,
          sha256: "sha1",
          created_at: "2026-12-26T10:00:00Z",
          files: [
            { path: "legacy.html", mime_type: "text/html", size_bytes: 16, sha256: "s1" },
            { path: "legacy.css", mime_type: "text/css", size_bytes: 16, sha256: "s2" },
          ],
        },
        {
          version: 2,
          label: "v2",
          entry_file: "index.html",
          file_count: 2,
          size_bytes: 64,
          sha256: "sha2",
          created_at: "2026-12-27T10:00:00Z",
        },
      ],
      current_files: [
        { path: "index.html", mime_type: "text/html", size_bytes: 32, sha256: "s3" },
        { path: "v2-only.js", mime_type: "application/javascript", size_bytes: 32, sha256: "s4" },
      ],
    };

    renderWithProviders(<ArtifactRenderer artifact={multiFileArtifact} />);

    // Current version v2 shows current_files
    expect(screen.getByRole("button", { name: "v2-only.js" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "v2-only.js" }));

    // Switch to v1: should show v1's files, hide v2-only.js, and request legacy.html (not v2-only.js)
    fireEvent.change(screen.getByLabelText("切换产物版本"), { target: { value: "1" } });

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "legacy.html" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "legacy.css" })).toBeTruthy();
    });
    expect(screen.queryByRole("button", { name: "v2-only.js" })).toBeNull();
    expect(requestedPaths.some((p) => p.includes("/versions/1/content?path=v2-only.js"))).toBe(false);
    expect(requestedPaths.some((p) => p.includes("/versions/1/content?path=legacy.html"))).toBe(true);
  });

  it("synchronously resets version when switching slug or owner profile (never fetches stale v2) and shows hint when older multi-file version lacks files list", async () => {
    const requestedPaths: string[] = [];
    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      requestedPaths.push(path);
      return {
        slug: "demo",
        version: 1,
        path: "index.html",
        mime_type: "text/html",
        size_bytes: 16,
        encoding: "utf-8",
        content: "<h1>Demo</h1>",
        sha256: "sha",
      };
    });

    const artifactV2: ArtifactDetail = {
      slug: "slug-a",
      title: "多文件版本产物",
      kind: "page",
      source: "published",
      icon: null,
      summary: null,
      project: null,
      session_id: null,
      session_title: null,
      profile: "default",
      entry_file: "index.html",
      file_path: null,
      url: null,
      language: null,
      current_version: 2,
      version_count: 2,
      size_bytes: 64,
      file_count: 2,
      created_at: "2026-12-26T10:00:00Z",
      updated_at: "2026-12-27T10:00:00Z",
      versions: [
        // Core cn.16 omits `files` on historical version while reporting file_count > 1.
        { version: 1, label: "初版", entry_file: "v1.html", file_count: 3, size_bytes: 32, sha256: "s1", created_at: "2026-12-26T10:00:00Z" },
        { version: 2, label: "新版", entry_file: "index.html", file_count: 2, size_bytes: 64, sha256: "s2", created_at: "2026-12-27T10:00:00Z" },
      ],
      current_files: [
        { path: "index.html", mime_type: "text/html", size_bytes: 32, sha256: "s2a" },
        { path: "app.js", mime_type: "application/javascript", size_bytes: 32, sha256: "s2b" },
      ],
    };

    const artifactV1Only: ArtifactDetail = {
      ...artifactV2,
      slug: "slug-b",
      title: "仅单版本产物",
      current_version: 1,
      version_count: 1,
      versions: [
        { version: 1, label: null, entry_file: "only.html", file_count: 1, size_bytes: 16, sha256: "sb", created_at: "2026-12-27T10:00:00Z" },
      ],
      current_files: [
        { path: "only.html", mime_type: "text/html", size_bytes: 16, sha256: "sb" },
      ],
    };

    const workSameSlugV1: ArtifactDetail = {
      ...artifactV1Only,
      slug: "slug-a",
      profile: "work",
    };

    const { rerender, store, qc } = renderWithProviders(
      <ArtifactRenderer artifact={artifactV2} profile="default" />,
    );

    // Switch to historical v1 (file_count=3, no `files` array) -> shows honest Chinese hint.
    fireEvent.change(screen.getByLabelText("切换产物版本"), { target: { value: "1" } });
    const hint = await screen.findByTestId("artifact-historical-files-hint");
    expect(hint.textContent).toContain("历史版本 v1 包含 3 个文件");
    expect(hint.textContent).toContain("v1.html");

    // Click "切回当前版本" returns to v2 and restores current_files chips.
    fireEvent.click(screen.getByRole("button", { name: "切回当前版本" }));
    await waitFor(() => {
      expect(screen.queryByTestId("artifact-historical-files-hint")).toBeNull();
      expect(screen.getByRole("button", { name: "app.js" })).toBeTruthy();
    });

    // Switch to slug-b (v1 only) while internalVersion was 2 -> MUST NEVER request /slug-b/versions/2/.
    requestedPaths.length = 0;
    rerender(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <ArtifactRenderer artifact={artifactV1Only} profile="default" />
          </MemoryRouter>
        </QueryClientProvider>
      </JotaiProvider>,
    );

    await waitFor(() => {
      expect(requestedPaths.some((p) => p.includes("/api/artifacts/slug-b/versions/1/content"))).toBe(true);
    });
    expect(requestedPaths.some((p) => p.includes("/api/artifacts/slug-b/versions/2/"))).toBe(false);

    // Switch back to slug-a (v2) then switch ownerProfile only ("default" -> "work" v1-only).
    rerender(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <ArtifactRenderer artifact={artifactV2} profile="default" />
          </MemoryRouter>
        </QueryClientProvider>
      </JotaiProvider>,
    );
    fireEvent.change(screen.getByLabelText("切换产物版本"), { target: { value: "2" } });

    requestedPaths.length = 0;
    rerender(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <ArtifactRenderer artifact={workSameSlugV1} profile="work" />
          </MemoryRouter>
        </QueryClientProvider>
      </JotaiProvider>,
    );

    await waitFor(() => {
      expect(requestedPaths.some((p) => p.includes("/api/artifacts/slug-a/versions/1/content") && p.includes("profile=work"))).toBe(true);
    });
    expect(requestedPaths.some((p) => p.includes("/api/artifacts/slug-a/versions/2/") && p.includes("profile=work"))).toBe(false);
  });

  it("resets version on standalone A v2 -> B(v3) -> A without key and routes Markdown export to ownerProfile", async () => {
    setExplicitProfileRouting(true);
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
          capabilities: { artifacts: true, report_export: true },
        };
      }
      if (path.startsWith("/api/fs/export-report/preflight")) {
        return { formats: { md: { available: true }, docx: { available: true }, pdf: { available: true } } };
      }
      return {
        slug: path.includes("doc-b") ? "doc-b" : "doc-a",
        version: path.includes("/versions/2/") ? 2 : 3,
        path: "doc.md",
        mime_type: "text/markdown",
        size_bytes: 16,
        encoding: "utf-8",
        content: "# Doc",
        sha256: "sha",
      };
    });
    vi.mocked(postJSON).mockResolvedValue({ ok: true, out_dir: "/tmp/out" } as never);

    const makeMd = (slug: string): ArtifactDetail => ({
      slug,
      title: slug,
      kind: "markdown",
      source: "published",
      icon: "doc",
      summary: null,
      project: null,
      session_id: null,
      session_title: null,
      profile: "work",
      entry_file: "doc.md",
      file_path: "/tmp/work/doc.md",
      url: null,
      language: null,
      current_version: 3,
      version_count: 3,
      size_bytes: 16,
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

    const docA = makeMd("doc-a");
    const docB = makeMd("doc-b");
    const { rerender, store, qc } = renderWithProviders(
      <ArtifactRenderer artifact={docA} profile="work" />,
    );

    fireEvent.change(screen.getByLabelText("切换产物版本"), { target: { value: "2" } });
    expect((screen.getByLabelText("切换产物版本") as HTMLSelectElement).value).toBe("2");

    requestedPaths.length = 0;
    rerender(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <ArtifactRenderer artifact={docB} profile="work" />
          </MemoryRouter>
        </QueryClientProvider>
      </JotaiProvider>,
    );
    expect((screen.getByLabelText("切换产物版本") as HTMLSelectElement).value).toBe("3");
    expect(requestedPaths.some((p) => p.includes("/api/artifacts/doc-b/versions/2/"))).toBe(false);

    rerender(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <ArtifactRenderer artifact={docA} profile="work" />
          </MemoryRouter>
        </QueryClientProvider>
      </JotaiProvider>,
    );
    expect((screen.getByLabelText("切换产物版本") as HTMLSelectElement).value).toBe("3");

    // Trigger Markdown report export -> both preflight & POST must carry ?profile=work
    const exportBtn = await screen.findByTestId("markdown-report-export-trigger");
    fireEvent.click(exportBtn);
    await waitFor(() => {
      expect(requestedPaths.some((p) => p.startsWith("/api/fs/export-report/preflight") && p.includes("profile=work"))).toBe(true);
    });
    const docxBtn = await screen.findByRole("button", { name: /导出 Word/ });
    await waitFor(() => {
      expect((docxBtn as HTMLButtonElement).disabled).toBe(false);
    });
    fireEvent.click(docxBtn);
    await waitFor(() => {
      expect(postJSON).toHaveBeenCalledWith(
        "/api/fs/export-report?profile=work",
        expect.objectContaining({ path: "/tmp/work/doc.md", formats: ["docx"] }),
        expect.anything(),
      );
    });
  });

  it("downloads bundle files using ownerProfile when activeProfile differs (P1-2)", async () => {
    setExplicitProfileRouting(true);
    const saveExportMock = vi.fn().mockResolvedValue("/tmp/report.txt");
    window.hermesDesktop = {
      saveArtifactExport: saveExportMock,
    } as unknown as typeof window.hermesDesktop;

    const requestedPaths: string[] = [];
    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      requestedPaths.push(path);
      if (path.includes("path=asset.json")) {
        return {
          slug: "work-bundle",
          version: 1,
          path: "asset.json",
          mime_type: "application/json",
          size_bytes: 20,
          encoding: "utf-8",
          content: JSON.stringify({ category: "document", description: "工作档案资产" }),
          sha256: "asset-sha",
        };
      }
      if (path.includes("path=report.txt") && path.includes("profile=work")) {
        return {
          slug: "work-bundle",
          version: 1,
          path: "report.txt",
          mime_type: "text/plain",
          size_bytes: 12,
          encoding: "utf-8",
          content: "WORK CONTENT",
          sha256: "work-txt",
        };
      }
      return {
        slug: "work-bundle",
        version: 1,
        path: "report.txt",
        mime_type: "text/plain",
        size_bytes: 15,
        encoding: "utf-8",
        content: "DEFAULT CONTENT",
        sha256: "def-txt",
      };
    });

    const bundleDetail: ArtifactDetail = {
      slug: "work-bundle",
      title: "工作档多文件包",
      kind: "files",
      source: "published",
      icon: "document",
      summary: null,
      project: null,
      session_id: "sess-work",
      session_title: "工作会话",
      profile: "default", // simulate stale/cloned manifest profile
      entry_file: "asset.json",
      file_path: null,
      url: null,
      language: null,
      current_version: 1,
      version_count: 1,
      size_bytes: 64,
      file_count: 2,
      created_at: "2026-12-28T00:00:00Z",
      updated_at: "2026-12-28T00:00:00Z",
      versions: [
        { version: 1, label: "v1", entry_file: "asset.json", file_count: 2, size_bytes: 64, sha256: "v1", created_at: "2026-12-28T00:00:00Z" },
      ],
      current_files: [
        { path: "asset.json", mime_type: "application/json", size_bytes: 20, sha256: "a1" },
        { path: "report.txt", mime_type: "text/plain", size_bytes: 12, sha256: "r1" },
      ],
    };

    renderWithProviders(<ArtifactRenderer artifact={bundleDetail} profile="work" />);

    await screen.findByTestId("artifact-files-renderer");
    const downloadBtns = screen.getAllByRole("button", { name: "下载" });
    fireEvent.click(downloadBtns[1]!);

    await waitFor(() => {
      expect(saveExportMock).toHaveBeenCalledTimes(1);
    });
    expect(requestedPaths.some((p) => p === "/api/artifacts/work-bundle/versions/1/content?path=report.txt&profile=work")).toBe(true);
    expect(requestedPaths.some((p) => p.includes("path=report.txt") && p.includes("profile=default"))).toBe(false);
    expect(saveExportMock.mock.calls[0]?.[0]).toBe("report.txt");
    expect(atob(String(saveExportMock.mock.calls[0]?.[1] ?? ""))).toBe("WORK CONTENT");
  });

  it("closes popup and degrades cleanly without unhandled rejection when popup.document getter throws (P2)", async () => {
    window.__HERMES_RUNTIME__ = { platform: "web", connectionMode: "local", backendReady: true };
    const closeSpy = vi.fn();
    const throwingPopup = {
      close: closeSpy,
      get document() {
        throw new DOMException("Blocked a frame with origin", "SecurityError");
      },
    };
    vi.spyOn(window, "open").mockReturnValue(throwingPopup as unknown as Window);
    const onNotice = vi.fn();

    renderWithProviders(
      <SlidesRenderer title="隔离测试" markdown={"# 封面\n\n---\n\n## 第二页"} onNotice={onNotice} />,
    );

    const printBtn = screen.getByRole("button", { name: "打印 PDF" });
    expect(() => fireEvent.click(printBtn)).not.toThrow();
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it("deduplicates outer and inner toolbars for pdf, page, and image artifacts inside ArtifactRenderer", async () => {
    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(),
      grantArtifactPreview: vi.fn(async (input) => ({ ...SAMPLE_SANDBOX, ...input })),
      revealInFileManager: vi.fn().mockResolvedValue(undefined),
      openArtifactInBrowser: vi.fn().mockResolvedValue(undefined),
      saveArtifactExport: vi.fn().mockResolvedValue("/tmp/out.pdf"),
    };
    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      if (path.includes("/content")) {
        return {
          slug: "page-1",
          version: 1,
          path: "index.html",
          mime_type: "text/html",
          size_bytes: 32,
          encoding: "utf-8",
          content: "<h1>Hello</h1>",
          sha256: "p1",
        };
      }
      return {};
    });

    const baseArtifact = {
      source: "published" as const,
      icon: null,
      summary: null,
      project: null,
      session_id: null,
      session_title: null,
      profile: "default",
      url: null,
      language: null,
      current_version: 1,
      version_count: 1,
      size_bytes: 1024,
      file_count: 1,
      created_at: "2026-12-28T00:00:00Z",
      updated_at: "2026-12-28T00:00:00Z",
    };

    // 1. PDF artifact inside ArtifactRenderer: single 另存为 / 在访达显示 / 在浏览器打开, NO duplicate 系统打开 or inner PDF toolbar.
    const pdfArtifact: ArtifactDetail = {
      ...baseArtifact,
      slug: "pdf-1",
      title: "季度PDF报告",
      kind: "pdf",
      entry_file: "report.pdf",
      file_path: "/tmp/report.pdf",
      versions: [{ version: 1, label: null, entry_file: "report.pdf", file_count: 1, size_bytes: 1024, sha256: "pdf1", created_at: "2026-12-28T00:00:00Z" }],
      current_files: [{ path: "report.pdf", mime_type: "application/pdf", size_bytes: 1024, sha256: "pdf1" }],
    };

    const { rerender, store, qc } = renderWithProviders(
      <ArtifactRenderer artifact={pdfArtifact} profile="default" />,
    );
    await screen.findByTestId("artifact-pdf-iframe");
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /在浏览器打开/ })).toBeNull();
    });
    expect(screen.getAllByRole("button", { name: "另存为" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "打开所在文件夹" })).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /系统打开/ })).toBeNull();
    expect(screen.queryByText(/PDF · Range 流式预览/)).toBeNull();

    // 2. Page artifact inside ArtifactRenderer: single 在浏览器打开, NO duplicate 在浏览器中打开, keeps viewport switcher.
    const pageArtifact: ArtifactDetail = {
      ...baseArtifact,
      slug: "page-1",
      title: "互动页面",
      kind: "page",
      entry_file: "index.html",
      file_path: "/tmp/index.html",
      versions: [{ version: 1, label: null, entry_file: "index.html", file_count: 1, size_bytes: 128, sha256: "p1", created_at: "2026-12-28T00:00:00Z" }],
      current_files: [{ path: "index.html", mime_type: "text/html", size_bytes: 128, sha256: "p1" }],
    };
    rerender(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <ArtifactRenderer artifact={pageArtifact} profile="default" />
          </MemoryRouter>
        </QueryClientProvider>
      </JotaiProvider>,
    );
    await screen.findByTestId("artifact-page-iframe");
    expect(screen.queryByRole("button", { name: /在浏览器.*打开/ })).toBeNull();
    expect(screen.getByRole("button", { name: /桌面/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /移动端 390px/ })).toBeTruthy();

    // 3. Image artifact inside ArtifactRenderer: single 另存为, keeps zoom & 全屏查看.
    const imgArtifact: ArtifactDetail = {
      ...baseArtifact,
      slug: "img-1",
      title: "架构示意图",
      kind: "image",
      entry_file: "diagram.png",
      file_path: "/tmp/diagram.png",
      versions: [{ version: 1, label: null, entry_file: "diagram.png", file_count: 1, size_bytes: 2048, sha256: "i1", created_at: "2026-12-28T00:00:00Z" }],
      current_files: [{ path: "diagram.png", mime_type: "image/png", size_bytes: 2048, sha256: "i1" }],
    };
    rerender(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <ArtifactRenderer artifact={imgArtifact} profile="default" />
          </MemoryRouter>
        </QueryClientProvider>
      </JotaiProvider>,
    );
    await screen.findByRole("button", { name: /全屏查看/ });
    expect(screen.getAllByRole("button", { name: "另存为" })).toHaveLength(1);
  });

  it("P2-4: opens the rendered HTML entry file (not a non-HTML sibling like style.css) when switching back to 预览 on a multi-file page", async () => {
    const openBrowserMock = vi.fn().mockResolvedValue(undefined);
    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(),
      grantArtifactPreview: vi.fn(async (input) => ({ ...SAMPLE_SANDBOX, ...input })),
      openArtifactInBrowser: openBrowserMock,
    };
    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      if (path.includes("path=style.css")) {
        return {
          slug: "multi-html",
          version: 1,
          path: "style.css",
          mime_type: "text/css",
          size_bytes: 16,
          encoding: "utf-8",
          content: "body { color: red; }",
          sha256: "css1",
        };
      }
      return {
        slug: "multi-html",
        version: 1,
        path: "doc.html",
        mime_type: "text/html",
        size_bytes: 32,
        encoding: "utf-8",
        content: "<h1>Doc</h1>",
        sha256: "html1",
      };
    });

    const multiPage: ArtifactDetail = {
      slug: "multi-html",
      title: "多文件网页",
      kind: "page",
      source: "published",
      icon: null,
      summary: null,
      project: null,
      session_id: null,
      session_title: null,
      profile: "default",
      entry_file: "doc.html",
      file_path: null,
      url: null,
      language: null,
      current_version: 1,
      version_count: 1,
      size_bytes: 48,
      file_count: 2,
      created_at: "2026-12-29T00:00:00Z",
      updated_at: "2026-12-29T00:00:00Z",
      versions: [{ version: 1, label: null, entry_file: "doc.html", file_count: 2, size_bytes: 48, sha256: "v1", created_at: "2026-12-29T00:00:00Z" }],
      current_files: [
        { path: "doc.html", mime_type: "text/html", size_bytes: 32, sha256: "html1" },
        { path: "style.css", mime_type: "text/css", size_bytes: 16, sha256: "css1" },
      ],
    };

    renderWithProviders(<ArtifactRenderer artifact={multiPage} profile="default" />);
    await screen.findByTestId("artifact-page-iframe");

    // Pick style.css (switches to 源码), then switch back to 预览 tab.
    fireEvent.click(screen.getByRole("button", { name: "style.css" }));
    expect(screen.getByRole("tab", { name: /源码/ }).getAttribute("aria-selected")).toBe("true");
    fireEvent.click(screen.getByRole("tab", { name: /预览/ }));
    const iframe = (await screen.findByTestId("artifact-page-iframe")) as HTMLIFrameElement;
    expect(iframe.src).toContain("/doc.html");

    expect(screen.queryByRole("button", { name: /在浏览器.*打开/ })).toBeNull();
    expect(openBrowserMock).not.toHaveBeenCalled();
  });

  it("P2-2: in non-sandbox / Gateway Webapp mode, switching back to 预览 after selecting style.css renders doc.html instead of raw CSS", async () => {
    window.__HERMES_RUNTIME__ = { platform: "web", connectionMode: "local", backendReady: true };
    delete window.hermesDesktop;

    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      if (path.includes("path=style.css")) {
        return {
          slug: "webapp-html",
          version: 1,
          path: "style.css",
          mime_type: "text/css",
          size_bytes: 20,
          encoding: "utf-8",
          content: "body { color: red; }",
          sha256: "css1",
        };
      }
      return {
        slug: "webapp-html",
        version: 1,
        path: "doc.html",
        mime_type: "text/html",
        size_bytes: 32,
        encoding: "utf-8",
        content: "<h1>Rendered HTML Entry</h1>",
        sha256: "html1",
      };
    });

    const multiPage: ArtifactDetail = {
      slug: "webapp-html",
      title: "Webapp 多文件页面",
      kind: "page",
      source: "published",
      icon: null,
      summary: null,
      project: null,
      session_id: null,
      session_title: null,
      profile: "default",
      entry_file: "doc.html",
      file_path: null,
      url: null,
      language: null,
      current_version: 1,
      version_count: 1,
      size_bytes: 52,
      file_count: 2,
      created_at: "2026-12-29T00:00:00Z",
      updated_at: "2026-12-29T00:00:00Z",
      versions: [{ version: 1, label: null, entry_file: "doc.html", file_count: 2, size_bytes: 52, sha256: "v1", created_at: "2026-12-29T00:00:00Z" }],
      current_files: [
        { path: "doc.html", mime_type: "text/html", size_bytes: 32, sha256: "html1" },
        { path: "style.css", mime_type: "text/css", size_bytes: 20, sha256: "css1" },
      ],
    };

    renderWithProviders(<ArtifactRenderer artifact={multiPage} profile="default" />);
    const initialIframe = (await screen.findByTestId("artifact-page-iframe")) as HTMLIFrameElement;
    expect(initialIframe.getAttribute("srcdoc")).toContain("Rendered HTML Entry");

    // Select style.css (switches to 源码), then switch back to 预览 -> iframe MUST render doc.html, NOT CSS!
    fireEvent.click(screen.getByRole("button", { name: "style.css" }));
    expect(await screen.findByText(/body \{ color: red; \}/)).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: /预览/ }));
    const backIframe = (await screen.findByTestId("artifact-page-iframe")) as HTMLIFrameElement;
    expect(backIframe.getAttribute("srcdoc")).toContain("Rendered HTML Entry");
    expect(backIframe.getAttribute("srcdoc")).not.toContain("body { color: red; }");
  });

  it("P2-05: formats artifact content load failures with formatOperationError instead of leaking raw HTTP 500 JSON", async () => {
    vi.mocked(fetchJSON).mockRejectedValueOnce(
      new Error('HTTP 500: {"error":"disk read failed"}'),
    );

    const artifact: ArtifactDetail = {
      slug: "broken-doc",
      title: "损坏报告",
      kind: "markdown",
      source: "published",
      icon: "doc",
      summary: null,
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
      size_bytes: 16,
      file_count: 1,
      created_at: "2026-12-31T00:00:00Z",
      updated_at: "2026-12-31T00:00:00Z",
      versions: [
        { version: 1, label: null, entry_file: "doc.md", file_count: 1, size_bytes: 16, sha256: "s1", created_at: "2026-12-31T00:00:00Z" },
      ],
      current_files: [
        { path: "doc.md", mime_type: "text/markdown", size_bytes: 16, sha256: "s1" },
      ],
    };

    renderWithProviders(<ArtifactRenderer artifact={artifact} profile="default" />);

    const errorEl = await screen.findByText(/读取产物内容失败：服务暂时不可用/);
    expect(errorEl).toBeTruthy();
    expect(document.body.textContent).not.toContain("HTTP 500");
    expect(document.body.textContent).not.toContain('{"error"');
  });
});
