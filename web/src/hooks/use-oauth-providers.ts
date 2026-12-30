import { useQuery, useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { withProfileQuery } from "@/lib/session-profile";
import { invalidateModelOptionsCache, refreshModelOptions } from "@/lib/model-options-cache";
import { CONFIG_GC_TIME_MS } from "@/lib/query-client";
import { fetchJSON, postJSON, deleteJSON } from "@/lib/transport";
import { recordFeatureUsed } from "@/lib/telemetry-features";
import {
  OAuthProvidersResponse,
  OAuthStartResponse,
  OAuthSubmitResponse,
  OAuthPollResponse,
  OAuthDisconnectResponse,
  type OAuthProvider,
} from "@hermes/protocol";

export const DEFAULT_OAUTH_POLL_INTERVAL_MS = 2000;

export function resolveOAuthPollIntervalMs(pollIntervalSeconds?: number): number {
  if (typeof pollIntervalSeconds === "number" && Number.isFinite(pollIntervalSeconds) && pollIntervalSeconds > 0) {
    return Math.max(1000, Math.round(pollIntervalSeconds * 1000));
  }
  return DEFAULT_OAUTH_POLL_INTERVAL_MS;
}

export function isFatalOAuthPollError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /\bHTTP\s+(400|401|403|404)\b/.test(message);
}

export function formatOAuthPollFailure(status: string, errorMessage?: string | null): string {
  const trimmed = errorMessage?.trim();
  if (trimmed) return trimmed;
  switch (status) {
    case "denied":
      return "授权被拒绝";
    case "expired":
      return "授权已过期，请重新登录";
    case "cancelled":
      return "授权已取消";
    default:
      return "授权失败，请重试";
  }
}

export function useOAuthProviders(enabled = true) {
  const profile = useActiveProfileName();
  return useQuery<OAuthProvider[]>({
    queryKey: ["oauth-providers", profile],
    enabled,
    queryFn: async ({ signal }) => {
      const res = await fetchJSON(
        withProfileQuery("/api/providers/oauth", profile),
        { signal },
        OAuthProvidersResponse,
      );
      return res.providers;
    },
    retry: 1,
    // Enumerating provider login state is the Models page's slowest call (it
    // probes every provider's auth store server-side). Don't re-run it every
    // time the window regains focus, and keep it fresh longer; connect/disconnect
    // mutations already invalidate this query explicitly.
    staleTime: 60_000,
    gcTime: CONFIG_GC_TIME_MS,
    refetchOnWindowFocus: false,
  });
}

export async function refreshAfterOAuthChange(
  client: QueryClient,
  profile: string,
  options?: { bypassServerCache?: boolean },
) {
  recordFeatureUsed("model_oauth_sub");
  if (options?.bypassServerCache) {
    try {
      const res = await fetchJSON(
        withProfileQuery("/api/providers/oauth?refresh=true", profile),
        undefined,
        OAuthProvidersResponse,
      );
      client.setQueryData<OAuthProvider[]>(["oauth-providers", profile], res.providers);
    } catch {
      // Fall back to regular query invalidation below.
    }
  }
  invalidateModelOptionsCache();
  await Promise.all([
    refreshModelOptions(client),
    client.resetQueries({ queryKey: ["nous-portal-models"] }),
    client.invalidateQueries({ queryKey: ["oauth-providers", profile] }),
    client.invalidateQueries({ queryKey: ["config"] }),
    client.invalidateQueries({ queryKey: ["model-info"] }),
    client.invalidateQueries({ queryKey: ["model-options"] }),
  ]);
}

export type DisconnectOAuthInput =
  | string
  | { providerId: string; mode?: "sign_out" | "disconnect" };

export function useDisconnectOAuth() {
  const qc = useQueryClient();
  const profile = useActiveProfileName();
  return useMutation({
    mutationFn: (input: DisconnectOAuthInput) => {
      const providerId = typeof input === "string" ? input : input.providerId;
      const mode = typeof input === "string" ? undefined : input.mode;
      const suffix = mode ? `?mode=${encodeURIComponent(mode)}` : "";
      return deleteJSON(
        withProfileQuery(`/api/providers/oauth/${encodeURIComponent(providerId)}${suffix}`, profile),
        undefined,
        OAuthDisconnectResponse,
      );
    },
    onSuccess: () => refreshAfterOAuthChange(qc, profile),
  });
}

export function useStartOAuthLogin() {
  const profile = useActiveProfileName();
  return useMutation({
    mutationFn: (providerId: string) =>
      postJSON(
        withProfileQuery(`/api/providers/oauth/${encodeURIComponent(providerId)}/start`, profile),
        {},
        OAuthStartResponse,
      ),
  });
}

export function useSubmitOAuthCode() {
  const qc = useQueryClient();
  const profile = useActiveProfileName();
  return useMutation({
    mutationFn: (vars: { providerId: string; sessionId: string; code: string }) =>
      postJSON(
        withProfileQuery(`/api/providers/oauth/${encodeURIComponent(vars.providerId)}/submit`, profile),
        { session_id: vars.sessionId, code: vars.code },
        OAuthSubmitResponse,
      ),
    onSuccess: (result) => {
      if (result.status === "approved") {
        return refreshAfterOAuthChange(qc, profile, { bypassServerCache: true });
      }
    },
  });
}

export function usePollOAuthSession(
  providerId: string | null,
  sessionId: string | null,
  enabled: boolean,
  pollIntervalSeconds?: number,
) {
  const qc = useQueryClient();
  const profile = useActiveProfileName();
  const intervalMs = resolveOAuthPollIntervalMs(pollIntervalSeconds);
  return useQuery({
    queryKey: ["oauth-poll", providerId, sessionId],
    queryFn: async ({ signal }) => {
      const result = await fetchJSON(
        withProfileQuery(
          `/api/providers/oauth/${encodeURIComponent(providerId!)}/poll/${encodeURIComponent(sessionId!)}`,
          profile,
        ),
        { signal },
        OAuthPollResponse,
      );
      if (result.status === "approved") {
        try {
          await refreshAfterOAuthChange(qc, profile);
        } catch {
          // Never turn an approved sign-in into a poll error if cache refresh fails.
        }
      }
      return result;
    },
    enabled: enabled && !!providerId && !!sessionId,
    retry: false,
    refetchInterval: (query) => {
      if (!enabled) return false;
      const status = query.state.data?.status;
      if (status && status !== "pending") return false;
      if (query.state.error && (isFatalOAuthPollError(query.state.error) || query.state.errorUpdateCount >= 3)) {
        return false;
      }
      return intervalMs;
    },
  });
}

export function useCancelOAuthSession() {
  const profile = useActiveProfileName();
  return useMutation({
    mutationFn: (sessionId: string) =>
      deleteJSON(withProfileQuery(`/api/providers/oauth/sessions/${encodeURIComponent(sessionId)}`, profile)),
  });
}
