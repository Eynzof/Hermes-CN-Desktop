import { useQuery } from "@tanstack/react-query";
import type { ModelOptionsResult } from "@hermes/protocol";
import { useGateway } from "@/hooks/use-gateway";
import { useActiveProfileName } from "@/hooks/use-profiles";
import {
  backendScopeKey,
  fallbackWarningSignature,
  MODEL_OPTIONS_CACHE_TTL_MS,
  MODEL_OPTIONS_FALLBACK_TTL_MS,
  subscribeModelOptionsInvalidation,
} from "@/lib/model-options-cache";
import { CONFIG_GC_TIME_MS } from "@/lib/query-client";

export function modelOptionsQueryKey(profile: string, scope = backendScopeKey()) {
  return ["model-options", scope, profile] as const;
}

const fallbackStabilityByScope = new Map<string, { signature: string; count: number }>();
let invalidationSubscribed = false;

function ensureInvalidationSubscription(): void {
  if (invalidationSubscribed) return;
  invalidationSubscribed = true;
  if (typeof subscribeModelOptionsInvalidation === "function") {
    subscribeModelOptionsInvalidation((sessionId) => {
      if (sessionId === undefined) {
        fallbackStabilityByScope.clear();
      }
    });
  }
}

function recordFallbackStability(trackerKey: string, result: ModelOptionsResult): void {
  ensureInvalidationSubscription();
  const signature = fallbackWarningSignature(result);
  if (!signature) {
    fallbackStabilityByScope.delete(trackerKey);
    return;
  }
  const previous = fallbackStabilityByScope.get(trackerKey);
  fallbackStabilityByScope.set(trackerKey, {
    signature,
    count: previous && previous.signature === signature ? previous.count + 1 : 1,
  });
}

export function resolveModelOptionsStaleTime(
  trackerKey: string,
  data: ModelOptionsResult | null | undefined,
): number {
  const signature = fallbackWarningSignature(data);
  if (!signature) return MODEL_OPTIONS_CACHE_TTL_MS;
  const stability = fallbackStabilityByScope.get(trackerKey);
  if (stability && stability.signature === signature && stability.count >= 2) {
    // Same fallback warning persisted across consecutive fetches (e.g. a provider
    // whose live model listing is permanently unavailable). Settle to the normal
    // 5-minute TTL so window focus / route switches do not flood Core's WS queue.
    return MODEL_OPTIONS_CACHE_TTL_MS;
  }
  return MODEL_OPTIONS_FALLBACK_TTL_MS;
}

// React Query handle for profile- and backend-scoped model.options. Shared cache means
// composer instances on /, /tasks/*, and compatible /new redirects don't each pay for their own
// initial fetch + spinner; once the first instance warms it, every other
// mount renders the picker fully populated.
//
// Transient cold-start fallbacks expire once after 2.5s so live discovery can
// catch up, while persistent configuration-level or steady-state fallback
// warnings settle to the 5-minute TTL until invalidated by a config/account
// change or explicit refresh.
export function useModelOptions() {
  const { getModelOptions } = useGateway();
  const profile = useActiveProfileName();
  const scope = backendScopeKey();
  const trackerKey = `${scope}:${profile}`;
  return useQuery<ModelOptionsResult>({
    queryKey: modelOptionsQueryKey(profile, scope),
    queryFn: async () => {
      const result = await getModelOptions();
      recordFallbackStability(trackerKey, result);
      return result;
    },
    staleTime: (query) => resolveModelOptionsStaleTime(trackerKey, query.state.data),
    gcTime: CONFIG_GC_TIME_MS,
  });
}
