import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ChatSaveIcon,
  ImQrScanIcon,
  ImRefreshIcon,
  NavExternalIcon,
  SysFailIcon,
} from "@hermes/icons";
import type {
  ImOnboardingApplyResult,
  ImOnboardingBeginResult,
  ImOnboardingPollResult,
} from "@hermes/protocol";
import { useStatus } from "@/hooks/use-status";
import { useVisibleInterval } from "@/hooks/use-visible-interval";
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
  useEnableMessagingPlatform,
  useHomeChannelConnectionScope,
  type HomeChannelWriteFence,
} from "@/hooks/use-home-channel";
import { PairingRequests } from "@/components/pairing/pairing-requests";
import {
  buildImDiagnosticBundle,
  buildImDiagnosticPrompt,
  feishuCredentialsConfigured,
  reconcileFeishuPlatformInfo,
} from "@/lib/im-onboarding-diagnostics";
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
  copyText,
  DiagnosticAssistant,
  DisconnectPlatformSection,
  FEISHU_GROUP_SCOPE,
  FEISHU_RECEIVE_EVENT,
  FEISHU_RECOMMENDED_SCOPES,
  FEISHU_REQUIRED_SCOPES,
  Field,
  FlowSteps,
  Hero,
  HomeChannelCard,
  isSet,
  last,
  MessagingTestGuide,
  MetaStrip,
  openExternal,
  PolicyCard,
  QrPanel,
  Rail,
  ReviewTable,
  SectionTitle,
  splitAllowedUsers,
  textFromError,
  uniqueAllowedUserCount,
  useGatewayStartControl,
  type DmPolicy,
} from "./shared";

const FEISHU_DEVELOPER_URL = "https://open.feishu.cn/app";
const FEISHU_SCANNED_OPEN_ID_TOKEN = "__HERMES_SCANNED_FEISHU_OPEN_ID__";

function FeishuBackendChecklist({ groupEnabled }: { groupEnabled: boolean }) {
  const requiredScopeList = [
    ...FEISHU_REQUIRED_SCOPES,
    ...(groupEnabled ? [FEISHU_GROUP_SCOPE] : []),
  ];
  const requiredScopes = requiredScopeList.join("\n");
  const recommendedScopes = FEISHU_RECOMMENDED_SCOPES.join("\n");
  const importJson = JSON.stringify({
    scopes: {
      tenant: [...requiredScopeList, ...FEISHU_RECOMMENDED_SCOPES],
    },
  }, null, 2);

  return (
    <section className={`${s.section} ${s.backendChecklist}`}>
      <div className={s.checkIntro}>
        <div>
          <h3>飞书后台还要点几下</h3>
          <p>{groupEnabled
            ? "扫码只是把应用信息带回来。你已打开群聊高级选项，所以除了私聊权限，还要补上群聊 @ 消息权限，最后发布一次版本。"
            : "扫码只是把应用信息带回来。还要在飞书后台打开机器人、订阅消息事件、开启发送权限，最后发布一次版本，私聊才能用。"}</p>
        </div>
        <button className={`${s.btn} ${s.externalBtn}`} type="button" onClick={() => openExternal(FEISHU_DEVELOPER_URL)}>
          <NavExternalIcon size={16} />打开飞书开发者后台
        </button>
      </div>

      <div className={s.consoleSteps}>
        <div className={s.consoleStep}>
          <span>1</span>
          <b>先点上面的保存</b>
          <p>保存后桌面端会启动网关，飞书才能把消息发送过来。</p>
        </div>
        <div className={s.consoleStep}>
          <span>2</span>
          <b>订阅接收消息</b>
          <p>在「事件与回调」里选择长连接接收事件，然后添加「接收消息 v2.0」。{groupEnabled ? "群聊场景也需要在消息权限里勾选群聊 @ 消息。" : ""}</p>
          <code>{FEISHU_RECEIVE_EVENT}</code>
        </div>
        <div className={s.consoleStep}>
          <span>3</span>
          <b>开权限并发布</b>
          <p>权限加完以后记得创建版本并发布，否则飞书里看起来就像机器人没反应。</p>
        </div>
      </div>

      <div className={s.scopeGrid}>
        <div className={s.scopeBox}>
          <div className={s.scopeHead}><b>当前必须权限</b><button type="button" onClick={() => copyText(requiredScopes)}>复制</button></div>
          {requiredScopeList.map((scope) => <code key={scope}>{scope}</code>)}
          {!groupEnabled ? <small className={s.scopeNote}>默认只开通私聊；需要群聊时再到高级设置打开。</small> : null}
        </div>
        <div className={s.scopeBox}>
          <div className={s.scopeHead}><b>按需推荐</b><button type="button" onClick={() => copyText(recommendedScopes)}>复制</button></div>
          {FEISHU_RECOMMENDED_SCOPES.map((scope) => <code key={scope}>{scope}</code>)}
        </div>
      </div>

      <div className={s.importBox}>
        <div className={s.scopeHead}><b>权限导入 JSON</b><button type="button" onClick={() => copyText(importJson)}>复制 JSON</button></div>
        <pre>{importJson}</pre>
      </div>
    </section>
  );
}

export function FeishuScanSaveAction({ ready, busy, onSave, hasSavedCredentials = false }: {
  ready: boolean;
  busy: boolean;
  onSave: () => void;
  hasSavedCredentials?: boolean;
}) {
  return (
    <div className={s.sectionActions}>
      <button
        className={`${s.btn} ${s.primary}`}
        onClick={onSave}
        disabled={busy || !ready}
        aria-describedby={ready ? undefined : "feishu-scan-save-hint"}
      >
        <ChatSaveIcon size={16} />{hasSavedCredentials ? "保存设置并重启网关" : "保存并启动网关"}
      </button>
      {!ready && (
        <small id="feishu-scan-save-hint" className={s.scopeNote}>
          {hasSavedCredentials
            ? "请先补全访问策略（例如填写至少一个允许的 open_id），再保存设置。"
            : "请先完成扫码确认并设置访问策略，再保存新连接。"}
        </small>
      )}
    </div>
  );
}

export function FeishuRoute() {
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
  return <FeishuRouteInner key={`${activeProfile}:${homeEpoch}`} onObservedHome={onObservedHome} />;
}

function FeishuRouteInner({ onObservedHome }: { onObservedHome: (home: string | undefined) => void }) {
  const activeProfile = useActiveProfileName();
  const connectionScope = useHomeChannelConnectionScope();
  const gatewayStart = useGatewayStartControl();
  const stateQuery = useImOnboardingState("feishu");
  const statusQuery = useStatus();
  const begin = useBeginImOnboarding();
  const poll = usePollImOnboarding();
  const apply = useApplyImOnboarding("feishu");
  const enablePlatform = useEnableMessagingPlatform("feishu");
  const messagingPlatformQuery = useMessagingPlatform("feishu");
  const testPlatform = useTestMessagingPlatform("feishu");
  const createAndSendSession = useCreateAndSendSession();
  const domain = "feishu";
  const connectionMode = "websocket";
  const [dmPolicyDraft, setDmPolicyDraft] = useState<{ home?: string; value: DmPolicy } | null>(null);
  const [allowedUsers, setAllowedUsers] = useState("");
  const [includeScannedOpenId, setIncludeScannedOpenId] = useState(true);
  const [groupDraft, setGroupDraft] = useState<{ home: string; enabled: boolean } | null>(null);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [homeChannel, setHomeChannel] = useState("");
  const [flow, setFlow] = useState<ImOnboardingBeginResult | null>(null);
  const [pollResult, setPollResult] = useState<ImOnboardingPollResult | null>(null);
  const [consumedFlowId, setConsumedFlowId] = useState<string | null>(null);
  const [result, setResult] = useState<ImOnboardingApplyResult | null>(null);
  const [enableError, setEnableError] = useState<{
    profile: string;
    hermesHome?: string;
    message: string;
    fence: HomeChannelWriteFence;
  } | null>(null);
  const [diagnosticPending, setDiagnosticPending] = useState(false);
  const [diagnosticError, setDiagnosticError] = useState<string | null>(null);
  const qrAnchorRef = useRef<HTMLDivElement>(null);
  const flowHomeRef = useRef<string | undefined>(undefined);
  const lastStatusReconcileAtRef = useRef<number>(0);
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

  useEffect(() => {
    if (
      enableError &&
      (!isWriteFenceValid(enableError.fence) ||
        (enableError.hermesHome && observedHome && observedHome !== enableError.hermesHome))
    ) {
      setEnableError(null);
    }
  }, [activeProfile, connectionScope, enableError, observedHome]);

  const configured = stateQuery.data?.configured ?? {};
  const savedDmPolicy: DmPolicy =
    configured.FEISHU_ALLOW_ALL_USERS?.value?.trim().toLowerCase() === "true"
      ? "open"
      : configured.FEISHU_ALLOWED_USERS?.isSet
        ? "allowlist"
        : "pairing";
  const dmPolicy: DmPolicy =
    dmPolicyDraft && (dmPolicyDraft.home === undefined || dmPolicyDraft.home === stateQuery.data?.hermesHome)
      ? dmPolicyDraft.value
      : savedDmPolicy;
  const setDmPolicy = useCallback(
    (value: DmPolicy) => setDmPolicyDraft({ home: stateQuery.data?.hermesHome, value }),
    [stateQuery.data?.hermesHome],
  );
  const groupPolicy = groupDraft && groupDraft.home === stateQuery.data?.hermesHome
    ? (groupDraft.enabled ? "open" : "disabled")
    : stateQuery.data?.feishuGroupPolicy || "disabled";
  const groupEnabled = groupPolicy.trim().toLowerCase() !== "disabled";
  const status = pollResult?.status ?? flow?.status;
  const credential = pollResult?.credentialSummary;
  const isRemote = runtime.isRemote();
  const canApplyQr = Boolean(
    credential &&
    pollResult?.status === "confirmed" &&
    flow?.flowId &&
    consumedFlowId !== flow.flowId,
  );
  const scannedOpenId = canApplyQr && isSet(credential?.openId) ? credential.openId : null;
  const canApplySaved = Boolean(
    (configured.FEISHU_APP_ID?.isSet && configured.FEISHU_APP_SECRET?.isSet) || result?.ok,
  );
  const useSavedCredentials = !canApplyQr && canApplySaved;
  const busy = isRemote || begin.isPending || poll.isPending || apply.isPending || enablePlatform.isPending;
  const jumpToQr = () => qrAnchorRef.current?.scrollIntoView?.({ behavior: "smooth", block: "start" });

  const start = () => {
    begin.reset();
    poll.reset();
    testPlatform.reset();
    setResult(null);
    setEnableError(null);
    setConsumedFlowId(null);
    // Clear any prior profile's QR flow before starting a new one so a failed
    // re-Begin can never leave Profile A's flow paired with Profile B's home.
    setFlow(null);
    setPollResult(null);
    flowHomeRef.current = undefined;
    const startedHome = stateQuery.data?.hermesHome;
    begin.mutate({ platform: "feishu", domain }, {
      onSuccess: (next) => {
        if (!mountedRef.current) return;
        flowHomeRef.current = startedHome;
        setFlow(next);
        setPollResult(null);
        window.requestAnimationFrame(jumpToQr);
      },
    });
  };
  const pollOnce = () => {
    const flowId = flow?.flowId;
    if (!flowId) return;
    poll.mutate({ platform: "feishu", flowId }, {
      onSuccess: (next) => {
        if (mountedRef.current) setPollResult(next);
      },
    });
  };
  const qrPollActive = Boolean(flow?.flowId)
    && pollResult?.status !== "confirmed" && pollResult?.status !== "expired" && pollResult?.status !== "denied";
  useVisibleInterval(pollOnce, qrPollActive ? Math.max(2, flow?.intervalSeconds || 5) * 1000 : null, { catchUpOnVisible: true });
  useEffect(() => {
    if (canApplyQr && scannedOpenId && !dmPolicyDraft) {
      setDmPolicy("scanned");
      setIncludeScannedOpenId(true);
    }
  }, [canApplyQr, scannedOpenId?.fingerprint, dmPolicyDraft, setDmPolicy]);

  const knownProfile = stateQuery.data?.currentProfile?.trim() || undefined;
  const effectivePlatformInfo = reconcileFeishuPlatformInfo({
    platform: "feishu",
    currentProfile: knownProfile,
    statusData: statusQuery.data,
    platformInfo: messagingPlatformQuery.data,
    testResult: testPlatform.data,
  });

  // Whenever /api/messaging/platforms reports `disabled` while /api/status still holds
  // `connected` (including equal/missing timestamps), keep the conservative offline verdict
  // and immediately refresh /api/status once per platform fetch.
  useEffect(() => {
    const platformDataAt = messagingPlatformQuery.dataUpdatedAt || 1;
    if (
      messagingPlatformQuery.data?.state === "disabled" &&
      statusQuery.data?.gateway_platforms?.feishu?.state === "connected" &&
      effectivePlatformInfo?.state !== "connected" &&
      lastStatusReconcileAtRef.current !== platformDataAt
    ) {
      lastStatusReconcileAtRef.current = platformDataAt;
      void statusQuery.refetch?.();
    }
  }, [
    effectivePlatformInfo?.state,
    messagingPlatformQuery.data?.state,
    messagingPlatformQuery.dataUpdatedAt,
    statusQuery,
    statusQuery.data?.gateway_platforms?.feishu?.state,
  ]);

  const manualAllowedCount = uniqueAllowedUserCount(allowedUsers);
  const useScannedOpenId = Boolean(scannedOpenId) && (dmPolicy === "scanned" || (dmPolicy === "allowlist" && includeScannedOpenId));
  const dmPolicyTouched = Boolean(
    (dmPolicyDraft && (dmPolicyDraft.home === undefined || dmPolicyDraft.home === stateQuery.data?.hermesHome)) ||
    manualAllowedCount > 0 ||
    useScannedOpenId,
  );
  const preserveSavedAllowlist =
    useSavedCredentials &&
    Boolean(configured.FEISHU_ALLOWED_USERS?.isSet) &&
    !useScannedOpenId &&
    manualAllowedCount === 0 &&
    (!dmPolicyTouched || dmPolicy === "allowlist");
  const keepSavedAllowlist = preserveSavedAllowlist && dmPolicy === "allowlist";
  const shouldAutoHomeChannel = Boolean(scannedOpenId) && !homeChannel.trim();
  const settings = () => {
    const allowAll = dmPolicy === "open" ? "true" : "false";
    const allowedList = dmPolicy === "scanned"
      ? (useScannedOpenId ? FEISHU_SCANNED_OPEN_ID_TOKEN : "")
      : dmPolicy === "allowlist"
        ? compactList([
          ...(useScannedOpenId ? [FEISHU_SCANNED_OPEN_ID_TOKEN] : []),
          ...splitAllowedUsers(allowedUsers),
        ])
        : "";
    const patch: Record<string, string> = {
      FEISHU_ALLOW_ALL_USERS: allowAll,
      FEISHU_GROUP_POLICY: groupPolicy,
      FEISHU_REQUIRE_MENTION: "true",
    };
    if (!useSavedCredentials) {
      patch.FEISHU_DOMAIN = domain;
      patch.FEISHU_CONNECTION_MODE = connectionMode;
    }
    if (!preserveSavedAllowlist) {
      patch.FEISHU_ALLOWED_USERS = allowedList;
    }
    if (shouldAutoHomeChannel || homeChannel.trim()) {
      patch.FEISHU_HOME_CHANNEL = shouldAutoHomeChannel ? FEISHU_SCANNED_OPEN_ID_TOKEN : homeChannel.trim();
    }
    return patch;
  };
  const save = () => {
    const isNewCredentialSave = canApplyQr;
    const submittedFlowId = canApplyQr ? flow?.flowId : undefined;
    const originFence = captureHomeChannelWriteFence(() => mountedRef.current);
    const originProfile = knownProfile ?? activeProfile;
    const expectedHome = (canApplyQr ? flowHomeRef.current : undefined) || stateQuery.data?.hermesHome;
    setEnableError(null);
    apply.mutate({
      platform: "feishu",
      flowId: submittedFlowId,
      manualCredentials: undefined,
      settings: settings(),
      restartGateway: true,
      expectedHermesHome: expectedHome,
    }, {
      onSuccess: (next) => {
        if (mountedRef.current) {
          setResult(next);
          // Consume QR flow once so subsequent policy-only edits on this mounted page
          // use saved credentials and send 0 additional `enabled: true` PUTs.
          if (submittedFlowId) {
            setConsumedFlowId(submittedFlowId);
            setDmPolicyDraft((prev) => (prev?.value === "scanned" ? null : prev));
          }
        }
        // Deliberate QR reconnect restores enabled:true in config.yaml (never on policy-only save).
        if (isNewCredentialSave) {
          void enablePlatform
            .mutateAsync({ profile: originProfile, fence: originFence })
            .catch((error) => {
              if (isFenceAbortError(error) || !isWriteFenceValid(originFence)) return;
              setEnableError({
                profile: originProfile,
                hermesHome: expectedHome,
                fence: originFence,
                message: textFromError(error) ?? "重新启用飞书失败",
              });
            });
        }
      },
    });
  };
  const retryEnable = async () => {
    if (!enableError || isRemote) return;
    const { fence: originFence, profile: targetProfile, hermesHome: expectedHome } = enableError;
    // Strictly validate against the ORIGINAL failed operation's WriteFence (never re-capture).
    if (
      !isWriteFenceValid(originFence) ||
      (expectedHome && observedHome && observedHome !== expectedHome)
    ) {
      setEnableError(null);
      return;
    }
    try {
      await enablePlatform.mutateAsync({ profile: targetProfile, fence: originFence });
      if (isWriteFenceValid(originFence)) setEnableError(null);
    } catch (error) {
      if (isFenceAbortError(error) || !isWriteFenceValid(originFence)) {
        if (mountedRef.current) setEnableError(null);
        return;
      }
      setEnableError({
        profile: targetProfile,
        hermesHome: expectedHome,
        fence: originFence,
        message: textFromError(error) ?? "重新启用飞书失败",
      });
    }
  };
  const allowPolicyReady = dmPolicy === "scanned"
    ? Boolean(scannedOpenId)
    : dmPolicy === "allowlist"
      ? Boolean(useScannedOpenId || manualAllowedCount > 0 || keepSavedAllowlist)
      : true;
  const allowlistReview = dmPolicy === "scanned"
    ? `扫码用户 ${last(scannedOpenId)}`
    : dmPolicy === "allowlist"
      ? keepSavedAllowlist
        ? `保持已保存（${last(configured.FEISHU_ALLOWED_USERS)}）`
        : compactList([
          ...(useScannedOpenId ? [`扫码用户 ${last(scannedOpenId)}`] : []),
          ...(manualAllowedCount > 0 ? [`手动 ${manualAllowedCount} 个`] : []),
        ]) || "未填写"
      : "";
  const allowlistStatus = dmPolicy === "open" ? "未限制" : dmPolicy === "pairing" ? "走配对确认" : allowPolicyReady ? "可保存" : "缺少 open_id";
  const effectiveDomain = useSavedCredentials ? (configured.FEISHU_DOMAIN?.value || domain) : domain;
  const effectiveConnectionMode = useSavedCredentials ? (configured.FEISHU_CONNECTION_MODE?.value || connectionMode) : connectionMode;
  const homeChannelReview = shouldAutoHomeChannel ? `扫码用户 ${last(scannedOpenId)}` : homeChannel.trim() || "保持原配置";
  const homeChannelStatus = shouldAutoHomeChannel ? "自动设置" : homeChannel.trim() ? "已填写" : "不改动";
  const rows: Array<[string, string, string]> = [
    ["连接模式", `FEISHU_CONNECTION_MODE=${effectiveConnectionMode}`, effectiveConnectionMode === "websocket" ? "推荐" : "高级"],
    ["区域", `FEISHU_DOMAIN=${effectiveDomain}`, "已选择"],
    ["私聊策略", `FEISHU_ALLOW_ALL_USERS=${dmPolicy === "open" ? "true" : "false"}`, dmPolicy === "scanned" ? "只允许扫码用户" : dmPolicy === "pairing" ? "需要确认" : dmPolicy],
    ["允许对话用户", `FEISHU_ALLOWED_USERS=${allowlistReview}`, allowlistStatus],
    ["群聊入口", `FEISHU_GROUP_POLICY=${groupPolicy}`, groupEnabled ? "高级：仅 @ 时响应" : "默认关闭"],
    ["默认通知对象", `FEISHU_HOME_CHANNEL=${homeChannelReview}`, homeChannelStatus],
  ];
  const diagnosticBundle = useMemo(() => buildImDiagnosticBundle({
    platform: "feishu",
    currentProfile: knownProfile,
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
    knownProfile,
    messagingPlatformQuery.data,
    poll.error,
    pollResult?.message,
    result,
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
  const displayProfile = knownProfile
    ? profileDisplay.format(knownProfile)
    : isRemote
      ? "远程档案"
      : profileDisplay.format(activeProfile);

  return (
    <SectionShell
      title="消息接入"
      sub="在聊天工具中随时与 Hermes 对话"
      tabs={<ImPlatformTabs active="feishu" />}
      rail={<Rail platform="feishu" />}
      railLabel="飞书接入诊断边栏"
    >
      <div className={s.wrap}>
        <main className={s.mainCol}>
          <Hero platform="feishu" stateSub={`当前档案：${displayProfile}`} onPrimary={start} primaryBusy={busy} />
          <ActionFeedback busy={begin.isPending} error={begin.error} flow={flow} status={status} onJump={jumpToQr} />
          <MetaStrip platform="feishu" profile={knownProfile} statusData={statusQuery.data} configured={configured} platformInfo={effectivePlatformInfo} gatewayStart={gatewayStart} />
          <FlowSteps platform="feishu" status={status} saved={Boolean(result?.restart.ok)} />
          <div ref={qrAnchorRef} className={s.anchorBlock}>
            <SectionTitle num="[ STEP 01 ]" title="用飞书扫码确认" meta={flow ? `每 ${flow.intervalSeconds} 秒自动检查一次；成功后继续下一步` : "二维码只在当前页面临时使用"} />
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

          <SectionTitle num="[ STEP 02 ]" title="保存设置并启动网关" meta="只更新当前档案；之后还要到飞书后台按提示操作" />
          <section className={s.section}>
            <div className={s.policyGrid}>
              {scannedOpenId && <PolicyCard active={dmPolicy === "scanned"} title="只允许扫码用户" desc={`把本次扫码用户的 open_id（${last(scannedOpenId)}）写入允许列表。`} onClick={() => setDmPolicy("scanned")} />}
              <PolicyCard active={dmPolicy === "pairing"} title="需要确认再放行" desc="陌生用户先发起申请，管理员同意后可用。" onClick={() => setDmPolicy("pairing")} />
              <PolicyCard active={dmPolicy === "allowlist"} title="只允许指定用户" desc="只让列表里的飞书 open_id 使用，可把扫码用户一起加入。" onClick={() => setDmPolicy("allowlist")} />
              <PolicyCard active={dmPolicy === "open"} warning title="所有私聊都可用" desc="方便试用，但不建议长期开放。" onClick={() => setDmPolicy("open")} />
            </div>
            {scannedOpenId && (dmPolicy === "scanned" || dmPolicy === "allowlist") && (
              <div className={s.identityNote}>
                <b>已拿到扫码用户 open_id</b>
                <span>界面上只显示部分字符 <code>{last(scannedOpenId)}</code>，保存时桌面端会把完整 open_id 写入 <code>FEISHU_ALLOWED_USERS</code>；默认通知对象留空时，也会自动写入 <code>FEISHU_HOME_CHANNEL</code>。</span>
              </div>
            )}
            {dmPolicy === "allowlist" && <>
              {scannedOpenId && (
                <label className={s.checkToggle}>
                  <input type="checkbox" checked={includeScannedOpenId} onChange={(e) => setIncludeScannedOpenId(e.target.checked)} />
                  <span>同时加入本次扫码用户 <code>{last(scannedOpenId)}</code></span>
                </label>
              )}
              <Field label="允许对话用户 open_id" desc={scannedOpenId ? "可继续添加其他飞书用户 open_id；多个值用英文逗号分隔。" : "多个飞书 open_id 用英文逗号分隔；可从飞书消息事件 sender_id.open_id 获取。"} meta="FEISHU_ALLOWED_USERS"><input value={allowedUsers} onChange={(e) => setAllowedUsers(e.target.value)} placeholder="ou_xxx,ou_yyy" /></Field>
            </>}
            <Field label="默认通知对象" desc={scannedOpenId ? "用于定时任务和跨平台通知；留空会自动使用本次扫码用户的私聊。" : "用于定时任务和跨平台通知；扫码成功后会自动填到当前用户，也可以手动填 chat_id。"} meta="FEISHU_HOME_CHANNEL"><input value={homeChannel} onChange={(e) => setHomeChannel(e.target.value)} placeholder={scannedOpenId ? "留空自动使用扫码用户" : "oc_xxx 或留空"} /></Field>
            <div className={s.advancedPanel} data-open={showAdvanced ? "true" : undefined}>
              <button className={s.advancedHeader} type="button" onClick={() => setShowAdvanced((value) => !value)} aria-expanded={showAdvanced}>
                <span>
                  <b>高级设置</b>
                  <small>默认不需要动；只有要群聊、Lark 国际版或公司统一回调时才展开。</small>
                </span>
                <em>{showAdvanced ? "收起" : "展开"}</em>
              </button>
              {showAdvanced ? (
                <div className={s.advancedBody}>
                  <label className={s.checkToggle}>
                    <input type="checkbox" checked={groupEnabled} disabled={!stateQuery.data} onChange={(e) => setGroupDraft({ home: stateQuery.data!.hermesHome, enabled: e.target.checked })} />
                    <span>允许在群聊里 @ 机器人。打开后会写入 <code>FEISHU_GROUP_POLICY=open</code>，并在权限清单里补充 <code>{FEISHU_GROUP_SCOPE}</code>；关闭时保持 <code>disabled</code>。</span>
                  </label>
                  <div className={s.advancedHint}>
                    <b>先别急着开高级项</b>
                    <span>建议先跑通私聊。Webhook、Lark 国际版或已有企业应用的密钥，可以到环境变量页手动配置。这个向导默认使用飞书中国区的长连接，不需要准备公网回调地址。</span>
                  </div>
                </div>
              ) : null}
            </div>
          </section>

          <SectionTitle title="保存前看一眼" meta="密钥会自动隐藏；保存后继续去飞书后台确认" />
          {credential && <div className={s.summaryLine}>扫码结果：应用 ID {last(credential.appId)} · 应用密钥 {last(credential.appSecret)} · 扫码用户 open_id {last(credential.openId)} · 机器人 {credential.botName ?? "未知"}</div>}
          <ReviewTable rows={rows} />
          <FeishuScanSaveAction ready={(canApplyQr || canApplySaved) && allowPolicyReady} busy={busy} onSave={save} hasSavedCredentials={useSavedCredentials} />
          <ApplyResult result={result} />
          {enableError ? (
            <div className={s.errorBox} role="alert" data-testid="feishu-enable-error">
              <SysFailIcon size={16} />
              <span>飞书凭据已保存，但重新启用平台失败：{enableError.message}</span>
              <button className={s.inlineBtn} type="button" onClick={() => void retryEnable()} disabled={busy}>
                重试启用
              </button>
            </div>
          ) : null}
          <PairingRequests platform="feishu" platformLabel="飞书" />
          <HomeChannelCard platform="feishu" platformLabel="飞书" />
          <SectionTitle num="[ STEP 03 ]" title="打开飞书后台完成权限" meta="按清单勾选权限、订阅消息并发布版本" />
          <FeishuBackendChecklist groupEnabled={groupEnabled} />
          <SectionTitle num="[ STEP 04 ]" title="发一条消息试试" meta="私聊机器人，确认真的能回复" />
          <MessagingTestGuide
            result={result}
            platform={effectivePlatformInfo}
            platformLoading={messagingPlatformQuery.isLoading}
            testResult={testPlatform.data}
            testError={testPlatform.error}
            testPending={testPlatform.isPending}
            onTest={() => testPlatform.mutate()}
            platformLabel="飞书"
            readyCopy="网关已经按当前档案重启。先点一次检测确认连接，再去飞书里私聊机器人发送 hi。"
            notReadyCopy={feishuCredentialsConfigured(effectivePlatformInfo, configured) === false
              ? "先保存、完成飞书后台设置并发布，再回来私聊机器人验证。"
              : "点击检测查看飞书连接状态，连接成功后私聊机器人发送 hi。"}
          />
          <DiagnosticAssistant
            bundle={diagnosticBundle}
            onAskHermes={askHermesToDiagnose}
            asking={diagnosticPending}
            askError={diagnosticError}
          />
          <DisconnectPlatformSection
            platform="feishu"
            platformLabel="飞书"
            platformInfo={effectivePlatformInfo}
            hasSavedCredentials={canApplySaved}
            onDisconnected={() => {
              setFlow(null);
              setPollResult(null);
              setConsumedFlowId(null);
              setResult(null);
              setEnableError(null);
              setDmPolicyDraft(null);
              setGroupDraft(null);
              testPlatform.reset();
            }}
          />
          {(begin.error || poll.error || apply.error || stateQuery.error) && <div className={s.errorBox}><SysFailIcon size={16} />{textFromError(begin.error || poll.error || apply.error || stateQuery.error)}</div>}
        </main>
      </div>
    </SectionShell>
  );
}
