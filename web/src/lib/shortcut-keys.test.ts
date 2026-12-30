import { describe, expect, it } from "vitest";
import { altKey, formatShortcut, formatZoomShortcuts, modKey } from "./shortcut-keys";

describe("shortcut-keys", () => {
  it("formats macOS modifier glyphs", () => {
    expect(modKey("macos")).toBe("⌘");
    expect(altKey("macos")).toBe("⌥");
    expect(formatShortcut("F", { os: "macos" })).toBe("⌘F");
    expect(formatShortcut("Enter", { os: "macos" })).toBe("⌘Enter");
    expect(formatShortcut("K", { shift: true, os: "macos" })).toBe("⌘⇧K");
    expect(formatShortcut("P", { alt: true, shift: true, os: "macos" })).toBe("⌘⌥⇧P");
    expect(formatZoomShortcuts("macos")).toBe("⌘- / ⌘+ / ⌘0");
  });

  it("formats Windows and Linux Ctrl+ shortcuts without macOS glyphs", () => {
    for (const os of ["windows", "linux", "unknown"] as const) {
      expect(modKey(os)).toBe("Ctrl");
      expect(altKey(os)).toBe("Alt");
      expect(formatShortcut("C", { os })).toBe("Ctrl+C");
      expect(formatShortcut("Enter", { os })).toBe("Ctrl+Enter");
      expect(formatShortcut("K", { shift: true, os })).toBe("Ctrl+Shift+K");
      expect(formatShortcut("P", { alt: true, shift: true, os })).toBe("Ctrl+Alt+Shift+P");
      expect(formatZoomShortcuts(os)).toBe("Ctrl+- / Ctrl++ / Ctrl+0");
    }
  });
});
