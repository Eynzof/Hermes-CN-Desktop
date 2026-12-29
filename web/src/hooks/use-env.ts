import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { fetchJSON, putJSON, deleteJSON, postJSON } from "@/lib/transport";
import { clearProviderListings } from "@/lib/provider-listings";
import { CONFIG_GC_TIME_MS } from "@/lib/query-client";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { withProfileQuery } from "@/lib/session-profile";
import {
  EnvVarsResponse,
  MutationOkResponse,
  RevealEnvResponse,
  type EnvVarInfo,
} from "@hermes/protocol";

export function useEnvVars(profileOverride?: string | null) {
  const active = useActiveProfileName();
  const profile = profileOverride?.trim() || active;
  return useQuery<Record<string, EnvVarInfo>>({
    queryKey: ["env", profile],
    queryFn: ({ signal }) => fetchJSON(withProfileQuery("/api/env", profile), { signal }, EnvVarsResponse),
    gcTime: CONFIG_GC_TIME_MS,
  });
}

export function useSetEnv(profileOverride?: string | null) {
  const qc = useQueryClient();
  const active = useActiveProfileName();
  const profile = profileOverride?.trim() || active;
  return useMutation({
    mutationFn: (vars: { key: string; value: string }) =>
      putJSON(withProfileQuery("/api/env", profile), vars, MutationOkResponse),
    onSuccess: () => {
      clearProviderListings(qc);
      void qc.invalidateQueries({ queryKey: ["toolsets"] });
      return qc.invalidateQueries({ queryKey: ["env"] });
    },
  });
}

export function useDeleteEnv(profileOverride?: string | null) {
  const qc = useQueryClient();
  const active = useActiveProfileName();
  const profile = profileOverride?.trim() || active;
  return useMutation({
    mutationFn: (key: string) =>
      deleteJSON(withProfileQuery("/api/env", profile), { key }, MutationOkResponse),
    onSuccess: () => {
      clearProviderListings(qc);
      void qc.invalidateQueries({ queryKey: ["toolsets"] });
      return qc.invalidateQueries({ queryKey: ["env"] });
    },
  });
}

export function useRevealEnv(profileOverride?: string | null) {
  const active = useActiveProfileName();
  const profile = profileOverride?.trim() || active;
  return useMutation<{ value: string }, Error, string>({
    mutationFn: (key: string) =>
      postJSON(withProfileQuery("/api/env/reveal", profile), { key }, RevealEnvResponse),
  });
}
