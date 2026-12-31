import { useState, type MutableRefObject } from "react";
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
import { resolveManagedRestartDecision } from "@/hooks/use-im-onboarding";
import { isHomeChannelUnsupportedError, parseHomeChannelError } from "@/lib/home-channel";
import { runtime } from "@/lib/runtime";
import { useOptionalConfirm } from "@/lib/use-confirm";
import { fetchFreshWeixinBoundaryState } from "@/lib/weixin-boundary-fetch";
import {
  canonicalShortFingerprint,
  clearWeixinPendingCleanup,
  clearWeixinPendingRestore,
  DEFAULT_INTERRUPTED_CLEANUP_MESSAGE,
  DEFAULT_INTERRUPTED_RESTORE_MESSAGE,
  evaluateExistingCleanupForResubmission,
  extractWeixinHomeIdentity,
  loadWeixinPendingCleanup,
  resolveWeixinReplacementPlan,
  saveWeixinPendingCleanup,
  saveWeixinPendingRestore,
  UNKNOWN_ORIGINAL_HOME_MANUAL_VERIFY_MESSAGE,
  type WeixinEnableRetryState,
  type WeixinHomeClearRecovery,
} from "@/lib/weixin-onboarding-replacement";
import { useWeixinPendingHydration } from "./use-weixin-hydration";
import { runWeixinClearHomeRetry, runWeixinEnableRetry } from "./use-weixin-retries";
import { textFromError } from "./shared";

const STORAGE_WRITE_FAILED_MSG =
  "无法在本地保存换号清理恢复记录（浏览器本地存储不可用或已满），为避免中断后误沿用旧 Home 频道，已取消本次保存。请清理本地存储空间后重试。";

interface UseWeixinSaveControllerInput {
  activeProfile: string;
  connectionScope: string;
  mountedRef: MutableRefObject<boolean>;
  observedHome: string | undefined;
  stateData: ImOnboardingStateResult | undefined;
  stateQueryIsFetching: boolean;
  stateDataUpdatedAt: number;
  configured: Record<string, ImRedactedValue>;
  platformInfo: MessagingPlatformInfo | null | undefined;
  platformQueryIsError: boolean;
  platformQueryIsPending: boolean;
  platformQueryIsFetching: boolean;
  platformDataUpdatedAt: number;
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
  const confirmApi = useOptionalConfirm();
  const [transitioning, setTransitioning] = useState(false);
  const [pauseError, setPauseError] = useState<string | null>(null);
  const [homeClearRecovery, setHomeClearRecovery] = useState<WeixinHomeClearRecovery | null>(null);
  const [enableError, setEnableError] = useState<WeixinEnableRetryState | null>(null);

  const currentAccountFp = input.configured.WEIXIN_ACCOUNT_ID?.fingerprint ?? null;
  const currentProfileName = input.stateData?.currentProfile ?? input.activeProfile;
  const isRemote = runtime.isRemote();

  useWeixinPendingHydration({
    qc,
    activeProfile: input.activeProfile,
    currentProfileName,
    connectionScope: input.connectionScope,
    isRemote,
    transitioning,
    mountedRef: input.mountedRef,
    observedHome: input.observedHome,
    stateData: input.stateData,
    stateQueryIsFetching: input.stateQueryIsFetching,
    stateDataUpdatedAt: input.stateDataUpdatedAt,
    configured: input.configured,
    currentAccountFp,
    platformInfo: input.platformInfo,
    platformQueryIsError: input.platformQueryIsError,
    platformQueryIsPending: input.platformQueryIsPending,
    platformQueryIsFetching: input.platformQueryIsFetching,
    platformDataUpdatedAt: input.platformDataUpdatedAt,
    homeClearRecovery,
    enableError,
    setHomeClearRecovery,
    setEnableError,
  });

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
      // Phase 0: Resolve background-turn check / restart confirmation BEFORE final fresh reads & writes
      // so a Home added while waiting for gateway status or user confirmation can never slip past.
      let restartGateway = true;
      try {
        restartGateway = await resolveManagedRestartDecision(originFence.generation, true, confirmApi?.confirm);
      } catch (promptError) {
        if (isWriteFenceValid(originFence)) {
          setPauseError(textFromError(promptError) ?? "检查网关状态失败，已取消保存。");
        }
        return;
      }
      if (!isWriteFenceValid(originFence)) return;

      // Phase 1: Final fresh boundary reads after any user prompt has settled.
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
      const existingRecoveryRecord =
        persistedPending ??
        (homeClearRecovery
          ? {
              connectionScope: originFence.connectionScope,
              connectionMode: originFence.connectionMode,
              profile: homeClearRecovery.profile,
              hermesHome: homeClearRecovery.hermesHome,
              targetAccountFingerprint: homeClearRecovery.accountFingerprint,
              previousAccountFingerprint: homeClearRecovery.previousAccountFingerprint,
              staleHomeIdentity: homeClearRecovery.staleHomeIdentity,
            }
          : null);

      const preliminaryPlan = resolveWeixinReplacementPlan({
        isNewCredentialSave,
        useManualCredentials: input.useManualCredentials,
        configured: boundaryConfigured,
        platformInfo: boundaryPlatform,
        platformInfoAvailable: boundaryPlatformOk,
        channelsHardFailed: boundaryChannelsHardFailed,
        currentHomeIdentity: boundaryHomeIdentity,
        incomingFingerprint,
        qrAccountRedacted,
        hasPendingHomeClearRecovery: false,
      });

      let hasPendingCleanup = false;
      let effectiveStaleHomeIdentity: string | null = boundaryHomeIdentity;

      if (isNewCredentialSave && preliminaryPlan.provenSameBot && existingRecoveryRecord) {
        const verdict = evaluateExistingCleanupForResubmission({
          record: existingRecoveryRecord,
          connectionScope: originFence.connectionScope,
          connectionMode: originFence.connectionMode,
          profile: originProfile,
          observedHome: boundaryHome,
          currentAccountFingerprint: previousAccountFp,
          platformInfo: boundaryPlatform,
          platformInfoAvailable: boundaryPlatformOk,
          channelsHardFailed: boundaryChannelsHardFailed,
          currentHomeIdentity: boundaryHomeIdentity,
        });
        if (verdict.kind === "none") {
          if (verdict.clearObsolete) {
            clearWeixinPendingCleanup(originFence.connectionScope, originProfile);
            setHomeClearRecovery(null);
          }
        } else if (verdict.kind === "block_unknown_home") {
          setHomeClearRecovery({
            profile: originProfile,
            hermesHome: boundaryHome,
            accountFingerprint: previousAccountFp,
            previousAccountFingerprint: existingRecoveryRecord.previousAccountFingerprint,
            accountSynced: true,
            staleHomeIdentity: null,
            unsupported: false,
            fence: originFence,
            message: verdict.message,
          });
          return;
        } else {
          hasPendingCleanup = true;
          effectiveStaleHomeIdentity = verdict.staleHomeIdentity;
        }
      }

      const plan = hasPendingCleanup
        ? resolveWeixinReplacementPlan({
            isNewCredentialSave,
            useManualCredentials: input.useManualCredentials,
            configured: boundaryConfigured,
            platformInfo: boundaryPlatform,
            platformInfoAvailable: boundaryPlatformOk,
            channelsHardFailed: boundaryChannelsHardFailed,
            currentHomeIdentity: boundaryHomeIdentity,
            incomingFingerprint,
            qrAccountRedacted,
            hasPendingHomeClearRecovery: true,
          })
        : preliminaryPlan;

      const restorePreSavePendingCleanup = () => {
        if (!persistedCleanupForWrite) return;
        const currentStored = loadWeixinPendingCleanup(originFence.connectionScope, originProfile);
        if (!currentStored || currentStored.targetAccountFingerprint === incomingFingerprint) {
          if (persistedPending) {
            saveWeixinPendingCleanup(persistedPending);
          } else {
            clearWeixinPendingCleanup(originFence.connectionScope, originProfile);
          }
        }
      };

      // Require durable recovery persistence BEFORE any write when Home cleanup is required.
      // Never overwrite an existing non-null targetAccountFingerprint with null.
      const preWriteTargetFp =
        incomingFingerprint ?? existingRecoveryRecord?.targetAccountFingerprint ?? null;
      if (plan.needsHomeClear) {
        const savedOk = saveWeixinPendingCleanup({
          version: 1,
          connectionScope: originFence.connectionScope,
          connectionMode: originFence.connectionMode,
          profile: originProfile,
          hermesHome: boundaryHome,
          targetAccountFingerprint: preWriteTargetFp,
          previousAccountFingerprint: previousAccountFp,
          staleHomeIdentity: effectiveStaleHomeIdentity,
          message: DEFAULT_INTERRUPTED_CLEANUP_MESSAGE,
          unsupported: false,
          updatedAt: Date.now(),
        });
        if (!savedOk) {
          setPauseError(STORAGE_WRITE_FAILED_MSG);
          return;
        }
        persistedCleanupForWrite = true;
      }

      // Step 1: Unconditionally persist explicit `enabled: false` before writing new credentials
      // whenever replacing an account or cleaning Home (eliminates Core implicit-activation window).
      if (plan.shouldPauseBeforeApply) {
        try {
          await input.enableMutateAsync({
            profile: originProfile,
            fence: originFence,
            enabled: false,
          });
          pausedForReplacement = true;
        } catch (error) {
          restorePreSavePendingCleanup();
          if (!isFenceAbortError(error) && isWriteFenceValid(originFence)) {
            setPauseError(
              `换号前暂停微信平台失败（原机器人与 Home 频道未改动）：${textFromError(error) ?? "请稍后重试"}`,
            );
          }
          return;
        }
      }
      if (!isWriteFenceValid(originFence)) {
        restorePreSavePendingCleanup();
        return;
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
          restartGateway,
          expectedHermesHome: boundaryHome,
        });
      } catch {
        restorePreSavePendingCleanup();
        // Only restore `enabled: true` when fresh read confirmed original bot was enabled AND
        // post-failure fresh state verifies the original bot is STILL the current account on disk.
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
          const postFailState = await window.hermesDesktop
            ?.imOnboardingState?.({ platform: "weixin" })
            .catch(() => null);
          if (!isWriteFenceValid(originFence)) return;
          const postFailFp = postFailState?.configured.WEIXIN_ACCOUNT_ID?.fingerprint ?? null;
          if (
            !postFailState ||
            (boundaryHome && postFailState.hermesHome && postFailState.hermesHome !== boundaryHome) ||
            !previousAccountFp ||
            postFailFp !== previousAccountFp
          ) {
            setPauseError(
              "保存失败期间当前档案的微信账号已被其他操作替换，已自动取消恢复原机器人启用状态。",
            );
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

      // Double-belt reconciliation if incomingFingerprint was somehow null: compare Rust's written
      // fingerprint against both any prior recovery record and `previousAccountFp`.
      const matchedPriorRecoveryAfterApply = Boolean(
        incomingFingerprint === null &&
          writtenAccountFingerprint &&
          existingRecoveryRecord &&
          existingRecoveryRecord.targetAccountFingerprint === writtenAccountFingerprint &&
          (!existingRecoveryRecord.hermesHome ||
            !boundaryHome ||
            existingRecoveryRecord.hermesHome === boundaryHome),
      );
      const confirmedSameBotWithoutPendingAfterApply = Boolean(
        incomingFingerprint === null &&
          writtenAccountFingerprint &&
          previousAccountFp &&
          writtenAccountFingerprint === previousAccountFp &&
          !existingRecoveryRecord,
      );
      const resolvedStaleHomeIdentity = matchedPriorRecoveryAfterApply
        ? existingRecoveryRecord!.staleHomeIdentity
        : effectiveStaleHomeIdentity;

      // Reconcile durable targetAccountFingerprint immediately on Rust reply before any further await.
      if (
        plan.needsHomeClear &&
        writtenAccountFingerprint &&
        !confirmedSameBotWithoutPendingAfterApply &&
        isWriteFenceValid(originFence)
      ) {
        saveWeixinPendingCleanup({
          version: 1,
          connectionScope: originFence.connectionScope,
          connectionMode: originFence.connectionMode,
          profile: originProfile,
          hermesHome: boundaryHome,
          targetAccountFingerprint: writtenAccountFingerprint,
          previousAccountFingerprint: previousAccountFp,
          staleHomeIdentity: resolvedStaleHomeIdentity,
          message: DEFAULT_INTERRUPTED_CLEANUP_MESSAGE,
          unsupported: false,
          updatedAt: Date.now(),
        });
      }

      // If unmounted while apply was in flight, update missing fingerprint ONLY if still current on disk.
      if (!input.mountedRef.current || !isWriteFenceValid(originFence)) {
        if (plan.needsHomeClear && !incomingFingerprint && writtenAccountFingerprint) {
          const liveState = await window.hermesDesktop
            ?.imOnboardingState?.({ platform: "weixin" })
            .catch(() => null);
          if (liveState?.configured.WEIXIN_ACCOUNT_ID?.fingerprint === writtenAccountFingerprint) {
            saveWeixinPendingCleanup({
              version: 1,
              connectionScope: originFence.connectionScope,
              connectionMode: originFence.connectionMode,
              profile: originProfile,
              hermesHome: boundaryHome,
              targetAccountFingerprint: writtenAccountFingerprint,
              previousAccountFingerprint: previousAccountFp,
              staleHomeIdentity: resolvedStaleHomeIdentity,
              message: DEFAULT_INTERRUPTED_CLEANUP_MESSAGE,
              unsupported: false,
              updatedAt: Date.now(),
            });
          }
        }
        return;
      }

      input.onApplied(next, {
        submittedFlowId,
        supersededQrFlowId,
        useManualCredentials: input.useManualCredentials,
      });

      // Policy-only save: keep any pending Home-clear recovery warning intact and emit 0 enable PUTs.
      if (!isNewCredentialSave) return;

      const persistPausedRecovery = (opts: {
        accountFingerprint: string | null;
        staleHomeIdentity: string | null;
        accountSynced: boolean;
        unsupported: boolean;
        message: string;
      }) => {
        saveWeixinPendingCleanup({
          version: 1,
          connectionScope: originFence.connectionScope,
          connectionMode: originFence.connectionMode,
          profile: originProfile,
          hermesHome: boundaryHome,
          targetAccountFingerprint: opts.accountFingerprint,
          previousAccountFingerprint: previousAccountFp,
          staleHomeIdentity: opts.staleHomeIdentity,
          message: opts.message,
          unsupported: opts.unsupported,
          updatedAt: Date.now(),
        });
        setHomeClearRecovery({
          profile: originProfile,
          hermesHome: boundaryHome,
          accountFingerprint: opts.accountFingerprint,
          previousAccountFingerprint: previousAccountFp,
          accountSynced: opts.accountSynced,
          staleHomeIdentity: opts.staleHomeIdentity,
          unsupported: opts.unsupported,
          fence: originFence,
          message: opts.message,
        });
      };

      // Phase 2.5: Re-verify current account & Home ownership right after Rust apply.
      const postApplyFresh = await fetchFreshWeixinBoundaryState(qc, {
        activeProfile: input.activeProfile,
        targetProfile: originProfile,
      });
      if (!isWriteFenceValid(originFence)) return;

      // Never delete persisted recovery when the post-apply state read itself failed (no supersession evidence).
      // Keep `accountSynced: false` so the recovery banner & Retry stay visible while rendered cache holds the prior bot.
      if (!postApplyFresh.state) {
        if (plan.needsHomeClear || plan.isAccountReplacement) {
          persistPausedRecovery({
            accountFingerprint: writtenAccountFingerprint,
            staleHomeIdentity: resolvedStaleHomeIdentity,
            accountSynced: false,
            unsupported: false,
            message:
              "新微信机器人凭据已保存，但保存后刷新当前账号状态失败，暂未执行旧 Home 清理与启用。新账号保持未启用状态，请点击重试继续验证。",
          });
        } else {
          setEnableError({
            kind: "enable",
            profile: originProfile,
            hermesHome: boundaryHome,
            accountFingerprint: writtenAccountFingerprint,
            previousAccountFingerprint: previousAccountFp,
            accountSynced: false,
            fence: originFence,
            message: "保存后刷新微信账号状态失败，请点击重试启用。",
          });
        }
        return;
      }

      // Only clear persisted recovery on affirmative evidence that another account/home superseded this write.
      const postApplyFp = postApplyFresh.state.configured.WEIXIN_ACCOUNT_ID?.fingerprint ?? null;
      if (
        (boundaryHome &&
          postApplyFresh.state.hermesHome &&
          postApplyFresh.state.hermesHome !== boundaryHome) ||
        !postApplyFp ||
        (writtenAccountFingerprint && postApplyFp !== writtenAccountFingerprint)
      ) {
        const currentStored = loadWeixinPendingCleanup(originFence.connectionScope, originProfile);
        if (
          currentStored &&
          (currentStored.targetAccountFingerprint === writtenAccountFingerprint ||
            currentStored.targetAccountFingerprint === incomingFingerprint)
        ) {
          clearWeixinPendingCleanup(originFence.connectionScope, originProfile);
        }
        setPauseError(
          "保存期间当前档案的微信账号已被其他操作替换，已自动中止后续清理与启用，避免影响新账号。",
        );
        return;
      }

      const verifiedAccountFp = writtenAccountFingerprint ?? postApplyFp;
      if (plan.needsHomeClear) {
        saveWeixinPendingCleanup({
          version: 1,
          connectionScope: originFence.connectionScope,
          connectionMode: originFence.connectionMode,
          profile: originProfile,
          hermesHome: boundaryHome,
          targetAccountFingerprint: verifiedAccountFp,
          previousAccountFingerprint: previousAccountFp,
          staleHomeIdentity: resolvedStaleHomeIdentity,
          message: DEFAULT_INTERRUPTED_CLEANUP_MESSAGE,
          unsupported: false,
          updatedAt: Date.now(),
        });
      }

      // Step 3: Strict unified 4-condition DELETE gate (same ownership rules as Retry).
      let ranDelete = false;
      if (postApplyFresh.confirmedNoPriorHome || confirmedSameBotWithoutPendingAfterApply) {
        clearWeixinPendingCleanup(originFence.connectionScope, originProfile);
        setHomeClearRecovery(null);
      } else if (plan.needsHomeClear || plan.isAccountReplacement) {
        if (!postApplyFresh.platformOk || postApplyFresh.channelsHardFailed) {
          persistPausedRecovery({
            accountFingerprint: verifiedAccountFp,
            staleHomeIdentity: resolvedStaleHomeIdentity,
            accountSynced: true,
            unsupported: false,
            message:
              "新微信机器人凭据已保存，但刷新当前平台与 Home 状态失败，暂未执行清理与启用。新账号保持未启用状态，请稍后点击重试。",
          });
          return;
        }
        if (resolvedStaleHomeIdentity === null) {
          persistPausedRecovery({
            accountFingerprint: verifiedAccountFp,
            staleHomeIdentity: null,
            accountSynced: true,
            unsupported: false,
            message: UNKNOWN_ORIGINAL_HOME_MANUAL_VERIFY_MESSAGE,
          });
          return;
        }
        if (postApplyFresh.homeIdentity !== resolvedStaleHomeIdentity) {
          clearWeixinPendingCleanup(originFence.connectionScope, originProfile);
          setHomeClearRecovery(null);
          if (!matchedPriorRecoveryAfterApply) {
            setPauseError(
              "保存期间当前微信的 Home 频道已变更为新目标，已自动中止清理与启用，请在下方 Home 频道卡片核对。",
            );
            return;
          }
          // Confirmed same-bot resubmission after external Home reassignment:
          // preserve the newly assigned Home with 0 DELETE and fall through to enable.
        } else {
          if (!isWriteFenceValid(originFence)) return;
          try {
            await input.clearHomeMutateAsync({
              platform: "weixin",
              profile: originProfile,
              fence: originFence,
            });
            ranDelete = true;
            clearWeixinPendingCleanup(originFence.connectionScope, originProfile);
            if (isWriteFenceValid(originFence)) setHomeClearRecovery(null);
          } catch (error) {
            if (isFenceAbortError(error) || !isWriteFenceValid(originFence)) return;
            const unsupported = isHomeChannelUnsupportedError(error);
            const message = unsupported
              ? "新微信机器人凭据已保存，但当前内核暂不支持通过接口清空旧机器人的 YAML Home 频道绑定。为避免沿用旧接收者，新账号暂保持未启用状态；升级内核或手动移除旧 Home 后可点击重试清空并启用。"
              : `新微信机器人凭据已保存，但清空旧机器人 Home 频道失败（${parseHomeChannelError(error).message}）。为避免沿用旧接收者，新账号暂保持未启用状态。`;
            persistPausedRecovery({
              accountFingerprint: verifiedAccountFp,
              staleHomeIdentity: resolvedStaleHomeIdentity,
              accountSynced: true,
              unsupported,
              message,
            });
            return;
          }
        }
      }

      // Step 4: Re-verify account ownership after DELETE before enabling the new bot.
      if (!isWriteFenceValid(originFence)) return;
      if (ranDelete) {
        const preEnableState = await window.hermesDesktop
          ?.imOnboardingState?.({ platform: "weixin" })
          .catch(() => null);
        if (!isWriteFenceValid(originFence)) return;
        if (!preEnableState) {
          setEnableError({
            kind: "enable",
            profile: originProfile,
            hermesHome: boundaryHome,
            accountFingerprint: verifiedAccountFp,
            previousAccountFingerprint: previousAccountFp,
            accountSynced: true,
            fence: originFence,
            message: "旧 Home 已清空，但启用前刷新微信账号状态失败，请点击重试启用。",
          });
          return;
        }
        const preEnableFp = preEnableState.configured.WEIXIN_ACCOUNT_ID?.fingerprint ?? null;
        if (
          (boundaryHome && preEnableState.hermesHome && preEnableState.hermesHome !== boundaryHome) ||
          preEnableFp !== verifiedAccountFp
        ) {
          setPauseError("清理期间当前档案的微信账号已变化，已自动中止重新启用。");
          return;
        }
      }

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
          accountFingerprint: verifiedAccountFp,
          previousAccountFingerprint: previousAccountFp,
          accountSynced: true,
          fence: originFence,
          message: textFromError(error) ?? "重新启用微信失败",
        });
      }
    } finally {
      if (input.mountedRef.current) setTransitioning(false);
    }
  };

  const retryDeps = {
    qc,
    activeProfile: input.activeProfile,
    isRemote,
    transitioning,
    mountedRef: input.mountedRef,
    observedHome: input.observedHome,
    currentAccountFp,
    homeClearRecovery,
    enableError,
    setTransitioning,
    setPauseError,
    setHomeClearRecovery,
    setEnableError,
    clearHomeMutateAsync: input.clearHomeMutateAsync,
    enableMutateAsync: input.enableMutateAsync,
  };

  return {
    transitioning,
    pauseError,
    homeClearRecovery,
    enableError,
    save,
    retryClearHomeAndEnable: () => runWeixinClearHomeRetry(retryDeps),
    retryEnable: () => runWeixinEnableRetry(retryDeps),
    clearTransientErrors: () => {
      setPauseError(null);
      setEnableError(null);
    },
    clearAllOnDisconnect: () => {
      clearWeixinPendingCleanup(input.connectionScope, currentProfileName);
      clearWeixinPendingRestore(input.connectionScope, currentProfileName);
      setPauseError(null);
      setHomeClearRecovery(null);
      setEnableError(null);
    },
  };
}
