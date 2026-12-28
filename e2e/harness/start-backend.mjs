// Orchestrates the deterministic backend half of the E2E stack and stays alive
// (Playwright's webServer keeps this process running for the test session):
//
//   1. fresh runtime HERMES_HOME + config.yaml -> Core's "custom" provider
//      points at the local fake model (e2e/fake-model/server.py).
//   2. fake model server (uvicorn) on FAKE_MODEL_PORT.
//   3. Core dashboard (REST + /api/ws) on DASHBOARD_PORT.
//
// On SIGINT/SIGTERM (or when Playwright tears the webServer down) every child is
// killed. Run standalone for debugging: `node harness/start-backend.mjs`.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { rmSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import {
  CORE_DIR,
  VENV_PY,
  E2E_DIR,
  RUNTIME_DIR,
  HERMES_HOME,
  UPLOAD_DIR,
  WEB_DIST,
  FAKE_MODEL_PORT,
  FAKE_MODEL_HEALTH,
  DASHBOARD_PORT,
  DASHBOARD_ORIGIN,
  configYaml,
  coreEnv,
} from "./config.mjs";
import { waitForHttp, waitForLine } from "./wait.mjs";

const children = [];

function spawnChild(label, cmd, args, opts) {
  const child = spawn(cmd, args, { ...opts });
  child.stdout?.on("data", (d) => process.stdout.write(`[${label}] ${d}`));
  child.stderr?.on("data", (d) => process.stderr.write(`[${label}] ${d}`));
  child.on("exit", (code) => {
    if (!shuttingDown && !child.expectedExit) {
      console.error(`[harness] ${label} exited unexpectedly (code ${code})`);
      shutdown(1);
    }
  });
  children.push(child);
  return child;
}

let shuttingDown = false;
let controlServer;
function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  controlServer?.close();
  for (const c of children) {
    try {
      c.kill("SIGTERM");
    } catch {}
  }
  setTimeout(() => process.exit(code), 500);
}
process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

async function main() {
  if (!existsSync(VENV_PY)) {
    throw new Error(
      `Core python not found at ${VENV_PY}. Set HERMES_CORE_DIR / HERMES_CORE_PYTHON.`,
    );
  }

  // 1. Clean, reproducible runtime dir.
  rmSync(RUNTIME_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  mkdirSync(HERMES_HOME, { recursive: true });
  mkdirSync(UPLOAD_DIR, { recursive: true });
  writeFileSync(resolve(HERMES_HOME, "config.yaml"), configYaml());

  // A deterministic agent-owned skill proves the desktop classifies skills
  // from the connected Core instead of falling back to its bundled runtime.
  const agentSkillDir = resolve(HERMES_HOME, "skills", "user", "e2e-agent-skill");
  mkdirSync(agentSkillDir, { recursive: true });
  writeFileSync(
    resolve(agentSkillDir, "SKILL.md"),
    [
      "---",
      "name: e2e-agent-skill",
      "description: E2E marker owned by the connected Core.",
      "category: testing",
      "---",
      "",
      "# Connected Core Skill",
      "",
      "E2E connected-Core markdown marker.",
      "",
    ].join("\n"),
  );

  // A skill that needs a secret the profile does not have: skill_view asks the
  // Desktop for it (secret.request on cn.27, a `secret` server request on 0.23+).
  const secretSkillDir = resolve(HERMES_HOME, "skills", "user", "e2e-secret-skill");
  mkdirSync(secretSkillDir, { recursive: true });
  writeFileSync(
    resolve(secretSkillDir, "SKILL.md"),
    [
      "---",
      "name: e2e-secret-skill",
      "description: E2E skill that requires a secret.",
      "category: testing",
      "required_environment_variables:",
      "  - name: E2E_SMOKE_TOKEN",
      "    prompt: E2E 冒烟用的令牌",
      "---",
      "",
      "# Secret Skill",
      "",
      "E2E secret skill body.",
      "",
    ].join("\n"),
  );

  // Stub SPA dist: index.html (token injected at `</head>`) + an assets dir the
  // dashboard StaticFiles mount requires to exist.
  mkdirSync(resolve(WEB_DIST, "assets"), { recursive: true });
  writeFileSync(
    resolve(WEB_DIST, "index.html"),
    "<!doctype html><html><head><meta charset=\"utf-8\"><title>e2e</title></head><body>e2e backend stub</body></html>\n",
  );

  const env = coreEnv();

  // 2. Fake model server.
  const fake = spawnChild(
    "fake-model",
    VENV_PY,
    [
      "-m",
      "uvicorn",
      "server:app",
      "--host",
      "127.0.0.1",
      "--port",
      String(FAKE_MODEL_PORT),
      "--log-level",
      "warning",
    ],
    { cwd: resolve(E2E_DIR, "fake-model"), env },
  );
  await waitForHttp(FAKE_MODEL_HEALTH, { timeoutMs: 30_000 });
  console.log(`[harness] fake model ready on :${FAKE_MODEL_PORT}`);

  // 3. Core dashboard. The restart test keeps HERMES_HOME and the model alive
  // while replacing the actual Core process, including its session registry.
  function startDashboard() {
    return spawnChild(
      "dashboard",
      VENV_PY,
      [
        "-m",
        "hermes_cli.main",
        "dashboard",
        "--host",
        "127.0.0.1",
        "--port",
        String(DASHBOARD_PORT),
        "--no-open",
        "--skip-build",
      ],
      { cwd: CORE_DIR, env },
    );
  }
  async function waitForDashboard(dash) {
    await waitForLine(dash, `HERMES_DASHBOARD_READY port=${DASHBOARD_PORT}`, {
      timeoutMs: 120_000,
    });
  }
  let dash = startDashboard();
  await waitForDashboard(dash);

  // Test-only loopback control, published inside this harness's runtime dir.
  controlServer = createServer(async (req, res) => {
    if (req.method !== "POST" || req.url !== "/restart") {
      res.writeHead(404).end();
      return;
    }
    try {
      const previousPid = dash.pid;
      dash.expectedExit = true;
      const exited = once(dash, "exit");
      dash.kill("SIGTERM");
      await exited;
      dash = startDashboard();
      await waitForDashboard(dash);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ previousPid, pid: dash.pid }));
    } catch (error) {
      res.writeHead(500).end(error.message);
    }
  });
  controlServer.listen(0, "127.0.0.1");
  await once(controlServer, "listening");
  writeFileSync(resolve(RUNTIME_DIR, "control.json"), JSON.stringify({
    url: `http://127.0.0.1:${controlServer.address().port}`,
  }));
  // Confirm the REST surface answers before we hand off to the browser tests.
  await waitForHttp(`${DASHBOARD_ORIGIN}/`, { timeoutMs: 30_000 }).catch(() => {});
  console.log(`[harness] dashboard ready on ${DASHBOARD_ORIGIN}`);
  console.log("[harness] BACKEND_READY");
}

main().catch((err) => {
  console.error("[harness] failed to start:", err.message);
  shutdown(1);
});
