#!/usr/bin/env node
// Static button contract & adoption ratchet guard for Hermes-CN-Desktop.
//
// Hard gates (fail immediately on > 0 violations):
//   1. Production native <button> elements must specify an explicit `type` attribute.
//   2. <Button variant="solid"> must specify a non-neutral `tone` (paired ternaries supported).
//   3. Button CSS classes must not use density-scaled `--h-control-height-*` tokens.
//   4. CSS rules with `--h-err` / `--h-danger` backgrounds must not hardcode `#fff` / `white` text.
//
// Ratchet baseline (`scripts/button-ratchet-baseline.json`, only-down):
//   - nativeButtons: total production native `<button>` elements
//   - hardcodedButtonTransitions: literal duration `transition` declarations on button selectors
//
// Usage:
//   node scripts/check-buttons.mjs
//   node scripts/check-buttons.mjs --update-baseline

import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const requireWeb = createRequire(new URL("../web/package.json", import.meta.url));
const ts = requireWeb("typescript");

export const DEFAULT_BASELINE_PATH = "scripts/button-ratchet-baseline.json";
const SOURCE_ROOTS = ["packages/shared-ui/src", "web/src"];
const IGNORED_FILE_RE = /\.(?:test|spec|generated)\./;

const BUTTON_CLASS_TOKEN_RE =
  /^(?:btn|button|pinnedTab|tabCloseBtn|actionBtn|folderActionBtn|readActionBtn|pageBtn|radioBtn|segmentBtn|toggle|switch|closeBtn|cancelBtn|submitBtn|dangerBtn|primaryBtn|secondaryBtn|miniBtn|ctrlBtn|confirmCancel|confirmDanger|reviewModalBtn|switcherButton|selectButton|iconPlainButton|dangerButton)$/i;
const BUTTON_CLASS_SUFFIX_RE = /(?:Btn|Button)$/;
const NON_BUTTON_CLASS_SUFFIX_RE =
  /(?:Group|Wrap|Wrapper|Row|Bar|List|Container|Slot|Label|Input|Shell|Box|Area|Field|Track|Thumb|Hint|Text|Icon|Actions|Header|Footer|Count|Badge|Tag|Avatar|Menu|Popover|Panel|Card)$/;

const SOLID_DANGER_BG_RE =
  /\bbackground(?:-color)?\s*:\s*[^;]*var\(\s*--h-(?:err|danger|status-danger|color-danger-fg)\s*\)/i;
const HARDCODED_WHITE_COLOR_RE =
  /(?:^|;)\s*color\s*:\s*(?:#fff(?:fff)?|white|rgba?\(\s*255\s*,\s*255\s*,\s*255(?:\s*,\s*1(?:\.0+)?)?\s*\))\s*(?:!important)?\s*(?:;|$)/i;
const HARDCODED_DURATION_RE = /\b\d+(?:\.\d+)?m?s\b/i;

function toPosix(relPath) {
  return relPath.split(path.sep).join("/");
}

function stripCssCommentsPreserveLines(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, " "));
}

function walkFiles(dir, cwd, tsxFiles, cssFiles) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!["node_modules", "dist", "target", "coverage"].includes(entry.name)) {
        walkFiles(full, cwd, tsxFiles, cssFiles);
      }
      continue;
    }
    if (!entry.isFile() || IGNORED_FILE_RE.test(entry.name)) continue;
    const rel = toPosix(path.relative(cwd, full));
    if (entry.name.endsWith(".tsx")) tsxFiles.push(rel);
    else if (entry.name.endsWith(".css")) cssFiles.push(rel);
  }
}

export function isButtonClassToken(token) {
  if (!token) return false;
  if (NON_BUTTON_CLASS_SUFFIX_RE.test(token)) return false;
  if (BUTTON_CLASS_TOKEN_RE.test(token)) return true;
  if (BUTTON_CLASS_SUFFIX_RE.test(token)) return true;
  if (/^btn[A-Z_-]/.test(token)) return true;
  return false;
}

export function isButtonSelector(selector) {
  return selector.split(",").some((part) => {
    const trimmed = part.trim();
    if (!trimmed) return false;
    // Inspect the last compound segment so `.buttonRow > .label` is not treated as a button rule.
    const segments = trimmed.split(/[\s>+~]+/).filter(Boolean);
    const subject = segments[segments.length - 1] ?? "";
    const classNames = [...subject.matchAll(/\.([A-Za-z_][\w-]*)/g)].map((m) => m[1]);
    return classNames.some(isButtonClassToken);
  });
}

function parseCssLeafRules(css) {
  const clean = stripCssCommentsPreserveLines(css);
  const rules = [];

  function scan(text, offset) {
    let pos = 0;
    while (pos < text.length) {
      const open = text.indexOf("{", pos);
      if (open === -1) break;
      const header = text.slice(pos, open).trim();
      let depth = 1;
      let i = open + 1;
      while (i < text.length && depth > 0) {
        if (text[i] === "{") depth += 1;
        else if (text[i] === "}") depth -= 1;
        i += 1;
      }
      const body = text.slice(open + 1, i - 1);
      const headerOffset = offset + pos + (text.slice(pos, open).length - text.slice(pos, open).trimStart().length);
      if (header.startsWith("@")) {
        if (!/^@keyframes\b/i.test(header)) {
          scan(body, offset + open + 1);
        }
      } else if (header) {
        rules.push({
          selector: header.replace(/\s+/g, " ").trim(),
          body,
          line: clean.slice(0, headerOffset).split("\n").length,
        });
      }
      pos = i;
    }
  }

  scan(clean, 0);
  return rules;
}

function unwrapJsxExpr(attr) {
  if (!attr || !attr.initializer) return null;
  if (ts.isStringLiteral(attr.initializer)) return attr.initializer;
  if (ts.isJsxExpression(attr.initializer) && attr.initializer.expression) {
    let expr = attr.initializer.expression;
    while (ts.isParenthesizedExpression(expr)) expr = expr.expression;
    return expr;
  }
  return null;
}

function literalString(node) {
  if (!node) return null;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  return null;
}

function normalizeExpr(node, sf) {
  return node.getText(sf).replace(/\s+/g, " ").trim();
}

function checkSolidNeutral(variantAttr, toneAttr, sf) {
  if (!variantAttr) return null;
  const vExpr = unwrapJsxExpr(variantAttr);
  if (!vExpr) return null;
  const tExpr = unwrapJsxExpr(toneAttr);

  const staticVariant = literalString(vExpr);
  if (staticVariant === "solid") {
    if (!toneAttr) return 'variant="solid" is missing explicit tone (e.g. tone="accent" or tone="danger")';
    const staticTone = literalString(tExpr);
    if (staticTone === "neutral") return 'variant="solid" with tone="neutral" is disallowed';
    if (tExpr && ts.isConditionalExpression(tExpr)) {
      const wt = literalString(tExpr.whenTrue);
      const wf = literalString(tExpr.whenFalse);
      if (wt === "neutral" || wf === "neutral") {
        return `variant="solid" may resolve to tone="neutral" (${normalizeExpr(tExpr, sf)})`;
      }
    }
    return null;
  }

  if (ts.isConditionalExpression(vExpr)) {
    const vCond = normalizeExpr(vExpr.condition, sf);
    const vTrue = literalString(vExpr.whenTrue);
    const vFalse = literalString(vExpr.whenFalse);
    if (vTrue !== "solid" && vFalse !== "solid") return null;

    if (!toneAttr) {
      return `conditional variant="${normalizeExpr(vExpr, sf)}" may render "solid" without explicit tone`;
    }
    const staticTone = literalString(tExpr);
    if (staticTone === "neutral") {
      return `conditional variant="${normalizeExpr(vExpr, sf)}" paired with tone="neutral"`;
    }
    if (tExpr && ts.isConditionalExpression(tExpr)) {
      const tCond = normalizeExpr(tExpr.condition, sf);
      const tTrue = literalString(tExpr.whenTrue);
      const tFalse = literalString(tExpr.whenFalse);
      if (tCond === vCond) {
        if (vTrue === "solid" && tTrue === "neutral") {
          return `true branch of "${vCond}" pairs variant="solid" with tone="neutral"`;
        }
        if (vFalse === "solid" && tFalse === "neutral") {
          return `false branch of "${vCond}" pairs variant="solid" with tone="neutral"`;
        }
        return null;
      }
      if (tTrue === "neutral" || tFalse === "neutral") {
        return `unpaired conditional variant/tone may pair "solid" with "neutral"`;
      }
    }
  }

  return null;
}

export function checkTsxSource(source, file = "<inline>") {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const violations = [];
  let nativeButtons = 0;

  function visit(node) {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(sf);
      const attrs = node.attributes.properties;
      const getAttr = (name) => attrs.find((p) => ts.isJsxAttribute(p) && p.name.text === name);
      const hasSpread = attrs.some((p) => ts.isJsxSpreadAttribute(p));
      const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;

      if (tag === "button") {
        nativeButtons += 1;
        if (!getAttr("type") && !hasSpread) {
          violations.push(`${file}:${line}: native <button> is missing explicit type attribute`);
        }
      } else if (tag === "Button") {
        const msg = checkSolidNeutral(getAttr("variant"), getAttr("tone"), sf);
        if (msg) violations.push(`${file}:${line}: <Button> ${msg}`);
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sf);
  return { violations, nativeButtons };
}

export function checkCssSource(source, file = "<inline>") {
  const rules = parseCssLeafRules(source);
  const violations = [];
  let hardcodedButtonTransitions = 0;

  for (const rule of rules) {
    const isBtn = isButtonSelector(rule.selector);
    const body = rule.body.replace(/\s+/g, " ").trim();

    if (isBtn && /\bvar\(\s*--h-control-height-[\w-]+\s*(?:,[^)]+)?\)/.test(body)) {
      violations.push(
        `${file}:${rule.line}: button rule "${rule.selector}" uses density-scaled --h-control-height-* (use --h-button-height-*)`,
      );
    }

    if (SOLID_DANGER_BG_RE.test(body) && HARDCODED_WHITE_COLOR_RE.test(body)) {
      violations.push(
        `${file}:${rule.line}: rule "${rule.selector}" pairs --h-err/--h-danger background with hardcoded white text (use var(--h-color-fg-on-accent))`,
      );
    }

    if (isBtn) {
      for (const decl of body.split(";")) {
        const colon = decl.indexOf(":");
        if (colon === -1) continue;
        const prop = decl.slice(0, colon).trim().toLowerCase();
        const val = decl.slice(colon + 1).trim();
        if ((prop === "transition" || prop === "transition-duration") && HARDCODED_DURATION_RE.test(val)) {
          hardcodedButtonTransitions += 1;
        }
      }
    }
  }

  return { violations, hardcodedButtonTransitions };
}

export function loadBaseline(cwd = process.cwd(), baselineRelPath = DEFAULT_BASELINE_PATH) {
  const raw = JSON.parse(fs.readFileSync(path.resolve(cwd, baselineRelPath), "utf8"));
  return {
    nativeButtons: Number(raw.nativeButtons ?? 0),
    hardcodedButtonTransitions: Number(raw.hardcodedButtonTransitions ?? 0),
  };
}

export function runButtonCheck(cwd = process.cwd(), baseline = null) {
  const tsxFiles = [];
  const cssFiles = [];
  for (const root of SOURCE_ROOTS) {
    const abs = path.resolve(cwd, root);
    if (fs.existsSync(abs)) walkFiles(abs, cwd, tsxFiles, cssFiles);
  }
  tsxFiles.sort();
  cssFiles.sort();

  const violations = [];
  let nativeButtons = 0;
  let hardcodedButtonTransitions = 0;

  for (const file of tsxFiles) {
    const res = checkTsxSource(fs.readFileSync(path.resolve(cwd, file), "utf8"), file);
    violations.push(...res.violations);
    nativeButtons += res.nativeButtons;
  }

  for (const file of cssFiles) {
    const res = checkCssSource(fs.readFileSync(path.resolve(cwd, file), "utf8"), file);
    violations.push(...res.violations);
    hardcodedButtonTransitions += res.hardcodedButtonTransitions;
  }

  const ratchetViolations = [];
  if (baseline) {
    if (nativeButtons > baseline.nativeButtons) {
      ratchetViolations.push(
        `native <button> count increased: ${nativeButtons} > baseline ${baseline.nativeButtons} (reuse @hermes/shared-ui primitives)`,
      );
    }
    if (hardcodedButtonTransitions > baseline.hardcodedButtonTransitions) {
      ratchetViolations.push(
        `hardcoded button transition count increased: ${hardcodedButtonTransitions} > baseline ${baseline.hardcodedButtonTransitions} (use var(--h-duration-fast) var(--h-ease-standard))`,
      );
    }
  }

  return {
    tsxFiles,
    cssFiles,
    nativeButtons,
    hardcodedButtonTransitions,
    violations: [...violations, ...ratchetViolations],
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const cwd = process.cwd();
  if (process.argv.includes("--update-baseline")) {
    const res = runButtonCheck(cwd, null);
    if (res.violations.length > 0) {
      console.error(`Refusing to update baseline while ${res.violations.length} hard violation(s) remain:`);
      for (const v of res.violations) console.error(`- ${v}`);
      process.exit(1);
    }
    const next = {
      nativeButtons: res.nativeButtons,
      hardcodedButtonTransitions: res.hardcodedButtonTransitions,
    };
    fs.writeFileSync(path.resolve(cwd, DEFAULT_BASELINE_PATH), `${JSON.stringify(next, null, 2)}\n`, "utf8");
    console.log(
      `Updated ${DEFAULT_BASELINE_PATH}: nativeButtons=${next.nativeButtons}, hardcodedButtonTransitions=${next.hardcodedButtonTransitions}.`,
    );
    process.exit(0);
  }

  const baseline = loadBaseline(cwd);
  const res = runButtonCheck(cwd, baseline);
  if (res.violations.length > 0) {
    console.error(`Button guard check failed with ${res.violations.length} violation(s):`);
    for (const v of res.violations) console.error(`- ${v}`);
    process.exit(1);
  }
  console.log(
    `Button guard check passed (${res.tsxFiles.length} TSX, ${res.cssFiles.length} CSS; nativeButtons=${res.nativeButtons}/${baseline.nativeButtons}, hardcodedButtonTransitions=${res.hardcodedButtonTransitions}/${baseline.hardcodedButtonTransitions}).`,
  );
}
