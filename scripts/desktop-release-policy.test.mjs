import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fetchHash, releasePolicy, parseChecksums, verifyCandidate, verifyDownloads, verifyStage } from "./desktop-release-policy.mjs";

const env = {
  RELEASE_ENVIRONMENT: "production", INPUT_CHANNEL: "stable", WINDOWS_SIGNING: "none",
  HOT_UPDATE_CONTROL_ENDPOINT: "https://hot-update.hermesagent.org.cn/v1/check/{{channel}}/{{target}}/{{arch}}/{{current_version}}",
  HOT_UPDATE_MIRROR_ORIGIN: "https://hot-update-download.hermesagent.org.cn",
  RELEASE_TAG: "v0.9.0",
};
const hash = (value) => createHash("sha256").update(value).digest("hex");

test("stable permits no Windows system certificate while retaining its explicit policy", () => {
  assert.equal(releasePolicy(env).windowsSigning, "none");
  assert.equal(releasePolicy({ ...env, WINDOWS_SIGNING: "authenticode" }).windowsSigning, "authenticode");
});

test("production never falls back to an empty endpoint, a staging mirror or staging environment", () => {
  assert.throws(() => releasePolicy({ ...env, HOT_UPDATE_CONTROL_ENDPOINT: "" }), /controlEndpoint/);
  assert.throws(() => releasePolicy({ ...env, HOT_UPDATE_MIRROR_ORIGIN: "https://hot-update-download-staging.hermesagent.org.cn" }), /staging/);
  assert.throws(() => releasePolicy({ ...env, RELEASE_ENVIRONMENT: "staging" }), /stable/);
  assert.throws(() => releasePolicy({ ...env, RELEASE_TAG: "v0.9.0-rc.4" }), /预发布/);
});

test("canary preserves staging support but cannot become GitHub latest", () => {
  const canary = { ...env, RELEASE_ENVIRONMENT: "staging", INPUT_CHANNEL: "canary", RELEASE_TAG: "v0.9.1-rc.1" };
  assert.equal(releasePolicy(canary).channel, "canary");
  assert.throws(() => releasePolicy({ ...canary, RELEASE_ACTION: "promote" }), /stable/);
});

test("checksums reject duplicate or escaping paths", () => {
  const sum = "a".repeat(64);
  assert.throws(() => parseChecksums(`${sum}  ../secret\n`), /格式/);
  assert.throws(() => parseChecksums(`${sum}  release-record.json\n${sum}  release-record.json\n`), /格式/);
});

test("candidate verification pins every downloaded byte and built environment to the accepted fingerprint", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "hermes-candidate-policy-"));
  try {
    const record = { githubReleaseTag: "v0.9.0", desktopVersion: "0.9.0", desktopSha: "a".repeat(40), releasePolicy: releasePolicy(env) };
    writeFileSync(path.join(root, "release-record.json"), JSON.stringify(record));
    writeFileSync(path.join(root, "installer.exe"), "final installer bytes");
    const checksums = ["installer.exe", "release-record.json"]
      .map((name) => `${hash(readFileSync(path.join(root, name)))}  ${name}\n`).join("");
    writeFileSync(path.join(root, "checksums.txt"), checksums);
    const accepted = { ...env, CANDIDATE_SHA256: hash(checksums) };
    assert.deepEqual(await verifyCandidate(root, accepted), record);
    await assert.rejects(verifyCandidate(root, { ...accepted, CANDIDATE_SHA256: "0".repeat(64) }), /指纹/);
    await assert.rejects(verifyCandidate(root, { ...accepted, WINDOWS_SIGNING: "authenticode" }), /不能更改/);
    writeFileSync(path.join(root, "extra.exe"), "unchecked");
    await assert.rejects(verifyCandidate(root, accepted), /清单不一致/);
    rmSync(path.join(root, "extra.exe"));
    writeFileSync(path.join(root, "installer.exe"), "replaced installer");
    await assert.rejects(verifyCandidate(root, accepted), /SHA256/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("download verification limits concurrency and checks full bytes and Range on both origins", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "hermes-downloads-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const assets = ["one.exe", "two.dmg", "three.deb"].map((fileName) => ({ fileName }));
  const record = {
    githubReleaseTag: env.RELEASE_TAG, desktopVersion: "0.9.0", desktopSha: "a".repeat(40),
    releasePolicy: releasePolicy(env), assets,
  };
  const files = new Map(assets.map(({ fileName }) => [fileName, Buffer.alloc(2048, fileName)]));
  files.set("release-record.json", Buffer.from(JSON.stringify(record)));
  for (const [name, bytes] of files) writeFileSync(path.join(root, name), bytes);
  const checksums = [...files].map(([name, bytes]) => `${hash(bytes)}  ${name}\n`).join("");
  writeFileSync(path.join(root, "checksums.txt"), checksums);
  const accepted = { ...env, GITHUB_REPOSITORY: "owner/desktop", CANDIDATE_SHA256: hash(checksums) };
  const calls = [];
  let active = 0;
  let peak = 0;
  let fault;
  const fetchImpl = async (url, init) => {
    peak = Math.max(peak, ++active);
    await new Promise((resolve) => setImmediate(resolve));
    active--;
    const name = path.basename(url);
    const bytes = files.get(name);
    const mirror = url.startsWith(env.HOT_UPDATE_MIRROR_ORIGIN);
    const range = init.headers?.Range;
    calls.push([mirror, Boolean(range), name]);
    if (range) {
      assert.equal(range, "bytes=0-1023");
      return new Response(bytes.subarray(0, 1024), {
        status: fault === "range" && !mirror ? 200 : 206,
        headers: { "content-range": `bytes 0-1023/${bytes.length}` },
      });
    }
    const body = fault === "sha" && mirror ? bytes.subarray(0, -1) : bytes;
    return new Response(body, { headers: mirror ? { "x-mirror-upstream": "github" } : {} });
  };
  await verifyDownloads(root, accepted, fetchImpl);
  assert.equal(peak, 4);
  for (const mirror of [false, true]) {
    const names = (range) => calls.filter(([m, r]) => m === mirror && r === range).map(([, , name]) => name).sort();
    assert.deepEqual(names(false), [...files.keys()].sort());
    assert.deepEqual(names(true), assets.map((asset) => asset.fileName).sort());
  }
  fault = "sha";
  await assert.rejects(verifyDownloads(root, accepted, fetchImpl), /SHA256/);
  fault = "range";
  await assert.rejects(verifyDownloads(root, accepted, fetchImpl), /Range 206/);
});

test("publishing accepts pinned drafts and promotion requires a public release", () => {
  const record = { desktopSha: "a".repeat(40), releasePolicy: releasePolicy(env) };
  const draft = { isDraft: true, isPrerelease: false, targetCommitish: record.desktopSha };
  verifyStage(record, draft, { RELEASE_ACTION: "publish" });
  assert.throws(() => verifyStage(record, draft, { RELEASE_ACTION: "promote" }), /publish/);
  assert.throws(() => verifyStage(record, { ...draft, targetCommitish: "main" }, { RELEASE_ACTION: "publish" }), /源码 SHA/);
  verifyStage(record, { ...draft, isDraft: false }, { RELEASE_ACTION: "promote" });
});

test("fetchHash accepts github 200 and cnb 302 redirects to cnb.cool while rejecting untrusted redirects", async () => {
  const bytes = Buffer.from("signed-desktop-bytes");
  const expected = hash(bytes);

  // GitHub direct proxy
  await fetchHash("https://mirror.example/v1.0.7/app.dmg", expected, {
    mirror: true,
    fetchImpl: async () => new Response(bytes, { status: 200, headers: { "x-mirror-upstream": "github" } }),
  });

  // CNB 302 acceleration -> follows to cnb.cool -> 200 with exact SHA256
  await fetchHash("https://mirror.example/v1.0.7/app.dmg", expected, {
    mirror: true,
    fetchImpl: async (url, init) => {
      if (init?.redirect === "manual") {
        return new Response(null, {
          status: 302,
          headers: {
            "x-mirror-upstream": "cnb",
            location: "https://cnb.cool/hermesagent-cn-releases/desktop/-/releases/download/v1.0.7/app.dmg",
          },
        });
      }
      assert.equal(url, "https://cnb.cool/hermesagent-cn-releases/desktop/-/releases/download/v1.0.7/app.dmg");
      return new Response(bytes, { status: 200 });
    },
  });

  // Rejects CNB 302 pointing at an untrusted host
  await assert.rejects(
    fetchHash("https://mirror.example/v1.0.7/app.dmg", expected, {
      mirror: true,
      fetchImpl: async () =>
        new Response(null, {
          status: 302,
          headers: { "x-mirror-upstream": "cnb", location: "https://evil.example/app.dmg" },
        }),
    }),
    /cnb\.cool/,
  );

  // Rejects missing upstream header
  await assert.rejects(
    fetchHash("https://mirror.example/v1.0.7/app.dmg", expected, {
      mirror: true,
      fetchImpl: async () => new Response(bytes, { status: 200 }),
    }),
    /来源标识/,
  );
});
