import { useEffect, useRef } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  deleteJSON,
  fetchJSON,
  patchJSON,
  postJSON,
  putJSON,
} from "@/lib/transport";
import { runtime } from "@/lib/runtime";
import {
  beginRuntimeTransition,
  endRuntimeTransition,
  failRuntimeTransition,
} from "@/lib/runtime-transition";
import { resetRememberedChatPaths } from "@/lib/chat-route-memory";
import { forceExistingGatewayReconnect, getGatewayClient } from "@/lib/gateway-client";
import { CONFIG_GC_TIME_MS } from "@/lib/query-client";
import {
  advanceProfileSwitchGeneration,
  isCurrentProfileGeneration,
  isExplicitProfileRouting,
} from "@/lib/session-profile";
import { flushUiStore, reloadUiStore } from "@/lib/ui-store";
import { isValidWebappProfileName, setWebappActiveProfile } from "@/lib/webapp-auth";
import { resetGatewaySessionsAtom } from "@/stores/chat";
import { assertCompatible, verifyBackendVersion } from "@/lib/version-check";
import {
  activeProfileAtom,
  managementProfileAtom,
  profileSwitchingAtom,
} from "@/stores/ui";
import { agentRosterKey, updateAgentMeta } from "@/hooks/use-agents";
import { botMetaOf, fetchRoster, type RosterProfile } from "@/lib/bots/roster";
import {
  ActiveProfileResponse,
  MutationOkResponse,
  ProfileCreateRequest,
  ProfileCreateResponse,
  ProfileDescribeAutoResponse,
  ProfileDescriptionUpdateResponse,
  ProfileModelUpdateResponse,
  ProfileSetupCommandResponse,
  ProfileSummary,
  ProfilesListResponse,
} from "@hermes/protocol";

export function useProfiles() {
  return useQuery<ProfileSummary[]>({
    queryKey: ["profiles"],
    queryFn: async ({ signal }) => {
      const r = await fetchJSON("/api/profiles", { signal }, ProfilesListResponse);
      return r.profiles;
    },
    // Profile list 不会经常变（用户主动 create/delete 后我们 invalidate），
    // 拉一次缓存 30 秒避免每次面板渲染都打一次后端
    staleTime: 30_000,
    gcTime: CONFIG_GC_TIME_MS,
  });
}

// active = sticky 默认（~/.hermes/active_profile）；current = 运行中 dashboard
// 实际绑定的档案。桌面端切换会自动重启 dashboard，二者一致；web/attached 模式
// 下 active 已改而 current 仍是旧档案，UI 据此显示「需重启」提示横幅。
export interface ActiveProfile {
  active: string;
  current: string;
}

export function useActiveProfile() {
  return useQuery<ActiveProfile>({
    queryKey: ["profile-active"],
    queryFn: ({ signal }) =>
      fetchJSON("/api/profiles/active", { signal }, ActiveProfileResponse),
    staleTime: 30_000,
    gcTime: CONFIG_GC_TIME_MS,
  });
}

export function useActiveProfileName(): string {
  return useAtomValue(activeProfileAtom);
}

// 「管理范围」：null = 跟随活跃档案。见 managementProfileAtom 的说明。
export function useManagementProfile(): string | null {
  return useAtomValue(managementProfileAtom);
}

export function useSetManagementProfile() {
  return useSetAtom(managementProfileAtom);
}

// 当前应被 scoped 数据（如技能页）使用的档案名：有管理范围时用它，否则用活跃档案。
export function useScopedProfileName(): string {
  const mgmt = useAtomValue(managementProfileAtom);
  const active = useAtomValue(activeProfileAtom);
  return mgmt ?? active;
}

// Bootstrap: 首次拉到后端 sticky default 后，把 atom 同步过去。
// atom 默认 "default"，只有在 atom 还是 "default" 而后端是别的时才覆盖；
// 用户主动切过的 profile（已写入 UI SQLite）不会被清。
//
// 桌面端启动时主进程已经把 currentProfile 通过 --hermes-current-profile
// arg 推到 __HERMES_RUNTIME__ 里——直接读它就够了，不需要走后端 query
// （而且桌面端的 dashboard 进程绑定的就是这个 profile，绕开 query 减少
// 一次启动 RTT）。Web 模式下走 query 路径。

export interface BootstrapDecision {
  /** 要把 atom 设成的 profile 名；null 表示保持不变。 */
  next: string | null;
  /** 本次是否已完成首次同步——调用方据此置 ref，之后不再覆盖。 */
  hydrated: boolean;
}

// 纯函数（导出供测试）：决定引导期「一次性 hydration」的目标。
//
// 关键点：这是 *一次性* 引导。`useActiveProfile`（/api/profiles/active，staleTime 30s）
// 在切换瞬间会短暂返回旧 profile；老逻辑每次 atom 变化都重跑，于是用户从其他档案切回
// default 时，刚 setActive("default") 又被过期的 query 值改回旧档案（#189/#195 根因）。
// 一旦 alreadyHydrated 为 true，这里一律返回 next=null——绝不回退用户的主动切换。
export function resolveBootstrapProfile(input: {
  alreadyHydrated: boolean;
  current: string;
  electronProfile: string | undefined;
  queryData: string | undefined;
  forceElectronProfile?: boolean;
}): BootstrapDecision {
  const { alreadyHydrated, current, electronProfile, queryData, forceElectronProfile = false } = input;
  // 首次同步完成后，运行期的 profile 切换由 useSetActiveProfile 全权负责。
  if (alreadyHydrated) return { next: null, hydrated: true };
  // 桌面端：主进程已同步把权威 profile 推进 __HERMES_RUNTIME__，启动即可得。
  if (electronProfile) {
    const next =
      forceElectronProfile && current !== electronProfile
        ? electronProfile
        : current === "default" && electronProfile !== "default"
          ? electronProfile
          : null;
    return { next, hydrated: true };
  }
  // Web：等后端 sticky 到达再决定；未到达则先不标记 hydrated，待下次重试。
  if (queryData === undefined) return { next: null, hydrated: false };
  const next = current === "default" && queryData !== "default" ? queryData : null;
  return { next, hydrated: true };
}

export function useBootstrapActiveProfile() {
  const setActive = useSetAtom(activeProfileAtom);
  const current = useAtomValue(activeProfileAtom);
  const electronProfile = runtime.getCurrentProfile();
  // On browser Webapp (`?profile=` / injected initial profile) and attached
  // native runtimes, the explicit URL/runtime profile must win over any
  // previously persisted non-default profile in localStorage (#19).
  const forceElectronProfile = runtime.isAttached() || runtime.isGatewayWebapp();
  const query = useActiveProfile();
  const hydratedRef = useRef(false);
  useEffect(() => {
    const decision = resolveBootstrapProfile({
      alreadyHydrated: hydratedRef.current,
      current,
      electronProfile,
      queryData: query.data?.active,
      forceElectronProfile,
    });
    if (decision.hydrated) hydratedRef.current = true;
    if (decision.next !== null) {
      setWebappActiveProfile(decision.next);
      setActive(decision.next);
    }
  }, [electronProfile, forceElectronProfile, query.data?.active, current, setActive]);
}

// 切 profile 时需要 invalidate 的 query keys——和下面在 hook 里加 profileId
// 的清单保持一致。改这里时记得同步改 use-config / use-soul / use-env /
// use-skills / use-mcp-servers / use-sessions / use-cron / use-analytics。
export const PROFILE_AWARE_QUERY_KEYS = [
  "config",
  "model-info",
  "model-options",
  "moa-config",
  "oauth-providers",
  "soul",
  "env",
  "skills",
  "mcp-servers",
  "mcp-servers-full",
  "mcp-catalog",
  "status",
  "sessions",
  "session",
  "session-messages",
  "sessions-search",
  "cron-jobs",
  "analytics",
  "im-onboarding",
  "messaging-platforms",
  "memory",
  "memory-pending",
  "memory-pending-summary",
  "memory-providers",
] as const;

// Mutation result distinguishes the two switching strategies for callers
// that want to render different UI (e.g. show restart hint vs. don't):
// - electron-restart: desktop main process owned the dashboard, killed +
//   respawned it with the new HERMES_HOME, switch is *live*. Renderer just
//   needs to invalidate caches and reconnect WS.
// - web-sticky: web mode (or desktop dev mode where dashboard is external),
//   only sticky was written. Caller should prompt user to restart hermes
//   manually.
export type SwitchProfileMode = "electron-restart" | "gateway-soft" | "web-sticky";
export interface SwitchProfileMutationResult {
  mode: SwitchProfileMode;
  profileName: string;
  switchGeneration?: number;
}

export function useSetActiveProfile() {
  const qc = useQueryClient();
  const resetGatewaySessions = useSetAtom(resetGatewaySessionsAtom);
  const setActive = useSetAtom(activeProfileAtom);
  const setManagement = useSetAtom(managementProfileAtom);
  const setSwitching = useSetAtom(profileSwitchingAtom);
  const mutateRef = useRef<((name: string) => void) | null>(null);

  const syncProfileCaches = async (name: string, expectedGeneration?: number) => {
    if (expectedGeneration !== undefined && !isCurrentProfileGeneration(expectedGeneration)) {
      return;
    }
    await reloadUiStore();
    if (expectedGeneration !== undefined && !isCurrentProfileGeneration(expectedGeneration)) {
      return;
    }
    resetRememberedChatPaths();
    // 1) 同步 atom：所有 queryKey 含 profileId 的 hook 会自动以新 key 抓数据
    setWebappActiveProfile(name);
    setActive(name);
    // 切换活跃档案后，旧的「管理范围」失去意义——清空，回到跟随活跃档案。
    setManagement(null);
    // 2) sticky 字段本身刷新
    qc.invalidateQueries({ queryKey: ["profile-active"] });
    // 3) profile-aware 业务 query 全部失效
    //    Electron 模式下 dashboard 已重启，refetch 真的会拿到新 profile 的
    //    数据；web 模式下 dashboard 仍绑旧 profile，refetch 拉到的还是旧值
    //    （但 cache key 已切换，重启 dashboard 后页面 reload 即生效）。
    for (const key of PROFILE_AWARE_QUERY_KEYS) {
      qc.invalidateQueries({ queryKey: [key] });
    }
  };

  const mutation = useMutation<SwitchProfileMutationResult, Error, string>({
    mutationFn: async (name: string) => {
      // Flush pending debounced UI store writes (drafts, preferences) to the
      // departing profile before switching `hermes_home` in Rust (#2).
      await flushUiStore().catch(() => {});
      // Prefer the desktop IPC path when available. On a unified Managed Gateway
      // (v1.1 M2), switch_profile persists the sticky profile in place with
      // `softSwitched: true` — same backend process, new profile-scoped renderer link.
      if (window.hermesDesktop?.switchProfile) {
        const expectSoft = isExplicitProfileRouting() || getGatewayClient().isCanonicalGateway;
        // Legacy dashboard restarts subprocess; cover UI with transition guard +
        // overlay until the new kernel is ready. Unified Managed Gateway soft
        // switches in place with zero restart or overlay.
        const transitionToken = expectSoft
          ? null
          : beginRuntimeTransition({
              kind: "profile-switch",
              targetName: name,
              overlayMode: "always",
              onRetry: () => mutateRef.current?.(name),
            });
        let transitionSettled = false;
        if (!expectSoft) {
          setSwitching({ active: true, targetName: name });
        }
        try {
          const result = await window.hermesDesktop.switchProfile({ name });
          if (result.ok && result.softSwitched) {
            const switchGeneration = advanceProfileSwitchGeneration();
            runtime.applySwitchProfileResult(result);
            // Rust retired the previous profile's cursor. Replace it before
            // profile-scoped reads can send on the obsolete socket.
            if (runtime.platform === "tauri") forceExistingGatewayReconnect("profile-switch");
            for (const key of PROFILE_AWARE_QUERY_KEYS) {
              void qc.cancelQueries({ queryKey: [key] });
            }
            // `onSuccess` invokes `syncProfileCaches(name, switchGeneration)` for `gateway-soft`.
            return { mode: "gateway-soft", profileName: name, switchGeneration };
          }
          if (result.ok || result.recoveredPreviousProfile) resetGatewaySessions();
          if (result.ok) {
            const switchGeneration = advanceProfileSwitchGeneration();
            runtime.applySwitchProfileResult(result);
            await verifyBackendVersion(result.apiBaseUrl, { connectionMode: runtime.getConnectionMode() });
            assertCompatible();
            forceExistingGatewayReconnect("profile-switch");
            await syncProfileCaches(name, switchGeneration);
            return { mode: "electron-restart", profileName: name, switchGeneration };
          }
          if (result.recoveredPreviousProfile) {
            forceExistingGatewayReconnect("profile-switch-recovery");
          }
          const message = result.error || "切换档案失败";
          if (transitionToken !== null && runtime.isBackendReady()) {
            failRuntimeTransition(transitionToken, {
              kind: "profile-switch",
              targetName: name,
              title: "切换档案失败",
              error: message,
              recoveredPreviousProfile: result.recoveredPreviousProfile,
              onRetry: () => mutateRef.current?.(name),
            });
            transitionSettled = true;
          }
          // recoveredPreviousProfile=true means dashboard rolled back, the
          // switch failed cleanly (config invalid, etc.). Surface as error.
          throw new Error(message);
        } catch (error) {
          if (transitionToken !== null && !transitionSettled && runtime.isBackendReady()) {
            failRuntimeTransition(transitionToken, {
              kind: "profile-switch",
              targetName: name,
              title: "切换档案失败",
              error: error instanceof Error ? error.message : String(error),
              onRetry: () => mutateRef.current?.(name),
            });
            transitionSettled = true;
          }
          throw error;
        } finally {
          if (!expectSoft) {
            setSwitching({ active: false });
          }
          if (transitionToken !== null && !transitionSettled) {
            endRuntimeTransition(transitionToken);
          }
        }
      }
      // Canonical multiplexed gateway serves all profiles without restarting;
      // native_http.py refuses POST /api/profiles/active (403), so switch locally.
      if (isExplicitProfileRouting() || getGatewayClient().isCanonicalGateway) {
        if (runtime.isGatewayWebapp() && !isValidWebappProfileName(name)) {
          throw new Error(`浏览器网页端不支持切换到档案「${name}」`);
        }
        const switchGeneration = advanceProfileSwitchGeneration();
        for (const key of PROFILE_AWARE_QUERY_KEYS) {
          void qc.cancelQueries({ queryKey: [key] });
        }
        return { mode: "gateway-soft", profileName: name, switchGeneration };
      }
      // Web / dev fallback: write sticky default and let the user restart.
      // 上游路由是 POST /api/profiles/active（旧代码误用 PUT 会 405）。
      await postJSON("/api/profiles/active", { name }, MutationOkResponse);
      return { mode: "web-sticky", profileName: name };
    },
    onSuccess: async (result, name) => {
      if (result.mode === "electron-restart") return;
      await syncProfileCaches(name, result.switchGeneration);
    },
  });

  mutateRef.current = (name: string) => mutation.mutate(name);
  return mutation;
}

export function useCreateProfile() {
  const qc = useQueryClient();
  return useMutation<ProfileCreateResponse, Error, ProfileCreateRequest>({
    mutationFn: (body: ProfileCreateRequest) =>
      postJSON("/api/profiles", body, ProfileCreateResponse),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["profiles"] });
    },
  });
}

export function managementProfileAfterDelete(
  current: string | null,
  deletedProfile: string,
): string | null {
  return current === deletedProfile ? null : current;
}

export function useDeleteProfile() {
  const qc = useQueryClient();
  const setManagement = useSetAtom(managementProfileAtom);
  return useMutation({
    mutationFn: (name: string) =>
      deleteJSON(
        `/api/profiles/${encodeURIComponent(name)}`,
        undefined,
        MutationOkResponse,
      ),
    onSuccess: (_response, deletedProfile) => {
      setManagement((current) => managementProfileAfterDelete(current, deletedProfile));
      qc.invalidateQueries({ queryKey: ["profiles"] });
    },
  });
}

// 以下编辑型 endpoint 都把 profile 名放在 URL path 里（/api/profiles/{name}/...），
// 对任意档案生效、无需切换 dashboard——所以「管理页」能就地编辑非当前档案。

const profilePath = (name: string, suffix = "") =>
  `/api/profiles/${encodeURIComponent(name)}${suffix}`;

export interface RenameProfileInput {
  name: string;
  newName: string;
}

export function useRenameProfile() {
  const qc = useQueryClient();
  return useMutation<MutationOkResponse, Error, RenameProfileInput>({
    mutationFn: ({ name, newName }) =>
      patchJSON(profilePath(name), { new_name: newName }, MutationOkResponse),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["profiles"] });
      // 重命名当前 sticky 档案时后端会同步改 active_profile。
      qc.invalidateQueries({ queryKey: ["profile-active"] });
    },
  });
}

export interface SetProfileModelInput {
  name: string;
  provider: string;
  model: string;
}

export function useSetProfileModel() {
  const qc = useQueryClient();
  return useMutation<ProfileModelUpdateResponse, Error, SetProfileModelInput>({
    mutationFn: async ({ name, provider, model }) => {
      const response = await putJSON(
        profilePath(name, "/model"),
        { provider, model },
        ProfileModelUpdateResponse,
      );
      // 若该档案带有 ui_meta['hermes-bots'].followDefaultModel === true，
      // 手动指定模型时同步置为 false，避免后续仍跟随默认档案覆盖。
      let roster = qc.getQueryData<RosterProfile[]>(agentRosterKey);
      if (!roster) {
        try {
          roster = await qc.fetchQuery({
            queryKey: agentRosterKey,
            queryFn: fetchRoster,
            staleTime: 5_000,
          });
        } catch {
          roster = undefined;
        }
      }
      const matched = roster?.find((row) => row.name === name);
      if (matched && botMetaOf(matched)?.followDefaultModel === true) {
        try {
          await updateAgentMeta(qc, name, { followDefaultModel: false });
        } catch {
          // 网关不可用或元数据冲突时不回滚已落盘的模型配置。
        }
      }
      return response;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["profiles"] });
      qc.invalidateQueries({ queryKey: agentRosterKey });
      // 改的若是当前档案，model 概览页也要刷新。
      qc.invalidateQueries({ queryKey: ["model-info"] });
    },
  });
}

export interface UpdateProfileDescriptionInput {
  name: string;
  description: string;
}

export function useUpdateProfileDescription() {
  const qc = useQueryClient();
  return useMutation<
    ProfileDescriptionUpdateResponse,
    Error,
    UpdateProfileDescriptionInput
  >({
    mutationFn: ({ name, description }) =>
      putJSON(
        profilePath(name, "/description"),
        { description },
        ProfileDescriptionUpdateResponse,
      ),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["profiles"] });
    },
  });
}

export interface DescribeProfileAutoInput {
  name: string;
  overwrite?: boolean;
}

export function useDescribeProfileAuto() {
  const qc = useQueryClient();
  return useMutation<ProfileDescribeAutoResponse, Error, DescribeProfileAutoInput>({
    mutationFn: ({ name, overwrite = false }) =>
      postJSON(
        profilePath(name, "/describe-auto"),
        { overwrite },
        ProfileDescribeAutoResponse,
      ),
    onSuccess: (result) => {
      // 仅生成成功才写库；失败时（ok:false）描述未变，无需失效。
      if (result.ok) qc.invalidateQueries({ queryKey: ["profiles"] });
    },
  });
}

// 「复制 CLI 命令」按需取一次（点击时），不进 query 缓存。
export function useProfileSetupCommand() {
  return useMutation<string, Error, string>({
    mutationFn: async (name: string) => {
      const r = await fetchJSON(
        profilePath(name, "/setup-command"),
        undefined,
        ProfileSetupCommandResponse,
      );
      return r.command;
    },
  });
}
