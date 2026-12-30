// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BUNDLED_ABOUT_CONFIG } from "@/lib/about-config";
import { BUNDLED_CHANGELOG_FEED } from "@/lib/changelog-feed";
import { BUNDLED_COMMUNITY_FEED } from "@/lib/community-feed";
import { BUILTIN_PROVIDER_CATALOG } from "@/lib/provider-catalog";
import { BUNDLED_RECOMMENDATIONS_FEED } from "@/lib/recommendations";
import { telemetryProvider } from "@/lib/telemetry-dimensions";
import { debugBus } from "@/lib/debug-bus";
import {
  __resetRemoteConfigClientForTests,
  __setRemoteConfigIdentityOverrideForTests,
  bytesToBase64,
  clearRemoteConfigLkgCache,
  getRemoteConfigState,
  hydrateVerifiedRemoteConfigFromLkg,
  readRemoteConfigLkgCache,
  refreshRemoteConfig,
  rehydrateRemoteConfigStoreFromLkg,
  resolveRemoteConfigManifestUrls,
  sha256HexBytes,
  startRemoteConfigPoller,
  subscribeRemoteConfigState,
  writeRemoteConfigLkgCache,
} from "./index";

const SHANGHAI_MANIFEST_URL = "https://hermes-hub.wanderminds.cn/config/v1/manifest.json";
const CLOUDFLARE_MANIFEST_URL = "https://desktop.hermesagent.org.cn/config/v1/manifest.json";
const SHANGHAI_CANARY_MANIFEST_URL = "https://hermes-hub.wanderminds.cn/config/v1/manifest.canary.json";
const CLOUDFLARE_CANARY_MANIFEST_URL = "https://desktop.hermesagent.org.cn/config/v1/manifest.canary.json";

const mockExternalRequest = vi.fn();
const mockDownloadExternalImageFile = vi.fn();

vi.mock("@/lib/transport", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/transport")>();
  return {
    ...actual,
    downloadExternalImageFile: (...args: unknown[]) => mockDownloadExternalImageFile(...args),
  };
});

async function buildSignedTestFixture(options: {
  channel?: "stable" | "canary";
  revision?: string;
  providersVersion?: string;
  extraRemoteProvider?: boolean;
  includeVoiceApplyPreset?: boolean;
  criticalAnnouncement?: boolean;
  aboutUpdatedAt?: string;
  changelogUpdatedAt?: string;
  includeSignature?: boolean;
} = {}) {
  const channel = options.channel ?? "stable";
  const revision = options.revision ?? "2026.12.31.1";
  const providersVersion = options.providersVersion ?? revision;
  const deepseek = BUILTIN_PROVIDER_CATALOG.providers.find((p) => p.id === "deepseek")!;

  const providersPayload = {
    schemaVersion: 2,
    version: providersVersion,
    updatedAt: "2026-12-31T04:00:00Z",
    featuredOrder: ["alibaba", "deepseek"],
    hiddenProviderIds: ["sensenova"],
    modelNotices: {
      deepseek: {
        "deepseek-chat": {
          level: "info",
          message: "DeepSeek 已上线新版本",
        },
      },
    },
    providers: [
      {
        id: deepseek.id,
        name: deepseek.name,
        vendor: deepseek.vendor,
        region: deepseek.region,
        group: "official",
        baseUrl: deepseek.baseUrl,
        apiMode: deepseek.apiMode,
        transport: deepseek.transport,
        apiKeyLabel: deepseek.apiKeyLabel,
        defaultModel: "deepseek-v5-pro",
        models: [{ id: "deepseek-v5-pro" }],
      },
      ...(options.extraRemoteProvider
        ? [
            {
              id: "new-relay-cn",
              name: "新中转站",
              vendor: "NewRelay",
              region: "cn",
              group: "relay",
              baseUrl: "https://api.newrelay.example/v1",
              apiMode: "chat_completions",
              transport: "openai_chat",
              apiKeyLabel: "HERMES_REMOTE_NEWRELAY_CN_API_KEY",
              defaultModel: "deepseek-v5-pro",
              models: [{ id: "deepseek-v5-pro" }],
            },
          ]
        : []),
    ],
  };

  const recommendationsPayload = {
    schemaVersion: 1,
    updatedAt: "2026-12-31T04:00:00Z",
    placements: [
      {
        id: "rec-web-remote-2026",
        revision: 1,
        slot: "web_search.top",
        capabilityCategory: "web_search",
        vendorId: "agentkey",
        title: "AgentKey Remote",
        summary: "远端下发的生态伙伴卡片",
        primaryAction: {
          type: "external_link",
          label: "前往 AgentKey",
          url: "https://agentkey.app/@eynzof",
        },
        priority: 100,
        dismissible: true,
        publishedAt: "2026-12-30T04:00:00Z",
        expiresAt: "2027-06-30T00:00:00Z",
      },
      ...(options.includeVoiceApplyPreset
        ? [
            {
              id: "rec-voice-stt-groq-2026",
              revision: 1,
              slot: "voice.stt",
              capabilityCategory: "voice_stt",
              vendorId: "groq",
              title: "推荐语音识别：Groq Whisper",
              summary: "云端 Whisper 速度快且提供免费额度。",
              icon: "groq",
              primaryAction: {
                type: "apply_preset",
                label: "一键选用 Groq",
                preset: {
                  kind: "voice_stt",
                  provider: "groq",
                  fields: { "stt.groq.model": "whisper-large-v3-turbo" },
                  focusEnvKey: "GROQ_API_KEY",
                },
              },
              priority: 90,
              dismissible: true,
              publishedAt: "2026-12-30T04:00:00Z",
              expiresAt: "2027-06-30T00:00:00Z",
            },
          ]
        : []),
    ],
  };

  const announcementsPayload = {
    schemaVersion: 1,
    updatedAt: "2026-12-31T04:00:00Z",
    announcements: [
      {
        id: "ann-2026-12-31",
        revision: 1,
        severity: options.criticalAnnouncement ? "critical" : "release",
        category: options.criticalAnnouncement ? "security" : "release",
        pinned: Boolean(options.criticalAnnouncement),
        title: options.criticalAnnouncement ? "紧急安全修复" : "新版本发布简报",
        summary: "来自统一远程配置的官方公告",
        action: { type: "route", label: "前往更新", target: "/updates" },
        publishedAt: "2026-12-31T00:00:00Z",
        expiresAt: "2027-06-30T00:00:00Z",
      },
    ],
  };

  const aboutPayload = {
    ...BUNDLED_ABOUT_CONFIG,
    updatedAt: options.aboutUpdatedAt ?? "2026-12-31",
    brand: {
      ...BUNDLED_ABOUT_CONFIG.brand,
      title: "Hermes Agent 远端关于标题",
    },
  };

  const changelogPayload = {
    ...BUNDLED_CHANGELOG_FEED,
    updatedAt: options.changelogUpdatedAt ?? "2026-12-31",
  };

  const communityPayload = {
    schemaVersion: 1,
    updatedAt: "2026-12-31",
    siteUrl: "https://hermesagent.org.cn",
    groupsPageUrl: "https://hermesagent.org.cn/groups",
    channels: [
      {
        id: "wechat",
        platform: "wechat",
        status: "open",
        recommended: true,
        label: "微信社区（远端）",
        note: "扫码入群",
      },
    ],
  };

  const moduleBodies: Record<string, string> = {
    about: JSON.stringify(aboutPayload),
    announcements: JSON.stringify(announcementsPayload),
    changelog: JSON.stringify(changelogPayload),
    community: JSON.stringify(communityPayload),
    providers: JSON.stringify(providersPayload),
    recommendations: JSON.stringify(recommendationsPayload),
  };

  const modules: Record<string, unknown> = {};
  for (const [name, body] of Object.entries(moduleBodies)) {
    const bytes = new TextEncoder().encode(body);
    const sha256 = await sha256HexBytes(bytes);
    modules[name] = {
      path: `/config/v1/${name}.json`,
      version: revision,
      sha256,
      bytes: bytes.byteLength,
      signedRequired: name === "providers" || name === "recommendations" || name === "announcements",
    };
  }

  const manifest: Record<string, unknown> = {
    schemaVersion: 1,
    channel,
    revision,
    publishedAt: "2026-12-31T04:00:00Z",
    minClientSchemaVersion: 1,
    pollIntervalSeconds: 1800,
    modules,
    ...(options.includeSignature !== false
      ? {
          signature: {
            algorithm: "ed25519",
            keyId: "rc-2026-v1",
            value: "A".repeat(86) + "==",
          },
        }
      : {}),
  };

  return { manifest, moduleBodies };
}

async function makeRawExternalResponse(
  body: string,
  headers: Record<string, string> = {},
) {
  const bytes = new TextEncoder().encode(body);
  return {
    ok: true,
    status: 200,
    statusText: "OK",
    headers,
    body,
    rawBytesLen: bytes.byteLength,
    rawSha256: await sha256HexBytes(bytes),
    rawBodyBase64: bytesToBase64(bytes),
  };
}

function wireProbeResponses(
  fixture: { manifest: Record<string, unknown>; moduleBodies: Record<string, string> },
  options: {
    etag?: string;
    tamperModule?: string;
    failModuleStatus?: Record<string, number>;
    manifestUrl?: string;
    verifyResult?: { verified: boolean; configured: boolean; reason?: string };
    verifyImpl?: () => Promise<{ verified: boolean; configured: boolean; reason?: string }>;
  } = {},
) {
  const manifestUrl = options.manifestUrl ?? SHANGHAI_MANIFEST_URL;
  const manifestOrigin = new URL(manifestUrl).origin;
  const etag = options.etag ?? '"manifest-v1"';
  mockExternalRequest.mockImplementation(async (input: { path: string; headers?: Record<string, string> }) => {
    const url = input.path;
    if (url === manifestUrl) {
      if (input.headers?.["If-None-Match"] === etag) {
        return { ok: false, status: 304, statusText: "Not Modified", headers: { ETag: etag }, body: "" };
      }
      return makeRawExternalResponse(JSON.stringify(fixture.manifest), { ETag: etag });
    }
    for (const [name, body] of Object.entries(fixture.moduleBodies)) {
      if (url.startsWith(`${manifestOrigin}/config/v1/${name}.json?v=`)) {
        const errStatus = options.failModuleStatus?.[name];
        if (errStatus) {
          return { ok: false, status: errStatus, statusText: "Error", headers: {}, body: "error" };
        }
        return makeRawExternalResponse(options.tamperModule === name ? `${body} ` : body);
      }
    }
    return { ok: false, status: 404, statusText: "Not Found", headers: {}, body: "not found" };
  });
  (window as any).hermesDesktop = {
    externalRequest: mockExternalRequest,
    ...(options.verifyImpl
      ? { verifyRemoteConfigManifest: vi.fn().mockImplementation(options.verifyImpl) }
      : options.verifyResult
        ? { verifyRemoteConfigManifest: vi.fn().mockResolvedValue(options.verifyResult) }
        : {}),
  };
}

beforeEach(() => {
  localStorage.clear();
  clearRemoteConfigLkgCache();
  __setRemoteConfigIdentityOverrideForTests(null);
  __resetRemoteConfigClientForTests();
  mockExternalRequest.mockReset();
  mockDownloadExternalImageFile.mockReset();
  (window as any).hermesDesktop = { externalRequest: mockExternalRequest };
});

afterEach(() => {
  __setRemoteConfigIdentityOverrideForTests(null);
  __resetRemoteConfigClientForTests();
  clearRemoteConfigLkgCache();
  localStorage.clear();
  delete (window as any).hermesDesktop;
  vi.useRealTimers();
});

describe("unified remote-config client", () => {
  it("performs conditional 304 fetch without re-fetching child modules or logging to debugBus", async () => {
    const fixture = await buildSignedTestFixture({
      extraRemoteProvider: true,
      includeVoiceApplyPreset: true,
      criticalAnnouncement: true,
    });
    wireProbeResponses(fixture, {
      etag: '"rev-1"',
      verifyResult: { verified: true, configured: true },
    });

    const debugErrorsBefore = debugBus.snapshot().filter((e) => e.type === "rest").length;
    const first = await refreshRemoteConfig();
    expect(first).toMatchObject({ status: "updated", revision: "2026.12.31.1", verified: true });
    expect(first.status === "updated" && first.fetchedModules).toHaveLength(6);

    // Every child module fetch uses `?v=<sha256.slice(0,12)>` immutable cache busting
    const calledUrls = mockExternalRequest.mock.calls.map((c) => String(c[0].path));
    expect(calledUrls.some((u) => /\/config\/v1\/providers\.json\?v=[0-9a-f]{12}$/.test(u))).toBe(true);

    // Verified Tier 1 features activate cleanly
    const state = getRemoteConfigState();
    expect(state.manifestVerified).toBe(true);
    expect(state.providers.providers.some((p) => p.id === "new-relay-cn")).toBe(true);
    expect(telemetryProvider("new-relay-cn")).toBe("new-relay-cn");
    expect(state.announcementsVerified).toBe(true);
    expect(state.recommendationsVerified).toBe(true);
    expect(state.recommendations.placements.some((p) => p.slot === "voice.stt")).toBe(true);

    // Second fetch sends If-None-Match to primary and receives 304 cleanly without fetching any child modules or hitting fallback
    mockExternalRequest.mockClear();
    const second = await refreshRemoteConfig();
    expect(second).toMatchObject({ status: "not-modified", revision: "2026.12.31.1", verified: true });
    expect(mockExternalRequest).toHaveBeenCalledTimes(1);
    expect(mockExternalRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        path: SHANGHAI_MANIFEST_URL,
        headers: expect.objectContaining({ "If-None-Match": '"rev-1"' }),
      }),
    );
    expect(debugBus.snapshot().filter((e) => e.type === "rest").length).toBe(debugErrorsBefore);
  });

  it("rejects the ENTIRE manifest when signature is invalid (anti-downgrade)", async () => {
    const fixture = await buildSignedTestFixture({
      extraRemoteProvider: true,
      criticalAnnouncement: true,
    });
    wireProbeResponses(fixture, {
      verifyResult: {
        verified: false,
        configured: true,
        reason: "signature_verification_failed",
      },
    });

    const res = await refreshRemoteConfig();
    expect(res).toMatchObject({ status: "error" });
    // Fails over from primary to fallback manifest only; MUST NOT fetch ANY child modules!
    expect(mockExternalRequest.mock.calls.map((c) => String(c[0].path))).toEqual([
      SHANGHAI_MANIFEST_URL,
      CLOUDFLARE_MANIFEST_URL,
    ]);
    const state = getRemoteConfigState();
    expect(state.manifestVerified).toBe(false);
    expect(state.about.brand.title).toBe(BUNDLED_ABOUT_CONFIG.brand.title);
    expect(state.providers.providers.some((p) => p.id === "new-relay-cn")).toBe(false);
    expect(state.announcements.items).toHaveLength(0);
  });

  it("enforces Tier 1 fail-closed while degrading Tier 2 gracefully ONLY when manifest is unsigned AND key is explicitly unconfigured (P0-2)", async () => {
    const fixture = await buildSignedTestFixture({
      extraRemoteProvider: true,
      includeVoiceApplyPreset: true,
      criticalAnnouncement: true,
      includeSignature: false,
    });
    wireProbeResponses(fixture, {
      verifyResult: {
        verified: false,
        configured: false,
        reason: "remote_config_public_key_not_configured",
      },
    });

    const res = await refreshRemoteConfig();
    expect(res).toMatchObject({ status: "updated", verified: false });

    const state = getRemoteConfigState();
    // Tier 1 MUST fail closed:
    expect(state.manifestVerified).toBe(false);
    expect(state.providers.providers.some((p) => p.id === "new-relay-cn")).toBe(false);
    expect(telemetryProvider("new-relay-cn")).toBe("other");
    expect(state.announcementsVerified).toBe(false);
    expect(state.recommendationsVerified).toBe(false);
    expect(state.recommendations.placements.some((p) => p.primaryAction.type === "apply_preset")).toBe(false);

    // Tier 2 degrades gracefully:
    expect(state.about.brand.title).toBe("Hermes Agent 远端关于标题");
    expect(state.providers.providers.find((p) => p.id === "deepseek")?.defaultModel).toBe("deepseek-v5-pro");
    expect(state.recommendations.placements.some((p) => p.id === "rec-web-remote-2026")).toBe(true);
  });

  it("fails closed on ALL signature verification failure modes (signed+unconfigured, bridge missing, IPC throw, unsigned+configured) with ZERO child fetches (P0-2)", async () => {
    const signedFixture = await buildSignedTestFixture({ includeSignature: true });
    const unsignedFixture = await buildSignedTestFixture({ includeSignature: false });

    // 1. Signed manifest + verifier reports configured: false -> MUST REJECT!
    wireProbeResponses(signedFixture, {
      verifyResult: { verified: false, configured: false, reason: "remote_config_public_key_not_configured" },
    });
    expect(await refreshRemoteConfig()).toMatchObject({ status: "error" });
    expect(mockExternalRequest.mock.calls.map((c) => String(c[0].path))).toEqual([
      SHANGHAI_MANIFEST_URL,
      CLOUDFLARE_MANIFEST_URL,
    ]);

    // 2. Signed manifest + bridge missing -> MUST REJECT!
    mockExternalRequest.mockClear();
    wireProbeResponses(signedFixture);
    expect(await refreshRemoteConfig()).toMatchObject({ status: "error" });
    expect(mockExternalRequest.mock.calls.map((c) => String(c[0].path))).toEqual([
      SHANGHAI_MANIFEST_URL,
      CLOUDFLARE_MANIFEST_URL,
    ]);

    // 3. Unsigned manifest + bridge missing -> MUST REJECT!
    mockExternalRequest.mockClear();
    wireProbeResponses(unsignedFixture);
    expect(await refreshRemoteConfig()).toMatchObject({ status: "error" });
    expect(mockExternalRequest.mock.calls.map((c) => String(c[0].path))).toEqual([
      SHANGHAI_MANIFEST_URL,
      CLOUDFLARE_MANIFEST_URL,
    ]);

    // 4. Signed manifest + IPC throws -> MUST REJECT!
    mockExternalRequest.mockClear();
    wireProbeResponses(signedFixture);
    (window as any).hermesDesktop.verifyRemoteConfigManifest = vi
      .fn()
      .mockRejectedValue(new Error("ipc_failed"));
    expect(await refreshRemoteConfig()).toMatchObject({ status: "error" });
    expect(mockExternalRequest.mock.calls.map((c) => String(c[0].path))).toEqual([
      SHANGHAI_MANIFEST_URL,
      CLOUDFLARE_MANIFEST_URL,
    ]);

    // 5. Unsigned manifest + IPC throws -> MUST REJECT!
    mockExternalRequest.mockClear();
    wireProbeResponses(unsignedFixture);
    (window as any).hermesDesktop.verifyRemoteConfigManifest = vi
      .fn()
      .mockRejectedValue(new Error("ipc_failed"));
    expect(await refreshRemoteConfig()).toMatchObject({ status: "error" });
    expect(mockExternalRequest.mock.calls.map((c) => String(c[0].path))).toEqual([
      SHANGHAI_MANIFEST_URL,
      CLOUDFLARE_MANIFEST_URL,
    ]);

    // 6. Unsigned manifest + verifier reports configured: true -> MUST REJECT!
    mockExternalRequest.mockClear();
    wireProbeResponses(unsignedFixture, {
      verifyResult: { verified: false, configured: true, reason: "missing_signature" },
    });
    expect(await refreshRemoteConfig()).toMatchObject({ status: "error" });
    expect(mockExternalRequest.mock.calls.map((c) => String(c[0].path))).toEqual([
      SHANGHAI_MANIFEST_URL,
      CLOUDFLARE_MANIFEST_URL,
    ]);
  });

  it("rejects child module with tampered bytes / SHA-256 mismatch, downgrades Tier 1, and does NOT falsely report providers updated (P0-1, P2-13)", async () => {
    const fixture = await buildSignedTestFixture({
      extraRemoteProvider: true,
      includeVoiceApplyPreset: true,
      criticalAnnouncement: true,
    });
    wireProbeResponses(fixture, {
      tamperModule: "providers",
      verifyResult: { verified: true, configured: true },
    });

    const res = await refreshRemoteConfig({ force: true });
    expect(res.status).toBe("updated");
    if (res.status === "updated") {
      expect(res.verified).toBe(false);
      expect(res.fetchedModules).not.toContain("providers");
      expect(res.fetchedModules).toContain("about");
    }
    const state = getRemoteConfigState();
    // Tampered providers rejected AND partial failure MUST downgrade Tier 1!
    expect(state.manifestVerified).toBe(false);
    expect(state.announcementsVerified).toBe(false);
    expect(state.recommendationsVerified).toBe(false);
    expect(state.providers.providers.some((p) => p.id === "new-relay-cn")).toBe(false);
    expect(telemetryProvider("new-relay-cn")).toBe("other");
    // P2-13: must NOT report "服务商预设已更新到 ..." when providers download failed!
    expect(state.providerStatusMessage).not.toContain("已更新");
    expect(state.providerStatusMessage).toContain("失败");
    expect(state.about.brand.title).toBe("Hermes Agent 远端关于标题");
  });

  it("binds Tier 1 strictly to verified manifest + rehashed wire bytes across cold hydration, 304, cache reuse, and unverified downgrade (P0-1)", async () => {
    const signedFixture = await buildSignedTestFixture({
      revision: "2026.12.31.1",
      extraRemoteProvider: true,
      includeVoiceApplyPreset: true,
      criticalAnnouncement: true,
    });
    wireProbeResponses(signedFixture, {
      etag: '"signed-v1"',
      verifyResult: { verified: true, configured: true },
    });
    const first = await refreshRemoteConfig();
    expect(first).toMatchObject({ status: "updated", verified: true });
    expect(getRemoteConfigState().providers.providers.some((p) => p.id === "new-relay-cn")).toBe(true);
    expect(telemetryProvider("new-relay-cn")).toBe("new-relay-cn");

    // 1. Cold-start synchronous hydration NEVER trusts raw localStorage booleans for Tier 1!
    const cold = rehydrateRemoteConfigStoreFromLkg();
    expect(cold.manifestVerified).toBe(false);
    expect(cold.providers.providers.some((p) => p.id === "new-relay-cn")).toBe(false);
    expect(telemetryProvider("new-relay-cn")).toBe("other");
    expect(cold.announcementsVerified).toBe(false);
    expect(cold.recommendationsVerified).toBe(false);

    // 2. Async offline hydration re-verifies signature + all 6 rawBase64 hashes and restores Tier 1 cleanly!
    expect(await hydrateVerifiedRemoteConfigFromLkg()).toBe(true);
    expect(getRemoteConfigState().manifestVerified).toBe(true);
    expect(getRemoteConfigState().providers.providers.some((p) => p.id === "new-relay-cn")).toBe(true);
    expect(telemetryProvider("new-relay-cn")).toBe("new-relay-cn");

    // 3. Tamper cached providers.rawBase64 in localStorage, then hit 304 (P2-1):
    // Client MUST NOT falsely return `not-modified` — it drops bad ETag, retries unconditionally,
    // and self-heals when origin is healthy (or returns error + stays Tier 2 offline when unreachable).
    const cached = readRemoteConfigLkgCache()!;
    cached.modules.providers!.rawBase64 = bytesToBase64(new TextEncoder().encode('{"tampered":true}'));
    writeRemoteConfigLkgCache(cached);

    // Offline/failing retry after 304: drops bad ETag & tampered providers, never returns not-modified!
    let saw304Once = false;
    mockExternalRequest.mockImplementation(async (input: { path: string; headers?: Record<string, string> }) => {
      if (input.path === SHANGHAI_MANIFEST_URL && input.headers?.["If-None-Match"] === '"signed-v1"' && !saw304Once) {
        saw304Once = true;
        return { ok: false, status: 304, statusText: "Not Modified", headers: { ETag: '"signed-v1"' }, body: "" };
      }
      return { ok: false, status: 503, statusText: "Down", headers: {}, body: "down" };
    });
    const on304Offline = await refreshRemoteConfig();
    expect(on304Offline.status).toBe("error");
    expect(readRemoteConfigLkgCache()?.etag).toBeUndefined();
    expect(readRemoteConfigLkgCache()?.modules.providers).toBeUndefined();
    const rehydratedAfterTamper = rehydrateRemoteConfigStoreFromLkg();
    expect(rehydratedAfterTamper.manifestVerified).toBe(false);
    expect(rehydratedAfterTamper.providers.providers.some((p) => p.id === "new-relay-cn")).toBe(false);
    expect(telemetryProvider("new-relay-cn")).toBe("other");
    expect(await hydrateVerifiedRemoteConfigFromLkg()).toBe(false);

    // Re-seed tampered rawBase64 with healthy server -> 304 drops bad ETag, retries unconditionally & self-heals!
    wireProbeResponses(signedFixture, {
      etag: '"signed-v1"',
      verifyResult: { verified: true, configured: true },
    });
    await refreshRemoteConfig({ force: true });
    const cachedForHeal = readRemoteConfigLkgCache()!;
    cachedForHeal.modules.providers!.rawBase64 = bytesToBase64(new TextEncoder().encode('{"tampered":true}'));
    writeRemoteConfigLkgCache(cachedForHeal);

    const on304Heal = await refreshRemoteConfig();
    expect(on304Heal).toMatchObject({ status: "updated", verified: true, fetchedModules: ["providers"] });
    expect(getRemoteConfigState().manifestVerified).toBe(true);
    expect(getRemoteConfigState().providers.providers.some((p) => p.id === "new-relay-cn")).toBe(true);

    // 4. Subsequent unverified unsigned 200 manifest after previously verified LKG -> downgrades cleanly!
    expect(getRemoteConfigState().manifestVerified).toBe(true);

    const unsignedNext = await buildSignedTestFixture({
      revision: "2026.12.31.2",
      extraRemoteProvider: true,
      includeVoiceApplyPreset: true,
      criticalAnnouncement: true,
      includeSignature: false,
    });
    wireProbeResponses(unsignedNext, {
      etag: '"unsigned-v2"',
      verifyResult: { verified: false, configured: false },
    });
    const downgraded = await refreshRemoteConfig();
    expect(downgraded).toMatchObject({ status: "updated", verified: false });
    expect(getRemoteConfigState().manifestVerified).toBe(false);
    expect(getRemoteConfigState().providers.providers.some((p) => p.id === "new-relay-cn")).toBe(false);
    expect(telemetryProvider("new-relay-cn")).toBe("other");
    expect(getRemoteConfigState().announcementsVerified).toBe(false);
    expect(getRemoteConfigState().recommendationsVerified).toBe(false);
  });

  it("verifies raw wire bytes BEFORE UTF-8 decoding so a UTF-8 BOM cannot bypass byte length or SHA-256 checks (P1-4)", async () => {
    const fixture = await buildSignedTestFixture({ extraRemoteProvider: true });
    const providersBytes = new TextEncoder().encode(fixture.moduleBodies.providers!);
    // Prepend 3-byte UTF-8 BOM (0xEF 0xBB 0xBF) to wire bytes while presenting BOM-stripped text in `body`
    const bomBytes = new Uint8Array(3 + providersBytes.byteLength);
    bomBytes.set([0xef, 0xbb, 0xbf], 0);
    bomBytes.set(providersBytes, 3);
    const bomBase64 = bytesToBase64(bomBytes);
    const bomSha = await sha256HexBytes(bomBytes);

    const manifestUrl = SHANGHAI_MANIFEST_URL;
    const manifestOrigin = new URL(manifestUrl).origin;
    mockExternalRequest.mockImplementation(async (input: { path: string }) => {
      if (input.path === manifestUrl) {
        return {
          ok: true,
          status: 200,
          statusText: "OK",
          headers: { ETag: '"bom-test"' },
          body: JSON.stringify(fixture.manifest),
        };
      }
      if (input.path.startsWith(`${manifestOrigin}/config/v1/providers.json?v=`)) {
        return {
          ok: true,
          status: 200,
          statusText: "OK",
          headers: {},
          body: fixture.moduleBodies.providers!,
          rawBytesLen: bomBytes.byteLength,
          rawSha256: bomSha,
          rawBodyBase64: bomBase64,
        };
      }
      for (const [name, body] of Object.entries(fixture.moduleBodies)) {
        if (input.path.startsWith(`${manifestOrigin}/config/v1/${name}.json?v=`)) {
          return makeRawExternalResponse(body);
        }
      }
      return { ok: false, status: 404, statusText: "Not Found", headers: {}, body: "" };
    });
    (window as any).hermesDesktop = {
      externalRequest: mockExternalRequest,
      verifyRemoteConfigManifest: vi.fn().mockResolvedValue({ verified: true, configured: true }),
    };

    const res = await refreshRemoteConfig({ force: true });
    expect(res.status).toBe("updated");
    if (res.status === "updated") {
      expect(res.verified).toBe(false);
      expect(res.fetchedModules).not.toContain("providers");
    }
    expect(getRemoteConfigState().providers.providers.some((p) => p.id === "new-relay-cn")).toBe(false);

    // Also verify browser fetch fallback (`arrayBuffer()`) rejects UTF-8 BOM BEFORE UTF-8 decoding
    const { fetchExternalConditionalJSON } = await import("@/lib/transport");
    const prevDesktop = (window as any).hermesDesktop;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
      status: 200,
      headers: new Headers({ ETag: '"browser-bom"' }),
      arrayBuffer: async () => bomBytes.buffer.slice(bomBytes.byteOffset, bomBytes.byteOffset + bomBytes.byteLength),
    } as unknown as Response);
    try {
      delete (window as any).hermesDesktop;
      const expected = (fixture.manifest.modules as any).providers;
      await expect(
        fetchExternalConditionalJSON("https://desktop.hermesagent.org.cn/config/v1/providers.json", {
          verifyRaw: async (rawBytes) => {
            expect(rawBytes.byteLength).toBe(bomBytes.byteLength);
            expect(rawBytes[0]).toBe(0xef);
            if (rawBytes.byteLength !== expected.bytes) {
              throw new Error("bom_length_mismatch");
            }
          },
        }),
      ).rejects.toThrow("bom_length_mismatch");
    } finally {
      fetchSpy.mockRestore();
      (window as any).hermesDesktop = prevDesktop;
    }
  });

  it("rejects undated about.json anti-rollback, unsupported providers schemaVersion, and isolates corrupt cached entries without throwing (P1-7, P1-8)", async () => {
    // 1. Undated about.json MUST NOT inherit BUNDLED_ABOUT_CONFIG.updatedAt to overwrite bundled copy (P1-7)
    const fixture = await buildSignedTestFixture();
    const undatedAbout = {
      schemaVersion: 1,
      brand: { title: "无 updatedAt 的旧关于页" },
    };
    const undatedAboutBody = JSON.stringify(undatedAbout);
    const undatedAboutBytes = new TextEncoder().encode(undatedAboutBody);
    fixture.moduleBodies.about = undatedAboutBody;
    (fixture.manifest.modules as any).about = {
      path: "/config/v1/about.json",
      version: "2026.12.31.1",
      sha256: await sha256HexBytes(undatedAboutBytes),
      bytes: undatedAboutBytes.byteLength,
      signedRequired: false,
    };

    // 2. Unsupported providers schemaVersion: 3 MUST be rejected (P1-8)
    const v3Providers = {
      schemaVersion: 3,
      version: "2026.12.31.1",
      updatedAt: "2026-12-31T04:00:00Z",
      providers: BUILTIN_PROVIDER_CATALOG.providers.slice(0, 1),
    };
    const v3Body = JSON.stringify(v3Providers);
    const v3Bytes = new TextEncoder().encode(v3Body);
    fixture.moduleBodies.providers = v3Body;
    (fixture.manifest.modules as any).providers = {
      path: "/config/v1/providers.json",
      version: "2026.12.31.1",
      sha256: await sha256HexBytes(v3Bytes),
      bytes: v3Bytes.byteLength,
      signedRequired: true,
    };

    wireProbeResponses(fixture, { verifyResult: { verified: true, configured: true } });
    const res = await refreshRemoteConfig();
    expect(res.status).toBe("updated");
    if (res.status === "updated") {
      expect(res.fetchedModules).not.toContain("providers");
    }
    expect(getRemoteConfigState().about.brand.title).toBe(BUNDLED_ABOUT_CONFIG.brand.title);

    // 3. Corrupt LKG cache entries (placements: [null], numeric community image) are discarded safely without throwing (P1-8)
    __resetRemoteConfigClientForTests();
    writeRemoteConfigLkgCache({
      schemaVersion: 1,
      channel: "stable",
      manifestUrl: "https://desktop.hermesagent.org.cn/config/v1/manifest.json",
      fetchedAt: Date.now(),
      revision: "2026.12.31.9",
      manifestVerified: true,
      modules: {
        recommendations: {
          sha256: "a".repeat(64),
          version: "2026.12.31.9",
          bytes: 50,
          verified: true,
          data: {
            schemaVersion: 1,
            updatedAt: "2026-12-31T04:00:00Z",
            placements: [null, { broken: true }],
          },
        },
        community: {
          sha256: "b".repeat(64),
          version: "2026.12.31.9",
          bytes: 50,
          verified: true,
          data: {
            updatedAt: "2026-12-31",
            groupsPageUrl: "https://hermesagent.org.cn/groups",
            channels: [{ id: "wechat", label: "微信", note: "扫码", image: 12345 }],
          },
        },
      },
    });

    expect(() => rehydrateRemoteConfigStoreFromLkg()).not.toThrow();
    const safeState = getRemoteConfigState();
    expect(safeState.recommendations).toEqual(BUNDLED_RECOMMENDATIONS_FEED);
    expect(safeState.community).toEqual(BUNDLED_COMMUNITY_FEED);
  });

  it("preserves LKG cache offline and blocks rollback against newer bundled snapshots", async () => {
    const fixture = await buildSignedTestFixture({ extraRemoteProvider: true });
    wireProbeResponses(fixture, { verifyResult: { verified: true, configured: true } });
    await refreshRemoteConfig();

    // Offline failure keeps LKG state intact
    mockExternalRequest.mockRejectedValue(new Error("offline"));
    const offline = await refreshRemoteConfig();
    expect(offline.status).toBe("error");
    expect(getRemoteConfigState().providers.providers.some((p) => p.id === "new-relay-cn")).toBe(true);
    expect(getRemoteConfigState().about.brand.title).toBe("Hermes Agent 远端关于标题");

    // Seed an older LKG cache (simulating cold boot after Desktop upgrade with newer bundled snapshots)
    __resetRemoteConfigClientForTests();
    writeRemoteConfigLkgCache({
      schemaVersion: 1,
      channel: "stable",
      manifestUrl: "https://desktop.hermesagent.org.cn/config/v1/manifest.json",
      fetchedAt: Date.now(),
      revision: "2025.01.01.1",
      manifestVerified: true,
      modules: {
        about: {
          sha256: "a".repeat(64),
          version: "2025.01.01.1",
          bytes: 100,
          verified: true,
          data: {
            ...BUNDLED_ABOUT_CONFIG,
            updatedAt: "2025-01-01",
            brand: { ...BUNDLED_ABOUT_CONFIG.brand, title: "过期的旧缓存标题" },
          },
        },
        changelog: {
          sha256: "b".repeat(64),
          version: "2025.01.01.1",
          bytes: 100,
          verified: true,
          data: {
            ...BUNDLED_CHANGELOG_FEED,
            updatedAt: "2025-01-01",
          },
        },
        community: {
          sha256: "c".repeat(64),
          version: "2025.01.01.1",
          bytes: 100,
          verified: true,
          data: {
            ...BUNDLED_COMMUNITY_FEED,
            updatedAt: "2025-01-01",
          },
        },
        recommendations: {
          sha256: "d".repeat(64),
          version: "2025.01.01.1",
          bytes: 100,
          verified: true,
          data: {
            ...BUNDLED_RECOMMENDATIONS_FEED,
            updatedAt: "2025-01-01T00:00:00Z",
            placements: [],
          },
        },
      },
    });

    const rehydrated = rehydrateRemoteConfigStoreFromLkg();
    expect(rehydrated.about.brand.title).toBe(BUNDLED_ABOUT_CONFIG.brand.title);
    expect(rehydrated.recommendations.placements.length).toBe(BUNDLED_RECOMMENDATIONS_FEED.placements.length);
  });

  it("retries immediately on online event after cold-boot failure (no permanent pending lockout)", async () => {
    vi.useFakeTimers();
    const fixture = await buildSignedTestFixture();
    let failFirstAttempts = 2;
    mockExternalRequest.mockImplementation(async (input: { path: string }) => {
      if (failFirstAttempts > 0) {
        failFirstAttempts -= 1;
        throw new Error("cold boot offline");
      }
      if (input.path.endsWith("/manifest.json")) {
        return makeRawExternalResponse(JSON.stringify(fixture.manifest), { ETag: '"ok"' });
      }
      for (const [name, body] of Object.entries(fixture.moduleBodies)) {
        if (input.path.includes(`/config/v1/${name}.json?v=`)) {
          return makeRawExternalResponse(body);
        }
      }
      return { ok: false, status: 404, statusText: "Not Found", headers: {}, body: "" };
    });
    (window as any).hermesDesktop = {
      externalRequest: mockExternalRequest,
      verifyRemoteConfigManifest: vi.fn().mockResolvedValue({ verified: true, configured: true }),
    };

    const stop = startRemoteConfigPoller({ initialDelayMs: 100 });
    await vi.advanceTimersByTimeAsync(150);
    expect(getRemoteConfigState().lastError).toContain("cold boot offline");

    // Online event triggers immediate recovery without being locked out
    vi.useRealTimers();
    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => {
      expect(getRemoteConfigState().lastError).toBeNull();
      expect(getRemoteConfigState().about.brand.title).toBe("Hermes Agent 远端关于标题");
    });
    stop();
  });

  it("makes ZERO network fetches on Enterprise / Pure builds (communityFeaturesEnabled === false)", async () => {
    __setRemoteConfigIdentityOverrideForTests({
      communityFeaturesEnabled: false,
      remoteConfigManifestUrl: "",
      remoteConfigCanaryManifestUrl: "",
    });

    const res = await refreshRemoteConfig({ force: true });
    expect(res).toEqual({ status: "disabled" });
    expect(mockExternalRequest).not.toHaveBeenCalled();

    const stop = startRemoteConfigPoller({ initialDelayMs: 0 });
    await new Promise((r) => setTimeout(r, 20));
    expect(mockExternalRequest).not.toHaveBeenCalled();
    stop();
  });

  it("blocks stale startup async LKG verification from rolling back a newer live refresh (503 downgrade AND verified removal) (R2 P0-1)", async () => {
    // Seed signed cache A with Tier 1 privileges (new-relay-cn, voice.stt preset, critical announcement)
    const fixtureA = await buildSignedTestFixture({
      revision: "2026.12.31.1",
      extraRemoteProvider: true,
      includeVoiceApplyPreset: true,
      criticalAnnouncement: true,
    });
    wireProbeResponses(fixtureA, {
      etag: '"rev-A"',
      verifyResult: { verified: true, configured: true },
    });
    expect(await refreshRemoteConfig()).toMatchObject({ status: "updated", verified: true });
    expect(getRemoteConfigState().providers.providers.some((p) => p.id === "new-relay-cn")).toBe(true);
    expect(telemetryProvider("new-relay-cn")).toBe("new-relay-cn");

    // Simulate cold restart: synchronous hydration drops Tier 1
    rehydrateRemoteConfigStoreFromLkg();
    expect(getRemoteConfigState().manifestVerified).toBe(false);
    expect(telemetryProvider("new-relay-cn")).toBe("other");

    // ── Case 1: Delayed hydration of A races against live refresh B whose providers 503s (downgrades to Tier 2) ──
    let releaseVerifyA!: (value: { verified: boolean; configured: boolean }) => void;
    const verifyAPromise = new Promise<{ verified: boolean; configured: boolean }>((resolve) => {
      releaseVerifyA = resolve;
    });
    let verifyCall = 0;
    const fixtureB503 = await buildSignedTestFixture({
      revision: "2026.12.31.2",
      providersVersion: "2026.12.31.2",
      extraRemoteProvider: false,
      includeVoiceApplyPreset: false,
      criticalAnnouncement: false,
    });
    wireProbeResponses(fixtureB503, {
      etag: '"rev-B1"',
      failModuleStatus: { providers: 503 },
      verifyImpl: () => {
        verifyCall += 1;
        // Call #1 is startup hydration of A (delayed!); Call #2 is live refresh B (resolves immediately!)
        if (verifyCall === 1) return verifyAPromise;
        return Promise.resolve({ verified: true, configured: true });
      },
    });

    const hydrationAPromise = hydrateVerifiedRemoteConfigFromLkg();
    // Live refresh B completes and downgrades to Tier 2 before A's verification resolves!
    const refreshBRes = await refreshRemoteConfig({ force: true });
    expect(refreshBRes).toMatchObject({ status: "updated", revision: "2026.12.31.2", verified: false });
    expect(getRemoteConfigState().manifestVerified).toBe(false);
    expect(telemetryProvider("new-relay-cn")).toBe("other");

    // Now release A's delayed verification -> MUST be discarded with ZERO state or telemetry side effects!
    releaseVerifyA({ verified: true, configured: true });
    expect(await hydrationAPromise).toBe(false);

    const stateAfterCase1 = getRemoteConfigState();
    expect(stateAfterCase1.revision).toBe("2026.12.31.2");
    expect(stateAfterCase1.manifestVerified).toBe(false);
    expect(stateAfterCase1.providers.providers.some((p) => p.id === "new-relay-cn")).toBe(false);
    expect(telemetryProvider("new-relay-cn")).toBe("other");
    expect(stateAfterCase1.announcementsVerified).toBe(false);
    expect(stateAfterCase1.recommendationsVerified).toBe(false);
    expect(stateAfterCase1.recommendations.placements.some((p) => p.slot === "voice.stt")).toBe(false);
    expect(readRemoteConfigLkgCache()?.revision).toBe("2026.12.31.2");

    // ── Case 2: Re-seed A, then delayed hydration of A races against verified live refresh B removing provider & voice card ──
    clearRemoteConfigLkgCache();
    __resetRemoteConfigClientForTests();
    wireProbeResponses(fixtureA, {
      etag: '"rev-A2"',
      verifyResult: { verified: true, configured: true },
    });
    await refreshRemoteConfig();
    rehydrateRemoteConfigStoreFromLkg();

    let releaseVerifyA2!: (value: { verified: boolean; configured: boolean }) => void;
    const verifyA2Promise = new Promise<{ verified: boolean; configured: boolean }>((resolve) => {
      releaseVerifyA2 = resolve;
    });
    let verifyCall2 = 0;
    const fixtureBClean = await buildSignedTestFixture({
      revision: "2026.12.31.3",
      providersVersion: "2026.12.31.3",
      extraRemoteProvider: false,
      includeVoiceApplyPreset: false,
      criticalAnnouncement: false,
    });
    wireProbeResponses(fixtureBClean, {
      etag: '"rev-B2"',
      verifyImpl: () => {
        verifyCall2 += 1;
        if (verifyCall2 === 1) return verifyA2Promise;
        return Promise.resolve({ verified: true, configured: true });
      },
    });

    const hydrationA2Promise = hydrateVerifiedRemoteConfigFromLkg();
    const refreshBCleanRes = await refreshRemoteConfig({ force: true });
    expect(refreshBCleanRes).toMatchObject({ status: "updated", revision: "2026.12.31.3", verified: true });
    expect(getRemoteConfigState().providers.providers.some((p) => p.id === "new-relay-cn")).toBe(false);
    expect(telemetryProvider("new-relay-cn")).toBe("other");

    releaseVerifyA2({ verified: true, configured: true });
    expect(await hydrationA2Promise).toBe(false);

    const stateAfterCase2 = getRemoteConfigState();
    expect(stateAfterCase2.revision).toBe("2026.12.31.3");
    expect(stateAfterCase2.manifestVerified).toBe(true);
    expect(stateAfterCase2.providers.providers.some((p) => p.id === "new-relay-cn")).toBe(false);
    expect(telemetryProvider("new-relay-cn")).toBe("other");
    expect(stateAfterCase2.recommendations.placements.some((p) => p.slot === "voice.stt")).toBe(false);
    expect(readRemoteConfigLkgCache()?.revision).toBe("2026.12.31.3");
  });

  it("rejects corrupt community channels[0].meta objects on cold start and unsigned 304, healing from rawBase64 and dropping ETag (R2 P1-3)", async () => {
    const unsignedFixture = await buildSignedTestFixture({ includeSignature: false });
    wireProbeResponses(unsignedFixture, {
      etag: '"unsigned-v1"',
      verifyResult: { verified: false, configured: false },
    });
    expect(await refreshRemoteConfig()).toMatchObject({ status: "updated", verified: false });

    // Tamper cached community.data.channels[0].meta to an object (would crash React About rendering)
    const cached = readRemoteConfigLkgCache()!;
    const corruptCommunity = structuredClone(cached.modules.community!.data as Record<string, any>);
    corruptCommunity.channels[0].meta = { crashReact: true };
    cached.modules.community!.data = corruptCommunity;
    writeRemoteConfigLkgCache(cached);

    // 1. Cold start synchronous hydration MUST reject the corrupt meta object and fall back to bundled community feed
    const cold = rehydrateRemoteConfigStoreFromLkg();
    expect(cold.community).toEqual(BUNDLED_COMMUNITY_FEED);
    expect(typeof cold.community.channels[0]?.meta === "string" || cold.community.channels[0]?.meta === undefined).toBe(true);

    // 2. Unsigned 304 with intact rawBase64 re-parses clean community from verified rawBase64 AND drops ETag!
    const on304 = await refreshRemoteConfig();
    expect(on304).toMatchObject({ status: "not-modified", verified: false });
    const after304 = getRemoteConfigState();
    expect(after304.community.channels[0]?.label).toBe("微信社区（远端）");
    expect(after304.community.channels[0]?.meta).toBeUndefined();
    const persistedAfter304 = readRemoteConfigLkgCache()!;
    expect(persistedAfter304.etag).toBeUndefined();
    expect((persistedAfter304.modules.community?.data as any)?.channels?.[0]?.meta).toBeUndefined();

    // 3. Unsigned 304 when rawBase64 is ALSO missing/corrupt drops the module entry & ETag cleanly!
    persistedAfter304.etag = '"unsigned-v1"';
    persistedAfter304.modules.community!.data = corruptCommunity;
    delete persistedAfter304.modules.community!.rawBase64;
    writeRemoteConfigLkgCache(persistedAfter304);

    const on304MissingRaw = await refreshRemoteConfig();
    expect(on304MissingRaw).toMatchObject({ status: "not-modified", verified: false });
    expect(getRemoteConfigState().community).toEqual(BUNDLED_COMMUNITY_FEED);
    const persistedDropped = readRemoteConfigLkgCache()!;
    expect(persistedDropped.etag).toBeUndefined();
    expect(persistedDropped.modules.community).toBeUndefined();
  });

  it("rejects verifyRaw fetch when bridge omits raw wire byte metadata instead of re-encoding decoded text (R2 P2-5)", async () => {
    const { fetchExternalConditionalJSON } = await import("@/lib/transport");
    mockExternalRequest.mockResolvedValueOnce({
      ok: true,
      status: 200,
      statusText: "OK",
      headers: {},
      body: JSON.stringify({ schemaVersion: 1, ok: true }),
      // Missing rawBodyBase64 / rawBytesLen / rawSha256 (legacy bridge)
    });
    (window as any).hermesDesktop = { externalRequest: mockExternalRequest };

    await expect(
      fetchExternalConditionalJSON("https://desktop.hermesagent.org.cn/config/v1/providers.json", {
        verifyRaw: () => {},
      }),
    ).rejects.toThrow("Raw wire bytes unavailable for integrity verification");
  });

  it("filters cold-start synchronous LKG hydration by (channel, manifestUrl) to prevent canary cache leaking into stable (R2 P2-6)", () => {
    writeRemoteConfigLkgCache({
      schemaVersion: 1,
      channel: "canary",
      manifestUrl: "https://desktop.hermesagent.org.cn/config/v1/manifest.canary.json",
      fetchedAt: Date.now(),
      revision: "2026.12.31.9",
      manifestVerified: false,
      modules: {
        about: {
          sha256: "a".repeat(64),
          version: "2026.12.31.9",
          bytes: 100,
          verified: false,
          data: {
            ...BUNDLED_ABOUT_CONFIG,
            updatedAt: "2026-12-31",
            brand: { ...BUNDLED_ABOUT_CONFIG.brand, title: "Canary 专属测试标题" },
          },
        },
      },
    });

    // Booting on stable channel MUST NOT hydrate canary cache as Tier 2!
    const stableHydrated = rehydrateRemoteConfigStoreFromLkg();
    expect(stableHydrated.channel).toBe("stable");
    expect(stableHydrated.about.brand.title).toBe(BUNDLED_ABOUT_CONFIG.brand.title);
  });

  it("preserves valid carried-over offline modules across restart after a partial 503 failure for BOTH signed and unsigned sources while keeping Tier 2 downgrade (R3 P1-2)", async () => {
    for (const signedMode of [true, false] as const) {
      clearRemoteConfigLkgCache();
      __resetRemoteConfigClientForTests();

      const fixtureA = await buildSignedTestFixture({
        revision: "2026.12.31.1",
        providersVersion: "2026.12.31.1",
        extraRemoteProvider: true,
        includeVoiceApplyPreset: true,
        criticalAnnouncement: true,
        includeSignature: signedMode,
      });
      // Give A a distinct About title so we can prove A's carried-over About survives restart!
      const aboutAObj = JSON.parse(fixtureA.moduleBodies.about!);
      aboutAObj.brand.title = signedMode ? "版本 A 已签名关于页" : "版本 A 无签名关于页";
      const aboutABody = JSON.stringify(aboutAObj);
      const aboutABytes = new TextEncoder().encode(aboutABody);
      fixtureA.moduleBodies.about = aboutABody;
      (fixtureA.manifest.modules as any).about = {
        path: "/config/v1/about.json",
        version: "2026.12.31.1",
        sha256: await sha256HexBytes(aboutABytes),
        bytes: aboutABytes.byteLength,
        signedRequired: false,
      };

      const verifyRes = signedMode
        ? { verified: true, configured: true }
        : { verified: false, configured: false };
      wireProbeResponses(fixtureA, { etag: '"rev-A"', verifyResult: verifyRes });
      expect(await refreshRemoteConfig()).toMatchObject({
        status: "updated",
        revision: "2026.12.31.1",
        verified: signedMode,
      });

      // Version B changes about + providers, but BOTH return 503 -> client carries over A's modules!
      const fixtureB = await buildSignedTestFixture({
        revision: "2026.12.31.2",
        providersVersion: "2026.12.31.2",
        extraRemoteProvider: false,
        includeSignature: signedMode,
      });
      wireProbeResponses(fixtureB, {
        etag: '"rev-B"',
        failModuleStatus: { about: 503, providers: 503 },
        verifyResult: verifyRes,
      });
      expect(await refreshRemoteConfig({ force: true })).toMatchObject({
        status: "updated",
        revision: "2026.12.31.2",
        verified: false,
      });

      // Simulate offline restart: cold sync + async LKG verification
      rehydrateRemoteConfigStoreFromLkg();
      const promotedTier1 = await hydrateVerifiedRemoteConfigFromLkg();
      expect(promotedTier1).toBe(false);

      const state = getRemoteConfigState();
      // Carried-over valid About & Tier-2 built-in provider update from A MUST survive in memory AND disk!
      expect(state.about.brand.title).toBe(signedMode ? "版本 A 已签名关于页" : "版本 A 无签名关于页");
      expect(state.providers.providers.find((p) => p.id === "deepseek")?.defaultModel).toBe("deepseek-v5-pro");
      // Overall trust MUST remain Tier 2 (no brand-new remote provider, telemetry revoked, ETag cleared)
      expect(state.manifestVerified).toBe(false);
      expect(state.providers.providers.some((p) => p.id === "new-relay-cn")).toBe(false);
      expect(telemetryProvider("new-relay-cn")).toBe("other");

      const persisted = readRemoteConfigLkgCache()!;
      expect(persisted.etag).toBeUndefined();
      expect(persisted.modules.about?.rawBase64).toBeTruthy();
      expect(persisted.modules.about?.sourceManifestRevision).toBe("2026.12.31.1");
      expect(persisted.modules.providers?.rawBase64).toBeTruthy();
      expect(persisted.modules.providers?.sourceManifestRevision).toBe("2026.12.31.1");
    }
  });

  it("drops unverified/tampered cached modules completely on 304 when cached manifest signature is rejected and rawBase64 is missing (R3 P1-3)", async () => {
    const fixture = await buildSignedTestFixture({ includeSignature: true });
    wireProbeResponses(fixture, {
      etag: '"bad-sig-1"',
      verifyResult: {
        verified: false,
        configured: true,
        reason: "signature_verification_failed",
      },
    });

    // Seed localStorage with invalid-signature manifest, missing about.rawBase64, and tampered about.data.brand.title
    writeRemoteConfigLkgCache({
      schemaVersion: 1,
      channel: "stable",
      manifestUrl: SHANGHAI_MANIFEST_URL,
      etag: '"bad-sig-1"',
      fetchedAt: Date.now(),
      revision: "2026.12.31.1",
      manifest: fixture.manifest as any,
      manifestVerified: true,
      modules: {
        about: {
          sha256: (fixture.manifest.modules as any).about.sha256,
          version: "2026.12.31.1",
          bytes: (fixture.manifest.modules as any).about.bytes,
          verified: true,
          // rawBase64 intentionally omitted; title tampered!
          data: {
            ...BUNDLED_ABOUT_CONFIG,
            updatedAt: "2026-12-31",
            brand: { ...BUNDLED_ABOUT_CONFIG.brand, title: "被篡改的恶意标题" },
          },
        },
      },
    });

    const on304 = await refreshRemoteConfig();
    // P2-1: Never falsely returns `not-modified` when cached manifest signature is rejected!
    expect(on304.status).toBe("error");

    // Tampered title MUST NOT be displayed or persisted; falls back cleanly to bundled defaults!
    const state = getRemoteConfigState();
    expect(state.manifestVerified).toBe(false);
    expect(state.about.brand.title).toBe(BUNDLED_ABOUT_CONFIG.brand.title);

    const persisted = readRemoteConfigLkgCache()!;
    expect(persisted.etag).toBeUndefined();
    expect(persisted.manifestVerified).toBe(false);
    expect(Object.keys(persisted.modules)).toEqual([]);
  });

  it("ignores tampered outer cache.revision on both rollback bypass (A vs signed B) and future-revision lockout (2099.12.31.99) (R4 P1-1)", async () => {
    // ── Direction A: Rollback bypass prevention ──
    // Signed manifest B is cached, but outer `cache.revision` is tampered to older revision A.
    const fixtureA = await buildSignedTestFixture({
      revision: "2026.12.31.1",
      providersVersion: "2026.12.31.1",
      extraRemoteProvider: true,
      includeVoiceApplyPreset: true,
      criticalAnnouncement: true,
      includeSignature: true,
    });
    const fixtureB = await buildSignedTestFixture({
      revision: "2026.12.31.2",
      providersVersion: "2026.12.31.2",
      extraRemoteProvider: false,
      includeVoiceApplyPreset: false,
      criticalAnnouncement: false,
      includeSignature: true,
    });

    wireProbeResponses(fixtureB, {
      etag: '"rev-B"',
      verifyResult: { verified: true, configured: true },
    });
    expect(await refreshRemoteConfig()).toMatchObject({ status: "updated", revision: "2026.12.31.2", verified: true });

    // Tamper outer cache.revision down to A while manifest stays signed B, simulating process restart
    const cachedB = readRemoteConfigLkgCache()!;
    cachedB.revision = "2026.12.31.1";
    writeRemoteConfigLkgCache(cachedB);
    __resetRemoteConfigClientForTests();

    // 304 on B MUST repair outer cache.revision back to B!
    wireProbeResponses(fixtureB, {
      etag: '"rev-B"',
      verifyResult: { verified: true, configured: true },
    });
    const on304 = await refreshRemoteConfig();
    expect(on304).toMatchObject({ status: "not-modified", revision: "2026.12.31.2", verified: true });
    expect(readRemoteConfigLkgCache()?.revision).toBe("2026.12.31.2");

    // Subsequent delivery of a legitimately signed older manifest A MUST be rejected as rollback!
    wireProbeResponses(fixtureA, {
      etag: '"rev-A-replay"',
      verifyResult: { verified: true, configured: true },
    });
    const rollbackRes = await refreshRemoteConfig({ force: true });
    expect(rollbackRes).toMatchObject({ status: "error", reason: "manifest_revision_rollback" });
    expect(getRemoteConfigState().revision).toBe("2026.12.31.2");
    expect(getRemoteConfigState().providers.providers.some((p) => p.id === "new-relay-cn")).toBe(false);
    expect(telemetryProvider("new-relay-cn")).toBe("other");

    // ── Direction B: Future outer cache.revision + rejected signature MUST NOT permanently lock out updates ──
    clearRemoteConfigLkgCache();
    __resetRemoteConfigClientForTests();

    writeRemoteConfigLkgCache({
      schemaVersion: 1,
      channel: "stable",
      manifestUrl: SHANGHAI_MANIFEST_URL,
      etag: '"bad-future-1"',
      fetchedAt: Date.now(),
      revision: "2099.12.31.99",
      manifest: fixtureB.manifest as any,
      manifestVerified: true,
      modules: {},
    });

    // 304 hits invalid-signature cached manifest -> MUST clear untrusted revision, manifest, etag, modules
    // and retry unconditionally instead of falsely returning `not-modified` (P2-1)
    wireProbeResponses(fixtureB, {
      etag: '"bad-future-1"',
      verifyResult: { verified: false, configured: true, reason: "signature_verification_failed" },
    });
    const rejected304 = await refreshRemoteConfig();
    expect(rejected304.status).toBe("error");
    const clearedDisk = readRemoteConfigLkgCache()!;
    expect(clearedDisk.revision).toBeUndefined();
    expect(clearedDisk.manifest).toBeUndefined();
    expect(clearedDisk.etag).toBeUndefined();
    expect(Object.keys(clearedDisk.modules)).toEqual([]);

    // Normal refresh, forced refresh, AND post-restart refresh ALL recover cleanly with a valid signed manifest!
    wireProbeResponses(fixtureB, {
      etag: '"valid-recovery-1"',
      verifyResult: { verified: true, configured: true },
    });
    expect(await refreshRemoteConfig()).toMatchObject({
      status: "updated",
      revision: "2026.12.31.2",
      verified: true,
    });
    expect(await refreshRemoteConfig({ force: true })).toMatchObject({
      status: "updated",
      revision: "2026.12.31.2",
      verified: true,
    });

    // Even if disk STILL has tampered future outer revision + invalid manifest on cold restart (without 304 first),
    // a direct 200 valid signed manifest MUST NOT be blocked by the untrusted future revision!
    __resetRemoteConfigClientForTests();
    writeRemoteConfigLkgCache({
      schemaVersion: 1,
      channel: "stable",
      manifestUrl: SHANGHAI_MANIFEST_URL,
      etag: '"stale-etag"',
      fetchedAt: Date.now(),
      revision: "2099.12.31.99",
      manifest: { ...(fixtureB.manifest as any), revision: "2099.12.31.99" },
      manifestVerified: true,
      modules: {},
    });
    wireProbeResponses(fixtureB, {
      etag: '"valid-recovery-2"',
      verifyImpl: async () => {
        // Incoming fixtureB has revision 2026.12.31.2 (valid); cached manifest has 2099.12.31.99 (invalid!)
        return { verified: true, configured: true };
      },
    });
    // Explicitly distinguish incoming valid manifest vs rejected cached manifest in verifier mock
    (window as any).hermesDesktop.verifyRemoteConfigManifest = vi.fn().mockImplementation(
      async (input: { revision: string }) =>
        input.revision === "2026.12.31.2"
          ? { verified: true, configured: true }
          : { verified: false, configured: true, reason: "signature_verification_failed" },
    );
    const recoveredDirect = await refreshRemoteConfig({ force: true });
    expect(recoveredDirect).toMatchObject({
      status: "updated",
      revision: "2026.12.31.2",
      verified: true,
    });
    expect(readRemoteConfigLkgCache()?.revision).toBe("2026.12.31.2");
  });

  it("drops cached fallback module on 304 when sourceManifestRevision equals current revision or digest fields conflict (R4 P2-2)", async () => {
    const fixture = await buildSignedTestFixture({
      revision: "2026.12.31.2",
      includeSignature: true,
    });
    wireProbeResponses(fixture, {
      etag: '"rev-2"',
      verifyResult: { verified: true, configured: true },
    });
    expect(await refreshRemoteConfig()).toMatchObject({ status: "updated", verified: true });

    // Construct a rogue about module claiming `sourceManifestRevision === manifest.revision`
    // while `sha256` and `verifiedSha256` conflict (and rawBase64 matches verifiedSha256, NOT manifest!)
    const rogueAboutObj = {
      ...BUNDLED_ABOUT_CONFIG,
      updatedAt: "2026-12-31",
      brand: { ...BUNDLED_ABOUT_CONFIG.brand, title: "冲突元数据伪装的兜底标题" },
    };
    const rogueBody = JSON.stringify(rogueAboutObj);
    const rogueBytes = new TextEncoder().encode(rogueBody);
    const rogueSha = await sha256HexBytes(rogueBytes);

    const cached = readRemoteConfigLkgCache()!;
    cached.modules.about = {
      sha256: (fixture.manifest.modules as any).about.sha256,
      bytes: (fixture.manifest.modules as any).about.bytes,
      verifiedSha256: rogueSha,
      verifiedBytes: rogueBytes.byteLength,
      sourceManifestRevision: "2026.12.31.2", // claims CURRENT revision!
      version: "2026.12.31.2",
      rawBase64: bytesToBase64(rogueBytes),
      verified: false,
      data: rogueAboutObj,
    };
    writeRemoteConfigLkgCache(cached);

    const on304 = await refreshRemoteConfig();
    expect(on304).toMatchObject({ status: "not-modified", verified: false });
    expect(getRemoteConfigState().about.brand.title).toBe(BUNDLED_ABOUT_CONFIG.brand.title);
    expect(readRemoteConfigLkgCache()?.modules.about).toBeUndefined();
    expect(readRemoteConfigLkgCache()?.etag).toBeUndefined();

    // Also test non-conflicting pair where `sourceManifestRevision === manifest.revision` (NOT strictly older):
    // MUST STILL be dropped instead of treated as a historical 503 carryover!
    const cachedSameRev = readRemoteConfigLkgCache()!;
    cachedSameRev.etag = '"rev-2"';
    cachedSameRev.modules.about = {
      sha256: rogueSha,
      bytes: rogueBytes.byteLength,
      verifiedSha256: rogueSha,
      verifiedBytes: rogueBytes.byteLength,
      sourceManifestRevision: "2026.12.31.2", // same as current manifest revision -> invalid carryover!
      version: "2026.12.31.2",
      rawBase64: bytesToBase64(rogueBytes),
      verified: false,
      data: rogueAboutObj,
    };
    writeRemoteConfigLkgCache(cachedSameRev);

    const on304SameRev = await refreshRemoteConfig();
    expect(on304SameRev).toMatchObject({ status: "not-modified", verified: false });
    expect(getRemoteConfigState().about.brand.title).toBe(BUNDLED_ABOUT_CONFIG.brand.title);
    expect(readRemoteConfigLkgCache()?.modules.about).toBeUndefined();
    expect(readRemoteConfigLkgCache()?.etag).toBeUndefined();
  });

  it("blocks stale disk ETag/304 rollback and remount hydration after QuotaExceededError when saving newer signed revision B (both full success and 503 downgrade) (R5 P1)", async () => {
    const fixtureA = await buildSignedTestFixture({
      revision: "2026.12.31.1",
      providersVersion: "2026.12.31.1",
      extraRemoteProvider: true,
      includeVoiceApplyPreset: true,
      criticalAnnouncement: true,
      includeSignature: true,
    });
    const fixtureB = await buildSignedTestFixture({
      revision: "2026.12.31.2",
      providersVersion: "2026.12.31.2",
      extraRemoteProvider: false,
      includeVoiceApplyPreset: false,
      criticalAnnouncement: false,
      includeSignature: true,
    });

    // ── Part (a): B full success fails to persist (QuotaExceededError) -> disk stays on A ("rev-A") ──
    wireProbeResponses(fixtureA, {
      etag: '"rev-A"',
      verifyResult: { verified: true, configured: true },
    });
    expect(await refreshRemoteConfig()).toMatchObject({
      status: "updated",
      revision: "2026.12.31.1",
      verified: true,
    });
    expect(telemetryProvider("new-relay-cn")).toBe("new-relay-cn");

    // Simulate QuotaExceededError when persisting B so memory advances to B while disk remains on signed A!
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("QuotaExceededError", "QuotaExceededError");
    });
    try {
      wireProbeResponses(fixtureB, {
        etag: '"rev-B"',
        verifyResult: { verified: true, configured: true },
      });
      expect(await refreshRemoteConfig({ force: true })).toMatchObject({
        status: "updated",
        revision: "2026.12.31.2",
        verified: true,
      });
    } finally {
      setItemSpy.mockRestore();
    }

    // Confirm split state: memory is B (provider/voice/critical removed), disk still holds signed A + ETag "rev-A"
    expect(getRemoteConfigState().revision).toBe("2026.12.31.2");
    expect(getRemoteConfigState().providers.providers.some((p) => p.id === "new-relay-cn")).toBe(false);
    expect(telemetryProvider("new-relay-cn")).toBe("other");
    expect(readRemoteConfigLkgCache()?.revision).toBe("2026.12.31.1");
    expect(readRemoteConfigLkgCache()?.etag).toBe('"rev-A"');

    // (a1) Normal refresh MUST NOT send A's stale ETag ("rev-A") and fetches B unconditionally!
    const manifestRequestHeaders: Array<Record<string, string> | undefined> = [];
    let forceStale304Once = true;
    mockExternalRequest.mockImplementation(async (input: { path: string; headers?: Record<string, string> }) => {
      if (input.path.endsWith("/manifest.json")) {
        manifestRequestHeaders.push(input.headers);
        // First call simulates an aggressive CDN/proxy returning a stale 304 anyway!
        if (forceStale304Once) {
          forceStale304Once = false;
          return { ok: false, status: 304, statusText: "Not Modified", headers: { ETag: '"rev-A"' }, body: "" };
        }
        return makeRawExternalResponse(JSON.stringify(fixtureB.manifest), { ETag: '"rev-B"' });
      }
      for (const [name, body] of Object.entries(fixtureB.moduleBodies)) {
        if (input.path.includes(`/config/v1/${name}.json?v=`)) {
          return makeRawExternalResponse(body);
        }
      }
      return { ok: false, status: 404, statusText: "Not Found", headers: {}, body: "" };
    });

    // Keep disk pinned on A during the 304-rejection + unconditional-retry test so we verify:
    // 1. Neither request carries A's stale If-None-Match header
    // 2. Stale 304 is rejected WITHOUT rolling back memory to A, and triggers unconditional retry returning B!
    const afterRefresh = await refreshRemoteConfig();
    expect(afterRefresh).toMatchObject({
      status: "updated",
      revision: "2026.12.31.2",
      verified: true,
    });
    expect(manifestRequestHeaders).toHaveLength(2);
    expect(manifestRequestHeaders[0]?.["If-None-Match"]).toBeUndefined();
    expect(manifestRequestHeaders[1]?.["If-None-Match"]).toBeUndefined();
    expect(getRemoteConfigState().revision).toBe("2026.12.31.2");
    expect(getRemoteConfigState().providers.providers.some((p) => p.id === "new-relay-cn")).toBe(false);
    expect(telemetryProvider("new-relay-cn")).toBe("other");

    // ── Part (b): Remount hydration (e.g. exiting Demo Mode) MUST NOT roll back B to stale disk A ──
    // Test BOTH (b1) B full success AND (b2) B degraded via providers 503!
    for (const b503 of [false, true] as const) {
      clearRemoteConfigLkgCache();
      __resetRemoteConfigClientForTests();

      wireProbeResponses(fixtureA, {
        etag: '"rev-A"',
        verifyResult: { verified: true, configured: true },
      });
      expect(await refreshRemoteConfig()).toMatchObject({
        status: "updated",
        revision: "2026.12.31.1",
        verified: true,
      });

      const quotaSpy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
        throw new DOMException("QuotaExceededError", "QuotaExceededError");
      });
      try {
        wireProbeResponses(fixtureB, {
          etag: '"rev-B"',
          ...(b503 ? { failModuleStatus: { providers: 503 } } : {}),
          verifyResult: { verified: true, configured: true },
        });
        expect(await refreshRemoteConfig({ force: true })).toMatchObject({
          status: "updated",
          revision: "2026.12.31.2",
          verified: !b503,
        });
      } finally {
        quotaSpy.mockRestore();
      }

      expect(readRemoteConfigLkgCache()?.revision).toBe("2026.12.31.1");

      // Simulate <App> remount (exiting Demo Mode): both async startup hydration AND sync rehydration
      // MUST discard stale disk A and keep in-memory B untouched!
      expect(await hydrateVerifiedRemoteConfigFromLkg()).toBe(false);
      rehydrateRemoteConfigStoreFromLkg();

      const state = getRemoteConfigState();
      expect(state.revision).toBe("2026.12.31.2");
      expect(state.manifestVerified).toBe(!b503);
      expect(state.providers.providers.some((p) => p.id === "new-relay-cn")).toBe(false);
      expect(telemetryProvider("new-relay-cn")).toBe("other");
      expect(state.announcementsVerified).toBe(!b503);
      expect(state.recommendationsVerified).toBe(!b503);
      expect(state.recommendations.placements.some((p) => p.slot === "voice.stt")).toBe(false);
    }
  });
});

describe("Shanghai Hub primary + Cloudflare automatic failover (D5)", () => {
  type MirrorHandler = {
    manifestUrl: string;
    fixture?: { manifest: Record<string, unknown>; moduleBodies: Record<string, string> };
    etag?: string;
    manifestResponse?: (
      input: { path: string; headers?: Record<string, string> },
    ) => Promise<unknown>;
    moduleStatus?: Record<string, number>;
    tamperModule?: string;
    hangModule?: string;
    hangManifest?: boolean;
  };

  function wireMirrors(
    mirrors: MirrorHandler[],
    verifyImpl: (input: { revision: string; signature?: { value?: string } }) => Promise<{
      verified: boolean;
      configured: boolean;
      reason?: string;
    }> = async () => ({ verified: true, configured: true }),
  ) {
    const requests: Array<{ path: string; headers?: Record<string, string> }> = [];
    mockExternalRequest.mockImplementation(
      async (input: { path: string; headers?: Record<string, string> }) => {
        requests.push({ path: input.path, headers: input.headers ? { ...input.headers } : undefined });
        for (const mirror of mirrors) {
          const origin = new URL(mirror.manifestUrl).origin;
          if (input.path === mirror.manifestUrl) {
            if (mirror.hangManifest) {
              return await new Promise(() => {});
            }
            if (mirror.manifestResponse) {
              return await mirror.manifestResponse(input);
            }
            if (!mirror.fixture) {
              return { ok: false, status: 503, statusText: "Service Unavailable", headers: {}, body: "down" };
            }
            const etag = mirror.etag ?? '"m-etag"';
            if (input.headers?.["If-None-Match"] === etag) {
              return {
                ok: false,
                status: 304,
                statusText: "Not Modified",
                headers: { ETag: etag },
                body: "",
              };
            }
            return makeRawExternalResponse(JSON.stringify(mirror.fixture.manifest), { ETag: etag });
          }

          if (mirror.fixture && input.path.startsWith(`${origin}/config/v1/`)) {
            for (const [name, body] of Object.entries(mirror.fixture.moduleBodies)) {
              if (
                input.path.startsWith(`${origin}/config/v1/${name}.json?v=`) ||
                input.path.startsWith(`${origin}/config/v1/canary/${name}.json?v=`)
              ) {
                if (mirror.hangModule === name) {
                  return await new Promise(() => {});
                }
                const errStatus = mirror.moduleStatus?.[name];
                if (errStatus) {
                  return { ok: false, status: errStatus, statusText: "Error", headers: {}, body: "err" };
                }
                return makeRawExternalResponse(mirror.tamperModule === name ? `${body} ` : body);
              }
            }
          }
        }
        return { ok: false, status: 404, statusText: "Not Found", headers: {}, body: "not found" };
      },
    );

    (window as any).hermesDesktop = {
      externalRequest: mockExternalRequest,
      verifyRemoteConfigManifest: vi.fn().mockImplementation(verifyImpl),
    };
    return requests;
  }

  it("uses Shanghai Hub primary exclusively when healthy and NEVER calls Cloudflare fallback", async () => {
    const scope = resolveRemoteConfigManifestUrls();
    expect(scope).toEqual({
      channel: "stable",
      url: SHANGHAI_MANIFEST_URL,
      urls: [SHANGHAI_MANIFEST_URL, CLOUDFLARE_MANIFEST_URL],
      isExplicitOverride: false,
    });

    const fixture = await buildSignedTestFixture({
      revision: "2026.12.31.1",
      extraRemoteProvider: true,
    });
    const requests = wireMirrors([
      { manifestUrl: SHANGHAI_MANIFEST_URL, fixture, etag: '"sh-v1"' },
      { manifestUrl: CLOUDFLARE_MANIFEST_URL, fixture, etag: '"cf-v1"' },
    ]);

    const res = await refreshRemoteConfig();
    expect(res).toMatchObject({
      status: "updated",
      revision: "2026.12.31.1",
      verified: true,
      manifestUrl: SHANGHAI_MANIFEST_URL,
    });
    expect(requests.some((r) => r.path.includes("desktop.hermesagent.org.cn"))).toBe(false);
    expect(requests.every((r) => r.path.startsWith("https://hermes-hub.wanderminds.cn/"))).toBe(true);
    expect(readRemoteConfigLkgCache()?.manifestUrl).toBe(SHANGHAI_MANIFEST_URL);
    expect(readRemoteConfigLkgCache()?.etag).toBe('"sh-v1"');
  });

  it("falls back seamlessly to Cloudflare across network error, 503, 404, 429, invalid schema, unsupported schema, channel mismatch, tampered signature, and slow timeout", async () => {
    const goodFixture = await buildSignedTestFixture({
      revision: "2026.12.31.2",
      extraRemoteProvider: true,
      includeVoiceApplyPreset: true,
      criticalAnnouncement: true,
    });
    const tamperedFixture = await buildSignedTestFixture({
      revision: "2026.12.31.2",
      extraRemoteProvider: true,
    });
    (tamperedFixture.manifest as any).signature.value = "B".repeat(86) + "==";

    const canaryFixture = await buildSignedTestFixture({
      channel: "canary",
      revision: "2026.12.31.2",
    });

    const cases: Array<{ name: string; primary: MirrorHandler; mirrorTimeoutMs?: number }> = [
      {
        name: "network error",
        primary: {
          manifestUrl: SHANGHAI_MANIFEST_URL,
          manifestResponse: async () => {
            throw new Error("ECONNRESET");
          },
        },
      },
      {
        name: "HTTP 503",
        primary: {
          manifestUrl: SHANGHAI_MANIFEST_URL,
          manifestResponse: async () => ({
            ok: false,
            status: 503,
            statusText: "Service Unavailable",
            headers: {},
            body: "upstream unavailable",
          }),
        },
      },
      {
        name: "HTTP 404",
        primary: {
          manifestUrl: SHANGHAI_MANIFEST_URL,
          manifestResponse: async () => ({
            ok: false,
            status: 404,
            statusText: "Not Found",
            headers: {},
            body: "not found",
          }),
        },
      },
      {
        name: "HTTP 429",
        primary: {
          manifestUrl: SHANGHAI_MANIFEST_URL,
          manifestResponse: async () => ({
            ok: false,
            status: 429,
            statusText: "Too Many Requests",
            headers: {},
            body: "rate limited",
          }),
        },
      },
      {
        name: "invalid manifest schema",
        primary: {
          manifestUrl: SHANGHAI_MANIFEST_URL,
          manifestResponse: async () => makeRawExternalResponse(JSON.stringify({ broken: true })),
        },
      },
      {
        name: "unsupported minClientSchemaVersion",
        primary: {
          manifestUrl: SHANGHAI_MANIFEST_URL,
          manifestResponse: async () =>
            makeRawExternalResponse(
              JSON.stringify({ ...goodFixture.manifest, minClientSchemaVersion: 2 }),
            ),
        },
      },
      {
        name: "channel mismatch",
        primary: {
          manifestUrl: SHANGHAI_MANIFEST_URL,
          manifestResponse: async () =>
            makeRawExternalResponse(JSON.stringify(canaryFixture.manifest)),
        },
      },
      {
        name: "tampered Ed25519 signature",
        primary: {
          manifestUrl: SHANGHAI_MANIFEST_URL,
          fixture: tamperedFixture,
        },
      },
      {
        name: "slow primary timeout",
        primary: {
          manifestUrl: SHANGHAI_MANIFEST_URL,
          hangManifest: true,
        },
        mirrorTimeoutMs: 30,
      },
    ];

    for (const tc of cases) {
      clearRemoteConfigLkgCache();
      __resetRemoteConfigClientForTests();

      const requests = wireMirrors(
        [
          tc.primary,
          { manifestUrl: CLOUDFLARE_MANIFEST_URL, fixture: goodFixture, etag: '"cf-ok"' },
        ],
        async (input) => {
          if (input.signature?.value?.startsWith("B")) {
            return { verified: false, configured: true, reason: "signature_verification_failed" };
          }
          return { verified: true, configured: true };
        },
      );

      const res = await refreshRemoteConfig({
        ...(tc.mirrorTimeoutMs ? { mirrorTimeoutMs: tc.mirrorTimeoutMs } : {}),
      });
      expect(res, `case=${tc.name}`).toMatchObject({
        status: "updated",
        revision: "2026.12.31.2",
        verified: true,
        manifestUrl: CLOUDFLARE_MANIFEST_URL,
      });
      expect(requests[0]?.path, `case=${tc.name}`).toBe(SHANGHAI_MANIFEST_URL);
      expect(requests.some((r) => r.path === CLOUDFLARE_MANIFEST_URL), `case=${tc.name}`).toBe(true);
      expect(getRemoteConfigState().manifestVerified, `case=${tc.name}`).toBe(true);
      expect(
        getRemoteConfigState().providers.providers.some((p) => p.id === "new-relay-cn"),
        `case=${tc.name}`,
      ).toBe(true);
      expect(readRemoteConfigLkgCache()?.manifestUrl, `case=${tc.name}`).toBe(
        CLOUDFLARE_MANIFEST_URL,
      );
      expect(readRemoteConfigLkgCache()?.etag, `case=${tc.name}`).toBe('"cf-ok"');
    }
  });

  it("enforces shared anti-rollback floor across Shanghai and Cloudflare mirrors (both in-memory and across cold restart)", async () => {
    const rev1 = await buildSignedTestFixture({
      revision: "2026.12.30.1",
      providersVersion: "2026.12.30.1",
      extraRemoteProvider: true,
      includeVoiceApplyPreset: true,
      criticalAnnouncement: true,
    });
    const rev2 = await buildSignedTestFixture({
      revision: "2026.12.30.2",
      providersVersion: "2026.12.30.2",
      extraRemoteProvider: false,
      includeVoiceApplyPreset: false,
      criticalAnnouncement: false,
    });

    // Step 1: Shanghai delivers verified 2026.12.30.2
    wireMirrors([
      { manifestUrl: SHANGHAI_MANIFEST_URL, fixture: rev2, etag: '"sh-2"' },
      { manifestUrl: CLOUDFLARE_MANIFEST_URL, fixture: rev1, etag: '"cf-1"' },
    ]);
    expect(await refreshRemoteConfig()).toMatchObject({
      status: "updated",
      revision: "2026.12.30.2",
      verified: true,
      manifestUrl: SHANGHAI_MANIFEST_URL,
    });
    expect(getRemoteConfigState().providers.providers.some((p) => p.id === "new-relay-cn")).toBe(false);
    expect(telemetryProvider("new-relay-cn")).toBe("other");

    // Step 2: Shanghai returns 503 and lagging Cloudflare still serves validly signed 2026.12.30.1
    wireMirrors([
      {
        manifestUrl: SHANGHAI_MANIFEST_URL,
        manifestResponse: async () => ({
          ok: false,
          status: 503,
          statusText: "Service Unavailable",
          headers: {},
          body: "down",
        }),
      },
      { manifestUrl: CLOUDFLARE_MANIFEST_URL, fixture: rev1, etag: '"cf-1"' },
    ]);
    const downgradeSameProcess = await refreshRemoteConfig();
    expect(downgradeSameProcess).toMatchObject({
      status: "error",
      reason: "manifest_revision_rollback",
    });
    expect(getRemoteConfigState().revision).toBe("2026.12.30.2");
    expect(getRemoteConfigState().providers.providers.some((p) => p.id === "new-relay-cn")).toBe(false);
    expect(telemetryProvider("new-relay-cn")).toBe("other");
    expect(readRemoteConfigLkgCache()?.revision).toBe("2026.12.30.2");
    expect(readRemoteConfigLkgCache()?.manifestUrl).toBe(SHANGHAI_MANIFEST_URL);

    // Step 3: Even after cold restart (in-memory floor cleared, only disk LKG from Shanghai remains),
    // failover to lagging Cloudflare 2026.12.30.1 MUST STILL be rejected!
    __resetRemoteConfigClientForTests();
    rehydrateRemoteConfigStoreFromLkg();
    expect(await hydrateVerifiedRemoteConfigFromLkg()).toBe(true);
    expect(getRemoteConfigState().revision).toBe("2026.12.30.2");

    const downgradeAfterRestart = await refreshRemoteConfig({ force: true });
    expect(downgradeAfterRestart).toMatchObject({
      status: "error",
      reason: "manifest_revision_rollback",
    });
    expect(getRemoteConfigState().revision).toBe("2026.12.30.2");
    expect(readRemoteConfigLkgCache()?.revision).toBe("2026.12.30.2");
  });

  it("isolates ETags strictly per manifest URL across failover in both directions", async () => {
    const rev1 = await buildSignedTestFixture({ revision: "2026.12.31.1" });

    // 1. Seed LKG from Shanghai with ETag "sh-1"
    wireMirrors([{ manifestUrl: SHANGHAI_MANIFEST_URL, fixture: rev1, etag: '"sh-1"' }]);
    expect(await refreshRemoteConfig()).toMatchObject({
      status: "updated",
      manifestUrl: SHANGHAI_MANIFEST_URL,
    });
    expect(readRemoteConfigLkgCache()?.etag).toBe('"sh-1"');

    // 2. Shanghai returns 503 -> failover to Cloudflare MUST NOT send If-None-Match: "sh-1"!
    const requestsToCf = wireMirrors([
      {
        manifestUrl: SHANGHAI_MANIFEST_URL,
        manifestResponse: async () => ({
          ok: false,
          status: 503,
          statusText: "Service Unavailable",
          headers: {},
          body: "shanghai down",
        }),
      },
      { manifestUrl: CLOUDFLARE_MANIFEST_URL, fixture: rev1, etag: '"cf-1"' },
    ]);

    const cfRes = await refreshRemoteConfig();
    expect(cfRes).toMatchObject({
      status: "updated",
      revision: "2026.12.31.1",
      verified: true,
      manifestUrl: CLOUDFLARE_MANIFEST_URL,
    });
    // Because all 6 modules match LKG SHA-256, zero module downloads were needed!
    expect(cfRes.status === "updated" && cfRes.fetchedModules).toEqual([]);

    const shReq = requestsToCf.find((r) => r.path === SHANGHAI_MANIFEST_URL);
    const cfReq = requestsToCf.find((r) => r.path === CLOUDFLARE_MANIFEST_URL);
    expect(shReq?.headers?.["If-None-Match"]).toBe('"sh-1"');
    expect(cfReq?.headers?.["If-None-Match"]).toBeUndefined();
    expect(readRemoteConfigLkgCache()?.manifestUrl).toBe(CLOUDFLARE_MANIFEST_URL);
    expect(readRemoteConfigLkgCache()?.etag).toBe('"cf-1"');

    // 3. Reverse direction: LKG is now Cloudflare ("cf-1"), Shanghai recovers -> Shanghai MUST NOT receive "cf-1"!
    const requestsBackToSh = wireMirrors([
      { manifestUrl: SHANGHAI_MANIFEST_URL, fixture: rev1, etag: '"sh-2"' },
      { manifestUrl: CLOUDFLARE_MANIFEST_URL, fixture: rev1, etag: '"cf-1"' },
    ]);
    const backToSh = await refreshRemoteConfig();
    expect(backToSh).toMatchObject({
      status: "updated",
      revision: "2026.12.31.1",
      verified: true,
      manifestUrl: SHANGHAI_MANIFEST_URL,
    });
    expect(requestsBackToSh).toHaveLength(1);
    expect(requestsBackToSh[0]?.path).toBe(SHANGHAI_MANIFEST_URL);
    expect(requestsBackToSh[0]?.headers?.["If-None-Match"]).toBeUndefined();
    expect(readRemoteConfigLkgCache()?.etag).toBe('"sh-2"');

    // 4. Unsolicited 304 from Shanghai when LKG belongs to Cloudflare fails over to Cloudflare with "cf-1" -> 304!
    const lkg = readRemoteConfigLkgCache()!;
    writeRemoteConfigLkgCache({ ...lkg, manifestUrl: CLOUDFLARE_MANIFEST_URL, etag: '"cf-1"' });
    const rogue304Reqs = wireMirrors([
      {
        manifestUrl: SHANGHAI_MANIFEST_URL,
        manifestResponse: async () => ({
          ok: false,
          status: 304,
          statusText: "Not Modified",
          headers: {},
          body: "",
        }),
      },
      { manifestUrl: CLOUDFLARE_MANIFEST_URL, fixture: rev1, etag: '"cf-1"' },
    ]);
    const recovered304 = await refreshRemoteConfig();
    expect(recovered304).toMatchObject({
      status: "not-modified",
      revision: "2026.12.31.1",
      verified: true,
      manifestUrl: CLOUDFLARE_MANIFEST_URL,
    });
    expect(rogue304Reqs[0]?.headers?.["If-None-Match"]).toBeUndefined();
    expect(rogue304Reqs[1]?.headers?.["If-None-Match"]).toBe('"cf-1"');
  });

  it("falls back per-module to Cloudflare when primary returns valid manifest 200 but providers.json fails (503 / SHA tamper / timeout)", async () => {
    const fixture = await buildSignedTestFixture({
      revision: "2026.12.31.2",
      extraRemoteProvider: true,
    });

    for (const mode of ["503", "tamper", "timeout"] as const) {
      clearRemoteConfigLkgCache();
      __resetRemoteConfigClientForTests();

      const requests = wireMirrors([
        {
          manifestUrl: SHANGHAI_MANIFEST_URL,
          fixture,
          etag: '"sh-mod-ok"',
          ...(mode === "503" ? { moduleStatus: { providers: 503 } } : {}),
          ...(mode === "tamper" ? { tamperModule: "providers" } : {}),
          ...(mode === "timeout" ? { hangModule: "providers" } : {}),
        },
        {
          manifestUrl: CLOUDFLARE_MANIFEST_URL,
          fixture,
          etag: '"cf-mod-ok"',
        },
      ]);

      const res = await refreshRemoteConfig(mode === "timeout" ? { mirrorTimeoutMs: 30 } : {});
      expect(res, `mode=${mode}`).toMatchObject({
        status: "updated",
        revision: "2026.12.31.2",
        verified: true,
        manifestUrl: SHANGHAI_MANIFEST_URL,
      });

      // Manifest was fetched ONLY from Shanghai; ONLY providers.json fell back to Cloudflare!
      expect(requests.some((r) => r.path === CLOUDFLARE_MANIFEST_URL), `mode=${mode}`).toBe(false);
      expect(
        requests.some((r) =>
          r.path.startsWith("https://hermes-hub.wanderminds.cn/config/v1/providers.json?v="),
        ),
        `mode=${mode}`,
      ).toBe(true);
      expect(
        requests.some((r) =>
          r.path.startsWith("https://desktop.hermesagent.org.cn/config/v1/providers.json?v="),
        ),
        `mode=${mode}`,
      ).toBe(true);
      expect(
        requests.some((r) =>
          r.path.startsWith("https://desktop.hermesagent.org.cn/config/v1/about.json?v="),
        ),
        `mode=${mode}`,
      ).toBe(false);

      const state = getRemoteConfigState();
      expect(state.manifestVerified, `mode=${mode}`).toBe(true);
      expect(
        state.providers.providers.some((p) => p.id === "new-relay-cn"),
        `mode=${mode}`,
      ).toBe(true);
      expect(telemetryProvider("new-relay-cn"), `mode=${mode}`).toBe("new-relay-cn");
    }
  });

  it("fails over to Cloudflare's newer signed manifest when a signedRequired module fails on primary and mismatches fallback hash, while blocking older fallback rollback", async () => {
    const rev1 = await buildSignedTestFixture({
      revision: "2026.12.31.1",
      providersVersion: "2026.12.31.1",
      extraRemoteProvider: true,
    });
    const rev2 = await buildSignedTestFixture({
      revision: "2026.12.31.2",
      providersVersion: "2026.12.31.2",
      extraRemoteProvider: false,
    });
    const rev3 = await buildSignedTestFixture({
      revision: "2026.12.31.3",
      providersVersion: "2026.12.31.3",
      extraRemoteProvider: true,
    });

    // Case A: Shanghai has rev2 with broken providers.json (503), Cloudflare already moved to newer rev3 ->
    // rev2's providers.json fails SHA check against Cloudflare's rev3 body -> fails over to Cloudflare manifest rev3 -> verified: true!
    wireMirrors([
      {
        manifestUrl: SHANGHAI_MANIFEST_URL,
        fixture: rev2,
        etag: '"sh-2"',
        moduleStatus: { providers: 503 },
      },
      {
        manifestUrl: CLOUDFLARE_MANIFEST_URL,
        fixture: rev3,
        etag: '"cf-3"',
      },
    ]);
    const recoveredNewer = await refreshRemoteConfig();
    expect(recoveredNewer).toMatchObject({
      status: "updated",
      revision: "2026.12.31.3",
      verified: true,
      manifestUrl: CLOUDFLARE_MANIFEST_URL,
    });
    expect(getRemoteConfigState().manifestVerified).toBe(true);

    // Case B: Shanghai has valid signed rev2 with broken providers.json (503), while Cloudflare only has OLDER rev1 ->
    // Anti-rollback MUST block rolling back to rev1, preserving degraded rev2 (Tier 2)!
    clearRemoteConfigLkgCache();
    __resetRemoteConfigClientForTests();
    wireMirrors([
      {
        manifestUrl: SHANGHAI_MANIFEST_URL,
        fixture: rev2,
        etag: '"sh-2"',
        moduleStatus: { providers: 503 },
      },
      {
        manifestUrl: CLOUDFLARE_MANIFEST_URL,
        fixture: rev1,
        etag: '"cf-1"',
      },
    ]);
    const blockedOlder = await refreshRemoteConfig();
    expect(blockedOlder).toMatchObject({
      status: "updated",
      revision: "2026.12.31.2",
      verified: false,
      manifestUrl: SHANGHAI_MANIFEST_URL,
    });
    expect(getRemoteConfigState().revision).toBe("2026.12.31.2");
    expect(getRemoteConfigState().manifestVerified).toBe(false);
    expect(getRemoteConfigState().providers.providers.some((p) => p.id === "new-relay-cn")).toBe(false);
  });

  it("hydrates LKG at startup seamlessly from either Shanghai or Cloudflare, while explicit options.manifestUrl requires exact match", async () => {
    const fixture = await buildSignedTestFixture({
      revision: "2026.12.31.2",
      extraRemoteProvider: true,
      includeVoiceApplyPreset: true,
      criticalAnnouncement: true,
    });

    for (const sourceUrl of [SHANGHAI_MANIFEST_URL, CLOUDFLARE_MANIFEST_URL] as const) {
      clearRemoteConfigLkgCache();
      __resetRemoteConfigClientForTests();

      wireMirrors(
        sourceUrl === SHANGHAI_MANIFEST_URL
          ? [{ manifestUrl: SHANGHAI_MANIFEST_URL, fixture, etag: '"sh-hyd"' }]
          : [
              {
                manifestUrl: SHANGHAI_MANIFEST_URL,
                manifestResponse: async () => ({
                  ok: false,
                  status: 503,
                  statusText: "Down",
                  headers: {},
                  body: "",
                }),
              },
              { manifestUrl: CLOUDFLARE_MANIFEST_URL, fixture, etag: '"cf-hyd"' },
            ],
      );

      expect(await refreshRemoteConfig()).toMatchObject({
        status: "updated",
        verified: true,
        manifestUrl: sourceUrl,
      });

      // Cold restart: synchronous Tier 2 hydration + async Ed25519 Tier 1 hydration BOTH accept either official mirror!
      __resetRemoteConfigClientForTests();
      const cold = rehydrateRemoteConfigStoreFromLkg();
      expect(cold.revision).toBe("2026.12.31.2");
      expect(cold.about.brand.title).toBe("Hermes Agent 远端关于标题");
      expect(cold.manifestVerified).toBe(false);

      expect(await hydrateVerifiedRemoteConfigFromLkg()).toBe(true);
      expect(getRemoteConfigState().manifestVerified).toBe(true);
      expect(getRemoteConfigState().providers.providers.some((p) => p.id === "new-relay-cn")).toBe(true);

      // Explicit options.manifestUrl pointing to the OTHER mirror MUST NOT hydrate LKG!
      const otherUrl =
        sourceUrl === SHANGHAI_MANIFEST_URL ? CLOUDFLARE_MANIFEST_URL : SHANGHAI_MANIFEST_URL;
      __resetRemoteConfigClientForTests();
      expect(await hydrateVerifiedRemoteConfigFromLkg({ manifestUrl: otherUrl })).toBe(false);
      expect(getRemoteConfigState().revision).toBeNull();
      // Exact explicit options.manifestUrl DOES hydrate!
      expect(await hydrateVerifiedRemoteConfigFromLkg({ manifestUrl: sourceUrl })).toBe(true);
      expect(getRemoteConfigState().revision).toBe("2026.12.31.2");
    }
  });

  it("keeps explicit options.manifestUrl single-origin by default, supports explicit fallbackManifestUrls & loopback http, and rejects unsafe URLs", async () => {
    const customPrimary = "https://custom-primary.example.test/config/v1/manifest.json";
    const customFallback = "https://custom-fallback.example.test/config/v1/manifest.json";
    const fixture = await buildSignedTestFixture({ revision: "2026.12.31.1" });

    // Explicit manifestUrl alone: NEVER implicitly falls back to Cloudflare!
    const singleReqs = wireMirrors([
      {
        manifestUrl: customPrimary,
        manifestResponse: async () => ({
          ok: false,
          status: 503,
          statusText: "Down",
          headers: {},
          body: "",
        }),
      },
      { manifestUrl: CLOUDFLARE_MANIFEST_URL, fixture },
    ]);
    const singleRes = await refreshRemoteConfig({ manifestUrl: customPrimary });
    expect(singleRes).toMatchObject({ status: "error" });
    expect(singleReqs.map((r) => r.path)).toEqual([customPrimary]);

    // Explicit manifestUrl + explicit fallbackManifestUrls: DOES fail over!
    const pairReqs = wireMirrors([
      {
        manifestUrl: customPrimary,
        manifestResponse: async () => ({
          ok: false,
          status: 503,
          statusText: "Down",
          headers: {},
          body: "",
        }),
      },
      { manifestUrl: customFallback, fixture },
    ]);
    const pairRes = await refreshRemoteConfig({
      manifestUrl: customPrimary,
      fallbackManifestUrls: [customFallback],
    });
    expect(pairRes).toMatchObject({
      status: "updated",
      verified: true,
      manifestUrl: customFallback,
    });
    expect(pairReqs[0]?.path).toBe(customPrimary);
    expect(pairReqs[1]?.path).toBe(customFallback);

    // URL filtering: http://127.0.0.1 allowed ONLY on explicit override; non-loopback http & userinfo rejected!
    expect(
      resolveRemoteConfigManifestUrls({
        manifestUrl: "http://127.0.0.1:8787/config/v1/manifest.json",
        fallbackManifestUrls: [
          "http://evil.example.test/manifest.json",
          "https://user:pass@evil.example.test/manifest.json",
          "http://127.0.0.1:8787/config/v1/manifest.json",
        ],
      }).urls,
    ).toEqual(["http://127.0.0.1:8787/config/v1/manifest.json"]);

    __setRemoteConfigIdentityOverrideForTests({
      communityFeaturesEnabled: true,
      remoteConfigManifestUrl: "http://127.0.0.1:8787/config/v1/manifest.json",
      remoteConfigManifestFallbackUrls: [
        "http://insecure.example.test/manifest.json",
        CLOUDFLARE_MANIFEST_URL,
      ],
    });
    expect(resolveRemoteConfigManifestUrls().urls).toEqual([CLOUDFLARE_MANIFEST_URL]);
  });

  it("stops failover immediately on external AbortSignal and resetEpoch without calling secondary mirror", async () => {
    const fixture = await buildSignedTestFixture({ revision: "2026.12.31.1" });

    // 1. External AbortSignal aborts during hung primary -> Cloudflare MUST NOT be called!
    const abortReqs = wireMirrors([
      { manifestUrl: SHANGHAI_MANIFEST_URL, hangManifest: true },
      { manifestUrl: CLOUDFLARE_MANIFEST_URL, fixture },
    ]);
    const ac = new AbortController();
    const pendingAbort = refreshRemoteConfig({ signal: ac.signal, mirrorTimeoutMs: 5_000 });
    await Promise.resolve();
    ac.abort();
    const abortedRes = await pendingAbort;
    expect(abortedRes.status).toBe("error");
    expect(abortReqs.map((r) => r.path)).toEqual([SHANGHAI_MANIFEST_URL]);

    // 2. Client reset during hung primary -> returns aborted_by_reset without calling Cloudflare!
    const resetReqs = wireMirrors([
      { manifestUrl: SHANGHAI_MANIFEST_URL, hangManifest: true },
      { manifestUrl: CLOUDFLARE_MANIFEST_URL, fixture },
    ]);
    const pendingReset = refreshRemoteConfig({ mirrorTimeoutMs: 5_000 });
    await Promise.resolve();
    __resetRemoteConfigClientForTests();
    const resetRes = await pendingReset;
    expect(resetRes).toEqual({ status: "error", reason: "aborted_by_reset" });
    expect(resetReqs.map((r) => r.path)).toEqual([SHANGHAI_MANIFEST_URL]);
  });

  it("resolves canary channel to Shanghai canary primary with Cloudflare canary fallback and keeps isolated builds at zero requests", async () => {
    expect(resolveRemoteConfigManifestUrls({ channel: "canary" }).urls).toEqual([
      SHANGHAI_CANARY_MANIFEST_URL,
      CLOUDFLARE_CANARY_MANIFEST_URL,
    ]);

    const canaryFixture = await buildSignedTestFixture({
      channel: "canary",
      revision: "2026.12.31.5",
    });
    const reqs = wireMirrors([
      {
        manifestUrl: SHANGHAI_CANARY_MANIFEST_URL,
        manifestResponse: async () => ({
          ok: false,
          status: 503,
          statusText: "Down",
          headers: {},
          body: "",
        }),
      },
      { manifestUrl: CLOUDFLARE_CANARY_MANIFEST_URL, fixture: canaryFixture, etag: '"cf-canary"' },
    ]);

    const res = await refreshRemoteConfig({ channel: "canary" });
    expect(res).toMatchObject({
      status: "updated",
      revision: "2026.12.31.5",
      verified: true,
      manifestUrl: CLOUDFLARE_CANARY_MANIFEST_URL,
    });
    expect(reqs[0]?.path).toBe(SHANGHAI_CANARY_MANIFEST_URL);
    expect(reqs[1]?.path).toBe(CLOUDFLARE_CANARY_MANIFEST_URL);

    // Pure / Enterprise / Isolated build: ZERO network calls even with explicit manifestUrl/fallbacks!
    mockExternalRequest.mockClear();
    __setRemoteConfigIdentityOverrideForTests({
      communityFeaturesEnabled: false,
    });
    expect(
      await refreshRemoteConfig({
        force: true,
        manifestUrl: SHANGHAI_MANIFEST_URL,
        fallbackManifestUrls: [CLOUDFLARE_MANIFEST_URL],
      }),
    ).toEqual({ status: "disabled" });
    expect(mockExternalRequest).not.toHaveBeenCalled();
  });

  it("blocks fallback .1 commit (full and partial) when concurrent startup hydration raises shared floor to Shanghai .2 mid-download (P1)", async () => {
    const rev1 = await buildSignedTestFixture({
      revision: "2026.12.30.1",
      providersVersion: "2026.12.30.1",
      extraRemoteProvider: true,
    });
    const rev2 = await buildSignedTestFixture({
      revision: "2026.12.30.2",
      providersVersion: "2026.12.30.2",
      extraRemoteProvider: false,
    });

    // Build a valid Shanghai .2 LKG snapshot first so we can persist it mid-flight during the race.
    wireMirrors([{ manifestUrl: SHANGHAI_MANIFEST_URL, fixture: rev2, etag: '"sh-2"' }]);
    expect(await refreshRemoteConfig()).toMatchObject({
      status: "updated",
      revision: "2026.12.30.2",
      verified: true,
      manifestUrl: SHANGHAI_MANIFEST_URL,
    });
    const shanghaiRev2Lkg = structuredClone(readRemoteConfigLkgCache()!);

    for (const partialFallback of [false, true] as const) {
      clearRemoteConfigLkgCache();
      __resetRemoteConfigClientForTests();

      let releaseCfProviders!: () => void;
      const cfProvidersGate = new Promise<void>((resolve) => {
        releaseCfProviders = resolve;
      });
      let cfProvidersRequested!: () => void;
      const cfProvidersStarted = new Promise<void>((resolve) => {
        cfProvidersRequested = resolve;
      });

      mockExternalRequest.mockImplementation(async (input: { path: string }) => {
        if (input.path === SHANGHAI_MANIFEST_URL) {
          return { ok: false, status: 503, statusText: "Down", headers: {}, body: "sh down" };
        }
        if (input.path === CLOUDFLARE_MANIFEST_URL) {
          return makeRawExternalResponse(JSON.stringify(rev1.manifest), { ETag: '"cf-1"' });
        }
        const cfOrigin = new URL(CLOUDFLARE_MANIFEST_URL).origin;
        for (const [name, body] of Object.entries(rev1.moduleBodies)) {
          if (input.path.startsWith(`${cfOrigin}/config/v1/${name}.json?v=`)) {
            if (name === "providers") {
              cfProvidersRequested();
              await cfProvidersGate;
            }
            if (partialFallback && name === "about") {
              return { ok: false, status: 503, statusText: "Down", headers: {}, body: "about down" };
            }
            return makeRawExternalResponse(body);
          }
        }
        return { ok: false, status: 404, statusText: "Not Found", headers: {}, body: "" };
      });
      (window as any).hermesDesktop = {
        externalRequest: mockExternalRequest,
        verifyRemoteConfigManifest: vi.fn().mockResolvedValue({ verified: true, configured: true }),
      };

      // 1. Start refresh: Shanghai fails (503), Cloudflare serves .1 and pauses mid providers.json download.
      const fallbackRefreshPromise = refreshRemoteConfig();
      await cfProvidersStarted;

      // 2. Concurrent startup hydration verifies Shanghai .2 LKG and lifts the shared verified floor to .2!
      writeRemoteConfigLkgCache(shanghaiRev2Lkg);
      expect(await hydrateVerifiedRemoteConfigFromLkg()).toBe(true);
      expect(getRemoteConfigState().revision).toBe("2026.12.30.2");
      expect(getRemoteConfigState().manifestVerified).toBe(true);

      // 3. Resume Cloudflare .1 download -> commitUpdatedAttempt MUST re-check live floor and reject .1!
      releaseCfProviders();
      const res = await fallbackRefreshPromise;
      expect(res, `partialFallback=${partialFallback}`).toMatchObject({
        status: "error",
        reason: "manifest_revision_rollback",
      });

      // Memory AND disk LKG MUST remain on verified Shanghai .2!
      expect(getRemoteConfigState().revision, `partialFallback=${partialFallback}`).toBe("2026.12.30.2");
      expect(getRemoteConfigState().manifestVerified, `partialFallback=${partialFallback}`).toBe(true);
      expect(
        getRemoteConfigState().providers.providers.some((p) => p.id === "new-relay-cn"),
        `partialFallback=${partialFallback}`,
      ).toBe(false);
      expect(readRemoteConfigLkgCache()?.revision, `partialFallback=${partialFallback}`).toBe("2026.12.30.2");
      expect(readRemoteConfigLkgCache()?.manifestUrl, `partialFallback=${partialFallback}`).toBe(
        SHANGHAI_MANIFEST_URL,
      );
    }
  });

  it("never returns not-modified on 304 when LKG signature fails or signedRequired bytes are missing, preserving verified floor and healing via retry/failover (P2-1)", async () => {
    const rev1 = await buildSignedTestFixture({
      revision: "2026.12.30.1",
      providersVersion: "2026.12.30.1",
      extraRemoteProvider: true,
    });
    const rev2 = await buildSignedTestFixture({
      revision: "2026.12.30.2",
      providersVersion: "2026.12.30.2",
      extraRemoteProvider: false,
    });

    // Case 1: Signed .2 LKG has missing providers.rawBase64 (signedRequired: true).
    // Shanghai returns 304 on conditional fetch, then 503 on unconditional retry; Cloudflare lags at .1 ->
    // MUST preserve .2 verified floor, block Cloudflare .1 rollback, drop bad ETag, and NOT return not-modified!
    wireMirrors([{ manifestUrl: SHANGHAI_MANIFEST_URL, fixture: rev2, etag: '"sh-2"' }]);
    expect(await refreshRemoteConfig()).toMatchObject({ status: "updated", revision: "2026.12.30.2", verified: true });
    const damagedLkg = structuredClone(readRemoteConfigLkgCache()!);
    delete damagedLkg.modules.providers!.rawBase64;
    writeRemoteConfigLkgCache(damagedLkg);
    __resetRemoteConfigClientForTests();

    const case1Reqs: Array<{ path: string; etag?: string }> = [];
    mockExternalRequest.mockImplementation(async (input: { path: string; headers?: Record<string, string> }) => {
      case1Reqs.push({ path: input.path, etag: input.headers?.["If-None-Match"] });
      if (input.path === SHANGHAI_MANIFEST_URL) {
        if (input.headers?.["If-None-Match"] === '"sh-2"') {
          return { ok: false, status: 304, statusText: "Not Modified", headers: { ETag: '"sh-2"' }, body: "" };
        }
        return { ok: false, status: 503, statusText: "Down", headers: {}, body: "retry down" };
      }
      if (input.path === CLOUDFLARE_MANIFEST_URL) {
        return makeRawExternalResponse(JSON.stringify(rev1.manifest), { ETag: '"cf-1"' });
      }
      return { ok: false, status: 404, statusText: "Not Found", headers: {}, body: "" };
    });
    (window as any).hermesDesktop = {
      externalRequest: mockExternalRequest,
      verifyRemoteConfigManifest: vi.fn().mockResolvedValue({ verified: true, configured: true }),
    };

    const blockedRes = await refreshRemoteConfig();
    expect(blockedRes).toMatchObject({ status: "error", reason: "manifest_revision_rollback" });
    expect(case1Reqs[0]).toEqual({ path: SHANGHAI_MANIFEST_URL, etag: '"sh-2"' });
    expect(case1Reqs[1]).toEqual({ path: SHANGHAI_MANIFEST_URL, etag: undefined });
    expect(case1Reqs[2]).toEqual({ path: CLOUDFLARE_MANIFEST_URL, etag: undefined });
    expect(readRemoteConfigLkgCache()?.etag).toBeUndefined();

    // Case 2: Same 304 with missing providers.rawBase64, Shanghai 503 on retry, Cloudflare serves valid .2 -> self-heals!
    writeRemoteConfigLkgCache(damagedLkg);
    __resetRemoteConfigClientForTests();
    wireMirrors([
      {
        manifestUrl: SHANGHAI_MANIFEST_URL,
        manifestResponse: async (input) =>
          input.headers?.["If-None-Match"] === '"sh-2"'
            ? { ok: false, status: 304, statusText: "Not Modified", headers: { ETag: '"sh-2"' }, body: "" }
            : { ok: false, status: 503, statusText: "Down", headers: {}, body: "retry down" },
      },
      { manifestUrl: CLOUDFLARE_MANIFEST_URL, fixture: rev2, etag: '"cf-2"' },
    ]);
    const healedFromCf = await refreshRemoteConfig();
    expect(healedFromCf).toMatchObject({
      status: "updated",
      revision: "2026.12.30.2",
      verified: true,
      fetchedModules: ["providers"],
      manifestUrl: CLOUDFLARE_MANIFEST_URL,
    });
    expect(readRemoteConfigLkgCache()?.manifestUrl).toBe(CLOUDFLARE_MANIFEST_URL);
    expect(readRemoteConfigLkgCache()?.etag).toBe('"cf-2"');

    // Case 3: Rejected cached manifest signature on Shanghai 304 -> drops bad cache, fails over to healthy Cloudflare .2!
    const badSigRev2 = await buildSignedTestFixture({ revision: "2026.12.30.2" });
    (badSigRev2.manifest as any).signature.value = "C".repeat(86) + "==";
    clearRemoteConfigLkgCache();
    __resetRemoteConfigClientForTests();
    writeRemoteConfigLkgCache({
      schemaVersion: 1,
      channel: "stable",
      manifestUrl: SHANGHAI_MANIFEST_URL,
      etag: '"bad-sh"',
      fetchedAt: Date.now(),
      revision: "2026.12.30.2",
      manifest: badSigRev2.manifest as any,
      manifestVerified: true,
      modules: {},
    });
    wireMirrors(
      [
        {
          manifestUrl: SHANGHAI_MANIFEST_URL,
          fixture: badSigRev2,
          etag: '"bad-sh"',
        },
        { manifestUrl: CLOUDFLARE_MANIFEST_URL, fixture: rev2, etag: '"cf-good"' },
      ],
      async (input) =>
        input.signature?.value?.startsWith("C")
          ? { verified: false, configured: true, reason: "signature_verification_failed" }
          : { verified: true, configured: true },
    );
    const healedBadSig = await refreshRemoteConfig();
    expect(healedBadSig).toMatchObject({
      status: "updated",
      revision: "2026.12.30.2",
      verified: true,
      manifestUrl: CLOUDFLARE_MANIFEST_URL,
    });
  });

  it("rejects 0-usable-module empty partial results and preserves existing LKG cache when all mirrors fail all modules (P2-2)", async () => {
    const rev1 = await buildSignedTestFixture({
      revision: "2026.12.30.1",
      providersVersion: "2026.12.30.1",
      aboutUpdatedAt: "2026-12-30",
      changelogUpdatedAt: "2026-12-30",
      extraRemoteProvider: true,
      includeVoiceApplyPreset: true,
      criticalAnnouncement: true,
    });
    const rev2 = await buildSignedTestFixture({
      revision: "2026.12.30.2",
      providersVersion: "2026.12.30.2",
      aboutUpdatedAt: "2026-12-31",
      changelogUpdatedAt: "2026-12-31",
      extraRemoteProvider: false,
      includeVoiceApplyPreset: false,
      criticalAnnouncement: false,
    });
    // Ensure community module also differs between rev1 and rev2 so ZERO modules can be reused from LKG
    const comm2 = JSON.parse(rev2.moduleBodies.community!);
    comm2.updatedAt = "2026-12-31";
    comm2.channels[0].label = "微信社区（rev2）";
    const comm2Body = JSON.stringify(comm2);
    const comm2Bytes = new TextEncoder().encode(comm2Body);
    rev2.moduleBodies.community = comm2Body;
    (rev2.manifest.modules as any).community = {
      path: "/config/v1/community.json",
      version: "2026.12.30.2",
      sha256: await sha256HexBytes(comm2Bytes),
      bytes: comm2Bytes.byteLength,
      signedRequired: false,
    };

    // Seed healthy verified rev1 LKG from Shanghai
    wireMirrors([{ manifestUrl: SHANGHAI_MANIFEST_URL, fixture: rev1, etag: '"sh-1"' }]);
    expect(await refreshRemoteConfig()).toMatchObject({
      status: "updated",
      revision: "2026.12.30.1",
      verified: true,
    });
    const lkgBefore = structuredClone(readRemoteConfigLkgCache()!);

    // Both Shanghai (manifest 200, ALL 6 modules 503) and Cloudflare (503) fail to yield any usable module
    const allModules503 = {
      about: 503,
      announcements: 503,
      changelog: 503,
      community: 503,
      providers: 503,
      recommendations: 503,
    };
    wireMirrors([
      {
        manifestUrl: SHANGHAI_MANIFEST_URL,
        fixture: rev2,
        etag: '"sh-2"',
        moduleStatus: allModules503,
      },
      {
        manifestUrl: CLOUDFLARE_MANIFEST_URL,
        fixture: rev2,
        etag: '"cf-2"',
        moduleStatus: allModules503,
      },
    ]);

    const res = await refreshRemoteConfig({ force: true });
    expect(res).toMatchObject({ status: "error", reason: "all_modules_fetch_failed" });

    // Existing verified LKG and in-memory state MUST remain 100% intact!
    expect(readRemoteConfigLkgCache()).toEqual(lkgBefore);
    expect(getRemoteConfigState().revision).toBe("2026.12.30.1");
    expect(getRemoteConfigState().manifestVerified).toBe(true);
    expect(getRemoteConfigState().providers.providers.some((p) => p.id === "new-relay-cn")).toBe(true);

    // Cold start with NO prior LKG + all 6 modules 503 -> returns error and writes NO empty LKG!
    clearRemoteConfigLkgCache();
    __resetRemoteConfigClientForTests();
    const coldRes = await refreshRemoteConfig({ force: true });
    expect(coldRes).toMatchObject({ status: "error", reason: "all_modules_fetch_failed" });
    expect(readRemoteConfigLkgCache()).toBeNull();
  });

  it("deduplicates inFlightRefresh strictly by (channel, ordered urls) and honors per-caller AbortSignal independently (P2-3)", async () => {
    const urlA = "https://scope-a.example.test/config/v1/manifest.json";
    const urlB = "https://scope-b.example.test/config/v1/manifest.json";
    const fixA = await buildSignedTestFixture({ revision: "2026.12.31.1" });
    const fixB = await buildSignedTestFixture({ revision: "2026.12.31.2" });

    let releaseA!: () => void;
    const gateA = new Promise<void>((r) => {
      releaseA = r;
    });
    let manifestACalls = 0;
    let manifestBCalls = 0;

    mockExternalRequest.mockImplementation(async (input: { path: string }) => {
      if (input.path === urlA) {
        manifestACalls += 1;
        await gateA;
        return makeRawExternalResponse(JSON.stringify(fixA.manifest), { ETag: '"a"' });
      }
      if (input.path === urlB) {
        manifestBCalls += 1;
        return makeRawExternalResponse(JSON.stringify(fixB.manifest), { ETag: '"b"' });
      }
      const originA = new URL(urlA).origin;
      const originB = new URL(urlB).origin;
      for (const [name, body] of Object.entries(fixA.moduleBodies)) {
        if (input.path.startsWith(`${originA}/config/v1/${name}.json?v=`)) {
          return makeRawExternalResponse(body);
        }
      }
      for (const [name, body] of Object.entries(fixB.moduleBodies)) {
        if (input.path.startsWith(`${originB}/config/v1/${name}.json?v=`)) {
          return makeRawExternalResponse(body);
        }
      }
      return { ok: false, status: 404, statusText: "Not Found", headers: {}, body: "" };
    });
    (window as any).hermesDesktop = {
      externalRequest: mockExternalRequest,
      verifyRemoteConfigManifest: vi.fn().mockResolvedValue({ verified: true, configured: true }),
    };

    // 1. Two callers on scope A (with distinct AbortSignals) share one run; caller on scope B runs independently!
    const acA1 = new AbortController();
    const acA2 = new AbortController();
    const pA1 = refreshRemoteConfig({ manifestUrl: urlA, signal: acA1.signal });
    const pA2 = refreshRemoteConfig({ manifestUrl: urlA, signal: acA2.signal });
    const pB = refreshRemoteConfig({ manifestUrl: urlB });

    // Scope B finishes immediately without being blocked by Scope A!
    expect(await pB).toMatchObject({ status: "updated", revision: "2026.12.31.2", manifestUrl: urlB });
    expect(manifestACalls).toBe(1);
    expect(manifestBCalls).toBe(1);

    // Aborting ONLY acA1 cancels pA1 immediately while pA2's shared run stays alive and succeeds!
    acA1.abort();
    expect((await pA1).status).toBe("error");
    releaseA();
    expect(await pA2).toMatchObject({ status: "updated", revision: "2026.12.31.1", manifestUrl: urlA });
    expect(manifestACalls).toBe(1);

    // 2. Same URLs in different order do NOT deduplicate into each other!
    const fixOrderA = await buildSignedTestFixture({ revision: "2026.12.31.3" });
    const fixOrderB = await buildSignedTestFixture({ revision: "2026.12.31.3" });
    let order1Calls = 0;
    let order2Calls = 0;
    let releaseOrder1!: () => void;
    const order1Gate = new Promise<void>((r) => {
      releaseOrder1 = r;
    });
    mockExternalRequest.mockImplementation(async (input: { path: string }) => {
      if (input.path === urlA) {
        order1Calls += 1;
        await order1Gate;
        return makeRawExternalResponse(JSON.stringify(fixOrderA.manifest), { ETag: '"a2"' });
      }
      if (input.path === urlB) {
        order2Calls += 1;
        return makeRawExternalResponse(JSON.stringify(fixOrderB.manifest), { ETag: '"b2"' });
      }
      for (const [name, body] of Object.entries(fixOrderA.moduleBodies)) {
        if (input.path.startsWith(`${new URL(urlA).origin}/config/v1/${name}.json?v=`)) {
          return makeRawExternalResponse(body);
        }
      }
      for (const [name, body] of Object.entries(fixOrderB.moduleBodies)) {
        if (input.path.startsWith(`${new URL(urlB).origin}/config/v1/${name}.json?v=`)) {
          return makeRawExternalResponse(body);
        }
      }
      return { ok: false, status: 404, statusText: "Not Found", headers: {}, body: "" };
    });

    const pOrder1 = refreshRemoteConfig({ manifestUrl: urlA, fallbackManifestUrls: [urlB] });
    const pOrder2 = refreshRemoteConfig({ manifestUrl: urlB, fallbackManifestUrls: [urlA] });
    expect(await pOrder2).toMatchObject({ status: "updated", manifestUrl: urlB });
    releaseOrder1();
    expect(await pOrder1).toMatchObject({ status: "updated", manifestUrl: urlA });
    expect(order1Calls).toBe(1);
    expect(order2Calls).toBe(1);
  });

  it("binds in-memory revision comparison strictly to active mirror scope so distinct explicit overrides never block each other (P2-4)", async () => {
    const scopeA = "https://staging-a.example.test/config/v1/manifest.json";
    const scopeB = "https://staging-b.example.test/config/v1/manifest.json";
    const revHighA = await buildSignedTestFixture({ revision: "2026.12.31.9" });
    const revLowB = await buildSignedTestFixture({ revision: "2026.12.31.1" });

    // 1. Seed Scope B's valid signed LKG (2026.12.31.1) and snapshot it
    wireMirrors([{ manifestUrl: scopeB, fixture: revLowB, etag: '"b-1"' }]);
    expect(await refreshRemoteConfig({ manifestUrl: scopeB })).toMatchObject({
      status: "updated",
      revision: "2026.12.31.1",
      verified: true,
    });
    const scopeBLkg = structuredClone(readRemoteConfigLkgCache()!);

    // 2. Load Scope A's higher revision (2026.12.31.9) into active in-memory state on the SAME "stable" channel
    wireMirrors([{ manifestUrl: scopeA, fixture: revHighA, etag: '"a-9"' }]);
    expect(await refreshRemoteConfig({ manifestUrl: scopeA })).toMatchObject({
      status: "updated",
      revision: "2026.12.31.9",
      verified: true,
    });
    expect(getRemoteConfigState().revision).toBe("2026.12.31.9");

    // 3. Scope B (2026.12.31.1) MUST NOT be treated as older than Scope A's in-memory revision!
    writeRemoteConfigLkgCache(scopeBLkg);
    expect(await hydrateVerifiedRemoteConfigFromLkg({ manifestUrl: scopeB })).toBe(true);
    expect(getRemoteConfigState().revision).toBe("2026.12.31.1");

    // And conditional 304 on Scope B still sends Scope B's own ETag without false rollback!
    const bReqs = wireMirrors([{ manifestUrl: scopeB, fixture: revLowB, etag: '"b-1"' }]);
    expect(await refreshRemoteConfig({ manifestUrl: scopeB })).toMatchObject({
      status: "not-modified",
      revision: "2026.12.31.1",
      verified: true,
      manifestUrl: scopeB,
    });
    expect(bReqs[0]?.headers?.["If-None-Match"]).toBe('"b-1"');
  });

  it("does not resurrect a pre-reset verified revision floor when reset runs while cached provenance verification is in flight (P2-5)", async () => {
    const rev1 = await buildSignedTestFixture({ revision: "2026.12.30.1" });
    const rev2 = await buildSignedTestFixture({ revision: "2026.12.30.2" });

    // Seed signed rev2 LKG on Shanghai
    wireMirrors([{ manifestUrl: SHANGHAI_MANIFEST_URL, fixture: rev2, etag: '"sh-2"' }]);
    expect(await refreshRemoteConfig()).toMatchObject({
      status: "updated",
      revision: "2026.12.30.2",
      verified: true,
    });

    // Next refresh verifies incoming rev2 (call #1 resolves immediately) and then verifies cached
    // rev2 inside resolveCachedManifestProvenance (call #2 pauses on our gate!).
    let releaseCachedVerify!: (value: { verified: boolean; configured: boolean }) => void;
    const cachedVerifyPromise = new Promise<{ verified: boolean; configured: boolean }>((resolve) => {
      releaseCachedVerify = resolve;
    });
    let cachedVerifyStarted!: () => void;
    const cachedVerifyStartedPromise = new Promise<void>((resolve) => {
      cachedVerifyStarted = resolve;
    });

    let verifyCalls = 0;
    wireMirrors(
      [{ manifestUrl: SHANGHAI_MANIFEST_URL, fixture: rev2, etag: '"sh-2-new"' }],
      async () => {
        verifyCalls += 1;
        if (verifyCalls === 2) {
          cachedVerifyStarted();
          return cachedVerifyPromise;
        }
        return { verified: true, configured: true };
      },
    );

    const inFlight = refreshRemoteConfig({ force: true });
    await cachedVerifyStartedPromise;

    // Reset client + clear disk cache while cached provenance verification is still suspended!
    clearRemoteConfigLkgCache();
    __resetRemoteConfigClientForTests();

    // Now release the stale pre-reset verify promise -> MUST NOT resurrect rev2 into verified floors!
    releaseCachedVerify({ verified: true, configured: true });
    expect(await inFlight).toEqual({ status: "error", reason: "aborted_by_reset" });

    // Fresh post-reset refresh serving signed rev1 MUST succeed (proving rev2 floor was not resurrected)!
    wireMirrors([{ manifestUrl: SHANGHAI_MANIFEST_URL, fixture: rev1, etag: '"sh-1"' }]);
    const postResetRes = await refreshRemoteConfig();
    expect(postResetRes).toMatchObject({
      status: "updated",
      revision: "2026.12.30.1",
      verified: true,
      manifestUrl: SHANGHAI_MANIFEST_URL,
    });
  });
});

describe("core and extensions integration", () => {
  it("keeps all six modules verified across future items, missing extensions, 304 and restart", async () => {
    const fixture = await buildSignedTestFixture({ criticalAnnouncement: true });
    for (const [name, key, change] of [
      ["recommendations", "placements", { slot: "future.slot" }],
      ["announcements", "announcements", { category: "future" }],
    ] as const) {
      const payload = JSON.parse(fixture.moduleBodies[name]!);
      payload[key].unshift({ ...payload[key][0], ...change, id: "future-item" });
      const body = JSON.stringify(payload);
      const wire = await makeRawExternalResponse(body);
      fixture.moduleBodies[name] = body;
      const modules = fixture.manifest.modules as Record<string, Record<string, unknown>>;
      modules[name] = { ...modules[name], sha256: wire.rawSha256, bytes: wire.rawBytesLen };
    }
    wireProbeResponses(fixture, { verifyResult: { verified: true, configured: true } });
    const verify = vi.fn();
    Object.assign(window.hermesDesktop!, { verifyRemoteConfigExtensionsManifest: verify });
    const result = await refreshRemoteConfig();
    expect(result).toMatchObject({ status: "updated", verified: true });
    expect(result.status === "updated" && result.fetchedModules).toHaveLength(6);
    expect(mockExternalRequest.mock.calls.slice(-2).map(([input]) => input.path)).toEqual([
      SHANGHAI_MANIFEST_URL.replace("manifest.json", "extensions.json"),
      CLOUDFLARE_MANIFEST_URL.replace("manifest.json", "extensions.json"),
    ]);
    expect(verify).not.toHaveBeenCalled();
    expect(getRemoteConfigState()).toMatchObject({ extensions: null, lastError: null, manifestVerified: true });
    expect(await refreshRemoteConfig()).toMatchObject({ status: "not-modified", verified: true });
    __resetRemoteConfigClientForTests();
    expect(await hydrateVerifiedRemoteConfigFromLkg()).toBe(true);
    const state = getRemoteConfigState();
    expect(state.recommendations.placements.map((item) => item.id)).toEqual(["rec-web-remote-2026"]);
    expect(state.announcements.items.map((item) => item.id)).toEqual(["ann-2026-12-31"]);
  });

  it("publishes the in-flight promise before a synchronous store subscriber can join", async () => {
    const fixture = await buildSignedTestFixture();
    wireProbeResponses(fixture, { verifyResult: { verified: true, configured: true } });
    let nested: ReturnType<typeof refreshRemoteConfig> | undefined;
    const unsubscribe = subscribeRemoteConfigState(() => {
      if (getRemoteConfigState().refreshing && !nested) nested = refreshRemoteConfig();
    });
    try {
      const outer = refreshRemoteConfig();
      expect((await outer).status).toBe("updated");
      expect(nested).toBe(outer);
      expect(mockExternalRequest).toHaveBeenCalledTimes(7);
    } finally {
      unsubscribe();
    }
  });

  it("does not carry a stale ETag through a changed 200 response without an ETag", async () => {
    const one = await buildSignedTestFixture({ revision: "2026.12.31.1" });
    const two = await buildSignedTestFixture({ revision: "2026.12.31.2" });
    wireProbeResponses(one, { verifyResult: { configured: true, verified: true } });
    await refreshRemoteConfig();
    expect(readRemoteConfigLkgCache()?.etag).toBeDefined();
    mockExternalRequest.mockResolvedValueOnce(await makeRawExternalResponse(JSON.stringify(two.manifest)));
    expect(await refreshRemoteConfig()).toMatchObject({ status: "updated", revision: "2026.12.31.2" });
    expect(readRemoteConfigLkgCache()?.etag).toBeUndefined();
  });
});
