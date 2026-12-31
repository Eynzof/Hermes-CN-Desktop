// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WanderMemoryChatRoute } from "./chat";

const stream = vi.hoisted(() => ({ send: vi.fn(), cancel: vi.fn(), isStreaming: false }));
vi.mock("@/hooks/use-wander-memory", () => ({ useWanderMemoryChatStream: () => stream }));
vi.mock("@/lib/wander-memory", () => ({
  getWanderMemoryClient: () => ({ streamingAvailable: () => true }),
}));
vi.mock("@/components/wander-memory/layout", () => ({
  WanderMemoryLayout: ({ children }: { children: React.ReactNode }) => children,
}));

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(Element.prototype, "scrollTo");
});

it("cancels with document Escape while the composer is disabled, excluding IME and overlays", () => {
  Element.prototype.scrollTo = vi.fn();
  const { rerender } = render(<WanderMemoryChatRoute />);
  const input = screen.getByRole<HTMLInputElement>("textbox");
  fireEvent.change(input, { target: { value: "你好" } });
  fireEvent.keyDown(input, { key: "Enter", isComposing: true });
  fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
  expect(stream.send).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: "Enter" });
  expect(stream.send).toHaveBeenCalledWith("你好");
  stream.isStreaming = true;
  rerender(<WanderMemoryChatRoute />);
  expect(input.disabled).toBe(true);
  fireEvent.keyDown(document, { key: "Escape", isComposing: true });
  fireEvent.keyDown(document, { key: "Escape", keyCode: 229 });
  const menu = document.createElement("div");
  menu.setAttribute("role", "menu");
  document.body.append(menu);
  fireEvent.keyDown(document, { key: "Escape" });
  expect(stream.cancel).not.toHaveBeenCalled();
  menu.remove();
  expect(fireEvent.keyDown(document, { key: "Escape" })).toBe(false);
  expect(stream.cancel).toHaveBeenCalledTimes(1);
});
