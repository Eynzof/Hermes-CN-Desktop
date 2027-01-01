import { SysShieldAlertIcon, SysShieldIcon } from "@hermes/icons";
import { ToastItem, ToastViewport } from "@hermes/shared-ui";
import { GatewayRpcError } from "@/lib/gateway-client";
import s from "./session-yolo-toggle.module.css";

/** Detect older Core kernels that do not support per-session config.get/set("yolo"). */
export function isSessionYoloUnsupportedError(error: unknown): boolean {
  if (error instanceof GatewayRpcError && (error.code === -32601 || error.code === 4002)) {
    return true;
  }
  // copy-allow: inspected for error classification, never rendered raw
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /method not found|-32601|unknown config key|not supported|unsupported/i.test(message);
}

export interface SessionYoloToggleProps {
  /** Per-session restart-free YOLO state synced via session.info / session.resume / config.set("yolo"). */
  sessionYolo?: boolean;
  /** True when global YOLO (managed runtime flag or approvals.mode === "yolo") is active. */
  globalYolo?: boolean;
  /** True while an RPC toggle is in flight. */
  busy?: boolean;
  /** True when backend returned unsupported (-32601 / unknown key). */
  unsupported?: boolean;
  /** True when session surface is read-only / live_im mirror (disables session-level toggle). */
  disabled?: boolean;
  onToggle: (nextEnabled: boolean) => void;
  onOpenGlobalSettings?: () => void;
}

export function SessionYoloToggle({
  sessionYolo = false,
  globalYolo = false,
  busy = false,
  unsupported = false,
  disabled = false,
  onToggle,
  onOpenGlobalSettings,
}: SessionYoloToggleProps) {
  if (globalYolo) {
    return (
      <button
        type="button"
        className={s.toggleBtn}
        data-global="true"
        data-testid="session-yolo-global-badge"
        data-tour="full-permission-toggle"
        onClick={onOpenGlobalSettings}
        title="全局审批模式已开启完全权限（YOLO），全部会话均免确认 · 点击前往设置调整全局模式"
        aria-label="全局完全权限（YOLO）已开启，前往审批模式设置"
      >
        <SysShieldAlertIcon size={12} aria-hidden="true" />
        <span>全局完全权限</span>
      </button>
    );
  }

  const active = Boolean(sessionYolo);
  const title = disabled
    ? "当前为只读镜像会话，暂不支持切换审批模式"
    : unsupported
      ? "当前内核暂不支持单会话免重启完全权限（YOLO），请升级内核或在设置中调整全局审批模式"
      : active
        ? "当前为本会话完全权限（YOLO）模式 · 高风险操作将自动放行，仅作用于本会话且免重启生效，点击关闭"
        : "点击开启本会话完全权限（YOLO）模式 · 仅作用于当前会话，免重启生效，不影响其他会话";

  return (
    <button
      type="button"
      className={s.toggleBtn}
      data-active={active ? "true" : undefined}
      data-unsupported={unsupported ? "true" : undefined}
      data-testid="session-yolo-toggle"
      data-tour="full-permission-toggle"
      disabled={busy || unsupported || disabled}
      aria-pressed={active}
      title={title}
      onClick={() => {
        if (!disabled) onToggle(!active);
      }}
    >
      {active ? (
        <SysShieldAlertIcon size={12} aria-hidden="true" />
      ) : (
        <SysShieldIcon size={12} aria-hidden="true" />
      )}
      <span>{active ? "完全权限" : "默认审批"}</span>
    </button>
  );
}

export interface SessionYoloNoticeToastProps {
  notice?: string | null;
  onDismiss?: () => void;
}

/** Transient neutral toast shown only when an explicit user click fails or hits an unsupported older kernel. */
export function SessionYoloNoticeToast({
  notice,
  onDismiss,
}: SessionYoloNoticeToastProps) {
  if (!notice) return null;

  return (
    <ToastViewport position="bottom-right">
      <ToastItem
        tone="neutral"
        data-testid="session-yolo-notice"
        title={notice}
        onDismiss={onDismiss}
        dismissLabel="知道了"
      />
    </ToastViewport>
  );
}
