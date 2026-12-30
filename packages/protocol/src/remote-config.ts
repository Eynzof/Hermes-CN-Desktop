import { z } from "zod";

export const REMOTE_CONFIG_MODULE_NAMES = [
  "about",
  "announcements",
  "changelog",
  "community",
  "providers",
  "recommendations",
] as const;

export type RemoteConfigModuleName = (typeof REMOTE_CONFIG_MODULE_NAMES)[number];

export const REMOTE_CONFIG_SIZE_LIMITS: Readonly<Record<"manifest" | RemoteConfigModuleName, number>> = {
  manifest: 16 * 1024,
  announcements: 64 * 1024,
  recommendations: 64 * 1024,
  providers: 512 * 1024,
  changelog: 256 * 1024,
  about: 256 * 1024,
  community: 256 * 1024,
};

export const RECOMMENDATION_SLOTS = [
  "web_search.top",
  "models.header_banner",
  "voice.stt",
  "voice.tts",
  "image_gen.top",
  "browser.cloud",
  "vision.auxiliary",
  "onboarding.model_setup",
  "memory.external",
  "mcp.directory",
  "skills.market",
  "sidebar.footer",
  "chat.empty_state",
  "error.recovery",
] as const;

export type RecommendationSlotId = (typeof RECOMMENDATION_SLOTS)[number];

export const ALLOWED_REMOTE_INTERNAL_ROUTES = [
  "/updates",
  "/changelog",
  "/models",
  "/settings",
  "/about",
  "/voice",
  "/web",
  "/mcp",
  "/skills",
  "/notifications",
  "/background",
  "/common",
  "/kernel",
  "/security",
  "/health",
  "/logs",
  "/debug",
] as const;

export const ALLOWED_REMOTE_PLATFORMS = [
  "darwin-arm64",
  "darwin-x64",
  "win32-x64",
  "linux-x64",
  "darwin",
  "win32",
  "linux",
] as const;

export const ALLOWED_REMOTE_CHANNELS = ["stable", "canary", "beta"] as const;

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const REVISION_RE = /^[0-9A-Za-z._-]{1,48}$/;
const KEY_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const STRICT_BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const PROVIDER_ID_RE = /^[a-z0-9][a-z0-9._-]{1,47}$/;
const RESERVED_PROVIDER_IDS = new Set(["auto", "default", "custom", "unknown", "other"]);
const ITEM_ID_RE = /^[a-z0-9][a-z0-9._-]{2,63}$/;
const ENV_KEY_RE = /^[A-Z][A-Z0-9_]{2,60}$/;
const ICON_KEY_RE = /^[a-z0-9][a-z0-9._-]{0,47}$/;
const CAPABILITY_CATEGORY_RE = /^[a-z0-9_]{2,40}$/;
const VERSION_RE = /^(?:runtime-)?[vV]?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const STT_FIELD_RE = /^stt\.[a-z0-9_]+\.[a-z0-9_]+$/;
const TTS_FIELD_RE = /^tts\.[a-z0-9_]+\.[a-z0-9_]+$/;
const ISO_DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_TIMESTAMP_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;

const HTML_TAG_RE = /<\/?[a-z][a-z0-9-]*(?:\s[^>]*)?\/?>/i;
const DANGEROUS_HTML_TAG_RE =
  /<(?:script|iframe|img|svg|object|embed|style|link|meta|body|html|form|input)\b/i;
const DANGEROUS_SCHEME_RE = /\b(?:javascript|vbscript):|data\s*:\s*text\/html/i;
const CONTROL_CHAR_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;

export function hasDisallowedHtmlOrControl(value: string): boolean {
  return (
    CONTROL_CHAR_RE.test(value) ||
    HTML_TAG_RE.test(value) ||
    DANGEROUS_HTML_TAG_RE.test(value) ||
    DANGEROUS_SCHEME_RE.test(value)
  );
}

export function isValidIsoTimestamp(value: string): boolean {
  if (!ISO_TIMESTAMP_RE.test(value)) return false;
  return !Number.isNaN(Date.parse(value));
}

export function isValidDateOrTimestamp(value: string): boolean {
  if (ISO_DATE_ONLY_RE.test(value)) {
    return !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
  }
  return isValidIsoTimestamp(value);
}

/**
 * Checks whether a URL is a public HTTPS URL without userinfo, localhost,
 * internal suffixes, private/reserved IPv4, or IPv6 literals.
 */
export function isPublicHttpsUrl(raw: string): boolean {
  if (!/^https:\/\/[^/\\?#]/i.test(raw) || /[\s\\]/.test(raw) || hasDisallowedHtmlOrControl(raw)) return false;
  if (/^https:\/\/[^/?#]*@/i.test(raw)) return false;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  if (parsed.username || parsed.password) return false;

  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (!host) return false;
  if (host.startsWith("[") || host.includes(":")) return false;

  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    const parts = host.split(".").map(Number);
    if (parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
    const [a, b, c] = parts as [number, number, number, number];
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return false;
    if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) return false;
    if (a === 203 && b === 0 && c === 113) return false;
    return true;
  }

  if (!host.includes(".")) return false;
  if (host === "localhost" || /\.(?:localhost|local|internal|home\.arpa)$/.test(host)) {
    return false;
  }
  return host.split(".").every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
}

function hasEncodedPathTraversal(pathname: string): boolean {
  if (/%2e|%2f|%5c/i.test(pathname)) return true;
  try {
    const decoded = decodeURIComponent(pathname);
    return decoded.split("/").includes("..") || decoded.includes("\\");
  } catch {
    return true;
  }
}

export function isSameOriginProviderAssetUrl(raw: string): boolean {
  if (!isPublicHttpsUrl(raw)) return false;
  const parsed = new URL(raw);
  if (hasEncodedPathTraversal(parsed.pathname)) return false;
  return (
    parsed.origin === "https://desktop.hermesagent.org.cn" &&
    parsed.pathname.startsWith("/assets/") &&
    !parsed.pathname.includes("..")
  );
}

function plainTextSchema(max: number, min = 1) {
  return z
    .string()
    .refine((v) => v.trim().length >= min, `must contain at least ${min} character(s)`)
    .refine((v) => v.trim().length <= max, `exceeds max length ${max}`)
    .refine((v) => !hasDisallowedHtmlOrControl(v), "must not contain HTML or control characters");
}

function feedTextSchema(max: number, min = 1) {
  return plainTextSchema(max, min).refine(
    (value) => value.length <= max && !/[\t\n\r\u0080-\u009f\u2028\u2029]/.test(value),
    "invalid single-line text",
  );
}

const publicHttpsUrlSchema = z
  .string()
  .max(512)
  .refine(isPublicHttpsUrl, "must be a public https:// URL");

const sameOriginAssetUrlSchema = z
  .string()
  .max(512)
  .refine(
    isSameOriginProviderAssetUrl,
    "must be a same-origin https://desktop.hermesagent.org.cn/assets/... URL",
  );

const publicProviderIdSchema = z
  .string()
  .regex(PROVIDER_ID_RE, "invalid provider id")
  .refine(
    (id) => !id.startsWith("custom:") && !RESERVED_PROVIDER_IDS.has(id),
    "forbidden provider id",
  );

// ── 1. Manifest Schema ────────────────────────────────────────────────────

function manifestModuleEntrySchema(name: RemoteConfigModuleName) {
  const allowedPaths = new Set([`/config/v1/${name}.json`, `/config/v1/canary/${name}.json`]);
  return z.object({
    path: z.string().refine((p) => allowedPaths.has(p), `invalid path for module ${name}`),
    version: z.string().regex(REVISION_RE),
    sha256: z.string().regex(SHA256_HEX_RE),
    bytes: z.number().int().min(0).max(REMOTE_CONFIG_SIZE_LIMITS[name]),
    signedRequired: z.boolean(),
  });
}

export const RemoteConfigSignatureSchema = z.object({
  algorithm: z.literal("ed25519"),
  keyId: z.string().regex(KEY_ID_RE),
  value: z.string().min(86).max(96).regex(STRICT_BASE64_RE),
});

export const RemoteConfigManifestSchema = z
  .object({
    schemaVersion: z.literal(1),
    channel: z.enum(["stable", "canary"]),
    revision: z.string().regex(REVISION_RE),
    publishedAt: z.string().refine(isValidIsoTimestamp, "invalid publishedAt"),
    minClientSchemaVersion: z.number().int().min(1),
    pollIntervalSeconds: z.number().int().min(60).max(86400),
    modules: z
      .object({
        about: manifestModuleEntrySchema("about"),
        announcements: manifestModuleEntrySchema("announcements"),
        changelog: manifestModuleEntrySchema("changelog"),
        community: manifestModuleEntrySchema("community"),
        providers: manifestModuleEntrySchema("providers"),
        recommendations: manifestModuleEntrySchema("recommendations"),
      })
      .strict(),
    signature: RemoteConfigSignatureSchema.optional(),
  })
  .superRefine((data, ctx) => {
    if (data.channel === "stable") {
      for (const name of REMOTE_CONFIG_MODULE_NAMES) {
        if (data.modules[name].path !== `/config/v1/${name}.json`) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["modules", name, "path"],
            message: `stable manifest module "${name}" must point to /config/v1/${name}.json`,
          });
        }
      }
    }
  });

export type RemoteConfigManifest = z.infer<typeof RemoteConfigManifestSchema>;
export type RemoteConfigManifestModule = RemoteConfigManifest["modules"][RemoteConfigModuleName];
export type RemoteConfigSignature = z.infer<typeof RemoteConfigSignatureSchema>;

// ── 2. Recommendations & Closed Preset Schema ─────────────────────────────

const presetFieldValueSchema = z.union([
  feedTextSchema(120, 1),
  z.boolean(),
  z.number().finite(),
]);

function voiceFieldsSchema(keyPattern: RegExp) {
  return z
    .record(z.string(), presetFieldValueSchema)
    .refine((obj) => Object.keys(obj).length <= 10, "exceeds maximum of 10 preset fields")
    .refine(
      (obj) => Object.keys(obj).every((key) => keyPattern.test(key)),
      "contains disallowed voice preset field key",
    );
}

export const RemotePlacementPresetSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("voice_stt"),
      provider: z.string().regex(PROVIDER_ID_RE),
      fields: voiceFieldsSchema(STT_FIELD_RE).optional(),
      focusEnvKey: z.string().regex(ENV_KEY_RE).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("voice_tts"),
      provider: z.string().regex(PROVIDER_ID_RE),
      fields: voiceFieldsSchema(TTS_FIELD_RE).optional(),
      focusEnvKey: z.string().regex(ENV_KEY_RE).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("web_toolset"),
      providerName: z.string().regex(PROVIDER_ID_RE),
      capability: z.enum(["search", "extract"]),
    })
    .strict(),
  z
    .object({
      kind: z.literal("browser_toolset"),
      providerName: z.string().regex(PROVIDER_ID_RE),
    })
    .strict(),
  z
    .object({
      kind: z.literal("select_model_provider"),
      providerId: publicProviderIdSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("mcp_template"),
      name: feedTextSchema(64, 1),
      transport: z.enum(["http", "sse"]),
      url: publicHttpsUrlSchema,
      docsUrl: publicHttpsUrlSchema.optional(),
    })
    .strict(),
]);

export type RemotePlacementPreset = z.infer<typeof RemotePlacementPresetSchema>;

export const RemotePlacementActionSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("external_link"),
      label: feedTextSchema(40, 1),
      url: publicHttpsUrlSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("route"),
      label: feedTextSchema(40, 1),
      target: z.enum(ALLOWED_REMOTE_INTERNAL_ROUTES),
    })
    .strict(),
  z
    .object({
      type: z.literal("apply_preset"),
      label: feedTextSchema(40, 1),
      preset: RemotePlacementPresetSchema,
    })
    .strict(),
]);

export type RemotePlacementAction = z.infer<typeof RemotePlacementActionSchema>;

export const RemotePlacementConditionsSchema = z
  .object({
    minAppVersion: z.string().regex(VERSION_RE).optional(),
    maxAppVersion: z.string().regex(VERSION_RE).optional(),
    minCoreVersion: z.string().regex(VERSION_RE).optional(),
    maxCoreVersion: z.string().regex(VERSION_RE).optional(),
    platforms: z.array(z.enum(ALLOWED_REMOTE_PLATFORMS)).min(1).optional(),
    channels: z.array(z.enum(ALLOWED_REMOTE_CHANNELS)).min(1).optional(),
    onlyWhenUnconfigured: z.boolean().optional(),
  })
  .strict();

export const RemotePlacementItemSchema = z
  .object({
    id: z.string().regex(ITEM_ID_RE),
    revision: z.number().int().min(1),
    slot: z.enum(RECOMMENDATION_SLOTS),
    capabilityCategory: z.string().regex(CAPABILITY_CATEGORY_RE),
    vendorId: z.string().regex(PROVIDER_ID_RE),
    title: feedTextSchema(80, 1),
    domainLabel: feedTextSchema(80, 1).optional(),
    badge: z.enum(["partner", "community_pick", "recommended", "official"]).optional(),
    badgeLabel: feedTextSchema(32, 1).optional(),
    summary: feedTextSchema(280, 1),
    icon: z.string().regex(ICON_KEY_RE).optional(),
    primaryAction: RemotePlacementActionSchema,
    secondaryAction: RemotePlacementActionSchema.optional(),
    conditions: RemotePlacementConditionsSchema.optional(),
    priority: z.number().int().min(0).max(1000),
    dismissible: z.literal(true),
    publishedAt: z.string().refine(isValidIsoTimestamp, "invalid publishedAt"),
    expiresAt: z.string().refine(isValidIsoTimestamp, "invalid expiresAt"),
  })
  .strict()
  .refine(
    (item) => Date.parse(item.expiresAt) > Date.parse(item.publishedAt),
    "expiresAt must be strictly after publishedAt",
  );

export type RemotePlacementItem = z.infer<typeof RemotePlacementItemSchema>;

export const RemoteRecommendationsFeedSchema = z
  .object({
    schemaVersion: z.literal(1),
    updatedAt: z.string().refine(isValidIsoTimestamp, "invalid updatedAt"),
    placements: z.array(RemotePlacementItemSchema).max(50),
  })
  .refine((feed) => {
    const ids = new Set(feed.placements.map((item) => item.id));
    return ids.size === feed.placements.length;
  }, "placement ids must be unique");

export type RemoteRecommendationsFeed = z.infer<typeof RemoteRecommendationsFeedSchema>;

// Validate the entire wire envelope before dropping individual incompatible
// items. Otherwise a future or malformed sibling could mask a duplicate id.
function feedItems<T extends z.ZodTypeAny>(item: T, limit: number) {
  return z.array(z.unknown()).max(limit).refine((items) => {
    const ids = new Set<string>();
    for (const raw of items) {
      if (!raw || typeof raw !== "object" || !("id" in raw) || typeof raw.id !== "string") continue;
      if (ids.has(raw.id)) return false;
      ids.add(raw.id);
    }
    return true;
  }, "duplicate item id").transform((items): z.output<T>[] => items.flatMap((raw) => {
    const parsed = item.safeParse(raw);
    return parsed.success ? [parsed.data] : [];
  }));
}

const feedEnvelope = {
  schemaVersion: z.literal(1),
  updatedAt: z.string().datetime({ offset: true }).refine(isValidIsoTimestamp),
};
const recommendationsWireSchema = z.object({
  ...feedEnvelope,
  placements: feedItems(RemotePlacementItemSchema, 50),
}).strict();

export function parseRemoteRecommendationsFeed(raw: unknown): RemoteRecommendationsFeed | null {
  const parsed = recommendationsWireSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

const announcementItemSchema = z.object({
  id: z.string().regex(ITEM_ID_RE),
  revision: z.number().int().positive(),
  severity: z.enum(["critical", "warning", "info", "release"])
    .transform((value) => value === "release" ? "info" as const : value),
  category: z.enum(["security", "bugfix", "release", "community", "maintenance", "notice"])
    .transform((value) => value === "community" || value === "maintenance" ? "notice" as const : value),
  pinned: z.boolean(),
  title: feedTextSchema(120),
  summary: feedTextSchema(400),
  highlights: z.array(feedTextSchema(120)).max(5).optional(),
  minAppVersion: z.string().regex(VERSION_RE).optional(),
  maxAppVersion: z.string().regex(VERSION_RE).optional(),
  minCoreVersion: z.string().regex(VERSION_RE).optional(),
  maxCoreVersion: z.string().regex(VERSION_RE).optional(),
  platforms: z.array(z.enum(ALLOWED_REMOTE_PLATFORMS)).min(1).optional(),
  channels: z.array(z.enum([...ALLOWED_REMOTE_CHANNELS, "prototype"])).min(1).optional(),
  action: z.discriminatedUnion("type", [
    z.object({ type: z.literal("route"), label: feedTextSchema(40), target: z.enum(ALLOWED_REMOTE_INTERNAL_ROUTES) }).strict(),
    z.object({ type: z.literal("external"), label: feedTextSchema(40), target: publicHttpsUrlSchema }).strict(),
  ]).nullish().transform((value) => value ?? undefined),
  publishedAt: feedEnvelope.updatedAt,
  expiresAt: feedEnvelope.updatedAt.optional(),
}).strict().refine((item) => !item.expiresAt || Date.parse(item.expiresAt) > Date.parse(item.publishedAt));

const announcementItems = feedItems(announcementItemSchema, 20);
export const RemoteAnnouncementsFeedSchema = z.union([
  z.object({ ...feedEnvelope, items: announcementItems }).strict(),
  z.object({ ...feedEnvelope, announcements: announcementItems }).strict()
    .transform(({ announcements, ...fields }) => ({ ...fields, items: announcements })),
]);
export type RemoteAnnouncementsFeed = z.infer<typeof RemoteAnnouncementsFeedSchema>;

export function parseRemoteAnnouncementsFeed(raw: unknown): RemoteAnnouncementsFeed | null {
  const parsed = RemoteAnnouncementsFeedSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

// ── 3. Providers V2 Schema ────────────────────────────────────────────────

export const RemoteProviderGroupSchema = z.enum(["official", "plan", "relay"]);
export type RemoteProviderGroup = z.infer<typeof RemoteProviderGroupSchema>;

export const RemoteModelNoticeSchema = z.object({
  level: z.enum(["info", "warning", "deprecated"]),
  message: plainTextSchema(240, 1),
  replacementModelId: plainTextSchema(100, 1).optional(),
});

export type RemoteModelNotice = z.infer<typeof RemoteModelNoticeSchema>;

export const RemoteProviderPromotionSchema = z.object({
  url: publicHttpsUrlSchema,
  badge: z.enum(["partner", "prime", "recommended"]).optional(),
  ctaLabel: plainTextSchema(40, 1).optional(),
  tagline: plainTextSchema(120, 1).optional(),
  expiresAt: z.string().refine(isValidIsoTimestamp, "invalid promotion expiresAt").optional(),
});

export type RemoteProviderPromotion = z.infer<typeof RemoteProviderPromotionSchema>;

export const RemoteProviderModelSchema = z.object({
  id: z.string().min(1).max(160).refine((v) => !hasDisallowedHtmlOrControl(v), "invalid model id"),
  label: plainTextSchema(100, 1).optional(),
  contextWindow: z.number().int().positive().optional(),
  supportsVision: z.boolean().optional(),
  supportsPdf: z.boolean().optional(),
  supportsAudio: z.boolean().optional(),
  supportsVideo: z.boolean().optional(),
  supportsTools: z.boolean().optional(),
  supportsReasoning: z.boolean().optional(),
  supportsReasoningControl: z.boolean().optional(),
  openWeights: z.boolean().optional(),
});

export const RemoteProviderPresetV2Schema = z.object({
  id: publicProviderIdSchema,
  name: plainTextSchema(80, 1),
  vendor: plainTextSchema(80, 1),
  region: z.enum(["cn", "global"]),
  group: RemoteProviderGroupSchema.optional(),
  baseUrl: publicHttpsUrlSchema,
  apiMode: z.enum(["chat_completions", "anthropic_messages", "codex_responses"]),
  transport: z.enum(["openai_chat", "anthropic_messages", "codex_responses"]),
  apiKeyLabel: z.string().regex(ENV_KEY_RE),
  apiKeyAliases: z.array(z.string().regex(ENV_KEY_RE)).optional(),
  docsUrl: publicHttpsUrlSchema.optional(),
  websiteUrl: publicHttpsUrlSchema.optional(),
  icon: z.string().regex(ICON_KEY_RE).optional(),
  iconUrl: sameOriginAssetUrlSchema.optional(),
  promotion: RemoteProviderPromotionSchema.nullable().optional(),
  deprecationNotice: plainTextSchema(240, 1).nullable().optional(),
  defaultModel: z.string().min(1).max(160),
  models: z.array(RemoteProviderModelSchema).min(1),
  supportsModelListing: z.boolean().optional(),
});

export const RemoteProvidersV2Schema = z.object({
  schemaVersion: z.literal(2),
  version: z.string().regex(REVISION_RE),
  updatedAt: z.string().refine(isValidDateOrTimestamp, "invalid updatedAt"),
  featuredOrder: z.array(publicProviderIdSchema).default([]),
  hiddenProviderIds: z.array(publicProviderIdSchema).default([]),
  modelNotices: z
    .record(publicProviderIdSchema, z.record(z.string().min(1), RemoteModelNoticeSchema))
    .default({}),
  metadata: z.record(z.string(), z.unknown()).optional(),
  providers: z.array(RemoteProviderPresetV2Schema).min(1),
});

export type RemoteProvidersV2 = z.infer<typeof RemoteProvidersV2Schema>;
export type RemoteProviderPresetV2 = z.infer<typeof RemoteProviderPresetV2Schema>;

// ── 4. Signed extensions (independent of the frozen six-module manifest) ────

export const REMOTE_CONFIG_EXTENSION_NAMES = ["mcp-directory", "error-hints"] as const;
export type RemoteConfigExtensionName = (typeof REMOTE_CONFIG_EXTENSION_NAMES)[number];
export const REMOTE_CONFIG_EXTENSION_LIMITS = {
  manifest: 64 * 1024,
  module: 512 * 1024,
  "mcp-directory": 512 * 1024,
  "error-hints": 256 * 1024,
} as const;

const extensionEntry = z.object({
  path: z.string().max(80),
  version: z.string().regex(REVISION_RE),
  sha256: z.string().regex(SHA256_HEX_RE),
  bytes: z.number().int().min(0).max(REMOTE_CONFIG_EXTENSION_LIMITS.module),
}).strict();

export const RemoteConfigExtensionsManifestSchema = z.object({
  schemaVersion: z.literal(1),
  channel: z.enum(["stable", "canary"]),
  revision: z.string().regex(REVISION_RE),
  publishedAt: feedEnvelope.updatedAt,
  modules: z.record(z.string().regex(/^[a-z][a-z0-9-]{1,47}$/), extensionEntry)
    .refine((modules) => Object.keys(modules).length <= 32, "too many extensions")
    .refine((modules) => Object.entries(modules).every(([name, entry]) =>
      entry.path === `/config/v1/ext/${name}.json` &&
      (name !== "error-hints" || entry.bytes <= REMOTE_CONFIG_EXTENSION_LIMITS["error-hints"]),
    ), "invalid extension path or size"),
  // A 64-byte Ed25519 signature has exactly two padding characters.
  signature: RemoteConfigSignatureSchema.extend({
    value: z.string().regex(/^[A-Za-z0-9+/]{85}[AQgw]==$/),
  }).strict(),
}).strict();
export type RemoteConfigExtensionsManifest = z.infer<typeof RemoteConfigExtensionsManifestSchema>;
export type RemoteConfigExtensionModule = z.infer<typeof extensionEntry>;

const utcTimestamp = z.string().datetime().refine(isValidIsoTimestamp);
function extensionFeed<T extends z.ZodTypeAny>(entry: T) {
  return z.object({
    schemaVersion: z.literal(1),
    version: z.string().regex(REVISION_RE),
    updatedAt: utcTimestamp,
    entries: z.array(entry).max(100).refine(
      (items) => new Set(items.map((item) => item.id)).size === items.length,
      "duplicate extension item id",
    ),
  }).strict();
}

function isSafeIconDataUri(value: string): boolean {
  if (value.length > 16_384) return false;
  const match = /^data:image\/(png|webp|svg\+xml);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match) return false;
  try {
    const binary = atob(match[2]!);
    if (btoa(binary) !== match[2]) return false;
    if (match[1] === "png") return binary.startsWith("\x89PNG\r\n\x1a\n");
    if (match[1] === "webp") return binary.startsWith("RIFF") && binary.slice(8, 12) === "WEBP";
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    const svg = new TextDecoder("utf-8", { fatal: true }).decode(bytes).trim();
    // Only static, self-contained SVG images. Never render as inline markup.
    if (!/^<svg(?:[\s/>])/.test(svg) || /<\?|<!|&#|\\|\0/.test(svg)) return false;
    if (/<(?:script|iframe|foreignObject|image|use|style|animate|set|object|embed|a\b)|<\/?[\w.-]+:/i.test(svg)) return false;
    return !/javascript\s*:|xlink:href|href\s*=|on[a-z]+\s*=|url\s*\(|@import/i.test(svg);
  } catch {
    return false;
  }
}

const mcpCommon = {
  id: z.string().regex(ITEM_ID_RE),
  name: feedTextSchema(80),
  summary: feedTextSchema(280),
  category: z.enum(["search", "docs", "dev", "office", "data", "media", "community"]),
  region: z.enum(["cn", "global"]),
  badge: z.enum(["official", "community_pick", "recommended"]).optional(),
  tags: z.array(feedTextSchema(24)).max(8),
  docsUrl: publicHttpsUrlSchema.optional(),
  iconDataUri: z.string().refine(isSafeIconDataUri, "invalid MCP icon").optional(),
};

export const RemoteMcpDirectoryEntrySchema = z.discriminatedUnion("kind", [
  z.object({
    ...mcpCommon,
    kind: z.literal("remote"),
    transport: z.enum(["http", "sse"]),
    url: publicHttpsUrlSchema,
    authHint: feedTextSchema(200).optional(),
    headerName: z.string().regex(/^[A-Za-z0-9-]{1,64}$/).optional(),
    envKeyHint: z.string().regex(ENV_KEY_RE).optional(),
  }).strict(),
  // Display/copy only. Recipes cannot be used as a remote connection preset.
  z.object({
    ...mcpCommon,
    kind: z.literal("recipe"),
    recipe: z.object({
      command: z.enum(["npx", "uvx", "node", "python"]),
      args: z.array(feedTextSchema(120).refine((arg) => !/[;|&$`><\n\r]/.test(arg))).min(1).max(16),
      envTemplate: z.record(z.string().regex(ENV_KEY_RE), feedTextSchema(120, 0))
        .refine((env) => Object.keys(env).length <= 10).optional(),
      mirrorHint: feedTextSchema(240).optional(),
    }).strict(),
  }).strict(),
]);

export const RemoteMcpDirectorySchema = extensionFeed(RemoteMcpDirectoryEntrySchema);
export type RemoteMcpDirectory = z.infer<typeof RemoteMcpDirectorySchema>;
export type RemoteMcpDirectoryEntry = z.infer<typeof RemoteMcpDirectoryEntrySchema>;

export const RemoteErrorHintEntrySchema = z.object({
  id: z.string().regex(ITEM_ID_RE),
  match: z.object({
    source: z.enum(["provider", "im", "runtime", "mcp", "any"]),
    statusCodes: z.array(z.number().int().min(400).max(599)).min(1).max(10).optional(),
    substrings: z.array(feedTextSchema(80, 2)).min(1).max(12).optional(),
  }).strict().refine((match) => !!(match.statusCodes || match.substrings), "empty match"),
  title: feedTextSchema(100),
  steps: z.array(feedTextSchema(240)).min(1).max(6),
  links: z.array(z.object({ label: feedTextSchema(40), url: publicHttpsUrlSchema }).strict())
    .max(3).optional(),
  routeAction: z.object({
    label: feedTextSchema(40),
    target: z.enum(ALLOWED_REMOTE_INTERNAL_ROUTES),
  }).strict().optional(),
  priority: z.number().int().min(0).max(1000),
  expiresAt: utcTimestamp.optional(),
}).strict();
export const RemoteErrorHintsSchema = extensionFeed(RemoteErrorHintEntrySchema);
export type RemoteErrorHints = z.infer<typeof RemoteErrorHintsSchema>;
export type RemoteErrorHintEntry = z.infer<typeof RemoteErrorHintEntrySchema>;
