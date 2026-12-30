import type { ITheme } from "@xterm/xterm";

export type TerminalAppearance = "light" | "dark";

export interface TerminalSearchDecorations {
  matchBackground: string;
  matchBorder: string;
  matchOverviewRuler: string;
  activeMatchBackground: string;
  activeMatchBorder: string;
  activeMatchColorOverviewRuler: string;
}

export interface TerminalThemePalette {
  appearance: TerminalAppearance;
  minimumContrastRatio: number;
  xterm: ITheme;
  searchDecorations: TerminalSearchDecorations;
  cssVars: Record<string, string>;
}

export const LIGHT_MINIMUM_CONTRAST_RATIO = 4.5;
export const DARK_MINIMUM_CONTRAST_RATIO = 3.0;

/**
 * Resolve effective terminal palette from the app theme (`light-modern` | `dark-modern`)
 * and the persisted user override ("浅色模式下终端保持深色").
 */
export function resolveTerminalAppearance(
  appTheme: string | undefined,
  forceDarkInLight: boolean,
): TerminalAppearance {
  if (appTheme === "dark-modern") return "dark";
  return forceDarkInLight ? "dark" : "light";
}

/**
 * Format a `#RRGGBB` hex color into xterm's standard 16-bit-per-channel
 * OSC 10/11 reply string (`rgb:RRRR/GGGG/BBBB`).
 */
export function formatOscColorReply(hex: string): string {
  const clean = hex.trim().replace(/^#/, "");
  if (clean.length === 6 && /^[0-9a-fA-F]{6}$/.test(clean)) {
    const r = clean.slice(0, 2).toLowerCase();
    const g = clean.slice(2, 4).toLowerCase();
    const b = clean.slice(4, 6).toLowerCase();
    return `rgb:${r}${r}/${g}${g}/${b}${b}`;
  }
  return "rgb:ffff/ffff/ffff";
}

/**
 * Zero-color-cast pure white `#ffffff` canvas aligned with `light-modern`.
 * All 14 non-white ANSI slots meet WCAG AA >= 4.5:1 on `#ffffff`; `white` and
 * `brightWhite` stay light-neutral so TUI reverse-video status bars remain crisp,
 * while foreground white text is protected by `minimumContrastRatio: 4.5`.
 */
const LIGHT_XTERM_THEME: ITheme = {
  background: "#ffffff",
  foreground: "#18181b",
  cursor: "#18181b",
  cursorAccent: "#ffffff",
  selectionBackground: "rgba(29, 103, 242, 0.16)",
  selectionInactiveBackground: "rgba(24, 24, 27, 0.1)",
  scrollbarSliderBackground: "rgba(24, 24, 27, 0.2)",
  scrollbarSliderHoverBackground: "rgba(24, 24, 27, 0.4)",
  scrollbarSliderActiveBackground: "rgba(24, 24, 27, 0.52)",
  black: "#18181b",
  red: "#cf222e",
  green: "#116329",
  yellow: "#9a6700",
  blue: "#0969da",
  magenta: "#8250df",
  cyan: "#0e7490",
  white: "#d4d4d8",
  brightBlack: "#656d76",
  brightRed: "#b91c1c",
  brightGreen: "#15803d",
  brightYellow: "#854d0e",
  brightBlue: "#1d4ed8",
  brightMagenta: "#7e22ce",
  brightCyan: "#0f766e",
  brightWhite: "#e4e4e7",
};

/**
 * Neutral carbon `#111111` canvas aligned 1:1 with `dark-modern` `--h-bg-canvas`
 * (zero blue cast). Paired with `minimumContrastRatio: 3.0` so dim comments and
 * box borders preserve visual hierarchy instead of washing out to flat white.
 */
const DARK_XTERM_THEME: ITheme = {
  background: "#111111",
  foreground: "#ededeb",
  cursor: "#f1f1ef",
  cursorAccent: "#111111",
  selectionBackground: "rgba(114, 179, 251, 0.22)",
  selectionInactiveBackground: "rgba(255, 255, 255, 0.12)",
  scrollbarSliderBackground: "rgba(255, 255, 255, 0.22)",
  scrollbarSliderHoverBackground: "rgba(255, 255, 255, 0.42)",
  scrollbarSliderActiveBackground: "rgba(255, 255, 255, 0.54)",
  black: "#262626",
  red: "#f87171",
  green: "#34d399",
  yellow: "#fbbf24",
  blue: "#60a5fa",
  magenta: "#c084fc",
  cyan: "#22d3ee",
  white: "#e5e5e3",
  brightBlack: "#737373",
  brightRed: "#fca5a5",
  brightGreen: "#6ee7b7",
  brightYellow: "#fde047",
  brightBlue: "#93c5fd",
  brightMagenta: "#d8b4fe",
  brightCyan: "#67e8f9",
  brightWhite: "#fafafa",
};

const LIGHT_SEARCH_DECORATIONS: TerminalSearchDecorations = {
  matchBackground: "#fde68a",
  matchBorder: "#d97706",
  matchOverviewRuler: "#d97706",
  activeMatchBackground: "#f59e0b",
  activeMatchBorder: "#92400e",
  activeMatchColorOverviewRuler: "#b45309",
};

const DARK_SEARCH_DECORATIONS: TerminalSearchDecorations = {
  matchBackground: "#78350f",
  matchBorder: "#f59e0b",
  matchOverviewRuler: "#f59e0b",
  activeMatchBackground: "#d97706",
  activeMatchBorder: "#fef08a",
  activeMatchColorOverviewRuler: "#fbbf24",
};

export function buildXtermTheme(appearance: TerminalAppearance): TerminalThemePalette {
  if (appearance === "dark") {
    return {
      appearance: "dark",
      minimumContrastRatio: DARK_MINIMUM_CONTRAST_RATIO,
      xterm: DARK_XTERM_THEME,
      searchDecorations: DARK_SEARCH_DECORATIONS,
      cssVars: {
        "--h-term-surface-bg": "#111111",
        "--h-term-surface-fg": "#ededeb",
        "--h-term-ime-bg": "#202020",
        "--h-term-ime-fg": "#f1f1ef",
        "--h-term-ime-border": "rgba(255, 255, 255, 0.22)",
        "--h-term-scrollbar-thumb": "rgba(255, 255, 255, 0.22)",
        "--h-term-scrollbar-hover": "rgba(255, 255, 255, 0.42)",
        "--vscode-scrollbar-shadow": "transparent",
      },
    };
  }

  return {
    appearance: "light",
    minimumContrastRatio: LIGHT_MINIMUM_CONTRAST_RATIO,
    xterm: LIGHT_XTERM_THEME,
    searchDecorations: LIGHT_SEARCH_DECORATIONS,
    cssVars: {
      "--h-term-surface-bg": "#ffffff",
      "--h-term-surface-fg": "#18181b",
      "--h-term-ime-bg": "#ffffff",
      "--h-term-ime-fg": "#18181b",
      "--h-term-ime-border": "rgba(24, 24, 27, 0.18)",
      "--h-term-scrollbar-thumb": "rgba(24, 24, 27, 0.2)",
      "--h-term-scrollbar-hover": "rgba(24, 24, 27, 0.4)",
      "--vscode-scrollbar-shadow": "transparent",
    },
  };
}
