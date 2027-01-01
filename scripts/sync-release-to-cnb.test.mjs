import test from "node:test";
import { createHash } from "node:crypto";
import { buffer } from "node:stream/consumers";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs, syncReleaseToCnb, validateOptions } from "./sync-release-to-cnb.mjs";

test("syncReleaseToCnb creates release, uploads new assets without sending auth to storage PUT, verifies HEAD, and skips existing assets", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "hermes-cnb-sync-test-"));
  try {
    const bytesA = Buffer.from("installer-payload-bytes");
    const bytesB = Buffer.from("already-synced-bytes");
    writeFileSync(path.join(dir, "Hermes_1.0.7_aarch64.dmg"), bytesA);
    writeFileSync(path.join(dir, "existing.zip"), bytesB);

    const calls = [];
    const uploadedLengths = new Map();

    const fetchImpl = async (url, init = {}) => {
      const target = String(url);
      const method = init.method || "GET";
      calls.push({ url: target, method, headers: init.headers || {} });

      // 1. Lookup existing release -> 404
      if (method === "GET" && target.endsWith("/-/releases/tags/v1.0.7")) {
        return new Response("not found", { status: 404 });
      }
      // 2. Create release -> 201 (with existing.zip already present to test idempotent skip)
      if (method === "POST" && target.endsWith("/-/releases")) {
        const body = JSON.parse(init.body);
        assert.equal(body.tag_name, "v1.0.7");
        assert.equal(body.make_latest, "false");
        assert.equal(body.draft, false);
        return new Response(
          JSON.stringify({ id: "rel-42", tag_name: "v1.0.7", assets: [{ name: "existing.zip" }] }),
          { status: 201, headers: { "content-type": "application/json" } },
        );
      }
      // 3. Request pre-signed asset-upload-url
      if (method === "POST" && target.endsWith("/-/releases/rel-42/asset-upload-url")) {
        const body = JSON.parse(init.body);
        assert.equal(body.asset_name, "Hermes_1.0.7_aarch64.dmg");
        assert.equal(body.size, bytesA.length);
        assert.equal(body.ttl, 30);
        return new Response(
          JSON.stringify({
            upload_url: "https://storage.cnb.cool/presigned-put-target",
            verify_url: "https://api.cnb.cool/hermesagent-cn-releases/desktop/-/releases/rel-42/asset-upload-confirmation/tok123/path",
            expires_in_sec: 600,
          }),
          { status: 201, headers: { "content-type": "application/json" } },
        );
      }
      // 4. PUT binary directly to object storage (MUST NOT carry Authorization header!)
      if (method === "PUT" && target === "https://storage.cnb.cool/presigned-put-target") {
        assert.equal(init.headers.Authorization, undefined);
        assert.equal(init.headers.authorization, undefined);
        assert.equal(init.duplex, "half");
        const bytes = await buffer(init.body);
        assert.deepEqual(bytes, bytesA);
        uploadedLengths.set("Hermes_1.0.7_aarch64.dmg", bytes.length);
        return new Response(null, { status: 200 });
      }
      // 5. POST confirmation with Bearer token and ttl query param
      if (method === "POST" && target.includes("/asset-upload-confirmation/tok123/path")) {
        assert.equal(init.headers.Authorization, "Bearer test-cnb-token");
        assert.match(target, /[?&]ttl=30$/);
        return new Response(null, { status: 200 });
      }
      // 6. Post-upload public HEAD verification
      if (method === "HEAD" && target.endsWith("/-/releases/download/v1.0.7/Hermes_1.0.7_aarch64.dmg")) {
        return new Response(null, {
          status: 200,
          headers: { "content-length": String(uploadedLengths.get("Hermes_1.0.7_aarch64.dmg")) },
        });
      }
      throw new Error(`Unexpected fetch: ${method} ${target}`);
    };

    const opts = parseArgs([
      "--cnb-repo", "hermesagent-cn-releases/desktop",
      "--tag", "v1.0.7",
      "--ttl", "30",
      "--prerelease",
      "--assets-dir", dir,
    ]);
    const summary = await syncReleaseToCnb(opts, "test-cnb-token", { fetchImpl });
    assert.equal(summary.releaseId, "rel-42");
    assert.deepEqual(summary.skipped, ["existing.zip"]);
    assert.equal(summary.uploaded.length, 1);
    assert.equal(summary.uploaded[0].assetName, "Hermes_1.0.7_aarch64.dmg");
    assert.equal(summary.uploaded[0].size, bytesA.length);
    assert.equal(summary.uploaded[0].sha256, createHash("sha256").update(bytesA).digest("hex"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CNB transfers at most four assets, verifies each HEAD and drains active uploads on failure", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "hermes-cnb-concurrency-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const names = Array.from({ length: 9 }, (_, index) => `file-${index}.zip`);
  for (const name of names) writeFileSync(path.join(dir, name), name);
  const opts = parseArgs(["--cnb-repo", "example/desktop", "--tag", "v1.0.7", "--assets-dir", dir]);
  let active = 0;
  let peak = 0;
  let fail = false;
  const started = [];
  const checked = [];
  const fetchImpl = async (url, init) => {
    if (init.method === "GET") return Response.json({ id: "rel", assets: [{ name: names[8] }] });
    if (url.endsWith("/asset-upload-url")) {
      const { asset_name: name } = JSON.parse(init.body);
      started.push(name);
      peak = Math.max(peak, ++active);
      return Response.json({ upload_url: `https://storage.example/${name}`, verify_url: `https://api.example/${name}` });
    }
    const name = path.basename(url);
    if (init.method === "PUT") {
      if (fail && name === names[0]) {
        active--;
        return new Response("failed", { status: 500 });
      }
      assert.equal((await buffer(init.body)).toString(), name);
      if (name === names[0]) await new Promise((resolve) => setImmediate(resolve));
    }
    if (init.method === "HEAD") {
      checked.push(name);
      active--;
      return new Response(null, { headers: { "Content-Length": String(name.length) } });
    }
    return new Response(null);
  };
  const summary = await syncReleaseToCnb(opts, "test", { fetchImpl });
  assert.equal(peak, 4);
  assert.deepEqual(summary.uploaded.map(({ assetName }) => assetName), names.slice(0, 8));
  assert.deepEqual(summary.skipped, names.slice(8));
  assert.deepEqual(checked.sort(), names.slice(0, 8));
  fail = true;
  started.length = 0;
  await assert.rejects(syncReleaseToCnb(opts, "test", { fetchImpl }), /asset PUT failed/);
  assert.equal(active, 0);
  assert.deepEqual(started, names.slice(0, 4));
});

test("validateOptions rejects missing token, invalid repo slugs, out-of-range ttl, and invalid tags", () => {
  const base = parseArgs(["--cnb-repo", "hermesagent-cn-releases/desktop", "--tag", "v1.0.7", "--assets-dir", "/tmp"]);
  assert.throws(() => validateOptions(base, ""), /CNB_RELEASE_TOKEN/);
  assert.throws(() => validateOptions({ ...base, cnbRepo: "../evil" }, "tok"), /Invalid CNB repo/);
  assert.throws(() => validateOptions({ ...base, tag: "latest" }, "tok"), /Invalid release tag/);
  assert.throws(() => validateOptions({ ...base, ttl: 181 }, "tok"), /ttl/);
  assert.throws(() => validateOptions({ ...base, cnbApiBase: "http://api.cnb.cool" }, "tok"), /HTTPS/);
});

test("syncReleaseToCnb patches existing CNB release metadata from --body-file or GitHub Release in --metadata-only mode", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "hermes-cnb-meta-test-"));
  try {
    const notesPath = path.join(dir, "v1.0.8.md");
    writeFileSync(notesPath, "# Hermes Agent 中文社区桌面版 v1.0.8\n\n## 核心亮点\n- 全新三栏工作台\n");

    const patchedPayloads = [];
    const fetchImpl = async (url, init = {}) => {
      const target = String(url);
      const method = init.method || "GET";
      if (method === "GET" && target.endsWith("/-/releases/tags/v1.0.8")) {
        return new Response(
          JSON.stringify({ id: "rel-88", tag_name: "v1.0.8", name: "v1.0.8", body: "Mirrored signed release v1.0.8.", assets: [] }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (method === "PATCH" && target.endsWith("/-/releases/rel-88")) {
        assert.equal(init.headers.Authorization, "Bearer test-cnb-token");
        patchedPayloads.push(JSON.parse(init.body));
        return new Response(JSON.stringify({ id: "rel-88" }), { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${method} ${target}`);
    };

    const opts = parseArgs([
      "--cnb-repo", "hermesagent-cn/Hermes-CN-Desktop",
      "--tag", "v1.0.8",
      "--name", "Hermes Agent 中文社区桌面版 v1.0.8",
      "--body-file", notesPath,
      "--metadata-only",
    ]);
    const res = await syncReleaseToCnb(opts, "test-cnb-token", { fetchImpl });
    assert.equal(res.releaseId, "rel-88");
    assert.equal(res.metadataUpdated, true);
    assert.equal(res.uploaded.length, 0);
    assert.equal(patchedPayloads.length, 1);
    assert.equal(patchedPayloads[0].name, "Hermes Agent 中文社区桌面版 v1.0.8");
    assert.match(patchedPayloads[0].body, /全新三栏工作台/);

    // Inherit metadata from GitHub Release when --github-repo is provided
    const ghOpts = parseArgs([
      "--cnb-repo", "hermesagent-cn/Hermes-CN-Desktop",
      "--github-repo", "Eynzof/Hermes-CN-Desktop",
      "--tag", "v1.0.8",
      "--metadata-only",
    ]);
    const ghRes = await syncReleaseToCnb(ghOpts, "test-cnb-token", {
      fetchImpl,
      fetchGithubMeta: () => ({
        name: "Hermes Agent 中文社区桌面版 v1.0.8",
        body: "## 核心亮点\n- 来自 GitHub Release 的正式说明",
      }),
    });
    assert.equal(ghRes.metadataUpdated, true);
    assert.equal(patchedPayloads.length, 2);
    assert.match(patchedPayloads[1].body, /来自 GitHub Release 的正式说明/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
