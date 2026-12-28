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

export function useEnvVars() {
  const profile = useActiveProfileName();
  return useQuery<Record<string, EnvVarInfo>>({
    queryKey: ["env", profile],
    queryFn: ({ signal }) => fetchJSON(withProfileQuery("/api/env", profile), { signal }, EnvVarsResponse),
    gcTime: CONFIG_GC_TIME_MS,
  });
}

export function useSetEnv() {
  const qc = useQueryClient();
  const profile = useActiveProfileName();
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

export function useDeleteEnv() {
  const qc = useQueryClient();
  const profile = useActiveProfileName();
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

export function useRevealEnv() {
  const profile = useActiveProfileName();
  return useMutation<{ value: string }, Error, string>({
    mutationFn: (key: string) =>
      postJSON(withProfileQuery("/api/env/reveal", profile), { key }, RevealEnvResponse),
  });
}
