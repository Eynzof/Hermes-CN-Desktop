// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PageRenderer } from "./page-renderer";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("PageRenderer one-click rich-text copy", () => {
  it("copies sanitized inline-styled rich HTML from htmlContent and reports success via onNotice", async () => {
    const written: Array<Record<string, Blob | Promise<Blob>>> = [];
    const write = vi.fn(async (items: Array<{ data: Record<string, Blob | Promise<Blob>> }>) => {
      for (const item of items) written.push(item.data);
    });
    class FakeClipboardItem {
      data: Record<string, Blob | Promise<Blob>>;
      constructor(data: Record<string, Blob | Promise<Blob>>) {
        this.data = data;
      }
    }
    vi.stubGlobal("ClipboardItem", FakeClipboardItem);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { write },
    });

    const onNotice = vi.fn();
    render(
      <PageRenderer
        title="公众号排版稿"
        entryFile="index.html"
        htmlContent={`<!doctype html><html><head><style>p{color:#222222;}</style></head><body><article><h1>标题</h1><p>　　第一段缩进&nbsp;&nbsp;保留</p><script>alert(1)</script></article></body></html>`}
        onNotice={onNotice}
      />,
    );

    const btn = screen.getByTestId("page-rich-copy-btn");
    expect(btn.textContent).toContain("复制富文本");

    await act(async () => {
      fireEvent.click(btn);
    });

    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    const htmlBlob = await Promise.resolve(written[0]!["text/html"]!);
    const htmlText = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ""));
      reader.onerror = () => reject(reader.error);
      reader.readAsText(htmlBlob);
    });
    expect(htmlText).toContain("　　第一段缩进&nbsp;&nbsp;保留");
    expect(htmlText).not.toContain("<script");
    expect(onNotice).toHaveBeenCalledWith("ok", expect.stringContaining("已复制富文本"));
  });

  it("P1-1: never reads arbitrary local absolute file paths embedded in artifact HTML and reports missingImages", async () => {
    const readFileDataUrl = vi.fn(async () => "data:image/png;base64,AAAA");
    (window as unknown as { hermesDesktop?: { readFileDataUrl: typeof readFileDataUrl } }).hermesDesktop = {
      readFileDataUrl,
    };
    const written: Array<Record<string, Blob | Promise<Blob>>> = [];
    const write = vi.fn(async (items: Array<{ data: Record<string, Blob | Promise<Blob>> }>) => {
      for (const item of items) written.push(item.data);
    });
    class FakeClipboardItem {
      data: Record<string, Blob | Promise<Blob>>;
      constructor(data: Record<string, Blob | Promise<Blob>>) { this.data = data; }
    }
    vi.stubGlobal("ClipboardItem", FakeClipboardItem);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { write } });

    const onNotice = vi.fn();
    render(
      <PageRenderer
        title="含越权本地图页面"
        slug="demo-page"
        version={1}
        entryFile="index.html"
        htmlContent={`<article><p>正文</p><img src="/Users/victim/Desktop/secret.png" alt="秘密"></article>`}
        onNotice={onNotice}
      />,
    );

    await act(async () => {
      fireEvent.click(screen.getByTestId("page-rich-copy-btn"));
    });
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(readFileDataUrl).not.toHaveBeenCalled();
    expect(onNotice).toHaveBeenCalledWith("ok", expect.stringContaining("1 张图片未能内联"));
    delete (window as unknown as { hermesDesktop?: unknown }).hermesDesktop;
  });

  it("P2-3: cancels in-flight rich copy when htmlContent updates in place under the same identityKey", async () => {
    const artifactsMod = await import("@/hooks/use-artifacts");
    let resolveHtml!: (val: { slug: string; version: number; path: string; mime_type: string; encoding: "utf-8"; content: string; size_bytes: number; sha256: string }) => void;
    vi.spyOn(artifactsMod, "getArtifactContent").mockImplementation(
      () => new Promise((r) => { resolveHtml = r; }),
    );
    const write = vi.fn(async () => {});
    class FakeClipboardItem {
      data: Record<string, unknown>;
      constructor(data: Record<string, unknown>) { this.data = data; }
    }
    vi.stubGlobal("ClipboardItem", FakeClipboardItem);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { write } });

    const sandbox = {
      baseUrl: "http://127.0.0.1:43210",
      nonce: "0123456789abcdef0123456789abcdef",
      pureOffline: true,
    };
    const { rerender } = render(
      <PageRenderer
        title="原稿"
        slug="p1"
        version={1}
        entryFile="index.html"
        htmlContent={null}
        sandboxInfo={sandbox}
      />,
    );
    fireEvent.click(screen.getByTestId("page-rich-copy-btn"));
    await waitFor(() => expect(resolveHtml).toBeTypeOf("function"));

    // Same slug/version/entryFile, updated htmlContent in place -> must cancel stale in-flight copy!
    rerender(
      <PageRenderer
        title="原稿"
        slug="p1"
        version={1}
        entryFile="index.html"
        htmlContent="<article><p>已更新内容</p></article>"
        sandboxInfo={sandbox}
      />,
    );
    resolveHtml({
      slug: "p1",
      version: 1,
      path: "index.html",
      mime_type: "text/html",
      encoding: "utf-8",
      content: "<article><p>旧版本内容</p></article>",
      size_bytes: 30,
      sha256: "abc",
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(write).not.toHaveBeenCalled();
  });

  it("P1-6: applies the single 15s deadline across initial getArtifactContent fetch in PageRenderer", async () => {
    vi.useFakeTimers();
    const artifactsMod = await import("@/hooks/use-artifacts");
    vi.spyOn(artifactsMod, "getArtifactContent").mockImplementation(
      () => new Promise(() => {}),
    );
    const onNotice = vi.fn();
    try {
      render(
        <PageRenderer
          title="超时页"
          slug="p-timeout"
          version={1}
          entryFile="index.html"
          htmlContent={null}
          sandboxInfo={{
            baseUrl: "http://127.0.0.1:43210",
            nonce: "fedcba9876543210fedcba9876543210",
            pureOffline: true,
          }}
          onNotice={onNotice}
        />,
      );
      fireEvent.click(screen.getByTestId("page-rich-copy-btn"));
      await act(async () => {
        vi.advanceTimersByTime(15_100);
        await Promise.resolve();
      });
      expect(onNotice).toHaveBeenCalledWith("error", expect.stringContaining("超时"));
    } finally {
      vi.useRealTimers();
    }
  });
});
