// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { GooseComposer } from "./goose-composer";
import type { ComposerAttachment, ComposerDraftController } from "./composer-types";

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
  expect(screen.getByText(/这个附件无法排队发送/)).toBeTruthy();
  expect((screen.getByRole("button", { name: "排队发送" }) as HTMLButtonElement).disabled).toBe(true);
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

it("applies an edited queue entry's attachments only once per edit, including after send", async () => {
  const onSend = vi.fn();
  const attachment: ComposerAttachment = {
    id: "edit", source: "path", path: "/work/review.txt", name: "review.txt", kind: "file", status: "ready",
  };
  function composer(editing: boolean) {
    return <MemoryRouter><GooseComposer loading busySubmitMode="queue" submitShortcut="enter"
      initial={editing ? "继续修订" : ""} initialNonce={editing ? 7 : 0}
      initialAttachments={editing ? [attachment] : undefined} onSend={onSend} /></MemoryRouter>;
  }
  const { rerender } = render(composer(true));
  const chips = () => screen.queryAllByRole("button", { name: "移除 review.txt" });
  expect(chips()).toHaveLength(1);
  rerender(composer(true));
  rerender(composer(false));
  rerender(composer(true));
  expect(chips()).toHaveLength(1);
  fireEvent.keyDown(screen.getByRole("textbox", { name: "输入消息" }), { key: "Enter" });
  await waitFor(() => expect(chips()).toHaveLength(0));
  expect(onSend).toHaveBeenCalledTimes(1);
  expect(onSend.mock.calls[0]?.[0]).toMatchObject({ attachments: [attachment] });
  rerender(composer(false));
  rerender(composer(true));
  expect(chips()).toHaveLength(0);
});

it.each(["下一条", "原来的文字"])("preserves edits made before a submitted draft is released: %s", async (next) => {
  let finish!: () => void;
  const onSend = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
  const draftChanged = vi.fn();
  const original: ComposerAttachment = {
    id: "sent", source: "path", path: "/work/original.txt", name: "original.txt", kind: "file", status: "ready",
  };
  const { container } = render(<MemoryRouter><GooseComposer initial="原来的文字"
    initialAttachments={[original]} onSend={onSend} onDraftChange={draftChanged} /></MemoryRouter>);
  const input = screen.getByRole("textbox", { name: "输入消息" }) as HTMLTextAreaElement;
  fireEvent.click(screen.getByRole("button", { name: "发送消息" }));
  expect(onSend).toHaveBeenCalledTimes(1);
  fireEvent.change(input, { target: { value: "" } });
  fireEvent.change(input, { target: { value: next } });
  fireEvent.change(container.querySelector('input[type="file"]')!, {
    target: { files: [new File(["next"], "next.txt", { type: "text/plain" })] },
  });
  await screen.findByRole("button", { name: "移除 next.txt" });
  await act(async () => { finish(); });
  expect(screen.queryByRole("button", { name: "移除 original.txt" })).toBeNull();
  expect(screen.getByRole("button", { name: "移除 next.txt" })).toBeTruthy();
  expect(input.value).toBe(next);
  expect(draftChanged).toHaveBeenLastCalledWith(next);
});

it("queues an edited draft during handoff without sending either draft or its attachments twice", async () => {
  const finish: Array<() => void> = [];
  const onSend = vi.fn(() => new Promise<void>((resolve) => finish.push(resolve)));
  const attachment: ComposerAttachment = {
    id: "original", source: "path", path: "/work/original.txt", name: "original.txt", kind: "file", status: "ready",
  };
  const composer = (busy: boolean) => (
    <MemoryRouter><GooseComposer loading={busy} busySubmitMode={busy ? "queue" : undefined}
      initial="第一条" initialAttachments={[attachment]} submitShortcut="enter" onSend={onSend} /></MemoryRouter>
  );
  const { rerender } = render(composer(false));
  const field = screen.getByRole("textbox", { name: "输入消息" }) as HTMLTextAreaElement;
  const enter = () => fireEvent.keyDown(field, { key: "Enter" });
  enter();
  enter();
  expect(onSend).toHaveBeenCalledTimes(1);
  expect(field.value).toBe("第一条");
  fireEvent.change(field, { target: { value: "第二条" } });
  enter();
  expect(onSend).toHaveBeenCalledTimes(1);
  expect(screen.getByText("上一条还在发送，请稍等。")).toBeTruthy();
  expect((screen.getByRole("button", { name: "发送消息" }) as HTMLButtonElement).disabled).toBe(true);
  rerender(composer(true));
  const queue = screen.getByRole("button", { name: "立即发送" }) as HTMLButtonElement;
  expect(queue.disabled).toBe(false);
  fireEvent.click(queue);
  enter();
  expect(queue.disabled).toBe(true);
  expect(onSend).toHaveBeenCalledTimes(2);
  expect(onSend.mock.calls).toMatchObject([[{ text: "第一条", attachments: [attachment] }, {}], [{ text: "第二条", attachments: [] }, {}]]);
  fireEvent.change(field, { target: { value: "留作下一条的草稿" } });
  await act(async () => { finish[1](); });
  await act(async () => { finish[0](); });
  expect(field.value).toBe("留作下一条的草稿");
  expect(screen.queryByRole("button", { name: "移除 original.txt" })).toBeNull();
  expect(onSend).toHaveBeenCalledTimes(2);
});

it("sends now with Enter and queues with Alt+Enter while a reply is running", () => {
  const onSend = vi.fn((_payload: unknown, _controls: unknown) => Promise.resolve());
  render(<MemoryRouter><GooseComposer loading busySubmitMode="queue" initial="换个方向" submitShortcut="enter" onSend={onSend} /></MemoryRouter>);
  const field = screen.getByRole("textbox", { name: "输入消息" }) as HTMLTextAreaElement;
  fireEvent.keyDown(field, { key: "Enter", altKey: true });
  expect(onSend).toHaveBeenLastCalledWith(expect.objectContaining({ text: "换个方向", deliveryMode: "queue" }), expect.anything());
});

it("defaults Enter to send-now (steer) for plain text while a reply is running", () => {
  const onSend = vi.fn((_payload: unknown, _controls: unknown) => Promise.resolve());
  render(<MemoryRouter><GooseComposer loading busySubmitMode="queue" initial="换个方向" submitShortcut="enter" onSend={onSend} /></MemoryRouter>);
  fireEvent.keyDown(screen.getByRole("textbox", { name: "输入消息" }), { key: "Enter" });
  expect(onSend).toHaveBeenLastCalledWith(expect.objectContaining({ deliveryMode: "steer" }), expect.anything());
});

it("never adds a delivery mode when idle", () => {
  const onSend = vi.fn((_payload: unknown, _controls: unknown) => Promise.resolve());
  render(<MemoryRouter><GooseComposer initial="你好" submitShortcut="enter" onSend={onSend} /></MemoryRouter>);
  fireEvent.keyDown(screen.getByRole("textbox", { name: "输入消息" }), { key: "Enter" });
  expect(onSend.mock.calls[0]![0]).not.toHaveProperty("deliveryMode");
});

it("P1-7: draftControllerRef reads live edited text/attachments and clearDraftIfVersion only clears matching draft version", () => {
  const controllerRef: { current: ComposerDraftController | null } = { current: null };
  const attachment: ComposerAttachment = {
    id: "att-1",
    source: "path",
    path: "/work/spec.md",
    name: "spec.md",
    kind: "file",
    status: "ready",
  };
  render(
    <MemoryRouter>
      <GooseComposer
        initial="原始草稿"
        initialNonce={1}
        initialAttachments={[attachment]}
        draftControllerRef={controllerRef}
        onSend={vi.fn()}
      />
    </MemoryRouter>,
  );
  const field = screen.getByRole("textbox", { name: "输入消息" }) as HTMLTextAreaElement;
  fireEvent.change(field, { target: { value: "用户刚修改的草稿" } });
  const snap1 = controllerRef.current!.readDraft();
  expect(snap1.text).toBe("用户刚修改的草稿");
  expect(snap1.attachments).toHaveLength(1);

  // Removing the attachment advances draft version.
  fireEvent.click(screen.getByRole("button", { name: "移除 spec.md" }));
  const snap2 = controllerRef.current!.readDraft();
  expect(snap2.attachments).toHaveLength(0);
  expect(snap2.version).not.toBe(snap1.version);

  // Stale version MUST NOT clear the user's newer draft!
  act(() => {
    controllerRef.current!.clearDraftIfVersion(snap1.version);
  });
  expect(field.value).toBe("用户刚修改的草稿");

  // Matching version clears cleanly.
  act(() => {
    controllerRef.current!.clearDraftIfVersion(snap2.version);
  });
  expect(field.value).toBe("");
});
