// @vitest-environment jsdom
import { useState } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { ComposerAttachment } from "@/components/chat/composer-types";
import { GroupComposer } from "./group-composer";

const targets = [{ handle: "alice", label: "Alice" }];

function Harness({
  working = false,
  attachable = true,
  onSend = vi.fn(),
  initial = [],
}: {
  working?: boolean;
  attachable?: boolean;
  onSend?: () => void;
  initial?: ComposerAttachment[];
}) {
  const [value, setValue] = useState("");
  const [attachments, setAttachments] = useState<ComposerAttachment[]>(initial);
  return (
    <GroupComposer
      value={value}
      onChange={setValue}
      targets={targets}
      sending={false}
      working={working}
      stopping={false}
      onSend={onSend}
      onStop={vi.fn()}
      attachments={attachable ? attachments : undefined}
      onAttachmentsChange={attachable ? setAttachments : undefined}
    />
  );
}

/** 正在发送（sending）时的输入框，带着一张图。 */
function HarnessSending() {
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([
    { id: "att-1", source: "browser", name: "截图.png", kind: "image", status: "done", size: 4 },
  ]);
  return (
    <GroupComposer
      value=""
      onChange={vi.fn()}
      targets={targets}
      sending
      working={false}
      stopping={false}
      onSend={vi.fn()}
      onStop={vi.fn()}
      attachments={attachments}
      onAttachmentsChange={setAttachments}
    />
  );
}

const image = (name = "截图.png") => new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], name, { type: "image/png" });
const text = (name: string, size = 5) => new File([new Uint8Array(size).fill(65)], name, { type: "text/plain" });

beforeAll(() => {
  Object.assign(URL, { createObjectURL: vi.fn(() => "blob:preview"), revokeObjectURL: vi.fn() });
});
afterEach(cleanup);

describe("群聊输入框的附件（复用普通对话输入框的附件条）", () => {
  it("粘贴截图就加进附件条；只有附件没有文字也能发", () => {
    const onSend = vi.fn();
    render(<Harness onSend={onSend} />);
    const send = screen.getByRole("button", { name: "发送" });
    expect((send as HTMLButtonElement).disabled).toBe(true);
    fireEvent.paste(screen.getByRole("textbox", { name: "群聊消息" }), {
      clipboardData: { files: [image()], items: [], types: ["Files"], getData: () => "" },
    });
    const tray = screen.getByTestId("group-attachment-tray");
    expect(within(tray).getByText("截图.png")).toBeTruthy();
    expect((send as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(send);
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it("网页里点「添加附件」选文件；可以移除", () => {
    render(<Harness />);
    const input = screen.getByLabelText("选择附件") as HTMLInputElement;
    const click = vi.spyOn(input, "click");
    fireEvent.click(screen.getByRole("button", { name: "添加附件" }));
    expect(click).toHaveBeenCalled();
    fireEvent.change(input, { target: { files: [text("说明.txt")] } });
    const tray = screen.getByTestId("group-attachment-tray");
    expect(within(tray).getByText("说明.txt")).toBeTruthy();
    fireEvent.click(within(tray).getByRole("button", { name: /移除|删除/ }));
    expect(screen.queryByTestId("group-attachment-tray")).toBeNull();
  });

  it("超过 8 个、或单个超过 15 MB 的不加，并说明原因", () => {
    render(<Harness />);
    const input = screen.getByLabelText("选择附件") as HTMLInputElement;
    fireEvent.change(input, { target: { files: Array.from({ length: 9 }, (_, index) => text(`f${index}.txt`)) } });
    expect(screen.getByRole("status").textContent).toContain("最多带 8 个附件");
    expect(screen.queryByTestId("group-attachment-tray")).toBeNull();
    const big = text("大文件.bin", 1);
    Object.defineProperty(big, "size", { value: 15_000_001 });
    fireEvent.change(input, { target: { files: [big] } });
    expect(screen.getByRole("status").textContent).toContain("超过 15 MB");
  });

  it("拖进来的文件也加进附件条", () => {
    render(<Harness />);
    const box = screen.getByRole("textbox", { name: "群聊消息" }).parentElement!;
    fireEvent.drop(box, { dataTransfer: { files: [image("拖进来.png")], types: ["Files"], getData: () => "" } });
    expect(within(screen.getByTestId("group-attachment-tray")).getByText("拖进来.png")).toBeTruthy();
  });

  it("拖进来的是文字不是文件：不拦，照常放进输入框", () => {
    render(<Harness />);
    const box = screen.getByRole("textbox", { name: "群聊消息" }).parentElement!;
    const drop = new Event("drop", { bubbles: true, cancelable: true });
    Object.assign(drop, { dataTransfer: { files: [], types: ["text/plain"], getData: () => "一段文字" } });
    box.dispatchEvent(drop);
    expect(drop.defaultPrevented).toBe(false);
    expect(screen.queryByTestId("group-attachment-tray")).toBeNull();
  });

  it("桌面端选的文件先读出来：加的时候就知道大小；太大的说清楚原因", async () => {
    const read = vi.fn(async (path: string) => {
      if (path.endsWith("大视频.mov")) throw new Error("file is too large (20000000 bytes; limit 16777216 bytes)");
      return `data:text/plain;base64,${btoa("hello")}`;
    });
    Object.assign(window, {
      hermesDesktop: { pickFiles: vi.fn(async () => ({ canceled: false, paths: ["/Users/me/说明.txt", "/Users/me/大视频.mov"] })), readAttachmentDataUrl: read },
    });
    try {
      render(<Harness />);
      fireEvent.click(screen.getByRole("button", { name: "添加附件" }));
      const tray = await screen.findByTestId("group-attachment-tray");
      expect(within(tray).getByText("说明.txt")).toBeTruthy();
      expect(within(tray).getByText("5 B")).toBeTruthy();
      expect(screen.getByRole("status").textContent).toContain("大视频.mov 超过 15 MB");
    } finally {
      delete (window as { hermesDesktop?: unknown }).hermesDesktop;
    }
  });

  it("正在发送时附件条整排禁用，不能移除", () => {
    render(<HarnessSending />);
    const tray = screen.getByTestId("group-attachment-tray") as HTMLFieldSetElement;
    expect(tray.disabled).toBe(true);
    fireEvent.click(within(tray).getByRole("button", { name: /移除/ }));
    expect(within(tray).getByText("截图.png")).toBeTruthy();
  });

  it("工具栏只保留「添加附件」按钮，不再渲染冗余的「添加剪贴板图片」按钮", () => {
    render(<Harness attachable />);
    expect(screen.getByRole("button", { name: "添加附件" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "添加剪贴板图片" })).toBeNull();
  });

  it("内核不支持附件时不显示附件按钮", () => {
    render(<Harness attachable={false} />);
    expect(screen.queryByRole("button", { name: "添加附件" })).toBeNull();
    expect(screen.queryByRole("button", { name: "添加剪贴板图片" })).toBeNull();
  });

  it("粘贴 Finder / 微信伪文本图片名时通过桌面端剪贴板读取并附加", async () => {
    const readClipboardMedia = vi.fn(async () => ({
      kind: "files" as const,
      paths: ["/tmp/wechat_shot.png"],
    }));
    const readAttachmentDataUrl = vi.fn(
      async () =>
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8b8AAAAASUVORK5CYII=",
    );
    Object.assign(window, {
      hermesDesktop: { windowType: "tauri", readClipboardMedia, readAttachmentDataUrl },
    });
    try {
      render(<Harness />);
      const input = screen.getByRole("textbox", { name: "群聊消息" }) as HTMLTextAreaElement;
      fireEvent.paste(input, {
        clipboardData: {
          files: [],
          items: [],
          types: ["text/plain"],
          getData: (type: string) => (type === "text/plain" ? "wechat_shot.png" : ""),
        },
      });
      const tray = await screen.findByTestId("group-attachment-tray");
      expect(within(tray).getByText("wechat_shot.png")).toBeTruthy();
      expect(input.value).toBe("");
    } finally {
      delete (window as { hermesDesktop?: unknown }).hermesDesktop;
    }
  });

  it("粘贴普通文件名文字且剪贴板无图片时自动回填到光标处", async () => {
    const readClipboardMedia = vi.fn(async () => ({ kind: "none" as const }));
    Object.assign(window, { hermesDesktop: { windowType: "tauri", readClipboardMedia } });
    try {
      render(<Harness />);
      const input = screen.getByRole("textbox", { name: "群聊消息" }) as HTMLTextAreaElement;
      fireEvent.change(input, { target: { value: "看看 " } });
      input.setSelectionRange(3, 3);
      fireEvent.paste(input, {
        clipboardData: {
          files: [],
          items: [],
          types: ["text/plain"],
          getData: (type: string) => (type === "text/plain" ? "icon.png" : ""),
        },
      });
      await screen.findByDisplayValue("看看 icon.png");
      expect(screen.queryByTestId("group-attachment-tray")).toBeNull();
    } finally {
      delete (window as { hermesDesktop?: unknown }).hermesDesktop;
    }
  });
});

describe("群聊输入框在成员回答时", () => {
  it("发送按钮变成「排队发送」，并提示会排在后面", () => {
    render(<Harness working />);
    fireEvent.change(screen.getByRole("textbox", { name: "群聊消息" }), { target: { value: "下一个问题" } });
    const send = screen.getByRole("button", { name: "排队发送" }) as HTMLButtonElement;
    expect(send.disabled).toBe(false);
    expect(screen.getByText(/成员正在回答，现在发的消息会排在后面/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "停止" })).toBeTruthy();
  });
});

it("ignores IME confirmation, including the WebKit compositionend tick", async () => {
  const onSend = vi.fn();
  render(<Harness onSend={onSend} />);
  const box = screen.getByRole("textbox", { name: "群聊消息" });
  fireEvent.change(box, { target: { value: "中文" } });
  fireEvent.keyDown(box, { key: "Enter", isComposing: true });
  fireEvent.keyDown(box, { key: "Enter", keyCode: 229 });
  fireEvent.compositionStart(box);
  fireEvent.compositionEnd(box);
  fireEvent.keyDown(box, { key: "Enter" });
  expect(onSend).not.toHaveBeenCalled();
  await new Promise((resolve) => setTimeout(resolve, 0));
  fireEvent.keyDown(box, { key: "Enter" });
  expect(onSend).toHaveBeenCalledTimes(1);
});

it("stops active group generation even while typing, yielding to the top dialog", () => {
  const onStop = vi.fn();
  render(<GroupComposer value="草稿" onChange={vi.fn()} targets={targets} sending={false}
    working stopping={false} onSend={vi.fn()} onStop={onStop} />);
  const box = screen.getByRole("textbox", { name: "群聊消息" });
  const modal = document.createElement("dialog");
  modal.open = true;
  document.body.append(modal);
  fireEvent.keyDown(box, { key: ".", ctrlKey: true });
  expect(onStop).not.toHaveBeenCalled();
  modal.remove();
  expect(fireEvent.keyDown(box, { key: ".", ctrlKey: true })).toBe(false);
  expect(onStop).toHaveBeenCalledTimes(1);
});
