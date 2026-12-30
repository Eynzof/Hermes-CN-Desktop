import { useCallback, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ChatSaveIcon, NavExternalIcon, SysFailIcon } from "@hermes/icons";
import { Collapsible } from "@/components/ui/collapsible";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { SectionShell } from "../section-shell";
import s from "../im-onboarding.module.css";
import { AccessControlCard, normalizeEditableDmPolicy } from "./access-control-card";
import { ConnectionDetailsDrawer } from "./connection-details-drawer";
import { FeishuConsoleGuide } from "./console-guides";
import { GatewayKeepaliveCard, GatewayReadyStrip } from "./gateway-keepalive-card";
import { ImHeroBand } from "./im-hero-band";
import { PlatformEnhancementsCard } from "./platform-enhancements-card";
import { ImPlatformTabs } from "./platform-tabs";
import { SetupQrCard } from "./setup-qr-card";
import {
  ApplyResult,
  FEISHU_GROUP_SCOPE,
  Field,
  HomeChannelCard,
  last,
  textFromError,
} from "./shared";
import { useFeishuController } from "./use-feishu-controller";

const SETUP_POLICY_OPTIONS = [
  { value: "scanned", label: "仅限扫码本人（默认）" },
  { value: "pairing", label: "陌生人先申请我批准" },
  { value: "open", label: "所有私聊可用" },
] as const;

const SETUP_POLICY_OPTIONS_WITH_ALLOWLIST = [
  { value: "scanned", label: "仅限扫码本人" },
  { value: "pairing", label: "需我批准" },
  { value: "allowlist", label: "仅限名单" },
  { value: "open", label: "所有私聊" },
] as const;

const SETUP_POLICY_OPTIONS_NO_OPEN_ID = [
  { value: "pairing", label: "需我批准" },
  { value: "allowlist", label: "仅限名单" },
  { value: "open", label: "所有私聊" },
] as const;

export function FeishuScanSaveAction({
  ready,
  busy,
  onSave,
  hasSavedCredentials = false,
}: {
  ready: boolean;
  busy: boolean;
  onSave: () => void;
  hasSavedCredentials?: boolean;
}) {
  return (
    <div className={s.sectionActions}>
      <button
        type="button"
        className={`${s.btn} ${s.primary}`}
        onClick={onSave}
        disabled={busy || !ready}
        aria-describedby={ready ? undefined : "feishu-scan-save-hint"}
      >
        <ChatSaveIcon size={16} aria-hidden="true" />
        <span>{hasSavedCredentials ? "保存设置并重启网关" : "保存并启动网关"}</span>
      </button>
      {!ready ? (
        <small id="feishu-scan-save-hint" className={s.scopeNote}>
          {hasSavedCredentials
            ? "请先补全访问策略（例如填写至少一个允许成员），再保存设置。"
            : "请先完成扫码确认并设置访问策略，再保存新连接。"}
        </small>
      ) : null}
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
  const ctrl = useFeishuController(onObservedHome);
  const {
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
    includeScannedOpenId,
    setIncludeScannedOpenId,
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
    resetPolicyDrafts,
  } = ctrl;

  const enableErrorBanner = enableError ? (
    <div className={s.errorBox} role="alert" data-testid="feishu-enable-error">
      <SysFailIcon size={16} aria-hidden="true" />
      <span>飞书凭据已保存，但重新启用平台失败：{enableError.message}</span>
      <button
        className={s.inlineBtn}
        type="button"
        onClick={() => void retryEnable()}
        disabled={busy}
      >
        重试启用
      </button>
    </div>
  ) : null;

  const qrCard = (
    <SetupQrCard
      title="用手机飞书扫一扫"
      status={status}
      statusMessage={pollResult?.message ?? flow?.message}
      qrData={pollResult?.qrScanData ?? flow?.qrScanData}
      qrUrl={pollResult?.qrUrl ?? flow?.qrUrl}
      qrCaption={flow ? `每 ${flow.intervalSeconds} 秒自动检查一次` : "约 5 分钟有效，过期可刷新"}
      bullets={[
        "扫码后会自动为你创建飞书机器人并保存凭据，无需手动复制 App ID 或密钥。",
        "默认使用出站长连接，不需要公网服务器、域名或内网穿透。",
        <>
          扫码完成后会自动把你本人设为默认主通道（<code>/sethome</code>），用于接收定时任务与通知。
        </>,
      ]}
      policySelector={
        connectedView
          ? undefined
          : {
              label: "接入后谁可以私聊",
              value: canApplyQr ? dmPolicy : setupPolicyChoice,
              options: canApplyQr
                ? scannedOpenId
                  ? SETUP_POLICY_OPTIONS_WITH_ALLOWLIST
                  : SETUP_POLICY_OPTIONS_NO_OPEN_ID
                : SETUP_POLICY_OPTIONS,
              onChange: (next) => {
                if (next === "scanned" || next === "pairing" || next === "open") {
                  setSetupPolicyChoice(next);
                }
                if (canApplyQr) setDmPolicy(next as "scanned" | "pairing" | "allowlist" | "open");
              },
            }
      }
      onStart={start}
      startBusy={begin.isPending}
      onPollOnce={pollOnce}
      polling={qrPollActive}
      pollBusy={poll.isPending}
      manualLabel={connectedView ? undefined : "已有飞书应用？手动填写凭证"}
      manualPanel={
        connectedView ? undefined : (
          <div className={s.advancedHint}>
            <b>已有企业飞书应用、Lark 国际版或需要 Webhook 回调？</b>
            <span>
              可前往「环境变量与密钥」手动填写 <code>FEISHU_APP_ID</code>、
              <code>FEISHU_APP_SECRET</code> 等配置，保存后重启网关即可生效。
            </span>
            <div>
              <Link className={s.linkText} to="/env-vars">
                <span>前往环境变量设置</span>
                <NavExternalIcon size={12} aria-hidden="true" />
              </Link>
            </div>
          </div>
        )
      }
      footerSlot={
        <>
          {credential ? (
            <div className={s.summaryLine}>
              <span>
                扫码结果：应用 ID {last(credential.appId)} · 应用密钥 {last(credential.appSecret)} · 机器人{" "}
                {credential.botName ?? "飞书机器人"}
              </span>
            </div>
          ) : null}
          {!connectedView && canApplyQr && dmPolicy === "allowlist" ? (
            <div className={s.anchorBlock}>
              {scannedOpenId ? (
                <label className={s.checkToggle}>
                  <input
                    type="checkbox"
                    checked={includeScannedOpenId}
                    onChange={(e) => setIncludeScannedOpenId(e.target.checked)}
                  />
                  <span>
                    同时加入本次扫码用户 <code>{last(scannedOpenId)}</code>
                  </span>
                </label>
              ) : null}
              <Field
                label="指定允许成员 ID"
                desc={
                  scannedOpenId
                    ? "输入飞书用户 open_id，多个用英文逗号分隔。"
                    : "本次扫码未返回个人 open_id，请填写至少一个允许的飞书用户 ID，或切换上方策略。"
                }
                meta="FEISHU_ALLOWED_USERS"
              >
                <input
                  value={allowedUsers}
                  onChange={(e) => setAllowedUsers(e.target.value)}
                  placeholder="ou_xxx,ou_yyy"
                  autoComplete="off"
                  spellCheck={false}
                />
              </Field>
            </div>
          ) : null}
          {canApplyQr || !connectedView ? (
            <FeishuScanSaveAction
              ready={(canApplyQr || canApplySaved) && allowPolicyReady}
              busy={busy}
              onSave={save}
              hasSavedCredentials={useSavedCredentials}
            />
          ) : null}
          <ApplyResult result={result} />
        </>
      }
    />
  );

  return (
    <SectionShell
      title="消息接入"
      sub="在聊天工具中随时与 Hermes 对话"
      tabs={<ImPlatformTabs active="feishu" profileLabel={displayProfile} />}
    >
      <div className={s.wrap}>
        <main className={s.mainCol}>
          <ImHeroBand
            platform="feishu"
            connectedView={connectedView}
            subtitle={
              connectedView
                ? `${credential?.botName ?? "飞书机器人"} · ${modeLabel} · ${domainLabel}`
                : "用手机飞书扫码创建专属机器人，再到飞书后台确认一次权限并发布，即可随时对话。"
            }
            setupSteps={["扫码绑定", "发布权限并启用"]}
            setupActiveStep={canApplyQr ? 2 : 1}
            platformInfo={effectivePlatformInfo}
            statusData={statusQuery.data}
            hasSavedCredentials={canApplySaved}
            problem={problem}
            testResult={testPlatform.data}
            testError={testPlatform.error}
            testPending={testPlatform.isPending}
            onTest={() => testPlatform.mutate()}
            rescanOpen={rescanOpen || (Boolean(flow) && consumedFlowId !== flow?.flowId)}
            onOpenRescan={() => setRescanOpen(true)}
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
            extraBanner={enableErrorBanner}
          />

          {!connectedView ? (
            <>
              {qrCard}
              <FeishuConsoleGuide groupEnabled={groupEnabled} />
              <GatewayReadyStrip
                platform="feishu"
                gatewayRunning={statusQuery.data?.gateway_running}
              />
              {canApplySaved || Boolean(problem) ? (
                <ConnectionDetailsDrawer
                  platform="feishu"
                  platformLabel="飞书"
                  summaryLabel="连接详情、排障日志与清除旧凭证"
                  summaryRows={[
                    { label: "应用 ID", value: last(configured.FEISHU_APP_ID) },
                    { label: "连接方式", value: modeLabel },
                    { label: "服务区域", value: domainLabel },
                  ]}
                  diagnosticBundle={diagnosticBundle}
                  onAskHermes={askHermesToDiagnose}
                  askingHermes={diagnosticPending}
                  askError={diagnosticError}
                  platformInfo={effectivePlatformInfo}
                  hasSavedCredentials={canApplySaved}
                  onDisconnected={resetOnDisconnect}
                />
              ) : null}
            </>
          ) : (
            <>
              <Collapsible open={rescanOpen || (Boolean(flow) && consumedFlowId !== flow?.flowId)}>
                <div className={s.anchorBlock}>{qrCard}</div>
              </Collapsible>

              <GatewayKeepaliveCard platform="feishu" />

              <div className={s.twoColRow}>
                <HomeChannelCard platform="feishu" platformLabel="飞书" />

                <AccessControlCard
                  platform="feishu"
                  editablePolicy={{
                    value: normalizeEditableDmPolicy(dmPolicy),
                    onChange: (next) => setDmPolicy(next),
                    dirty: policyDirty,
                    canSave: (canApplyQr || canApplySaved) && allowPolicyReady,
                    busy,
                    saveLabel: "保存设置并重启网关",
                    onSave: save,
                    onReset: resetPolicyDrafts,
                    allowlistSummary: configured.FEISHU_ALLOWED_USERS?.isSet
                      ? `白名单（${last(configured.FEISHU_ALLOWED_USERS)}）`
                      : null,
                    allowedUsersInput: allowedUsers,
                    onAllowedUsersChange: (next) => {
                      setAllowedUsers(next);
                      if (next.trim() && dmPolicy !== "allowlist") {
                        setDmPolicy("allowlist");
                      }
                    },
                    allowlistPlaceholder: "ou_xxx,ou_yyy",
                    allowlistHint: "输入飞书用户 open_id，多个用英文逗号分隔；留空则保留当前已保存名单。",
                    allowlistExtra: scannedOpenId ? (
                      <label className={s.checkToggle}>
                        <input
                          type="checkbox"
                          checked={includeScannedOpenId}
                          onChange={(e) => setIncludeScannedOpenId(e.target.checked)}
                        />
                        <span>
                          同时加入本次扫码用户 <code>{last(scannedOpenId)}</code>
                        </span>
                      </label>
                    ) : undefined,
                  }}
                  groupChat={{
                    supported: true,
                    enabled: groupEnabled,
                    disabled: busy || !stateQuery.data,
                    onToggle: (checked) => {
                      if (!stateQuery.data) return;
                      setGroupDraft({ home: stateQuery.data.hermesHome, enabled: checked });
                    },
                    description: "群里仅回复被 @ 的消息，需确保飞书后台已开通群聊权限。",
                    ariaLabel: "允许在群聊中 @机器人",
                  }}
                  footerFeedback={
                    <>
                      {!rescanOpen && !flow ? <ApplyResult result={result} /> : null}
                      {groupEnabled && groupDraft ? (
                        <small className={s.scopeNote}>
                          开启群聊需在飞书后台同步勾选 <code>{FEISHU_GROUP_SCOPE}</code> 并发布版本。
                        </small>
                      ) : null}
                    </>
                  }
                />
              </div>

              <PlatformEnhancementsCard platform="feishu" gatewayStart={gatewayStart} />

              <ConnectionDetailsDrawer
                platform="feishu"
                platformLabel="飞书"
                summaryLabel="连接详情、飞书后台权限清单、手动更换凭据与排障日志"
                summaryRows={[
                  { label: "应用 ID", value: last(configured.FEISHU_APP_ID) },
                  { label: "应用密钥", value: last(configured.FEISHU_APP_SECRET) },
                  { label: "连接方式", value: modeLabel },
                  { label: "服务区域", value: domainLabel },
                ]}
                manualSection={
                  <div className={s.advancedHint}>
                    <b>手动更换飞书应用密钥、切换 Lark 国际版或 Webhook 回调</b>
                    <span>
                      可在「环境变量与密钥」直接编辑 <code>FEISHU_APP_ID</code> /{" "}
                      <code>FEISHU_APP_SECRET</code> 等项。
                    </span>
                    <div>
                      <Link className={s.linkText} to="/env-vars">
                        <span>打开环境变量设置</span>
                        <NavExternalIcon size={12} aria-hidden="true" />
                      </Link>
                    </div>
                  </div>
                }
                consoleSection={<FeishuConsoleGuide groupEnabled={groupEnabled} defaultExpanded />}
                diagnosticBundle={diagnosticBundle}
                onAskHermes={askHermesToDiagnose}
                askingHermes={diagnosticPending}
                askError={diagnosticError}
                platformInfo={effectivePlatformInfo}
                hasSavedCredentials={canApplySaved}
                onDisconnected={resetOnDisconnect}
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
