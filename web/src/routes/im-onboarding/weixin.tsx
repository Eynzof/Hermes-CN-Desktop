import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChatSaveIcon, SysFailIcon } from "@hermes/icons";
import type {
  ImOnboardingApplyResult,
  ImOnboardingBeginResult,
  ImOnboardingPollResult,
} from "@hermes/protocol";
import { Collapsible } from "@/components/ui/collapsible";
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
  useClearHomeChannel,
  useEnableMessagingPlatform,
  useHomeChannelConnectionScope,
} from "@/hooks/use-home-channel";
import {
  buildImDiagnosticBundle,
  buildImDiagnosticPrompt,
  explainMessagingFailure,
} from "@/lib/im-onboarding-diagnostics";
import {
  buildWeixinSettingsPatch,
  validateWeixinManualCredentials,
} from "@/lib/weixin-onboarding-replacement";
import { useProfileDisplayResolver } from "@/hooks/use-profile-display";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { runtime } from "@/lib/runtime";
import { SectionShell } from "../section-shell";
import s from "../im-onboarding.module.css";
import { AccessControlCard, normalizeEditableDmPolicy } from "./access-control-card";
import { ConnectionDetailsDrawer } from "./connection-details-drawer";
import { GatewayKeepaliveCard, GatewayReadyStrip } from "./gateway-keepalive-card";
import { ImHeroBand } from "./im-hero-band";
import { PlatformEnhancementsCard } from "./platform-enhancements-card";
import { ImPlatformTabs } from "./platform-tabs";
import { SetupQrCard } from "./setup-qr-card";
import {
  ApplyResult,
  Field,
  HomeChannelCard,
  isSet,
  last,
  splitAllowedUsers,
  startSerialPolling,
  textFromError,
  uniqueAllowedUserCount,
  useGatewayStartControl,
  type DmPolicy,
} from "./shared";
import { useWeixinSaveController } from "./use-weixin-save";
import { WeixinRecoveryBanners } from "./weixin-recovery-banners";

const WEIXIN_SCANNED_USER_ID_TOKEN = "__HERMES_SCANNED_WEIXIN_USER_ID__";
const DEFAULT_WEIXIN_BASE_URL = "https://ilinkai.weixin.qq.com";
const DEFAULT_WEIXIN_CDN_BASE_URL = "https://novac2c.cdn.weixin.qq.com/c2c";

const SETUP_POLICY_OPTIONS = [
  { value: "allowlist", label: "仅限扫码本人（默认）" },
  { value: "pairing", label: "陌生人先申请我批准" },
  { value: "open", label: "所有私聊可用" },
] as const;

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
  const apply = useApplyImOnboarding("weixin", { skipRestartPrompt: true });
  const enablePlatform = useEnableMessagingPlatform("weixin");
  const clearHome = useClearHomeChannel();
  const messagingPlatformQuery = useMessagingPlatform("weixin");
  const testPlatform = useTestMessagingPlatform("weixin");
  const createAndSendSession = useCreateAndSendSession();
  const profileDisplay = useProfileDisplayResolver();

  const [dmPolicyDraft, setDmPolicyDraft] = useState<DmPolicy | null>(null);
  const [lastSavedDmPolicy, setLastSavedDmPolicy] = useState<DmPolicy | null>(null);
  const [allowedUsers, setAllowedUsers] = useState("");
  const [rescanOpen, setRescanOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [manualOpenInSetup, setManualOpenInSetup] = useState(false);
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
  const [diagnosticPending, setDiagnosticPending] = useState(false);
  const [diagnosticError, setDiagnosticError] = useState<string | null>(null);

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
  const savedDmPolicy: DmPolicy = (() => {
    const raw = (configured.WEIXIN_DM_POLICY?.value ?? configured.WEIXIN_DM_POLICY?.redactedValue)
      ?.trim()
      .toLowerCase();
    if (raw === "open" || configured.WEIXIN_ALLOW_ALL_USERS?.value?.trim().toLowerCase() === "true") {
      return "open";
    }
    if (raw === "allowlist") return "allowlist";
    return lastSavedDmPolicy ?? "pairing";
  })();
  const dmPolicy: DmPolicy = dmPolicyDraft ?? savedDmPolicy;
  const setDmPolicy = useCallback((value: DmPolicy) => setDmPolicyDraft(value), []);

  const status = pollResult?.status ?? flow?.status;
  const credential = pollResult?.credentialSummary;
  const isRemote = runtime.isRemote();
  const initialReadsReady =
    !isRemote &&
    Boolean(stateQuery.data) &&
    !stateQuery.isPending &&
    !messagingPlatformQuery.isPending;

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
  const useManualCredentials = hasCompleteManualCredentials && !manualValidationError;
  const useQrCredentials = !hasManualCredentialInput && canApplyQr;
  const canApplySaved = Boolean(
    (configured.WEIXIN_ACCOUNT_ID?.isSet && configured.WEIXIN_TOKEN?.isSet) ||
      result?.ok ||
      messagingPlatformQuery.data?.configured,
  );
  const useSavedCredentials = !hasManualCredentialInput && !canApplyQr && canApplySaved;
  const scannedUserId = useQrCredentials && isSet(credential?.userId) ? credential.userId : null;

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
      homeChannel: "",
    });

  const {
    transitioning,
    pauseError,
    homeClearRecovery,
    enableError,
    save,
    retryClearHomeAndEnable,
    retryEnable,
    clearTransientErrors,
    clearAllOnDisconnect,
  } = useWeixinSaveController({
    activeProfile,
    connectionScope,
    mountedRef,
    observedHome,
    stateData: stateQuery.data,
    stateQueryIsFetching: stateQuery.isFetching,
    stateDataUpdatedAt: stateQuery.dataUpdatedAt,
    configured,
    platformInfo: messagingPlatformQuery.data,
    platformQueryIsError: messagingPlatformQuery.isError,
    platformQueryIsPending: messagingPlatformQuery.isPending,
    platformQueryIsFetching: messagingPlatformQuery.isFetching,
    platformDataUpdatedAt: messagingPlatformQuery.dataUpdatedAt,
    initialReadsReady,
    hasPartialManualCredentials,
    manualValidationError,
    useQrCredentials,
    useManualCredentials,
    useSavedCredentials,
    trimmedAccountId,
    trimmedToken,
    baseUrl,
    flowId: flow?.flowId,
    flowHomeRef,
    credential,
    buildSettings: settings,
    applyMutateAsync: apply.mutateAsync,
    clearHomeMutateAsync: clearHome.mutateAsync,
    enableMutateAsync: enablePlatform.mutateAsync,
    onApplied: (next, meta) => {
      setResult(next);
      setLastSavedDmPolicy(dmPolicy);
      if (meta.submittedFlowId) {
        setConsumedFlowId(meta.submittedFlowId);
        setDmPolicyDraft(null);
        setRescanOpen(false);
      }
      if (meta.useManualCredentials) {
        if (meta.supersededQrFlowId) setConsumedFlowId(meta.supersededQrFlowId);
        setFlow(null);
        setPollResult(null);
        flowHomeRef.current = undefined;
        setAccountId("");
        setToken("");
        setDmPolicyDraft(null);
        setRescanOpen(false);
      }
      if (!meta.submittedFlowId && !meta.useManualCredentials) {
        setDmPolicyDraft(null);
        setAllowedUsers("");
      }
    },
  });

  const busy =
    isRemote ||
    transitioning ||
    begin.isPending ||
    poll.isPending ||
    apply.isPending ||
    clearHome.isPending ||
    enablePlatform.isPending;

  const start = () => {
    begin.reset();
    poll.reset();
    testPlatform.reset();
    setFlow(null);
    setPollResult(null);
    setConsumedFlowId(null);
    setResult(null);
    clearTransientErrors();
    flowHomeRef.current = undefined;
    const startedHome = stateQuery.data?.hermesHome;
    begin.mutate(
      { platform: "weixin" },
      {
        onSuccess: (next) => {
          if (!mountedRef.current) return;
          flowHomeRef.current = startedHome;
          setFlow(next);
          setPollResult(null);
          setResult(null);
        },
      },
    );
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

  const qrPollActive =
    Boolean(flow?.flowId) &&
    pollResult?.status !== "confirmed" &&
    pollResult?.status !== "expired";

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
    if (useQrCredentials && scannedUserId && dmPolicy === "pairing" && !dmPolicyDraft) {
      setDmPolicy("allowlist");
    }
  }, [useQrCredentials, scannedUserId?.fingerprint, dmPolicy, dmPolicyDraft, setDmPolicy]);

  const explicitlyDisabled =
    messagingPlatformQuery.data?.state === "disabled" ||
    (messagingPlatformQuery.data?.configured === true &&
      messagingPlatformQuery.data?.enabled === false &&
      messagingPlatformQuery.data?.state !== "connected");
  const connectedView =
    canApplySaved &&
    (!explicitlyDisabled || Boolean(homeClearRecovery && detailsOpen)) &&
    !(manualOpenInSetup && hasManualCredentialInput);

  useEffect(() => {
    if (connectedView && manualOpenInSetup && !hasManualCredentialInput) {
      setManualOpenInSetup(false);
    }
  }, [connectedView, manualOpenInSetup, hasManualCredentialInput]);

  const canSubmitSave =
    !busy &&
    initialReadsReady &&
    !hasPartialManualCredentials &&
    !manualValidationError &&
    (useQrCredentials || useManualCredentials || canApplySaved) &&
    allowPolicyReady;

  const saveButtonLabel =
    useQrCredentials || hasManualCredentialInput
      ? "保存并启动网关"
      : canApplySaved
        ? "保存设置并重启网关"
        : "重新启动网关";
  const manualFormDirty = hasManualCredentialInput || baseUrlEdited || cdnBaseUrlEdited;
  const manualSaveLabel =
    connectedView && !manualFormDirty ? "保存凭据或接口变更" : saveButtonLabel;
  const canSubmitManualSave =
    connectedView && !manualFormDirty ? false : canSubmitSave;

  const policyDirty = Boolean(
    (dmPolicyDraft !== null && dmPolicy !== savedDmPolicy) || manualAllowedCount > 0,
  );

  const diagnosticBundle = useMemo(
    () =>
      buildImDiagnosticBundle({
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
      }),
    [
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
    ],
  );

  const askHermesToDiagnose = async () => {
    setDiagnosticError(null);
    setDiagnosticPending(true);
    try {
      await createAndSendSession(
        { text: buildImDiagnosticPrompt(diagnosticBundle), attachments: [] },
        { updateAttachment: () => undefined },
      );
    } catch (error) {
      setDiagnosticError(textFromError(error) ?? "没能打开排查对话，请稍后再试");
    } finally {
      setDiagnosticPending(false);
    }
  };

  const currentProfile = stateQuery.data?.currentProfile ?? activeProfile;
  const displayProfile = profileDisplay.format(currentProfile);
  const rawPlatform = messagingPlatformQuery.data;
  const problem =
    rawPlatform && rawPlatform.state !== "connected" && rawPlatform.error_message
      ? explainMessagingFailure("weixin", rawPlatform.error_message)
      : null;

  const manualFields = (
    <div className={s.anchorBlock}>
      <Field label="微信接入账号" desc="扫码成功后自动带出；恢复旧配置时才需要手动填。" meta="WEIXIN_ACCOUNT_ID">
        <input
          value={accountId}
          onChange={(e) => setAccountId(e.target.value)}
          placeholder={last(credential?.accountId ?? configured.WEIXIN_ACCOUNT_ID)}
        />
      </Field>
      <Field label="微信接入口令" desc="敏感信息，只保存在当前档案。" meta="WEIXIN_TOKEN">
        <input
          type="password"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder={last(credential?.token ?? configured.WEIXIN_TOKEN)}
        />
      </Field>
      {hasPartialManualCredentials ? (
        <div className={s.errorBox} role="alert" data-testid="weixin-partial-manual-error">
          <SysFailIcon size={16} aria-hidden="true" />
          <span>
            切换或手动填写微信账号时，必须同时填写新的微信接入账号和接入口令；仅修改访问策略请将这两栏留空。
          </span>
        </div>
      ) : null}
      {manualValidationError ? (
        <div className={s.errorBox} role="alert" data-testid="weixin-invalid-manual-error">
          <SysFailIcon size={16} aria-hidden="true" />
          <span>{manualValidationError}</span>
        </div>
      ) : null}
      <Field label="消息接口地址" desc="保持默认即可，不确定就别改。" meta="WEIXIN_BASE_URL">
        <input
          value={baseUrl}
          onChange={(e) => {
            setBaseUrl(e.target.value);
            setBaseUrlEdited(true);
          }}
        />
      </Field>
      <Field label="媒体接口地址" desc="用于图片、文件等媒体内容，默认即可。" meta="WEIXIN_CDN_BASE_URL">
        <input
          value={cdnBaseUrl}
          onChange={(e) => {
            setCdnBaseUrl(e.target.value);
            setCdnBaseUrlEdited(true);
          }}
        />
      </Field>
      <div className={s.sectionActions}>
        <button
          type="button"
          className={`${s.btn} ${s.primary}`}
          onClick={() => void save()}
          disabled={!canSubmitManualSave}
        >
          <ChatSaveIcon size={16} aria-hidden="true" />
          <span>{manualSaveLabel}</span>
        </button>
        {!isRemote && !initialReadsReady ? (
          <small className={s.scopeNote}>正在读取当前微信绑定与平台状态…</small>
        ) : null}
      </div>
    </div>
  );

  const qrCard = (
    <SetupQrCard
      title="用手机微信扫一扫"
      status={status}
      statusMessage={pollResult?.message ?? flow?.message}
      qrData={pollResult?.qrScanData ?? flow?.qrScanData}
      qrUrl={pollResult?.qrUrl ?? flow?.qrUrl}
      qrCaption="默认 8 分钟有效，过期后会自动刷新几次"
      bullets={[
        "用个人微信扫码确认即可直接绑定，不需要配置企业微信或开发者后台权限。",
        "默认仅放行扫码本人或按需批准，账号和口令只保存在当前本机档案。",
        "支持文字、图片、文件、视频与语音消息收发；若长时间未互动登录态失效，随时可一键重扫。",
      ]}
      policySelector={
        connectedView
          ? undefined
          : {
              label: "接入后谁可以私聊",
              value: normalizeEditableDmPolicy(dmPolicy),
              options: SETUP_POLICY_OPTIONS,
              onChange: (next) => setDmPolicy(next as DmPolicy),
            }
      }
      onStart={start}
      startBusy={begin.isPending}
      onPollOnce={pollOnce}
      polling={qrPollActive}
      pollBusy={poll.isPending}
      manualLabel={connectedView ? undefined : "已有账号？手动恢复旧配置与接口地址"}
      manualOpen={connectedView ? false : manualOpenInSetup}
      onManualOpenChange={(next) => {
        setManualOpenInSetup(next);
        if (next) setDetailsOpen(true);
      }}
      manualPanel={connectedView ? undefined : manualFields}
      footerSlot={
        <>
          {credential ? (
            <div className={s.identityNote}>
              <b>已拿到微信扫码信息</b>
              <span>
                账号 <code>{last(credential.accountId)}</code> 和口令会自动保存；默认主通道请在绑定后的「默认主通道」卡片设置，或由首条获准私聊自动绑定。
              </span>
            </div>
          ) : null}
          {!(connectedView ? hasManualCredentialInput : manualOpenInSetup) ? (
            <div className={s.sectionActions}>
              <button
                type="button"
                className={`${s.btn} ${s.primary}`}
                onClick={() => void save()}
                disabled={!canSubmitSave}
              >
                <ChatSaveIcon size={16} aria-hidden="true" />
                <span>{saveButtonLabel}</span>
              </button>
              {!isRemote && !initialReadsReady ? (
                <small className={s.scopeNote}>正在读取当前微信绑定与平台状态…</small>
              ) : null}
            </div>
          ) : null}
          <ApplyResult result={result} />
        </>
      }
    />
  );

  const recoveryBanners = (
    <WeixinRecoveryBanners
      pauseError={pauseError}
      homeClearRecovery={homeClearRecovery}
      enableError={enableError}
      busy={busy}
      onRetryClearHome={() => void retryClearHomeAndEnable()}
      onRetryEnable={() => void retryEnable()}
    />
  );

  const accountSummary = configured.WEIXIN_ACCOUNT_ID?.isSet
    ? `个人微信接入（${last(configured.WEIXIN_ACCOUNT_ID)}）· 后台自动拉取新消息`
    : "个人微信接入 · 后台自动拉取新消息";

  return (
    <SectionShell
      title="消息接入"
      sub="在聊天工具中随时与 Hermes 对话"
      tabs={<ImPlatformTabs active="weixin" profileLabel={displayProfile} />}
    >
      <div className={s.wrap}>
        <main className={s.mainCol}>
          <ImHeroBand
            platform="weixin"
            connectedView={connectedView}
            subtitle={
              connectedView
                ? accountSummary
                : "用手机微信扫码确认即可接入，桌面端会保存账号并在后台自动拉取新消息。"
            }
            setupSteps={["扫码绑定", "试发消息"]}
            setupActiveStep={canApplyQr ? 2 : 1}
            platformInfo={messagingPlatformQuery.data}
            statusData={statusQuery.data}
            hasSavedCredentials={canApplySaved}
            problem={problem}
            testResult={testPlatform.data}
            testError={testPlatform.error}
            testPending={testPlatform.isPending}
            onTest={() => testPlatform.mutate()}
            rescanOpen={rescanOpen || (Boolean(flow) && consumedFlowId !== flow?.flowId)}
            onToggleRescan={() => {
              if (rescanOpen || (Boolean(flow) && consumedFlowId !== flow?.flowId)) {
                setRescanOpen(false);
                setFlow(null);
                setPollResult(null);
              } else {
                setRescanOpen(true);
              }
            }}
            rescanDisabled={busy}
            gatewayStart={gatewayStart}
            extraBanner={recoveryBanners}
          />

          {!connectedView ? (
            <>
              {qrCard}
              <GatewayReadyStrip
                platform="weixin"
                gatewayRunning={statusQuery.data?.gateway_running}
              />
              {canApplySaved || Boolean(problem) ? (
                <ConnectionDetailsDrawer
                  platform="weixin"
                  platformLabel="微信"
                  summaryLabel="连接详情、排障日志与清除旧凭证"
                  summaryRows={[
                    { label: "接入账号", value: last(configured.WEIXIN_ACCOUNT_ID) },
                    { label: "认证口令", value: last(configured.WEIXIN_TOKEN) },
                    { label: "连接方式", value: "HTTP 长轮询" },
                  ]}
                  diagnosticBundle={diagnosticBundle}
                  onAskHermes={askHermesToDiagnose}
                  askingHermes={diagnosticPending}
                  askError={diagnosticError}
                  platformInfo={messagingPlatformQuery.data}
                  hasSavedCredentials={canApplySaved}
                  onDisconnected={() => {
                    clearAllOnDisconnect();
                    setFlow(null);
                    setPollResult(null);
                    setConsumedFlowId(null);
                    setResult(null);
                    setAccountId("");
                    setToken("");
                    testPlatform.reset();
                  }}
                />
              ) : null}
            </>
          ) : (
            <>
              <Collapsible open={rescanOpen || (Boolean(flow) && consumedFlowId !== flow?.flowId)}>
                <div className={s.anchorBlock}>{qrCard}</div>
              </Collapsible>

              <GatewayKeepaliveCard platform="weixin" />

              <div className={s.twoColRow}>
                <HomeChannelCard platform="weixin" platformLabel="微信" />

                <AccessControlCard
                  platform="weixin"
                  editablePolicy={{
                    value: normalizeEditableDmPolicy(dmPolicy),
                    onChange: (next) => setDmPolicy(next),
                    dirty: policyDirty && !hasManualCredentialInput && !useQrCredentials,
                    canSave: canSubmitSave,
                    busy,
                    saveLabel: "保存设置并重启网关",
                    onSave: () => void save(),
                    onReset: () => {
                      setDmPolicyDraft(null);
                      setAllowedUsers("");
                    },
                    allowlistSummary: configured.WEIXIN_ALLOWED_USERS?.isSet
                      ? `扫码本人（${last(configured.WEIXIN_ALLOWED_USERS)}）`
                      : null,
                    allowedUsersInput: allowedUsers,
                    onAllowedUsersChange: (next) => {
                      setAllowedUsers(next);
                      if (next.trim() && dmPolicy !== "allowlist") {
                        setDmPolicy("allowlist");
                      }
                    },
                    allowlistPlaceholder: "wxid_xxx,wxid_yyy",
                    allowlistHint: "输入额外允许的微信用户 ID，多个用英文逗号分隔；留空保留已保存名单。",
                  }}
                  groupChat={{
                    supported: false,
                    title: "个人微信当前仅支持私聊对话",
                    description: "支持文字、图片、文件、视频与语音消息；无需配置开发者后台权限",
                  }}
                  footerFeedback={!rescanOpen && !flow ? <ApplyResult result={result} /> : null}
                />
              </div>

              <PlatformEnhancementsCard platform="weixin" gatewayStart={gatewayStart} />

              <ConnectionDetailsDrawer
                platform="weixin"
                platformLabel="微信"
                summaryLabel="连接详情、手动恢复旧账号与接口地址、排障日志"
                open={detailsOpen}
                onOpenChange={setDetailsOpen}
                summaryRows={[
                  { label: "接入账号", value: last(configured.WEIXIN_ACCOUNT_ID) },
                  { label: "认证口令", value: last(configured.WEIXIN_TOKEN) },
                  { label: "连接方式", value: "HTTP 长轮询" },
                ]}
                manualSection={manualFields}
                diagnosticBundle={diagnosticBundle}
                onAskHermes={askHermesToDiagnose}
                askingHermes={diagnosticPending}
                askError={diagnosticError}
                platformInfo={messagingPlatformQuery.data}
                hasSavedCredentials={canApplySaved}
                onDisconnected={() => {
                  clearAllOnDisconnect();
                  setFlow(null);
                  setPollResult(null);
                  setConsumedFlowId(null);
                  setResult(null);
                  setAccountId("");
                  setToken("");
                  setRescanOpen(false);
                  testPlatform.reset();
                }}
              />
            </>
          )}

          {begin.error || poll.error || apply.error || stateQuery.error ? (
            <div className={s.errorBox} role="alert">
              <SysFailIcon size={16} aria-hidden="true" />
              <span>{textFromError(begin.error || poll.error || apply.error || stateQuery.error)}</span>
            </div>
          ) : null}
        </main>
      </div>
    </SectionShell>
  );
}
