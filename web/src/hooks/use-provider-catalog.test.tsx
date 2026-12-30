// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BUILTIN_PROVIDER_CATALOG,
  BUILTIN_PROVIDER_CATALOG_VERSION,
  mergeProviderCatalog,
  modelLifecycleNotice,
  providerHasSavedConfigEntry,
  sortProvidersForModelsPage,
  type ProviderPreset,
} from "@/lib/provider-catalog";
import {
  __resetRemoteConfigClientForTests,
  __setRemoteConfigIdentityOverrideForTests,
  bytesToBase64,
  clearRemoteConfigLkgCache,
  sha256HexBytes,
} from "@/lib/remote-config";
import {
  classifyProviderGroup,
  filterVisibleCatalogProviders,
} from "@/routes/settings-models-helpers";
import { useProviderCatalog } from "./use-provider-catalog";

const mockExternalRequest = vi.fn();

async function mockManifestWithProviders(providersJson: Record<string, unknown>, verified = true) {
  const providersBody = JSON.stringify(providersJson);
  const minimalAbout = JSON.stringify({ schemaVersion: 1, updatedAt: "2026-12-30", brand: { title: "Hermes" } });
  const minimalChangelog = JSON.stringify({ schemaVersion: 1, updatedAt: "2026-12-30", releases: [{ version: "1.0.8", date: "2026-12-30", items: [{ category: "fix", title: "ok", description: "ok" }] }] });
  const minimalCommunity = JSON.stringify({ schemaVersion: 1, updatedAt: "2026-12-30", siteUrl: "https://hermesagent.org.cn", groupsPageUrl: "https://hermesagent.org.cn/groups", channels: [{ id: "wechat", platform: "wechat", status: "open", label: "微信", note: "扫码" }] });
  const minimalAnnouncements = JSON.stringify({ schemaVersion: 1, updatedAt: "2026-12-30T04:00:00Z", announcements: [] });
  const minimalRecs = JSON.stringify({ schemaVersion: 1, updatedAt: "2026-12-30T04:00:00Z", placements: [] });

  const bodies: Record<string, string> = {
    about: minimalAbout,
    announcements: minimalAnnouncements,
    changelog: minimalChangelog,
    community: minimalCommunity,
    providers: providersBody,
    recommendations: minimalRecs,
  };
  const modules: Record<string, unknown> = {};
  const rawMeta: Record<string, { rawBytesLen: number; rawSha256: string; rawBodyBase64: string }> = {};
  for (const [name, body] of Object.entries(bodies)) {
    const raw = new TextEncoder().encode(body);
    const sha256 = await sha256HexBytes(raw);
    modules[name] = {
      path: `/config/v1/${name}.json`,
      version: String(providersJson.version ?? "2026.12.31.1"),
      sha256,
      bytes: raw.byteLength,
      signedRequired: name === "providers",
    };
    rawMeta[name] = {
      rawBytesLen: raw.byteLength,
      rawSha256: sha256,
      rawBodyBase64: bytesToBase64(raw),
    };
  }
  const manifest = {
    schemaVersion: 1,
    channel: "stable",
    revision: String(providersJson.version ?? "2026.12.31.1"),
    publishedAt: "2026-12-31T04:00:00Z",
    minClientSchemaVersion: 1,
    pollIntervalSeconds: 1800,
    modules,
    signature: { algorithm: "ed25519", keyId: "rc-2026-v1", value: "A".repeat(86) + "==" },
  };

  mockExternalRequest.mockImplementation(async (input: { path: string }) => {
    if (input.path.endsWith("/manifest.json")) {
      const mBody = JSON.stringify(manifest);
      const mBytes = new TextEncoder().encode(mBody);
      return {
        ok: true,
        status: 200,
        statusText: "OK",
        headers: { ETag: '"m1"' },
        body: mBody,
        rawBytesLen: mBytes.byteLength,
        rawSha256: await sha256HexBytes(mBytes),
        rawBodyBase64: bytesToBase64(mBytes),
      };
    }
    for (const [name, body] of Object.entries(bodies)) {
      if (input.path.includes(`/config/v1/${name}.json?v=`)) {
        return {
          ok: true,
          status: 200,
          statusText: "OK",
          headers: {},
          body,
          ...rawMeta[name],
        };
      }
    }
    return { ok: false, status: 404, statusText: "Not Found", headers: {}, body: "" };
  });

  (window as any).hermesDesktop = {
    externalRequest: mockExternalRequest,
    verifyRemoteConfigManifest: vi.fn().mockResolvedValue({
      verified,
      configured: verified,
    }),
  };
}

beforeEach(() => {
  localStorage.clear();
  clearRemoteConfigLkgCache();
  __setRemoteConfigIdentityOverrideForTests(null);
  __resetRemoteConfigClientForTests();
  mockExternalRequest.mockReset();
  (window as any).hermesDesktop = { externalRequest: mockExternalRequest };
});

afterEach(() => {
  cleanup();
  __setRemoteConfigIdentityOverrideForTests(null);
  __resetRemoteConfigClientForTests();
  clearRemoteConfigLkgCache();
  localStorage.clear();
  delete (window as any).hermesDesktop;
});

describe("useProviderCatalog (unified remote-config store)", () => {
  it("shares a single store across multiple mounted consumers with zero duplicate fetches on mount", () => {
    const a = renderHook(() => useProviderCatalog());
    const b = renderHook(() => useProviderCatalog());
    expect(a.result.current.catalog).toBe(b.result.current.catalog);
    expect(mockExternalRequest).not.toHaveBeenCalled();
  });

  it("keeps the ENTIRE newer built-in catalog (labels, group, links, notices, no restored providers) when remote catalog is older (P1-7)", async () => {
    const anthropic = BUILTIN_PROVIDER_CATALOG.providers.find((provider) => provider.id === "anthropic")!;
    await mockManifestWithProviders({
      schemaVersion: 2,
      version: "2026.12.03.1",
      updatedAt: "2026-12-03T04:00:00Z",
      featuredOrder: ["anthropic"],
      hiddenProviderIds: ["deepseek"],
      modelNotices: {
        anthropic: {
          "claude-opus-5-6": { level: "warning", message: "过期旧提示" },
        },
      },
      providers: [
        {
          id: anthropic.id,
          name: "过期的旧标签名称",
          vendor: anthropic.vendor,
          region: anthropic.region,
          group: "relay",
          baseUrl: anthropic.baseUrl,
          apiMode: anthropic.apiMode,
          transport: anthropic.transport,
          apiKeyLabel: anthropic.apiKeyLabel,
          docsUrl: "https://old.example/docs",
          deprecationNotice: "旧版本废弃文案",
          defaultModel: "claude-opus-4-8",
          models: [{ id: "claude-opus-4-8" }],
        },
        {
          id: "retired-old-relay",
          name: "已下线旧中转站",
          vendor: "OldRelay",
          region: "cn",
          group: "relay",
          baseUrl: "https://old-relay.example/v1",
          apiMode: "chat_completions",
          transport: "openai_chat",
          apiKeyLabel: "HERMES_REMOTE_OLD_RELAY_API_KEY",
          defaultModel: "old-model",
          models: [{ id: "old-model" }],
        },
      ],
    });

    const { result } = renderHook(() => useProviderCatalog());
    await act(async () => {
      await result.current.refresh();
    });

    expect(result.current.catalog.version).toBe(BUILTIN_PROVIDER_CATALOG_VERSION);
    expect(result.current.message).toBe(`当前内置服务商预设已是更新版本（${BUILTIN_PROVIDER_CATALOG_VERSION}）`);
    const mergedAnthropic = result.current.catalog.providers.find((p) => p.id === "anthropic");
    expect(mergedAnthropic?.name).toBe(anthropic.name);
    expect(mergedAnthropic?.group).toBe(anthropic.group);
    expect(mergedAnthropic?.docsUrl).toBe(anthropic.docsUrl);
    expect(mergedAnthropic?.deprecationNotice).toBeUndefined();
    expect(mergedAnthropic?.defaultModel).toBe("claude-opus-5-6");
    // Must not restore retired remote providers or apply older hidden/featured/notices!
    expect(result.current.catalog.providers.some((p) => p.id === "retired-old-relay")).toBe(false);
    expect(result.current.hiddenProviderIds).toEqual([]);
    expect(result.current.modelNotices).toEqual({});
  });

  it("exposes dynamic group, featuredOrder, hiddenProviderIds (keeping configured), and modelNotices", async () => {
    const deepseek = BUILTIN_PROVIDER_CATALOG.providers.find((p) => p.id === "deepseek")!;
    const alibaba = BUILTIN_PROVIDER_CATALOG.providers.find((p) => p.id === "alibaba")!;
    const sensenova = BUILTIN_PROVIDER_CATALOG.providers.find((p) => p.id === "sensenova")!;

    await mockManifestWithProviders({
      schemaVersion: 2,
      version: "2026.12.31.1",
      updatedAt: "2026-12-31T04:00:00Z",
      featuredOrder: ["alibaba", "deepseek"],
      hiddenProviderIds: ["sensenova"],
      modelNotices: {
        deepseek: {
          "deepseek-v5-flash": {
            level: "warning",
            message: "示例动态模型提示",
          },
        },
      },
      providers: [
        {
          id: deepseek.id,
          name: deepseek.name,
          vendor: deepseek.vendor,
          region: deepseek.region,
          group: "relay",
          baseUrl: deepseek.baseUrl,
          apiMode: deepseek.apiMode,
          transport: deepseek.transport,
          apiKeyLabel: deepseek.apiKeyLabel,
          defaultModel: "deepseek-v5-flash",
          models: [{ id: "deepseek-v5-flash" }],
        },
        {
          id: alibaba.id,
          name: alibaba.name,
          vendor: alibaba.vendor,
          region: alibaba.region,
          group: "official",
          baseUrl: alibaba.baseUrl,
          apiMode: alibaba.apiMode,
          transport: alibaba.transport,
          apiKeyLabel: alibaba.apiKeyLabel,
          defaultModel: alibaba.defaultModel,
          models: alibaba.models,
        },
        {
          id: sensenova.id,
          name: sensenova.name,
          vendor: sensenova.vendor,
          region: sensenova.region,
          group: "official",
          baseUrl: sensenova.baseUrl,
          apiMode: sensenova.apiMode,
          transport: sensenova.transport,
          apiKeyLabel: sensenova.apiKeyLabel,
          deprecationNotice: "该服务商即将下线，建议迁移。",
          defaultModel: sensenova.defaultModel,
          models: sensenova.models,
        },
      ],
    });

    const { result } = renderHook(() => useProviderCatalog());
    await act(async () => {
      await result.current.refresh();
    });

    expect(result.current.catalog.version).toBe("2026.12.31.1");
    expect(result.current.featuredOrder).toEqual(["alibaba", "deepseek"]);
    expect(result.current.hiddenProviderIds).toEqual(["sensenova"]);
    expect(
      modelLifecycleNotice("deepseek", "deepseek-v5-flash", result.current.modelNotices),
    ).toBe("示例动态模型提示");

    // Dynamic group override honored
    const mergedDeepseek = result.current.catalog.providers.find((p) => p.id === "deepseek")!;
    expect(classifyProviderGroup(mergedDeepseek)).toBe("relay");

    // Dynamic featuredOrder reorders providers
    const ordered = sortProvidersForModelsPage(
      result.current.catalog.providers,
      {},
      result.current.featuredOrder,
    );
    expect(ordered[0]?.id).toBe("alibaba");
    expect(ordered[1]?.id).toBe("deepseek");

    // hiddenProviderIds hides unconfigured provider, keeps configured provider with deprecationNotice!
    const unconfiguredVisible = filterVisibleCatalogProviders(
      result.current.catalog.providers,
      result.current.hiddenProviderIds,
      {},
      {},
      "",
    );
    expect(unconfiguredVisible.some((p) => p.id === "sensenova")).toBe(false);

    const configuredVisible = filterVisibleCatalogProviders(
      result.current.catalog.providers,
      result.current.hiddenProviderIds,
      {},
      { SENSENOVA_API_KEY: { is_set: true } },
      "",
    );
    const kept = configuredVisible.find((p) => p.id === "sensenova");
    expect(kept).toBeTruthy();
    expect(kept?.deprecationNotice).toBe("该服务商即将下线，建议迁移。");

    // P1-9: A saved inactive keyless provider entry in config.yaml (custom base_url/model, no API key)
    // MUST also remain visible even when its ID is in hiddenProviderIds!
    const keylessConfig = {
      providers: {
        sensenova: {
          base_url: "http://127.0.0.1:8080/v1",
          model: "local-sensenova",
        },
      },
    };
    expect(providerHasSavedConfigEntry(keylessConfig, "sensenova")).toBe(true);
    expect(providerHasSavedConfigEntry({}, "sensenova")).toBe(false);
    const keylessVisible = filterVisibleCatalogProviders(
      result.current.catalog.providers,
      result.current.hiddenProviderIds,
      keylessConfig,
      {},
      "deepseek",
    );
    expect(keylessVisible.some((p) => p.id === "sensenova")).toBe(true);
  });

  it("clears built-in promotion when remote explicitly sets promotion: null", () => {
    const partner = BUILTIN_PROVIDER_CATALOG.providers.find((p) => p.promotion?.url)!;
    const merged = mergeProviderCatalog(BUILTIN_PROVIDER_CATALOG, {
      version: "2026.12.31.1",
      providers: [{ ...partner, promotion: null } as ProviderPreset],
    });
    expect(merged.providers.find((p) => p.id === partner.id)?.promotion).toBeUndefined();
  });

  it("preserves built-in catalog when remote refresh fails", async () => {
    mockExternalRequest.mockRejectedValue(new Error("network offline"));
    const { result } = renderHook(() => useProviderCatalog());

    await act(async () => {
      await result.current.refresh();
    });

    expect(result.current.message).toContain("刷新云端预设失败");
    expect(result.current.message).not.toContain("network offline");
    expect(result.current.catalog).toBe(BUILTIN_PROVIDER_CATALOG);
  });
});
