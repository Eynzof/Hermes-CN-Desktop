// @vitest-environment jsdom
import { cleanup, fireEvent, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useTimelineShortcuts } from "./use-timeline-shortcuts";
import { copyTextToClipboard } from "@/lib/workbench-clipboard";

vi.mock("@/lib/workbench-clipboard", () => ({ copyTextToClipboard: vi.fn(async () => true) }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  document.body.replaceChildren();
});

it.each(["MacIntel", "Win32"])("copies only assistant text and only jumps from empty inputs on %s", (platform) => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
  const mod = platform === "MacIntel" ? { metaKey: true } : { ctrlKey: true };
  const jump = vi.fn();
  const { rerender } = renderHook((active: boolean) => useTimelineShortcuts(active, [
    { id: "a", role: "assistant", text: "旧回复", createdAt: 1 },
    { id: "b", role: "assistant", text: "最新回复", reasoning: "思考", createdAt: 2 },
    { id: "c", role: "user", text: "下一条提问", createdAt: 3 },
  ], jump), { initialProps: true });
  const input = document.createElement("textarea");
  document.body.append(input);
  const copy = () => fireEvent.keyDown(input, { ...mod, key: "C", shiftKey: true });
  const latest = () => fireEvent.keyDown(input, { ...mod, key: "ArrowDown" });
  input.className = "xterm-helper-textarea";
  expect(copy()).toBe(true);
  input.className = "";
  const selection = vi.spyOn(window, "getSelection").mockReturnValue({ toString: () => " " } as Selection);
  expect(copy()).toBe(true);
  selection.mockRestore();
  expect(copyTextToClipboard).not.toHaveBeenCalled();
  expect(copy()).toBe(false);
  expect(copyTextToClipboard).toHaveBeenCalledWith("最新回复");
  input.value = " ";
  expect(latest()).toBe(true);
  expect(jump).not.toHaveBeenCalled();
  input.value = "";
  expect(latest()).toBe(false);
  expect(jump).toHaveBeenCalledOnce();
  rerender(false);
  expect(copy()).toBe(true);
  expect(latest()).toBe(true);
});
