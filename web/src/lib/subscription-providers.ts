import type {
  DiscoveredLocalSubscriptionTool,
  GatewayModelProvider,
  ModelInfo,
  ModelOptionsResult,
  OAuthProvider,
} from "@hermes/protocol";
import type { ProviderPreset } from "./provider-catalog";

export const KNOWN_SUBSCRIPTION_PROVIDER_SLUGS = new Set<string>([
  "openai-codex",
  "google-ai-ultra",
  "xai-oauth",
  "nous",
  "minimax-oauth",
  "qwen-oauth",
]);

export interface SubscriptionDisplayMeta {
  title: string;
  subtitle: string;
  brandModel?: string;
}

const SUBSCRIPTION_DISPLAY_OVERRIDES: Record<string, SubscriptionDisplayMeta> = {
  "openai-codex": {
    title: "ChatGPT / Codex 订阅",
    subtitle: "使用 Plus / Pro / Team 账号接入 GPT-6 / Astra / Codex 系列模型",
    brandModel: "gpt-6.3-astra",
  },
  "google-ai-ultra": {
    title: "Google AI Ultra",
    subtitle: "使用 Google 账号授权接入 Gemini 4 / 3.5 系列模型",
    brandModel: "gemini-4-neon",
  },
  "xai-oauth": {
    title: "xAI Grok（SuperGrok）",
    subtitle: "使用 SuperGrok / Premium+ 账号授权接入 Grok 模型",
    brandModel: "grok-4",
  },
  nous: {
    title: "Nous Portal",
    subtitle: "使用 Nous 账号额度或免费层，含在线账号模型管理",
    brandModel: "hermes-4",
  },
  "minimax-oauth": {
    title: "MiniMax OAuth",
    subtitle: "使用 MiniMax 国际版账号授权接入",
    brandModel: "MiniMax-M3",
  },
};

export function getSubscriptionDisplayMeta(provider: OAuthProvider): SubscriptionDisplayMeta {
  const override = SUBSCRIPTION_DISPLAY_OVERRIDES[provider.id];
  if (override) {
    return {
      ...override,
      subtitle: provider.subtitle?.trim() || override.subtitle,
    };
  }
  return {
    title: provider.name,
    subtitle: provider.subtitle?.trim() || "通过账号授权登录接入模型",
  };
}

export function isSubscriptionProviderSlug(
  slug: string | null | undefined,
  oauthProviders?: readonly OAuthProvider[],
): boolean {
  const normalized = (slug ?? "").trim().toLowerCase();
  if (!normalized) return false;
  if (KNOWN_SUBSCRIPTION_PROVIDER_SLUGS.has(normalized)) return true;
  if (!oauthProviders?.length) return false;
  const match = oauthProviders.find((p) => p.id.toLowerCase() === normalized);
  if (!match) return false;
  if (normalized === "anthropic") {
    return match.status.logged_in && (
      match.status.source === "hermes_pkce" || match.status.source === "credential_pool"
    );
  }
  return match.flow !== "external";
}

export function isInheritedOAuth(provider: OAuthProvider): boolean {
  return provider.status.inherited === true || provider.status.inherited_from_default === true;
}

export function isAnthropicEnvOnly(provider: OAuthProvider): boolean {
  return provider.id === "anthropic" && provider.status.source === "env_var";
}

export function canDisconnectOAuthProvider(provider: OAuthProvider): boolean {
  if (!provider.status.logged_in) return false;
  if (provider.flow === "external") return false;
  if (provider.disconnectable === false) return false;
  if (isInheritedOAuth(provider)) return false;
  return true;
}

export function canStartInAppOAuth(provider: OAuthProvider): boolean {
  return (
    provider.flow === "pkce" ||
    provider.flow === "device_code" ||
    provider.flow === "loopback"
  );
}

export interface PartitionedSubscriptions {
  connected: OAuthProvider[];
  available: OAuthProvider[];
  retiredQwen: OAuthProvider | null;
  externalRestricted: OAuthProvider[];
}

export function partitionOAuthProviders(
  providers: readonly OAuthProvider[] | undefined,
): PartitionedSubscriptions {
  const connected: OAuthProvider[] = [];
  const available: OAuthProvider[] = [];
  let retiredQwen: OAuthProvider | null = null;
  const externalRestricted: OAuthProvider[] = [];

  for (const provider of providers ?? []) {
    if (provider.id === "qwen-oauth") {
      if (provider.status.logged_in) retiredQwen = provider;
      continue;
    }

    if (provider.id === "claude-code") {
      externalRestricted.push(provider);
      continue;
    }

    if (provider.id === "anthropic") {
      const isTrueOAuth =
        provider.status.logged_in &&
        (provider.status.source === "hermes_pkce" ||
          provider.status.source === "credential_pool");
      if (isTrueOAuth) {
        connected.push(provider);
      } else {
        externalRestricted.push(provider);
      }
      continue;
    }

    if (provider.flow === "external") {
      externalRestricted.push(provider);
      continue;
    }

    if (provider.status.logged_in) {
      connected.push(provider);
    } else {
      available.push(provider);
    }
  }

  return { connected, available, retiredQwen, externalRestricted };
}

export function filterActionableLocalTools(
  tools: readonly DiscoveredLocalSubscriptionTool[] | undefined,
  providers: readonly OAuthProvider[] | undefined,
  dismissedIds: ReadonlySet<string>,
): DiscoveredLocalSubscriptionTool[] {
  if (!tools?.length) return [];
  const loggedInIds = new Set(
    (providers ?? [])
      .filter((p) => p.status.logged_in && !isAnthropicEnvOnly(p))
      .map((p) => p.id),
  );
  const availableProviderIds = new Set((providers ?? []).map((p) => p.id));

  const seenMappedProviders = new Set<string>();
  const result: DiscoveredLocalSubscriptionTool[] = [];

  for (const tool of tools) {
    if (dismissedIds.has(tool.id)) continue;
    if (tool.mappedOauthProviderId) {
      if (loggedInIds.has(tool.mappedOauthProviderId)) continue;
      // 如果 Core 已返回 OAuth 列表但未注册对应插件（如旧内核缺少某插件），仍避免误导；
      // 若 Core 列表尚未加载完毕，则暂保留展示。
      if (providers && providers.length > 0 && !availableProviderIds.has(tool.mappedOauthProviderId)) {
        continue;
      }
      // Antigravity 与 Gemini CLI 同映射到 google-ai-ultra 时只展示优先项，避免重复卡片。
      if (seenMappedProviders.has(tool.mappedOauthProviderId)) continue;
      seenMappedProviders.add(tool.mappedOauthProviderId);
    }
    result.push(tool);
  }
  return result;
}

export function matchesSubscriptionProviderId(
  provider: Pick<OAuthProvider, "id" | "route_slugs">,
  candidateId: string | null | undefined,
): boolean {
  const normalized = (candidateId ?? "").trim().toLowerCase();
  if (!normalized) return false;
  if (provider.id.trim().toLowerCase() === normalized) return true;
  if (!Array.isArray(provider.route_slugs)) return false;
  return provider.route_slugs.some(
    (slug) => typeof slug === "string" && slug.trim().toLowerCase() === normalized,
  );
}

/**
 * Returns the OAuth subscription providers that should surface on `/models`
 * under the 「账号订阅」 group: connected first (with the current default
 * provider pinned to the front), followed by available (not yet logged in).
 * Excludes retired `qwen-oauth`, `anthropic` env_var, and `external` entries.
 */
export function getLinkableSubscriptionProviders(
  oauthProviders: readonly OAuthProvider[] | undefined,
  currentProviderId?: string | null,
): OAuthProvider[] {
  const partitioned = partitionOAuthProviders(oauthProviders);
  const connected = [...partitioned.connected].sort((a, b) => {
    const aCurrent = matchesSubscriptionProviderId(a, currentProviderId) ? 1 : 0;
    const bCurrent = matchesSubscriptionProviderId(b, currentProviderId) ? 1 : 0;
    return bCurrent - aCurrent;
  });
  return [...connected, ...partitioned.available];
}

/**
 * Removes non-custom catalog entries whose IDs overlap with linkable OAuth
 * subscription providers so `/models` never renders duplicate cards for the
 * same provider ID.
 */
export function deduplicateCatalogAgainstSubscriptions(
  catalogProviders: readonly ProviderPreset[],
  subscriptionProviders: readonly OAuthProvider[],
): ProviderPreset[] {
  if (!subscriptionProviders.length) return [...catalogProviders];
  return catalogProviders.filter((provider) => {
    if (provider.isCustom) return true;
    return !subscriptionProviders.some((sub) =>
      matchesSubscriptionProviderId(sub, provider.id),
    );
  });
}

export function findSubscriptionModelProviderRow(
  modelOptions: ModelOptionsResult | null | undefined,
  oauthProvider: Pick<OAuthProvider, "id" | "route_slugs">,
): GatewayModelProvider | undefined {
  const rows = modelOptions?.providers;
  if (!Array.isArray(rows) || rows.length === 0) return undefined;
  return rows.find((row) => matchesSubscriptionProviderId(oauthProvider, row.slug));
}

export interface SubscriptionModelState {
  providerSlug: string;
  models: string[];
  unavailableModels: ReadonlySet<string>;
  catalogState?: string | null;
  warning?: string;
  isCurrentProvider: boolean;
  currentModel: string;
  defaultModel: string;
}

export function extractSubscriptionModelState(
  oauthProvider: OAuthProvider,
  modelOptions: ModelOptionsResult | null | undefined,
  currentModelInfo?: Pick<ModelInfo, "provider" | "model"> | null,
): SubscriptionModelState {
  const row = findSubscriptionModelProviderRow(modelOptions, oauthProvider);
  const providerSlug = row?.slug?.trim() || oauthProvider.route_slugs?.[0]?.trim() || oauthProvider.id;
  const isCurrentProvider = Boolean(
    currentModelInfo?.provider &&
      (matchesSubscriptionProviderId(oauthProvider, currentModelInfo.provider) ||
        currentModelInfo.provider.trim().toLowerCase() === providerSlug.toLowerCase()),
  );
  const currentModel = isCurrentProvider ? (currentModelInfo?.model ?? "").trim() : "";

  const seen = new Set<string>();
  const models: string[] = [];
  const pushModel = (id: string | undefined) => {
    const trimmed = (id ?? "").trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    models.push(trimmed);
  };

  for (const id of row?.models ?? []) {
    pushModel(id);
  }
  if (currentModel && !seen.has(currentModel)) {
    models.unshift(currentModel);
    seen.add(currentModel);
  }

  const unavailableModels = new Set<string>(
    Array.isArray(row?.unavailable_models) ? row.unavailable_models : [],
  );

  const firstAvailable = models.find((id) => !unavailableModels.has(id)) ?? models[0] ?? "";
  const defaultModel = currentModel || firstAvailable;

  return {
    providerSlug,
    models,
    unavailableModels,
    catalogState: row?.catalog_state ?? null,
    warning: row?.warning,
    isCurrentProvider,
    currentModel,
    defaultModel,
  };
}

export function buildSubscriptionDefaultModelPatch(
  config: Record<string, any> | undefined,
  selection: { providerId: string; model: string },
): Record<string, any> {
  const existingModel =
    config?.model && typeof config.model === "object" && !Array.isArray(config.model)
      ? (config.model as Record<string, unknown>)
      : {};
  return {
    model: {
      ...existingModel,
      provider: selection.providerId.trim(),
      default: selection.model.trim(),
      base_url: null,
      api_mode: null,
      api: null,
      api_key: null,
      apiKey: null,
      api_key_env: null,
      key_env: null,
      context_length: null,
    },
  };
}

function formatExpiryTimestamp(raw: string | number | null | undefined): string | null {
  if (raw == null) return null;
  const ms = typeof raw === "number"
    ? (raw > 1e12 ? raw : raw * 1000)
    : Date.parse(raw);
  if (Number.isNaN(ms)) return null;
  const diff = ms - Date.now();
  if (diff <= 0) return "已过期";
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return `${mins} 分钟后过期`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} 小时后过期`;
  return `${Math.floor(hours / 24)} 天后过期`;
}

function isTimestampExpired(raw: string | number | null | undefined): boolean {
  if (raw == null) return false;
  const ms = typeof raw === "number"
    ? (raw > 1e12 ? raw : raw * 1000)
    : Date.parse(raw);
  return !Number.isNaN(ms) && ms < Date.now();
}

function supportsAutoRefresh(provider: OAuthProvider): boolean {
  return (
    provider.id === "google-ai-ultra" ||
    provider.status.refresh_token_expires_at != null ||
    Boolean(provider.status.has_refresh_token && provider.flow === "pkce")
  );
}

export function isSubscriptionProviderExpired(provider: OAuthProvider): boolean {
  if (!provider.status.logged_in) return false;
  if (provider.status.expired === true) return true;
  if (supportsAutoRefresh(provider)) {
    return isTimestampExpired(provider.status.refresh_token_expires_at);
  }
  return isTimestampExpired(provider.status.expires_at);
}

export function formatSubscriptionExpiry(provider: OAuthProvider): string | null {
  if (!provider.status.logged_in) return null;
  if (supportsAutoRefresh(provider)) {
    if (provider.status.expired === true || isTimestampExpired(provider.status.refresh_token_expires_at)) {
      return "已过期";
    }
    const refreshExpiry = formatExpiryTimestamp(provider.status.refresh_token_expires_at);
    return refreshExpiry ? `自动续期 · ${refreshExpiry}` : "自动续期";
  }
  return formatExpiryTimestamp(provider.status.expires_at);
}

export type SubscriptionBadgeStatus = "connected" | "expired" | "disconnected" | "error";

export function subscriptionBadgeStatus(provider: OAuthProvider): SubscriptionBadgeStatus {
  if (provider.status.error) return "error";
  if (isSubscriptionProviderExpired(provider)) return "expired";
  if (provider.status.logged_in) return "connected";
  return "disconnected";
}

export function subscriptionBadgeLabel(status: SubscriptionBadgeStatus): string {
  switch (status) {
    case "connected": return "已连接";
    case "expired": return "已过期";
    case "error": return "出错";
    default: return "未登录";
  }
}

export function subscriptionBadgeTone(
  status: SubscriptionBadgeStatus,
): "success" | "warning" | "danger" | "neutral" {
  switch (status) {
    case "connected": return "success";
    case "expired": return "warning";
    case "error": return "danger";
    default: return "neutral";
  }
}

export function subscriptionFlowLabel(flow: string | undefined): string {
  switch (flow) {
    case "pkce": return "浏览器授权";
    case "device_code": return "设备码登录";
    case "loopback": return "浏览器回调";
    case "external": return "由外部管理";
    default: return "";
  }
}
