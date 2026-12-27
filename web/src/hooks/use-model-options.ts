import { useQuery } from "@tanstack/react-query";
import type { ModelOptionsResult } from "@hermes/protocol";
import { useGateway } from "@/hooks/use-gateway";
import { useActiveProfileName } from "@/hooks/use-profiles";
import {
  backendScopeKey,
  hasModelOptionsFallbackWarning,
  MODEL_OPTIONS_CACHE_TTL_MS,
  MODEL_OPTIONS_FALLBACK_TTL_MS,
} from "@/lib/model-options-cache";
import { CONFIG_GC_TIME_MS } from "@/lib/query-client";

export function modelOptionsQueryKey(profile: string, scope = backendScopeKey()) {
  return ["model-options", scope, profile] as const;
}

// React Query handle for profile- and backend-scoped model.options. Shared cache means
// composer instances on /, /tasks/*, and compatible /new redirects don't each pay for their own
// initial fetch + spinner; once the first instance warms it, every other
// mount renders the picker fully populated.
//
// The underlying RPC also has a module cache (5 min normal, 2.5 s fallback;
// see getCachedModelOptions), so degraded fallback snapshots expire quickly
// while normal catalogs stay cached.
export function useModelOptions() {
  const { getModelOptions } = useGateway();
  const profile = useActiveProfileName();
  const scope = backendScopeKey();
  return useQuery<ModelOptionsResult>({
    queryKey: modelOptionsQueryKey(profile, scope),
    queryFn: () => getModelOptions(),
    staleTime: (query) =>
      hasModelOptionsFallbackWarning(query.state.data)
        ? MODEL_OPTIONS_FALLBACK_TTL_MS
        : MODEL_OPTIONS_CACHE_TTL_MS,
    gcTime: CONFIG_GC_TIME_MS,
  });
}
