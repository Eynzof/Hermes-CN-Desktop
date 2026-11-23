import { useQuery, useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { invalidateModelOptionsCache } from "@/lib/model-options-cache";
import { fetchJSON, postJSON, deleteJSON } from "@/lib/transport";
import {
  OAuthProvidersResponse,
  OAuthStartResponse,
  OAuthSubmitResponse,
  OAuthPollResponse,
  OAuthDisconnectResponse,
  type OAuthProvider,
} from "@hermes/protocol";

export function useOAuthProviders(enabled = true) {
  const profile = useActiveProfileName();
  return useQuery<OAuthProvider[]>({
    queryKey: ["oauth-providers", profile],
    enabled,
    queryFn: async ({ signal }) => {
      const res = await fetchJSON("/api/providers/oauth", { signal }, OAuthProvidersResponse);
      return res.providers;
    },
    retry: 1,
    // Enumerating provider login state is the Models page's slowest call (it
    // probes every provider's auth store server-side). Don't re-run it every
    // time the window regains focus, and keep it fresh longer; connect/disconnect
    // mutations already invalidate this query explicitly.
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });
}

function refreshAfterOAuthChange(client: QueryClient) {
  invalidateModelOptionsCache();
  return Promise.all([
    client.resetQueries({ queryKey: ["model-options"] }),
    client.resetQueries({ queryKey: ["nous-portal-models"] }),
    client.invalidateQueries({ queryKey: ["oauth-providers"] }),
  ]);
}

export function useDisconnectOAuth() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (providerId: string) =>
      deleteJSON(
        `/api/providers/oauth/${encodeURIComponent(providerId)}`,
        undefined,
        OAuthDisconnectResponse,
      ),
    onSuccess: () => refreshAfterOAuthChange(qc),
  });
}

export function useStartOAuthLogin() {
  return useMutation({
    mutationFn: (providerId: string) =>
      postJSON(
        `/api/providers/oauth/${encodeURIComponent(providerId)}/start`,
        {},
        OAuthStartResponse,
      ),
  });
}

export function useSubmitOAuthCode() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: { providerId: string; sessionId: string; code: string }) =>
      postJSON(
        `/api/providers/oauth/${encodeURIComponent(vars.providerId)}/submit`,
        { session_id: vars.sessionId, code: vars.code },
        OAuthSubmitResponse,
      ),
    onSuccess: (result) => {
      if (result.status === "approved") return refreshAfterOAuthChange(qc);
    },
  });
}

export function usePollOAuthSession(
  providerId: string | null,
  sessionId: string | null,
  enabled: boolean,
) {
  const qc = useQueryClient();
  return useQuery({
    queryKey: ["oauth-poll", providerId, sessionId],
    queryFn: async ({ signal }) => {
      const result = await fetchJSON(
        `/api/providers/oauth/${encodeURIComponent(providerId!)}/poll/${encodeURIComponent(sessionId!)}`,
        { signal },
        OAuthPollResponse,
      );
      if (result.status === "approved") await refreshAfterOAuthChange(qc);
      return result;
    },
    enabled: enabled && !!providerId && !!sessionId,
    refetchInterval: enabled ? 2000 : false,
  });
}

export function useCancelOAuthSession() {
  return useMutation({
    mutationFn: (sessionId: string) =>
      deleteJSON(`/api/providers/oauth/sessions/${encodeURIComponent(sessionId)}`),
  });
}
