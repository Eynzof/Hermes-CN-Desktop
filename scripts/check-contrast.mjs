// Contrast floor for the v2 colour roles (packages/shared-ui/src/tokens/v2.css).
//
// Every ink is checked against every surface it is drawn on: body text ≥ 4.5:1,
// large text, icons, status dots and placeholder text ≥ 3:1 (WCAG 2.x ratios).
// Translucent grounds (hover, tone backgrounds) are composited over the surface
// they sit on first.
//
// The two v2 themes (light-modern = 社区浅色, dark-modern = 社区深色) must pass.
// The legacy themes (light, dark, dracula, catppuccin-mocha) keep their own
// palettes and are reported only; pass --strict-all to fail on them too.
//
//   node scripts/check-contrast.mjs            # check, exit 1 on a v2 failure
//   node scripts/check-contrast.mjs --table    # also print every pair
import fs from "node:fs";
import path from "node:path";

const TOKEN_DIR = "packages/shared-ui/src/tokens";
const TOKEN_FILES = ["primitive.css", "colors.css", "v2.css"];
const STRICT_THEMES = ["light-modern", "dark-modern"];
const LEGACY_THEMES = ["light", "dark", "dracula", "catppuccin-mocha"];

const BODY = 4.5;
const LARGE = 3;

const SURFACES = ["canvas", "sidebar", "list", "card", "card2", "selected", "raised"];
const ROW_SURFACES = ["canvas", "sidebar", "list", "card", "selected"];
const SEMANTIC_INKS = ["green", "red", "blue", "warn", "purple"];

/** [ink, ground, floor, base?] — base is the opaque surface a translucent ground sits on. */
const PAIRS = [
  ...[...SURFACES, "chip", "field", "code-ground"].map((bg) => ["text", bg, BODY]),
  ...SURFACES.map((bg) => ["text-2", bg, BODY]),
  ...[...SURFACES, "chip"].map((bg) => ["muted", bg, BODY]),
  ...ROW_SURFACES.map((bg) => ["faint", bg, LARGE]),
  ...ROW_SURFACES.map((bg) => ["accent", bg, LARGE]),
  ...ROW_SURFACES.map((bg) => ["accent-text", bg, BODY]),
  ...SEMANTIC_INKS.flatMap((ink) => ["canvas", "sidebar", "list", "card"].map((bg) => [ink, bg, BODY])),
  ...SEMANTIC_INKS.flatMap((ink) => ["canvas", "list", "card"].map((base) => [ink, `${ink}-bg`, BODY, base])),
  ...["canvas", "list"].map((base) => ["accent-text", "accent-bg", BODY, base]),
  ...["canvas", "list", "sidebar"].flatMap((base) => [
    ["text", "hover", BODY, base],
    ["muted", "hover", BODY, base],
  ]),
  ["code-ink", "code-ground", BODY],
  ["code-ink", "card", BODY],
  ["on-primary", "primary", BODY],
  ["on-primary", "primary-hover", BODY],
  ["on-accent", "accent", LARGE],
];

const args = new Set(process.argv.slice(2));
const strictAll = args.has("--strict-all");
const showTable = args.has("--table");

const declarations = [];
for (const file of TOKEN_FILES) parseFile(path.join(TOKEN_DIR, file));

const failures = [];
const legacyFailures = [];
let checked = 0;

for (const theme of [...STRICT_THEMES, ...LEGACY_THEMES]) {
  const strict = strictAll || STRICT_THEMES.includes(theme);
  const resolve = resolverFor(theme);
  for (const [ink, ground, floor, base] of PAIRS) {
    const fg = resolve(`--color-${ink}`);
    const bgLayer = resolve(`--color-${ground}`);
    const baseColor = base ? resolve(`--color-${base}`) : resolve("--color-canvas");
    const bg = over(bgLayer, over(baseColor, [255, 255, 255, 1]));
    const ratio = contrast(over(fg, bg), bg);
    checked += 1;
    const label = `${theme.padEnd(16)} ${ink.padEnd(12)} on ${(base ? `${ground}/${base}` : ground).padEnd(18)} ${ratio.toFixed(2).padStart(6)} (≥ ${floor})`;
    if (showTable) console.log(`${ratio >= floor ? "  ok " : "FAIL "} ${label}`);
    if (ratio + 1e-9 < floor) (strict ? failures : legacyFailures).push(label);
  }
}

if (legacyFailures.length > 0) {
  console.warn(
    `contrast: ${legacyFailures.length} pair(s) below the floor in legacy themes (${LEGACY_THEMES.join(", ")}); ` +
      "not enforced — run with --table to list them.",
  );
}

if (failures.length > 0) {
  console.error(`contrast check failed with ${failures.length} pair(s) below the floor:`);
  for (const line of failures) console.error(`  - ${line}`);
  process.exit(1);
}

console.log(`contrast check passed (${checked} pairs, v2 themes: ${STRICT_THEMES.join(", ")}).`);

// ── CSS parsing ────────────────────────────────────────────────────────────

function parseFile(file) {
  const source = fs.readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  // Drop @media / @supports / @font-face blocks: the checker reads the default,
  // always-on values only.
  const flat = stripAtBlocks(source);
  for (const rule of flat.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = rule[1].split(",").map((s) => s.trim()).filter(Boolean);
    for (const decl of rule[2].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
      declarations.push({ selectors, name: decl[1], value: decl[2].trim() });
    }
  }
}

function stripAtBlocks(source) {
  let out = "";
  let i = 0;
  while (i < source.length) {
    if (source[i] === "@") {
      const open = source.indexOf("{", i);
      const semi = source.indexOf(";", i);
      if (semi >= 0 && (open < 0 || semi < open)) {
        i = semi + 1; // @import …;
        continue;
      }
      let depth = 0;
      let j = open;
      for (; j < source.length; j += 1) {
        if (source[j] === "{") depth += 1;
        if (source[j] === "}") {
          depth -= 1;
          if (depth === 0) break;
        }
      }
      i = j + 1;
      continue;
    }
    out += source[i];
    i += 1;
  }
  return out;
}

function resolverFor(theme) {
  const matches = (selectors) => selectors.some((s) => s === ":root" || s === `[data-theme="${theme}"]`);
  const values = new Map();
  for (const decl of declarations) if (matches(decl.selectors)) values.set(decl.name, decl.value);

  const resolveValue = (value, seen) => {
    const substituted = substituteVars(value, (name, fallback) => {
      if (seen.has(name)) throw new Error(`${theme}: cyclic reference through ${name}`);
      if (!values.has(name)) {
        if (fallback !== undefined) return resolveValue(fallback, seen);
        throw new Error(`${theme}: ${name} is not defined`);
      }
      return resolveValue(values.get(name), new Set([...seen, name]));
    });
    return substituted;
  };

  return (name) => {
    if (!values.has(name)) throw new Error(`${theme}: ${name} is not defined`);
    return parseColor(resolveValue(values.get(name), new Set([name])), `${theme} ${name}`);
  };
}

function substituteVars(value, lookup) {
  let out = "";
  let i = 0;
  while (i < value.length) {
    if (value.startsWith("var(", i)) {
      let depth = 0;
      let j = i + 3;
      for (; j < value.length; j += 1) {
        if (value[j] === "(") depth += 1;
        if (value[j] === ")") {
          depth -= 1;
          if (depth === 0) break;
        }
      }
      const inner = value.slice(i + 4, j);
      const comma = inner.indexOf(",");
      const name = (comma >= 0 ? inner.slice(0, comma) : inner).trim();
      const fallback = comma >= 0 ? inner.slice(comma + 1).trim() : undefined;
      out += lookup(name, fallback);
      i = j + 1;
      continue;
    }
    out += value[i];
    i += 1;
  }
  return out;
}

// ── Colour maths ───────────────────────────────────────────────────────────

function parseColor(raw, where) {
  const value = raw.trim().toLowerCase();
  if (value === "transparent") return [0, 0, 0, 0];
  if (value.startsWith("#")) {
    let hex = value.slice(1);
    if (hex.length === 3 || hex.length === 4) hex = [...hex].map((c) => c + c).join("");
    if (hex.length !== 6 && hex.length !== 8) throw new Error(`${where}: bad hex ${raw}`);
    const n = (k) => parseInt(hex.slice(k, k + 2), 16);
    return [n(0), n(2), n(4), hex.length === 8 ? n(6) / 255 : 1];
  }
  const fn = value.match(/^(rgba?)\((.*)\)$/);
  if (fn) {
    const [channels, alphaPart] = fn[2].split("/");
    const parts = channels.split(/[\s,]+/).filter(Boolean);
    const alphaRaw = alphaPart ?? parts[3];
    const alpha = alphaRaw === undefined ? 1 : alphaRaw.trim().endsWith("%") ? parseFloat(alphaRaw) / 100 : parseFloat(alphaRaw);
    return [parseFloat(parts[0]), parseFloat(parts[1]), parseFloat(parts[2]), alpha];
  }
  const mix = value.match(/^color-mix\(\s*in srgb\s*,\s*(.+?)\s+([\d.]+)%\s*,\s*(.+)\)$/);
  if (mix) {
    const a = parseColor(mix[1], where);
    const b = parseColor(mix[3], where);
    const p = parseFloat(mix[2]) / 100;
    // CSS Color 4 color-mix: premultiplied interpolation.
    const alpha = a[3] * p + b[3] * (1 - p);
    if (alpha === 0) return [0, 0, 0, 0];
    const channel = (k) => (a[k] * a[3] * p + b[k] * b[3] * (1 - p)) / alpha;
    return [channel(0), channel(1), channel(2), alpha];
  }
  throw new Error(`${where}: unsupported colour ${raw}`);
}

/** Composite `top` over an opaque `bottom`. */
function over(top, bottom) {
  const a = top[3];
  return [0, 1, 2].map((k) => top[k] * a + bottom[k] * (1 - a)).concat(1);
}

function luminance([r, g, b]) {
  const lin = (c) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
