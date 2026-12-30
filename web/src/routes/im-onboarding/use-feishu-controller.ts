import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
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
import { recordFeatureUsed } from "@/lib/telemetry-features";
import {
  captureHomeChannelWriteFence,
  isFenceAbortError,
  isWriteFenceValid,
  useEnableMessagingPlatform,
  useHomeChannelConnectionScope,
  type HomeChannelWriteFence,
} from "@/hooks/use-home-channel";
import {
  buildImDiagnosticBundle,
  buildImDiagnosticPrompt,
  explainMessagingFailure,
  feishuCredentialsConfigured,
  reconcileFeishuPlatformInfo,
} from "@/lib/im-onboarding-diagnostics";
import { useProfileDisplayResolver } from "@/hooks/use-profile-display";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { runtime } from "@/lib/runtime";
import {
  compactList,
  isSet,
  splitAllowedUsers,
  textFromError,
  uniqueAllowedUserCount,
  useGatewayStartControl,
  type DmPolicy,
} from "./shared";

const FEISHU_SCANNED_OPEN_ID_TOKEN = "__HERMES_SCANNED_FEISHU_OPEN_ID__";

export function useFeishuController(onObservedHome: (home: string | undefined) => void) {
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
  const profileDisplay = useProfileDisplayResolver();

  const domain = "feishu";
  const connectionMode = "websocket";
  const [dmPolicyDraft, setDmPolicyDraft] = useState<{ home?: string; value: DmPolicy } | null>(null);
  const [setupPolicyChoice, setSetupPolicyChoice] = useState<"scanned" | "pairing" | "open">("scanned");
  const [allowedUsers, setAllowedUsers] = useState("");
  const [includeScannedOpenId, setIncludeScannedOpenId] = useState(true);
  const [includeScannedOnRescan, setIncludeScannedOnRescan] = useState(false);
  const [groupDraft, setGroupDraft] = useState<{ home: string; enabled: boolean } | null>(null);
  const [rescanOpen, setRescanOpen] = useState(false);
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
  const savedGroupEnabled = (stateQuery.data?.feishuGroupPolicy || "disabled").trim().toLowerCase() !== "disabled";
  const groupPolicy =
    groupDraft && groupDraft.home === stateQuery.data?.hermesHome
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

  const knownProfile = stateQuery.data?.currentProfile?.trim() || undefined;
  const effectivePlatformInfo = reconcileFeishuPlatformInfo({
    platform: "feishu",
    currentProfile: knownProfile,
    statusData: statusQuery.data,
    platformInfo: messagingPlatformQuery.data,
    testResult: testPlatform.data,
  });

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

  const canApplySaved = Boolean(
    (configured.FEISHU_APP_ID?.isSet && configured.FEISHU_APP_SECRET?.isSet) ||
      result?.ok ||
      feishuCredentialsConfigured(effectivePlatformInfo, configured) === true,
  );
  const explicitlyDisabled =
    effectivePlatformInfo?.state === "disabled" ||
    (effectivePlatformInfo?.configured === true &&
      effectivePlatformInfo?.enabled === false &&
      effectivePlatformInfo?.state !== "connected");
  const connectedView = canApplySaved && !explicitlyDisabled;
  const useSavedCredentials = !canApplyQr && canApplySaved;
  const busy = isRemote || begin.isPending || poll.isPending || apply.isPending || enablePlatform.isPending;

  const start = () => {
    begin.reset();
    poll.reset();
    testPlatform.reset();
    setResult(null);
    setEnableError(null);
    setConsumedFlowId(null);
    setFlow(null);
    setPollResult(null);
    setIncludeScannedOnRescan(false);
    if (!connectedView) {
      setDmPolicyDraft(null);
    }
    flowHomeRef.current = undefined;
    const startedHome = stateQuery.data?.hermesHome;
    begin.mutate(
      { platform: "feishu", domain },
      {
        onSuccess: (next) => {
          if (!mountedRef.current) return;
          flowHomeRef.current = startedHome;
          setFlow(next);
          setPollResult(null);
        },
      },
    );
  };

  const pollOnce = () => {
    const flowId = flow?.flowId;
    if (!flowId) return;
    poll.mutate(
      { platform: "feishu", flowId },
      {
        onSuccess: (next) => {
          if (mountedRef.current) setPollResult(next);
        },
      },
    );
  };

  const qrPollActive =
    Boolean(flow?.flowId) &&
    pollResult?.status !== "confirmed" &&
    pollResult?.status !== "expired" &&
    pollResult?.status !== "denied";
  useVisibleInterval(
    pollOnce,
    qrPollActive ? Math.max(2, flow?.intervalSeconds || 5) * 1000 : null,
    { catchUpOnVisible: true },
  );

  useEffect(() => {
    if (!canApplyQr || connectedView || dmPolicyDraft) return;
    if (setupPolicyChoice === "open" || setupPolicyChoice === "pairing") {
      setDmPolicy(setupPolicyChoice);
      return;
    }
    if (scannedOpenId) {
      setDmPolicy("scanned");
      setIncludeScannedOpenId(true);
    } else {
      setDmPolicy("allowlist");
    }
  }, [canApplyQr, connectedView, scannedOpenId?.fingerprint, dmPolicyDraft, setDmPolicy, setupPolicyChoice]);

  const manualAllowedCount = uniqueAllowedUserCount(allowedUsers);
  const effectiveIncludeScannedOpenId = connectedView
    ? includeScannedOnRescan
    : includeScannedOpenId;
  const setEffectiveIncludeScannedOpenId = connectedView
    ? setIncludeScannedOnRescan
    : setIncludeScannedOpenId;
  const useScannedOpenId =
    Boolean(scannedOpenId) &&
    (dmPolicy === "scanned" || (dmPolicy === "allowlist" && effectiveIncludeScannedOpenId));
  const dmPolicyTouched = Boolean(
    (dmPolicyDraft && (dmPolicyDraft.home === undefined || dmPolicyDraft.home === stateQuery.data?.hermesHome)) ||
      manualAllowedCount > 0 ||
      useScannedOpenId,
  );
  const preserveSavedAllowlist =
    (useSavedCredentials || (connectedView && canApplyQr)) &&
    Boolean(configured.FEISHU_ALLOWED_USERS?.isSet) &&
    !useScannedOpenId &&
    manualAllowedCount === 0 &&
    (!dmPolicyTouched || dmPolicy === "allowlist");
  const keepSavedAllowlist = preserveSavedAllowlist && dmPolicy === "allowlist";
  const shouldAutoHomeChannel = Boolean(scannedOpenId);

  const buildSettings = () => {
    const allowAll = dmPolicy === "open" ? "true" : "false";
    const allowedList =
      dmPolicy === "scanned"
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
    if (shouldAutoHomeChannel) {
      patch.FEISHU_HOME_CHANNEL = FEISHU_SCANNED_OPEN_ID_TOKEN;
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
    apply.mutate(
      {
        platform: "feishu",
        flowId: submittedFlowId,
        manualCredentials: undefined,
        settings: buildSettings(),
        restartGateway: true,
        expectedHermesHome: expectedHome,
      },
      {
        onSuccess: (next) => {
          recordFeatureUsed("im_feishu");
          if (mountedRef.current) {
            setResult(next);
            if (submittedFlowId) {
              setConsumedFlowId(submittedFlowId);
              setDmPolicyDraft((prev) => (prev?.value === "scanned" ? null : prev));
              setIncludeScannedOnRescan(false);
              setRescanOpen(false);
            } else {
              setDmPolicyDraft(null);
              setGroupDraft(null);
              setAllowedUsers("");
            }
          }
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
      },
    );
  };

  const retryEnable = async () => {
    if (!enableError || isRemote) return;
    const { fence: originFence, profile: targetProfile, hermesHome: expectedHome } = enableError;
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

  const allowPolicyReady =
    dmPolicy === "scanned"
      ? Boolean(scannedOpenId)
      : dmPolicy === "allowlist"
        ? Boolean(useScannedOpenId || manualAllowedCount > 0 || keepSavedAllowlist)
        : true;

  const policyDirty = Boolean(
    (dmPolicyDraft && dmPolicy !== savedDmPolicy) ||
      manualAllowedCount > 0 ||
      (connectedView && canApplyQr && includeScannedOnRescan) ||
      (groupDraft && groupEnabled !== savedGroupEnabled),
  );

  const diagnosticBundle = useMemo(
    () =>
      buildImDiagnosticBundle({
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
      }),
    [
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

  const displayProfile = knownProfile
    ? profileDisplay.format(knownProfile)
    : isRemote
      ? "远程档案"
      : profileDisplay.format(activeProfile);
  const rawMode = (
    configured.FEISHU_CONNECTION_MODE?.value ?? configured.FEISHU_CONNECTION_MODE?.redactedValue
  )
    ?.trim()
    .toLowerCase();
  const modeLabel = rawMode === "webhook" ? "Webhook 回调" : "出站长连接";
  const effectiveDomain = configured.FEISHU_DOMAIN?.value?.trim() || domain;
  const domainLabel = effectiveDomain === "lark" ? "Lark 国际版" : "飞书中国区";
  const problem =
    effectivePlatformInfo &&
    effectivePlatformInfo.state !== "connected" &&
    effectivePlatformInfo.error_message
      ? explainMessagingFailure("feishu", effectivePlatformInfo.error_message)
      : null;

  const resetOnDisconnect = () => {
    setFlow(null);
    setPollResult(null);
    setConsumedFlowId(null);
    setResult(null);
    setEnableError(null);
    setDmPolicyDraft(null);
    setGroupDraft(null);
    setIncludeScannedOnRescan(false);
    setRescanOpen(false);
    testPlatform.reset();
  };

  return {
    gatewayStart,
    stateQuery,
    statusQuery,
    begin,
    poll,
    apply,
    testPlatform,
    configured,
    dmPolicy,
    setDmPolicy,
    setupPolicyChoice,
    setSetupPolicyChoice,
    allowedUsers,
    setAllowedUsers,
    includeScannedOpenId: effectiveIncludeScannedOpenId,
    setIncludeScannedOpenId: setEffectiveIncludeScannedOpenId,
    groupDraft,
    setGroupDraft,
    groupEnabled,
    rescanOpen,
    setRescanOpen,
    flow,
    setFlow,
    pollResult,
    setPollResult,
    consumedFlowId,
    result,
    enableError,
    diagnosticPending,
    diagnosticError,
    status,
    credential,
    canApplyQr,
    scannedOpenId,
    effectivePlatformInfo,
    canApplySaved,
    connectedView,
    useSavedCredentials,
    busy,
    start,
    pollOnce,
    qrPollActive,
    save,
    retryEnable,
    allowPolicyReady,
    policyDirty,
    diagnosticBundle,
    askHermesToDiagnose,
    displayProfile,
    modeLabel,
    domainLabel,
    problem,
    resetOnDisconnect,
    resetPolicyDrafts: () => {
      setDmPolicyDraft(null);
      setGroupDraft(null);
      setAllowedUsers("");
    },
  };
}
