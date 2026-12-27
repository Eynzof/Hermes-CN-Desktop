import {
  AiTurboIcon,
  SysShieldAlertIcon,
  SysShieldIcon,
  SysWarnIcon,
} from "@hermes/icons";
import { GatewayRpcError } from "@/lib/gateway-client";
import s from "./session-yolo-toggle.module.css";

/** Detect older Core kernels that do not support per-session config.get/set("yolo"). */
export function isSessionYoloUnsupportedError(error: unknown): boolean {
  if (error instanceof GatewayRpcError && (error.code === -32601 || error.code === 4002)) {
    return true;
  }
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
  onToggle: (nextEnabled: boolean) => void;
  onOpenGlobalSettings?: () => void;
}

export function SessionYoloToggle({
  sessionYolo = false,
  globalYolo = false,
  busy = false,
  unsupported = false,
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
        onClick={onOpenGlobalSettings}
        title="全局审批模式已开启 YOLO（全部会话均免确认）。点击前往设置调整全局模式。"
        aria-label="全局 YOLO 已开启，前往审批模式设置"
      >
        <SysShieldAlertIcon size={12} aria-hidden="true" />
        <span>全局 YOLO</span>
      </button>
    );
  }

  const active = Boolean(sessionYolo);
  const title = unsupported
    ? "当前内核暂不支持单会话免重启 YOLO，请升级内核或在设置中调整全局审批模式"
    : active
      ? "当前为本会话 YOLO 自动放行模式 · 高风险操作将自动放行，仅作用于本会话且免重启生效，点击关闭"
      : "点击进入本会话自动批准 / YOLO 模式 · 仅作用于当前会话，免重启生效，不影响其他会话";

  return (
    <button
      type="button"
      className={s.toggleBtn}
      data-active={active ? "true" : undefined}
      data-unsupported={unsupported ? "true" : undefined}
      data-testid="session-yolo-toggle"
      disabled={busy || unsupported}
      aria-pressed={active}
      title={title}
      onClick={() => onToggle(!active)}
    >
      {active ? (
        <AiTurboIcon size={12} aria-hidden="true" />
      ) : (
        <SysShieldIcon size={12} aria-hidden="true" />
      )}
      <span>{active ? "YOLO" : "自动批准"}</span>
    </button>
  );
}

export interface SessionYoloBannerProps {
  sessionYolo?: boolean;
  globalYolo?: boolean;
  busy?: boolean;
  notice?: string | null;
  onTurnOff: () => void;
  onDismissNotice?: () => void;
}

export function SessionYoloBanner({
  sessionYolo = false,
  globalYolo = false,
  busy = false,
  notice,
  onTurnOff,
  onDismissNotice,
}: SessionYoloBannerProps) {
  if (notice) {
    return (
      <div
        className={s.banner}
        data-tone="warn"
        role="status"
        data-testid="session-yolo-notice"
      >
        <div className={s.bannerText}>
          <SysWarnIcon size={12} aria-hidden="true" />
          <span>{notice}</span>
        </div>
        {onDismissNotice ? (
          <button type="button" className={s.bannerCloseBtn} onClick={onDismissNotice}>
            知道了
          </button>
        ) : null}
      </div>
    );
  }

  if (!sessionYolo || globalYolo) return null;

  return (
    <div
      className={s.banner}
      role="status"
      data-testid="session-yolo-banner"
    >
      <div className={s.bannerText}>
        <AiTurboIcon size={12} aria-hidden="true" />
        <span>
          <strong>当前会话免确认 (YOLO) 已开启</strong> · 仅作用于本会话（免重启生效，切回其他会话不受影响），高风险操作将自动放行。
        </span>
      </div>
      <button
        type="button"
        className={s.bannerCloseBtn}
        disabled={busy}
        onClick={onTurnOff}
        data-testid="session-yolo-turn-off"
      >
        {busy ? "关闭中…" : "关闭本会话 YOLO"}
      </button>
    </div>
  );
}
