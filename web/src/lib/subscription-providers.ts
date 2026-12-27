import type {
  DiscoveredLocalSubscriptionTool,
  OAuthProvider,
} from "@hermes/protocol";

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
