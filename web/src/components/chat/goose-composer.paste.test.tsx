// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { GooseComposer } from "./goose-composer";

const SAMPLE_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8b8AAAAASUVORK5CYII=";

beforeAll(() => {
  Object.assign(URL, {
    createObjectURL: vi.fn(() => "blob:preview"),
    revokeObjectURL: vi.fn(),
  });
});

afterEach(() => {
  cleanup();
  delete (window as { hermesDesktop?: unknown }).hermesDesktop;
});

function renderGoose(props: Parameters<typeof GooseComposer>[0] = {}) {
  return render(
    <MemoryRouter>
      <GooseComposer {...props} />
    </MemoryRouter>,
  );
}

describe("GooseComposer universal clipboard paste", () => {
  it("attaches Finder / WeChat pseudo-text image file via desktop readClipboardMedia()", async () => {
    const readClipboardMedia = vi.fn(async () => ({
      kind: "files" as const,
      paths: ["/tmp/WeChat_20261227.png"],
    }));
    Object.assign(window, { hermesDesktop: { windowType: "tauri", readClipboardMedia } });

    renderGoose();
    const textarea = screen.getByRole("textbox", { name: "输入消息" }) as HTMLTextAreaElement;
    fireEvent.paste(textarea, {
      clipboardData: {
        files: [],
        items: [],
        types: ["text/plain"],
        getData: (type: string) => (type === "text/plain" ? "WeChat_20261227.png" : ""),
      },
    });

    await waitFor(() => {
      expect(screen.getByText("WeChat_20261227.png")).toBeTruthy();
    });
    expect(readClipboardMedia).toHaveBeenCalledOnce();
    expect(textarea.value).toBe("");
  });

  it("restores literal text 'icon.png' at the caret when native clipboard has no image", async () => {
    const readClipboardMedia = vi.fn(async () => ({ kind: "none" as const }));
    Object.assign(window, { hermesDesktop: { windowType: "tauri", readClipboardMedia } });

    renderGoose({ initial: "请检查 " });
    const textarea = screen.getByRole("textbox", { name: "输入消息" }) as HTMLTextAreaElement;
    textarea.setSelectionRange(4, 4);

    fireEvent.paste(textarea, {
      clipboardData: {
        files: [],
        items: [],
        types: ["text/plain"],
        getData: (type: string) => (type === "text/plain" ? "icon.png" : ""),
      },
    });

    await waitFor(() => {
      expect(textarea.value).toBe("请检查 icon.png");
    });
    expect(readClipboardMedia).toHaveBeenCalledOnce();
  });

  it("attaches inline HTML data:image/png URLs synchronously", () => {
    renderGoose();
    const textarea = screen.getByRole("textbox", { name: "输入消息" });

    fireEvent.paste(textarea, {
      clipboardData: {
        files: [],
        items: [],
        types: ["text/html"],
        getData: (type: string) =>
          type === "text/html" ? `<img src="data:image/png;base64,${SAMPLE_PNG_BASE64}">` : "",
      },
    });

    expect(screen.getByText(/^clipboard-.*\.png$/)).toBeTruthy();
  });

  it("preserves bare-URL @url dialog behavior on single URL paste", () => {
    const readClipboardMedia = vi.fn();
    Object.assign(window, { hermesDesktop: { windowType: "tauri", readClipboardMedia } });

    renderGoose({
      mentionPicker: {
        completePath: async () => ({ items: [] }),
      },
    });
    const textarea = screen.getByRole("textbox", { name: "输入消息" });
    const pasteEvent = new Event("paste", { bubbles: true, cancelable: true });
    Object.assign(pasteEvent, {
      clipboardData: {
        files: [],
        items: [],
        types: ["text/plain"],
        getData: (type: string) =>
          type === "text/plain" ? "https://github.com/Eynzof/Hermes-CN-Desktop" : "",
      },
    });
    textarea.dispatchEvent(pasteEvent);

    expect(pasteEvent.defaultPrevented).toBe(true);
    expect(readClipboardMedia).not.toHaveBeenCalled();
  });

  it("does not intercept ordinary text paste", () => {
    const readClipboardMedia = vi.fn();
    Object.assign(window, { hermesDesktop: { windowType: "tauri", readClipboardMedia } });

    renderGoose();
    const textarea = screen.getByRole("textbox", { name: "输入消息" });
    const pasteEvent = new Event("paste", { bubbles: true, cancelable: true });
    Object.assign(pasteEvent, {
      clipboardData: {
        files: [],
        items: [],
        types: ["text/plain"],
        getData: (type: string) => (type === "text/plain" ? "普通文本内容" : ""),
      },
    });
    textarea.dispatchEvent(pasteEvent);

    expect(pasteEvent.defaultPrevented).toBe(false);
    expect(readClipboardMedia).not.toHaveBeenCalled();
  });
});
