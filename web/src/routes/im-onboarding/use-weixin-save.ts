import { useEffect, useState, type MutableRefObject } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type {
  ImOnboardingApplyInput,
  ImOnboardingApplyResult,
  ImOnboardingPollResult,
  ImOnboardingStateResult,
  ImRedactedValue,
  MessagingPlatformInfo,
} from "@hermes/protocol";
import {
  captureHomeChannelWriteFence,
  isFenceAbortError,
  isWriteFenceValid,
  type HomeChannelWriteFence,
} from "@/hooks/use-home-channel";
import { isHomeChannelUnsupportedError, parseHomeChannelError } from "@/lib/home-channel";
import { runtime } from "@/lib/runtime";
import { fetchFreshWeixinBoundaryState } from "@/lib/weixin-boundary-fetch";
import {
  canonicalShortFingerprint,
  clearWeixinPendingCleanup,
  clearWeixinPendingRestore,
  decideWeixinClearHomeRetry,
  decideWeixinEnableRetry,
  DEFAULT_INTERRUPTED_CLEANUP_MESSAGE,
  DEFAULT_INTERRUPTED_RESTORE_MESSAGE,
  evaluatePersistedWeixinCleanup,
  evaluatePersistedWeixinRestore,
  extractWeixinHomeIdentity,
  isWeixinRetryStillOwned,
  loadWeixinPendingCleanup,
  loadWeixinPendingRestore,
  resolveWeixinReplacementPlan,
  saveWeixinPendingCleanup,
  saveWeixinPendingRestore,
  type WeixinEnableRetryState,
  type WeixinHomeClearRecovery,
} from "@/lib/weixin-onboarding-replacement";
import { textFromError } from "./shared";

interface UseWeixinSaveControllerInput {
  activeProfile: string;
  connectionScope: string;
  mountedRef: MutableRefObject<boolean>;
  observedHome: string | undefined;
  stateData: ImOnboardingStateResult | undefined;
  configured: Record<string, ImRedactedValue>;
  platformInfo: MessagingPlatformInfo | null | undefined;
  platformQueryIsError: boolean;
  platformQueryIsPending: boolean;
  initialReadsReady: boolean;
  hasPartialManualCredentials: boolean;
  manualValidationError: string | null;
  useQrCredentials: boolean;
  useManualCredentials: boolean;
  useSavedCredentials: boolean;
  trimmedAccountId: string;
  trimmedToken: string;
  baseUrl: string;
  flowId: string | undefined;
  flowHomeRef: MutableRefObject<string | undefined>;
  credential: ImOnboardingPollResult["credentialSummary"] | undefined;
  buildSettings: (opts: { useSaved: boolean }) => Record<string, string>;
  applyMutateAsync: (input: ImOnboardingApplyInput) => Promise<ImOnboardingApplyResult>;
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
  onApplied: (result: ImOnboardingApplyResult, meta: {
    submittedFlowId?: string;
    supersededQrFlowId?: string;
    useManualCredentials: boolean;
  }) => void;
}

export function useWeixinSaveController(input: UseWeixinSaveControllerInput) {
  const qc = useQueryClient();
  const [transitioning, setTransitioning] = useState(false);
  const [pauseError, setPauseError] = useState<string | null>(null);
  const [homeClearRecovery, setHomeClearRecovery] = useState<WeixinHomeClearRecovery | null>(null);
  const [enableError, setEnableError] = useState<WeixinEnableRetryState | null>(null);

  const currentAccountFp = input.configured.WEIXIN_ACCOUNT_ID?.fingerprint ?? null;
  const currentProfileName = input.stateData?.currentProfile ?? input.activeProfile;
  const isRemote = runtime.isRemote();

  // Hydrate unfinished replacement cleanup or interrupted restore from localStorage after remount/restart.
  useEffect(() => {
    if (
      transitioning ||
      isRemote ||
      !input.stateData ||
      input.platformQueryIsPending
    ) {
      return;
    }
    const platformInfoAvailable = !input.platformQueryIsError && Boolean(input.platformInfo);
    const currentHomeIdentity = extractWeixinHomeIdentity({
      platformInfo: input.platformInfo,
      configuredEnvHome: input.configured.WEIXIN_HOME_CHANNEL,
    });

    if (!homeClearRecovery) {
      const persisted = loadWeixinPendingCleanup(input.connectionScope, currentProfileName);
      if (persisted) {
        const resolution = evaluatePersistedWeixinCleanup({
          record: persisted,
          connectionScope: input.connectionScope,
          connectionMode: runtime.getConnectionMode(),
          profile: currentProfileName,
          observedHome: input.observedHome,
          currentAccountFingerprint: currentAccountFp,
          platformInfo: input.platformInfo,
          platformInfoAvailable,
          currentHomeIdentity,
        });
        if (resolution.status === "stale") {
          clearWeixinPendingCleanup(input.connectionScope, currentProfileName);
        } else if (resolution.status === "active") {
          if (!persisted.targetAccountFingerprint && resolution.resolvedAccountFingerprint) {
            saveWeixinPendingCleanup({
              ...persisted,
              targetAccountFingerprint: resolution.resolvedAccountFingerprint,
              updatedAt: Date.now(),
            });
          }
          setHomeClearRecovery({
            profile: currentProfileName,
            hermesHome: input.observedHome ?? persisted.hermesHome,
            accountFingerprint: resolution.resolvedAccountFingerprint,
            previousAccountFingerprint: persisted.previousAccountFingerprint,
            accountSynced: Boolean(resolution.resolvedAccountFingerprint),
            staleHomeIdentity: persisted.staleHomeIdentity,
            unsupported: persisted.unsupported,
            message: persisted.message,
            fence: captureHomeChannelWriteFence(() => input.mountedRef.current),
          });
        }
      }
    }

    if (!enableError) {
      const persistedRestore = loadWeixinPendingRestore(input.connectionScope, currentProfileName);
      if (persistedRestore) {
        const status = evaluatePersistedWeixinRestore({
          record: persistedRestore,
          connectionScope: input.connectionScope,
          connectionMode: runtime.getConnectionMode(),
          profile: currentProfileName,
          observedHome: input.observedHome,
          currentAccountFingerprint: currentAccountFp,
          platformInfo: input.platformInfo,
          platformInfoAvailable,
        });
        if (status === "stale") {
          clearWeixinPendingRestore(input.connectionScope, currentProfileName);
        } else if (status === "active") {
          setEnableError({
            kind: "restore",
            profile: currentProfileName,
            hermesHome: input.observedHome ?? persistedRestore.hermesHome,
            accountFingerprint: persistedRestore.accountFingerprint,
            previousAccountFingerprint: persistedRestore.accountFingerprint,
            accountSynced: true,
            fence: captureHomeChannelWriteFence(() => input.mountedRef.current),
            message: persistedRestore.message,
          });
        }
      }
    }
  }, [
    currentAccountFp,
    currentProfileName,
    enableError,
    homeClearRecovery,
    input.configured.WEIXIN_HOME_CHANNEL,
    input.connectionScope,
    input.mountedRef,
    input.observedHome,
    input.platformInfo,
    input.platformQueryIsError,
    input.platformQueryIsPending,
    input.stateData,
    isRemote,
    transitioning,
  ]);

  // Discard stale in-memory retry states whenever connection/profile/home/account ownership shifts.
  useEffect(() => {
    if (homeClearRecovery) {
      if (!isWeixinRetryStillOwned(homeClearRecovery, input.observedHome, currentAccountFp)) {
        setHomeClearRecovery(null);
      } else if (
        !homeClearRecovery.accountSynced &&
        homeClearRecovery.accountFingerprint &&
        currentAccountFp === homeClearRecovery.accountFingerprint
      ) {
        setHomeClearRecovery((prev) => (prev ? { ...prev, accountSynced: true } : prev));
      }
    }
    if (enableError) {
      if (!isWeixinRetryStillOwned(enableError, input.observedHome, currentAccountFp)) {
        setEnableError(null);
      } else if (
        !enableError.accountSynced &&
        enableError.accountFingerprint &&
        currentAccountFp === enableError.accountFingerprint
      ) {
        setEnableError((prev) => (prev ? { ...prev, accountSynced: true } : prev));
      }
    }
  }, [
    currentAccountFp,
    enableError,
    homeClearRecovery,
    input.activeProfile,
    input.connectionScope,
    input.observedHome,
  ]);

  const save = async () => {
    if (
      !input.initialReadsReady ||
      input.hasPartialManualCredentials ||
      input.manualValidationError ||
      transitioning
    ) {
      return;
    }
    const isNewCredentialSave = input.useQrCredentials || input.useManualCredentials;
    const useSaved = input.useSavedCredentials;
    const submittedFlowId = input.useQrCredentials ? input.flowId : undefined;
    const supersededQrFlowId = input.useManualCredentials ? input.flowId : undefined;
    const originFence = captureHomeChannelWriteFence(() => input.mountedRef.current);
    const originProfile = currentProfileName;
    const expectedHome =
      (input.useQrCredentials ? input.flowHomeRef.current : undefined) || input.observedHome;
    const qrAccountFingerprint = input.useQrCredentials
      ? input.credential?.accountId?.fingerprint ?? null
      : null;
    const qrAccountRedacted = input.useQrCredentials
      ? input.credential?.accountId?.redactedValue ?? null
      : null;

    setPauseError(null);
    if (isNewCredentialSave) {
      setEnableError(null);
      clearWeixinPendingRestore(originFence.connectionScope, originProfile);
    }

    const incomingFingerprint = input.useManualCredentials
      ? await canonicalShortFingerprint(input.trimmedAccountId)
      : qrAccountFingerprint;
    if (!isWriteFenceValid(originFence)) return;

    setTransitioning(true);
    let pausedForReplacement = false;
    let persistedCleanupForWrite = false;
    try {
      let boundaryConfigured = input.configured;
      let boundaryHome = expectedHome;
      let boundaryPlatform = input.platformInfo;
      let boundaryPlatformOk = !input.platformQueryIsError && Boolean(input.platformInfo);
      let boundaryChannelsHardFailed = false;
      let boundaryHomeIdentity = extractWeixinHomeIdentity({
        platformInfo: input.platformInfo,
        configuredEnvHome: input.configured.WEIXIN_HOME_CHANNEL,
      });

      if (isNewCredentialSave) {
        const fresh = await fetchFreshWeixinBoundaryState(qc, {
          activeProfile: input.activeProfile,
          targetProfile: originProfile,
        });
        if (!isWriteFenceValid(originFence)) return;
        if (!fresh.state) {
          setPauseError(
            `保存前刷新微信账号状态失败（原配置未改动）：${textFromError(fresh.stateError) ?? "请稍后重试"}`,
          );
          return;
        }
        if (expectedHome && fresh.state.hermesHome && fresh.state.hermesHome !== expectedHome) {
          setPauseError("当前档案目录已变化，已取消保存，请刷新页面后重试。");
          return;
        }
        boundaryConfigured = fresh.state.configured;
        boundaryHome = fresh.state.hermesHome || expectedHome;
        boundaryPlatform = fresh.platformInfo;
        boundaryPlatformOk = fresh.platformOk;
        boundaryChannelsHardFailed = fresh.channelsHardFailed;
        boundaryHomeIdentity = fresh.homeIdentity;
      }

      const previousAccountFp = boundaryConfigured.WEIXIN_ACCOUNT_ID?.fingerprint ?? null;
      const persistedPending = loadWeixinPendingCleanup(originFence.connectionScope, originProfile);
      const hasPendingCleanup = Boolean(
        homeClearRecovery ||
          (persistedPending &&
            evaluatePersistedWeixinCleanup({
              record: persistedPending,
              connectionScope: originFence.connectionScope,
              connectionMode: originFence.connectionMode,
              profile: originProfile,
              observedHome: boundaryHome,
              currentAccountFingerprint: previousAccountFp,
              platformInfo: boundaryPlatform,
              platformInfoAvailable: boundaryPlatformOk,
              currentHomeIdentity: boundaryHomeIdentity,
            }).status === "active"),
      );

      const plan = resolveWeixinReplacementPlan({
        isNewCredentialSave,
        useManualCredentials: input.useManualCredentials,
        configured: boundaryConfigured,
        platformInfo: boundaryPlatform,
        platformInfoAvailable: boundaryPlatformOk,
        channelsHardFailed: boundaryChannelsHardFailed,
        currentHomeIdentity: boundaryHomeIdentity,
        incomingFingerprint,
        qrAccountRedacted,
        hasPendingHomeClearRecovery: hasPendingCleanup,
      });

      // Step 1: Unconditionally persist explicit `enabled: false` before writing new credentials
      // whenever Home cleanup is required (prevents Core implicit activation of YAML-only-Home).
      if (plan.shouldPauseBeforeApply) {
        try {
          await input.enableMutateAsync({
            profile: originProfile,
            fence: originFence,
            enabled: false,
          });
          pausedForReplacement = true;
        } catch (error) {
          if (!isFenceAbortError(error) && isWriteFenceValid(originFence)) {
            setPauseError(
              `换号前暂停微信平台失败（原机器人与 Home 频道未改动）：${textFromError(error) ?? "请稍后重试"}`,
            );
          }
          return;
        }
      }
      if (!isWriteFenceValid(originFence)) return;

      // Persist pending cleanup BEFORE Rust write so interruption/crash mid-apply still resumes cleanup.
      if (plan.needsHomeClear) {
        saveWeixinPendingCleanup({
          version: 1,
          connectionScope: originFence.connectionScope,
          connectionMode: originFence.connectionMode,
          profile: originProfile,
          hermesHome: boundaryHome,
          targetAccountFingerprint: incomingFingerprint,
          previousAccountFingerprint: previousAccountFp,
          staleHomeIdentity: boundaryHomeIdentity,
          message: DEFAULT_INTERRUPTED_CLEANUP_MESSAGE,
          unsupported: false,
          updatedAt: Date.now(),
        });
        persistedCleanupForWrite = true;
      }

      // Step 2: Persist credentials & settings via Rust `im_onboarding_apply`.
      let next: ImOnboardingApplyResult;
      try {
        next = await input.applyMutateAsync({
          platform: "weixin",
          flowId: submittedFlowId,
          manualCredentials: input.useManualCredentials
            ? {
                accountId: input.trimmedAccountId,
                token: input.trimmedToken,
                baseUrl: input.baseUrl,
              }
            : undefined,
          settings: input.buildSettings({ useSaved }),
          restartGateway: true,
          expectedHermesHome: boundaryHome,
        });
      } catch {
        if (persistedCleanupForWrite) {
          if (hasPendingCleanup && persistedPending) {
            saveWeixinPendingCleanup(persistedPending);
          } else {
            clearWeixinPendingCleanup(originFence.connectionScope, originProfile);
          }
        }
        // Only restore `enabled: true` when fresh read positively confirmed the original bot was enabled.
        if (pausedForReplacement && plan.wasExplicitlyEnabled) {
          if (!isWriteFenceValid(originFence)) {
            if (previousAccountFp) {
              saveWeixinPendingRestore({
                version: 1,
                connectionScope: originFence.connectionScope,
                connectionMode: originFence.connectionMode,
                profile: originProfile,
                hermesHome: boundaryHome,
                accountFingerprint: previousAccountFp,
                message: DEFAULT_INTERRUPTED_RESTORE_MESSAGE,
                updatedAt: Date.now(),
              });
            }
            return;
          }
          try {
            await input.enableMutateAsync({
              profile: originProfile,
              fence: originFence,
              enabled: true,
            });
            clearWeixinPendingRestore(originFence.connectionScope, originProfile);
          } catch (restoreError) {
            const msg = textFromError(restoreError) ?? "恢复原微信机器人启用状态失败";
            if (previousAccountFp) {
              saveWeixinPendingRestore({
                version: 1,
                connectionScope: originFence.connectionScope,
                connectionMode: originFence.connectionMode,
                profile: originProfile,
                hermesHome: boundaryHome,
                accountFingerprint: previousAccountFp,
                message: msg,
                updatedAt: Date.now(),
              });
            }
            if (!isFenceAbortError(restoreError) && isWriteFenceValid(originFence)) {
              setEnableError({
                kind: "restore",
                profile: originProfile,
                hermesHome: boundaryHome,
                accountFingerprint: previousAccountFp,
                previousAccountFingerprint: previousAccountFp,
                accountSynced: true,
                fence: originFence,
                message: msg,
              });
            }
          }
        }
        return;
      }

      const writtenAccountFingerprint =
        next.written?.WEIXIN_ACCOUNT_ID?.fingerprint ?? incomingFingerprint;

      // Immediately update persisted fingerprint even if unmounted before reply arrived.
      if (plan.needsHomeClear && writtenAccountFingerprint) {
        saveWeixinPendingCleanup({
          version: 1,
          connectionScope: originFence.connectionScope,
          connectionMode: originFence.connectionMode,
          profile: originProfile,
          hermesHome: boundaryHome,
          targetAccountFingerprint: writtenAccountFingerprint,
          previousAccountFingerprint: previousAccountFp,
          staleHomeIdentity: boundaryHomeIdentity,
          message: DEFAULT_INTERRUPTED_CLEANUP_MESSAGE,
          unsupported: false,
          updatedAt: Date.now(),
        });
      }

      if (!input.mountedRef.current) return;
      input.onApplied(next, {
        submittedFlowId,
        supersededQrFlowId,
        useManualCredentials: input.useManualCredentials,
      });

      // Policy-only save: keep any pending Home-clear recovery warning intact and emit 0 enable PUTs.
      if (!isNewCredentialSave) return;

      // Step 3: Clear old YAML Home AFTER credentials persisted, BEFORE enabling the new bot.
      if (plan.needsHomeClear) {
        if (!isWriteFenceValid(originFence)) return;
        try {
          await input.clearHomeMutateAsync({
            platform: "weixin",
            profile: originProfile,
            fence: originFence,
          });
          clearWeixinPendingCleanup(originFence.connectionScope, originProfile);
          if (isWriteFenceValid(originFence)) setHomeClearRecovery(null);
        } catch (error) {
          if (isFenceAbortError(error) || !isWriteFenceValid(originFence)) return;
          const unsupported = isHomeChannelUnsupportedError(error);
          const message = unsupported
            ? "新微信机器人凭据已保存，但当前内核暂不支持通过接口清空旧机器人的 YAML Home 频道绑定。为避免沿用旧接收者，新账号暂保持未启用状态；升级内核或手动移除旧 Home 后可点击重试清空并启用。"
            : `新微信机器人凭据已保存，但清空旧机器人 Home 频道失败（${parseHomeChannelError(error).message}）。为避免沿用旧接收者，新账号暂保持未启用状态。`;
          saveWeixinPendingCleanup({
            version: 1,
            connectionScope: originFence.connectionScope,
            connectionMode: originFence.connectionMode,
            profile: originProfile,
            hermesHome: boundaryHome,
            targetAccountFingerprint: writtenAccountFingerprint,
            previousAccountFingerprint: previousAccountFp,
            staleHomeIdentity: boundaryHomeIdentity,
            message,
            unsupported,
            updatedAt: Date.now(),
          });
          setHomeClearRecovery({
            profile: originProfile,
            hermesHome: boundaryHome,
            accountFingerprint: writtenAccountFingerprint,
            previousAccountFingerprint: previousAccountFp,
            accountSynced: false,
            staleHomeIdentity: boundaryHomeIdentity,
            unsupported,
            fence: originFence,
            message,
          });
          return;
        }
      } else if (hasPendingCleanup) {
        clearWeixinPendingCleanup(originFence.connectionScope, originProfile);
        if (isWriteFenceValid(originFence)) setHomeClearRecovery(null);
      }

      // Step 4: Only after old Home is confirmed clear (or absent), enable the new bot.
      if (!isWriteFenceValid(originFence)) return;
      try {
        await input.enableMutateAsync({
          profile: originProfile,
          fence: originFence,
          enabled: true,
        });
        clearWeixinPendingCleanup(originFence.connectionScope, originProfile);
        if (isWriteFenceValid(originFence)) setEnableError(null);
      } catch (error) {
        if (isFenceAbortError(error) || !isWriteFenceValid(originFence)) return;
        setEnableError({
          kind: "enable",
          profile: originProfile,
          hermesHome: boundaryHome,
          accountFingerprint: writtenAccountFingerprint,
          previousAccountFingerprint: previousAccountFp,
          accountSynced: false,
          fence: originFence,
          message: textFromError(error) ?? "重新启用微信失败",
        });
      }
    } finally {
      if (input.mountedRef.current) setTransitioning(false);
    }
  };

  const retryClearHomeAndEnable = async () => {
    if (!homeClearRecovery || isRemote || transitioning) return;
    if (!isWeixinRetryStillOwned(homeClearRecovery, input.observedHome, currentAccountFp)) {
      setHomeClearRecovery(null);
      return;
    }
    const recovery = homeClearRecovery;
    const { fence: originFence, profile: targetProfile } = recovery;
    setPauseError(null);
    setTransitioning(true);
    try {
      const fresh = await fetchFreshWeixinBoundaryState(qc, {
        activeProfile: input.activeProfile,
        targetProfile,
      });
      if (!isWriteFenceValid(originFence)) {
        if (input.mountedRef.current) setHomeClearRecovery(null);
        return;
      }
      const decision = decideWeixinClearHomeRetry(recovery, fresh);
      if (decision.action === "abort_stale") {
        clearWeixinPendingCleanup(originFence.connectionScope, targetProfile);
        setHomeClearRecovery(null);
        setPauseError(decision.reason);
        return;
      }
      if (decision.action === "abort_unverified") {
        setHomeClearRecovery({ ...recovery, message: decision.message });
        return;
      }
      if (decision.action === "delete_then_enable") {
        try {
          await input.clearHomeMutateAsync({
            platform: "weixin",
            profile: targetProfile,
            fence: originFence,
          });
        } catch (error) {
          if (isFenceAbortError(error) || !isWriteFenceValid(originFence)) {
            if (input.mountedRef.current) setHomeClearRecovery(null);
            return;
          }
          const unsupported = isHomeChannelUnsupportedError(error);
          const message = unsupported
            ? "当前内核仍暂不支持通过接口清空旧机器人的 YAML Home 频道绑定，新账号继续保持未启用状态；升级内核或手动移除旧 Home 后再点重试。"
            : `清空旧机器人 Home 频道仍未成功（${parseHomeChannelError(error).message}），新账号继续保持未启用状态。`;
          setHomeClearRecovery({ ...recovery, unsupported, message });
          return;
        }
        if (!isWriteFenceValid(originFence)) return;
      }

      clearWeixinPendingCleanup(originFence.connectionScope, targetProfile);
      setHomeClearRecovery(null);
      try {
        await input.enableMutateAsync({
          profile: targetProfile,
          fence: originFence,
          enabled: true,
        });
        if (isWriteFenceValid(originFence)) setEnableError(null);
      } catch (error) {
        if (isFenceAbortError(error) || !isWriteFenceValid(originFence)) return;
        setEnableError({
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
      if (input.mountedRef.current) setTransitioning(false);
    }
  };

  const retryEnable = async () => {
    if (!enableError || isRemote || transitioning) return;
    if (!isWeixinRetryStillOwned(enableError, input.observedHome, currentAccountFp)) {
      setEnableError(null);
      return;
    }
    const targetError = enableError;
    const { fence: originFence, profile: targetProfile } = targetError;
    setPauseError(null);
    setTransitioning(true);
    try {
      const fresh = await fetchFreshWeixinBoundaryState(qc, {
        activeProfile: input.activeProfile,
        targetProfile,
      });
      if (!isWriteFenceValid(originFence)) {
        if (input.mountedRef.current) setEnableError(null);
        return;
      }
      const decision = decideWeixinEnableRetry(targetError, fresh);
      if (decision.action === "abort_stale") {
        if (targetError.kind === "restore") {
          clearWeixinPendingRestore(originFence.connectionScope, targetProfile);
        }
        setEnableError(null);
        setPauseError(decision.reason);
        return;
      }
      if (decision.action === "abort_unverified") {
        setEnableError({ ...targetError, message: decision.message });
        return;
      }
      try {
        await input.enableMutateAsync({
          profile: targetProfile,
          fence: originFence,
          enabled: true,
        });
        if (targetError.kind === "restore") {
          clearWeixinPendingRestore(originFence.connectionScope, targetProfile);
        }
        if (isWriteFenceValid(originFence)) setEnableError(null);
      } catch (error) {
        if (isFenceAbortError(error) || !isWriteFenceValid(originFence)) {
          if (input.mountedRef.current) setEnableError(null);
          return;
        }
        setEnableError({
          ...targetError,
          message: textFromError(error) ?? "重新启用微信失败",
        });
      }
    } finally {
      if (input.mountedRef.current) setTransitioning(false);
    }
  };

  const clearTransientErrors = () => {
    setPauseError(null);
    setEnableError(null);
  };

  const clearAllOnDisconnect = () => {
    clearWeixinPendingCleanup(input.connectionScope, currentProfileName);
    clearWeixinPendingRestore(input.connectionScope, currentProfileName);
    setPauseError(null);
    setHomeClearRecovery(null);
    setEnableError(null);
  };

  return {
    transitioning,
    pauseError,
    homeClearRecovery,
    enableError,
    save,
    retryClearHomeAndEnable,
    retryEnable,
    clearTransientErrors,
    clearAllOnDisconnect,
  };
}
