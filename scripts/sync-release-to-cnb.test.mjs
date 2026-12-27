import test from "node:test";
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
        uploadedLengths.set("Hermes_1.0.7_aarch64.dmg", init.body.length);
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
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("validateOptions rejects missing token, invalid repo slugs, out-of-range ttl, and invalid tags", () => {
  const base = parseArgs(["--cnb-repo", "hermesagent-cn-releases/desktop", "--tag", "v1.0.7", "--assets-dir", "/tmp"]);
  assert.throws(() => validateOptions(base, ""), /CNB_RELEASE_TOKEN/);
  assert.throws(() => validateOptions({ ...base, cnbRepo: "../evil" }, "tok"), /Invalid CNB repo/);
  assert.throws(() => validateOptions({ ...base, tag: "latest" }, "tok"), /Invalid release tag/);
  assert.throws(() => validateOptions({ ...base, ttl: 181 }, "tok"), /ttl/);
  assert.throws(() => validateOptions({ ...base, cnbApiBase: "http://api.cnb.cool" }, "tok"), /HTTPS/);
});
