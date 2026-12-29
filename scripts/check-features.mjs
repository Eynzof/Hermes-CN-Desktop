import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_REGISTRY_REL = "web/src/lib/features.ts";
const DEFAULT_SCAN_ROOT_REL = "web/src";

const SKIP_FILES = new Set([
  "web/src/lib/features.ts",
  "web/src/hooks/use-feature-enabled.ts",
]);

const TEST_FILE_PATTERN = /\.(?:test|spec)\.(?:[cm]?[jt]sx?)$/;
const SOURCE_EXT_PATTERN = /\.(?:[cm]?tsx?)$/;

function toPosix(relPath) {
  return relPath.split(path.sep).join("/");
}

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, " "))
    .replace(/(^|[^:\\])\/\/[^\n]*/g, "$1");
}

function findMatchingBrace(source, openBraceIndex) {
  let depth = 0;
  let quote = null;
  let escaped = false;
  for (let i = openBraceIndex; i < source.length; i += 1) {
    const ch = source[i];
    if (quote !== null) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * Parse `export const FEATURES = { ... } as const ...` from `web/src/lib/features.ts`
 * without requiring a TypeScript transpiler.
 */
export function extractRegisteredFeatures(registrySource) {
  const clean = stripComments(registrySource);
  const headerMatch = /export\s+const\s+FEATURES\s*=\s*\{/.exec(clean);
  if (!headerMatch) {
    throw new Error("Could not locate `export const FEATURES = { ... }` in features registry");
  }
  const openIdx = headerMatch.index + headerMatch[0].length - 1;
  const closeIdx = findMatchingBrace(clean, openIdx);
  if (closeIdx < 0) {
    throw new Error("Unclosed `FEATURES` object literal in features registry");
  }
  const body = clean.slice(openIdx + 1, closeIdx);
  const features = new Map();

  let cursor = 0;
  while (cursor < body.length) {
    const rest = body.slice(cursor);
    const entryMatch = /^\s*(?:["']([^"']+)["']|([A-Za-z_$][\w$]*))\s*:\s*\{/.exec(rest);
    if (!entryMatch) {
      const nextNewline = body.indexOf("\n", cursor);
      if (nextNewline < 0) break;
      cursor = nextNewline + 1;
      continue;
    }
    const id = entryMatch[1] ?? entryMatch[2];
    const objStart = cursor + entryMatch[0].length - 1;
    const objEnd = findMatchingBrace(body, objStart);
    if (objEnd < 0) {
      throw new Error(`Unclosed feature spec object for "${id}"`);
    }
    const objText = body.slice(objStart + 1, objEnd);
    const stageMatch = /\bstage\s*:\s*["'](beta|experimental)["']/.exec(objText);
    const titleMatch = /\btitle\s*:\s*["']([^"']+)["']/.exec(objText);
    const descMatch = /\bdescription\s*:\s*["']([^"']+)["']/.exec(objText);
    const revertMatch = /\brevertNote\s*:\s*["']([^"']+)["']/.exec(objText);
    const betaOnlyMatch = /\bbetaOnly\s*:\s*(true|false)\b/.exec(objText);
    const defaultOnMatch = /\bdefaultOn\s*:\s*(true|false)\b/.exec(objText);

    features.set(id, {
      id,
      stage: stageMatch?.[1] ?? null,
      title: titleMatch?.[1]?.trim() ?? "",
      description: descMatch?.[1]?.trim() ?? "",
      revertNote: revertMatch?.[1]?.trim() ?? "",
      betaOnly: betaOnlyMatch?.[1] === "true",
      defaultOn: defaultOnMatch?.[1] === "true",
    });

    cursor = objEnd + 1;
    while (cursor < body.length && (body[cursor] === "," || /\s/.test(body[cursor]))) {
      cursor += 1;
    }
  }

  return features;
}

/**
 * Scan TypeScript/TSX source for literal `useFeatureEnabled("id")` and `featureEnabled("id")` calls.
 */
export function scanFeatureUsages(source, relFile = "<inline>") {
  const clean = stripComments(source);
  const usages = [];
  const callRe = /\b(useFeatureEnabled|featureEnabled)\s*\(\s*["']([^"']+)["']/g;
  for (const match of clean.matchAll(callRe)) {
    const fnName = match[1];
    const id = match[2];
    const line = clean.slice(0, match.index).split("\n").length;
    usages.push({ file: toPosix(relFile), line, fnName, id });
  }
  return usages;
}

function walkSourceFiles(dir, cwd, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!["node_modules", "dist", "coverage"].includes(entry.name)) {
        walkSourceFiles(fullPath, cwd, out);
      }
    } else if (entry.isFile() && SOURCE_EXT_PATTERN.test(entry.name)) {
      const rel = toPosix(path.relative(cwd, fullPath));
      if (!TEST_FILE_PATTERN.test(rel) && !SKIP_FILES.has(rel)) {
        out.push(rel);
      }
    }
  }
}

export function runFeatureCheck(
  cwd = process.cwd(),
  {
    registryPath = DEFAULT_REGISTRY_REL,
    scanRoot = DEFAULT_SCAN_ROOT_REL,
    requireAllRegisteredUsed = true,
  } = {},
) {
  const absRegistry = path.resolve(cwd, registryPath);
  const registrySource = fs.readFileSync(absRegistry, "utf8");
  const registered = extractRegisteredFeatures(registrySource);

  const faults = [];
  for (const spec of registered.values()) {
    if (spec.stage !== "beta" && spec.stage !== "experimental") {
      faults.push(`${registryPath}: feature "${spec.id}" has invalid or missing stage`);
    }
    if (spec.stage === "experimental") {
      if (!spec.title) faults.push(`${registryPath}: experimental feature "${spec.id}" is missing title`);
      if (!spec.description) faults.push(`${registryPath}: experimental feature "${spec.id}" is missing description`);
      if (!spec.revertNote) faults.push(`${registryPath}: experimental feature "${spec.id}" is missing revertNote`);
    }
  }

  const files = [];
  const absScanRoot = path.resolve(cwd, scanRoot);
  if (fs.existsSync(absScanRoot)) {
    walkSourceFiles(absScanRoot, cwd, files);
  }
  files.sort();

  const usedByFeature = new Map();
  for (const relFile of files) {
    const source = fs.readFileSync(path.resolve(cwd, relFile), "utf8");
    const usages = scanFeatureUsages(source, relFile);
    for (const usage of usages) {
      if (!registered.has(usage.id)) {
        faults.push(
          `${usage.file}:${usage.line}: ${usage.fnName}("${usage.id}") references an unregistered feature (graduated or dropped: remove the branch or register it in ${registryPath})`,
        );
      } else {
        const list = usedByFeature.get(usage.id) ?? [];
        list.push(`${usage.file}:${usage.line}`);
        usedByFeature.set(usage.id, list);
      }
    }
  }

  if (requireAllRegisteredUsed) {
    for (const id of registered.keys()) {
      if (!usedByFeature.has(id)) {
        faults.push(
          `${registryPath}: feature "${id}" is registered but never read via useFeatureEnabled/featureEnabled in ${scanRoot}/ (remove dead no-op switch)`,
        );
      }
    }
  }

  return {
    registered: [...registered.keys()],
    usedByFeature,
    scannedFiles: files.length,
    faults,
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const result = runFeatureCheck();
  if (result.faults.length > 0) {
    console.error(`Feature registry check failed with ${result.faults.length} issue(s):`);
    for (const fault of result.faults) console.error(`- ${fault}`);
    process.exit(1);
  }
  const summary = result.registered
    .map((id) => `${id} (${result.usedByFeature.get(id)?.length ?? 0})`)
    .join(", ");
  console.log(
    `Feature registry check passed (${result.registered.length} registered across ${result.scannedFiles} files): ${summary}`,
  );
}
