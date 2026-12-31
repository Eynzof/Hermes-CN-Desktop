#!/usr/bin/env node
// Automated WCAG 2.1 + APCA-W3 (0.0.98G-4g) design-token contrast gate.
//
// Parses packages/shared-ui/src/tokens/{primitive,colors,semantic}.css for both
// community themes (`light-modern` and `dark-modern`) and verifies that every
// checked foreground text/status token meets its readability floor across the
// primary UI surfaces and tinted status badges.
//
// Usage:
//   node scripts/check-token-contrast.mjs           # fail non-zero on violations
//   node scripts/check-token-contrast.mjs --report  # print full contrast matrix
//   node scripts/check-token-contrast.mjs --check   # explicit check mode

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const TOKEN_FILES = [
  "packages/shared-ui/src/tokens/primitive.css",
  "packages/shared-ui/src/tokens/colors.css",
  "packages/shared-ui/src/tokens/semantic.css",
];

export const THEMES = ["light-modern", "dark-modern"];

export const FLOORS = {
  words: { wcag: 4.5, apca: 52 },
  line: { wcag: 1.08, apca: 0 },
};

const WHITE = [1, 1, 1, 1];

/** Primary surfaces where text & status tokens are rendered. */
export const PRIMARY_GROUNDS = [
  "--h-bg-app",
  "--h-bg-rail",
  "--h-bg-canvas",
  "--h-bg-pane",
  "--h-bg-elevated",
  "--h-bg-soft",
  "--h-bg-input",
  "--h-bg-chip",
  "--h-bg-code",
];

/** Neutral text scale + operational status inks checked on every primary surface. */
export const TEXT_AND_STATUS_INKS = [
  "--h-text",
  "--h-text-2",
  "--h-text-3",
  "--h-text-4",
  "--h-ok",
  "--h-warn",
  "--h-err",
  "--h-info",
];

/** Complete checked pair specification (kind, foreground token, background expression). */
export const CHECKED_PAIRS = [
  ...TEXT_AND_STATUS_INKS.flatMap((ink) =>
    PRIMARY_GROUNDS.map((ground) => ({ kind: "words", ink, ground })),
  ),
  // Semantic foreground aliases on primary surface & app background.
  ...[
    "--h-color-fg-default",
    "--h-color-fg-muted",
    "--h-color-fg-subtle",
    "--h-color-fg-disabled",
  ].flatMap((ink) =>
    ["--h-color-bg-surface", "--h-color-bg-app"].map((ground) => ({
      kind: "words",
      ink,
      ground,
    })),
  ),
  // Dual-rail sidebar inks on rail surface.
  ...["--h-sidebar-fg", "--h-sidebar-fg-muted", "--h-sidebar-fg-active"].map((ink) => ({
    kind: "words",
    ink,
    ground: "--h-bg-rail",
  })),
  // Status inks on their own soft tinted badge/alert grounds over pane & elevated surfaces.
  ...[
    ["--h-ok", "--h-ok-soft"],
    ["--h-warn", "--h-warn-soft"],
    ["--h-err", "--h-err-soft"],
    ["--h-info", "--h-info-soft"],
  ].flatMap(([ink, tint]) =>
    ["--h-bg-pane", "--h-bg-elevated"].map((base) => ({
      kind: "words",
      ink,
      ground: `${tint} on ${base}`,
    })),
  ),
  // High-emphasis solid fills.
  { kind: "words", ink: "--h-accent-contrast", ground: "--h-accent" },
  { kind: "words", ink: "--h-color-fg-on-accent", ground: "--h-color-danger-fg" },
  { kind: "words", ink: "--h-color-fg-on-accent", ground: "--h-color-success-fg" },
  { kind: "words", ink: "--h-color-fg-on-accent", ground: "--h-color-warning-fg" },
  { kind: "words", ink: "--h-user-bubble-fg", ground: "--h-user-bubble-bg" },
  // Structural dividers & borders (seen, not read).
  ...["--h-line", "--h-line-strong"].flatMap((ink) =>
    ["--h-bg-pane", "--h-bg-rail", "--h-bg-elevated"].map((ground) => ({
      kind: "line",
      ink,
      ground,
    })),
  ),
];

function stripCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

function selectorMatchesTheme(selectorList, theme) {
  const selectors = selectorList
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return selectors.some((sel) => {
    if (sel === ":root") return true;
    const m = sel.match(/^\[data-theme\s*=\s*["']([^"']+)["']\]$/);
    return m !== null && m[1] === theme;
  });
}

/**
 * Parse top-level CSS rule blocks and return a token map for `theme` in source cascade order.
 * @param {string[]} cssSources
 * @param {string} theme
 * @returns {Record<string, string>}
 */
export function parseThemeTokens(cssSources, theme) {
  const tokens = {};
  for (const raw of cssSources) {
    const css = stripCssComments(raw);
    let pos = 0;
    while (pos < css.length) {
      const open = css.indexOf("{", pos);
      if (open === -1) break;
      const selector = css.slice(pos, open).trim();
      let depth = 1;
      let i = open + 1;
      while (i < css.length && depth > 0) {
        if (css[i] === "{") depth += 1;
        else if (css[i] === "}") depth -= 1;
        i += 1;
      }
      const body = css.slice(open + 1, i - 1);
      pos = i;
      if (!selector || selector.startsWith("@")) continue;
      if (!selectorMatchesTheme(selector, theme)) continue;
      for (const decl of body.split(";")) {
        const colon = decl.indexOf(":");
        if (colon === -1) continue;
        const name = decl.slice(0, colon).trim();
        const value = decl.slice(colon + 1).trim();
        if (name.startsWith("--") && value) {
          tokens[name] = value;
        }
      }
    }
  }
  return tokens;
}

function clamp01(n) {
  return Math.max(0, Math.min(1, n));
}

function parseChannel(token) {
  const trimmed = token.trim();
  if (trimmed.endsWith("%")) {
    return clamp01(Number.parseFloat(trimmed.slice(0, -1)) / 100);
  }
  return clamp01(Number.parseFloat(trimmed) / 255);
}

function parseAlpha(token) {
  const trimmed = token.trim();
  if (trimmed.endsWith("%")) {
    return clamp01(Number.parseFloat(trimmed.slice(0, -1)) / 100);
  }
  return clamp01(Number.parseFloat(trimmed));
}

/**
 * Parse a CSS color string (hex, rgb/rgba legacy or CSS4 slash syntax, transparent) into [r, g, b, a] in [0, 1].
 * @param {string} raw
 * @returns {[number, number, number, number]}
 */
export function parseColor(raw) {
  const value = raw.trim().toLowerCase();
  if (value === "transparent") return [0, 0, 0, 0];

  if (value.startsWith("#")) {
    const hex = value.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      const r = Number.parseInt(hex[0] + hex[0], 16) / 255;
      const g = Number.parseInt(hex[1] + hex[1], 16) / 255;
      const b = Number.parseInt(hex[2] + hex[2], 16) / 255;
      const a = hex.length === 4 ? Number.parseInt(hex[3] + hex[3], 16) / 255 : 1;
      if ([r, g, b, a].some(Number.isNaN)) throw new Error(`Invalid hex color: ${raw}`);
      return [r, g, b, a];
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = Number.parseInt(hex.slice(0, 2), 16) / 255;
      const g = Number.parseInt(hex.slice(2, 4), 16) / 255;
      const b = Number.parseInt(hex.slice(4, 6), 16) / 255;
      const a = hex.length === 8 ? Number.parseInt(hex.slice(6, 8), 16) / 255 : 1;
      if ([r, g, b, a].some(Number.isNaN)) throw new Error(`Invalid hex color: ${raw}`);
      return [r, g, b, a];
    }
    throw new Error(`Invalid hex color: ${raw}`);
  }

  const rgbMatch = value.match(/^rgba?\((.+)\)$/);
  if (rgbMatch) {
    const inner = rgbMatch[1].trim();
    if (inner.includes(",")) {
      const parts = inner.split(",").map((p) => p.trim());
      if (parts.length !== 3 && parts.length !== 4) {
        throw new Error(`Invalid rgb/rgba color: ${raw}`);
      }
      const r = parseChannel(parts[0]);
      const g = parseChannel(parts[1]);
      const b = parseChannel(parts[2]);
      const a = parts.length === 4 ? parseAlpha(parts[3]) : 1;
      if ([r, g, b, a].some(Number.isNaN)) throw new Error(`Invalid rgb/rgba color: ${raw}`);
      return [r, g, b, a];
    }
    // CSS Color 4 space syntax: `rgb(34 197 94 / 10%)` or `rgb(34 197 94)`
    const [rgbPart, alphaPart] = inner.split("/").map((p) => p.trim());
    const channels = rgbPart.split(/\s+/).filter(Boolean);
    if (channels.length !== 3) {
      throw new Error(`Invalid CSS4 rgb color: ${raw}`);
    }
    const r = parseChannel(channels[0]);
    const g = parseChannel(channels[1]);
    const b = parseChannel(channels[2]);
    const a = alphaPart !== undefined ? parseAlpha(alphaPart) : 1;
    if ([r, g, b, a].some(Number.isNaN)) throw new Error(`Invalid CSS4 rgb color: ${raw}`);
    return [r, g, b, a];
  }

  throw new Error(`Unsupported color value: ${raw}`);
}

/**
 * Alpha-composite `fg` over opaque `under`.
 * @param {[number, number, number, number]} fg
 * @param {[number, number, number, number]} under
 * @returns {[number, number, number, number]}
 */
export function compositeOver(fg, under) {
  const a = fg[3];
  return [
    fg[0] * a + under[0] * (1 - a),
    fg[1] * a + under[1] * (1 - a),
    fg[2] * a + under[2] * (1 - a),
    1,
  ];
}

/**
 * Resolve a CSS custom property name to its [r, g, b, a] color in `tokens`.
 * @param {Record<string, string>} tokens
 * @param {string} name
 * @param {Set<string>} [seen]
 * @returns {[number, number, number, number]}
 */
export function resolveTokenColor(tokens, name, seen = new Set()) {
  if (seen.has(name)) {
    throw new Error(`Circular CSS variable reference involving ${name}`);
  }
  const raw = tokens[name];
  if (raw === undefined) {
    throw new Error(`Missing CSS token: ${name}`);
  }
  const trimmed = raw.trim();
  const varMatch = trimmed.match(/^var\(\s*(--[\w-]+)\s*(?:,\s*(.+))?\)$/);
  if (varMatch) {
    const [, refName, fallback] = varMatch;
    if (tokens[refName] !== undefined) {
      const nextSeen = new Set(seen);
      nextSeen.add(name);
      return resolveTokenColor(tokens, refName, nextSeen);
    }
    if (fallback) {
      return parseColor(fallback);
    }
    throw new Error(`Unresolved CSS variable ${refName} referenced by ${name}`);
  }
  return parseColor(trimmed);
}

// WCAG 2.1 relative luminance and contrast ratio.
function linearize(c) {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance([r, g, b]) {
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
}

export function wcagContrastRatio(a, b) {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

// APCA-W3 0.0.98G-4g: Lc of text on background (positive dark-on-light, negative light-on-dark).
export function apcaContrast(text, bg) {
  const y = ([r, g, b]) => {
    const v = 0.2126729 * r ** 2.4 + 0.7151522 * g ** 2.4 + 0.072175 * b ** 2.4;
    return v > 0.022 ? v : v + (0.022 - v) ** 1.414;
  };
  const yt = y(text);
  const yb = y(bg);
  if (Math.abs(yb - yt) < 0.0005) return 0;
  if (yb > yt) {
    const s = (yb ** 0.56 - yt ** 0.57) * 1.14;
    return s < 0.1 ? 0 : (s - 0.027) * 100;
  }
  const s = (yb ** 0.65 - yt ** 0.62) * 1.14;
  return s > -0.1 ? 0 : (s + 0.027) * 100;
}

function resolveGround(tokens, groundExpr) {
  const base = compositeOver(resolveTokenColor(tokens, "--h-bg-app"), WHITE);
  return groundExpr
    .split(" on ")
    .map((s) => s.trim())
    .reverse()
    .reduce((under, tokenName) => compositeOver(resolveTokenColor(tokens, tokenName), under), base);
}

/**
 * Evaluate contrast rows for all themes from CSS source strings.
 * @param {string[]} cssSources
 * @param {typeof CHECKED_PAIRS} [pairs]
 * @param {typeof FLOORS} [floors]
 */
export function evaluateContrast(cssSources, pairs = CHECKED_PAIRS, floors = FLOORS) {
  const rows = [];
  for (const theme of THEMES) {
    const tokens = parseThemeTokens(cssSources, theme);
    for (const { kind, ink, ground } of pairs) {
      const bg = resolveGround(tokens, ground);
      const fg = compositeOver(resolveTokenColor(tokens, ink), bg);
      const wcag = wcagContrastRatio(fg, bg);
      const apca = apcaContrast(fg, bg);
      const floor = floors[kind];
      const ok = wcag >= floor.wcag && Math.abs(apca) >= floor.apca;
      rows.push({ theme, kind, ink, ground, wcag, apca, floor, ok });
    }
  }
  const failures = rows.filter((r) => !r.ok);
  return { rows, failures };
}

export function runContrastCheck(cwd = process.cwd(), tokenFiles = TOKEN_FILES) {
  const cssSources = tokenFiles.map((rel) => fs.readFileSync(path.resolve(cwd, rel), "utf8"));
  return evaluateContrast(cssSources);
}

function formatSummary(rows) {
  const lines = [];
  for (const kind of Object.keys(FLOORS)) {
    const of = rows.filter((r) => r.kind === kind);
    if (of.length === 0) continue;
    const minW = of.reduce((a, b) => (b.wcag < a.wcag ? b : a));
    const minA = of.reduce((a, b) => (Math.abs(b.apca) < Math.abs(a.apca) ? b : a));
    lines.push(
      `${kind}: min WCAG ${minW.wcag.toFixed(2)}:1 (${minW.theme} ${minW.ink} on ${minW.ground}), min |APCA Lc| ${Math.abs(minA.apca).toFixed(1)} (${minA.theme} ${minA.ink} on ${minA.ground}); floors ${FLOORS[kind].wcag}:1, Lc ${FLOORS[kind].apca}`,
    );
  }
  return lines;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const report = process.argv.includes("--report");
  const { rows, failures } = runContrastCheck();

  if (report) {
    console.log("theme         kind   ink                       ground                                  WCAG    APCA Lc");
    for (const r of rows) {
      console.log(
        `${r.theme.padEnd(13)} ${r.kind.padEnd(6)} ${r.ink.padEnd(25)} ${r.ground.padEnd(39)} ${r.wcag.toFixed(2).padStart(5)}:1 ${r.apca.toFixed(1).padStart(7)}${r.ok ? "" : "  FAIL"}`,
      );
    }
    for (const line of formatSummary(rows)) console.log(line);
  }

  if (failures.length > 0) {
    console.error(`Token contrast check failed with ${failures.length} violation(s):`);
    for (const r of failures) {
      console.error(
        `- ${r.theme}: ${r.ink} on ${r.ground} reads WCAG ${r.wcag.toFixed(2)}:1, APCA Lc ${r.apca.toFixed(1)} (floor: ${r.floor.wcag}:1, |Lc| ${r.floor.apca})`,
      );
    }
    process.exit(1);
  }

  if (!report) {
    const words = rows.filter((r) => r.kind === "words");
    const minW = words.reduce((a, b) => (b.wcag < a.wcag ? b : a));
    const minA = words.reduce((a, b) => (Math.abs(b.apca) < Math.abs(a.apca) ? b : a));
    console.log(
      `Token contrast check passed (${rows.length} pairs across ${THEMES.join(" & ")}; min words WCAG ${minW.wcag.toFixed(2)}:1, min |APCA Lc| ${Math.abs(minA.apca).toFixed(1)}).`,
    );
  }
}
