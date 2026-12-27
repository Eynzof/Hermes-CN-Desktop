import { useQuery } from "@tanstack/react-query";
import type { ModelOptionsResult } from "@hermes/protocol";
import { useGateway } from "@/hooks/use-gateway";
import {
  hasModelOptionsFallbackWarning,
  MODEL_OPTIONS_CACHE_TTL_MS,
  MODEL_OPTIONS_FALLBACK_TTL_MS,
} from "@/lib/model-options-cache";

// React Query handle for the server-global model.options. Shared cache means
// composer instances on /, /tasks/*, and compatible /new redirects don't each pay for their own
// initial fetch + spinner; once the first instance warms it, every other
// mount renders the picker fully populated.
//
// The underlying RPC also has a module cache (5 min normal, 2.5 s fallback;
// see getCachedModelOptions), so degraded fallback snapshots expire quickly
// while normal catalogs stay cached.
export function useModelOptions() {
  const { getModelOptions } = useGateway();
  return useQuery<ModelOptionsResult>({
    queryKey: ["model-options"],
    queryFn: () => getModelOptions(),
    staleTime: (query) =>
      hasModelOptionsFallbackWarning(query.state.data)
        ? MODEL_OPTIONS_FALLBACK_TTL_MS
        : MODEL_OPTIONS_CACHE_TTL_MS,
  });
}
