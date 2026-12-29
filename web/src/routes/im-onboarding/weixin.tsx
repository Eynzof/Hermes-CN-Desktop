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
} from "@/hooks/use-home-channel";
import { PairingRequests } from "@/components/pairing/pairing-requests";
import { isHomeChannelUnsupportedError, parseHomeChannelError } from "@/lib/home-channel";
import { buildImDiagnosticBundle, buildImDiagnosticPrompt } from "@/lib/im-onboarding-diagnostics";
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

function unquoteDotenvLike(raw: string): string {
  const trimmed = raw.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

/** Matches Rust `im_onboarding::redacted` 4-byte SHA-256 fingerprint prefix (`sha256:xxxxxxxx`). */
async function canonicalShortFingerprint(raw: string): Promise<string | null> {
  const value = unquoteDotenvLike(raw);
  if (!value || typeof globalThis.crypto?.subtle?.digest !== "function") return null;
  try {
    const buf = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
    const hex = Array.from(new Uint8Array(buf).slice(0, 4))
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
    return `sha256:${hex}`;
  } catch {
    return null;
  }
}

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
  const [switchingHome, setSwitchingHome] = useState(false);
  const [botSwitchHomeWarning, setBotSwitchHomeWarning] = useState<{ profile: string; message: string } | null>(null);
  const [homeClearError, setHomeClearError] = useState<{
    profile: string;
    message: string;
    phase: "before_apply" | "before_enable";
  } | null>(null);
  const [enableError, setEnableError] = useState<{ profile: string; message: string } | null>(null);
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
  const status = pollResult?.status ?? flow?.status;
  const credential = pollResult?.credentialSummary;
  const isRemote = runtime.isRemote();
  const busy =
    isRemote ||
    switchingHome ||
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
  const canApplyQr = Boolean(
    credential &&
    pollResult?.status === "confirmed" &&
    flow?.flowId &&
    consumedFlowId !== flow.flowId,
  );
  // Explicit credential precedence: any manual input overrides a confirmed QR flow
  // (partial manual input blocks save instead of silently falling back to QR/saved).
  const useManualCredentials = hasCompleteManualCredentials;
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
    setBotSwitchHomeWarning(null);
    setHomeClearError(null);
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
  const settings = ({ useSaved }: { useSaved: boolean }) => {
    const patch: Record<string, string> = {
      WEIXIN_DM_POLICY: dmPolicyValue,
      WEIXIN_ALLOW_ALL_USERS: dmPolicy === "open" ? "true" : "false",
      WEIXIN_GROUP_POLICY: "disabled",
      WEIXIN_GROUP_ALLOWED_USERS: "",
    };
    if (!useSaved || baseUrlEdited) {
      const trimmedBaseUrl = baseUrl.trim().replace(/\/$/, "");
      if (trimmedBaseUrl) patch.WEIXIN_BASE_URL = trimmedBaseUrl;
    }
    if (!useSaved || cdnBaseUrlEdited) {
      const trimmedCdnBaseUrl = cdnBaseUrl.trim().replace(/\/$/, "");
      if (trimmedCdnBaseUrl) patch.WEIXIN_CDN_BASE_URL = trimmedCdnBaseUrl;
    }
    if (dmPolicy === "allowlist") {
      if (!keepSavedAllowlist) {
        patch.WEIXIN_ALLOWED_USERS = compactList([
          ...(useScannedUserId ? [WEIXIN_SCANNED_USER_ID_TOKEN] : []),
          ...splitAllowedUsers(allowedUsers),
        ]);
      }
    } else {
      patch.WEIXIN_ALLOWED_USERS = "";
    }
    // Never rewrite WEIXIN_HOME_CHANNEL from the scanned user ID; only forward an explicit
    // manual override so clearing Home via <HomeChannelCard /> stays clear on subsequent saves.
    if (homeChannel.trim()) {
      patch.WEIXIN_HOME_CHANNEL = homeChannel.trim();
    }
    return patch;
  };
  const save = async () => {
    if (hasPartialManualCredentials || switchingHome) return;
    const isNewCredentialSave = useQrCredentials || useManualCredentials;
    const useSaved = useSavedCredentials;
    const submittedFlowId = useQrCredentials ? flow?.flowId : undefined;
    const hadSavedAccount = Boolean(configured.WEIXIN_ACCOUNT_ID?.isSet);
    const previousAccountFingerprint = configured.WEIXIN_ACCOUNT_ID?.fingerprint ?? null;
    const previousAccountRedacted = configured.WEIXIN_ACCOUNT_ID?.redactedValue ?? null;
    const qrAccountFingerprint = useQrCredentials ? credential?.accountId?.fingerprint ?? null : null;
    const qrAccountRedacted = useQrCredentials ? credential?.accountId?.redactedValue ?? null : null;
    const originFence = captureHomeChannelWriteFence(() => mountedRef.current);
    const originProfile = stateQuery.data?.currentProfile ?? activeProfile;
    const hasResidualHomeOnReconnect =
      isNewCredentialSave &&
      !hadSavedAccount &&
      Boolean(messagingPlatformQuery.data?.home_channel?.chat_id);

    setBotSwitchHomeWarning(null);
    setHomeClearError(null);
    setEnableError(null);

    // Step 1: When replacing an existing Weixin bot (or reconnecting with residual YAML Home),
    // clear the previous YAML Home FIRST before saving new credentials or enabling the new bot.
    const incomingPreFingerprint = useManualCredentials
      ? await canonicalShortFingerprint(trimmedAccountId)
      : qrAccountFingerprint;
    if (!isWriteFenceValid(originFence)) return;
    const switchedBotBeforeApply =
      isNewCredentialSave &&
      hadSavedAccount &&
      (previousAccountFingerprint && incomingPreFingerprint
        ? incomingPreFingerprint !== previousAccountFingerprint
        : previousAccountRedacted && qrAccountRedacted
          ? qrAccountRedacted !== previousAccountRedacted
          : false);

    let preClearedHome = false;
    if (switchedBotBeforeApply || hasResidualHomeOnReconnect) {
      setSwitchingHome(true);
      try {
        await clearHome.mutateAsync({
          platform: "weixin",
          profile: originProfile,
          fence: originFence,
        });
        preClearedHome = true;
      } catch (error) {
        if (isFenceAbortError(error) || !isWriteFenceValid(originFence)) return;
        if (isHomeChannelUnsupportedError(error)) {
          preClearedHome = true;
          setBotSwitchHomeWarning({
            profile: originProfile,
            message:
              "已检测到更换微信机器人，但当前内核暂不支持通过接口自动清空旧机器人的 YAML Home 频道绑定，升级内核后可一键清空。",
          });
        } else {
          setHomeClearError({
            profile: originProfile,
            message: parseHomeChannelError(error).message,
            phase: "before_apply",
          });
          return;
        }
      } finally {
        if (mountedRef.current) setSwitchingHome(false);
      }
    }
    if (!isWriteFenceValid(originFence)) return;

    // Step 2: Persist credentials/settings via Rust im_onboarding_apply.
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
        expectedHermesHome: (useQrCredentials ? flowHomeRef.current : undefined) || stateQuery.data?.hermesHome,
      });
    } catch {
      return;
    }
    if (!mountedRef.current) return;
    setResult(next);
    // Consume the one-shot QR flow / clear manual credentials so follow-up policy edits
    // on this mounted page stay on the saved-credentials path and send 0 enable PUTs.
    if (submittedFlowId) setConsumedFlowId(submittedFlowId);
    if (useManualCredentials) {
      setAccountId("");
      setToken("");
    }
    if (!isNewCredentialSave) return;

    // Step 2.5 (fallback when replacement was only detected via apply.written):
    // clear old YAML Home BEFORE enabling the new bot.
    const nextAccountFingerprint =
      next.written?.WEIXIN_ACCOUNT_ID?.fingerprint ?? qrAccountFingerprint;
    const nextAccountRedacted =
      next.written?.WEIXIN_ACCOUNT_ID?.redactedValue ?? qrAccountRedacted;
    const switchedBotAfterApply =
      !preClearedHome &&
      hadSavedAccount &&
      (previousAccountFingerprint && nextAccountFingerprint
        ? nextAccountFingerprint !== previousAccountFingerprint
        : previousAccountRedacted && nextAccountRedacted
          ? nextAccountRedacted !== previousAccountRedacted
          : false);

    if (switchedBotAfterApply) {
      if (!isWriteFenceValid(originFence)) return;
      try {
        await clearHome.mutateAsync({
          platform: "weixin",
          profile: originProfile,
          fence: originFence,
        });
      } catch (error) {
        if (isFenceAbortError(error) || !isWriteFenceValid(originFence)) return;
        if (isHomeChannelUnsupportedError(error)) {
          setBotSwitchHomeWarning({
            profile: originProfile,
            message:
              "已切换到新微信机器人，但当前内核暂不支持通过接口自动清空旧机器人的 YAML Home 频道绑定，升级内核后可一键清空。",
          });
        } else {
          setHomeClearError({
            profile: originProfile,
            message: parseHomeChannelError(error).message,
            phase: "before_enable",
          });
          return;
        }
      }
    }

    // Step 3: Only after old YAML Home is cleared (or cn.16 404/405 warned), restore enabled:true.
    if (!isWriteFenceValid(originFence)) return;
    try {
      await enablePlatform.mutateAsync({ profile: originProfile, fence: originFence });
    } catch (error) {
      if (isFenceAbortError(error) || !isWriteFenceValid(originFence)) return;
      setEnableError({
        profile: originProfile,
        message: textFromError(error) ?? "重新启用微信失败",
      });
    }
  };
  const retryClearHomeAndEnable = async () => {
    if (!homeClearError || isRemote) return;
    if (homeClearError.phase === "before_apply") {
      await save();
      return;
    }
    const originFence = captureHomeChannelWriteFence(() => mountedRef.current);
    const targetProfile = homeClearError.profile;
    try {
      await clearHome.mutateAsync({
        platform: "weixin",
        profile: targetProfile,
        fence: originFence,
      });
      if (!isWriteFenceValid(originFence)) return;
      setHomeClearError(null);
      try {
        await enablePlatform.mutateAsync({ profile: targetProfile, fence: originFence });
        if (isWriteFenceValid(originFence)) setEnableError(null);
      } catch (error) {
        if (isFenceAbortError(error) || !isWriteFenceValid(originFence)) return;
        setEnableError({
          profile: targetProfile,
          message: textFromError(error) ?? "重新启用微信失败",
        });
      }
    } catch (error) {
      if (isFenceAbortError(error) || !isWriteFenceValid(originFence)) return;
      if (isHomeChannelUnsupportedError(error)) {
        setHomeClearError(null);
        setBotSwitchHomeWarning({
          profile: targetProfile,
          message:
            "当前内核暂不支持通过接口自动清空旧机器人的 YAML Home 频道绑定，升级内核后可一键清空。",
        });
      } else {
        setHomeClearError({
          profile: targetProfile,
          message: parseHomeChannelError(error).message,
          phase: "before_enable",
        });
      }
    }
  };
  const retryClearHomeOnly = async () => {
    if (!botSwitchHomeWarning || isRemote) return;
    const originFence = captureHomeChannelWriteFence(() => mountedRef.current);
    const targetProfile = botSwitchHomeWarning.profile;
    try {
      await clearHome.mutateAsync({
        platform: "weixin",
        profile: targetProfile,
        fence: originFence,
      });
      if (isWriteFenceValid(originFence)) setBotSwitchHomeWarning(null);
    } catch (error) {
      if (isFenceAbortError(error) || !isWriteFenceValid(originFence)) return;
      setBotSwitchHomeWarning({
        profile: targetProfile,
        message: isHomeChannelUnsupportedError(error)
          ? "当前内核仍暂不支持通过接口清空 Home 频道，升级内核后再试。"
          : `清空旧机器人 Home 频道失败：${parseHomeChannelError(error).message}`,
      });
    }
  };
  const retryEnable = async () => {
    if (!enableError || isRemote) return;
    const originFence = captureHomeChannelWriteFence(() => mountedRef.current);
    const targetProfile = enableError.profile;
    try {
      await enablePlatform.mutateAsync({ profile: targetProfile, fence: originFence });
      if (isWriteFenceValid(originFence)) setEnableError(null);
    } catch (error) {
      if (isFenceAbortError(error) || !isWriteFenceValid(originFence)) return;
      setEnableError({
        profile: targetProfile,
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
          <div className={s.sectionActions}><button className={`${s.btn} ${s.primary}`} onClick={() => void save()} disabled={busy || hasPartialManualCredentials || !(useQrCredentials || useManualCredentials || canApplySaved) || !allowPolicyReady}><ChatSaveIcon size={16} />{useQrCredentials || useManualCredentials ? "保存并启动网关" : canApplySaved ? "保存设置并重启网关" : "重新启动网关"}</button></div>
          <ApplyResult result={result} />
          {homeClearError ? (
            <div className={s.errorBox} role="alert" data-testid="weixin-home-clear-error">
              <SysFailIcon size={16} />
              <span>
                {homeClearError.phase === "before_apply"
                  ? `已中止切换新微信机器人：清空旧机器人 Home 频道失败（${homeClearError.message}）。`
                  : `新微信机器人凭据已保存，但清空旧机器人 Home 频道失败，暂未启用新账号（${homeClearError.message}）。`}
              </span>
              <button className={s.inlineBtn} type="button" onClick={() => void retryClearHomeAndEnable()} disabled={busy}>
                {homeClearError.phase === "before_apply" ? "重试清空旧 Home 并保存" : "重试清空旧 Home 并启用"}
              </button>
            </div>
          ) : null}
          {enableError ? (
            <div className={s.errorBox} role="alert" data-testid="weixin-enable-error">
              <SysFailIcon size={16} />
              <span>微信凭据已保存，但重新启用平台失败：{enableError.message}</span>
              <button className={s.inlineBtn} type="button" onClick={() => void retryEnable()} disabled={busy}>
                重试启用
              </button>
            </div>
          ) : null}
          {botSwitchHomeWarning ? (
            <div className={s.actionFeedback} data-tone="info" role="status" data-testid="weixin-home-clear-warning">
              <div>
                <b>旧机器人 Home 频道清理提示</b>
                <span>{botSwitchHomeWarning.message}</span>
              </div>
              <button className={s.inlineBtn} type="button" onClick={() => void retryClearHomeOnly()} disabled={busy}>
                重试清空旧 Home
              </button>
            </div>
          ) : null}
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
              setBotSwitchHomeWarning(null);
              setHomeClearError(null);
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
