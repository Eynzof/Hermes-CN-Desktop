import { fetchExternalJSON } from "../transport";
import {
  isCodingPlanProvider,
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
  for (const provider of remote.providers) {
    const builtin = byId.get(provider.id);
    // Security guard: a compromised/hijacked catalog response must not be able
    // to redirect an already-configured provider's traffic (and its API key)
    // to a different endpoint. Remote entries may update copy, promotion,
    // models and links for built-in providers, but never their wire settings.
    // Brand-new providers keep their own settings — the user still has to
    // opt in by configuring a key for them.
    byId.set(provider.id, builtin
      ? {
        ...provider,
        ...(olderModels ? { models: builtin.models, defaultModel: builtin.defaultModel } : {}),
        baseUrl: builtin.baseUrl,
        ...(isCodingPlanProvider(builtin.id) ? { supportsModelListing: builtin.supportsModelListing } : {}),
        apiMode: builtin.apiMode,
        transport: builtin.transport,
        apiKeyLabel: builtin.apiKeyLabel,
      }
      : provider);
  }
  return {
    version: olderModels ? base.version : (remote.version || base.version),
    providers: Array.from(byId.values()),
  };
}

const PROMOTION_BADGES = new Set(["partner", "prime"]);

function isHttpsUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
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
  if (!provider?.id || !provider.name || !provider.baseUrl || !provider.defaultModel) {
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
    ? provider.models.filter((model): model is ProviderCatalogModel => Boolean(model?.id))
    : [{ id: provider.defaultModel }];
  const apiKeyAliases = Array.isArray(provider.apiKeyAliases)
    ? Array.from(new Set(
      provider.apiKeyAliases
        .filter((key): key is string => typeof key === "string")
        .map((key) => key.trim())
        .filter(Boolean),
    ))
    : [];

  const promotion = normalizeRemotePromotion(provider.promotion);

  return {
    id: provider.id,
    name: provider.name,
    vendor: provider.vendor || provider.name,
    region: provider.region === "global" ? "global" : "cn",
    baseUrl: provider.baseUrl,
    apiMode,
    transport,
    apiKeyLabel: provider.apiKeyLabel || "API Key",
    ...(apiKeyAliases.length > 0 ? { apiKeyAliases } : {}),
    docsUrl: provider.docsUrl,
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
    throw new Error("Provider catalog response is invalid.");
  }
  return {
    version: typeof data.version === "string" ? data.version : "remote",
    providers: data.providers
      .map((provider) => normalizeRemoteProvider(provider as Partial<ProviderPreset>))
      .filter((provider): provider is ProviderPreset => Boolean(provider)),
  };
}
