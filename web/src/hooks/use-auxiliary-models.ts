import { useContext } from "react";
import { QueryClientContext, useQuery } from "@tanstack/react-query";
import { AuxiliaryModelsResponse } from "@hermes/protocol";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { runtime } from "@/lib/runtime";
import { withProfileQuery } from "@/lib/session-profile";
import { fetchJSON } from "@/lib/transport";

const NO_QUERY_CLIENT_FALLBACK = {
  data: undefined,
  isLoading: false,
  isFetching: false,
  isError: false,
  error: null,
} as const;

function useAuxiliaryModelsInner(enabled: boolean, profileOverride?: string | null) {
  const active = useActiveProfileName();
  const profile = profileOverride?.trim() || active;
  return useQuery<AuxiliaryModelsResponse>({
    queryKey: ["auxiliary-models", profile],
    queryFn: ({ signal }) =>
      fetchJSON(
        withProfileQuery("/api/model/auxiliary", profile),
        { signal },
        AuxiliaryModelsResponse,
      ),
    enabled: enabled && runtime.isBackendReady(),
    staleTime: 30_000,
    retry: false,
  });
}

/**
 * Safe outside `QueryClientProvider` so unit tests that mount `ModelsAuxiliaryRoute`
 * without TanStack Query degrade cleanly to built-in slots.
 */
export function useAuxiliaryModels(enabled = true, profileOverride?: string | null) {
  const queryClient = useContext(QueryClientContext);
  if (!queryClient) return NO_QUERY_CLIENT_FALLBACK;
  // eslint-disable-next-line react-hooks/rules-of-hooks
  return useAuxiliaryModelsInner(enabled, profileOverride);
}
