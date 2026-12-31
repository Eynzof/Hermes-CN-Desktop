import { useEffect, useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ConfirmDialogSpec } from "@/components/ui/confirm-dialog";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { runtime } from "@/lib/runtime";
import { useOptionalConfirm } from "@/lib/use-confirm";
import {
  getProfileSwitchGeneration,
  isCurrentProfileGeneration,
  withProfileQuery,
} from "@/lib/session-profile";
import { fetchJSON, postJSON, raceAbort } from "@/lib/transport";
import { formatOperationError } from "@/lib/error-normalizer";
import { localizeMessagingTestResult } from "@/lib/messaging-test-copy";
import type { ImOnboardingPlatform } from "@/lib/im-onboarding-diagnostics";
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
  StatusResponse,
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

const REMOTE_IM_BLOCKED_MSG =
  "当前连接的是远程 Hermes，桌面端消息接入向导仅管理本机配置。请直接在远程主机操作，或切回本机内置内核。";

export function useImOnboardingState(platform: ImPlatform) {
  const profile = useActiveProfileName();
  return useQuery<ImOnboardingStateResult>({
    queryKey: ["im-onboarding", platform, profile],
    queryFn: ({ signal }) => raceAbort(requireDesktop().imOnboardingState!({ platform }), signal),
    enabled: typeof window !== "undefined" && Boolean(window.hermesDesktop?.imOnboardingState) && !runtime.isRemote(),
    staleTime: 10_000,
  });
}

export function useBeginImOnboarding() {
  return useMutation<ImOnboardingBeginResult, Error, ImOnboardingBeginInput>({
    mutationFn: async (input) => {
      if (runtime.isRemote()) throw new Error(REMOTE_IM_BLOCKED_MSG);
      return requireDesktop().imOnboardingBegin!(input);
    },
  });
}

export function usePollImOnboarding() {
  return useMutation<ImOnboardingPollResult, Error, ImOnboardingPollInput>({
    mutationFn: (input) => requireDesktop().imOnboardingPoll!(input),
  });
}

/**
 * Queries desktop background turns and (when needed) prompts the user whether to restart
 * the managed gateway. Exposed so multi-step onboarding flows (like Weixin replacement) can
 * resolve the prompt BEFORE final fresh boundary reads and before any pause/write side effects.
 */
export async function resolveManagedRestartDecision(
  originatingGen: number,
  restartRequested: boolean,
  confirmFn?: (spec: ConfirmDialogSpec) => Promise<boolean>,
): Promise<boolean> {
  if (!restartRequested) return false;
  const api = typeof window !== "undefined" ? window.hermesDesktop : undefined;
  if (
    !api ||
    !runtime.isNativeGateway() ||
    runtime.getConnectionMode() !== "managed" ||
    typeof api.backgroundStatus !== "function"
  ) {
    return true;
  }
  let activeTurns: number | null = 0;
  try {
    const snapshot = await api.backgroundStatus();
    activeTurns =
      snapshot?.activeTurnsUnknown === true || typeof snapshot?.activeTurns !== "number"
        ? null
        : snapshot.activeTurns;
  } catch {
    activeTurns = null;
  }
  if (!isCurrentProfileGeneration(originatingGen)) {
    throw new Error("还没有保存：当前档案已经换了。请切回开始接入时的档案，再点一次保存。");
  }
  let shouldRestart = true;
  if (activeTurns === null || activeTurns > 0) {
    if (confirmFn) {
      const body = activeTurns === null
        ? "无法确认是否有进行中的桌面、浏览器或消息平台任务。选择「保存并重启」会立即重启网关并可能中断当前回复；选择「仅保存配置」将稍后手动重启。"
        : `当前有 ${activeTurns} 个活跃对话或消息平台任务正在执行，立即重启网关会中断当前回复。选择「保存并重启」会立即重启；选择「仅保存配置」将稍后手动重启。`;
      const confirmed = await confirmFn({
        title: "确认重启网关",
        body,
        confirmLabel: "保存并重启",
        cancelLabel: "仅保存配置",
        danger: true,
      });
      if (!confirmed) shouldRestart = false;
    } else if (typeof window.confirm === "function") {
      const prompt = activeTurns === null
        ? "无法确认是否有进行中的桌面、浏览器或消息平台任务。点击「确定」立即保存并重启网关，点击「取消」仅保存配置（稍后手动重启）。"
        : `当前有 ${activeTurns} 个活跃对话或消息平台任务正在执行，立即重启网关会中断当前回复。点击「确定」保存并重启，点击「取消」仅保存配置（稍后手动重启）。`;
      if (!window.confirm(prompt)) {
        shouldRestart = false;
      }
    }
  }
  if (!isCurrentProfileGeneration(originatingGen)) {
    throw new Error("还没有保存：当前档案已经换了。请切回开始接入时的档案，再点一次保存。");
  }
  return shouldRestart;
}

export function useApplyImOnboarding(
  platform: ImPlatform,
  options?: { skipRestartPrompt?: boolean },
) {
  const qc = useQueryClient();
  const activeProfile = useActiveProfileName();
  const confirmApi = useOptionalConfirm();
  return useMutation<ImOnboardingApplyResult, Error, ImOnboardingApplyInput>({
    mutationFn: async (input) => {
      if (runtime.isRemote()) throw new Error(REMOTE_IM_BLOCKED_MSG);
      const api = requireDesktop();
      const originatingGen = getProfileSwitchGeneration();
      let originatingHome = input.expectedHermesHome?.trim() || undefined;
      if (!originatingHome) {
        originatingHome =
          qc.getQueryData<ImOnboardingStateResult>(["im-onboarding", platform, activeProfile])
            ?.hermesHome?.trim() || undefined;
      }
      if (!originatingHome) {
        const stateSnapshot = await api.imOnboardingState!({ platform });
        if (!isCurrentProfileGeneration(originatingGen)) {
          throw new Error("还没有保存：当前档案已经换了。请切回开始接入时的档案，再点一次保存。");
        }
        originatingHome = stateSnapshot?.hermesHome?.trim() || undefined;
      }
      let effectiveInput: ImOnboardingApplyInput = originatingHome && !input.expectedHermesHome
        ? { ...input, expectedHermesHome: originatingHome }
        : input;
      if (!options?.skipRestartPrompt && input.restartGateway) {
        const shouldRestart = await resolveManagedRestartDecision(
          originatingGen,
          true,
          confirmApi?.confirm,
        );
        if (!shouldRestart) {
          effectiveInput = { ...effectiveInput, restartGateway: false };
        }
      }
      if (!isCurrentProfileGeneration(originatingGen)) {
        throw new Error("还没有保存：当前档案已经换了。请切回开始接入时的档案，再点一次保存。");
      }
      return api.imOnboardingApply!(effectiveInput);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["im-onboarding", platform] });
      qc.invalidateQueries({ queryKey: ["messaging-platforms"] });
      qc.invalidateQueries({ queryKey: ["env"] });
      qc.invalidateQueries({ queryKey: ["status"] });
    },
  });
}

export function messagingPlatformsQueryKey(profile: string) {
  return ["messaging-platforms", profile] as const;
}

async function fetchMessagingPlatforms(
  profile: string,
  signal?: AbortSignal,
): Promise<MessagingPlatformInfo[]> {
  const result = await fetchJSON(
    withProfileQuery("/api/messaging/platforms", profile),
    { signal },
    MessagingPlatformsResponse,
  );
  return result.platforms;
}

function messagingGatewayPhase(
  info: MessagingPlatformInfo | null | undefined,
): "stopped" | "running" | null {
  if (!info) return null;
  if (info.state === "gateway_stopped" || info.gateway_running === false) return "stopped";
  if (info.gateway_running === true) return "running";
  if (info.state === "connected" || info.state === "running" || info.state === "online") {
    return "running";
  }
  return null;
}

export function useMessagingPlatforms() {
  const profile = useActiveProfileName();
  return useQuery<MessagingPlatformInfo[]>({
    queryKey: messagingPlatformsQueryKey(profile),
    queryFn: ({ signal }) => fetchMessagingPlatforms(profile, signal),
    staleTime: 10_000,
    retry: false,
  });
}

export function useMessagingPlatform(platform: ImOnboardingPlatform) {
  const qc = useQueryClient();
  const profile = useActiveProfileName();
  const query = useQuery<MessagingPlatformInfo[], Error, MessagingPlatformInfo | null>({
    queryKey: messagingPlatformsQueryKey(profile),
    queryFn: ({ signal }) => fetchMessagingPlatforms(profile, signal),
    select: (platforms) => platforms.find((item) => item.id === platform) ?? null,
    staleTime: 10_000,
    refetchInterval: 15_000,
  });
  const data = query.isError ? null : query.data;
  const gatewayPhase = messagingGatewayPhase(data);
  const prevPhaseRef = useRef<{ profile: string; phase: "stopped" | "running" | null }>({
    profile,
    phase: null,
  });

  useEffect(() => {
    const prev = prevPhaseRef.current;
    if (prev.profile !== profile) {
      prevPhaseRef.current = { profile, phase: gatewayPhase };
      return;
    }
    if (gatewayPhase === prev.phase) return;
    const wasKnown = prev.phase !== null;
    prevPhaseRef.current = { profile, phase: gatewayPhase };
    if (!gatewayPhase) return;
    if (wasKnown) {
      void qc.invalidateQueries({ queryKey: ["status"] });
      void qc.invalidateQueries({ queryKey: ["background-service"] });
      return;
    }
    if (gatewayPhase === "stopped") {
      const cachedStatus = qc.getQueryData<StatusResponse>(["status", profile]);
      const cachedBg = qc.getQueryData<{ gateway?: { running?: boolean } }>([
        "background-service",
      ]);
      if (cachedStatus?.gateway_running === true || cachedBg?.gateway?.running === true) {
        void qc.invalidateQueries({ queryKey: ["status"] });
        void qc.invalidateQueries({ queryKey: ["background-service"] });
      }
    }
  }, [gatewayPhase, profile, qc]);

  return {
    ...query,
    // 旧版 runtime 可能还没有官方消息平台接口。接入向导仍然可以用
    // /api/status 和桌面端扫码命令完成主流程，所以错误时降级为 null。
    data,
  };
}

/** cn.5 起的内核才认扫码人的员工号、才能如实报告连接状态；它的钉钉插件多了这个配置项。 */
const DINGTALK_REQUIRED_KEY = "DINGTALK_DM_POLICY";
/** cn.14 补丁后企业微信插件才把 WECOM_SECRET 标为 required=true；旧内核 cn.13 中为 false。 */
const WECOM_REQUIRED_KEY = "WECOM_SECRET";
/** cn.14 补丁（P-185）后 QQ 插件才在 env_vars 暴露 QQ_DM_POLICY；旧内核 cn.13 中无此键。 */
const QQBOT_REQUIRED_KEY = "QQ_DM_POLICY";
/** 内置 Telegram 插件打包完整时，platforms 返回 telegram 且声明必填 TELEGRAM_BOT_TOKEN。 */
const TELEGRAM_REQUIRED_KEY = "TELEGRAM_BOT_TOKEN";

export interface ImPlatformCapabilities {
  dingtalk: boolean;
  wecom: boolean;
  qqbot: boolean;
  telegram: boolean;
}

const UNSUPPORTED_CAPABILITIES: ImPlatformCapabilities = {
  dingtalk: false,
  wecom: false,
  qqbot: false,
  telegram: false,
};

export function kernelSupportsDingtalk(platforms: readonly MessagingPlatformInfo[]): boolean {
  return platforms.some(
    (item) => item.id === "dingtalk" && item.env_vars.some((field) => field.key === DINGTALK_REQUIRED_KEY),
  );
}

export function kernelSupportsWecom(platforms: readonly MessagingPlatformInfo[]): boolean {
  return platforms.some(
    (item) =>
      item.id === "wecom" &&
      item.env_vars.some((field) => field.key === WECOM_REQUIRED_KEY && field.required === true),
  );
}

export function kernelSupportsQqbot(platforms: readonly MessagingPlatformInfo[]): boolean {
  return platforms.some(
    (item) => item.id === "qqbot" && item.env_vars.some((field) => field.key === QQBOT_REQUIRED_KEY),
  );
}

export function kernelSupportsTelegram(platforms: readonly MessagingPlatformInfo[]): boolean {
  return platforms.some(
    (item) =>
      item.id === "telegram" &&
      item.env_vars.some((field) => field.key === TELEGRAM_REQUIRED_KEY && field.required === true),
  );
}

export function detectImPlatformCapabilities(
  platforms: readonly MessagingPlatformInfo[],
): ImPlatformCapabilities {
  return {
    dingtalk: kernelSupportsDingtalk(platforms),
    wecom: kernelSupportsWecom(platforms),
    qqbot: kernelSupportsQqbot(platforms),
    telegram: kernelSupportsTelegram(platforms),
  };
}

/**
 * 当前内核支持哪些需要新内核配合的 IM 接入页（单次 GET /api/messaging/platforms 共享缓存）。
 * `undefined` = 还没读到；读不到时按均不支持处理，不误露入口。
 */
export function useImPlatformCapabilities(): ImPlatformCapabilities | undefined {
  const profile = useActiveProfileName();
  const query = useQuery<MessagingPlatformInfo[], Error, ImPlatformCapabilities>({
    queryKey: messagingPlatformsQueryKey(profile),
    queryFn: ({ signal }) => fetchMessagingPlatforms(profile, signal),
    select: detectImPlatformCapabilities,
    staleTime: 60_000,
  });
  return query.data ?? (query.isError ? UNSUPPORTED_CAPABILITIES : undefined);
}

/** 当前内核能不能用钉钉接入。`undefined` = 还没读到；读不到时按不能用处理，不显示入口。 */
export function useDingtalkSupported(): boolean | undefined {
  return useImPlatformCapabilities()?.dingtalk;
}

/** 当前内核能不能用企业微信接入。`undefined` = 还没读到；旧内核中 WECOM_SECRET.required=false 时返回 false。 */
export function useWecomSupported(): boolean | undefined {
  return useImPlatformCapabilities()?.wecom;
}

/** 当前内核能不能用 QQ 接入。`undefined` = 还没读到；旧内核缺少 QQ_DM_POLICY 时返回 false。 */
export function useQqbotSupported(): boolean | undefined {
  return useImPlatformCapabilities()?.qqbot;
}

/** 当前内核能不能用 Telegram 接入。`undefined` = 还没读到；旧内核未暴露 telegram 平台及必填 Token 时返回 false。 */
export function useTelegramSupported(): boolean | undefined {
  return useImPlatformCapabilities()?.telegram;
}

export function useTestMessagingPlatform(platform: ImOnboardingPlatform) {
  const qc = useQueryClient();
  const profile = useActiveProfileName();
  return useMutation<MessagingPlatformTestResponseType, Error, void>({
    mutationFn: async () => {
      try {
        const raw = await postJSON(
          withProfileQuery(`/api/messaging/platforms/${encodeURIComponent(platform)}/test`, profile),
          {},
          MessagingPlatformTestResponse,
        );
        return localizeMessagingTestResult(platform, raw);
      } catch (error) {
        return MessagingPlatformTestResponse.parse({
          ok: false,
          state: null,
          message: formatOperationError(error, "测试连接"),
        });
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["messaging-platforms"] });
      qc.invalidateQueries({ queryKey: ["status"] });
    },
  });
}
