import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ChatSaveIcon,
  ImQrScanIcon,
  ImRefreshIcon,
  SysFailIcon,
  SysKeyIcon,
  SysShieldOkIcon,
} from "@hermes/icons";
import type {
  ImOnboardingApplyResult,
  ImOnboardingBeginResult,
  ImOnboardingPollResult,
} from "@hermes/protocol";
import { useStatus } from "@/hooks/use-status";
import {
  useApplyImOnboarding,
  useBeginImOnboarding,
  useImOnboardingState,
  useMessagingPlatform,
  usePollImOnboarding,
  useTestMessagingPlatform,
} from "@/hooks/use-im-onboarding";
import { useCreateAndSendSession } from "@/hooks/use-create-and-send-session";
import {
  captureHomeChannelWriteFence,
  isFenceAbortError,
  isWriteFenceValid,
  useClearHomeChannel,
  useEnableMessagingPlatform,
  useHomeChannelConnectionScope,
} from "@/hooks/use-home-channel";
import { PairingRequests } from "@/components/pairing/pairing-requests";
import { isHomeChannelUnsupportedError, parseHomeChannelError } from "@/lib/home-channel";
import { buildImDiagnosticBundle, buildImDiagnosticPrompt } from "@/lib/im-onboarding-diagnostics";
import {
  buildWeixinSettingsPatch,
  canonicalShortFingerprint,
  isWeixinRetryStillOwned,
  resolveWeixinReplacementPlan,
  validateWeixinManualCredentials,
  type WeixinEnableRetryState,
  type WeixinHomeClearRecovery,
} from "@/lib/weixin-onboarding-replacement";
import { WeixinRecoveryBanners } from "./weixin-recovery-banners";
import { useProfileDisplayResolver } from "@/hooks/use-profile-display";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { runtime } from "@/lib/runtime";
import { ImPlatformTabs } from "./platform-tabs";
import { SectionShell } from "../section-shell";
import s from "../im-onboarding.module.css";
import {
  ActionFeedback,
  ApplyResult,
  compactList,
  DiagnosticAssistant,
  DisconnectPlatformSection,
  Field,
  FlowSteps,
  Hero,
  HomeChannelCard,
  isSet,
  last,
  MessagingTestGuide,
  MetaStrip,
  PolicyCard,
  QrPanel,
  Rail,
  ReviewTable,
  SectionTitle,
  splitAllowedUsers,
  startSerialPolling,
  textFromError,
  uniqueAllowedUserCount,
  useGatewayStartControl,
  type DmPolicy,
} from "./shared";

const WEIXIN_SCANNED_USER_ID_TOKEN = "__HERMES_SCANNED_WEIXIN_USER_ID__";
const DEFAULT_WEIXIN_BASE_URL = "https://ilinkai.weixin.qq.com";
const DEFAULT_WEIXIN_CDN_BASE_URL = "https://novac2c.cdn.weixin.qq.com/c2c";

export function WeixinRoute() {
  const activeProfile = useActiveProfileName();
  const [homeEpoch, setHomeEpoch] = useState(0);
  const trackedRef = useRef<{ profile: string; home?: string }>({ profile: activeProfile });
  if (trackedRef.current.profile !== activeProfile) {
    trackedRef.current = { profile: activeProfile, home: undefined };
  }
  const onObservedHome = useCallback((home: string | undefined) => {
    if (!home) return;
    if (trackedRef.current.home && trackedRef.current.home !== home) {
      trackedRef.current.home = home;
      setHomeEpoch((n) => n + 1);
    } else if (!trackedRef.current.home) {
      trackedRef.current.home = home;
    }
  }, []);
  return <WeixinRouteInner key={`${activeProfile}:${homeEpoch}`} onObservedHome={onObservedHome} />;
}

function WeixinRouteInner({ onObservedHome }: { onObservedHome: (home: string | undefined) => void }) {
  const activeProfile = useActiveProfileName();
  const connectionScope = useHomeChannelConnectionScope();
  const gatewayStart = useGatewayStartControl();
  const stateQuery = useImOnboardingState("weixin");
  const statusQuery = useStatus();
  const begin = useBeginImOnboarding();
  const poll = usePollImOnboarding();
  const apply = useApplyImOnboarding("weixin");
  const enablePlatform = useEnableMessagingPlatform("weixin");
  const clearHome = useClearHomeChannel();
  const messagingPlatformQuery = useMessagingPlatform("weixin");
  const testPlatform = useTestMessagingPlatform("weixin");
  const createAndSendSession = useCreateAndSendSession();
  const [dmPolicy, setDmPolicy] = useState<DmPolicy>("pairing");
  const [allowedUsers, setAllowedUsers] = useState("");
  const [homeChannel, setHomeChannel] = useState("");
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [accountId, setAccountId] = useState("");
  const [token, setToken] = useState("");
  const [baseUrl, setBaseUrl] = useState(DEFAULT_WEIXIN_BASE_URL);
  const [baseUrlEdited, setBaseUrlEdited] = useState(false);
  const [cdnBaseUrl, setCdnBaseUrl] = useState(DEFAULT_WEIXIN_CDN_BASE_URL);
  const [cdnBaseUrlEdited, setCdnBaseUrlEdited] = useState(false);
  const [flow, setFlow] = useState<ImOnboardingBeginResult | null>(null);
  const [pollResult, setPollResult] = useState<ImOnboardingPollResult | null>(null);
  const [consumedFlowId, setConsumedFlowId] = useState<string | null>(null);
  const [result, setResult] = useState<ImOnboardingApplyResult | null>(null);
  const [transitioning, setTransitioning] = useState(false);
  const [pauseError, setPauseError] = useState<string | null>(null);
  const [homeClearRecovery, setHomeClearRecovery] = useState<WeixinHomeClearRecovery | null>(null);
  const [enableError, setEnableError] = useState<WeixinEnableRetryState | null>(null);
  const [diagnosticPending, setDiagnosticPending] = useState(false);
  const [diagnosticError, setDiagnosticError] = useState<string | null>(null);
  const qrAnchorRef = useRef<HTMLDivElement>(null);
  const flowHomeRef = useRef<string | undefined>(undefined);
  const pollInFlightRef = useRef(false);
  const mountedRef = useRef(true);
  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const observedHome = stateQuery.data?.hermesHome;
  useLayoutEffect(() => {
    onObservedHome(observedHome);
  }, [observedHome, onObservedHome]);

  const configured = stateQuery.data?.configured ?? {};
  const currentAccountFp = configured.WEIXIN_ACCOUNT_ID?.fingerprint ?? null;

  // Track once stateQuery has caught up to the newly written account, and discard stale retry
  // states automatically whenever connection/profile/home/account ownership shifts.
  useEffect(() => {
    if (homeClearRecovery) {
      if (!isWeixinRetryStillOwned(homeClearRecovery, observedHome, currentAccountFp)) {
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
      if (!isWeixinRetryStillOwned(enableError, observedHome, currentAccountFp)) {
        setEnableError(null);
      } else if (
        !enableError.accountSynced &&
        enableError.accountFingerprint &&
        currentAccountFp === enableError.accountFingerprint
      ) {
        setEnableError((prev) => (prev ? { ...prev, accountSynced: true } : prev));
      }
    }
  }, [activeProfile, connectionScope, currentAccountFp, enableError, homeClearRecovery, observedHome]);
  const status = pollResult?.status ?? flow?.status;
  const credential = pollResult?.credentialSummary;
  const isRemote = runtime.isRemote();
  // Gate save until initial onboarding state & platform catalog reads have settled so fast clicks
  // never misclassify a replacement as a first-time install and skip clearing prior YAML Home.
  const initialReadsReady =
    !isRemote &&
    Boolean(stateQuery.data) &&
    !stateQuery.isPending &&
    !messagingPlatformQuery.isPending;
  const busy =
    isRemote ||
    transitioning ||
    begin.isPending ||
    poll.isPending ||
    apply.isPending ||
    clearHome.isPending ||
    enablePlatform.isPending;
  const trimmedAccountId = accountId.trim();
  const trimmedToken = token.trim();
  const hasManualCredentialInput = Boolean(trimmedAccountId || trimmedToken);
  const hasCompleteManualCredentials = Boolean(trimmedAccountId && trimmedToken);
  const hasPartialManualCredentials = hasManualCredentialInput && !hasCompleteManualCredentials;
  const manualValidationError = hasCompleteManualCredentials
    ? validateWeixinManualCredentials(accountId, token)
    : null;
  const canApplyQr = Boolean(
    credential &&
    pollResult?.status === "confirmed" &&
    flow?.flowId &&
    consumedFlowId !== flow.flowId,
  );
  // Explicit credential precedence: any manual input overrides a confirmed QR flow
  // (partial or invalid manual input blocks save instead of silently falling back to QR/saved).
  const useManualCredentials = hasCompleteManualCredentials && !manualValidationError;
  const useQrCredentials = !hasManualCredentialInput && canApplyQr;
  const canApplySaved = Boolean(
    (configured.WEIXIN_ACCOUNT_ID?.isSet && configured.WEIXIN_TOKEN?.isSet) || result?.ok,
  );
  const useSavedCredentials = !hasManualCredentialInput && !canApplyQr && canApplySaved;
  const scannedUserId = useQrCredentials && isSet(credential?.userId) ? credential.userId : null;
  const jumpToQr = () => qrAnchorRef.current?.scrollIntoView?.({ behavior: "smooth", block: "start" });

  const start = () => {
    begin.reset();
    poll.reset();
    testPlatform.reset();
    // Clear any prior profile's QR flow before starting a new one so a failed
    // re-Begin can never leave Profile A's flow paired with Profile B's home.
    setFlow(null);
    setPollResult(null);
    setConsumedFlowId(null);
    setResult(null);
    setPauseError(null);
    setEnableError(null);
    flowHomeRef.current = undefined;
    const startedHome = stateQuery.data?.hermesHome;
    begin.mutate({ platform: "weixin" }, {
      onSuccess: (next) => {
        if (!mountedRef.current) return;
        flowHomeRef.current = startedHome;
        setFlow(next);
        setPollResult(null);
        setResult(null);
        window.requestAnimationFrame(jumpToQr);
      },
    });
  };
  const pollOnce = () => {
    const flowId = flow?.flowId;
    if (!flowId || pollInFlightRef.current) return;
    pollInFlightRef.current = true;
    poll.mutate(
      { platform: "weixin", flowId },
      {
        onSuccess: (next) => {
          if (mountedRef.current) setPollResult(next);
        },
        onSettled: () => {
          pollInFlightRef.current = false;
        },
      },
    );
  };
  useEffect(() => {
    const flowId = flow?.flowId;
    if (!flowId || pollResult?.status === "confirmed" || pollResult?.status === "expired") return;

    let active = true;
    const stop = startSerialPolling(async () => {
      if (pollInFlightRef.current) return;
      pollInFlightRef.current = true;
      try {
        const next = await poll.mutateAsync({ platform: "weixin", flowId });
        if (active && mountedRef.current) setPollResult(next);
      } finally {
        pollInFlightRef.current = false;
      }
    }, 1_500);

    return () => {
      active = false;
      stop();
    };
  }, [flow?.flowId, poll.mutateAsync, pollResult?.status]);
  useEffect(() => {
    if (useQrCredentials && scannedUserId && dmPolicy === "pairing") {
      setDmPolicy("allowlist");
    }
  }, [useQrCredentials, scannedUserId?.fingerprint, dmPolicy]);

  const useScannedUserId = Boolean(scannedUserId) && dmPolicy === "allowlist";
  const manualAllowedCount = uniqueAllowedUserCount(allowedUsers);
  const keepSavedAllowlist =
    useSavedCredentials &&
    dmPolicy === "allowlist" &&
    Boolean(configured.WEIXIN_ALLOWED_USERS?.isSet || result?.ok) &&
    manualAllowedCount === 0 &&
    !useScannedUserId;
  const allowPolicyReady =
    dmPolicy === "open" ||
    dmPolicy === "pairing" ||
    Boolean(useScannedUserId || manualAllowedCount > 0 || keepSavedAllowlist);
  const dmPolicyValue = dmPolicy === "open" ? "open" : dmPolicy === "pairing" ? "pairing" : "allowlist";
  const settings = ({ useSaved }: { useSaved: boolean }) =>
    buildWeixinSettingsPatch({
      useSaved,
      dmPolicy: dmPolicyValue,
      baseUrl,
      baseUrlEdited,
      cdnBaseUrl,
      cdnBaseUrlEdited,
      keepSavedAllowlist,
      useScannedUserId,
      scannedUserIdToken: WEIXIN_SCANNED_USER_ID_TOKEN,
      allowedUsers: splitAllowedUsers(allowedUsers),
      homeChannel,
    });

  /**
   * 4-step lossless Weixin bot replacement state machine:
   *  Pre-flight: require initial reads settled + strict manual credential validation (0 network writes on bad input)
   *  Step 1: pause platform (`enabled: false`) WITHOUT deleting existing Home
   *  Step 2: persist credentials via Rust `im_onboarding_apply` (on failure, restore `enabled: true` if paused; old Home untouched)
   *  Step 3: if replacement needs prior Home cleared, `DELETE /api/messaging/home-channel` (on error or cn.16 405, STOP & keep inactive with fence-bound retry)
   *  Step 4: only after prior Home is confirmed clear (or absent), restore `enabled: true`
   */
  const save = async () => {
    if (!initialReadsReady || hasPartialManualCredentials || manualValidationError || transitioning) {
      return;
    }
    const isNewCredentialSave = useQrCredentials || useManualCredentials;
    const useSaved = useSavedCredentials;
    const submittedFlowId = useQrCredentials ? flow?.flowId : undefined;
    const supersededQrFlowId = useManualCredentials ? flow?.flowId : undefined;
    const originFence = captureHomeChannelWriteFence(() => mountedRef.current);
    const originProfile = stateQuery.data?.currentProfile ?? activeProfile;
    const expectedHome =
      (useQrCredentials ? flowHomeRef.current : undefined) || stateQuery.data?.hermesHome;
    const qrAccountFingerprint = useQrCredentials ? credential?.accountId?.fingerprint ?? null : null;
    const qrAccountRedacted = useQrCredentials ? credential?.accountId?.redactedValue ?? null : null;

    setPauseError(null);
    if (isNewCredentialSave) {
      setEnableError(null);
    }

    const incomingFingerprint = useManualCredentials
      ? await canonicalShortFingerprint(trimmedAccountId)
      : qrAccountFingerprint;
    if (!isWriteFenceValid(originFence)) return;

    const platformInfoAvailable =
      !messagingPlatformQuery.isError &&
      messagingPlatformQuery.data !== null &&
      messagingPlatformQuery.data !== undefined;
    const previousAccountFp = configured.WEIXIN_ACCOUNT_ID?.fingerprint ?? null;
    const plan = resolveWeixinReplacementPlan({
      isNewCredentialSave,
      useManualCredentials,
      configured,
      platformInfo: messagingPlatformQuery.data,
      platformInfoAvailable,
      incomingFingerprint,
      qrAccountRedacted,
      hasPendingHomeClearRecovery: Boolean(homeClearRecovery),
    });

    setTransitioning(true);
    let pausedForReplacement = false;
    try {
      // Step 1: Pause active platform before persisting replacement credentials (old Home still intact!).
      if (plan.shouldPauseBeforeApply) {
        try {
          await enablePlatform.mutateAsync({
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

      // Step 2: Persist credentials & settings via Rust `im_onboarding_apply`.
      let next: ImOnboardingApplyResult;
      try {
        next = await apply.mutateAsync({
          platform: "weixin",
          flowId: submittedFlowId,
          manualCredentials: useManualCredentials
            ? { accountId: trimmedAccountId, token: trimmedToken, baseUrl }
            : undefined,
          settings: settings({ useSaved }),
          restartGateway: true,
          expectedHermesHome: expectedHome,
        });
      } catch {
        // Rust rolled back its files and old Home was never deleted; restore prior enabled state if paused.
        if (pausedForReplacement && isWriteFenceValid(originFence)) {
          await enablePlatform
            .mutateAsync({ profile: originProfile, fence: originFence, enabled: true })
            .catch(() => undefined);
        }
        return;
      }
      if (!mountedRef.current) return;
      setResult(next);

      // Consume the submitted QR flow AND retire any unsubmitted/superseded QR flow on manual save.
      if (submittedFlowId) setConsumedFlowId(submittedFlowId);
      if (useManualCredentials) {
        if (supersededQrFlowId) setConsumedFlowId(supersededQrFlowId);
        setFlow(null);
        setPollResult(null);
        flowHomeRef.current = undefined;
        setAccountId("");
        setToken("");
      }

      // Policy-only save: keep any pending Home-clear recovery warning intact and emit 0 enable PUTs.
      if (!isNewCredentialSave) return;

      const writtenAccountFingerprint =
        next.written?.WEIXIN_ACCOUNT_ID?.fingerprint ?? incomingFingerprint;

      // Step 3: Clear old YAML Home AFTER credentials persisted, BEFORE enabling the new bot.
      if (plan.needsHomeClear) {
        if (!isWriteFenceValid(originFence)) return;
        try {
          await clearHome.mutateAsync({
            platform: "weixin",
            profile: originProfile,
            fence: originFence,
          });
          if (isWriteFenceValid(originFence)) setHomeClearRecovery(null);
        } catch (error) {
          if (isFenceAbortError(error) || !isWriteFenceValid(originFence)) return;
          const unsupported = isHomeChannelUnsupportedError(error);
          setHomeClearRecovery({
            profile: originProfile,
            hermesHome: expectedHome,
            accountFingerprint: writtenAccountFingerprint,
            previousAccountFingerprint: previousAccountFp,
            accountSynced: false,
            unsupported,
            fence: originFence,
            message: unsupported
              ? "新微信机器人凭据已保存，但当前内核暂不支持通过接口清空旧机器人的 YAML Home 频道绑定。为避免沿用旧接收者，新账号暂保持未启用状态；升级内核或手动移除旧 Home 后可点击重试清空并启用。"
              : `新微信机器人凭据已保存，但清空旧机器人 Home 频道失败（${parseHomeChannelError(error).message}）。为避免沿用旧接收者，新账号暂保持未启用状态。`,
          });
          return;
        }
      }

      // Step 4: Only after old Home is confirmed clear (or absent), enable the new bot.
      if (!isWriteFenceValid(originFence)) return;
      try {
        await enablePlatform.mutateAsync({
          profile: originProfile,
          fence: originFence,
          enabled: true,
        });
        if (isWriteFenceValid(originFence)) setEnableError(null);
      } catch (error) {
        if (isFenceAbortError(error) || !isWriteFenceValid(originFence)) return;
        setEnableError({
          profile: originProfile,
          hermesHome: expectedHome,
          accountFingerprint: writtenAccountFingerprint,
          previousAccountFingerprint: previousAccountFp,
          accountSynced: false,
          fence: originFence,
          message: textFromError(error) ?? "重新启用微信失败",
        });
      }
    } finally {
      if (mountedRef.current) setTransitioning(false);
    }
  };

  const retryClearHomeAndEnable = async () => {
    if (!homeClearRecovery || isRemote) return;
    if (!isWeixinRetryStillOwned(homeClearRecovery, observedHome, currentAccountFp)) {
      setHomeClearRecovery(null);
      return;
    }
    const { fence: originFence, profile: targetProfile } = homeClearRecovery;
    try {
      await clearHome.mutateAsync({ platform: "weixin", profile: targetProfile, fence: originFence });
      if (!isWriteFenceValid(originFence)) return;
      setHomeClearRecovery(null);
      try {
        await enablePlatform.mutateAsync({ profile: targetProfile, fence: originFence, enabled: true });
        if (isWriteFenceValid(originFence)) setEnableError(null);
      } catch (error) {
        if (isFenceAbortError(error) || !isWriteFenceValid(originFence)) return;
        setEnableError({
          ...homeClearRecovery,
          message: textFromError(error) ?? "重新启用微信失败",
        });
      }
    } catch (error) {
      if (isFenceAbortError(error) || !isWriteFenceValid(originFence)) {
        if (mountedRef.current) setHomeClearRecovery(null);
        return;
      }
      const unsupported = isHomeChannelUnsupportedError(error);
      setHomeClearRecovery({
        ...homeClearRecovery,
        unsupported,
        message: unsupported
          ? "当前内核仍暂不支持通过接口清空旧机器人的 YAML Home 频道绑定，新账号继续保持未启用状态；升级内核后再点重试。"
          : `清空旧机器人 Home 频道仍未成功（${parseHomeChannelError(error).message}），新账号继续保持未启用状态。`,
      });
    }
  };

  const retryEnable = async () => {
    if (!enableError || isRemote) return;
    if (!isWeixinRetryStillOwned(enableError, observedHome, currentAccountFp)) {
      setEnableError(null);
      return;
    }
    const { fence: originFence, profile: targetProfile } = enableError;
    try {
      await enablePlatform.mutateAsync({ profile: targetProfile, fence: originFence, enabled: true });
      if (isWriteFenceValid(originFence)) setEnableError(null);
    } catch (error) {
      if (isFenceAbortError(error) || !isWriteFenceValid(originFence)) {
        if (mountedRef.current) setEnableError(null);
        return;
      }
      setEnableError({
        ...enableError,
        message: textFromError(error) ?? "重新启用微信失败",
      });
    }
  };

  const allowedUsersReview = dmPolicy === "open"
    ? "未限制"
    : dmPolicy === "pairing"
      ? "走配对确认"
      : keepSavedAllowlist
        ? `保持已保存（${last(configured.WEIXIN_ALLOWED_USERS)}）`
        : compactList([
          ...(useScannedUserId ? [`扫码用户 ${last(scannedUserId)}`] : []),
          ...(manualAllowedCount > 0 ? [`手动 ${manualAllowedCount} 个`] : []),
        ]) || "缺少用户 ID";
  const homeChannelReview = homeChannel.trim() || "保持原配置";
  const rows: Array<[string, string, string]> = [
    ["账号 ID", `WEIXIN_ACCOUNT_ID=${useManualCredentials ? trimmedAccountId : useQrCredentials ? credential?.accountId?.redactedValue ?? "" : last(configured.WEIXIN_ACCOUNT_ID)}`, useManualCredentials ? "手动覆盖" : useQrCredentials ? "扫码返回" : "已保存"],
    ["认证 Token", `WEIXIN_TOKEN=${useManualCredentials ? "••••" : useQrCredentials ? credential?.token?.redactedValue ?? "" : last(configured.WEIXIN_TOKEN)}`, "敏感"],
    ["私聊策略", `WEIXIN_DM_POLICY=${dmPolicyValue}`, dmPolicy === "open" ? "试用开放" : dmPolicy === "pairing" ? "需要确认" : "只允许白名单"],
    ["允许用户", `WEIXIN_ALLOWED_USERS=${allowedUsersReview}`, dmPolicy === "pairing" ? "无需预填" : allowPolicyReady ? "可保存" : "缺少用户 ID"],
    ["允许所有用户", `WEIXIN_ALLOW_ALL_USERS=${dmPolicy === "open" ? "true" : "false"}`, "安全默认"],
    ["默认通知对象", `WEIXIN_HOME_CHANNEL=${homeChannelReview}`, homeChannel.trim() ? "已填写" : "不改动"],
  ];
  const diagnosticBundle = useMemo(() => buildImDiagnosticBundle({
    platform: "weixin",
    currentProfile: stateQuery.data?.currentProfile,
    hermesHome: stateQuery.data?.hermesHome,
    envPath: stateQuery.data?.envPath,
    configured,
    statusData: statusQuery.data,
    platformInfo: messagingPlatformQuery.data,
    testResult: testPlatform.data,
    testError: testPlatform.error,
    applyResult: result,
    beginError: begin.error,
    pollError: poll.error,
    applyError: apply.error,
    stateError: stateQuery.error,
    qrStatus: status,
    qrMessage: pollResult?.message ?? flow?.message,
    credential,
  }), [
    apply.error,
    begin.error,
    configured,
    credential,
    flow?.message,
    messagingPlatformQuery.data,
    poll.error,
    pollResult?.message,
    result,
    stateQuery.data?.currentProfile,
    stateQuery.data?.envPath,
    stateQuery.data?.hermesHome,
    stateQuery.error,
    status,
    statusQuery.data,
    testPlatform.data,
    testPlatform.error,
  ]);
  const askHermesToDiagnose = async () => {
    setDiagnosticError(null);
    setDiagnosticPending(true);
    try {
      await createAndSendSession({
        text: buildImDiagnosticPrompt(diagnosticBundle),
        attachments: [],
      }, { updateAttachment: () => undefined });
    } catch (error) {
      setDiagnosticError(textFromError(error) ?? "没能打开排查对话，请稍后再试");
    } finally {
      setDiagnosticPending(false);
    }
  };

  const profileDisplay = useProfileDisplayResolver();
  const currentProfile = stateQuery.data?.currentProfile ?? "default";
  const displayProfile = profileDisplay.format(currentProfile);

  return (
    <SectionShell
      title="消息接入"
      sub="在聊天工具中随时与 Hermes 对话"
      tabs={<ImPlatformTabs active="weixin" />}
      rail={<Rail platform="weixin" />}
      railLabel="微信接入诊断边栏"
    >
      <div className={s.wrap}>
        <main className={s.mainCol}>
          <Hero platform="weixin" stateSub={`当前档案：${displayProfile}`} onPrimary={start} primaryBusy={busy} />
          <ActionFeedback busy={begin.isPending} error={begin.error} flow={flow} status={status} onJump={jumpToQr} />
          <MetaStrip platform="weixin" profile={currentProfile} statusData={statusQuery.data} configured={configured} gatewayStart={gatewayStart} />
          <FlowSteps platform="weixin" status={status} saved={Boolean(result?.ok)} />
          <SectionTitle num="[ STEP 01 ]" title="先检查能不能接收消息" meta="桌面端会检查所需组件和网关" />
          <section className={s.section}><div className={s.verifyGrid}>
            <div className={s.verifyRow}><SysShieldOkIcon size={16} /><div><b>网关状态</b><small>{statusQuery.data?.gateway_running ? "网关正在运行。" : "网关还没启动，保存后会自动启动。"}</small></div></div>
            <div className={s.verifyRow}><SysKeyIcon size={16} /><div><b>微信绑定</b><small>{configured.WEIXIN_ACCOUNT_ID?.isSet ? `已保存 ${last(configured.WEIXIN_ACCOUNT_ID)}` : "还没有扫码绑定微信。"}</small></div></div>
          </div></section>
          <div ref={qrAnchorRef} className={s.anchorBlock}>
            <SectionTitle num="[ STEP 02 ]" title="用微信扫码确认" meta="默认 8 分钟有效，过期后会自动刷新几次" />
            <QrPanel
              data={pollResult?.qrScanData ?? flow?.qrScanData}
              url={pollResult?.qrUrl ?? flow?.qrUrl}
              status={status}
              message={pollResult?.message ?? flow?.message}
              onStart={start}
              startLabel="开始扫码"
              startBusy={begin.isPending}
            />
          </div>
          <div className={s.sectionActions}><button className={s.btn} onClick={start} disabled={busy}><ImQrScanIcon size={16} />生成二维码</button><button className={s.btn} onClick={pollOnce} disabled={!flow || busy}><ImRefreshIcon size={16} />立即检查</button></div>
          <SectionTitle num="[ STEP 03 ]" title="确认扫码结果" meta="无需手填账号、口令或接口地址" />
          <section className={s.section}>
            {credential ? (
              <div className={s.identityNote}>
                <b>已拿到微信扫码信息</b>
                <span>账号 <code>{last(credential.accountId)}</code> 和口令会自动保存；如果扫码返回了用户 ID，桌面端会自动写入 <code>WEIXIN_ALLOWED_USERS</code>。默认通知对象请在下方 Home 频道卡片配置，或由首条获准私聊自动设置。</span>
              </div>
            ) : (
              <div className={s.identityNote}>
                <b>等待微信扫码</b>
                <span>推荐直接扫码完成绑定。只有恢复旧配置，或默认接入地址不可用时，才需要展开下面的高级设置手动填写。</span>
              </div>
            )}
            <div className={s.advancedPanel} data-open={showAdvanced ? "true" : undefined}>
              <button className={s.advancedHeader} type="button" onClick={() => setShowAdvanced((value) => !value)} aria-expanded={showAdvanced}>
                <span>
                  <b>高级设置 / 恢复旧配置</b>
                  <small>默认不用动；这里主要给已有账号、口令或自定义接入地址的用户使用。</small>
                </span>
                <em>{showAdvanced ? "收起" : "展开"}</em>
              </button>
              {showAdvanced ? (
                <div className={s.advancedBody}>
                  <Field label="微信接入账号" desc="扫码成功后自动带出；恢复旧配置时才需要手动填。" meta="WEIXIN_ACCOUNT_ID"><input value={accountId} onChange={(e) => setAccountId(e.target.value)} placeholder={last(credential?.accountId)} /></Field>
                  <Field label="微信接入口令" desc="敏感信息，只保存在当前档案。" meta="WEIXIN_TOKEN"><input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder={last(credential?.token)} /></Field>
                  {hasPartialManualCredentials ? (
                    <div className={s.errorBox} role="alert" data-testid="weixin-partial-manual-error">
                      <SysFailIcon size={16} />
                      <span>切换或手动填写微信账号时，必须同时填写新的微信接入账号和接入口令；仅修改访问策略请将这两栏留空。</span>
                    </div>
                  ) : null}
                  {manualValidationError ? (
                    <div className={s.errorBox} role="alert" data-testid="weixin-invalid-manual-error">
                      <SysFailIcon size={16} />
                      <span>{manualValidationError}</span>
                    </div>
                  ) : null}
                  <Field label="消息接口地址" desc="保持默认即可，不确定就别改。" meta="WEIXIN_BASE_URL"><input value={baseUrl} onChange={(e) => { setBaseUrl(e.target.value); setBaseUrlEdited(true); }} /></Field>
                  <Field label="媒体接口地址" desc="用于图片、文件等媒体内容，默认即可。" meta="WEIXIN_CDN_BASE_URL"><input value={cdnBaseUrl} onChange={(e) => { setCdnBaseUrl(e.target.value); setCdnBaseUrlEdited(true); }} /></Field>
                </div>
              ) : null}
            </div>
          </section>
          <SectionTitle num="[ STEP 04 ]" title="设置谁可以使用" meta="默认只允许扫码用户，避免陌生用户直接使用" />
          <section className={s.section}>
            <div className={s.policyGrid}>
              <PolicyCard active={dmPolicy === "allowlist"} title="只允许扫码用户" desc={scannedUserId ? `默认加入本次扫码用户（${last(scannedUserId)}）。` : "扫码完成后会自动加入本次微信用户。"} onClick={() => setDmPolicy("allowlist")} />
              <PolicyCard active={dmPolicy === "pairing"} title="需要确认再放行" desc="没有拿到用户 ID 时也能先保存；陌生用户发 hi 会收到配对提示。" onClick={() => setDmPolicy("pairing")} />
              <PolicyCard active={dmPolicy === "open"} warning title="所有私聊都可用" desc="方便试用，但不建议长期开放。" onClick={() => setDmPolicy("open")} />
            </div>
            {dmPolicy === "allowlist" && (
              <>
                {scannedUserId ? (
                  <div className={s.identityNote}>
                    <b>已自动选择扫码用户</b>
                    <span>保存时会把完整用户 ID 写入允许列表，界面上只显示部分字符 <code>{last(scannedUserId)}</code>。</span>
                  </div>
                ) : null}
                <Field label="额外允许用户" desc="可选。多个微信用户 ID 用英文逗号分隔；不确定就留空。" meta="WEIXIN_ALLOWED_USERS"><input value={allowedUsers} onChange={(e) => setAllowedUsers(e.target.value)} placeholder="wxid_xxx,wxid_yyy" /></Field>
              </>
            )}
            <Field label="默认通知对象" desc="可选，留空不改动当前 Home 频道（推荐在下方 Home 频道卡片中统一管理）。" meta="WEIXIN_HOME_CHANNEL"><input value={homeChannel} onChange={(e) => setHomeChannel(e.target.value)} placeholder="留空不改动，或填 wxid_xxx / filehelper" /></Field>
          </section>
          <SectionTitle title="保存前看一眼" meta="口令会自动隐藏" />
          <ReviewTable rows={rows} />
          <div className={s.sectionActions}>
            <button
              className={`${s.btn} ${s.primary}`}
              onClick={() => void save()}
              disabled={
                busy ||
                !initialReadsReady ||
                hasPartialManualCredentials ||
                Boolean(manualValidationError) ||
                !(useQrCredentials || useManualCredentials || canApplySaved) ||
                !allowPolicyReady
              }
            >
              <ChatSaveIcon size={16} />
              {useQrCredentials || hasManualCredentialInput ? "保存并启动网关" : canApplySaved ? "保存设置并重启网关" : "重新启动网关"}
            </button>
            {!isRemote && !initialReadsReady ? (
              <small className={s.scopeNote}>正在读取当前微信绑定与平台状态…</small>
            ) : null}
          </div>
          <ApplyResult result={result} />
          <WeixinRecoveryBanners
            pauseError={pauseError}
            homeClearRecovery={homeClearRecovery}
            enableError={enableError}
            busy={busy}
            onRetryClearHome={() => void retryClearHomeAndEnable()}
            onRetryEnable={() => void retryEnable()}
          />
          <PairingRequests platform="weixin" platformLabel="微信" />
          <HomeChannelCard platform="weixin" platformLabel="微信" />
          <SectionTitle num="[ STEP 05 ]" title="发一条消息试试" meta="私聊微信机器人，确认真的能回复" />
          <MessagingTestGuide
            result={result}
            platform={messagingPlatformQuery.data}
            platformLoading={messagingPlatformQuery.isLoading}
            testResult={testPlatform.data}
            testError={testPlatform.error}
            testPending={testPlatform.isPending}
            onTest={() => testPlatform.mutate()}
            platformLabel="微信"
            readyCopy="网关已经按当前档案重启。先点一次检测确认连接，再去微信里私聊机器人发送 hi。"
            notReadyCopy="先扫码保存并启动网关，再回来私聊机器人验证。"
          />
          <DiagnosticAssistant
            bundle={diagnosticBundle}
            onAskHermes={askHermesToDiagnose}
            asking={diagnosticPending}
            askError={diagnosticError}
          />
          <DisconnectPlatformSection
            platform="weixin"
            platformLabel="微信"
            platformInfo={messagingPlatformQuery.data}
            hasSavedCredentials={canApplySaved}
            onDisconnected={() => {
              setFlow(null);
              setPollResult(null);
              setConsumedFlowId(null);
              setResult(null);
              setPauseError(null);
              setHomeClearRecovery(null);
              setEnableError(null);
              setAccountId("");
              setToken("");
              testPlatform.reset();
            }}
          />
          {(begin.error || poll.error || apply.error || stateQuery.error) && <div className={s.errorBox}><SysFailIcon size={16} />{textFromError(begin.error || poll.error || apply.error || stateQuery.error)}</div>}
        </main>
      </div>
    </SectionShell>
  );
}
