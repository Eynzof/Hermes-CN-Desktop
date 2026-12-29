import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import QRCode from "qrcode";
import {
  AiTurboIcon,
  CtrlCloseIcon,
  DocChecklistIcon,
  ImChatTextIcon,
  ImPlatformIcon,
  ImQrScanIcon,
  ImRefreshIcon,
  NavExternalIcon,
  SysClockIcon,
  SysFailIcon,
  SysHealthIcon,
  SysInfoIcon,
  SysKeyIcon,
  SysSuccessIcon,
  type HermesIconComponent,
} from "@hermes/icons";
import type {
  ImOnboardingApplyResult,
  ImOnboardingBeginResult,
  ImPlatform,
  ImRedactedValue,
  MessagingPlatformInfo,
  MessagingPlatformTestResponse,
} from "@hermes/protocol";
import { useStatus } from "@/hooks/use-status";
import { useGatewayRestartAction } from "@/hooks/use-gateway-restart";
import { useProfileDisplayResolver } from "@/hooks/use-profile-display";
import type { QrImSave } from "@/hooks/use-qr-im-onboarding";
import { CopyButton } from "@/components/ui/copy-button";
import { openExternalUrl } from "@/lib/external-links";
import { runtime } from "@/lib/runtime";
import {
  buildImDiagnosticPrompt,
  feishuCredentialsConfigured,
  IM_PLATFORM_LABELS,
  platformStateLabel,
  type ImDiagnosticBundle,
} from "@/lib/im-onboarding-diagnostics";
import s from "../im-onboarding.module.css";

export type ImSection = ImPlatform;
export type DmPolicy = "scanned" | "pairing" | "allowlist" | "open" | "disabled";

export const FEISHU_REQUIRED_SCOPES = [
  "im:message.p2p_msg:readonly",
  "im:message:send_as_bot",
] as const;
export const FEISHU_GROUP_SCOPE = "im:message.group_at_msg:readonly";
export const FEISHU_RECOMMENDED_SCOPES = [
  "im:resource",
  "cardkit:card:write",
  "cardkit:card:read",
] as const;
export const FEISHU_RECEIVE_EVENT = "im.message.receive_v1";

export function startSerialPolling(
  task: () => Promise<unknown>,
  delayMs: number,
  onError?: (error: unknown) => void,
): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const schedule = () => {
    timer = globalThis.setTimeout(() => {
      timer = null;
      void run();
    }, delayMs);
  };
  const run = async () => {
    try {
      await task();
    } catch (error) {
      onError?.(error);
    } finally {
      if (!stopped) schedule();
    }
  };

  schedule();
  return () => {
    stopped = true;
    if (timer !== null) globalThis.clearTimeout(timer);
    timer = null;
  };
}

const isRemoteMode = () => typeof window !== "undefined" && runtime.isRemote();

export function sectionFromPath(pathname: string): ImSection | null {
  if (pathname === "/im" || pathname === "/im/") return "feishu";
  if (pathname === "/im/feishu") return "feishu";
  if (pathname === "/im/weixin") return "weixin";
  if (pathname === "/im/dingtalk") return "dingtalk";
  if (pathname === "/im/wecom") return "wecom";
  if (pathname === "/im/qq" || pathname === "/im/qqbot") return "qqbot";
  return null;
}

export function last(value?: ImRedactedValue | null): string {
  return value?.redactedValue ?? "未设置";
}

export function isSet(value?: ImRedactedValue | null): value is ImRedactedValue {
  return Boolean(value?.isSet);
}

export function splitAllowedUsers(value: string): string[] {
  return value
    .split(/[,，\s]+/g)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function compactList(items: string[]): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out.join(",");
}

export function uniqueAllowedUserCount(value: string): number {
  return new Set(splitAllowedUsers(value)).size;
}

export function statusText(status?: string): string {
  switch (status) {
    case "confirmed": return "已确认";
    case "scanned": return "已扫码";
    case "expired_refreshed": return "已刷新";
    case "expired": return "已过期";
    case "denied": return "已拒绝";
    case "pending": return "等待中";
    case "creating": return "正在创建";
    case "selecting": return "正在选择应用";
    case "publishing": return "正在发布";
    case "approving": return "等待管理员审批";
    case "failed": return "没有成功";
    default: return status || "待开始";
  }
}

export function platformState(statusData: ReturnType<typeof useStatus>["data"], platform: ImPlatform) {
  return statusData?.gateway_platforms?.[platform];
}

export function textFromError(error: unknown): string | null {
  if (!error) return null;
  return error instanceof Error ? error.message : String(error);
}

export function openExternal(url: string) {
  const trimmed = url.trim();
  if (!trimmed) return;
  void openExternalUrl(trimmed);
}

export function copyText(value: string) {
  void navigator.clipboard?.writeText(value);
}

export function QrPanel({ data, url, status, message, onStart, startLabel, startBusy }: {
  data?: string | null;
  url?: string | null;
  status?: string;
  message?: string | null;
  onStart?: () => void;
  startLabel?: string;
  startBusy?: boolean;
}) {
  const [src, setSrc] = useState<string | null>(null);
  const isRemote = isRemoteMode();
  useEffect(() => {
    let cancelled = false;
    setSrc(null);
    if (!data) return;
    QRCode.toDataURL(data, {
      width: 232,
      margin: 4,
      errorCorrectionLevel: "M",
    }).then((next) => {
      if (!cancelled) setSrc(next);
    }).catch(() => {
      if (!cancelled) setSrc(null);
    });
    return () => { cancelled = true; };
  }, [data]);

  const copy = () => {
    if (data) void navigator.clipboard?.writeText(data);
  };

  return (
    <section className={`${s.section} ${s.qrSection}`}>
      <div className={s.qrBox} aria-label="二维码区域">
        {src ? (
          <img src={src} alt="扫码接入二维码" />
        ) : (
          <div className={s.qrPlaceholder}>
            <span>QR</span>
            {onStart ? (
              <button className={`${s.btn} ${s.primary} ${s.qrStartBtn}`} type="button" onClick={onStart} disabled={startBusy || isRemote}>
                <ImQrScanIcon size={16} />{startBusy ? "生成中…" : startLabel ?? "开始扫码"}
              </button>
            ) : null}
          </div>
        )}
      </div>
      <div className={s.qrCopy}>
        <h3>用手机扫一下</h3>
        <p>{message || "二维码生成后，打开对应 App 扫码确认，桌面端会自动继续下一步。"}</p>
        <div className={s.traceRow}><span>状态</span><b>{statusText(status)}</b><em>{data ? "二维码只在本页临时使用" : "还没有生成二维码"}</em></div>
        {url && <code className={s.urlPreview}>{url}</code>}
        <div className={s.buttonRow}>
          <button className={s.btn} type="button" onClick={copy} disabled={!data}><DocChecklistIcon size={16} />复制二维码内容</button>
          {url && <button className={s.btn} type="button" onClick={() => openExternal(url)}><NavExternalIcon size={16} />打开备用链接</button>}
        </div>
      </div>
    </section>
  );
}

const HERO_COPY: Record<ImPlatform, { kicker: string; sub: string }> = {
  feishu: {
    kicker: "飞书 · Lark",
    sub: "跟着向导扫码，保存后再按提示到飞书后台勾选权限并发布即可。",
  },
  weixin: {
    kicker: "微信 · Weixin",
    sub: "跟着向导用微信扫码确认，桌面端会保存接入账号并自动接收新消息。",
  },
  dingtalk: {
    kicker: "钉钉 · DingTalk",
    sub: "用手机钉钉扫一次码，就会创建一个属于你的机器人，并自动保存、启动。",
  },
  wecom: {
    kicker: "企业微信 · WeCom",
    sub: "用手机企业微信扫一次码创建智能机器人，校验通过后自动保存并启动长连接。",
  },
  qqbot: {
    kicker: "QQ · QQ Bot",
    sub: "用手机 QQ 扫一次码绑定官方机器人，通过无状态预检后自动保存并建立纯出站长连接。",
  },
};

export function Hero({ platform, stateSub }: {
  platform: ImPlatform;
  stateSub: string;
  onPrimary?: () => void;
  primaryBusy?: boolean;
}) {
  const { sub } = HERO_COPY[platform];
  const isRemote = isRemoteMode();
  return (
    <>
      <div className={s.headBand}>
        <div className={s.heroLead}>
          <span className={s.heroBrandBadge} aria-hidden="true">
            <ImPlatformIcon platform={platform} size={24} />
          </span>
          <div className={s.heroCopy}>
            <h1>将<em>{IM_PLATFORM_LABELS[platform]}</em>接入中文社区桌面版</h1>
            <p className={s.sub}>{sub}</p>
          </div>
        </div>
        <div className={s.heroActions}>
          <span className={s.heroState}>{isRemote ? "远程模式 · 仅查看状态" : stateSub}</span>
        </div>
      </div>
      {isRemote ? (
        <div className={s.errorBox} role="alert" data-testid="im-remote-mode-banner">
          <SysFailIcon size={16} />
          <div>
            <b>当前已连接远程 Hermes，本页不会修改远程服务器</b>
            <span>消息接入向导仅管理本机配置与托管网关，已禁止写入本机 <code>.env</code>。如需为远程主机配置消息平台，请在远程服务器操作，或在「连接」中切回本机内置内核。</span>
          </div>
        </div>
      ) : null}
    </>
  );
}

export function ActionFeedback({ busy, error, flow, status, onJump }: {
  busy: boolean;
  error: unknown;
  flow: ImOnboardingBeginResult | null;
  status?: string;
  onJump?: () => void;
}) {
  const message = textFromError(error);
  if (!busy && !message && !flow) return null;
  const tone = message ? "error" : flow ? "ok" : "info";
  return (
    <div className={s.actionFeedback} data-tone={tone} role={message ? "alert" : "status"}>
      <div>
        <b>{message ? "开始接入失败" : busy ? "正在准备二维码" : "二维码准备好了"}</b>
        <span>{message || (busy ? "桌面端正在准备二维码，请稍等。" : `状态：${statusText(status ?? flow?.status)}。请到扫码区域继续操作。`)}</span>
      </div>
      {flow && !message ? <button className={s.inlineBtn} type="button" onClick={onJump}>查看二维码</button> : null}
    </div>
  );
}

export type GatewayStartControl = {
  onStart: () => void;
  /** 刚刚启动成功。 */
  started?: boolean;
  busy: boolean;
  message?: string | null;
};

export function MetaStrip({ platform, profile, statusData, configured, platformInfo, gatewayStart }: {
  platform: ImPlatform;
  profile?: string | null;
  statusData: ReturnType<typeof useStatus>["data"];
  configured: Record<string, ImRedactedValue>;
  platformInfo?: MessagingPlatformInfo | null;
  /** Start the gateway from the saved settings, without scanning again. */
  gatewayStart?: GatewayStartControl;
}) {
  const preferOfficialPlatform = platform === "feishu" || platform === "dingtalk" || platform === "wecom" || platform === "qqbot";
  const unknownFeishuWithoutRow = platform === "feishu" && !platformInfo && !profile?.trim();
  // /api/status 只列内核启动时就配好的平台；飞书（经对账）、钉钉、企业微信和 QQ 统一看消息平台接口。
  // 档案未知且缺少 platformInfo 行时保持保守，不把宿主机状态当成已连接。
  const platformRuntime = preferOfficialPlatform && platformInfo
    ? platformInfo
    : unknownFeishuWithoutRow
      ? undefined
      : platformState(statusData, platform);
  const mode = (
    configured.FEISHU_CONNECTION_MODE?.value
    ?? configured.FEISHU_CONNECTION_MODE?.redactedValue
  )?.trim().toLowerCase();
  const feishuMode = mode === "websocket" ? "长连接" : mode === "webhook" ? "Webhook 回调" : "未知";
  const connectionLabel = { feishu: feishuMode, weixin: "自动轮询", dingtalk: "长连接", wecom: "长连接", qqbot: "长连接" }[platform];
  const credentialSet = platform === "feishu"
    ? feishuCredentialsConfigured(platformInfo, configured)
    : platform === "dingtalk"
      ? Boolean(configured.DINGTALK_CLIENT_ID?.isSet && configured.DINGTALK_CLIENT_SECRET?.isSet)
      : platform === "wecom"
        ? Boolean(configured.WECOM_BOT_ID?.isSet && configured.WECOM_SECRET?.isSet)
        : platform === "qqbot"
          ? Boolean(configured.QQ_APP_ID?.isSet && configured.QQ_CLIENT_SECRET?.isSet)
          : Boolean(configured.WEIXIN_ACCOUNT_ID?.isSet && configured.WEIXIN_TOKEN?.isSet);
  // 钉钉、企业微信和 QQ 的内核会如实报告重试和失败，直接说出来；其他平台保持原样。
  const pendingLabel = preferOfficialPlatform && statusData?.gateway_running && platformRuntime?.state
    ? platformStateLabel(platformRuntime.state)
    : "待连接";
  let credentialLabel = credentialSet ? "已保存" : "未保存";
  if (platform === "feishu") {
    credentialLabel = credentialSet === undefined ? "待确认" : credentialSet ? "已配置" : "未配置";
  }
  return (
    <>
      {statusData?.gateway_channel_notice && <p role="status">{statusData.gateway_channel_notice}</p>}
      <div className={s.metaStrip}>
        <div><span>连接方式</span><b>{connectionLabel}</b></div>
        <div><span>网关</span><b data-tone={statusData?.gateway_running ? "ok" : "warn"}>{statusData?.gateway_running ? "已运行" : "未运行"}</b></div>
        <div><span>密钥</span><b data-tone={credentialSet === undefined ? undefined : credentialSet ? "ok" : "warn"}>{credentialLabel}</b></div>
        <div><span>平台连接</span><b data-tone={platformRuntime?.state === "connected" ? "ok" : undefined}>{platformRuntime?.state === "connected" ? "已连接" : pendingLabel}</b></div>
      </div>
      {!isRemoteMode() && gatewayStart && statusData && !statusData.gateway_running && credentialSet ? (
        <div className={s.gatewayStart} role="group" aria-label="启动网关">
          <span>网关没有运行，消息收不到。用已保存的设置启动即可，不用重新扫码。</span>
          <button type="button" className={`${s.btn} ${s.primary}`} onClick={gatewayStart.onStart} disabled={gatewayStart.busy} aria-busy={gatewayStart.busy}>
            <ImRefreshIcon size={16} aria-hidden="true" />{gatewayStart.busy ? "正在启动网关…" : "启动网关"}
          </button>
          {gatewayStart.message ? <small role="status">{gatewayStart.message}</small> : null}
        </div>
      ) : null}
    </>
  );
}

export function FlowSteps({ platform, status, saved, connected = false }: {
  platform: ImPlatform;
  status?: string;
  saved: boolean;
  /** 钉钉 / 企业微信用：内核确认连上才算完成。 */
  connected?: boolean;
}) {
  const scanned = status === "scanned" || status === "confirmed";
  const confirmed = status === "confirmed";
  const steps: Record<ImPlatform, Array<[label: string, sub: string, done: boolean]>> = {
    feishu: [["扫码绑定", "用手机确认", scanned], ["保存设置", "保存到当前档案", saved], ["打开权限", "按提示勾选发布", false], ["试发消息", "私聊验证", false]],
    weixin: [["环境检查", "确认能启动", true], ["扫码绑定", "用微信确认", scanned], ["访问范围", "设置可用用户", confirmed], ["保存验证", "重启后自动检查", saved]],
    dingtalk: [["扫码创建", "用手机钉钉", confirmed || saved || connected], ["自动保存", "验证并启动", saved || connected], ["连上钉钉", "通常十几秒", connected], ["试发消息", "说一句你好", false]],
    wecom: [["扫码创建", "用手机企业微信", confirmed || saved || connected], ["验证保存", "预检并启动", saved || connected], ["连上企微", "长连接就绪", connected], ["私聊配对", "发“你好”并允许", false]],
    qqbot: [["扫码绑定", "用手机 QQ", confirmed || saved || connected], ["两步预检", "校验并启动", saved || connected], ["连上 QQ", "长连接就绪", connected], ["试发消息", "私聊发你好", false]],
  };
  const items = steps[platform];
  const current = items.findIndex(([, , done]) => !done);
  return (
    <div className={s.flowSteps} aria-label="消息平台接入步骤">
      {items.map(([label, sub, done], index) => (
        <div key={label} className={s.step} data-done={done ? "true" : undefined} data-active={index === current ? "true" : undefined}>
          <span>{done ? "✓" : index + 1}</span><b>{label}</b><em>{sub}</em>
        </div>
      ))}
    </div>
  );
}

export function SectionTitle({ num, title, meta }: { num?: string; title: string; meta: string }) {
  const digits = num ? num.replace(/\D/g, "") : "";
  const displayNum = digits ? String(Number(digits)) : null;
  return (
    <div className={s.sectionTitle}>
      {displayNum ? <span>{displayNum}</span> : null}
      <h2>{title}</h2>
      <em>{meta}</em>
    </div>
  );
}

export function ChoiceCard({ active, icon, badge, title, desc, foot, onClick }: {
  active?: boolean;
  icon: "scan" | "key";
  badge: string;
  title: string;
  desc: string;
  foot: string;
  onClick: () => void;
}) {
  return (
    <button type="button" className={s.choiceCard} data-active={active ? "true" : undefined} onClick={onClick}>
      <div className={s.choiceTop}><span className={s.choiceIcon}>{icon === "scan" ? <ImQrScanIcon size={20} /> : <SysKeyIcon size={20} />}</span><span className={s.pill}>{badge}</span></div>
      <h3>{title}</h3>
      <p>{desc}</p>
      <small>{foot}</small>
    </button>
  );
}

export function PolicyCard({ active, warning, title, desc, onClick }: { active?: boolean; warning?: boolean; title: string; desc: string; onClick: () => void }) {
  return (
    <button type="button" className={s.policyCard} data-active={active ? "true" : undefined} data-warning={warning ? "true" : undefined} onClick={onClick}>
      <span>{active ? "✓" : warning ? "!" : "○"}</span>
      <h3>{title}</h3>
      <p>{desc}</p>
    </button>
  );
}

export function Field({ label, desc, meta, children }: { label: string; desc: string; meta: string; children: ReactNode }) {
  return (
    <label className={s.field}>
      <span className={s.fieldLabel}><b>{label}</b><small>{desc}</small></span>
      <span className={s.fieldControl}>{children}</span>
      <code>{meta}</code>
    </label>
  );
}

export function DiagnosticAssistant({
  bundle,
  onAskHermes,
  asking,
  askError,
}: {
  bundle: ImDiagnosticBundle;
  onAskHermes: () => void;
  asking: boolean;
  askError?: string | null;
}) {
  const shownIssues = bundle.issues.slice(0, 3);
  const hasIssue = bundle.issues.some((issue) => issue.level !== "ok");
  return (
    <div className={s.diagnosticAssistant}>
      <div className={s.diagnosticHead}>
        <div>
          <h4>{hasIssue ? "接入失败时，让 Hermes 帮你排查" : "接入已就绪"}</h4>
          <p>{hasIssue ? "会汇总当前配置、网关状态、检测结果和最近一次扫码、保存的情况，不包含密钥。" : "目前没发现问题。之后如果收不到回复，可以复制诊断信息来排查。"}</p>
        </div>
        <div className={s.diagnosticActions}>
          <CopyButton className={s.btn} text={() => JSON.stringify(bundle, null, 2)}>
            <DocChecklistIcon size={16} />复制诊断包
          </CopyButton>
          <CopyButton className={s.btn} text={() => buildImDiagnosticPrompt(bundle)}>
            <DocChecklistIcon size={16} />复制排查提示
          </CopyButton>
          <button className={`${s.btn} ${s.primary}`} type="button" onClick={onAskHermes} disabled={asking}>
            <ImChatTextIcon size={16} />{asking ? "正在打开…" : "让 Hermes 排查"}
          </button>
        </div>
      </div>
      <div className={s.issueGrid}>
        {shownIssues.map((issue) => (
          <div className={s.issueCard} data-tone={issue.level} key={`${issue.level}-${issue.title}`}>
            <b>{issue.title}</b>
            <span>{issue.detail}</span>
            <em>{issue.nextStep}</em>
          </div>
        ))}
      </div>
      {askError ? <div className={s.inlineError}><SysFailIcon size={16} />{askError}</div> : null}
    </div>
  );
}

export function MessagingTestGuide({
  result,
  platform,
  platformLoading,
  testResult,
  testError,
  testPending,
  onTest,
  platformLabel,
  readyCopy,
  notReadyCopy,
}: {
  result: ImOnboardingApplyResult | null;
  platform?: MessagingPlatformInfo | null;
  platformLoading: boolean;
  testResult?: MessagingPlatformTestResponse | null;
  testError?: unknown;
  testPending: boolean;
  onTest: () => void;
  platformLabel: string;
  readyCopy?: string;
  notReadyCopy?: string;
}) {
  const restartOk = Boolean(result?.restart.ok);
  const connected = platform?.state === "connected";
  const officialAvailable = platform !== null && platform !== undefined;
  const rawStateHint = platformStateLabel(platform?.state) === "未知状态" ? platform?.state : undefined;
  const testMessage = testResult?.message ?? textFromError(testError);
  const platformStatus = platformLoading
    ? "读取中…"
    : officialAvailable
      ? platformStateLabel(platform?.state)
      : "当前内核版本不支持";
  return (
    <section className={`${s.section} ${s.testGuide}`} data-ready={restartOk || connected ? "true" : undefined}>
      <div className={s.testIntro}>
        <h3>最后发消息试一下</h3>
        <p>{restartOk
          ? readyCopy ?? `网关已经按当前档案重启。先点一次检测确认连接，再去${platformLabel}里私聊机器人发送 hi。`
          : notReadyCopy ?? `先保存、完成${platformLabel}后台设置，再回来私聊机器人验证。`}</p>
      </div>

      <div className={s.testPanel}>
        <div className={s.testCards}>
          <div><ImChatTextIcon size={16} /><b>私聊测试</b><span>给机器人发送 <code>hi</code>，应收到回复或配对提示。</span></div>
          <div><SysHealthIcon size={16} /><b>平台检测</b><span title={rawStateHint ?? undefined}>{platformLoading
            ? "正在读取平台连接状态…"
            : officialAvailable
              ? `当前状态：${platformStateLabel(platform?.state)}${platform?.error_message ? `，${platform.error_message}` : ""}`
              : "当前内核版本不支持平台检测，暂时根据网关状态判断。"}</span></div>
        </div>

        <div className={s.statusGrid}>
          <div className={s.statusItem} data-tone={restartOk ? "ok" : "warn"}><b>保存重启</b><span>{restartOk ? result?.restart.message || "已完成" : "还没有成功保存并重启"}</span></div>
          <div className={s.statusItem} data-tone={connected ? "ok" : undefined}><b>平台状态</b><span title={rawStateHint ?? undefined}>{platformStatus}</span></div>
          <div className={s.statusItem} data-tone={testResult?.ok ? "ok" : testResult ? "warn" : undefined}><b>检测结果</b><span>{testPending ? "检测中…" : testMessage || "点击下方按钮开始检测"}</span></div>
        </div>

        <div className={s.testActions}>
          <button className={s.btn} type="button" onClick={onTest} disabled={platformLoading || testPending}>
            <ImRefreshIcon size={16} />{testPending ? "检测中…" : `检测${platformLabel}连接`}
          </button>
        </div>
      </div>
    </section>
  );
}

type RailPanelId = "check" | "why" | "diagnosis";

interface RailPanelSection {
  title: string;
  body?: string;
  items?: string[];
  chips?: string[];
  tone?: "ok" | "warn";
}

interface RailPanelConfig {
  id: RailPanelId;
  icon: HermesIconComponent;
  label: string;
  tone: "ok" | "accent" | "warn";
  title: string;
  summary: string;
  sections: RailPanelSection[];
}

export function railPanels(platform: ImPlatform): RailPanelConfig[] {
  if (platform === "feishu") {
    return [
      {
        id: "check",
        icon: DocChecklistIcon,
        label: "检查",
        tone: "ok",
        title: "飞书后台检查清单",
        summary: "扫码只完成第一步。要能聊天，还要保存设置、打开飞书后台的消息权限，并发布应用。",
        sections: [
          {
            title: "私聊必备",
            items: ["已把允许对话的用户加入名单", "已打开机器人", "已订阅消息事件", `事件里包含 ${FEISHU_RECEIVE_EVENT}`, "应用已创建版本并发布"],
          },
          {
            title: "必须权限",
            items: Array.from(FEISHU_REQUIRED_SCOPES),
            chips: ["单聊可收", "机器人可发"],
          },
          {
            title: "群聊可选",
            items: [`需要群聊 @ 回复时，再打开高级设置并补充 ${FEISHU_GROUP_SCOPE}`, "默认先完成私聊，少申请一个权限，更容易排查问题"],
          },
        ],
      },
      {
        id: "why",
        icon: AiTurboIcon,
        label: "推荐",
        tone: "accent",
        title: "为什么默认用长连接",
        summary: "无需准备公网地址或内网穿透，桌面端会自动和飞书保持连接。",
        sections: [
          {
            title: "产品默认",
            body: "长连接会由桌面端和飞书后台建立。你仍然需要在飞书后台添加接收消息事件并发布应用，消息才会真正送到本机。",
            chips: ["无需公网 IP", "适合桌面端", "链路更稳定"],
          },
          {
            title: "何时用回调模式",
            items: ["公司已经有统一回调入口", "需要集中审计所有开放平台事件", "已经准备好可访问的公网域名"],
          },
        ],
      },
      {
        id: "diagnosis",
        icon: SysHealthIcon,
        label: "诊断",
        tone: "warn",
        title: "常见失败诊断",
        summary: "这里只列出缺少的配置和常见原因，不会显示密钥或 Token。",
        sections: [
          {
            title: "快速排查",
            items: ["私聊没反应：确认已开通私聊消息权限并发布", "能收不能发：确认已开通机器人发送消息权限", "事件日志为空：确认已订阅接收消息 v2.0 并发布版本"],
          },
          {
            title: "日志关键词",
            chips: ["飞书连接状态", "事件订阅", "机器人未启用"],
          },
        ],
      },
    ];
  }

  if (platform === "dingtalk") {
    return [
      {
        id: "check",
        icon: DocChecklistIcon,
        label: "检查",
        tone: "ok",
        title: "钉钉接入检查清单",
        summary: "扫码后会自动创建、保存和启动，一般不用去钉钉后台操作。",
        sections: [
          {
            title: "扫码时",
            items: ["选对组织：机器人只能给这个组织里的人用", "选“一键创建新机器人”", "公司要审批时，请管理员在钉钉里通过，不要退出 Hermes"],
          },
          {
            title: "谁能用",
            items: ["扫码的人直接能用", "其他人先私聊机器人，再由你在本页点“允许”；如果打开过“允许所有人”，本页会提示", "被允许的人可以让 Hermes 在这台电脑上做事"],
          },
        ],
      },
      {
        id: "diagnosis",
        icon: SysHealthIcon,
        label: "诊断",
        tone: "warn",
        title: "常见问题",
        summary: "这里只列出常见原因，不会显示密钥。",
        sections: [
          {
            title: "快速排查",
            items: [
              "搜不到机器人：确认手机钉钉切到了扫码时选的组织",
              "收到配对码：说明还没被允许，在本页点“允许”后再发一次",
              "群里不回复：要 @ 机器人，而且发消息的人已经被允许",
              "一直在重试：检查网络，开着代理的话换个节点或关掉再试",
              "密钥无效：重新扫码，或到开发者后台重新复制",
            ],
          },
        ],
      },
    ];
  }

  if (platform === "wecom") {
    return [
      {
        id: "check",
        icon: DocChecklistIcon,
        label: "检查",
        tone: "ok",
        title: "企业微信接入检查清单",
        summary: "扫码创建智能机器人后会通过长连接自动收发消息，不需要公网域名或回调地址。",
        sections: [
          {
            title: "完成配对",
            items: [
              "企业微信扫码不返回个人账号，保存后必须在企业微信私聊机器人发一句“你好”",
              "回到本页第 2 步点击“允许”后，私聊才能正常回复",
              "需要群聊时，请显式开启“允许在群聊中 @机器人”（群聊仅支持被动回复）",
            ],
          },
          {
            title: "运行边界",
            items: [
              "智能机器人支持原生流式回复",
              "单连接限制：同一 Bot ID 切勿在多台电脑或 CLI 同时挂载",
              "媒体限制：图片 ≤ 10MB、文件 ≤ 20MB、MP4 视频 ≤ 10MB",
            ],
            chips: ["原生流式", "单连接", "群聊仅被动回复"],
          },
        ],
      },
      {
        id: "diagnosis",
        icon: SysHealthIcon,
        label: "诊断",
        tone: "warn",
        title: "企业微信常见错误排查",
        summary: "按内核错误码给出人话排查路径，不会显示任何明文密钥。",
        sections: [
          {
            title: "常见错误码",
            items: [
              "wecom_auth_failed（凭据无效）：Bot ID 或 Secret 不对，或机器人已被停用，重新扫码或在「工作台 → 智能机器人」重新复制",
              "wecom_ws_disconnected（长连接断开）：暂时连不上 openws.work.weixin.qq.com，等待自动重连或检查网络/代理",
              "wecom_kicked（连接被顶掉）：另一端用同一个 Bot ID 连上了企业微信，先停掉其他机器或 CLI 网关后再重启",
              "私聊没回复 / 收到配对提示：扫码不返回个人账号，先私聊发“你好”再回到本页点“允许”",
              "群聊不回复：确认已开启“允许在群聊中 @机器人”（WECOM_GROUP_POLICY=open）并 @ 机器人",
            ],
          },
          {
            title: "错误码速查",
            chips: ["wecom_auth_failed", "wecom_ws_disconnected", "wecom_kicked"],
          },
        ],
      },
    ];
  }

  if (platform === "qqbot") {
    return [
      {
        id: "check",
        icon: DocChecklistIcon,
        label: "检查",
        tone: "ok",
        title: "QQ 接入检查清单",
        summary: "桌面端与 QQ 开放平台建立纯出站 WebSocket 长连接，无需公网 IP 或域名回调。",
        sections: [
          {
            title: "QQ 开放平台必备",
            items: [
              "在 q.qq.com「开发管理 → IP 白名单」加入当前出口公网 IP（否则预检或连接会被拒）",
              "沙箱模式下，在开放平台将你的 QQ 号和测试群加入沙箱列表；正式上线后所有成员可用",
              "确认已开通私聊（C2C）与群聊 @ 事件能力配置，避免出现 4014 权限错误",
            ],
          },
          {
            title: "桌面端特性",
            items: [
              "扫码绑定会自动把你的 QQ 加入允许列表，其他人私聊后在本页点“允许”即可",
              "内置 Markdown 无权限自动降级纯文本，无需额外申请 QQ Markdown 模板权限",
              "支持 QQ 内联审批按钮与原生媒体收发",
            ],
            chips: ["纯出站长连接", "自动降级纯文本", "内联审批按钮"],
          },
        ],
      },
      {
        id: "diagnosis",
        icon: SysHealthIcon,
        label: "诊断",
        tone: "warn",
        title: "QQ 常见错误与 IP 白名单排查",
        summary: "按 Core cn.14 精确错误码给出中文排查路径，绝不显示明文 AppSecret。",
        sections: [
          {
            title: "常见错误码",
            items: [
              "qq_auth_failed：AppID 或 AppSecret 无效/已重置，或当前出口公网 IP 未加入 QQ 开放平台 IP 白名单",
              "qq_intent_not_authorized（4014）：机器人未开通私聊或群聊 @ 事件权限，请到 QQ 开放平台确认能力配置",
              "qq_bot_offline_or_sandbox（4914）：机器人已下线或仅在沙箱生效，请确认已将当前 QQ 号/测试群加入沙箱，或已在开放平台发布上线",
              "qq_bot_banned（4915）：机器人已被封禁，请前往 QQ 开放平台 q.qq.com 查看状态",
              "qq_ws_disconnected：QQ 网关长连接波动，正在自动重连；持续异常时请检查网络或代理",
            ],
          },
          {
            title: "错误码速查",
            chips: [
              "qq_auth_failed",
              "qq_intent_not_authorized",
              "qq_bot_offline_or_sandbox",
              "qq_bot_banned",
              "qq_ws_disconnected",
            ],
          },
        ],
      },
    ];
  }

  return [
    {
      id: "check",
      icon: SysInfoIcon,
      label: "接入",
      tone: "accent",
      title: "这里接入的是微信",
      summary: "接入的是微信，不是企业微信，也不是公众号。",
      sections: [
        {
          title: "接入边界",
          items: ["扫码获取微信接入账号和口令", "桌面端会定时拉取新消息", "图片和文件走单独的媒体地址"],
        },
        {
          title: "安全默认",
          body: "账号和口令只保存在当前档案，页面上会自动隐藏。",
          chips: ["不是企业微信", "不是公众号"],
        },
      ],
    },
    {
      id: "diagnosis",
      icon: SysHealthIcon,
      label: "诊断",
      tone: "warn",
      title: "常见失败诊断",
      summary: "这里只显示组件、接收状态和缺少的配置，不会显示口令。",
      sections: [
        {
          title: "快速排查",
          items: ["提示组件缺失：重新安装或更新桌面端", "提示未绑定：重新扫码或手动恢复账号", "提示已被占用：先停掉另一个正在运行的网关"],
        },
        {
          title: "日志关键词",
          chips: ["微信连接状态", "消息拉取", "网关占用"],
        },
      ],
    },
  ];
}

export function Rail({ platform }: { platform: ImPlatform }) {
  const [active, setActive] = useState<RailPanelId | null>(null);
  const panels = railPanels(platform);
  const activePanel = panels.find((panel) => panel.id === active) ?? null;

  return (
    <div className={s.contextRail} data-open={activePanel ? "true" : undefined}>
      <div className={s.railTrack} aria-label={`${IM_PLATFORM_LABELS[platform]}接入上下文`}>
        {panels.map((panel) => {
          const Icon = panel.icon;
          const isActive = active === panel.id;
          return (
            <button
              key={panel.id}
              type="button"
              className={s.railTrigger}
              data-active={isActive ? "true" : undefined}
              data-tone={panel.tone}
              aria-expanded={isActive}
              aria-controls={`${platform}-${panel.id}-panel`}
              onClick={() => setActive(isActive ? null : panel.id)}
            >
              <Icon size={16} aria-hidden="true" />
              <span className={s.railLabel}>{panel.label}</span>
              <span className={s.railDot} aria-hidden="true" />
            </button>
          );
        })}
      </div>

      {activePanel ? (
        <div className={s.contextPopover} role="dialog" aria-label={activePanel.title}>
          <button className={s.railClose} type="button" onClick={() => setActive(null)}>
            <CtrlCloseIcon size={16} aria-hidden="true" />
            收起
          </button>
          <section id={`${platform}-${activePanel.id}-panel`} className={s.railPanel}>
            <h3>{activePanel.title}</h3>
            <p>{activePanel.summary}</p>
            {activePanel.sections.map((section) => (
              <div className={s.railPanelSection} data-tone={section.tone} key={section.title}>
                <b>{section.title}</b>
                {section.body ? <span>{section.body}</span> : null}
                {section.items ? (
                  <ul className={s.compactList}>
                    {section.items.map((item) => <li key={item}>{item}</li>)}
                  </ul>
                ) : null}
                {section.chips ? (
                  <div className={s.railChips}>
                    {section.chips.map((chip) => <em key={chip}>{chip}</em>)}
                  </div>
                ) : null}
              </div>
            ))}
          </section>
        </div>
      ) : null}
    </div>
  );
}

export function ReviewTable({ rows }: { rows: Array<[string, string, string]> }) {
  return (
    <section className={`${s.section} ${s.reviewSection}`}>
      <table className={s.reviewTable}>
        <thead><tr><th>产品项</th><th>将写入的配置</th><th>状态</th></tr></thead>
        <tbody>{rows.map(([a, b, c]) => <tr key={a}><td>{a}</td><td><code>{b}</code></td><td>{c}</td></tr>)}</tbody>
      </table>
    </section>
  );
}

export function ApplyResult({ result }: { result: ImOnboardingApplyResult | null }) {
  const profileDisplay = useProfileDisplayResolver();
  if (!result) return null;
  const Icon = result.restart.ok ? SysSuccessIcon : SysFailIcon;
  return (
    <div className={s.resultBox} data-ok={result.restart.ok ? "true" : undefined}>
      <Icon size={16} />
      <div>
        <b>配置已保存到当前档案：{profileDisplay.format(result.currentProfile)}</b>
        <span>配置文件：<code>{result.envPath}</code>{result.backupPath ? <> · 备份：<code>{result.backupPath}</code></> : null}</span>
        <span>{result.restart.message}</span>
      </div>
    </div>
  );
}

export function useGatewayStartControl(): GatewayStartControl {
  const gatewayRestart = useGatewayRestartAction();
  return {
    onStart: () => void gatewayRestart.restart(),
    started: gatewayRestart.phase === "success",
    busy: gatewayRestart.busy || gatewayRestart.locked,
    message: gatewayRestart.phase === "idle" ? null : gatewayRestart.message,
  };
}

/** 扫过码以后二维码就没用了，换成进度，免得空框让人以为出错。 */
export function QrProgress({ status, message }: { status: string; message?: string | null }) {
  const failed = status === "expired" || status === "denied" || status === "failed";
  const done = status === "confirmed";
  const Icon = failed ? SysFailIcon : done ? SysSuccessIcon : SysClockIcon;
  return (
    <div className={s.actionFeedback} data-tone={failed ? "error" : done ? "ok" : "info"} role="status">
      <div>
        <b>{statusText(status)}</b>
        <span>{message}</span>
      </div>
      <Icon size={20} aria-hidden="true" />
    </div>
  );
}

export function QrSaveFeedback({
  save,
  onRetry,
  onRetryEnable,
  savingLabel = "正在验证密钥、保存并启动…",
}: {
  save: QrImSave;
  onRetry?: () => void;
  onRetryEnable?: () => void;
  savingLabel?: string;
}) {
  return (
    <>
      {save.state === "saving" ? <div className={s.summaryLine} role="status">{savingLabel}</div> : null}
      {save.error ? (
        <div className={s.errorBox} role="alert">
          <SysFailIcon size={16} />
          <span>{save.error}</span>
          {onRetry ? <button className={s.inlineBtn} type="button" onClick={onRetry}>再试一次</button> : null}
        </div>
      ) : null}
      <ApplyResult result={save.result} />
      {save.enableError ? (
        <div className={s.errorBox} role="alert">
          <SysFailIcon size={16} />
          <span>凭据已保存，但重新启用平台失败：{save.enableError}</span>
          {onRetryEnable ? <button className={s.inlineBtn} type="button" onClick={onRetryEnable}>重试启用</button> : null}
        </div>
      ) : null}
    </>
  );
}

/** 不替用户改设置，只说清现状和怎么收紧。 */
export function PlatformOpenNotice({
  platformLabel,
  unsure,
  gatewayStart,
}: {
  platformLabel: string;
  unsure: boolean;
  gatewayStart: GatewayStartControl;
}) {
  return (
    <div className={s.errorBox} role="alert">
      <SysFailIcon size={16} />
      <span>
        {unsure
          ? "这里读不准谁能用，以内核设置为准：可能找得到机器人的人都能用。想确保逐个允许："
          : "现在找得到机器人的人都能用，不用你允许。想改成逐个允许："}在环境设置里关掉“{platformLabel}允许所有人”，并去掉允许名单里的 *（也检查 GATEWAY_ALLOW_ALL_USERS、GATEWAY_ALLOWED_USERS，以及 config.yaml 里的 allowed_users 和 allow_all_users），保存后重启网关。
        {gatewayStart.message ? ` ${gatewayStart.message}` : null}
      </span>
      <Link className={s.inlineBtn} to="/env-vars">打开环境设置</Link>
      <button className={s.inlineBtn} type="button" onClick={gatewayStart.onStart} disabled={gatewayStart.busy}>重启网关</button>
    </div>
  );
}

export { HomeChannelCard } from "@/components/messaging/home-channel-card";
export { DisconnectPlatformSection } from "@/components/messaging/disconnect-platform-section";

/** 保存成功但重启失败时，观测网关 PID 变化以判断是否已由别处启动并生效。 */
export function resolveRecoveredSave(
  save: QrImSave,
  gatewayPid: number | null,
  recovered: ImOnboardingApplyResult | null,
): QrImSave {
  const { result, gatewayBefore } = save;
  if (!result || result.restart.ok) return save;
  const replaced = gatewayBefore !== undefined && gatewayPid !== null && gatewayPid !== gatewayBefore;
  if (!replaced && result !== recovered) return save;
  return {
    ...save,
    result: {
      ...result,
      restart: { ...result.restart, ok: true, message: "网关后来已经启动，正在使用新配置。" },
    },
  };
}
