#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

function usage() {
  console.log(`Usage: node scripts/stage-dashboard-web-dist.mjs [options]

Builds or copies the Hermes-CN-Core dashboard frontend and stages it under
static/dashboard/web_dist so Tauri bundles it into the desktop installer.

Options:
  --source <dir>          Hermes-CN-Core checkout (default: ../Hermes-CN-Core, fallback: ../hermes-agent-cn)
  --web-dist <dir>        Existing built web_dist directory to copy
  --runtime-zip <file>    Take the web_dist already built inside a staged runtime zip
  --out <dir>             Output dir (default: static/dashboard/web_dist)
  --skip-build            Fail if web_dist is missing instead of running npm build
`);
}

function argValue(flag, fallback = null) {
  const index = process.argv.indexOf(flag);
  if (index === -1) return fallback;
  const value = process.argv[index + 1];
  if (!value || value.startsWith("--")) {
    throw new Error(`${flag} requires a value`);
  }
  return value;
}

function hasFlag(flag) {
  return process.argv.includes(flag);
}

if (hasFlag("--help") || hasFlag("-h")) {
  usage();
  process.exit(0);
}

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
function defaultSourceRoot() {
  const preferred = resolve(repoRoot, "../Hermes-CN-Core");
  if (existsSync(preferred)) return preferred;
  return resolve(repoRoot, "../hermes-agent-cn");
}

const sourceRoot = resolve(
  repoRoot,
  argValue("--source", process.env.HERMES_AGENT_CN_SOURCE ?? defaultSourceRoot()),
);
const explicitWebDist = argValue("--web-dist", process.env.HERMES_DASHBOARD_WEB_DIST ?? null);
const runtimeZip = argValue("--runtime-zip");
const outDir = resolve(repoRoot, argValue("--out", "static/dashboard/web_dist"));
const skipBuild = hasFlag("--skip-build") || process.env.HERMES_DASHBOARD_SKIP_BUILD === "1";

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    stdio: "inherit",
    shell: process.platform === "win32",
    ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} exited with ${result.status}`);
  }
}

function capture(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    shell: false,
    ...options,
  });
  if (result.status !== 0) return "";
  return result.stdout.trim();
}

function isDirectory(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function validateWebDist(path) {
  return existsSync(join(path, "index.html")) && isDirectory(join(path, "assets"));
}

function npmCommand() {
  return process.platform === "win32" ? "npm.cmd" : "npm";
}

function extractZipWithWindowsTar(zip, dest) {
  const tar = join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
  const result = spawnSync(tar, ["-xf", zip, "-C", dest], { encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`tar failed with exit code ${result.status}: ${result.stderr || result.stdout}`);
  }
}

// The runtime zip ships the dashboard its own Core commit built. Core 0.23
// moved that build to Node 26 and a pinned pnpm, so release builds reuse it.
function extractRuntimeWebDist(zip, dest) {
  // Windows runtime zips separate names with backslashes: match either
  // separator, and accept exit code 1 (unzip's warning about them).
  const result = spawnSync("unzip", ["-q", zip, "*_internal?hermes_cli?web_dist?*", "-d", dest], {
    encoding: "utf8",
  });
  if (result.error?.code === "ENOENT" && process.platform === "win32") {
    // GitHub's windows-2025 image dropped unzip (20261207). The bsdtar in
    // System32 reads zip archives; it extracts everything into the temp dir.
    extractZipWithWindowsTar(zip, dest);
  } else {
    if (result.error) throw result.error;
    if (result.status !== 0 && result.status !== 1) {
      throw new Error(`unzip failed with exit code ${result.status}: ${result.stderr || result.stdout}`);
    }
  }
  const named = zip.split(/[\\/]/).pop().replace(/\.zip$/, "");
  const dist = [join(dest, named), dest]
    .map((root) => join(root, "_internal", "hermes_cli", "web_dist"))
    .find(validateWebDist);
  if (!dist) throw new Error(`runtime zip has no valid hermes_cli/web_dist: ${zip}`);
  return dist;
}

function ensureDashboardDist() {
  if (explicitWebDist) {
    const dist = resolve(repoRoot, explicitWebDist);
    if (!validateWebDist(dist)) {
      throw new Error(`web_dist is invalid or missing index.html/assets: ${dist}`);
    }
    return dist;
  }

  const dist = join(sourceRoot, "hermes_cli", "web_dist");
  if (validateWebDist(dist)) return dist;

  if (skipBuild) {
    throw new Error(`dashboard web_dist is missing: ${dist}`);
  }

  const webDir = join(sourceRoot, "web");
  if (!existsSync(join(webDir, "package.json"))) {
    throw new Error(`Hermes-CN-Core web package not found: ${webDir}`);
  }

  const npm = npmCommand();
  if (!isDirectory(join(webDir, "node_modules"))) {
    const installArgs = existsSync(join(webDir, "package-lock.json")) ? ["ci"] : ["install"];
    run(npm, installArgs, { cwd: webDir });
  }
  run(npm, ["run", "build"], { cwd: webDir });

  if (!validateWebDist(dist)) {
    throw new Error(`dashboard build did not produce a valid web_dist: ${dist}`);
  }
  return dist;
}

const extractDir = runtimeZip ? mkdtempSync(join(tmpdir(), "hermes-web-dist-")) : null;
if (extractDir) process.on("exit", () => rmSync(extractDir, { recursive: true, force: true }));
const sourceDist = runtimeZip
  ? extractRuntimeWebDist(resolve(repoRoot, runtimeZip), extractDir)
  : ensureDashboardDist();
if (resolve(sourceDist) === resolve(outDir)) {
  throw new Error("source web_dist and output directory are the same path");
}

mkdirSync(dirname(outDir), { recursive: true });
rmSync(outDir, { recursive: true, force: true });
cpSync(sourceDist, outDir, { recursive: true });

const sourceCommit = isDirectory(join(sourceRoot, ".git"))
  ? capture("git", ["rev-parse", "HEAD"], { cwd: sourceRoot })
  : "";
writeFileSync(
  join(dirname(outDir), "README.generated.txt"),
  [
    "Generated by scripts/stage-dashboard-web-dist.mjs.",
    runtimeZip ? `runtimeZip=${runtimeZip}` : `source=${sourceRoot}`,
    !runtimeZip && sourceCommit ? `sourceCommit=${sourceCommit}` : null,
    runtimeZip ? null : `webDist=${sourceDist}`,
    "",
  ]
    .filter(Boolean)
    .join("\n"),
);

console.log(`staged dashboard web_dist at ${outDir}`);
console.log(`source: ${sourceDist}`);
