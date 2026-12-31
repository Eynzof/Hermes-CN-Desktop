import { Link } from "react-router-dom";
import {
  ChatEditIcon,
  ChatSaveIcon,
  NavExternalIcon,
  SysFailIcon,
  SysSuccessIcon,
  SysWarnIcon,
  UiEyeIcon,
  UiEyeOffIcon,
} from "@hermes/icons";
import { SegmentedControl } from "@hermes/shared-ui";
import { Collapsible } from "@/components/ui/collapsible";
import { useHomeChannelConnectionScope } from "@/hooks/use-home-channel";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { SectionShell } from "../section-shell";
import s from "../im-onboarding.module.css";
import { AccessControlCard } from "./access-control-card";
import { ConnectionDetailsDrawer } from "./connection-details-drawer";
import { TelegramConsoleGuide } from "./console-guides";
import { GatewayKeepaliveCard, GatewayReadyStrip } from "./gateway-keepalive-card";
import { ImHeroBand } from "./im-hero-band";
import { PlatformEnhancementsCard } from "./platform-enhancements-card";
import { ImPlatformTabs } from "./platform-tabs";
import { HomeChannelCard } from "./shared";
import {
  localizeTelegramPlatform,
  localizeTelegramTest,
  SETUP_POLICY_OPTIONS,
  useTelegramController,
  type TelegramNoticeState,
} from "./use-telegram-controller";

export { localizeTelegramPlatform, localizeTelegramTest };

function NoticeStrip({ notice }: { notice: TelegramNoticeState | null }) {
  if (!notice) return null;
  return (
    <div className={s.inlineNotice} data-tone={notice.tone} role={notice.tone === "error" ? "alert" : "status"}>
      {notice.tone === "ok" ? <SysSuccessIcon size={16} aria-hidden="true" /> : null}
      {notice.tone === "warn" ? <SysWarnIcon size={16} aria-hidden="true" /> : null}
      {notice.tone === "error" ? <SysFailIcon size={16} aria-hidden="true" /> : null}
      <span>{notice.text}</span>
    </div>
  );
}

export function TelegramRoute() {
  const activeProfile = useActiveProfileName();
  const connectionScope = useHomeChannelConnectionScope();
  return <TelegramRouteInner key={`${activeProfile}::${connectionScope}`} activeProfile={activeProfile} />;
}

function TelegramRouteInner({ activeProfile }: { activeProfile: string }) {
  const ctrl = useTelegramController(activeProfile);

  const renderCredentialsForm = (idPrefix: string) => (
    <div className={s.anchorBlock}>
      <div className={s.field}>
        <label className={s.fieldLabel} htmlFor={`${idPrefix}-telegram-bot-token`}>
          <b>Bot Token（必填）</b>
          <small>从 @BotFather 获取的机器人令牌，仅保存在当前档案中。</small>
        </label>
        <div className={s.fieldControl}>
          <div className={s.inputWithAction}>
            <input
              id={`${idPrefix}-telegram-bot-token`}
              type={ctrl.showToken ? "text" : "password"}
              value={ctrl.botToken}
              disabled={ctrl.isRemote || ctrl.savingCredentials}
              onChange={(event) => {
                ctrl.setBotToken(event.target.value);
                if (ctrl.credentialFeedback?.tone === "error") ctrl.setCredentialFeedback(null);
              }}
              placeholder={
                ctrl.savedTokenSet
                  ? ctrl.savedTokenPreview.startsWith("已保存")
                    ? `${ctrl.savedTokenPreview}（留空保持不变）`
                    : `已保存 ${ctrl.savedTokenPreview}（留空保持不变）`
                  : "粘贴从 @BotFather 获取的 Bot Token"
              }
              autoComplete="off"
              spellCheck={false}
            />
            <button
              type="button"
              className={s.btn}
              aria-label={ctrl.showToken ? "隐藏 Bot Token" : "显示 Bot Token"}
              onClick={() => ctrl.setShowToken((prev) => !prev)}
            >
              {ctrl.showToken ? <UiEyeOffIcon size={12} aria-hidden="true" /> : <UiEyeIcon size={12} aria-hidden="true" />}
              <span>{ctrl.showToken ? "隐藏" : "显示"}</span>
            </button>
          </div>
        </div>
      </div>

      <div className={s.field}>
        <label className={s.fieldLabel} htmlFor={`${idPrefix}-telegram-proxy`}>
          <b>专属代理（选填）</b>
          <small>留空默认沿用「网络代理」全局设置，支持 http/https/socks5。</small>
        </label>
        <div className={s.fieldControl}>
          <div className={s.inputWithAction}>
            <input
              id={`${idPrefix}-telegram-proxy`}
              type="text"
              value={ctrl.effectiveProxyInput}
              disabled={ctrl.isRemote || ctrl.savingCredentials}
              onChange={(event) => {
                ctrl.setProxyInput(event.target.value);
                ctrl.setProxyTouched(true);
                if (ctrl.credentialFeedback?.tone === "error") ctrl.setCredentialFeedback(null);
              }}
              placeholder={
                ctrl.savedProxySet && !ctrl.savedProxyPlain
                  ? "已设置专属代理（留空保持不变，右侧可清除）"
                  : "留空默认沿用「网络代理」全局设置，支持 http/https/socks5"
              }
              autoComplete="off"
              spellCheck={false}
            />
            {ctrl.savedProxySet ? (
              <button
                type="button"
                className={s.btn}
                disabled={ctrl.isRemote || ctrl.savingCredentials}
                onClick={() => void ctrl.handleClearProxy()}
              >
                清除专属代理
              </button>
            ) : null}
          </div>
          <div className={s.fieldSubRow}>
            <span className={s.scopeNote}>
              {ctrl.savedProxySet ? `当前已配置：${ctrl.savedProxyPreview}` : "未配置专属代理时将自动沿用全局代理。"}
            </span>
            <Link className={s.linkText} to="/connection#network-proxy">
              <span>前往网络代理设置</span>
              <NavExternalIcon size={12} aria-hidden="true" />
            </Link>
          </div>
        </div>
      </div>

      {!ctrl.connectedView ? (
        <div className={s.inlinePolicyRow}>
          <span className={s.inlinePolicyLabel}>接入后谁可以私聊</span>
          <SegmentedControl
            ariaLabel="接入后谁可以私聊"
            size="sm"
            value={ctrl.setupPolicy}
            options={SETUP_POLICY_OPTIONS}
            onValueChange={(next) => {
              if (!ctrl.isRemote) ctrl.setSetupPolicy(next);
            }}
          />
        </div>
      ) : null}

      {!ctrl.connectedView && ctrl.setupPolicy === "allowlist" ? (
        <div className={s.field}>
          <label className={s.fieldLabel} htmlFor={`${idPrefix}-telegram-setup-allowed-users`}>
            <b>允许的 Telegram 用户 ID</b>
            <small>填写纯数字用户 ID，多个用英文逗号分隔。</small>
          </label>
          <div className={s.fieldControl}>
            <input
              id={`${idPrefix}-telegram-setup-allowed-users`}
              type="text"
              value={ctrl.setupAllowedUsers}
              disabled={ctrl.isRemote || ctrl.savingCredentials}
              onChange={(event) => ctrl.setSetupAllowedUsers(event.target.value)}
              placeholder="例如 123456789,987654321"
              autoComplete="off"
              spellCheck={false}
            />
          </div>
        </div>
      ) : null}

      {!ctrl.connectedView && ctrl.setupPolicy === "open" ? (
        <div className={s.errorBox} role="alert">
          <SysFailIcon size={16} aria-hidden="true" />
          <div>
            <b>已选择开放所有私聊</b>
            <span>任何找到该机器人的 Telegram 账号都能直接对话，不建议长期开放。</span>
          </div>
        </div>
      ) : null}

      <div className={s.sectionActions}>
        <button
          type="button"
          className={`${s.btn} ${s.primary}`}
          disabled={ctrl.isRemote || ctrl.savingCredentials}
          onClick={() => void ctrl.handleSaveCredentials()}
        >
          <ChatSaveIcon size={16} aria-hidden="true" />
          <span>{ctrl.savingCredentials ? "正在保存…" : ctrl.connectedView ? "保存并更新配置" : "保存并启用"}</span>
        </button>
      </div>

      <NoticeStrip notice={ctrl.credentialFeedback} />
    </div>
  );

  return (
    <SectionShell
      title="消息接入"
      sub="在聊天工具中随时与 Hermes 对话"
      tabs={<ImPlatformTabs active="telegram" profileLabel={ctrl.displayProfile} />}
    >
      <div className={s.wrap}>
        <main className={s.mainCol}>
          <ImHeroBand
            platform="telegram"
            connectedView={ctrl.connectedView}
            subtitle={
              ctrl.connectedView
                ? `Telegram Bot · 长轮询出站连接 · Token ${ctrl.savedTokenPreview}`
                : "粘贴从 @BotFather 获取的 Bot Token 即可接入，无需公网域名或回调地址。"
            }
            setupSteps={["填写 Bot Token", "验证并对话"]}
            setupActiveStep={ctrl.savedTokenSet ? 2 : 1}
            platformInfo={ctrl.platformInfo}
            statusData={ctrl.statusData}
            hasSavedCredentials={ctrl.hasSavedCredentials}
            problem={ctrl.problem}
            testResult={ctrl.testResult}
            testError={ctrl.testPlatform.error}
            testPending={ctrl.testPlatform.isPending}
            onTest={() => ctrl.testPlatform.mutate()}
            secondaryAction={
              ctrl.connectedView ? (
                <button
                  type="button"
                  className={ctrl.editOpen ? `${s.btn} ${s.btnActive}` : s.btn}
                  disabled={ctrl.isRemote}
                  aria-expanded={ctrl.editOpen}
                  onClick={() => ctrl.setEditOpen((prev) => !prev)}
                >
                  <ChatEditIcon size={12} aria-hidden="true" />
                  <span>{ctrl.editOpen ? "收起凭据设置" : "修改凭据与代理"}</span>
                </button>
              ) : null
            }
            gatewayStart={ctrl.gatewayStart}
          />

          {!ctrl.connectedView ? (
            <>
              <section className={s.card} aria-label="Telegram 接入配置">
                <div className={s.cardHead}>
                  <div className={s.cardHeadCopy}>
                    <h2 className={s.cardTitle}>粘贴 Bot Token 接入 Telegram</h2>
                    <p className={s.cardSub}>
                      支持私聊、群组与话题讨论；如需代理访问，可留空沿用全局网络代理或单独填写专属代理。
                    </p>
                  </div>
                </div>
                {renderCredentialsForm("setup")}
              </section>
              <TelegramConsoleGuide />
              <GatewayReadyStrip platform="telegram" gatewayRunning={ctrl.statusData?.gateway_running} />
              {ctrl.hasSavedCredentials || Boolean(ctrl.problem) ? (
                <ConnectionDetailsDrawer
                  platform="telegram"
                  platformLabel="Telegram"
                  summaryLabel="连接详情、排障日志与清除旧凭证"
                  summaryRows={[
                    { label: "Bot Token", value: ctrl.savedTokenPreview },
                    { label: "网络代理", value: ctrl.savedProxyPreview },
                    { label: "连接方式", value: "出站长轮询" },
                  ]}
                  diagnosticBundle={ctrl.diagnosticBundle}
                  onAskHermes={ctrl.askHermesToDiagnose}
                  askingHermes={ctrl.diagnosticPending}
                  askError={ctrl.diagnosticError}
                  platformInfo={ctrl.rawPlatform}
                  hasSavedCredentials={ctrl.hasSavedCredentials}
                  onDisconnected={ctrl.handleDisconnected}
                />
              ) : null}
            </>
          ) : (
            <>
              <Collapsible open={ctrl.editOpen}>
                <section className={s.card} aria-label="修改 Telegram 凭据与代理">
                  <div className={s.cardHead}>
                    <div className={s.cardHeadCopy}>
                      <h2 className={s.cardTitle}>更新 Bot Token 或专属代理</h2>
                      <p className={s.cardSub}>
                        留空 Bot Token 可仅修改代理设置；保存后将同步到当前档案「{ctrl.displayProfile}」。
                      </p>
                    </div>
                  </div>
                  {renderCredentialsForm("edit")}
                </section>
              </Collapsible>

              <GatewayKeepaliveCard platform="telegram" />

              <div className={s.twoColRow}>
                <HomeChannelCard platform="telegram" platformLabel="Telegram" />
                <AccessControlCard
                  platform="telegram"
                  editablePolicy={{
                    value: ctrl.effectiveDmPolicy,
                    onChange: (next) => {
                      ctrl.setPolicyDraft(next);
                      ctrl.setPolicyFeedback(null);
                    },
                    dirty: ctrl.policyDirty,
                    canSave: ctrl.allowlistError === null,
                    busy: ctrl.savingPolicy,
                    saveLabel: ctrl.savingPolicy ? "保存中…" : "保存访问设置",
                    onSave: () => void ctrl.handleSavePolicy(),
                    onReset: () => {
                      ctrl.setPolicyDraft(null);
                      ctrl.setAllowedUsersDraft(null);
                      ctrl.setPolicyFeedback(null);
                    },
                    allowlistSummary: ctrl.savedAllowedUsers ? `白名单（${ctrl.savedAllowedUsers}）` : null,
                    allowedUsersInput: ctrl.effectiveAllowedUsers,
                    onAllowedUsersChange: (next) => {
                      ctrl.setAllowedUsersDraft(next);
                      ctrl.setPolicyFeedback(null);
                    },
                    allowlistPlaceholder: "123456789,987654321",
                    allowlistHint: "输入纯数字 Telegram 用户 ID，多个用英文逗号分隔；留空并保存可清空名单。",
                    allowlistError: ctrl.allowlistError,
                  }}
                  groupChat={{
                    supported: true,
                    enabled: ctrl.effectiveRequireMention,
                    disabled: ctrl.isRemote || ctrl.savingMention,
                    onToggle: (checked) => void ctrl.handleToggleRequireMention(checked),
                    title: "群聊仅在 @机器人 时回复",
                    ariaLabel: "群聊仅在 @机器人 时回复",
                    description: "开启后在群组中仅响应 @机器人 或回复机器人的消息，避免打扰日常群聊。",
                    feedback: <NoticeStrip notice={ctrl.mentionFeedback} />,
                  }}
                  footerFeedback={
                    <>
                      {ctrl.showAllowAllEnvWarning ? (
                        <div className={s.repairBanner} data-tone="warn" role="status">
                          <div className={s.repairCopy}>
                            <b>检测到旧环境变量 TELEGRAM_ALLOW_ALL_USERS</b>
                            <span>其值已脱敏，若曾设为 true 可能会放行所有私聊。点击清除可确保严格按当前策略生效。</span>
                          </div>
                          <button
                            type="button"
                            className={`${s.btn} ${s.btnSm}`}
                            disabled={ctrl.isRemote || ctrl.savingPolicy}
                            onClick={() => void ctrl.handleClearAllowAllEnv()}
                          >
                            清除旧开放标记
                          </button>
                        </div>
                      ) : null}
                      <NoticeStrip notice={ctrl.policyFeedback} />
                    </>
                  }
                />
              </div>

              <PlatformEnhancementsCard platform="telegram" gatewayStart={ctrl.gatewayStart} />

              <ConnectionDetailsDrawer
                platform="telegram"
                platformLabel="Telegram"
                summaryLabel="连接详情、凭据与代理设置、@BotFather 指引与排障日志"
                open={ctrl.detailsOpen}
                onOpenChange={ctrl.setDetailsOpen}
                summaryRows={[
                  { label: "Bot Token", value: ctrl.savedTokenPreview },
                  { label: "网络代理", value: ctrl.savedProxyPreview },
                  { label: "私聊策略", value: ctrl.dmPolicySummary },
                  { label: "群聊模式", value: ctrl.groupModeSummary },
                  { label: "连接方式", value: "出站长轮询" },
                ]}
                manualSection={renderCredentialsForm("drawer")}
                consoleSection={<TelegramConsoleGuide />}
                diagnosticBundle={ctrl.diagnosticBundle}
                onAskHermes={ctrl.askHermesToDiagnose}
                askingHermes={ctrl.diagnosticPending}
                askError={ctrl.diagnosticError}
                platformInfo={ctrl.rawPlatform}
                hasSavedCredentials={ctrl.hasSavedCredentials}
                onDisconnected={ctrl.handleDisconnected}
              />
            </>
          )}
        </main>
      </div>
    </SectionShell>
  );
}
