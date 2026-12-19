import { describe, expect, it, vi } from "vitest";
import {
  RESYNC_COOLDOWN_MS,
  RESYNC_MIN_HIDDEN_MS,
  hiddenForFromSignal,
  installVisibleResync,
  type MainWindowShownSignal,
  type VisibleResyncDeps,
} from "./visible-resync";

function harness(options: { needsResync?: boolean; withShownSignal?: boolean; resync?: VisibleResyncDeps["resync"] } = {}) {
  let now = 1_000_000;
  let visibility: ((visible: boolean) => void) | null = null;
  let shown: ((payload: MainWindowShownSignal) => void) | null = null;
  const needsResync = vi.fn(() => options.needsResync ?? true);
  const resync = vi.fn(options.resync ?? (async () => {}));
  const dispose = installVisibleResync({
    subscribeVisibility: (listener) => {
      visibility = listener;
      return () => {
        visibility = null;
      };
    },
    onMainWindowShown: options.withShownSignal === false
      ? undefined
      : (handler) => {
          shown = handler;
          return () => {
            shown = null;
          };
        },
    now: () => now,
    needsResync,
    resync,
  });
  return {
    needsResync,
    resync,
    dispose,
    advance(ms: number) {
      now += ms;
    },
    setClock(value: number) {
      now = value;
    },
    hide() {
      visibility?.(false);
    },
    show() {
      visibility?.(true);
    },
    trayShown(payload: MainWindowShownSignal) {
      shown?.(payload);
    },
    get subscribed() {
      return { visibility: visibility !== null, shown: shown !== null };
    },
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("installVisibleResync（F-19：窗口收起再显示后核对回合）", () => {
  it("收进托盘 10 分钟后再显示：核对一次", async () => {
    const h = harness();
    h.hide();
    h.advance(10 * 60_000);
    h.show();
    expect(h.resync).toHaveBeenCalledTimes(1);
    expect(h.resync).toHaveBeenCalledWith("visible");
  });

  it("只是短暂切走（不到阈值）：不核对", () => {
    const h = harness();
    h.hide();
    h.advance(RESYNC_MIN_HIDDEN_MS - 1);
    h.show();
    expect(h.resync).not.toHaveBeenCalled();
  });

  it("页面没察觉自己被隐藏（WebView2 不报 hidden）：靠 Rust 的 main-window-shown 核对", () => {
    const h = harness();
    h.trayShown({ hiddenForMs: 645_000 });
    expect(h.resync).toHaveBeenCalledTimes(1);
    expect(h.resync).toHaveBeenCalledWith("main-window-shown");
  });

  it("两个信号先后到：冷却期内只核对一次", async () => {
    const h = harness();
    h.hide();
    h.advance(700_000);
    h.trayShown({ hiddenForMs: 700_000 });
    h.show();
    expect(h.resync).toHaveBeenCalledTimes(1);
    await flush();
    // 冷却期过后、再收起再显示，照常核对。
    h.advance(RESYNC_COOLDOWN_MS);
    h.hide();
    h.advance(RESYNC_MIN_HIDDEN_MS);
    h.show();
    expect(h.resync).toHaveBeenCalledTimes(2);
  });

  it("Rust 信号先到时作废页面自己记的起点，随后的可见性变化不再算一次", async () => {
    const h = harness();
    h.hide();
    h.advance(60_000);
    h.trayShown({ hiddenForMs: 60_000 });
    await flush();
    h.advance(RESYNC_COOLDOWN_MS + 1);
    h.show();
    expect(h.resync).toHaveBeenCalledTimes(1);
  });

  it("没有进行中的回合、也没有「可能已发送」：不核对", () => {
    const h = harness({ needsResync: false });
    h.trayShown({ hiddenForMs: 600_000 });
    expect(h.needsResync).toHaveBeenCalled();
    expect(h.resync).not.toHaveBeenCalled();
  });

  it("收起期间系统时钟往回跳：页面算出的时长无效，仍以 Rust 记的时长为准", () => {
    const h = harness();
    h.hide();
    h.setClock(0);
    h.show();
    expect(h.resync).not.toHaveBeenCalled();
    h.hide();
    h.setClock(-5_000);
    h.trayShown({ hiddenForMs: 30_000 });
    expect(h.resync).toHaveBeenCalledTimes(1);
  });

  it("收起期间计时器被节流也不影响：判断只看事件，不靠定时器", () => {
    vi.useFakeTimers();
    try {
      const h = harness();
      h.hide();
      // 节流下定时器一分钟才跑一次：这里一个都不跑，只拨时钟。
      h.advance(15 * 60_000);
      h.show();
      expect(h.resync).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("核对失败（连接还没好）：不抛出，下次显示再试", async () => {
    const h = harness({ resync: async () => { throw new Error("WebSocket not connected"); } });
    h.trayShown({ hiddenForMs: 600_000 });
    await flush();
    h.advance(RESYNC_COOLDOWN_MS);
    h.trayShown({ hiddenForMs: 600_000 });
    expect(h.resync).toHaveBeenCalledTimes(2);
  });

  it("上一次核对还没结束：不叠加", () => {
    let release: () => void = () => {};
    const h = harness({ resync: () => new Promise<void>((resolve) => { release = resolve; }) });
    h.trayShown({ hiddenForMs: 600_000 });
    h.advance(RESYNC_COOLDOWN_MS * 10);
    h.trayShown({ hiddenForMs: 600_000 });
    expect(h.resync).toHaveBeenCalledTimes(1);
    release();
  });

  it("浏览器里没有桌面桥：只看可见性", () => {
    const h = harness({ withShownSignal: false });
    expect(h.subscribed).toEqual({ visibility: true, shown: false });
    h.hide();
    h.advance(RESYNC_MIN_HIDDEN_MS);
    h.show();
    expect(h.resync).toHaveBeenCalledTimes(1);
  });

  it("dispose 后不再响应", () => {
    const h = harness();
    h.dispose();
    expect(h.subscribed).toEqual({ visibility: false, shown: false });
  });

  it("hiddenForFromSignal 只认有限正数", () => {
    expect(hiddenForFromSignal({ hiddenForMs: 1234 })).toBe(1234);
    expect(hiddenForFromSignal({ hiddenForMs: "oops" })).toBe(0);
    expect(hiddenForFromSignal({ hiddenForMs: -1 })).toBe(0);
    expect(hiddenForFromSignal(undefined)).toBe(0);
  });
});
