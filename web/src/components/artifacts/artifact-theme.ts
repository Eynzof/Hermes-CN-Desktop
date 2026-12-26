import type { ArtifactThemeMessage, ArtifactThemeMode, ArtifactThemeTokens } from "@hermes/protocol";
import type { ThemeVariant } from "@hermes/shared-ui";

export const ALL_ARTIFACT_THEMES: readonly ThemeVariant[] = [
  "light",
  "light-modern",
  "dark",
  "dark-modern",
  "dracula",
  "catppuccin-mocha",
] as const;

interface ThemePreset {
  mode: ArtifactThemeMode;
  tokens: Required<ArtifactThemeTokens>;
}

/**
 * Exact fallback token presets for all 6 host themes (2 light + 4 dark),
 * aligned with `src/preview_sandbox.rs::THEME_BRIDGE_SCRIPT`.
 */
export const ARTIFACT_THEME_PRESETS: Record<ThemeVariant, ThemePreset> = {
  light: {
    mode: "light",
    tokens: {
      bg: "#fbfaf7",
      fg: "#232120",
      surface: "#ffffff",
      accent: "#ff7a3d",
      border: "#e8e4dc",
    },
  },
  "light-modern": {
    mode: "light",
    tokens: {
      bg: "#f4f4f3",
      fg: "#171716",
      surface: "#ffffff",
      accent: "#171716",
      border: "#d5d5d2",
    },
  },
  dark: {
    mode: "dark",
    tokens: {
      bg: "#0a0908",
      fg: "#faf7f0",
      surface: "#11100e",
      accent: "#ff7a3d",
      border: "#2a2725",
    },
  },
  "dark-modern": {
    mode: "dark",
    tokens: {
      bg: "#111111",
      fg: "#f1f1ef",
      surface: "#181818",
      accent: "#f1f1ef",
      border: "#3a3a3a",
    },
  },
  dracula: {
    mode: "dark",
    tokens: {
      bg: "#282a36",
      fg: "#f8f8f2",
      surface: "#44475a",
      accent: "#bd93f9",
      border: "#6272a4",
    },
  },
  "catppuccin-mocha": {
    mode: "dark",
    tokens: {
      bg: "#1e1e2e",
      fg: "#cdd6f4",
      surface: "#181825",
      accent: "#cba6f7",
      border: "#45475a",
    },
  },
};

export function resolveArtifactThemeMode(theme: ThemeVariant | string): ArtifactThemeMode {
  if (theme in ARTIFACT_THEME_PRESETS) {
    return ARTIFACT_THEME_PRESETS[theme as ThemeVariant].mode;
  }
  return theme.startsWith("light") ? "light" : "dark";
}

function readHostCssToken(varName: string): string | null {
  if (typeof document === "undefined" || typeof getComputedStyle !== "function") {
    return null;
  }
  try {
    const value = getComputedStyle(document.documentElement).getPropertyValue(varName).trim();
    return value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

export function resolveArtifactThemeTokens(theme: ThemeVariant | string): Required<ArtifactThemeTokens> {
  const preset =
    theme in ARTIFACT_THEME_PRESETS
      ? ARTIFACT_THEME_PRESETS[theme as ThemeVariant]
      : ARTIFACT_THEME_PRESETS["light-modern"];

  // Prefer live host computed CSS tokens when DOM matches the active theme,
  // falling back to exact presets so tests and SSR stay deterministic.
  const domTheme =
    typeof document !== "undefined"
      ? document.documentElement?.getAttribute("data-theme")
      : null;
  if (domTheme && domTheme === theme) {
    return {
      bg: readHostCssToken("--h-bg-app") ?? preset.tokens.bg,
      fg: readHostCssToken("--h-text") ?? preset.tokens.fg,
      surface: readHostCssToken("--h-bg-pane") ?? preset.tokens.surface,
      accent: readHostCssToken("--h-accent") ?? preset.tokens.accent,
      border: readHostCssToken("--h-line") ?? preset.tokens.border,
    };
  }
  return { ...preset.tokens };
}

export function buildArtifactThemeMessage(theme: ThemeVariant | string): ArtifactThemeMessage {
  const safeTheme = theme in ARTIFACT_THEME_PRESETS ? theme : "light-modern";
  return {
    type: "hermes:theme",
    mode: resolveArtifactThemeMode(safeTheme),
    theme: safeTheme,
    tokens: resolveArtifactThemeTokens(safeTheme),
  };
}

/**
 * Push a live theme update into a sandboxed artifact iframe without reloading.
 * Opaque sandbox origins (`sandbox="allow-scripts allow-forms"`, without
 * `allow-same-origin`) require targetOrigin `"*"`.
 */
export function postArtifactThemeToIframe(
  iframe: HTMLIFrameElement | null | undefined,
  theme: ThemeVariant | string,
): boolean {
  const target = iframe?.contentWindow;
  if (!target) return false;
  const message = buildArtifactThemeMessage(theme);
  target.postMessage(message, "*");
  return true;
}

/**
 * Fallback theme bridge injection used ONLY when rendering inline/browser-only
 * `srcDoc` HTML (outside the Rust loopback preview sandbox, which already injects
 * its own `data-hermes-theme-bridge` script).
 */
export function injectInlineHtmlTheme(html: string, theme: ThemeVariant | string): string {
  const message = buildArtifactThemeMessage(theme);
  const tokens = message.tokens ?? ARTIFACT_THEME_PRESETS["light-modern"].tokens;
  const safeJson = JSON.stringify(message).replace(/</g, "\\u003c");
  const bridge =
    `<style data-hermes-fallback-base>:root{color-scheme:${message.mode};` +
    `--hermes-bg:${tokens.bg};--hermes-fg:${tokens.fg};--hermes-surface:${tokens.surface};` +
    `--hermes-accent:${tokens.accent};--hermes-border:${tokens.border};}` +
    `html,body{background:var(--hermes-bg);color:var(--hermes-fg);}</style>` +
    `<script data-hermes-theme-bridge>(function(){try{var root=document.documentElement;` +
    `function apply(d){if(!d||typeof d!=="object")return;` +
    `root.dataset.theme=d.mode==="dark"?"dark":"light";` +
    `root.dataset.hermesTheme=String(d.theme||d.mode||"light");` +
    `root.style.colorScheme="light dark";` +
    `var t=d.tokens||{};` +
    `["bg","fg","surface","accent","border"].forEach(function(k){if(typeof t[k]==="string")root.style.setProperty("--hermes-"+k,t[k]);});}` +
    `apply(${safeJson});` +
    `window.addEventListener("message",function(ev){var d=ev&&ev.data;if(d&&d.type==="hermes:theme")apply(d);});` +
    `}catch(_){}})();</script>`;

  const headMatch = html.match(/<head(?:\s[^>]*)?>/i);
  if (headMatch && typeof headMatch.index === "number") {
    const pos = headMatch.index + headMatch[0].length;
    return `${html.slice(0, pos)}${bridge}${html.slice(pos)}`;
  }
  const doctypeMatch = html.match(/^\s*<!doctype[^>]*>/i);
  if (doctypeMatch && typeof doctypeMatch.index === "number") {
    const pos = doctypeMatch.index + doctypeMatch[0].length;
    return `${html.slice(0, pos)}${bridge}${html.slice(pos)}`;
  }
  return `<!DOCTYPE html><html data-theme="${message.mode}"><head><meta charset="utf-8">${bridge}</head><body>${html}</body></html>`;
}
