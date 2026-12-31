// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  __resetDesktopPreviewBridgeForTests,
  __setPreviewInvokeForTests,
} from "@/lib/desktop-preview-bridge";
import { PAGE_VIEWPORT_STORAGE_KEY, PageRenderer } from "./page-renderer";

afterEach(() => {
  cleanup();
  window.localStorage.removeItem(PAGE_VIEWPORT_STORAGE_KEY);
  __resetDesktopPreviewBridgeForTests();
  delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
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
    const readMediaDataUrl = vi.fn(async () => "data:image/png;base64,AAAA");
    (window as unknown as { hermesDesktop?: { readMediaDataUrl: typeof readMediaDataUrl } }).hermesDesktop = {
      readMediaDataUrl,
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
    expect(readMediaDataUrl).not.toHaveBeenCalled();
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
      profile: "default", slug: "p1", version: 1,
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
            profile: "default", slug: "p-timeout", version: 1,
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

describe("PageRenderer H279b canvas controls (viewports, fullscreen, console errors, snapshot, JSX)", () => {
  it("persists 3-tier viewport selection (Desktop / Tablet 768px / Mobile 390px) to localStorage and keeps iframe border: 0", () => {
    const first = render(
      <PageRenderer
        title="视口测试"
        entryFile="index.html"
        htmlContent="<!doctype html><html><body><p>ok</p></body></html>"
      />,
    );

    const iframe = screen.getByTestId("artifact-page-iframe") as HTMLIFrameElement;
    expect(iframe.getAttribute("data-viewport")).toBe("desktop");
    expect(iframe.style.border).toMatch(/^0(?:px)?$/);

    fireEvent.click(screen.getByRole("button", { name: /平板 768px/ }));
    expect(iframe.getAttribute("data-viewport")).toBe("tablet");
    expect(window.localStorage.getItem(PAGE_VIEWPORT_STORAGE_KEY)).toBe("tablet");

    fireEvent.click(screen.getByRole("button", { name: /移动端 390px/ }));
    expect(iframe.getAttribute("data-viewport")).toBe("mobile");
    expect(window.localStorage.getItem(PAGE_VIEWPORT_STORAGE_KEY)).toBe("mobile");
    first.unmount();

    // Remounting restores persisted mobile viewport
    render(
      <PageRenderer
        title="视口恢复"
        entryFile="index.html"
        htmlContent="<!doctype html><html><body><p>ok</p></body></html>"
      />,
    );
    expect(screen.getByTestId("artifact-page-iframe").getAttribute("data-viewport")).toBe("mobile");
  });

  it("toggles fullscreen mode and exits on Escape", () => {
    render(
      <PageRenderer
        title="全屏测试"
        entryFile="index.html"
        htmlContent="<!doctype html><html><body><p>ok</p></body></html>"
      />,
    );

    const root = screen.getByTestId("page-renderer-root");
    expect(root.getAttribute("data-fullscreen")).toBeNull();

    fireEvent.click(screen.getByTestId("page-fullscreen-btn"));
    expect(root.getAttribute("data-fullscreen")).toBe("true");

    // P2-4: sibling capture listener on window must NOT receive Escape while exiting fullscreen
    const siblingEscape = vi.fn();
    window.addEventListener("keydown", siblingEscape, true);
    try {
      fireEvent.keyDown(window, { key: "Escape" });
      expect(root.getAttribute("data-fullscreen")).toBeNull();
      expect(siblingEscape).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("keydown", siblingEscape, true);
    }
  });

  it("only accepts console error messages whose event.source strictly equals iframe.contentWindow", () => {
    render(
      <PageRenderer
        title="控制台校验"
        entryFile="index.html"
        htmlContent="<!doctype html><html><body><p>ok</p></body></html>"
      />,
    );

    const iframe = screen.getByTestId("artifact-page-iframe") as HTMLIFrameElement;
    const realWin = { postMessage: vi.fn() } as unknown as Window;
    const fakeWin = { postMessage: vi.fn() } as unknown as Window;
    Object.defineProperty(iframe, "contentWindow", {
      configurable: true,
      value: realWin,
    });

    // Spoofed message from another source MUST be ignored!
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          source: fakeWin,
          data: {
            type: "hermes:sandbox-console",
            level: "error",
            source: "console.error",
            message: "spoofed error",
          },
        }),
      );
    });
    expect(screen.queryByTestId("page-console-bar")).toBeNull();

    // Legitimate message from iframe.contentWindow is recorded and expandable
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          source: realWin,
          data: {
            type: "hermes:sandbox-console",
            level: "error",
            source: "onerror",
            message: "ReferenceError: foo is not defined",
          },
        }),
      );
    });

    const bar = screen.getByTestId("page-console-bar");
    expect(bar.textContent).toContain("控制台报错");
    expect(bar.textContent).toContain("1");

    // Expand collapsible error log
    fireEvent.click(screen.getByTestId("page-console-toggle"));
    expect(screen.getByText(/ReferenceError: foo is not defined/)).toBeTruthy();

    // Clear logs hides bar
    fireEvent.click(screen.getByRole("button", { name: "清空" }));
    expect(screen.queryByTestId("page-console-bar")).toBeNull();
  });

  it("captures preview snapshot via desktopPreviewBridge and supports clipboard copy & PNG download", async () => {
    (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
    const mockInvoke = vi.fn(async (cmd: string) => {
      if (cmd === "capture_preview_snapshot") {
        return { pngBase64: "iVBORw0KGgo=", width: 500, height: 320 };
      }
      return null;
    });
    __setPreviewInvokeForTests(mockInvoke);

    const write = vi.fn(async () => {});
    class FakeClipboardItem {
      data: Record<string, Blob | Promise<Blob>>;
      constructor(data: Record<string, Blob | Promise<Blob>>) {
        this.data = data;
      }
    }
    vi.stubGlobal("ClipboardItem", FakeClipboardItem);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { write } });

    const saveArtifactExport = vi.fn(async () => "/tmp/snapshot.png");
    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(),
      saveArtifactExport,
    };

    const onNotice = vi.fn();
    render(
      <PageRenderer
        title="截图测试页"
        entryFile="index.html"
        htmlContent="<!doctype html><html><body><p>ok</p></body></html>"
        onNotice={onNotice}
      />,
    );

    const iframe = screen.getByTestId("artifact-page-iframe") as HTMLIFrameElement;
    vi.spyOn(iframe, "getBoundingClientRect").mockReturnValue(
      new DOMRect(100, 80, 500, 320),
    );

    fireEvent.click(screen.getByTestId("page-snapshot-btn"));

    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith("capture_preview_snapshot", {
        input: expect.objectContaining({
          x: 100,
          y: 80,
          width: 500,
          height: 320,
        }),
      });
    });

    await waitFor(() => {
      expect(write).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId("page-snapshot-save-btn")).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId("page-snapshot-save-btn"));
    await waitFor(() => {
      expect(saveArtifactExport).toHaveBeenCalledWith(expect.stringMatching(/\.png$/), "iVBORw0KGgo=");
    });
  });

  it("compiles JSX/TSX entries lazily via jsx-sandbox-compiler into a CSP-hardened iframe", async () => {
    render(
      <PageRenderer
        title="互动计数器"
        entryFile="component.tsx"
        htmlContent={`import React, { useState } from "react";
export default function Counter() {
  const [n, setN] = useState(0);
  return <button onClick={() => setN(n + 1)}>{n}</button>;
}`}
      />,
    );

    const iframe = (await screen.findByTestId("artifact-page-iframe")) as HTMLIFrameElement;
    const srcDoc = iframe.getAttribute("srcdoc") ?? "";
    expect(srcDoc.startsWith('<!doctype html><meta http-equiv="Content-Security-Policy"')).toBe(true);
    expect(srcDoc).toContain("connect-src 'none'");
    expect(iframe.getAttribute("sandbox")).toBe("allow-scripts allow-forms");
  });

  it("H281b: keeps viewport segBtn font-weight invariant on active toggle and respects artifacts.module.css <= 1060 line ratchet", () => {
    const css = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/artifacts/artifacts.module.css"),
      "utf8",
    );
    expect(css.split("\n").length).toBeLessThanOrEqual(1060);
    const activeMatch = css.match(/\.segBtn\[data-active="true"\]\s*\{([^}]*)\}/);
    expect(activeMatch).not.toBeNull();
    expect(activeMatch![1]).not.toMatch(/font-weight\s*:/);
    expect(css).toMatch(/\.segBtn\s*\{[^}]*font-weight:\s*500;/s);
  });
});

it("renders compiled desktop JSX through an opaque shell and sends it once to the current frame", async () => {
  const baseUrl = "http://127.0.0.1:45678";
  render(<PageRenderer title="计数器" entryFile="counter.jsx" sandboxInfo={{ baseUrl, pureOffline: true }}
    htmlContent="export default function Counter(){return <button>OK</button>}" />);
  const frame = (await screen.findByTestId("artifact-page-iframe")) as HTMLIFrameElement;
  expect(frame.getAttribute("src")).toBe(baseUrl + "/inline.html");
  expect(frame.hasAttribute("srcdoc")).toBe(false);
  expect(frame.getAttribute("sandbox")).toBe("allow-scripts allow-forms");
  const send = vi.fn();
  const ready = (source: Window | null) => {
    const event = new MessageEvent("message", { source, origin: "null", data: { type: "hermes:inline-ready" } });
    Object.defineProperty(event, "ports", { value: [{ postMessage: send, close: vi.fn() }] });
    window.dispatchEvent(event);
  };
  ready(window);
  expect(send).not.toHaveBeenCalled();
  ready(frame.contentWindow);
  ready(frame.contentWindow);
  expect(send).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("connect-src 'none'"));
});

it("obtains the desktop shell for a persisted JSX page while the artifact grant is unavailable", async () => {
  const previous = window.hermesDesktop;
  let finish!: (value: { baseUrl: string; pureOffline: boolean }) => void;
  const pending = new Promise<{ baseUrl: string; pureOffline: boolean }>((resolve) => { finish = resolve; });
  const artifactSandboxInfo = vi.fn(() => pending);
  window.hermesDesktop = { windowType: "tauri", request: vi.fn(), artifactSandboxInfo };
  try {
    render(<PageRenderer title="持久化组件" entryFile="counter.tsx" slug="counter" version={2}
      htmlContent="export default function Counter(){return <button>OK</button>}" />);
    const frame = await screen.findByTestId("artifact-page-iframe");
    await waitFor(() => expect(artifactSandboxInfo).toHaveBeenCalledOnce());
    expect(frame.hasAttribute("srcdoc")).toBe(false);
    await act(async () => { finish({ baseUrl: "http://127.0.0.1:41525", pureOffline: false }); });
    const loaded = screen.getByTestId("artifact-page-iframe");
    expect(loaded.getAttribute("src")).toBe("http://127.0.0.1:41525/inline.html");
    expect(loaded.hasAttribute("srcdoc")).toBe(false);
  } finally {
    window.hermesDesktop = previous;
  }
});
