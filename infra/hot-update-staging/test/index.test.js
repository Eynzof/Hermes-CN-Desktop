import test from "node:test";
import assert from "node:assert/strict";
import {
  compareSemver,
  parseCheckRoute,
  rolloutBucket,
  sha256Hex,
  updaterResponse,
  validateReleaseOrigin,
} from "../src/index.js";
import worker from "../src/index.js";

test("compares stable and prototype SemVer correctly", () => {
  assert.ok(compareSemver("0.8.1-hotupdate.1", "0.8.1-hotupdate.0") > 0);
  assert.ok(compareSemver("0.8.1", "0.8.1-hotupdate.9") > 0);
  assert.ok(compareSemver("0.9.0", "0.8.99") > 0);
  assert.equal(compareSemver("v0.8.1+build.2", "0.8.1+build.1"), 0);
});

test("rejects malformed SemVer", () => {
  assert.throws(() => compareSemver("nightly", "0.8.0"), /invalid semver/);
});

test("device rollout bucket is deterministic", async () => {
  const first = await rolloutBucket("primelab-win", "prototype-0001");
  const second = await rolloutBucket("primelab-win", "prototype-0001");
  assert.equal(first, second);
  assert.ok(first >= 0 && first < 100);
});

test("sha256 uses lowercase hexadecimal", async () => {
  assert.equal(
    await sha256Hex("hermes"),
    "8cfde6efdfc4ed5ab1f6acbbd1ba49bf31932f84d0a4c090eb41c7d151e8b180",
  );
});

test("check route includes an explicit authorised channel", () => {
  assert.deepEqual(
    parseCheckRoute("/v1/check/canary/windows/x86_64/0.8.0-rc7"),
    {
      channel: "canary",
      target: "windows",
      arch: "x86_64",
      currentVersion: "0.8.0-rc7",
    },
  );
  assert.equal(parseCheckRoute("/v1/check/windows/x86_64/0.8.0"), null);
  assert.equal(parseCheckRoute("/v1/check/nightly/windows/x86_64/0.8.0"), null);
});

function release(overrides = {}) {
  return {
    id: "desktop-0.8.1-windows-x86_64",
    version: "0.8.1",
    channel: "canary",
    file_name: "Hermes.Agent.CN.Desktop_0.8.1_x64-setup.nsis.zip",
    github_release_tag: "v0.8.1",
    github_asset_url:
      "https://github.com/Eynzof/Hermes-CN-Desktop/releases/download/v0.8.1/Hermes.Agent.CN.Desktop_0.8.1_x64-setup.nsis.zip",
    mirror_url:
      "https://hot-update-download-staging.hermesagent.org.cn/v0.8.1/Hermes.Agent.CN.Desktop_0.8.1_x64-setup.nsis.zip",
    signature: "signed",
    sha256: "a".repeat(64),
    size: 185_000_000,
    bundled_core_version: "0.20.0",
    bundled_runtime_version: "0.20.0-cn.9",
    runtime_revision: 9,
    notes: "candidate",
    pub_date: "2026-08-23T00:00:00Z",
    ...overrides,
  };
}

test("updater response returns Cloudflare primary and fixed GitHub fallback", () => {
  const result = updaterResponse(
    release(),
    "https://hot-update-download-staging.hermesagent.org.cn",
  );
  assert.match(result.url, /^https:\/\/hot-update-download-staging/);
  assert.match(result.metadata.githubFallbackUrl, /^https:\/\/github\.com\/Eynzof/);
  assert.equal(result.metadata.schemaVersion, 2);
  assert.equal(result.metadata.size, 185_000_000);
});

test("release origin validation prevents an open proxy", () => {
  assert.throws(
    () =>
      validateReleaseOrigin(
        release({ github_asset_url: "https://example.com/private/asset.exe" }),
        "https://hot-update-download-staging.hermesagent.org.cn",
      ),
    /invalid GitHub release origin/,
  );
  assert.throws(
    () =>
      validateReleaseOrigin(
        release({ mirror_url: "https://evil.example/proxy" }),
        "https://hot-update-download-staging.hermesagent.org.cn",
      ),
    /invalid mirror URL/,
  );
});

function fakeD1({ tokenHash, device, candidate, candidates }) {
  const writes = [];
  return {
    writes,
    prepare(sql) {
      const statement = {
        values: [],
        bind(...values) {
          this.values = values;
          return this;
        },
        async first() {
          if (sql.includes("FROM devices")) {
            return this.values[0] === tokenHash ? device : null;
          }
          if (sql.includes("FROM releases")) {
            if (!candidates) return candidate;
            assert.match(sql, /channel = \?1 AND target = \?2 AND arch = \?3 AND status = 'published'/);
            const [channel, target, arch, releaseId] = this.values;
            return candidates.find((row) => row.channel === channel && row.target === target
              && row.arch === arch && row.status === "published"
              && (!releaseId || row.id === releaseId)) ?? null;
          }
          throw new Error(`unexpected first SQL: ${sql}`);
        },
        async run() {
          writes.push({ sql, values: this.values });
          return { success: true };
        },
      };
      return statement;
    },
  };
}

function testEnv(db) {
  return {
    UPDATES: db,
    ENVIRONMENT: "test",
    MIRROR_ORIGIN: "https://hot-update-download-staging.hermesagent.org.cn",
  };
}

const ctx = { waitUntil: () => undefined };

test("restricted channels require a token whose device ring matches", async () => {
  const token = "secret-token";
  const tokenHash = await sha256Hex(token);
  const candidate = { ...release(), rollout_percent: 100 };
  const canaryDb = fakeD1({
    tokenHash,
    device: { id: "device-1", ring: "canary", status: "active", last_seen_at: new Date().toISOString() },
    candidate,
  });
  const noToken = await worker.fetch(
    new Request("https://control.example/v1/check/canary/windows/x86_64/0.8.0"),
    testEnv(canaryDb),
    ctx,
  );
  assert.equal(noToken.status, 401);
  assert.equal(noToken.headers.get("cache-control"), "no-store");

  const authorised = await worker.fetch(
    new Request("https://control.example/v1/check/canary/windows/x86_64/0.8.0", {
      headers: { authorization: `Bearer ${token}`, "x-device-id": "device-1" },
    }),
    testEnv(canaryDb),
    ctx,
  );
  assert.equal(authorised.status, 200);
  assert.equal((await authorised.json()).metadata.releaseId, candidate.id);

  const wrongRingDb = fakeD1({
    tokenHash,
    device: { id: "device-1", ring: "beta", status: "active", last_seen_at: new Date().toISOString() },
    candidate,
  });
  const wrongRing = await worker.fetch(
    new Request("https://control.example/v1/check/canary/windows/x86_64/0.8.0", {
      headers: { authorization: `Bearer ${token}` },
    }),
    testEnv(wrongRingDb),
    ctx,
  );
  assert.equal(wrongRing.status, 401);
});

test("pause/revoke/zero rollout is represented as no candidate and returns 204", async () => {
  const token = "secret-token";
  const db = fakeD1({
    tokenHash: await sha256Hex(token),
    device: { id: "device-1", ring: "canary", status: "active", last_seen_at: new Date().toISOString() },
    candidate: null,
  });
  const response = await worker.fetch(
    new Request("https://control.example/v1/check/canary/windows/x86_64/0.8.0", {
      headers: { authorization: `Bearer ${token}` },
    }),
    testEnv(db),
    ctx,
  );
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("stable uses an installation id instead of bearer credentials", async () => {
  const candidate = { ...release({ channel: "stable" }), rollout_percent: 100 };
  const db = fakeD1({ candidate });
  const missing = await worker.fetch(
    new Request("https://control.example/v1/check/stable/windows/x86_64/0.8.0"),
    testEnv(db),
    ctx,
  );
  assert.equal(missing.status, 401);
  const response = await worker.fetch(
    new Request("https://control.example/v1/check/stable/windows/x86_64/0.8.0", {
      headers: { "x-installation-id": "installation-0123456789abcdef" },
    }),
    testEnv(db),
    ctx,
  );
  assert.equal(response.status, 200);
});

test("Linux AppImage and Debian clients receive only their matching signed installer", async () => {
  assert.deepEqual(parseCheckRoute("/v1/check/stable/linux-deb/x86_64/0.8.0"), {
    channel: "stable", target: "linux-deb", arch: "x86_64", currentVersion: "0.8.0",
  });
  const mirror = "https://hot-update-download.hermesagent.org.cn";
  const candidates = [["linux", "AppImage"], ["linux-deb", "deb"]].map(([target, suffix]) => {
    const fileName = `Hermes_0.9.0_amd64.${suffix}`;
    return release({
      id: `desktop-0.9.0-${target}-x86_64`, version: "0.9.0", channel: "stable",
      target, arch: "x86_64", status: "published", rollout_percent: 100,
      file_name: fileName, github_release_tag: "v0.9.0",
      github_asset_url: `https://github.com/Eynzof/Hermes-CN-Desktop/releases/download/v0.9.0/${fileName}`,
      mirror_url: `${mirror}/v0.9.0/${fileName}`, signature: `signed-${suffix}`,
      bundled_core_version: "0.21.0", bundled_runtime_version: "0.21.0-cn.18", runtime_revision: 18,
    });
  });
  for (const candidate of candidates) {
    const request = () => new Request(`https://control.example/v1/check/stable/${candidate.target}/x86_64/0.8.0`, {
      headers: { "x-installation-id": "installation-0123456789abcdef" },
    });
    const env = (rows) => ({ ...testEnv(fakeD1({ candidates: rows })), MIRROR_ORIGIN: mirror });
    const response = await worker.fetch(request(), env(candidates), ctx);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.metadata.releaseId, candidate.id);
    assert.equal(body.url, candidate.mirror_url);
    assert.equal(body.signature, candidate.signature);

    const onlyOtherFormat = candidates.filter((row) => row.target !== candidate.target);
    const unavailable = await worker.fetch(request(), env(onlyOtherFormat), ctx);
    assert.equal(unavailable.status, 204);
  }
});

test("client events authenticate and store only the hashed identity", async () => {
  const token = "secret-token";
  const db = fakeD1({
    tokenHash: await sha256Hex(token),
    device: { id: "device-1", ring: "canary", status: "active", last_seen_at: new Date().toISOString() },
  });
  const response = await worker.fetch(
    new Request("https://control.example/v1/events", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ channel: "canary", event: "fallback", appVersion: "0.8.0" }),
    }),
    testEnv(db),
    ctx,
  );
  assert.equal(response.status, 204);
  const insert = db.writes.find((entry) => entry.sql.includes("client_update_events"));
  assert.ok(insert);
  assert.equal(insert.values[0], await sha256Hex("device-1"));
  assert.ok(!insert.values.includes(token));
});


test("registered 0.9.3 bridges route older versions before 1.0 on every platform", async () => {
  for (const [target, arch] of [["windows", "x86_64"], ["darwin", "aarch64"], ["darwin", "x86_64"], ["linux", "x86_64"], ["linux-deb", "x86_64"]]) {
    const make = (id, version, core, runtime) => release({
      id, version, target, arch, channel: "stable", status: "published", rollout_percent: 100,
      github_release_tag: `v${version}`,
      github_asset_url: `https://github.com/Eynzof/Hermes-CN-Desktop/releases/download/v${version}/update.exe`,
      mirror_url: `https://hot-update-download-staging.hermesagent.org.cn/v${version}/update.exe`,
      file_name: "update.exe", bundled_core_version: core, bundled_runtime_version: runtime,
    });
    const bridge = make("bridge", "0.9.3", "0.21.0", "0.21.0-cn.19");
    const latest = make("latest", "1.0.0", "0.23.0", "0.23.0-cn.20");
    const route = `${target}/${arch}`;
    const mapping = JSON.stringify({ [`stable/${route}`]: bridge.id });
    const check = (version, rows, map = mapping) => worker.fetch(
      new Request(`https://control.example/v1/check/stable/${route}/${version}`, {
        headers: { "x-installation-id": "installation-0123456789abcdef" },
      }), { ...testEnv(fakeD1({ candidates: rows })), DESKTOP_093_BRIDGE_RELEASE_IDS: map }, ctx,
    );
    for (const version of ["0.8.0", "0.9.0", "0.9.1", "0.9.1-prototype.1", "0.9.2+hotfix.1", "0.9.3-rc.1"]) {
      const first = await check(version, [latest, bridge]);
      assert.equal(first.status, 200);
      assert.equal((await first.json()).metadata.releaseId, bridge.id);
      for (const unavailable of [null, {status: "paused"}, {status: "revoked"}, {rollout_percent: 0},
        {channel: "canary"}, {target: "other"}, {arch: "other"}, {version: "1.0.0"},
        {bundled_core_version: "0.23.0"}, {bundled_runtime_version: "0.23.0-cn.20"}]) {
        const rows = unavailable ? [latest, {...bridge, ...unavailable}] : [latest];
        assert.equal((await check(version, rows)).status, 204);
      }
      for (const malformed of ["{}", "{", "null", "[]", "true", '"bridge"', JSON.stringify({[`stable/${route}`]: 1})]) {
        assert.equal((await check(version, [latest, bridge], malformed)).status, 204);
      }
      const bucket = await rolloutBucket("installation-0123456789abcdef", bridge.id);
      assert.equal((await check(version, [latest, {...bridge, rollout_percent: bucket}])).status, 204);
      assert.equal((await check(version, [latest, {...bridge, rollout_percent: bucket + 1}])).status, 200);
    }
    assert.equal((await (await check("0.9.3", [latest, bridge])).json()).metadata.releaseId, latest.id);
    assert.equal((await check("1.0.0", [latest, bridge])).status, 204);
    const disabled = await worker.fetch(new Request(`https://control.example/v1/check/stable/${route}/0.9.0`, {
      headers: { "x-installation-id": "installation-0123456789abcdef" },
    }), testEnv(fakeD1({candidates: [latest, bridge]})), ctx);
    assert.equal((await disabled.json()).metadata.releaseId, latest.id);
  }
});

test("0.9.4 bridge selects the pinned repair for older shells on each update route", async (t) => {
  const log = t.mock.method(console, "info", () => {});
  const configErrors = t.mock.method(console, "error", () => {});
  const installation = "installation-0123456789abcdef";
  for (const route of ["windows/x86_64", "darwin/aarch64", "darwin/x86_64", "linux/x86_64", "linux-deb/x86_64"]) {
    const [target, arch] = route.split("/");
    const key = "stable/" + route;
    function candidate(version, core, revision) {
      const id = [version, target, arch].join("-");
      const asset = `v${version}/${id}.zip`;
      return release({
        id, version, target, arch, channel: "stable", status: "published", rollout_percent: 100,
        github_release_tag: "v" + version, file_name: id + ".zip", signature: "signature-" + id,
        github_asset_url: "https://github.com/Eynzof/Hermes-CN-Desktop/releases/download/" + asset,
        mirror_url: "https://hot-update-download-staging.hermesagent.org.cn/" + asset,
        bundled_core_version: core, bundled_runtime_version: `${core}-cn.${revision}`, runtime_revision: revision,
      });
    }
    const bridge = candidate("0.9.4", "0.21.0", 20);
    const old = candidate("0.9.3", "0.21.0", 19);
    const latest = candidate("1.0.0", "0.23.0", 20);
    const rows = [latest, bridge, old];
    const newMap = { DESKTOP_094_BRIDGE_RELEASE_IDS: JSON.stringify({ [key]: bridge.id }) };
    const both = { ...newMap, DESKTOP_093_BRIDGE_RELEASE_IDS: JSON.stringify({ [key]: old.id }) };
    function check(version, bindings, candidates = rows) {
      return worker.fetch(new Request("https://control.example/v1/check/" + key + "/" + version, {
        headers: { "x-installation-id": installation },
      }), { ...testEnv(fakeD1({ candidates })), ...bindings }, ctx);
    }
    for (const bindings of [newMap, both]) {
      for (const version of ["0.8.0", "0.9.0", "0.9.1", "0.9.3", "0.9.4-rc.1"]) {
        const response = await check(version, bindings);
        assert.equal(response.status, 200);
        const body = await response.json();
        assert.equal(body.metadata.releaseId, bridge.id);
        assert.equal(body.signature, bridge.signature);
        assert.equal(body.url, bridge.mirror_url);
        assert.equal(body.metadata.githubFallbackUrl, bridge.github_asset_url);
      }
      for (const version of ["0.9.4", "0.9.4+build.2", "0.9.5", "1.0.0"]) {
        for (const candidates of [rows, [bridge, old]]) {
          const actual = await check(version, bindings, candidates);
          const normal = await check(version, {}, candidates);
          assert.equal(actual.status, normal.status);
          assert.equal(await actual.text(), await normal.text());
        }
      }
    }
    for (const changes of [
      {status: "draft"}, {status: "paused"}, {status: "revoked"}, {rollout_percent: 0},
      {channel: "beta"}, {target: "another-target"}, {arch: "another-arch"}, {version: "0.9.3"},
      {bundled_core_version: "0.23.0"}, {bundled_runtime_version: "0.21.0-cn.19"}, {runtime_revision: 19},
    ]) {
      assert.equal((await check("0.9.3", both, [latest, {...bridge, ...changes}, old])).status, 204);
    }
    for (const mapping of ["{}", "{", "null", "[]", JSON.stringify({ [key]: old.id }), JSON.stringify({ [key]: 3 })]) {
      assert.equal((await check("0.9.0", {...both, DESKTOP_094_BRIDGE_RELEASE_IDS: mapping})).status, 204);
    }
    assert.equal((await check("0.9.3", both, [latest, old])).status, 204);
    const bucket = await rolloutBucket(installation, bridge.id);
    assert.equal((await check("0.9.3", both, [latest, {...bridge, rollout_percent: bucket}, old])).status, 204);
    assert.equal((await check("0.9.3", both, [latest, {...bridge, rollout_percent: bucket + 1}, old])).status, 200);
  }
  const reasons = new Set(log.mock.calls.map(call => call.arguments[0]));
  for (const reason of ["route not configured", "no published release for route", "desktop or runtime mismatch", "rollout disabled", "outside rollout"]) {
    assert.ok(reasons.has("Desktop 0.9.4 bridge: " + reason));
  }
  assert.ok(configErrors.mock.calls.length > 0);
  for (const call of configErrors.mock.calls) assert.deepEqual(call.arguments, ["invalid 0.9.4 bridge mapping"]);
});

test("0.9.5 bridge takes every older shell directly to the accepted stable release", async (t) => {
  const log = t.mock.method(console, "info", () => {});
  const configErrors = t.mock.method(console, "error", () => {});
  const installation = "installation-0123456789abcdef";
  for (const route of ["windows/x86_64", "darwin/aarch64", "darwin/x86_64", "linux/x86_64", "linux-deb/x86_64"]) {
    const [target, arch] = route.split("/");
    const key = "stable/" + route;
    function candidate(version, core, revision) {
      const id = [version, target, arch].join("-");
      const asset = `v${version}/${id}.zip`;
      return release({
        id, version, target, arch, channel: "stable", status: "published", rollout_percent: 100,
        github_release_tag: "v" + version, file_name: id + ".zip", signature: "signature-" + id,
        github_asset_url: "https://github.com/Eynzof/Hermes-CN-Desktop/releases/download/" + asset,
        mirror_url: "https://hot-update-download-staging.hermesagent.org.cn/" + asset,
        bundled_core_version: core, bundled_runtime_version: `${core}-cn.${revision}`, runtime_revision: revision,
      });
    }
    const bridge = candidate("0.9.5", "0.21.0", 21);
    const old = candidate("0.9.4", "0.21.0", 20);
    const older = candidate("0.9.3", "0.21.0", 19);
    const latest = candidate("1.0.0", "0.23.0", 20);
    const rows = [latest, bridge, old, older];
    const newMap = { DESKTOP_095_BRIDGE_RELEASE_IDS: JSON.stringify({ [key]: bridge.id }) };
    const both = {
      ...newMap,
      DESKTOP_094_BRIDGE_RELEASE_IDS: JSON.stringify({ [key]: old.id }),
      DESKTOP_093_BRIDGE_RELEASE_IDS: JSON.stringify({ [key]: older.id }),
    };
    function check(version, bindings, candidates = rows) {
      return worker.fetch(new Request("https://control.example/v1/check/" + key + "/" + version, {
        headers: { "x-installation-id": installation },
      }), { ...testEnv(fakeD1({ candidates })), ...bindings }, ctx);
    }
    for (const bindings of [newMap, both]) {
      for (const version of ["0.8.0", "0.9.0", "0.9.1", "0.9.1-prototype.1", "0.9.3", "0.9.4", "0.9.5-rc.1"]) {
        const response = await check(version, bindings);
        assert.equal(response.status, 200);
        const body = await response.json();
        assert.equal(body.metadata.releaseId, bridge.id);
        assert.equal(body.signature, bridge.signature);
        assert.equal(body.url, bridge.mirror_url);
        assert.equal(body.metadata.githubFallbackUrl, bridge.github_asset_url);
      }
      for (const version of ["0.9.5", "0.9.5+build.2", "0.9.6", "1.0.0"]) {
        for (const candidates of [rows, [bridge, old, older]]) {
          const actual = await check(version, bindings, candidates);
          const normal = await check(version, {}, candidates);
          assert.equal(actual.status, normal.status);
          assert.equal(await actual.text(), await normal.text());
        }
      }
    }
    for (const changes of [
      {status: "draft"}, {status: "paused"}, {status: "revoked"}, {rollout_percent: 0},
      {channel: "beta"}, {target: "another-target"}, {arch: "another-arch"}, {version: "0.9.4"},
      {bundled_core_version: "0.23.0"}, {bundled_runtime_version: "0.21.0-cn.20"}, {runtime_revision: 20},
    ]) {
      assert.equal((await check("0.9.1", both, [latest, {...bridge, ...changes}, old, older])).status, 204);
    }
    for (const mapping of ["{}", "{", "null", "[]", JSON.stringify({ [key]: old.id }), JSON.stringify({ [key]: 3 })]) {
      assert.equal((await check("0.9.0", {...both, DESKTOP_095_BRIDGE_RELEASE_IDS: mapping})).status, 204);
    }
    assert.equal((await check("0.9.1", both, [latest, old, older])).status, 204);
    const bucket = await rolloutBucket(installation, bridge.id);
    assert.equal((await check("0.9.1", both, [latest, {...bridge, rollout_percent: bucket}, old, older])).status, 204);
    assert.equal((await check("0.9.1", both, [latest, {...bridge, rollout_percent: bucket + 1}, old, older])).status, 200);
  }
  const reasons = new Set(log.mock.calls.map(call => call.arguments[0]));
  for (const reason of ["route not configured", "no published release for route", "desktop or runtime mismatch", "rollout disabled", "outside rollout"]) {
    assert.ok(reasons.has("Desktop 0.9.5 bridge: " + reason));
  }
  assert.ok(configErrors.mock.calls.length > 0);
  for (const call of configErrors.mock.calls) assert.deepEqual(call.arguments, ["invalid 0.9.5 bridge mapping"]);
});

test("0.9.7 bridge takes 0.9.0, 0.9.1 and 0.9.5 shells directly to 0.9.7", async (t) => {
  const log = t.mock.method(console, "info", () => {});
  const configErrors = t.mock.method(console, "error", () => {});
  const installation = "installation-0123456789abcdef";
  for (const route of ["windows/x86_64", "darwin/aarch64", "darwin/x86_64", "linux/x86_64", "linux-deb/x86_64"]) {
    const [target, arch] = route.split("/");
    const key = "stable/" + route;
    function candidate(version, core, revision) {
      const id = [version, target, arch].join("-");
      const asset = `v${version}/${id}.zip`;
      return release({
        id, version, target, arch, channel: "stable", status: "published", rollout_percent: 100,
        github_release_tag: "v" + version, file_name: id + ".zip", signature: "signature-" + id,
        github_asset_url: "https://github.com/Eynzof/Hermes-CN-Desktop/releases/download/" + asset,
        mirror_url: "https://hot-update-download-staging.hermesagent.org.cn/" + asset,
        bundled_core_version: core, bundled_runtime_version: `${core}-cn.${revision}`, runtime_revision: revision,
      });
    }
    const bridge = candidate("0.9.7", "0.21.0", 27);
    const old = candidate("0.9.5", "0.21.0", 21);
    const older = candidate("0.9.4", "0.21.0", 20);
    const latest = candidate("1.0.0", "0.23.0", 20);
    const rows = [latest, bridge, old, older];
    const newMap = { DESKTOP_097_BRIDGE_RELEASE_IDS: JSON.stringify({ [key]: bridge.id }) };
    const both = {
      ...newMap,
      DESKTOP_095_BRIDGE_RELEASE_IDS: JSON.stringify({ [key]: old.id }),
      DESKTOP_094_BRIDGE_RELEASE_IDS: JSON.stringify({ [key]: older.id }),
    };
    function check(version, bindings, candidates = rows) {
      return worker.fetch(new Request("https://control.example/v1/check/" + key + "/" + version, {
        headers: { "x-installation-id": installation },
      }), { ...testEnv(fakeD1({ candidates })), ...bindings }, ctx);
    }
    for (const bindings of [newMap, both]) {
      for (const version of ["0.8.0", "0.9.0", "0.9.1", "0.9.1-prototype.1", "0.9.3", "0.9.5", "0.9.6", "0.9.7-rc.1"]) {
        const response = await check(version, bindings);
        assert.equal(response.status, 200);
        const body = await response.json();
        assert.equal(body.metadata.releaseId, bridge.id);
        assert.equal(body.signature, bridge.signature);
        assert.equal(body.url, bridge.mirror_url);
        assert.equal(body.metadata.githubFallbackUrl, bridge.github_asset_url);
      }
      for (const version of ["0.9.7", "0.9.7+build.2", "0.9.8", "1.0.0"]) {
        for (const candidates of [rows, [bridge, old, older]]) {
          const actual = await check(version, bindings, candidates);
          const normal = await check(version, {}, candidates);
          assert.equal(actual.status, normal.status);
          assert.equal(await actual.text(), await normal.text());
        }
      }
    }
    for (const changes of [
      {status: "draft"}, {status: "paused"}, {status: "revoked"}, {rollout_percent: 0},
      {channel: "beta"}, {target: "another-target"}, {arch: "another-arch"}, {version: "0.9.5"},
      {bundled_core_version: "0.23.0"}, {bundled_runtime_version: "0.21.0-cn.21"}, {runtime_revision: 21},
    ]) {
      assert.equal((await check("0.9.1", both, [latest, {...bridge, ...changes}, old, older])).status, 204);
    }
    for (const mapping of ["{}", "{", "null", "[]", JSON.stringify({ [key]: old.id }), JSON.stringify({ [key]: 3 })]) {
      assert.equal((await check("0.9.0", {...both, DESKTOP_097_BRIDGE_RELEASE_IDS: mapping})).status, 204);
    }
    assert.equal((await check("0.9.1", both, [latest, old, older])).status, 204);
    const bucket = await rolloutBucket(installation, bridge.id);
    assert.equal((await check("0.9.1", both, [latest, {...bridge, rollout_percent: bucket}, old, older])).status, 204);
    assert.equal((await check("0.9.1", both, [latest, {...bridge, rollout_percent: bucket + 1}, old, older])).status, 200);
  }
  const reasons = new Set(log.mock.calls.map(call => call.arguments[0]));
  for (const reason of ["route not configured", "no published release for route", "desktop or runtime mismatch", "rollout disabled", "outside rollout"]) {
    assert.ok(reasons.has("Desktop 0.9.7 bridge: " + reason));
  }
  assert.ok(configErrors.mock.calls.length > 0);
  for (const call of configErrors.mock.calls) assert.deepEqual(call.arguments, ["invalid 0.9.7 bridge mapping"]);
});
