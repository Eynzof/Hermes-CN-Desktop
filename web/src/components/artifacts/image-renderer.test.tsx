// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ImageLightbox, ImageRenderer } from "./image-renderer";

const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
  0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00,
  0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49,
  0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);
const PNG_DATA_URL = `data:image/png;base64,${Buffer.from(PNG_BYTES).toString("base64")}`;

function stubWebImageClipboard() {
  const writtenItems: Array<Record<string, Blob>> = [];
  const write = vi.fn(async (items: Array<{ data: Record<string, Blob> }>) => {
    for (const item of items) writtenItems.push(item.data);
  });
  class FakeClipboardItem {
    data: Record<string, Blob>;
    constructor(data: Record<string, Blob>) {
      this.data = data;
    }
  }
  vi.stubGlobal("ClipboardItem", FakeClipboardItem);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { write },
  });
  return { write, writtenItems };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("ImageRenderer & ImageLightbox original image copy", () => {
  it("provides 复制原图 button in ImageRenderer toolbar and copies original bytes", async () => {
    const { write, writtenItems } = stubWebImageClipboard();

    render(<ImageRenderer title="成品图" src={PNG_DATA_URL} />);

    const btn = screen.getByTestId("artifact-image-copy-btn");
    expect(btn.textContent).toContain("复制原图");
    fireEvent.click(btn);

    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    const blob = writtenItems[0]!["image/png"]!;
    const bytes = await new Promise<Uint8Array>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
      reader.onerror = () => reject(reader.error ?? new Error("FileReader failed"));
      reader.readAsArrayBuffer(blob);
    });
    expect(bytes).toEqual(PNG_BYTES);
    await waitFor(() => expect(btn.textContent).toContain("已复制原图"));
  });

  it("supports 复制原图 button and Cmd/Ctrl+C shortcut inside ImageLightbox without hijacking text selection", async () => {
    const { write } = stubWebImageClipboard();

    render(
      <ImageLightbox
        items={[{ title: "大图 1", src: PNG_DATA_URL }]}
        index={0}
        onClose={vi.fn()}
      />,
    );

    const btn = screen.getByTestId("lightbox-image-copy-btn");
    expect(btn.textContent).toContain("复制原图");

    // When text is selected, Cmd/Ctrl+C must NOT hijack normal text copy
    vi.spyOn(window, "getSelection").mockReturnValue({
      toString: () => "选中的标题文字",
    } as Selection);
    fireEvent.keyDown(window, { key: "c", metaKey: true });
    expect(write).not.toHaveBeenCalled();

    // When no text is selected, Cmd+C copies original image and deduplicates rapid copy event
    vi.spyOn(window, "getSelection").mockReturnValue({
      toString: () => "",
    } as Selection);
    fireEvent.keyDown(window, { key: "c", metaKey: true });
    window.dispatchEvent(new Event("copy", { cancelable: true }));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(btn.textContent).toContain("已复制原图"));
  });
});
