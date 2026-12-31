import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const requireWeb = createRequire(new URL("../web/package.json", import.meta.url));
const { parse: parseYaml } = requireWeb("yaml");

const DEFAULT_BASELINE_PATH = "scripts/copy-ratchet-baseline.json";
const DEFAULT_GLOSSARY_PATH = "docs/copy/glossary.yaml";

const CJK_RE = /[\u4e00-\u9fff]/;
const ASCII_WORD_RE = /[A-Za-z][A-Za-z0-9'’+-]{1,}/g;
const COPY_ALLOW_RE = /\/\/\s*copy-allow\s*:\s*\S+/;

const IGNORED_PATH_RE =
  /(?:\.(?:test|spec|generated)\.|\/(?:demo|wander-memory|__tests__|tests)\/)/;

// User-facing JSX attribute names scanned for untranslated pure-ASCII strings.
const UI_PROP_NAMES = new Set([
  "title",
  "placeholder",
  "aria-label",
  "label",
  "description",
  "sub",
  "hint",
  "emptyTitle",
  "emptyDescription",
]);

// High-signal retired internal/jargon terms prohibited in new user-facing copy.
const BANNED_USER_TERMS = [
  "受管内核",
  "本机内核",
  "社区内核",
  "外部后端",
  "外部附着网关",
  "壳更新",
  "壳程序",
  "首版",
  "cloudflare-cache",
  "灰度授权",
  "兼容矩阵",
  "分诊",
  "执行进程",
  "ui_store",
  "词元",
  "高级/内核页",
  "运行时管理",
  "WebView2 bootstrapper",
  "WebView2 Runtime",
];

// Technical single-or-multi-word patterns that are NOT untranslated English sentences
// (paths, URLs, CLI commands, MIME types, CSS/SVG values, hotkey chords).
const NON_PROSE_ASCII_RE =
  /^(?:https?:\/\/|wss?:\/\/|mailto:|file:\/\/|data:|\/|\.\/|\.\.\/|#|\$|~\/|--?[a-z]|(?:hermes|git|gh|npm|pnpm|npx|uv|pip|python|curl|cargo|brew|docker|xattr)\s)/i;
const KEY_CHORD_RE = /^(?:Cmd|Ctrl|Shift|Alt|Option|Meta|Enter|Esc|Tab|Space|Mac|Windows|Linux|⌘|⌥|⇧|\+|\/|-|\s)+$/i;
const CODE_TAG_NAMES = new Set(["code", "pre", "kbd", "samp"]);

const RAW_ERR_MESSAGE_RE =
  /(?:err|error|cause)\s+instanceof\s+Error\s*\?\s*(?:err|error|cause)\.message\b|(?:\b(?:error|err)\.message\b\s*(?:\?\?|\|\|))|(?:toast(?:\.\w+)?|setError|setSaveError|setLoadError|setMessage|setNotice)\s*\(\s*(?:[^)\n]*?\.(?:message)\b|String\s*\(\s*(?:err|error|cause|e)\s*\))/g;

const HTTP_STATUS_REGEX_RE =
  /\/[^/\n]*\^?HTTP(?:\\s[*+?]?|\s+)(?:\\d|\(?[1-5]\d{2})|new\s+RegExp\([^)]*HTTP(?:\\s|\s)/;

const RUST_LOG_LINE_RE =
  /^\s*(?:\/\/|log::|tracing::|eprintln!|println!|debug!|info!|warn!|error!|trace!)/;

function toPosix(relPath) {
  return relPath.split(path.sep).join("/");
}

function walkFiles(dir, cwd, extRe, out) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!["node_modules", "dist", "target", "coverage"].includes(entry.name)) {
        walkFiles(full, cwd, extRe, out);
      }
    } else if (entry.isFile() && extRe.test(entry.name)) {
      out.push(toPosix(path.relative(cwd, full)));
    }
  }
}

export function loadGlossaryAllowlist(cwd = process.cwd(), relPath = DEFAULT_GLOSSARY_PATH) {
  const abs = path.resolve(cwd, relPath);
  if (!fs.existsSync(abs)) return new Set();
  const parsed = parseYaml(fs.readFileSync(abs, "utf8")) ?? {};
  const list = Array.isArray(parsed.allowed_ascii_terms) ? parsed.allowed_ascii_terms : [];
  return new Set(list.map((item) => String(item).trim().toLowerCase()).filter(Boolean));
}

function hasCopyAllow(lines, lineIdx0) {
  const current = lines[lineIdx0] ?? "";
  const prev = lineIdx0 > 0 ? (lines[lineIdx0 - 1] ?? "") : "";
  return COPY_ALLOW_RE.test(current) || COPY_ALLOW_RE.test(prev);
}

function isPureAsciiProse(raw, allowlist) {
  const text = raw.replace(/\s+/g, " ").trim();
  if (!text || CJK_RE.test(text)) return false;
  if (!text.includes(" ")) return false;
  if (allowlist.has(text.toLowerCase())) return false;
  if (NON_PROSE_ASCII_RE.test(text) || KEY_CHORD_RE.test(text)) return false;
  const words = text.match(ASCII_WORD_RE) ?? [];
  const alphaWords = words.filter((w) => /^[A-Za-z][A-Za-z'’-]{1,}$/.test(w));
  if (alphaWords.length < 2) return false;
  // Skip pure CSS/dimension/SVG-like fragments
  if (/\b(?:px|rem|em|vh|vw|rgb|rgba|hsl|var\(|cubic-bezier)\b/.test(text)) return false;
  // Skip if every whitespace/punctuation-delimited token is covered by the glossary allowlist
  const parts = text.split(/\s*(?:\/|·|\||,|—|–|\(|\))\s*/).filter(Boolean);
  if (parts.length > 0 && parts.every((part) => allowlist.has(part.toLowerCase()))) return false;
  return true;
}

function lineNumberAt(sourceFile, pos) {
  return sourceFile.getLineAndCharacterOfPosition(pos).line;
}

function insideCodeTag(node) {
  let cur = node.parent;
  while (cur) {
    if (ts.isJsxElement(cur)) {
      const tag = cur.openingElement.tagName;
      if (ts.isIdentifier(tag) && CODE_TAG_NAMES.has(tag.text.toLowerCase())) {
        return true;
      }
    }
    cur = cur.parent;
  }
  return false;
}

function isOsBranchedShortcut(node, lines, lineIdx0) {
  // Allow explicit OS conditionals like `isMac ? "⌘..." : "Ctrl+..."` or dedicated shortcut tables.
  let cur = node.parent;
  while (cur) {
    if (ts.isConditionalExpression(cur)) {
      const condText = cur.condition.getText();
      if (/(?:isMac|macos|darwin|platform|hostOS|isApple)/i.test(condText)) {
        return true;
      }
    }
    cur = cur.parent;
  }
  const line = lines[lineIdx0] ?? "";
  return /(?:isMac|macos|darwin|Ctrl\+)/i.test(line);
}

/**
 * Scan one TS/TSX file and return structured finding counts by rule category.
 */
export function scanTsFile(relPath, source, allowlist = new Set()) {
  const file = toPosix(relPath);
  const findings = {
    bannedTerms: [],
    rawCommandGlyph: [],
    rawErrMessage: [],
    httpStatusRegex: [],
    pureAsciiUi: [],
  };
  if (IGNORED_PATH_RE.test(file)) return findings;

  const lines = source.split("\n");
  const isUiSurface =
    file.startsWith("web/src/routes/") || file.startsWith("web/src/components/");
  const isShortcutLib = file === "web/src/lib/shortcut-keys.ts";

  // 1. ^HTTP \d regex check across web/src & packages
  if (file.startsWith("web/src/") || file.startsWith("packages/")) {
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (/^\s*(?:\/\/|\/\*|\*)/.test(line) || hasCopyAllow(lines, i)) continue;
      if (HTTP_STATUS_REGEX_RE.test(line)) {
        findings.httpStatusRegex.push({ line: i + 1, sample: line.trim().slice(0, 120) });
      }
    }
  }

  // 2. Raw err.message UI passthrough check in routes/components
  if (isUiSurface) {
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (/^\s*(?:\/\/|console\.|logger\.)/.test(line) || hasCopyAllow(lines, i)) continue;
      RAW_ERR_MESSAGE_RE.lastIndex = 0;
      if (RAW_ERR_MESSAGE_RE.test(line)) {
        findings.rawErrMessage.push({ line: i + 1, sample: line.trim().slice(0, 120) });
      }
    }
  }

  // 3. AST-based scans for user-facing strings (banned terms, raw ⌘, pure-ASCII UI prose)
  if (!isUiSurface) return findings;

  const scriptKind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, scriptKind);

  function checkLiteralText(text, node, isJsxOrUiProp) {
    if (!text) return;
    const lineIdx0 = lineNumberAt(sf, node.getStart(sf));
    if (hasCopyAllow(lines, lineIdx0)) return;

    for (const term of BANNED_USER_TERMS) {
      if (text.includes(term)) {
        findings.bannedTerms.push({ line: lineIdx0 + 1, term, sample: text.trim().slice(0, 100) });
      }
    }

    if (!isShortcutLib && text.includes("⌘") && !isOsBranchedShortcut(node, lines, lineIdx0)) {
      findings.rawCommandGlyph.push({ line: lineIdx0 + 1, sample: text.trim().slice(0, 100) });
    }

    if (isJsxOrUiProp && !insideCodeTag(node) && isPureAsciiProse(text, allowlist)) {
      findings.pureAsciiUi.push({ line: lineIdx0 + 1, sample: text.trim().slice(0, 100) });
    }
  }

  function visit(node) {
    if (ts.isJsxText(node)) {
      checkLiteralText(node.getText(sf), node, true);
    } else if (ts.isJsxAttribute(node)) {
      const propName = ts.isIdentifier(node.name) ? node.name.text : node.name.getText(sf);
      const isUiProp = UI_PROP_NAMES.has(propName);
      if (node.initializer) {
        if (ts.isStringLiteral(node.initializer)) {
          checkLiteralText(node.initializer.text, node.initializer, isUiProp);
          return;
        }
        if (ts.isJsxExpression(node.initializer) && node.initializer.expression) {
          const expr = node.initializer.expression;
          if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
            checkLiteralText(expr.text, expr, isUiProp);
            return;
          }
        }
      }
    } else if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      // Check banned terms & raw ⌘ in non-JSX TS literals (e.g. toast/alert/constants in routes/components).
      // Skip import/export specifiers and object type literals.
      const p = node.parent;
      if (
        !ts.isImportDeclaration(p) &&
        !ts.isExportDeclaration(p) &&
        !ts.isLiteralTypeNode(p)
      ) {
        checkLiteralText(node.text, node, false);
      }
    } else if (ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      checkLiteralText(node.text, node, false);
    }
    ts.forEachChild(node, visit);
  }

  visit(sf);
  return findings;
}

/**
 * Extract string literal contents (normal, byte, C, and raw strings) from Rust
 * source while skipping comments, bare identifiers/imports, and char literals.
 */
function extractRustStringLiterals(source) {
  const literals = [];
  const len = source.length;
  let i = 0;
  let line = 0;

  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];

    if (ch === "\n") {
      line += 1;
      i += 1;
      continue;
    }

    // Line comment
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < len && source[i] !== "\n") i += 1;
      continue;
    }

    // Block comment (supports nesting in Rust)
    if (ch === "/" && next === "*") {
      let depth = 1;
      i += 2;
      while (i < len && depth > 0) {
        if (source[i] === "\n") {
          line += 1;
          i += 1;
        } else if (source[i] === "/" && source[i + 1] === "*") {
          depth += 1;
          i += 2;
        } else if (source[i] === "*" && source[i + 1] === "/") {
          depth -= 1;
          i += 2;
        } else {
          i += 1;
        }
      }
      continue;
    }

    // Raw string literal: r"...", r#"..."#, br#"..."#, cr#"..."#
    const prev = i > 0 ? source[i - 1] : "";
    const isIdentPrev = /[A-Za-z0-9_]/.test(prev);
    if (
      !isIdentPrev &&
      (ch === "r" ||
        ((ch === "b" || ch === "c") && next === "r"))
    ) {
      let j = ch === "r" ? i + 1 : i + 2;
      let hashes = 0;
      while (j < len && source[j] === "#") {
        hashes += 1;
        j += 1;
      }
      if (j < len && source[j] === '"') {
        const startLine = line;
        const closeMarker = `"${"#".repeat(hashes)}`;
        j += 1;
        const contentStart = j;
        while (j < len) {
          if (source.startsWith(closeMarker, j)) {
            literals.push({ line: startLine, text: source.slice(contentStart, j) });
            i = j + closeMarker.length;
            break;
          }
          if (source[j] === "\n") line += 1;
          j += 1;
        }
        if (j >= len) {
          literals.push({ line: startLine, text: source.slice(contentStart) });
          i = len;
        }
        continue;
      }
    }

    // Char literal or lifetime — skip char literal escapes like '\'' or '"'
    if (ch === "'") {
      if (next === "\\") {
        let j = i + 2;
        while (j < len && source[j] !== "'" && source[j] !== "\n") j += 1;
        i = j < len && source[j] === "'" ? j + 1 : j;
        continue;
      }
      if (i + 2 < len && source[i + 2] === "'") {
        i += 3;
        continue;
      }
      i += 1;
      continue;
    }

    // Normal / byte / C string literal: "...", b"...", c"..."
    const isStringStart =
      ch === '"' ||
      (!isIdentPrev && (ch === "b" || ch === "c") && next === '"');
    if (isStringStart) {
      const startLine = line;
      let j = ch === '"' ? i + 1 : i + 2;
      const contentStart = j;
      while (j < len) {
        const c = source[j];
        if (c === "\\") {
          if (source[j + 1] === "\n") line += 1;
          j += 2;
          continue;
        }
        if (c === '"') {
          literals.push({ line: startLine, text: source.slice(contentStart, j) });
          i = j + 1;
          break;
        }
        if (c === "\n") line += 1;
        j += 1;
      }
      if (j >= len) {
        literals.push({ line: startLine, text: source.slice(contentStart) });
        i = len;
      }
      continue;
    }

    i += 1;
  }

  return literals;
}

/**
 * Scan Rust / Info.plist / NSIS files for retired banned user-facing terms.
 */
export function scanNativeFile(relPath, source) {
  const file = toPosix(relPath);
  const bannedTerms = [];

  // Cut Rust files at #[cfg(test)] to ignore unit tests.
  let activeSource = source;
  if (file.endsWith(".rs")) {
    const testIdx = source.indexOf("#[cfg(test)]");
    if (testIdx !== -1) activeSource = source.slice(0, testIdx);

    const lines = activeSource.split("\n");
    for (const lit of extractRustStringLiterals(activeSource)) {
      const lineIdx0 = lit.line;
      const line = lines[lineIdx0] ?? "";
      if (hasCopyAllow(lines, lineIdx0)) continue;
      if (RUST_LOG_LINE_RE.test(line)) continue;
      for (const term of BANNED_USER_TERMS) {
        if (lit.text.includes(term)) {
          bannedTerms.push({
            line: lineIdx0 + 1,
            term,
            sample: lit.text.trim().slice(0, 100),
          });
        }
      }
    }
    return { bannedTerms };
  }

  const lines = activeSource.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (hasCopyAllow(lines, i)) continue;

    if (file === "Info.plist") {
      if (line.includes("Composer")) {
        bannedTerms.push({ line: i + 1, term: "Composer", sample: line.trim().slice(0, 100) });
      }
    }

    for (const term of BANNED_USER_TERMS) {
      if (line.includes(term)) {
        bannedTerms.push({ line: i + 1, term, sample: line.trim().slice(0, 100) });
      }
    }
  }
  return { bannedTerms };
}

export function scanRepository(cwd = process.cwd()) {
  const allowlist = loadGlossaryAllowlist(cwd);
  const tsFiles = [];
  for (const root of ["web/src", "packages"]) {
    walkFiles(path.resolve(cwd, root), cwd, /\.(?:ts|tsx)$/, tsFiles);
  }
  tsFiles.sort();

  const buckets = {
    bannedTerms: {},
    rawCommandGlyph: {},
    rawErrMessage: {},
    httpStatusRegex: {},
    pureAsciiUi: {},
  };
  const details = {
    bannedTerms: [],
    rawCommandGlyph: [],
    rawErrMessage: [],
    httpStatusRegex: [],
    pureAsciiUi: [],
  };

  for (const file of tsFiles) {
    const source = fs.readFileSync(path.resolve(cwd, file), "utf8");
    const res = scanTsFile(file, source, allowlist);
    for (const key of Object.keys(buckets)) {
      if (res[key].length > 0) {
        buckets[key][file] = res[key].length;
        for (const item of res[key]) {
          details[key].push({ file, ...item });
        }
      }
    }
  }

  const nativeFiles = [];
  walkFiles(path.resolve(cwd, "src"), cwd, /\.rs$/, nativeFiles);
  for (const extra of ["Info.plist", "installer/nsis/SimpChinese.nsh"]) {
    if (fs.existsSync(path.resolve(cwd, extra))) nativeFiles.push(extra);
  }
  nativeFiles.sort();

  for (const file of nativeFiles) {
    if (file.includes("/tests/")) continue;
    const source = fs.readFileSync(path.resolve(cwd, file), "utf8");
    const res = scanNativeFile(file, source);
    if (res.bannedTerms.length > 0) {
      buckets.bannedTerms[file] = (buckets.bannedTerms[file] ?? 0) + res.bannedTerms.length;
      for (const item of res.bannedTerms) {
        details.bannedTerms.push({ file, ...item });
      }
    }
  }

  return { buckets, details };
}

export function loadBaseline(cwd = process.cwd(), relPath = DEFAULT_BASELINE_PATH) {
  const abs = path.resolve(cwd, relPath);
  const raw = JSON.parse(fs.readFileSync(abs, "utf8"));
  return {
    bannedTerms: raw.bannedTerms ?? {},
    rawCommandGlyph: raw.rawCommandGlyph ?? {},
    rawErrMessage: raw.rawErrMessage ?? {},
    httpStatusRegex: raw.httpStatusRegex ?? {},
    pureAsciiUi: raw.pureAsciiUi ?? {},
  };
}

export function compareAgainstBaseline(buckets, baseline, details = null) {
  const violations = [];
  const rules = [
    ["bannedTerms", "banned developer/internal term in user-facing copy (see docs/copy/glossary.yaml)"],
    ["rawCommandGlyph", "hardcoded macOS `⌘` glyph (use modKey/formatShortcut from web/src/lib/shortcut-keys.ts)"],
    ["rawErrMessage", "raw err.message/String(err) rendered in UI (use domain-scoped error formatter)"],
    ["httpStatusRegex", "brittle HTTP status regex on error.message (use structured HttpError/httpStatusOf)"],
    ["pureAsciiUi", "untranslated pure-ASCII prose in JSX/UI prop (localize or add `// copy-allow: <reason>`)"],
  ];

  for (const [key, guidance] of rules) {
    const currentMap = buckets[key] ?? {};
    const baseMap = baseline[key] ?? {};
    for (const [file, count] of Object.entries(currentMap).sort(([a], [b]) => a.localeCompare(b))) {
      const cap = Number(baseMap[file] ?? 0);
      if (count > cap) {
        const samples = details?.[key]
          ?.filter((d) => d.file === file)
          .slice(0, 3)
          .map((d) => `L${d.line}: ${d.term ? `[${d.term}] ` : ""}${d.sample}`)
          .join("; ");
        violations.push(
          `[${key}] ${file}: ${count} occurrence(s) exceeds baseline cap ${cap} — ${guidance}${samples ? ` (${samples})` : ""}`,
        );
      }
    }
  }
  return violations;
}

export function runCopyCheck(cwd = process.cwd(), baseline = loadBaseline(cwd)) {
  const { buckets, details } = scanRepository(cwd);
  const violations = compareAgainstBaseline(buckets, baseline, details);
  return { buckets, details, violations };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const cwd = process.cwd();
  if (process.argv.includes("--update-baseline")) {
    const { buckets } = scanRepository(cwd);
    const outPath = path.resolve(cwd, DEFAULT_BASELINE_PATH);
    fs.writeFileSync(outPath, `${JSON.stringify(buckets, null, 2)}\n`, "utf8");
    const totals = Object.fromEntries(
      Object.entries(buckets).map(([k, m]) => [k, Object.values(m).reduce((a, b) => a + b, 0)]),
    );
    console.log(`Updated ${DEFAULT_BASELINE_PATH}:`, totals);
    process.exit(0);
  }

  const { buckets, violations } = runCopyCheck(cwd);
  if (violations.length > 0) {
    console.error(`Copy & localization ratchet check failed with ${violations.length} violation(s):`);
    for (const v of violations) console.error(`- ${v}`);
    process.exit(1);
  }
  const totals = Object.fromEntries(
    Object.entries(buckets).map(([k, m]) => [k, Object.values(m).reduce((a, b) => a + b, 0)]),
  );
  console.log(
    `Copy & localization ratchet passed (banned=${totals.bannedTerms}, rawCmd=${totals.rawCommandGlyph}, rawErr=${totals.rawErrMessage}, httpRe=${totals.httpStatusRegex}, asciiUi=${totals.pureAsciiUi}).`,
  );
}
