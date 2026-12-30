import { useSyncExternalStore } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  HomeChannelMutationResponse,
  MessagingChannelsResponse,
  MessagingPlatformUpdateResponse,
  MutationOkResponse,
  type HomeChannelMutationResponse as HomeChannelMutationResponseType,
  type MessagingChannelsResponse as MessagingChannelsResponseType,
  type MessagingPlatformInfo,
  type MessagingPlatformUpdateResponse as MessagingPlatformUpdateResponseType,
  type SetHomeChannelInput,
  type StatusResponse,
} from "@hermes/protocol";
import type { ImOnboardingPlatform } from "@/lib/im-onboarding-diagnostics";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { isHttpStatus } from "@/lib/http-error";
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
import {
  getProfileSwitchGeneration,
  isCurrentProfileGeneration,
  withProfileQuery,
} from "@/lib/session-profile";
import { deleteJSON, fetchJSON, putJSON } from "@/lib/transport";
import { recordFeatureUsed, setFeatureConfigured } from "@/lib/telemetry-features";
import {
  assertWriteFence,
  captureWriteFence,
  getHomeChannelConnectionScope,
  isFenceAbortError,
  isWriteFenceValid,
  makeStaleAbortError,
  normalizeHttpBaseUrl,
  pinNativeWritePath,
  resolveWriteFence,
  subscribeRuntimeChanged,
  verifyFenceBeforeWrite,
  type HomeChannelWriteFence,
  type WriteFenceInput,
} from "@/lib/write-fence";

export {
  captureWriteFence as captureHomeChannelWriteFence,
  getHomeChannelConnectionScope,
  isFenceAbortError,
  isWriteFenceValid,
  type HomeChannelWriteFence,
};

const REMOTE_HOME_WRITE_BLOCKED_MSG =
  "远程模式下不支持从桌面端修改或清空 Home 频道。请直接在远程主机或已鉴权的网页端操作。";
const REMOTE_DISCONNECT_BLOCKED_MSG = "远程模式下不支持从桌面端停用并清除消息平台凭证。";
const REMOTE_ENABLE_BLOCKED_MSG = "远程模式下不支持从桌面端启用消息平台。";
const LEGACY_HOME_CLEAR_WARNING =
  "当前内核版本暂不支持通过接口清空 Home 频道（原有 YAML 或环境变量中的 Home 绑定可能保留，升级内核后可一键清空）。";

const makeRemoteError = (msg: string) => () => new Error(msg);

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
      const originBase = normalizeHttpBaseUrl(
        typeof window === "undefined"
          ? undefined
          : (window.__HERMES_RUNTIME__?.dashboardApiBaseUrl ??
              window.__HERMES_RUNTIME__?.apiBaseUrl),
      );
      const result = await fetchJSON(
        buildMessagingChannelsUrl(targetProfile, { platform, limit }),
        { signal },
        MessagingChannelsResponse,
      );
      const currentBase = normalizeHttpBaseUrl(
        typeof window === "undefined"
          ? undefined
          : (window.__HERMES_RUNTIME__?.dashboardApiBaseUrl ??
              window.__HERMES_RUNTIME__?.apiBaseUrl),
      );
      if (
        signal.aborted ||
        getHomeChannelConnectionScope() !== originConn ||
        currentBase !== originBase ||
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

export interface SetHomeChannelMutationVariables extends SetHomeChannelInput, WriteFenceInput {
  profile?: string;
}

export function useSetHomeChannel(options?: { profile?: string }) {
  const qc = useQueryClient();
  const activeProfile = useActiveProfileName();
  const remoteError = makeRemoteError(REMOTE_HOME_WRITE_BLOCKED_MSG);

  return useMutation<HomeChannelMutationResponseType, Error, SetHomeChannelMutationVariables>({
    mutationFn: async (input) => {
      const fence = resolveWriteFence(input);
      await verifyFenceBeforeWrite(fence, remoteError);
      const targetProfile = normalizeExplicitProfile(
        input.profile ?? options?.profile ?? activeProfile,
      );
      let response: HomeChannelMutationResponseType;
      try {
        response = await putJSON(
          pinNativeWritePath(fence, buildSetHomeChannelUrl(targetProfile)),
          buildSetHomeChannelBody(input),
          HomeChannelMutationResponse,
        );
      } catch (error) {
        if (isFenceAbortError(error)) throw makeStaleAbortError();
        throw error;
      }
      assertWriteFence(fence, remoteError);
      return response;
    },
    onSuccess: (data, variables) => {
      recordFeatureUsed("im_home_channel");
      setFeatureConfigured("im_home_channel", true);
      const originConn =
        variables.fence?.connectionScope ??
        variables.expectedConnectionScope ??
        getHomeChannelConnectionScope();
      const targetProfile = normalizeExplicitProfile(
        variables.profile ?? options?.profile ?? data.profile ?? activeProfile,
      );
      qc.invalidateQueries({ queryKey: ["messaging-channels", originConn, targetProfile] });
      if (getHomeChannelConnectionScope() === originConn) {
        qc.invalidateQueries({ queryKey: ["messaging-platforms", targetProfile] });
        qc.invalidateQueries({ queryKey: ["status", targetProfile] });
      }
    },
  });
}

export interface ClearHomeChannelMutationVariables extends WriteFenceInput {
  platform: string;
  profile?: string;
}

export function useClearHomeChannel(options?: { profile?: string }) {
  const qc = useQueryClient();
  const activeProfile = useActiveProfileName();
  const remoteError = makeRemoteError(REMOTE_HOME_WRITE_BLOCKED_MSG);

  return useMutation<HomeChannelMutationResponseType, Error, ClearHomeChannelMutationVariables>({
    mutationFn: async (input) => {
      const fence = resolveWriteFence(input);
      await verifyFenceBeforeWrite(fence, remoteError);
      const targetProfile = normalizeExplicitProfile(
        input.profile ?? options?.profile ?? activeProfile,
      );
      // Core DELETE /api/messaging/home-channel rejects any non-empty body with HTTP 400 unexpected_body.
      let response: HomeChannelMutationResponseType;
      try {
        response = await deleteJSON(
          pinNativeWritePath(fence, buildDeleteHomeChannelUrl(targetProfile, input.platform)),
          undefined,
          HomeChannelMutationResponse,
        );
      } catch (error) {
        if (isFenceAbortError(error)) throw makeStaleAbortError();
        throw error;
      }
      assertWriteFence(fence, remoteError);
      return response;
    },
    onSuccess: (data, variables) => {
      setFeatureConfigured("im_home_channel", false);
      const originConn =
        variables.fence?.connectionScope ??
        variables.expectedConnectionScope ??
        getHomeChannelConnectionScope();
      const targetProfile = normalizeExplicitProfile(
        variables.profile ?? options?.profile ?? data.profile ?? activeProfile,
      );
      qc.invalidateQueries({ queryKey: ["messaging-channels", originConn, targetProfile] });
      if (getHomeChannelConnectionScope() === originConn) {
        qc.invalidateQueries({ queryKey: ["messaging-platforms", targetProfile] });
        qc.invalidateQueries({ queryKey: ["status", targetProfile] });
      }
    },
  });
}

export interface EnablePlatformVariables extends WriteFenceInput {
  profile?: string;
  /** Defaults to `true`. Pass `false` to temporarily pause a platform without clearing credentials. */
  enabled?: boolean;
}

/**
 * Updates `enabled` in Core's `config.yaml` for a platform without modifying `.env` credentials
 * (used to restore `enabled: true` after deliberate reconnect or pause before lossless bot swap).
 */
export function useEnableMessagingPlatform(platform: ImOnboardingPlatform) {
  const qc = useQueryClient();
  const activeProfile = useActiveProfileName();
  const remoteError = makeRemoteError(REMOTE_ENABLE_BLOCKED_MSG);

  return useMutation<MessagingPlatformUpdateResponseType, Error, EnablePlatformVariables>({
    mutationFn: async (input) => {
      const fence = resolveWriteFence(input);
      await verifyFenceBeforeWrite(fence, remoteError);
      const targetProfile = normalizeExplicitProfile(input.profile ?? activeProfile);
      let response: MessagingPlatformUpdateResponseType;
      try {
        response = await putJSON(
          pinNativeWritePath(fence, buildUpdateMessagingPlatformUrl(platform, targetProfile)),
          { enabled: input.enabled ?? true },
          MessagingPlatformUpdateResponse,
        );
      } catch (error) {
        if (isFenceAbortError(error)) throw makeStaleAbortError();
        throw error;
      }
      assertWriteFence(fence, remoteError);
      return response;
    },
    onSuccess: (_data, variables) => {
      const originConn =
        variables.fence?.connectionScope ??
        variables.expectedConnectionScope ??
        getHomeChannelConnectionScope();
      const targetProfile = normalizeExplicitProfile(variables.profile ?? activeProfile);
      qc.invalidateQueries({ queryKey: ["messaging-channels", originConn, targetProfile] });
      if (getHomeChannelConnectionScope() === originConn) {
        qc.invalidateQueries({ queryKey: ["messaging-platforms", targetProfile], refetchType: "active" });
        qc.invalidateQueries({ queryKey: ["status", targetProfile], refetchType: "active" });
      }
    },
  });
}

export const TELEGRAM_HIDDEN_DISCONNECT_ENV_KEYS = [
  "TELEGRAM_PROXY",
  "TELEGRAM_ALLOW_ALL_USERS",
  "TELEGRAM_REQUIRE_MENTION",
] as const;

export interface DisconnectPlatformVariables extends WriteFenceInput {
  platformInfo?: MessagingPlatformInfo | null;
  profile?: string;
}

export interface DisconnectPlatformResult {
  updateResult: MessagingPlatformUpdateResponseType;
  homeChannelCleared: boolean;
  homeChannelUnsupported: boolean;
  homeChannelWarning: string | null;
  hiddenEnvCleared: boolean;
  hiddenEnvWarning: string | null;
}

export function useDisconnectMessagingPlatform(platform: ImOnboardingPlatform) {
  const qc = useQueryClient();
  const activeProfile = useActiveProfileName();
  const remoteError = makeRemoteError(REMOTE_DISCONNECT_BLOCKED_MSG);

  return useMutation<DisconnectPlatformResult, Error, DisconnectPlatformVariables>({
    mutationFn: async (input) => {
      const fence = resolveWriteFence(input);
      await verifyFenceBeforeWrite(fence, remoteError);
      const targetProfile = normalizeExplicitProfile(input.profile ?? activeProfile);
      const clearEnv = resolvePlatformClearEnvKeys(platform, input.platformInfo);

      let updateResult: MessagingPlatformUpdateResponseType;
      try {
        updateResult = await putJSON(
          pinNativeWritePath(fence, buildUpdateMessagingPlatformUrl(platform, targetProfile)),
          {
            enabled: false,
            env: {},
            clear_env: clearEnv,
          },
          MessagingPlatformUpdateResponse,
        );
      } catch (error) {
        if (isFenceAbortError(error)) throw makeStaleAbortError();
        throw error;
      }

      // Re-verify full backend, profile, native destination, and mount fence
      // BEFORE issuing step 2 DELETE so Backend B can never receive an unconfirmed delete.
      await verifyFenceBeforeWrite(fence, remoteError);

      let homeChannelCleared = true;
      let homeChannelUnsupported = false;
      let homeChannelWarning: string | null = null;
      try {
        await deleteJSON(
          pinNativeWritePath(fence, buildDeleteHomeChannelUrl(targetProfile, platform)),
          undefined,
          HomeChannelMutationResponse,
        );
      } catch (error) {
        if (isFenceAbortError(error)) {
          throw makeStaleAbortError();
        }
        homeChannelCleared = false;
        if (isHomeChannelUnsupportedError(error)) {
          homeChannelUnsupported = true;
          homeChannelWarning = LEGACY_HOME_CLEAR_WARNING;
        } else {
          homeChannelWarning = parseHomeChannelError(error).message;
        }
      }

      let hiddenEnvCleared = true;
      let hiddenEnvWarning: string | null = null;
      if (platform === "telegram") {
        const failedKeys: string[] = [];
        const failedReasons: string[] = [];
        for (const key of TELEGRAM_HIDDEN_DISCONNECT_ENV_KEYS) {
          await verifyFenceBeforeWrite(fence, remoteError);
          try {
            await deleteJSON(
              pinNativeWritePath(fence, withProfileQuery("/api/env", targetProfile)),
              { key },
              MutationOkResponse,
            );
          } catch (error) {
            if (isFenceAbortError(error)) {
              throw makeStaleAbortError();
            }
            const msg = error instanceof Error ? error.message : String(error ?? "");
            if (!isHttpStatus(error, 404)) {
              failedKeys.push(key);
              if (msg.trim() && !failedReasons.includes(msg.trim())) {
                failedReasons.push(msg.trim());
              }
            }
          }
        }
        if (failedKeys.length > 0) {
          hiddenEnvCleared = false;
          hiddenEnvWarning = `未能清理隐藏配置项（${failedKeys.join("、")}）${
            failedReasons.length > 0 ? `：${failedReasons[0]}` : ""
          }`;
        }
      }

      assertWriteFence(fence, remoteError);
      return {
        updateResult,
        homeChannelCleared,
        homeChannelUnsupported,
        homeChannelWarning,
        hiddenEnvCleared,
        hiddenEnvWarning,
      };
    },
    onSuccess: (_data, variables) => {
      const originConn =
        variables.fence?.connectionScope ??
        variables.expectedConnectionScope ??
        getHomeChannelConnectionScope();
      const targetProfile = normalizeExplicitProfile(variables.profile ?? activeProfile);
      qc.invalidateQueries({ queryKey: ["messaging-channels", originConn, targetProfile] });
      if (getHomeChannelConnectionScope() === originConn) {
        // Patch ONLY the originating profile's status key so unrelated profiles' cached status stays intact.
        const disabledAt = new Date().toISOString();
        qc.setQueryData<StatusResponse>(["status", targetProfile], (prev) => {
          if (!prev?.gateway_platforms?.[platform]) return prev;
          return {
            ...prev,
            gateway_platforms: {
              ...prev.gateway_platforms,
              [platform]: {
                ...prev.gateway_platforms[platform],
                state: "disabled",
                updated_at: disabledAt,
              },
            },
          };
        });
        qc.invalidateQueries({ queryKey: ["im-onboarding", platform, targetProfile], refetchType: "active" });
        qc.invalidateQueries({ queryKey: ["messaging-platforms", targetProfile], refetchType: "active" });
        qc.invalidateQueries({ queryKey: ["status", targetProfile], refetchType: "active" });
        qc.invalidateQueries({ queryKey: ["env", targetProfile] });
        qc.invalidateQueries({ queryKey: ["env"] });
        qc.invalidateQueries({ queryKey: ["config", targetProfile] });
        qc.invalidateQueries({ queryKey: ["pairing", targetProfile] });
      }
    },
  });
}
