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
import { qqbotSessionAtom, useQrImOnboarding, type QrImSave } from "@/hooks/use-qr-im-onboarding";
import { PairingRequests } from "@/components/pairing/pairing-requests";
import { useCreateAndSendSession } from "@/hooks/use-create-and-send-session";
import {
  buildImDiagnosticBundle,
  buildImDiagnosticPrompt,
  explainMessagingFailure,
  explainQqFailure,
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

const QQ_OPEN_PLATFORM_URL = "https://q.qq.com";

export type QqManualCredentials = { appId: string; appSecret: string };

/** 页面上的 QQ 错误都说人话：避免直接露出内核英文原文。 */
export function localizeQqPlatform(info?: MessagingPlatformInfo | null): MessagingPlatformInfo | null | undefined {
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
  const problem = explainQqFailure(info?.error_code, result.message)
    ?? explainMessagingFailure("qqbot", result.message);
  return { ...result, message: problem ? `${problem.title}。${problem.nextStep}` : result.message };
}

function QqUsageNotes({ groupOpen }: { groupOpen: boolean }) {
  return (
    <div className={s.consoleSteps}>
      <div className={s.consoleStep}>
        <span>1</span>
        <b>免公网 IP 纯出站长连接</b>
        <p>桌面端主动与 QQ 开放平台建立出站 WebSocket 长连接，无需配置公网服务器或 Webhook 回调域名。{groupOpen ? "群聊已开启，在测试群或正式群中 @机器人 即可触发。" : "群聊默认保持安全策略（pairing），需要时可在上方开启“允许在 QQ 群聊中 @机器人”。"}</p>
      </div>
      <div className={s.consoleStep}>
        <span>2</span>
        <b>自动兼容纯文本，免 Markdown 模板权限</b>
        <p>内核已内置 Markdown 400/403 自动降级纯文本机制：未申请 QQ 开放平台 Markdown 模板权限的个人/企业机器人也能正常稳定回复，无需额外配置开关。</p>
      </div>
      <div className={s.consoleStep}>
        <span>3</span>
        <b>沙箱测试号与内联审批按钮</b>
        <p>机器人未正式发布上线前仅在沙箱生效，请先到 QQ 开放平台把你的 QQ 号和测试群加入沙箱。支持原生媒体收发以及高风险命令的 QQ 内联审批按钮。</p>
      </div>
    </div>
  );
}

export function QqRoute() {
  const gatewayStart = useGatewayStartControl();
  const clearQqSession = useSetAtom(qqbotSessionAtom);
  const statusQuery = useStatus();
  const messagingPlatformQuery = useMessagingPlatform("qqbot");
  const testPlatform = useTestMessagingPlatform("qqbot");
  const createAndSendSession = useCreateAndSendSession();
  const [showManual, setShowManual] = useState(false);
  const [manualGuidedByError, setManualGuidedByError] = useState(false);
  const [appId, setAppId] = useState("");
  const [appSecret, setAppSecret] = useState("");
  const [groupDraft, setGroupDraft] = useState<{ home: string; policy: "open" | "pairing" } | null>(null);
  const [diagnosticPending, setDiagnosticPending] = useState(false);
  const [diagnosticError, setDiagnosticError] = useState<string | null>(null);
  const qrAnchorRef = useRef<HTMLDivElement>(null);
  const groupPolicyRef = useRef<"open" | "pairing">("pairing");

  const onboarding = useQrImOnboarding<QqManualCredentials>("qqbot", {
    getSettings: () => ({ QQ_GROUP_POLICY: groupPolicyRef.current }),
  });

  const { stateQuery, flow, pollResult, status, credential, latestSave } = onboarding;
  const busy = runtime.isRemote() || onboarding.busy;
  const { state: saveState } = latestSave;
  const openToAll = stateQuery.data?.openToAll ?? null;
  const configured = stateQuery.data?.configured ?? {};
  const profile = stateQuery.data?.currentProfile ?? "default";
  const profileDisplay = useProfileDisplayResolver();
  const displayProfile = profileDisplay.format(profile);
  const credentialsSaved = Boolean(configured.QQ_APP_ID?.isSet && configured.QQ_CLIENT_SECRET?.isSet);
  const savedGroupPolicy = (
    stateQuery.data?.qqGroupPolicy
    ?? configured.QQ_GROUP_POLICY?.value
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

  const platformInfo = localizeQqPlatform(messagingPlatformQuery.data);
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

  // 扫码接口出错时自动引导展开手动填写 AppID / AppSecret。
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
  const raw = messagingPlatformQuery.data;
  const problem = raw && raw.state !== "connected" && (raw.error_code || raw.error_message)
    ? explainQqFailure(raw.error_code, raw.error_message)
    : null;
  const showQr = !status || status === "pending";
  const progressMessage = onboarding.pollError
    ? `${textFromError(onboarding.pollError)}网络恢复后会自动继续，不用重新扫码。`
    : pollResult?.message ?? flow?.message ?? "用手机 QQ 扫码绑定官方机器人。二维码过期后可点击刷新。";
  const jumpToQr = () => qrAnchorRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  const start = () => {
    testPlatform.reset();
    setManualGuidedByError(false);
    void onboarding.start(() => window.requestAnimationFrame(jumpToQr));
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

  const diagnosticBundle = buildImDiagnosticBundle({
    platform: "qqbot",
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
      tabs={<ImPlatformTabs active="qqbot" />}
      rail={<Rail platform="qqbot" />}
      railLabel="QQ 接入诊断边栏"
    >
      <div className={s.wrap}>
        <main className={s.mainCol}>
          <Hero platform="qqbot" stateSub={`当前档案：${displayProfile}`} onPrimary={start} primaryBusy={busy} />
          <ActionFeedback busy={onboarding.beginning} error={onboarding.beginError ?? stateQuery.error} flow={showQr ? flow : null} status={status} onJump={jumpToQr} />
          <MetaStrip platform="qqbot" profile={profile} statusData={statusQuery.data} configured={configured} platformInfo={platformInfo} gatewayStart={gatewayStart} />
          {problem ? (
            <div className={s.actionFeedback} data-tone={problem.level === "error" ? "error" : "info"} role="status">
              <div>
                <b>{problem.title}</b>
                <span>{problem.detail}{problem.nextStep}</span>
              </div>
            </div>
          ) : null}
          <FlowSteps platform="qqbot" status={status} saved={saveState === "saved" && !notStarted} connected={platformInfo?.state === "connected" && !notStarted} />

          <div ref={qrAnchorRef} className={s.anchorBlock}>
            <SectionTitle num="[ STEP 01 ]" title="手机 QQ 扫码一键绑定机器人" meta="过期后点击刷新重新生成，密钥仅在本机内存解密" />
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
            <small className={s.scopeNote}>保存前会通过 QQ 开放平台两步无状态接口预检凭据与 IP 白名单；仅切换群聊开关时不触发外网预检。</small>
          </div>

          {credential ? (
            <div className={s.summaryLine}>
              QQ 机器人 · AppID {last(credential.appId)} · 密钥已自动隐藏（{credential.openId ? "扫码账号将自动加入允许列表" : "保存后请先私聊机器人发一句消息再点允许"}）
            </div>
          ) : null}
          {showQr && configured.QQ_APP_ID?.isSet ? (
            <small className={s.scopeNote}>换成另一个 QQ 机器人时，配置里的旧用户名单、允许所有人和默认通知对象会自动清空。</small>
          ) : null}
          {onboarding.scanHeld ? (
            <div className={s.summaryLine} role="status">
              扫码绑定的 QQ 机器人已就绪，还没有保存。当前使用的是你刚才手动填写的机器人。
              <button className={s.inlineBtn} type="button" onClick={() => void onboarding.save()}>改用扫码的机器人</button>
            </div>
          ) : null}
          <QrSaveFeedback
            save={current(onboarding.scanSave)}
            onRetry={() => void onboarding.save()}
            onRetryEnable={() => void onboarding.retryEnable("scan")}
            savingLabel="正在预检 QQ 凭据与网关权限、保存并启动…"
          />

          <div className={s.advancedPanel} data-open={showManual ? "true" : undefined}>
            <button className={s.advancedHeader} type="button" onClick={() => setShowManual((value) => !value)} aria-expanded={showManual}>
              <span>
                <b>已有 QQ 机器人？手动填写 AppID / AppSecret</b>
                <small>扫不了码、接口暂时不可用，或已在 QQ 开放平台（q.qq.com）创建机器人时使用。</small>
              </span>
              <em>{showManual ? "收起" : "展开"}</em>
            </button>
            {showManual ? (
              <div className={s.advancedBody}>
                {manualGuidedByError ? (
                  <div className={s.advancedHint} role="status">
                    <b>扫码绑定暂时不可用，已为你展开手动填写</b>
                    <span>可前往 QQ 开放平台（q.qq.com）复制机器人的 AppID 和 AppSecret 填入下方，保存前会自动完成两步无状态预检。</span>
                  </div>
                ) : null}
                <div className={s.advancedHint}>
                  <b>QQ 开放平台配置避坑提示（3 条）</b>
                  <span>
                    1）在「开发管理 → IP 白名单」配置当前出口公网 IP，否则预检或连接会返回鉴权/403 失败；
                    2）未正式发布前，请在沙箱配置中添加测试 QQ 号和测试群（避免 4914）；
                    3）在能力配置中开通私聊与群聊 <code>@</code> 事件权限（避免 4014）。
                  </span>
                  <div>
                    <button className={s.inlineBtn} type="button" onClick={() => openExternal(QQ_OPEN_PLATFORM_URL)}>
                      打开 QQ 开放平台（q.qq.com）
                    </button>
                  </div>
                </div>
                <Field label="AppID" desc="在 QQ 开放平台「开发管理 → 开发设置」里复制。" meta="QQ_APP_ID">
                  <input value={appId} onChange={(e) => setAppId(e.target.value)} placeholder={last(configured.QQ_APP_ID)} autoComplete="off" spellCheck={false} />
                </Field>
                <Field label="AppSecret" desc="敏感信息，只保存在当前档案，预检与日志中均不露出明文。" meta="QQ_CLIENT_SECRET">
                  <input type="password" value={appSecret} onChange={(e) => setAppSecret(e.target.value)} placeholder={last(configured.QQ_CLIENT_SECRET)} autoComplete="off" />
                </Field>
                <div className={s.advancedHint}>
                  <b>保存前两步无状态 HTTP 预检</b>
                  <span>点击“验证并保存”会先校验 AppID/AppSecret 换取访问令牌并请求 <code>/gateway</code> 确认网关权限，校验失败绝不修改 <code>.env</code> 也不会重启网关。</span>
                </div>
                <div className={s.sectionActions}>
                  <button className={`${s.btn} ${s.primary}`} type="button" onClick={saveManual} disabled={busy || !appId.trim() || !appSecret.trim()}>
                    <ChatSaveIcon size={16} />验证并保存
                  </button>
                </div>
                <QrSaveFeedback
                  save={current(onboarding.manualSave)}
                  onRetryEnable={() => void onboarding.retryEnable("manual")}
                  savingLabel="正在预检 QQ 凭据与网关权限、保存并启动…"
                />
              </div>
            ) : null}
          </div>

          <SectionTitle
            num="[ STEP 02 ]"
            title="谁可以用"
            meta={openToAll === null ? (stateQuery.data ? "以内核设置为准" : "正在读取") : openToAll ? "现在所有人都能用" : "扫码人直接可用，其他人由你逐个允许"}
          />
          {stateQuery.data && openToAll !== false ? (
            <PlatformOpenNotice platformLabel="QQ" unsure={openToAll === null} gatewayStart={gatewayStart} />
          ) : null}
          <div className={s.identityNote}>
            <b>扫码自动放行本人，陌生人需配对审批</b>
            <span>扫码绑定会自动把你的 QQ 加入允许列表，其他人私聊会出现在下方由你点允许；手填配置请先给机器人发一句消息再点允许。</span>
          </div>
          <PairingRequests platform="qqbot" platformLabel="QQ" />

          <section className={s.section}>
            <label className={s.checkToggle}>
              <input
                type="checkbox"
                checked={groupOpen}
                disabled={busy || !stateQuery.data}
                onChange={(e) => toggleGroupChat(e.target.checked)}
              />
              <span>
                <b>允许在 QQ 群聊中 <code>@机器人</code></b>
                {" "}（开启后写入 <code>QQ_GROUP_POLICY=open</code>；关闭时默认保持安全策略 <code>pairing</code>。请确认已在 QQ 开放平台开通群聊 <code>@</code> 事件权限并将测试群加入沙箱。）
              </span>
            </label>
            <QrSaveFeedback
              save={current(onboarding.settingsSave)}
              onRetry={() => void onboarding.saveSettings({ QQ_GROUP_POLICY: effectiveGroupPolicy })}
              savingLabel="正在保存群聊设置并重启网关…"
            />
          </section>
          <HomeChannelCard platform="qqbot" platformLabel="QQ" />

          <SectionTitle num="[ STEP 03 ]" title="测试连接与使用说明" meta="免公网 IP 纯出站长连接、自动降级纯文本与沙箱说明" />
          <QqUsageNotes groupOpen={groupOpen} />
          <MessagingTestGuide
            result={result}
            platform={platformInfo}
            platformLoading={messagingPlatformQuery.isLoading}
            testResult={testResult}
            testError={testPlatform.error}
            testPending={testPlatform.isPending}
            onTest={() => testPlatform.mutate()}
            platformLabel="QQ"
            readyCopy="已经保存并启动。平台状态变成“已连接”后，在 QQ 里私聊机器人发一句“你好”即可开始对话。"
            notReadyCopy={notStarted
              ? "已经保存，但没有启动成功，原因见上面的保存结果。"
              : platformInfo?.state === "connected"
                ? "QQ 机器人已连接，去 QQ 里私聊机器人发一句“你好”。"
                : "先完成扫码或手动填写并保存，再回来看连接状态。"}
          />
          <DiagnosticAssistant bundle={diagnosticBundle} onAskHermes={askHermesToDiagnose} asking={diagnosticPending} askError={diagnosticError} />
          <DisconnectPlatformSection
            platform="qqbot"
            platformLabel="QQ"
            platformInfo={messagingPlatformQuery.data}
            hasSavedCredentials={credentialsSaved}
            onDisconnected={() => {
              clearQqSession(null);
              setAppId("");
              setAppSecret("");
              setGroupDraft(null);
              testPlatform.reset();
            }}
          />
        </main>
      </div>
    </SectionShell>
  );
}
