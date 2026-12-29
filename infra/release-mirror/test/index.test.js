import test from "node:test";
import assert from "node:assert/strict";
import worker, {
  cnbAssetUrl,
  githubAssetUrl,
  isBinaryAsset,
  MAX_ASSET_BYTES,
  parseMirrorRoute,
  responseSize,
  stagingFaultResponse,
} from "../src/index.js";

test("accepts only version tags and a single safe asset segment", () => {
  assert.deepEqual(parseMirrorRoute("/v0.8.1/Hermes_0.8.1_x64.nsis.zip"), {
    tag: "v0.8.1",
    asset: "Hermes_0.8.1_x64.nsis.zip",
    immutable: true,
  });
  assert.equal(parseMirrorRoute("/v0.8.1/a/b.zip"), null);
  assert.equal(parseMirrorRoute("/main/file.zip"), null);
  assert.equal(parseMirrorRoute("/v0.8.1/asset+build.zip"), null);
  assert.equal(parseMirrorRoute("/v0.8.1/https%3A%2F%2Fevil.example"), null);
});

test("builds only the fixed GitHub repository URL", () => {
  assert.equal(
    githubAssetUrl({ tag: "v0.8.1", asset: "asset.zip" }),
    "https://github.com/Eynzof/Hermes-CN-Desktop/releases/download/v0.8.1/asset.zip",
  );
});

test("runtime tags route signed manifests and archives to the fixed Core repository", () => {
  for (const asset of ["stable-darwin-arm64.json", "hermes-agent-cn-runtime-darwin-arm64.zip"]) {
    const route = parseMirrorRoute(`/runtime-v0.21.0-cn.14/${asset}`);
    assert.deepEqual(route, { tag: "runtime-v0.21.0-cn.14", asset, immutable: true });
    assert.equal(
      githubAssetUrl(route),
      `https://github.com/Eynzof/Hermes-CN-Core/releases/download/runtime-v0.21.0-cn.14/${asset}`,
    );
  }
  assert.equal(parseMirrorRoute("/runtime-latest/stable-darwin-arm64.json"), null);
  assert.equal(parseMirrorRoute("/runtime-v0.21.0-cn.14/../secret"), null);
  assert.equal(parseMirrorRoute("/other-v0.21.0-cn.14/asset.zip"), null);
});

test("ui tags route signed UI manifests and bundles to the fixed Desktop repository", () => {
  for (const asset of ["prototype-darwin-arm64.json", "hermes-desktop-ui-1.0.7-qa.1.zip"]) {
    const route = parseMirrorRoute(`/ui-v1.0.7-qa.1/${asset}`);
    assert.deepEqual(route, { tag: "ui-v1.0.7-qa.1", asset, immutable: true });
    assert.equal(
      githubAssetUrl(route),
      `https://github.com/Eynzof/Hermes-CN-Desktop/releases/download/ui-v1.0.7-qa.1/${asset}`,
    );
  }
  assert.equal(parseMirrorRoute("/ui-latest/prototype-darwin-arm64.json"), null);
});

test("reads full object size from a range response", () => {
  assert.equal(responseSize(new Headers({ "content-range": "bytes 0-99/12345" })), 12345);
  assert.equal(responseSize(new Headers({ "content-length": "99" })), 99);
});

test("never forwards Range or cache validators to the GitHub origin", async () => {
  const originalFetch = globalThis.fetch;
  const observed = [];
  globalThis.fetch = async (url, init) => {
    observed.push({ url, init });
    return init.method === "HEAD"
      ? new Response(null, { headers: { "content-length": "15" } })
      : new Response("complete-object", { headers: { "content-length": "15" } });
  };
  try {
    const response = await worker.fetch(
      new Request("https://mirror.example/v0.8.1/asset.zip", {
        headers: { range: "bytes=0-4", "if-none-match": "stale-etag" },
      }),
      { ENVIRONMENT: "test" },
    );
    assert.equal(observed.length, 2);
    for (const call of observed) {
      assert.equal(call.init.headers.get("range"), null);
      assert.equal(call.init.headers.get("if-none-match"), null);
    }
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("x-mirror-upstream"), "github");
    assert.equal(response.headers.get("accept-ranges"), "bytes");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("rejects an upstream object larger than the release gate", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(null, { headers: { "content-length": String(MAX_ASSET_BYTES + 1) } });
  try {
    const response = await worker.fetch(
      new Request("https://mirror.example/v0.8.1/asset.zip"),
      { ENVIRONMENT: "test" },
    );
    assert.equal(response.status, 413);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("does not cache GitHub errors as immutable version assets", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("missing", { status: 404 });
  try {
    const response = await worker.fetch(
      new Request("https://mirror.example/v0.8.1/missing.zip"),
      { ENVIRONMENT: "test" },
    );
    assert.equal(response.status, 404);
    assert.equal(response.headers.get("cache-control"), "public, max-age=0, s-maxage=60");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("rejects a GitHub response without a trustworthy full size", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(null);
  try {
    const response = await worker.fetch(
      new Request("https://mirror.example/v0.8.1/asset.zip"),
      { ENVIRONMENT: "test" },
    );
    assert.equal(response.status, 502);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("staging fault injection is exact and never active outside staging", async () => {
  const route = { tag: "v0.8.1-prototype.1.2", asset: "update.nsis.zip" };
  const env = {
    ENVIRONMENT: "staging",
    STAGING_FAULT_TAG: route.tag,
    STAGING_FAULT_ASSET: route.asset,
    STAGING_FAULT_STATUS: "503",
  };
  const response = stagingFaultResponse(env, route);
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-hermes-staging-fault"), "503");
  assert.equal(stagingFaultResponse({ ...env, ENVIRONMENT: "production" }, route), null);
  assert.equal(stagingFaultResponse({ ...env, STAGING_FAULT_TAG: "v0.8.1" }, route), null);
  assert.equal(stagingFaultResponse({ ...env, STAGING_FAULT_ASSET: "other.zip" }, route), null);
  assert.equal(stagingFaultResponse({ ...env, STAGING_FAULT_STATUS: "500" }, route), null);
});

test("rejects credentials at the public download boundary", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error("credentialed download must not reach GitHub");
  };
  try {
    for (const headers of [
      { authorization: "Bearer secret" },
      { cookie: "session=secret" },
    ]) {
      const response = await worker.fetch(
        new Request("https://mirror.example/v0.8.1/asset.zip", { headers }),
        { ENVIRONMENT: "test" },
      );
      assert.equal(response.status, 400);
      assert.equal(response.headers.get("cache-control"), "no-store");
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("cnbAssetUrl maps desktop, ui, and runtime tags to configured public CNB repos", () => {
  const env = {
    CNB_MIRROR_ENABLED: "true",
    CNB_DESKTOP_REPO: "hermesagent-cn-releases/desktop",
    CNB_CORE_REPO: "hermesagent-cn-releases/core",
  };
  assert.equal(
    cnbAssetUrl({ tag: "v1.0.7", asset: "Hermes.dmg", immutable: true }, env),
    "https://cnb.cool/hermesagent-cn-releases/desktop/-/releases/download/v1.0.7/Hermes.dmg",
  );
  assert.equal(
    cnbAssetUrl({ tag: "ui-v1.0.7-qa.1", asset: "ui.zip", immutable: true }, env),
    "https://cnb.cool/hermesagent-cn-releases/desktop/-/releases/download/ui-v1.0.7-qa.1/ui.zip",
  );
  assert.equal(
    cnbAssetUrl({ tag: "runtime-v1.0.3-cn.15", asset: "rt.zip", immutable: true }, env),
    "https://cnb.cool/hermesagent-cn-releases/core/-/releases/download/runtime-v1.0.3-cn.15/rt.zip",
  );
  assert.equal(cnbAssetUrl({ tag: "latest", asset: "Hermes.dmg", immutable: false }, env), null);
  assert.equal(cnbAssetUrl({ tag: "v1.0.7", asset: "Hermes.dmg", immutable: true }, { ...env, CNB_MIRROR_ENABLED: "false" }), null);
  assert.equal(cnbAssetUrl({ tag: "v1.0.7", asset: "Hermes.dmg", immutable: true }, { ...env, CNB_DESKTOP_REPO: "../evil" }), null);
  assert.equal(cnbAssetUrl({ tag: "v1.0.7", asset: "Hermes.dmg", immutable: true }, { ...env, CNB_RELEASE_ORIGIN: "http://cnb.cool" }), null);
  assert.equal(isBinaryAsset("Hermes.dmg"), true);
  assert.equal(isBinaryAsset("stable-darwin-arm64.json"), false);
});

test("redirects 302 to CNB when synced and falls back to GitHub on 404, oversize, untrusted redirect, metadata, or ?upstream=github", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const target = String(url);
    const range = init?.headers instanceof Headers ? init.headers.get("range") : init?.headers?.range;
    calls.push({ url: target, method: init?.method || "GET", range, redirect: init?.redirect, cf: init?.cf });
    if (target.startsWith("https://cnb.cool/") && init?.method === "GET" && range === "bytes=0-0") {
      if (target.includes("synced.zip")) {
        const res = new Response("x", {
          status: 206,
          headers: { "content-length": "1", "content-range": "bytes 0-0/2048" },
        });
        Object.defineProperty(res, "url", { value: "https://asset.cnb.cool/assets/t/token123" });
        return res;
      }
      if (target.includes("huge.zip")) {
        const res = new Response("x", {
          status: 206,
          headers: { "content-length": "1", "content-range": `bytes 0-0/${MAX_ASSET_BYTES + 1}` },
        });
        Object.defineProperty(res, "url", { value: "https://asset.cnb.cool/assets/t/huge" });
        return res;
      }
      if (target.includes("evil-redirect.zip")) {
        const res = new Response("x", {
          status: 206,
          headers: { "content-length": "1", "content-range": "bytes 0-0/2048" },
        });
        Object.defineProperty(res, "url", { value: "https://evil.example/payload.zip" });
        return res;
      }
      return new Response("not found", { status: 404 });
    }
    return init?.method === "HEAD"
      ? new Response(null, { status: 200, headers: { "content-length": "15" } })
      : new Response("github-fallback", { status: 200, headers: { "content-length": "15" } });
  };
  const env = {
    ENVIRONMENT: "production",
    CNB_MIRROR_ENABLED: "true",
    CNB_DESKTOP_REPO: "hermesagent-cn-releases/desktop",
    CNB_CORE_REPO: "hermesagent-cn-releases/core",
  };
  try {
    const health = await worker.fetch(new Request("https://mirror.example/health"), env);
    assert.equal(health.status, 200);
    assert.equal((await health.json()).cnbMirrorEnabled, true);

    const hit = await worker.fetch(new Request("https://mirror.example/ui-v1.0.7-qa.1/synced.zip"), env);
    assert.equal(hit.status, 302);
    assert.equal(hit.headers.get("x-mirror-upstream"), "cnb");
    assert.equal(hit.headers.get("cache-control"), "public, max-age=300, s-maxage=300");
    assert.equal(
      hit.headers.get("location"),
      "https://cnb.cool/hermesagent-cn-releases/desktop/-/releases/download/ui-v1.0.7-qa.1/synced.zip",
    );
    const probeCall = calls.find((c) => c.url.startsWith("https://cnb.cool/"));
    assert.equal(probeCall?.method, "GET");
    assert.equal(probeCall?.range, "bytes=0-0");
    assert.equal(probeCall?.redirect, "follow");
    assert.equal(probeCall?.cf, undefined);

    // CNB fallback uses short edge TTL (never 30d immutable) so PoPs pick up CNB after backfill
    const miss = await worker.fetch(new Request("https://mirror.example/runtime-v1.0.3-cn.15/missing.zip"), env);
    assert.equal(miss.status, 200);
    assert.equal(miss.headers.get("x-mirror-upstream"), "github");
    assert.equal(miss.headers.get("cache-control"), "public, max-age=60, s-maxage=300");

    const huge = await worker.fetch(new Request("https://mirror.example/v1.0.7/huge.zip"), env);
    assert.equal(huge.status, 200);
    assert.equal(huge.headers.get("x-mirror-upstream"), "github");
    assert.equal(huge.headers.get("cache-control"), "public, max-age=60, s-maxage=300");

    const evil = await worker.fetch(new Request("https://mirror.example/v1.0.7/evil-redirect.zip"), env);
    assert.equal(evil.status, 200);
    assert.equal(evil.headers.get("x-mirror-upstream"), "github");
    assert.equal(evil.headers.get("cache-control"), "public, max-age=60, s-maxage=300");

    // JSON manifests bypass CNB probe and keep 30d immutable caching
    calls.length = 0;
    const jsonRes = await worker.fetch(new Request("https://mirror.example/ui-v1.0.7-qa.1/prototype-darwin-arm64.json"), env);
    assert.equal(jsonRes.status, 200);
    assert.equal(calls.some((c) => c.url.startsWith("https://cnb.cool/")), false);
    assert.match(jsonRes.headers.get("cache-control") || "", /immutable/);

    // Explicit ?upstream=github bypasses CNB probe and keeps immutable caching
    calls.length = 0;
    const forced = await worker.fetch(new Request("https://mirror.example/ui-v1.0.7-qa.1/synced.zip?upstream=github"), env);
    assert.equal(forced.status, 200);
    assert.equal(forced.headers.get("x-mirror-upstream"), "github");
    assert.equal(calls.some((c) => c.url.startsWith("https://cnb.cool/")), false);
    assert.match(forced.headers.get("cache-control") || "", /immutable/);

    // Staging fault injection takes precedence over CNB redirect
    const faulted = await worker.fetch(
      new Request("https://mirror.example/ui-v1.0.7-qa.1/synced.zip"),
      { ...env, ENVIRONMENT: "staging", STAGING_FAULT_TAG: "ui-v1.0.7-qa.1", STAGING_FAULT_STATUS: "503" },
    );
    assert.equal(faulted.status, 503);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
