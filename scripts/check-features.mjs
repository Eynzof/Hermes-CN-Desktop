import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const DEFAULT_REGISTRY_REL = "web/src/lib/features.ts";
const DEFAULT_SCAN_ROOT_REL = "web/src";

const SKIP_FILES = new Set([
  "web/src/lib/features.ts",
  "web/src/hooks/use-feature-enabled.ts",
]);

const TEST_FILE_PATTERN = /\.(?:test|spec)\.(?:[cm]?[jt]sx?)$/;
const SOURCE_EXT_PATTERN = /\.(?:[cm]?tsx?)$/;
const FEATURE_CALL_NAMES = new Set(["useFeatureEnabled", "featureEnabled"]);

function toPosix(relPath) {
  return relPath.split(path.sep).join("/");
}

function unwrapExpression(expr) {
  let current = expr;
  while (
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isParenthesizedExpression(current) ||
    ts.isTypeAssertionExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function propertyNameText(name) {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
    return name.text;
  }
  return null;
}

function staticStringValue(expr) {
  const unwrapped = unwrapExpression(expr);
  if (ts.isStringLiteral(unwrapped) || ts.isNoSubstitutionTemplateLiteral(unwrapped)) {
    return unwrapped.text;
  }
  return null;
}

function staticBooleanValue(expr) {
  const unwrapped = unwrapExpression(expr);
  if (unwrapped.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (unwrapped.kind === ts.SyntaxKind.FalseKeyword) return false;
  return null;
}

/**
 * Parse `export const FEATURES = { ... } as const ...` using the TypeScript AST
 * so strings containing `//`, `/*`, escaped quotes, or nested quotes are read accurately.
 */
export function extractRegisteredFeatures(registrySource) {
  const sourceFile = ts.createSourceFile(
    "features.ts",
    registrySource,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );

  let featuresObj = null;
  for (const stmt of sourceFile.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    const isExported = stmt.modifiers?.some((mod) => mod.kind === ts.SyntaxKind.ExportKeyword);
    if (!isExported) continue;
    for (const decl of stmt.declarationList.declarations) {
      if (ts.isIdentifier(decl.name) && decl.name.text === "FEATURES" && decl.initializer) {
        const unwrapped = unwrapExpression(decl.initializer);
        if (ts.isObjectLiteralExpression(unwrapped)) {
          featuresObj = unwrapped;
          break;
        }
      }
    }
    if (featuresObj) break;
  }

  if (!featuresObj) {
    throw new Error("Could not locate `export const FEATURES = { ... }` in features registry");
  }

  const features = new Map();
  for (const prop of featuresObj.properties) {
    if (!ts.isPropertyAssignment(prop)) continue;
    const id = propertyNameText(prop.name);
    if (!id) continue;
    const specExpr = unwrapExpression(prop.initializer);
    if (!ts.isObjectLiteralExpression(specExpr)) continue;

    const entry = {
      id,
      stage: null,
      title: "",
      description: "",
      revertNote: "",
      betaOnly: false,
      defaultOn: false,
    };

    for (const field of specExpr.properties) {
      if (!ts.isPropertyAssignment(field)) continue;
      const key = propertyNameText(field.name);
      if (!key) continue;
      if (key === "stage") {
        const val = staticStringValue(field.initializer);
        if (val === "beta" || val === "experimental") entry.stage = val;
      } else if (key === "title") {
        entry.title = (staticStringValue(field.initializer) ?? "").trim();
      } else if (key === "description") {
        entry.description = (staticStringValue(field.initializer) ?? "").trim();
      } else if (key === "revertNote") {
        entry.revertNote = (staticStringValue(field.initializer) ?? "").trim();
      } else if (key === "betaOnly") {
        entry.betaOnly = staticBooleanValue(field.initializer) === true;
      } else if (key === "defaultOn") {
        entry.defaultOn = staticBooleanValue(field.initializer) === true;
      }
    }

    features.set(id, entry);
  }

  return features;
}

/**
 * AST-scan TypeScript/TSX source for direct `useFeatureEnabled(...)` and `featureEnabled(...)` calls.
 * - Ignores comments, string/template literals containing example code, and property calls (`obj.featureEnabled(...)`).
 * - Flags non-literal first arguments (variables, template literals, expressions) with `dynamic: true`.
 */
export function scanFeatureUsages(source, relFile = "<inline>") {
  const normalizedFile = toPosix(relFile);
  const scriptKind = normalizedFile.endsWith(".tsx")
    ? ts.ScriptKind.TSX
    : normalizedFile.endsWith(".jsx")
      ? ts.ScriptKind.JSX
      : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(
    normalizedFile,
    source,
    ts.ScriptTarget.Latest,
    true,
    scriptKind,
  );
  const usages = [];

  function visit(node) {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      FEATURE_CALL_NAMES.has(node.expression.text)
    ) {
      const fnName = node.expression.text;
      const line = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
      const firstArg = node.arguments[0];
      if (firstArg && ts.isStringLiteral(firstArg)) {
        usages.push({
          file: normalizedFile,
          line,
          fnName,
          id: firstArg.text,
          dynamic: false,
        });
      } else {
        usages.push({
          file: normalizedFile,
          line,
          fnName,
          id: null,
          dynamic: true,
          rawArg: firstArg ? firstArg.getText(sourceFile) : "",
        });
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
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
      if (usage.dynamic) {
        faults.push(
          `${usage.file}:${usage.line}: ${usage.fnName}(${usage.rawArg}) must pass a static string literal (no variables or template strings)`,
        );
        continue;
      }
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
