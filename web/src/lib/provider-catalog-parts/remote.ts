import { isSameOriginProviderAssetUrl } from "@hermes/protocol";
import { BUILTIN_PROVIDER_CATALOG } from "./builtin";
import { fetchExternalJSON } from "../transport";
import {
  isCodingPlanProvider,
  isPublicProviderId,
  type ProviderApiMode,
  type ProviderCatalog,
  type ProviderCatalogModel,
  type ProviderGroup,
  type ProviderModelNotice,
  type ProviderPreset,
  type ProviderPromotion,
  type ProviderTransport,
} from "./types";

export interface MergeProviderCatalogOptions {
  /**
   * Tier 1 Fail-Closed gate: brand-new remote providers (introducing a new `baseUrl`)
   * are only activated when `true` (signed & Ed25519-verified manifest).
   * Defaults to `true` for backward-compatible direct callers; unified remote-config
   * passes `manifestVerified`.
   */
  allowNewRemoteProviders?: boolean;
  /**
   * Complete anti-rollback: when `true` and `remote.version` is older than `base.version`,
   * keep `base` completely unchanged (labels, group, links, notices, and provider list).
   */
  rejectOlderCatalog?: boolean;
}

export function isPromotionActive(
  promotion: ProviderPromotion | null | undefined,
  now = Date.now(),
): promotion is ProviderPromotion {
  if (!promotion || !isHttpsUrl(promotion.url)) return false;
  if (promotion.expiresAt) {
    const exp = Date.parse(promotion.expiresAt);
    if (!Number.isFinite(exp) || exp <= now) return false;
  }
  return true;
}

function normalizeFeaturedOrder(raw: unknown, validIds: ReadonlySet<string>): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string" || !validIds.has(item) || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

function normalizeHiddenProviderIds(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (!isPublicProviderId(item) || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

function normalizeModelNotices(
  raw: unknown,
): Record<string, Record<string, ProviderModelNotice>> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, Record<string, ProviderModelNotice>> = {};
  for (const [providerId, modelMap] of Object.entries(raw as Record<string, unknown>)) {
    if (!isPublicProviderId(providerId) || !modelMap || typeof modelMap !== "object" || Array.isArray(modelMap)) {
      continue;
    }
    const perModel: Record<string, ProviderModelNotice> = {};
    for (const [modelId, noticeRaw] of Object.entries(modelMap as Record<string, unknown>)) {
      if (!modelId.trim() || !noticeRaw || typeof noticeRaw !== "object" || Array.isArray(noticeRaw)) {
        continue;
      }
      const n = noticeRaw as Record<string, unknown>;
      const level = n.level === "info" || n.level === "warning" || n.level === "deprecated" ? n.level : null;
      const message = typeof n.message === "string" ? n.message.trim().slice(0, 240) : "";
      if (!level || !message) continue;
      const replacementModelId =
        typeof n.replacementModelId === "string" && n.replacementModelId.trim()
          ? n.replacementModelId.trim().slice(0, 100)
          : undefined;
      perModel[modelId] = {
        level,
        message,
        ...(replacementModelId ? { replacementModelId } : {}),
      };
    }
    if (Object.keys(perModel).length > 0) {
      out[providerId] = perModel;
    }
  }
  return out;
}

export function mergeProviderCatalog(
  base: ProviderCatalog,
  remote: ProviderCatalog,
  options?: MergeProviderCatalogOptions,
): ProviderCatalog {
  const allowNewRemoteProviders = options?.allowNewRemoteProviders ?? true;
  // 旧网站目录不能把新版客户端的内置型号、分组、链接或已下线服务商换回旧清单。
  const datedVersion = /^\d{4}\.\d{2}\.\d{2}\.\d+$/;
  const olderModels = datedVersion.test(base.version) && datedVersion.test(remote.version)
    && remote.version.localeCompare(base.version, "en", { numeric: true }) < 0;
  if (olderModels && options?.rejectOlderCatalog) {
    return base;
  }
  const byId = new Map(base.providers.map((provider) => [provider.id, provider]));
  for (const provider of normalizeProviders(remote.providers, base, allowNewRemoteProviders)) {
    const builtin = byId.get(provider.id);
    if (olderModels) {
      // Never restore retired/non-builtin providers or overwrite newer bundled
      // metadata (group, links, notices, models) from an older remote catalog.
      if (!builtin) continue;
      byId.set(provider.id, {
        ...builtin,
        name: provider.name,
        ...(provider.promotion ? { promotion: provider.promotion } : {}),
      });
    } else {
      byId.set(provider.id, provider);
    }
  }
  const mergedProviders = Array.from(byId.values());
  const validIds = new Set(mergedProviders.map((p) => p.id));

  const featuredOrder = !olderModels
    ? (normalizeFeaturedOrder(remote.featuredOrder, validIds) ?? base.featuredOrder)
    : base.featuredOrder;
  const hiddenProviderIds = !olderModels
    ? (normalizeHiddenProviderIds(remote.hiddenProviderIds) ?? base.hiddenProviderIds)
    : base.hiddenProviderIds;
  const remoteNotices = !olderModels ? normalizeModelNotices(remote.modelNotices) : undefined;
  const modelNotices =
    base.modelNotices || remoteNotices
      ? {
          ...(base.modelNotices ?? {}),
          ...(remoteNotices ?? {}),
        }
      : undefined;

  return {
    version: olderModels ? base.version : (remote.version || base.version),
    providers: mergedProviders,
    ...(featuredOrder ? { featuredOrder } : {}),
    ...(hiddenProviderIds ? { hiddenProviderIds } : {}),
    ...(modelNotices ? { modelNotices } : {}),
  };
}

const PROMOTION_BADGES = new Set(["partner", "prime", "recommended"]);
const PROVIDER_GROUPS = new Set<ProviderGroup>(["official", "plan", "relay"]);

function isHttpsUrl(value: unknown): value is string {
  if (typeof value !== "string" || !/^https:\/\/[^/\\?#]/i.test(value) || /[\s\\]/.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !/^https:\/\/[^/?#]*@/i.test(value);
  } catch {
    return false;
  }
}

// URL canonicalizes abbreviated/hex IPv4 and bracketed IPv6 before these checks.
// DNS resolution is outside the scope of catalog parsing.
function isPublicEndpoint(value: unknown): value is string {
  if (!isHttpsUrl(value)) return false;
  const host = new URL(value).hostname.replace(/\.$/, "");
  if (host.startsWith("[")) {
    // Only global unicast, excluding transition, benchmark, ORCHID and
    // documentation ranges. A compressed group is zero in these prefixes.
    const [first, second, third] = host.slice(1, -1).split(":").map((part) => parseInt(part || "0", 16));
    if (first < 0x2000 || first >= 0x4000 || first === 0x2002) return false;
    if (first === 0x3fff && second < 0x1000) return false; // 3fff::/20
    if (first === 0x2001) {
      if (second === 0 || second === 0xdb8 || (second === 2 && third === 0)) return false;
      if (second >= 0x10 && second <= 0x2f) return false;
    }
    return true;
  }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    const [a, b, c] = host.split(".").map(Number) as [number, number, number, number];
    return a !== 0 && a !== 10 && a !== 127 && a < 224
      && !(a === 100 && b >= 64 && b <= 127)
      && !(a === 169 && b === 254)
      && !(a === 172 && b >= 16 && b <= 31)
      && !(a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2))))
      && !(a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100)))
      && !(a === 203 && b === 0 && c === 113);
  }
  return host.includes(".") && !/\.(?:localhost|local|internal|home\.arpa)$/.test(host)
    && host.split(".").every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
}

const CORE_ENV_KEYS = [
  "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY", "DEEPSEEK_API_KEY",
  "OPENROUTER_API_KEY", "DASHSCOPE_API_KEY", "MOONSHOT_API_KEY", "ZHIPU_API_KEY", "MINIMAX_API_KEY",
  "XAI_API_KEY", "STEP_API_KEY", "STEPFUN_API_KEY", "GROQ_API_KEY", "TAVILY_API_KEY", "FIRECRAWL_API_KEY",
  "MISTRAL_API_KEY", "DEEPINFRA_API_KEY", "BRAVE_SEARCH_API_KEY", "EXA_API_KEY", "ELEVENLABS_API_KEY",
  "BROWSERBASE_API_KEY", "BROWSER_USE_API_KEY", "PARALLEL_API_KEY", "KREA_API_KEY", "HONCHO_API_KEY",
  "NOUS_API_KEY", "HF_TOKEN", "HUGGINGFACE_API_KEY", "GITHUB_TOKEN", "GITHUB_COPILOT_TOKEN",
  "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN", "AZURE_OPENAI_API_KEY",
  "API_SERVER_KEY", "ANTHROPIC_AUTH_TOKEN", "ACCESS_TOKEN", "CLIENT_SECRET", "JWT_SECRET", "WEBHOOK_SECRET", "NTFY_TOKEN", "UPLOADPOST_TOKEN", "AGENTICBTC_API_KEY",
];
// A denylist alone cannot enumerate arbitrary credentials in a user's .env.
const REMOTE_ENV_KEY = /^HERMES_REMOTE_[A-Z0-9_]{2,48}_API_KEY$/;
const RESERVED_ENV_PREFIX = /^(?:HERMES(?!_REMOTE_)|FEISHU|LARK|TELEGRAM|DINGTALK|WECOM|WEIXIN|WECHAT|QQ|DISCORD|SLACK|MATRIX|MATTERMOST|WHATSAPP|SIGNAL)_/;

// Both raw downloads and callers merging a pre-loaded catalog pass this boundary.
// Only local presets can name aliases or claim an existing credential.
function normalizeProviders(
  entries: Partial<ProviderPreset>[],
  base: ProviderCatalog,
  allowNewRemoteProviders = true,
): ProviderPreset[] {
  const builtins = new Map(BUILTIN_PROVIDER_CATALOG.providers.map((p) => [p.id, p]));
  const reserved = new Set(CORE_ENV_KEYS);
  for (const p of [...BUILTIN_PROVIDER_CATALOG.providers, ...base.providers]) {
    reserved.add(p.apiKeyLabel);
    for (const alias of p.apiKeyAliases ?? []) reserved.add(alias);
  }
  const providers = new Map<string, ProviderPreset>();
  for (const entry of entries) {
    if (!isPublicProviderId(entry?.id)) continue;
    const builtin = builtins.get(entry.id);
    if (!builtin && !allowNewRemoteProviders) continue;
    const key = entry.apiKeyLabel;
    if (!builtin && (!isPublicEndpoint(entry.baseUrl) || typeof key !== "string"
      || !REMOTE_ENV_KEY.test(key) || reserved.has(key) || RESERVED_ENV_PREFIX.test(key))) continue;
    const provider = normalizeRemoteProvider(entry);
    if (!provider) continue;
    if (!builtin) reserved.add(provider.apiKeyLabel);
    const explicitClearPromo = entry.promotion === null;
    providers.set(provider.id, builtin ? {
      ...provider,
      baseUrl: builtin.baseUrl,
      apiMode: builtin.apiMode,
      transport: builtin.transport,
      apiKeyLabel: builtin.apiKeyLabel,
      apiKeyAliases: builtin.apiKeyAliases,
      ...(explicitClearPromo ? { promotion: undefined } : {}),
      supportsModelListing: isCodingPlanProvider(builtin.id)
        ? builtin.supportsModelListing
        : provider.supportsModelListing ?? builtin.supportsModelListing,
    } : provider);
  }
  return [...providers.values()];
}

function normalizeRemotePromotion(promotion: unknown): ProviderPromotion | undefined {
  if (!promotion || typeof promotion !== "object" || Array.isArray(promotion)) return undefined;
  const record = promotion as Record<string, unknown>;
  if (!isHttpsUrl(record.url)) return undefined;
  const badge = typeof record.badge === "string" && PROMOTION_BADGES.has(record.badge)
    ? record.badge as ProviderPromotion["badge"]
    : undefined;
  const ctaLabel = typeof record.ctaLabel === "string" && record.ctaLabel.trim()
    ? record.ctaLabel.trim().slice(0, 40)
    : undefined;
  const tagline = typeof record.tagline === "string" && record.tagline.trim()
    ? record.tagline.trim().slice(0, 120)
    : undefined;
  const expiresAt =
    typeof record.expiresAt === "string" && !Number.isNaN(Date.parse(record.expiresAt))
      ? record.expiresAt.trim()
      : undefined;
  return {
    url: record.url,
    ...(badge ? { badge } : {}),
    ...(ctaLabel ? { ctaLabel } : {}),
    ...(tagline ? { tagline } : {}),
    ...(expiresAt ? { expiresAt } : {}),
  };
}

function normalizeRemoteProvider(provider: Partial<ProviderPreset> | undefined): ProviderPreset | null {
  if (!provider?.id || typeof provider.name !== "string" || !provider.name.trim()
    || typeof provider.baseUrl !== "string" || !provider.baseUrl
    || typeof provider.defaultModel !== "string" || !provider.defaultModel.trim()) {
    return null;
  }
  const apiMode: ProviderApiMode =
    provider.apiMode === "anthropic_messages" || provider.apiMode === "codex_responses"
      ? provider.apiMode
      : "chat_completions";
  const transport: ProviderTransport =
    provider.transport === "anthropic_messages" || provider.transport === "codex_responses"
      ? provider.transport
      : "openai_chat";
  const group: ProviderGroup | undefined =
    typeof provider.group === "string" && PROVIDER_GROUPS.has(provider.group as ProviderGroup)
      ? (provider.group as ProviderGroup)
      : undefined;
  const models = Array.isArray(provider.models) && provider.models.length > 0
    ? provider.models.filter((model): model is ProviderCatalogModel => typeof model?.id === "string" && !!model.id.trim())
    : [{ id: provider.defaultModel }];
  const promotion = normalizeRemotePromotion(provider.promotion);
  const iconUrl =
    typeof provider.iconUrl === "string" && isSameOriginProviderAssetUrl(provider.iconUrl)
      ? provider.iconUrl
      : undefined;
  const deprecationNotice =
    typeof provider.deprecationNotice === "string" && provider.deprecationNotice.trim()
      ? provider.deprecationNotice.trim().slice(0, 240)
      : undefined;

  return {
    id: provider.id,
    name: provider.name,
    vendor: typeof provider.vendor === "string" && provider.vendor ? provider.vendor : provider.name,
    region: provider.region === "global" ? "global" : "cn",
    ...(group ? { group } : {}),
    baseUrl: provider.baseUrl,
    apiMode,
    transport,
    apiKeyLabel: provider.apiKeyLabel || "API Key",
    ...(isHttpsUrl(provider.docsUrl) ? { docsUrl: provider.docsUrl } : {}),
    ...(isHttpsUrl(provider.websiteUrl) ? { websiteUrl: provider.websiteUrl } : {}),
    ...(typeof provider.icon === "string" && provider.icon.trim() ? { icon: provider.icon.trim() } : {}),
    ...(iconUrl ? { iconUrl } : {}),
    ...(promotion ? { promotion } : {}),
    ...(deprecationNotice ? { deprecationNotice } : {}),
    defaultModel: provider.defaultModel,
    models,
    supportsModelListing: typeof provider.supportsModelListing === "boolean" ? provider.supportsModelListing : undefined,
  };
}

export function normalizeRemoteProviderCatalogPayload(
  raw: unknown,
  options?: MergeProviderCatalogOptions,
): ProviderCatalog | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const data = raw as Partial<ProviderCatalog>;
  if (!Array.isArray(data.providers)) return null;
  const providers = normalizeProviders(
    data.providers,
    BUILTIN_PROVIDER_CATALOG,
    options?.allowNewRemoteProviders ?? true,
  );
  const validIds = new Set(providers.map((p) => p.id));
  const featuredOrder = normalizeFeaturedOrder(data.featuredOrder, validIds);
  const hiddenProviderIds = normalizeHiddenProviderIds(data.hiddenProviderIds);
  const modelNotices = normalizeModelNotices(data.modelNotices);
  return {
    version: typeof data.version === "string" ? data.version : "remote",
    providers,
    ...(featuredOrder ? { featuredOrder } : {}),
    ...(hiddenProviderIds ? { hiddenProviderIds } : {}),
    ...(modelNotices ? { modelNotices } : {}),
  };
}

export async function fetchRemoteProviderCatalog(url: string): Promise<ProviderCatalog> {
  const data = await fetchExternalJSON<Partial<ProviderCatalog>>(url, {
    headers: { Accept: "application/json" },
  });
  const normalized = normalizeRemoteProviderCatalogPayload(data, { allowNewRemoteProviders: true });
  if (!normalized) {
    throw new Error("服务商目录响应格式无效。");
  }
  return normalized;
}
