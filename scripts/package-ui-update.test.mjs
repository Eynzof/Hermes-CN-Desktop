import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { packageUiUpdate, uiSignaturePayload, UI_SCHEMA_VERSION } from "./package-ui-update.mjs";

function makeTempKeypair() {
  return generateKeyPairSync("ed25519", {
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
}

test("packages web/dist with index.html at root and signs all 4 platform manifests matching ui_update.rs", () => {
  const root = mkdtempSync(path.join(tmpdir(), "hermes-ui-update-test-"));
  try {
    const distDir = path.join(root, "dist");
    const outDir = path.join(root, "out");
    mkdirSync(path.join(distDir, "assets"), { recursive: true });
    writeFileSync(path.join(distDir, "index.html"), "<!doctype html><html><body>ok</body></html>");
    writeFileSync(path.join(distDir, "assets/app.js"), "console.log('hermes');\n");

    const { privateKey, publicKey } = makeTempKeypair();
    const commit = "a".repeat(40);
    const result = packageUiUpdate({
      distDir,
      outputDir: outDir,
      uiVersion: "1.0.7-qa.1",
      appVersionFloor: "1.0.6",
      channel: "prototype",
      artifactBaseUrl: "https://hot-update-download-staging.hermesagent.org.cn/ui-v1.0.7-qa.1",
      sourceRepo: "Eynzof/Hermes-CN-Desktop",
      sourceCommit: commit,
      privateKeyPem: privateKey,
    });

    assert.equal(result.zipName, "hermes-desktop-ui-1.0.7-qa.1.zip");
    assert.deepEqual(result.manifests, [
      "prototype-darwin-arm64.json",
      "prototype-darwin-x64.json",
      "prototype-linux-x64.json",
      "prototype-win32-x64.json",
    ]);

    // Verify zip archive entries contain index.html at root and assets/app.js.
    const py = process.platform === "win32" ? "python" : "python3";
    const listing = spawnSync(
      py,
      ["-c", "import sys, zipfile, json; z=zipfile.ZipFile(sys.argv[1]); print(json.dumps(sorted(z.namelist())))", result.zipPath],
      { encoding: "utf8" },
    );
    assert.equal(listing.status, 0, listing.stderr);
    assert.deepEqual(JSON.parse(listing.stdout), ["assets/app.js", "index.html"]);

    // Verify every manifest signature against the exact 10-field contract in src/process/ui_update.rs.
    for (const file of result.manifests) {
      const manifest = JSON.parse(readFileSync(path.join(outDir, file), "utf8"));
      assert.equal(manifest.schemaVersion, UI_SCHEMA_VERSION);
      assert.equal(manifest.channel, "prototype");
      assert.equal(manifest.uiVersion, "1.0.7-qa.1");
      assert.equal(manifest.appVersionFloor, "1.0.6");
      assert.equal(manifest.sha256, result.zipSha256);
      assert.equal(manifest.sourceRepo, "Eynzof/Hermes-CN-Desktop");
      assert.equal(manifest.sourceCommit, commit);
      assert.equal(
        manifest.artifactUrl,
        "https://hot-update-download-staging.hermesagent.org.cn/ui-v1.0.7-qa.1/hermes-desktop-ui-1.0.7-qa.1.zip",
      );
      const ok = verify(
        null,
        uiSignaturePayload(manifest),
        publicKey,
        Buffer.from(manifest.signature, "base64"),
      );
      assert.equal(ok, true, `signature mismatch on ${file}`);
    }

    const checksums = readFileSync(path.join(outDir, "checksums.txt"), "utf8");
    assert.match(checksums, new RegExp(`${result.zipSha256}  hermes-desktop-ui-1\\.0\\.7-qa\\.1\\.zip`));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("rejects missing index.html, non-https URLs, invalid semver, and missing signing keys", () => {
  const root = mkdtempSync(path.join(tmpdir(), "hermes-ui-update-err-"));
  try {
    const distDir = path.join(root, "dist");
    mkdirSync(distDir, { recursive: true });
    const { privateKey } = makeTempKeypair();
    const baseOpts = {
      distDir,
      outputDir: path.join(root, "out"),
      uiVersion: "1.0.7",
      appVersionFloor: "1.0.6",
      channel: "canary",
      artifactBaseUrl: "https://example.test/ui-v1.0.7",
      sourceRepo: "Eynzof/Hermes-CN-Desktop",
      sourceCommit: "b".repeat(40),
      privateKeyPem: privateKey,
    };

    assert.throws(() => packageUiUpdate(baseOpts), /index\.html/);
    writeFileSync(path.join(distDir, "index.html"), "<html></html>");

    assert.throws(
      () => packageUiUpdate({ ...baseOpts, artifactBaseUrl: "http://example.test/ui" }),
      /https:\/\//,
    );
    assert.throws(
      () => packageUiUpdate({ ...baseOpts, uiVersion: "not-a-semver" }),
      /uiVersion/,
    );
    assert.throws(
      () => packageUiUpdate({ ...baseOpts, privateKeyPem: "" }),
      /UI_SIGN_PRIVATE_KEY_PEM/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
