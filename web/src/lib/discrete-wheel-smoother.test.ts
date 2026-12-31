// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startFloatingScrollbars } from "./floating-scrollbars";
import { writeUiValue } from "./ui-store";
import {
  DEFAULT_SPRING_OMEGA,
  DISCRETE_IDENTITY_KNEE_PX,
  DISCRETE_MIN_STEP_PX,
  DISCRETE_WHEEL_SMOOTH_KEY,
  INITIAL_VELOCITY_RATIO,
  NATIVE_DISCRETE_FRESHNESS_MS,
  PRECISE_LOCKOUT_MS,
  createDiscreteWheelClassifier,
  findScrollableAncestor,
  installDiscreteWheelSmoother,
  mapDiscreteWheelDelta,
  stepCriticallyDampedSpring,
} from "./discrete-wheel-smoother";

describe("createDiscreteWheelClassifier", () => {
  it("classifies discrete mechanical mouse wheel ticks in browser fallback (line mode and integer >=40px)", () => {
    const classifier = createDiscreteWheelClassifier();

    expect(
      classifier.classify({ deltaMode: 0, deltaX: 0, deltaY: -120 }, 1000),
    ).toBe("discrete");
    expect(
      classifier.classify({ deltaMode: 0, deltaX: 0, deltaY: -120 }, 1125),
    ).toBe("discrete");
    expect(
      classifier.classify({ deltaMode: 1, deltaX: 0, deltaY: 3 }, 1250),
    ).toBe("discrete");
    // Fast discrete ratchet click while already in an active discrete burst.
    expect(
      classifier.classify({ deltaMode: 0, deltaX: 0, deltaY: -120 }, 1265, true),
    ).toBe("discrete");
  });

  it("accepts real macOS small and fractional mechanical wheel deltas when AppKit confirms discrete hardware", () => {
    const classifier = createDiscreteWheelClassifier();

    // First lock out via trackpad / precise stream
    expect(
      classifier.classify(
        { deltaMode: 0, deltaX: 0, deltaY: -6.5 },
        1000,
        false,
        { kind: "precise", lastDiscreteTs: 0 },
      ),
    ).toBe("precise");
    expect(classifier.isPreciseLocked(1050)).toBe(true);

    // Immediately switch to a mechanical mouse: macOS WebKit delivers 4.000244, 4, 12, 16.5, 24, 32px
    let t = 1060;
    for (const dy of [4.000244, 4, -12, 16.5, -24, 32]) {
      expect(
        classifier.classify(
          { deltaMode: 0, deltaX: 0, deltaY: dy },
          t,
          false,
          { kind: "discrete", lastDiscreteTs: t - 2 },
        ),
      ).toBe("discrete");
      expect(classifier.isPreciseLocked(t)).toBe(false);
      t += 80;
    }
  });

  it("immediately bypasses when AppKit switches back to hasPreciseScrollingDeltas=true (trackpad/Magic Mouse/Mos)", () => {
    const classifier = createDiscreteWheelClassifier();

    // Active discrete mechanical wheel
    expect(
      classifier.classify(
        { deltaMode: 0, deltaX: 0, deltaY: -12 },
        2000,
        false,
        { kind: "discrete", lastDiscreteTs: 1998 },
      ),
    ).toBe("discrete");

    // 16ms later user touches trackpad -> Rust clears marker to kind="precise", ts=0.
    // Even an exact integer -80px from trackpad must bypass 100%.
    expect(
      classifier.classify(
        { deltaMode: 0, deltaX: 0, deltaY: -80 },
        2016,
        true,
        { kind: "precise", lastDiscreteTs: 0 },
      ),
    ).toBe("precise");
    expect(classifier.isPreciseLocked(2016)).toBe(true);
  });

  it("expires stale native discrete markers past the freshness window and falls back safely", () => {
    const classifier = createDiscreteWheelClassifier();

    // Stale native discrete timestamp (> 150ms old) must NOT blindly smooth a tiny 8px event.
    expect(
      classifier.classify(
        { deltaMode: 0, deltaX: 0, deltaY: -8 },
        1000 + NATIVE_DISCRETE_FRESHNESS_MS + 10,
        false,
        { kind: "discrete", lastDiscreteTs: 1000 },
      ),
    ).toBe("precise");
  });

  it("bypasses trackpad, Magic Mouse, and Mos/LinearMouse 100% in fallback mode and locks out for 400ms", () => {
    const classifier = createDiscreteWheelClassifier();

    // Trackpad fractional sub-pixel delta
    expect(
      classifier.classify({ deltaMode: 0, deltaX: 0, deltaY: -8.5 }, 1000),
    ).toBe("precise");
    expect(classifier.isPreciseLocked(1200)).toBe(true);

    // Even a large integer event arriving inside the 400ms lockout stays bypassed
    expect(
      classifier.classify({ deltaMode: 0, deltaX: 0, deltaY: -60 }, 1100),
    ).toBe("precise");

    // Once lockout expires after 400ms of silence, discrete wheel is accepted again
    expect(
      classifier.classify(
        { deltaMode: 0, deltaX: 0, deltaY: -120 },
        1000 + PRECISE_LOCKOUT_MS + 50,
      ),
    ).toBe("discrete");

    // Horizontal deltaX immediately classifies as precise and locks out
    expect(
      classifier.classify({ deltaMode: 0, deltaX: 2, deltaY: -80 }, 2000),
    ).toBe("precise");
    expect(classifier.isPreciseLocked(2200)).toBe(true);

    // Mos / LinearMouse high-frequency smooth stream (16ms interval, <20px or <40px)
    classifier.reset();
    let t = 3000;
    for (const dy of [-12, -18, -24, -30, -24, -14, -6]) {
      expect(
        classifier.classify({ deltaMode: 0, deltaX: 0, deltaY: dy }, t),
      ).toBe("precise");
      t += 16;
    }
    expect(classifier.isPreciseLocked(t + 100)).toBe(true);
  });

  it("always bypasses zoom/modifier chords, horizontal deltas, and already-prevented wheel events even with native discrete signal", () => {
    const classifier = createDiscreteWheelClassifier();
    const freshDiscrete = { kind: "discrete" as const, lastDiscreteTs: 998 };

    expect(
      classifier.classify({ deltaMode: 0, deltaX: 0, deltaY: -12, ctrlKey: true }, 1000, false, freshDiscrete),
    ).toBe("precise");
    expect(
      classifier.classify({ deltaMode: 0, deltaX: 0, deltaY: -12, shiftKey: true }, 1010, false, freshDiscrete),
    ).toBe("precise");
    expect(
      classifier.classify({ deltaMode: 0, deltaX: 4, deltaY: -12 }, 1020, false, freshDiscrete),
    ).toBe("precise");
    expect(
      classifier.classify({ deltaMode: 0, deltaX: 0, deltaY: -12, defaultPrevented: true }, 1030, false, freshDiscrete),
    ).toBe("precise");
  });
});

describe("mapDiscreteWheelDelta", () => {
  it("lifts tiny macOS first-notch deltas monotonically and joins 1:1 identity at 64px", () => {
    const samples = [4, 4.000244, 12, 16.5, 24, 36, 48, 64, 120];
    let prev = 0;
    for (const raw of samples) {
      const mapped = mapDiscreteWheelDelta(raw, 0, 0);
      expect(mapped).toBeGreaterThan(prev);
      if (raw < DISCRETE_IDENTITY_KNEE_PX) {
        expect(mapped).toBeGreaterThan(DISCRETE_MIN_STEP_PX);
        expect(mapped).toBeLessThan(DISCRETE_IDENTITY_KNEE_PX);
      } else {
        expect(mapped).toBe(raw);
      }
      prev = mapped;
    }

    // Preserves sign and leaves line/page modes untouched
    expect(mapDiscreteWheelDelta(-12, 0, 0)).toBeLessThan(-DISCRETE_MIN_STEP_PX);
    expect(mapDiscreteWheelDelta(60, 1, 3)).toBe(60);
    expect(mapDiscreteWheelDelta(500, 2, 3)).toBe(500);
  });

  it("remains strictly monotonic under continuous burst gain without jumping at the 64px knee", () => {
    const samples = [4, 12, 24, 48, 63.9, 64, 120];
    let prev = 0;
    for (const raw of samples) {
      const mapped = mapDiscreteWheelDelta(raw, 0, 4);
      expect(mapped).toBeGreaterThan(prev);
      prev = mapped;
    }
    expect(mapDiscreteWheelDelta(4, 0, 3)).toBeGreaterThan(mapDiscreteWheelDelta(4, 0, 0));
    expect(mapDiscreteWheelDelta(64, 0, 4)).toBe(64);
  });
});

describe("stepCriticallyDampedSpring", () => {
  it("converges monotonically with zero overshoot both from rest and with initial velocity kick", () => {
    for (const ratio of [0, INITIAL_VELOCITY_RATIO]) {
      let pos = 1000;
      const target = 880; // -120px upward tick
      let velocity = ratio * DEFAULT_SPRING_OMEGA * (target - pos);
      const dt = 1 / 60;
      let settledFrame = -1;

      for (let frame = 1; frame <= 35; frame += 1) {
        const next = stepCriticallyDampedSpring(pos, target, velocity, dt, DEFAULT_SPRING_OMEGA);
        // Zero overshoot: position must never pass below target when moving downward to 880
        expect(next.pos).toBeGreaterThanOrEqual(target);
        expect(next.pos).toBeLessThanOrEqual(pos);
        pos = next.pos;
        velocity = next.velocity;
        if (next.settled && settledFrame < 0) {
          settledFrame = frame;
          break;
        }
      }

      expect(pos).toBe(target);
      expect(settledFrame).toBeGreaterThan(0);
      expect(settledFrame).toBeLessThanOrEqual(32);
    }
  });
});

describe("findScrollableAncestor", () => {
  it("finds the scrollable ancestor even when wheel target is an SVGElement icon inside a scrollable list", () => {
    const scroller = document.createElement("div");
    scroller.style.overflowY = "auto";
    Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 400 });
    Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 1600 });
    scroller.scrollTop = 200;

    const button = document.createElement("button");
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    svg.appendChild(path);
    button.appendChild(svg);
    scroller.appendChild(button);
    document.body.appendChild(scroller);

    try {
      expect(findScrollableAncestor(path, 12)).toBe(scroller);
      expect(findScrollableAncestor(svg, -12)).toBe(scroller);
    } finally {
      scroller.remove();
    }
  });
});

describe("installDiscreteWheelSmoother", () => {
  let scroller: HTMLDivElement;
  let rafQueue: Array<(ts: number) => void>;
  let nowMs: number;
  let nextRafId: number;

  beforeEach(() => {
    writeUiValue(DISCRETE_WHEEL_SMOOTH_KEY, true);
    delete window.__HERMES_MACOS_WHEEL_KIND__;
    delete window.__HERMES_LAST_DISCRETE_WHEEL_TS__;
    rafQueue = [];
    nowMs = 1000;
    nextRafId = 1;

    vi.spyOn(performance, "now").mockImplementation(() => nowMs);
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafQueue.push(cb);
      return nextRafId++;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {
      rafQueue.length = 0;
    });

    scroller = document.createElement("div");
    scroller.style.overflowY = "auto";
    Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 600 });
    Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 4000 });
    scroller.scrollTop = 2000;
    document.body.appendChild(scroller);
  });

  afterEach(() => {
    scroller.remove();
    delete window.__HERMES_MACOS_WHEEL_KIND__;
    delete window.__HERMES_LAST_DISCRETE_WHEEL_TS__;
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    writeUiValue(DISCRETE_WHEEL_SMOOTH_KEY, true);
  });

  function flushFrames(count: number, stepMs = 16.67) {
    for (let i = 0; i < count; i += 1) {
      nowMs += stepMs;
      const callbacks = rafQueue.splice(0, rafQueue.length);
      for (const cb of callbacks) cb(nowMs);
    }
  }

  function tick(target: Element = scroller, deltaY = 120) {
    const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  }

  it("keeps Tauri listener-free until a fresh AppKit tick and disarms on precise, blur or 1500ms idle", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.stubGlobal("__TAURI_INTERNALS__", {});
    const add = vi.spyOn(window, "addEventListener");
    const remove = vi.spyOn(window, "removeEventListener");
    const cleanup = installDiscreteWheelSmoother({ hostOS: "macos" });
    const signal = window.__HERMES_ON_MACOS_WHEEL_SIGNAL__!;
    const arms = () => add.mock.calls.filter(([name]) => name === "wheel");
    const disarms = () => remove.mock.calls.filter(([name]) => name === "wheel");
    try {
      expect(arms()).toHaveLength(0);
      expect(tick()).toBe(false);
      signal("discrete", nowMs - 151);
      expect(arms()).toHaveLength(0);
      signal("discrete", nowMs);
      expect(arms()).toHaveLength(1);
      expect(arms()[0]![2]).toEqual({ capture: true, passive: false });
      expect(rafQueue).toHaveLength(0); // escaped tick must not be replayed
      expect(tick(scroller, 4.5)).toBe(true);
      expect(rafQueue).toHaveLength(1);
      const old = nowMs;
      nowMs += 10;
      signal("precise", 0);
      expect(rafQueue).toHaveLength(0);
      expect(disarms()).toHaveLength(1);
      signal("discrete", old);
      expect(tick()).toBe(false);
      expect(arms()).toHaveLength(1);

      signal("discrete", ++nowMs);
      expect(tick()).toBe(true);
      window.dispatchEvent(new Event("blur"));
      expect(disarms()).toHaveLength(2);
      expect(rafQueue).toHaveLength(0);
      signal("discrete", ++nowMs);
      vi.advanceTimersByTime(1100);
      nowMs += 1100;
      expect(tick()).toBe(false); // stale hardware marker cannot claim even a large delta
      signal("discrete", nowMs);
      expect(arms()).toHaveLength(3);
      vi.advanceTimersByTime(1499);
      expect(disarms()).toHaveLength(2);
      vi.advanceTimersByTime(1);
      expect(disarms()).toHaveLength(3);
      expect(tick()).toBe(false);
    } finally {
      cleanup();
    }
    expect(window.__HERMES_ON_MACOS_WHEEL_SIGNAL__).toBeUndefined();
    signal("discrete", ++nowMs);
    expect(arms()).toHaveLength(3);
  });

  it("disarms on reduced motion or disabled settings and requires a new signal to resume", () => {
    const media = Object.assign(new EventTarget(), { matches: false });
    vi.stubGlobal("matchMedia", () => media);
    const cleanup = installDiscreteWheelSmoother({ hostOS: "macos", signalBridge: true });
    const signal = () => window.__HERMES_ON_MACOS_WHEEL_SIGNAL__!("discrete", ++nowMs);
    try {
      signal();
      expect(tick()).toBe(true);
      media.matches = true;
      media.dispatchEvent(new Event("change"));
      expect(rafQueue).toHaveLength(0);
      signal();
      expect(tick()).toBe(false);
      media.matches = false;
      media.dispatchEvent(new Event("change"));
      expect(tick()).toBe(false);
      signal();
      expect(tick()).toBe(true);
      writeUiValue(DISCRETE_WHEEL_SMOOTH_KEY, false);
      expect(rafQueue).toHaveLength(0);
      signal();
      writeUiValue(DISCRETE_WHEEL_SMOOTH_KEY, true);
      expect(tick()).toBe(false);
      signal();
      expect(tick()).toBe(true);
    } finally {
      cleanup();
    }
  });

  it.each([false, true])("never starts or retargets unless preventDefault succeeds (bridge %s)", (signalBridge) => {
    const cleanup = installDiscreteWheelSmoother({ hostOS: "macos", signalBridge });
    try {
      window.__HERMES_ON_MACOS_WHEEL_SIGNAL__?.("discrete", nowMs);
      const rejected = () => {
        for (const reason of ["non-cancelable", "claimed", "ignored"]) {
          const event = new WheelEvent("wheel", {
            deltaY: -120, bubbles: true, cancelable: reason !== "non-cancelable",
          });
          if (reason === "claimed") event.preventDefault();
          const prevent = vi.spyOn(event, "preventDefault").mockImplementation(() => {});
          scroller.dispatchEvent(event);
          expect(prevent).toHaveBeenCalledTimes(reason === "ignored" ? 1 : 0);
        }
      };
      rejected();
      expect(rafQueue).toHaveLength(0);
      nowMs += 40;
      expect(tick()).toBe(true);
      flushFrames(1);
      rejected();
      flushFrames(60);
      expect(scroller.scrollTop).toBe(2120);
      expect(window.__HERMES_WHEEL_SMOOTHER_STATS__?.intercepted).toBe(1);
    } finally {
      cleanup();
    }
  });

  it("reuses a resolved burst target only across stable origin, size, direction and scroll range", () => {
    const inner = scroller.appendChild(document.createElement("div"));
    inner.style.overflowY = "auto";
    Object.defineProperty(inner, "clientHeight", { configurable: true, value: 100 });
    Object.defineProperty(inner, "scrollHeight", { configurable: true, value: 600 });
    inner.scrollTop = 250;
    const a = inner.appendChild(document.createElement("span"));
    const b = inner.appendChild(document.createElement("span"));
    const height = vi.spyOn(a, "scrollHeight", "get");
    const styles = vi.spyOn(window, "getComputedStyle");
    const cleanup = installDiscreteWheelSmoother({ hostOS: "macos" });
    try {
      expect(tick(a)).toBe(true);
      expect(tick(a)).toBe(true);
      expect(height).toHaveBeenCalledTimes(1);
      expect(styles).toHaveBeenCalledTimes(1);
      expect(tick(b)).toBe(true);
      expect(tick(b, -120)).toBe(true);
      expect(styles).toHaveBeenCalledTimes(3);
      Object.defineProperty(inner, "scrollHeight", { value: 700 });
      expect(tick(b, -120)).toBe(true);
      expect(styles).toHaveBeenCalledTimes(4);
      inner.scrollTop = 0;
      expect(tick(b, -120)).toBe(true);
      flushFrames(1);
      expect(scroller.scrollTop).toBeLessThan(2000);
      inner.remove();
      scroller.appendChild(b);
      expect(tick(b, -120)).toBe(true);
      for (const name of ["cm-editor", "xterm", "xterm-viewport"]) {
        scroller.className = name;
        expect(tick(b, -120)).toBe(false);
      }
      scroller.className = "";
      scroller.dataset.wheelSmooth = "off";
      expect(tick(b)).toBe(false);
    } finally {
      cleanup();
    }
  });

  it("stays 100% inert on Windows and Linux without preventing wheel events", () => {
    const winCleanup = installDiscreteWheelSmoother({ hostOS: "windows" });
    const winEvt = new WheelEvent("wheel", {
      deltaY: -120,
      deltaMode: 0,
      cancelable: true,
      bubbles: true,
    });
    scroller.dispatchEvent(winEvt);
    expect(winEvt.defaultPrevented).toBe(false);
    winCleanup();

    const linuxCleanup = installDiscreteWheelSmoother({ hostOS: "linux" });
    const linuxEvt = new WheelEvent("wheel", {
      deltaY: -120,
      deltaMode: 0,
      cancelable: true,
      bubbles: true,
    });
    scroller.dispatchEvent(linuxEvt);
    expect(linuxEvt.defaultPrevented).toBe(false);
    linuxCleanup();
  });

  it.each([1, 2])("intercepts macOS small and fractional ticks at DPR %i and bypasses trackpad", (dpr) => {
    vi.stubGlobal("devicePixelRatio", dpr);
    const cleanup = installDiscreteWheelSmoother({ hostOS: "macos" });
    try {
      for (const dy of [4, 12, 16.5, 24]) {
        nowMs += 200;
        window.__HERMES_MACOS_WHEEL_KIND__ = "discrete";
        window.__HERMES_LAST_DISCRETE_WHEEL_TS__ = nowMs - 1;

        const before = scroller.scrollTop;
        const evt = new WheelEvent("wheel", {
          deltaY: dy,
          deltaMode: 0,
          cancelable: true,
          bubbles: true,
        });
        scroller.dispatchEvent(evt);
        expect(evt.defaultPrevented).toBe(true);

        // First 120Hz frame starts gliding immediately without a 1-step teleport
        flushFrames(1, 8.33);
        expect(scroller.scrollTop).toBeGreaterThan(before);
        expect(scroller.scrollTop).toBeLessThan(before + mapDiscreteWheelDelta(dy, 0, 0));

        flushFrames(60, 8.33);
        const expectedDelta = mapDiscreteWheelDelta(dy, 0, 0);
        // At DPR 1 the 24px notch maps to exactly 46.5px. Require the
        // nearest physical pixel (including the half-pixel tie).
        expect(scroller.scrollTop).toBe(Math.round((before + expectedDelta) * dpr) / dpr);
      }

      expect(window.__HERMES_WHEEL_SMOOTHER_STATS__?.nativeDiscreteHits).toBe(4);
      expect(window.__HERMES_WHEEL_SMOOTHER_STATS__?.intercepted).toBe(4);

      // Trackpad reports hasPreciseScrollingDeltas=true -> kind="precise", ts=0 -> 100% bypassed
      nowMs += 16;
      window.__HERMES_MACOS_WHEEL_KIND__ = "precise";
      window.__HERMES_LAST_DISCRETE_WHEEL_TS__ = 0;

      const trackpadEvt = new WheelEvent("wheel", {
        deltaY: -80,
        deltaMode: 0,
        cancelable: true,
        bubbles: true,
      });
      scroller.dispatchEvent(trackpadEvt);
      expect(trackpadEvt.defaultPrevented).toBe(false);
      expect(window.__HERMES_WHEEL_SMOOTHER_STATS__?.nativePreciseHits).toBe(1);
      expect(window.__HERMES_WHEEL_SMOOTHER_STATS__?.bypassed).toBe(1);
    } finally {
      cleanup();
    }
  });

  it("smoothly interpolates discrete macOS wheel ticks, reverses immediately on opposite tick, and stops on pointerdown", () => {
    const cleanup = installDiscreteWheelSmoother({ hostOS: "macos" });
    try {
      const discreteEvt = new WheelEvent("wheel", {
        deltaY: -120,
        deltaMode: 0,
        cancelable: true,
        bubbles: true,
      });
      scroller.dispatchEvent(discreteEvt);
      expect(discreteEvt.defaultPrevented).toBe(true);

      // Frame 1 moves smoothly (not an instant 120px jump)
      flushFrames(1);
      expect(scroller.scrollTop).toBeLessThan(2000);
      expect(scroller.scrollTop).toBeGreaterThan(1920);

      // Continuous second tick accumulates target and preserves momentum
      nowMs += 100;
      const discreteEvt2 = new WheelEvent("wheel", {
        deltaY: -120,
        deltaMode: 0,
        cancelable: true,
        bubbles: true,
      });
      scroller.dispatchEvent(discreteEvt2);
      expect(discreteEvt2.defaultPrevented).toBe(true);

      flushFrames(30);
      expect(Math.round(scroller.scrollTop)).toBe(1760);

      // Opposite direction mid-flight reverses immediately without drifting further upward
      nowMs += 300;
      window.__HERMES_MACOS_WHEEL_KIND__ = "discrete";
      window.__HERMES_LAST_DISCRETE_WHEEL_TS__ = nowMs - 1;
      scroller.dispatchEvent(
        new WheelEvent("wheel", { deltaY: -120, deltaMode: 0, cancelable: true, bubbles: true }),
      );
      flushFrames(2, 8.33);
      const posBeforeReverse = scroller.scrollTop;

      window.__HERMES_LAST_DISCRETE_WHEEL_TS__ = nowMs - 1;
      scroller.dispatchEvent(
        new WheelEvent("wheel", { deltaY: 16, deltaMode: 0, cancelable: true, bubbles: true }),
      );
      flushFrames(1, 8.33);
      expect(scroller.scrollTop).toBeGreaterThan(posBeforeReverse);

      // Trackpad small fractional delta (fallback without native marker) is 100% bypassed
      delete window.__HERMES_MACOS_WHEEL_KIND__;
      delete window.__HERMES_LAST_DISCRETE_WHEEL_TS__;
      nowMs += 500;
      const trackpadEvt = new WheelEvent("wheel", {
        deltaY: -6.5,
        deltaMode: 0,
        cancelable: true,
        bubbles: true,
      });
      scroller.dispatchEvent(trackpadEvt);
      expect(trackpadEvt.defaultPrevented).toBe(false);
      expect(window.__HERMES_WHEEL_SMOOTHER_STATS__?.bypassed).toBeGreaterThanOrEqual(1);

      // pointerdown immediately stops an in-flight discrete animation
      nowMs += 600;
      const tick3 = new WheelEvent("wheel", {
        deltaY: -120,
        deltaMode: 0,
        cancelable: true,
        bubbles: true,
      });
      scroller.dispatchEvent(tick3);
      flushFrames(1);
      const midPos = scroller.scrollTop;
      window.dispatchEvent(new Event("pointerdown"));
      flushFrames(10);
      expect(scroller.scrollTop).toBe(midPos);
    } finally {
      cleanup();
    }
  });

  it.each(["auto", "smooth"])("shares a single 120Hz frame with the thumb for scroll-behavior: %s", (behavior) => {
    vi.stubGlobal("devicePixelRatio", 2);
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(pointer: fine)" }));
    scroller.style.scrollBehavior = behavior;
    const cleanupBars = startFloatingScrollbars();
    const cleanup = installDiscreteWheelSmoother({ hostOS: "macos" });
    try {
      let top = 2000;
      let wrote = false;
      let readbacks = 0;
      const writes: number[] = [];
      const apply = (value: number) => {
        writes.push(value);
        top = value;
        wrote = true;
      };
      Object.defineProperty(scroller, "scrollTop", {
        configurable: true,
        get: () => {
          if (wrote) readbacks++;
          return top;
        },
        set: apply,
      });
      const instant = vi.fn((options: ScrollToOptions) => {
        expect(options.behavior).toBe("instant");
        apply(options.top!);
      });
      scroller.scrollTo = instant as typeof scroller.scrollTo;
      scroller.dispatchEvent(new Event("scroll"));
      flushFrames(2, 8.33);
      const thumb = document.querySelector<HTMLElement>('[data-axis="y"][data-on]')!;
      const height = vi.spyOn(thumb.style, "height", "set");
      const scrollBehavior = vi.spyOn(scroller.style, "scrollBehavior", "set");
      const styles = vi.spyOn(window, "getComputedStyle");

      for (let i = 0; i < 60; i++) {
        wrote = false;
        const before = writes.length;
        if (i % 6 === 0) {
          scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -80, bubbles: true, cancelable: true }));
        }
        scroller.dispatchEvent(new Event("scroll"));
        expect(writes).toHaveLength(before);
        expect(rafQueue).toHaveLength(1);
        flushFrames(1, i % 2 ? 8.6 : 8.06);
        expect(writes).toHaveLength(before + 1);
        expect(Number.isInteger(top * devicePixelRatio)).toBe(true);
        // A 600px viewport over 4000px of content has 0.15px of thumb
        // travel per CSS pixel. It reflects this rAF, not the previous one.
        const thumbTop = parseFloat(thumb.style.transform.split(",")[1]);
        expect(Math.abs(thumbTop - (2 + top * 0.15))).toBeLessThan(0.25);
      }
      expect(readbacks).toBe(0);
      expect(styles).toHaveBeenCalledTimes(1);
      expect(scrollBehavior).not.toHaveBeenCalled();
      expect(height).not.toHaveBeenCalled();
      expect(instant).toHaveBeenCalledTimes(behavior === "smooth" ? 60 : 0);
      expect(top).toBeGreaterThan(1200);
      // The final tick is only 50ms old: it must still be gliding.
      expect(top).toBeLessThan(2000);
      flushFrames(80, 8.33);
      expect(top).toBe(1200);
    } finally {
      cleanup();
      cleanupBars();
    }
  });

  it("keeps a continuous spring through stale timestamps, pixel rounding and external jumps", () => {
    vi.stubGlobal("devicePixelRatio", 2);
    const cleanup = installDiscreteWheelSmoother({ hostOS: "macos" });
    const tick = () => scroller.dispatchEvent(
      new WheelEvent("wheel", { deltaY: 120, cancelable: true, bubbles: true }),
    );
    try {
      let top = 2000;
      const writes: number[] = [];
      Object.defineProperty(scroller, "scrollTop", {
        configurable: true,
        get: () => top,
        set: (value: number) => { writes.push(value); top = value; },
      });
      tick();
      rafQueue.shift()!(nowMs - 5);
      expect(writes).toHaveLength(0);
      flushFrames(1, 8.33);
      const velocity = INITIAL_VELOCITY_RATIO * DEFAULT_SPRING_OMEGA * 120;
      const first = stepCriticallyDampedSpring(2000, 2120, velocity, 0.00833);
      expect(top).toBe(Math.round(first.pos * 2) / 2);
      flushFrames(80, 8.33);
      expect(top).toBe(2120);
      expect(rafQueue).toHaveLength(0);
      expect(writes.length).toBeGreaterThan(20);
      expect(writes.every((value, i) => i === 0 || value > writes[i - 1])).toBe(true);

      tick();
      flushFrames(1, 8.33);
      top = 400;
      flushFrames(2, 8.33);
      expect(top).toBe(400);
      expect(rafQueue).toHaveLength(0);

      nowMs += 80; // A new discrete tick outside the fallback classifier’s 25ms window.
      top = 3380;
      tick();
      flushFrames(80, 8.33);
      expect(top).toBe(3400);
      expect(writes.filter((v) => v === 3400)).toHaveLength(1);
    } finally {
      cleanup();
    }
  });

  it("does not double-apply native non-cancelable wheel events", () => {
    const cleanup = installDiscreteWheelSmoother({ hostOS: "macos" });
    try {
      scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -120, bubbles: true, cancelable: false }));
      expect(rafQueue).toHaveLength(0);
      expect(scroller.scrollTop).toBe(2000);
    } finally {
      cleanup();
    }
  });

  it("disables interception immediately when the Settings toggle is turned off", () => {
    const cleanup = installDiscreteWheelSmoother({ hostOS: "macos" });
    try {
      writeUiValue(DISCRETE_WHEEL_SMOOTH_KEY, false);
      window.__HERMES_MACOS_WHEEL_KIND__ = "discrete";
      window.__HERMES_LAST_DISCRETE_WHEEL_TS__ = nowMs - 1;
      const evt = new WheelEvent("wheel", {
        deltaY: -12,
        deltaMode: 0,
        cancelable: true,
        bubbles: true,
      });
      scroller.dispatchEvent(evt);
      expect(evt.defaultPrevented).toBe(false);
    } finally {
      cleanup();
    }
  });
});
