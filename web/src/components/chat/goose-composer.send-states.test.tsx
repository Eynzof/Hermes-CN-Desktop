// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { GooseComposer } from "./goose-composer";

afterEach(() => cleanup());

function renderComposer(props: Partial<Parameters<typeof GooseComposer>[0]> = {}) {
  render(<QueryClientProvider client={new QueryClient()}><MemoryRouter>
    <GooseComposer onSend={vi.fn()} {...props} />
  </MemoryRouter></QueryClientProvider>);
}

function sendButtons() {
  return screen.queryAllByRole("button").filter((button) => button.className.includes("sendButton") && button.getAttribute("data-mode") !== "stop");
}

it("空输入时发送键是暗的，有内容后变亮", () => {
  renderComposer();
  const [send] = sendButtons();
  expect(send).toBeTruthy();
  expect((send as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "你好" } });
  expect((sendButtons()[0] as HTMLButtonElement).disabled).toBe(false);
  expect(sendButtons()[0]!.getAttribute("data-ready")).toBe("true");
});

it("回复中只显示「停止」方钮；输入内容后旁边出现发送键（排队 / 立即发送）", () => {
  renderComposer({ loading: true, onStop: vi.fn(), busySubmitMode: "queue" });
  expect(screen.getByRole("button", { name: "停止回复" })).toBeTruthy();
  expect(sendButtons()).toHaveLength(0);
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "顺便看下内存" } });
  expect(screen.getByRole("button", { name: "停止回复" })).toBeTruthy();
  expect(sendButtons()).toHaveLength(1);
});

it("工作区 / 模型 / 思考这排 chip 放在卡片外面", () => {
  renderComposer({ reasoningPicker: { value: null, onSelect: vi.fn() } });
  const chip = screen.getByTitle(/思考强度/);
  expect(chip.closest("[class*=chipRow]")).toBeTruthy();
  expect(chip.closest("[class*=box]")).toBeNull();
});
