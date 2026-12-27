import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type AnimationEvent,
  type RefObject,
} from "react";
import type { Point2D, RectBox } from "./send-motion-model";
import {
  cancelActiveBubbleFlight,
  computeComposerLandingPlan,
  consumeBubbleDepartureSnapshot,
  consumeCompanionAssistantMessage,
  consumeComposerSendSnapshot,
  consumeRecentlySentUserMessage,
  copyRect,
  isValidRect,
  matchPendingHomeChrome,
  peekCompanionAssistantMessage,
  peekRecentlySentUserMessage,
  prefersReducedMotion,
  startActiveBubbleFlight,
  type ComposerSendSnapshot,
  type DetailDepartureSnapshot,
  type RecentSentMatch,
  type SendOrigin,
} from "./send-transition-store";
import styles from "./send-transition.module.css";

export {
  COMPOSER_LANDING_MAX_DURATION_MS,
  COMPOSER_LANDING_MIN_DURATION_MS,
  SEND_FLIGHT_DURATION_MS,
} from "./send-motion-model";

export {
  __resetSendTransitionForTests,
  COMPOSER_LANDING_DEFAULT_DURATION_MS,
  COMPOSER_SNAPSHOT_TTL_MS,
  USER_BUBBLE_DETAIL_DURATION_MS,
  USER_BUBBLE_HOME_DURATION_MS,
  USER_BUBBLE_SEND_TTL_MS,
  cancelActiveBubbleFlight,
  clearActiveHomeExitOverlay,
  clearComposerSendSnapshot,
  computeComposerLandingPlan,
  consumeBubbleDepartureSnapshot,
  consumeCompanionAssistantMessage,
  consumeComposerSendSnapshot,
  consumeRecentlySentUserMessage,
  finishActiveBubbleFlight,
  getActiveBubbleFlight,
  getActiveHomeExitOverlay,
  markRecentlySentUserMessage,
  peekCompanionAssistantMessage,
  peekRecentlySentUserMessage,
  prefersReducedMotion,
  recordComposerSendSnapshot,
  recordDetailComposerDeparture,
  subscribeSendOverlay,
  useActiveBubbleFlight,
  useActiveHomeExitOverlay,
  type ActiveBubbleFlight,
  type ActiveHomeExitOverlay,
  type ComposerLandingPlan,
  type ComposerRect,
  type ComposerSendSnapshot,
  type DepartingGhostSnapshot,
  type DetailDepartureSnapshot,
  type RecentSentMatch,
  type SendOrigin,
} from "./send-transition-store";

const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/**
 * Provides the optimistic session title (to prevent "对话详情" -> title flash)
 * and active home-arrival flag (for subtle header & date-separator stagger).
 */
export function useHomeSendChromeEnter(sessionId: string | null | undefined): {
  active: boolean;
  optimisticTitle?: string;
} {
  const [state, setState] = useState<{
    sessionId: string | undefined;
    active: boolean;
    optimisticTitle?: string;
  }>(() => {
    const id = sessionId?.trim();
    const match = matchPendingHomeChrome(id);
    if (!match.matched) return { sessionId: id, active: false };
    return {
      sessionId: id,
      active: !prefersReducedMotion(),
      optimisticTitle: match.optimisticTitle,
    };
  });

  const normalizedId = sessionId?.trim();
  if (state.sessionId !== normalizedId) {
    const match = matchPendingHomeChrome(normalizedId);
    setState({
      sessionId: normalizedId,
      active: Boolean(match.matched && !prefersReducedMotion()),
      optimisticTitle: match.matched ? match.optimisticTitle : undefined,
    });
  }

  useEffect(() => {
    if (!state.active) return;
    const timer = window.setTimeout(() => {
      setState((current) => (current.active ? { ...current, active: false } : current));
    }, 520);
    return () => window.clearTimeout(timer);
  }, [state.active]);

  return {
    active: state.active,
    optimisticTitle: state.optimisticTitle,
  };
}

/**
 * Attach to the arriving detail composer box element to run an immediate
 * frame-0 WAAPI critically-damped spring landing (1:1 non-scaled, zero
 * double-rAF stall, telemetry ribbon softly revealed on dock).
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
    const plan = computeComposerLandingPlan(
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
    let animation: Animation | null = null;
    let fallbackTimer: ReturnType<typeof setTimeout> | null = null;

    const teardown = (markCompleted: boolean) => {
      if (cleaned) return;
      cleaned = true;
      if (markCompleted) {
        latch.completed = true;
        latch.snapshot = null;
      }
      if (fallbackTimer !== null) clearTimeout(fallbackTimer);
      if (animation) {
        animation.onfinish = null;
        animation.oncancel = null;
        try {
          animation.cancel();
        } catch {
          // Ignore already-settled animations.
        }
        animation = null;
      }
      el.classList.remove(styles.composerLanding);
      delete el.dataset.sendTransition;
      el.style.removeProperty("--h-send-composer-duration");
      el.style.transform = "";
    };

    el.dataset.sendTransition = "composer-landing";
    el.style.setProperty("--h-send-composer-duration", `${plan.durationMs}ms`);
    el.classList.add(styles.composerLanding);

    if (typeof el.animate === "function") {
      animation = el.animate(plan.keyframes, {
        duration: plan.durationMs,
        easing: "linear",
        fill: "none",
      });
      animation.onfinish = () => teardown(true);
      animation.oncancel = () => teardown(false);
    } else {
      el.style.transform = `translate3d(${plan.deltaX}px, ${plan.deltaY}px, 0px)`;
      fallbackTimer = setTimeout(() => teardown(true), plan.durationMs);
    }

    fallbackTimer = setTimeout(() => teardown(true), plan.durationMs + 240);

    return () => {
      // Keep snapshot latched if React StrictMode tears down mount #1 before
      // running mount #2; real completion happens in onfinish / fallbackTimer.
      teardown(false);
    };
  }, [elementRef, sessionId]);
}

function cloneBubbleContent(bubbleEl: HTMLElement): HTMLElement {
  const clone = document.createElement("div");
  clone.className = bubbleEl.className;
  clone.setAttribute("data-role", "user");
  clone.setAttribute("aria-hidden", "true");
  clone.style.animation = "none";
  clone.style.boxSizing = "border-box";
  for (const child of Array.from(bubbleEl.childNodes)) {
    clone.appendChild(child.cloneNode(true));
  }
  clone.querySelectorAll("[id]").forEach((node) => node.removeAttribute("id"));
  clone.querySelectorAll("[data-testid]").forEach((node) => node.removeAttribute("data-testid"));
  return clone;
}

function measureBubbleTextOrigin(bubbleEl: HTMLElement, targetRect: RectBox): Point2D {
  const textEl = bubbleEl.querySelector<HTMLElement>("p, span, code, pre");
  if (textEl) {
    const rect = textEl.getBoundingClientRect();
    if (isValidRect(rect)) {
      return { x: rect.left, y: rect.top };
    }
  }
  let padLeft = 16;
  let padTop = 12;
  if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
    const cs = window.getComputedStyle(bubbleEl);
    const pl = parseFloat(cs.paddingLeft);
    const pt = parseFloat(cs.paddingTop);
    if (Number.isFinite(pl)) padLeft = pl;
    if (Number.isFinite(pt)) padTop = pt;
  }
  return { x: targetRect.left + padLeft, y: targetRect.top + padTop };
}

export interface UserBubbleSendEnterState {
  /** Active entrance origin while flying or fallback-animating; null once settled. */
  origin: SendOrigin | null;
  /** True only when falling back to subtle CSS rise+fade (no composer departure snapshot). */
  useFallbackCss: boolean;
  /** True while the overlay holds the flying clone (real DOM bubble stays hidden in place). */
  hiddenForFlight: boolean;
  /** True for the lifetime of a newly sent user bubble row so row-level fadeIn never replays. */
  wasRecentlySent: boolean;
  /** Attach to the animated bubble element. */
  bubbleRef: RefObject<HTMLDivElement | null>;
  /** Attach to the animated bubble element for CSS fallback cleanup. */
  onAnimationEnd: (event?: AnimationEvent<HTMLElement>) => void;
}

/**
 * Orchestrate the outgoing cobalt blue user bubble entrance.
 */
export function useUserBubbleSendEnter(
  messageId: string,
  enabled: boolean,
): UserBubbleSendEnterState {
  const bubbleRef = useRef<HTMLDivElement>(null);
  const flightLatchRef = useRef<{
    messageId: string;
    departure: DetailDepartureSnapshot | null;
    settled: boolean;
  } | null>(null);
  const [state, setState] = useState<{
    messageId: string;
    match: RecentSentMatch | null;
    origin: SendOrigin | null;
    useFallbackCss: boolean;
    hiddenForFlight: boolean;
    wasRecentlySent: boolean;
  }>(() => {
    const match = enabled ? peekRecentlySentUserMessage(messageId) : null;
    const origin = match?.origin ?? null;
    return {
      messageId,
      match,
      origin,
      useFallbackCss: false,
      hiddenForFlight: false,
      wasRecentlySent: origin !== null,
    };
  });

  if (state.messageId !== messageId) {
    const match = enabled ? peekRecentlySentUserMessage(messageId) : null;
    const origin = match?.origin ?? null;
    setState({
      messageId,
      match,
      origin,
      useFallbackCss: false,
      hiddenForFlight: false,
      wasRecentlySent: origin !== null,
    });
  }

  useIsomorphicLayoutEffect(() => {
    if (!enabled || !state.wasRecentlySent || !state.origin) return;
    const bubbleEl = bubbleRef.current;
    if (!bubbleEl) return;

    const origin = state.origin;
    const match = state.match;

    if (!flightLatchRef.current || flightLatchRef.current.messageId !== messageId) {
      consumeRecentlySentUserMessage(messageId);
      const departure = consumeBubbleDepartureSnapshot(origin, [
        match?.sessionId,
        match?.routeSessionId,
      ]);
      flightLatchRef.current = {
        messageId,
        departure,
        settled: false,
      };
    }

    const latch = flightLatchRef.current;
    if (latch.settled) return;

    const scrollEl = bubbleEl.closest<HTMLElement>('[data-part="timeline-scroll"]');
    if (scrollEl) {
      scrollEl.scrollTop = scrollEl.scrollHeight;
    }

    const departure = latch.departure;
    const targetRect = bubbleEl.getBoundingClientRect();

    if (!departure || !isValidRect(targetRect) || prefersReducedMotion()) {
      setState((current) =>
        current.useFallbackCss ? current : { ...current, useFallbackCss: true },
      );
      return;
    }

    let listLiftDelta = 0;
    const liftItems: HTMLElement[] = [];
    if (
      origin === "detail" &&
      scrollEl &&
      departure.prevTimelineItemId &&
      departure.prevTimelineItemBottom !== undefined
    ) {
      const escaped = typeof CSS !== "undefined" && typeof CSS.escape === "function"
        ? CSS.escape(departure.prevTimelineItemId)
        : departure.prevTimelineItemId.replace(/"/g, '\\"');
      const prevRow = scrollEl.querySelector<HTMLElement>(`[data-message-id="${escaped}"]`);
      const prevItem = prevRow?.closest<HTMLElement>('[data-part="timeline-item"]');
      const nextRect = prevItem?.getBoundingClientRect();
      if (nextRect && isValidRect(nextRect)) {
        const rawDelta = departure.prevTimelineItemBottom - nextRect.bottom;
        const maxLift = Math.min(260, scrollEl.clientHeight * 0.45);
        if (rawDelta > 1) {
          listLiftDelta = Math.min(rawDelta, maxLift);
          // Animate only preceding timeline items (never the messages wrapper)
          // so positive translateY moves into the newly reserved turn space
          // without expanding scrollHeight or re-triggering pinToBottom.
          const currentItem = bubbleEl.closest<HTMLElement>('[data-part="timeline-item"]');
          const allItems = Array.from(scrollEl.querySelectorAll<HTMLElement>('[data-part="timeline-item"]'));
          const cutoff = currentItem ? allItems.indexOf(currentItem) : allItems.length;
          const preceding = cutoff > 0 ? allItems.slice(Math.max(0, cutoff - 12), cutoff) : [];
          liftItems.push(...preceding);
        }
      }
    }

    const toText = measureBubbleTextOrigin(bubbleEl, targetRect);
    const clonedContent = cloneBubbleContent(bubbleEl);

    bubbleEl.style.visibility = "hidden";
    setState((current) =>
      current.hiddenForFlight ? current : { ...current, hiddenForFlight: true },
    );

    const flightId = startActiveBubbleFlight({
      sessionId: match?.routeSessionId || match?.sessionId || departure.sessionId,
      messageId,
      origin,
      shellRect: departure.shellRect,
      shellRadius: departure.shellRadius,
      fromText: departure.textOrigin,
      targetRect: copyRect(targetRect),
      toText,
      clonedContent,
      listLiftDelta,
      liftItems,
      onComplete: () => {
        latch.settled = true;
        if (bubbleRef.current) {
          bubbleRef.current.style.visibility = "";
        }
        setState((current) => ({
          ...current,
          origin: null,
          useFallbackCss: false,
          hiddenForFlight: false,
        }));
      },
    });

    return () => {
      cancelActiveBubbleFlight(flightId);
      if (bubbleEl) {
        bubbleEl.style.visibility = "";
      }
    };
  }, [enabled, messageId, state.match, state.origin, state.wasRecentlySent]);

  useEffect(() => {
    if (!state.origin || !state.useFallbackCss) return;
    let cancelled = false;
    const settle = () => {
      if (cancelled) return;
      if (flightLatchRef.current) flightLatchRef.current.settled = true;
      setState((current) =>
        current.origin ? { ...current, origin: null, useFallbackCss: false } : current,
      );
    };
    const timer = setTimeout(() => {
      const running = bubbleRef.current?.getAnimations?.().filter((anim) => anim.playState === "running") ?? [];
      if (running.length > 0) {
        void Promise.allSettled(running.map((anim) => anim.finished)).then(settle);
        return;
      }
      settle();
    }, 420);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [state.origin, state.useFallbackCss]);

  const onAnimationEnd = useCallback((event?: AnimationEvent<HTMLElement>) => {
    if (event && event.target !== event.currentTarget) return;
    if (!state.useFallbackCss) return;
    if (flightLatchRef.current) flightLatchRef.current.settled = true;
    setState((current) =>
      current.origin ? { ...current, origin: null, useFallbackCss: false } : current,
    );
  }, [state.useFallbackCss]);

  return {
    origin: enabled ? state.origin : null,
    useFallbackCss: enabled ? state.useFallbackCss : false,
    hiddenForFlight: state.hiddenForFlight,
    wasRecentlySent: state.wasRecentlySent,
    bubbleRef,
    onAnimationEnd,
  };
}

/**
 * Stagger the companion optimistic assistant row (`live-assistant-*`) so it
 * fades in smoothly right beneath the newly landed blue user bubble instead of
 * racing ahead of it on frame 0.
 */
export function useCompanionAssistantSendEnter(
  messageId: string,
  enabled: boolean,
): {
  staggerOrigin: SendOrigin | null;
  wasStaggered: boolean;
  onAnimationEnd: (event?: AnimationEvent<HTMLElement>) => void;
} {
  const [state, setState] = useState<{
    messageId: string;
    staggerOrigin: SendOrigin | null;
    wasStaggered: boolean;
  }>(() => {
    const match = enabled ? peekCompanionAssistantMessage(messageId) : null;
    const origin = match?.origin ?? null;
    return {
      messageId,
      staggerOrigin: origin,
      wasStaggered: origin !== null,
    };
  });

  if (state.messageId !== messageId) {
    const match = enabled ? peekCompanionAssistantMessage(messageId) : null;
    const origin = match?.origin ?? null;
    setState({
      messageId,
      staggerOrigin: origin,
      wasStaggered: origin !== null,
    });
  }

  useEffect(() => {
    if (!state.wasStaggered) return;
    consumeCompanionAssistantMessage(state.messageId);
  }, [state.messageId, state.wasStaggered]);

  useEffect(() => {
    if (!state.staggerOrigin) return;
    const timer = setTimeout(() => {
      setState((current) => (current.staggerOrigin ? { ...current, staggerOrigin: null } : current));
    }, 620);
    return () => clearTimeout(timer);
  }, [state.staggerOrigin]);

  const onAnimationEnd = useCallback((event?: AnimationEvent<HTMLElement>) => {
    if (event && event.target !== event.currentTarget) return;
    setState((current) => (current.staggerOrigin ? { ...current, staggerOrigin: null } : current));
  }, []);

  return {
    staggerOrigin: enabled ? state.staggerOrigin : null,
    wasStaggered: state.wasStaggered,
    onAnimationEnd,
  };
}
