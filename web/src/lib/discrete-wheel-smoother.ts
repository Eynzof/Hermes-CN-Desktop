import { detectHostOS, type HostOS } from "./runtime";
import { cancelWheelFrame, requestWheelFrame, type WheelMove } from "./scroll-frame";
import { readUiValue, subscribeUiKey } from "./ui-store";

export const DISCRETE_WHEEL_SMOOTH_KEY = "hermes.discrete-wheel-smooth";
export const DEFAULT_SPRING_OMEGA = 17;
export const INITIAL_VELOCITY_RATIO = 0.7;
export const PRECISE_LOCKOUT_MS = 400;
export const NATIVE_DISCRETE_FRESHNESS_MS = 150;
export const DISCRETE_MIN_STEP_PX = 36;
export const DISCRETE_IDENTITY_KNEE_PX = 64;

const LINE_DELTA_PX = 20;
const PAGE_DELTA_RATIO = 0.85;
const SETTLE_DISTANCE_PX = 0.35;
const SETTLE_VELOCITY_PX_PER_SEC = 8;
const EXTERNAL_SCROLL_DRIFT_PX = 2;
const BURST_WINDOW_MS = 160;
const DISARM_IDLE_MS = 1500;
const OPT_OUT_SELECTOR = '.xterm, .xterm-viewport, .cm-editor, [data-wheel-smooth="off"]';
const BURST_MAX_STREAK = 4;
const BURST_STEP_GAIN = 0.11;

const INTERRUPT_KEYS = new Set([
  "ArrowUp",
  "ArrowDown",
  "PageUp",
  "PageDown",
  "Home",
  "End",
  " ",
]);

export type NativeMacosWheelKind = "discrete" | "precise";

export interface NativeWheelSignal {
  kind?: NativeMacosWheelKind;
  lastDiscreteTs?: number;
}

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
  nativeDiscreteHits: number;
  nativePreciseHits: number;
}

declare global {
  interface Window {
    __HERMES_WHEEL_SMOOTHER_STATS__?: DiscreteWheelSmootherStats;
    __HERMES_MACOS_WHEEL_KIND__?: NativeMacosWheelKind;
    __HERMES_LAST_DISCRETE_WHEEL_TS__?: number;
    __HERMES_ON_MACOS_WHEEL_SIGNAL__?: (kind: NativeMacosWheelKind, ts: number) => void;
  }
}

export function readNativeMacosWheelSignal(): NativeWheelSignal {
  if (typeof window === "undefined") return {};
  return {
    kind: window.__HERMES_MACOS_WHEEL_KIND__,
    lastDiscreteTs: window.__HERMES_LAST_DISCRETE_WHEEL_TS__,
  };
}

export function isFreshNativeDiscreteSignal(
  signal: NativeWheelSignal | undefined,
  now: number,
  freshnessMs: number = NATIVE_DISCRETE_FRESHNESS_MS,
): boolean {
  if (signal?.kind !== "discrete") return false;
  const ts = signal.lastDiscreteTs;
  if (typeof ts !== "number" || !Number.isFinite(ts) || ts <= 0) return false;
  const age = now - ts;
  return age >= -5 && age <= freshnessMs;
}

/**
 * Analytical closed-form step for a critically damped harmonic oscillator
 * (zeta = 1, angular frequency omega rad/s). Unconditionally stable at any
 * frame rate (60/120/240Hz) with mathematically zero overshoot whenever the
 * initial velocity stays within `omega * |target - pos|`.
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
 * Normalize macOS discrete mechanical mouse pixel deltas (`deltaMode === 0`).
 *
 * macOS HID acceleration sends tiny first-notch values (`4.000244px`–`32px`) to
 * WKWebView; smoothing 4–12px directly feels sluggish and staccato. Deltas below
 * `DISCRETE_IDENTITY_KNEE_PX` (64px) are lifted onto a strictly monotonic curve
 * starting around ~38px (~1.5 chat lines) with a restrained burst gain for rapid
 * same-direction rolling, joining 1:1 identity seamlessly at 64px so fast HID
 * acceleration, line mode, and page mode are never over-amplified.
 */
export function mapDiscreteWheelDelta(
  rawDeltaPx: number,
  deltaMode: number,
  burstStreak = 0,
): number {
  if (!Number.isFinite(rawDeltaPx) || rawDeltaPx === 0) return 0;
  if (deltaMode !== 0) return rawDeltaPx;

  const abs = Math.abs(rawDeltaPx);
  if (abs >= DISCRETE_IDENTITY_KNEE_PX) return rawDeltaPx;

  const clampedStreak = Math.max(0, Math.min(BURST_MAX_STREAK, Math.floor(burstStreak)));
  const burstGain = 1 + clampedStreak * BURST_STEP_GAIN;
  const lift =
    (DISCRETE_IDENTITY_KNEE_PX - abs) * (DISCRETE_MIN_STEP_PX / DISCRETE_IDENTITY_KNEE_PX);
  return Math.sign(rawDeltaPx) * (abs + lift * burstGain);
}

/**
 * macOS wheel classifier separating discrete mechanical mouse wheels from
 * trackpads, Magic Mouse, and third-party smooth-scroll utilities (Mos /
 * LinearMouse / Mac Mouse Fix).
 *
 * Inside the Tauri macOS desktop shell, the Rust AppKit `NSEvent` local monitor
 * reports ground-truth hardware `hasPreciseScrollingDeltas` state via
 * `nativeSignal`. When fresh native discrete confirmation is present, small or
 * fractional WKWebView deltas (`4.000244px`, `12px`, `16.5px`, `24px`, `32px`)
 * are classified directly as `"discrete"` without being locked out. In pure
 * browser / non-Tauri environments without a native signal, the strict
 * heuristic fallback preserves 100% pass-through for trackpads and Mos.
 */
export function createDiscreteWheelClassifier(
  options: { lockoutMs?: number; nativeFreshnessMs?: number } = {},
) {
  const lockoutMs = options.lockoutMs ?? PRECISE_LOCKOUT_MS;
  const nativeFreshnessMs = options.nativeFreshnessMs ?? NATIVE_DISCRETE_FRESHNESS_MS;
  let preciseLockUntil = -Infinity;
  let lastTime = -Infinity;

  return {
    classify(
      sample: WheelEventSample,
      now: number,
      activeDiscrete = false,
      nativeSignal?: NativeWheelSignal,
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

      if (sample.deltaX !== 0) {
        preciseLockUntil = Math.max(preciseLockUntil, now + lockoutMs);
        return "precise";
      }

      // Ground-truth macOS AppKit hardware classification when available.
      if (nativeSignal?.kind === "precise") {
        preciseLockUntil = Math.max(preciseLockUntil, now + lockoutMs);
        return "precise";
      }

      if (isFreshNativeDiscreteSignal(nativeSignal, now, nativeFreshnessMs)) {
        preciseLockUntil = -Infinity;
        return "discrete";
      }

      // Pure-JS fallback for web browsers or stale/absent native markers.
      const absY = Math.abs(sample.deltaY);
      const hasPreciseSignal =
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
        Number.isInteger(sample.deltaY) &&
        absY >= 40 &&
        (dt >= 25 || activeDiscrete)
      ) {
        return "discrete";
      }

      // Ambiguous 20..39px pixel event without OS confirmation: prefer safe
      // pass-through so browser mode never interferes with trackpad or Mos.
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

/**
 * Find the nearest vertically scrollable ancestor from `target` that can accept
 * scrolling in `deltaY`'s direction (preserving standard scroll chaining,
 * traversing through `SVGElement` icons, and respecting opted-out regions such
 * as embedded terminals).
 */
export function findScrollableAncestor(
  target: EventTarget | null,
  deltaY: number,
): HTMLElement | null {
  const start = wheelTarget(target);
  return start ? findScrollTarget(start, deltaY)?.el ?? null : null;
}

interface ScrollTarget {
  el: HTMLElement;
  style: CSSStyleDeclaration;
}

interface BurstTarget extends ScrollTarget {
  start: Element;
  clientHeight: number;
  scrollHeight: number;
}

function wheelTarget(target: EventTarget | null): Element | null {
  if (typeof window === "undefined" || !(target instanceof Node)) return null;
  const start = target instanceof Element ? target : target.parentElement;
  // Check the entire opt-out chain even on cache hits. A nested scrollable
  // inside CodeMirror or a terminal belongs to that widget.
  return start?.closest(OPT_OUT_SELECTOR) ? null : start;
}

function canScroll(el: HTMLElement, maxTop: number, delta: number) {
  return delta < 0 ? el.scrollTop > 0.5 : el.scrollTop < maxTop - 0.5;
}

function findScrollTarget(start: Element, deltaY: number, cached?: BurstTarget): BurstTarget | null {
  if (
    cached &&
    cached.start === start &&
    cached.el.isConnected &&
    cached.el.contains(start) &&
    cached.clientHeight === cached.el.clientHeight &&
    cached.scrollHeight === cached.el.scrollHeight &&
    isScrollableOverflow(cached.style.overflowY) &&
    canScroll(cached.el, cached.scrollHeight - cached.clientHeight, deltaY)
  ) {
    return cached;
  }

  let current: Element | null = start;
  while (current) {
    if (current instanceof HTMLElement) {
      const { scrollHeight, clientHeight } = current;
      const maxTop = scrollHeight - clientHeight;
      if (maxTop > 1) {
        const style = window.getComputedStyle(current);
        if (isScrollableOverflow(style.overflowY)) {
          if (canScroll(current, maxTop, deltaY)) {
            return { start, el: current, style, scrollHeight, clientHeight };
          }
          if (style.overscrollBehaviorY === "contain" || style.overscrollBehaviorY === "none") {
            return null;
          }
        }
      }

      if (current === document.body || current === document.documentElement) {
        break;
      }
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

function applyScrollTop(el: HTMLElement, top: number, hasSmoothScrollCss: boolean): void {
  if (hasSmoothScrollCss && typeof el.scrollTo === "function") {
    el.scrollTo({ top, behavior: "instant" });
    return;
  }
  el.scrollTop = top;
}

interface ActiveSpringState {
  el: HTMLElement;
  pos: number;
  target: number;
  velocity: number;
  lastAppliedTop: number;
  lastFrameTime: number;
  hasSmoothScrollCss: boolean;
}

export interface InstallDiscreteWheelSmootherOptions {
  hostOS?: HostOS;
  omega?: number;
  isEnabled?: () => boolean;
  subscribeEnabled?: (listener: () => void) => () => void;
  readNativeSignal?: () => NativeWheelSignal;
  /** Defaults to the AppKit signal bridge on macOS Tauri only. */
  signalBridge?: boolean;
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
  const bridged = options.signalBridge ?? (typeof window.__TAURI_INTERNALS__ !== "undefined");
  const readNativeSignal = options.readNativeSignal ?? readNativeMacosWheelSignal;
  const classifier = createDiscreteWheelClassifier();

  const stats: DiscreteWheelSmootherStats = {
    enabled: false,
    intercepted: 0,
    bypassed: 0,
    preciseLocked: 0,
    nativeDiscreteHits: 0,
    nativePreciseHits: 0,
  };
  window.__HERMES_WHEEL_SMOOTHER_STATS__ = stats;

  let activeSpring: ActiveSpringState | null = null;
  let listenersAttached = false;
  let enabled = false;
  let idleTimer: number | undefined;
  let latestSignalTs = -Infinity;
  let burstTarget: BurstTarget | undefined;
  let lastDiscreteTickTime = -Infinity;
  let lastDiscreteDirection = 0;
  let burstStreak = 0;

  const resetBurst = () => {
    burstTarget = undefined;
    lastDiscreteTickTime = -Infinity;
    lastDiscreteDirection = 0;
    burstStreak = 0;
  };

  const stopAnimation = () => {
    if (!activeSpring) return;
    cancelWheelFrame(stepFrame);
    activeSpring = null;
  };

  const stepFrame = (timestamp: number): WheelMove | undefined => {
    const state = activeSpring;
    if (!state) return;

    if (!state.el.isConnected) {
      resetBurst();
      activeSpring = null;
      return;
    }

    // Abort immediately if anything else moved scrollTop (e.g. jumpToLatest,
    // TurnNavigator scroll, or dragging the scrollbar thumb).
    if (Math.abs(state.el.scrollTop - state.lastAppliedTop) > EXTERNAL_SCROLL_DRIFT_PX) {
      resetBurst();
      activeSpring = null;
      return;
    }

    const maxTop = Math.max(0, state.el.scrollHeight - state.el.clientHeight);
    state.target = Math.max(0, Math.min(maxTop, state.target));

    // A wheel event can be delivered after the compositor timestamp of
    // the very first rAF. Never move the spring's clock backwards.
    const dtSeconds = (timestamp - state.lastFrameTime) / 1000;
    if (dtSeconds <= 0) {
      requestWheelFrame(stepFrame);
      return;
    }
    state.lastFrameTime = timestamp;

    const next = stepCriticallyDampedSpring(
      state.pos,
      state.target,
      state.velocity,
      dtSeconds,
      omega,
    );

    const clampedPos = Math.max(0, Math.min(maxTop, next.pos));
    // Keep the integrator continuous. Only quantize the value sent to the
    // WebView, so slow tails and small ticks still accumulate displacement.
    state.pos = clampedPos;
    state.velocity = next.velocity;

    const hitBoundary =
      (clampedPos <= 0 && state.target <= 0) ||
      (clampedPos >= maxTop && state.target >= maxTop);

    if (next.settled || hitBoundary) {
      burstTarget = undefined;
      activeSpring = null;
    } else {
      requestWheelFrame(stepFrame);
    }

    const dpr = window.devicePixelRatio || 1;
    const top = clampedPos === maxTop ? maxTop : Math.min(maxTop, Math.round(clampedPos * dpr) / dpr);
    if (top === state.lastAppliedTop) return;
    state.lastAppliedTop = top;
    return { el: state.el, top, apply: () => applyScrollTop(state.el, top, state.hasSmoothScrollCss) };
  };

  const onWheel = (event: WheelEvent) => {
    if (!event.cancelable || event.defaultPrevented) {
      stats.bypassed += 1;
      return;
    }
    const now = performance.now();
    const nativeSignal: NativeWheelSignal = bridged
      ? { kind: "discrete", lastDiscreteTs: latestSignalTs }
      : readNativeSignal();
    const fresh = isFreshNativeDiscreteSignal(nativeSignal, now);
    const kind = classifier.classify(event, now, activeSpring !== null, nativeSignal);
    if (kind !== "discrete" || (bridged && !fresh)) {
      stats.bypassed += 1;
      if (nativeSignal.kind === "precise") {
        stats.nativePreciseHits += 1;
      }
      if (classifier.isPreciseLocked(now)) {
        stats.preciseLocked += 1;
      }
      resetBurst();
      stopAnimation();
      return;
    }

    const start = wheelTarget(event.target);
    const direction = Math.sign(event.deltaY);
    const continuing = direction === lastDiscreteDirection &&
      now - lastDiscreteTickTime <= BURST_WINDOW_MS;
    const scrollTarget = start?.isConnected
      ? findScrollTarget(start, event.deltaY, continuing ? burstTarget : undefined)
      : null;
    if (!scrollTarget) {
      resetBurst();
      stopAnimation();
      return;
    }

    const container = scrollTarget.el;
    const rawDeltaPx = wheelDeltaToPixels(event, container);
    if (!Number.isFinite(rawDeltaPx) || rawDeltaPx === 0) return;

    // Some WebKit wheel events escape to the compositor despite a listener.
    // Do not advance the burst or touch the spring until cancellation stuck.
    event.preventDefault();
    if (!event.defaultPrevented) {
      stats.bypassed += 1;
      return;
    }
    stats.intercepted += 1;
    if (fresh) stats.nativeDiscreteHits += 1;
    if (bridged) renewIdleTimer();

    burstStreak = continuing && burstTarget?.el === container && now > lastDiscreteTickTime
      ? Math.min(BURST_MAX_STREAK, burstStreak + 1)
      : 0;
    burstTarget = scrollTarget;
    lastDiscreteTickTime = now;
    lastDiscreteDirection = direction;
    const deltaPx = mapDiscreteWheelDelta(rawDeltaPx, event.deltaMode, burstStreak);
    const maxTop = scrollTarget.scrollHeight - scrollTarget.clientHeight;

    if (activeSpring && activeSpring.el === container) {
      // Sync with actual scrollTop in case layout shifted slightly.
      const actual = container.scrollTop;
      if (Math.abs(actual - activeSpring.lastAppliedTop) > EXTERNAL_SCROLL_DRIFT_PX) {
        activeSpring.lastAppliedTop = actual;
        activeSpring.pos = actual;
        activeSpring.target = actual;
        activeSpring.velocity = 0;
      }
      const remaining = activeSpring.target - activeSpring.pos;
      // Instant direction reversal: drop residual displacement and reverse immediately.
      if (remaining * deltaPx < 0) {
        burstStreak = 0;
        const reversalDeltaPx = mapDiscreteWheelDelta(rawDeltaPx, event.deltaMode, 0);
        activeSpring.target = Math.max(0, Math.min(maxTop, activeSpring.pos + reversalDeltaPx));
        activeSpring.velocity =
          INITIAL_VELOCITY_RATIO * omega * (activeSpring.target - activeSpring.pos);
      } else {
        activeSpring.target = Math.max(0, Math.min(maxTop, activeSpring.target + deltaPx));
        const nextRemaining = activeSpring.target - activeSpring.pos;
        const maxSafeSpeed = omega * Math.abs(nextRemaining);
        const minCrispSpeed =
          INITIAL_VELOCITY_RATIO * omega * Math.min(Math.abs(deltaPx), Math.abs(nextRemaining));
        const nextSpeed = Math.min(
          maxSafeSpeed,
          Math.max(Math.abs(activeSpring.velocity), minCrispSpeed),
        );
        activeSpring.velocity = Math.sign(nextRemaining) * nextSpeed;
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
      velocity: INITIAL_VELOCITY_RATIO * omega * (target - startPos),
      lastAppliedTop: startPos,
      lastFrameTime: now,
      hasSmoothScrollCss: scrollTarget.style.scrollBehavior === "smooth",
    };
    requestWheelFrame(stepFrame);
  };

  const onPointerOrTouchInterrupt = () => {
    resetBurst();
    stopAnimation();
  };

  const onKeyDownInterrupt = (event: KeyboardEvent) => {
    if (INTERRUPT_KEYS.has(event.key)) {
      resetBurst();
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
    window.clearTimeout(idleTimer);
    classifier.reset();
    resetBurst();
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

  const disarm = () => {
    // Reject an older delivery even if it is still within the freshness window.
    latestSignalTs = Math.max(latestSignalTs, performance.now());
    detach();
  };

  function renewIdleTimer() {
    window.clearTimeout(idleTimer);
    idleTimer = window.setTimeout(disarm, DISARM_IDLE_MS);
  }

  const onSignal = (kind: NativeMacosWheelKind, ts: number) => {
    if (kind === "precise") {
      disarm();
      return;
    }
    if (ts <= latestSignalTs ||
        !isFreshNativeDiscreteSignal({ kind, lastDiscreteTs: ts }, performance.now())) return;
    latestSignalTs = ts;
    if (!enabled) return;
    // Never synthesize a delta for a first tick delivered ahead of this IPC.
    attach();
    renewIdleTimer();
  };

  const syncActive = () => {
    enabled = !reducedMotionQuery?.matches && readEnabled();
    if (!enabled) disarm();
    else if (!bridged) attach();
  };

  const onBlur = bridged ? disarm : onPointerOrTouchInterrupt;
  if (bridged) window.__HERMES_ON_MACOS_WHEEL_SIGNAL__ = onSignal;
  window.addEventListener("blur", onBlur);
  syncActive();
  const unsubSetting = subscribeEnabled(syncActive);
  reducedMotionQuery?.addEventListener?.("change", syncActive);

  return () => {
    enabled = false;
    if (window.__HERMES_ON_MACOS_WHEEL_SIGNAL__ === onSignal) {
      delete window.__HERMES_ON_MACOS_WHEEL_SIGNAL__;
    }
    window.removeEventListener("blur", onBlur);
    unsubSetting();
    reducedMotionQuery?.removeEventListener?.("change", syncActive);
    detach();
  };
}
