// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GooseComposer } from "./goose-composer";
import { extractRecallHistory, isOnFirstLine, isOnLastLine } from "./use-composer-recall";

afterEach(cleanup);

describe("useComposerRecall helpers", () => {
  it("detects first-line and last-line cursor positions", () => {
    expect(isOnFirstLine("line1\nline2", 3)).toBe(true);
    expect(isOnFirstLine("line1\nline2", 6)).toBe(false);
    expect(isOnLastLine("line1\nline2", 8)).toBe(true);
    expect(isOnLastLine("line1\nline2", 2)).toBe(false);
  });

  it("extracts chronological non-empty user prompts excluding skill invocations", () => {
    const history = extractRecallHistory([
      { id: "1", role: "user", text: "第一句", createdAt: 1 },
      { id: "2", role: "assistant", text: "回复", createdAt: 2 },
      { id: "3", role: "user", text: "   ", createdAt: 3 },
      { id: "4", role: "user", text: "第二句", createdAt: 4 },
    ]);
    expect(history).toEqual(["第一句", "第二句"]);
  });
});

describe("GooseComposer ArrowUp/ArrowDown history recall", () => {
  it("snapshots draft, navigates history, remembers per-entry edits, and restores draft on ArrowDown/Escape", () => {
    render(
      <MemoryRouter>
        <GooseComposer
          initial="正在写的草稿"
          recallHistory={["最早的问题", "上一条问题"]}
          onSend={vi.fn()}
        />
      </MemoryRouter>,
    );

    const textarea = screen.getByRole("textbox", { name: "输入消息" }) as HTMLTextAreaElement;
    textarea.setSelectionRange(2, 2);

    // ArrowUp recalls newest history entry and shows footer hint
    fireEvent.keyDown(textarea, { key: "ArrowUp" });
    expect(textarea.value).toBe("上一条问题");
    expect(screen.getByTestId("composer-recall-hint").textContent).toContain("回忆历史消息 · Esc 返回草稿");

    // Edit the recalled entry while browsing
    fireEvent.change(textarea, { target: { value: "上一条问题（已修改）" } });
    textarea.setSelectionRange(0, 0);

    // ArrowUp steps to older entry
    fireEvent.keyDown(textarea, { key: "ArrowUp" });
    expect(textarea.value).toBe("最早的问题");

    // ArrowDown returns to edited entry with edits preserved
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    fireEvent.keyDown(textarea, { key: "ArrowDown" });
    expect(textarea.value).toBe("上一条问题（已修改）");

    // ArrowDown past newest restores snapshotted original draft
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    fireEvent.keyDown(textarea, { key: "ArrowDown" });
    expect(textarea.value).toBe("正在写的草稿");
    expect(screen.queryByTestId("composer-recall-hint")).toBeNull();

    // Recall again and press Escape -> restores original draft
    textarea.setSelectionRange(0, 0);
    fireEvent.keyDown(textarea, { key: "ArrowUp" });
    expect(textarea.value).toBe("上一条问题（已修改）");
    fireEvent.keyDown(textarea, { key: "Escape" });
    expect(textarea.value).toBe("正在写的草稿");
    expect(screen.queryByTestId("composer-recall-hint")).toBeNull();
  });

  it("restores snapshotted draft after sending a recalled prompt", async () => {
    const onSend = vi.fn(async (_payload: unknown) => {});
    render(
      <MemoryRouter>
        <GooseComposer
          initial="未完成的草稿"
          submitShortcut="enter"
          recallHistory={["历史指令 A"]}
          onSend={onSend}
        />
      </MemoryRouter>,
    );

    const textarea = screen.getByRole("textbox", { name: "输入消息" }) as HTMLTextAreaElement;
    textarea.setSelectionRange(0, 0);
    fireEvent.keyDown(textarea, { key: "ArrowUp" });
    expect(textarea.value).toBe("历史指令 A");

    fireEvent.keyDown(textarea, { key: "Enter" });
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(onSend.mock.calls[0]?.[0]).toMatchObject({ text: "历史指令 A" });
    await waitFor(() => expect(textarea.value).toBe("未完成的草稿"));
    expect(screen.queryByTestId("composer-recall-hint")).toBeNull();
  });

  it("does not trigger recall when not on first line, has selection, or IME composing", () => {
    render(
      <MemoryRouter>
        <GooseComposer
          initial={"第一行\n第二行"}
          recallHistory={["历史消息"]}
          onSend={vi.fn()}
        />
      </MemoryRouter>,
    );

    const textarea = screen.getByRole("textbox", { name: "输入消息" }) as HTMLTextAreaElement;

    // Cursor on second line
    textarea.setSelectionRange(5, 5);
    fireEvent.keyDown(textarea, { key: "ArrowUp" });
    expect(textarea.value).toBe("第一行\n第二行");

    // Non-empty selection on first line
    textarea.setSelectionRange(0, 2);
    fireEvent.keyDown(textarea, { key: "ArrowUp" });
    expect(textarea.value).toBe("第一行\n第二行");

    // IME composing
    textarea.setSelectionRange(0, 0);
    fireEvent.compositionStart(textarea);
    fireEvent.keyDown(textarea, { key: "ArrowUp" });
    expect(textarea.value).toBe("第一行\n第二行");
  });

  it("P0-4: ignores modifier key chords (Shift/Meta/Ctrl/Alt+Shift + Arrow/Escape)", () => {
    render(
      <MemoryRouter>
        <GooseComposer initial="原始草稿" recallHistory={["历史消息"]} onSend={vi.fn()} />
      </MemoryRouter>,
    );

    const textarea = screen.getByRole("textbox", { name: "输入消息" }) as HTMLTextAreaElement;
    textarea.setSelectionRange(0, 0);

    fireEvent.keyDown(textarea, { key: "ArrowUp", shiftKey: true });
    fireEvent.keyDown(textarea, { key: "ArrowUp", metaKey: true });
    fireEvent.keyDown(textarea, { key: "ArrowUp", ctrlKey: true });
    fireEvent.keyDown(textarea, { key: "ArrowUp", altKey: true, shiftKey: true });
    expect(textarea.value).toBe("原始草稿");
    expect(screen.queryByTestId("composer-recall-hint")).toBeNull();

    // Enter recall cleanly, then verify modified ArrowDown / Escape do not hijack
    fireEvent.keyDown(textarea, { key: "ArrowUp" });
    expect(textarea.value).toBe("历史消息");
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    fireEvent.keyDown(textarea, { key: "ArrowDown", altKey: true, shiftKey: true });
    fireEvent.keyDown(textarea, { key: "Escape", metaKey: true });
    expect(textarea.value).toBe("历史消息");
  });

  it("P1-6: does not overwrite persisted draft via onDraftChange while recalling, and resets recall on external prefill", () => {
    const onDraftChange = vi.fn();
    const { rerender } = render(
      <MemoryRouter>
        <GooseComposer
          initial="原始草稿"
          initialNonce={0}
          recallHistory={["历史记录一"]}
          onDraftChange={onDraftChange}
          onSend={vi.fn()}
        />
      </MemoryRouter>,
    );

    const textarea = screen.getByRole("textbox", { name: "输入消息" }) as HTMLTextAreaElement;
    onDraftChange.mockClear();

    // Entering recall & editing recalled history must NOT overwrite persisted draft
    textarea.setSelectionRange(0, 0);
    fireEvent.keyDown(textarea, { key: "ArrowUp" });
    expect(textarea.value).toBe("历史记录一");
    fireEvent.change(textarea, { target: { value: "历史记录一（临时改）" } });
    expect(onDraftChange).not.toHaveBeenCalled();

    // External prefill via initial/initialNonce resets recall mode cleanly
    rerender(
      <MemoryRouter>
        <GooseComposer
          initial="外部拉回的消息"
          initialNonce={1}
          recallHistory={["历史记录一"]}
          onDraftChange={onDraftChange}
          onSend={vi.fn()}
        />
      </MemoryRouter>,
    );
    expect(textarea.value).toBe("外部拉回的消息");
    expect(screen.queryByTestId("composer-recall-hint")).toBeNull();
    // Pressing Escape now must NOT revert to old snapshot
    fireEvent.keyDown(textarea, { key: "Escape" });
    expect(textarea.value).toBe("外部拉回的消息");
  });
});
