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
import { useQrImOnboarding, wecomSessionAtom, type QrImSave } from "@/hooks/use-qr-im-onboarding";
import { PairingRequests } from "@/components/pairing/pairing-requests";
import { useCreateAndSendSession } from "@/hooks/use-create-and-send-session";
import {
  buildImDiagnosticBundle,
  buildImDiagnosticPrompt,
  explainMessagingFailure,
  explainWecomFailure,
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

export type WecomManualCredentials = { botId: string; botSecret: string };

/** 页面上的企业微信错误都说人话：避免直接露出内核英文原文。 */
export function localizeWecomPlatform(info?: MessagingPlatformInfo | null): MessagingPlatformInfo | null | undefined {
  if (!info || info.state === "connected") return info;
  const problem = explainWecomFailure(info.error_code, info.error_message);
  return problem ? { ...info, error_message: `${problem.detail}${problem.nextStep}` } : info;
}

export function localizeWecomTest(
  result: MessagingPlatformTestResponse | undefined,
  info?: MessagingPlatformInfo | null,
): MessagingPlatformTestResponse | undefined {
  if (!result) return result;
  if (result.ok) return { ...result, message: "企业微信已连接，可以去企业微信里给智能机器人发消息了。" };
  const problem = explainWecomFailure(info?.error_code, result.message)
    ?? explainMessagingFailure("wecom", result.message);
  return { ...result, message: problem ? `${problem.title}。${problem.nextStep}` : result.message };
}

function WecomUsageNotes({ groupOpen }: { groupOpen: boolean }) {
  return (
    <div className={s.consoleSteps}>
      <div className={s.consoleStep}>
        <span>1</span>
        <b>原生流式与私聊 / 群聊</b>
        <p>企业微信智能机器人支持原生流式回复，回复会边生成边刷新。私聊发一句“你好”并在上方点“允许”即可使用；{groupOpen ? "群聊已开启，需要 @机器人 触发（群聊仅支持被动回复，无法主动推送）。" : "群聊默认关闭，需要时可在上方开启“允许在群聊中 @机器人”（群聊仅支持被动回复）。"}</p>
      </div>
      <div className={s.consoleStep}>
        <span>2</span>
        <b>单连接限制（切勿多端同挂）</b>
        <p>同一个智能机器人同一时间只允许建立一条 WebSocket 长连接。请勿在其他电脑、CLI 或测试环境同时挂同一个 Bot ID，否则后连的一端会把先连的一端踢下线。</p>
      </div>
      <div className={s.consoleStep}>
        <span>3</span>
        <b>媒体与文件限制</b>
        <p>支持文字、Markdown、图片和文件收发：图片 ≤ 10MB、文件 ≤ 20MB、MP4 视频 ≤ 10MB（语音需 AMR 格式，其他音频按普通文件附件发送）。</p>
      </div>
    </div>
  );
}

export function WecomRoute() {
  const gatewayStart = useGatewayStartControl();
  const clearWecomSession = useSetAtom(wecomSessionAtom);
  const statusQuery = useStatus();
  const messagingPlatformQuery = useMessagingPlatform("wecom");
  const testPlatform = useTestMessagingPlatform("wecom");
  const createAndSendSession = useCreateAndSendSession();
  const [showManual, setShowManual] = useState(false);
  const [manualGuidedByError, setManualGuidedByError] = useState(false);
  const [botId, setBotId] = useState("");
  const [botSecret, setBotSecret] = useState("");
  const [groupDraft, setGroupDraft] = useState<{ home: string; policy: "open" | "pairing" } | null>(null);
  const [diagnosticPending, setDiagnosticPending] = useState(false);
  const [diagnosticError, setDiagnosticError] = useState<string | null>(null);
  const qrAnchorRef = useRef<HTMLDivElement>(null);
  const groupPolicyRef = useRef<"open" | "pairing">("pairing");

  const onboarding = useQrImOnboarding<WecomManualCredentials>("wecom", {
    getSettings: () => ({ WECOM_GROUP_POLICY: groupPolicyRef.current }),
  });

  const { stateQuery, flow, pollResult, status, credential, latestSave } = onboarding;
  const busy = runtime.isRemote() || onboarding.busy;
  const { state: saveState } = latestSave;
  const openToAll = stateQuery.data?.openToAll ?? null;
  const configured = stateQuery.data?.configured ?? {};
  const profile = stateQuery.data?.currentProfile ?? "default";
  const profileDisplay = useProfileDisplayResolver();
  const displayProfile = profileDisplay.format(profile);
  const credentialsSaved = Boolean(configured.WECOM_BOT_ID?.isSet && configured.WECOM_SECRET?.isSet);
  const savedGroupPolicy = (
    stateQuery.data?.wecomGroupPolicy
    ?? configured.WECOM_GROUP_POLICY?.value
    ?? "pairing"
  ).trim().toLowerCase();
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
  const gatewayPid = statusQuery.data?.gateway_running ? statusQuery.data.gateway_pid ?? null : null;
  const current = (save: QrImSave): QrImSave => resolveRecoveredSave(save, gatewayPid, recovered);
  const { result } = current(latestSave);
  const notStarted = Boolean(result && !result.restart.ok);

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

  // 扫码接口出错时自动引导展开手动填写 Bot ID / Secret。
  const qrFailedSignal = onboarding.beginError ? textFromError(onboarding.beginError) : status === "failed" ? (pollResult?.message ?? "failed") : null;
  const lastGuidedRef = useRef<string | null>(null);
  useEffect(() => {
    if (qrFailedSignal && qrFailedSignal !== lastGuidedRef.current) {
      lastGuidedRef.current = qrFailedSignal;
      setShowManual(true);
      setManualGuidedByError(true);
    }
  }, [qrFailedSignal]);

  const testResult = localizeWecomTest(testPlatform.data, messagingPlatformQuery.data);
  const raw = messagingPlatformQuery.data;
  const problem = raw && raw.state !== "connected" && (raw.error_code || raw.error_message)
    ? explainWecomFailure(raw.error_code, raw.error_message)
    : null;
  const showQr = !status || status === "pending";
  const progressMessage = onboarding.pollError
    ? `${textFromError(onboarding.pollError)}网络恢复后会自动继续，不用重新扫码。`
    : pollResult?.message ?? flow?.message ?? "用手机企业微信扫码创建智能机器人。二维码约 5 分钟有效，过期可点击刷新。";
  const jumpToQr = () => qrAnchorRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  const start = () => {
    testPlatform.reset();
    setManualGuidedByError(false);
    void onboarding.start(() => window.requestAnimationFrame(jumpToQr));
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

  const diagnosticBundle = buildImDiagnosticBundle({
    platform: "wecom",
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
      tabs={<ImPlatformTabs active="wecom" />}
      rail={<Rail platform="wecom" />}
      railLabel="企业微信接入诊断边栏"
    >
      <div className={s.wrap}>
        <main className={s.mainCol}>
          <Hero platform="wecom" stateSub={`当前档案：${displayProfile}`} onPrimary={start} primaryBusy={busy} />
          <ActionFeedback busy={onboarding.beginning} error={onboarding.beginError ?? stateQuery.error} flow={showQr ? flow : null} status={status} onJump={jumpToQr} />
          <MetaStrip platform="wecom" profile={profile} statusData={statusQuery.data} configured={configured} platformInfo={platformInfo} gatewayStart={gatewayStart} />
          {problem ? (
            <div className={s.actionFeedback} data-tone={problem.level === "error" ? "error" : "info"} role="status">
              <div>
                <b>{problem.title}</b>
                <span>{problem.detail}{problem.nextStep}</span>
              </div>
            </div>
          ) : null}
          <FlowSteps platform="wecom" status={status} saved={saveState === "saved" && !notStarted} connected={platformInfo?.state === "connected" && !notStarted} />

          <div ref={qrAnchorRef} className={s.anchorBlock}>
            <SectionTitle num="[ STEP 01 ]" title="扫码创建企业微信智能机器人" meta="二维码约 5 分钟有效，过期后点击重新生成刷新" />
            {showQr ? (
              <QrPanel
                data={flow?.qrScanData}
                url={flow?.qrUrl}
                status={status}
                message={progressMessage}
                onStart={start}
                startLabel={flow ? "刷新二维码" : "开始扫码"}
                startBusy={busy}
              />
            ) : <QrProgress status={status} message={progressMessage} />}
          </div>
          <div className={s.sectionActions}>
            <button className={s.btn} type="button" onClick={start} disabled={busy}>
              <ImQrScanIcon size={16} />{showQr ? (flow ? "刷新二维码" : "生成二维码") : "重新扫码"}
            </button>
            <button className={s.btn} type="button" onClick={onboarding.pollOnce} disabled={!onboarding.polling || busy}>
              <ImRefreshIcon size={16} />立即检查
            </button>
            <small className={s.scopeNote}>保存前会通过企业微信长连接预检一次凭据；若凭据未变且网关已在线则跳过预检，避免互踢。</small>
          </div>

          {credential ? (
            <div className={s.summaryLine}>
              机器人：{credential.botName ?? "企业微信智能机器人"} · Bot ID {last(credential.botId)} · 密钥已自动隐藏（保存后请私聊机器人发“你好”再点允许）
            </div>
          ) : null}
          {showQr && configured.WECOM_BOT_ID?.isSet ? (
            <small className={s.scopeNote}>换成另一个机器人时，配置里的旧用户名单、允许所有人和默认通知对象会自动清空。</small>
          ) : null}
          {onboarding.scanHeld ? (
            <div className={s.summaryLine} role="status">
              扫码创建的智能机器人已就绪，还没有保存。当前使用的是你刚才手动填写的机器人。
              <button className={s.inlineBtn} type="button" onClick={() => void onboarding.save()}>改用扫码的机器人</button>
            </div>
          ) : null}
          <QrSaveFeedback
            save={current(onboarding.scanSave)}
            onRetry={() => void onboarding.save()}
            onRetryEnable={() => void onboarding.retryEnable("scan")}
            savingLabel="正在通过企业微信长连接校验凭据、保存并启动…"
          />

          <div className={s.advancedPanel} data-open={showManual ? "true" : undefined}>
            <button className={s.advancedHeader} type="button" onClick={() => setShowManual((value) => !value)} aria-expanded={showManual}>
              <span>
                <b>已有智能机器人？手动填写 Bot ID / Secret</b>
                <small>扫不了码、接口暂时不可用，或已在企业微信「工作台 → 智能机器人」中创建 API 模式机器人时使用。</small>
              </span>
              <em>{showManual ? "收起" : "展开"}</em>
            </button>
            {showManual ? (
              <div className={s.advancedBody}>
                {manualGuidedByError ? (
                  <div className={s.advancedHint} role="status">
                    <b>扫码创建暂时不可用，已为你展开手动填写</b>
                    <span>可前往企业微信「工作台 → 智能机器人 → 创建智能机器人（API 模式）」复制 Bot ID 和 Secret 填入下方，保存前会自动校验。</span>
                  </div>
                ) : null}
                <Field label="Bot ID" desc="在企业微信「工作台 → 智能机器人」凭证信息里复制。" meta="WECOM_BOT_ID">
                  <input value={botId} onChange={(e) => setBotId(e.target.value)} placeholder={last(configured.WECOM_BOT_ID)} autoComplete="off" spellCheck={false} />
                </Field>
                <Field label="Secret" desc="敏感信息，只保存在当前档案，校验与日志中均不露出明文。" meta="WECOM_SECRET">
                  <input type="password" value={botSecret} onChange={(e) => setBotSecret(e.target.value)} placeholder={last(configured.WECOM_SECRET)} autoComplete="off" />
                </Field>
                <div className={s.advancedHint}>
                  <b>保存前真实 WS 预检</b>
                  <span>点击“验证并保存”会先用 Bot ID 和 Secret 连一次企业微信长连接确认有效，校验失败不会修改 <code>.env</code> 也不会重启网关。</span>
                </div>
                <div className={s.sectionActions}>
                  <button className={`${s.btn} ${s.primary}`} type="button" onClick={saveManual} disabled={busy || !botId.trim() || !botSecret.trim()}>
                    <ChatSaveIcon size={16} />验证并保存
                  </button>
                </div>
                <QrSaveFeedback
                  save={current(onboarding.manualSave)}
                  onRetryEnable={() => void onboarding.retryEnable("manual")}
                  savingLabel="正在通过企业微信长连接校验凭据、保存并启动…"
                />
              </div>
            ) : null}
          </div>

          <SectionTitle
            num="[ STEP 02 ]"
            title="谁可以用"
            meta={openToAll === null ? (stateQuery.data ? "以内核设置为准" : "正在读取") : openToAll ? "现在所有人都能用" : "默认私聊需配对，由你逐个允许"}
          />
          {stateQuery.data && openToAll !== false ? (
            <PlatformOpenNotice platformLabel="企业微信" unsure={openToAll === null} gatewayStart={gatewayStart} />
          ) : null}
          <div className={s.identityNote}>
            <b>首次使用请先私聊配对</b>
            <span>企业微信扫码不返回个人账号，保存后请在企业微信私聊机器人发一句“你好”，再回到这里点允许。</span>
          </div>
          <PairingRequests platform="wecom" platformLabel="企业微信" />

          <section className={s.section}>
            <label className={s.checkToggle}>
              <input
                type="checkbox"
                checked={groupOpen}
                disabled={busy || !stateQuery.data}
                onChange={(e) => toggleGroupChat(e.target.checked)}
              />
              <span>
                <b>允许在群聊中 <code>@机器人</code></b>
                {" "}（开启后写入 <code>WECOM_GROUP_POLICY=open</code>；关闭时默认保持安全策略 <code>pairing</code>。注意：企业微信群聊仅支持被动回复，无法主动推送通知或定时任务。）
              </span>
            </label>
            <QrSaveFeedback
              save={current(onboarding.settingsSave)}
              onRetry={() => void onboarding.saveSettings({ WECOM_GROUP_POLICY: effectiveGroupPolicy })}
              savingLabel="正在保存群聊设置并重启网关…"
            />
          </section>
          <HomeChannelCard platform="wecom" platformLabel="企业微信" />

          <SectionTitle num="[ STEP 03 ]" title="测试连接与使用说明" meta="原生流式、单连接限制与媒体上限" />
          <WecomUsageNotes groupOpen={groupOpen} />
          <MessagingTestGuide
            result={result}
            platform={platformInfo}
            platformLoading={messagingPlatformQuery.isLoading}
            testResult={testResult}
            testError={testPlatform.error}
            testPending={testPlatform.isPending}
            onTest={() => testPlatform.mutate()}
            platformLabel="企业微信"
            readyCopy="已经保存并启动。平台状态变成“已连接”后，去企业微信私聊机器人发一句“你好”并回到上方点允许。"
            notReadyCopy={notStarted
              ? "已经保存，但没有启动成功，原因见上面的保存结果。"
              : platformInfo?.state === "connected"
                ? "企业微信已连接，去企业微信私聊机器人发一句“你好”。"
                : "先完成扫码或手动填写并保存，再回来看连接状态。"}
          />
          <DiagnosticAssistant bundle={diagnosticBundle} onAskHermes={askHermesToDiagnose} asking={diagnosticPending} askError={diagnosticError} />
          <DisconnectPlatformSection
            platform="wecom"
            platformLabel="企业微信"
            platformInfo={messagingPlatformQuery.data}
            hasSavedCredentials={credentialsSaved}
            onDisconnected={() => {
              clearWecomSession(null);
              setBotId("");
              setBotSecret("");
              setGroupDraft(null);
              testPlatform.reset();
            }}
          />
        </main>
      </div>
    </SectionShell>
  );
}
