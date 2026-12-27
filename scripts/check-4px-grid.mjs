import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOTS = ["packages/shared-ui/src", "web/src"];

const spatialProperty = String.raw`(?:margin(?:-(?:top|right|bottom|left|block|inline)(?:-(?:start|end))?)?|padding(?:-(?:top|right|bottom|left|block|inline)(?:-(?:start|end))?)?|gap|row-gap|column-gap|inset(?:-(?:block|inline)(?:-(?:start|end))?)?|top|right|bottom|left|width|height|min-width|min-height|max-width|max-height|inline-size|block-size|min-inline-size|max-inline-size|min-block-size|max-block-size|border-radius|border-(?:top-left|top-right|bottom-left|bottom-right)-radius|flex-basis|grid-auto-columns|grid-auto-rows|grid-template-columns|grid-template-rows|scroll-margin(?:-(?:top|right|bottom|left))?|scroll-padding(?:-(?:top|right|bottom|left))?)`;
const cssDeclaration = new RegExp(`(^\\s*|[;{]\\s*)(${spatialProperty})\\s*:\\s*([^;}{]+)`, "gim");
const cssMediaDimension = /\((?:min|max)-(?:width|height)\s*:\s*(-?\d+(?:\.\d+)?)px\)/gi;
const cssPixelTranslation = /\btranslate(?:X|Y)?\([^)]*?\b(-?\d+(?:\.\d+)?)px\b/gi;
const jsxDimension = /\b(size|width|height)=\{(-?\d+(?:\.\d+)?)\}/g;
const styleProperty = "gap|rowGap|columnGap|margin|marginTop|marginRight|marginBottom|marginLeft|padding|paddingTop|paddingRight|paddingBottom|paddingLeft|top|right|bottom|left|width|height|minWidth|minHeight|maxWidth|maxHeight|borderRadius|borderTopLeftRadius|borderTopRightRadius|borderBottomLeftRadius|borderBottomRightRadius";
const numericStyle = new RegExp(`\\b(${styleProperty})\\s*:\\s*(-?\\d+(?:\\.\\d+)?)(?=\\s*[,}])`, "g");
const stringStyle = new RegExp(`\\b(${styleProperty})\\s*:\\s*(["'])([^"']+)\\2`, "g");
const svgRadius = /\b(rx|ry)\s*=\s*(?:\{\s*)?["']?(-?\d+(?:\.\d+)?)/g;
const layoutToken = /^--.*(?:space|gap|pad|width|height|radius|offset|inset|row|column|sidebar|bar|control|button|input|card|dialog|switch|tab)/i;

// Restrained soft-radius scale:
// - Semantic tokens: var(--h-radius-*), var(--h-r-*), var(--h-*-radius)
// - Approved discrete literals: 0, 4px, 6px, 8px, 10px, 12px, 50%, 9999px
// Disallowed ad-hoc or oversized values (e.g. 3px, 5px, 16px, 20px, 24px) are rejected.
const ALLOWED_RADIUS_VAR = /^var\(--h-(?:radius-[\w-]+|r-[\w-]+|[\w-]+-radius)\)$/;
const ALLOWED_RADIUS_CSS_LITERAL = /^(?:0|0px|4px|6px|8px|10px|12px|50%|9999px)$/;
const ALLOWED_RADIUS_JS_NUMBER = /^(?:0|4|6|8|10|12|9999)$/;
const ALLOWED_BUBBLE_RADIUS_TOKEN = /^--h-radius-bubble$/;

export function isAllowedRadiusValue(value, { allowUnitlessNumber = false } = {}) {
  const cleaned = String(value)
    .replace(/\s*!important\s*$/i, "")
    .trim();
  if (!cleaned) return false;
  const parts = cleaned.split(/\s+/);
  if (parts.length === 0 || parts.length > 4) return false;
  return parts.every((part) => {
    if (ALLOWED_RADIUS_VAR.test(part)) return true;
    if (ALLOWED_RADIUS_CSS_LITERAL.test(part)) return true;
    if (allowUnitlessNumber && ALLOWED_RADIUS_JS_NUMBER.test(part)) return true;
    return false;
  });
}

export function checkCssSource(source, file = "<inline>") {
  const violations = [];
  checkCss(source, file, violations);
  const tokenPattern = /(--[\w-]+)\s*:\s*([^;}{]+)/g;
  for (const match of source.matchAll(tokenPattern)) {
    const [whole, name, value] = match;
    if (!layoutToken.test(name) || /font-size|line-height|stroke/i.test(name)) continue;
    if (/radius/i.test(name)) {
      if (ALLOWED_BUBBLE_RADIUS_TOKEN.test(name) && /^\s*20px\s*$/.test(value)) continue;
      checkRadius(file, source, match.index, name, value, whole, violations);
      continue;
    }
    checkPixels(file, source, match.index, name, value, whole, violations);
  }
  return violations;
}

export function checkCodeSource(source, file = "<inline>") {
  const violations = [];
  for (const match of source.matchAll(jsxDimension)) {
    const [, property, raw] = match;
    checkNumber(file, source, match.index, property, Number(raw), match[0], violations);
  }
  for (const match of source.matchAll(numericStyle)) {
    const [, property, raw] = match;
    if (/radius$/i.test(property)) {
      checkRadius(file, source, match.index, property, raw, match[0], violations, { allowUnitlessNumber: true });
    } else {
      checkNumber(file, source, match.index, property, Number(raw), match[0], violations);
    }
  }
  for (const match of source.matchAll(stringStyle)) {
    if (/radius$/i.test(match[1])) {
      checkRadius(file, source, match.index, match[1], match[3], match[0], violations);
    } else {
      checkPixels(file, source, match.index, match[1], match[3], match[0], violations);
    }
  }
  for (const match of source.matchAll(svgRadius)) {
    const rawNum = Number(match[2]);
    // Sub-4px glyph corners (<= 2) on tiny 16-24px SVG icons are icon geometry,
    // not CSS layout radii; still reject off-scale/oversized SVG radii (e.g. 16, 20).
    if (Number.isFinite(rawNum) && rawNum >= 0 && rawNum <= 2) continue;
    checkRadius(file, source, match.index, match[1], match[2], match[0], violations, { allowUnitlessNumber: true });
  }
  checkCss(source, file, violations);
  return violations;
}

export function runGridCheck(cwd = process.cwd()) {
  const cssFiles = [];
  const codeFiles = [];

  for (const root of ROOTS) {
    const absRoot = path.resolve(cwd, root);
    if (fs.existsSync(absRoot)) walk(absRoot, cwd, cssFiles, codeFiles);
  }
  const sampleHtml = path.resolve(cwd, "web/status-texture-samples.html");
  if (fs.existsSync(sampleHtml)) {
    codeFiles.push(path.relative(cwd, sampleHtml));
  }

  const violations = [];
  for (const file of cssFiles) {
    const source = fs.readFileSync(path.resolve(cwd, file), "utf8");
    violations.push(...checkCssSource(source, file));
  }
  for (const file of codeFiles) {
    const source = fs.readFileSync(path.resolve(cwd, file), "utf8");
    violations.push(...checkCodeSource(source, file));
  }
  return { cssFiles, codeFiles, violations };
}

function walk(dir, cwd, cssFiles, codeFiles) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(fullPath, cwd, cssFiles, codeFiles);
    else if (entry.isFile() && entry.name.endsWith(".css")) cssFiles.push(path.relative(cwd, fullPath));
    else if (entry.isFile() && /\.(tsx?|jsx?)$/.test(entry.name) && !/\.(?:test|spec)\./.test(entry.name)) {
      codeFiles.push(path.relative(cwd, fullPath));
    }
  }
}

function checkCss(source, file, violations) {
  for (const match of source.matchAll(cssDeclaration)) {
    const property = match[2].toLowerCase();
    if (/radius$/i.test(property)) {
      checkRadius(file, source, match.index, property, match[3], match[0], violations);
    } else {
      checkPixels(file, source, match.index, property, match[3], match[0], violations);
    }
  }
  for (const match of source.matchAll(cssMediaDimension)) {
    checkNumber(file, source, match.index, "media dimension", Number(match[1]), match[0], violations);
  }
  for (const match of source.matchAll(cssPixelTranslation)) {
    checkNumber(file, source, match.index, "transform", Number(match[1]), match[0], violations);
  }
}

function checkPixels(file, source, index, property, value, excerpt, violations) {
  for (const match of value.matchAll(/(-?\d+(?:\.\d+)?)px\b/g)) {
    checkNumber(file, source, index + match.index, property, Number(match[1]), excerpt, violations);
  }
}

function checkRadius(file, source, index, property, value, excerpt, violations, options = {}) {
  if (isAllowedRadiusValue(value, options)) return;
  addViolation(file, source, index, property, String(value).trim(), excerpt, violations);
}

function checkNumber(file, source, index, property, value, excerpt, violations) {
  if (value === 0 || Number.isInteger(value / 4)) return;
  // 1px hairlines and the standard visually-hidden 1px box are strokes,
  // not layout units. Border widths are intentionally outside this checker.
  if ((property === "width" || property === "height") && Math.abs(value) === 1) return;
  if (property === "margin" && value === -1) return;
  addViolation(file, source, index, property, value, excerpt, violations);
}

function addViolation(file, source, index, property, value, excerpt, violations) {
  const line = source.slice(0, index).split("\n").length;
  violations.push(`${file}:${line} ${property}=${value} in ${excerpt.trim()}`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const { cssFiles, codeFiles, violations } = runGridCheck();
  if (violations.length > 0) {
    console.error(`4px grid / soft-radius check failed with ${violations.length} violation(s):`);
    for (const violation of violations.slice(0, 120)) console.error(`- ${violation}`);
    if (violations.length > 120) console.error(`- ... ${violations.length - 120} more`);
    process.exit(1);
  }
  console.log(`4px grid & soft-radius check passed (${cssFiles.length} CSS files, ${codeFiles.length} code files).`);
}
