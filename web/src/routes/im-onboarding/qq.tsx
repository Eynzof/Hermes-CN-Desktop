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
import { qqbotSessionAtom, useQrImOnboarding, type QrImSave } from "@/hooks/use-qr-im-onboarding";
import { useCreateAndSendSession } from "@/hooks/use-create-and-send-session";
import {
  buildImDiagnosticBundle,
  buildImDiagnosticPrompt,
  explainMessagingFailure,
  imPlatformProblem,
  explainQqFailure,
} from "@/lib/im-onboarding-diagnostics";
import { useProfileDisplayResolver } from "@/hooks/use-profile-display";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { runtime } from "@/lib/runtime";
import { SectionShell } from "../section-shell";
import s from "../im-onboarding.module.css";
import { AccessControlCard, groupMentionHint } from "./access-control-card";
import { ConnectionDetailsDrawer } from "./connection-details-drawer";
import { QqConsoleGuide } from "./console-guides";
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

export type QqManualCredentials = { appId: string; appSecret: string };

/** 页面上的 QQ 错误都说人话：避免直接露出内核英文原文。 */
export function localizeQqPlatform(
  info?: MessagingPlatformInfo | null,
): MessagingPlatformInfo | null | undefined {
  if (!info || info.state === "connected") return info;
  const problem = explainQqFailure(info.error_code, info.error_message);
  return problem ? { ...info, error_message: `${problem.detail}${problem.nextStep}` } : info;
}

export function localizeQqTest(
  result: MessagingPlatformTestResponse | undefined,
  info?: MessagingPlatformInfo | null,
): MessagingPlatformTestResponse | undefined {
  if (!result) return result;
  if (result.ok) return { ...result, message: "QQ 机器人已连接，可以去 QQ 里给机器人发消息了。" };
  const problem =
    explainQqFailure(info?.error_code, result.message) ??
    explainMessagingFailure("qqbot", result.message);
  return { ...result, message: problem ? `${problem.title}。${problem.nextStep}` : result.message };
}

export function QqRoute() {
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
  return <QqRouteInner key={`${activeProfile}:${homeEpoch}`} onObservedHome={onObservedHome} />;
}

function QqRouteInner({ onObservedHome }: { onObservedHome: (home: string | undefined) => void }) {
  const gatewayStart = useGatewayStartControl();
  const clearQqSession = useSetAtom(qqbotSessionAtom);
  const statusQuery = useStatus();
  const messagingPlatformQuery = useMessagingPlatform("qqbot");
  const testPlatform = useTestMessagingPlatform("qqbot");
  const createAndSendSession = useCreateAndSendSession();
  const profileDisplay = useProfileDisplayResolver();

  const [showManual, setShowManual] = useState(false);
  const [manualGuidedByError, setManualGuidedByError] = useState(false);
  const [rescanOpen, setRescanOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [appId, setAppId] = useState("");
  const [appSecret, setAppSecret] = useState("");
  const [groupDraft, setGroupDraft] = useState<{ home: string; policy: "open" | "pairing" } | null>(null);
  const [diagnosticPending, setDiagnosticPending] = useState(false);
  const [diagnosticError, setDiagnosticError] = useState<string | null>(null);
  const groupPolicyRef = useRef<"open" | "pairing">("pairing");

  const onboarding = useQrImOnboarding<QqManualCredentials>("qqbot", {
    getSettings: () => ({ QQ_GROUP_POLICY: groupPolicyRef.current }),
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
  const credentialsSaved = Boolean(configured.QQ_APP_ID?.isSet && configured.QQ_CLIENT_SECRET?.isSet);
  const savedGroupPolicy = (
    stateQuery.data?.qqGroupPolicy ??
    configured.QQ_GROUP_POLICY?.value ??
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

  const platformInfo = localizeQqPlatform(messagingPlatformQuery.data);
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

  const testResult = localizeQqTest(testPlatform.data, messagingPlatformQuery.data);
  const showQr = !status || status === "pending";
  const progressMessage = onboarding.pollError
    ? `${textFromError(onboarding.pollError)}网络恢复后会自动继续，不用重新扫码。`
    : pollResult?.message ?? flow?.message ?? "用手机 QQ 扫码绑定官方机器人。二维码过期后可点击刷新。";

  const hasSavedCredentials = Boolean(
    credentialsSaved ||
      configured.QQ_APP_ID?.isSet ||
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
      { appId: appId.trim(), appSecret: appSecret.trim() },
      { QQ_GROUP_POLICY: effectiveGroupPolicy },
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
      void onboarding.saveSettings({ QQ_GROUP_POLICY: nextPolicy });
    }
  };
  useEffect(() => {
    if (saveState === "saved") setAppSecret("");
  }, [saveState]);

  const diagnosticInput = {
    ...stateQuery.data,
    platform: "qqbot" as const,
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
          <b>扫码绑定暂时不可用，已为你展开手动填写</b>
          <span>
            可前往 QQ 开放平台（q.qq.com）复制机器人的 AppID 和 AppSecret 填入下方，保存前会自动完成凭据校验。
          </span>
        </div>
      ) : null}
      <Field label="AppID" desc="在 QQ 开放平台「开发管理 → 开发设置」里复制。" meta="QQ_APP_ID">
        <input
          value={appId}
          onChange={(e) => setAppId(e.target.value)}
          placeholder={last(configured.QQ_APP_ID)}
          autoComplete="off"
          spellCheck={false}
        />
      </Field>
      <Field label="AppSecret" desc="敏感信息，只保存在当前档案，预检与日志中均不露出明文。" meta="QQ_CLIENT_SECRET">
        <input
          type="password"
          value={appSecret}
          onChange={(e) => setAppSecret(e.target.value)}
          placeholder={last(configured.QQ_CLIENT_SECRET)}
          autoComplete="off"
        />
      </Field>
      <div className={s.advancedHint}>
        <b>保存前自动校验凭据</b>
        <span>
          点击“验证并保存”会先校验 AppID / AppSecret 与网关权限，校验失败不会改动已有配置或重启网关。
        </span>
      </div>
      <div className={s.sectionActions}>
        <button
          className={`${s.btn} ${s.primary}`}
          type="button"
          onClick={saveManual}
          disabled={busy || !appId.trim() || !appSecret.trim()}
        >
          <ChatSaveIcon size={16} aria-hidden="true" />
          <span>验证并保存</span>
        </button>
      </div>
      <QrSaveFeedback
        save={current(onboarding.manualSave)}
        onRetryEnable={() => void onboarding.retryEnable("manual")}
        savingLabel="正在预检 QQ 凭据与网关权限、保存并启动…"
      />
    </div>
  );

  const qrCard = (
    <SetupQrCard
      title="用手机 QQ 扫一扫"
      status={status}
      statusMessage={progressMessage}
      qrData={flow?.qrScanData}
      qrUrl={flow?.qrUrl}
      showProgressInsteadOfQr={!showQr}
      qrCaption="密钥仅在本机内存解密，过期可刷新"
      bullets={[
        "免公网 IP 纯出站长连接，无需公网服务器或回调域名。",
        "扫码绑定会自动把你的 QQ 加入允许列表，其他人私聊后可在页面点「允许」。",
        "内置 Markdown 无权限自动降级纯文本，并支持高风险命令内联审批按钮。",
      ]}
      onStart={start}
      startBusy={busy}
      onPollOnce={onboarding.pollOnce}
      polling={onboarding.polling}
      pollBusy={busy}
      hintNote={
        <>
          保存前会自动校验凭据与 IP 白名单；仅切换群聊开关时不触发外网校验。
          {showQr && configured.QQ_APP_ID?.isSet
            ? " 换成另一个 QQ 机器人时，配置里的旧用户名单、允许所有人和默认通知对象会自动清空。"
            : null}
        </>
      }
      manualLabel={connectedView ? undefined : "已有 QQ 机器人？手动填写 AppID / AppSecret"}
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
                  允许在 QQ 群聊中 <code>@机器人</code>
                </b>{" "}
                {groupMentionHint(openToAll)}
                （请确认已在 QQ 开放平台开通群聊 <code>@</code> 事件权限并将测试群加入沙箱）
              </span>
            </label>
          ) : null}
          {credential ? (
            <div className={s.summaryLine}>
              <span>
                QQ 机器人 · AppID {last(credential.appId)} · 密钥已自动隐藏（
                {credential.openId ? "扫码账号将自动加入允许列表" : "保存后请先私聊机器人发一句消息再点允许"}）
              </span>
            </div>
          ) : null}
          {onboarding.scanHeld ? (
            <div className={s.summaryLine} role="status">
              <span>扫码绑定的 QQ 机器人已就绪，还没有保存。当前使用的是你刚才手动填写的机器人。</span>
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
            savingLabel="正在预检 QQ 凭据与网关权限、保存并启动…"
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
      tabs={<ImPlatformTabs active="qqbot" profileLabel={displayProfile} />}
    >
      <div className={s.wrap}>
        <main className={s.mainCol}>
          <ImHeroBand
            platform="qqbot"
            connectedView={connectedView}
            subtitle={
              connectedView
                ? `QQ 官方机器人 · 免公网 IP 纯出站长连接 · AppID ${last(configured.QQ_APP_ID)}`
                : "用手机 QQ 扫一次码绑定官方机器人，校验通过后自动保存并连接。"
            }
            setupSteps={["扫码绑定", "白名单与试发"]}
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
                clearQqSession(null);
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
                  platformLabel="QQ"
                  unsure={openToAll === null}
                  gatewayStart={gatewayStart}
                />
              ) : null
            }
          />

          {!connectedView ? (
            <>
              {qrCard}
              <QqConsoleGuide />
              <GatewayReadyStrip
                platform="qqbot"
                gatewayRunning={statusQuery.data?.gateway_running}
              />
              {hasSavedCredentials || Boolean(problem) ? (
                <ConnectionDetailsDrawer
                  platform="qqbot"
                  platformLabel="QQ"
                  summaryLabel="连接详情、排障日志与诊断工具"
                  summaryRows={[
                    { label: "AppID", value: last(configured.QQ_APP_ID) },
                    { label: "连接方式", value: "纯出站长连接" },
                  ]}
                  diagnosticBundle={diagnosticBundle}
                  onAskHermes={askHermesToDiagnose}
                  askingHermes={diagnosticPending}
                  askError={diagnosticError}
                  platformInfo={messagingPlatformQuery.data}
                  hasSavedCredentials={hasSavedCredentials}
                  onDisconnected={() => {
                    clearQqSession(null);
                    setAppId("");
                    setAppSecret("");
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

              <GatewayKeepaliveCard platform="qqbot" />

              <div className={s.twoColRow}>
                <HomeChannelCard platform="qqbot" platformLabel="QQ" />

                <AccessControlCard
                  platform="qqbot"
                  openToAll={openToAll}
                  stateLoaded={Boolean(stateQuery.data)}
                  gatewayStart={gatewayStart}
                  pairingHint="扫码绑定会自动把你的 QQ 加入允许列表，其他人私聊后在此点允许"
                  groupChat={{
                    supported: true,
                    enabled: groupOpen,
                    disabled: busy || !stateQuery.data,
                    onToggle: toggleGroupChat,
                    ariaLabel: "允许在 QQ 群聊中 @机器人",
                    description: groupMentionHint(openToAll) + "需确认已在 QQ 开放平台开通群聊 @ 事件权限并将测试群加入沙箱。",
                    feedback: (
                      <QrSaveFeedback
                        save={current(onboarding.settingsSave)}
                        onRetry={() =>
                          void onboarding.saveSettings({ QQ_GROUP_POLICY: effectiveGroupPolicy })
                        }
                        savingLabel="正在保存群聊设置并重启网关…"
                      />
                    ),
                  }}
                />
              </div>

              <PlatformEnhancementsCard platform="qqbot" gatewayStart={gatewayStart} />

              <ConnectionDetailsDrawer
                platform="qqbot"
                platformLabel="QQ"
                summaryLabel="连接详情、手动填写 AppID / AppSecret、开放平台提示与排障日志"
                open={detailsOpen || Boolean(onboarding.manualSave.enableError)}
                onOpenChange={setDetailsOpen}
                summaryRows={[
                  { label: "AppID", value: last(configured.QQ_APP_ID) },
                  { label: "AppSecret", value: last(configured.QQ_CLIENT_SECRET) },
                  { label: "群聊策略", value: groupOpen ? "允许 @ 触发" : "默认需配对" },
                  { label: "连接方式", value: "纯出站长连接" },
                ]}
                manualSection={manualForm}
                consoleSection={<QqConsoleGuide />}
                diagnosticBundle={diagnosticBundle}
                onAskHermes={askHermesToDiagnose}
                askingHermes={diagnosticPending}
                askError={diagnosticError}
                platformInfo={messagingPlatformQuery.data}
                hasSavedCredentials={hasSavedCredentials}
                onDisconnected={() => {
                  clearQqSession(null);
                  setAppId("");
                  setAppSecret("");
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
