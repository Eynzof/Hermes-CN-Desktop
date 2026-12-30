// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  buildXtermTheme,
  DARK_MINIMUM_CONTRAST_RATIO,
  formatOscColorReply,
  LIGHT_MINIMUM_CONTRAST_RATIO,
  resolveTerminalAppearance,
} from "./terminal-theme";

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

describe("terminal-theme (V2.1)", () => {
  it("follows light-modern by default and respects forceDarkInLight override", () => {
    expect(resolveTerminalAppearance("light-modern", false)).toBe("light");
    expect(resolveTerminalAppearance("light-modern", true)).toBe("dark");
    expect(resolveTerminalAppearance("dark-modern", false)).toBe("dark");
    expect(resolveTerminalAppearance("dark-modern", true)).toBe("dark");
  });

  it("aligns light canvas to #ffffff and dark canvas to neutral carbon #111111 with split contrast floors", () => {
    const light = buildXtermTheme("light");
    const dark = buildXtermTheme("dark");

    expect(light.appearance).toBe("light");
    expect(light.xterm.background).toBe("#ffffff");
    expect(light.xterm.foreground).toBe("#18181b");
    expect(light.minimumContrastRatio).toBe(LIGHT_MINIMUM_CONTRAST_RATIO);
    expect(light.minimumContrastRatio).toBe(4.5);

    expect(dark.appearance).toBe("dark");
    expect(dark.xterm.background).toBe("#111111");
    expect(dark.xterm.foreground).toBe("#ededeb");
    expect(dark.minimumContrastRatio).toBe(DARK_MINIMUM_CONTRAST_RATIO);
    expect(dark.minimumContrastRatio).toBe(3.0);

    // Search decorations must use #RRGGBB format required by @xterm/addon-search
    expect(light.searchDecorations.matchBackground).toMatch(/^#[0-9a-fA-F]{6}$/);
    expect(light.searchDecorations.activeMatchBackground).toMatch(/^#[0-9a-fA-F]{6}$/);
    expect(dark.searchDecorations.matchBackground).toMatch(/^#[0-9a-fA-F]{6}$/);
    expect(dark.searchDecorations.activeMatchBackground).toMatch(/^#[0-9a-fA-F]{6}$/);
  });

  it("keeps all 14 non-white light ANSI colors at WCAG AA >= 4.5:1 on #ffffff while preserving light-safe white/brightWhite for TUI bars", () => {
    const light = buildXtermTheme("light");
    const bg = light.xterm.background!;
    const chromaticAnsiKeys = [
      "black",
      "red",
      "green",
      "yellow",
      "blue",
      "magenta",
      "cyan",
      "brightBlack",
      "brightRed",
      "brightGreen",
      "brightYellow",
      "brightBlue",
      "brightMagenta",
      "brightCyan",
    ] as const;

    for (const key of chromaticAnsiKeys) {
      const fg = light.xterm[key]!;
      expect(contrastRatio(fg, bg), `light ANSI ${key} (${fg}) on ${bg}`).toBeGreaterThanOrEqual(4.5);
    }

    // Light white/brightWhite must stay bright neutral so TUI reverse-video status bars don't turn dark mud
    const whiteLum = hexLuminance(light.xterm.white!);
    const brightWhiteLum = hexLuminance(light.xterm.brightWhite!);
    expect(whiteLum).toBeGreaterThan(0.5);
    expect(brightWhiteLum).toBeGreaterThanOrEqual(whiteLum);
    expect(contrastRatio(light.xterm.black!, light.xterm.brightWhite!)).toBeGreaterThanOrEqual(10);
  });

  it("formats #RRGGBB hex into standard xterm OSC 10/11 rgb:RRRR/GGGG/BBBB replies", () => {
    expect(formatOscColorReply("#ffffff")).toBe("rgb:ffff/ffff/ffff");
    expect(formatOscColorReply("#111111")).toBe("rgb:1111/1111/1111");
    expect(formatOscColorReply("#18181b")).toBe("rgb:1818/1818/1b1b");
    expect(formatOscColorReply("#ededeb")).toBe("rgb:eded/eded/ebeb");
  });
});
