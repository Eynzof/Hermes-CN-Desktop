import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_MANIFEST_PATH,
  computePluginTreeSha256,
  fetchPinnedPluginWheels,
  loadPinnedManifest,
  validatePinnedManifest,
  verifyStagedPlugins,
} from "./fetch-pinned-plugin-wheels.mjs";

const scriptPath = fileURLToPath(new URL("./fetch-pinned-plugin-wheels.mjs", import.meta.url));
const repoRoot = fileURLToPath(new URL("..", import.meta.url));

function sha256Hex(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function makeTempDir(t, prefix = "pinned-wheels-test-") {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeManifest(overrides = {}, wheelOverrides = {}) {
  const payload = Buffer.from("synthetic-wheel-bytes-v0.2.0");
  const baseWheel = {
    id: "demo_core",
    version: "0.2.0",
    filename: "demo_core-0.2.0-py3-none-any.whl",
    url: "https://example.com/releases/download/v0.2.0/demo_core-0.2.0-py3-none-any.whl",
    size: payload.length,
    sha256: sha256Hex(payload),
    expectedPlugins: ["demo_core", "demo_wiki"],
    expectedBootstrap: {
      module: "demo_core.installer",
      callable: "main",
      args: ["--ensure-default"],
    },
    license: "MIT",
    sourceRepo: "example/demo",
    sourceTag: "v0.2.0",
    ...wheelOverrides,
  };
  return {
    payload,
    manifest: {
      schemaVersion: 1,
      wheels: [baseWheel],
      ...overrides,
    },
  };
}

function streamFromChunks(chunks, onRead) {
  let index = 0;
  return new ReadableStream(
    {
      pull(controller) {
        if (index >= chunks.length) {
          controller.close();
          return;
        }
        const chunk = chunks[index++];
        if (onRead) onRead(index, chunk);
        controller.enqueue(chunk);
      },
    },
    { highWaterMark: 0 },
  );
}

function makeResponse(body, { status = 200, headers = {} } = {}) {
  const headerMap = new Headers(headers);
  if (body instanceof ReadableStream) {
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: headerMap,
      body,
    };
  }
  const buf = body == null ? Buffer.alloc(0) : Buffer.from(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: headerMap,
    body: streamFromChunks(buf.length > 0 ? [buf] : []),
  };
}

function createStagedTree(root, manifestData, extraFiles = {}) {
  const bundledDir = join(root, "bundled-plugins");
  const stagedDir = join(bundledDir, "_staged_user_plugins");
  const payloadDir = join(stagedDir, "__payload__");
  mkdirSync(payloadDir, { recursive: true });

  const plugins = [];
  for (const spec of manifestData.plugins) {
    const dir = join(payloadDir, spec.id);
    mkdirSync(dir, { recursive: true });
    const files = {
      "__init__.py": `# ${spec.id}\n`,
      "plugin.yaml": `name: ${spec.id}\n`,
      ...(spec.files ?? {}),
    };
    for (const [rel, content] of Object.entries(files)) {
      const full = join(dir, rel);
      mkdirSync(join(full, ".."), { recursive: true });
      writeFileSync(full, content);
    }
    const sha256 = spec.sha256 ?? computePluginTreeSha256(dir);
    plugins.push({
      id: spec.id,
      version: spec.version,
      sha256,
      source: spec.source ?? `__payload__/${spec.id}`,
    });
  }

  for (const [rel, content] of Object.entries(extraFiles)) {
    const full = join(stagedDir, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content);
  }

  const stagedManifest = {
    schemaVersion: manifestData.schemaVersion ?? 1,
    plugins,
    ...(manifestData.bootstrap !== undefined ? { bootstrap: manifestData.bootstrap } : {}),
  };
  writeFileSync(join(stagedDir, "manifest.json"), JSON.stringify(stagedManifest));
  return { bundledDir, stagedDir, stagedManifest };
}

test("real pinned-plugin-wheels.json passes strict schema validation and pins Wander Memory v0.2.0", () => {
  const manifest = loadPinnedManifest(DEFAULT_MANIFEST_PATH);
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.wheels.length, 1);
  const wheel = manifest.wheels[0];
  assert.equal(wheel.id, "wander_memory_core");
  assert.equal(wheel.version, "0.2.0");
  assert.equal(wheel.filename, "wander_memory_core-0.2.0-py3-none-any.whl");
  assert.equal(
    wheel.url,
    "https://github.com/Eynzof/Wander-Memory/releases/download/v0.2.0/wander_memory_core-0.2.0-py3-none-any.whl",
  );
  assert.equal(wheel.size, 74386);
  assert.equal(wheel.sha256, "ea8b487f06442ebb6a0bfbe60bb5d256f4adbfeb3ad48fa2104f57a3ecf32919");
  assert.deepEqual(wheel.expectedPlugins, ["wander_memory_core", "wander_wiki"]);
  assert.deepEqual(wheel.expectedBootstrap, {
    module: "wander_memory_core.installer",
    callable: "main",
    args: ["--ensure-default"],
  });
  assert.equal(wheel.license, "PolyForm-Noncommercial-1.0.0");
  assert.equal(wheel.sourceRepo, "Eynzof/Wander-Memory");
  assert.equal(wheel.sourceTag, "v0.2.0");
  assert.equal(wheel.sourceCommit, "0f4fb34b6a3905d3877444d1f2bbc0db1e6a0c49");
});

test("validatePinnedManifest rejects non-HTTPS URLs, latest URLs, credentials, bad filenames, and duplicates", () => {
  const badUrls = [
    "http://github.com/Eynzof/Wander-Memory/releases/download/v0.2.0/a.whl",
    "file:///tmp/a.whl",
    "https://github.com/Eynzof/Wander-Memory/releases/latest/download/a.whl",
    "https://github.com/Eynzof/Wander-Memory/releases/LATEST/download/a.whl",
    "https://github.com/Eynzof/Wander-Memory/releases/download/latest",
    "https://github.com/Eynzof/Wander-Memory/releases/%6catest/download/a.whl",
    "https://user:token@github.com/Eynzof/Wander-Memory/releases/download/v0.2.0/a.whl",
  ];
  for (const url of badUrls) {
    const { manifest } = makeManifest({}, { url });
    assert.throws(() => validatePinnedManifest(manifest), /url|https|latest|credential/i, url);
  }

  const badFilenames = [
    "../escape.whl",
    "sub/demo.whl",
    "sub\\demo.whl",
    ".hidden.whl",
    "demo..v1.whl",
    "demo.tar.gz",
    "demo wheel.whl",
    "",
  ];
  for (const filename of badFilenames) {
    const { manifest } = makeManifest({}, { filename });
    assert.throws(() => validatePinnedManifest(manifest), /filename/i, filename);
  }

  assert.throws(() => validatePinnedManifest(makeManifest({}, { size: 0 }).manifest), /size/i);
  assert.throws(() => validatePinnedManifest(makeManifest({}, { size: -5 }).manifest), /size/i);
  assert.throws(() => validatePinnedManifest(makeManifest({}, { size: 1.5 }).manifest), /size/i);
  assert.throws(() => validatePinnedManifest(makeManifest({}, { sha256: "ABC".repeat(21) + "D" }).manifest), /sha256/i);
  assert.throws(() => validatePinnedManifest(makeManifest({}, { sha256: "deadbeef" }).manifest), /sha256/i);
  assert.throws(() => validatePinnedManifest(makeManifest({ schemaVersion: 2 }).manifest), /schemaVersion/i);
  assert.throws(() => validatePinnedManifest(makeManifest({ wheels: [] }).manifest), /wheels/i);

  const first = makeManifest({}, {
    id: "alpha",
    filename: "alpha-1.0.whl",
    expectedPlugins: ["alpha"],
    expectedBootstrap: undefined,
  }).manifest.wheels[0];
  const dupId = { ...first, filename: "beta-1.0.whl", expectedPlugins: ["beta"] };
  assert.throws(() => validatePinnedManifest({ schemaVersion: 1, wheels: [first, dupId] }), /duplicate.*id/i);

  const dupFile = { ...first, id: "beta", filename: "ALPHA-1.0.whl", expectedPlugins: ["beta"] };
  assert.throws(() => validatePinnedManifest({ schemaVersion: 1, wheels: [first, dupFile] }), /duplicate.*filename/i);

  const dupPlugin = { ...first, id: "beta", filename: "beta-1.0.whl", expectedPlugins: ["alpha"] };
  assert.throws(() => validatePinnedManifest({ schemaVersion: 1, wheels: [first, dupPlugin] }), /duplicate.*plugin/i);

  const badBootstrap = makeManifest({}, {
    expectedBootstrap: { module: "other.installer", callable: "main", args: ["--ensure-default"] },
  }).manifest;
  assert.throws(() => validatePinnedManifest(badBootstrap), /bootstrap/i);
});

test("fetchPinnedPluginWheels downloads anonymously across HTTPS redirects and verifies exact size and sha256", async (t) => {
  const dir = makeTempDir(t);
  const outDir = join(dir, "wheels");
  const { payload, manifest } = makeManifest();
  const calls = [];

  const fetchImpl = async (url, init) => {
    calls.push({ url, headers: new Headers(init?.headers), credentials: init?.credentials, redirect: init?.redirect });
    if (calls.length === 1) {
      return makeResponse(null, {
        status: 302,
        headers: { location: "https://objects.example.com/cdn/demo_core-0.2.0-py3-none-any.whl" },
      });
    }
    return makeResponse(streamFromChunks([payload.subarray(0, 10), payload.subarray(10)]), {
      status: 200,
      headers: { "content-length": String(payload.length) },
    });
  };

  const results = await fetchPinnedPluginWheels({
    manifest,
    outDir,
    fetchImpl,
    retryDelaysMs: [1, 2],
    logger: { log() {}, warn() {} },
  });

  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.equal(call.headers.get("authorization"), null);
    assert.equal(call.credentials, "omit");
    assert.equal(call.redirect, "manual");
  }
  assert.equal(results.length, 1);
  assert.equal(results[0].status, "downloaded");
  assert.equal(results[0].size, payload.length);
  assert.equal(results[0].sha256, sha256Hex(payload));

  const dest = join(outDir, manifest.wheels[0].filename);
  assert.deepEqual(readFileSync(dest), payload);
  assert.deepEqual(readdirSync(outDir), [manifest.wheels[0].filename]);
});

test("fetchPinnedPluginWheels rejects HTTPS-to-HTTP redirect downgrade", async (t) => {
  const dir = makeTempDir(t);
  const outDir = join(dir, "wheels");
  const { manifest } = makeManifest();

  const fetchImpl = async () => makeResponse(null, {
    status: 302,
    headers: { location: "http://insecure.example.com/demo_core-0.2.0-py3-none-any.whl" },
  });

  await assert.rejects(
    () => fetchPinnedPluginWheels({ manifest, outDir, fetchImpl, retryDelaysMs: [1], logger: { log() {}, warn() {} } }),
    /https/i,
  );
  assert.deepEqual(readdirSync(outDir), []);
});

test("fetchPinnedPluginWheels fails closed on sha256 mismatch with no leftover files", async (t) => {
  const dir = makeTempDir(t);
  const outDir = join(dir, "wheels");
  const { payload, manifest } = makeManifest();
  const wrongBytes = Buffer.alloc(payload.length, 0x78);
  let attempts = 0;

  const fetchImpl = async () => {
    attempts += 1;
    return makeResponse(wrongBytes, { status: 200 });
  };

  await assert.rejects(
    () => fetchPinnedPluginWheels({ manifest, outDir, fetchImpl, retryDelaysMs: [1, 2], logger: { log() {}, warn() {} } }),
    /sha256 mismatch/i,
  );
  assert.equal(attempts, 1, "integrity mismatch must fail immediately without retrying");
  assert.deepEqual(readdirSync(outDir), []);
});

test("fetchPinnedPluginWheels aborts streaming as soon as bytes exceed expectedSize", async (t) => {
  const dir = makeTempDir(t);
  const outDir = join(dir, "wheels");
  const { payload, manifest } = makeManifest();
  let chunksRead = 0;

  const fetchImpl = async () => makeResponse(
    streamFromChunks(
      [
        Buffer.alloc(payload.length, 0x61),
        Buffer.from("overflow"),
        Buffer.alloc(1024 * 1024, 0x62),
      ],
      (idx) => {
        chunksRead = idx;
      },
    ),
    { status: 200 },
  );

  await assert.rejects(
    () => fetchPinnedPluginWheels({ manifest, outDir, fetchImpl, retryDelaysMs: [1], logger: { log() {}, warn() {} } }),
    /exceeded expected size/i,
  );
  assert.equal(chunksRead, 2, "must stop reading immediately upon exceeding expected size");
  assert.deepEqual(readdirSync(outDir), []);
});

test("fetchPinnedPluginWheels fails closed on truncated response and oversized Content-Length", async (t) => {
  const dir = makeTempDir(t);
  const outDir = join(dir, "wheels");
  const { payload, manifest } = makeManifest();

  await assert.rejects(
    () => fetchPinnedPluginWheels({
      manifest,
      outDir,
      fetchImpl: async () => makeResponse(payload.subarray(0, payload.length - 1), { status: 200 }),
      retryDelaysMs: [1],
      logger: { log() {}, warn() {} },
    }),
    /size mismatch/i,
  );
  assert.deepEqual(readdirSync(outDir), []);

  let bodyRead = false;
  await assert.rejects(
    () => fetchPinnedPluginWheels({
      manifest,
      outDir,
      fetchImpl: async () => makeResponse(
        streamFromChunks([payload], () => {
          bodyRead = true;
        }),
        { status: 200, headers: { "content-length": String(payload.length + 1) } },
      ),
      retryDelaysMs: [1],
      logger: { log() {}, warn() {} },
    }),
    /content-length.*exceeds/i,
  );
  assert.equal(bodyRead, false);
  assert.deepEqual(readdirSync(outDir), []);
});

test("fetchPinnedPluginWheels retries network errors, 429, and 5xx, but fails immediately on 404", async (t) => {
  const dir = makeTempDir(t);
  const outDir = join(dir, "wheels");
  const { payload, manifest } = makeManifest();
  const delays = [];
  let attempt = 0;

  const fetchImpl = async () => {
    attempt += 1;
    if (attempt === 1) throw new TypeError("socket hang up");
    if (attempt === 2) return makeResponse("rate limited", { status: 429 });
    if (attempt === 3) return makeResponse("bad gateway", { status: 502 });
    return makeResponse(payload, { status: 200 });
  };

  const results = await fetchPinnedPluginWheels({
    manifest,
    outDir,
    fetchImpl,
    retryDelaysMs: [10, 20, 40],
    sleepImpl: async (ms) => {
      delays.push(ms);
    },
    logger: { log() {}, warn() {} },
  });
  assert.equal(attempt, 4);
  assert.deepEqual(delays, [10, 20, 40]);
  assert.equal(results[0].status, "downloaded");

  const outDir404 = join(dir, "wheels-404");
  let calls404 = 0;
  await assert.rejects(
    () => fetchPinnedPluginWheels({
      manifest,
      outDir: outDir404,
      fetchImpl: async () => {
        calls404 += 1;
        return makeResponse("not found", { status: 404 });
      },
      retryDelaysMs: [10, 20, 40],
      sleepImpl: async () => {},
      logger: { log() {}, warn() {} },
    }),
    /HTTP 404/,
  );
  assert.equal(calls404, 1, "404 must not be retried");

  // Stalled request times out and retries up to budget before failing closed.
  const outDirTimeout = join(dir, "wheels-timeout");
  let timeoutCalls = 0;
  await assert.rejects(
    () => fetchPinnedPluginWheels({
      manifest,
      outDir: outDirTimeout,
      timeoutMs: 25,
      retryDelaysMs: [1],
      sleepImpl: async () => {},
      fetchImpl: (_url, init) => new Promise((_resolve, reject) => {
        timeoutCalls += 1;
        init.signal.addEventListener("abort", () => {
          const abortErr = new Error("Aborted");
          abortErr.name = "AbortError";
          reject(abortErr);
        });
      }),
      logger: { log() {}, warn() {} },
    }),
    /timed out/i,
  );
  assert.equal(timeoutCalls, 2);
  assert.deepEqual(readdirSync(outDirTimeout), []);
});

test("fetchPinnedPluginWheels reuses verified cached wheel, cleans and re-fetches tampered cache, and refuses symlinks", async (t) => {
  const dir = makeTempDir(t);
  const outDir = join(dir, "wheels");
  mkdirSync(outDir, { recursive: true });
  const { payload, manifest } = makeManifest();
  const dest = join(outDir, manifest.wheels[0].filename);

  // 1. Valid cache reused without calling fetchImpl.
  writeFileSync(dest, payload);
  let fetchCalls = 0;
  const cachedResult = await fetchPinnedPluginWheels({
    manifest,
    outDir,
    fetchImpl: async () => {
      fetchCalls += 1;
      throw new Error("should not fetch valid cache");
    },
    logger: { log() {}, warn() {} },
  });
  assert.equal(fetchCalls, 0);
  assert.equal(cachedResult[0].status, "cached");

  // 2. Tampered regular file is discarded and re-downloaded cleanly.
  writeFileSync(dest, Buffer.from("tampered-bytes"));
  const redownloaded = await fetchPinnedPluginWheels({
    manifest,
    outDir,
    fetchImpl: async () => {
      fetchCalls += 1;
      return makeResponse(payload, { status: 200 });
    },
    retryDelaysMs: [1],
    logger: { log() {}, warn() {} },
  });
  assert.equal(fetchCalls, 1);
  assert.equal(redownloaded[0].status, "downloaded");
  assert.deepEqual(readFileSync(dest), payload);

  // 3. Tampered regular file is removed even when the subsequent re-download fails.
  writeFileSync(dest, Buffer.from("tampered-again"));
  await assert.rejects(
    () => fetchPinnedPluginWheels({
      manifest,
      outDir,
      fetchImpl: async () => makeResponse("not found", { status: 404 }),
      retryDelaysMs: [1],
      logger: { log() {}, warn() {} },
    }),
    /HTTP 404/,
  );
  assert.equal(existsSync(dest), false, "tampered cached wheel must not remain on disk");

  // 4. Symlink target is rejected immediately without modifying target or fetching.
  const externalFile = join(dir, "real.whl");
  writeFileSync(externalFile, payload);
  symlinkSync(externalFile, dest);
  let symlinkFetchCalls = 0;
  await assert.rejects(
    () => fetchPinnedPluginWheels({
      manifest,
      outDir,
      fetchImpl: async () => {
        symlinkFetchCalls += 1;
        return makeResponse(payload, { status: 200 });
      },
      logger: { log() {}, warn() {} },
    }),
    /symlink/i,
  );
  assert.equal(symlinkFetchCalls, 0);
  assert.ok(lstatSync(dest).isSymbolicLink());

  // 5. Unexpected extra wheel in output directory is rejected.
  rmSync(dest);
  writeFileSync(join(outDir, "rogue-1.0.whl"), "rogue");
  await assert.rejects(
    () => fetchPinnedPluginWheels({
      manifest,
      outDir,
      fetchImpl: async () => makeResponse(payload, { status: 200 }),
      logger: { log() {}, warn() {} },
    }),
    /unexpected wheel/i,
  );
});

test("verifyStagedPlugins passes valid staged tree and fails closed on missing plugin, wrong version, bad bootstrap, or modified payload", (t) => {
  const { manifest } = makeManifest();

  const okRoot = makeTempDir(t);
  const { bundledDir } = createStagedTree(okRoot, {
    plugins: [
      { id: "demo_core", version: "0.2.0", files: { "installer.py": "def main(): pass\n" } },
      { id: "demo_wiki", version: "0.2.0" },
    ],
    bootstrap: { module: "demo_core.installer", callable: "main", args: ["--ensure-default"] },
  });
  const verified = verifyStagedPlugins({ manifest, bundledPluginsDir: bundledDir });
  assert.deepEqual(verified.plugins.map((p) => p.id), ["demo_core", "demo_wiki"]);

  // Missing expected plugin
  const missingPluginRoot = makeTempDir(t);
  const missingPlugin = createStagedTree(missingPluginRoot, {
    plugins: [{ id: "demo_core", version: "0.2.0", files: { "installer.py": "def main(): pass\n" } }],
    bootstrap: { module: "demo_core.installer", callable: "main", args: ["--ensure-default"] },
  });
  assert.throws(
    () => verifyStagedPlugins({ manifest, bundledPluginsDir: missingPlugin.bundledDir }),
    /missing expected plugin.*demo_wiki/i,
  );

  // Wrong version
  const wrongVersionRoot = makeTempDir(t);
  const wrongVersion = createStagedTree(wrongVersionRoot, {
    plugins: [
      { id: "demo_core", version: "0.1.9", files: { "installer.py": "def main(): pass\n" } },
      { id: "demo_wiki", version: "0.2.0" },
    ],
    bootstrap: { module: "demo_core.installer", callable: "main", args: ["--ensure-default"] },
  });
  assert.throws(
    () => verifyStagedPlugins({ manifest, bundledPluginsDir: wrongVersion.bundledDir }),
    /version mismatch/i,
  );

  // Wrong bootstrap callable / missing bootstrap
  const wrongBootstrapRoot = makeTempDir(t);
  const wrongBootstrap = createStagedTree(wrongBootstrapRoot, {
    plugins: [
      { id: "demo_core", version: "0.2.0", files: { "installer.py": "def main(): pass\n" } },
      { id: "demo_wiki", version: "0.2.0" },
    ],
    bootstrap: { module: "demo_core.installer", callable: "wrong", args: ["--ensure-default"] },
  });
  assert.throws(
    () => verifyStagedPlugins({ manifest, bundledPluginsDir: wrongBootstrap.bundledDir }),
    /bootstrap/i,
  );

  // Empty sha256
  const emptyShaRoot = makeTempDir(t);
  const emptySha = createStagedTree(emptyShaRoot, {
    plugins: [
      { id: "demo_core", version: "0.2.0", sha256: "", files: { "installer.py": "def main(): pass\n" } },
      { id: "demo_wiki", version: "0.2.0" },
    ],
    bootstrap: { module: "demo_core.installer", callable: "main", args: ["--ensure-default"] },
  });
  assert.throws(
    () => verifyStagedPlugins({ manifest, bundledPluginsDir: emptySha.bundledDir }),
    /sha256/i,
  );

  // Tampered file inside __payload__
  writeFileSync(join(bundledDir, "_staged_user_plugins", "__payload__", "demo_wiki", "__init__.py"), "# mutated\n");
  assert.throws(
    () => verifyStagedPlugins({ manifest, bundledPluginsDir: bundledDir }),
    /digest mismatch/i,
  );

  // Missing bootstrap module file
  const missingBootstrapFileRoot = makeTempDir(t);
  const missingBootstrapFile = createStagedTree(missingBootstrapFileRoot, {
    plugins: [
      { id: "demo_core", version: "0.2.0" },
      { id: "demo_wiki", version: "0.2.0" },
    ],
    bootstrap: { module: "demo_core.installer", callable: "main", args: ["--ensure-default"] },
  });
  assert.throws(
    () => verifyStagedPlugins({ manifest, bundledPluginsDir: missingBootstrapFile.bundledDir }),
    /bootstrap module file/i,
  );
});

test("CLI --verify-staged and argument guards work end to end", (t) => {
  const dir = makeTempDir(t);
  const { manifest } = makeManifest();
  const manifestPath = join(dir, "pinned.json");
  writeFileSync(manifestPath, JSON.stringify(manifest));

  const { bundledDir } = createStagedTree(dir, {
    plugins: [
      { id: "demo_core", version: "0.2.0", files: { "installer.py": "def main(): pass\n" } },
      { id: "demo_wiki", version: "0.2.0" },
    ],
    bootstrap: { module: "demo_core.installer", callable: "main", args: ["--ensure-default"] },
  });

  const ok = spawnSync(
    process.execPath,
    [scriptPath, "--manifest", manifestPath, "--verify-staged", bundledDir],
    { encoding: "utf8" },
  );
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /verified staged plugins/i);

  const missingArgs = spawnSync(process.execPath, [scriptPath], { encoding: "utf8" });
  assert.notEqual(missingArgs.status, 0);

  const help = spawnSync(process.execPath, [scriptPath, "--help"], { encoding: "utf8" });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--verify-staged/);

  const symlinkScript = join(dir, "cli-alias.mjs");
  symlinkSync(scriptPath, symlinkScript);
  const helpViaSymlink = spawnSync(process.execPath, [symlinkScript, "--help"], { encoding: "utf8" });
  assert.equal(helpViaSymlink.status, 0);
  assert.match(helpViaSymlink.stdout, /--verify-staged/);
});

test("QA and release workflows wire pinned plugin wheel fetch, staging, and staged verification", () => {
  const qa = readFileSync(join(repoRoot, ".github/workflows/qa-desktop-candidate.yml"), "utf8");
  const release = readFileSync(join(repoRoot, ".github/workflows/release-desktop.yml"), "utf8");

  for (const [name, content] of [
    ["qa-desktop-candidate.yml", qa],
    ["release-desktop.yml", release],
  ]) {
    assert.match(
      content,
      /uses:\s*actions\/setup-python@v5/,
      `${name} must configure Python on Windows runners for wheel staging`,
    );
    assert.match(
      content,
      /node scripts\/fetch-pinned-plugin-wheels\.mjs --out "\$RUNNER_TEMP\/pinned-plugin-wheels"/,
      `${name} must fetch pinned plugin wheels into $RUNNER_TEMP/pinned-plugin-wheels`,
    );
    assert.match(
      content,
      /node scripts\/stage-bundled-plugins\.mjs --source hermes-agent-cn-source --extra-plugin-wheels "\$RUNNER_TEMP\/pinned-plugin-wheels"/,
      `${name} must pass --extra-plugin-wheels to stage-bundled-plugins.mjs`,
    );
    assert.match(
      content,
      /node scripts\/fetch-pinned-plugin-wheels\.mjs --verify-staged static\/bundled-plugins/,
      `${name} must verify staged plugins after staging`,
    );
  }

  // release-desktop.yml must preserve recovery_source_sha builds without --extra-plugin-wheels.
  assert.match(
    release,
    /if \[\[ -z "\$RECOVERY_SOURCE_SHA" \]\]; then[\s\S]*?fetch-pinned-plugin-wheels\.mjs --out[\s\S]*?stage-bundled-plugins\.mjs --source hermes-agent-cn-source --extra-plugin-wheels[\s\S]*?fetch-pinned-plugin-wheels\.mjs --verify-staged static\/bundled-plugins[\s\S]*?else[\s\S]*?node scripts\/stage-bundled-plugins\.mjs --source hermes-agent-cn-source[\s\S]*?fi/,
    "release-desktop.yml must guard pinned wheel staging against recovery_source_sha mode",
  );
});
