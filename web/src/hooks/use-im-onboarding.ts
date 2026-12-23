import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { fetchJSON, postJSON, raceAbort } from "@/lib/transport";
import type {
  ImOnboardingApplyInput,
  ImOnboardingApplyResult,
  ImOnboardingBeginInput,
  ImOnboardingBeginResult,
  ImOnboardingPollInput,
  ImOnboardingPollResult,
  ImOnboardingStateResult,
  ImPlatform,
  MessagingPlatformInfo,
  MessagingPlatformTestResponse as MessagingPlatformTestResponseType,
} from "@hermes/protocol";
import {
  MessagingPlatformTestResponse,
  MessagingPlatformsResponse,
} from "@hermes/protocol";

function requireDesktop() {
  const api = window.hermesDesktop;
  if (!api?.imOnboardingState || !api.imOnboardingBegin || !api.imOnboardingPoll || !api.imOnboardingApply) {
    throw new Error("消息平台接入需要在 Hermes 桌面端中使用。");
  }
  return api;
}

export function useImOnboardingState(platform: ImPlatform) {
  const profile = useActiveProfileName();
  return useQuery<ImOnboardingStateResult>({
    queryKey: ["im-onboarding", platform, profile],
    queryFn: ({ signal }) => raceAbort(requireDesktop().imOnboardingState!({ platform }), signal),
    enabled: typeof window !== "undefined" && Boolean(window.hermesDesktop?.imOnboardingState),
    staleTime: 10_000,
  });
}

export function useBeginImOnboarding() {
  return useMutation<ImOnboardingBeginResult, Error, ImOnboardingBeginInput>({
    mutationFn: (input) => requireDesktop().imOnboardingBegin!(input),
  });
}

export function usePollImOnboarding() {
  return useMutation<ImOnboardingPollResult, Error, ImOnboardingPollInput>({
    mutationFn: (input) => requireDesktop().imOnboardingPoll!(input),
  });
}

export function useApplyImOnboarding(platform: ImPlatform) {
  const qc = useQueryClient();
  return useMutation<ImOnboardingApplyResult, Error, ImOnboardingApplyInput>({
    mutationFn: (input) => requireDesktop().imOnboardingApply!(input),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["im-onboarding", platform] });
      qc.invalidateQueries({ queryKey: ["messaging-platform", platform] });
      qc.invalidateQueries({ queryKey: ["messaging-platforms"] });
      qc.invalidateQueries({ queryKey: ["env"] });
      qc.invalidateQueries({ queryKey: ["status"] });
    },
  });
}

function messageFromError(error: unknown): string {
  return error instanceof Error ? error.message : String(error || "未知错误");
}

export function useMessagingPlatform(platform: ImPlatform) {
  const profile = useActiveProfileName();
  return useQuery<MessagingPlatformInfo | null>({
    queryKey: ["messaging-platform", platform, profile],
    queryFn: async ({ signal }) => {
      try {
        const result = await fetchJSON("/api/messaging/platforms", { signal }, MessagingPlatformsResponse);
        return result.platforms.find((item) => item.id === platform) ?? null;
      } catch {
        // 旧版 runtime 可能还没有官方消息平台接口。接入向导仍然可以用
        // /api/status 和桌面端扫码命令完成主流程，所以这里降级为 null。
        return null;
      }
    },
    staleTime: 10_000,
    refetchInterval: 15_000,
  });
}

/** cn.5 起的内核才认扫码人的员工号、才能如实报告连接状态；它的钉钉插件多了这个配置项。 */
const DINGTALK_REQUIRED_KEY = "DINGTALK_DM_POLICY";

export function kernelSupportsDingtalk(platforms: readonly MessagingPlatformInfo[]): boolean {
  return platforms.some(
    (item) => item.id === "dingtalk" && item.env_vars.some((field) => field.key === DINGTALK_REQUIRED_KEY),
  );
}

/** 当前内核能不能用钉钉接入。`undefined` = 还没读到；读不到时按不能用处理，不显示入口。 */
export function useDingtalkSupported(): boolean | undefined {
  const profile = useActiveProfileName();
  const query = useQuery<boolean>({
    queryKey: ["messaging-platforms", "dingtalk-supported", profile],
    queryFn: async ({ signal }) =>
      kernelSupportsDingtalk((await fetchJSON("/api/messaging/platforms", { signal }, MessagingPlatformsResponse)).platforms),
    staleTime: 60_000,
  });
  return query.data ?? (query.isError ? false : undefined);
}

export function useTestMessagingPlatform(platform: ImPlatform) {
  const qc = useQueryClient();
  return useMutation<MessagingPlatformTestResponseType, Error, void>({
    mutationFn: async () => {
      try {
        return await postJSON(
          `/api/messaging/platforms/${encodeURIComponent(platform)}/test`,
          {},
          MessagingPlatformTestResponse,
        );
      } catch (error) {
        return MessagingPlatformTestResponse.parse({
          ok: false,
          state: null,
          message: `当前内核暂不支持官方检测：${messageFromError(error)}`,
        });
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["messaging-platform", platform] });
      qc.invalidateQueries({ queryKey: ["status"] });
    },
  });
}
