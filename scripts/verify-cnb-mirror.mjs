#!/usr/bin/env node

/**
 * Read-only verification probe for Hermes release mirrors
 * (`hot-update-download.hermesagent.org.cn`, `hot-update-download-staging.hermesagent.org.cn`,
 * and `dl-desktop.hermesagent.org.cn`).
 *
 * Verifies:
 *   1. Optional `/health` reports `ok: true` and expected `cnbMirrorEnabled`.
 *   2. Binary asset first hop with real updater headers (`User-Agent: tauri-plugin-updater`,
 *      `Accept: application/octet-stream`):
 *        - when expecting CNB: 302 -> `https://cnb.cool/.../<tag>/<asset>`,
 *          `x-mirror-upstream: cnb`, followed by `HEAD` 200 on `cnb.cool` and
 *          `GET Range: bytes=0-1023` -> 206 (1024 bytes) after following to `asset.cnb.cool`.
 *        - when not expecting CNB: 200 with `x-mirror-upstream` of `github` or `r2`.
 *   3. `?upstream=github` bypass returns 200 with `x-mirror-upstream: github`.
 *   4. Optional metadata asset (`.json`/`.sig`/`.txt`) returns 200 without redirecting to CNB.
 */

import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";

const UPDATER_HEADERS = {
  "User-Agent": "tauri-plugin-updater",
  Accept: "application/octet-stream",
};

export function parseArgs(argv) {
  const opts = {
    mirrorOrigin: "",
    tag: "",
    binaryAsset: "",
    metaAsset: "",
    expectCnb: true,
    skipHealth: false,
    timeoutMs: 30000,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--mirror-origin") opts.mirrorOrigin = (argv[++i] || "").replace(/\/+$/, "");
    else if (arg === "--tag") opts.tag = argv[++i] || "";
    else if (arg === "--binary-asset") opts.binaryAsset = argv[++i] || "";
    else if (arg === "--meta-asset") opts.metaAsset = argv[++i] || "";
    else if (arg === "--expect-cnb") opts.expectCnb = (argv[++i] || "").toLowerCase() !== "false";
    else if (arg === "--skip-health") opts.skipHealth = true;
    else if (arg === "--timeout-ms") opts.timeoutMs = Number(argv[++i]);
    else throw new Error(`Unknown option: ${arg}`);
  }
  return opts;
}

export function validateOptions(opts) {
  assert(opts.mirrorOrigin, "--mirror-origin is required");
  const parsed = new URL(opts.mirrorOrigin);
  assert.equal(parsed.protocol, "https:", "--mirror-origin must use HTTPS");
  assert(opts.tag, "--tag is required");
  assert(opts.binaryAsset, "--binary-asset is required");
  assert(
    Number.isFinite(opts.timeoutMs) && opts.timeoutMs >= 1000 && opts.timeoutMs <= 300000,
    "--timeout-ms must be between 1000 and 300000",
  );
}

export async function verifyCnbMirror(opts, { fetchImpl = fetch } = {}) {
  validateOptions(opts);
  const signal = () => AbortSignal.timeout(opts.timeoutMs);
  const summary = {
    mirrorOrigin: opts.mirrorOrigin,
    tag: opts.tag,
    binaryAsset: opts.binaryAsset,
    expectCnb: opts.expectCnb,
    health: null,
    binaryFirstHop: null,
    cnbHead: null,
    rangeCheck: null,
    githubBypass: null,
    metaCheck: null,
  };

  if (!opts.skipHealth) {
    const healthResp = await fetchImpl(`${opts.mirrorOrigin}/health`, {
      method: "GET",
      headers: { Accept: "application/json", "User-Agent": UPDATER_HEADERS["User-Agent"] },
      redirect: "manual",
      signal: signal(),
    });
    assert.equal(healthResp.status, 200, `/health returned HTTP ${healthResp.status}`);
    const body = await healthResp.json();
    assert.equal(body.ok, true, `/health ok !== true`);
    assert.equal(
      body.cnbMirrorEnabled,
      opts.expectCnb,
      `/health cnbMirrorEnabled=${body.cnbMirrorEnabled}, expected ${opts.expectCnb}`,
    );
    summary.health = body;
  }

  const assetPath = `/${encodeURIComponent(opts.tag)}/${encodeURIComponent(opts.binaryAsset)}`;
  const assetUrl = `${opts.mirrorOrigin}${assetPath}`;

  const firstHop = await fetchImpl(assetUrl, {
    method: "HEAD",
    headers: UPDATER_HEADERS,
    redirect: "manual",
    signal: signal(),
  });
  const firstUpstream = firstHop.headers.get("x-mirror-upstream");
  const firstLocation = firstHop.headers.get("location") || "";
  summary.binaryFirstHop = {
    status: firstHop.status,
    upstream: firstUpstream,
    location: firstLocation || null,
    cacheControl: firstHop.headers.get("cache-control"),
    cfCacheStatus: firstHop.headers.get("cf-cache-status"),
  };

  if (opts.expectCnb) {
    assert.equal(
      firstHop.status,
      302,
      `Expected 302 CNB redirect for ${assetUrl}, got HTTP ${firstHop.status} (cf-cache-status=${firstHop.headers.get("cf-cache-status")}, x-mirror-upstream=${firstUpstream})`,
    );
    assert.equal(firstUpstream, "cnb", `Expected x-mirror-upstream=cnb, got ${firstUpstream}`);
    const locUrl = new URL(firstLocation);
    assert.equal(locUrl.protocol, "https:", `CNB Location must be HTTPS: ${firstLocation}`);
    assert.equal(locUrl.hostname, "cnb.cool", `CNB Location must point to cnb.cool: ${firstLocation}`);
    assert(
      locUrl.pathname.endsWith(`/-/releases/download/${encodeURIComponent(opts.tag)}/${encodeURIComponent(opts.binaryAsset)}`),
      `CNB Location path mismatch: ${firstLocation}`,
    );

    const cnbHead = await fetchImpl(firstLocation, {
      method: "HEAD",
      headers: UPDATER_HEADERS,
      redirect: "manual",
      signal: signal(),
    });
    assert.equal(cnbHead.status, 200, `CNB HEAD returned HTTP ${cnbHead.status}`);
    const contentLength = Number(cnbHead.headers.get("content-length"));
    assert(Number.isFinite(contentLength) && contentLength > 0, `CNB HEAD missing valid Content-Length`);
    summary.cnbHead = { status: cnbHead.status, contentLength };

    const rangeResp = await fetchImpl(assetUrl, {
      method: "GET",
      headers: { ...UPDATER_HEADERS, Range: "bytes=0-1023" },
      redirect: "follow",
      signal: signal(),
    });
    assert.equal(rangeResp.status, 206, `Range GET after CNB redirect returned HTTP ${rangeResp.status}`);
    const bytes = new Uint8Array(await rangeResp.arrayBuffer());
    assert.equal(bytes.byteLength, 1024, `Expected 1024 range bytes, got ${bytes.byteLength}`);
    assert.match(rangeResp.headers.get("content-range") || "", /^bytes 0-1023\/\d+$/);
    summary.rangeCheck = {
      status: rangeResp.status,
      bytes: bytes.byteLength,
      contentRange: rangeResp.headers.get("content-range"),
    };
  } else {
    assert.equal(firstHop.status, 200, `Expected HTTP 200 when CNB disabled, got ${firstHop.status}`);
    assert(
      firstUpstream === "github" || firstUpstream === "r2",
      `Expected x-mirror-upstream github/r2, got ${firstUpstream}`,
    );
  }

  const bypassResp = await fetchImpl(`${assetUrl}?upstream=github`, {
    method: "HEAD",
    headers: UPDATER_HEADERS,
    redirect: "manual",
    signal: signal(),
  });
  assert.equal(bypassResp.status, 200, `?upstream=github returned HTTP ${bypassResp.status}`);
  assert.equal(
    bypassResp.headers.get("x-mirror-upstream"),
    "github",
    `?upstream=github returned x-mirror-upstream=${bypassResp.headers.get("x-mirror-upstream")}`,
  );
  summary.githubBypass = {
    status: bypassResp.status,
    upstream: bypassResp.headers.get("x-mirror-upstream"),
  };

  if (opts.metaAsset) {
    const metaUrl = `${opts.mirrorOrigin}/${encodeURIComponent(opts.tag)}/${encodeURIComponent(opts.metaAsset)}`;
    const metaResp = await fetchImpl(metaUrl, {
      method: "HEAD",
      headers: { "User-Agent": UPDATER_HEADERS["User-Agent"] },
      redirect: "manual",
      signal: signal(),
    });
    assert.equal(metaResp.status, 200, `Metadata asset ${metaUrl} returned HTTP ${metaResp.status} (must not 302)`);
    summary.metaCheck = {
      asset: opts.metaAsset,
      status: metaResp.status,
      upstream: metaResp.headers.get("x-mirror-upstream"),
    };
  }

  return summary;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    const result = await verifyCnbMirror(opts);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
