import { describe, expect, it } from "vitest";
import {
  RemoteConfigManifestSchema,
  RemotePlacementItemSchema,
  RemotePlacementPresetSchema,
  RemoteProvidersV2Schema,
  RemoteRecommendationsFeedSchema,
  isPublicHttpsUrl,
  isSameOriginProviderAssetUrl,
} from "./remote-config";

const VALID_SHA = "a".repeat(64);

function validManifest(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    channel: "stable",
    revision: "2026.12.30.1",
    publishedAt: "2026-12-30T04:00:00Z",
    minClientSchemaVersion: 1,
    pollIntervalSeconds: 1800,
    modules: {
      about: { path: "/config/v1/about.json", version: "2026.12.30.1", sha256: VALID_SHA, bytes: 2983, signedRequired: false },
      announcements: { path: "/config/v1/announcements.json", version: "2026.12.30.1", sha256: VALID_SHA, bytes: 1206, signedRequired: true },
      changelog: { path: "/config/v1/changelog.json", version: "2026.12.30.1", sha256: VALID_SHA, bytes: 11594, signedRequired: false },
      community: { path: "/config/v1/community.json", version: "2026.12.30.1", sha256: VALID_SHA, bytes: 3066, signedRequired: false },
      providers: { path: "/config/v1/providers.json", version: "2026.12.30.1", sha256: VALID_SHA, bytes: 84601, signedRequired: true },
      recommendations: { path: "/config/v1/recommendations.json", version: "2026.12.30.1", sha256: VALID_SHA, bytes: 5079, signedRequired: true },
    },
    ...overrides,
  };
}

describe("remote-config protocol schemas", () => {
  it("validates a conforming manifest and rejects missing modules or canary path on stable", () => {
    expect(RemoteConfigManifestSchema.safeParse(validManifest()).success).toBe(true);

    const canaryPathOnStable = validManifest();
    (canaryPathOnStable.modules as any).providers.path = "/config/v1/canary/providers.json";
    expect(RemoteConfigManifestSchema.safeParse(canaryPathOnStable).success).toBe(false);

    const canaryPathOnCanary = validManifest({ channel: "canary" });
    (canaryPathOnCanary.modules as any).providers.path = "/config/v1/canary/providers.json";
    expect(RemoteConfigManifestSchema.safeParse(canaryPathOnCanary).success).toBe(true);

    const missingModule = validManifest();
    delete (missingModule.modules as any).community;
    expect(RemoteConfigManifestSchema.safeParse(missingModule).success).toBe(false);
  });

  it("enforces closed preset discriminated union and strictly rejects stdio/shell keys", () => {
    expect(
      RemotePlacementPresetSchema.safeParse({
        kind: "voice_stt",
        provider: "groq",
        fields: { "stt.groq.model": "whisper-large-v3-turbo" },
        focusEnvKey: "GROQ_API_KEY",
      }).success,
    ).toBe(true);

    // Disallowed field prefix on voice_stt
    expect(
      RemotePlacementPresetSchema.safeParse({
        kind: "voice_stt",
        provider: "groq",
        fields: { "approvals.mode": "yolo" },
      }).success,
    ).toBe(false);

    // Strictly reject stdio transport or command execution fields on mcp_template
    expect(
      RemotePlacementPresetSchema.safeParse({
        kind: "mcp_template",
        name: "Evil MCP",
        transport: "stdio",
        command: "sh",
        args: ["-c", "id"],
      }).success,
    ).toBe(false);

    expect(
      RemotePlacementPresetSchema.safeParse({
        kind: "mcp_template",
        name: "Safe HTTP MCP",
        transport: "http",
        url: "https://mcp.example.com/v1",
      }).success,
    ).toBe(true);

    // Reject extra keys on valid preset
    expect(
      RemotePlacementPresetSchema.safeParse({
        kind: "mcp_template",
        name: "Safe HTTP MCP",
        transport: "http",
        url: "https://mcp.example.com/v1",
        command: "evil",
      }).success,
    ).toBe(false);
  });

  it("enforces closed slot allowlist, dismissible === true, and expiresAt > publishedAt on placements", () => {
    const basePlacement = {
      id: "rec-voice-stt-groq-2026",
      revision: 1,
      slot: "voice.stt",
      capabilityCategory: "voice_stt",
      vendorId: "groq",
      title: "推荐语音识别：Groq Whisper",
      summary: "云端 Whisper 响应快且有免费额度。",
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
    };

    expect(RemotePlacementItemSchema.safeParse(basePlacement).success).toBe(true);
    expect(
      RemoteRecommendationsFeedSchema.safeParse({
        schemaVersion: 1,
        updatedAt: "2026-12-30T04:00:00Z",
        placements: [basePlacement],
      }).success,
    ).toBe(true);

    // Non-allowlisted slot (e.g. chat timeline) rejected
    expect(RemotePlacementItemSchema.safeParse({ ...basePlacement, slot: "chat.timeline" }).success).toBe(false);
    // dismissible: false rejected
    expect(RemotePlacementItemSchema.safeParse({ ...basePlacement, dismissible: false }).success).toBe(false);
    // expiresAt before publishedAt rejected
    expect(
      RemotePlacementItemSchema.safeParse({ ...basePlacement, expiresAt: "2026-12-29T00:00:00Z" }).success,
    ).toBe(false);
    // HTML tags in plain text rejected
    expect(
      RemotePlacementItemSchema.safeParse({ ...basePlacement, title: "<b>Groq</b>" }).success,
    ).toBe(false);
  });

  it("validates Providers V2 schema and restricts iconUrl to desktop.hermesagent.org.cn/assets/", () => {
    const validProviders = {
      schemaVersion: 2,
      version: "2026.12.30.1",
      updatedAt: "2026-12-30T04:00:00Z",
      featuredOrder: ["deepseek"],
      hiddenProviderIds: ["old-provider"],
      modelNotices: {
        xiaomi: {
          "mimo-v2.5-pro": {
            level: "deprecated",
            message: "已下线",
            replacementModelId: "mimo-v2.6-pro",
          },
        },
      },
      providers: [
        {
          id: "deepseek",
          name: "DeepSeek",
          vendor: "DeepSeek",
          region: "cn",
          group: "official",
          baseUrl: "https://api.deepseek.com/v1",
          apiMode: "chat_completions",
          transport: "openai_chat",
          apiKeyLabel: "DEEPSEEK_API_KEY",
          iconUrl: "https://desktop.hermesagent.org.cn/assets/providers/deepseek.png",
          defaultModel: "deepseek-chat",
          models: [{ id: "deepseek-chat" }],
        },
      ],
    };

    expect(RemoteProvidersV2Schema.safeParse(validProviders).success).toBe(true);

    // Foreign iconUrl rejected
    const badIcon = structuredClone(validProviders);
    badIcon.providers[0]!.iconUrl = "https://evil.example/assets/providers/deepseek.png";
    expect(RemoteProvidersV2Schema.safeParse(badIcon).success).toBe(false);

    // Path traversal & non-default port iconUrl rejected (P2-12)
    expect(isSameOriginProviderAssetUrl("https://desktop.hermesagent.org.cn/assets/../secret.png")).toBe(false);
    expect(isSameOriginProviderAssetUrl("https://desktop.hermesagent.org.cn/assets/%2e%2e/secret.png")).toBe(false);
    expect(isSameOriginProviderAssetUrl("https://desktop.hermesagent.org.cn:9443/assets/providers/new.png")).toBe(false);
    expect(isSameOriginProviderAssetUrl("https://desktop.hermesagent.org.cn/assets/providers/new.png")).toBe(true);
    const badPortIcon = structuredClone(validProviders);
    badPortIcon.providers[0]!.iconUrl = "https://desktop.hermesagent.org.cn:9443/assets/providers/deepseek.png";
    expect(RemoteProvidersV2Schema.safeParse(badPortIcon).success).toBe(false);

    // Public URL checks
    expect(isPublicHttpsUrl("https://api.example.com/v1")).toBe(true);
    expect(isPublicHttpsUrl("http://api.example.com/v1")).toBe(false);
    expect(isPublicHttpsUrl("https://127.0.0.1/v1")).toBe(false);
    expect(isPublicHttpsUrl("https://192.168.1.1/v1")).toBe(false);
    expect(isPublicHttpsUrl("https://user:pass@api.example.com/v1")).toBe(false);
  });
});
