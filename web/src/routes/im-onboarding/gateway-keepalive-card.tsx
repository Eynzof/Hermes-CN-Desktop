import { useState } from "react";
import { formatOperationError } from "@/lib/error-normalizer";
import { Link } from "react-router-dom";
import { AiTurboIcon, NavExternalIcon } from "@hermes/icons";
import { Switch } from "@hermes/shared-ui";
import { useAutostart } from "@/hooks/use-autostart";
import {
  useBackgroundService,
  useSaveBackgroundSettings,
  useWakeReconnect,
} from "@/hooks/use-background-service";
import { useMessagingPlatform } from "@/hooks/use-im-onboarding";
import { useStatus } from "@/hooks/use-status";
import {
  DEFAULT_BACKGROUND_SETTINGS,
  formatTimestampLabel,
  wakeReasonLabel,
  watchdogPhaseLabel,
} from "@/lib/background-service";
import { IM_PLATFORM_LABELS, type ImOnboardingPlatform } from "@/lib/im-onboarding-diagnostics";
import { runtime } from "@/lib/runtime";
import s from "../im-onboarding.module.css";
import c from "./im-cards.module.css";

export function GatewayReadyStrip({
  platform,
  gatewayRunning,
}: {
  platform: ImOnboardingPlatform;
  gatewayRunning?: boolean;
}) {
  const label = IM_PLATFORM_LABELS[platform];
  return (
    <div className={s.reassureBar}>
      <div className={s.reassureLeft}>
        <span
          className={s.statusDot}
          data-tone={gatewayRunning === false ? "warn" : "ok"}
          aria-hidden="true"
        />
        <span>
          <strong>{gatewayRunning === false ? "消息网关待启动" : "消息网关已就绪"}</strong>
          {` · 接入${label}后，关闭桌面窗口仍会在后台常驻收发消息，合盖唤醒自动重连。`}
        </span>
      </div>
      <Link className={s.linkText} to="/background">
        <span>后台保活设置</span>
        <NavExternalIcon size={12} aria-hidden="true" />
      </Link>
    </div>
  );
}

export function GatewayKeepaliveCard({ platform }: { platform: ImOnboardingPlatform }) {
  const isRemote = runtime.isRemote();
  const { supported: bridgeSupported, data: snapshot } = useBackgroundService();
  const saveSettings = useSaveBackgroundSettings();
  const wakeReconnect = useWakeReconnect();
  const autostart = useAutostart();
  const { data: status } = useStatus();
  const { data: platformInfo } = useMessagingPlatform(platform);
  const [notice, setNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  const settings = snapshot?.settings ?? DEFAULT_BACKGROUND_SETTINGS;
  const gateway = snapshot?.gateway;
  const platformGatewayStopped =
    platformInfo?.state === "gateway_stopped" || platformInfo?.gateway_running === false;
  const statusGatewayStopped = status?.gateway_running === false;
  const gatewayRunning =
    !platformGatewayStopped &&
    !statusGatewayStopped &&
    Boolean(gateway?.running ?? status?.gateway_running);
  const effectivePhase =
    gateway?.watchdogPhase === "paused" || gateway?.watchdogPhase === "starting"
      ? gateway.watchdogPhase
      : gatewayRunning
        ? (gateway?.watchdogPhase ?? "running")
        : "off";
  const watchdogInfo = watchdogPhaseLabel(effectivePhase);
  const pillLabel =
    effectivePhase === "paused"
      ? "重连已暂停"
      : effectivePhase === "starting"
        ? "正在启动 / 重连"
        : gatewayRunning
          ? "后台守护中"
          : "待命";
  const pillTone =
    effectivePhase === "paused"
      ? "error"
      : gatewayRunning
        ? "ok"
        : watchdogInfo.tone;

  const closeKeepsBackground = settings.closeBehavior !== "quit-all";
  const toggleDisabled = isRemote || !bridgeSupported || saveSettings.isPending;

  const handlePatch = async (patch: Parameters<typeof saveSettings.mutateAsync>[0]) => {
    setNotice(null);
    try {
      await saveSettings.mutateAsync(patch);
    } catch (error) {
      setNotice({
        tone: "error",
        text: formatOperationError(error, "保存后台设置"),
      });
    }
  };

  const handleWake = async () => {
    setNotice(null);
    try {
      const res = await wakeReconnect.mutateAsync();
      setNotice({
        tone: "ok",
        text: res.coreWakeAcknowledged
          ? "已唤醒后台守护并通知内核立即重连消息平台。"
          : "已唤醒后台守护并开始重连消息平台。",
      });
    } catch (error) {
      setNotice({
        tone: "error",
        text: formatOperationError(error, "唤醒重连", "connection"),
      });
    }
  };

  const closeDesc =
    platform === "weixin"
      ? "关闭主窗口留驻菜单栏托盘，微信消息照常接收"
      : "关闭主窗口留驻菜单栏托盘，不中断消息收发";
  const wakeDesc = gateway?.lastWakeAtMs
    ? `上次自动重连：${formatTimestampLabel(gateway.lastWakeAtMs)}（${wakeReasonLabel(gateway.lastWakeReason)}）`
    : platform === "weixin"
      ? "若登录态失效，页面顶部与托盘会提示一键重扫"
      : "系统从睡眠唤醒或网络恢复在线时自动重连消息平台";

  return (
    <section className={`${s.card} ${s.cardCompact}`} aria-label="消息网关与后台常驻">
      <div className={s.cardHead}>
        <div className={s.cardTitleGroup}>
          <h2 className={s.cardTitle}>消息网关与后台常驻</h2>
          <span className={s.statusPill} data-tone={pillTone}>
            <span className={s.statusDot} data-tone={pillTone} aria-hidden="true" />
            <span>{pillLabel}</span>
          </span>
        </div>
        <div className={s.cardActions}>
          {bridgeSupported && !isRemote ? (
            <button
              type="button"
              className={`${s.btn} ${s.btnSm}`}
              onClick={() => void handleWake()}
              disabled={wakeReconnect.isPending}
            >
              <AiTurboIcon size={12} aria-hidden="true" />
              <span>{wakeReconnect.isPending ? "唤醒中…" : "立即唤醒重连"}</span>
            </button>
          ) : null}
          <Link className={s.linkText} to="/background">
            <span>完整后台设置</span>
            <NavExternalIcon size={12} aria-hidden="true" />
          </Link>
        </div>
      </div>

      {bridgeSupported ? (
        <div className={c.toggleGrid}>
          <div className={c.toggleTile}>
            <div className={c.toggleCopy}>
              <span className={c.toggleTitle}>关闭窗口保持后台运行</span>
              <span className={c.toggleDesc}>{closeDesc}</span>
            </div>
            <Switch
              aria-label="关闭窗口保持后台运行"
              checked={closeKeepsBackground}
              disabled={toggleDisabled}
              onCheckedChange={(checked) =>
                void handlePatch({
                  closeBehavior: checked ? "keep-background" : "quit-all",
                })
              }
            />
          </div>

          <div className={c.toggleTile}>
            <div className={c.toggleCopy}>
              <span className={c.toggleTitle}>开机静默自启</span>
              <span className={c.toggleDesc}>
                {autostart.note || "登录系统后在后台自动启动内核与消息网关"}
              </span>
            </div>
            <Switch
              aria-label="开机静默自启"
              checked={autostart.enabled}
              disabled={
                isRemote ||
                !autostart.supported ||
                Boolean(autostart.note && !autostart.enabled)
              }
              onCheckedChange={(checked) => void autostart.setEnabled(checked)}
            />
          </div>

          <div className={c.toggleTile}>
            <div className={c.toggleCopy}>
              <span className={c.toggleTitle}>合盖唤醒与断网自动重连</span>
              <span className={c.toggleDesc}>{wakeDesc}</span>
            </div>
            <Switch
              aria-label="合盖唤醒与断网自动重连"
              checked={settings.wakeReconnectEnabled}
              disabled={toggleDisabled}
              onCheckedChange={(checked) =>
                void handlePatch({ wakeReconnectEnabled: checked })
              }
            />
          </div>

          <div className={c.toggleTile}>
            <div className={c.toggleCopy}>
              <span className={c.toggleTitle}>插电 7×24 防休眠（主机模式）</span>
              <span className={c.toggleDesc}>
                接通电源时阻止系统休眠，切换电池自动恢复
              </span>
            </div>
            <Switch
              aria-label="插电 7×24 防休眠（主机模式）"
              checked={settings.preventSleepOnAcGateway}
              disabled={toggleDisabled}
              onCheckedChange={(checked) =>
                void handlePatch({ preventSleepOnAcGateway: checked })
              }
            />
          </div>
        </div>
      ) : (
        <div className={c.browserFallbackRow} role="status">
          <span>
            当前处于浏览器或非桌面宿主页（网关状态：{gatewayRunning ? "运行中" : "未运行"}）。在桌面客户端中可直接配置关闭窗口保活、开机自启与插电防休眠。
          </span>
        </div>
      )}

      {notice ? (
        <div className={s.inlineNotice} data-tone={notice.tone} role="status">
          <span>{notice.text}</span>
        </div>
      ) : null}
    </section>
  );
}
