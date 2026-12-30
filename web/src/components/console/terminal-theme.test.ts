// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { buildXtermTheme, resolveTerminalAppearance } from "./terminal-theme";

describe("terminal-theme (H277b)", () => {
  it("follows light-modern by default and respects forceDarkInLight override", () => {
    expect(resolveTerminalAppearance("light-modern", false)).toBe("light");
    expect(resolveTerminalAppearance("light-modern", true)).toBe("dark");
    expect(resolveTerminalAppearance("dark-modern", false)).toBe("dark");
    expect(resolveTerminalAppearance("dark-modern", true)).toBe("dark");
  });

  it("provides soft high-contrast light palette and carbon dark palette without harsh #080807/#000", () => {
    const light = buildXtermTheme("light");
    const dark = buildXtermTheme("dark");

    expect(light.appearance).toBe("light");
    expect(light.xterm.background).not.toBe("#000000");
    expect(light.xterm.background).not.toBe("#080807");
    expect(light.xterm.foreground).toBe("#18181b");

    expect(dark.appearance).toBe("dark");
    expect(dark.xterm.background).toBe("#141416");
    expect(dark.xterm.background).not.toBe("#080807");
    expect(dark.xterm.cursor).not.toBe("#ffb35c");

    // Search decorations must use #RRGGBB format required by @xterm/addon-search
    expect(light.searchDecorations.matchBackground).toMatch(/^#[0-9a-fA-F]{6}$/);
    expect(light.searchDecorations.activeMatchBackground).toMatch(/^#[0-9a-fA-F]{6}$/);
    expect(dark.searchDecorations.matchBackground).toMatch(/^#[0-9a-fA-F]{6}$/);
    expect(dark.searchDecorations.activeMatchBackground).toMatch(/^#[0-9a-fA-F]{6}$/);
  });
});
