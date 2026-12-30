// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { buildXtermTheme, resolveTerminalAppearance } from "./terminal-theme";

function linearize(c: number): number {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function hexLuminance(hex: string): number {
  const clean = hex.replace(/^#/, "");
  const r = Number.parseInt(clean.slice(0, 2), 16) / 255;
  const g = Number.parseInt(clean.slice(2, 4), 16) / 255;
  const b = Number.parseInt(clean.slice(4, 6), 16) / 255;
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = hexLuminance(fgHex);
  const l2 = hexLuminance(bgHex);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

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

  it("P2-4: ensures all 16 light ANSI colors meet WCAG AA >= 4.5:1 on #f8f9fa", () => {
    const light = buildXtermTheme("light");
    const bg = light.xterm.background!;
    const ansiKeys = [
      "black",
      "red",
      "green",
      "yellow",
      "blue",
      "magenta",
      "cyan",
      "white",
      "brightBlack",
      "brightRed",
      "brightGreen",
      "brightYellow",
      "brightBlue",
      "brightMagenta",
      "brightCyan",
      "brightWhite",
    ] as const;

    for (const key of ansiKeys) {
      const fg = light.xterm[key]!;
      expect(contrastRatio(fg, bg), `light ANSI ${key} (${fg}) on ${bg}`).toBeGreaterThanOrEqual(4.5);
    }
  });
});
