// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MediaProfileContext, MessageImage } from "./message-image";
import { MarkdownText } from "./markdown-renderer";
import { UnifiedPreviewModal, resetPreviewSlotsForTests } from "@/features/preview";
import { registerEscapeHandler } from "@/lib/shortcut-registry";
import { resetVersionCheck } from "@/lib/version-check";
import { EXPECTED_BACKEND_VERSION } from "@/lib/build-info";

const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
  0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00,
  0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49,
  0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);
const PNG_DATA_URL = `data:image/png;base64,${Buffer.from(PNG_BYTES).toString("base64")}`;

afterEach(() => {
  cleanup();
  resetPreviewSlotsForTests();
  resetVersionCheck();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete window.__HERMES_RUNTIME__;
  delete window.hermesDesktop;
  delete window.__TAURI_INTERNALS__;
});

it("loads a relative media URL through Tauri IPC without honoring an embedded foreign profile", async () => {
  window.__HERMES_RUNTIME__ = { platform: "tauri", backendReady: true };
  window.__TAURI_INTERNALS__ = {};
  const data = "data:image/png;base64,UVJV";
  const request = vi.fn(async ({ path }: { path: string }) => ({
    ok: true, status: 200, statusText: "OK", headers: {},
    body: JSON.stringify(path === "/api/version" ? { version: EXPECTED_BACKEND_VERSION } : { data_url: data }),
  }));
  const readMediaDataUrl = vi.fn();
  window.hermesDesktop = { windowType: "tauri", request, readMediaDataUrl };
  const { container } = render(
    <>
      <MessageImage image={{ url: "/api/media/file?path=%2Froot%2Fuploads%2Fa%2520b.png&profile=other", alt: "网关图片" }} />
      <UnifiedPreviewModal />
    </>,
  );
  expect(screen.queryByRole("img")).toBeNull();
  expect((await screen.findByRole("img")).getAttribute("src")).toBe(data);
  expect(container.querySelector("a")).toBeNull();
  fireEvent.click(screen.getByTestId("message-image-trigger"));
  const modal = await screen.findByTestId("unified-preview-modal");
  expect(within(modal).getByRole("img", { name: "网关图片" }).getAttribute("src")).toBe(data);
  expect(request).toHaveBeenCalledWith(expect.objectContaining({ path: "/api/media?path=%2Froot%2Fuploads%2Fa%2520b.png" }));
  expect(readMediaDataUrl).not.toHaveBeenCalled();
});

it("rebinds the same uploaded path on profile change and ignores the previous request", async () => {
  window.__HERMES_RUNTIME__ = { platform: "tauri", backendReady: true };
  window.__TAURI_INTERNALS__ = {};
  let finish!: () => void;
  const old = new Promise<void>(resolve => { finish = resolve; });
  const request = vi.fn(async ({ path }: { path: string }) => {
    if (path.endsWith("profile=one")) await old;
    const data_url = path.endsWith("profile=two") ? "data:image/png;base64,VFdP" : "data:image/png;base64,T05F";
    return { ok: true, status: 200, statusText: "OK", headers: {},
      body: JSON.stringify(path === "/api/version" ? { version: EXPECTED_BACKEND_VERSION } : { data_url }) };
  });
  const readMediaDataUrl = vi.fn();
  window.hermesDesktop = { windowType: "tauri", request, readMediaDataUrl };
  const view = (profile: string) => <MediaProfileContext.Provider value={profile}>
    <MessageImage image={{ url: "/home/uploads/shared.png" }} />
  </MediaProfileContext.Provider>;
  const { rerender } = render(view("one"));
  await vi.waitFor(() => expect(request).toHaveBeenCalledWith(expect.objectContaining({
    path: "/api/media?path=%2Fhome%2Fuploads%2Fshared.png&profile=one",
  })));
  rerender(view("two"));
  const image = await screen.findByRole("img");
  expect(image.getAttribute("src")).toBe("data:image/png;base64,VFdP");
  finish();
  await old;
  expect(image.getAttribute("src")).toBe("data:image/png;base64,VFdP");
  expect(readMediaDataUrl).not.toHaveBeenCalled();
});

describe("MessageImage original image copy", () => {
  it("renders a 复制原图 button and copies the full original image Blob to clipboard", async () => {
    const writtenItems: unknown[] = [];
    const write = vi.fn(async (items: unknown[]) => {
      writtenItems.push(...items);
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

    render(<MessageImage image={{ url: PNG_DATA_URL, alt: "架构图" }} />);

    const copyBtn = screen.getByTestId("message-image-copy-btn");
    const triggerBtn = screen.getByTestId("message-image-trigger");
    expect(copyBtn.textContent).toContain("复制原图");
    expect(triggerBtn.contains(copyBtn)).toBe(false);
    expect(copyBtn.contains(triggerBtn)).toBe(false);
    expect(triggerBtn.parentElement).toBe(copyBtn.parentElement);

    fireEvent.click(copyBtn);

    await waitFor(() => {
      expect(write).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByTestId("unified-preview-modal")).toBeNull();
    const item = writtenItems[0] as FakeClipboardItem;
    const blob = await Promise.resolve(item.data["image/png"]!);
    expect(blob).toBeInstanceOf(Blob);
    const bytes = await new Promise<Uint8Array>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
      reader.onerror = () => reject(reader.error ?? new Error("FileReader failed"));
      reader.readAsArrayBuffer(blob);
    });
    expect(bytes).toEqual(PNG_BYTES);
    await waitFor(() => {
      expect(copyBtn.textContent).toContain("已复制原图");
    });
  });

  it("disables native dragging on both the image trigger button and img element to prevent accidental composer drop errors", () => {
    const { container } = render(<MessageImage image={{ url: PNG_DATA_URL, alt: "防误拖图片" }} />);

    expect(container.querySelector("a")).toBeNull();
    const trigger = screen.getByTestId("message-image-trigger");
    const img = screen.getByRole("img", { name: "防误拖图片" });

    expect(trigger.getAttribute("draggable")).toBe("false");
    expect(img.getAttribute("draggable")).toBe("false");

    const triggerDrag = new Event("dragstart", { bubbles: true, cancelable: true });
    trigger.dispatchEvent(triggerDrag);
    expect(triggerDrag.defaultPrevented).toBe(true);

    const imgDrag = new Event("dragstart", { bubbles: true, cancelable: true });
    img.dispatchEvent(imgDrag);
    expect(imgDrag.defaultPrevented).toBe(true);

    const css = fs.readFileSync(path.resolve(import.meta.dirname, "message-image.module.css"), "utf8");
    expect(css).toContain("-webkit-user-drag: none;");
    expect(css).not.toContain("box-shadow");
  });
});

describe("MessageImage unified preview modal & multi-image gallery", () => {
  it("opens UnifiedPreviewModal on click, Enter, and Space without bare <a target=_blank>, closes via close/backdrop/Esc, and restores focus without triggering lower Escape handlers", async () => {
    const outerClick = vi.fn();
    const lowerEsc = vi.fn(() => true);
    const unsubEsc = registerEscapeHandler({
      id: "test.message-image-esc-guard",
      priority: -100,
      allowInEditable: true,
      handler: lowerEsc,
    });

    try {
      const { container } = render(
        <div onClick={outerClick}>
          <MessageImage image={{ url: PNG_DATA_URL, alt: "架构示意图" }} />
          <UnifiedPreviewModal />
        </div>,
      );

      expect(container.querySelector('a[target="_blank"]')).toBeNull();
      const trigger = screen.getByTestId("message-image-trigger");
      expect(trigger.tagName).toBe("BUTTON");

      // 1. Click opens UnifiedPreviewModal with identical src, does not bubble click
      fireEvent.click(trigger);
      expect(outerClick).not.toHaveBeenCalled();
      const dialog = await screen.findByTestId("unified-preview-modal");
      const previewImg = within(dialog).getByRole("img", { name: "架构示意图" });
      expect(previewImg.getAttribute("src")).toBe(PNG_DATA_URL);

      // Zoom in / reset controls work inside UnifiedPreviewModal
      fireEvent.click(within(dialog).getByRole("button", { name: "放大图片" }));
      expect(within(dialog).getByTestId("unified-preview-zoom-label").textContent).toBe("125%");
      fireEvent.click(within(dialog).getByRole("button", { name: "重置" }));
      expect(within(dialog).getByTestId("unified-preview-zoom-label").textContent).toBe("100%");

      // Clicking the image itself inside stage does NOT close it
      fireEvent.click(previewImg);
      expect(screen.getByTestId("unified-preview-modal")).toBeTruthy();

      // Closing via close button restores focus to trigger
      fireEvent.click(within(dialog).getByRole("button", { name: "关闭全屏预览" }));
      await waitFor(() => expect(screen.queryByTestId("unified-preview-modal")).toBeNull());
      expect(document.activeElement).toBe(trigger);

      // 2. Keyboard Enter opens modal; clicking backdrop closes it and restores focus
      trigger.focus();
      fireEvent.keyDown(trigger, { key: "Enter" });
      const dialogAfterEnter = await screen.findByTestId("unified-preview-modal");
      const stageBackdrop = within(dialogAfterEnter).getByTestId("unified-preview-stage");
      fireEvent.click(stageBackdrop);
      await waitFor(() => expect(screen.queryByTestId("unified-preview-modal")).toBeNull());
      expect(document.activeElement).toBe(trigger);

      // 3. Keyboard Space opens modal; Escape closes modal without firing lower Escape handler and restores focus
      trigger.focus();
      fireEvent.keyDown(trigger, { key: " " });
      const dialogAfterSpace = await screen.findByTestId("unified-preview-modal");
      fireEvent.keyDown(dialogAfterSpace, { key: "Escape" });
      await waitFor(() => expect(screen.queryByTestId("unified-preview-modal")).toBeNull());
      expect(lowerEsc).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(trigger);
    } finally {
      unsubEsc();
    }
  });

  it("collects sibling images in the same message row into a multi-image gallery with Arrow key and thumbnail switching", async () => {
    render(
      <>
        <div data-part="message-row" data-message-id="msg-gallery-1">
          <MessageImage image={{ url: `${PNG_DATA_URL}#1`, alt: "流程图 1" }} />
          <MessageImage image={{ url: `${PNG_DATA_URL}#2`, alt: "流程图 2" }} />
          <MessageImage image={{ url: `${PNG_DATA_URL}#3`, alt: "流程图 3" }} />
        </div>
        <UnifiedPreviewModal />
      </>,
    );

    const triggers = screen.getAllByTestId("message-image-trigger");
    fireEvent.click(triggers[1]!);

    const dialog = await screen.findByTestId("unified-preview-modal");
    expect(within(dialog).getByTestId("unified-preview-counter").textContent).toBe("2 / 3");
    expect(within(dialog).getByRole("img", { name: "流程图 2" }).getAttribute("src")).toBe(`${PNG_DATA_URL}#2`);

    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(within(dialog).getByTestId("unified-preview-counter").textContent).toBe("3 / 3");
    expect(within(dialog).getByRole("img", { name: "流程图 3" }).getAttribute("src")).toBe(`${PNG_DATA_URL}#3`);

    fireEvent.click(within(dialog).getByRole("tab", { name: /切换到第 1 张/ }));
    expect(within(dialog).getByTestId("unified-preview-counter").textContent).toBe("1 / 3");
    expect(within(dialog).getByRole("img", { name: "流程图 1" }).getAttribute("src")).toBe(`${PNG_DATA_URL}#1`);
  });

  it("does not render a dead <a target=_blank> for failed data: images, while keeping external http(s) fallback links", () => {
    const { container, rerender } = render(
      <MessageImage image={{ url: PNG_DATA_URL, alt: "损坏内联图" }} />,
    );

    fireEvent.error(screen.getByRole("img", { name: "损坏内联图" }));
    expect(screen.getByRole("alert").textContent).toContain("图片加载失败");
    expect(container.querySelector("a")).toBeNull();

    rerender(<MessageImage image={{ url: "blob:https://example.test/expired-id", alt: "失效临时图" }} />);
    fireEvent.error(screen.getByRole("img", { name: "失效临时图" }));
    expect(screen.getByRole("alert").textContent).toContain("图片加载失败");
    expect(container.querySelector("a")).toBeNull();

    rerender(<MessageImage image={{ url: "https://example.test/broken.png", alt: "坏外链图" }} />);
    fireEvent.error(screen.getByRole("img", { name: "坏外链图" }));
    const fallbackLink = container.querySelector('a[href="https://example.test/broken.png"]');
    expect(fallbackLink).not.toBeNull();
    expect(fallbackLink?.getAttribute("target")).toBe("_blank");
    expect(fallbackLink?.textContent).toBe("打开原图");
  });

  it("avoids nested interactive elements and dual zoom+navigation for Markdown linked images while keeping standalone Markdown images zoomable", async () => {
    const { container, rerender } = render(
      <>
        <MarkdownText text="[![文档截图](https://example.test/doc.png)](https://example.test/docs)" />
        <UnifiedPreviewModal />
      </>,
    );

    const outerLink = container.querySelector('a[href="https://example.test/docs"]');
    expect(outerLink).not.toBeNull();
    expect(outerLink?.querySelector("button")).toBeNull();
    expect(outerLink?.querySelector("a")).toBeNull();

    const linkedImg = screen.getByRole("img", { name: "文档截图" });
    expect(linkedImg.getAttribute("draggable")).toBe("false");
    const linkedDrag = new Event("dragstart", { bubbles: true, cancelable: true });
    linkedImg.dispatchEvent(linkedDrag);
    expect(linkedDrag.defaultPrevented).toBe(true);
    fireEvent.click(linkedImg);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId("unified-preview-modal")).toBeNull();

    // Even if a linked remote image fails to load, fallback must not nest <a> inside <a>.
    fireEvent.error(linkedImg);
    expect(container.querySelector("a a")).toBeNull();

    // Standalone Markdown image has no <a> wrapper and opens UnifiedPreviewModal on click.
    rerender(
      <>
        <MarkdownText text="![独立截图](https://example.test/standalone.png)" />
        <UnifiedPreviewModal />
      </>,
    );
    expect(container.querySelector("a")).toBeNull();
    fireEvent.click(screen.getByTestId("message-image-trigger"));
    const dialog = await screen.findByTestId("unified-preview-modal");
    expect(within(dialog).getByRole("img", { name: "独立截图" }).getAttribute("src")).toBe(
      "https://example.test/standalone.png",
    );
  });
});

it("displays a private chat screenshot through authenticated media when native media access is denied", async () => {
  window.__HERMES_RUNTIME__ = { platform: "tauri", backendReady: true };
  window.__TAURI_INTERNALS__ = {};
  const path = "/home/fixture/.hermes/uploads/screenshot.png";
  const request = vi.fn(async ({ path: url }: { path: string }) => ({
    ok: true, status: 200, statusText: "OK", headers: {},
    body: JSON.stringify(url === "/api/version" ? { version: EXPECTED_BACKEND_VERSION } : { data_url: PNG_DATA_URL }),
  }));
  const readMediaDataUrl = vi.fn().mockRejectedValue(new Error("denied"));
  window.hermesDesktop = { windowType: "tauri", request, readMediaDataUrl };
  render(<MediaProfileContext.Provider value="default">
    <MessageImage image={{ url: path, alt: "聊天截图" }} />
  </MediaProfileContext.Provider>);
  expect((await screen.findByRole("img")).getAttribute("src")).toBe(PNG_DATA_URL);
  expect(readMediaDataUrl).toHaveBeenCalledWith(path, "default");
  expect(request).toHaveBeenCalledWith(expect.objectContaining({
    path: "/api/media?path=" + encodeURIComponent(path) + "&profile=default",
  }));
});
