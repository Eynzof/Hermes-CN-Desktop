import { describe, expect, it } from "vitest";
import {
  RECOMMENDATION_SLOTS,
  RemoteConfigExtensionsManifestSchema,
  RemoteErrorHintsSchema,
  RemoteMcpDirectorySchema,
  parseRemoteAnnouncementsFeed,
  parseRemoteRecommendationsFeed,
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

const envelope = { schemaVersion: 1, updatedAt: "2026-12-31T00:00:00Z" };
const feed = { ...envelope, version: "2026.12.31.1" };
const baseItem = {
  id: "item-1", revision: 1, title: "Title", summary: "Summary",
  publishedAt: envelope.updatedAt, expiresAt: "2027-02-01T00:00:00Z",
};
const placement = {
  ...baseItem, slot: "sidebar.footer", vendorId: "vendor", capabilityCategory: "search",
  primaryAction: { type: "route", label: "Models", target: "/models" },
  priority: 80, dismissible: true,
};
const announcement = {
  ...baseItem, severity: "info", category: "release", pinned: false,
  action: { type: "external", label: "Docs", target: "https://example.org" },
};

describe("resilient remote feeds", () => {
  it("keeps valid placements and skips unsupported or unsafe siblings", () => {
    expect(RECOMMENDATION_SLOTS).toHaveLength(14);
    const bad = [
      { slot: "future.slot" }, { slot: "bad/slot" }, { badge: "new" },
      { primaryAction: { type: "new" } }, { secondaryAction: { type: "new" } },
      { primaryAction: { type: "apply_preset", label: "Apply", preset: { kind: "new" } } },
      { secondaryAction: { type: "external_link", label: "Docs", url: "https://127.0.0.1" } },
      { summary: "<script>alert(1)</script>" }, { title: "line\nbreak" }, { title: "bad\u0000" },
    ].map((change, i) => ({ ...placement, ...change, id: `bad-${i}` }));
    const placements = [null, ...bad, placement];
    expect(parseRemoteRecommendationsFeed({ ...envelope, placements })?.placements).toEqual([placement]);
    expect(parseRemoteRecommendationsFeed({
      ...envelope, placements: [placement, { ...placement, slot: "future.slot" }],
    })).toBeNull();
  });

  it("accepts Landing and legacy announcement envelopes while retaining known categories only", () => {
    const bad = [
      { category: "future" }, { severity: "future" }, { action: { type: "future" } },
      { action: { ...announcement.action, target: "javascript:alert(1)" } },
      { action: { ...announcement.action, target: "https://host.local" } },
      { action: { type: "route", label: "Open", target: "/admin" } },
      { highlights: ["<img src=x>"] }, { title: "unsafe\u0001" }, { channels: ["future"] },
    ].map((change, i) => ({ ...announcement, ...change, id: `bad-${i}` }));
    for (const key of ["announcements", "items"]) {
      const parsed = parseRemoteAnnouncementsFeed({ ...envelope, [key]: [announcement, ...bad] });
      expect(parsed?.items).toEqual([announcement]);
      expect(parseRemoteAnnouncementsFeed({
        ...envelope, [key]: [announcement, { ...announcement, category: "future" }],
      })).toBeNull();
    }
    expect(parseRemoteAnnouncementsFeed({
      ...envelope, announcements: [{ ...announcement, category: "maintenance", severity: "release" }],
    })?.items[0]).toMatchObject({ severity: "info", category: "notice" });
  });

  it("enforces the raw envelope before filtering", () => {
    for (const invalid of [{ schemaVersion: 2 }, { updatedAt: undefined },
      { updatedAt: "2026-02-31T01:01:01Z" }, { updatedAt: "yesterday" }, { extra: 1 }]) {
      expect(parseRemoteRecommendationsFeed({ ...envelope, ...invalid, placements: [] })).toBeNull();
      expect(parseRemoteAnnouncementsFeed({ ...envelope, ...invalid, items: [] })).toBeNull();
    }
    expect(parseRemoteAnnouncementsFeed({ ...envelope, items: [], announcements: [] })).toBeNull();
    expect(parseRemoteAnnouncementsFeed({ ...envelope, items: Array(21).fill(null) })).toBeNull();
    expect(parseRemoteRecommendationsFeed({ ...envelope, placements: Array(51).fill(null) })).toBeNull();
  });
});

describe("extension manifest and payload boundaries", () => {
  const manifest = {
    schemaVersion: 1, channel: "canary", revision: feed.version, publishedAt: feed.updatedAt,
    signature: { algorithm: "ed25519", keyId: "rc-2026-v1", value: "A".repeat(86) + "==" },
  };
  const moduleFor = (name: string) => ({
    path: `/config/v1/ext/${name}.json`, version: feed.version, sha256: VALID_SHA, bytes: 512 * 1024,
  });
  it("signs an open set of bounded keys with exact shared paths", () => {
    const valid = (modules: unknown) => RemoteConfigExtensionsManifestSchema.safeParse({ ...manifest, modules }).success;
    expect(valid({})).toBe(true);
    const many = Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`m${i}`, moduleFor(`m${i}`)]));
    expect(valid(many)).toBe(true);
    expect(valid({ ...many, other: moduleFor("other") })).toBe(false);
    for (const name of ["aa", "future-2", "a".repeat(48), "constructor"]) {
      expect(valid({ [name]: moduleFor(name) })).toBe(true);
    }
    for (const name of ["a", "a".repeat(49), "1a", "A2", "a_b", "a.b", "a/b", "__proto__"]) {
      expect(valid({ [name]: moduleFor(name) })).toBe(false);
    }
    for (const change of [{ path: "/config/v1/canary/ext/future.json" }, { path: "/config/v1/ext/other.json" },
      { sha256: "B".repeat(64) }, { bytes: 524289 }, { bytes: -1 }]) {
      expect(valid({ future: { ...moduleFor("future"), ...change } })).toBe(false);
    }
    expect(valid({ "error-hints": moduleFor("error-hints") })).toBe(false);
    expect(RemoteConfigExtensionsManifestSchema.safeParse({ ...manifest, modules: {}, signature: undefined }).success).toBe(false);
  });

  const common = {
    id: "docs-1", name: "Docs", summary: "Search manuals", category: "docs", region: "global", tags: [],
  };
  const remote = { ...common, kind: "remote", transport: "sse", url: "https://mcp.example.org" };
  const recipe = { command: "npx", args: ["-y", "@example/docs"], envTemplate: { DOCS_KEY: "" } };
  const directory = (...entries: unknown[]) => RemoteMcpDirectorySchema.safeParse({ ...feed, entries }).success;

  it("keeps HTTP/SSE separate from copy-only recipes", () => {
    const local = { ...common, id: "local", kind: "recipe", recipe };
    expect(directory(remote, local)).toBe(true);
    expect(directory(remote, remote)).toBe(false);
    for (const change of [{ transport: "stdio" }, { recipe }, { headerName: "X\nKey" },
      { url: "https://192.168.1.2" }, { docsUrl: "http://example.org" }, { authHint: "<b>key</b>" }]) {
      expect(directory({ ...remote, ...change })).toBe(false);
    }
    for (const change of [{ command: "bash" }, { args: [] }, { envTemplate: { bad: "key" } },
      ...[";", "|", "&", "$", "`", "<", ">", "\n", "\r"].map((char) => ({ args: [`pkg${char}x`] }))]) {
      expect(directory({ ...local, recipe: { ...recipe, ...change } })).toBe(false);
    }
  });

  it("allows bounded embedded images and rejects active or invalid SVG data", () => {
    const icon = (iconDataUri: string) => directory({ ...remote, iconDataUri });
    const svg = (body: string) => "data:image/svg+xml;base64," + btoa(`<svg>${body}</svg>`);
    expect(icon(svg('<path d="M0 1"/>'))).toBe(true);
    expect(icon("data:image/png;base64,iVBORw0KGgo=")).toBe(true);
    expect(icon("data:image/webp;base64," + btoa("RIFF1234WEBP"))).toBe(true);
    for (const body of ["<SCRIPT/>", "<iframe/>", "<foreignObject/>", "javascript:", '<g xlink:href="x"/>',
      '<g onload = "x"/>', '<image href="https://example.org"/>', "x".repeat(16384)]) {
      expect(icon(svg(body))).toBe(false);
    }
    expect(icon("data:image/svg+xml;base64,/w==")).toBe(false);
    expect(icon("data:image/png;base64,@@")).toBe(false);
  });

  it("requires a bounded literal or status match, plain steps and safe destinations", () => {
    const hint = {
      id: "err-1", title: "Retry", priority: 10, steps: ["Wait"],
      match: { source: "any", statusCodes: [429], substrings: ["(a+)+$"] },
      routeAction: { label: "Models", target: "/models" },
    };
    const valid = (entries: unknown[]) => RemoteErrorHintsSchema.safeParse({ ...feed, entries }).success;
    expect(valid([hint])).toBe(true);
    expect(valid([hint, hint])).toBe(false);
    for (const match of [{}, { statusCodes: [] }, { statusCodes: [399] }, { statusCodes: [600] },
      { substrings: ["x"] }, { regex: ".*", statusCodes: [500] }]) {
      expect(valid([{ ...hint, match: { source: "provider", ...match } }])).toBe(false);
    }
    for (const change of [{ steps: ["<b>unsafe</b>"] }, { steps: [] }, { priority: 1001 },
      { routeAction: { label: "Go", target: "/unknown" } },
      { links: [{ label: "Docs", url: "https://localhost" }] }]) {
      expect(valid([{ ...hint, ...change }])).toBe(false);
    }
  });
});
