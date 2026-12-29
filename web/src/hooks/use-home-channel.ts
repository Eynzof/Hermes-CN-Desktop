import { useSyncExternalStore } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  HomeChannelMutationResponse,
  MessagingChannelsResponse,
  MessagingPlatformUpdateResponse,
  type HomeChannelMutationResponse as HomeChannelMutationResponseType,
  type ImPlatform,
  type MessagingChannelsResponse as MessagingChannelsResponseType,
  type MessagingPlatformInfo,
  type MessagingPlatformUpdateResponse as MessagingPlatformUpdateResponseType,
  type SetHomeChannelInput,
} from "@hermes/protocol";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { sessionStorageKey } from "@/lib/connection-scope";
import {
  buildDeleteHomeChannelUrl,
  buildMessagingChannelsUrl,
  buildSetHomeChannelBody,
  buildSetHomeChannelUrl,
  buildUpdateMessagingPlatformUrl,
  isHomeChannelUnsupportedError,
  normalizeExplicitProfile,
  parseHomeChannelError,
  resolvePlatformClearEnvKeys,
} from "@/lib/home-channel";
import { runtime } from "@/lib/runtime";
import {
  getProfileSwitchGeneration,
  isCurrentProfileGeneration,
} from "@/lib/session-profile";
import { deleteJSON, fetchJSON, putJSON } from "@/lib/transport";

const STALE_CONTEXT_MSG = "当前档案或连接已切换，操作已取消。";

function subscribeRuntimeChanged(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("hermes-runtime-changed", listener);
  return () => window.removeEventListener("hermes-runtime-changed", listener);
}

export function getHomeChannelConnectionScope(): string {
  return sessionStorageKey("home-channel");
}

export function useHomeChannelConnectionScope(): string {
  return useSyncExternalStore(
    subscribeRuntimeChanged,
    getHomeChannelConnectionScope,
    getHomeChannelConnectionScope,
  );
}

export function messagingChannelsQueryKey(
  profile: string,
  connectionScope: string,
  platform?: string,
  limit?: number,
) {
  return [
    "messaging-channels",
    connectionScope,
    normalizeExplicitProfile(profile),
    platform?.trim() || "all",
    limit ?? 100,
  ] as const;
}

function makeStaleAbortError(): Error {
  if (typeof DOMException !== "undefined") {
    return new DOMException(STALE_CONTEXT_MSG, "AbortError");
  }
  const error = new Error(STALE_CONTEXT_MSG);
  error.name = "AbortError";
  return error;
}

export interface UseMessagingChannelsOptions {
  /** Override target profile; defaults to the active profile. */
  profile?: string;
  /** Optional platform filter (e.g. `feishu`, `weixin`, `qqbot`, `dingtalk`, `wecom`). */
  platform?: string;
  /** Optional candidate cap (1..100). */
  limit?: number;
  enabled?: boolean;
}

export function useMessagingChannels(options?: UseMessagingChannelsOptions) {
  const activeProfile = useActiveProfileName();
  const connectionScope = useHomeChannelConnectionScope();
  const explicitOverride = Boolean(options?.profile?.trim());
  const targetProfile = normalizeExplicitProfile(options?.profile ?? activeProfile);
  const platform = options?.platform?.trim() || undefined;
  const limit = options?.limit;

  const query = useQuery<MessagingChannelsResponseType, Error>({
    queryKey: messagingChannelsQueryKey(targetProfile, connectionScope, platform, limit),
    queryFn: async ({ signal }) => {
      const originGen = getProfileSwitchGeneration();
      const originConn = getHomeChannelConnectionScope();
      const result = await fetchJSON(
        buildMessagingChannelsUrl(targetProfile, { platform, limit }),
        { signal },
        MessagingChannelsResponse,
      );
      if (
        signal.aborted ||
        getHomeChannelConnectionScope() !== originConn ||
        (!explicitOverride && !isCurrentProfileGeneration(originGen))
      ) {
        throw makeStaleAbortError();
      }
      return result;
    },
    enabled: options?.enabled ?? true,
    staleTime: 10_000,
    retry: (failureCount, error) =>
      error.name !== "AbortError" && !isHomeChannelUnsupportedError(error) && failureCount < 1,
  });

  const unsupported = query.isError && isHomeChannelUnsupportedError(query.error);
  const parsedError = query.isError ? parseHomeChannelError(query.error) : null;

  return {
    ...query,
    targetProfile,
    connectionScope,
    unsupported,
    parsedError,
  };
}

export interface SetHomeChannelMutationVariables extends SetHomeChannelInput {
  profile?: string;
  expectedGeneration?: number;
  expectedConnectionScope?: string;
}

export function useSetHomeChannel(options?: { profile?: string }) {
  const qc = useQueryClient();
  const activeProfile = useActiveProfileName();
  const explicitOverride = Boolean(options?.profile?.trim());

  return useMutation<HomeChannelMutationResponseType, Error, SetHomeChannelMutationVariables>({
    mutationFn: async (input) => {
      const originGen = input.expectedGeneration ?? getProfileSwitchGeneration();
      const originConn = input.expectedConnectionScope ?? getHomeChannelConnectionScope();
      const hasExplicitProfile = explicitOverride || Boolean(input.profile?.trim());
      if (
        getHomeChannelConnectionScope() !== originConn ||
        (!hasExplicitProfile && !isCurrentProfileGeneration(originGen))
      ) {
        throw new Error(STALE_CONTEXT_MSG);
      }
      const targetProfile = normalizeExplicitProfile(
        input.profile ?? options?.profile ?? activeProfile,
      );
      const response = await putJSON(
        buildSetHomeChannelUrl(targetProfile),
        buildSetHomeChannelBody(input),
        HomeChannelMutationResponse,
      );
      if (
        getHomeChannelConnectionScope() !== originConn ||
        (!hasExplicitProfile && !isCurrentProfileGeneration(originGen))
      ) {
        throw makeStaleAbortError();
      }
      return response;
    },
    onSuccess: (data, variables) => {
      const originConn = variables.expectedConnectionScope ?? getHomeChannelConnectionScope();
      const targetProfile = normalizeExplicitProfile(
        variables.profile ?? options?.profile ?? data.profile ?? activeProfile,
      );
      qc.invalidateQueries({ queryKey: ["messaging-channels", originConn, targetProfile] });
      if (getHomeChannelConnectionScope() === originConn) {
        qc.invalidateQueries({ queryKey: ["messaging-platforms"] });
        qc.invalidateQueries({ queryKey: ["status"] });
      }
    },
  });
}

export interface ClearHomeChannelMutationVariables {
  platform: string;
  profile?: string;
  expectedGeneration?: number;
  expectedConnectionScope?: string;
}

export function useClearHomeChannel(options?: { profile?: string }) {
  const qc = useQueryClient();
  const activeProfile = useActiveProfileName();
  const explicitOverride = Boolean(options?.profile?.trim());

  return useMutation<HomeChannelMutationResponseType, Error, ClearHomeChannelMutationVariables>({
    mutationFn: async (input) => {
      const originGen = input.expectedGeneration ?? getProfileSwitchGeneration();
      const originConn = input.expectedConnectionScope ?? getHomeChannelConnectionScope();
      const hasExplicitProfile = explicitOverride || Boolean(input.profile?.trim());
      if (
        getHomeChannelConnectionScope() !== originConn ||
        (!hasExplicitProfile && !isCurrentProfileGeneration(originGen))
      ) {
        throw new Error(STALE_CONTEXT_MSG);
      }
      const targetProfile = normalizeExplicitProfile(
        input.profile ?? options?.profile ?? activeProfile,
      );
      // Core DELETE /api/messaging/home-channel rejects any non-empty body with HTTP 400 unexpected_body.
      const response = await deleteJSON(
        buildDeleteHomeChannelUrl(targetProfile, input.platform),
        undefined,
        HomeChannelMutationResponse,
      );
      if (
        getHomeChannelConnectionScope() !== originConn ||
        (!hasExplicitProfile && !isCurrentProfileGeneration(originGen))
      ) {
        throw makeStaleAbortError();
      }
      return response;
    },
    onSuccess: (data, variables) => {
      const originConn = variables.expectedConnectionScope ?? getHomeChannelConnectionScope();
      const targetProfile = normalizeExplicitProfile(
        variables.profile ?? options?.profile ?? data.profile ?? activeProfile,
      );
      qc.invalidateQueries({ queryKey: ["messaging-channels", originConn, targetProfile] });
      if (getHomeChannelConnectionScope() === originConn) {
        qc.invalidateQueries({ queryKey: ["messaging-platforms"] });
        qc.invalidateQueries({ queryKey: ["status"] });
      }
    },
  });
}

export interface DisconnectPlatformVariables {
  platformInfo?: MessagingPlatformInfo | null;
  profile?: string;
  expectedGeneration?: number;
  expectedConnectionScope?: string;
}

export interface DisconnectPlatformResult {
  updateResult: MessagingPlatformUpdateResponseType;
  homeChannelCleared: boolean;
  homeChannelWarning: string | null;
}

export function useDisconnectMessagingPlatform(platform: ImPlatform) {
  const qc = useQueryClient();
  const activeProfile = useActiveProfileName();

  return useMutation<DisconnectPlatformResult, Error, DisconnectPlatformVariables>({
    mutationFn: async (input) => {
      if (runtime.isRemote()) {
        throw new Error("远程模式下不支持从桌面端停用并清除消息平台凭证。");
      }
      const originGen = input.expectedGeneration ?? getProfileSwitchGeneration();
      const originConn = input.expectedConnectionScope ?? getHomeChannelConnectionScope();
      if (
        getHomeChannelConnectionScope() !== originConn ||
        !isCurrentProfileGeneration(originGen)
      ) {
        throw new Error(STALE_CONTEXT_MSG);
      }
      const targetProfile = normalizeExplicitProfile(input.profile ?? activeProfile);
      const clearEnv = resolvePlatformClearEnvKeys(platform, input.platformInfo);
      const updateResult = await putJSON(
        buildUpdateMessagingPlatformUrl(platform, targetProfile),
        {
          enabled: false,
          env: {},
          clear_env: clearEnv,
        },
        MessagingPlatformUpdateResponse,
      );

      let homeChannelCleared = true;
      let homeChannelWarning: string | null = null;
      try {
        await deleteJSON(
          buildDeleteHomeChannelUrl(targetProfile, platform),
          undefined,
          HomeChannelMutationResponse,
        );
      } catch (error) {
        // Legacy Core cn.16 has no /api/messaging/home-channel route; env Home keys were already cleared above.
        if (!isHomeChannelUnsupportedError(error)) {
          homeChannelCleared = false;
          homeChannelWarning = parseHomeChannelError(error).message;
        }
      }

      if (
        getHomeChannelConnectionScope() !== originConn ||
        !isCurrentProfileGeneration(originGen)
      ) {
        throw makeStaleAbortError();
      }
      return { updateResult, homeChannelCleared, homeChannelWarning };
    },
    onSuccess: (_data, variables) => {
      const originConn = variables.expectedConnectionScope ?? getHomeChannelConnectionScope();
      const targetProfile = normalizeExplicitProfile(variables.profile ?? activeProfile);
      qc.invalidateQueries({ queryKey: ["messaging-channels", originConn, targetProfile] });
      if (getHomeChannelConnectionScope() === originConn) {
        qc.invalidateQueries({ queryKey: ["im-onboarding", platform] });
        qc.invalidateQueries({ queryKey: ["messaging-platforms"] });
        qc.invalidateQueries({ queryKey: ["status"] });
        qc.invalidateQueries({ queryKey: ["env"] });
        qc.invalidateQueries({ queryKey: ["pairing"] });
      }
    },
  });
}
