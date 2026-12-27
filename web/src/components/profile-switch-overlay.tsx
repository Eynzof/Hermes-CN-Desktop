import { useSyncExternalStore } from "react";
import { useAtomValue } from "jotai";
import { SysWarnIcon } from "@hermes/icons";
import { Button, LoadingIndicator } from "@hermes/shared-ui";
import { useProfileDisplayResolver } from "@/hooks/use-profile-display";
import { runtime } from "@/lib/runtime";
import {
  dismissRuntimeTransitionError,
  getRuntimeTransitionSnapshot,
  retryRuntimeTransition,
  shouldShowRuntimeTransitionOverlay,
  subscribeRuntimeTransition,
} from "@/lib/runtime-transition";
import { profileSwitchingAtom, runtimeUpdatingAtom } from "@/stores/ui";
import s from "./profile-switch-overlay.module.css";

function subscribeRuntime(listener: () => void) {
  window.addEventListener("hermes-runtime-changed", listener);
  return () => window.removeEventListener("hermes-runtime-changed", listener);
}

// 桌面端切换档案或主动重启工作台内核期间显示。
// 工作台壳保留在底层，不卸载切换到 OfflineShell；此蒙层以克制文案说明
// 正常过渡过程，并在真正失败或超时后立即退出加载态、提供清晰错误与重试入口。
export function ProfileSwitchOverlay() {
  const atomState = useAtomValue(profileSwitchingAtom);
  const runtimeUpdating = useAtomValue(runtimeUpdatingAtom);
  const transition = useSyncExternalStore(
    subscribeRuntimeTransition,
    getRuntimeTransitionSnapshot,
  );
  const backendReady = useSyncExternalStore(subscribeRuntime, () => runtime.isBackendReady());
  const backendRestarting = useSyncExternalStore(
    subscribeRuntime,
    () => runtime.isBackendRestarting(),
  );
  const profileDisplay = useProfileDisplayResolver();

  // 更新流程有专属进度/日志浮层，避免叠两层遮罩。
  if (runtimeUpdating.active) return null;

  const showActive =
    atomState.active ||
    (transition.status === "active" &&
      shouldShowRuntimeTransitionOverlay(transition, backendReady)) ||
    (backendRestarting && !backendReady);

  if (!showActive && transition.status === "error") {
    const errorTitle =
      transition.title ??
      (transition.kind === "profile-switch" ? "切换档案失败" : "重启内核失败");
    return (
      <div
        className={s.backdrop}
        data-testid="runtime-transition-overlay"
        data-state="error"
        role="alertdialog"
        aria-modal="true"
        aria-live="assertive"
      >
        <div className={s.card}>
          <div className={s.title}>
            <span className={s.errorIcon} aria-hidden="true">
              <SysWarnIcon size={16} />
            </span>
            <span>{errorTitle}</span>
          </div>
          <div className={s.transitionBody}>{transition.error}</div>
          {transition.recoveredPreviousProfile ? (
            <div className={s.note}>已自动恢复到原档案。</div>
          ) : null}
          <div className={s.actions}>
            <Button variant="outline" size="sm" onClick={dismissRuntimeTransitionError}>
              关闭
            </Button>
            {transition.canRetry ? (
              <Button variant="solid" tone="accent" size="sm" onClick={retryRuntimeTransition}>
                重试
              </Button>
            ) : null}
          </div>
        </div>
      </div>
    );
  }

  if (!showActive) return null;

  const explicitTitle = atomState.title ?? transition.title;
  const explicitBody = atomState.body ?? transition.body;
  const rawTarget = atomState.targetName ?? transition.targetName;
  const resolvedTarget = rawTarget ? profileDisplay.resolve(rawTarget).label : null;
  const isProfileSwitch =
    transition.kind === "profile-switch" ||
    (atomState.active && !explicitTitle && Boolean(rawTarget));

  const heading = explicitTitle
    ? explicitTitle
    : isProfileSwitch
      ? resolvedTarget
        ? `正在切换到档案「${resolvedTarget}」…`
        : "正在切换档案…"
      : "正在重启工作台内核…";

  const subcopy = explicitBody
    ? explicitBody
    : isProfileSwitch
      ? "正在重启工作台内核并加载该档案配置。"
      : "正在重启工作台内核并重新建立连接，完成后将自动恢复。";

  return (
    <div
      className={s.backdrop}
      data-testid="runtime-transition-overlay"
      data-state="loading"
      data-transition-kind={isProfileSwitch ? "profile-switch" : (transition.kind ?? "kernel-restart")}
      role="status"
      aria-live="polite"
      aria-busy="true"
    >
      <div className={s.card}>
        <div className={s.title}>
          <LoadingIndicator size="sm" />
          <span>{heading}</span>
        </div>
        <div className={s.transitionBody}>{subcopy}</div>
      </div>
    </div>
  );
}
