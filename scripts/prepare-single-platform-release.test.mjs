import test from "node:test";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  corruptTauriSignature,
  prepareSinglePlatformRelease,
} from "./prepare-single-platform-release.mjs";

test("corrupts one base64 character without changing signature length", () => {
  const root = mkdtempSync(path.join(tmpdir(), "hermes-signature-test-"));
  try {
    const signature = path.join(root, "update.sig");
    writeFileSync(signature, "QUJDRA==\n");
    const result = corruptTauriSignature(signature);
    assert.notEqual(result.original, result.corrupted);
    assert.equal(result.original.length, result.corrupted.length);
    assert.notDeepEqual(Buffer.from(result.original, "base64"), Buffer.from(result.corrupted, "base64"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("finalizes one Windows fragment and checksums the corrupted signature", () => {
  const root = mkdtempSync(path.join(tmpdir(), "hermes-single-release-"));
  try {
    const updater = "Hermes_0.8.1_x64-setup.exe";
    const signature = `${updater}.sig`;
    const { pubkey, writeSigned } = testSigner();
    const original = writeSigned(root, updater);
    writeFileSync(
      path.join(root, "release-fragment-win32-x64.json"),
      JSON.stringify({
        schemaVersion: 1,
        desktopVersion: "0.8.1-prototype.1.1",
        desktopSha: "desktop-sha",
        coreSha: "core-sha",
        githubReleaseTag: "v0.8.1-prototype.1.1",
        bundledRuntimeTag: "runtime-v0.20.0-cn.9",
        bundledCoreVersion: "0.20.0",
        bundledRuntimeVersion: "0.20.0-cn.9",
        runtimeRevision: 9,
        runtimeManifestSchemaVersion: 2,
        assets: [{
          releaseId: "desktop-test-windows-x86_64",
          target: "windows",
          arch: "x86_64",
          bundleType: "nsis",
          fileName: updater,
          signatureFile: signature,
        }],
      }),
    );

    const result = prepareSinglePlatformRelease(root, { corruptSignature: true, pubkey });
    assert.deepEqual(result, {
      releaseId: "desktop-test-windows-x86_64",
      version: "0.8.1-prototype.1.1",
      tag: "v0.8.1-prototype.1.1",
      updater,
      signatureFile: signature,
      corruptSignature: true,
    });
    const record = JSON.parse(readFileSync(path.join(root, "release-record.json"), "utf8"));
    assert.equal(record.runtimeManifestSchemaVersion, undefined);
    assert.notEqual(readFileSync(path.join(root, signature), "utf8"), original);
    const checksums = readFileSync(path.join(root, "checksums.txt"), "utf8");
    assert.match(checksums, new RegExp(`  ${signature}\\n`));
    assert.doesNotMatch(checksums, /checksums\.txt/);
    assert.doesNotMatch(checksums, /release-fragment/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const sha256 = (data) => createHash("sha256").update(data).digest("hex");

function testSigner() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const id = Buffer.from("test-key");
  const key = Buffer.from(publicKey.export({ format: "jwk" }).x, "base64url");
  const keyLine = Buffer.concat([Buffer.from("Ed"), id, key]).toString("base64");
  const pubkey = Buffer.from(`untrusted comment: test\n${keyLine}\n`).toString("base64");
  function writeSigned(root, fileName) {
    const bytes = Buffer.from(`package for ${fileName}`);
    const signature = sign(null, createHash("blake2b512").update(bytes).digest(), privateKey);
    const comment = `file:${fileName}`;
    const global = sign(null, Buffer.concat([signature, Buffer.from(comment)]), privateKey);
    const lines = [
      "untrusted comment: test",
      Buffer.concat([Buffer.from("ED"), id, signature]).toString("base64"),
      `trusted comment: ${comment}`,
      global.toString("base64"),
    ];
    const encoded = Buffer.from(lines.join("\n")).toString("base64");
    writeFileSync(path.join(root, fileName), bytes);
    writeFileSync(path.join(root, `${fileName}.sig`), encoded);
    return encoded;
  }
  return { pubkey, writeSigned };
}

function linuxCandidate(t) {
  const root = mkdtempSync(path.join(tmpdir(), "hermes-linux-release-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const fragmentPath = path.join(root, "release-fragment-linux-x64.json");
  const { pubkey, writeSigned } = testSigner();
  const assets = [["linux", "AppImage"], ["linux-deb", "deb"]].map(([target, ext]) => {
    const fileName = `Hermes_amd64.${ext}`;
    writeSigned(root, fileName);
    return {
      fileName, signatureFile: `${fileName}.sig`, target, arch: "x86_64",
      bundleType: ext.toLowerCase(), releaseId: `desktop-test-${target}`,
    };
  });
  const fragment = {
    schemaVersion: 1, runtimeManifestSchemaVersion: 2,
    desktopVersion: "1.1.0", githubReleaseTag: "v1.1.0", assets,
  };
  writeFileSync(fragmentPath, JSON.stringify(fragment));
  return { root, fragmentPath, fragment, pubkey };
}

for (const corruptSignature of [false, true]) {
  test(`finalizes both Linux updaters and checksums their final bytes (corrupt=${corruptSignature})`, (t) => {
    const { root, fragmentPath, fragment, pubkey } = linuxCandidate(t);
    const read = (file) => readFileSync(path.join(root, file));
    const original = fragment.assets.map(({ signatureFile }) => read(signatureFile));
    const receipt = prepareSinglePlatformRelease(root, { corruptSignature, pubkey });
    assert.deepEqual(receipt.assets, fragment.assets);
    assert.equal(existsSync(fragmentPath), false);
    assert.deepEqual(JSON.parse(read("release-record.json")).assets, fragment.assets);
    const files = ["release-record.json"];
    for (const [index, asset] of fragment.assets.entries()) {
      files.push(asset.fileName, asset.signatureFile);
      assert.equal(read(asset.signatureFile).equals(original[index]), !corruptSignature);
    }
    assert.equal(read("checksums.txt").toString(), files.sort().map((name) => `${sha256(read(name))}  ${name}\n`).join(""));
    if (corruptSignature) {
      for (const asset of fragment.assets) {
        writeFileSync(fragmentPath, JSON.stringify({ ...fragment, assets: [asset] }));
        assert.throws(() => prepareSinglePlatformRelease(root, { pubkey }), /签名/);
      }
    }
  });
}

test("rejects a missing second updater or signature before corrupting the first", (t) => {
  const { root, fragmentPath, fragment, pubkey } = linuxCandidate(t);
  const [first, second] = fragment.assets;
  const firstSig = path.join(root, first.signatureFile);
  const original = readFileSync(firstSig);
  for (const name of [second.fileName, second.signatureFile]) {
    const file = path.join(root, name);
    const bytes = readFileSync(file);
    rmSync(file);
    assert.throws(() => prepareSinglePlatformRelease(root, { corruptSignature: true, pubkey }), (e) => e.message.includes(name));
    assert.deepEqual(readFileSync(firstSig), original);
    assert.ok(existsSync(fragmentPath));
    writeFileSync(file, bytes);
  }
});

test("rejects a bad digest, changed payload or swapped signature on the second Linux asset", (t) => {
  const { root, fragmentPath, fragment, pubkey } = linuxCandidate(t);
  const [first, second] = fragment.assets;
  const prepare = () => prepareSinglePlatformRelease(root, { pubkey });
  for (const field of ["sha256", "signatureSha256"]) {
    second[field] = "0".repeat(64);
    writeFileSync(fragmentPath, JSON.stringify(fragment));
    assert.throws(prepare, /SHA-256/);
    delete second[field];
  }
  writeFileSync(fragmentPath, JSON.stringify(fragment));
  const payload = path.join(root, second.fileName);
  const bytes = readFileSync(payload);
  writeFileSync(payload, "changed");
  assert.throws(prepare, /签名/);
  writeFileSync(payload, bytes);
  writeFileSync(path.join(root, second.signatureFile), readFileSync(path.join(root, first.signatureFile)));
  assert.throws(prepare, /签名/);
  assert.ok(existsSync(fragmentPath));
  assert.ok(!existsSync(path.join(root, "release-record.json")));
});

test("uses the desktop updater key by default and rejects untrusted signatures", (t) => {
  const { root, fragmentPath } = linuxCandidate(t);
  assert.throws(() => prepareSinglePlatformRelease(root), /签名/);
  assert.ok(existsSync(fragmentPath));
});

test("still rejects an empty updater list", (t) => {
  const { root, fragmentPath, fragment } = linuxCandidate(t);
  writeFileSync(fragmentPath, JSON.stringify({ ...fragment, assets: [] }));
  assert.throws(() => prepareSinglePlatformRelease(root), /updater asset/);
});
