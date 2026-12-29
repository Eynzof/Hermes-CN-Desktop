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
});
