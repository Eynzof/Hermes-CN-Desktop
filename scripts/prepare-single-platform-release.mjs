#!/usr/bin/env node

import { createHash, createPublicKey, verify } from "node:crypto";
import { readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function decodeBase64(text, name) {
  const bytes = Buffer.from(text ?? "", "base64");
  if (!bytes.length || bytes.toString("base64") !== text) throw new Error(`${name} 签名编码无效`);
  return bytes;
}

// Tauri wraps a Minisign key and detached signature in base64. The QA
// runners have Node but do not install the minisign executable.
function updaterKey(pubkey) {
  pubkey ??= JSON.parse(readFileSync(new URL("../tauri.conf.json", import.meta.url), "utf8")).plugins.updater.pubkey;
  const keyLine = decodeBase64(pubkey, "updater").toString().split(/\r?\n/)[1];
  const key = decodeBase64(keyLine, "updater");
  // Both packets start with a two-byte algorithm and an eight-byte key ID.
  if (key.length !== 42 || key.toString("latin1", 0, 2) !== "Ed") throw new Error("Tauri updater 公钥无效");
  const publicKey = createPublicKey({
    format: "jwk",
    key: { kty: "OKP", crv: "Ed25519", x: key.subarray(10).toString("base64url") },
  });
  return { publicKey, id: key.subarray(2, 10) };
}

function verifyTauriSignature(bytes, signature, { publicKey, id }, name) {
  const [, packet, comment, global] = signature.toString().split(/\r?\n/);
  const signed = decodeBase64(packet, name);
  const algorithm = signed.toString("latin1", 0, 2);
  const prefix = "trusted comment: ";
  if (signed.length !== 74 || !["ED", "Ed"].includes(algorithm)
    || !signed.subarray(2, 10).equals(id) || !comment?.startsWith(prefix)) {
    throw new Error(`${name} 的 Tauri 签名或公钥无效`);
  }
  const payload = algorithm === "ED" ? createHash("blake2b512").update(bytes).digest() : bytes;
  const sig = signed.subarray(10);
  const metadata = Buffer.concat([sig, Buffer.from(comment.slice(prefix.length))]);
  if (!verify(null, payload, publicKey, sig) || !verify(null, metadata, publicKey, decodeBase64(global, name))) {
    throw new Error(`${name} 的 Tauri 签名校验失败`);
  }
}

export function corruptTauriSignature(file) {
  const original = readFileSync(file, "utf8");
  // Change a byte inside the global signature, away from both the
  // untrusted comment at the start and the trailing newline/padding.
  const encoded = /[0-9A-Za-z+/]+/.exec(original);
  if (!encoded) throw new Error("Tauri signature 没有可变更的 base64 字符");
  const index = encoded.index + Math.max(0, encoded[0].length - 8);
  const replacement = original[index] === "A" ? "B" : "A";
  const corrupted = `${original.slice(0, index)}${replacement}${original.slice(index + 1)}`;
  writeFileSync(file, corrupted);
  return { original, corrupted };
}

export function prepareSinglePlatformRelease(root, { corruptSignature = false, pubkey } = {}) {
  const releaseRoot = path.resolve(root);
  const files = readdirSync(releaseRoot, { withFileTypes: true })
    .filter((entry) => entry.isFile()).map((entry) => entry.name);
  const fragmentFiles = files
    .filter((name) => name.startsWith("release-fragment-") && name.endsWith(".json"));
  if (fragmentFiles.length !== 1) {
    throw new Error(`单平台候选必须恰好有 1 个 release fragment，实际 ${fragmentFiles.length}`);
  }

  const fragmentPath = path.join(releaseRoot, fragmentFiles[0]);
  const fragment = JSON.parse(readFileSync(fragmentPath, "utf8"));
  if (fragment.schemaVersion !== 1 || fragment.runtimeManifestSchemaVersion !== 2) {
    throw new Error("单平台候选的 release/runtime schema 无效");
  }
  if (!Array.isArray(fragment.assets) || !fragment.assets.length) {
    throw new Error("单平台候选必须至少包含 1 个 updater asset");
  }

  // Validate the entire fragment before changing even the first signature.
  const key = updaterKey(pubkey);
  const digests = new Map();
  function readAsset(name, expected) {
    if (!files.includes(name)) throw new Error(`release asset 缺少 ${name}`);
    if (digests.has(name)) throw new Error(`release asset 文件名重复：${name}`);
    const bytes = readFileSync(path.join(releaseRoot, name));
    if (!bytes.length) throw new Error(`release asset 为空：${name}`);
    const digest = sha256(bytes);
    if (expected !== undefined && digest !== expected) throw new Error(`${name} SHA-256 不一致`);
    digests.set(name, digest);
    return bytes;
  }

  for (const asset of fragment.assets) {
    const { fileName, signatureFile } = asset;
    const payload = readAsset(fileName, asset.sha256);
    const signature = readAsset(signatureFile, asset.signatureSha256);
    const decoded = decodeBase64(signature.toString("utf8").trim(), signatureFile);
    verifyTauriSignature(payload, decoded, key, fileName);
  }
  if (corruptSignature) {
    for (const asset of fragment.assets) {
      const { corrupted } = corruptTauriSignature(path.join(releaseRoot, asset.signatureFile));
      const digest = sha256(corrupted);
      digests.set(asset.signatureFile, digest);
      if (asset.signatureSha256 !== undefined) asset.signatureSha256 = digest;
    }
  }

  const record = {
    ...fragment,
    generatedAt: new Date().toISOString(),
  };
  delete record.runtimeManifestSchemaVersion;
  writeFileSync(
    path.join(releaseRoot, "release-record.json"),
    `${JSON.stringify(record, null, 2)}\n`,
  );
  rmSync(fragmentPath);

  const names = readdirSync(releaseRoot)
    .filter((name) => name !== "checksums.txt")
    .sort();
  const checksums = names
    .map((name) => `${digests.get(name) ?? sha256(readFileSync(path.join(releaseRoot, name)))}  ${name}`)
    .join("\n");
  writeFileSync(path.join(releaseRoot, "checksums.txt"), `${checksums}\n`);

  // Preserve the original receipt keys, including for single-asset callers.
  const [asset] = fragment.assets;
  return {
    releaseId: asset.releaseId,
    version: fragment.desktopVersion,
    tag: fragment.githubReleaseTag,
    updater: asset.fileName,
    signatureFile: asset.signatureFile,
    corruptSignature,
    ...(fragment.assets.length > 1 ? { assets: fragment.assets } : {}),
  };
}

function option(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) {
  try {
    const result = prepareSinglePlatformRelease(option("root", "release-assets"), {
      corruptSignature: process.argv.includes("--corrupt-signature"),
    });
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (error) {
    process.stderr.write(`prepare-single-platform-release: ${error.message}\n`);
    process.exitCode = 1;
  }
}
