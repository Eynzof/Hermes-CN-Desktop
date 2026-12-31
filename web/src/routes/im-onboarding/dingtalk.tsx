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
import { useDingtalkOnboarding, type DingtalkSave } from "@/hooks/use-dingtalk-onboarding";
import { dingtalkSessionAtom } from "@/hooks/use-qr-im-onboarding";
import { useCreateAndSendSession } from "@/hooks/use-create-and-send-session";
import {
  buildImDiagnosticBundle,
  buildImDiagnosticPrompt,
  explainDingtalkFailure,
  explainMessagingFailure,
} from "@/lib/im-onboarding-diagnostics";
import { useProfileDisplayResolver } from "@/hooks/use-profile-display";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { runtime } from "@/lib/runtime";
import { SectionShell } from "../section-shell";
import s from "../im-onboarding.module.css";
import { AccessControlCard } from "./access-control-card";
import { ConnectionDetailsDrawer } from "./connection-details-drawer";
import { DingtalkPermissionGuide } from "./console-guides";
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

/** 钉钉机器人接口收的文件格式，和内核插件一致。 */
export const DINGTALK_SENDABLE_FILES = ["xlsx", "pdf", "zip", "rar", "doc", "docx"] as const;

/** 页面上的钉钉错误都说人话：内核给的是英文原文。 */
export function localizeDingtalkPlatform(
  info?: MessagingPlatformInfo | null,
): MessagingPlatformInfo | null | undefined {
  if (!info || info.state === "connected") return info;
  const problem = explainDingtalkFailure(info.error_code, info.error_message);
  return problem ? { ...info, error_message: `${problem.detail}${problem.nextStep}` } : info;
}

export function localizeDingtalkTest(
  result: MessagingPlatformTestResponse | undefined,
  info?: MessagingPlatformInfo | null,
): MessagingPlatformTestResponse | undefined {
  if (!result) return result;
  if (result.ok) return { ...result, message: "钉钉已连接，可以去钉钉里发消息了。" };
  const problem =
    explainDingtalkFailure(info?.error_code, result.message) ??
    explainMessagingFailure("dingtalk", result.message);
  return { ...result, message: problem ? `${problem.title}。${problem.nextStep}` : result.message };
}

export function DingtalkRoute() {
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
  return <DingtalkRouteInner key={`${activeProfile}:${homeEpoch}`} onObservedHome={onObservedHome} />;
}

function DingtalkRouteInner({ onObservedHome }: { onObservedHome: (home: string | undefined) => void }) {
  const gatewayStart = useGatewayStartControl();
  const clearDingtalkSession = useSetAtom(dingtalkSessionAtom);
  const statusQuery = useStatus();
  const onboarding = useDingtalkOnboarding();
  const messagingPlatformQuery = useMessagingPlatform("dingtalk");
  const testPlatform = useTestMessagingPlatform("dingtalk");
  const createAndSendSession = useCreateAndSendSession();
  const profileDisplay = useProfileDisplayResolver();

  const [showManual, setShowManual] = useState(false);
  const [rescanOpen, setRescanOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [diagnosticPending, setDiagnosticPending] = useState(false);
  const [diagnosticError, setDiagnosticError] = useState<string | null>(null);

  const { stateQuery, flow, pollResult, status, credential, latestSave } = onboarding;
  useEffect(() => {
    onObservedHome(stateQuery.data?.hermesHome);
  }, [onObservedHome, stateQuery.data?.hermesHome]);
  const busy = runtime.isRemote() || onboarding.busy;
  const { state: saveState } = latestSave;
  const openToAll = stateQuery.data?.dingtalkOpenToAll ?? stateQuery.data?.openToAll ?? null;
  const configured = stateQuery.data?.configured ?? {};
  const profile = stateQuery.data?.currentProfile ?? "default";
  const displayProfile = profileDisplay.format(profile);
  const platformInfo = localizeDingtalkPlatform(messagingPlatformQuery.data);

  const [recovered, setRecovered] = useState<ImOnboardingApplyResult | null>(null);
  const gatewayPid = statusQuery.data?.gateway_running ? (statusQuery.data.gateway_pid ?? null) : null;
  const current = (save: DingtalkSave): DingtalkSave => resolveRecoveredSave(save, gatewayPid, recovered);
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

  const testResult = localizeDingtalkTest(testPlatform.data, messagingPlatformQuery.data);
  const raw = messagingPlatformQuery.data;
  const problem =
    raw?.error_code && raw.state !== "connected"
      ? explainDingtalkFailure(raw.error_code, raw.error_message)
      : null;

  const showQr = !status || status === "pending";
  const progressMessage = onboarding.pollError
    ? `${textFromError(onboarding.pollError)}网络恢复后会自动继续，不用重新扫码。`
    : pollResult?.message ?? flow?.message;

  const hasSavedCredentials = Boolean(
    (configured.DINGTALK_CLIENT_ID?.isSet && configured.DINGTALK_CLIENT_SECRET?.isSet) ||
      configured.DINGTALK_CLIENT_ID?.isSet ||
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
    void onboarding.start();
  };
  const saveManual = () => {
    testPlatform.reset();
    void onboarding.save({ clientId: clientId.trim(), clientSecret: clientSecret.trim() });
  };
  useEffect(() => {
    if (saveState === "saved") setClientSecret("");
  }, [saveState]);

  const diagnosticBundle = buildImDiagnosticBundle({
    platform: "dingtalk",
    currentProfile: stateQuery.data?.currentProfile,
    hermesHome: stateQuery.data?.hermesHome,
    envPath: stateQuery.data?.envPath,
    configured,
    statusData: statusQuery.data,
    platformInfo: messagingPlatformQuery.data,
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
      <Field label="Client ID" desc="在应用的“凭证与基础信息”里，旧版叫 AppKey。" meta="DINGTALK_CLIENT_ID">
        <input
          value={clientId}
          onChange={(e) => setClientId(e.target.value)}
          placeholder={last(configured.DINGTALK_CLIENT_ID)}
          autoComplete="off"
          spellCheck={false}
        />
      </Field>
      <Field label="Client Secret" desc="敏感信息，只保存在当前档案。旧版叫 AppSecret。" meta="DINGTALK_CLIENT_SECRET">
        <input
          type="password"
          value={clientSecret}
          onChange={(e) => setClientSecret(e.target.value)}
          placeholder={last(configured.DINGTALK_CLIENT_SECRET)}
          autoComplete="off"
        />
      </Field>
      <div className={s.advancedHint}>
        <b>手动填写时，你自己也要被允许一次</b>
        <span>
          保存后先私聊机器人，再回到页面点击「允许」。换成另一个机器人时，配置里的用户名单会清空；以前在下面点过“允许”的人仍然有效。
        </span>
      </div>
      <div className={s.sectionActions}>
        <button
          className={`${s.btn} ${s.primary}`}
          type="button"
          onClick={saveManual}
          disabled={busy || !clientId.trim() || !clientSecret.trim()}
        >
          <ChatSaveIcon size={16} aria-hidden="true" />
          <span>验证并保存</span>
        </button>
      </div>
      <QrSaveFeedback
        save={current(onboarding.manualSave)}
        onRetryEnable={() => void onboarding.retryEnable("manual")}
      />
    </div>
  );

  const qrCard = (
    <SetupQrCard
      title="用手机钉钉扫一扫"
      status={status}
      statusMessage={progressMessage}
      qrData={flow?.qrScanData}
      qrUrl={flow?.qrUrl}
      showProgressInsteadOfQr={!showQr}
      qrCaption="扫码自动创建机器人并启动长连接"
      bullets={[
        "扫码后会自动创建一个属于你的钉钉机器人并保存凭据，无需手动填密钥。",
        "使用 Stream Mode 长连接，不需要公网服务器或回调域名。",
        "扫码本人直接可用；其他成员首次私聊后，由你在页面逐个点「允许」。",
      ]}
      onStart={start}
      startBusy={busy}
      onPollOnce={onboarding.pollOnce}
      polling={onboarding.polling}
      pollBusy={busy}
      hintNote={
        <>
          {showQr ? "扫码页可能显示 OpenClaw 字样，那是钉钉的默认页面，不影响使用。" : null}
          {showQr && configured.DINGTALK_CLIENT_ID?.isSet
            ? " 换成另一个机器人时，配置里的用户名单会清空；以前在下面点过“允许”的人仍然有效。"
            : null}
        </>
      }
      manualLabel={connectedView ? undefined : "已有钉钉应用？手动填写凭证"}
      manualOpen={connectedView ? false : showManual}
      onManualOpenChange={setShowManual}
      manualPanel={connectedView ? undefined : manualForm}
      footerSlot={
        <>
          {credential ? (
            <div className={s.summaryLine}>
              <span>
                机器人：{credential.botName ?? "Hermes"} · Client ID {last(credential.appId)} ·{" "}
                {credential.userId ? "扫码的人可以直接使用" : "扫码的人也需要在下面点一次“允许”"}
              </span>
            </div>
          ) : null}
          {onboarding.scanHeld ? (
            <div className={s.summaryLine} role="status">
              <span>扫码的机器人已经建好，还没有保存。现在用的是你刚才手动填写的机器人。</span>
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

  const showRescanPanel = rescanOpen || Boolean(flow) || onboarding.scanHeld || Boolean(onboarding.scanSave.error);

  return (
    <SectionShell
      title="消息接入"
      sub="在聊天工具中随时与 Hermes 对话"
      tabs={<ImPlatformTabs active="dingtalk" profileLabel={displayProfile} />}
    >
      <div className={s.wrap}>
        <main className={s.mainCol}>
          <ImHeroBand
            platform="dingtalk"
            connectedView={connectedView}
            subtitle={
              connectedView
                ? `${credential?.botName ?? "钉钉机器人"} · Stream 长连接 · Client ID ${last(configured.DINGTALK_CLIENT_ID)}`
                : "用手机钉钉扫一次码，就会创建一个属于你的机器人，并自动保存、启动。"
            }
            setupSteps={["扫码创建", "试发消息"]}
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
                clearDingtalkSession(null);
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
                  platformLabel="钉钉"
                  unsure={openToAll === null}
                  gatewayStart={gatewayStart}
                />
              ) : null
            }
          />

          {!connectedView ? (
            <>
              {qrCard}
              <DingtalkPermissionGuide />
              <GatewayReadyStrip
                platform="dingtalk"
                gatewayRunning={statusQuery.data?.gateway_running}
              />
              {hasSavedCredentials || Boolean(problem) ? (
                <ConnectionDetailsDrawer
                  platform="dingtalk"
                  platformLabel="钉钉"
                  summaryLabel="连接详情、排障日志与诊断工具"
                  summaryRows={[
                    { label: "Client ID", value: last(configured.DINGTALK_CLIENT_ID) },
                    { label: "连接方式", value: "Stream 长连接" },
                  ]}
                  diagnosticBundle={diagnosticBundle}
                  onAskHermes={askHermesToDiagnose}
                  askingHermes={diagnosticPending}
                  askError={diagnosticError}
                  platformInfo={messagingPlatformQuery.data}
                  hasSavedCredentials={hasSavedCredentials}
                  onDisconnected={() => {
                    clearDingtalkSession(null);
                    setClientId("");
                    setClientSecret("");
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

              <GatewayKeepaliveCard platform="dingtalk" />

              <div className={s.twoColRow}>
                <HomeChannelCard platform="dingtalk" platformLabel="钉钉" />

                <AccessControlCard
                  platform="dingtalk"
                  openToAll={openToAll}
                  stateLoaded={Boolean(stateQuery.data)}
                  gatewayStart={gatewayStart}
                  pairingHint={
                    openToAll === null
                      ? "谁能用机器人以内核设置为准"
                      : openToAll
                        ? "现在所有人都能用"
                        : "扫码的人直接能用，其他人由你逐个允许"
                  }
                  groupChat={{
                    supported: false,
                    title: "同组织内部群 @机器人 触发",
                    description:
                      openToAll === null
                        ? "仅限同一组织内部群使用，群里谁能用以内核设置为准；群里 @ 它时带不了文件。"
                        : openToAll
                          ? "仅限同一组织内部群使用，现在群里每个人都能用；群里 @ 它时带不了文件。"
                          : "除你以外，群里每个人都要先私聊机器人并被允许一次；群里 @ 它时带不了文件。",
                  }}
                />
              </div>

              <PlatformEnhancementsCard platform="dingtalk" gatewayStart={gatewayStart} />

              <ConnectionDetailsDrawer
                platform="dingtalk"
                platformLabel="钉钉"
                summaryLabel="连接详情、手动更换凭据、权限指引与排障日志"
                open={detailsOpen || Boolean(onboarding.manualSave.enableError) || Boolean(onboarding.manualSave.error)}
                onOpenChange={setDetailsOpen}
                summaryRows={[
                  { label: "Client ID", value: last(configured.DINGTALK_CLIENT_ID) },
                  { label: "Client Secret", value: last(configured.DINGTALK_CLIENT_SECRET) },
                  { label: "连接方式", value: "Stream 长连接" },
                ]}
                manualSection={manualForm}
                consoleSection={<DingtalkPermissionGuide />}
                diagnosticBundle={diagnosticBundle}
                onAskHermes={askHermesToDiagnose}
                askingHermes={diagnosticPending}
                askError={diagnosticError}
                platformInfo={messagingPlatformQuery.data}
                hasSavedCredentials={hasSavedCredentials}
                onDisconnected={() => {
                  clearDingtalkSession(null);
                  setClientId("");
                  setClientSecret("");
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
