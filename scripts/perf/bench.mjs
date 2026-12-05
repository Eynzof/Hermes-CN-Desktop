#!/usr/bin/env node
// Desktop smoothness benchmark (`pnpm perf:bench`).
//
// Stack (same seam as e2e/, but against the PRODUCTION build):
//   headless Chromium (Playwright)
//     -> scripts/perf/lib/serve.mjs   web/dist + /api, /api/ws proxy
//     -> Core dashboard               real REST + gateway, seeded state.db
//     -> e2e/fake-model               deterministic streaming model
//
// Every scenario runs in a fresh browser context and is repeated --runs
// times; the report uses the median of each metric. See scripts/perf/README.md
// for the metric definitions and the budget rules.
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { cpus, hostname, loadavg } from "node:os";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { startServer } from "./lib/serve.mjs";
import { renderMarkdown, checkBudgets, tightenBudgets, median } from "./lib/report.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const WEB = join(REPO, "web");
const E2E = join(REPO, "e2e");

// ---------------------------------------------------------------- arguments
const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : fallback;
};
if (flag("help")) {
  console.log(`Usage: pnpm perf:bench [options]
  --runs <n>            repetitions per scenario (default 3; cold start uses max(n, 5))
  --scenarios <a,b>     subset of: ${Object.keys(scenarioTable()).join(", ")}
  --skip-build          reuse web/dist as is
  --label <name>        label stored in the result (default: git short sha)
  --out <dir>           result directory (default scripts/perf/results)
  --check               compare medians with scripts/perf/budgets.json, exit 1 on regression
  --update-budgets      lower budgets that the current run beats (never raises one)
  --cpu-throttle <n>    CDP CPU slowdown factor (default 4; 1 = off)
  --headed              show the browser (debugging only)`);
  process.exit(0);
}
const RUNS = Number(opt("runs", process.env.PERF_RUNS ?? 3));
// Developer Macs (and the M-series CI host) are several times faster than the
// mid-range Windows laptops most users run; 4x CDP throttling makes main-thread
// regressions visible. Recorded in the result; --cpu-throttle 1 disables it.
const CPU_THROTTLE = Number(opt("cpu-throttle", process.env.PERF_CPU_THROTTLE ?? 4));
const OUT_DIR = resolve(opt("out", join(HERE, "results")));
const ONLY = opt("scenarios", null)?.split(",").map((s) => s.trim()).filter(Boolean) ?? null;

// Ports are deliberately NOT the e2e/desktop defaults: a developer machine
// usually has the real Hermes on 9120 and maybe an e2e run on 9545/8099.
process.env.E2E_FAKE_MODEL_PORT ??= process.env.PERF_FAKE_MODEL_PORT ?? "18199";
process.env.E2E_DASHBOARD_PORT ??= process.env.PERF_DASHBOARD_PORT ?? "19220";
const WEB_PORT = Number(process.env.PERF_WEB_PORT ?? 19545);
const harness = await import("../../e2e/harness/config.mjs");

const requireFromE2E = createRequire(join(E2E, "package.json"));
const { chromium } = requireFromE2E("@playwright/test");

const VIEWPORT = { width: 1440, height: 900 };
const COMPOSER = '[aria-label="输入消息"]';
const SEND = 'button[aria-label="发送消息"]';
const PROBE = readFileSync(join(HERE, "lib", "probe.js"), "utf8");

const log = (...a) => console.log("[perf]", ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------ helpers
function git(args) {
  const r = spawnSync("git", args, { cwd: REPO, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : "unknown";
}

function buildWeb() {
  log("vite build …");
  const vite = join(WEB, "node_modules", "vite", "bin", "vite.js");
  const r = spawnSync(process.execPath, [vite, "build", "--logLevel", "warn"], { cwd: WEB, stdio: "inherit" });
  if (r.status !== 0) throw new Error("vite build failed");
}

function distStats() {
  const manifestless = join(WEB, "dist", "index.html");
  const html = readFileSync(manifestless, "utf8");
  const entry = [...html.matchAll(/(?:src|href)="\.\/(assets\/[^"]+\.(?:js|css))"/g)].map((m) => m[1]);
  let entryBytes = 0;
  for (const f of entry) {
    try {
      entryBytes += readFileSync(join(WEB, "dist", f)).length;
    } catch {}
  }
  return { entryFiles: entry, entryKB: Math.round(entryBytes / 1024) };
}

async function startBackend() {
  log(`starting Core + fake model (dashboard :${process.env.E2E_DASHBOARD_PORT}, model :${process.env.E2E_FAKE_MODEL_PORT}) …`);
  const child = spawn(process.execPath, [join(E2E, "harness", "start-backend.mjs")], {
    cwd: E2E,
    env: process.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let buf = "";
  const ready = new Promise((resolveReady, reject) => {
    const onData = (d) => {
      buf += d.toString();
      if (buf.includes("BACKEND_READY")) resolveReady();
      if (/failed to start|exited unexpectedly/.test(buf)) reject(new Error(`backend failed:\n${buf.slice(-4000)}`));
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("exit", (code) => reject(new Error(`backend exited (${code}):\n${buf.slice(-4000)}`)));
    setTimeout(() => reject(new Error(`backend not ready in 180s:\n${buf.slice(-4000)}`)), 180_000);
  });
  await ready;
  // After startup, surface anything that would invalidate the run (a crashed
  // Core or fake model makes every later scenario fail on ECONNREFUSED).
  const tail = [];
  const watchLine = (d) => {
    for (const line of d.toString().split("\n")) {
      if (/\[harness\]|Traceback|exited unexpectedly|Error:/.test(line)) log(`backend: ${line.slice(0, 400)}`);
      tail.push(line);
      if (tail.length > 40) tail.shift();
    }
  };
  child.stdout.on("data", watchLine);
  child.stderr.on("data", watchLine);
  child.on("exit", (code) => {
    if (!child.expectedExit) log(`backend exited during the run (code ${code}); last output:\n${tail.join("\n")}`);
  });
  return child;
}

function seed() {
  log("seeding sessions …");
  const r = spawnSync(harness.VENV_PY, [join(HERE, "seed.py")], {
    cwd: harness.CORE_DIR,
    env: { ...process.env, HERMES_HOME: harness.HERMES_HOME, PYTHONPATH: harness.CORE_DIR },
    encoding: "utf8",
  });
  if (r.status !== 0) throw new Error(`seed failed:\n${r.stderr}`);
  const manifest = JSON.parse(r.stdout.trim().split("\n").pop());
  log(`seeded long session (${manifest.long.messages} msgs, ${manifest.long.toolCalls} tool calls) + ${manifest.switch.length} switch sessions`);
  return manifest;
}

// The sidebar's "recent" list is capped (8 today) but pinned sessions are
// not, so every seeded session is pre-pinned through the web-mode ui-store
// backup. If a future sidebar no longer shows them, clickSession falls back to
// URL navigation and the run is flagged.
let PIN_IDS = [];
const pinScript = (ids) => `(() => {
  try {
    const key = "hermes_ui_backup";
    if (localStorage.getItem(key)) return;
    localStorage.setItem(key, JSON.stringify({ "hermes-cn-ui.pinnedSessionIds": ${JSON.stringify(ids)} }));
  } catch {}
})();`;

async function newPage(browser) {
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
  await context.addInitScript({ content: pinScript(PIN_IDS) });
  await context.addInitScript({ content: PROBE });
  const page = await context.newPage();
  page.on("pageerror", (e) => log("pageerror:", e.message.slice(0, 200)));
  if (CPU_THROTTLE > 1) {
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU_THROTTLE });
  }
  return { context, page };
}

async function openHome(page, base) {
  await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
  await page.locator(COMPOSER).waitFor({ state: "visible", timeout: 60_000 });
}

// Sidebar row of a seeded session: by id (data-session-id, since #707), else
// by its title (older sidebars; the title may carry a "\n项目：…" suffix).
async function waitSessionRow(page, sess, timeout = 30_000) {
  const row = page
    .locator(`#app-sidebar [data-session-id="${sess.id}"], #app-sidebar [role="button"][title="${sess.title}"]`)
    .first();
  await row.waitFor({ state: "visible", timeout });
  return row;
}

const NAV_FALLBACKS = new Set();

const waitSidebarLoaded = (page) =>
  page.locator('#app-sidebar [role="button"][title]').first().waitFor({ state: "visible", timeout: 30_000 });

// Wait for marker visible (and, optionally, no loading indicator) and return
// the page-clock time it became ready.
async function waitReady(page, key, { noLoading = true, timeout = 30_000 } = {}) {
  try {
    return await waitReadyInner(page, key, { noLoading, timeout });
  } catch (err) {
    const shot = join(OUT_DIR, `timeout-${key.replace(/[^\w-]+/g, "_").slice(0, 40)}.png`);
    mkdirSync(OUT_DIR, { recursive: true });
    await page.screenshot({ path: shot }).catch(() => {});
    const state = await page
      .evaluate((k) => ({ url: location.pathname, hit: window.__perf.hits[k] ?? null, loadingNow: window.__perf.loadingNow }), key)
      .catch(() => ({}));
    throw new Error(`"${key}" not ready in ${timeout}ms (${JSON.stringify(state)}; screenshot ${shot})`);
  }
}

async function waitReadyInner(page, key, { noLoading, timeout }) {
  const handle = await page.waitForFunction(
    ([k, nl]) => {
      const P = window.__perf;
      if (P.hits[k] == null) return false;
      if (nl && P.loadingNow) return false;
      return Math.max(P.hits[k], nl ? (P.loadingClearedAt ?? 0) : 0);
    },
    [key, noLoading],
    { polling: "raf", timeout },
  );
  return handle.jsonValue();
}

const lastInput = (page, type = "pointerdown") =>
  page.evaluate((t) => {
    const list = window.__perf.inputs.filter((e) => e.type === t);
    return list.length ? list[list.length - 1].t : null;
  }, type);

async function settle(page, ms = 500) {
  await page.waitForTimeout(ms);
}

// In-app navigation to `path`. Builds that expose window.__hermesNavigate
// (automation only) take the same history.push path a sidebar click takes;
// older builds get pushState + popstate, which re-renders the router the same
// way minus any push-time behaviour.
async function spaNavigate(page, path) {
  return page.evaluate((p) => {
    const t0 = performance.now();
    if (typeof window.__hermesNavigate === "function") {
      window.__hermesNavigate(p);
      return t0;
    }
    const idx = (window.history.state?.idx ?? 0) + 1;
    window.history.pushState({ usr: null, key: Math.random().toString(36).slice(2, 10), idx }, "", p);
    window.dispatchEvent(new PopStateEvent("popstate", { state: window.history.state }));
    return t0;
  }, path);
}

async function clickSession(page, sess) {
  let row;
  try {
    row = await waitSessionRow(page, sess, 5_000);
  } catch {
    NAV_FALLBACKS.add(sess.title);
    return spaNavigate(page, `/tasks/${encodeURIComponent(sess.id)}`);
  }
  await row.scrollIntoViewIfNeeded();
  await row.hover();
  await page.waitForTimeout(100); // a human hovers before pressing
  await row.click();
  return lastInput(page);
}

async function sendPrompt(page, text) {
  await page.locator(COMPOSER).fill(text);
  await page.locator(SEND).click();
  return lastInput(page);
}

const summary = (page, t0, t1) => page.evaluate(([a, b]) => window.__perf.summary(a, b ?? undefined), [t0, t1 ?? null]);
const watch = (page, text) => page.evaluate((t) => window.__perf.watchText(t), text);
const reset = (page) => page.evaluate(() => window.__perf.reset());

// A warm-up turn so streaming scenarios measure the stream, not session
// creation (the new-session path is session-2's P0 and measured elsewhere).
async function newSmallSession(page, base) {
  await openHome(page, base);
  await watch(page, "PONG");
  await sendPrompt(page, "perf-warm");
  await page.waitForURL(/\/tasks\/.+/, { timeout: 30_000 });
  await waitReady(page, "PONG", { noLoading: false });
  await settle(page, 800);
}

// ---------------------------------------------------------------- scenarios
function scenarioTable() {
  return {
    cold_start: coldStart,
    open_long_session: openLongSession,
    stream_2000: (ctx) => stream(ctx, { long: false }),
    stream_2000_long: (ctx) => stream(ctx, { long: true }),
    typing_while_streaming: (ctx) => typingWhileStreaming(ctx, { long: false }),
    typing_while_streaming_long: (ctx) => typingWhileStreaming(ctx, { long: true }),
    switch_10_sessions: switchSessions,
    settings_pages: settingsPages,
    press_once_400ms: pressOnce400,
  };
}

async function coldStart({ browser, base }) {
  const { context, page } = await newPage(browser);
  try {
    await page.goto(`${base}/`, { waitUntil: "commit" });
    const handle = await page.waitForFunction(
      (sel) => {
        const el = document.querySelector(sel);
        const P = window.__perf;
        if (!el || !el.checkVisibility() || el.disabled || P.loadingNow) return false;
        return performance.now();
      },
      COMPOSER,
      { polling: "raf", timeout: 60_000 },
    );
    const interactiveMs = await handle.jsonValue();
    const sidebarHandle = await page.waitForFunction(
      () => document.querySelector('#app-sidebar [role="button"][title]') ? performance.now() : false,
      null,
      { polling: "raf", timeout: 30_000 },
    );
    const sidebarMs = await sidebarHandle.jsonValue();
    await settle(page, 1000);
    const nav = await page.evaluate((tInteractive) => {
      const n = performance.getEntriesByType("navigation")[0];
      const fcp = performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? 0;
      const res = performance.getEntriesByType("resource");
      const before = res.filter((r) => r.startTime <= tInteractive);
      const js = before.filter((r) => /\.m?js(\?|$)/.test(r.name));
      const css = before.filter((r) => /\.css(\?|$)/.test(r.name));
      const kb = (list) => Math.round(list.reduce((a, r) => a + (r.decodedBodySize || r.encodedBodySize || 0), 0) / 1024);
      const api = before.filter((r) => r.name.includes("/api/"));
      return {
        domContentLoadedMs: Math.round(n.domContentLoadedEventEnd),
        fcpMs: Math.round(fcp),
        scriptCount: js.length,
        scriptKB: kb(js),
        cssKB: kb(css),
        apiRequestsBeforeInteractive: api.length,
      };
    }, interactiveMs);
    const s = await summary(page, 0, interactiveMs);
    return {
      interactiveMs: Math.round(interactiveMs),
      sidebarListedMs: Math.round(sidebarMs),
      ...nav,
      longTaskTotalMs: s.longTaskTotalMs,
      blockingTimeMs: s.blockingTimeMs,
      longTaskMaxMs: s.longTaskMaxMs,
      loafBlockingMs: s.loafBlockingMs,
      loadingFlashes: s.loadingFlashes,
    };
  } finally {
    await context.close();
  }
}

async function openLongSession({ browser, base, manifest }) {
  const { context, page } = await newPage(browser);
  try {
    await openHome(page, base);
    await waitSidebarLoaded(page);
    await settle(page, 1000);
    await reset(page);
    await watch(page, manifest.long.marker);
    const tClick = await clickSession(page, manifest.long);
    const tReady = await waitReady(page, manifest.long.marker, { timeout: 60_000 });
    await settle(page, 1000);
    const s = await summary(page, tClick);
    const domNodes = await page.evaluate(() => document.getElementsByTagName("*").length);

    // Scroll up through the history: 24 wheel ticks over ~1.2s.
    const log = page.getByRole("log").first();
    const box = await log.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + Math.min(box.height / 2, 400));
    await settle(page, 300);
    const tScroll = await page.evaluate(() => performance.now());
    for (let i = 0; i < 24; i += 1) {
      await page.mouse.wheel(0, -600);
      await page.waitForTimeout(50);
    }
    await settle(page, 300);
    const sc = await summary(page, tScroll);
    return {
      openMs: Math.round(tReady - tClick),
      longTaskTotalMs: s.longTaskTotalMs,
      longTaskMaxMs: s.longTaskMaxMs,
      blockingTimeMs: s.blockingTimeMs,
      loafBlockingMs: s.loafBlockingMs,
      loafTotalMs: s.loafTotalMs,
      droppedFrames: s.droppedFrames,
      maxFrameGapMs: s.maxFrameGapMs,
      loadingFlashes: s.loadingFlashes,
      domNodes,
      scrollDroppedFrames: sc.droppedFrames,
      scrollMaxFrameGapMs: sc.maxFrameGapMs,
      scrollLongTaskTotalMs: sc.longTaskTotalMs,
      scrollLoafBlockingMs: sc.loafBlockingMs,
    };
  } finally {
    await context.close();
  }
}

async function stream({ browser, base, manifest }, { long }) {
  const { context, page } = await newPage(browser);
  try {
    if (long) await openLong(page, base, manifest);
    else await newSmallSession(page, base);
    await reset(page);
    // Unique markers: the long session keeps every earlier run's reply.
    const tag = streamTag();
    await watch(page, `PERF-STREAM-BEGIN-${tag}`);
    await watch(page, `PERF-STREAM-END-${tag}`);
    const tSend = await sendPrompt(page, `perf-stream:2000:8:${tag}`);
    const tFirst = await waitReady(page, `PERF-STREAM-BEGIN-${tag}`, { noLoading: false, timeout: 30_000 });
    const tEnd = await waitReady(page, `PERF-STREAM-END-${tag}`, { noLoading: false, timeout: 60_000 });
    await settle(page, 1000);
    const all = await summary(page, tSend);
    const during = await summary(page, tFirst, tEnd);
    return {
      firstTokenMs: Math.round(tFirst - tSend),
      streamMs: Math.round(tEnd - tFirst),
      // The server side takes a fixed ~4s; anything above that is render lag.
      sendToEndMs: Math.round(tEnd - tSend),
      longTaskTotalMs: all.longTaskTotalMs,
      longTaskMaxMs: all.longTaskMaxMs,
      longTaskCount: all.longTaskCount,
      blockingTimeMs: all.blockingTimeMs,
      loafBlockingMs: all.loafBlockingMs,
      loafTotalMs: all.loafTotalMs,
      droppedFrames: during.droppedFrames,
      droppedFramePct: during.frames ? Math.round((during.droppedFrames / (during.frames + during.droppedFrames)) * 1000) / 10 : 0,
      maxFrameGapMs: during.maxFrameGapMs,
    };
  } finally {
    await context.close();
  }
}

let streamSeq = 0;
const streamTag = () => `r${process.pid}x${++streamSeq}`;

async function typeAndMeasure(page, text) {
  await page.locator(COMPOSER).click();
  await settle(page, 200);
  const t0 = await page.evaluate(() => performance.now());
  await page.keyboard.type(text, { delay: 40 });
  await settle(page, 300);
  const s = await summary(page, t0);
  await page.locator(COMPOSER).fill("");
  return s;
}

async function openLong(page, base, manifest) {
  await openHome(page, base);
  await watch(page, manifest.long.marker);
  await clickSession(page, manifest.long);
  await waitReady(page, manifest.long.marker, { timeout: 60_000 });
  await settle(page, 1500);
}

async function typingWhileStreaming({ browser, base, manifest }, { long }) {
  const { context, page } = await newPage(browser);
  // ASCII only: Playwright types non-ASCII via insertText, which fires no keydown.
  const TEXT = "typing latency probe while the reply is streaming 0123456789";
  try {
    if (long) await openLong(page, base, manifest);
    else await newSmallSession(page, base);
    await reset(page);
    const idle = await typeAndMeasure(page, TEXT);
    await reset(page);
    const tag = streamTag();
    await watch(page, `PERF-STREAM-BEGIN-${tag}`);
    await sendPrompt(page, `perf-stream:8000:8:${tag}`);
    await waitReady(page, `PERF-STREAM-BEGIN-${tag}`, { noLoading: false, timeout: 30_000 });
    await settle(page, 300);
    const busy = await typeAndMeasure(page, TEXT);
    return {
      keys: busy.keyCount,
      keyToPaintP50Ms: busy.keyToPaintP50Ms,
      keyToPaintP95Ms: busy.keyToPaintP95Ms,
      keyToPaintMaxMs: busy.keyToPaintMaxMs,
      slowEvents: busy.slowEvents,
      eventMaxMs: busy.eventMaxMs,
      longTaskTotalMs: busy.longTaskTotalMs,
      idleKeyToPaintP95Ms: idle.keyToPaintP95Ms,
      idleKeyToPaintMaxMs: idle.keyToPaintMaxMs,
    };
  } finally {
    await context.close();
  }
}

async function switchPass(page, sessions) {
  const rows = [];
  for (const sess of sessions) {
    await reset(page);
    await watch(page, sess.marker);
    const tClick = await clickSession(page, sess);
    const tReady = await waitReady(page, sess.marker, { timeout: 30_000 });
    const s = await summary(page, tClick, tReady);
    rows.push({ openMs: tReady - tClick, flashes: s.loadingFlashes, longTaskTotalMs: s.longTaskTotalMs, loafBlockingMs: s.loafBlockingMs, droppedFrames: s.droppedFrames });
    await settle(page, 300);
  }
  const open = rows.map((r) => r.openMs);
  return {
    medianMs: Math.round(median(open)),
    maxMs: Math.round(Math.max(...open)),
    totalMs: Math.round(open.reduce((a, b) => a + b, 0)),
    loadingFlashes: rows.reduce((a, r) => a + r.flashes, 0),
    longTaskTotalMs: Math.round(rows.reduce((a, r) => a + r.longTaskTotalMs, 0)),
    loafBlockingMs: Math.round(rows.reduce((a, r) => a + r.loafBlockingMs, 0)),
    droppedFrames: rows.reduce((a, r) => a + r.droppedFrames, 0),
  };
}

async function switchSessions({ browser, base, manifest }) {
  const { context, page } = await newPage(browser);
  try {
    await openHome(page, base);
    await waitSidebarLoaded(page);
    await settle(page, 1000);
    const first = await switchPass(page, manifest.switch);
    const revisit = await switchPass(page, manifest.switch);
    return {
      firstMedianMs: first.medianMs,
      firstMaxMs: first.maxMs,
      firstFlashes: first.loadingFlashes,
      firstLongTaskTotalMs: first.longTaskTotalMs,
      firstLoafBlockingMs: first.loafBlockingMs,
      firstDroppedFrames: first.droppedFrames,
      revisitMedianMs: revisit.medianMs,
      revisitMaxMs: revisit.maxMs,
      revisitFlashes: revisit.loadingFlashes,
      revisitLongTaskTotalMs: revisit.longTaskTotalMs,
      revisitLoafBlockingMs: revisit.loafBlockingMs,
      revisitDroppedFrames: revisit.droppedFrames,
    };
  } finally {
    await context.close();
  }
}

const SETTINGS_PAGES = [
  { key: "common", path: "/common", marker: "调整对话显示和输入偏好" },
  { key: "models", path: "/models", marker: "fake-model" },
  // The header reads "加载中…" until the list arrives, then "N 个内置 · … 个已启用".
  { key: "skills", path: "/skills", marker: "个已启用" },
];

async function settingsPass(page) {
  const out = {};
  for (const p of SETTINGS_PAGES) {
    await reset(page);
    await watch(page, p.marker);
    const t0 = await spaNavigate(page, p.path);
    const tReady = await waitReady(page, p.marker, { timeout: 30_000 });
    const s = await summary(page, t0, tReady);
    out[p.key] = { ms: Math.round(tReady - t0), flashes: s.loadingFlashes, longTaskTotalMs: s.longTaskTotalMs };
    await settle(page, 400);
  }
  return out;
}

async function settingsPages({ browser, base }) {
  const { context, page } = await newPage(browser);
  try {
    await openHome(page, base);
    await settle(page, 1000);
    const first = await settingsPass(page);
    await spaNavigate(page, "/");
    await settle(page, 600);
    const revisit = await settingsPass(page);
    const out = {};
    for (const p of SETTINGS_PAGES) {
      out[`${p.key}FirstMs`] = first[p.key].ms;
      out[`${p.key}RevisitMs`] = revisit[p.key].ms;
    }
    out.firstFlashes = SETTINGS_PAGES.reduce((a, p) => a + first[p.key].flashes, 0);
    out.revisitFlashes = SETTINGS_PAGES.reduce((a, p) => a + revisit[p.key].flashes, 0);
    return out;
  } finally {
    await context.close();
  }
}

// Every press must change the visible UI exactly once. With a 400ms backend,
// count presses that showed a loading indicator before the content.
async function pressOnce400({ browser, base, manifest, server }) {
  const { context, page } = await newPage(browser);
  try {
    await openHome(page, base);
    await waitSidebarLoaded(page);
    await settle(page, 1000);
    server.setLatency(400);
    let presses = 0;
    let withFlash = 0;
    let flashes = 0;
    const times = [];
    const record = async (t0, key) => {
      const tReady = await waitReady(page, key, { timeout: 30_000 });
      const s = await summary(page, t0, tReady);
      presses += 1;
      flashes += s.loadingFlashes;
      if (s.loadingFlashes > 0) {
        withFlash += 1;
        log(`  press_once_400ms: loading shown for ${key} (${Math.round(tReady - t0)}ms)`);
      }
      times.push(tReady - t0);
      await settle(page, 300);
    };
    for (const sess of manifest.switch.slice(0, 3)) {
      await reset(page);
      await watch(page, sess.marker);
      await record(await clickSession(page, sess), sess.marker);
    }
    for (const sess of manifest.switch.slice(0, 3)) {
      await reset(page);
      await watch(page, sess.marker);
      await record(await clickSession(page, sess), sess.marker);
    }
    for (const p of SETTINGS_PAGES) {
      await reset(page);
      await watch(page, p.marker);
      await record(await spaNavigate(page, p.path), p.marker);
    }
    return { presses, pressesWithFlash: withFlash, loadingFlashes: flashes, medianMs: Math.round(median(times)) };
  } finally {
    server.setLatency(0);
    await context.close();
  }
}

// --------------------------------------------------------------------- main
async function main() {
  const table = scenarioTable();
  const selected = ONLY ?? Object.keys(table);
  for (const name of selected) if (!table[name]) throw new Error(`unknown scenario ${name}`);

  if (!flag("skip-build") || !existsSync(join(WEB, "dist", "index.html"))) buildWeb();
  const bundle = distStats();

  const backend = await startBackend();
  let server;
  let browser;
  const cleanup = async () => {
    await browser?.close().catch(() => {});
    await server?.close().catch(() => {});
    backend.expectedExit = true;
    backend.kill("SIGTERM");
  };
  process.on("SIGINT", () => cleanup().then(() => process.exit(130)));
  try {
    const manifest = seed();
    PIN_IDS = [manifest.long.id, ...manifest.switch.map((x) => x.id)];
    server = await startServer({
      port: WEB_PORT,
      distDir: join(WEB, "dist"),
      backendOrigin: harness.DASHBOARD_ORIGIN,
      token: harness.DASHBOARD_TOKEN,
    });
    browser = await chromium.launch({ headless: !flag("headed") });
    const ctx = { browser, base: server.url, manifest, server };

    // Warm the backend's cold endpoints once so run 1 isn't an outlier.
    {
      const { context, page } = await newPage(browser);
      await openHome(page, server.url);
      await waitSidebarLoaded(page);
      await context.close();
    }

    const scenarios = {};
    for (const name of selected) {
      const n = name === "cold_start" ? Math.max(RUNS, 5) : RUNS;
      const runs = [];
      for (let i = 0; i < n; i += 1) {
        const t = Date.now();
        try {
          runs.push(await table[name](ctx));
        } catch (err) {
          log(`${name} run ${i + 1} failed: ${err.message.split("\n")[0]}`);
          runs.push({ error: err.message.split("\n")[0] });
        }
        log(`${name} run ${i + 1}/${n} (${((Date.now() - t) / 1000).toFixed(1)}s)`);
      }
      const ok = runs.filter((r) => !r.error);
      const med = {};
      if (ok.length) for (const k of Object.keys(ok[0])) med[k] = median(ok.map((r) => r[k]));
      scenarios[name] = { median: med, runs };
    }

    const result = {
      meta: {
        label: opt("label", git(["rev-parse", "--short=8", "HEAD"])),
        commit: git(["rev-parse", "HEAD"]),
        branch: git(["rev-parse", "--abbrev-ref", "HEAD"]),
        date: new Date().toISOString(),
        host: hostname(),
        cpu: cpus()[0]?.model ?? "unknown",
        cpuCount: cpus().length,
        loadavg: loadavg().map((v) => Math.round(v * 100) / 100),
        chromium: browser.version(),
        runs: RUNS,
        cpuThrottle: CPU_THROTTLE,
        viewport: VIEWPORT,
        navFallbacks: [...NAV_FALLBACKS],
        bundle,
      },
      scenarios,
    };

    mkdirSync(OUT_DIR, { recursive: true });
    const stamp = result.meta.date.replace(/[:.]/g, "-").slice(0, 19);
    const base = join(OUT_DIR, `${stamp}-${result.meta.label}`);
    writeFileSync(`${base}.json`, `${JSON.stringify(result, null, 2)}\n`);
    const md = renderMarkdown(result);
    writeFileSync(`${base}.md`, md);
    writeFileSync(join(OUT_DIR, "latest.json"), `${JSON.stringify(result, null, 2)}\n`);
    writeFileSync(join(OUT_DIR, "latest.md"), md);
    console.log(`\n${md}`);
    log(`wrote ${base}.json / .md`);

    const budgetsPath = join(HERE, "budgets.json");
    if (flag("update-budgets")) {
      const changed = tightenBudgets(budgetsPath, result);
      log(changed.length ? `budgets lowered: ${changed.join(", ")}` : "budgets unchanged");
    }
    if (flag("check")) {
      const failures = checkBudgets(budgetsPath, result);
      if (failures.length) {
        console.error("\n[perf] budget regressions:");
        for (const f of failures) console.error(`  ✗ ${f}`);
        process.exitCode = 1;
      } else {
        log("all budgets met");
      }
    }
  } finally {
    await cleanup();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
