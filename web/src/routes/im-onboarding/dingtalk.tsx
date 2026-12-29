import { useEffect, useRef, useState } from "react";
import { useSetAtom } from "jotai";
import { ChatSaveIcon, ImQrScanIcon, ImRefreshIcon } from "@hermes/icons";
import type {
  ImOnboardingApplyResult,
  MessagingPlatformInfo,
  MessagingPlatformTestResponse,
} from "@hermes/protocol";
import { useStatus } from "@/hooks/use-status";
import { useVisibleInterval } from "@/hooks/use-visible-interval";
import { useMessagingPlatform, useTestMessagingPlatform } from "@/hooks/use-im-onboarding";
import { useDingtalkOnboarding, type DingtalkSave } from "@/hooks/use-dingtalk-onboarding";
import { dingtalkSessionAtom } from "@/hooks/use-qr-im-onboarding";
import { PairingRequests } from "@/components/pairing/pairing-requests";
import { useCreateAndSendSession } from "@/hooks/use-create-and-send-session";
import {
  buildImDiagnosticBundle,
  buildImDiagnosticPrompt,
  explainDingtalkFailure,
  explainMessagingFailure,
} from "@/lib/im-onboarding-diagnostics";
import { useProfileDisplayResolver } from "@/hooks/use-profile-display";
import { runtime } from "@/lib/runtime";
import { ImPlatformTabs } from "./platform-tabs";
import { SectionShell } from "../section-shell";
import s from "../im-onboarding.module.css";
import {
  ActionFeedback,
  DiagnosticAssistant,
  DisconnectPlatformSection,
  Field,
  FlowSteps,
  Hero,
  HomeChannelCard,
  last,
  MessagingTestGuide,
  MetaStrip,
  openExternal,
  PlatformOpenNotice,
  QrPanel,
  QrProgress,
  QrSaveFeedback,
  Rail,
  resolveRecoveredSave,
  SectionTitle,
  textFromError,
  useGatewayStartControl,
} from "./shared";

const DINGTALK_DEVELOPER_URL = "https://open-dev.dingtalk.com/";
/** 钉钉机器人接口收的文件格式，和内核插件一致。 */
export const DINGTALK_SENDABLE_FILES = ["xlsx", "pdf", "zip", "rar", "doc", "docx"] as const;

/** 页面上的钉钉错误都说人话：内核给的是英文原文。 */
export function localizeDingtalkPlatform(info?: MessagingPlatformInfo | null): MessagingPlatformInfo | null | undefined {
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
  const problem = explainDingtalkFailure(info?.error_code, result.message)
    ?? explainMessagingFailure("dingtalk", result.message);
  return { ...result, message: problem ? `${problem.title}。${problem.nextStep}` : result.message };
}

function DingtalkPermissionHelp() {
  return (
    <section className={`${s.section} ${s.backendChecklist}`}>
      <div className={s.checkIntro}>
        <div>
          <h3>手机上提示没有权限？</h3>
          <p>创建机器人需要所在组织的“开发者权限”。没有的话，下面两种办法选一种。</p>
        </div>
      </div>
      <div className={s.scopeGrid}>
        <div className={s.consoleStep}>
          <span>1</span>
          <b>在公司里用：向管理员申请</b>
          <p>打开钉钉开发者后台，选择公司后按提示提交申请，或直接请企业管理员给你开通。开通后回来重新扫码。</p>
          <div><button className={s.inlineBtn} type="button" onClick={() => openExternal(DINGTALK_DEVELOPER_URL)}>打开钉钉开发者后台</button></div>
        </div>
        <div className={s.consoleStep}>
          <span>2</span>
          <b>自己用：新建一个组织</b>
          <p>在手机钉钉的通讯录里创建一个自己的组织，你就是管理员。再次扫码时选这个组织，机器人只有组织里的人能用。</p>
        </div>
      </div>
    </section>
  );
}

function DingtalkUsageNotes({ openToAll }: { openToAll: boolean | null }) {
  return (
    <div className={s.consoleSteps}>
      <div className={s.consoleStep}>
        <span>1</span>
        <b>私聊</b>
        <p>在钉钉里搜索机器人的名字，发一句“你好”。可以发文字、图片和文件。</p>
      </div>
      <div className={s.consoleStep}>
        <span>2</span>
        <b>群聊</b>
        <p>只能加到同一个组织的内部群，@ 它才会回复。{openToAll === null
          ? "群里谁能用，以内核设置为准。"
          : openToAll ? "现在群里每个人都能用。" : "除你以外，群里每个人都要先私聊机器人，并在上面被允许一次。"}群里 @ 它时带不了文件。</p>
      </div>
      <div className={s.consoleStep}>
        <span>3</span>
        <b>Hermes 能发回什么</b>
        <p>文字、图片、MP4 视频，以及 {DINGTALK_SENDABLE_FILES.join("、")} 文件。其他格式（如 md、txt、pptx）钉钉不收，可以让 Hermes 先转成 pdf 或 zip。</p>
      </div>
    </div>
  );
}

export function DingtalkRoute() {
  const gatewayStart = useGatewayStartControl();
  const clearDingtalkSession = useSetAtom(dingtalkSessionAtom);
  const statusQuery = useStatus();
  const onboarding = useDingtalkOnboarding();
  const messagingPlatformQuery = useMessagingPlatform("dingtalk");
  const testPlatform = useTestMessagingPlatform("dingtalk");
  const createAndSendSession = useCreateAndSendSession();
  const [showManual, setShowManual] = useState(false);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [diagnosticPending, setDiagnosticPending] = useState(false);
  const [diagnosticError, setDiagnosticError] = useState<string | null>(null);
  const qrAnchorRef = useRef<HTMLDivElement>(null);

  const { stateQuery, flow, pollResult, status, credential, latestSave } = onboarding;
  const busy = runtime.isRemote() || onboarding.busy;
  const { state: saveState } = latestSave;
  // null = 读不准：不说放开，也不说只有允许的人能用。
  const openToAll = stateQuery.data?.dingtalkOpenToAll ?? stateQuery.data?.openToAll ?? null;
  const configured = stateQuery.data?.configured ?? {};
  const profile = stateQuery.data?.currentProfile ?? "default";
  const profileDisplay = useProfileDisplayResolver();
  const displayProfile = profileDisplay.format(profile);
  const platformInfo = localizeDingtalkPlatform(messagingPlatformQuery.data);
  // 存好了但没启动成功：旧网关可能还连着，它的“已连接”不能算这次接好了。
  // 之后不管从哪里启动，只要换了进程，用的就是新配置。
  const [recovered, setRecovered] = useState<ImOnboardingApplyResult | null>(null);
  const gatewayPid = statusQuery.data?.gateway_running ? statusQuery.data.gateway_pid ?? null : null;
  const current = (save: DingtalkSave): DingtalkSave => resolveRecoveredSave(save, gatewayPid, recovered);
  const { result } = current(latestSave);
  const notStarted = Boolean(result && !result.restart.ok);
  // 平时一分钟才刷新一次网关状态；刚保存时会停在启动前的旧值，所以盯到连上为止。
  const settled = platformInfo?.state === "fatal"
    || (platformInfo?.state === "connected" && statusQuery.data?.gateway_running === true);
  useVisibleInterval(() => {
    void statusQuery.refetch();
    void messagingPlatformQuery.refetch();
  }, saveState === "saved" && (!settled || notStarted) ? 3_000 : null);
  useEffect(() => {
    if (gatewayStart.started) setRecovered(latestSave.result);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只认这次保存之后的启动，之后新的保存不算
  }, [gatewayStart.started]);
  const testResult = localizeDingtalkTest(testPlatform.data, messagingPlatformQuery.data);
  const raw = messagingPlatformQuery.data;
  const problem = raw?.error_code && raw.state !== "connected" ? explainDingtalkFailure(raw.error_code, raw.error_message) : null;
  const showQr = !status || status === "pending";
  const progressMessage = onboarding.pollError
    ? `${textFromError(onboarding.pollError)}网络恢复后会自动继续，不用重新扫码。`
    : pollResult?.message ?? flow?.message;
  const jumpToQr = () => qrAnchorRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  const start = () => {
    testPlatform.reset();
    void onboarding.start(() => window.requestAnimationFrame(jumpToQr));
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

  return (
    <SectionShell
      title="消息接入"
      sub="在聊天工具中随时与 Hermes 对话"
      tabs={<ImPlatformTabs active="dingtalk" />}
      rail={<Rail platform="dingtalk" />}
      railLabel="钉钉接入诊断边栏"
    >
      <div className={s.wrap}>
        <main className={s.mainCol}>
          <Hero platform="dingtalk" stateSub={`当前档案：${displayProfile}`} onPrimary={start} primaryBusy={busy} />
          <ActionFeedback busy={onboarding.beginning} error={onboarding.beginError ?? stateQuery.error} flow={showQr ? flow : null} status={status} onJump={jumpToQr} />
          <MetaStrip platform="dingtalk" profile={profile} statusData={statusQuery.data} configured={configured} platformInfo={platformInfo} gatewayStart={gatewayStart} />
          {problem ? (
            <div className={s.actionFeedback} data-tone={problem.level === "error" ? "error" : "info"} role="status">
              <div>
                <b>{problem.title}</b>
                <span>{problem.detail}{problem.nextStep}</span>
              </div>
            </div>
          ) : null}
          <FlowSteps platform="dingtalk" status={status} saved={saveState === "saved" && !notStarted} connected={platformInfo?.state === "connected" && !notStarted} />

          <div ref={qrAnchorRef} className={s.anchorBlock}>
            <SectionTitle num="[ STEP 01 ]" title="用手机钉钉扫码" meta="会自动创建一个只属于你的机器人，不用填任何密钥" />
            {showQr ? (
              <QrPanel
                data={flow?.qrScanData}
                url={flow?.qrUrl}
                status={status}
                message={progressMessage}
                onStart={start}
                startLabel={flow ? "重新生成" : "开始扫码"}
                startBusy={busy}
              />
            ) : <QrProgress status={status} message={progressMessage} />}
          </div>
          <div className={s.sectionActions}>
            <button className={s.btn} type="button" onClick={start} disabled={busy}><ImQrScanIcon size={16} />{showQr ? "生成二维码" : "重新扫码"}</button>
            <button className={s.btn} type="button" onClick={onboarding.pollOnce} disabled={!onboarding.polling || busy}><ImRefreshIcon size={16} />立即检查</button>
            {showQr ? <small className={s.scopeNote}>扫码页可能显示 OpenClaw 字样，那是钉钉的默认页面，不影响使用。</small> : null}
          </div>

          {credential ? <div className={s.summaryLine}>机器人：{credential.botName ?? "Hermes"} · Client ID {last(credential.appId)} · {credential.userId ? "扫码的人可以直接使用" : "扫码的人也需要在下面点一次“允许”"}</div> : null}
          {showQr && configured.DINGTALK_CLIENT_ID?.isSet ? <small className={s.scopeNote}>换成另一个机器人时，配置里的用户名单会清空；以前在下面点过“允许”的人仍然有效。</small> : null}
          {onboarding.scanHeld ? (
            <div className={s.summaryLine} role="status">
              扫码的机器人已经建好，还没有保存。现在用的是你刚才手动填写的机器人。
              <button className={s.inlineBtn} type="button" onClick={() => void onboarding.save()}>改用扫码的机器人</button>
            </div>
          ) : null}
          <QrSaveFeedback save={current(onboarding.scanSave)} onRetry={() => void onboarding.save()} onRetryEnable={() => void onboarding.retryEnable("scan")} />

          <DingtalkPermissionHelp />

          <div className={s.advancedPanel} data-open={showManual ? "true" : undefined}>
            <button className={s.advancedHeader} type="button" onClick={() => setShowManual((value) => !value)} aria-expanded={showManual}>
              <span>
                <b>已经有钉钉应用？手动填写</b>
                <small>扫不了码，或公司已经建好应用时用。应用要启用机器人，消息接收模式选 Stream，并且已经发布。</small>
              </span>
              <em>{showManual ? "收起" : "展开"}</em>
            </button>
            {showManual ? (
              <div className={s.advancedBody}>
                <Field label="Client ID" desc="在应用的“凭证与基础信息”里，旧版叫 AppKey。" meta="DINGTALK_CLIENT_ID"><input value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder={last(configured.DINGTALK_CLIENT_ID)} autoComplete="off" spellCheck={false} /></Field>
                <Field label="Client Secret" desc="敏感信息，只保存在当前档案。旧版叫 AppSecret。" meta="DINGTALK_CLIENT_SECRET"><input type="password" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} placeholder={last(configured.DINGTALK_CLIENT_SECRET)} autoComplete="off" /></Field>
                <div className={s.advancedHint}><b>手动填写时，你自己也要被允许一次</b><span>保存后先私聊机器人，再回到这里，在下面点“允许”。换成另一个机器人时，配置里的用户名单会清空；以前在下面点过“允许”的人仍然有效。</span></div>
                <div className={s.sectionActions}><button className={`${s.btn} ${s.primary}`} type="button" onClick={saveManual} disabled={busy || !clientId.trim() || !clientSecret.trim()}><ChatSaveIcon size={16} />验证并保存</button></div>
                <QrSaveFeedback save={current(onboarding.manualSave)} onRetryEnable={() => void onboarding.retryEnable("manual")} />
              </div>
            ) : null}
          </div>

          <SectionTitle num="[ STEP 02 ]" title="谁可以用" meta={openToAll === null ? stateQuery.data ? "以内核设置为准" : "正在读取" : openToAll ? "现在所有人都能用" : "扫码的人直接能用，其他人由你逐个允许"} />
          {stateQuery.data && openToAll !== false ? <PlatformOpenNotice platformLabel="钉钉" unsure={openToAll === null} gatewayStart={gatewayStart} /> : null}
          <PairingRequests platform="dingtalk" platformLabel="钉钉" />
          <HomeChannelCard platform="dingtalk" platformLabel="钉钉" />

          <SectionTitle num="[ STEP 03 ]" title="发一条消息试试" meta="在钉钉里搜索机器人的名字" />
          <DingtalkUsageNotes openToAll={openToAll} />
          <MessagingTestGuide
            result={result}
            platform={platformInfo}
            platformLoading={messagingPlatformQuery.isLoading}
            testResult={testResult}
            testError={testPlatform.error}
            testPending={testPlatform.isPending}
            onTest={() => testPlatform.mutate()}
            platformLabel="钉钉"
            readyCopy="已经保存并启动。平台状态变成“已连接”后，去钉钉里给机器人发一句“你好”。"
            notReadyCopy={notStarted ? "已经保存，但没有启动成功，原因见上面的保存结果。" : platformInfo?.state === "connected"
              ? "钉钉已连接，去钉钉里给机器人发一句“你好”。"
              : "先扫码，再回来看连接状态。"}
          />
          <DiagnosticAssistant bundle={diagnosticBundle} onAskHermes={askHermesToDiagnose} asking={diagnosticPending} askError={diagnosticError} />
          <DisconnectPlatformSection
            platform="dingtalk"
            platformLabel="钉钉"
            platformInfo={messagingPlatformQuery.data}
            hasSavedCredentials={Boolean(configured.DINGTALK_CLIENT_ID?.isSet || configured.DINGTALK_CLIENT_SECRET?.isSet)}
            onDisconnected={() => {
              clearDingtalkSession(null);
              setClientId("");
              setClientSecret("");
              testPlatform.reset();
            }}
          />
        </main>
      </div>
    </SectionShell>
  );
}
