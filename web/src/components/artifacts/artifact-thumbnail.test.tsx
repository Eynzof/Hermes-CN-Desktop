// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider as JotaiProvider } from "jotai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_THEME_CONFIG, themeAtom, type ThemeVariant } from "@hermes/shared-ui";
import type { ArtifactSandboxInfo, ArtifactSummary } from "@hermes/protocol";

vi.mock("@/lib/transport", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/transport")>();
  return {
    ...actual,
    fetchJSON: vi.fn(),
  };
});

import { activeProfileAtom } from "@/stores/ui";
import {
  __resetSessionProfilesForTests,
  setExplicitProfileRouting,
} from "@/lib/session-profile";
import { fetchJSON } from "@/lib/transport";
import { ArtifactThumbnail } from "./artifact-thumbnail";
import {
  extractLinkPreviewMeta,
  extractSlideCoverPreview,
  findBundleVisualFile,
  formatCardMetaParts,
  parseMarkdownPreviewBlocks,
  resetThumbnailConcurrencyForTests,
  resolveCardSummaryFallback,
  resolveCodeLanguageLabel,
  runWithThumbnailConcurrency,
  tokenizeCodeLine,
} from "./artifact-thumbnail-utils";

const SAMPLE_SANDBOX: ArtifactSandboxInfo = {
  baseUrl: "http://127.0.0.1:45678",
  nonce: "0123456789abcdef0123456789abcdef",
  profile: "default",
  pureOffline: false,
};

function makeSummary(overrides: Partial<ArtifactSummary>): ArtifactSummary {
  return {
    slug: "sample-item",
    title: "示例产物",
    kind: "markdown",
    source: "published",
    icon: null,
    summary: "示例摘要说明",
    project: "hermes-v107",
    session_id: "sess-1",
    session_title: "测试会话",
    profile: "default",
    entry_file: "doc.md",
    file_path: null,
    url: null,
    language: null,
    current_version: 2,
    version_count: 2,
    size_bytes: 2048,
    file_count: 1,
    created_at: "2026-12-27T02:00:00Z",
    updated_at: "2026-12-27T03:46:00Z",
    ...overrides,
  };
}

function renderThumb(
  item: ArtifactSummary,
  options?: { sandboxInfo?: ArtifactSandboxInfo | null; theme?: ThemeVariant; profile?: string | null; activeProfile?: string },
) {
  const store = createStore();
  if (options?.theme) {
    store.set(themeAtom, { ...DEFAULT_THEME_CONFIG, theme: options.theme });
  }
  if (options?.activeProfile) {
    store.set(activeProfileAtom, options.activeProfile);
  }
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <JotaiProvider store={store}>
      <QueryClientProvider client={qc}>
        <ArtifactThumbnail item={item} profile={options?.profile} sandboxInfo={options?.sandboxInfo ? { ...options.sandboxInfo, slug: item.slug, version: item.current_version } : null} />
      </QueryClientProvider>
    </JotaiProvider>,
  );
}

const OriginalIntersectionObserver = globalThis.IntersectionObserver;

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  resetThumbnailConcurrencyForTests();
  __resetSessionProfilesForTests();
  globalThis.IntersectionObserver = OriginalIntersectionObserver;
});

describe("artifact-thumbnail-utils", () => {
  it("parses markdown preview blocks while skipping frontmatter and stripping inline syntax", () => {
    const md = [
      "---",
      "title: Meta Title",
      "---",
      "# 年度技术报告",
      "## 核心指标",
      "- **吞吐量**提升至 `12,400 RPS`",
      "> 关键结论见 [详情页](https://example.com)",
      "```ts",
      "const ok = true;",
      "```",
      "正文摘要内容。",
    ].join("\n");

    const blocks = parseMarkdownPreviewBlocks(md);
    expect(blocks.map((b) => [b.kind, b.text])).toEqual([
      ["h1", "年度技术报告"],
      ["h2", "核心指标"],
      ["bullet", "吞吐量提升至 12,400 RPS"],
      ["quote", "关键结论见 详情页"],
      ["code", "const ok = true;"],
      ["paragraph", "正文摘要内容。"],
    ]);
  });

  it("extracts slide 1 cover metadata and total slide count", () => {
    const deck = [
      "# Hermes v1.0.7 发布概览",
      "",
      "现代克制小圆角与视觉缩略图画廊",
      "",
      "- 全局圆角阶梯",
      "- 全格式真缩略图",
      "",
      "---",
      "",
      "## 第二页",
      "",
      "---",
      "",
      "## 第三页",
      "",
      "---",
      "",
      "## 第四页",
    ].join("\n");

    const cover = extractSlideCoverPreview(deck, "回退标题");
    expect(cover.slideCount).toBe(4);
    expect(cover.isCover).toBe(true);
    expect(cover.title).toBe("Hermes v1.0.7 发布概览");
    expect(cover.subtitle).toBe("现代克制小圆角与视觉缩略图画廊");
    expect(cover.bullets).toEqual(["全局圆角阶梯", "全格式真缩略图"]);
  });

  it("resolves code language badges and tokenizes syntax lines", () => {
    expect(resolveCodeLanguageLabel("typescript", "app.ts")).toBe("TS");
    expect(resolveCodeLanguageLabel(null, "script.py")).toBe("PY");
    expect(resolveCodeLanguageLabel(null, "main.rs")).toBe("RS");

    const tokens = tokenizeCodeLine('export const count = 42; // total');
    expect(tokens.some((t) => t.kind === "keyword" && t.text === "export")).toBe(true);
    expect(tokens.some((t) => t.kind === "number" && t.text === "42")).toBe(true);
    expect(tokens.some((t) => t.kind === "comment" && t.text.includes("total"))).toBe(true);
  });

  it("prefers raster image over svg in files bundles and falls back to summary helpers", () => {
    const picked = findBundleVisualFile([
      { path: "asset.json", mime_type: "application/json", size_bytes: 100, sha256: "a" },
      { path: "logo.svg", mime_type: "image/svg+xml", size_bytes: 200, sha256: "b" },
      { path: "cover.png", mime_type: "image/png", size_bytes: 300, sha256: "c" },
    ]);
    expect(picked?.kind).toBe("image");
    expect(picked?.file.path).toBe("cover.png");

    const svgOnly = findBundleVisualFile([
      { path: "logo.svg", mime_type: "image/svg+xml", size_bytes: 200, sha256: "b" },
    ]);
    expect(svgOnly?.kind).toBe("svg");

    const linkMeta = extractLinkPreviewMeta("https://www.hermesagent.org.cn/enterprise?ref=app");
    expect(linkMeta.host).toBe("hermesagent.org.cn");
    expect(linkMeta.path).toBe("/enterprise?ref=app");
    expect(linkMeta.initial).toBe("H");

    expect(
      resolveCardSummaryFallback(makeSummary({ summary: null, kind: "files", file_count: 5, entry_file: "asset.json" })),
    ).toBe("5 个文件 · asset.json");

    const metaParts = formatCardMetaParts(makeSummary({ current_version: 3, project: "hermes-v107" }));
    expect(metaParts[0]).toBe("v3");
    expect(metaParts[2]).toBe("hermes-v107");
  });

  it("caps concurrent thumbnail tasks and cancels queued tasks on abort", async () => {
    let active = 0;
    let peak = 0;
    const resolvers: Array<() => void> = [];

    const makeTask = () =>
      runWithThumbnailConcurrency(
        () =>
          new Promise<string>((resolve) => {
            active += 1;
            peak = Math.max(peak, active);
            resolvers.push(() => {
              active -= 1;
              resolve("ok");
            });
          }),
        undefined,
        2,
      );

    const p1 = makeTask();
    const p2 = makeTask();
    const ac = new AbortController();
    const p3 = runWithThumbnailConcurrency(() => Promise.resolve("aborted"), ac.signal, 2);
    const p4 = makeTask();

    expect(peak).toBe(2);
    ac.abort();
    await expect(p3).rejects.toThrow();

    while (resolvers.length > 0) {
      resolvers.shift()?.();
      await Promise.resolve();
    }

    await expect(Promise.all([p1, p2, p4])).resolves.toEqual(["ok", "ok", "ok"]);
    expect(peak).toBe(2);
  });
});

describe("ArtifactThumbnail multi-format visual renderers", () => {
  it("renders scaled sandboxed iframe for page artifacts (sandbox URL and srcDoc fallback)", async () => {
    const pageItem = makeSummary({
      slug: "kpi-board",
      title: "季度营收看板",
      kind: "page",
      entry_file: "index.html",
    });

    renderThumb(pageItem, { sandboxInfo: SAMPLE_SANDBOX, theme: "dark-modern" });

    const iframe = await screen.findByTestId("artifact-thumb-page-iframe");
    expect(iframe.getAttribute("sandbox")).toBe("allow-scripts");
    expect(iframe.getAttribute("sandbox")).not.toContain("allow-same-origin");
    expect(iframe.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(iframe.getAttribute("width")).toBe("960");
    expect(iframe.getAttribute("height")).toBe("600");
    expect((iframe as HTMLIFrameElement).src).toContain("/p/0123456789abcdef0123456789abcdef/index.html");
    expect(iframe.getAttribute("style")).toContain("scale(");

    cleanup();

    vi.mocked(fetchJSON).mockResolvedValueOnce({
      slug: "kpi-board",
      version: 2,
      path: "index.html",
      mime_type: "text/html",
      size_bytes: 120,
      encoding: "utf-8",
      content: "<html><body><h1>KPI 98.6%</h1></body></html>",
      sha256: "abc",
    });

    renderThumb(pageItem, { sandboxInfo: null, theme: "light-modern" });
    const inlineIframe = await screen.findByTestId("artifact-thumb-page-iframe");
    expect(inlineIframe.getAttribute("srcdoc")).toContain("KPI 98.6%");
    expect(inlineIframe.getAttribute("srcdoc")).toContain("data-hermes-theme-bridge");
  });

  it("renders miniature slides cover with page count badge", async () => {
    vi.mocked(fetchJSON).mockResolvedValueOnce({
      slug: "q4-deck",
      version: 1,
      path: "slides.md",
      mime_type: "text/markdown",
      size_bytes: 256,
      encoding: "utf-8",
      content: "# Q4 战略复盘\n\n核心增长路径\n\n---\n\n## 指标\n\n---\n\n## 展望\n\n---\n\n## Q&A",
      sha256: "s1",
    });

    renderThumb(makeSummary({ slug: "q4-deck", title: "Q4 复盘", kind: "slides", entry_file: "slides.md", current_version: 1 }));

    const stage = await screen.findByTestId("artifact-thumb-slides");
    expect(stage.textContent).toContain("Q4 战略复盘");
    expect(stage.textContent).toContain("核心增长路径");
    expect(screen.getByTestId("artifact-thumb-slides-count").textContent).toBe("4 页");
  });

  it("renders miniature A4 paper sheet for markdown documents", async () => {
    vi.mocked(fetchJSON).mockResolvedValueOnce({
      slug: "arch-doc",
      version: 1,
      path: "doc.md",
      mime_type: "text/markdown",
      size_bytes: 256,
      encoding: "utf-8",
      content: "# 系统架构说明\n\n## 数据流\n\n- 双向事件流\n- 增量缓存",
      sha256: "m1",
    });

    renderThumb(makeSummary({ slug: "arch-doc", title: "架构文档", kind: "markdown", current_version: 1 }));

    await waitFor(() => {
      const stage = screen.getByTestId("artifact-thumb-markdown");
      expect(stage.textContent).toContain("系统架构说明");
      expect(stage.textContent).toContain("双向事件流");
    });
  });

  it("renders DOMPurify-sanitized SVG thumbnail", async () => {
    vi.mocked(fetchJSON).mockResolvedValueOnce({
      slug: "arch-svg",
      version: 1,
      path: "diagram.svg",
      mime_type: "image/svg+xml",
      size_bytes: 180,
      encoding: "utf-8",
      content: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80" onload="evil()"><script>alert(1)</script><rect width="60" height="60" /></svg>',
      sha256: "v1",
    });

    renderThumb(makeSummary({ slug: "arch-svg", title: "矢量架构图", kind: "svg", entry_file: "diagram.svg", current_version: 1 }));

    const svgStage = await screen.findByTestId("artifact-thumb-svg");
    expect(svgStage.querySelector("script")).toBeNull();
    expect(svgStage.querySelector("rect")).not.toBeNull();
  });

  it("renders code miniature with syntax tokens and language badge", async () => {
    vi.mocked(fetchJSON).mockResolvedValueOnce({
      slug: "worker-rs",
      version: 1,
      path: "worker.rs",
      mime_type: "text/plain",
      size_bytes: 180,
      encoding: "utf-8",
      content: "// Worker entry\npub fn run_job(limit: usize) -> bool {\n  limit > 0\n}",
      sha256: "c1",
    });

    renderThumb(
      makeSummary({
        slug: "worker-rs",
        title: "任务调度器",
        kind: "code",
        entry_file: "worker.rs",
        language: "rust",
        current_version: 1,
      }),
    );

    expect(screen.getByTestId("artifact-thumb-code-lang").textContent).toBe("RS");
    await waitFor(() => {
      expect(screen.getByTestId("artifact-thumb-code").textContent).toContain("run_job");
    });
  });

  it("renders image preview for files bundles containing images, and file manifest otherwise", async () => {
    vi.mocked(fetchJSON).mockResolvedValueOnce({
      ...makeSummary({ slug: "pack-img", title: "视觉素材包", kind: "files", file_count: 3, entry_file: "asset.json" }),
      versions: [],
      current_files: [
        { path: "asset.json", mime_type: "application/json", size_bytes: 120, sha256: "a" },
        { path: "hero.png", mime_type: "image/png", size_bytes: 4096, sha256: "b" },
        { path: "readme.md", mime_type: "text/markdown", size_bytes: 320, sha256: "c" },
      ],
    });

    renderThumb(
      makeSummary({ slug: "pack-img", title: "视觉素材包", kind: "files", file_count: 3, entry_file: "asset.json" }),
      { sandboxInfo: SAMPLE_SANDBOX },
    );

    const imgFiles = await screen.findByTestId("artifact-thumb-files-image");
    expect(imgFiles.querySelector("img")?.getAttribute("src")).toContain("hero.png");
    expect(imgFiles.textContent).toContain("3 个文件");

    cleanup();

    vi.mocked(fetchJSON).mockResolvedValueOnce({
      ...makeSummary({ slug: "pack-docs", title: "合同资料包", kind: "files", file_count: 2, entry_file: "asset.json" }),
      versions: [],
      current_files: [
        { path: "contract.md", mime_type: "text/markdown", size_bytes: 1024, sha256: "a" },
        { path: "budget.csv", mime_type: "text/csv", size_bytes: 2048, sha256: "b" },
      ],
    });

    renderThumb(
      makeSummary({ slug: "pack-docs", title: "合同资料包", kind: "files", file_count: 2, entry_file: "asset.json" }),
    );

    await waitFor(() => {
      const manifest = screen.getByTestId("artifact-thumb-files");
      expect(manifest.textContent).toContain("contract.md");
      expect(manifest.textContent).toContain("budget.csv");
      expect(manifest.textContent).toContain("2 个文件");
    });
  });

  it("renders image, pdf, and link visual thumbnail stages", () => {
    renderThumb(
      makeSummary({ slug: "pic-1", title: "设计稿", kind: "image", entry_file: "shot.png" }),
      { sandboxInfo: SAMPLE_SANDBOX },
    );
    expect(screen.getByTestId("artifact-thumb-image").querySelector("img")?.getAttribute("src")).toContain("shot.png");

    cleanup();

    renderThumb(
      makeSummary({ slug: "spec-pdf", title: "产品白皮书", kind: "pdf", entry_file: "whitepaper.pdf", size_bytes: 51200 }),
    );
    const pdfStage = screen.getByTestId("artifact-thumb-pdf");
    expect(pdfStage.textContent).toContain("PDF");
    expect(pdfStage.textContent).toContain("whitepaper.pdf");

    cleanup();

    renderThumb(
      makeSummary({
        slug: "doc-link",
        title: "企业服务说明",
        kind: "link",
        url: "https://hermesagent.org.cn/enterprise",
        summary: "私有化部署与商业授权",
      }),
    );
    const linkStage = screen.getByTestId("artifact-thumb-link");
    expect(linkStage.textContent).toContain("hermesagent.org.cn");
    expect(linkStage.textContent).toContain("/enterprise");
  });

  it("defers content fetch until IntersectionObserver reports card near viewport", async () => {
    let observerCallback: IntersectionObserverCallback | null = null;
    class MockIntersectionObserver {
      constructor(cb: IntersectionObserverCallback) {
        observerCallback = cb;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
      root = null;
      rootMargin = "200px";
      thresholds = [0];
    }
    globalThis.IntersectionObserver = MockIntersectionObserver as unknown as typeof IntersectionObserver;

    vi.mocked(fetchJSON).mockResolvedValueOnce({
      slug: "lazy-doc",
      version: 1,
      path: "doc.md",
      mime_type: "text/markdown",
      size_bytes: 64,
      encoding: "utf-8",
      content: "# 懒加载文档标题",
      sha256: "l1",
    });

    renderThumb(makeSummary({ slug: "lazy-doc", title: "懒加载文档", kind: "markdown", current_version: 1 }));

    // Before intersecting, content API must NOT be called.
    expect(fetchJSON).not.toHaveBeenCalled();
    expect(screen.getByTestId("artifact-thumbnail-stage").getAttribute("data-in-view")).toBe("false");

    // Simulate entering viewport.
    act(() => {
      observerCallback?.(
        [{ isIntersecting: true, intersectionRatio: 1 } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      );
    });

    await waitFor(() => {
      expect(fetchJSON).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId("artifact-thumb-markdown").textContent).toContain("懒加载文档标题");
    });
  });

  it("routes cross-profile thumbnails to the queried profile and masks active-profile desktop sandbox", async () => {
    setExplicitProfileRouting(true);
    const requestedPaths: string[] = [];
    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      requestedPaths.push(path);
      if (path.includes("/versions/2/content") && path.includes("index.html")) {
        return {
          slug: "same",
          version: 2,
          path: "index.html",
          mime_type: "text/html",
          size_bytes: 40,
          encoding: "utf-8",
          content: "<!DOCTYPE html><html><body><h1>COPY PAGE</h1></body></html>",
          sha256: "copy-html",
        };
      }
      if (path.includes("/versions/2/content") && path.includes("app.ts")) {
        return {
          slug: "same-code",
          version: 2,
          path: "app.ts",
          mime_type: "text/typescript",
          size_bytes: 32,
          encoding: "utf-8",
          content: "export const source = 'copy-profile';",
          sha256: "copy-code",
        };
      }
      if (path.startsWith("/api/artifacts/same-bundle")) {
        return {
          slug: "same-bundle",
          title: "克隆资产包",
          kind: "files",
          source: "published",
          icon: "files",
          summary: null,
          project: null,
          session_id: "sess-copy",
          session_title: "克隆会话",
          profile: "origin", // cloned manifest still points to origin!
          entry_file: "asset.json",
          file_path: null,
          url: null,
          language: null,
          current_version: 2,
          version_count: 2,
          size_bytes: 128,
          file_count: 2,
          created_at: "2026-12-28T00:00:00Z",
          updated_at: "2026-12-28T00:00:00Z",
          versions: [],
          current_files: [
            { path: "cover.png", mime_type: "image/png", size_bytes: 64, sha256: "img" },
          ],
        };
      }
      return {};
    });

    // 1) Page thumbnail: activeProfile is "origin", viewing cloned "copy" (manifest says "origin").
    // Must NOT use origin's SAMPLE_SANDBOX iframe src; must fetch content with ?profile=copy.
    const pageView = renderThumb(
      makeSummary({ slug: "same", kind: "page", entry_file: "index.html", profile: "origin" }),
      { activeProfile: "origin", profile: "copy", sandboxInfo: SAMPLE_SANDBOX },
    );
    const iframe = (await screen.findByTestId("artifact-thumb-page-iframe")) as HTMLIFrameElement;
    expect(iframe.getAttribute("src")).toBeNull();
    expect(iframe.getAttribute("srcdoc")).toContain("COPY PAGE");
    expect(requestedPaths.some((p) => p === "/api/artifacts/same/versions/2/content?path=index.html&profile=copy")).toBe(true);
    pageView.unmount();

    // 2) Code thumbnail: fetches ?profile=copy.
    const codeView = renderThumb(
      makeSummary({ slug: "same-code", kind: "code", entry_file: "app.ts", language: "ts", profile: "origin" }),
      { activeProfile: "origin", profile: "copy" },
    );
    await waitFor(() => {
      expect(screen.getByTestId("artifact-thumb-code").textContent).toContain("copy-profile");
    });
    expect(requestedPaths.some((p) => p === "/api/artifacts/same-code/versions/2/content?path=app.ts&profile=copy")).toBe(true);
    codeView.unmount();

    // 3) Image thumbnail: builds REST file URL with ?profile=copy and ignores origin's SAMPLE_SANDBOX.
    const imgView = renderThumb(
      makeSummary({ slug: "same-img", kind: "image", entry_file: "photo.png", profile: "origin" }),
      { activeProfile: "origin", profile: "copy", sandboxInfo: SAMPLE_SANDBOX },
    );
    const img = screen.getByTestId("artifact-thumb-image").querySelector("img") as HTMLImageElement;
    expect(img.getAttribute("src")).toBe("/api/artifacts/same-img/versions/2/files/photo.png?profile=copy");
    imgView.unmount();

    // 4) Files bundle thumbnail: fetches detail & image URL with ?profile=copy.
    renderThumb(
      makeSummary({ slug: "same-bundle", kind: "files", entry_file: "asset.json", profile: "origin" }),
      { activeProfile: "origin", profile: "copy", sandboxInfo: SAMPLE_SANDBOX },
    );
    const bundleImgWrap = await screen.findByTestId("artifact-thumb-files-image");
    const bundleImg = bundleImgWrap.querySelector("img") as HTMLImageElement;
    expect(bundleImg.getAttribute("src")).toBe("/api/artifacts/same-bundle/versions/2/files/cover.png?profile=copy");
    expect(requestedPaths.some((p) => p === "/api/artifacts/same-bundle?profile=copy")).toBe(true);
    expect(requestedPaths.some((p) => p.includes("profile=origin"))).toBe(false);
  });
});
