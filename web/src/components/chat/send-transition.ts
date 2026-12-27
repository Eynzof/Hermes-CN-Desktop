import { useCallback, useEffect, useLayoutEffect, useRef, useState, type AnimationEvent, type RefObject } from "react";
import styles from "./send-transition.module.css";

/**
 * Cause-driven send transition coordinator.
 *
 * Implements two cause-driven, one-shot, GPU-only transitions:
 *   A. New-chat home -> chat detail Composer FLIP landing (TTL 600ms, pure transform).
 *   B. Outgoing local user bubble entrance for newly submitted prompts (TTL 500ms,
 *      pure transform + opacity; never fires on history replay, session switch,
 *      or timeline pagination).
 */

export const COMPOSER_SNAPSHOT_TTL_MS = 600;
export const USER_BUBBLE_SEND_TTL_MS = 500;
export const COMPOSER_LANDING_MIN_DURATION_MS = 220;
export const COMPOSER_LANDING_MAX_DURATION_MS = 300;
export const COMPOSER_LANDING_DEFAULT_DURATION_MS = 260;
export const COMPOSER_LANDING_EASING = "cubic-bezier(0.22, 1, 0.36, 1)";
export const USER_BUBBLE_DETAIL_DURATION_MS = 220;
export const USER_BUBBLE_HOME_DURATION_MS = 280;

const MIN_FLIP_DISTANCE_PX = 4;
const MIN_SCALE_X_DELTA = 0.006;
const MIN_SCALE_X = 0.94;
const MAX_SCALE_X = 1.06;
const MAX_RECENT_SENT_ENTRIES = 16;

export type SendOrigin = "home" | "detail";

export interface ComposerRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

export interface ComposerSendSnapshot {
  sessionId: string;
  rect: ComposerRect;
  recordedAt: number;
}

export interface ComposerFlipPlan {
  deltaX: number;
  deltaY: number;
  scaleX: number;
  durationMs: number;
  initialTransform: string;
}

interface RecentSentEntry {
  messageId: string;
  clientMessageId?: string;
  sessionId?: string;
  origin: SendOrigin;
  recordedAt: number;
}

export interface RecentSentMatch {
  origin: SendOrigin;
  sessionId?: string;
}

function hasRunningAnimation(el: HTMLElement | null): boolean {
  if (!el || typeof el.getAnimations !== "function") return false;
  try {
    return el.getAnimations().some((animation) => animation.playState === "running");
  } catch {
    return false;
  }
}

function waitForRunningAnimations(el: HTMLElement, onSettled: () => void): boolean {
  if (typeof el.getAnimations !== "function") return false;
  try {
    const running = el.getAnimations().filter((animation) => animation.playState === "running");
    if (running.length === 0) return false;
    void Promise.allSettled(running.map((animation) => animation.finished)).then(onSettled);
    return true;
  } catch {
    return false;
  }
}

const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

let pendingComposerSnapshot: ComposerSendSnapshot | null = null;
const recentSentByMessageId = new Map<string, RecentSentEntry>();
const recentSentByClientId = new Map<string, string>();

function defaultNow(): number {
  return Date.now();
}

export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined") return false;
  if (
    typeof document !== "undefined" &&
    document.documentElement?.hasAttribute("data-reduced-motion")
  ) {
    return true;
  }
  if (typeof window.matchMedia !== "function") return false;
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

function isValidRect(rect: ComposerRect | null | undefined): rect is ComposerRect {
  if (!rect) return false;
  return (
    Number.isFinite(rect.top) &&
    Number.isFinite(rect.left) &&
    Number.isFinite(rect.width) &&
    Number.isFinite(rect.height) &&
    rect.width > 0 &&
    rect.height > 0
  );
}

/**
 * Capture the home composer's viewport rect right before navigating into a
 * newly created chat session. Expires after COMPOSER_SNAPSHOT_TTL_MS (600ms)
 * and is consumed at most once.
 */
export function recordComposerSendSnapshot(
  sessionId: string,
  rect: ComposerRect | null | undefined,
  now: number = defaultNow(),
): boolean {
  const normalizedSessionId = sessionId.trim();
  if (!normalizedSessionId || !isValidRect(rect) || prefersReducedMotion()) {
    pendingComposerSnapshot = null;
    return false;
  }
  pendingComposerSnapshot = {
    sessionId: normalizedSessionId,
    rect: {
      top: rect.top,
      left: rect.left,
      width: rect.width,
      height: rect.height,
    },
    recordedAt: now,
  };
  return true;
}

/**
 * Consume the pending home->detail composer snapshot if it matches `sessionId`
 * and is still within the 600ms TTL. Always one-shot.
 */
export function consumeComposerSendSnapshot(
  sessionId: string | null | undefined,
  now: number = defaultNow(),
): ComposerSendSnapshot | null {
  const snapshot = pendingComposerSnapshot;
  if (!snapshot) return null;

  const age = now - snapshot.recordedAt;
  if (age < 0 || age > COMPOSER_SNAPSHOT_TTL_MS) {
    pendingComposerSnapshot = null;
    return null;
  }

  if (prefersReducedMotion()) {
    pendingComposerSnapshot = null;
    return null;
  }

  const normalizedSessionId = sessionId?.trim();
  if (!normalizedSessionId || snapshot.sessionId !== normalizedSessionId) {
    return null;
  }

  pendingComposerSnapshot = null;
  return snapshot;
}

export function clearComposerSendSnapshot(): void {
  pendingComposerSnapshot = null;
}

/**
 * Compute a pure-GPU FLIP transform plan from the departing home composer rect
 * to the arriving detail composer rect.
 *
 * Uses center-X alignment + top-Y alignment + gently clamped scaleX (never
 * scaleY, so textarea typography is never vertically distorted) and a
 * distance-scaled duration clamped to [220ms, 300ms].
 */
export function computeComposerFlipPlan(
  fromRect: ComposerRect,
  toRect: ComposerRect,
  viewportHeight?: number,
): ComposerFlipPlan | null {
  if (!isValidRect(fromRect) || !isValidRect(toRect)) return null;

  const fromCenterX = fromRect.left + fromRect.width / 2;
  const toCenterX = toRect.left + toRect.width / 2;
  let deltaX = fromCenterX - toCenterX;
  let deltaY = fromRect.top - toRect.top;

  if (viewportHeight && Number.isFinite(viewportHeight) && viewportHeight > 0) {
    const maxVerticalTravel = Math.max(viewportHeight, 480);
    deltaY = Math.max(-maxVerticalTravel, Math.min(maxVerticalTravel, deltaY));
  }

  const rawScaleX = fromRect.width / toRect.width;
  const clampedScaleX = Math.max(MIN_SCALE_X, Math.min(MAX_SCALE_X, rawScaleX));
  const useScaleX = Math.abs(clampedScaleX - 1) >= MIN_SCALE_X_DELTA;
  const scaleX = useScaleX ? Number(clampedScaleX.toFixed(4)) : 1;

  const travel = Math.hypot(deltaX, deltaY);
  if (travel < MIN_FLIP_DISTANCE_PX && !useScaleX) {
    return null;
  }

  deltaX = Math.round(deltaX * 100) / 100;
  deltaY = Math.round(deltaY * 100) / 100;

  // Distance-adaptive duration anchored around 260ms for typical desktop
  // center->bottom travel (~260px).
  const normalizedTravel = Math.max(0, Math.min(1, (travel - 80) / 420));
  const durationMs = Math.round(
    COMPOSER_LANDING_MIN_DURATION_MS +
      normalizedTravel * (COMPOSER_LANDING_MAX_DURATION_MS - COMPOSER_LANDING_MIN_DURATION_MS),
  );

  const translate = `translate3d(${deltaX}px, ${deltaY}px, 0px)`;
  const initialTransform = useScaleX ? `${translate} scaleX(${scaleX})` : translate;

  return {
    deltaX,
    deltaY,
    scaleX,
    durationMs,
    initialTransform,
  };
}

function pruneExpiredRecentSent(now: number): void {
  for (const [key, entry] of recentSentByMessageId.entries()) {
    const age = now - entry.recordedAt;
    if (age < 0 || age > USER_BUBBLE_SEND_TTL_MS) {
      recentSentByMessageId.delete(key);
      if (entry.clientMessageId) {
        recentSentByClientId.delete(entry.clientMessageId);
      }
    }
  }
}

/**
 * Mark a newly submitted local user message so ONLY its first render plays the
 * outgoing bubble entrance animation. Auto-expires after 500ms and is consumed
 * once, guaranteeing zero false triggers on history loads or session switches.
 */
export function markRecentlySentUserMessage(
  messageId: string,
  options?: {
    origin?: SendOrigin;
    sessionId?: string;
    clientMessageId?: string;
  },
  now: number = defaultNow(),
): boolean {
  const normalizedId = messageId.trim();
  if (!normalizedId || prefersReducedMotion()) return false;

  pruneExpiredRecentSent(now);

  const clientMessageId = options?.clientMessageId?.trim() || undefined;
  const entry: RecentSentEntry = {
    messageId: normalizedId,
    clientMessageId,
    sessionId: options?.sessionId?.trim() || undefined,
    origin: options?.origin ?? "detail",
    recordedAt: now,
  };

  recentSentByMessageId.set(normalizedId, entry);
  if (clientMessageId) {
    recentSentByClientId.set(clientMessageId, normalizedId);
  }

  while (recentSentByMessageId.size > MAX_RECENT_SENT_ENTRIES) {
    const oldestKey = recentSentByMessageId.keys().next().value;
    if (oldestKey === undefined) break;
    const oldest = recentSentByMessageId.get(oldestKey);
    recentSentByMessageId.delete(oldestKey);
    if (oldest?.clientMessageId) {
      recentSentByClientId.delete(oldest.clientMessageId);
    }
  }

  return true;
}

function findRecentSentEntry(
  messageId: string | null | undefined,
  now: number,
  clientMessageId?: string | null,
): { key: string; entry: RecentSentEntry } | null {
  pruneExpiredRecentSent(now);
  if (prefersReducedMotion()) {
    recentSentByMessageId.clear();
    recentSentByClientId.clear();
    return null;
  }

  const normalizedId = messageId?.trim() || "";
  let key: string | undefined = normalizedId && recentSentByMessageId.has(normalizedId)
    ? normalizedId
    : undefined;

  if (!key && clientMessageId) {
    const mapped = recentSentByClientId.get(clientMessageId.trim());
    if (mapped && recentSentByMessageId.has(mapped)) {
      key = mapped;
    }
  }

  if (!key) return null;
  const entry = recentSentByMessageId.get(key);
  if (!entry) return null;

  const age = now - entry.recordedAt;
  if (age < 0 || age > USER_BUBBLE_SEND_TTL_MS) {
    recentSentByMessageId.delete(key);
    if (entry.clientMessageId) recentSentByClientId.delete(entry.clientMessageId);
    return null;
  }

  return { key, entry };
}

/**
 * Pure read for React render phase (StrictMode-safe): checks whether `messageId`
 * has an unexpired recently-sent marker without deleting it yet.
 */
export function peekRecentlySentUserMessage(
  messageId: string | null | undefined,
  now: number = defaultNow(),
  clientMessageId?: string | null,
): RecentSentMatch | null {
  const found = findRecentSentEntry(messageId, now, clientMessageId);
  if (!found) return null;
  return {
    origin: found.entry.origin,
    sessionId: found.entry.sessionId,
  };
}

/**
 * Consume a recently-sent marker for `messageId` (or optional `clientMessageId`).
 * Returns null if unmarked, expired (>500ms), already consumed, or under
 * `prefers-reduced-motion: reduce`.
 */
export function consumeRecentlySentUserMessage(
  messageId: string | null | undefined,
  now: number = defaultNow(),
  clientMessageId?: string | null,
): RecentSentMatch | null {
  const found = findRecentSentEntry(messageId, now, clientMessageId);
  if (!found) return null;

  recentSentByMessageId.delete(found.key);
  if (found.entry.clientMessageId) {
    recentSentByClientId.delete(found.entry.clientMessageId);
  }

  return {
    origin: found.entry.origin,
    sessionId: found.entry.sessionId,
  };
}

/**
 * Attach to the arriving detail composer box element to run a pure-GPU FLIP
 * landing transition when entering a freshly submitted session from the home
 * canvas. StrictMode-safe and cleans up all inline styles once settled.
 */
export function useComposerSendLanding(
  elementRef: RefObject<HTMLElement | null>,
  sessionId: string | null | undefined,
): void {
  const latchedRef = useRef<{
    sessionId: string;
    snapshot: ComposerSendSnapshot | null;
    completed: boolean;
  } | null>(null);

  useIsomorphicLayoutEffect(() => {
    const el = elementRef.current;
    const normalizedSessionId = sessionId?.trim();
    if (!el || !normalizedSessionId) return;

    if (!latchedRef.current || latchedRef.current.sessionId !== normalizedSessionId) {
      latchedRef.current = {
        sessionId: normalizedSessionId,
        snapshot: consumeComposerSendSnapshot(normalizedSessionId),
        completed: false,
      };
    }

    const latch = latchedRef.current;
    if (latch.completed || !latch.snapshot || prefersReducedMotion()) return;

    const toRect = el.getBoundingClientRect();
    const plan = computeComposerFlipPlan(
      latch.snapshot.rect,
      {
        top: toRect.top,
        left: toRect.left,
        width: toRect.width,
        height: toRect.height,
      },
      typeof window !== "undefined" ? window.innerHeight : undefined,
    );
    if (!plan) {
      latch.completed = true;
      return;
    }

    let cleaned = false;
    let raf1: number | null = null;
    let raf2: number | null = null;
    let fallbackTimer: ReturnType<typeof setTimeout> | null = null;

    const teardown = (markCompleted: boolean) => {
      if (cleaned) return;
      cleaned = true;
      if (markCompleted) {
        latch.completed = true;
        latch.snapshot = null;
      }
      if (raf1 !== null && typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
        window.cancelAnimationFrame(raf1);
      }
      if (raf2 !== null && typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
        window.cancelAnimationFrame(raf2);
      }
      if (fallbackTimer !== null) {
        clearTimeout(fallbackTimer);
      }
      el.removeEventListener("transitionend", onTransitionEnd);
      el.classList.remove(
        styles.composerLanding,
        styles.composerLandingInit,
        styles.composerLandingActive,
      );
      delete el.dataset.sendTransition;
      el.style.removeProperty("--h-send-composer-duration");
      el.style.transform = "";
    };

    const onTransitionEnd = (event: TransitionEvent) => {
      if (event.target !== el || event.propertyName !== "transform") return;
      teardown(true);
    };

    // Frame 0 (before first paint): place composer at the home snapshot's rect.
    el.dataset.sendTransition = "composer-landing";
    el.style.setProperty("--h-send-composer-duration", `${plan.durationMs}ms`);
    el.classList.add(styles.composerLanding, styles.composerLandingInit);
    el.style.transform = plan.initialTransform;
    // Flush layout so the inverted starting frame is committed before animating.
    void el.getBoundingClientRect();

    const startTransition = () => {
      if (cleaned) return;
      el.addEventListener("transitionend", onTransitionEnd);
      el.classList.remove(styles.composerLandingInit);
      el.classList.add(styles.composerLandingActive);
      el.style.transform = "translate3d(0px, 0px, 0px)";
      fallbackTimer = setTimeout(() => {
        if (cleaned) return;
        // Never abort a live transition mid-flight (e.g. DevTools slow-motion or
        // heavy main-thread delay); await its real finish instead.
        if (waitForRunningAnimations(el, () => teardown(true))) return;
        teardown(true);
      }, plan.durationMs + 160);
    };

    if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
      // Double-rAF guarantees frame 0 paints at the inverted origin before the
      // GPU compositor transition to translate3d(0, 0, 0) begins.
      raf1 = window.requestAnimationFrame(() => {
        raf1 = null;
        raf2 = window.requestAnimationFrame(() => {
          raf2 = null;
          startTransition();
        });
      });
    } else {
      startTransition();
    }

    return () => {
      // Keep snapshot intact if StrictMode unmounts before completion; mark
      // completed once the transition has actually started running.
      teardown(fallbackTimer !== null);
    };
  }, [elementRef, sessionId]);
}

export interface UserBubbleSendEnterState {
  /** Active entrance origin while the animation is playing; null once settled or for historical messages. */
  origin: SendOrigin | null;
  /** True for the lifetime of a newly sent user bubble row so row-level fadeIn never replays after settle. */
  wasRecentlySent: boolean;
  /** Attach to the animated bubble element so the fallback timer never cancels an active slow-motion animation. */
  bubbleRef: RefObject<HTMLDivElement | null>;
  /** Attach to the animated bubble element to release will-change/classes right on completion. */
  onAnimationEnd: (event?: AnimationEvent<HTMLElement>) => void;
}

/**
 * Determine whether a mounted user MessageBubble should play the one-shot
 * outgoing entrance animation. Strictly matches recently-sent markers within
 * 500ms; pure during render (StrictMode-safe) and returns inert state for all
 * historical / switched-session bubbles.
 */
export function useUserBubbleSendEnter(
  messageId: string,
  enabled: boolean,
): UserBubbleSendEnterState {
  const bubbleRef = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<{
    messageId: string;
    origin: SendOrigin | null;
    wasRecentlySent: boolean;
  }>(() => {
    const match = enabled ? peekRecentlySentUserMessage(messageId) : null;
    const origin = match?.origin ?? null;
    return {
      messageId,
      origin,
      wasRecentlySent: origin !== null,
    };
  });

  // If a mounted instance is ever reused for a different messageId, re-evaluate cleanly.
  if (state.messageId !== messageId) {
    const match = enabled ? peekRecentlySentUserMessage(messageId) : null;
    const origin = match?.origin ?? null;
    setState({
      messageId,
      origin,
      wasRecentlySent: origin !== null,
    });
  }

  // Consume the one-shot marker on commit so remounts/history switches never replay.
  useEffect(() => {
    if (!state.wasRecentlySent) return;
    consumeRecentlySentUserMessage(state.messageId);
  }, [state.messageId, state.wasRecentlySent]);

  // Safety fallback in case animationend is skipped (e.g. background tab or reduced motion).
  // Respects live running animations (e.g. DevTools slow-motion playback) before clearing.
  useEffect(() => {
    if (!state.origin) return;
    let cancelled = false;
    const clear = () => {
      if (cancelled) return;
      setState((current) => (current.origin ? { ...current, origin: null } : current));
    };
    const duration = state.origin === "home"
      ? USER_BUBBLE_HOME_DURATION_MS
      : USER_BUBBLE_DETAIL_DURATION_MS;
    const timer = setTimeout(() => {
      const node = bubbleRef.current;
      if (node && hasRunningAnimation(node) && waitForRunningAnimations(node, clear)) {
        return;
      }
      clear();
    }, duration + 160);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [state.origin]);

  const onAnimationEnd = useCallback((event?: AnimationEvent<HTMLElement>) => {
    if (event && event.target !== event.currentTarget) return;
    setState((current) => (current.origin ? { ...current, origin: null } : current));
  }, []);

  return {
    origin: enabled ? state.origin : null,
    wasRecentlySent: state.wasRecentlySent,
    bubbleRef,
    onAnimationEnd,
  };
}

export function __resetSendTransitionForTests(): void {
  pendingComposerSnapshot = null;
  recentSentByMessageId.clear();
  recentSentByClientId.clear();
}
