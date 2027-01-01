import type { GatewayModelProvider, OAuthProvider } from "@hermes/protocol";
import type { ModelUsageEntry } from "@/lib/model-usage-log";
import { isSubscriptionProviderSlug } from "@/lib/subscription-providers";
import { canParseUrl } from "@/lib/url-utils";

export const LIVE_DISCOVERY_FALLBACK_WARNING =
  "Live model discovery is unavailable; showing bundled fallback models.";

export const MODEL_PICKER_MAX_AUTO_REFRESH = 2;

const NORMALIZED_FALLBACK_WARNING = LIVE_DISCOVERY_FALLBACK_WARNING.toLowerCase();

export function isLiveDiscoveryFallbackWarning(warning: string): boolean {
  return warning.trim().toLowerCase() === NORMALIZED_FALLBACK_WARNING;
}

export function localizeModelPickerWarning(
  warning: string,
  options?: { autoRefreshExhausted?: boolean },
): string {
  const trimmed = warning.trim();
  if (!trimmed) return "";
  if (trimmed.toLowerCase() === NORMALIZED_FALLBACK_WARNING) {
    return options?.autoRefreshExhausted
      ? "在线模型列表暂未同步，当前展示内置列表，可点击刷新重试"
      : "正在同步在线模型列表，当前暂展示内置列表（部分账号专属模型将在同步完成后显示）";
  }
  return trimmed;
}

export type PickerSourceKind = "subscription" | "api_local" | "moa";

const LOCAL_PROVIDER_SLUGS = new Set(["ollama", "lmstudio", "vllm", "llamacpp"]);

export function isLocalEndpointProvider(provider: GatewayModelProvider): boolean {
  if (provider.source === "local-runtime" || provider.auth_kind === "local") return true;
  const slug = provider.slug.trim().toLowerCase();
  const bare = slug.startsWith("custom:") ? slug.slice("custom:".length) : slug;
  if (LOCAL_PROVIDER_SLUGS.has(bare)) return true;
  const url = typeof provider.api_url === "string" ? provider.api_url : "";
  if (url && canParseUrl(url)) {
    const host = new URL(url).hostname.toLowerCase();
    if (host === "127.0.0.1" || host === "localhost" || host === "::1") return true;
  }
  return false;
}

export function classifyPickerSourceKind(
  provider: GatewayModelProvider,
  oauthProviders?: readonly OAuthProvider[],
): PickerSourceKind {
  const slug = provider.slug.trim().toLowerCase();
  if (slug === "moa") return "moa";
  if (provider.auth_kind === "subscription") return "subscription";
  if (provider.auth_kind === "api_key" || provider.auth_kind === "local") return "api_local";
  if (provider.auth_type === "oauth" && slug !== "anthropic") return "subscription";
  if (isSubscriptionProviderSlug(slug, oauthProviders)) return "subscription";
  return "api_local";
}

export interface ProviderFilterOption {
  slug: string;
  label: string;
  count: number;
  isCurrent: boolean;
}

export function buildProviderFilterOptions(
  candidates: readonly { providerSlug: string; providerName: string }[],
  currentProvider?: string | null,
): ProviderFilterOption[] {
  const bySlug = new Map<string, ProviderFilterOption>();
  for (const candidate of candidates) {
    const slug = candidate.providerSlug;
    if (!slug) continue;
    const existing = bySlug.get(slug);
    if (existing) {
      existing.count += 1;
      continue;
    }
    bySlug.set(slug, {
      slug,
      label: candidate.providerName || slug,
      count: 1,
      isCurrent: Boolean(currentProvider && slug === currentProvider),
    });
  }
  return Array.from(bySlug.values()).sort((a, b) => {
    if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
    return a.label.localeCompare(b.label, "zh-Hans-CN");
  });
}

export function candidateMatchesProvider(
  candidate: { providerSlug: string },
  activeProvider: string | null,
): boolean {
  if (!activeProvider) return true;
  return candidate.providerSlug === activeProvider;
}

export function formatUsageMeta(entry: ModelUsageEntry | undefined, now = Date.now()): string {
  if (!entry) return "";
  const ageMs = Math.max(0, now - entry.lastUsedAt);
  const minutes = Math.floor(ageMs / 60_000);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  let when: string;
  if (minutes < 1) when = "刚刚用过";
  else if (minutes < 60) when = `${minutes} 分钟前用过`;
  else if (hours < 24) when = `${hours} 小时前用过`;
  else if (days < 7) when = `${days} 天前用过`;
  else when = "7 天前用过";
  return entry.count > 1 ? `${when} · 累计 ${entry.count} 次` : when;
}
