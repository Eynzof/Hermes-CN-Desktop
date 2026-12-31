// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MediaProfileContext, MessageImage } from "./message-image";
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
  const readFileDataUrl = vi.fn();
  window.hermesDesktop = { windowType: "tauri", request, readFileDataUrl };
  render(<MessageImage image={{ url: "/api/media/file?path=%2Froot%2Fuploads%2Fa%2520b.png&profile=other" }} />);
  expect(screen.queryByRole("img")).toBeNull();
  expect((await screen.findByRole("img")).getAttribute("src")).toBe(data);
  expect(request).toHaveBeenCalledWith(expect.objectContaining({ path: "/api/media?path=%2Froot%2Fuploads%2Fa%2520b.png" }));
  expect(readFileDataUrl).not.toHaveBeenCalled();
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
  const readFileDataUrl = vi.fn();
  window.hermesDesktop = { windowType: "tauri", request, readFileDataUrl };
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
  expect(readFileDataUrl).not.toHaveBeenCalled();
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
    expect(copyBtn.textContent).toContain("复制原图");

    fireEvent.click(copyBtn);

    await waitFor(() => {
      expect(write).toHaveBeenCalledTimes(1);
    });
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

  it("disables native dragging on both the image frame link and img element to prevent accidental composer drop errors", () => {
    const { container } = render(<MessageImage image={{ url: PNG_DATA_URL, alt: "防误拖图片" }} />);

    const link = container.querySelector("a");
    const img = screen.getByRole("img", { name: "防误拖图片" });

    expect(link?.getAttribute("draggable")).toBe("false");
    expect(img.getAttribute("draggable")).toBe("false");

    const dragEvent = new Event("dragstart", { bubbles: true, cancelable: true });
    img.dispatchEvent(dragEvent);
    expect(dragEvent.defaultPrevented).toBe(true);

    const css = fs.readFileSync(path.resolve(import.meta.dirname, "message-image.module.css"), "utf8");
    expect(css).toContain("-webkit-user-drag: none;");
  });
});
