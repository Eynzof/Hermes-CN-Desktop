// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MessageTimeline } from "./message-timeline";
import type { ChatMessage } from "./chat-types";
import { DEFAULT_MESSAGE_ACTION_CAPABILITIES } from "@/lib/message-actions";

afterEach(cleanup);

const twoTurnMessages: ChatMessage[] = [
  { id: "u1", rowId: 10, role: "user", createdAt: 1, text: "第一问" },
  { id: "a1", rowId: 11, role: "assistant", createdAt: 2, status: "complete", text: "第一答" },
  { id: "u2", rowId: 12, role: "user", createdAt: 3, text: "第二问" },
  { id: "a2", rowId: 13, role: "assistant", createdAt: 4, status: "complete", text: "第二答" },
];

describe("MessageTimeline single-message actions", () => {
  it("supports inline user edit-and-resend with keepOriginal option", async () => {
    const onEditResend = vi.fn().mockResolvedValue(true);
    const onFork = vi.fn().mockResolvedValue("branch-1");
    const onRegenerate = vi.fn().mockResolvedValue(true);
    const onRewind = vi.fn().mockResolvedValue(true);

    render(
      <MemoryRouter>
        <MessageTimeline
          messages={twoTurnMessages}
          messageActions={{
            capabilities: DEFAULT_MESSAGE_ACTION_CAPABILITIES,
            onEditResend,
            onFork,
            onRegenerate,
            onRewind,
          }}
        />
      </MemoryRouter>,
    );

    // Click "编辑重发" on the first user message.
    const editButtons = screen.getAllByRole("button", { name: "编辑重发" });
    expect(editButtons).toHaveLength(2);
    fireEvent.click(editButtons[0]!);

    const editor = screen.getByRole("textbox", { name: "编辑消息内容" }) as HTMLTextAreaElement;
    expect(editor.value).toBe("第一问");
    fireEvent.change(editor, { target: { value: "修改后的第一问" } });

    const keepCheckbox = screen.getByRole("checkbox");
    fireEvent.click(keepCheckbox);

    fireEvent.click(screen.getByRole("button", { name: "保存并重发" }));

    await waitFor(() => {
      expect(onEditResend).toHaveBeenCalledWith(
        twoTurnMessages[0],
        "修改后的第一问",
        expect.objectContaining({ canEdit: true, editTruncatesMessages: 3 }),
        { keepOriginal: true },
      );
    });
  });

  it("triggers regenerate, fork, and rewind on assistant messages and hides buttons when capabilities degrade", async () => {
    const onRegenerate = vi.fn().mockResolvedValue(true);
    const onFork = vi.fn().mockResolvedValue("branch-2");
    const onRewind = vi.fn().mockResolvedValue(true);

    const { rerender } = render(
      <MemoryRouter>
        <MessageTimeline
          messages={twoTurnMessages}
          messageActions={{
            capabilities: DEFAULT_MESSAGE_ACTION_CAPABILITIES,
            onRegenerate,
            onFork,
            onRewind,
          }}
        />
      </MemoryRouter>,
    );

    const regenButtons = screen.getAllByRole("button", { name: "重新生成" });
    expect(regenButtons).toHaveLength(2);
    fireEvent.click(regenButtons[1]!);
    expect(onRegenerate).toHaveBeenCalledWith(
      twoTurnMessages[3],
      expect.objectContaining({ regenerateIsLastTurn: true }),
    );

    const rewindEarlier = screen.getByRole("button", { name: "回溯到此" });
    fireEvent.click(rewindEarlier);
    expect(onRewind).toHaveBeenCalledWith(
      twoTurnMessages[1],
      expect.objectContaining({ rewindTurns: 1, rewindKeepsCurrentTurn: true }),
    );

    const forkButtons = screen.getAllByRole("button", { name: "从此分叉" });
    expect(forkButtons).toHaveLength(4);
    fireEvent.click(forkButtons[1]!);
    expect(onFork).toHaveBeenCalledWith(twoTurnMessages[1], 1);

    // Capability degradation: unsupported buttons disappear instead of hitting 404.
    rerender(
      <MemoryRouter>
        <MessageTimeline
          messages={twoTurnMessages}
          messageActions={{
            capabilities: { edit: false, regenerate: false, fork: false, rewind: false },
            onRegenerate,
            onFork,
            onRewind,
          }}
        />
      </MemoryRouter>,
    );

    expect(screen.queryByRole("button", { name: "重新生成" })).toBeNull();
    expect(screen.queryByRole("button", { name: "从此分叉" })).toBeNull();
    expect(screen.queryByRole("button", { name: "回溯到此" })).toBeNull();
    expect(screen.queryByRole("button", { name: "撤回本轮" })).toBeNull();
  });
});
