import { describe, expect, it } from "vitest";
import { composerSubmitShortcutHint, shouldSubmitComposerKey } from "./composer-submit-shortcut";

describe("shouldSubmitComposerKey", () => {
  it("uses Enter to submit and Shift+Enter to insert a newline by default", () => {
    expect(shouldSubmitComposerKey({ key: "Enter" })).toBe(true);
    expect(shouldSubmitComposerKey({ key: "Enter", shiftKey: true })).toBe(false);
    expect(shouldSubmitComposerKey({ key: "Enter", ctrlKey: true })).toBe(false);
  });

  it("uses Ctrl+Enter to submit when the shortcut preference selects it", () => {
    expect(shouldSubmitComposerKey({ key: "Enter" }, "ctrl-enter")).toBe(false);
    expect(shouldSubmitComposerKey({ key: "Enter", ctrlKey: true }, "ctrl-enter")).toBe(true);
    expect(shouldSubmitComposerKey({ key: "Enter", ctrlKey: true, shiftKey: true }, "ctrl-enter")).toBe(false);
  });

  it("keeps Enter submit explicit", () => {
    expect(shouldSubmitComposerKey({ key: "Enter" }, "enter")).toBe(true);
    expect(shouldSubmitComposerKey({ key: "Enter", shiftKey: true }, "enter")).toBe(false);
    expect(shouldSubmitComposerKey({ key: "Enter", ctrlKey: true }, "enter")).toBe(false);
  });

  it.each(["macos", "windows", "linux"] as const)("uses the platform modifier on %s", (os) => {
    const shortcut = "ctrl-enter";
    expect(shouldSubmitComposerKey({ key: "Enter", ctrlKey: true }, shortcut, os)).toBe(true);
    expect(shouldSubmitComposerKey({ key: "Enter", metaKey: true }, shortcut, os)).toBe(os === "macos");
    expect(shouldSubmitComposerKey({ key: "Enter" }, shortcut, os)).toBe(false);
    expect(shouldSubmitComposerKey({ key: "Enter", metaKey: true, shiftKey: true }, shortcut, os)).toBe(false);
    expect(shouldSubmitComposerKey({ key: "Enter", metaKey: true }, "enter", os)).toBe(true);
  });

  it("does not submit during IME composition or Alt+Enter", () => {
    expect(shouldSubmitComposerKey({ key: "Enter", isComposing: true })).toBe(false);
    expect(shouldSubmitComposerKey({ key: "Enter", altKey: true })).toBe(false);
    expect(shouldSubmitComposerKey({ key: "Enter", ctrlKey: true, altKey: true })).toBe(false);
    expect(shouldSubmitComposerKey({ key: "a" })).toBe(false);
  });
});

describe("composerSubmitShortcutHint", () => {
  it("keeps UI hints aligned with the selected shortcut", () => {
    expect(composerSubmitShortcutHint("ctrl-enter", "windows")).toBe("Ctrl+Enter 发送；Enter 换行");
    expect(composerSubmitShortcutHint("ctrl-enter", "macos")).toBe("⌘Enter 发送；Enter 换行");
    expect(composerSubmitShortcutHint("enter", "windows")).toBe("Enter 发送；Shift+Enter 换行");
    expect(composerSubmitShortcutHint("enter", "macos")).toBe("Enter 发送；⇧Enter 换行");
  });
});
