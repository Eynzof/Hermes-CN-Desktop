// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeUiValue } from "./ui-store";
import {
  DEFAULT_SPRING_OMEGA,
  DISCRETE_WHEEL_SMOOTH_KEY,
  PRECISE_LOCKOUT_MS,
  createDiscreteWheelClassifier,
  installDiscreteWheelSmoother,
  stepCriticallyDampedSpring,
} from "./discrete-wheel-smoother";

describe("createDiscreteWheelClassifier", () => {
  it("classifies discrete mechanical mouse wheel ticks (line mode and integer >=40px)", () => {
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

  it("bypasses trackpad, Magic Mouse, and Mos/LinearMouse 100% and locks out for 400ms", () => {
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

  it("always bypasses zoom/modifier chords and already-prevented wheel events", () => {
    const classifier = createDiscreteWheelClassifier();
    expect(
      classifier.classify({ deltaMode: 0, deltaX: 0, deltaY: -120, ctrlKey: true }, 1000),
    ).toBe("precise");
    expect(
      classifier.classify({ deltaMode: 0, deltaX: 0, deltaY: -120, shiftKey: true }, 1200),
    ).toBe("precise");
    expect(
      classifier.classify({ deltaMode: 0, deltaX: 0, deltaY: -120, defaultPrevented: true }, 1400),
    ).toBe("precise");
  });
});

describe("stepCriticallyDampedSpring", () => {
  it("converges monotonically within ~150-220ms with zero overshoot", () => {
    let pos = 1000;
    const target = 880; // -120px upward tick
    let velocity = 0;
    const dt = 1 / 60;
    let settledFrame = -1;

    for (let frame = 1; frame <= 30; frame += 1) {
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
    // At omega=22, >85% done by ~160ms and fully settled within 30 frames (500ms)
    expect(settledFrame).toBeGreaterThan(0);
    expect(settledFrame).toBeLessThanOrEqual(25);
  });
});

describe("installDiscreteWheelSmoother", () => {
  let scroller: HTMLDivElement;
  let rafQueue: Array<(ts: number) => void>;
  let nowMs: number;
  let nextRafId: number;

  beforeEach(() => {
    writeUiValue(DISCRETE_WHEEL_SMOOTH_KEY, true);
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
    vi.restoreAllMocks();
    writeUiValue(DISCRETE_WHEEL_SMOOTH_KEY, true);
  });

  function flushFrames(count: number, stepMs = 16.67) {
    for (let i = 0; i < count; i += 1) {
      nowMs += stepMs;
      const callbacks = rafQueue.splice(0, rafQueue.length);
      for (const cb of callbacks) cb(nowMs);
    }
  }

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

  it("smoothly interpolates discrete macOS wheel ticks, bypasses trackpad, and stops on pointerdown", () => {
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

      flushFrames(25);
      expect(Math.round(scroller.scrollTop)).toBe(1760);

      // Trackpad small fractional delta is 100% bypassed (not prevented)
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

  it("disables interception immediately when the Settings toggle is turned off", () => {
    const cleanup = installDiscreteWheelSmoother({ hostOS: "macos" });
    try {
      writeUiValue(DISCRETE_WHEEL_SMOOTH_KEY, false);
      const evt = new WheelEvent("wheel", {
        deltaY: -120,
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
