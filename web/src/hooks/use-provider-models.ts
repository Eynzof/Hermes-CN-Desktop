import { useQuery, useQueryClient } from "@tanstack/react-query";
import { backendScopeKey } from "@/lib/model-options-cache";
import { PROVIDER_LIST_TTL_MS } from "@/lib/provider-listings";
import { withLocalNetworkHint } from "@/lib/local-network-hint";
import { ProviderModelsListResult } from "@hermes/protocol";

export interface UseProviderModelsResult {
  models: string[];
  fetchedAt: number;
}

export type ListProviderModelsFn = (params: {
  provider: string;
  base_url?: string;
  api_key?: string;
  /** "anthropic_messages" 让后端用 Anthropic 协议（x-api-key）列模型。 */
  api_mode?: string;
}) => Promise<ProviderModelsListResult>;

/**
 * Normalize a `provider.models` RPC result into a sorted, de-duped id list,
 * throwing the backend's error so TanStack Query surfaces it as a failure.
 * Pure (no React) so it stays unit-testable without rendering the hook.
 */
export function selectProviderModelIds(result: ProviderModelsListResult): string[] {
  if (!result.ok) {
    throw new Error(result.error ?? "获取模型列表失败");
  }
  const ids = result.models.filter((id) => id.length > 0);
  return Array.from(new Set(ids)).sort();
}

/**
 * A successful discovery, including an empty list, describes this account.
 * `includedIds` are documented as part of every plan, so they stay listed even
 * when the vendor's /models lags behind a new release (GLM-5.4, 2026-11).
 */
export function codingPlanModelOptions(
  presetIds: string[], liveIds: string[] | undefined, savedId: string, editedId: string,
  includedIds: readonly string[] = [],
): string[] {
  const listed = liveIds ? [...includedIds, ...liveIds] : presetIds;
  return Array.from(new Set([...listed, savedId, editedId].filter(Boolean)));
}

export function providerModelsErrorText(error: unknown, baseUrl?: string | null): string {
  const message = error instanceof Error ? error.message : String(error);
  const lanHint = withLocalNetworkHint("无法连接局域网服务", message, baseUrl);
  if (lanHint !== "无法连接局域网服务") return lanHint;
  if (/\b404\b|not found/i.test(message)) return "此服务商未提供 /models 端点";
  if (/\b401\b|\b403\b|unauthor/i.test(message)) return "API Key 无效或未保存";
  if (/Failed to fetch|NetworkError|TypeError|cors/i.test(message)) {
    return "无法连接，可能被浏览器跨域策略拦截。在桌面端中可以正常使用";
  }
  return message;
}

/**
 * Fetch a provider's model list through the gateway `provider.models` RPC
 * rather than the desktop `external_request` proxy. The backend has no
 * external-request SSRF guard, so a self-hosted provider on a LAN IP (e.g.
 * http://192.168.x.x:11434/v1) is reachable, and the web shell sidesteps the
 * browser CORS that blocked a direct fetch.
 */
export function useProviderModels(
  provider: string,
  baseUrl: string,
  apiKey: string | undefined,
  listModels: ListProviderModelsFn,
  apiMode?: string,
  credentialRevision?: string,
) {
  const client = useQueryClient();
  const queryKey = ["provider-models", backendScopeKey(), provider, baseUrl, apiMode ?? "", credentialRevision];
  const queryFn = async (): Promise<UseProviderModelsResult> => {
    const result = await listModels({ provider, base_url: baseUrl, api_key: apiKey, api_mode: apiMode });
    return { models: selectProviderModelIds(result), fetchedAt: Date.now() };
  };
  const query = useQuery({ queryKey, queryFn, enabled: false, staleTime: PROVIDER_LIST_TTL_MS, retry: false });
  async function fetchFreshIds() {
    // Even an in-flight automatic discovery must not stand in for this explicit request.
    await client.cancelQueries({ queryKey, exact: true });
    const result = await client.fetchQuery({ queryKey, queryFn, staleTime: 0, retry: false });
    return result.models;
  }
  return { ...query, fetchFreshIds };
}
