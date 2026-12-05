// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import type { ReactElement } from "react";
import type { ChatMessage } from "./chat-types";
import { MessageTimeline, type MessageActionHandlers } from "./message-timeline";

afterEach(() => cleanup());

const renderInRouter = (ui: ReactElement) => render(<MemoryRouter>{ui}</MemoryRouter>);

const messages: ChatMessage[] = [
  { id: "u1", role: "user", createdAt: 1, text: "记住 7", rowId: 1 },
  { id: "a1", role: "assistant", createdAt: 2, status: "complete", text: "好的", rowId: 2 },
  { id: "u2", role: "user", createdAt: 3, text: "数字是几", rowId: 3 },
  { id: "a2", role: "assistant", createdAt: 4, status: "complete", text: "7", rowId: 4 },
];

function handlers(): Required<MessageActionHandlers> {
  return { onEdit: vi.fn(), onRegenerate: vi.fn(), onBranch: vi.fn(), onUndo: vi.fn() };
}

it("shows edit on user messages and regenerate / branch / more only where they apply", () => {
  renderInRouter(<MessageTimeline messages={messages} messageActions={handlers()} />);
  expect(screen.getAllByRole("button", { name: /编辑/ })).toHaveLength(2);
  expect(screen.getAllByRole("button", { name: /重新生成/ })).toHaveLength(1);
  expect(screen.getAllByRole("button", { name: /从这里分叉/ })).toHaveLength(2);
  expect(screen.getAllByRole("button", { name: "更多操作" })).toHaveLength(1);
});

it("hides every action while a reply is running (no handlers)", () => {
  renderInRouter(<MessageTimeline messages={messages} />);
  expect(screen.queryByRole("button", { name: /编辑|重新生成|从这里分叉/ })).toBeNull();
});

it("hides actions on messages that are not persisted yet", () => {
  renderInRouter(<MessageTimeline messages={messages.map((m) => ({ ...m, rowId: undefined }))} messageActions={handlers()} />);
  expect(screen.queryByRole("button", { name: /编辑|重新生成|从这里分叉/ })).toBeNull();
});

it("regenerate passes the last user question; branch passes the reply", () => {
  const h = handlers();
  renderInRouter(<MessageTimeline messages={messages} messageActions={h} />);
  fireEvent.click(screen.getByRole("button", { name: /重新生成/ }));
  expect(h.onRegenerate).toHaveBeenCalledWith(messages[2]);
  fireEvent.click(screen.getAllByRole("button", { name: /从这里分叉/ })[0]!);
  expect(h.onBranch).toHaveBeenCalledWith(messages[1]);
});

it("edits a user message inline: Enter sends, Escape cancels", () => {
  const h = handlers();
  renderInRouter(<MessageTimeline messages={messages} messageActions={h} />);
  fireEvent.click(screen.getAllByRole("button", { name: /编辑/ })[1]!);
  const box = screen.getByRole("textbox", { name: "编辑消息" });
  fireEvent.keyDown(box, { key: "Escape" });
  expect(screen.queryByRole("textbox", { name: "编辑消息" })).toBeNull();
  fireEvent.click(screen.getAllByRole("button", { name: /编辑/ })[1]!);
  fireEvent.change(screen.getByRole("textbox", { name: "编辑消息" }), { target: { value: "数字乘以 3 是几" } });
  fireEvent.keyDown(screen.getByRole("textbox", { name: "编辑消息" }), { key: "Enter" });
  expect(h.onEdit).toHaveBeenCalledWith(messages[2], "数字乘以 3 是几");
});
