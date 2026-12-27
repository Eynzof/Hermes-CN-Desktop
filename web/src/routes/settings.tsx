import { interfaceScaleOptions } from "@/lib/interface-scale";
import { useSoftwareUpdate } from "@/hooks/use-software-update";
import { showsUpdateIndicator, updateStatusLabel } from "@/lib/software-update";
import { useState, useMemo, useEffect, useLayoutEffect, useRef, useCallback, type CSSProperties } from "react";
import { useAtom, useAtomValue } from "jotai";
import { useNavigate } from "react-router-dom";
import {
  AiGitBranchIcon,
  AiTerminalIcon,
  ChatCopyIcon,
  ChatForkIcon,
  CtrlCloseIcon,
  DocDownloadIcon,
  DocFolderOpenIcon,
  DocUploadIcon,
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
  SysInfoIcon,
  SysShieldOkIcon,
  SysSuccessIcon,
  SysWarnIcon,
  UiCommunityIcon,
  UiOrgIcon,
} from "@hermes/icons";
import { Alert, Button, Dialog, Field, Input, LoadingState, Select, StatusDot, useTheme, type ThemeConfig } from "@hermes/shared-ui";
import { useConfig, useConfigDefaults, useConfigSchema, useSaveConfig } from "@/hooks/use-config";
import { useSkills, useToggleSkill } from "@/hooks/use-skills";
import { cronJobProfile, useCronJobs, useCreateCronJob, useDeleteCronJob, useCronAction } from "@/hooks/use-cron";
import { useAutostart } from "@/hooks/use-autostart";
import { useLogs } from "@/hooks/use-logs";
import { useStatus } from "@/hooks/use-status";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { useYoloMode, useSetYoloMode, isYoloModeSupported } from "@/hooks/use-yolo-mode";
import { useGatewayRestartAction } from "@/hooks/use-gateway-restart";
import {
  useRuntimeInfo,
} from "@/hooks/use-runtime-update";
import {
  CONVERSATION_FONT_SIZE_OPTIONS,
  DEFAULT_ASSISTANT_BLOB_ID,
  DEFAULT_ASSISTANT_DISPLAY_NAME,
  assistantAvatarDataUrlAtom,
  assistantDisplayNameAtom,
  composerSubmitShortcutAtom,
  conversationFontSizeAtom,
  notifyOnApprovalAtom,
  notifyOnCompleteAtom,
  notifyOnCronAtom,
  notifyOnlyBackgroundAtom,
  notifySoundAtom,
  notifySystemAtom,
  profileSwitchingAtom,
  showReasoningAtom,
  telemetryEnabledAtom,
  normalizeAssistantDisplayName,
  type ConversationFontSizeMode,
} from "@/stores/ui";
import { playChime, shouldPlayFallbackSound } from "@/lib/notifications";
import { openExternalUrl } from "@/lib/external-links";
import { detectHostOS, runtime } from "@/lib/runtime";
import { DESKTOP_VERSION, versionLabel } from "@/lib/build-info";
import {
  approvalModeConfigValue,
  approvalModeLabel,
  effectiveApprovalMode,
  isApprovalModeAvailable,
  kernelDefaultApprovalMode,
  type ApprovalMode,
} from "@/lib/approval-mode";
import { buildNestedConfigUpdate, mergeConfigUpdate } from "@/lib/config-update";
import { translateConfigField, translateConfigOption } from "@/lib/config-translations";
import { gatewayRestartButtonLabel, gatewayRestartTitle } from "@/lib/gateway-restart";
import { composerModifiedEnterLabel, type ComposerSubmitShortcut } from "@/lib/composer-submit-shortcut";
import type { ConfigSchemaField, CronJob, DesktopUpdateCheckResult, RuntimeInfo, RuntimeUpdateCheckResult } from "@hermes/protocol";
import { CopyButton } from "@/components/ui/copy-button";
import { TELEMETRY_PRIVACY_URL, TELEMETRY_SETTINGS_SUMMARY } from "@/lib/telemetry";
import { DiagnosticCopyButton } from "@/components/ui/diagnostic-copy-button";
import { useCommunityFeed } from "@/hooks/use-community-feed";
import { useAboutConfig } from "@/hooks/use-about-config";
import { BlobAvatar } from "@/components/bots/blob-avatar";
import { HermesLogoMark } from "@/components/brand/hermes-logo-mark";
import { WandermindsMark } from "@/components/brand/wanderminds-mark";
import { SettingsHero } from "./settings-hero";
import { ManagedRuntimePanel } from "./managed-runtime-panel";
import { ArtifactSandboxOfflineSetting } from "@/components/artifacts/artifact-sandbox-setting";
import s from "./settings.module.css";

/* ── General ─────────────────────────────────────────────────────────── */

interface SettingsSectionProps {
  showHeading?: boolean;
}

export function GeneralSection({ showHeading = true }: SettingsSectionProps) {
  const [showReasoning, setShowReasoning] = useAtom(showReasoningAtom);
  const [telemetryEnabled, setTelemetryEnabled] = useAtom(telemetryEnabledAtom);
  const [composerSubmitShortcut, setComposerSubmitShortcut] = useAtom(composerSubmitShortcutAtom);
  const [assistantDisplayName, setAssistantDisplayName] = useAtom(assistantDisplayNameAtom);
  const [assistantAvatarDataUrl, setAssistantAvatarDataUrl] = useAtom(assistantAvatarDataUrlAtom);
  const autostart = useAutostart();
  const avatarInputRef = useRef<HTMLInputElement | null>(null);
  const [assistantProfileError, setAssistantProfileError] = useState("");

  const handleAssistantNameChange = (value: string) => {
    setAssistantProfileError("");
    setAssistantDisplayName(value);
  };

  const handleAvatarFile = async (file: File | undefined) => {
    if (!file) return;
    setAssistantProfileError("");
    if (!file.type.startsWith("image/")) {
      setAssistantProfileError("请选择 PNG、JPG、WebP、GIF 或 SVG 格式的图片。");
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      setAssistantProfileError("头像图片不能超过 2 MB。");
      return;
    }
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ""));
        reader.onerror = () => reject(reader.error ?? new Error("读取头像失败"));
        reader.readAsDataURL(file);
      });
      if (!dataUrl.startsWith("data:image/")) {
        setAssistantProfileError("不支持这种图片格式，请换一张试试。");
        return;
      }
      setAssistantAvatarDataUrl(dataUrl);
    } catch (error) {
      setAssistantProfileError(error instanceof Error ? error.message : "读取头像失败");
    } finally {
      if (avatarInputRef.current) avatarInputRef.current.value = "";
    }
  };

  return (
    <div className={s.commonStack}>
      {showHeading && <h2 className={s.heading}>常规</h2>}

      <section className={s.commonGroup}>
        <h3 className={s.commonGroupTitle}>对话与输入</h3>
        <div className={s.rowGroup}>
          <Row label="显示推理过程" sub="在对话中展示模型的思考过程" right={
            <RadioGroup value={showReasoning ? "on" : "off"} options={[{ value: "off", label: "隐藏" }, { value: "on", label: "显示" }]} onChange={(v) => setShowReasoning(v === "on")} />
          } />
          <Row label="发送快捷键" sub="控制对话输入框的提交方式；未触发发送的 Enter 会保留为换行。" right={
            <RadioGroup value={composerSubmitShortcut} options={[{ value: "enter", label: "Enter 发送" }, { value: "ctrl-enter", label: `${composerModifiedEnterLabel()} 发送` }]} onChange={(v) => setComposerSubmitShortcut(v as ComposerSubmitShortcut)} />
          } />
          {autostart.supported && (
            <Row label="开机自启" sub={autostart.note || "登录系统后自动启动，不弹出窗口，从托盘图标打开"} right={
              <RadioGroup value={autostart.enabled ? "on" : "off"} options={[{ value: "off", label: "关闭" }, { value: "on", label: "开启" }]} onChange={(v) => void autostart.setEnabled(v === "on")} />
            } />
          )}
        </div>
      </section>

      <section className={s.commonGroup}>
        <h3 className={s.commonGroupTitle}>助手外观</h3>
        <div className={s.rowGroup}>
          <Row label="Hermes 名称" sub="显示在 Hermes 回复上方的名字，留空则用“Hermes”。" right={
            <div className={s.assistantProfileControl}>
              <input
                className={s.assistantNameInput}
                value={assistantDisplayName === DEFAULT_ASSISTANT_DISPLAY_NAME ? "" : assistantDisplayName}
                placeholder={DEFAULT_ASSISTANT_DISPLAY_NAME}
                maxLength={40}
                onChange={(event) => handleAssistantNameChange(event.target.value)}
                onBlur={(event) => setAssistantDisplayName(normalizeAssistantDisplayName(event.target.value))}
              />
              {assistantDisplayName !== DEFAULT_ASSISTANT_DISPLAY_NAME ? (
                <button
                  type="button"
                  className={s.iconPlainButton}
                  onClick={() => handleAssistantNameChange("")}
                  title="恢复默认名称"
                >
                  <CtrlCloseIcon size={12} />
                </button>
              ) : null}
            </div>
          } />
          <Row label="Hermes 头像" sub="显示在 Hermes 的回复旁边，未自定义时使用默认头像。" right={
            <div className={s.assistantAvatarControl}>
              <input
                ref={avatarInputRef}
                className={s.hiddenFileInput}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
                onChange={(event) => void handleAvatarFile(event.target.files?.[0])}
              />
              {assistantAvatarDataUrl ? (
                <img className={s.assistantAvatarPreview} src={assistantAvatarDataUrl} alt="Hermes 头像预览" />
              ) : (
                <span className={s.assistantAvatarPlaceholder} title="当前使用默认小团子头像">
                  <BlobAvatar id={DEFAULT_ASSISTANT_BLOB_ID} size={36} />
                </span>
              )}
              <button type="button" className={s.btn} onClick={() => avatarInputRef.current?.click()}>
                <DocUploadIcon size={12} /> 上传
              </button>
              {assistantAvatarDataUrl ? (
                <button type="button" className={s.btn} onClick={() => { setAssistantProfileError(""); setAssistantAvatarDataUrl(""); }}>
                  移除
                </button>
              ) : null}
            </div>
          } />
        </div>
        {assistantProfileError ? <p className={s.assistantProfileError}>{assistantProfileError}</p> : null}
        <p className={s.assistantProfileStorageHint}>名称和头像只影响桌面端的显示，不会改变模型本身。清空名称、移除头像即可恢复默认。</p>
      </section>

      <section className={s.commonGroup}>
        <h3 className={s.commonGroupTitle}>安全与隐私</h3>
        <div className={s.rowGroup}>
          <Row label="使用统计" sub={<>{TELEMETRY_SETTINGS_SUMMARY}<button type="button" className={s.inlineLinkButton} onClick={() => void openExternalUrl(TELEMETRY_PRIVACY_URL)}>隐私说明</button></>} right={
            <RadioGroup value={telemetryEnabled ? "on" : "off"} options={[{ value: "off", label: "关闭" }, { value: "on", label: "开启" }]} onChange={(v) => setTelemetryEnabled(v === "on")} />
          } />
        </div>
        <ArtifactSandboxOfflineSetting />
        <ApprovalModeSection />
      </section>
    </div>
  );
}

/* ── Notifications ───────────────────────────────────────────────────── */

type NotifyTestState =
  | { phase: "idle" }
  | { phase: "sending" }
  | { phase: "ok"; message: string }
  | { phase: "error"; message: string };

export function NotificationSection({ showHeading = true }: SettingsSectionProps) {
  const [notifySystem, setNotifySystem] = useAtom(notifySystemAtom);
  const [notifySound, setNotifySound] = useAtom(notifySoundAtom);
  const [notifyOnComplete, setNotifyOnComplete] = useAtom(notifyOnCompleteAtom);
  const [notifyOnApproval, setNotifyOnApproval] = useAtom(notifyOnApprovalAtom);
  const [notifyOnCron, setNotifyOnCron] = useAtom(notifyOnCronAtom);
  const [notifyOnlyBackground, setNotifyOnlyBackground] = useAtom(notifyOnlyBackgroundAtom);
  const [testState, setTestState] = useState<NotifyTestState>({ phase: "idle" });

  const allChannelsOff = !notifySystem && !notifySound;
  const toggleOptions = [{ value: "off", label: "关闭" }, { value: "on", label: "开启" }];

  const handleTestNotification = async () => {
    const bridge = window.hermesDesktop;
    if (typeof bridge?.desktopNotify !== "function") {
      setTestState({ phase: "error", message: "系统通知只在桌面端可用，网页版无法测试" });
      return;
    }
    setTestState({ phase: "sending" });
    try {
      const result = await bridge.desktopNotify({
        kind: "test",
        title: "Hermes 通知测试",
        body: "看到这条通知，说明一切正常。macOS 第一次使用时会请求通知权限。",
        showSystemNotification: notifySystem,
        withSound: notifySound,
        respectFocus: false,
        requestAttention: false,
      });
      // 复用真实链路的兜底判定，让用户能预听系统通知关闭时的提示音。
      const previewSettings = {
        system: notifySystem,
        sound: notifySound,
        onComplete: true,
        onApproval: true,
        onCron: true,
        onlyBackground: false,
      };
      if (shouldPlayFallbackSound(previewSettings, result)) playChime();
      if (result.error) {
        setTestState({
          phase: "error",
          message: `系统通知发送失败：${result.error}。请到系统设置里检查 Hermes 的通知权限。`,
        });
      } else if (notifySystem && result.delivered) {
        setTestState({ phase: "ok", message: "已发送，请留意系统通知" });
      } else if (notifySound) {
        setTestState({ phase: "ok", message: "已播放提示音（系统通知没有开启）" });
      } else {
        setTestState({ phase: "ok", message: "系统通知和提示音都没有开启，所以这次测试不会有任何提醒" });
      }
    } catch (err) {
      setTestState({
        phase: "error",
        message: `测试失败：${err instanceof Error ? err.message : String(err)}`,
      });
    }
  };

  const testSub =
    testState.phase === "ok" || testState.phase === "error"
      ? testState.message
      : "检查是否已授予通知权限（窗口在前台也会发送）";

  return (
    <div>
      {showHeading && <h2 className={s.heading}>通知</h2>}
      <Row label="系统通知" sub="有需要你处理的事情时，通过系统通知提醒你" right={
        <RadioGroup value={notifySystem ? "on" : "off"} options={toggleOptions} onChange={(v) => setNotifySystem(v === "on")} />
      } />
      <Row label="提示音" sub="提醒时播放声音。开启系统通知时使用系统自带的提示音" right={
        <RadioGroup value={notifySound ? "on" : "off"} options={toggleOptions} onChange={(v) => setNotifySound(v === "on")} />
      } />
      <Row label="回复完成时通知" sub="Hermes 回复完毕或出错时提醒" right={
        <RadioGroup value={notifyOnComplete ? "on" : "off"} options={toggleOptions} onChange={(v) => setNotifyOnComplete(v === "on")} />
      } />
      <Row label="需要确认时通知" sub="Hermes 等你批准命令时提醒，并在任务栏或 Dock 上闪烁提示" right={
        <RadioGroup value={notifyOnApproval ? "on" : "off"} options={toggleOptions} onChange={(v) => setNotifyOnApproval(v === "on")} />
      } />
      <Row label="定时任务有结果时通知" sub="结果只存在本机、运行失败或没发出去时提醒；已经发到飞书、微信等的不重复提醒" right={
        <RadioGroup value={notifyOnCron ? "on" : "off"} options={toggleOptions} onChange={(v) => setNotifyOnCron(v === "on")} />
      } />
      <Row label="仅在后台时通知" sub="开启后，窗口在前台时不打扰你" right={
        <RadioGroup value={notifyOnlyBackground ? "on" : "off"} options={toggleOptions} onChange={(v) => setNotifyOnlyBackground(v === "on")} />
      } />
      {allChannelsOff && (
        <p className={s.desc}>系统通知和提示音都已关闭，上面的提醒开关暂时不会生效。</p>
      )}
      <Row label="发送测试通知" sub={testSub} right={
        <Button
          type="button"
          variant="outline"
          loading={testState.phase === "sending"}
          onClick={() => void handleTestNotification()}
        >
          测试
        </Button>
      } />
    </div>
  );
}

export function ThemeSection({ showHeading = true }: SettingsSectionProps) {
  const { config, update } = useTheme();
  const [conversationFontSize, setConversationFontSize] = useAtom(conversationFontSizeAtom);
  const activeFontSizeOption =
    CONVERSATION_FONT_SIZE_OPTIONS.find((option) => option.value === conversationFontSize)
    ?? CONVERSATION_FONT_SIZE_OPTIONS[1];

  return (
    <div>
      {showHeading && <h2 className={s.heading}>主题</h2>}
      <div className={s.appearancePanel}>
        <div className={s.appearanceHeader}>
          <div className={s.appearanceHeaderText}>
            <h3>界面外观</h3>
            <p>默认的社区主题以黑白灰为主，其他主题也可以继续使用。</p>
          </div>
        </div>

        <AppearanceRow
          label="主题"
          sub="重点维护「社区浅色」与「社区深色」双主题；其余 4 套皮肤已冻结维护，仅作兼容保留。"
          right={
            <ThemeSkinPicker
              value={config.theme}
              onChange={(theme) => update({ theme })}
            />
          }
        />
        <AppearanceRow
          label="界面缩放"
          sub="整体放大或缩小界面，文字、间距和图标一起缩放，适合高分屏或 4K 显示器。默认 100%。"
          right={
            <RadioGroup value={config.scale} options={interfaceScaleOptions} onChange={(v) => update({ scale: v as ThemeConfig["scale"] })} />
          }
        />
        <AppearanceRow
          label="密度"
          sub="调整列表和卡片的上下间距。默认为“舒适”。"
          right={
            <RadioGroup value={config.density} options={[{ value: "compact", label: "紧凑" }, { value: "comfortable", label: "舒适" }]} onChange={(v) => update({ density: v as ThemeConfig["density"] })} />
          }
        />
        <AppearanceRow
          label="对话字号"
          sub="只调整对话正文的字号，代码块、工具日志和输入框不受影响。"
          right={
            <div className={s.fontSizeControlStack}>
              <RadioGroup
                value={conversationFontSize}
                options={CONVERSATION_FONT_SIZE_OPTIONS.map((option) => ({ value: option.value, label: option.label }))}
                onChange={(v) => setConversationFontSize(v as ConversationFontSizeMode)}
              />
              <p
                className={s.fontSizePreview}
                style={{
                  fontSize: activeFontSizeOption.fontSize,
                  lineHeight: activeFontSizeOption.lineHeight,
                }}
              >
                预览：这是一段对话正文示例，调节上方档位可实时感受阅读节奏。
              </p>
            </div>
          }
        />
      </div>
    </div>
  );
}

const THEME_SKINS: Array<{
  value: ThemeConfig["theme"];
  label: string;
  sub: string;
  chrome: string;
  canvas: string;
  pane: string;
  soft: string;
  text: string;
  accent: string;
}> = [
  {
    value: "light",
    label: "浅色",
    sub: "明亮柔和",
    chrome: "#f5f2ec",
    canvas: "#fbfaf7",
    pane: "#ffffff",
    soft: "#ede8df",
    text: "#232120",
    accent: "#ff7a3d",
  },
  {
    value: "light-modern",
    label: "社区浅色",
    sub: "左灰右白 · 清爽中性",
    chrome: "#f5f5f6",
    canvas: "#ffffff",
    pane: "#ffffff",
    soft: "#ebedf0",
    text: "#18181b",
    accent: "#18181b",
  },
  {
    value: "dark",
    label: "经典深色",
    sub: "暖墨颗粒",
    chrome: "#0a0908",
    canvas: "#11100e",
    pane: "#1c1a17",
    soft: "#2a2724",
    text: "#faf7f0",
    accent: "#ff7a3d",
  },
  {
    value: "dark-modern",
    label: "社区深色",
    sub: "炭黑与暖白",
    chrome: "#0a0a0a",
    canvas: "#111111",
    pane: "#181818",
    soft: "#262626",
    text: "#f1f1ef",
    accent: "#f1f1ef",
  },
  {
    value: "dracula",
    label: "Dracula",
    sub: "紫粉高对比",
    chrome: "#21222c",
    canvas: "#282a36",
    pane: "#343746",
    soft: "#44475a",
    text: "#f8f8f2",
    accent: "#bd93f9",
  },
  {
    value: "catppuccin-mocha",
    label: "Catppuccin Mocha",
    sub: "柔和蓝灰",
    chrome: "#181825",
    canvas: "#1e1e2e",
    pane: "#262637",
    soft: "#313244",
    text: "#cdd6f4",
    accent: "#cba6f7",
  },
];

function AppearanceRow({
  label,
  sub,
  right,
  meta,
}: {
  label: string;
  sub: string;
  right: React.ReactNode;
  meta?: string;
}) {
  return (
    <div className={s.appearanceRow}>
      <div className={s.appearanceRowText}>
        <div className={s.appearanceRowLabel}>{label}</div>
        <div className={s.appearanceRowSub}>{sub}</div>
      </div>
      <div className={s.appearanceRowControl}>{right}</div>
      {meta ? <div className={s.appearanceRowMeta}>{meta}</div> : null}
    </div>
  );
}

function ThemeSkinPicker({
  value,
  onChange,
}: {
  value: ThemeConfig["theme"];
  onChange: (theme: ThemeConfig["theme"]) => void;
}) {
  return (
    <div className={s.skinPicker} role="radiogroup" aria-label="主题皮肤">
      {THEME_SKINS.map((skin) => {
        const active = skin.value === value;
        const style = {
          "--skin-chrome": skin.chrome,
          "--skin-canvas": skin.canvas,
          "--skin-pane": skin.pane,
          "--skin-soft": skin.soft,
          "--skin-text": skin.text,
          "--skin-accent": skin.accent,
        } as CSSProperties;
        return (
          <button
            key={skin.value}
            type="button"
            className={s.skinCard}
            style={style}
            role="radio"
            aria-checked={active}
            data-active={active ? "true" : undefined}
            data-tier={skin.value === "light-modern" || skin.value === "dark-modern" ? "primary" : "frozen"}
            onClick={() => onChange(skin.value)}
          >
            <span className={s.skinPreview} aria-hidden="true">
              <span className={s.skinPreviewTop}>
                <span className={s.skinPreviewDot} />
                <span className={s.skinPreviewPill} />
              </span>
              <span className={s.skinPreviewMain}>
                <span className={s.skinPreviewRail}>
                  <span />
                  <span />
                </span>
                <span className={s.skinPreviewCanvas}>
                  <span className={s.skinPreviewCard}>
                    <span className={s.skinPreviewLine} />
                    <span className={s.skinPreviewLineShort} />
                  </span>
                  <span className={s.skinPreviewAccent} />
                </span>
              </span>
            </span>
            <span className={s.skinCopy}>
              <span className={s.skinTitle}>{skin.label}</span>
              <span className={s.skinSub}>{skin.sub}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

/* ── Approval mode ───────────────────────────────────────────────────── */

const APPROVAL_MODE_DESC: Record<ApprovalMode, string> = {
  default: "每条有风险的命令都先请你确认再执行。最稳妥，但需要你在场。",
  smart: "先让辅助模型判断风险：低风险的直接执行，高风险的直接拒绝，拿不准时再问你。",
  yolo: "所有有风险的命令都自动批准。请只在可信或隔离的环境中使用。",
};

function ApprovalModeSection() {
  const activeProfile = useActiveProfileName();
  const navigate = useNavigate();
  const { data: config } = useConfig();
  const { data: schema } = useConfigSchema();
  const { data: configDefaults } = useConfigDefaults();
  const saveConfig = useSaveConfig();
  const { data: yolo } = useYoloMode();
  const setYolo = useSetYoloMode();
  const restartInFlight = useAtomValue(profileSwitchingAtom).active;
  const sectionRef = useRef<HTMLDivElement | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [pendingMode, setPendingMode] = useState<ApprovalMode | null>(null);
  const [error, setError] = useState("");

  const approvalOptions = schema?.fields["approvals.mode"]?.options ?? [];
  const rawConfigMode = getNestedValue(config, "approvals.mode");
  const yoloEnabled = !!yolo?.enabled;
  const yoloEffective = !!yolo?.effective;
  // “默认”标在内核没设置时实际生效的模式上（v1.0 与 0.9.x 内核都是 smart）。
  const defaultMode = kernelDefaultApprovalMode(configDefaults);
  const currentMode: ApprovalMode =
    yoloEnabled || yoloEffective ? "yolo" : effectiveApprovalMode(rawConfigMode, defaultMode);
  const yoloPending = yolo != null && yolo.enabled !== yolo.effective;
  const busy = saveConfig.isPending || setYolo.isPending || restartInFlight || pendingMode !== null;
  const smartAvailable = isApprovalModeAvailable("smart", approvalOptions, schema?.fields);
  const yoloAvailable = isYoloModeSupported() || isApprovalModeAvailable("yolo", approvalOptions);

  useEffect(() => {
    const focusFromHash = () => {
      if (window.location.hash !== "#approval-mode") return;
      window.requestAnimationFrame(() => {
        const el = sectionRef.current;
        if (!el) return;
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        el.focus({ preventScroll: true });
      });
    };
    focusFromHash();
    window.addEventListener("hashchange", focusFromHash);
    return () => window.removeEventListener("hashchange", focusFromHash);
  }, []);

  const saveApprovalMode = async (mode: ApprovalMode) => {
    if (!config) throw new Error("配置还没加载完，请稍后再试");
    const nextValue = approvalModeConfigValue(mode, approvalOptions);
    const nextConfig = mergeConfigUpdate(config, buildNestedConfigUpdate("approvals.mode", nextValue));
    await saveConfig.mutateAsync(nextConfig);
  };

  const applyMode = async (mode: ApprovalMode) => {
    if (busy) return;
    if (mode === "smart" && !smartAvailable) {
      setError("当前版本还不支持智能审批，请先更新 Hermes。");
      return;
    }
    if (mode === "yolo") {
      if (!yoloAvailable) {
        setError("当前环境不支持 YOLO 模式。");
        return;
      }
      setAcknowledged(false);
      setConfirmOpen(true);
      return;
    }

    setPendingMode(mode);
    setError("");
    try {
      await saveApprovalMode(mode);
      if ((yoloEnabled || yoloEffective) && isYoloModeSupported()) {
        await setYolo.mutateAsync(false);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err || "审批模式保存失败"));
    } finally {
      setPendingMode(null);
    }
  };

  const confirmEnableYolo = async () => {
    if (busy || !acknowledged) return;
    setConfirmOpen(false);
    setPendingMode("yolo");
    setError("");
    try {
      await saveApprovalMode("yolo");
      if (isYoloModeSupported()) {
        await setYolo.mutateAsync(true);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err || "YOLO 模式开启失败"));
    } finally {
      setPendingMode(null);
    }
  };

  const openSmartModelConfig = () => {
    navigate("/models#auxiliary-approval");
  };

  return (
    <section
      id="approval-mode"
      ref={sectionRef}
      className={s.approvalModePanel}
      tabIndex={-1}
      aria-labelledby="approval-mode-title"
    >
      <div className={s.approvalModeHead}>
        <SysShieldOkIcon size={16} aria-hidden="true" />
        <div>
          <h3 id="approval-mode-title">危险命令审批模式</h3>
          <p>决定有风险的命令要不要先问你。修改只对之后的命令生效，已经弹出的确认请自行处理。</p>
        </div>
      </div>

      <div className={s.approvalModeOptions} role="radiogroup" aria-label="危险命令审批模式">
        {(["default", "smart", "yolo"] as const).map((mode) => {
          const isCurrent = currentMode === mode;
          const isSaving = pendingMode === mode || (mode === "yolo" && setYolo.isPending);
          const disabled = busy ||
            (mode === "smart" && !smartAvailable) ||
            (mode === "yolo" && !yoloAvailable);
          return (
            <button
              key={mode}
              type="button"
              className={s.approvalModeOption}
              data-active={isCurrent ? "true" : undefined}
              data-danger={mode === "yolo" ? "true" : undefined}
              role="radio"
              aria-checked={isCurrent}
              disabled={disabled}
              onClick={() => void applyMode(mode)}
            >
              <span className={s.approvalModeOptionTitle}>
                {approvalModeLabel(mode)}
                {mode === defaultMode && <span className={s.approvalModeBadge}>默认</span>}
                {isCurrent && <span className={s.approvalModeBadge}>当前</span>}
                {isSaving && <span className={s.approvalModeBadge}>保存中…</span>}
              </span>
              <span className={s.approvalModeOptionDesc}>{APPROVAL_MODE_DESC[mode]}</span>
              {mode === "smart" && !smartAvailable && (
                <span className={s.approvalModeWarning}>当前版本还不支持智能审批，请先更新 Hermes。</span>
              )}
              {mode === "yolo" && yoloPending && (
                <span className={s.approvalModeWarning}>YOLO 模式已保存，重启桌面端后生效。</span>
              )}
            </button>
          );
        })}
      </div>

      <div className={s.approvalModeFooter}>
        <Button type="button" variant="outline" onClick={openSmartModelConfig}>
          配置智能审批辅助模型
        </Button>
        <span>
          智能审批靠辅助模型判断风险。没有单独指定时，会自动选用一个可用的辅助模型。
        </span>
      </div>

      {error && <div className={s.approvalModeError}>保存失败：{error}</div>}

      <Dialog.Root open={confirmOpen} onOpenChange={setConfirmOpen}>
        <Dialog.Portal>
          <Dialog.Overlay />
          <Dialog.Content className={s.dangerDialog} aria-describedby="yolo-confirm-desc">
            <Dialog.Title className={s.dangerDialogTitle}>
              <SysWarnIcon size={16} aria-hidden="true" />
              确认开启 YOLO 模式？
            </Dialog.Title>
            <Dialog.Description id="yolo-confirm-desc" className={s.dangerDialogBody}>
              开启后，Agent 执行 shell 命令、删除文件等高风险操作时<strong>不会再请你确认</strong>，
              而是全部自动批准。请确保你信任当前工作区，并清楚 Agent 要做什么。切换时内核会重启，大约需要 5–15 秒。
            </Dialog.Description>
            <p className={s.dangerDialogBody}>
              这项设置会写入当前档案（{activeProfile || "default"}）的 <code>approvals.mode</code>，
              因此同一档案下<strong>通过微信、飞书等消息平台发起的对话也会自动批准</strong>，不只是桌面端。
            </p>
            <label className={s.dangerConfirmRow}>
              <input
                type="checkbox"
                checked={acknowledged}
                onChange={(e) => setAcknowledged(e.target.checked)}
              />
              我已了解风险
            </label>
            <div className={s.dangerDialogActions}>
              <Dialog.Close asChild>
                <Button variant="outline">取消</Button>
              </Dialog.Close>
              <Button variant="outline" tone="danger" disabled={!acknowledged || busy} onClick={() => void confirmEnableYolo()}>
                确认开启
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </section>
  );
}


/* ── Config (Full Config Editor — maps to /api/config) ──────────────── */

const CATEGORY_CN: Record<string, string> = {
  general: "常规", agent: "Agent", terminal: "终端", display: "显示",
  delegation: "委派", memory: "记忆", compression: "上下文压缩", security: "安全",
  browser: "浏览器", voice: "语音", tts: "TTS", stt: "STT",
  logging: "日志", discord: "Discord", auxiliary: "辅助模型",
};

const CONFIG_SEARCH_PREVIEW_LIMIT = 50;

export function ConfigSection({ showHeading = true }: SettingsSectionProps) {
  const { data: config } = useConfig();
  const { data: schema } = useConfigSchema();
  const saveConfig = useSaveConfig();
  const [activeCategory, setActiveCategory] = useState("");
  const [searchQuery, setSearchQuery] = useState("");

  const [showAllMatches, setShowAllMatches] = useState(false);
  const fieldListRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (showAllMatches) {
      const firstNewRow = fieldListRef.current?.children[CONFIG_SEARCH_PREVIEW_LIMIT];
      firstNewRow?.querySelector<HTMLElement>("button, input, select")?.focus();
    }
  }, [showAllMatches]);

  const categories = useMemo(() => {
    if (!schema) return [];
    return schema.category_order.length > 0
      ? schema.category_order
      : [...new Set(Object.values(schema.fields).map((f) => f.category))];
  }, [schema]);

  const categoryCounts = useMemo(() => {
    if (!schema) return {} as Record<string, number>;
    const counts: Record<string, number> = {};
    for (const f of Object.values(schema.fields)) {
      counts[f.category] = (counts[f.category] || 0) + 1;
    }
    return counts;
  }, [schema]);

  useEffect(() => {
    if (categories.length > 0 && !activeCategory) setActiveCategory(categories[0]);
  }, [categories, activeCategory]);

  if (!config || !schema) return <LoadingState variant="block" label="正在加载配置…" />;

  const isSearching = searchQuery.trim().length > 0;
  const lowerSearch = searchQuery.toLowerCase();

  const displayFields = isSearching
    ? Object.entries(schema.fields).filter(([key, f]) => {
        const label = key.split(".").pop()?.replace(/_/g, " ") ?? key;
        return key.toLowerCase().includes(lowerSearch)
          || label.toLowerCase().includes(lowerSearch)
          || f.description.toLowerCase().includes(lowerSearch)
          || translateConfigField(key, f.description).toLowerCase().includes(lowerSearch)
          || (CATEGORY_CN[f.category] ?? f.category).toLowerCase().includes(lowerSearch);
      })
    : Object.entries(schema.fields).filter(([, f]) => f.category === activeCategory);

  const visibleFields = isSearching && !showAllMatches
    ? displayFields.slice(0, CONFIG_SEARCH_PREVIEW_LIMIT)
    : displayFields;

  return (
    <div>
      {showHeading && <h2 className={s.heading}>配置</h2>}
      <p className={s.desc}>
        Hermes Agent 共有 {Object.keys(schema.fields).length} 个配置项，
        分为 {categories.length} 类。修改后点击旁边的“保存”即可生效。
      </p>

      <div style={{ marginBottom: 12 }}>
        <Input
          placeholder="搜索配置项…"
          value={searchQuery}
          onChange={(e) => {
            setSearchQuery(e.target.value);
            setShowAllMatches(false);
          }}
        />
      </div>

      {!isSearching && (
        <div className={s.configTabs} role="tablist" aria-label="配置分类">
          {categories.map((cat) => (
            <button
              key={cat}
              className={s.configTab}
              data-active={cat === activeCategory}
              role="tab"
              aria-selected={cat === activeCategory}
              onClick={() => setActiveCategory(cat)}
            >
              {CATEGORY_CN[cat] ?? cat}
              <span className={s.configTabCount}>{categoryCounts[cat] || 0}</span>
            </button>
          ))}
        </div>
      )}

      {isSearching && (
        <div className={s.modelsLabel}>找到 {displayFields.length} 项</div>
      )}

      <div ref={fieldListRef} style={{ marginTop: 8 }}>
        {visibleFields.map(([key, field]) => (
          <ConfigFieldRow
            key={key}
            fieldKey={key}
            field={field}
            value={getNestedValue(config, key)}
            onSave={(val) => saveConfig.mutate(mergeConfigUpdate(config, buildNestedConfigUpdate(key, val)))}
            showCategory={isSearching}
          />
        ))}
        {displayFields.length === 0 && (
          <div className={s.desc}>{isSearching ? `没有找到与“${searchQuery}”相关的配置项。` : "这个分类下还没有配置项。"}</div>
        )}
      </div>
      {visibleFields.length < displayFields.length && (
        <Button variant="outline" onClick={() => setShowAllMatches(true)}>
          显示剩余 {displayFields.length - visibleFields.length} 项
        </Button>
      )}
    </div>
  );
}

/* ── Skills ───────────────────────────────────────────────────────────── */

export function SkillsSection() {
  const { data: skills, isLoading, isFetching, isError, error, refetch } = useSkills();
  const toggleSkill = useToggleSkill();
  const [filter, setFilter] = useState("");
  const refreshButton = (
    <Button variant="outline" type="button" onClick={() => void refetch()} loading={isFetching} leadingIcon={<ImRefreshIcon size={12} />}>
      刷新
    </Button>
  );

  if (isLoading) return <LoadingState variant="block" label="正在加载技能…" />;
  if (isError) {
    const message = error instanceof Error ? error.message : "unknown error";
    return (
      <div>
        <div className={s.sectionTitleRow}>{refreshButton}</div>
        <p className={s.desc}>技能加载失败：{message}</p>
      </div>
    );
  }
  if (!skills) return null;

  const filtered = filter
    ? skills.filter((sk) => sk.name.includes(filter) || sk.description.includes(filter) || (sk.category ?? "").includes(filter))
    : skills;

  const grouped = groupBy(filtered, (sk) => sk.category ?? "other");

  return (
    <div>
      <div className={s.sectionTitleRow}>{refreshButton}</div>
      <p className={s.desc}>共 {skills.length} 个技能，启用或停用后立即生效。</p>
      <div style={{ marginBottom: 16 }}>
        <Input placeholder="搜索技能…" value={filter} onChange={(e) => setFilter(e.target.value)} />
      </div>
      {skills.length === 0 && <div className={s.desc}>还没有安装任何技能。如果你确定装过，请检查 Hermes 主目录下的 skills 文件夹。</div>}
      {skills.length > 0 && filtered.length === 0 && <div className={s.desc}>没有匹配的技能。</div>}
      {Object.entries(grouped).map(([category, items]) => (
        <div key={category} style={{ marginBottom: 16 }}>
          <div className={s.modelsLabel}>{category} ({items.length})</div>
          {items.map((sk) => (
            <div key={sk.name} className={s.row}>
              <div className={s.rowLeft}>
                <div className={s.rowLabel}>{sk.name}</div>
                <div className={s.rowSub}>{sk.description}</div>
              </div>
              <div className={s.rowRight}>
                <button className={s.toggle} data-on={sk.enabled} onClick={() => toggleSkill.mutate({ name: sk.name, enabled: !sk.enabled })}>
                  <span className={s.toggleThumb} />
                </button>
              </div>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

/* ── Cron Jobs ───────────────────────────────────────────────────────── */

function cronText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function cronScheduleDisplay(job: CronJob): string {
  const schedule = job.schedule;
  if (cronText(job.schedule_display)) return cronText(job.schedule_display);
  if (typeof schedule === "string") return cronText(schedule) || "未设置";
  if (schedule && typeof schedule === "object") {
    return cronText(schedule.display) || cronText(schedule.expr) || cronText(schedule.value) || "未设置";
  }
  return "未设置";
}

function cronTitle(job: CronJob): string {
  return cronText(job.name) || cronText(job.prompt).slice(0, 60) || cronText(job.script).slice(0, 60) || job.id;
}

function cronPromptPreview(job: CronJob): string {
  return cronText(job.prompt) || (cronText(job.script) ? `脚本：${cronText(job.script)}` : "没有任务描述");
}

function cronState(job: CronJob): string {
  return cronText(job.state) || (job.enabled ? "scheduled" : "paused");
}

function cronStateLabel(job: CronJob): string {
  const state = cronState(job);
  if (state === "scheduled") return "计划中";
  if (state === "paused") return "已暂停";
  if (state === "running") return "执行中";
  if (state === "completed") return "已完成";
  if (state === "error") return "出错";
  return job.enabled ? "已启用" : "已暂停";
}

function cronResultLine(job: CronJob): string | null {
  const status = cronText(job.last_status);
  if (!status) return null;
  if (status === "ok") return "上次结果：成功";
  if (status === "error") return `上次结果：失败${cronText(job.last_error) ? ` · ${cronText(job.last_error)}` : ""}`;
  return `上次结果：${status}`;
}

function cronIsPaused(job: CronJob): boolean {
  return !job.enabled || cronState(job) === "paused";
}

function formatCronTime(value: string | number | null | undefined): string {
  if (value == null) return "—";
  const date = typeof value === "number"
    ? new Date(value < 1_000_000_000_000 ? value * 1000 : value)
    : new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString();
}

function cronActionError(error: unknown): string {
  return error instanceof Error ? error.message : String(error || "请求失败");
}

type CronFeedback = {
  tone: "ok" | "info" | "error";
  message: string;
};

export function CronSection() {
  const { data: jobs, isLoading, isError, error, refetch } = useCronJobs();
  const activeProfile = useActiveProfileName();
  const createJob = useCreateCronJob();
  const deleteJob = useDeleteCronJob();
  const cronAction = useCronAction();
  const [showNew, setShowNew] = useState(false);
  const [newName, setNewName] = useState("");
  const [newSchedule, setNewSchedule] = useState("");
  const [newPrompt, setNewPrompt] = useState("");
  const [feedback, setFeedback] = useState<CronFeedback | null>(null);
  const refreshTimersRef = useRef<number[]>([]);

  const clearQueuedRefreshes = useCallback(() => {
    refreshTimersRef.current.forEach((id) => window.clearTimeout(id));
    refreshTimersRef.current = [];
  }, []);

  const queueFollowUpRefreshes = useCallback(() => {
    clearQueuedRefreshes();
    refreshTimersRef.current = [2_000, 8_000, 30_000, 65_000].map((delay) =>
      window.setTimeout(() => void refetch(), delay),
    );
  }, [clearQueuedRefreshes, refetch]);

  useEffect(() => clearQueuedRefreshes, [clearQueuedRefreshes]);

  const handleCreate = () => {
    if (!newSchedule || !newPrompt) return;
    createJob.mutate(
      { name: newName || undefined, schedule: newSchedule, prompt: newPrompt, profile: activeProfile || "default" },
      {
        onSuccess: (job) => {
          setShowNew(false);
          setNewName("");
          setNewSchedule("");
          setNewPrompt("");
          setFeedback({ tone: "ok", message: `已创建定时任务「${cronTitle(job)}」。` });
        },
        onError: (err) => setFeedback({ tone: "error", message: `创建定时任务失败：${cronActionError(err)}` }),
      },
    );
  };

  const handleCronAction = (job: CronJob, action: "pause" | "resume" | "trigger") => {
    cronAction.mutate(
      { id: job.id, profile: cronJobProfile(job), action },
      {
        onSuccess: (updated) => {
          if (action === "trigger") {
            setFeedback({
              tone: "info",
              message: `已触发「${cronTitle(updated)}」，会在下一轮调度时执行，通常 1 分钟内能看到结果。`,
            });
            queueFollowUpRefreshes();
            return;
          }
          setFeedback({
            tone: "ok",
            message: `${action === "pause" ? "已暂停" : "已恢复"}「${cronTitle(updated)}」。`,
          });
        },
        onError: (err) => {
          const actionLabel = action === "pause" ? "暂停" : action === "resume" ? "恢复" : "运行";
          setFeedback({ tone: "error", message: `${actionLabel}定时任务失败：${cronActionError(err)}` });
        },
      },
    );
  };

  const handleDelete = (job: CronJob) => {
    deleteJob.mutate({ id: job.id, profile: cronJobProfile(job) }, {
      onSuccess: () => setFeedback({ tone: "ok", message: `已删除定时任务「${cronTitle(job)}」。` }),
      onError: (err) => setFeedback({ tone: "error", message: `删除定时任务失败：${cronActionError(err)}` }),
    });
  };

  return (
    <div>
      <p className={s.desc}>Hermes 会按设定的时间自动执行这些任务。</p>
      {feedback && (
        <Alert className={s.cronFeedback} tone={feedback.tone} size="sm">
          {feedback.message}
        </Alert>
      )}
      {isLoading && <LoadingState variant="block" label="正在加载定时任务…" />}
      {isError && (
        <div className={s.providerDetail} style={{ marginTop: 12 }}>
          <div className={s.desc}>加载定时任务失败：{error instanceof Error ? error.message : String(error)}</div>
          <Button variant="outline" onClick={() => void refetch()}>重试</Button>
        </div>
      )}
      {!isLoading && !isError && jobs && jobs.length === 0 && !showNew && <div className={s.desc}>还没有定时任务。</div>}
      {!isError && jobs?.map((job) => {
        const paused = cronIsPaused(job);
        return (
          <div key={`${job.profile ?? "default"}:${job.id}`} className={s.row}>
            <div className={s.rowLeft}>
              <div className={s.rowLabel}>{cronTitle(job)}</div>
              <div className={s.rowSub}>{cronScheduleDisplay(job)} · {cronPromptPreview(job).slice(0, 60)}</div>
              <div className={s.rowSub}>下次：{formatCronTime(job.next_run_at ?? job.next_run)} · 上次：{formatCronTime(job.last_run_at ?? job.last_run)}</div>
              {cronResultLine(job) && <div className={s.rowSub}>{cronResultLine(job)}</div>}
            </div>
            <div className={s.rowRight} style={{ gap: 8 }}>
              <span className={s.statusBadge} data-on={!paused}>{cronStateLabel(job)}</span>
              <Button variant="outline" disabled={cronAction.isPending || deleteJob.isPending} onClick={() => handleCronAction(job, paused ? "resume" : "pause")}>
                {paused ? "恢复" : "暂停"}
              </Button>
              <Button variant="outline" disabled={cronAction.isPending || deleteJob.isPending} onClick={() => handleCronAction(job, "trigger")}>立即运行</Button>
              <Button variant="outline" tone="danger" disabled={cronAction.isPending || deleteJob.isPending} onClick={() => handleDelete(job)}>删除</Button>
            </div>
          </div>
        );
      })}
      {showNew ? (
        <div className={s.providerDetail} style={{ marginTop: 12 }}>
          <FieldRow label="名称（可选）" value={newName} onChange={setNewName} />
          <FieldRow label="Cron 表达式" value={newSchedule} onChange={setNewSchedule} placeholder="0 9 * * *" />
          <FieldRow label="任务内容" value={newPrompt} onChange={setNewPrompt} placeholder="写下每次要让 Hermes 做的事…" />
          <div className={s.providerActions}>
            <Button variant="solid" tone="accent" onClick={handleCreate} disabled={createJob.isPending}>创建</Button>
            <Button variant="outline" onClick={() => setShowNew(false)} disabled={createJob.isPending}>取消</Button>
          </div>
        </div>
      ) : (
        <Button variant="solid" tone="accent" style={{ marginTop: 12 }} onClick={() => setShowNew(true)}>＋ 新建定时任务</Button>
      )}
    </div>
  );
}

/* ── Logs ─────────────────────────────────────────────────────────────── */

const LOG_FILES = ["agent", "errors", "gateway"] as const;
const LOG_LEVELS = ["ALL", "DEBUG", "INFO", "WARNING", "ERROR"] as const;
const LOG_COMPONENTS = ["all", "gateway", "agent", "tools", "cli", "cron"] as const;
const LOG_LINE_COUNTS = [50, 100, 200, 500] as const;

function classifyLine(line: string): "error" | "warning" | "debug" | "info" {
  const upper = line.toUpperCase();
  if (upper.includes("ERROR") || upper.includes("CRITICAL") || upper.includes("FATAL")) return "error";
  if (upper.includes("WARNING") || upper.includes("WARN")) return "warning";
  if (upper.includes("DEBUG")) return "debug";
  return "info";
}

export function LogsSection() {
  const [file, setFile] = useState<string>("agent");
  const [level, setLevel] = useState<string>("ALL");
  const [component, setComponent] = useState<string>("all");
  const [lineCount, setLineCount] = useState<number>(100);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const { data, isLoading, refetch } = useLogs(file, lineCount, level, component, { live: autoRefresh });

  useEffect(() => {
    if (data && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [data]);

  return (
    <div>
      <div className={s.filterBar}>
        <FilterGroup label="文件">
          {LOG_FILES.map((f) => (
            <button key={f} className={s.segmentBtn} data-active={f === file} onClick={() => setFile(f)}>{f}</button>
          ))}
        </FilterGroup>
        <FilterGroup label="级别">
          {LOG_LEVELS.map((l) => (
            <button key={l} className={s.segmentBtn} data-active={l === level} onClick={() => setLevel(l)}>{l}</button>
          ))}
        </FilterGroup>
        <FilterGroup label="组件">
          {LOG_COMPONENTS.map((c) => (
            <button key={c} className={s.segmentBtn} data-active={c === component} onClick={() => setComponent(c)}>{c}</button>
          ))}
        </FilterGroup>
        <FilterGroup label="行数">
          {LOG_LINE_COUNTS.map((n) => (
            <button key={n} className={s.segmentBtn} data-active={n === lineCount} onClick={() => setLineCount(n)}>{n}</button>
          ))}
        </FilterGroup>
      </div>

      <div className={s.logToolbar}>
        <label className={s.autoRefreshLabel}>
          <button className={s.toggle} data-on={autoRefresh} onClick={() => setAutoRefresh(!autoRefresh)}>
            <span className={s.toggleThumb} />
          </button>
          <span>自动刷新</span>
          {autoRefresh && <StatusDot tone="success" />}
        </label>
        <Button variant="outline" onClick={() => void refetch()} loading={isLoading}>
          刷新
        </Button>
      </div>

      <div className={s.logBlock} ref={scrollRef} style={{ maxHeight: "calc(100vh - 340px)", minHeight: 300 }}>
        {data?.lines.map((line, i) => {
          const cls = classifyLine(line);
          return <div key={i} className={`${s.logLine} ${s[`logLine_${cls}`] ?? ""}`}>{line}</div>;
        })}
        {data && data.lines.length === 0 && <div className={s.logLine}>（暂无日志）</div>}
        {!data && isLoading && <LoadingState variant="block" label="正在加载日志…" />}
      </div>
    </div>
  );
}

function FilterGroup({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className={s.filterGroup}>
      <span className={s.filterLabel}>{label}</span>
      <div className={s.segmented}>{children}</div>
    </div>
  );
}

/* ── Kernel ──────────────────────────────────────────────────────────── */

export function KernelSection({ showHeading = true }: SettingsSectionProps) {
  const statusQuery = useStatus();
  const status = statusQuery.data;
  const runtimeInfo = useRuntimeInfo();
  const gatewayRestart = useGatewayRestartAction();
  const [runtimeMessage, setRuntimeMessage] = useState("");
  const [aboutMessage, setAboutMessage] = useState("");

  const info = runtimeInfo.data;
  const process = info?.process;
  const source = info?.source;
  const kernelRuntimeTag = kernelRuntimeTagLabel(info?.current);
  const rendererRuntime = typeof window !== "undefined" ? window.__HERMES_RUNTIME__ : undefined;
  const isRemote = rendererRuntime?.connectionMode === "remote";
  const isLocalConnection = rendererRuntime?.connectionMode === "local";
  const isAttachedConnection = rendererRuntime?.connectionMode === "remote" || rendererRuntime?.connectionMode === "local";
  const attachedConnectionLabel = isRemote ? "远程 Hermes Agent" : "本机 Hermes Agent CLI";
  const hermesHomePath = status?.hermes_home;
  const runtimeRootPath = info?.runtimeRoot;
  const runtimeVersionPath = info?.current?.path;
  const currentRecordPath = info?.currentRecordPath;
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
  const diagnostics = useMemo(() => ({
    generatedAt: new Date().toISOString(),
    runtime: info ?? null,
    status: status ?? null,
    rendererRuntime: rendererRuntime ?? null,
    bridge: typeof window !== "undefined" ? {
      windowType: window.hermesDesktop?.windowType ?? null,
      hasRuntimeInfo: Boolean(window.hermesDesktop?.getRuntimeInfo),
      hasOpenWorkspacePath: Boolean(window.hermesDesktop?.openWorkspacePath),
    } : null,
  }), [info, rendererRuntime, status]);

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
      setMessage(result.body || `打开${label}失败`);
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
              ? `桌面端正连接着${isRemote ? "远程 Hermes" : "本机上另一个 Hermes"}（${rendererRuntime?.dashboardApiBaseUrl ?? rendererRuntime?.apiBaseUrl ?? "目标地址"}），对话和配置都来自那里，内置内核暂未使用。可以在“设置 → 连接”中切回内置内核。`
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

      <ManagedRuntimePanel />

      <div className={s.debugActionBar}>
        <Button variant="outline" type="button" onClick={handleRefreshAll} loading={refreshing} leadingIcon={<ImRefreshIcon size={12} />}>
          刷新状态
        </Button>
        <DiagnosticCopyButton text={() => JSON.stringify(diagnostics, null, 2)} />
        <Button
          variant="outline"
          type="button"
          onClick={() => handleOpenPath(hermesHomePath, " HERMES_HOME", setAboutMessage)}
          disabled={isRemote || !hermesHomePath || !window.hermesDesktop?.openWorkspacePath}
          title={isRemote ? "远程 Hermes 的主目录不在这台电脑上" : undefined}
        >
          <DocFolderOpenIcon size={12} />
          打开 HERMES_HOME
        </Button>
        <Button
          variant="outline"
          type="button"
          onClick={() => handleOpenPath(runtimeRootPath, "内核目录")}
          disabled={!runtimeRootPath || !window.hermesDesktop?.openWorkspacePath}
        >
          <DocFolderOpenIcon size={12} />
          打开内核目录
        </Button>
        <Button
          variant="solid"
          tone="accent"
          onClick={() => void gatewayRestart.restart()}
          disabled={gatewayRestart.locked || isAttachedConnection}
          title={isAttachedConnection ? "外部 Hermes 的网关由它自己管理" : gatewayRestartTitle(gatewayRestart.phase, gatewayRestart.message)}
          aria-busy={gatewayRestart.busy}
        >
          <ImResetIcon size={12} />
          {gatewayRestart.phase === "idle" ? "重启网关" : gatewayRestartButtonLabel(gatewayRestart.phase)}
        </Button>
      </div>
      {aboutMessage && <div className={s.runtimeMessage} data-tone="error">{aboutMessage}</div>}
      {gatewayRestart.message && (
        <div className={s.runtimeMessage} data-tone={gatewayRestart.phase === "error" ? "error" : "normal"}>
          {gatewayRestart.message}
        </div>
      )}

      <div className={s.aboutDebugGrid}>
        <DebugCard icon={<ImGatewayIcon size={16} />} title="内核进程" sub="内核子进程与连接状态" wide>
          <div className={s.runtimeGrid}>
            <RuntimeField label="托管方式" value={process ? (process.ownsProcess ? "由桌面端启动" : info?.mode === "managed" ? "连接到已在运行的内置内核" : "复用外部进程") : "—"} />
            <RuntimeField label="PID" value={process?.pid ? String(process.pid) : "—"} mono />
            <RuntimeField label="API Origin" value={process?.apiBaseUrl ?? rendererRuntime?.apiBaseUrl ?? "Vite proxy / relative"} mono wide />
            <RuntimeField label="Gateway URL" value={process?.gatewayUrl ?? rendererRuntime?.gatewayUrl ?? "relative / dev proxy"} mono wide />
            <RuntimeField label="档案" value={process?.currentProfile ?? rendererRuntime?.currentProfile ?? "—"} />
            <RuntimeField label="Session Token" value={process?.sessionTokenPresent ? "已注入" : "未注入 / dev proxy"} />
            <RuntimeField
              label="WS 中继"
              value={process?.gatewayWsRelayActive ? "已启用（经中继连接）" : "未启用（直连）"}
              title={
                process?.gatewayWsRelayActive
                  ? "系统 WebView（如 macOS 的 WKWebView）拦截了 ws://127.0.0.1，已自动改走 Rust 中继。这是正常情况，不影响使用"
                  : "WebView 直接连接内核的 /api/ws，与官方桌面端相同"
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
                  桌面端没有配置内核更新清单或公钥。开发模式下会优先使用本地安装脚本装好的内核。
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
            <RuntimeField label="网关状态" value={status?.gateway_state || (status?.gateway_running ? "running" : "unknown")} />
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
                  <b>{plat.state}</b>
                  {plat.error_message && <em>{plat.error_message}</em>}
                </div>
              ))}
            </div>
          )}
        </DebugCard>

        <DebugCard icon={<AiGitBranchIcon size={16} />} title="最近提交" sub="内核源码仓库最近的 5 次提交" wide>
          {source?.recentCommits.length ? (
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
          ) : (
            <p className={s.desc}>读不到 Git 提交记录。正式发布的内核通常不带源码历史，这属于正常情况。</p>
          )}
        </DebugCard>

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
          <Button variant="solid" tone="accent" onClick={() => { window.location.hash = "#/updates"; }}>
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
                <ExternalLinkField key={item.href} label={item.label} href={item.href} text={item.text} />
              ))}
              <ExternalLinkField
                label="社群"
                href={community.groupsPageUrl}
                text={community.groupsPageUrl.replace(/^https:\/\//, "")}
              />
              {aboutConfig.community.links.slice(1).map((item) => (
                <ExternalLinkField key={item.href} label={item.label} href={item.href} text={item.text} />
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

function DebugCard({ icon, title, sub, children, wide }: {
  icon: React.ReactNode;
  title: string;
  sub?: string;
  children: React.ReactNode;
  wide?: boolean;
}) {
  return (
    <section className={s.debugCard} data-wide={wide ? "true" : undefined}>
      <div className={s.debugCardHeader}>
        <div className={s.debugCardIcon}>{icon}</div>
        <div>
          <h3>{title}</h3>
          {sub && <p>{sub}</p>}
        </div>
      </div>
      {children}
    </section>
  );
}

function RuntimeField({ label, value, mono, wide, title }: {
  label: string;
  value: string | number | boolean | undefined;
  mono?: boolean;
  wide?: boolean;
  title?: string;
}) {
  const display = value === undefined || value === "" ? "—" : String(value);
  return (
    <div className={s.runtimeField} data-wide={wide ? "true" : undefined} title={title}>
      <span>{label}</span>
      <b data-mono={mono ? "true" : undefined}>{display}</b>
    </div>
  );
}

function ExternalLinkField({ label, href, text, wide }: {
  label: string;
  href: string;
  text: string;
  wide?: boolean;
}) {
  return (
    <div className={s.runtimeField} data-wide={wide ? "true" : undefined}>
      <span>{label}</span>
      <b data-mono="true">
        <ExternalTextLink href={href}>{text}</ExternalTextLink>
      </b>
    </div>
  );
}

function ContactField({ label, children, className }: {
  label: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={`${s.runtimeField} ${className ?? ""}`} data-wide="true">
      <span>{label}</span>
      <div className={s.contactLines}>{children}</div>
    </div>
  );
}

function ContactCopyLine({ label, value }: { label: string; value: string }) {
  return (
    <div className={s.contactCopyLine}>
      <span className={s.contactCopyLabel}>{label}：</span>
      <b className={s.contactCopyValue}>{value}</b>
      <CopyButton className={s.contactCopyButton} text={value} showStatusIcon={false}>
        复制
      </CopyButton>
    </div>
  );
}

function ExternalTextLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a
      className={`${s.link} ${s.externalLink}`}
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(event) => {
        event.preventDefault();
        void openExternalUrl(href);
      }}
    >
      {children}
      <NavExternalIcon size={12} aria-hidden="true" />
    </a>
  );
}


function formatDesktopUpdateCheckedAt(value: number | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("zh-CN", { hour12: false });
}

function formatDesktopUpdateMessage(
  result: DesktopUpdateCheckResult | null,
  checking: boolean,
  hasBridge: boolean,
): string {
  if (!hasBridge) return "这里无法检查更新，请直接到官网查看最新版本。";
  if (checking) return "正在从官网读取最新桌面端版本…";
  if (!result) return "点击“检查更新”，查看官网上的最新版本。";
  if (!result.ok) return result.error ?? "检查更新失败，请稍后再试。";
  if (result.updateAvailable) {
    return runtime.isPortable()
      ? `有新版本 ${versionLabel(result.latestVersion)}。请到官网下载免安装版压缩包，退出应用后解压覆盖即可（data 目录会保留）。`
      : `有新版本 ${versionLabel(result.latestVersion)}，请到官网下载安装包，直接覆盖安装即可。`;
  }
  return `已是最新版本 ${versionLabel(result.currentVersion)}。`;
}

function runtimeModeLabel(mode: RuntimeInfo["mode"] | undefined): string {
  switch (mode) {
    case "managed": return "内置";
    case "managed-pending": return "等待安装";
    case "external-command": return "外部命令";
    case "external-path": return "系统 PATH";
    case "dev-command": return "开发命令";
    case "dev-source": return "源码模式";
    case "path-fallback": return "回退到 PATH";
    case "missing": return "未找到";
    default: return mode ?? "未知";
  }
}

// 内核 hero 上显著展示当前 runtime 的发行版本。确定性发行版（内置/更新通道
// 安装，版本来自 Core release manifest）显示完整 release tag；本地源码 /
// 临时分支构建没有确定性发行号，显示 dev-local + 提交短哈希而不是伪 tag。
function kernelRuntimeTagLabel(
  current:
    | { runtimeVersion: string; source: string; sourceCommit?: string }
    | null
    | undefined,
): string | null {
  if (!current) return null;
  if (current.source === "local-source" || current.runtimeVersion.startsWith("dev-local-")) {
    const commit = shortCommit(current.sourceCommit);
    return commit ? `dev-local · ${commit}` : "dev-local";
  }
  return `runtime-v${current.runtimeVersion}`;
}

function runtimeSourceLabel(source: string | undefined): string {
  switch (source) {
    case "local-source": return "本地源码安装";
    case "update": return "在线更新";
    case "bundled": return "安装包内置";
    case "managed": return "内置内核";
    default: return source ?? "unknown";
  }
}

function shortCommit(commit: string | undefined): string {
  return shortHash(commit, 12);
}

function shortHash(hash: string | undefined, length: number): string {
  return hash ? hash.slice(0, length) : "";
}

function formatDateTime(value: string | undefined): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("zh-CN", { hour12: false });
}

function formatRuntimeUpdateResult(result: RuntimeUpdateCheckResult): string {
  if (!result.ok) return result.error ?? "检查内核更新失败";
  if (!result.updateAvailable) return `已是最新版本 ${result.currentRuntimeVersion ?? ""}`.trim();
  return `有新的内核版本 ${result.manifest?.runtimeVersion ?? ""}`.trim();
}

/* ── Shared Components ───────────────────────────────────────────────── */

function Row({ label, sub, right }: { label: string; sub?: React.ReactNode; right: React.ReactNode }) {
  return (
    <div className={s.row}>
      <div className={s.rowLeft}>
        <div className={s.rowLabel}>{label}</div>
        {sub && <div className={s.rowSub}>{sub}</div>}
      </div>
      <div className={s.rowRight}>{right}</div>
    </div>
  );
}

function RadioGroup({ value, options, onChange }: { value: string; options: { value: string; label: string }[]; onChange: (v: string) => void }) {
  return (
    <div className={s.radioGroup}>
      {options.map((o) => (
        <button key={o.value} className={s.radioBtn} data-active={o.value === value} onClick={() => onChange(o.value)}>{o.label}</button>
      ))}
    </div>
  );
}

function ConfigFieldRow({ fieldKey, field, value, onSave, showCategory }: {
  fieldKey: string; field: ConfigSchemaField; value: any; onSave: (val: any) => void; showCategory?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [localVal, setLocalVal] = useState(String(value ?? ""));

  const handleSave = () => {
    let parsed: any = localVal;
    if (field.type === "number") parsed = Number(localVal);
    if (field.type === "boolean") parsed = localVal === "true";
    onSave(parsed);
    setEditing(false);
  };

  const label = translateConfigField(fieldKey, field.description || fieldKey);

  if (field.type === "select" && field.options) {
    return (
      <Row
        label={label}
        sub={showCategory ? `[${CATEGORY_CN[field.category] ?? field.category}] ${fieldKey}` : fieldKey}
        right={<Select value={String(value ?? "")} onChange={(e) => onSave(e.target.value)}>{field.options.map((o) => <option key={o} value={o}>{translateConfigOption(fieldKey, o)}</option>)}</Select>}
      />
    );
  }

  if (field.type === "boolean") {
    return (
      <Row
        label={label}
        sub={showCategory ? `[${CATEGORY_CN[field.category] ?? field.category}] ${fieldKey}` : fieldKey}
        right={<button className={s.toggle} data-on={!!value} onClick={() => onSave(!value)}><span className={s.toggleThumb} /></button>}
      />
    );
  }

  return (
    <Row
      label={label}
      sub={showCategory ? `[${CATEGORY_CN[field.category] ?? field.category}] ${fieldKey}` : fieldKey}
      right={editing ? (
        <div style={{ display: "flex", gap: 8 }}>
          <Input mono value={localVal} onChange={(e) => setLocalVal(e.target.value)} onKeyDown={(e) => e.key === "Enter" && handleSave()} autoFocus style={{ width: 200 }} fullWidth={false} />
          <Button variant="solid" tone="accent" onClick={handleSave}>保存</Button>
          <Button variant="outline" onClick={() => setEditing(false)}>取消</Button>
        </div>
      ) : (
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <span style={{ fontFamily: "var(--h-font-mono)", fontSize: 12, color: "var(--h-text-2)" }}>{value != null ? String(value) : "—"}</span>
          <Button variant="outline" onClick={() => { setLocalVal(String(value ?? "")); setEditing(true); }}>编辑</Button>
        </div>
      )}
    />
  );
}

function FieldRow({ label, value, onChange, placeholder }: {
  label: string; value: string; onChange: (v: string) => void; placeholder?: string;
}) {
  return (
    <Field label={label} className={s.fieldRow}>
      <Input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} />
    </Field>
  );
}

/* ── Utilities ───────────────────────────────────────────────────────── */

function getNestedValue(obj: any, path: string): any {
  if (!obj) return undefined;
  return path.split(".").reduce((o, k) => o?.[k], obj);
}

function groupBy<T>(arr: T[], fn: (item: T) => string): Record<string, T[]> {
  const result: Record<string, T[]> = {};
  for (const item of arr) {
    const key = fn(item);
    (result[key] ??= []).push(item);
  }
  return result;
}
