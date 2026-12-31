import { useCallback, useId, useRef, useState, type KeyboardEvent } from "react";
import { SysShieldAlertIcon, SysShieldIcon } from "@hermes/icons";
import type { ComposerSessionYoloProps } from "../composer-types";
import s from "./composer-yolo-pill.module.css";

type PillVisualState = "default" | "session" | "global" | "readonly" | "unsupported";

interface PillCopy {
  label: string;
  compactLabel: string;
  extCue?: boolean;
  alertIcon: boolean;
  pressed: boolean;
  nativeTitle?: string;
  ariaLabel: string;
  tipTitle: string;
  tipBadge: string;
  tipBody: string;
}

function resolvePillMeta(props: ComposerSessionYoloProps): {
  state: PillVisualState;
  isDisabled: boolean;
  copy: PillCopy;
} {
  const { sessionYolo, globalYolo, busy, unsupported, disabled } = props;

  if (globalYolo) {
    return {
      state: "global",
      isDisabled: false,
      copy: {
        label: "全局完全权限",
        compactLabel: "全局权限",
        extCue: true,
        alertIcon: true,
        pressed: true,
        ariaLabel: "全局完全权限：全局完全权限（YOLO）已生效，点击前往审批模式设置",
        tipTitle: "全局完全权限（YOLO）已生效",
        tipBadge: "全局策略",
        tipBody: "已在全局安全设置中对全部会话开启免确认自动放行。点击前往「设置 → 审批模式」统一调整。",
      },
    };
  }

  if (disabled) {
    const active = Boolean(sessionYolo);
    const label = active ? "完全权限" : "默认审批";
    return {
      state: "readonly",
      isDisabled: true,
      copy: {
        label,
        compactLabel: label,
        alertIcon: active,
        pressed: active,
        ariaLabel: `${label}：只读镜像会话不可切换`,
        tipTitle: "只读镜像会话不可切换",
        tipBadge: "只读",
        tipBody: "当前为消息频道同步镜像视图，审批策略跟随来源端会话，暂不支持在此切换。",
      },
    };
  }

  if (unsupported) {
    return {
      state: "unsupported",
      isDisabled: true,
      copy: {
        label: "默认审批",
        compactLabel: "默认审批",
        alertIcon: false,
        pressed: false,
        nativeTitle: "当前内置内核暂不支持单会话切换，请更新内置内核或在设置中调整全局审批模式",
        ariaLabel: "默认审批：当前内置内核暂不支持单会话切换，请更新内置内核",
        tipTitle: "当前内核暂不支持单会话切换",
        tipBadge: "需更新内核",
        tipBody: "请更新内置内核以启用单会话免重启完全权限，或前往设置调整全局审批模式。",
      },
    };
  }

  if (sessionYolo) {
    return {
      state: "session",
      isDisabled: busy,
      copy: {
        label: "完全权限",
        compactLabel: "完全权限",
        alertIcon: true,
        pressed: true,
        ariaLabel: busy
          ? "完全权限：正在切换审批模式"
          : "完全权限：本会话完全权限（YOLO）已开启，点击恢复默认审批",
        tipTitle: busy ? "正在切换审批模式…" : "本会话完全权限（YOLO）已开启",
        tipBadge: busy ? "切换中" : "免重启",
        tipBody: "当前对话自动放行高风险工具调用，仅作用于本会话。再次点击恢复默认审批。",
      },
    };
  }

  return {
    state: "default",
    isDisabled: busy,
    copy: {
      label: "默认审批",
      compactLabel: "默认审批",
      alertIcon: false,
      pressed: false,
      ariaLabel: busy
        ? "默认审批：正在切换审批模式"
        : "默认审批：点击开启本会话完全权限（免重启生效）",
      tipTitle: busy ? "正在切换审批模式…" : "默认审批模式",
      tipBadge: busy ? "切换中" : "本会话",
      tipBody: "高风险命令与受保护文件写入会先弹窗确认。点击一键开启本会话完全权限（免重启生效）。",
    },
  };
}

export interface ComposerYoloPillProps {
  sessionYolo: ComposerSessionYoloProps;
}

export function ComposerYoloPill({ sessionYolo }: ComposerYoloPillProps) {
  const tooltipId = useId();
  const anchorRef = useRef<HTMLSpanElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const [tooltipDismissed, setTooltipDismissed] = useState(false);
  const { state, isDisabled, copy } = resolvePillMeta(sessionYolo);

  const clampTooltip = useCallback(() => {
    const anchor = anchorRef.current;
    const tooltip = tooltipRef.current;
    if (!anchor || !tooltip) return;
    const anchorRect = anchor.getBoundingClientRect();
    const tipWidth = tooltip.getBoundingClientRect().width;
    if (tipWidth <= 0) return;

    const composerBox = anchor.closest<HTMLElement>('[data-part="composer-box"]');
    const boxRect = composerBox?.getBoundingClientRect();
    const viewportW = typeof window !== "undefined" ? window.innerWidth : 0;
    const minLeft = Math.max(8, boxRect ? boxRect.left + 8 : 8);
    const maxRight = Math.min(viewportW > 0 ? viewportW - 8 : Infinity, boxRect ? boxRect.right - 8 : Infinity);
    const maxLeft = maxRight - tipWidth;

    const desiredLeft = anchorRect.left + anchorRect.width / 2 - tipWidth / 2;
    const clampedLeft = maxLeft < minLeft ? minLeft : Math.min(Math.max(desiredLeft, minLeft), maxLeft);
    const shift = Math.round(clampedLeft - desiredLeft);
    anchor.style.setProperty("--yolo-tip-shift", `${shift}px`);
  }, []);

  const activate = () => {
    if (isDisabled) return;
    if (state === "global") {
      sessionYolo.onOpenGlobalSettings();
      return;
    }
    sessionYolo.onToggle(!sessionYolo.sessionYolo);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "Escape") {
      setTooltipDismissed(true);
      return;
    }
    // Native <button type="button"> handles single Enter and Space activation;
    // suppress key-repeat so holding Enter/Space cannot rapidly flip state.
    if ((event.key === "Enter" || event.key === " ") && event.repeat) {
      event.preventDefault();
    }
  };

  return (
    <span
      ref={anchorRef}
      className={s.anchor}
      data-testid="composer-yolo-anchor"
      data-tooltip-dismissed={tooltipDismissed ? "true" : undefined}
      onMouseEnter={clampTooltip}
      onMouseLeave={() => {
        if (tooltipDismissed) setTooltipDismissed(false);
      }}
    >
      <button
        type="button"
        className={s.toggle}
        data-state={state}
        data-busy={sessionYolo.busy && !sessionYolo.globalYolo ? "true" : undefined}
        data-testid="composer-yolo-toggle"
        disabled={isDisabled}
        title={copy.nativeTitle}
        aria-pressed={copy.pressed}
        aria-busy={sessionYolo.busy && !sessionYolo.globalYolo ? true : undefined}
        aria-label={copy.ariaLabel}
        aria-describedby={tooltipId}
        onClick={activate}
        onFocus={clampTooltip}
        onKeyDown={handleKeyDown}
        onBlur={() => {
          if (tooltipDismissed) setTooltipDismissed(false);
        }}
      >
        {copy.alertIcon ? (
          <SysShieldAlertIcon size={16} className={s.icon} aria-hidden="true" />
        ) : (
          <SysShieldIcon size={16} className={s.icon} aria-hidden="true" />
        )}
        <span className={s.labelFull}>{copy.label}</span>
        {copy.compactLabel !== copy.label ? (
          <span className={s.labelCompact} aria-hidden="true">
            {copy.compactLabel}
          </span>
        ) : null}
        {copy.extCue ? (
          <span className={s.extCue} aria-hidden="true">
            ↗
          </span>
        ) : null}
      </button>

      <div
        ref={tooltipRef}
        id={tooltipId}
        className={s.tooltip}
        role="tooltip"
        data-testid="composer-yolo-tooltip"
      >
        <div className={s.tipHead}>
          <span className={s.tipTitle}>{copy.tipTitle}</span>
          <span className={s.tipBadge}>{copy.tipBadge}</span>
        </div>
        <p className={s.tipBody}>{copy.tipBody}</p>
      </div>
    </span>
  );
}
