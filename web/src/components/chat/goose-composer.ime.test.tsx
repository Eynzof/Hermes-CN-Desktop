// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { GooseComposer } from "./goose-composer";

afterEach(cleanup);

it.each(["enter", "ctrl-enter"] as const)(
  "keeps IME confirmation in the draft after compositionend with %s submit",
  async (shortcut) => {
    const onSend = vi.fn();
    render(<MemoryRouter><GooseComposer initial="你你hermes" submitShortcut={shortcut} onSend={onSend} /></MemoryRouter>);
    const input = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "输入消息" });
    const ctrlKey = shortcut === "ctrl-enter";
    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, { key: " ", keyCode: 32, isComposing: true });
    fireEvent.keyDown(input, { key: "1", keyCode: 49, isComposing: true });
    fireEvent.compositionEnd(input, { data: "hermes" });
    // The IME can deliver the confirming key after the composition flag clears.
    await new Promise(resolve => setTimeout(resolve, 0));
    fireEvent.keyDown(input, { key: "Process", keyCode: 229, ctrlKey });
    expect(fireEvent.keyDown(input, { key: "Enter", keyCode: 229, ctrlKey })).toBe(true);
    if (ctrlKey) expect(fireEvent.keyDown(input, { key: "Enter", keyCode: 13 })).toBe(true);
    expect(input.value).toBe("你你hermes");
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter", keyCode: 13, ctrlKey });
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
  },
);

it.each(["MacIntel", "Win32"])("focuses, attaches and stops without opting in to Escape on %s", (platform) => {
  const spy = vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
  const mod = platform === "MacIntel" ? { metaKey: true } : { ctrlKey: true };
  const stop = vi.fn();
  const view = (loading: boolean) => <MemoryRouter>
    <GooseComposer initial="保留草稿" onSend={vi.fn()} loading={loading} onStop={stop} />
  </MemoryRouter>;
  const { container, rerender } = render(view(false));
  const input = screen.getByRole("textbox", { name: "输入消息" });
  const picker = vi.spyOn(container.querySelector<HTMLInputElement>('input[type=file]')!, "click").mockImplementation(() => {});
  try {
    input.blur();
    expect(fireEvent.keyDown(window, { key: "l", ...mod })).toBe(false);
    expect(document.activeElement).toBe(input);
    expect(fireEvent.keyDown(input, { key: "u", ...mod })).toBe(false);
    expect(picker).toHaveBeenCalledTimes(1);
    expect(fireEvent.keyDown(input, { key: ".", ...mod })).toBe(true);
    rerender(view(true));
    fireEvent.keyDown(input, { key: "Escape" });
    fireEvent.keyDown(input, { key: ".", ...mod, isComposing: true });
    expect(stop).not.toHaveBeenCalled();
    expect(fireEvent.keyDown(input, { key: ".", ...mod })).toBe(false);
    expect(stop).toHaveBeenCalledTimes(1);
  } finally {
    spy.mockRestore();
    picker.mockRestore();
  }
});
