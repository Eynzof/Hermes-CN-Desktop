#!/usr/bin/env node

/**
 * Mirror release assets from a local directory (or a published GitHub Release)
 * to a public CNB Release repository using CNB's OpenAPI pre-signed upload flow:
 *
 *   1. GET  /{cnb_repo}/-/releases/tags/{tag}  (or POST /{cnb_repo}/-/releases)
 *   2. POST /{cnb_repo}/-/releases/{release_id}/asset-upload-url
 *        body: { asset_name, overwrite, size, ttl }
 *   3. PUT  <upload_url>  (raw binary stream, NO Authorization header)
 *   4. POST <verify_url>  (Authorization: Bearer <CNB_RELEASE_TOKEN>)
 *   5. HEAD https://cnb.cool/{cnb_repo}/-/releases/download/{tag}/{asset_name}
 *
 * Security boundary:
 *   Target CNB repo MUST reside in an isolated public distribution org with NO
 *   self-hosted orange-runner attached and CI disabled. This script only uploads
 *   already-signed artifacts; clients still verify Ed25519 / minisign + SHA256.
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  createReadStream,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mapReleaseAssets } from "./release-concurrency.mjs";

const SAFE_CNB_REPO = /^[0-9A-Za-z][0-9A-Za-z._-]*(?:\/[0-9A-Za-z][0-9A-Za-z._-]*)+$/;
const SAFE_TAG = /^(?:runtime-|ui-)?v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const SAFE_ASSET = /^[0-9A-Za-z][0-9A-Za-z._-]{0,254}$/;
const MAX_TTL_DAYS = 180;

export function parseArgs(argv) {
  const opts = {
    cnbRepo: process.env.CNB_TARGET_REPO || "",
    cnbApiBase: (process.env.CNB_API_BASE || "https://api.cnb.cool").replace(/\/+$/, ""),
    cnbWebBase: (process.env.CNB_WEB_BASE || "https://cnb.cool").replace(/\/+$/, ""),
    tag: "",
    name: "",
    body: "",
    bodyFile: "",
    targetCommitish: "main",
    prerelease: false,
    overwrite: false,
    metadataOnly: false,
    ttl: 0,
    assetsDir: "",
    githubRepo: "",
    verifyHead: true,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--cnb-repo") opts.cnbRepo = argv[++i] || "";
    else if (arg === "--cnb-api-base") opts.cnbApiBase = (argv[++i] || "").replace(/\/+$/, "");
    else if (arg === "--cnb-web-base") opts.cnbWebBase = (argv[++i] || "").replace(/\/+$/, "");
    else if (arg === "--tag") opts.tag = argv[++i] || "";
    else if (arg === "--name") opts.name = argv[++i] || "";
    else if (arg === "--body") opts.body = argv[++i] || "";
    else if (arg === "--body-file") opts.bodyFile = argv[++i] || "";
    else if (arg === "--target-commitish") opts.targetCommitish = argv[++i] || "main";
    else if (arg === "--prerelease") opts.prerelease = true;
    else if (arg === "--overwrite") opts.overwrite = true;
    else if (arg === "--metadata-only") opts.metadataOnly = true;
    else if (arg === "--ttl") opts.ttl = Number(argv[++i]);
    else if (arg === "--assets-dir") opts.assetsDir = argv[++i] || "";
    else if (arg === "--github-repo") opts.githubRepo = argv[++i] || "";
    else if (arg === "--skip-verify-head") opts.verifyHead = false;
    else throw new Error(`Unknown option: ${arg}`);
  }
  return opts;
}

export function validateOptions(opts, token) {
  assert(token && token.trim().length > 0, "CNB_RELEASE_TOKEN is required");
  assert(SAFE_CNB_REPO.test(opts.cnbRepo), `Invalid CNB repo slug: ${opts.cnbRepo}`);
  assert(SAFE_TAG.test(opts.tag), `Invalid release tag: ${opts.tag}`);
  assert(
    Number.isInteger(opts.ttl) && opts.ttl >= 0 && opts.ttl <= MAX_TTL_DAYS,
    `ttl must be an integer between 0 and ${MAX_TTL_DAYS} (0 = permanent)`,
  );
  if (opts.metadataOnly) {
    assert(
      Boolean(opts.githubRepo || opts.name || opts.body || opts.bodyFile),
      "--metadata-only requires --github-repo or explicit --name / --body / --body-file",
    );
  } else {
    assert(
      Boolean(opts.assetsDir) !== Boolean(opts.githubRepo),
      "Specify exactly one of --assets-dir or --github-repo",
    );
  }
  for (const [label, value] of [
    ["cnbApiBase", opts.cnbApiBase],
    ["cnbWebBase", opts.cnbWebBase],
  ]) {
    const u = new URL(value);
    assert.equal(u.protocol, "https:", `${label} must use HTTPS`);
  }
}

function cnbHeaders(token, hasJson = false) {
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.cnb.api+json",
    "User-Agent": "hermes-cn-release-sync/1",
  };
  if (hasJson) headers["Content-Type"] = "application/json";
  return headers;
}

export function fetchGithubReleaseMetadata(githubRepo, tag) {
  const view = spawnSync(
    "gh",
    ["release", "view", tag, "--repo", githubRepo, "--json", "name,body"],
    { encoding: "utf8" },
  );
  if (view.status !== 0) {
    throw new Error(`gh release view failed for ${githubRepo}@${tag}: ${view.stderr || view.stdout || view.error}`);
  }
  const parsed = JSON.parse(view.stdout);
  return {
    name: typeof parsed.name === "string" ? parsed.name.trim() : "",
    body: typeof parsed.body === "string" ? parsed.body.trim() : "",
  };
}

export async function ensureCnbRelease(opts, token, fetchImpl = fetch) {
  const tagUrl = `${opts.cnbApiBase}/${opts.cnbRepo}/-/releases/tags/${encodeURIComponent(opts.tag)}`;
  const existing = await fetchImpl(tagUrl, {
    method: "GET",
    headers: cnbHeaders(token),
  });
  if (existing.status === 200) {
    const release = await existing.json();
    const patch = {};
    if (opts.name && opts.name !== release.name) patch.name = opts.name;
    if (opts.body && opts.body !== release.body) patch.body = opts.body;
    if (Object.keys(patch).length > 0 && release?.id) {
      const patchUrl = `${opts.cnbApiBase}/${opts.cnbRepo}/-/releases/${encodeURIComponent(String(release.id))}`;
      const patched = await fetchImpl(patchUrl, {
        method: "PATCH",
        headers: cnbHeaders(token, true),
        body: JSON.stringify(patch),
      });
      if (!patched.ok) {
        const errText = await patched.text();
        throw new Error(`CNB patch release ${opts.tag} failed (${patched.status}): ${errText}`);
      }
      return { ...release, ...patch, metadataUpdated: true };
    }
    return { ...release, metadataUpdated: false };
  }
  if (existing.status !== 404) {
    const errText = await existing.text();
    throw new Error(`CNB lookup release ${opts.tag} failed (${existing.status}): ${errText}`);
  }

  const createUrl = `${opts.cnbApiBase}/${opts.cnbRepo}/-/releases`;
  const created = await fetchImpl(createUrl, {
    method: "POST",
    headers: cnbHeaders(token, true),
    body: JSON.stringify({
      tag_name: opts.tag,
      name: opts.name || opts.tag,
      body: opts.body || `Mirrored signed release ${opts.tag}.`,
      draft: false,
      prerelease: Boolean(opts.prerelease),
      make_latest: "false",
      target_commitish: opts.targetCommitish || "main",
    }),
  });
  if (created.status !== 201 && created.status !== 200) {
    const errText = await created.text();
    throw new Error(`CNB create release ${opts.tag} failed (${created.status}): ${errText}`);
  }
  return { ...(await created.json()), metadataUpdated: true };
}

export async function uploadAssetToCnb(opts, token, releaseId, filePath, fetchImpl = fetch) {
  const assetName = path.basename(filePath);
  assert(SAFE_ASSET.test(assetName), `Unsafe asset filename: ${assetName}`);
  const size = statSync(filePath).size;
  assert(size > 0, `Refusing to upload empty file: ${assetName}`);

  const urlReq = `${opts.cnbApiBase}/${opts.cnbRepo}/-/releases/${encodeURIComponent(releaseId)}/asset-upload-url`;
  const urlResp = await fetchImpl(urlReq, {
    method: "POST",
    headers: cnbHeaders(token, true),
    body: JSON.stringify({
      asset_name: assetName,
      overwrite: Boolean(opts.overwrite),
      size,
      ttl: opts.ttl,
    }),
  });
  if (urlResp.status !== 201 && urlResp.status !== 200) {
    const errText = await urlResp.text();
    throw new Error(`CNB asset-upload-url failed for ${assetName} (${urlResp.status}): ${errText}`);
  }
  const { upload_url: uploadUrl, verify_url: verifyUrl } = await urlResp.json();
  assert(uploadUrl && verifyUrl, `CNB asset-upload-url response missing upload_url/verify_url for ${assetName}`);

  // Step 3: PUT raw binary directly to object storage (NO Authorization header).
  // Hash the exact bytes sent without buffering four full installers in memory.
  const hash = createHash("sha256");
  async function* bytes() {
    for await (const chunk of createReadStream(filePath)) {
      hash.update(chunk);
      yield chunk;
    }
  }
  const putResp = await fetchImpl(uploadUrl, {
    method: "PUT",
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Length": String(size),
    },
    body: bytes(),
    duplex: "half",
  });
  if (!putResp.ok) {
    const errText = await putResp.text();
    throw new Error(`CNB asset PUT failed for ${assetName} (${putResp.status}): ${errText}`);
  }

  // Step 4: Confirm upload so CNB attaches the asset to the release.
  const confirmUrl = new URL(verifyUrl);
  if (opts.ttl > 0 && !confirmUrl.searchParams.has("ttl")) {
    confirmUrl.searchParams.set("ttl", String(opts.ttl));
  }
  const confirmResp = await fetchImpl(confirmUrl.toString(), {
    method: "POST",
    headers: cnbHeaders(token),
  });
  if (!confirmResp.ok) {
    const errText = await confirmResp.text();
    throw new Error(`CNB asset verify failed for ${assetName} (${confirmResp.status}): ${errText}`);
  }

  const publicUrl = `${opts.cnbWebBase}/${opts.cnbRepo}/-/releases/download/${encodeURIComponent(opts.tag)}/${encodeURIComponent(assetName)}`;
  if (opts.verifyHead) {
    const head = await fetchImpl(publicUrl, {
      method: "HEAD",
      redirect: "manual",
      headers: { "User-Agent": "hermes-cn-release-sync/1" },
    });
    assert.equal(head.status, 200, `Post-upload public HEAD failed for ${publicUrl}: HTTP ${head.status}`);
    assert.equal(
      Number(head.headers.get("content-length")),
      size,
      `Post-upload Content-Length mismatch for ${assetName}`,
    );
  }

  const sha256 = hash.digest("hex");
  return { assetName, size, sha256, publicUrl };
}

export async function syncReleaseToCnb(
  opts,
  token,
  { fetchImpl = fetch, fetchGithubMeta = fetchGithubReleaseMetadata } = {},
) {
  const resolved = { ...opts };
  if (resolved.bodyFile) {
    resolved.body = readFileSync(resolved.bodyFile, "utf8").trim();
  }
  validateOptions(resolved, token);

  if (resolved.githubRepo && (!resolved.name || !resolved.body)) {
    const ghMeta = fetchGithubMeta(resolved.githubRepo, resolved.tag);
    if (!resolved.name && ghMeta.name) resolved.name = ghMeta.name;
    if (!resolved.body && ghMeta.body) resolved.body = ghMeta.body;
  }

  if (resolved.metadataOnly) {
    const release = await ensureCnbRelease(resolved, token, fetchImpl);
    assert(release?.id, `CNB release response missing id for ${resolved.tag}`);
    return {
      cnbRepo: resolved.cnbRepo,
      tag: resolved.tag,
      releaseId: String(release.id),
      metadataUpdated: Boolean(release.metadataUpdated),
      uploaded: [],
      skipped: [],
    };
  }

  let dir = resolved.assetsDir;
  let tempDir = "";
  try {
    if (resolved.githubRepo) {
      tempDir = mkdtempSync(path.join(tmpdir(), "hermes-cnb-sync-"));
      const dl = spawnSync(
        "gh",
        ["release", "download", resolved.tag, "--repo", resolved.githubRepo, "--dir", tempDir],
        { encoding: "utf8" },
      );
      if (dl.status !== 0) {
        throw new Error(`gh release download failed: ${dl.stderr || dl.stdout || dl.error}`);
      }
      dir = tempDir;
    }

    const entries = readdirSync(dir)
      .filter((name) => SAFE_ASSET.test(name) && statSync(path.join(dir, name)).isFile())
      .sort();
    assert(entries.length > 0, `No uploadable files found in ${dir}`);

    const release = await ensureCnbRelease(resolved, token, fetchImpl);
    assert(release?.id, `CNB release response missing id for ${resolved.tag}`);
    const existingNames = new Set((release.assets || []).map((a) => a.name));

    const skipped = entries.filter((name) => !resolved.overwrite && existingNames.has(name));
    const pending = entries.filter((name) => resolved.overwrite || !existingNames.has(name));
    const uploaded = await mapReleaseAssets(pending, (name) =>
      uploadAssetToCnb(resolved, token, String(release.id), path.join(dir, name), fetchImpl));

    return {
      cnbRepo: resolved.cnbRepo,
      tag: resolved.tag,
      releaseId: String(release.id),
      metadataUpdated: Boolean(release.metadataUpdated),
      uploaded,
      skipped,
    };
  } finally {
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    const token = process.env.CNB_RELEASE_TOKEN || "";
    const result = await syncReleaseToCnb(opts, token);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
