import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { CtrlChevronRightIcon } from "@hermes/icons";
import {
  CUT_SOFT_MOST_PX,
  FOLD_FAR_PX,
  createComeWayPlan,
  cutSoftPx,
  evaluateComeWay,
  foldLookValues,
  moveMs,
  prefersReducedMotion,
  quantizeHeightPx,
  type ComeWayPlan,
} from "@/lib/monoid-move-motion";
import s from "./collapsible.module.css";

const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

export { prefersReducedMotion };

export type CollapsibleSpeed = "normal" | "fast";
export type CollapsibleMode = "reveal" | "fold";
export type CollapsibleState = "closed" | "opening" | "open" | "closing";

const timelineAnimatingCounts = new WeakMap<HTMLElement, number>();
const activeAnchorByScroll = new WeakMap<HTMLElement, EngineState>();
const REDUCED_MOTION_TIMELINE_RELEASE_MS = 50;
const SCROLL_YIELD_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);

function isEditableOrButtonTarget(target: EventTarget | null): boolean {
  if (!target || typeof (target as HTMLElement).tagName !== "string") return false;
  const el = target as HTMLElement;
  const tag = el.tagName;
  return tag === "BUTTON" || tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
}

interface EngineState {
  initialized: boolean;
  initialProgressWritten: boolean;
  phase: CollapsibleState;
  heightPx: number;
  velocityPxMs: number;
  fullHeightPx: number;
  startTs: number;
  plan: ComeWayPlan | null;
  rafId: number;
  releaseRafId: number;
  releaseTimerId: number;
  lastFadeCss: string;
  lockedTimelineEl: HTMLElement | null;
  anchorScrollEl: HTMLElement | null;
  anchorTop: number | null;
  userScrolled: boolean;
  detachScrollListeners: (() => void) | null;
  observer: ResizeObserver | null;
  reducedMotionMq: MediaQueryList | null;
  onReducedMotionChange: (() => void) | null;
}

function createEngineState(initialOpen: boolean): EngineState {
  return {
    initialized: false,
    initialProgressWritten: false,
    phase: initialOpen ? "open" : "closed",
    heightPx: 0,
    velocityPxMs: 0,
    fullHeightPx: 0,
    startTs: 0,
    plan: null,
    rafId: 0,
    releaseRafId: 0,
    releaseTimerId: 0,
    lastFadeCss: "",
    lockedTimelineEl: null,
    anchorScrollEl: null,
    anchorTop: null,
    userScrolled: false,
    detachScrollListeners: null,
    observer: null,
    reducedMotionMq: null,
    onReducedMotionChange: null,
  };
}

function adjustTimelineDisclosureCount(el: HTMLElement, delta: 1 | -1): void {
  const next = Math.max(0, (timelineAnimatingCounts.get(el) ?? 0) + delta);
  if (next === 0) {
    timelineAnimatingCounts.delete(el);
    delete el.dataset.disclosureAnimating;
  } else {
    timelineAnimatingCounts.set(el, next);
    el.dataset.disclosureAnimating = String(next);
  }
}

function findTimelineScroll(node: HTMLElement | null): HTMLElement | null {
  return node && typeof node.closest === "function"
    ? node.closest<HTMLElement>('[data-part="timeline-scroll"]')
    : null;
}

function findScrollContainer(node: HTMLElement | null): HTMLElement | null {
  const timeline = findTimelineScroll(node);
  if (timeline) return timeline;
  if (!node || typeof window === "undefined" || typeof window.getComputedStyle !== "function") {
    return null;
  }
  for (let cur = node.parentElement; cur; cur = cur.parentElement) {
    const oy = window.getComputedStyle(cur).overflowY;
    if (oy === "auto" || oy === "scroll" || oy === "overlay") return cur;
  }
  return null;
}

function measureNaturalHeight(el: HTMLElement | null, mode: CollapsibleMode): number {
  if (!el) return 0;
  if (mode === "fold") {
    if (Number.isFinite(el.offsetHeight) && el.offsetHeight > 0) return el.offsetHeight;
    if (Number.isFinite(el.scrollHeight) && el.scrollHeight > 0) return el.scrollHeight;
  }
  const rectH = el.getBoundingClientRect().height;
  if (Number.isFinite(rectH) && rectH > 0) return rectH;
  const scrollH = el.scrollHeight;
  return Number.isFinite(scrollH) && scrollH > 0 ? scrollH : 0;
}

function clamp01(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
}

function computeProgress(rawH: number, fullH: number, baseH: number, opening: boolean): number {
  const span = fullH - baseH;
  return span <= 0.5 ? (opening ? 1 : 0) : clamp01((rawH - baseH) / span);
}

function writeProgress(target: HTMLElement | null, progress: number): void {
  if (!target) return;
  const clamped = clamp01(progress);
  target.style.setProperty(
    "--disclosure-progress",
    clamped === 0 ? "0" : clamped === 1 ? "1" : clamped.toFixed(4),
  );
}

function applyFoldVars(el: HTMLElement, mode: CollapsibleMode, progress: number): void {
  if (mode !== "fold") return;
  const { opacity, scale, translateY } = foldLookValues(progress);
  el.style.setProperty("--fold-opacity", opacity.toFixed(4));
  el.style.setProperty("--fold-scale", scale.toFixed(4));
  el.style.setProperty("--fold-ty", `${translateY.toFixed(2)}px`);
}

function clearFoldVars(el: HTMLElement): void {
  el.style.removeProperty("--fold-opacity");
  el.style.removeProperty("--fold-scale");
  el.style.removeProperty("--fold-ty");
}

function readNow(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

function cancelPendingRelease(engine: EngineState): void {
  if (engine.releaseRafId) {
    window.cancelAnimationFrame(engine.releaseRafId);
    engine.releaseRafId = 0;
  }
  if (engine.releaseTimerId) {
    window.clearTimeout(engine.releaseTimerId);
    engine.releaseTimerId = 0;
  }
}

function releaseTimelineNow(engine: EngineState): void {
  cancelPendingRelease(engine);
  if (engine.lockedTimelineEl) {
    adjustTimelineDisclosureCount(engine.lockedTimelineEl, -1);
    engine.lockedTimelineEl = null;
  }
}

function acquireTimelineLock(engine: EngineState, node: HTMLElement | null): void {
  cancelPendingRelease(engine);
  const target = findTimelineScroll(node);
  if (!target) {
    releaseTimelineNow(engine);
    return;
  }
  if (engine.lockedTimelineEl === target) return;
  if (engine.lockedTimelineEl) adjustTimelineDisclosureCount(engine.lockedTimelineEl, -1);
  adjustTimelineDisclosureCount(target, 1);
  engine.lockedTimelineEl = target;
}

function scheduleTimelineRelease(engine: EngineState, useRaf: boolean): void {
  if (!engine.lockedTimelineEl) return;
  cancelPendingRelease(engine);
  if (useRaf && typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
    // Defer 1 frame so the settled frame's ResizeObserver still sees data-disclosure-animating.
    engine.releaseRafId = window.requestAnimationFrame(() => {
      engine.releaseRafId = 0;
      releaseTimelineNow(engine);
    });
  } else if (typeof window !== "undefined") {
    engine.releaseTimerId = window.setTimeout(() => {
      engine.releaseTimerId = 0;
      releaseTimelineNow(engine);
    }, REDUCED_MOTION_TIMELINE_RELEASE_MS);
  } else {
    releaseTimelineNow(engine);
  }
}

function detachAnchor(engine: EngineState): void {
  engine.detachScrollListeners?.();
  engine.detachScrollListeners = null;
  if (engine.anchorScrollEl && activeAnchorByScroll.get(engine.anchorScrollEl) === engine) {
    activeAnchorByScroll.delete(engine.anchorScrollEl);
  }
  engine.anchorScrollEl = null;
  engine.anchorTop = null;
  engine.userScrolled = false;
}

function captureAnchor(engine: EngineState, anchorEl: HTMLElement | null, el: HTMLElement): void {
  detachAnchor(engine);
  if (!anchorEl) return;
  const scrollEl = findScrollContainer(anchorEl) ?? findScrollContainer(el);
  if (!scrollEl || scrollEl.dataset.timelineStreaming === "true") return;

  // Single-owner handoff (mirrors Invar press_stays.pion) so concurrent disclosures never fight scrollTop.
  const prevOwner = activeAnchorByScroll.get(scrollEl);
  if (prevOwner && prevOwner !== engine) detachAnchor(prevOwner);
  activeAnchorByScroll.set(scrollEl, engine);

  engine.anchorScrollEl = scrollEl;
  engine.anchorTop = anchorEl.getBoundingClientRect().top;
  engine.userScrolled = false;

  const markUserScrolled = () => { engine.userScrolled = true; };
  const onPointerDown = (event: PointerEvent) => {
    if (event.pointerType === "touch") {
      engine.userScrolled = true;
      return;
    }
    if (event.target === scrollEl) {
      const rect = scrollEl.getBoundingClientRect();
      if (event.clientX >= rect.left + scrollEl.clientWidth) engine.userScrolled = true;
    }
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (!SCROLL_YIELD_KEYS.has(event.key)) return;
    if (event.key === " " && isEditableOrButtonTarget(event.target)) return;
    engine.userScrolled = true;
  };
  scrollEl.addEventListener("wheel", markUserScrolled, { passive: true });
  scrollEl.addEventListener("touchstart", markUserScrolled, { passive: true });
  scrollEl.addEventListener("pointerdown", onPointerDown, { passive: true });
  window.addEventListener("keydown", onKeyDown, { passive: true });
  engine.detachScrollListeners = () => {
    scrollEl.removeEventListener("wheel", markUserScrolled);
    scrollEl.removeEventListener("touchstart", markUserScrolled);
    scrollEl.removeEventListener("pointerdown", onPointerDown);
    window.removeEventListener("keydown", onKeyDown);
  };
}

function compensateAnchor(engine: EngineState, anchorEl: HTMLElement | null): void {
  if (engine.userScrolled || engine.anchorTop === null || !engine.anchorScrollEl || !anchorEl) return;
  if (engine.anchorScrollEl.dataset.timelineStreaming === "true") {
    detachAnchor(engine);
    return;
  }
  if (activeAnchorByScroll.get(engine.anchorScrollEl) !== engine) return;
  const drift = anchorEl.getBoundingClientRect().top - engine.anchorTop;
  if (Math.abs(drift) > 0.5) engine.anchorScrollEl.scrollTop += drift;
}

function stopActiveMotion(engine: EngineState): void {
  if (engine.rafId) {
    window.cancelAnimationFrame(engine.rafId);
    engine.rafId = 0;
  }
  if (engine.observer) {
    engine.observer.disconnect();
    engine.observer = null;
  }
  if (engine.reducedMotionMq && engine.onReducedMotionChange) {
    engine.reducedMotionMq.removeEventListener?.("change", engine.onReducedMotionChange);
    engine.reducedMotionMq = null;
    engine.onReducedMotionChange = null;
  }
}

function clearSoftCut(el: HTMLElement, engine: EngineState): void {
  if (el.dataset.clipping) delete el.dataset.clipping;
  if (engine.lastFadeCss !== "") {
    engine.lastFadeCss = "";
    el.style.removeProperty("--disclosure-fade");
  }
}

function applySoftCut(
  el: HTMLElement,
  engine: EngineState,
  mode: CollapsibleMode,
  visibleHeight: number,
  fullHeight: number,
  forceInitialMask = false,
): void {
  if (mode !== "reveal") {
    clearSoftCut(el, engine);
    return;
  }
  const quantized = Math.round(cutSoftPx(visibleHeight, fullHeight) * 2) / 2;
  if (quantized > 0.25) {
    const css = `${quantized}px`;
    if (el.dataset.clipping !== "true") el.dataset.clipping = "true";
    if (engine.lastFadeCss !== css) {
      engine.lastFadeCss = css;
      el.style.setProperty("--disclosure-fade", css);
    }
    return;
  }
  if (forceInitialMask) {
    if (el.dataset.clipping !== "true") el.dataset.clipping = "true";
    if (engine.lastFadeCss !== "0px") {
      engine.lastFadeCss = "0px";
      el.style.setProperty("--disclosure-fade", "0px");
    }
    return;
  }
  clearSoftCut(el, engine);
}

function applyPartialClosedDom(
  el: HTMLElement,
  engine: EngineState,
  mode: CollapsibleMode,
  collapsedHeightPx: number,
): void {
  const fullH = engine.fullHeightPx;
  const clampedH = fullH > 0 ? Math.min(collapsedHeightPx, fullH) : collapsedHeightPx;
  engine.heightPx = clampedH;
  el.dataset.state = "closed";
  el.dataset.open = "false";
  el.removeAttribute("inert");
  el.removeAttribute("aria-hidden");
  if (fullH === 0 || fullH > collapsedHeightPx + 0.5) {
    el.style.height = `${clampedH}px`;
    if (fullH === 0) {
      el.dataset.clipping = "true";
      engine.lastFadeCss = `${CUT_SOFT_MOST_PX}px`;
      el.style.setProperty("--disclosure-fade", engine.lastFadeCss);
    } else {
      applySoftCut(el, engine, mode, clampedH, fullH);
    }
  } else {
    el.style.height = "auto";
    clearSoftCut(el, engine);
  }
}

export interface CollapsibleProps {
  id?: string;
  open: boolean;
  /** @deprecated Duration is now distance-scaled via Monoid `moveMs(H)`. Kept for caller compatibility. */
  speed?: CollapsibleSpeed;
  /** "reveal" (default, Monoid steps_reveal_node) or "fold" (Monoid sf::fold_part_node). */
  mode?: CollapsibleMode;
  /** Optional non-zero collapsed height (px) for partial-fold containers like long tool outputs. */
  collapsedHeightPx?: number;
  /** Ancestor element receiving per-frame `--disclosure-progress` (0..1) for lockstep chevron rotation. */
  progressTargetRef?: RefObject<HTMLElement | null>;
  /** Trigger element kept visually pinned in its scroll viewport during open/close (`press_stays`). */
  anchorRef?: RefObject<HTMLElement | null>;
  className?: string;
  innerClassName?: string;
  children: ReactNode;
}

/**
 * Direct-DOM rAF analytical Monoid Move(k=7.4) spring disclosure with 0-frame launch,
 * C² velocity-preserving mid-flight reversal, dynamic 24px soft bottom cut,
 * lockstep `--disclosure-progress`, deferred unmount, and `press_stays` scroll anchoring.
 */
export function Collapsible({
  id,
  open,
  speed = "normal",
  mode = "reveal",
  collapsedHeightPx = 0,
  progressTargetRef,
  anchorRef,
  className,
  innerClassName,
  children,
}: CollapsibleProps) {
  const isPartial = collapsedHeightPx > 0;
  const [mounted, setMounted] = useState<boolean>(isPartial || open);
  if ((open || isPartial) && !mounted) setMounted(true);

  const containerRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const progressRefLatest = useRef(progressTargetRef);
  progressRefLatest.current = progressTargetRef;
  const anchorRefLatest = useRef(anchorRef);
  anchorRefLatest.current = anchorRef;

  const engineRef = useRef<EngineState | null>(null);
  if (engineRef.current === null) engineRef.current = createEngineState(open);

  useIsomorphicLayoutEffect(() => {
    const engine = engineRef.current!;
    const el = containerRef.current;
    const innerEl = innerRef.current;
    const progressTarget = progressRefLatest.current?.current ?? null;

    if (!engine.initialized) {
      engine.initialized = true;
      if (progressTarget) {
        writeProgress(progressTarget, open ? 1 : 0);
        engine.initialProgressWritten = true;
      }
      if (!el || !innerEl) {
        engine.phase = "closed";
        return;
      }
      if (open) {
        el.style.height = "auto";
        el.dataset.state = "open";
        el.dataset.open = "true";
        el.dataset.durationMs = "0";
        el.removeAttribute("inert");
        el.removeAttribute("aria-hidden");
        clearSoftCut(el, engine);
        applyFoldVars(el, mode, 1);
        const measured = measureNaturalHeight(innerEl, mode);
        engine.fullHeightPx = measured;
        engine.heightPx = measured;
        engine.velocityPxMs = 0;
        engine.phase = "open";
        return;
      }
      engine.fullHeightPx = measureNaturalHeight(innerEl, mode);
      engine.velocityPxMs = 0;
      engine.phase = "closed";
      el.dataset.durationMs = "0";
      applyPartialClosedDom(el, engine, mode, collapsedHeightPx);
      return;
    }

    if (!el || !innerEl) {
      if (!open) {
        engine.phase = "closed";
        writeProgress(progressTarget, 0);
      }
      return;
    }
    if (open && (engine.phase === "open" || engine.phase === "opening")) return;
    if (!open && (engine.phase === "closed" || engine.phase === "closing")) return;

    const now = readNow();
    let from = engine.heightPx;
    let velocity = 0;
    let fullH = measureNaturalHeight(innerEl, mode);
    if (fullH <= 0.5 && engine.fullHeightPx > 0.5) fullH = engine.fullHeightPx;

    if ((engine.phase === "opening" || engine.phase === "closing") && engine.plan) {
      const prevGoal =
        engine.phase === "opening"
          ? engine.fullHeightPx
          : isPartial
            ? Math.min(collapsedHeightPx, engine.fullHeightPx)
            : 0;
      const [curH, curV] = evaluateComeWay(engine.plan, prevGoal, Math.max(0, now - engine.startTs));
      from = curH;
      velocity = curV;
      if (fullH < curH) fullH = Math.max(engine.fullHeightPx, curH);
    } else if (engine.phase === "open") {
      const renderedH = measureNaturalHeight(el, mode);
      from = renderedH > 0.5 ? renderedH : fullH;
      if (fullH < from) fullH = from;
    } else if (isPartial) {
      const renderedH = el.style.height === "auto" ? measureNaturalHeight(el, mode) : 0;
      from = renderedH > 0.5 ? renderedH : fullH > 0 ? Math.min(collapsedHeightPx, fullH) : collapsedHeightPx;
    } else {
      from = 0;
    }

    stopActiveMotion(engine);
    engine.fullHeightPx = fullH;

    const baseH = isPartial ? (fullH > 0 ? Math.min(collapsedHeightPx, fullH) : collapsedHeightPx) : 0;
    const goal = open ? fullH : baseH;
    const canAnimate =
      !prefersReducedMotion() &&
      typeof window !== "undefined" &&
      typeof window.requestAnimationFrame === "function" &&
      (Math.abs(goal - from) >= 0.5 || Math.abs(velocity) >= 1e-4) &&
      fullH >= 0.5;

    const settle = (useRafRelease: boolean) => {
      stopActiveMotion(engine);
      engine.plan = null;
      engine.velocityPxMs = 0;
      const currentAnchor = anchorRefLatest.current?.current ?? null;
      if (open) {
        engine.phase = "open";
        engine.heightPx = engine.fullHeightPx;
        el.style.height = "auto";
        el.dataset.state = "open";
        el.dataset.open = "true";
        el.removeAttribute("inert");
        el.removeAttribute("aria-hidden");
        clearSoftCut(el, engine);
        applyFoldVars(el, mode, 1);
        writeProgress(progressRefLatest.current?.current ?? null, 1);
      } else {
        engine.phase = "closed";
        writeProgress(progressRefLatest.current?.current ?? null, 0);
        if (isPartial) {
          applyPartialClosedDom(el, engine, mode, collapsedHeightPx);
        } else {
          engine.heightPx = 0;
          el.style.height = "0px";
          el.dataset.state = "closed";
          el.dataset.open = "false";
          clearSoftCut(el, engine);
          clearFoldVars(el);
          setMounted(false);
        }
      }
      compensateAnchor(engine, currentAnchor);
      detachAnchor(engine);
      scheduleTimelineRelease(engine, useRafRelease);
    };

    const fixedDur = mode === "fold" && Math.abs(velocity) < 1e-6 ? moveMs(FOLD_FAR_PX) : undefined;
    const plan = canAnimate ? createComeWayPlan(from, velocity, goal, fixedDur) : null;
    if (!plan || plan.durMs <= 0) {
      el.dataset.durationMs = "0";
      acquireTimelineLock(engine, anchorRefLatest.current?.current ?? el);
      settle(false);
      return;
    }

    const anchorEl = anchorRefLatest.current?.current ?? null;
    acquireTimelineLock(engine, anchorEl ?? el);
    captureAnchor(engine, anchorEl, el);

    const dpr = window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
    const startShown = quantizeHeightPx(from, from, goal, dpr);
    const startProgress = computeProgress(from, fullH, baseH, open);

    if (open || isPartial) {
      el.removeAttribute("inert");
      el.removeAttribute("aria-hidden");
    } else {
      el.setAttribute("inert", "");
      el.setAttribute("aria-hidden", "true");
    }

    el.style.height = `${startShown}px`;
    el.dataset.state = open ? "opening" : "closing";
    el.dataset.open = open ? "true" : "false";
    el.dataset.durationMs = String(Math.round(plan.durMs));
    applySoftCut(el, engine, mode, startShown, fullH, mode === "reveal");
    applyFoldVars(el, mode, startProgress);
    writeProgress(progressTarget, startProgress);

    engine.phase = open ? "opening" : "closing";
    engine.heightPx = from;
    engine.velocityPxMs = velocity;
    engine.plan = plan;
    engine.startTs = now;

    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(() => {
        const nextH = measureNaturalHeight(innerEl, mode);
        if (nextH > 0.5) engine.fullHeightPx = nextH;
      });
      try { ro.observe(innerEl, { box: "border-box" }); } catch { ro.observe(innerEl); }
      engine.observer = ro;
    }

    if (typeof window.matchMedia === "function") {
      try {
        const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
        const onMqChange = () => { if (prefersReducedMotion()) settle(false); };
        mq.addEventListener?.("change", onMqChange);
        engine.reducedMotionMq = mq;
        engine.onReducedMotionChange = onMqChange;
      } catch {
        // Ignore partial test mocks.
      }
    }

    const tick = (frameTs: number) => {
      engine.rafId = 0;
      if (!engine.plan) return;
      if (prefersReducedMotion()) {
        settle(false);
        return;
      }
      const elapsed = Math.max(0, Math.max(frameTs, readNow()) - engine.startTs);
      const currentFullH = engine.fullHeightPx;
      const currentBaseH = isPartial ? Math.min(collapsedHeightPx, currentFullH) : 0;
      const liveGoal = open ? currentFullH : currentBaseH;
      if (elapsed >= engine.plan.durMs) {
        settle(true);
        return;
      }
      const [rawH, nextV] = evaluateComeWay(engine.plan, liveGoal, elapsed);
      const clampedRaw = open && !engine.plan.turn ? Math.min(rawH, liveGoal) : rawH;
      const frameDpr = window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
      const shownH = quantizeHeightPx(clampedRaw, engine.plan.from, liveGoal, frameDpr);
      const progress = computeProgress(clampedRaw, currentFullH, currentBaseH, open);

      engine.heightPx = clampedRaw;
      engine.velocityPxMs = nextV;
      el.style.height = `${shownH}px`;
      applySoftCut(el, engine, mode, shownH, currentFullH);
      applyFoldVars(el, mode, progress);
      writeProgress(progressRefLatest.current?.current ?? null, progress);
      compensateAnchor(engine, anchorRefLatest.current?.current ?? null);
      engine.rafId = window.requestAnimationFrame(tick);
    };

    engine.rafId = window.requestAnimationFrame(tick);
  }, [open, mode, collapsedHeightPx, isPartial]);

  // Keep resting closed partial-fold height and soft-cut synced when container width changes
  // (e.g., toggling PreviewRail or resizing the window).
  useEffect(() => {
    if (!isPartial || open || !mounted || typeof ResizeObserver === "undefined") return;
    const el = containerRef.current;
    const innerEl = innerRef.current;
    const engine = engineRef.current;
    if (!el || !innerEl || !engine) return;

    const syncPartialClosed = () => {
      if (engine.phase !== "closed") return;
      const nextH = measureNaturalHeight(innerEl, mode);
      if (nextH === engine.fullHeightPx) return;
      engine.fullHeightPx = nextH;
      applyPartialClosedDom(el, engine, mode, collapsedHeightPx);
    };

    const ro = new ResizeObserver(syncPartialClosed);
    try { ro.observe(innerEl, { box: "border-box" }); } catch { ro.observe(innerEl); }
    return () => { ro.disconnect(); };
  }, [collapsedHeightPx, isPartial, mode, mounted, open]);

  useEffect(() => {
    const engine = engineRef.current;
    if (engine && !engine.initialProgressWritten && !engine.plan) {
      const target = progressRefLatest.current?.current ?? null;
      if (target) {
        writeProgress(target, engine.phase === "open" ? 1 : 0);
        engine.initialProgressWritten = true;
      }
    }
    return () => {
      const current = engineRef.current;
      if (!current) return;
      stopActiveMotion(current);
      detachAnchor(current);
      releaseTimelineNow(current);
    };
  }, []);

  if (!mounted) return null;

  return (
    <div
      id={id}
      ref={containerRef}
      className={className ? `${s.collapsible} ${className}` : s.collapsible}
      data-collapsible="true"
      data-mode={mode}
      data-speed={speed}
    >
      <div
        ref={innerRef}
        className={innerClassName ? `${s.collapsibleInner} ${innerClassName}` : s.collapsibleInner}
      >
        {children}
      </div>
    </div>
  );
}

export interface CollapsibleChevronProps {
  open: boolean;
  /** @deprecated Kept for caller compatibility. */
  speed?: CollapsibleSpeed;
  /** When true, rotation is driven 1:1 by ancestor `--disclosure-progress` with zero CSS transform transition. */
  lockstep?: boolean;
  size?: number;
  className?: string;
}

/** Single right-pointing chevron rotating 0deg -> 90deg (or `--chevron-open-angle`). */
export function CollapsibleChevron({
  open,
  speed = "normal",
  lockstep = false,
  size = 12,
  className,
}: CollapsibleChevronProps) {
  return (
    <CtrlChevronRightIcon
      size={size}
      aria-hidden="true"
      data-collapsible-chevron="true"
      data-speed={speed}
      data-open={open ? "true" : "false"}
      data-lockstep={lockstep ? "true" : undefined}
      className={className ? `${s.chevron} ${className}` : s.chevron}
    />
  );
}
