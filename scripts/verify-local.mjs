#!/usr/bin/env node
// Local-first verification runner for Hermes-CN-Desktop.
//
// Usage:
//   pnpm verify                           # Pre-push gate (~1m): typecheck + full vitest + script tests (+ Rust if changed)
//   pnpm verify:e2e                       # Pre-merge gate (~3m): adds isolated 2-shard local Playwright E2E
//   pnpm verify:merge                     # Commit+push後运行：全量验证 + 2 分片隔离 E2E 并回写 hermes/local-e2e 状态
//   pnpm verify -- --e2e-only --record-status  # 仅跑 2 分片隔离 E2E 并回写状态（已跑过 pnpm verify 时最省时）
//   pnpm verify -- --rust                 # Force Rust fmt + clippy + nextest/test even if no Rust diff detected
//   pnpm verify -- --core-dir <path>      # Explicit Core checkout with .venv (overrides CI-pinned auto-cache)
import { execFileSync, spawn } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");

const RUST_PATH_RE =
  /^(src\/|tests\/.*\.rs$|capabilities\/|installer\/|icons\/|compatibility\/|Cargo\.toml$|Cargo\.lock$|build\.rs$|rust-toolchain\.toml$|rustfmt\.toml$|tauri\.conf\.json$)/;

export function parseArgs(argv) {
  const args = {
    e2e: false,
    rust: false,
    skipWeb: false,
    skipRust: false,
    recordStatus: false,
    shards: 2,
    coreDir: process.env.HERMES_CORE_DIR ? resolve(process.env.HERMES_CORE_DIR) : null,
    baseRef: "origin/main",
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--e2e" || a === "--merge" || a === "--full") args.e2e = true;
    else if (a === "--e2e-only") {
      args.e2e = true;
      args.skipWeb = true;
      args.skipRust = true;
    } else if (a === "--rust") args.rust = true;
    else if (a === "--skip-web") args.skipWeb = true;
    else if (a === "--skip-rust") args.skipRust = true;
    else if (a === "--record-status") args.recordStatus = true;
    else if (a === "--shards" && argv[i + 1]) {
      args.shards = Math.max(1, Math.min(4, Number(argv[++i]) || 2));
    } else if (a === "--core-dir" && argv[i + 1]) {
      args.coreDir = resolve(argv[++i]);
    } else if (a === "--base" && argv[i + 1]) {
      args.baseRef = argv[++i];
    } else if (a === "-h" || a === "--help") {
      console.log(
        `Usage: pnpm verify [-- [--e2e|--merge|--e2e-only] [--rust] [--skip-web] [--skip-rust] [--shards 2] [--core-dir PATH] [--record-status]]`,
      );
      process.exit(0);
    }
  }
  return args;
}

export function extractPinnedCoreRef(workflowText) {
  const match = workflowText.match(
    /repository:\s*Eynzof\/Hermes-CN-Core[\s\S]*?^\s*ref:\s*["']?([^\s#"'`]+)["']?/m,
  );
  return match ? match[1].trim() : null;
}

export function sanitizeRefName(ref) {
  return ref.replace(/[^a-zA-Z0-9._-]+/g, "_");
}

function coreVenvPython(coreDir) {
  return process.platform === "win32"
    ? resolve(coreDir, ".venv", "Scripts", "python.exe")
    : resolve(coreDir, ".venv", "bin", "python");
}

export function findCoreRepoRoot(rootDir = ROOT) {
  const candidates = [resolve(rootDir, "..", "Hermes-CN-Core")];
  try {
    const commonDir = execFileSync("git", ["rev-parse", "--git-common-dir"], {
      cwd: rootDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (commonDir) {
      const mainRepoRoot = dirname(resolve(rootDir, commonDir));
      candidates.push(resolve(mainRepoRoot, "..", "Hermes-CN-Core"));
    }
  } catch {
    // ignore if not a git worktree
  }
  for (const dir of candidates) {
    if (existsSync(resolve(dir, ".git"))) return dir;
  }
  return null;
}

function resolveOrProvisionCoreDir(explicitCoreDir) {
  if (explicitCoreDir) {
    if (!existsSync(explicitCoreDir)) {
      throw new Error(
        `Core directory not found at ${explicitCoreDir}. Pass --core-dir <path> or set HERMES_CORE_DIR.`,
      );
    }
    const pyBin = coreVenvPython(explicitCoreDir);
    if (!existsSync(pyBin)) {
      throw new Error(
        `Core venv python not found at ${pyBin}. Run 'uv sync --locked --extra all' in ${explicitCoreDir} first.`,
      );
    }
    return explicitCoreDir;
  }

  const coreRepoRoot = findCoreRepoRoot(ROOT);
  const workflowPath = resolve(ROOT, ".github", "workflows", "web-e2e.yml");
  const pinnedRef = existsSync(workflowPath)
    ? extractPinnedCoreRef(readFileSync(workflowPath, "utf8"))
    : null;

  // Prefer an isolated, CI-pinned worktree cache so local E2E matches web-e2e.yml
  // without mutating the developer's active Hermes-CN-Core checkout.
  if (coreRepoRoot && pinnedRef) {
    let targetCommit = null;
    try {
      targetCommit = execFileSync(
        "git",
        ["-C", coreRepoRoot, "rev-parse", "--verify", `${pinnedRef}^{commit}`],
        { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
      ).trim();
    } catch {
      console.log(`[verify] Fetching tag ${pinnedRef} in ${coreRepoRoot}...`);
      execFileSync("git", ["-C", coreRepoRoot, "fetch", "origin", "--tags", "--quiet"], {
        stdio: "inherit",
      });
      targetCommit = execFileSync(
        "git",
        ["-C", coreRepoRoot, "rev-parse", "--verify", `${pinnedRef}^{commit}`],
        { encoding: "utf8" },
      ).trim();
    }

    const cacheParent = join(homedir(), ".cache", "hermes-e2e-core");
    const cachedCoreDir = join(cacheParent, sanitizeRefName(pinnedRef));
    mkdirSync(cacheParent, { recursive: true });

    if (!existsSync(cachedCoreDir)) {
      console.log(
        `[verify] Provisioning CI-pinned Core worktree (${pinnedRef} @ ${targetCommit.slice(0, 8)}) at ${cachedCoreDir}...`,
      );
      execFileSync(
        "git",
        ["-C", coreRepoRoot, "worktree", "add", "--detach", cachedCoreDir, targetCommit],
        { stdio: "inherit" },
      );
    } else {
      try {
        const currentHead = execFileSync("git", ["-C", cachedCoreDir, "rev-parse", "HEAD"], {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
        }).trim();
        if (currentHead !== targetCommit) {
          execFileSync("git", ["-C", cachedCoreDir, "checkout", "--detach", targetCommit], {
            stdio: "inherit",
          });
        }
      } catch {
        // Ignore if cache dir is a plain checkout
      }
    }

    const pyBin = coreVenvPython(cachedCoreDir);
    if (!existsSync(pyBin)) {
      console.log(`[verify] Installing Core venv via 'uv sync --locked --extra all' in ${cachedCoreDir}...`);
      runSync("uv", ["sync", "--locked", "--extra", "all"], { cwd: cachedCoreDir });
    }
    return cachedCoreDir;
  }

  // Fallback: sibling Hermes-CN-Core with pre-existing .venv
  if (coreRepoRoot && existsSync(coreVenvPython(coreRepoRoot))) {
    return coreRepoRoot;
  }

  throw new Error(
    `Could not locate Hermes-CN-Core with a synced .venv. Pass --core-dir <path> or set HERMES_CORE_DIR.`,
  );
}

function runSync(cmd, cmdArgs, opts = {}) {
  const start = Date.now();
  console.log(`\n[verify] > ${cmd} ${cmdArgs.join(" ")}`);
  execFileSync(cmd, cmdArgs, {
    cwd: opts.cwd || ROOT,
    stdio: "inherit",
    env: opts.env || process.env,
  });
  const sec = ((Date.now() - start) / 1000).toFixed(1);
  console.log(`[verify] OK (${sec}s): ${cmd} ${cmdArgs[0] || ""}`);
}

function hasCommand(cmd) {
  try {
    execFileSync("which", [cmd], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function detectChangedFiles(baseRef) {
  const files = new Set();
  try {
    const base = execFileSync("git", ["merge-base", baseRef, "HEAD"], {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const committed = execFileSync("git", ["diff", "--name-only", `${base}...HEAD`], {
      cwd: ROOT,
      encoding: "utf8",
    });
    for (const line of committed.split("\n")) if (line.trim()) files.add(line.trim());
  } catch {
    // Fallback if baseRef is unavailable
  }
  try {
    const dirty = execFileSync("git", ["status", "--porcelain"], {
      cwd: ROOT,
      encoding: "utf8",
    });
    for (const line of dirty.split("\n")) {
      const f = line.slice(3).trim();
      if (f) files.add(f);
    }
  } catch {
    // ignore
  }
  return [...files];
}

function runParallelE2E({ shards, coreDir }) {
  const resolvedCoreDir = resolveOrProvisionCoreDir(coreDir);
  const pyBin = coreVenvPython(resolvedCoreDir);
  if (!existsSync(pyBin)) {
    throw new Error(
      `Core venv python not found at ${pyBin}. Run 'uv sync --locked --extra all' in ${resolvedCoreDir} first.`,
    );
  }

  const scratchBase = mkdtempSync(join(tmpdir(), "hermes-verify-e2e-"));
  console.log(
    `\n[verify] Starting ${shards}-shard isolated local E2E (scratch=${scratchBase}, core=${resolvedCoreDir})...`,
  );

  const shardJobs = Array.from({ length: shards }, (_, idx) => {
    const i = idx + 1;
    const shardHome = join(scratchBase, `home-${i}`);
    const shardRuntime = join(scratchBase, `runtime-${i}`);
    mkdirSync(shardHome, { recursive: true });
    mkdirSync(shardRuntime, { recursive: true });

    const env = { ...process.env };
    delete env.HERMES_HOME;
    delete env.XDG_STATE_HOME;
    delete env.HERMES_GATEWAY_LOCK_DIR;
    Object.assign(env, {
      CI: "1",
      HOME: shardHome,
      WANDER_MEMORY_E2E: "false",
      HERMES_CORE_DIR: resolvedCoreDir,
      E2E_RUNTIME_DIR: shardRuntime,
      // Keep Playwright browsers on the host cache instead of the temp HOME.
      PLAYWRIGHT_BROWSERS_PATH:
        process.env.PLAYWRIGHT_BROWSERS_PATH ||
        (process.platform === "darwin"
          ? join(process.env.HOME || "", "Library", "Caches", "ms-playwright")
          : join(process.env.HOME || "", ".cache", "ms-playwright")),
      E2E_DASHBOARD_PORT: String(19120 + i),
      E2E_VITE_PORT: String(19544 + i),
      E2E_FAKE_MODEL_PORT: String(18090 + i),
      PYTHONDONTWRITEBYTECODE: "1",
    });

    return new Promise((resolveJob, rejectJob) => {
      const start = Date.now();
      const child = spawn(
        "pnpm",
        ["--filter", "@hermes/e2e", "exec", "playwright", "test", `--shard=${i}/${shards}`],
        { cwd: ROOT, env, stdio: "inherit" },
      );
      child.on("error", rejectJob);
      child.on("exit", (code) => {
        const sec = ((Date.now() - start) / 1000).toFixed(1);
        if (code === 0) {
          console.log(`[verify] E2E shard ${i}/${shards} passed (${sec}s)`);
          resolveJob();
        } else {
          rejectJob(new Error(`E2E shard ${i}/${shards} failed with exit code ${code} (${sec}s)`));
        }
      });
    });
  });

  return Promise.all(shardJobs).finally(() => {
    try {
      rmSync(scratchBase, { recursive: true, force: true });
    } catch {
      // best-effort cleanup
    }
  });
}

function preflightRecordStatus(baseRef) {
  const dirty = execFileSync("git", ["status", "--porcelain"], {
    cwd: ROOT,
    encoding: "utf8",
  }).trim();
  if (dirty) {
    throw new Error(
      "Refusing --record-status on a dirty working tree. Commit and push first.",
    );
  }
  const sha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim();
  const repo = execFileSync(
    "gh",
    ["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"],
    { cwd: ROOT, encoding: "utf8" },
  ).trim();

  try {
    execFileSync("gh", ["api", `repos/${repo}/commits/${sha}`, "--silent"], {
      cwd: ROOT,
      stdio: "ignore",
    });
  } catch {
    throw new Error(
      `HEAD (${sha.slice(0, 8)}) is not on GitHub (${repo}) yet. Run 'git push' first, then re-run 'pnpm verify:merge' (or 'pnpm verify -- --e2e-only --record-status').`,
    );
  }

  try {
    execFileSync("git", ["merge-base", "--is-ancestor", baseRef, "HEAD"], {
      cwd: ROOT,
      stdio: "ignore",
    });
  } catch {
    console.warn(
      `[verify] WARNING: HEAD is behind ${baseRef}. main tree-dedup only matches if the merged tree equals HEAD^{tree}; rebase onto ${baseRef} before pushing for guaranteed dedup.`,
    );
  }

  return { sha, repo };
}

function recordLocalE2EStatus({ sha, repo }) {
  const dirty = execFileSync("git", ["status", "--porcelain"], {
    cwd: ROOT,
    encoding: "utf8",
  }).trim();
  if (dirty) {
    throw new Error("Working tree became dirty during verification; refusing to record status.");
  }
  const treeSha = execFileSync("git", ["rev-parse", "HEAD^{tree}"], {
    cwd: ROOT,
    encoding: "utf8",
  }).trim();

  execFileSync(
    "gh",
    [
      "api",
      "-X",
      "POST",
      `repos/${repo}/statuses/${sha}`,
      "-f",
      "state=success",
      "-f",
      "context=hermes/local-e2e",
      "-f",
      `description=tree:${treeSha}`,
    ],
    { cwd: ROOT, stdio: "inherit" },
  );
  console.log(`[verify] Recorded hermes/local-e2e (tree:${treeSha}) on ${sha.slice(0, 8)}.`);
}

async function main() {
  const totalStart = Date.now();
  const args = parseArgs(process.argv.slice(2));
  if (args.recordStatus && !args.e2e) {
    throw new Error("--record-status requires --e2e.");
  }

  const recordTarget = args.recordStatus ? preflightRecordStatus(args.baseRef) : null;
  const changed = detectChangedFiles(args.baseRef);
  const runRust = !args.skipRust && (args.rust || changed.some((f) => RUST_PATH_RE.test(f)));

  console.log(
    `[verify] Changed files vs ${args.baseRef}: ${changed.length} | web=${!args.skipWeb} | rust=${runRust} | e2e=${args.e2e} | record=${args.recordStatus}`,
  );

  if (!args.skipWeb) {
    runSync("pnpm", ["typecheck"]);
    runSync("pnpm", ["-r", "test:unit"]);
    // execFileSync does not expand shell globs (including on Windows).
    const scriptTests = ["scripts", "tests"].flatMap((dir) =>
      readdirSync(join(ROOT, dir))
        .filter((name) => name.endsWith(".test.mjs"))
        .sort()
        .map((name) => join(dir, name)),
    );
    runSync("node", ["--test", ...scriptTests]);
  }

  if (runRust) {
    runSync("cargo", ["fmt", "--all", "--", "--check"]);
    runSync("cargo", ["clippy", "--all-targets", "--", "-D", "warnings"]);
    if (hasCommand("cargo-nextest")) {
      runSync("cargo", ["nextest", "run", "--all-features"]);
    } else {
      runSync("cargo", ["test", "--all-features", "--no-fail-fast"]);
    }
  }

  if (args.e2e) {
    await runParallelE2E({ shards: args.shards, coreDir: args.coreDir });
    if (recordTarget) {
      recordLocalE2EStatus(recordTarget);
    }
  }

  const totalSec = ((Date.now() - totalStart) / 1000).toFixed(1);
  console.log(`\n[verify] ALL PASSED in ${totalSec}s.`);
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isMain) {
  main().catch((err) => {
    console.error(`\n[verify] FAILED: ${err.message}`);
    process.exit(1);
  });
}
