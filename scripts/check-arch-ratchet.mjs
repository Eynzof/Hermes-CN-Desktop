import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_BASELINE_PATH = "scripts/arch-ratchet-baseline.json";
const SIZE_SCAN_ROOTS = ["web/src", "packages/shared-ui/src"];
const CODE_EXTENSIONS = /\.(?:tsx?|css)$/;
const IGNORED_FILE = /\.(?:test|spec|generated)\./;

const RAW_FETCH_ALLOWLIST = new Set([
  "web/src/lib/transport.ts",
  "web/src/main.tsx",
  "web/src/lib/version-check.ts",
  "web/src/lib/wander-memory/test-helpers.ts",
]);

const ROUTE_GATEWAY_CLIENT_ALLOWLIST = new Set([
  "web/src/routes/detail.tsx",
]);

function toPosix(relPath) {
  return relPath.split(path.sep).join("/");
}

function stripCommentsAndStrings(source) {
  // Lightweight sanitizer so comments/string literals mentioning fetch() or
  // chatRuntimeBySessionAtom do not trigger false positives.
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:\\])\/\/[^\n]*/g, "$1");
}

export function checkArchBoundaries(relPath, source) {
  const file = toPosix(relPath);
  const violations = [];
  if (!/\.(?:ts|tsx)$/.test(file) || IGNORED_FILE.test(file)) {
    return violations;
  }

  const sanitized = stripCommentsAndStrings(source);

  // 1. Permanently lock out whole-map chat runtime subscriptions in React components/hooks.
  if (/\buseAtomValue\s*\(\s*chatRuntimeBySessionAtom\b/.test(sanitized)) {
    violations.push(
      `${file}: forbidden useAtomValue(chatRuntimeBySessionAtom) — use chatSessionSummaryMapAtom, activeGwStreamStatusAtom, getSessionRuntimeAtom(), or useSessionResolution() instead`,
    );
  }

  // 2. Enforce transport.ts single HTTP boundary (AGENTS.md).
  if (file.startsWith("web/src/") && !RAW_FETCH_ALLOWLIST.has(file)) {
    if (/(?:^|[^.\w$])(?:globalThis\.|window\.)?fetch\s*\(/.test(sanitized)) {
      violations.push(
        `${file}: forbidden raw fetch() outside web/src/lib/transport.ts — route HTTP calls through transport.ts`,
      );
    }
  }

  // 3. Routes must not bypass gateway hooks/facades via raw getGatewayClient.
  if (file.startsWith("web/src/routes/") && !ROUTE_GATEWAY_CLIENT_ALLOWLIST.has(file)) {
    if (/from\s+["']@\/lib\/gateway-client["']/.test(sanitized) && /\bgetGatewayClient\b/.test(sanitized)) {
      violations.push(
        `${file}: forbidden direct getGatewayClient import in route — use useGateway() or lib/gateway-rpc.ts`,
      );
    }
  }

  // 4. @hermes/shared-ui must stay strictly independent from web/src.
  if (file.startsWith("packages/shared-ui/src/")) {
    if (/from\s+["'](?:@\/|\.\.\/\.\.\/\.\.\/web\/)/.test(sanitized)) {
      violations.push(
        `${file}: forbidden reverse dependency from @hermes/shared-ui into web/src`,
      );
    }
  }

  return violations;
}

function walkSourceFiles(dir, cwd, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkSourceFiles(fullPath, cwd, out);
    } else if (
      entry.isFile() &&
      CODE_EXTENSIONS.test(entry.name) &&
      !IGNORED_FILE.test(entry.name)
    ) {
      out.push(toPosix(path.relative(cwd, fullPath)));
    }
  }
}

export function loadBaseline(cwd = process.cwd(), baselineRelPath = DEFAULT_BASELINE_PATH) {
  const abs = path.resolve(cwd, baselineRelPath);
  const raw = JSON.parse(fs.readFileSync(abs, "utf8"));
  return {
    maxNewFileLines: Number(raw.maxNewFileLines ?? 800),
    grandfathered: raw.grandfathered && typeof raw.grandfathered === "object" ? raw.grandfathered : {},
  };
}

export function computeBaseline(cwd = process.cwd(), maxNewFileLines = 800, headroom = 40) {
  const files = [];
  for (const root of SIZE_SCAN_ROOTS) {
    const abs = path.resolve(cwd, root);
    if (fs.existsSync(abs)) walkSourceFiles(abs, cwd, files);
  }
  files.sort();
  const grandfathered = {};
  for (const file of files) {
    const lines = fs.readFileSync(path.resolve(cwd, file), "utf8").split("\n").length;
    if (lines > maxNewFileLines) {
      // Round up to next multiple of 10 with small rebase tolerance so parallel
      // small feature PRs do not trip while large regressions are blocked.
      grandfathered[file] = Math.ceil((lines + headroom) / 10) * 10;
    }
  }
  return { maxNewFileLines, grandfathered };
}

export function runArchCheck(cwd = process.cwd(), baseline = loadBaseline(cwd)) {
  const files = [];
  for (const root of SIZE_SCAN_ROOTS) {
    const abs = path.resolve(cwd, root);
    if (fs.existsSync(abs)) walkSourceFiles(abs, cwd, files);
  }
  files.sort();

  const violations = [];
  for (const file of files) {
    const source = fs.readFileSync(path.resolve(cwd, file), "utf8");
    violations.push(...checkArchBoundaries(file, source));

    const lineCount = source.split("\n").length;
    const cap = baseline.grandfathered[file] ?? baseline.maxNewFileLines;
    if (lineCount > cap) {
      const kind = file in baseline.grandfathered ? "ratchet cap" : "new-file ceiling";
      violations.push(
        `${file}: ${lineCount} lines exceeds ${kind} of ${cap} lines — split cohesive helpers into a sub-module`,
      );
    }
  }
  return { files, violations };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const cwd = process.cwd();
  if (process.argv.includes("--update-baseline")) {
    const next = computeBaseline(cwd);
    const outPath = path.resolve(cwd, DEFAULT_BASELINE_PATH);
    fs.writeFileSync(outPath, `${JSON.stringify(next, null, 2)}\n`, "utf8");
    console.log(
      `Updated ${DEFAULT_BASELINE_PATH} (ceiling ${next.maxNewFileLines}L, ${Object.keys(next.grandfathered).length} grandfathered files).`,
    );
    process.exit(0);
  }

  const { files, violations } = runArchCheck(cwd);
  if (violations.length > 0) {
    console.error(`Architecture ratchet check failed with ${violations.length} violation(s):`);
    for (const violation of violations) console.error(`- ${violation}`);
    process.exit(1);
  }
  console.log(`Architecture ratchet check passed (${files.length} source files).`);
}
