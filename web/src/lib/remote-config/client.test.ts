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
  clearRemoteConfigLkgCache,
  getRemoteConfigState,
  refreshRemoteConfig,
  rehydrateRemoteConfigStoreFromLkg,
  sha256HexBytes,
  startRemoteConfigPoller,
  writeRemoteConfigLkgCache,
} from "./index";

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

function wireProbeResponses(
  fixture: { manifest: Record<string, unknown>; moduleBodies: Record<string, string> },
  options: {
    etag?: string;
    tamperModule?: string;
    manifestUrl?: string;
    verifyResult?: { verified: boolean; configured: boolean; reason?: string };
  } = {},
) {
  const manifestUrl =
    options.manifestUrl ?? "https://desktop.hermesagent.org.cn/config/v1/manifest.json";
  const etag = options.etag ?? '"manifest-v1"';
  mockExternalRequest.mockImplementation(async (input: { path: string; headers?: Record<string, string> }) => {
    const url = input.path;
    if (url === manifestUrl) {
      if (input.headers?.["If-None-Match"] === etag) {
        return { ok: false, status: 304, statusText: "Not Modified", headers: { ETag: etag }, body: "" };
      }
      return {
        ok: true,
        status: 200,
        statusText: "OK",
        headers: { ETag: etag },
        body: JSON.stringify(fixture.manifest),
      };
    }
    for (const [name, body] of Object.entries(fixture.moduleBodies)) {
      if (url.includes(`/config/v1/${name}.json?v=`)) {
        return {
          ok: true,
          status: 200,
          statusText: "OK",
          headers: {},
          body: options.tamperModule === name ? `${body} ` : body,
        };
      }
    }
    return { ok: false, status: 404, statusText: "Not Found", headers: {}, body: "not found" };
  });
  (window as any).hermesDesktop = {
    externalRequest: mockExternalRequest,
    ...(options.verifyResult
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

    // Second fetch sends If-None-Match and receives 304 cleanly without fetching any child modules
    mockExternalRequest.mockClear();
    const second = await refreshRemoteConfig();
    expect(second).toMatchObject({ status: "not-modified", revision: "2026.12.31.1", verified: true });
    expect(mockExternalRequest).toHaveBeenCalledTimes(1);
    expect(mockExternalRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        path: "https://desktop.hermesagent.org.cn/config/v1/manifest.json",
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
    // Must not have fetched ANY child modules after signature failure
    expect(mockExternalRequest).toHaveBeenCalledTimes(1);
    const state = getRemoteConfigState();
    expect(state.manifestVerified).toBe(false);
    expect(state.about.brand.title).toBe(BUNDLED_ABOUT_CONFIG.brand.title);
    expect(state.providers.providers.some((p) => p.id === "new-relay-cn")).toBe(false);
    expect(state.announcements.items).toHaveLength(0);
  });

  it("enforces Tier 1 fail-closed while degrading Tier 2 gracefully when key is unconfigured", async () => {
    const fixture = await buildSignedTestFixture({
      extraRemoteProvider: true,
      includeVoiceApplyPreset: true,
      criticalAnnouncement: true,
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

  it("rejects child module with tampered bytes / SHA-256 mismatch before parsing", async () => {
    const fixture = await buildSignedTestFixture({ extraRemoteProvider: true });
    wireProbeResponses(fixture, {
      tamperModule: "providers",
      verifyResult: { verified: true, configured: true },
    });

    const res = await refreshRemoteConfig();
    expect(res.status).toBe("updated");
    if (res.status === "updated") {
      expect(res.fetchedModules).not.toContain("providers");
      expect(res.fetchedModules).toContain("about");
    }
    const state = getRemoteConfigState();
    // Tampered providers rejected; built-in floor preserved
    expect(state.providers.providers.some((p) => p.id === "new-relay-cn")).toBe(false);
    expect(state.about.brand.title).toBe("Hermes Agent 远端关于标题");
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

    // Seed an older LKG cache (simulating Desktop upgrade with newer bundled snapshots)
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
    let failFirst = true;
    mockExternalRequest.mockImplementation(async (input: { path: string }) => {
      if (failFirst) {
        failFirst = false;
        throw new Error("cold boot offline");
      }
      if (input.path.endsWith("/manifest.json")) {
        return { ok: true, status: 200, statusText: "OK", headers: { ETag: '"ok"' }, body: JSON.stringify(fixture.manifest) };
      }
      for (const [name, body] of Object.entries(fixture.moduleBodies)) {
        if (input.path.includes(`/config/v1/${name}.json?v=`)) {
          return { ok: true, status: 200, statusText: "OK", headers: {}, body };
        }
      }
      return { ok: false, status: 404, statusText: "Not Found", headers: {}, body: "" };
    });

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
});
