// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { matchRemoteErrorHints } from "@/lib/error-hints";
import { readExtensionsLkg, writeExtensionsLkg } from "./cache";
import {
  __resetRemoteConfigClientForTests,
  __setRemoteConfigIdentityOverrideForTests,
  bytesToBase64,
  clearRemoteConfigLkgCache,
  getRemoteConfigState,
  hydrateVerifiedRemoteConfigFromLkg,
  refreshRemoteConfig,
  sha256HexBytes,
} from "./index";

const primary = "https://one.example.org";
const fallback = "https://two.example.org";
const stable = "/config/v1/extensions.json";
const canary = "/config/v1/extensions.canary.json";
const ext = "/config/v1/ext/";
const updatedAt = "2026-12-31T00:00:00Z";
const success = { configured: true, verified: true };
const verify = vi.fn(async (_input: unknown) => success);
const response = (status: number) => ({ status, ok: false, statusText: "", headers: {}, body: "" });
async function wire(body: string, etag?: string) {
  const raw = new TextEncoder().encode(body);
  return {
    status: 200, ok: true, statusText: "OK", body,
    headers: etag ? { ETag: etag } : {},
    rawBytesLen: raw.length,
    rawBodyBase64: bytesToBase64(raw),
    rawSha256: await sha256HexBytes(raw),
  };
}

async function fixture(revision = "2026.12.31.1", channel = "stable") {
  const common = { schemaVersion: 1, version: revision, updatedAt };
  const bodies: Record<string, string> = {
    "error-hints": JSON.stringify({ ...common, entries: [{
      id: "err-1", match: { source: "any", statusCodes: [429] },
      title: "限流", steps: ["稍后重试"], priority: 10,
    }] }),
    "mcp-directory": JSON.stringify({ ...common, entries: [{
      id: "docs-1", name: "Docs", summary: "Search", category: "docs", region: "cn", tags: [],
      kind: "remote", transport: "http", url: "https://example.org/mcp",
    }] }),
    "future-api": "{}",
  };
  const modules: Record<string, { path: string; version: string; sha256: string; bytes: number }> = {};
  for (const [name, body] of Object.entries(bodies)) {
    const data = await wire(body);
    modules[name] = {
      path: ext + name + ".json", version: revision, sha256: data.rawSha256, bytes: data.rawBytesLen,
    };
  }
  const manifest = {
    schemaVersion: 1, revision, channel, modules, publishedAt: updatedAt,
    signature: { algorithm: "ed25519", keyId: "rc-2026-v1", value: "A".repeat(86) + "==" },
  };
  const requests: { url: string; etag?: string }[] = [];
  const etag = `"ext-${revision}"`;
  const externalRequest = vi.fn(async ({ path, headers }: { path: string; headers: Record<string, string> }) => {
    const url = new URL(path);
    const conditional = headers["If-None-Match"];
    if (!url.pathname.startsWith("/config/v1/ext")) return response(404);
    requests.push({ url: path, etag: conditional });
    if (url.pathname === (channel === "stable" ? stable : canary)) {
      if (conditional === etag) return response(304);
      return wire(JSON.stringify(manifest), etag);
    }
    for (const [name, mod] of Object.entries(modules)) {
      if (url.pathname + url.search === mod.path + "?v=" + mod.sha256.slice(0, 12)) {
        return wire(bodies[name]!);
      }
    }
    return response(404);
  });
  Object.assign(window, { hermesDesktop: { verifyRemoteConfigExtensionsManifest: verify, externalRequest } });
  return { manifest, bodies, requests, etag, externalRequest };
}

beforeEach(() => {
  verify.mockReset().mockResolvedValue(success);
  __setRemoteConfigIdentityOverrideForTests({
    communityFeaturesEnabled: true,
    remoteConfigManifestUrl: primary + "/config/v1/manifest.json",
    remoteConfigManifestFallbackUrls: [fallback + "/config/v1/manifest.json"],
    remoteConfigCanaryManifestUrl: primary + "/config/v1/manifest.canary.json",
    remoteConfigCanaryManifestFallbackUrls: [fallback + "/config/v1/manifest.canary.json"],
  });
  __resetRemoteConfigClientForTests();
  clearRemoteConfigLkgCache();
});
afterEach(() => {
  __resetRemoteConfigClientForTests();
  __setRemoteConfigIdentityOverrideForTests(null);
  clearRemoteConfigLkgCache();
  Reflect.deleteProperty(window, "hermesDesktop");
});

describe("independent signed extension stream", () => {
  it("includes every module in the Rust check, fetches only pinned known URLs and restores a 304", async () => {
    const { requests, etag } = await fixture();
    await refreshRemoteConfig();
    expect(verify).toHaveBeenCalledWith(expect.objectContaining({
      modules: expect.objectContaining({ "future-api": expect.objectContaining({ bytes: 2 }) }),
    }));
    expect(requests.map(({ url }) => url)).toEqual([
      primary + stable,
      expect.stringMatching(/\/ext\/mcp-directory\.json\?v=[a-f0-9]{12}$/),
      expect.stringMatching(/\/ext\/error-hints\.json\?v=[a-f0-9]{12}$/),
    ]);
    expect(getRemoteConfigState().extensions?.mcpDirectory?.entries[0]?.name).toBe("Docs");
    expect(matchRemoteErrorHints({ source: "im", statusCode: 429 })[0]?.title).toBe("限流");
    requests.length = 0;
    __resetRemoteConfigClientForTests();
    expect(getRemoteConfigState().extensions).toBeNull();
    await refreshRemoteConfig();
    expect(requests).toEqual([{ url: primary + stable, etag }]);
    expect(verify).toHaveBeenCalledTimes(2);
    expect(getRemoteConfigState().extensions?.verified).toBe(true);
  });

  it("shares a floor across mirrors, isolates their ETags and supports canary", async () => {
    const { requests, externalRequest, etag } = await fixture("2026.12.31.9", "canary");
    const normal = externalRequest.getMockImplementation()!;
    externalRequest.mockImplementation(async (input) => {
      if (input.path === primary + canary) {
        requests.push({ url: input.path, etag: input.headers["If-None-Match"] });
        return response(404);
      }
      return normal(input);
    });
    await refreshRemoteConfig({ channel: "canary" });
    expect(requests[0]?.url).toBe(primary + canary);
    expect(requests[1]?.url).toBe(fallback + canary);
    requests.length = 0;
    await refreshRemoteConfig({ channel: "canary" });
    expect(requests).toEqual([{ url: primary + canary }, { url: fallback + canary, etag }]);
    const older = await fixture("2026.12.31.2", "canary");
    await refreshRemoteConfig({ channel: "canary", force: true });
    expect(older.requests.map((r) => r.url)).toEqual([primary + canary, fallback + canary]);
    expect(getRemoteConfigState().extensions?.revision).toBe("2026.12.31.9");
    __resetRemoteConfigClientForTests();
    await hydrateVerifiedRemoteConfigFromLkg({ channel: "stable" });
    expect(getRemoteConfigState().extensions).toBeNull();
    await hydrateVerifiedRemoteConfigFromLkg({ channel: "canary" });
    expect(getRemoteConfigState().extensions?.revision).toBe("2026.12.31.9");
  });

  it("does not expose corrupted cache bytes, and clears only their matching validator", async () => {
    const { requests } = await fixture();
    await refreshRemoteConfig();
    const cache = readExtensionsLkg("stable")!;
    cache.modules["error-hints"] = btoa("bad");
    writeExtensionsLkg("stable", cache);
    __resetRemoteConfigClientForTests();
    await hydrateVerifiedRemoteConfigFromLkg();
    expect(readExtensionsLkg("stable")?.etag).toBeUndefined();
    expect(getRemoteConfigState().extensions).toBeNull();
    requests.length = 0;
    await refreshRemoteConfig();
    expect(requests[0]?.etag).toBeUndefined();
    expect(requests).toHaveLength(2);
    expect(getRemoteConfigState().extensions?.verified).toBe(true);
    __resetRemoteConfigClientForTests();
    verify.mockResolvedValue({ ...success, verified: false });
    await hydrateVerifiedRemoteConfigFromLkg();
    expect(getRemoteConfigState().extensions).toBeNull();
  });

  it("rejects bad signatures, channel/path mismatches, oversized manifests and isolated builds", async () => {
    const { manifest, requests } = await fixture();
    verify.mockResolvedValue({ configured: false, verified: true });
    await refreshRemoteConfig();
    expect(requests).toHaveLength(2);
    verify.mockClear().mockResolvedValue(success);
    manifest.channel = "canary";
    await refreshRemoteConfig();
    manifest.channel = "stable";
    manifest.modules["future-api"]!.path = "/config/v1/other.json";
    await refreshRemoteConfig();
    manifest.modules["future-api"]!.path = "a".repeat(65536);
    await refreshRemoteConfig();
    expect(verify).not.toHaveBeenCalled();
    expect(requests).toHaveLength(8);
    expect(readExtensionsLkg("stable")).toBeNull();
    __setRemoteConfigIdentityOverrideForTests({ communityFeaturesEnabled: false });
    await refreshRemoteConfig();
    expect(requests).toHaveLength(8);
  });

  it("checks digest, length and schema before replacing the complete LKG, including removal", async () => {
    const { bodies, requests } = await fixture();
    const original = bodies["error-hints"]!;
    bodies["error-hints"] = original.replace("429", "403");
    await refreshRemoteConfig();
    expect(requests.some((r) => r.url.startsWith(fallback + ext + "error-hints"))).toBe(true);
    expect(getRemoteConfigState().extensions).toBeNull();
    bodies["error-hints"] = original;
    await refreshRemoteConfig();
    const next = await fixture("2026.12.31.2");
    next.manifest.modules["error-hints"]!.bytes++;
    await refreshRemoteConfig();
    expect(getRemoteConfigState().extensions?.revision).toBe("2026.12.31.1");
    const bad = await fixture("2026.12.31.3");
    bad.bodies["error-hints"] = "{}";
    bad.manifest.modules["error-hints"] = { ...bad.manifest.modules["future-api"]!, path: ext + "error-hints.json" };
    await refreshRemoteConfig();
    expect(readExtensionsLkg("stable")?.manifest.revision).toBe("2026.12.31.1");
    const empty = await fixture("2026.12.31.4");
    empty.manifest.modules = {};
    await refreshRemoteConfig();
    expect(getRemoteConfigState().extensions).toMatchObject({ revision: "2026.12.31.4", mcpDirectory: null, errorHints: null });
    expect(readExtensionsLkg("stable")?.modules).toEqual({});
  });

  it("uses the second origin for a module with bad primary bytes", async () => {
    const { externalRequest, requests } = await fixture();
    const normal = externalRequest.getMockImplementation()!;
    externalRequest.mockImplementation(async (input) => {
      if (input.path.startsWith(primary + ext + "mcp-directory")) return wire("wrong length");
      return normal(input);
    });
    await refreshRemoteConfig();
    expect(requests.some((r) => r.url.startsWith(fallback + ext + "mcp-directory"))).toBe(true);
    expect(getRemoteConfigState().extensions?.mcpDirectory?.entries).toHaveLength(1);
  });

  it("keeps the live floor when disk is stale after a quota failure", async () => {
    const old = await fixture();
    await refreshRemoteConfig();
    const newer = await fixture("2026.12.31.9");
    const block = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    try {
      await refreshRemoteConfig({ force: true });
    } finally {
      block.mockRestore();
    }
    expect(readExtensionsLkg("stable")?.etag).toBe(old.etag);
    expect(getRemoteConfigState().extensions?.revision).toBe(newer.manifest.revision);
    const stale = await fixture();
    await refreshRemoteConfig();
    expect(stale.requests.every((req) => !req.etag)).toBe(true);
    expect(readExtensionsLkg("stable")?.etag).toBeUndefined();
    expect(getRemoteConfigState().extensions?.revision).toBe(newer.manifest.revision);
  });

  it("does not clear an unrelated newer ETag after an asynchronous cache rejection", async () => {
    await fixture();
    await refreshRemoteConfig();
    const disk = readExtensionsLkg("stable")!;
    __resetRemoteConfigClientForTests();
    verify.mockImplementationOnce(async () => {
      writeExtensionsLkg("stable", { ...disk, etag: "replacement" });
      return { configured: true, verified: false };
    });
    await hydrateVerifiedRemoteConfigFromLkg();
    expect(readExtensionsLkg("stable")?.etag).toBe("replacement");
    expect(getRemoteConfigState().extensions).toBeNull();
  });

  it("keeps a late offline hydration from overwriting a newer live snapshot", async () => {
    await fixture();
    await refreshRemoteConfig();
    __resetRemoteConfigClientForTests();
    let release!: (result: typeof success) => void;
    const started = new Promise<void>((resolve) => {
      verify.mockImplementationOnce(() => new Promise((finish) => {
        release = finish;
        resolve();
      }));
    });
    const pending = hydrateVerifiedRemoteConfigFromLkg();
    await started;
    const newer = await fixture("2026.12.31.3");
    await refreshRemoteConfig();
    release(success);
    await pending;
    expect(getRemoteConfigState().extensions?.revision).toBe(newer.manifest.revision);
    expect(readExtensionsLkg("stable")?.etag).toBe(newer.etag);
  });

  it.each(["reset", "abort"])("prevents a late verifier from committing after %s", async (kind) => {
    const { requests } = await fixture("2026.12.31.9");
    const controller = new AbortController();
    let release!: (result: typeof success) => void;
    const started = new Promise<void>((resolve) => {
      verify.mockImplementationOnce(() => new Promise((finish) => {
        release = finish;
        resolve();
      }));
    });
    const pending = refreshRemoteConfig({ signal: controller.signal });
    await started;
    if (kind === "reset") __resetRemoteConfigClientForTests();
    else controller.abort();
    release(success);
    await pending;
    expect(requests).toHaveLength(1);
    expect(readExtensionsLkg("stable")).toBeNull();
    await fixture("2026.12.31.1");
    await refreshRemoteConfig();
    expect(getRemoteConfigState().extensions?.revision).toBe("2026.12.31.1");
  });
});
