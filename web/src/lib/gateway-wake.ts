/**
 * OS sleep/wake, online, and visibility listeners for `GatewayClient`.
 */

const WAKE_WATCHDOG_INTERVAL_MS = 2_000;
// 比 watchdog 间隔大得多——正常 tick 间隔约 2s，超过这个值基本只有
// 进程被冻结过（macOS 睡眠 / OS 节流 / 标签页 background）才会出现。
const WAKE_GAP_THRESHOLD_MS = 5_000;

export function installGatewayWakeListeners(
  onWake: (reason: string, forceful: boolean) => void,
): () => void {
  let wakeWatchdogTimer: ReturnType<typeof setInterval> | null = null;
  let lastWakeTickAt = 0;
  let boundOnlineHandler: (() => void) | null = null;
  let boundVisibilityHandler: (() => void) | null = null;
  let unsubscribeSystemResume: (() => void) | null = null;

  // 桌面端有原生系统唤醒信号走 IPC（preload 注入的 onSystemResume），它是 OS 真实
  // 唤醒信号，不会被主线程长任务误触发。JS 侧 setInterval watchdog 在桌面端只会成为
  // 噪声源——长 markdown / shiki 渲染 block 主线程几秒就会被当作"睡过觉"，把健康连接 tear down。
  const hasNativeResumeSignal =
    typeof window !== "undefined" && typeof window.hermesDesktop?.onSystemResume === "function";

  if (!hasNativeResumeSignal) {
    lastWakeTickAt = Date.now();
    wakeWatchdogTimer = setInterval(() => {
      const now = Date.now();
      const gap = now - lastWakeTickAt;
      lastWakeTickAt = now;
      if (gap > WAKE_GAP_THRESHOLD_MS) {
        onWake(`clock-skew ${gap}ms`, true);
      }
    }, WAKE_WATCHDOG_INTERVAL_MS);
  }

  // visibility / online 是"提示"级信号——用户 alt-tab 切回前台或网络恢复时触发，
  // OS 没睡过觉，已有 socket 通常仍然健康，仅在 ws 当前不是 OPEN 时走重连（forceful=false）。
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    boundOnlineHandler = () => onWake("online", false);
    window.addEventListener("online", boundOnlineHandler);
  }
  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    boundVisibilityHandler = () => {
      if (document.visibilityState === "visible") onWake("visible", false);
    };
    document.addEventListener("visibilitychange", boundVisibilityHandler);
  }

  const desktop = typeof window !== "undefined" ? window.hermesDesktop : undefined;
  if (desktop?.onSystemResume) {
    unsubscribeSystemResume = desktop.onSystemResume(() => onWake("powerMonitor", true));
  }

  return () => {
    if (wakeWatchdogTimer) {
      clearInterval(wakeWatchdogTimer);
      wakeWatchdogTimer = null;
    }
    if (boundOnlineHandler && typeof window !== "undefined") {
      window.removeEventListener("online", boundOnlineHandler);
      boundOnlineHandler = null;
    }
    if (boundVisibilityHandler && typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", boundVisibilityHandler);
      boundVisibilityHandler = null;
    }
    if (unsubscribeSystemResume) {
      unsubscribeSystemResume();
      unsubscribeSystemResume = null;
    }
  };
}
