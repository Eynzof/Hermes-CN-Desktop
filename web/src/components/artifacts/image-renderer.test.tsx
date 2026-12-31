// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createStore, Provider as JotaiProvider } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  UnifiedPreviewModal,
  openPreviewModal,
  resetPreviewSlotsForTests,
  setPreviewModalIndex,
} from "@/features/preview";
import { ImageRenderer } from "./image-renderer";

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

beforeEach(() => {
  const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  return () => platform.mockRestore();
});

afterEach(() => {
  cleanup();
  resetPreviewSlotsForTests();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("ImageRenderer & UnifiedPreviewModal original image copy", () => {
  it("provides 复制原图 button in ImageRenderer toolbar, opens UnifiedPreviewModal on 全屏查看, and copies original bytes", async () => {
    const { write, writtenItems } = stubWebImageClipboard();
    const store = createStore();

    render(
      <JotaiProvider store={store}>
        <ImageRenderer title="成品图" src={PNG_DATA_URL} />
        <UnifiedPreviewModal />
      </JotaiProvider>,
    );

    const btn = screen.getByTestId("artifact-image-copy-btn");
    expect(btn.textContent).toContain("复制原图");
    fireEvent.click(btn);

    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    const blob = await Promise.resolve(writtenItems[0]!["image/png"]!);
    const bytes = await new Promise<Uint8Array>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
      reader.onerror = () => reject(reader.error ?? new Error("FileReader failed"));
      reader.readAsArrayBuffer(blob);
    });
    expect(bytes).toEqual(PNG_BYTES);
    await waitFor(() => expect(btn.textContent).toContain("已复制原图"));

    // Clicking 全屏查看 opens UnifiedPreviewModal
    fireEvent.click(screen.getByRole("button", { name: /全屏查看/ }));
    expect(await screen.findByTestId("unified-preview-modal")).toBeTruthy();
  });

  it("supports 复制原图 button and Cmd/Ctrl+C shortcut inside UnifiedPreviewModal without hijacking text selection", async () => {
    const { write } = stubWebImageClipboard();
    const store = createStore();

    render(
      <JotaiProvider store={store}>
        <UnifiedPreviewModal />
      </JotaiProvider>,
    );

    act(() => {
      openPreviewModal(
        {
          items: [
            {
              id: "art-copy-1",
              title: "大图 1",
              ownerProfile: "default",
              category: "image",
              source: { kind: "artifact", src: PNG_DATA_URL },
            },
          ],
          activeIndex: 0,
        },
        store,
      );
    });

    const btn = await screen.findByTestId("unified-preview-copy-btn");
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

describe("UnifiedImageStage R2 selection, dedupe & stale-copy cancellation (P1-6, P2-1)", () => {
  it("P2-1: does not hijack Cmd+C when two full-width spaces are selected, and allows immediate Cmd+C after switching image within 400ms", async () => {
    const { write } = stubWebImageClipboard();
    const store = createStore();

    render(
      <JotaiProvider store={store}>
        <UnifiedPreviewModal />
      </JotaiProvider>,
    );

    act(() => {
      openPreviewModal(
        {
          items: [
            {
              id: "art-a",
              title: "图 A",
              ownerProfile: "default",
              category: "image",
              source: { kind: "artifact", src: PNG_DATA_URL },
            },
            {
              id: "art-b",
              title: "图 B",
              ownerProfile: "default",
              category: "image",
              source: { kind: "artifact", src: `${PNG_DATA_URL}#b` },
            },
          ],
          activeIndex: 0,
        },
        store,
      );
    });

    // Non-collapsed whitespace selection ("　　") must NOT be hijacked
    vi.spyOn(window, "getSelection").mockReturnValue({
      isCollapsed: false,
      toString: () => "　　",
    } as Selection);
    fireEvent.keyDown(window, { key: "c", metaKey: true });
    expect(write).not.toHaveBeenCalled();

    // Clear selection: copy image A
    vi.spyOn(window, "getSelection").mockReturnValue({
      isCollapsed: true,
      toString: () => "",
    } as Selection);
    fireEvent.keyDown(window, { key: "c", metaKey: true });
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));

    // Immediately switch to image B (<400ms) and press Cmd+C -> must NOT be swallowed by image A's dedupe window
    act(() => {
      setPreviewModalIndex(1, store);
    });
    fireEvent.keyDown(window, { key: "c", metaKey: true });
    await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
  });

  it("P1-6: invalidates in-flight copy when switching image or unmounting so stale image never writes to clipboard", async () => {
    const { write } = stubWebImageClipboard();
    const pendingResolvers: Array<
      (val: {
        slug: string;
        version: number;
        path: string;
        mime_type: string;
        encoding: "base64";
        content: string;
        size_bytes: number;
        sha256: string;
      }) => void
    > = [];
    const artifactsMod = await import("@/hooks/use-artifacts");
    const getContentSpy = vi.spyOn(artifactsMod, "getArtifactContent").mockImplementation(
      () => new Promise((resolve) => { pendingResolvers.push(resolve); }),
    );
    class SyncOnlyClipboardItem {
      data: Record<string, Blob>;
      constructor(data: Record<string, unknown>) {
        for (const v of Object.values(data)) {
          if (!(v instanceof Blob)) throw new TypeError("sync only");
        }
        this.data = data as Record<string, Blob>;
      }
    }
    vi.stubGlobal("ClipboardItem", SyncOnlyClipboardItem);

    const store = createStore();
    const { unmount } = render(
      <JotaiProvider store={store}>
        <UnifiedPreviewModal />
      </JotaiProvider>,
    );

    act(() => {
      openPreviewModal(
        {
          items: [
            {
              id: "stale-a",
              title: "旧图 A",
              ownerProfile: "default",
              category: "image",
              source: { kind: "artifact", src: "/api/artifacts/demo/versions/1/files/a.png" },
            },
            {
              id: "stale-b",
              title: "新图 B",
              ownerProfile: "default",
              category: "image",
              source: { kind: "artifact", src: "/api/artifacts/demo/versions/1/files/b.png" },
            },
          ],
          activeIndex: 0,
        },
        store,
      );
    });

    fireEvent.click(await screen.findByTestId("unified-preview-copy-btn"));
    await waitFor(() => expect(getContentSpy).toHaveBeenCalledTimes(1));

    // Switch to image B while A is still in flight -> A must be invalidated
    act(() => {
      setPreviewModalIndex(1, store);
    });

    pendingResolvers[0]!({
      slug: "demo",
      version: 1,
      path: "a.png",
      mime_type: "image/png",
      encoding: "base64",
      content: Buffer.from(PNG_BYTES).toString("base64"),
      size_bytes: PNG_BYTES.length,
      sha256: "deadbeef",
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(write).not.toHaveBeenCalled();

    // Start copy on B then unmount before B resolves -> B must also be cancelled
    fireEvent.click(screen.getByTestId("unified-preview-copy-btn"));
    await waitFor(() => expect(getContentSpy).toHaveBeenCalledTimes(2));
    unmount();
    pendingResolvers[1]!({
      slug: "demo",
      version: 1,
      path: "b.png",
      mime_type: "image/png",
      encoding: "base64",
      content: Buffer.from(PNG_BYTES).toString("base64"),
      size_bytes: PNG_BYTES.length,
      sha256: "deadbeef",
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(write).not.toHaveBeenCalled();
  });
});
