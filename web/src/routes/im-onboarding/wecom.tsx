import { useCallback, useEffect, useRef, useState } from "react";
import { useSetAtom } from "jotai";
import { ChatSaveIcon } from "@hermes/icons";
import type {
  ImOnboardingApplyResult,
  MessagingPlatformInfo,
  MessagingPlatformTestResponse,
} from "@hermes/protocol";
import { Collapsible } from "@/components/ui/collapsible";
import { useStatus } from "@/hooks/use-status";
import { useVisibleInterval } from "@/hooks/use-visible-interval";
import { useMessagingPlatform, useTestMessagingPlatform } from "@/hooks/use-im-onboarding";
import { useQrImOnboarding, wecomSessionAtom, type QrImSave } from "@/hooks/use-qr-im-onboarding";
import { useCreateAndSendSession } from "@/hooks/use-create-and-send-session";
import {
  buildImDiagnosticBundle,
  buildImDiagnosticPrompt,
  explainMessagingFailure,
  imPlatformProblem,
  explainWecomFailure,
} from "@/lib/im-onboarding-diagnostics";
import { useProfileDisplayResolver } from "@/hooks/use-profile-display";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { runtime } from "@/lib/runtime";
import { SectionShell } from "../section-shell";
import s from "../im-onboarding.module.css";
import { AccessControlCard, groupMentionHint } from "./access-control-card";
import { ConnectionDetailsDrawer } from "./connection-details-drawer";
import { WecomSetupGuide } from "./console-guides";
import { GatewayKeepaliveCard, GatewayReadyStrip } from "./gateway-keepalive-card";
import { ImHeroBand } from "./im-hero-band";
import { PlatformEnhancementsCard } from "./platform-enhancements-card";
import { ImPlatformTabs } from "./platform-tabs";
import { SetupQrCard } from "./setup-qr-card";
import {
  Field,
  HomeChannelCard,
  last,
  PlatformOpenNotice,
  QrSaveFeedback,
  resolveRecoveredSave,
  textFromError,
  useGatewayStartControl,
} from "./shared";

export type WecomManualCredentials = { botId: string; botSecret: string };

/** 页面上的企业微信错误都说人话：避免直接露出内核英文原文。 */
export function localizeWecomPlatform(
  info?: MessagingPlatformInfo | null,
): MessagingPlatformInfo | null | undefined {
  if (!info || info.state === "connected") return info;
  const problem = explainWecomFailure(info.error_code, info.error_message);
  return problem ? { ...info, error_message: `${problem.detail}${problem.nextStep}` } : info;
}

export function localizeWecomTest(
  result: MessagingPlatformTestResponse | undefined,
  info?: MessagingPlatformInfo | null,
): MessagingPlatformTestResponse | undefined {
  if (!result) return result;
  if (result.ok) {
    return { ...result, message: "企业微信已连接，可以去企业微信里给智能机器人发消息了。" };
  }
  const problem =
    explainWecomFailure(info?.error_code, result.message) ??
    explainMessagingFailure("wecom", result.message);
  return { ...result, message: problem ? `${problem.title}。${problem.nextStep}` : result.message };
}

export function WecomRoute() {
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
  return <WecomRouteInner key={`${activeProfile}:${homeEpoch}`} onObservedHome={onObservedHome} />;
}

function WecomRouteInner({ onObservedHome }: { onObservedHome: (home: string | undefined) => void }) {
  const gatewayStart = useGatewayStartControl();
  const clearWecomSession = useSetAtom(wecomSessionAtom);
  const statusQuery = useStatus();
  const messagingPlatformQuery = useMessagingPlatform("wecom");
  const testPlatform = useTestMessagingPlatform("wecom");
  const createAndSendSession = useCreateAndSendSession();
  const profileDisplay = useProfileDisplayResolver();

  const [showManual, setShowManual] = useState(false);
  const [manualGuidedByError, setManualGuidedByError] = useState(false);
  const [rescanOpen, setRescanOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [botId, setBotId] = useState("");
  const [botSecret, setBotSecret] = useState("");
  const [groupDraft, setGroupDraft] = useState<{ home: string; policy: "open" | "pairing" } | null>(null);
  const [diagnosticPending, setDiagnosticPending] = useState(false);
  const [diagnosticError, setDiagnosticError] = useState<string | null>(null);
  const groupPolicyRef = useRef<"open" | "pairing">("pairing");

  const onboarding = useQrImOnboarding<WecomManualCredentials>("wecom", {
    getSettings: () => ({ WECOM_GROUP_POLICY: groupPolicyRef.current }),
  });

  const { stateQuery, flow, pollResult, status, credential, latestSave } = onboarding;
  useEffect(() => {
    onObservedHome(stateQuery.data?.hermesHome);
  }, [onObservedHome, stateQuery.data?.hermesHome]);
  const busy = runtime.isRemote() || onboarding.busy;
  const { state: saveState } = latestSave;
  const openToAll = stateQuery.data?.openToAll ?? null;
  const configured = stateQuery.data?.configured ?? {};
  const profile = stateQuery.data?.currentProfile ?? "default";
  const displayProfile = profileDisplay.format(profile);
  const credentialsSaved = Boolean(configured.WECOM_BOT_ID?.isSet && configured.WECOM_SECRET?.isSet);
  const savedGroupPolicy = (
    stateQuery.data?.wecomGroupPolicy ??
    configured.WECOM_GROUP_POLICY?.value ??
    "pairing"
  )
    .trim()
    .toLowerCase();
  const effectiveGroupPolicy: "open" | "pairing" =
    groupDraft && groupDraft.home === stateQuery.data?.hermesHome
      ? groupDraft.policy
      : savedGroupPolicy === "open"
        ? "open"
        : "pairing";
  groupPolicyRef.current = effectiveGroupPolicy;
  const groupOpen = effectiveGroupPolicy === "open";

  const platformInfo = localizeWecomPlatform(messagingPlatformQuery.data);
  const [recovered, setRecovered] = useState<ImOnboardingApplyResult | null>(null);
  const gatewayPid = statusQuery.data?.gateway_running ? (statusQuery.data.gateway_pid ?? null) : null;
  const current = (save: QrImSave): QrImSave => resolveRecoveredSave(save, gatewayPid, recovered);
  const { result } = current(latestSave);
  const notStarted = Boolean(result && !result.restart.ok);

  const settled =
    platformInfo?.state === "fatal" ||
    (platformInfo?.state === "connected" && statusQuery.data?.gateway_running === true);
  useVisibleInterval(
    () => {
      void statusQuery.refetch();
      void messagingPlatformQuery.refetch();
    },
    saveState === "saved" && (!settled || notStarted) ? 3_000 : null,
  );
  useEffect(() => {
    if (gatewayStart.started) setRecovered(latestSave.result);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只认这次保存之后的启动
  }, [gatewayStart.started]);

  const qrFailedSignal = onboarding.beginError
    ? textFromError(onboarding.beginError)
    : status === "failed"
      ? (pollResult?.message ?? "failed")
      : null;
  const lastGuidedRef = useRef<string | null>(null);
  useEffect(() => {
    if (qrFailedSignal && qrFailedSignal !== lastGuidedRef.current) {
      lastGuidedRef.current = qrFailedSignal;
      setShowManual(true);
      setManualGuidedByError(true);
    }
  }, [qrFailedSignal]);

  const testResult = localizeWecomTest(testPlatform.data, messagingPlatformQuery.data);
  const showQr = !status || status === "pending";
  const progressMessage = onboarding.pollError
    ? `${textFromError(onboarding.pollError)}网络恢复后会自动继续，不用重新扫码。`
    : pollResult?.message ??
      flow?.message ??
      "用手机企业微信扫码创建智能机器人。二维码约 5 分钟有效，过期可点击刷新。";

  const hasSavedCredentials = Boolean(
    credentialsSaved ||
      configured.WECOM_BOT_ID?.isSet ||
      platformInfo?.configured ||
      (saveState === "saved" && result?.ok),
  );
  const explicitlyDisabled =
    platformInfo?.state === "disabled" ||
    (platformInfo?.configured === true &&
      platformInfo?.enabled === false &&
      platformInfo?.state !== "connected");
  const connectedView = hasSavedCredentials && !explicitlyDisabled;

  const start = () => {
    testPlatform.reset();
    setManualGuidedByError(false);
    void onboarding.start();
  };
  const saveManual = () => {
    testPlatform.reset();
    void onboarding.save(
      { botId: botId.trim(), botSecret: botSecret.trim() },
      { WECOM_GROUP_POLICY: effectiveGroupPolicy },
    );
  };
  const toggleGroupChat = (checked: boolean) => {
    const home = stateQuery.data?.hermesHome;
    if (!home) return;
    const nextPolicy: "open" | "pairing" = checked ? "open" : "pairing";
    setGroupDraft({ home, policy: nextPolicy });
    groupPolicyRef.current = nextPolicy;
    if (credentialsSaved) {
      testPlatform.reset();
      void onboarding.saveSettings({ WECOM_GROUP_POLICY: nextPolicy });
    }
  };
  useEffect(() => {
    if (saveState === "saved") setBotSecret("");
  }, [saveState]);

  const diagnosticInput = {
    ...stateQuery.data,
    platform: "wecom" as const,
    statusData: statusQuery.data,
    platformInfo: messagingPlatformQuery.data,
  };
  const problem = imPlatformProblem(diagnosticInput);
  const diagnosticBundle = buildImDiagnosticBundle({
    ...diagnosticInput,
    testResult: testPlatform.data,
    testError: testPlatform.error,
    applyResult: result,
    beginError: onboarding.beginError,
    pollError: onboarding.pollError,
    applyError: latestSave.error,
    stateError: stateQuery.error,
    qrStatus: status,
    qrMessage: pollResult?.message ?? flow?.message,
    credential,
  });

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

  const manualForm = (
    <div className={s.anchorBlock}>
      {manualGuidedByError ? (
        <div className={s.advancedHint} role="status">
          <b>扫码创建暂时不可用，已为你展开手动填写</b>
          <span>
            可前往企业微信「工作台 → 智能机器人 → 创建智能机器人（API 模式）」复制 Bot ID 和 Secret 填入下方，保存前会自动校验。
          </span>
        </div>
      ) : null}
      <Field label="Bot ID" desc="在企业微信「工作台 → 智能机器人」凭证信息里复制。" meta="WECOM_BOT_ID">
        <input
          value={botId}
          onChange={(e) => setBotId(e.target.value)}
          placeholder={last(configured.WECOM_BOT_ID)}
          autoComplete="off"
          spellCheck={false}
        />
      </Field>
      <Field label="Secret" desc="敏感信息，只保存在当前档案，校验与日志中均不露出明文。" meta="WECOM_SECRET">
        <input
          type="password"
          value={botSecret}
          onChange={(e) => setBotSecret(e.target.value)}
          placeholder={last(configured.WECOM_SECRET)}
          autoComplete="off"
        />
      </Field>
      <div className={s.advancedHint}>
        <b>保存前自动校验连接</b>
        <span>
          点击“验证并保存”会先用 Bot ID 和 Secret 测试企业微信连接，校验失败不会改动已有配置或重启网关。
        </span>
      </div>
      <div className={s.sectionActions}>
        <button
          className={`${s.btn} ${s.primary}`}
          type="button"
          onClick={saveManual}
          disabled={busy || !botId.trim() || !botSecret.trim()}
        >
          <ChatSaveIcon size={16} aria-hidden="true" />
          <span>验证并保存</span>
        </button>
      </div>
      <QrSaveFeedback
        save={current(onboarding.manualSave)}
        onRetryEnable={() => void onboarding.retryEnable("manual")}
        savingLabel="正在通过企业微信长连接校验凭据、保存并启动…"
      />
    </div>
  );

  const qrCard = (
    <SetupQrCard
      title="用手机企业微信扫一扫"
      status={status}
      statusMessage={progressMessage}
      qrData={flow?.qrScanData}
      qrUrl={flow?.qrUrl}
      showProgressInsteadOfQr={!showQr}
      qrCaption="二维码约 5 分钟有效，过期可点击刷新"
      bullets={[
        "扫码自动创建智能机器人并预检长连接凭据，不需要公网域名或回调地址。",
        "智能机器人支持原生流式回复，回复边生成边刷新；同一 Bot ID 仅允许单连接。",
        "企业微信扫码不返回个人账号，保存后请私聊机器人发一句“你好”并在页面点「允许」。",
      ]}
      onStart={start}
      startBusy={busy}
      onPollOnce={onboarding.pollOnce}
      polling={onboarding.polling}
      pollBusy={busy}
      hintNote={
        <>
          保存前会通过企业微信长连接预检一次凭据；若凭据未变且网关已在线则跳过预检，避免互踢。
          {showQr && configured.WECOM_BOT_ID?.isSet
            ? " 换成另一个机器人时，配置里的旧用户名单、允许所有人和默认通知对象会自动清空。"
            : null}
        </>
      }
      manualLabel={connectedView ? undefined : "已有智能机器人？手动填写 Bot ID / Secret"}
      manualOpen={connectedView ? false : showManual}
      onManualOpenChange={setShowManual}
      manualPanel={connectedView ? undefined : manualForm}
      footerSlot={
        <>
          {!connectedView ? (
            <label className={s.checkToggle}>
              <input
                type="checkbox"
                checked={groupOpen}
                disabled={busy || !stateQuery.data}
                onChange={(e) => toggleGroupChat(e.target.checked)}
              />
              <span>
                <b>
                  允许在群聊中 <code>@机器人</code>
                </b>{" "}
                {groupMentionHint(openToAll)}
                （群聊仅支持被动回复，无法主动推送通知或定时任务）
              </span>
            </label>
          ) : null}
          {credential ? (
            <div className={s.summaryLine}>
              <span>
                机器人：{credential.botName ?? "企业微信智能机器人"} · Bot ID {last(credential.botId)}
                {" · "}密钥已自动隐藏（保存后请私聊机器人发“你好”再点允许）
              </span>
            </div>
          ) : null}
          {onboarding.scanHeld ? (
            <div className={s.summaryLine} role="status">
              <span>扫码创建的智能机器人已就绪，还没有保存。当前使用的是你刚才手动填写的机器人。</span>
              <button
                className={s.inlineBtn}
                type="button"
                onClick={() => void onboarding.save()}
              >
                改用扫码的机器人
              </button>
            </div>
          ) : null}
          <QrSaveFeedback
            save={current(onboarding.scanSave)}
            onRetry={() => void onboarding.save()}
            onRetryEnable={() => void onboarding.retryEnable("scan")}
            savingLabel="正在通过企业微信长连接校验凭据、保存并启动…"
          />
          {onboarding.beginError || stateQuery.error ? (
            <div className={s.errorBox} role="alert">
              <span>{textFromError(onboarding.beginError ?? stateQuery.error)}</span>
            </div>
          ) : null}
        </>
      }
    />
  );

  const showRescanPanel =
    rescanOpen ||
    Boolean(flow) ||
    onboarding.scanHeld ||
    Boolean(onboarding.scanSave.error) ||
    Boolean(onboarding.scanSave.enableError);

  return (
    <SectionShell
      title="消息接入"
      sub="在聊天工具中随时与 Hermes 对话"
      tabs={<ImPlatformTabs active="wecom" profileLabel={displayProfile} />}
    >
      <div className={s.wrap}>
        <main className={s.mainCol}>
          <ImHeroBand
            platform="wecom"
            connectedView={connectedView}
            subtitle={
              connectedView
                ? `${credential?.botName ?? "企业微信智能机器人"} · 长连接单通道 · Bot ID ${last(configured.WECOM_BOT_ID)}`
                : "用手机企业微信扫一次码创建智能机器人，校验通过后自动保存并启动长连接。"
            }
            setupSteps={["扫码创建", "私聊配对"]}
            setupActiveStep={status === "confirmed" || saveState === "saved" ? 2 : 1}
            platformInfo={platformInfo}
            statusData={statusQuery.data}
            hasSavedCredentials={hasSavedCredentials}
            problem={problem}
            testResult={testResult}
            testError={testPlatform.error}
            testPending={testPlatform.isPending}
            onTest={() => testPlatform.mutate()}
            rescanOpen={showRescanPanel}
            onOpenRescan={() => setRescanOpen(true)}
            onToggleRescan={() => {
              if (showRescanPanel) {
                setRescanOpen(false);
                clearWecomSession(null);
              } else {
                setRescanOpen(true);
              }
            }}
            rescanDisabled={busy}
            gatewayStart={gatewayStart}
            notStarted={notStarted}
            extraBanner={
              !connectedView && stateQuery.data && openToAll !== false ? (
                <PlatformOpenNotice
                  platformLabel="企业微信"
                  unsure={openToAll === null}
                  gatewayStart={gatewayStart}
                />
              ) : null
            }
          />

          {!connectedView ? (
            <>
              {qrCard}
              <WecomSetupGuide />
              <GatewayReadyStrip
                platform="wecom"
                gatewayRunning={statusQuery.data?.gateway_running}
              />
              {hasSavedCredentials || Boolean(problem) ? (
                <ConnectionDetailsDrawer
                  platform="wecom"
                  platformLabel="企业微信"
                  summaryLabel="连接详情、排障日志与诊断工具"
                  summaryRows={[
                    { label: "Bot ID", value: last(configured.WECOM_BOT_ID) },
                    { label: "连接方式", value: "智能机器人长连接" },
                  ]}
                  diagnosticBundle={diagnosticBundle}
                  onAskHermes={askHermesToDiagnose}
                  askingHermes={diagnosticPending}
                  askError={diagnosticError}
                  platformInfo={messagingPlatformQuery.data}
                  hasSavedCredentials={hasSavedCredentials}
                  onDisconnected={() => {
                    clearWecomSession(null);
                    setBotId("");
                    setBotSecret("");
                    setGroupDraft(null);
                    setRescanOpen(false);
                    testPlatform.reset();
                  }}
                />
              ) : null}
            </>
          ) : (
            <>
              <Collapsible open={showRescanPanel}>
                <div className={s.anchorBlock}>{qrCard}</div>
              </Collapsible>

              <GatewayKeepaliveCard platform="wecom" />

              <div className={s.twoColRow}>
                <HomeChannelCard platform="wecom" platformLabel="企业微信" />

                <AccessControlCard
                  platform="wecom"
                  openToAll={openToAll}
                  stateLoaded={Boolean(stateQuery.data)}
                  gatewayStart={gatewayStart}
                  pairingHint="企微扫码不返回个人账号，请先私聊机器人发“你好”再点允许"
                  groupChat={{
                    supported: true,
                    enabled: groupOpen,
                    disabled: busy || !stateQuery.data,
                    onToggle: toggleGroupChat,
                    description: groupMentionHint(openToAll) + "群聊仅支持被动回复，无法主动推送通知或定时任务。",
                    ariaLabel: "允许在群聊中 @机器人",
                    feedback: (
                      <QrSaveFeedback
                        save={current(onboarding.settingsSave)}
                        onRetry={() =>
                          void onboarding.saveSettings({ WECOM_GROUP_POLICY: effectiveGroupPolicy })
                        }
                        savingLabel="正在保存群聊设置并重启网关…"
                      />
                    ),
                  }}
                />
              </div>

              <PlatformEnhancementsCard platform="wecom" gatewayStart={gatewayStart} />

              <ConnectionDetailsDrawer
                platform="wecom"
                platformLabel="企业微信"
                summaryLabel="连接详情、手动填写 Bot ID / Secret 与排障日志"
                open={detailsOpen || Boolean(onboarding.manualSave.enableError)}
                onOpenChange={setDetailsOpen}
                summaryRows={[
                  { label: "Bot ID", value: last(configured.WECOM_BOT_ID) },
                  { label: "Secret", value: last(configured.WECOM_SECRET) },
                  { label: "群聊策略", value: groupOpen ? "允许 @ 触发" : "默认需配对" },
                  { label: "连接方式", value: "智能机器人长连接" },
                ]}
                manualSection={manualForm}
                diagnosticBundle={diagnosticBundle}
                onAskHermes={askHermesToDiagnose}
                askingHermes={diagnosticPending}
                askError={diagnosticError}
                platformInfo={messagingPlatformQuery.data}
                hasSavedCredentials={hasSavedCredentials}
                onDisconnected={() => {
                  clearWecomSession(null);
                  setBotId("");
                  setBotSecret("");
                  setGroupDraft(null);
                  setRescanOpen(false);
                  testPlatform.reset();
                }}
              />
            </>
          )}
        </main>
      </div>
    </SectionShell>
  );
}
