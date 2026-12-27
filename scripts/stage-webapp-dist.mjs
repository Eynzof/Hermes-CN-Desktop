#!/usr/bin/env node
/**
 * Stages the built CN Desktop React renderer (`web/dist`) into
 * `static/webapp-dist/` so Tauri packages an on-disk copy for
 * `HERMES_WEBAPP_DIST` (paired with runtime `N`/`N-1` asset retention in
 * `src/process/webapp_dist.rs`).
 */
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);

function argValue(flag, fallback) {
  const idx = args.indexOf(flag);
  if (idx === -1) return fallback;
  const val = args[idx + 1];
  if (!val || val.startsWith("--")) {
    throw new Error(`${flag} requires a value`);
  }
  return val;
}

const skipBuild = args.includes("--skip-build") || process.env.HERMES_WEBAPP_SKIP_BUILD === "1";
const srcDir = resolve(repoRoot, argValue("--src", "web/dist"));
const outDir = resolve(repoRoot, argValue("--out", "static/webapp-dist"));

function isValidDist(dir) {
  try {
    return existsSync(join(dir, "index.html")) && statSync(join(dir, "assets")).isDirectory();
  } catch {
    return false;
  }
}

if (!isValidDist(srcDir)) {
  if (skipBuild) {
    throw new Error(`CN Webapp dist missing or invalid at ${srcDir}`);
  }
  const res = spawnSync("pnpm", ["run", "web:build:desktop"], {
    cwd: repoRoot,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`pnpm run web:build:desktop exited with ${res.status}`);
  }
}

if (!isValidDist(srcDir)) {
  throw new Error(`CN Webapp build did not produce a valid bundle at ${srcDir}`);
}

if (srcDir === outDir) {
  throw new Error("source web/dist and output static/webapp-dist are the same path");
}

mkdirSync(outDir, { recursive: true });
for (const entry of readdirSync(outDir)) {
  if (entry === ".gitkeep") continue;
  rmSync(join(outDir, entry), { recursive: true, force: true });
}
cpSync(srcDir, outDir, { recursive: true, dereference: false });
if (!existsSync(join(outDir, ".gitkeep"))) {
  writeFileSync(join(outDir, ".gitkeep"), "");
}
console.log(`staged CN webapp-dist at ${outDir}`);
