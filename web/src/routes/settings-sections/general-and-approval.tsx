import { useEffect, useRef, useState } from "react";
import { useAtom, useAtomValue } from "jotai";
import { useNavigate } from "react-router-dom";
import {
  CtrlCloseIcon,
  DocUploadIcon,
  SysShieldOkIcon,
  SysWarnIcon,
} from "@hermes/icons";
import { Button, Dialog } from "@hermes/shared-ui";
import { useAutostart } from "@/hooks/use-autostart";
import { useConfig, useConfigDefaults, useConfigSchema, useSaveConfig } from "@/hooks/use-config";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { isYoloModeSupported, useSetYoloMode, useYoloMode } from "@/hooks/use-yolo-mode";
import {
  DEFAULT_ASSISTANT_BLOB_ID,
  DEFAULT_ASSISTANT_DISPLAY_NAME,
  assistantAvatarDataUrlAtom,
  assistantDisplayNameAtom,
  composerSubmitShortcutAtom,
  discreteWheelSmoothAtom,
  normalizeAssistantDisplayName,
  notifyOnApprovalAtom,
  notifyOnCompleteAtom,
  notifyOnCronAtom,
  notifyOnlyBackgroundAtom,
  notifySoundAtom,
  notifySystemAtom,
  profileSwitchingAtom,
  showReasoningAtom,
  telemetryEnabledAtom,
} from "@/stores/ui";
import { playChime, shouldPlayFallbackSound } from "@/lib/notifications";
import { openExternalUrl } from "@/lib/external-links";
import {
  approvalModeConfigValue,
  approvalModeLabel,
  effectiveApprovalMode,
  isApprovalModeAvailable,
  kernelDefaultApprovalMode,
  type ApprovalMode,
} from "@/lib/approval-mode";
import { buildNestedConfigUpdate, mergeConfigUpdate } from "@/lib/config-update";
import { composerModifiedEnterLabel, type ComposerSubmitShortcut } from "@/lib/composer-submit-shortcut";
import { TELEMETRY_PRIVACY_URL, TELEMETRY_SETTINGS_SUMMARY } from "@/lib/telemetry";
import { detectHostOS } from "@/lib/runtime";
import { BlobAvatar } from "@/components/bots/blob-avatar";
import { ArtifactSandboxOfflineSetting } from "@/components/artifacts/artifact-sandbox-setting";
import s from "../settings.module.css";
import { RadioGroup, Row, getNestedValue, type SettingsSectionProps } from "./shared";

export function GeneralSection({ showHeading = true }: SettingsSectionProps) {
  const [showReasoning, setShowReasoning] = useAtom(showReasoningAtom);
  const [discreteWheelSmooth, setDiscreteWheelSmooth] = useAtom(discreteWheelSmoothAtom);
  const [telemetryEnabled, setTelemetryEnabled] = useAtom(telemetryEnabledAtom);
  const isMac = detectHostOS() === "macos";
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
          {isMac && (
            <Row
              label="鼠标滚轮无级平滑"
              sub="仅在 macOS 对普通刻度滚轮鼠标生效；触控板、妙控鼠标及 Mos / LinearMouse 自动透传原生滚动，跟随系统“减弱动态效果”自动关闭。"
              right={
                <RadioGroup
                  value={discreteWheelSmooth ? "on" : "off"}
                  options={[{ value: "off", label: "关闭" }, { value: "on", label: "开启" }]}
                  onChange={(v) => setDiscreteWheelSmooth(v === "on")}
                />
              }
            />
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
