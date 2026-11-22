// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { GooseComposer } from "./goose-composer";
import type { ComposerAttachment } from "./composer-types";

afterEach(cleanup);

it("retains a transient attachment and the draft when a busy submit is blocked", () => {
  const onSend = vi.fn();
  const attachment: ComposerAttachment = {
    id: "f", source: "browser", name: "note.txt", kind: "file", status: "ready",
    file: new File(["hello"], "note.txt"),
  };
  render(<MemoryRouter><GooseComposer loading busySubmitMode="queue" submitShortcut="enter"
    initial="接下来" initialAttachments={[attachment]} onSend={onSend} /></MemoryRouter>);
  const input = screen.getByRole("textbox", { name: "输入消息" }) as HTMLTextAreaElement;
  expect(screen.getByText(/此附件无法保存在队列中/)).toBeTruthy();
  expect((screen.getByRole("button", { name: "加入发送队列" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.keyDown(input, { key: "Enter" });
  expect(input.value).toBe("接下来");
  expect(onSend).not.toHaveBeenCalled();
});

it("submits the safe attachment and edited text once using the configured Enter shortcut", async () => {
  const onSend = vi.fn();
  const attachment: ComposerAttachment = {
    id: "a", source: "path", name: "note.txt", path: "/work/note.txt", kind: "file", status: "ready",
  };
  render(<MemoryRouter><GooseComposer loading busySubmitMode="queue" submitShortcut="enter"
    initial="接下来" initialAttachments={[attachment]} onSend={onSend} /></MemoryRouter>);
  const input = screen.getByRole("textbox", { name: "输入消息" }) as HTMLTextAreaElement;
  fireEvent.change(input, { target: { value: "编辑后的消息" } });
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(input.value).toBe(""));
  expect(onSend).toHaveBeenCalledTimes(1);
  expect(onSend.mock.calls[0]?.[0]).toMatchObject({ text: "编辑后的消息", attachments: [attachment] });
});
