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
  type StatusResponse,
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
import { ensureBackendCompatible } from "@/lib/version-check";

const STALE_CONTEXT_MSG = "当前档案或连接已切换，操作已取消。";
const REMOTE_HOME_WRITE_BLOCKED_MSG =
  "远程模式下不支持从桌面端修改或清空 Home 频道。请直接在远程主机或已鉴权的网页端操作。";
const REMOTE_DISCONNECT_BLOCKED_MSG = "远程模式下不支持从桌面端停用并清除消息平台凭证。";
const REMOTE_ENABLE_BLOCKED_MSG = "远程模式下不支持从桌面端启用消息平台。";
const LEGACY_HOME_CLEAR_WARNING =
  "当前内核版本暂不支持通过接口清空 Home 频道（原有 YAML 或环境变量中的 Home 绑定可能保留，升级内核后可一键清空）。";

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
  const error = new Error(STALE_CONTEXT_MSG);
  error.name = "AbortError";
  return error;
}

export function isFenceAbortError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const record = error as { name?: unknown; message?: unknown; code?: unknown };
  if (record.name === "AbortError") return true;
  if (typeof record.message === "string") {
    if (record.message === STALE_CONTEXT_MSG) return true;
    if (/origin\s*violation|OriginViolation/i.test(record.message)) return true;
  }
  if (typeof record.code === "string" && /origin_violation/i.test(record.code)) return true;
  return false;
}

function normalizeHttpBaseUrl(raw?: string | null): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
  } catch {
    return null;
  }
}

export interface HomeChannelWriteFence {
  generation: number;
  connectionScope: string;
  connectionMode: string;
  apiBaseUrl: string;
  dashboardApiBaseUrl: string;
  gatewayUrl: string;
  principal: string;
  nativeProfileGeneration: number | undefined;
  nativeBaseUrl: string | null;
  isAlive?: () => boolean;
}

export function captureHomeChannelWriteFence(isAlive?: () => boolean): HomeChannelWriteFence {
  const cfg = typeof window === "undefined" ? undefined : window.__HERMES_RUNTIME__;
  return {
    generation: getProfileSwitchGeneration(),
    connectionScope: getHomeChannelConnectionScope(),
    connectionMode: runtime.getConnectionMode(),
    apiBaseUrl: cfg?.apiBaseUrl ?? "",
    dashboardApiBaseUrl: cfg?.dashboardApiBaseUrl ?? "",
    gatewayUrl: cfg?.gatewayUrl ?? "",
    principal: cfg?.principal ?? "",
    nativeProfileGeneration: cfg?.profileGeneration,
    nativeBaseUrl: normalizeHttpBaseUrl(cfg?.dashboardApiBaseUrl ?? cfg?.apiBaseUrl),
    isAlive,
  };
}

export function isWriteFenceValid(fence: HomeChannelWriteFence): boolean {
  if (fence.isAlive && !fence.isAlive()) return false;
  if (!isCurrentProfileGeneration(fence.generation)) return false;
  if (getHomeChannelConnectionScope() !== fence.connectionScope) return false;
  const cfg = typeof window === "undefined" ? undefined : window.__HERMES_RUNTIME__;
  if (runtime.getConnectionMode() !== fence.connectionMode) return false;
  if ((cfg?.apiBaseUrl ?? "") !== fence.apiBaseUrl) return false;
  if ((cfg?.dashboardApiBaseUrl ?? "") !== fence.dashboardApiBaseUrl) return false;
  if ((cfg?.gatewayUrl ?? "") !== fence.gatewayUrl) return false;
  if ((cfg?.principal ?? "") !== fence.principal) return false;
  if (
    fence.nativeProfileGeneration !== undefined &&
    typeof cfg?.profileGeneration === "number" &&
    cfg.profileGeneration !== fence.nativeProfileGeneration
  ) {
    return false;
  }
  return true;
}

function assertWriteFence(fence: HomeChannelWriteFence, remoteBlockedMsg: string): void {
  if (runtime.isRemote()) {
    throw new Error(remoteBlockedMsg);
  }
  if (!isWriteFenceValid(fence)) {
    throw makeStaleAbortError();
  }
}

async function assertNativeRuntimeFence(
  fence: HomeChannelWriteFence,
  remoteBlockedMsg: string,
): Promise<void> {
  const fetchConfig =
    typeof window !== "undefined" ? window.hermesDesktop?.fetchRuntimeConfig : undefined;
  if (typeof fetchConfig !== "function") return;
  let live: Partial<NonNullable<Window["__HERMES_RUNTIME__"]>> | undefined;
  try {
    live = await fetchConfig();
  } catch {
    throw makeStaleAbortError();
  }
  if (!live) return;
  if (live.connectionMode === "remote") {
    throw new Error(remoteBlockedMsg);
  }
  if (live.connectionMode !== undefined && live.connectionMode !== fence.connectionMode) {
    throw makeStaleAbortError();
  }
  if (live.apiBaseUrl !== undefined && (live.apiBaseUrl ?? "") !== fence.apiBaseUrl) {
    throw makeStaleAbortError();
  }
  if (
    live.dashboardApiBaseUrl !== undefined &&
    (live.dashboardApiBaseUrl ?? "") !== fence.dashboardApiBaseUrl
  ) {
    throw makeStaleAbortError();
  }
  if (live.gatewayUrl !== undefined && (live.gatewayUrl ?? "") !== fence.gatewayUrl) {
    throw makeStaleAbortError();
  }
  if (live.principal !== undefined && (live.principal ?? "") !== fence.principal) {
    throw makeStaleAbortError();
  }
  if (
    fence.nativeProfileGeneration !== undefined &&
    typeof live.profileGeneration === "number" &&
    live.profileGeneration !== fence.nativeProfileGeneration
  ) {
    throw makeStaleAbortError();
  }
}

async function verifyFenceBeforeWrite(
  fence: HomeChannelWriteFence,
  remoteBlockedMsg: string,
): Promise<void> {
  assertWriteFence(fence, remoteBlockedMsg);
  // Pre-run version compatibility gate when transport can execute it so any
  // backend/profile switch while /api/version is pending aborts BEFORE dispatch.
  if (runtime.platform !== "tauri" || typeof window.hermesDesktop?.request === "function") {
    await ensureBackendCompatible();
    assertWriteFence(fence, remoteBlockedMsg);
  }
  await assertNativeRuntimeFence(fence, remoteBlockedMsg);
  assertWriteFence(fence, remoteBlockedMsg);
}

/**
 * When routing writes over Tauri/Electron native IPC, pin the absolute origin
 * captured at fence time so Rust's `api_proxy.rs` atomically rejects with
 * `OriginViolation` if the native backend switched before the renderer reloaded.
 */
function pinNativeWritePath(fence: HomeChannelWriteFence, relativePath: string): string {
  if (typeof window === "undefined") return relativePath;
  if (typeof window.hermesDesktop?.request !== "function") return relativePath;
  const cfg = window.__HERMES_RUNTIME__;
  const nativeIpcActive =
    (runtime.platform === "tauri" && (Boolean(cfg?.apiBaseUrl) || cfg?.backendReady === true)) ||
    (runtime.platform === "electron" && Boolean(cfg?.apiBaseUrl));
  if (!nativeIpcActive || !fence.nativeBaseUrl) return relativePath;
  return `${fence.nativeBaseUrl}${relativePath.startsWith("/") ? relativePath : `/${relativePath}`}`;
}

interface WriteFenceInput {
  fence?: HomeChannelWriteFence;
  expectedGeneration?: number;
  expectedConnectionScope?: string;
  isAlive?: () => boolean;
}

function resolveWriteFence(input: WriteFenceInput): HomeChannelWriteFence {
  if (input.fence) {
    return input.isAlive && !input.fence.isAlive
      ? { ...input.fence, isAlive: input.isAlive }
      : input.fence;
  }
  const captured = captureHomeChannelWriteFence(input.isAlive);
  return {
    ...captured,
    generation: input.expectedGeneration ?? captured.generation,
    connectionScope: input.expectedConnectionScope ?? captured.connectionScope,
  };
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

  return useMutation<HomeChannelMutationResponseType, Error, SetHomeChannelMutationVariables>({
    mutationFn: async (input) => {
      const fence = resolveWriteFence(input);
      await verifyFenceBeforeWrite(fence, REMOTE_HOME_WRITE_BLOCKED_MSG);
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
      assertWriteFence(fence, REMOTE_HOME_WRITE_BLOCKED_MSG);
      return response;
    },
    onSuccess: (data, variables) => {
      const originConn =
        variables.fence?.connectionScope ??
        variables.expectedConnectionScope ??
        getHomeChannelConnectionScope();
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

export interface ClearHomeChannelMutationVariables extends WriteFenceInput {
  platform: string;
  profile?: string;
}

export function useClearHomeChannel(options?: { profile?: string }) {
  const qc = useQueryClient();
  const activeProfile = useActiveProfileName();

  return useMutation<HomeChannelMutationResponseType, Error, ClearHomeChannelMutationVariables>({
    mutationFn: async (input) => {
      const fence = resolveWriteFence(input);
      await verifyFenceBeforeWrite(fence, REMOTE_HOME_WRITE_BLOCKED_MSG);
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
      assertWriteFence(fence, REMOTE_HOME_WRITE_BLOCKED_MSG);
      return response;
    },
    onSuccess: (data, variables) => {
      const originConn =
        variables.fence?.connectionScope ??
        variables.expectedConnectionScope ??
        getHomeChannelConnectionScope();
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

export interface EnablePlatformVariables extends WriteFenceInput {
  profile?: string;
}

/**
 * Restores `enabled: true` in Core's `config.yaml` for a platform after a deliberate
 * new/reconnect credential save (never invoked on policy-only edits).
 */
export function useEnableMessagingPlatform(platform: ImPlatform) {
  const qc = useQueryClient();
  const activeProfile = useActiveProfileName();

  return useMutation<MessagingPlatformUpdateResponseType, Error, EnablePlatformVariables>({
    mutationFn: async (input) => {
      const fence = resolveWriteFence(input);
      await verifyFenceBeforeWrite(fence, REMOTE_ENABLE_BLOCKED_MSG);
      const targetProfile = normalizeExplicitProfile(input.profile ?? activeProfile);
      let response: MessagingPlatformUpdateResponseType;
      try {
        response = await putJSON(
          pinNativeWritePath(fence, buildUpdateMessagingPlatformUrl(platform, targetProfile)),
          { enabled: true },
          MessagingPlatformUpdateResponse,
        );
      } catch (error) {
        if (isFenceAbortError(error)) throw makeStaleAbortError();
        throw error;
      }
      assertWriteFence(fence, REMOTE_ENABLE_BLOCKED_MSG);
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
        qc.invalidateQueries({ queryKey: ["messaging-platforms"], refetchType: "active" });
        qc.invalidateQueries({ queryKey: ["status"], refetchType: "active" });
      }
    },
  });
}

export interface DisconnectPlatformVariables extends WriteFenceInput {
  platformInfo?: MessagingPlatformInfo | null;
  profile?: string;
}

export interface DisconnectPlatformResult {
  updateResult: MessagingPlatformUpdateResponseType;
  homeChannelCleared: boolean;
  homeChannelUnsupported: boolean;
  homeChannelWarning: string | null;
}

export function useDisconnectMessagingPlatform(platform: ImPlatform) {
  const qc = useQueryClient();
  const activeProfile = useActiveProfileName();

  return useMutation<DisconnectPlatformResult, Error, DisconnectPlatformVariables>({
    mutationFn: async (input) => {
      const fence = resolveWriteFence(input);
      await verifyFenceBeforeWrite(fence, REMOTE_DISCONNECT_BLOCKED_MSG);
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
      await verifyFenceBeforeWrite(fence, REMOTE_DISCONNECT_BLOCKED_MSG);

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

      assertWriteFence(fence, REMOTE_DISCONNECT_BLOCKED_MSG);
      return { updateResult, homeChannelCleared, homeChannelUnsupported, homeChannelWarning };
    },
    onSuccess: (_data, variables) => {
      const originConn =
        variables.fence?.connectionScope ??
        variables.expectedConnectionScope ??
        getHomeChannelConnectionScope();
      const targetProfile = normalizeExplicitProfile(variables.profile ?? activeProfile);
      qc.invalidateQueries({ queryKey: ["messaging-channels", originConn, targetProfile] });
      if (getHomeChannelConnectionScope() === originConn) {
        // Optimistically clear stale cached `connected` status for this platform so
        // a 60s-polled /api/status snapshot never promotes the freshly disabled row.
        const disabledAt = new Date().toISOString();
        qc.setQueriesData<StatusResponse>({ queryKey: ["status"] }, (prev) => {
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
        qc.invalidateQueries({ queryKey: ["im-onboarding", platform], refetchType: "active" });
        qc.invalidateQueries({ queryKey: ["messaging-platforms"], refetchType: "active" });
        qc.invalidateQueries({ queryKey: ["status"], refetchType: "active" });
        qc.invalidateQueries({ queryKey: ["env"] });
        qc.invalidateQueries({ queryKey: ["pairing"] });
      }
    },
  });
}
