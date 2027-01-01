import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./stage-bundled-runtime.mjs", import.meta.url));

test("staging a signed local runtime and selecting the release download URLs", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "hermes-stage-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const zip = join(dir, "payload.zip");
  const json = join(dir, "manifest.json");
  const out = join(dir, "staged");
  const bytes = Buffer.from("a local staging fixture");
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const manifest = {
    schemaVersion: 2, channel: "stable", runtimeVersion: "0.21.0-cn.19",
    kernelVersion: "0.21.0", runtimeFlavor: "cn", runtimeRevision: 19,
    platform: "win32", arch: "x64", artifactUrl: "https://example.invalid/runtime.zip",
    sha256: createHash("sha256").update(bytes).digest("hex"),
    sourceRepo: "Eynzof/Hermes-CN-Core", sourceCommit: "a".repeat(40),
  };
  manifest.signature = sign(null, Buffer.from(Object.values(manifest).join("\n")), privateKey).toString("base64");
  writeFileSync(zip, bytes);
  writeFileSync(json, JSON.stringify(manifest));
  const env = { HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM_DEFAULT: publicKey.export({ format: "pem", type: "spki" }) };
  const stage = (overrides, ...args) => spawnSync(process.execPath, [script, "--out", out, "--local-manifest", json,
    "--local-artifact", zip, ...args], { env: { ...env, ...overrides }, encoding: "utf8" });
  const local = (...args) => stage({}, ...args);

  await t.test("uses the original default release URLs", () => {
    const urls = join(dir, "urls");
    const hook = join(dir, "fetch.mjs");
    writeFileSync(hook, `
      import { appendFileSync, readFileSync } from "node:fs";
      globalThis.fetch = async (url) => {
        appendFileSync(${JSON.stringify(urls)}, url + "\\n");
        return new Response(readFileSync(url.endsWith(".json") ? ${JSON.stringify(json)} : ${JSON.stringify(zip)}));
      };
    `);
    const result = spawnSync(process.execPath, ["--import", hook, script, "--out", out], { env, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    const base = "https://github.com/Eynzof/Hermes-CN-Core/releases/latest/download";
    assert.deepEqual(readFileSync(urls, "utf8").trim().split("\n"), [
      `${base}/stable-win32-x64.json`, `${base}/hermes-agent-cn-runtime-win32-x64.zip`,
    ]);
  });
  await t.test("preserves the signed manifest bytes and artifact", () => {
    const result = local("--tag", "runtime-v0.21.0-cn.19");
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(readFileSync(join(out, "stable-win32-x64.json")), readFileSync(json));
    assert.deepEqual(readFileSync(join(out, "hermes-agent-cn-runtime-win32-x64.zip")), bytes);
  });
  await t.test("accepts rotated keys and isolates single-key PEM and file overrides", (t) => {
    t.after(() => writeFileSync(json, JSON.stringify(manifest)));
    const primary = env.HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM_DEFAULT;
    const legacy = generateKeyPairSync("ed25519");
    const legacyPem = legacy.publicKey.export({ format: "pem", type: "spki" });
    const both = primary + legacyPem;
    const payload = { ...manifest };
    delete payload.signature;
    function signWith(key) {
      const signature = sign(null, Buffer.from(Object.values(payload).join("\n")), key).toString("base64");
      writeFileSync(json, JSON.stringify({ ...payload, signature }));
    }
    const rotated = { HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM_DEFAULT: both };
    assert.equal(stage(rotated).status, 0);
    signWith(legacy.privateKey);
    assert.equal(stage(rotated).status, 0);
    assert.equal(stage({ HERMES_DESKTOP_RUNTIME_LEGACY_PUBLIC_KEY_PEM: legacyPem }).status, 0);
    assert.match(local().stderr, /invalid local runtime signature/);
    const path = join(dir, "keys.pem");
    const fromFile = { ...rotated, HERMES_RUNTIME_UPDATE_PUBLIC_KEY_FILE: path };
    writeFileSync(path, both);
    assert.equal(stage(fromFile).status, 0);
    assert.match(stage({ ...fromFile, HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM: primary }).stderr, /invalid local runtime signature/);
    writeFileSync(path, primary);
    assert.match(stage(fromFile).stderr, /invalid local runtime signature/);
    assert.equal(stage({ ...fromFile, HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM: both.replaceAll("\n", "\\n") }).status, 0);
    signWith(generateKeyPairSync("ed25519").privateKey);
    assert.match(stage(rotated).stderr, /invalid local runtime signature/);
    writeFileSync(json, JSON.stringify({ ...manifest, sourceCommit: "b".repeat(40) }));
    assert.match(stage(rotated).stderr, /invalid local runtime signature/);
  });
  await t.test("rejects non-Ed25519 and malformed blocks even after a matching key", () => {
    const other = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const primary = env.HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM_DEFAULT;
    const mixed = primary + other.publicKey.export({ format: "pem", type: "spki" });
    assert.match(stage({ HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM: mixed }).stderr, /expected Ed25519/);
    for (const bad of ["", primary + "junk", primary + "-----BEGIN PUBLIC KEY-----"]) {
      assert.match(stage({ HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM: bad }).stderr, /invalid local runtime public key/);
    }
  });
  await t.test("binds a valid signature to the requested repo and tag", () => {
    assert.match(local("--repo", "other/repo").stderr, /repository or tag/);
    assert.match(local("--tag", "runtime-v0.21.0-cn.20").stderr, /repository or tag/);
  });
  await t.test("rejects a tampered artifact", () => {
    writeFileSync(zip, "changed");
    const result = local();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /sha256 mismatch/);
    writeFileSync(zip, bytes);
  });
  await t.test("rejects an invalid signature", () => {
    writeFileSync(json, JSON.stringify({ ...manifest, signature: Buffer.alloc(64).toString("base64") }));
    const result = local();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /invalid local runtime signature/);
  });
});
