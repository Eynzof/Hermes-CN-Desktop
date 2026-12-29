/**
 * 窗口重新显示后，核对收起期间的回合（F-19）。
 *
 * Windows 上主窗口收进托盘后，WebView2 里的页面处理不到 Rust 中继转发的网关帧：
 * 页面计时器还在跑，回合的应答和事件却一直没处理（QA F-19：120 秒报
 * `RPC timeout: prompt.submit`；加了不降速参数后则停在「正在唤醒 Hermes…」）。
 * 旧内核可能无法重放，规范网关也有有限的回放窗口，
 * 连接本身又没断，原有的「断线重连后 session.resume」不会触发，回合就一直卡住。
 *
 * 这里在窗口重新显示时补一次：当前对话还有回合「进行中」，或有一条「可能已发送」，
 * 就重新 session.resume 一次——回合还在跑就重新接上，已经结束就按历史收尾、显示回复。
 *
 * 两个信号，谁先到算谁，冷却期内只核对一次：
 *  - 页面可见性（document.visibilityState + 原生窗口状态，见 app-visibility.ts）由隐藏变可见；
 *  - Rust 在主窗口从托盘重新显示时发的 `main-window-shown`（带收起时长）。WebView2 在
 *    窗口收进托盘后不一定把页面标成 hidden，页面也可能没处理到「变隐藏」那一刻的事件，
 *    所以不能只靠可见性。
 *
 * 只按事件触发，不依赖计时器：收起期间计时器被节流或时钟跳变都不影响判断。
 */

/** 收起不到这么久不核对：切一下窗口不值得多一次 resume。 */
export const RESYNC_MIN_HIDDEN_MS = 5_000;
/** 两个信号几乎同时到：冷却期内只核对一次。 */
export const RESYNC_COOLDOWN_MS = 3_000;

export interface MainWindowShownSignal {
  hiddenForMs?: unknown;
}

export interface VisibleResyncDeps {
  /** 订阅页面可见性变化（只在变化时回调）。 */
  subscribeVisibility(listener: (visible: boolean) => void): () => void;
  /** Rust 的 `main-window-shown`；没有桌面桥（浏览器）时不传。 */
  onMainWindowShown?: (handler: (payload: MainWindowShownSignal) => void) => () => void;
  now(): number;
  /** 当前对话要不要核对：有回合在进行，或有一条「可能已发送」。 */
  needsResync(): boolean;
  resync(reason: string): Promise<void>;
  /** 窗口从后台/休眠恢复后的轻量重订回调（如重订 `sessions.watch` 并对齐 `session.active_list`）。 */
  onWake?: (reason: string) => Promise<void> | void;
}

export function hiddenForFromSignal(payload: MainWindowShownSignal | undefined): number {
  const value = Number(payload?.hiddenForMs);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

export function installVisibleResync(deps: VisibleResyncDeps): () => void {
  let hiddenAt: number | null = null;
  let inFlight = false;
  let lastStartedAt = Number.NEGATIVE_INFINITY;

  const trigger = (hiddenForMs: number, reason: string) => {
    if (hiddenForMs < RESYNC_MIN_HIDDEN_MS) return;
    const now = deps.now();
    if (inFlight || now - lastStartedAt < RESYNC_COOLDOWN_MS) return;
    let needed = false;
    try {
      needed = deps.needsResync();
    } catch {
      needed = false;
    }
    const hasWake = typeof deps.onWake === "function";
    if (!needed && !hasWake) return;
    inFlight = true;
    lastStartedAt = now;
    const tasks: Array<Promise<unknown>> = [];
    if (hasWake) {
      try {
        tasks.push(Promise.resolve(deps.onWake!(reason)).catch(() => {}));
      } catch {}
    }
    if (needed) {
      try {
        tasks.push(deps.resync(reason).catch(() => {}));
      } catch {}
    }
    void Promise.all(tasks).finally(() => {
      inFlight = false;
    });
  };

  const offVisibility = deps.subscribeVisibility((visible) => {
    if (!visible) {
      if (hiddenAt === null) hiddenAt = deps.now();
      return;
    }
    if (hiddenAt === null) return;
    const hiddenFor = deps.now() - hiddenAt;
    hiddenAt = null;
    trigger(hiddenFor, "visible");
  });

  const offShown = deps.onMainWindowShown?.((payload) => {
    // Rust 记的收起时长更可靠；页面自己记的起点作废，免得随后的可见性变化再算一次。
    const pageHiddenFor = hiddenAt === null ? 0 : deps.now() - hiddenAt;
    hiddenAt = null;
    trigger(Math.max(hiddenForFromSignal(payload), pageHiddenFor), "main-window-shown");
  });

  return () => {
    offVisibility();
    offShown?.();
  };
}
