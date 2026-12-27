#!/usr/bin/env node
// Package and sign Track B UI-only hot-update bundles (`web/dist` zip + Ed25519
// schema-1 manifests) matching `src/process/ui_update.rs` byte-for-byte.
//
// Usage:
//   UI_SIGN_PRIVATE_KEY_PEM="..." node scripts/package-ui-update.mjs \
//     --dist web/dist \
//     --output ui-release-assets \
//     --ui-version 1.0.7-qa.1 \
//     --app-version-floor 1.0.6 \
//     --channel prototype \
//     --artifact-base-url https://hot-update-download-staging.hermesagent.org.cn/ui-v1.0.7-qa.1 \
//     --source-repo Eynzof/Hermes-CN-Desktop \
//     --source-commit <40-char-sha>

import assert from "node:assert/strict";
import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const UI_SCHEMA_VERSION = 1;
export const ALLOWED_CHANNELS = ["prototype", "canary", "beta", "stable"];
export const DEFAULT_TARGETS = [
  { platform: "win32", arch: "x64" },
  { platform: "darwin", arch: "arm64" },
  { platform: "darwin", arch: "x64" },
  { platform: "linux", arch: "x64" },
];

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const SHA_RE = /^[a-f0-9]{40}$/;

/**
 * Exact 10-field newline-joined signing payload matching
 * `ui_signature_payload()` in `src/process/ui_update.rs`.
 */
export function uiSignaturePayload(manifest) {
  return Buffer.from(
    [
      manifest.schemaVersion,
      manifest.channel,
      manifest.uiVersion,
      manifest.appVersionFloor,
      manifest.platform,
      manifest.arch,
      manifest.artifactUrl,
      manifest.sha256,
      manifest.sourceRepo,
      manifest.sourceCommit,
    ].join("\n"),
    "utf8",
  );
}

export function loadEd25519PrivateKey(pemRaw) {
  const normalized = String(pemRaw || "").replace(/\\n/g, "\n").trim();
  assert(
    normalized.length > 0,
    "UI_SIGN_PRIVATE_KEY_PEM (or RUNTIME_SIGN_PRIVATE_KEY_PEM) is required to sign UI update manifests",
  );
  const key = createPrivateKey(normalized);
  assert.equal(key.asymmetricKeyType, "ed25519", "UI signing key must be an Ed25519 private key");
  return key;
}

export function sha256File(filePath) {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

/**
 * Create a deterministic zip of `distDir` contents with `index.html` at the archive root.
 * Uses Python's standard-library `zipfile` (available on Linux/macOS/Windows CI runners)
 * with sorted relative paths so the zip structure is portable and reproducible.
 */
export function createDistZip(distDir, zipPath) {
  const resolvedDist = path.resolve(distDir);
  const resolvedZip = path.resolve(zipPath);
  const indexPath = path.join(resolvedDist, "index.html");
  assert(existsSync(indexPath) && statSync(indexPath).isFile(), `UI dist missing index.html: ${indexPath}`);

  mkdirSync(path.dirname(resolvedZip), { recursive: true });
  rmSync(resolvedZip, { force: true });

  const pyScript = `
import os, sys, zipfile
dist_dir, zip_path = sys.argv[1], sys.argv[2]
entries = []
for root, dirs, files in os.walk(dist_dir):
    dirs.sort()
    files.sort()
    for name in files:
        full = os.path.join(root, name)
        rel = os.path.relpath(full, dist_dir).replace(os.sep, "/")
        if rel.startswith("..") or os.path.isabs(rel):
            raise SystemExit(f"invalid archive path: {rel}")
        entries.append((full, rel))
if not any(rel == "index.html" for _, rel in entries):
    raise SystemExit("index.html missing from UI bundle root")
with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
    for full, rel in entries:
        info = zipfile.ZipInfo(rel, date_time=(2026, 1, 1, 0, 0, 0))
        info.compress_type = zipfile.ZIP_DEFLATED
        info.external_attr = 0o644 << 16
        with open(full, "rb") as fh:
            zf.writestr(info, fh.read())
`;
  const pythonBin = process.platform === "win32" ? "python" : "python3";
  const result = spawnSync(pythonBin, ["-c", pyScript, resolvedDist, resolvedZip], {
    encoding: "utf8",
  });
  if (result.status !== 0) {
    throw new Error(`Failed to zip UI dist (${result.status}): ${result.stderr || result.stdout}`);
  }
}

export function signUiManifest({
  channel,
  uiVersion,
  appVersionFloor,
  platform,
  arch,
  artifactUrl,
  sha256,
  sourceRepo,
  sourceCommit,
  privateKey,
}) {
  assert(ALLOWED_CHANNELS.includes(channel), `Invalid channel: ${channel}`);
  assert(SEMVER_RE.test(uiVersion), `Invalid uiVersion (must be semver): ${uiVersion}`);
  assert(SEMVER_RE.test(appVersionFloor), `Invalid appVersionFloor (must be semver): ${appVersionFloor}`);
  assert(artifactUrl.startsWith("https://"), `artifactUrl must use https://: ${artifactUrl}`);
  assert(/^[a-f0-9]{64}$/.test(sha256), `Invalid sha256: ${sha256}`);
  assert(sourceRepo && !sourceRepo.includes(" "), `Invalid sourceRepo: ${sourceRepo}`);
  assert(SHA_RE.test(sourceCommit), `sourceCommit must be a 40-char lowercase hex SHA: ${sourceCommit}`);

  const manifest = {
    schemaVersion: UI_SCHEMA_VERSION,
    channel,
    uiVersion,
    appVersionFloor,
    platform,
    arch,
    artifactUrl,
    sha256,
    sourceRepo,
    sourceCommit,
  };
  const payload = uiSignaturePayload(manifest);
  const signature = sign(null, payload, privateKey).toString("base64");
  const signed = { ...manifest, signature };

  // Self-verify against the derived public key before writing.
  const publicKey = createPublicKey(privateKey);
  const ok = verify(null, uiSignaturePayload(signed), publicKey, Buffer.from(signed.signature, "base64"));
  assert(ok, `Self-verification failed for ${platform}-${arch} UI manifest`);
  return signed;
}

export function packageUiUpdate({
  distDir,
  outputDir,
  uiVersion,
  appVersionFloor,
  channel,
  artifactBaseUrl,
  sourceRepo,
  sourceCommit,
  privateKeyPem,
  targets = DEFAULT_TARGETS,
}) {
  assert(SEMVER_RE.test(uiVersion), `Invalid uiVersion: ${uiVersion}`);
  assert(artifactBaseUrl && artifactBaseUrl.startsWith("https://"), `artifactBaseUrl must use https://: ${artifactBaseUrl}`);

  const privateKey = loadEd25519PrivateKey(privateKeyPem);
  const outRoot = path.resolve(outputDir);
  rmSync(outRoot, { recursive: true, force: true });
  mkdirSync(outRoot, { recursive: true });

  const zipName = `hermes-desktop-ui-${uiVersion}.zip`;
  const zipPath = path.join(outRoot, zipName);
  createDistZip(distDir, zipPath);

  const zipSha256 = sha256File(zipPath);
  const zipSize = statSync(zipPath).size;
  const base = artifactBaseUrl.replace(/\/+$/, "");
  const artifactUrl = `${base}/${encodeURIComponent(zipName)}`;

  const manifestFiles = [];
  for (const { platform, arch } of targets) {
    const manifest = signUiManifest({
      channel,
      uiVersion,
      appVersionFloor,
      platform,
      arch,
      artifactUrl,
      sha256: zipSha256,
      sourceRepo,
      sourceCommit,
      privateKey,
    });
    const manifestName = `${channel}-${platform}-${arch}.json`;
    writeFileSync(path.join(outRoot, manifestName), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    manifestFiles.push(manifestName);
  }

  const record = {
    schemaVersion: UI_SCHEMA_VERSION,
    channel,
    uiVersion,
    appVersionFloor,
    desktopSha: sourceCommit,
    sourceRepo,
    bundleFile: zipName,
    bundleSha256: zipSha256,
    bundleSize: zipSize,
    artifactUrl,
    manifests: manifestFiles.sort(),
    generatedAt: new Date().toISOString(),
  };
  writeFileSync(path.join(outRoot, "ui-release-record.json"), `${JSON.stringify(record, null, 2)}\n`, "utf8");

  const assetNames = readdirSync(outRoot)
    .filter((name) => name !== "checksums.txt")
    .sort();
  const checksums = assetNames
    .map((name) => `${sha256File(path.join(outRoot, name))}  ${name}`)
    .join("\n");
  writeFileSync(path.join(outRoot, "checksums.txt"), `${checksums}\n`, "utf8");

  return {
    outputDir: outRoot,
    zipName,
    zipPath,
    zipSha256,
    zipSize,
    artifactUrl,
    manifests: manifestFiles.sort(),
    record,
  };
}

function argValue(flag, fallback = "") {
  const index = process.argv.indexOf(flag);
  if (index >= 0 && index + 1 < process.argv.length) return process.argv[index + 1];
  return fallback;
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) {
  try {
    const result = packageUiUpdate({
      distDir: argValue("--dist", "web/dist"),
      outputDir: argValue("--output", "ui-release-assets"),
      uiVersion: argValue("--ui-version"),
      appVersionFloor: argValue("--app-version-floor"),
      channel: argValue("--channel", "prototype"),
      artifactBaseUrl: argValue("--artifact-base-url"),
      sourceRepo: argValue("--source-repo", "Eynzof/Hermes-CN-Desktop"),
      sourceCommit: argValue("--source-commit"),
      privateKeyPem: process.env.UI_SIGN_PRIVATE_KEY_PEM || process.env.RUNTIME_SIGN_PRIVATE_KEY_PEM,
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } catch (error) {
    console.error(error?.message || error);
    process.exitCode = 1;
  }
}
