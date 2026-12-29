import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import type { QueryClient } from "@tanstack/react-query";
import {
  isFenceAbortError,
  isWriteFenceValid,
  type HomeChannelWriteFence,
} from "@/hooks/use-home-channel";
import { isHomeChannelUnsupportedError, parseHomeChannelError } from "@/lib/home-channel";
import { fetchFreshWeixinBoundaryState } from "@/lib/weixin-boundary-fetch";
import {
  clearWeixinPendingCleanup,
  clearWeixinPendingRestore,
  decideWeixinClearHomeRetry,
  decideWeixinEnableRetry,
  isWeixinRetryStillOwned,
  type WeixinEnableRetryState,
  type WeixinHomeClearRecovery,
} from "@/lib/weixin-onboarding-replacement";
import { textFromError } from "./shared";

export interface WeixinRetryDeps {
  qc: QueryClient;
  activeProfile: string;
  isRemote: boolean;
  transitioning: boolean;
  mountedRef: MutableRefObject<boolean>;
  observedHome: string | undefined;
  currentAccountFp: string | null;
  homeClearRecovery: WeixinHomeClearRecovery | null;
  enableError: WeixinEnableRetryState | null;
  setTransitioning: Dispatch<SetStateAction<boolean>>;
  setPauseError: Dispatch<SetStateAction<string | null>>;
  setHomeClearRecovery: Dispatch<SetStateAction<WeixinHomeClearRecovery | null>>;
  setEnableError: Dispatch<SetStateAction<WeixinEnableRetryState | null>>;
  clearHomeMutateAsync: (input: {
    platform: string;
    profile?: string;
    fence?: HomeChannelWriteFence;
  }) => Promise<unknown>;
  enableMutateAsync: (input: {
    profile?: string;
    fence?: HomeChannelWriteFence;
    enabled?: boolean;
  }) => Promise<unknown>;
}

export async function runWeixinClearHomeRetry(deps: WeixinRetryDeps): Promise<void> {
  if (!deps.homeClearRecovery || deps.isRemote || deps.transitioning) return;
  if (!isWeixinRetryStillOwned(deps.homeClearRecovery, deps.observedHome, deps.currentAccountFp)) {
    deps.setHomeClearRecovery(null);
    return;
  }
  const recovery = deps.homeClearRecovery;
  const { fence: originFence, profile: targetProfile } = recovery;
  deps.setPauseError(null);
  deps.setTransitioning(true);
  try {
    const fresh = await fetchFreshWeixinBoundaryState(deps.qc, {
      activeProfile: deps.activeProfile,
      targetProfile,
    });
    if (!isWriteFenceValid(originFence)) {
      if (deps.mountedRef.current) deps.setHomeClearRecovery(null);
      return;
    }
    const decision = decideWeixinClearHomeRetry(recovery, fresh);
    if (decision.action === "abort_stale") {
      clearWeixinPendingCleanup(originFence.connectionScope, targetProfile);
      deps.setHomeClearRecovery(null);
      deps.setPauseError(decision.reason);
      return;
    }
    if (decision.action === "abort_unverified") {
      deps.setHomeClearRecovery({ ...recovery, message: decision.message });
      return;
    }
    if (decision.action === "delete_then_enable") {
      try {
        await deps.clearHomeMutateAsync({
          platform: "weixin",
          profile: targetProfile,
          fence: originFence,
        });
      } catch (error) {
        if (isFenceAbortError(error) || !isWriteFenceValid(originFence)) {
          if (deps.mountedRef.current) deps.setHomeClearRecovery(null);
          return;
        }
        const unsupported = isHomeChannelUnsupportedError(error);
        const message = unsupported
          ? "当前内核仍暂不支持通过接口清空旧机器人的 YAML Home 频道绑定，新账号继续保持未启用状态；升级内核或手动移除旧 Home 后再点重试。"
          : `清空旧机器人 Home 频道仍未成功（${parseHomeChannelError(error).message}），新账号继续保持未启用状态。`;
        deps.setHomeClearRecovery({ ...recovery, unsupported, message });
        return;
      }
      if (!isWriteFenceValid(originFence)) return;
      // Re-verify account ownership right before enabling after DELETE round-trip.
      const preEnableState = await window.hermesDesktop
        ?.imOnboardingState?.({ platform: "weixin" })
        .catch(() => null);
      if (!isWriteFenceValid(originFence)) return;
      const preEnableFp = preEnableState?.configured.WEIXIN_ACCOUNT_ID?.fingerprint ?? null;
      if (
        !preEnableState ||
        (recovery.hermesHome && preEnableState.hermesHome && preEnableState.hermesHome !== recovery.hermesHome) ||
        (recovery.accountFingerprint && preEnableFp !== recovery.accountFingerprint)
      ) {
        clearWeixinPendingCleanup(originFence.connectionScope, targetProfile);
        deps.setHomeClearRecovery(null);
        deps.setPauseError("清理期间当前档案的微信账号已变化，已自动中止重新启用。");
        return;
      }
    }

    clearWeixinPendingCleanup(originFence.connectionScope, targetProfile);
    deps.setHomeClearRecovery(null);
    try {
      await deps.enableMutateAsync({
        profile: targetProfile,
        fence: originFence,
        enabled: true,
      });
      if (isWriteFenceValid(originFence)) deps.setEnableError(null);
    } catch (error) {
      if (isFenceAbortError(error) || !isWriteFenceValid(originFence)) return;
      deps.setEnableError({
        kind: "enable",
        profile: recovery.profile,
        hermesHome: recovery.hermesHome,
        accountFingerprint: recovery.accountFingerprint,
        previousAccountFingerprint: recovery.previousAccountFingerprint,
        accountSynced: true,
        fence: originFence,
        message: textFromError(error) ?? "重新启用微信失败",
      });
    }
  } finally {
    if (deps.mountedRef.current) deps.setTransitioning(false);
  }
}

export async function runWeixinEnableRetry(deps: WeixinRetryDeps): Promise<void> {
  if (!deps.enableError || deps.isRemote || deps.transitioning) return;
  if (!isWeixinRetryStillOwned(deps.enableError, deps.observedHome, deps.currentAccountFp)) {
    deps.setEnableError(null);
    return;
  }
  const targetError = deps.enableError;
  const { fence: originFence, profile: targetProfile } = targetError;
  deps.setPauseError(null);
  deps.setTransitioning(true);
  try {
    const fresh = await fetchFreshWeixinBoundaryState(deps.qc, {
      activeProfile: deps.activeProfile,
      targetProfile,
    });
    if (!isWriteFenceValid(originFence)) {
      if (deps.mountedRef.current) deps.setEnableError(null);
      return;
    }
    const decision = decideWeixinEnableRetry(targetError, fresh);
    if (decision.action === "abort_stale") {
      if (targetError.kind === "restore") {
        clearWeixinPendingRestore(originFence.connectionScope, targetProfile);
      }
      deps.setEnableError(null);
      deps.setPauseError(decision.reason);
      return;
    }
    if (decision.action === "abort_unverified") {
      deps.setEnableError({ ...targetError, message: decision.message });
      return;
    }
    try {
      await deps.enableMutateAsync({
        profile: targetProfile,
        fence: originFence,
        enabled: true,
      });
      if (targetError.kind === "restore") {
        clearWeixinPendingRestore(originFence.connectionScope, targetProfile);
      }
      if (isWriteFenceValid(originFence)) deps.setEnableError(null);
    } catch (error) {
      if (isFenceAbortError(error) || !isWriteFenceValid(originFence)) {
        if (deps.mountedRef.current) deps.setEnableError(null);
        return;
      }
      deps.setEnableError({
        ...targetError,
        message: textFromError(error) ?? "重新启用微信失败",
      });
    }
  } finally {
    if (deps.mountedRef.current) deps.setTransitioning(false);
  }
}
