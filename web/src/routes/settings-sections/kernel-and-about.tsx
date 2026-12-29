import { canGiveFeedback } from "@/lib/feedback";
import { openFeedback } from "@/stores/feedback";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  AiGitBranchIcon,
  AiTerminalIcon,
  DocFolderOpenIcon,
  ImChatBubbleIcon,
  ImConnectIcon,
  ImGatewayIcon,
  ImNetworkIcon,
  ImRefreshIcon,
  ImResetIcon,
  NavExternalIcon,
  NavGuideIcon,
  SysActivityIcon,
  SysDebugIcon,
  SysShieldOkIcon,
  SysSuccessIcon,
  UiCommunityIcon,
  UiOrgIcon,
} from "@hermes/icons";
import { Button } from "@hermes/shared-ui";
import { useStatus } from "@/hooks/use-status";
import { useGatewayRestartAction } from "@/hooks/use-gateway-restart";
import { useRuntimeInfo } from "@/hooks/use-runtime-update";
import { useSoftwareUpdate } from "@/hooks/use-software-update";
import { useCommunityFeed } from "@/hooks/use-community-feed";
import { useAboutConfig } from "@/hooks/use-about-config";
import { redact, redactSummary } from "@/lib/debug-redact";
import { openExternalUrl } from "@/lib/external-links";
import { detectHostOS } from "@/lib/runtime";
import { versionLabel } from "@/lib/build-info";
import { showsUpdateIndicator, updateStatusLabel } from "@/lib/software-update";
import { platformStateLabel } from "@/lib/background-service";
import { gatewayRestartButtonLabel, gatewayRestartTitle } from "@/lib/gateway-restart";
import { CopyButton } from "@/components/ui/copy-button";
import { DiagnosticCopyButton } from "@/components/ui/diagnostic-copy-button";
import { HermesLogoMark } from "@/components/brand/hermes-logo-mark";
import { WandermindsMark } from "@/components/brand/wanderminds-mark";
import { SettingsHero } from "../settings-hero";
import { ManagedRuntimePanel } from "../managed-runtime-panel";
import s from "../settings.module.css";
import {
  ContactCopyLine,
  ContactField,
  DebugCard,
  ExternalLinkField,
  ExternalTextLink,
  RuntimeField,
  formatDateTime,
  kernelRuntimeTagLabel,
  runtimeModeLabel,
  runtimeSourceLabel,
  shortCommit,
  shortHash,
  type SettingsSectionProps,
} from "./shared";

function formatCommunityLinkText(text: string): string {
  const normalized = text.trim();
  if (/^(?:https?:\/\/)?github\.com\/Eynzof\/(?:hermes-agent-cn-desktop|Hermes-CN-Desktop)$/i.test(normalized)) {
    return "Eynzof/Hermes-CN-Desktop";
  }
  if (/^(?:https?:\/\/)?github\.com\/Eynzof\/(?:hermes-agent-cn|Hermes-CN-Core)$/i.test(normalized)) {
    return "Eynzof/Hermes-CN-Core";
  }
  return normalized.replace(/^(?:https?:\/\/)?github\.com\//i, "");
}

export function KernelSection({ showHeading = true }: SettingsSectionProps) {
  const statusQuery = useStatus();
  const runtimeInfo = useRuntimeInfo();
  const gatewayRestart = useGatewayRestartAction();
  const [runtimeMessage, setRuntimeMessage] = useState("");
  const [aboutMessage, setAboutMessage] = useState("");

  // Render and copy the same sanitized snapshot. Keep raw paths for native actions only.
  const renderer = typeof window !== "undefined" ? window.__HERMES_RUNTIME__ : undefined;
  const diagnostics = useMemo(() => redact({
    generatedAt: new Date().toISOString(),
    runtime: runtimeInfo.data ?? null,
    status: statusQuery.data ?? null,
    rendererRuntime: renderer ?? null,
    bridge: typeof window !== "undefined" ? {
      windowType: window.hermesDesktop?.windowType ?? null,
      hasRuntimeInfo: Boolean(window.hermesDesktop?.getRuntimeInfo),
      hasOpenWorkspacePath: Boolean(window.hermesDesktop?.openWorkspacePath),
    } : null,
  }), [runtimeInfo.data, renderer, statusQuery.data]);
  const { runtime: info, status, rendererRuntime } = diagnostics;
  const process = info?.process;
  const source = info?.source;
  const kernelRuntimeTag = kernelRuntimeTagLabel(info?.current);
  const isRemote = rendererRuntime?.connectionMode === "remote";
  const isLocalConnection = rendererRuntime?.connectionMode === "local";
  const isAttachedConnection = rendererRuntime?.connectionMode === "remote" || rendererRuntime?.connectionMode === "local";
  const attachedConnectionLabel = isRemote ? "远程 Hermes Agent" : "本机 Hermes Agent CLI";
  const hermesHomePath = status?.hermes_home;
  const hasRuntimeBridge = typeof window !== "undefined" && Boolean(window.hermesDesktop?.getRuntimeInfo);
  const refreshing = runtimeInfo.isFetching || statusQuery.isFetching;
  const runtimeInsideRoot = Boolean(
    info?.current?.executablePath &&
    info.runtimeRoot &&
    info.current.executablePath.startsWith(info.runtimeRoot),
  );
  const isolationOk = Boolean(
    info?.mode === "managed" &&
    runtimeInsideRoot &&
    process,
  );

  const handleRefreshAll = async () => {
    setAboutMessage("");
    await Promise.all([runtimeInfo.refetch(), statusQuery.refetch()]);
  };

  const handleOpenPath = async (path: string | undefined, label: string, setMessage = setRuntimeMessage) => {
    if (!path || !window.hermesDesktop?.openWorkspacePath) return;
    setRuntimeMessage("");
    setAboutMessage("");
    const result = await window.hermesDesktop.openWorkspacePath({ path });
    if (!result.ok) {
      setMessage(redactSummary(result.body || `打开${label}失败`));
    }
  };

  return (
    <div className={s.kernelSection}>
      {showHeading && <h2 className={s.heading}>内核</h2>}
      <SettingsHero
        ok={isAttachedConnection || isolationOk}
        icon={isRemote ? <ImNetworkIcon size={24} /> : isLocalConnection ? <ImConnectIcon size={24} /> : isolationOk ? <SysShieldOkIcon size={24} /> : <SysDebugIcon size={24} />}
        eyebrow="Hermes Agent 中文社区桌面版内核"
        title={isAttachedConnection ? `已连接${attachedConnectionLabel}` : isolationOk ? (process?.ownsProcess ? "内置内核正在运行" : "已连接到本机内核") : "正在读取内核状态…"}
        description={
          isAttachedConnection
            ? `桌面端正连接着${isRemote ? "远程 Hermes" : "本机上另一个 Hermes"}（${rendererRuntime?.dashboardApiBaseUrl ?? rendererRuntime?.apiBaseUrl ?? "目标地址"}），对话和配置都来自那里，内置内核暂未使用。可以在“连接与访问”中切回内置内核。`
            : isolationOk && process?.ownsProcess
              ? "正在使用桌面端自带的内核，由桌面端自动管理，数据都保存在桌面端自己的目录里。"
              : isolationOk
                ? "本机已有一个兼容的 Hermes 在运行，桌面端直接连接了它。内核文件仍在桌面端自己的目录里。"
                : "这里可以确认桌面端用的是自带的内核，而不是系统里装的其他 Hermes。"
        }
        badge={(
          <span className={s.statusBadge} data-on={isAttachedConnection || isolationOk}>
            {isRemote ? "远程" : isLocalConnection ? "本地" : info ? runtimeModeLabel(info.mode) : "读取中"}
          </span>
        )}
      >
        {!isAttachedConnection && kernelRuntimeTag && (
          <code className={s.aboutRuntimeTag} title="当前安装的内核版本（对应 Hermes-CN-Core 的发布标签）">
            {kernelRuntimeTag}
          </code>
        )}
      </SettingsHero>

      {!isAttachedConnection && process?.ownershipState === "managed-unknown" && (
        <div className={s.runtimeMessage} role="status">
          已连接后台内核，无法确认当前运行的版本。现有任务会继续运行。需要使用已安装的版本时，可在任务结束后选择“重启网关”。
        </div>
      )}
      {!isAttachedConnection && process?.ownershipState === "managed-stale" && (
        <div className={s.runtimeMessage} role="status">
          后台内核与已安装的版本或资源配置存在差异。请在任务结束后选择“重启网关”。
        </div>
      )}
      <ManagedRuntimePanel />

      <div className={s.debugActionBar}>
        <Button variant="outline" type="button" onClick={handleRefreshAll} loading={refreshing} leadingIcon={<ImRefreshIcon size={12} />}>
          刷新状态
        </Button>
        <DiagnosticCopyButton text={() => JSON.stringify(diagnostics, null, 2)} />
        <Button
          variant="outline"
          type="button"
          onClick={() => handleOpenPath(statusQuery.data?.hermes_home, "数据目录", setAboutMessage)}
          disabled={isRemote || !hermesHomePath || !window.hermesDesktop?.openWorkspacePath}
          title={isRemote ? "远程 Hermes 的数据目录不在这台电脑上" : undefined}
        >
          <DocFolderOpenIcon size={12} />
          打开数据目录
        </Button>
        <Button
          variant="outline"
          type="button"
          onClick={() => handleOpenPath(runtimeInfo.data?.runtimeRoot, "内核目录")}
          disabled={!info?.runtimeRoot || !window.hermesDesktop?.openWorkspacePath}
        >
          <DocFolderOpenIcon size={12} />
          打开内核目录
        </Button>
        <Button
          variant="solid"
          tone="accent"
          onClick={() => void gatewayRestart.restart()}
          disabled={gatewayRestart.locked || isAttachedConnection}
          title={isAttachedConnection ? "外部 Hermes 的网关由它自己管理" : redactSummary(gatewayRestartTitle(gatewayRestart.phase, gatewayRestart.message))}
          aria-busy={gatewayRestart.busy}
        >
          <ImResetIcon size={12} />
          {gatewayRestart.phase === "idle" ? "重启网关" : gatewayRestartButtonLabel(gatewayRestart.phase)}
        </Button>
      </div>
      {aboutMessage && <div className={s.runtimeMessage} data-tone="error">{aboutMessage}</div>}
      {gatewayRestart.message && (
        <div className={s.runtimeMessage} data-tone={gatewayRestart.phase === "error" ? "error" : "normal"}>
          {redactSummary(gatewayRestart.message)}
        </div>
      )}

      <div className={s.aboutDebugGrid}>
        <DebugCard icon={<ImGatewayIcon size={16} />} title="内核进程" sub="内核子进程与连接状态" wide>
          <div className={s.runtimeGrid}>
            <RuntimeField label="托管方式" value={process ? (process.ownershipState?.startsWith("managed-") ? "后台常驻" : process.ownsProcess ? "由桌面端启动" : info?.mode === "managed" ? "连接到已在运行的内置内核" : "复用外部进程") : "—"} />
            <RuntimeField label="PID" value={process?.pid ? String(process.pid) : "—"} mono />
            <RuntimeField label="API Origin" value={process?.apiBaseUrl ?? rendererRuntime?.apiBaseUrl ?? "Vite proxy / relative"} mono wide />
            <RuntimeField label="Gateway URL" value={process?.gatewayUrl ?? rendererRuntime?.gatewayUrl ?? "relative / dev proxy"} mono wide />
            <RuntimeField label="档案" value={process?.currentProfile ?? rendererRuntime?.currentProfile ?? "—"} />
            <RuntimeField label="Session Token" value={process?.sessionTokenPresent ? "已注入" : "未注入 / dev proxy"} />
            <RuntimeField
              label="桌面网关"
              value={process?.gatewayWsRelayActive ? "已连接" : "未连接"}
              title={
                process?.gatewayWsRelayActive
                  ? "桌面端通过 Rust 连接内核的 /api/ws"
                  : "当前没有活动的桌面网关连接"
              }
            />
            <RuntimeField label="Ownership" value={process?.ownershipState ?? "—"} mono />
            <RuntimeField label="Ownership Marker" value={process?.ownershipMarkerPath ?? "—"} mono wide />
            <RuntimeField label="HERMES_HOME" value={process?.hermesHome || hermesHomePath || "—"} mono wide />
          </div>
          {process?.commandLine && (
            <div className={s.commandBlock}>
              <div className={s.commandBlockHeader}>
                <span><AiTerminalIcon size={12} /> 启动命令</span>
                <CopyButton className={s.inlineCopyButton} text={process.commandLine}>复制</CopyButton>
              </div>
              <code>{process.commandLine}</code>
            </div>
          )}
        </DebugCard>

        <DebugCard icon={<SysShieldOkIcon size={16} />} title="内置内核" sub="当前内置的 hermes-agent-cn 版本" wide>
          {hasRuntimeBridge ? (
            <>
              <div className={s.runtimeGrid}>
                <RuntimeField label="内核完整版本" value={info?.current?.runtimeVersion ?? "未安装"} />
                <RuntimeField label="Hermes Agent 版本" value={info?.current?.kernelVersion ?? "—"} />
                <RuntimeField label="内核修订" value={info?.current ? `${info.current.runtimeFlavor}.${info.current.runtimeRevision}` : "—"} />
                <RuntimeField label="来源" value={runtimeSourceLabel(info?.current?.source ?? info?.mode)} />
                <RuntimeField label="平台" value={info ? `${info.platform}-${info.arch}` : "…"} />
                <RuntimeField label="安装时间" value={formatDateTime(info?.current?.installedAt)} />
                <RuntimeField label="源码仓库" value={info?.current?.sourceRepo ?? source?.repo ?? "—"} mono wide />
                <RuntimeField label="已安装提交" value={shortCommit(info?.current?.sourceCommit)} mono />
                <RuntimeField label="源码 HEAD" value={shortCommit(source?.headCommit)} mono />
                <RuntimeField label="源码工作区" value={source?.dirty == null ? "未知" : source.dirty ? "有未提交改动" : "干净"} />
                <RuntimeField label="本地 dirty hash" value={info?.current?.localDirtyHash ?? "—"} mono />
                <RuntimeField label="可执行 SHA-256" value={shortHash(info?.executableSha256, 16)} mono />
              </div>
              {info?.lastError && <div className={s.runtimeMessage} data-tone="error">{info.lastError}</div>}
              {runtimeMessage && (
                <div className={s.runtimeMessage} data-tone={runtimeMessage.includes("失败") ? "error" : "normal"}>
                  {runtimeMessage}
                </div>
              )}
              <div className={s.providerActions}>
                <Button variant="outline" onClick={() => { window.location.hash = "#/updates?advanced=1"; }}>软件更新与高级选项</Button>
              </div>
              {!info?.updatesConfigured && (
                <p className={s.desc}>
                  当前为本地开发构建，在线更新检查未启用。
                </p>
              )}
            </>
          ) : (
            <p className={s.desc}>当前环境无法读取内置内核的信息（只有桌面端可以）。</p>
          )}
        </DebugCard>

        <DebugCard icon={<SysActivityIcon size={16} />} title="内核与网关" sub="内核服务与消息网关的运行状态" wide>
          <div className={s.runtimeGrid}>
            <RuntimeField label="Hermes Agent" value={status ? `${status.version} (${status.release_date})` : "…"} />
            <RuntimeField label="活跃对话" value={String(status?.active_sessions ?? 0)} />
            {status?.gateway_channel_notice && <RuntimeField label="消息平台" value={status.gateway_channel_notice} wide />}
            <RuntimeField
              label="网关状态"
              value={status?.gateway_state ? platformStateLabel(status.gateway_state) : (status?.gateway_running ? "运行中" : "未知")}
            />
            <RuntimeField label="Gateway PID" value={status?.gateway_pid ? String(status.gateway_pid) : "—"} mono />
            <RuntimeField label="Gateway Health" value={status?.gateway_health_url ?? "—"} mono wide />
            <RuntimeField label="网关状态更新于" value={formatDateTime(status?.gateway_updated_at ?? undefined)} />
            <RuntimeField label="config.yaml" value={status?.config_path ?? "—"} mono wide />
            <RuntimeField label=".env" value={status?.env_path ?? "—"} mono wide />
          </div>
          {status?.gateway_platforms && Object.keys(status.gateway_platforms).length > 0 && (
            <div className={s.platformList}>
              {Object.entries(status.gateway_platforms).map(([name, plat]) => (
                <div key={name} className={s.platformItem}>
                  <span>{name}</span>
                  <b>{platformStateLabel(plat.state)}</b>
                  {plat.error_message && <em>{plat.error_message}</em>}
                </div>
              ))}
            </div>
          )}
        </DebugCard>

        {source?.recentCommits.length ? (
          <DebugCard icon={<AiGitBranchIcon size={16} />} title="最近提交" sub="内核源码仓库最近的 5 次提交" wide>
            <div className={s.commitList}>
              {source.recentCommits.map((commit) => {
                const active = commit.hash === info?.current?.sourceCommit;
                return (
                  <div key={commit.hash} className={s.commitItem} data-active={active}>
                    <div className={s.commitHash}>
                      <code>{commit.shortHash}</code>
                      {active && <span><SysSuccessIcon size={12} /> 已安装</span>}
                    </div>
                    <div className={s.commitSubject}>{commit.subject}</div>
                    <div className={s.commitMeta}>{commit.author} · {formatDateTime(commit.date)}</div>
                  </div>
                );
              })}
            </div>
          </DebugCard>
        ) : null}

        <DebugCard icon={<AiTerminalIcon size={16} />} title="路径与隔离" sub="确认内置内核没有用到系统里装的 hermes-agent" wide>
          <div className={s.runtimeGrid}>
            <RuntimeField label="runtimeRoot" value={info?.runtimeRoot ?? "—"} mono wide />
            <RuntimeField label="current.json" value={info?.currentRecordPath ?? "—"} mono wide />
            <RuntimeField label="versions" value={info?.versionsDir ?? "—"} mono wide />
            <RuntimeField label="downloads" value={info?.downloadsDir ?? "—"} mono wide />
            <RuntimeField label="gatewayRuntime" value={process?.gatewayRuntimeDir ?? info?.gatewayRuntimeDir ?? "—"} mono wide />
            <RuntimeField label="gatewayLockDir" value={process?.gatewayLockDir ?? "—"} mono wide />
            <RuntimeField label="executablePath" value={info?.current?.executablePath ?? "—"} mono wide />
            <RuntimeField label="previousRuntimeVersion" value={info?.current?.previousRuntimeVersion ?? "—"} wide />
          </div>
        </DebugCard>
      </div>
    </div>
  );
}

/* ── About ───────────────────────────────────────────────────────────── */

export function AboutSection({ showHeading = true }: SettingsSectionProps) {
  const navigate = useNavigate();
  const { state: updateState } = useSoftwareUpdate();
  const { data: status } = useStatus();
  const { data: runtimeInfo } = useRuntimeInfo();
  // Join entries follow hermesagent.org.cn/groups (see lib/community-feed.ts).
  const community = useCommunityFeed();
  // Cloud-configurable copy, business contact, services, legal links & footer.
  const aboutConfig = useAboutConfig();

  // Developer mode ships enabled; the shortcut to open devtools follows the
  // platform's browser convention (registered in web/src/lib/tauri-bridge.ts).
  const devtoolsShortcut =
    detectHostOS() === "macos" ? "F12 或 ⌘ + ⌥ + I" : "F12 或 Ctrl + Shift + I";
  const uiVersion = versionLabel(updateState.currentVersion);
  const rawKernelVersion = runtimeInfo?.current?.kernelVersion ?? status?.version;
  const kernelVersion = rawKernelVersion ? versionLabel(rawKernelVersion) : null;
  const updateSummary = showsUpdateIndicator(updateState)
    ? updateStatusLabel(updateState)
    : "没有待处理的更新";

  return (
    <div className={s.aboutSection}>
      {showHeading && <h2 className={s.heading}>关于</h2>}

      <div className={s.aboutBrandBar}>
        <div className={s.aboutBrandIdentity}>
          <HermesLogoMark size={40} />
          <div className={s.aboutBrandCopy}>
            <h3>{aboutConfig.brand.title}</h3>
            {aboutConfig.brand.summary ? (
              <p className={s.aboutBrandSummary}>{aboutConfig.brand.summary}</p>
            ) : null}
            <p className={s.aboutBrandMeta}>
              <span>界面 {uiVersion}</span>
              {kernelVersion ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span>内核 {kernelVersion}</span>
                </>
              ) : null}
              <span aria-hidden="true">·</span>
              <span>{updateSummary}</span>
            </p>
          </div>
        </div>
        <div className={s.aboutBrandActions}>
          {canGiveFeedback() && (
            <Button variant="solid" tone="accent" onClick={() => openFeedback()}>应用内反馈与诊断上报</Button>
          )}
          <Button variant={canGiveFeedback() ? "outline" : "solid"} tone="accent" onClick={() => { window.location.hash = "#/updates"; }}>
            <ImRefreshIcon size={12} />查看软件更新
          </Button>
          <Button variant="outline" onClick={() => navigate("/guide?replay=1")}>
            <NavGuideIcon size={12} />重温新手指南
          </Button>
          <Button variant="outline" onClick={() => void openExternalUrl(aboutConfig.brand.downloadUrl)}>
            <NavExternalIcon size={12} />{aboutConfig.brand.downloadButtonLabel}
          </Button>
        </div>
      </div>

      {aboutConfig.announcement ? (
        <div className={s.aboutAnnouncement} role="note">
          <div className={s.aboutAnnouncementCopy}>
            {aboutConfig.announcement.title ? <strong>{aboutConfig.announcement.title}</strong> : null}
            <span>{aboutConfig.announcement.body}</span>
          </div>
          {aboutConfig.announcement.linkHref && aboutConfig.announcement.linkLabel ? (
            <ExternalTextLink href={aboutConfig.announcement.linkHref}>
              {aboutConfig.announcement.linkLabel}
            </ExternalTextLink>
          ) : null}
        </div>
      ) : null}

      <div className={s.aboutDebugGrid}>
        <DebugCard
          icon={<UiOrgIcon size={16} />}
          title={aboutConfig.business.title}
          sub={aboutConfig.business.subtitle}
          wide
        >
          <div className={s.businessContactLines}>
            <ContactCopyLine
              label={aboutConfig.business.contact.label}
              value={aboutConfig.business.contact.value}
            />
            <div className={s.enterpriseServicesBox}>
              <ul className={s.enterpriseServiceList}>
                {aboutConfig.business.services.map((service) => (
                  <li key={service.title}>
                    <strong>{service.title}</strong>
                    <span>{service.description}</span>
                  </li>
                ))}
              </ul>
              <div className={s.enterpriseServicesLinkRow}>
                <ExternalTextLink href={aboutConfig.business.linkHref}>
                  {aboutConfig.business.linkLabel}
                </ExternalTextLink>
              </div>
            </div>
          </div>
        </DebugCard>

        <DebugCard
          icon={<ImChatBubbleIcon size={16} />}
          title={aboutConfig.community.title}
          sub={aboutConfig.community.subtitle}
          wide
        >
          <div className={s.contactLayout}>
            <div className={s.runtimeGrid}>
              {aboutConfig.community.links.slice(0, 1).map((item) => (
                <ExternalLinkField key={item.href} label={item.label} href={item.href} text={formatCommunityLinkText(item.text)} />
              ))}
              <ExternalLinkField
                label="社群"
                href={community.groupsPageUrl}
                text={community.groupsPageUrl.replace(/^https:\/\//, "")}
              />
              {aboutConfig.community.links.slice(1).map((item) => (
                <ExternalLinkField key={item.href} label={item.label} href={item.href} text={formatCommunityLinkText(item.text)} />
              ))}
              <ContactField label={aboutConfig.community.feedbackLabel}>
                {aboutConfig.community.feedbackLinks.map((item) => (
                  <ExternalTextLink key={item.href} href={item.href}>
                    {item.text}
                  </ExternalTextLink>
                ))}
              </ContactField>
            </div>
            <div className={s.contactQrGroup}>
              {community.channels.map((channel) => (
                <div key={channel.id} className={s.wechatQrPanel}>
                  {channel.image && <img src={channel.image} alt={`Hermes Agent 中文社区${channel.label}二维码`} />}
                  <p>
                    <strong>{channel.label}</strong>
                    {channel.meta && <span> · {channel.meta}</span>}
                    <br />
                    {channel.note}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </DebugCard>

        <DebugCard icon={<UiCommunityIcon size={16} />} title="致谢与许可" sub="贡献者、支持方与字体署名">
          <div className={s.thanksText}>
            <p>
              感谢 Hermes Agent 官方
              <ExternalTextLink href="https://nousresearch.com/">Nous Research</ExternalTextLink>
              的支持，也感谢中文社区里参与测试、反馈和共建的每一位朋友。
            </p>
            <p>
              感谢
              <ExternalTextLink href="https://github.com/MaxwellGengYF">MaxwellGeng</ExternalTextLink>
              的代码贡献。
            </p>
            <p>
              界面内置并使用华为 HarmonyOS Sans（SC，© 2021 Huawei Device Co., Ltd.），依据
              <ExternalTextLink href="https://github.com/ajacocks/harmonyos-sans-font/blob/main/LICENSE">
                《HarmonyOS Sans Fonts License Agreement》
              </ExternalTextLink>
              免费用于商业用途，以未修改的原始文件随应用分发。
            </p>
          </div>
        </DebugCard>

        <DebugCard icon={<SysDebugIcon size={16} />} title="开发者工具" sub="可用快捷键打开浏览器开发者工具">
          <div className={s.runtimeGrid}>
            <RuntimeField label="开发者模式" value="默认开启" />
            <RuntimeField label="打开快捷键" value={devtoolsShortcut} mono />
          </div>
          <p className={s.desc}>
            桌面端默认开启了开发者模式。按上面的快捷键可以打开或关闭开发者工具（DevTools），
            查看控制台日志和网络请求，方便排查问题或向社区反馈。
          </p>
        </DebugCard>
      </div>

      <section className={s.legalSection} aria-labelledby="about-legal-heading">
        <h3 id="about-legal-heading" className={s.legalSectionHeading}>
          {aboutConfig.legal.title}
        </h3>
        <div className={s.legalCard}>
          {aboutConfig.legal.items.map((item) => (
            <a
              key={item.id}
              className={s.legalRow}
              href={item.href}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(event) => {
                event.preventDefault();
                void openExternalUrl(item.href);
              }}
            >
              <span className={s.legalRowLabel}>{item.label}</span>
              <NavExternalIcon className={s.legalRowIcon} size={16} aria-hidden="true" />
            </a>
          ))}
        </div>
      </section>

      <footer className={s.wandermindsFooter}>
        <a
          className={s.wandermindsCredit}
          href={aboutConfig.footer.creditHref}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(event) => {
            event.preventDefault();
            void openExternalUrl(aboutConfig.footer.creditHref);
          }}
          title={aboutConfig.footer.creditTitle}
        >
          <span className={s.wandermindsCreditLabel}>{aboutConfig.footer.creditLabel}</span>
          <WandermindsMark className={s.wandermindsCreditLogo} />
        </a>
        <p className={s.wandermindsCopyright}>{aboutConfig.footer.copyright}</p>
      </footer>
    </div>
  );
}
