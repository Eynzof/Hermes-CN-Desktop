import assert from "node:assert/strict";
import test from "node:test";
import { parseArgs, validateOptions, verifyCnbMirror } from "./verify-cnb-mirror.mjs";

test("verifyCnbMirror passes end-to-end when CNB 302, Range 206, ?upstream=github, and metadata all behave", async () => {
  const cnbTarget = "https://cnb.cool/hermesagent-cn/Hermes-CN-Desktop/-/releases/download/v1.0.8/app.dmg";
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const target = String(url);
    calls.push({ url: target, method: init.method || "GET", redirect: init.redirect });
    if (target.endsWith("/health")) {
      return new Response(JSON.stringify({ ok: true, cnbMirrorEnabled: true }), { status: 200 });
    }
    if (target.includes("?upstream=github")) {
      return new Response(null, { status: 200, headers: { "x-mirror-upstream": "github" } });
    }
    if (target.endsWith("/release-record.json")) {
      return new Response(null, { status: 200, headers: { "x-mirror-upstream": "github" } });
    }
    if (target.startsWith("https://cnb.cool/") && init.method === "HEAD") {
      return new Response(null, { status: 200, headers: { "content-length": "262010248" } });
    }
    if (init.method === "HEAD" && init.redirect === "manual") {
      return new Response(null, {
        status: 302,
        headers: {
          location: cnbTarget,
          "x-mirror-upstream": "cnb",
          "cache-control": "public, max-age=300, s-maxage=300",
        },
      });
    }
    if (init.method === "GET" && init.redirect === "follow") {
      assert.equal(init.headers?.Range, "bytes=0-1023");
      return new Response(new Uint8Array(1024), {
        status: 206,
        headers: { "content-range": "bytes 0-1023/262010248" },
      });
    }
    throw new Error(`Unexpected call: ${init.method} ${target}`);
  };

  const opts = parseArgs([
    "--mirror-origin",
    "https://hot-update-download-staging.hermesagent.org.cn/",
    "--tag",
    "v1.0.8",
    "--binary-asset",
    "app.dmg",
    "--meta-asset",
    "release-record.json",
  ]);
  const result = await verifyCnbMirror(opts, { fetchImpl });
  assert.equal(result.health.cnbMirrorEnabled, true);
  assert.equal(result.binaryFirstHop.status, 302);
  assert.equal(result.cnbHead.contentLength, 262010248);
  assert.equal(result.rangeCheck.bytes, 1024);
  assert.equal(result.githubBypass.upstream, "github");
  assert.equal(result.metaCheck.status, 200);
  assert.equal(calls.length, 6);
});

test("verifyCnbMirror rejects stale edge cache HIT or untrusted redirect location when expectCnb=true", async () => {
  const opts = parseArgs([
    "--mirror-origin",
    "https://hot-update-download.hermesagent.org.cn",
    "--tag",
    "v1.0.6",
    "--binary-asset",
    "app.dmg",
    "--skip-health",
  ]);

  await assert.rejects(
    verifyCnbMirror(opts, {
      fetchImpl: async () =>
        new Response(null, {
          status: 200,
          headers: { "x-mirror-upstream": "github", "cf-cache-status": "HIT" },
        }),
    }),
    /Expected 302 CNB redirect.*cf-cache-status=HIT/,
  );

  await assert.rejects(
    verifyCnbMirror(opts, {
      fetchImpl: async () =>
        new Response(null, {
          status: 302,
          headers: { "x-mirror-upstream": "cnb", location: "https://evil.example/app.dmg" },
        }),
    }),
    /cnb\.cool/,
  );
});

test("validateOptions rejects non-HTTPS mirror origin and missing required flags", () => {
  assert.throws(
    () =>
      validateOptions(
        parseArgs(["--mirror-origin", "http://mirror.example", "--tag", "v1.0.8", "--binary-asset", "a.dmg"]),
      ),
    /HTTPS/,
  );
  assert.throws(() => validateOptions(parseArgs(["--mirror-origin", "https://mirror.example"])), /--tag/);
});
