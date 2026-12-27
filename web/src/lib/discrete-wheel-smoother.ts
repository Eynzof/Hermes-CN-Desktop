import { detectHostOS, type HostOS } from "./runtime";
import { readUiValue, subscribeUiKey } from "./ui-store";

export const DISCRETE_WHEEL_SMOOTH_KEY = "hermes.discrete-wheel-smooth";
export const DEFAULT_SPRING_OMEGA = 22;
export const PRECISE_LOCKOUT_MS = 400;

const LINE_DELTA_PX = 20;
const PAGE_DELTA_RATIO = 0.85;
const SETTLE_DISTANCE_PX = 0.35;
const SETTLE_VELOCITY_PX_PER_SEC = 8;
const EXTERNAL_SCROLL_DRIFT_PX = 2;

const INTERRUPT_KEYS = new Set([
  "ArrowUp",
  "ArrowDown",
  "PageUp",
  "PageDown",
  "Home",
  "End",
  " ",
]);

export interface WheelEventSample {
  deltaMode: number;
  deltaX: number;
  deltaY: number;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  defaultPrevented?: boolean;
}

export type WheelDeviceClass = "discrete" | "precise";

export interface SpringStepResult {
  pos: number;
  velocity: number;
  settled: boolean;
}

export interface DiscreteWheelSmootherStats {
  enabled: boolean;
  intercepted: number;
  bypassed: number;
  preciseLocked: number;
}

declare global {
  interface Window {
    __HERMES_WHEEL_SMOOTHER_STATS__?: DiscreteWheelSmootherStats;
  }
}

/**
 * Analytical closed-form step for a critically damped harmonic oscillator
 * (zeta = 1, angular frequency omega rad/s). Unconditionally stable at any
 * frame rate (60/120/240Hz) with mathematically zero overshoot.
 */
export function stepCriticallyDampedSpring(
  pos: number,
  target: number,
  velocity: number,
  dtSeconds: number,
  omega: number = DEFAULT_SPRING_OMEGA,
): SpringStepResult {
  const dt = Math.min(Math.max(dtSeconds, 0), 0.05);
  const displacement = pos - target;
  const exp = Math.exp(-omega * dt);
  const k = velocity + omega * displacement;
  const nextDisplacement = exp * (displacement + k * dt);
  const nextVelocity = exp * (velocity - omega * k * dt);

  if (
    Math.abs(nextDisplacement) < SETTLE_DISTANCE_PX &&
    Math.abs(nextVelocity) < SETTLE_VELOCITY_PX_PER_SEC
  ) {
    return { pos: target, velocity: 0, settled: true };
  }

  return {
    pos: target + nextDisplacement,
    velocity: nextVelocity,
    settled: false,
  };
}

/**
 * Strict macOS wheel classifier separating discrete mechanical mouse wheels
 * from trackpads, Magic Mouse, and third-party smooth-scroll utilities
 * (Mos / LinearMouse). Any horizontal delta, fractional pixel delta, or
 * sub-20px / high-frequency small-delta stream immediately locks the session
 * into precise pass-through for `lockoutMs` (default 400ms) to guarantee zero
 * double-smoothing.
 */
export function createDiscreteWheelClassifier(options: { lockoutMs?: number } = {}) {
  const lockoutMs = options.lockoutMs ?? PRECISE_LOCKOUT_MS;
  let preciseLockUntil = -Infinity;
  let lastTime = -Infinity;

  return {
    classify(
      sample: WheelEventSample,
      now: number,
      activeDiscrete = false,
    ): WheelDeviceClass {
      const dt = now - lastTime;
      lastTime = now;

      if (
        sample.defaultPrevented ||
        sample.ctrlKey ||
        sample.metaKey ||
        sample.altKey ||
        sample.shiftKey ||
        sample.deltaY === 0
      ) {
        return "precise";
      }

      const absY = Math.abs(sample.deltaY);
      const hasPreciseSignal =
        sample.deltaX !== 0 ||
        (sample.deltaMode === 0 && !Number.isInteger(sample.deltaY)) ||
        (sample.deltaMode === 0 && absY < 20) ||
        (sample.deltaMode === 0 && dt >= 0 && dt < 25 && absY < 40);

      if (hasPreciseSignal) {
        preciseLockUntil = Math.max(preciseLockUntil, now + lockoutMs);
        return "precise";
      }

      if (now < preciseLockUntil) {
        // Keep precise lock warm while continuous events keep arriving.
        if (dt >= 0 && dt < 60) {
          preciseLockUntil = Math.max(preciseLockUntil, now + lockoutMs);
        }
        return "precise";
      }

      if (sample.deltaMode === 1 || sample.deltaMode === 2) {
        return "discrete";
      }

      if (
        sample.deltaMode === 0 &&
        sample.deltaX === 0 &&
        Number.isInteger(sample.deltaY) &&
        absY >= 40 &&
        (dt >= 25 || activeDiscrete)
      ) {
        return "discrete";
      }

      // Ambiguous 20..39px pixel event: prefer safe pass-through so we never
      // interfere with trackpad or Mos interpolation streams.
      preciseLockUntil = Math.max(preciseLockUntil, now + lockoutMs);
      return "precise";
    },
    isPreciseLocked(now: number): boolean {
      return now < preciseLockUntil;
    },
    reset(): void {
      preciseLockUntil = -Infinity;
      lastTime = -Infinity;
    },
  };
}

function isScrollableOverflow(value: string): boolean {
  return value === "auto" || value === "scroll" || value === "overlay";
}

function canScrollInDirection(el: HTMLElement, deltaY: number): boolean {
  const maxTop = el.scrollHeight - el.clientHeight;
  if (maxTop <= 1) return false;
  if (deltaY < 0) return el.scrollTop > 0.5;
  return el.scrollTop < maxTop - 0.5;
}

/**
 * Find the nearest vertically scrollable ancestor from `target` that can accept
 * scrolling in `deltaY`'s direction (preserving standard scroll chaining and
 * respecting opted-out regions such as embedded terminals).
 */
export function findScrollableAncestor(
  target: EventTarget | null,
  deltaY: number,
): HTMLElement | null {
  if (typeof window === "undefined" || typeof document === "undefined") return null;
  let current: Element | null =
    target instanceof Element
      ? target
      : target instanceof Node
        ? target.parentElement
        : null;

  while (current && current instanceof HTMLElement) {
    if (
      current.dataset.wheelSmooth === "off" ||
      current.classList.contains("xterm") ||
      current.classList.contains("xterm-viewport")
    ) {
      return null;
    }

    const style = window.getComputedStyle(current);
    if (isScrollableOverflow(style.overflowY) && current.scrollHeight - current.clientHeight > 1) {
      if (canScrollInDirection(current, deltaY)) {
        return current;
      }
      if (style.overscrollBehaviorY === "contain" || style.overscrollBehaviorY === "none") {
        return null;
      }
    }

    if (current === document.body || current === document.documentElement) {
      break;
    }
    current = current.parentElement;
  }

  return null;
}

function wheelDeltaToPixels(event: WheelEvent, container: HTMLElement): number {
  if (event.deltaMode === 1) return event.deltaY * LINE_DELTA_PX;
  if (event.deltaMode === 2) return event.deltaY * container.clientHeight * PAGE_DELTA_RATIO;
  return event.deltaY;
}

interface ActiveSpringState {
  el: HTMLElement;
  pos: number;
  target: number;
  velocity: number;
  lastAppliedTop: number;
  lastFrameTime: number;
  rafId: number;
}

export interface InstallDiscreteWheelSmootherOptions {
  hostOS?: HostOS;
  omega?: number;
  isEnabled?: () => boolean;
  subscribeEnabled?: (listener: () => void) => () => void;
}

export function readDiscreteWheelSmoothEnabled(): boolean {
  return readUiValue<unknown>(DISCRETE_WHEEL_SMOOTH_KEY, true) !== false;
}

/**
 * Mount the macOS discrete-wheel critically damped smoother on `window`.
 * Completely inert (0 listeners attached) on Windows WebView2 / Linux, when
 * `prefers-reduced-motion: reduce` is active, or when turned off in Settings.
 */
export function installDiscreteWheelSmoother(
  options: InstallDiscreteWheelSmootherOptions = {},
): () => void {
  if (typeof window === "undefined") return () => {};
  const hostOS = options.hostOS ?? detectHostOS();
  if (hostOS !== "macos") {
    return () => {};
  }

  const omega = options.omega ?? DEFAULT_SPRING_OMEGA;
  const readEnabled = options.isEnabled ?? readDiscreteWheelSmoothEnabled;
  const subscribeEnabled =
    options.subscribeEnabled ??
    ((listener: () => void) => subscribeUiKey(DISCRETE_WHEEL_SMOOTH_KEY, listener));
  const classifier = createDiscreteWheelClassifier();

  const stats: DiscreteWheelSmootherStats = {
    enabled: false,
    intercepted: 0,
    bypassed: 0,
    preciseLocked: 0,
  };
  window.__HERMES_WHEEL_SMOOTHER_STATS__ = stats;

  let activeSpring: ActiveSpringState | null = null;
  let listenersAttached = false;

  const stopAnimation = () => {
    if (!activeSpring) return;
    if (activeSpring.rafId) {
      window.cancelAnimationFrame(activeSpring.rafId);
    }
    activeSpring = null;
  };

  const stepFrame = (timestamp: number) => {
    const state = activeSpring;
    if (!state) return;
    state.rafId = 0;

    if (!state.el.isConnected) {
      activeSpring = null;
      return;
    }

    // Abort immediately if anything else moved scrollTop (e.g. jumpToLatest,
    // TurnNavigator scroll, or dragging the scrollbar thumb).
    if (Math.abs(state.el.scrollTop - state.lastAppliedTop) > EXTERNAL_SCROLL_DRIFT_PX) {
      activeSpring = null;
      return;
    }

    const maxTop = Math.max(0, state.el.scrollHeight - state.el.clientHeight);
    state.target = Math.max(0, Math.min(maxTop, state.target));

    const dtSeconds = state.lastFrameTime > 0 ? (timestamp - state.lastFrameTime) / 1000 : 1 / 60;
    state.lastFrameTime = timestamp;

    const next = stepCriticallyDampedSpring(
      state.pos,
      state.target,
      state.velocity,
      dtSeconds,
      omega,
    );

    const clampedPos = Math.max(0, Math.min(maxTop, next.pos));
    state.el.scrollTop = clampedPos;
    state.lastAppliedTop = state.el.scrollTop;
    state.pos = clampedPos;
    state.velocity = next.velocity;

    const hitBoundary =
      (clampedPos <= 0 && state.target <= 0) ||
      (clampedPos >= maxTop && state.target >= maxTop);

    if (next.settled || hitBoundary) {
      if (hitBoundary) {
        state.el.scrollTop = clampedPos <= 0 ? 0 : maxTop;
      }
      activeSpring = null;
      return;
    }

    state.rafId = window.requestAnimationFrame(stepFrame);
  };

  const onWheel = (event: WheelEvent) => {
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    const kind = classifier.classify(event, now, activeSpring !== null);
    if (kind !== "discrete") {
      stats.bypassed += 1;
      if (classifier.isPreciseLocked(now)) {
        stats.preciseLocked += 1;
      }
      stopAnimation();
      return;
    }

    const container =
      activeSpring &&
      activeSpring.el.isConnected &&
      event.target instanceof Node &&
      activeSpring.el.contains(event.target) &&
      canScrollInDirection(activeSpring.el, event.deltaY)
        ? activeSpring.el
        : findScrollableAncestor(event.target, event.deltaY);

    if (!container) {
      stopAnimation();
      return;
    }

    const deltaPx = wheelDeltaToPixels(event, container);
    if (!Number.isFinite(deltaPx) || deltaPx === 0) return;

    event.preventDefault();
    stats.intercepted += 1;

    const maxTop = Math.max(0, container.scrollHeight - container.clientHeight);

    if (activeSpring && activeSpring.el === container) {
      // Sync with actual scrollTop in case layout shifted slightly.
      if (Math.abs(container.scrollTop - activeSpring.lastAppliedTop) > EXTERNAL_SCROLL_DRIFT_PX) {
        activeSpring.pos = container.scrollTop;
        activeSpring.target = container.scrollTop;
        activeSpring.velocity = 0;
      }
      const remaining = activeSpring.target - activeSpring.pos;
      // Instant direction reversal: clear opposite residual displacement & velocity.
      if (remaining * deltaPx < 0) {
        activeSpring.target = Math.max(0, Math.min(maxTop, activeSpring.pos + deltaPx));
        activeSpring.velocity = 0;
      } else {
        activeSpring.target = Math.max(0, Math.min(maxTop, activeSpring.target + deltaPx));
      }
      if (!activeSpring.rafId) {
        activeSpring.lastFrameTime = now;
        activeSpring.rafId = window.requestAnimationFrame(stepFrame);
      }
      return;
    }

    stopAnimation();
    const startPos = container.scrollTop;
    const target = Math.max(0, Math.min(maxTop, startPos + deltaPx));
    if (Math.abs(target - startPos) < 0.5) return;

    activeSpring = {
      el: container,
      pos: startPos,
      target,
      velocity: 0,
      lastAppliedTop: startPos,
      lastFrameTime: now,
      rafId: 0,
    };
    activeSpring.rafId = window.requestAnimationFrame(stepFrame);
  };

  const onPointerOrTouchInterrupt = () => {
    stopAnimation();
  };

  const onKeyDownInterrupt = (event: KeyboardEvent) => {
    if (INTERRUPT_KEYS.has(event.key)) {
      stopAnimation();
    }
  };

  const attach = () => {
    if (listenersAttached) return;
    listenersAttached = true;
    stats.enabled = true;
    window.addEventListener("wheel", onWheel, { capture: true, passive: false });
    window.addEventListener("pointerdown", onPointerOrTouchInterrupt, { capture: true, passive: true });
    window.addEventListener("touchstart", onPointerOrTouchInterrupt, { capture: true, passive: true });
    window.addEventListener("keydown", onKeyDownInterrupt, { capture: true, passive: true });
  };

  const detach = () => {
    stopAnimation();
    if (!listenersAttached) return;
    listenersAttached = false;
    stats.enabled = false;
    window.removeEventListener("wheel", onWheel, { capture: true });
    window.removeEventListener("pointerdown", onPointerOrTouchInterrupt, { capture: true });
    window.removeEventListener("touchstart", onPointerOrTouchInterrupt, { capture: true });
    window.removeEventListener("keydown", onKeyDownInterrupt, { capture: true });
  };

  const reducedMotionQuery =
    typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)")
      : null;

  const syncActive = () => {
    const reduced = reducedMotionQuery?.matches ?? false;
    if (!reduced && readEnabled()) {
      attach();
    } else {
      detach();
    }
  };

  syncActive();
  const unsubSetting = subscribeEnabled(syncActive);
  reducedMotionQuery?.addEventListener?.("change", syncActive);

  return () => {
    unsubSetting();
    reducedMotionQuery?.removeEventListener?.("change", syncActive);
    detach();
    classifier.reset();
  };
}
