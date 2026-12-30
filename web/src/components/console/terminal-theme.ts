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
  xterm: ITheme;
  searchDecorations: TerminalSearchDecorations;
  cssVars: Record<string, string>;
}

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

const LIGHT_XTERM_THEME: ITheme = {
  background: "#f8f9fa",
  foreground: "#18181b",
  cursor: "#18181b",
  cursorAccent: "#f8f9fa",
  selectionBackground: "rgba(29, 103, 242, 0.22)",
  selectionInactiveBackground: "rgba(24, 24, 27, 0.12)",
  black: "#18181b",
  red: "#b91c1c",
  green: "#166534",
  yellow: "#854d0e",
  blue: "#1e40af",
  magenta: "#6b21a8",
  cyan: "#155e75",
  white: "#52525b",
  brightBlack: "#52525b",
  brightRed: "#dc2626",
  brightGreen: "#15803d",
  brightYellow: "#a16207",
  brightBlue: "#1d4ed8",
  brightMagenta: "#7e22ce",
  brightCyan: "#0e7490",
  brightWhite: "#27272a",
};

const DARK_XTERM_THEME: ITheme = {
  background: "#141416",
  foreground: "#e4e4e7",
  cursor: "#f4f4f5",
  cursorAccent: "#141416",
  selectionBackground: "rgba(96, 165, 250, 0.28)",
  selectionInactiveBackground: "rgba(255, 255, 255, 0.14)",
  black: "#27272a",
  red: "#f87171",
  green: "#4ade80",
  yellow: "#fbbf24",
  blue: "#60a5fa",
  magenta: "#c084fc",
  cyan: "#22d3ee",
  white: "#e4e4e7",
  brightBlack: "#71717a",
  brightRed: "#fca5a5",
  brightGreen: "#86efac",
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
      xterm: DARK_XTERM_THEME,
      searchDecorations: DARK_SEARCH_DECORATIONS,
      cssVars: {
        "--h-term-surface-bg": "#141416",
        "--h-term-surface-fg": "#e4e4e7",
        "--h-term-ime-bg": "#27272a",
        "--h-term-ime-fg": "#fafafa",
        "--h-term-ime-border": "rgba(255, 255, 255, 0.22)",
        "--h-term-scrollbar-thumb": "rgba(255, 255, 255, 0.24)",
        "--h-term-scrollbar-hover": "rgba(255, 255, 255, 0.42)",
        "--vscode-scrollbar-shadow": "transparent",
      },
    };
  }

  return {
    appearance: "light",
    xterm: LIGHT_XTERM_THEME,
    searchDecorations: LIGHT_SEARCH_DECORATIONS,
    cssVars: {
      "--h-term-surface-bg": "#f8f9fa",
      "--h-term-surface-fg": "#18181b",
      "--h-term-ime-bg": "#ffffff",
      "--h-term-ime-fg": "#18181b",
      "--h-term-ime-border": "rgba(24, 24, 27, 0.18)",
      "--h-term-scrollbar-thumb": "rgba(24, 24, 27, 0.22)",
      "--h-term-scrollbar-hover": "rgba(24, 24, 27, 0.4)",
      "--vscode-scrollbar-shadow": "transparent",
    },
  };
}
