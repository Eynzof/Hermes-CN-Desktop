import { BUILTIN_PROVIDER_CATALOG } from "./builtin";
import { fetchExternalJSON } from "../transport";
import {
  isCodingPlanProvider,
  isPublicProviderId,
  type ProviderApiMode,
  type ProviderCatalog,
  type ProviderCatalogModel,
  type ProviderPreset,
  type ProviderPromotion,
  type ProviderTransport,
} from "./types";

export function mergeProviderCatalog(base: ProviderCatalog, remote: ProviderCatalog): ProviderCatalog {
  // 旧网站目录仍可更新推广信息，不能把新版客户端的内置型号换回旧清单。
  const datedVersion = /^\d{4}\.\d{2}\.\d{2}\.\d+$/;
  const olderModels = datedVersion.test(base.version) && datedVersion.test(remote.version)
    && remote.version.localeCompare(base.version, "en", { numeric: true }) < 0;
  const byId = new Map(base.providers.map((provider) => [provider.id, provider]));
  for (const provider of normalizeProviders(remote.providers, base)) {
    const builtin = byId.get(provider.id);
    byId.set(provider.id, builtin && olderModels
      ? { ...provider, models: builtin.models, defaultModel: builtin.defaultModel }
      : provider);
  }
  return {
    version: olderModels ? base.version : (remote.version || base.version),
    providers: Array.from(byId.values()),
  };
}

const PROMOTION_BADGES = new Set(["partner", "prime"]);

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
function normalizeProviders(entries: Partial<ProviderPreset>[], base: ProviderCatalog): ProviderPreset[] {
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
    const key = entry.apiKeyLabel;
    if (!builtin && (!isPublicEndpoint(entry.baseUrl) || typeof key !== "string"
      || !REMOTE_ENV_KEY.test(key) || reserved.has(key) || RESERVED_ENV_PREFIX.test(key))) continue;
    const provider = normalizeRemoteProvider(entry);
    if (!provider) continue;
    if (!builtin) reserved.add(provider.apiKeyLabel);
    providers.set(provider.id, builtin ? {
      ...provider,
      baseUrl: builtin.baseUrl,
      apiMode: builtin.apiMode,
      transport: builtin.transport,
      apiKeyLabel: builtin.apiKeyLabel,
      apiKeyAliases: builtin.apiKeyAliases,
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
  return {
    url: record.url,
    ...(badge ? { badge } : {}),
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
  const models = Array.isArray(provider.models) && provider.models.length > 0
    ? provider.models.filter((model): model is ProviderCatalogModel => typeof model?.id === "string" && !!model.id.trim())
    : [{ id: provider.defaultModel }];
  const promotion = normalizeRemotePromotion(provider.promotion);

  return {
    id: provider.id,
    name: provider.name,
    vendor: typeof provider.vendor === "string" && provider.vendor ? provider.vendor : provider.name,
    region: provider.region === "global" ? "global" : "cn",
    baseUrl: provider.baseUrl,
    apiMode,
    transport,
    apiKeyLabel: provider.apiKeyLabel || "API Key",
    ...(isHttpsUrl(provider.docsUrl) ? { docsUrl: provider.docsUrl } : {}),
    ...(isHttpsUrl(provider.websiteUrl) ? { websiteUrl: provider.websiteUrl } : {}),
    ...(typeof provider.icon === "string" && provider.icon.trim() ? { icon: provider.icon.trim() } : {}),
    ...(promotion ? { promotion } : {}),
    defaultModel: provider.defaultModel,
    models,
    supportsModelListing: typeof provider.supportsModelListing === "boolean" ? provider.supportsModelListing : undefined,
  };
}

export async function fetchRemoteProviderCatalog(url: string): Promise<ProviderCatalog> {
  const data = await fetchExternalJSON<Partial<ProviderCatalog>>(url, {
    headers: { Accept: "application/json" },
  });
  if (!data || !Array.isArray(data.providers)) {
    throw new Error("服务商目录响应格式无效。");
  }
  return {
    version: typeof data.version === "string" ? data.version : "remote",
    providers: normalizeProviders(data.providers, BUILTIN_PROVIDER_CATALOG),
  };
}
