// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { isCommandPaletteShortcut } from "./command-palette-shortcut";

function makeTerminalElement(): HTMLElement {
  const wrapper = document.createElement("div");
  wrapper.className = "xterm";
  const textarea = document.createElement("textarea");
  textarea.className = "xterm-helper-textarea";
  wrapper.appendChild(textarea);
  return textarea;
}

describe("isCommandPaletteShortcut (H277b)", () => {
  it("opens on macOS ⌘K outside terminal and rejects macOS Ctrl+K everywhere", () => {
    expect(isCommandPaletteShortcut({ key: "k", metaKey: true }, "macos")).toBe(true);
    expect(isCommandPaletteShortcut({ key: "K", ctrlKey: true }, "macos")).toBe(false);
  });

  it("rejects both ⌘K and Ctrl+K when focus is inside terminal across all platforms", () => {
    const termTarget = makeTerminalElement();
    expect(
      isCommandPaletteShortcut({ key: "k", metaKey: true, target: termTarget }, "macos"),
    ).toBe(false);
    expect(
      isCommandPaletteShortcut({ key: "k", ctrlKey: true, target: termTarget }, "macos"),
    ).toBe(false);
    expect(
      isCommandPaletteShortcut({ key: "k", ctrlKey: true, target: termTarget }, "windows"),
    ).toBe(false);
    expect(
      isCommandPaletteShortcut({ key: "k", ctrlKey: true, target: termTarget }, "linux"),
    ).toBe(false);
  });

  it("opens on Windows/Linux Ctrl+K outside terminal and allows ⌘⇧P / Ctrl+Shift+P even inside terminal", () => {
    const termTarget = makeTerminalElement();
    expect(isCommandPaletteShortcut({ key: "K", ctrlKey: true }, "windows")).toBe(true);
    expect(isCommandPaletteShortcut({ key: "k", metaKey: true }, "windows")).toBe(false);
    expect(
      isCommandPaletteShortcut({ key: "p", metaKey: true, shiftKey: true, target: termTarget }, "macos"),
    ).toBe(true);
    expect(
      isCommandPaletteShortcut({ key: "P", ctrlKey: true, shiftKey: true, target: termTarget }, "windows"),
    ).toBe(true);
  });

  it("rejects unrelated modifiers and IME composition", () => {
    expect(isCommandPaletteShortcut({ key: "k" }, "macos")).toBe(false);
    expect(isCommandPaletteShortcut({ key: "p", metaKey: true }, "macos")).toBe(false);
    expect(isCommandPaletteShortcut({ key: "k", metaKey: true, shiftKey: true }, "macos")).toBe(false);
    expect(isCommandPaletteShortcut({ key: "k", ctrlKey: true, altKey: true }, "windows")).toBe(false);
    expect(isCommandPaletteShortcut({ key: "k", metaKey: true, isComposing: true }, "macos")).toBe(false);
    expect(isCommandPaletteShortcut({ key: "k", metaKey: true, keyCode: 229 }, "macos")).toBe(false);
  });
});
