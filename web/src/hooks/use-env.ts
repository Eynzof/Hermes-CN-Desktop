import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { fetchJSON, putJSON, deleteJSON, postJSON } from "@/lib/transport";
import { clearProviderListings } from "@/lib/provider-listings";
import { CONFIG_GC_TIME_MS } from "@/lib/query-client";
import { useActiveProfileName } from "@/hooks/use-profiles";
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
    queryFn: ({ signal }) => fetchJSON("/api/env", { signal }, EnvVarsResponse),
    gcTime: CONFIG_GC_TIME_MS,
  });
}

export function useSetEnv() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: { key: string; value: string }) =>
      putJSON("/api/env", vars, MutationOkResponse),
    onSuccess: () => {
      clearProviderListings(qc);
      void qc.invalidateQueries({ queryKey: ["toolsets"] });
      return qc.invalidateQueries({ queryKey: ["env"] });
    },
  });
}

export function useDeleteEnv() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (key: string) => deleteJSON("/api/env", { key }, MutationOkResponse),
    onSuccess: () => {
      clearProviderListings(qc);
      void qc.invalidateQueries({ queryKey: ["toolsets"] });
      return qc.invalidateQueries({ queryKey: ["env"] });
    },
  });
}

export function useRevealEnv() {
  return useMutation<{ value: string }, Error, string>({
    mutationFn: (key: string) => postJSON("/api/env/reveal", { key }, RevealEnvResponse),
  });
}
