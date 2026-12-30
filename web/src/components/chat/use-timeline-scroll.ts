import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RefObject, WheelEvent } from "react";
import { prefersReducedMotion } from "@/lib/monoid-move-motion";
import type { ChatMessage } from "./chat-types";

const useLayout = typeof window === "undefined" ? useEffect : useLayoutEffect;
const bottomTolerance = 8;
const downwardTolerance = 120;
const UPWARD_DRAG_EPSILON_PX = 0.5;
const SMOOTH_FOLLOW_SNAP_EPSILON_PX = 1.5;
const SMOOTH_FOLLOW_LARGE_JUMP_PX = 400;
const SMOOTH_FOLLOW_TAU_MS = 45;
const MIN_SCROLL_DT_MS = 4;
const MAX_SCROLL_DT_MS = 50;
const JUMP_ANIMATION_DURATION_MS = 200;
const JUMP_ANIMATION_MIN_DISTANCE_PX = 1;
const JUMP_FIRST_FRAME_MS = 16.67;

/** Comfortable top breathing room kept above a streaming assistant reply when CapAtTop engages. */
export const CAP_AT_TOP_MARGIN_PX = 24;

export type ScrollMode = "following" | "reading" | "unread";
export type FollowRole = "ToFoot" | "CapAtTop";

export interface UseTimelineScrollOptions {
  /** Skip automatic initial pinToBottom on mount/reactivation so saved anchor / unread divider can place scroll. */
  skipInitialPin?: boolean;
  /** Minimum top margin (px) preserved when CapAtTop stops following a long streaming assistant reply. */
  capAtTopMarginPx?: number;
}

export function resolveFollowRole(latest: ChatMessage | undefined): FollowRole {
  if (latest?.role === "assistant" && latest.status === "streaming") {
    return "CapAtTop";
  }
  return "ToFoot";
}

function escapeSelectorAttr(value: string): string {
  return typeof CSS !== "undefined" && typeof CSS.escape === "function"
    ? CSS.escape(value)
    : value.replace(/["\\]/g, "\\$&");
}

function findStreamingAssistantAnchor(
  contentEl: HTMLElement | null,
  latestId: string | undefined,
): HTMLElement | null {
  if (!contentEl) return null;
  if (latestId) {
    const escaped = escapeSelectorAttr(latestId);
    const byId = contentEl.querySelector<HTMLElement>(
      `[data-part="timeline-item"][data-message-id="${escaped}"][data-streaming="true"], [data-part="message-row"][data-message-id="${escaped}"][data-role="assistant"]`,
    );
    if (byId) return byId;
  }
  const nodes = contentEl.querySelectorAll<HTMLElement>(
    '[data-part="timeline-item"][data-streaming="true"], [data-part="message-bubble"][data-role="assistant"][data-streaming="true"]',
  );
  return nodes.length > 0 ? nodes[nodes.length - 1]! : null;
}

/**
 * Compute the maximum `scrollTop` allowed while CapAtTop follows a streaming assistant reply so
 * its opening lines stay below the viewport's top edge (+ frosted header inset / margin).
 * Returns `null` when no measurable streaming bubble exists in the DOM.
 */
export function computeCapScrollTop(
  viewport: HTMLElement,
  content: HTMLElement | null,
  latestId: string | undefined,
  marginPx = CAP_AT_TOP_MARGIN_PX,
): number | null {
  const target = findStreamingAssistantAnchor(content, latestId);
  if (!target) return null;

  const viewportRect = viewport.getBoundingClientRect();
  const targetRect = target.getBoundingClientRect();
  const hasRectGeometry =
    viewportRect.height > 0 ||
    targetRect.height > 0 ||
    targetRect.top !== 0 ||
    viewportRect.top !== 0;

  let anchorTopInScroll: number;
  if (hasRectGeometry) {
    anchorTopInScroll = viewport.scrollTop + (targetRect.top - viewportRect.top);
  } else if (target.offsetTop > 0) {
    anchorTopInScroll = target.offsetTop;
  } else {
    return null;
  }

  let scrollPaddingTop = 0;
  if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
    const parsed = Number.parseFloat(window.getComputedStyle(viewport).scrollPaddingTop);
    if (Number.isFinite(parsed) && parsed > 0) scrollPaddingTop = parsed;
  }
  const topMargin = Math.max(marginPx, scrollPaddingTop > 0 ? scrollPaddingTop + 12 : marginPx);
  return Math.max(0, Math.floor(anchorTopInScroll - topMargin));
}

export function modeAfterScroll(mode: ScrollMode, distance: number, movement: number): ScrollMode {
  if (movement <= -UPWARD_DRAG_EPSILON_PX && distance > bottomTolerance) {
    return mode === "following" ? "reading" : mode;
  }
  if (movement > 0 && distance <= downwardTolerance) return "following";
  return mode;
}

export function useTimelineScroll(
  viewport: RefObject<HTMLDivElement | null>,
  content: RefObject<HTMLDivElement | null>,
  latest: ChatMessage | undefined,
  readingHistory = false,
  suspended = false,
  options?: UseTimelineScrollOptions,
) {
  const skipInitialPin = options?.skipInitialPin ?? false;
  const skipInitialPinRef = useRef(skipInitialPin);
  skipInitialPinRef.current = skipInitialPin;
  const capMarginPx = options?.capAtTopMarginPx ?? CAP_AT_TOP_MARGIN_PX;

  const [mode, setMode] = useState<ScrollMode>("following");
  const [streamingCapped, setStreamingCapped] = useState(false);
  const current = useRef<ScrollMode>("following");
  const streamingCappedRef = useRef(false);
  const cappedMessageIdRef = useRef<string | null>(null);
  const uncappedMessageIdRef = useRef<string | null>(null);
  const lastTop = useRef(0);
  const lastAppliedTopRef = useRef<number | null>(null);
  const navigationTarget = useRef<number | null>(null);
  const isStreaming = latest?.status === "streaming";
  const followRole = resolveFollowRole(latest);
  const isStreamingRef = useRef(isStreaming);
  isStreamingRef.current = isStreaming;
  const wasStreamingRef = useRef(isStreaming);
  const latestIdRef = useRef<string | undefined>(latest?.id);
  const latestRoleRef = useRef<ChatMessage["role"] | undefined>(latest?.role);
  const prevLatestIdRef = useRef<string | undefined>(latest?.id);
  latestIdRef.current = latest?.id;
  latestRoleRef.current = latest?.role;
  const smoothRafRef = useRef<number | null>(null);
  const smoothLastTsRef = useRef(0);
  const jumpAnimatingRef = useRef(false);

  const setStreamingCappedState = useCallback((next: boolean) => {
    if (streamingCappedRef.current === next) return;
    streamingCappedRef.current = next;
    setStreamingCapped(next);
  }, []);

  // Mirror streaming status onto `[data-part="timeline-scroll"]` so `Collapsible`'s
  // `press_stays` anchor immediately yields to streaming auto-follow instead of pulling
  // `scrollTop` back up and tripping `movedUpFromApplied` into `reading` mode.
  useLayout(() => {
    const el = viewport.current;
    if (!el) return;
    if (isStreaming && !suspended) {
      el.dataset.timelineStreaming = "true";
    } else {
      delete el.dataset.timelineStreaming;
    }
    return () => {
      delete el.dataset.timelineStreaming;
    };
  }, [isStreaming, suspended, viewport]);

  const cancelSmoothFollow = useCallback(() => {
    if (smoothRafRef.current !== null && typeof window !== "undefined") {
      window.cancelAnimationFrame(smoothRafRef.current);
      smoothRafRef.current = null;
    }
    smoothLastTsRef.current = 0;
    jumpAnimatingRef.current = false;
  }, []);

  const changeMode = useCallback(
    (next: ScrollMode) => {
      if (next !== "following") {
        cancelSmoothFollow();
        lastAppliedTopRef.current = null;
        setStreamingCappedState(false);
      }
      if (next === current.current) return;
      current.current = next;
      setMode(next);
    },
    [cancelSmoothFollow, setStreamingCappedState],
  );

  const resolveTargetScrollTop = useCallback(
    (el: HTMLElement): { target: number; capped: boolean; maxScrollTop: number } => {
      const maxScrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
      const shouldCap =
        isStreamingRef.current &&
        latestRoleRef.current === "assistant" &&
        latestIdRef.current !== undefined &&
        uncappedMessageIdRef.current !== latestIdRef.current;

      if (!shouldCap) {
        return { target: maxScrollTop, capped: false, maxScrollTop };
      }

      const capTop = computeCapScrollTop(el, content.current, latestIdRef.current, capMarginPx);
      if (capTop === null || maxScrollTop <= capTop) {
        return { target: maxScrollTop, capped: false, maxScrollTop };
      }

      const clampedTarget = Math.min(maxScrollTop, Math.max(el.scrollTop, capTop));
      const hasOverflowBelow = maxScrollTop - clampedTarget > bottomTolerance;
      return {
        target: clampedTarget,
        capped: hasOverflowBelow,
        maxScrollTop,
      };
    },
    [capMarginPx, content],
  );

  const pinToBottom = useCallback(() => {
    cancelSmoothFollow();
    const el = viewport.current;
    if (!el || current.current !== "following") return;
    el.scrollTop = el.scrollHeight;
    lastTop.current = el.scrollTop;
    lastAppliedTopRef.current = el.scrollTop;
  }, [cancelSmoothFollow, viewport]);

  const pinToFollowTarget = useCallback(() => {
    cancelSmoothFollow();
    const el = viewport.current;
    if (!el || current.current !== "following") return;
    const { target, capped } = resolveTargetScrollTop(el);
    if (capped && latestIdRef.current) {
      cappedMessageIdRef.current = latestIdRef.current;
    }
    setStreamingCappedState(capped);
    el.scrollTop = target;
    lastTop.current = el.scrollTop;
    lastAppliedTopRef.current = el.scrollTop;
  }, [cancelSmoothFollow, resolveTargetScrollTop, setStreamingCappedState, viewport]);

  const followBottomOnResize = useCallback(() => {
    const el = viewport.current;
    if (!el || current.current !== "following") return;
    // Active explicit jump-to-bottom animation tracks live target on every rAF frame.
    if (jumpAnimatingRef.current && smoothRafRef.current !== null) return;
    // Do not catapult the clicked tool header upward when a user manually expands/collapses
    // a disclosure in a finished chat (Monoid press_stays coordination).
    if (el.dataset.disclosureAnimating && !isStreamingRef.current) {
      cancelSmoothFollow();
      return;
    }

    const canAnimate =
      isStreamingRef.current &&
      !prefersReducedMotion() &&
      (typeof document === "undefined" || !document.hidden) &&
      typeof window !== "undefined" &&
      typeof window.requestAnimationFrame === "function";

    if (!canAnimate) {
      pinToFollowTarget();
      return;
    }

    const { target, capped, maxScrollTop } = resolveTargetScrollTop(el);
    if (capped && latestIdRef.current) {
      cappedMessageIdRef.current = latestIdRef.current;
    }
    setStreamingCappedState(capped);

    const applied = lastAppliedTopRef.current;
    if (
      applied !== null &&
      el.scrollTop <= applied - UPWARD_DRAG_EPSILON_PX &&
      maxScrollTop - el.scrollTop > bottomTolerance
    ) {
      lastTop.current = el.scrollTop;
      changeMode("reading");
      return;
    }

    const gap = target - el.scrollTop;
    if (gap <= 0) {
      cancelSmoothFollow();
      lastAppliedTopRef.current = el.scrollTop;
      return;
    }
    if (gap <= SMOOTH_FOLLOW_SNAP_EPSILON_PX || gap > SMOOTH_FOLLOW_LARGE_JUMP_PX) {
      pinToFollowTarget();
      return;
    }
    if (smoothRafRef.current !== null) return;

    const stepFollow = (now: number) => {
      smoothRafRef.current = null;
      const node = viewport.current;
      if (!node || current.current !== "following") {
        smoothLastTsRef.current = 0;
        return;
      }

      const nextResolved = resolveTargetScrollTop(node);
      if (nextResolved.capped && latestIdRef.current) {
        cappedMessageIdRef.current = latestIdRef.current;
      }
      setStreamingCappedState(nextResolved.capped);

      const nextTarget = nextResolved.target;
      const prevApplied = lastAppliedTopRef.current;
      // If user dragged the scrollbar upward by even 0.5-1px since our last
      // programmatic write, abort immediately and yield control to reading mode.
      if (
        prevApplied !== null &&
        node.scrollTop <= prevApplied - UPWARD_DRAG_EPSILON_PX &&
        nextResolved.maxScrollTop - node.scrollTop > bottomTolerance
      ) {
        smoothLastTsRef.current = 0;
        lastTop.current = node.scrollTop;
        changeMode("reading");
        return;
      }

      // If reduced-motion or tab hide activates mid-glide while still following,
      // snap cleanly to the target (bottom or CapAtTop ceiling) instead of stranding a gap.
      if (prefersReducedMotion() || (typeof document !== "undefined" && document.hidden)) {
        pinToFollowTarget();
        return;
      }

      const remaining = nextTarget - node.scrollTop;
      if (remaining <= SMOOTH_FOLLOW_SNAP_EPSILON_PX || remaining > SMOOTH_FOLLOW_LARGE_JUMP_PX) {
        node.scrollTop = nextTarget;
        lastTop.current = node.scrollTop;
        lastAppliedTopRef.current = node.scrollTop;
        smoothLastTsRef.current = 0;
        return;
      }

      const dt =
        smoothLastTsRef.current > 0
          ? Math.min(MAX_SCROLL_DT_MS, Math.max(MIN_SCROLL_DT_MS, now - smoothLastTsRef.current))
          : 16.67;
      smoothLastTsRef.current = now;

      const alpha = 1 - Math.exp(-dt / SMOOTH_FOLLOW_TAU_MS);
      const delta = Math.min(remaining, Math.max(1, remaining * alpha));
      node.scrollTop = node.scrollTop + delta;
      lastTop.current = node.scrollTop;
      lastAppliedTopRef.current = node.scrollTop;

      if (nextTarget - node.scrollTop <= SMOOTH_FOLLOW_SNAP_EPSILON_PX) {
        node.scrollTop = nextTarget;
        lastTop.current = node.scrollTop;
        lastAppliedTopRef.current = node.scrollTop;
        smoothLastTsRef.current = 0;
        return;
      }
      smoothRafRef.current = window.requestAnimationFrame(stepFollow);
    };

    smoothRafRef.current = window.requestAnimationFrame(stepFollow);
  }, [
    cancelSmoothFollow,
    changeMode,
    pinToFollowTarget,
    resolveTargetScrollTop,
    setStreamingCappedState,
    viewport,
  ]);

  const syncScrollTop = useCallback(
    (nextTop: number, detach = false) => {
      cancelSmoothFollow();
      const el = viewport.current;
      if (!el) return;
      if (detach && current.current === "following") changeMode("reading");
      el.scrollTop = nextTop;
      lastTop.current = el.scrollTop;
      lastAppliedTopRef.current = current.current === "following" ? el.scrollTop : null;
    },
    [cancelSmoothFollow, viewport, changeMode],
  );

  const animateJumpToTarget = useCallback(
    (
      resolveTarget: (
        el: HTMLElement,
      ) => { target: number; capped: boolean; maxScrollTop: number },
    ) => {
      cancelSmoothFollow();
      const el = viewport.current;
      if (!el || current.current !== "following") return;

      const initial = resolveTarget(el);
      if (initial.capped && latestIdRef.current) {
        cappedMessageIdRef.current = latestIdRef.current;
      }
      setStreamingCappedState(initial.capped);

      const startTop = el.scrollTop;
      const distance = Math.abs(initial.target - startTop);
      const canAnimate =
        !prefersReducedMotion() &&
        (typeof document === "undefined" || !document.hidden) &&
        typeof window !== "undefined" &&
        typeof window.requestAnimationFrame === "function" &&
        distance > JUMP_ANIMATION_MIN_DISTANCE_PX;

      if (!canAnimate) {
        el.scrollTop = initial.target;
        lastTop.current = el.scrollTop;
        lastAppliedTopRef.current = el.scrollTop;
        return;
      }

      lastTop.current = startTop;
      lastAppliedTopRef.current = startTop;
      let startTs: number | null = null;

      const stepJump = (now: number) => {
        smoothRafRef.current = null;
        const node = viewport.current;
        if (!node || current.current !== "following") {
          jumpAnimatingRef.current = false;
          return;
        }

        const resolved = resolveTarget(node);
        if (resolved.capped && latestIdRef.current) {
          cappedMessageIdRef.current = latestIdRef.current;
        }
        setStreamingCappedState(resolved.capped);

        const prevApplied = lastAppliedTopRef.current;
        if (
          prevApplied !== null &&
          node.scrollTop <= prevApplied - UPWARD_DRAG_EPSILON_PX &&
          resolved.maxScrollTop - node.scrollTop > bottomTolerance
        ) {
          jumpAnimatingRef.current = false;
          lastTop.current = node.scrollTop;
          changeMode("reading");
          return;
        }

        if (prefersReducedMotion() || (typeof document !== "undefined" && document.hidden)) {
          jumpAnimatingRef.current = false;
          node.scrollTop = resolved.target;
          lastTop.current = node.scrollTop;
          lastAppliedTopRef.current = node.scrollTop;
          return;
        }

        if (startTs === null) startTs = now - JUMP_FIRST_FRAME_MS;
        const elapsed = Math.max(0, now - startTs);
        const t = Math.min(1, elapsed / JUMP_ANIMATION_DURATION_MS);
        const eased = 1 - (1 - t) ** 3;
        const nextTop = t >= 1 ? resolved.target : startTop + (resolved.target - startTop) * eased;

        node.scrollTop = nextTop;
        lastTop.current = node.scrollTop;
        lastAppliedTopRef.current = node.scrollTop;

        if (t >= 1 || Math.abs(resolved.target - node.scrollTop) <= 0.5) {
          node.scrollTop = resolved.target;
          lastTop.current = node.scrollTop;
          lastAppliedTopRef.current = node.scrollTop;
          jumpAnimatingRef.current = false;
          return;
        }

        smoothRafRef.current = window.requestAnimationFrame(stepJump);
      };

      jumpAnimatingRef.current = true;
      smoothRafRef.current = window.requestAnimationFrame(stepJump);
    },
    [cancelSmoothFollow, changeMode, setStreamingCappedState, viewport],
  );

  const jumpToLatest = useCallback(
    (jumpOptions?: { explicitUserJump?: boolean }) => {
      const explicitUserJump = jumpOptions?.explicitUserJump ?? true;
      navigationTarget.current = null;
      if (explicitUserJump && streamingCappedRef.current && latestIdRef.current) {
        uncappedMessageIdRef.current = latestIdRef.current;
        cappedMessageIdRef.current = null;
        setStreamingCappedState(false);
        changeMode("following");
        animateJumpToTarget((el) => {
          const maxScrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
          return { target: maxScrollTop, capped: false, maxScrollTop };
        });
        return;
      }
      if (!explicitUserJump) {
        uncappedMessageIdRef.current = null;
        cappedMessageIdRef.current = null;
        changeMode("following");
        pinToFollowTarget();
        return;
      }
      changeMode("following");
      animateJumpToTarget(resolveTargetScrollTop);
    },
    [animateJumpToTarget, changeMode, pinToFollowTarget, resolveTargetScrollTop, setStreamingCappedState],
  );

  const scrollToPosition = useCallback(
    (top: number, behavior: ScrollBehavior, historical: boolean) => {
      cancelSmoothFollow();
      const el = viewport.current;
      if (!el) return;
      const distance = el.scrollHeight - el.clientHeight - top;
      const nextMode = !historical && distance <= bottomTolerance ? "following" : "reading";
      changeMode(nextMode);
      navigationTarget.current = top;
      el.scrollTo({ top, behavior });
      lastTop.current = el.scrollTop;
      lastAppliedTopRef.current = nextMode === "following" ? el.scrollTop : null;
    },
    [cancelSmoothFollow, viewport, changeMode],
  );

  const onWheel = (event: WheelEvent<HTMLDivElement>) => {
    const el = event.currentTarget;
    if (event.ctrlKey || event.deltaY === 0 || el.scrollHeight <= el.clientHeight) return;
    if (navigationTarget.current !== null) {
      navigationTarget.current = null;
      el.scrollTo({ top: el.scrollTop, behavior: "instant" });
    }
    if (event.deltaY < 0) {
      cancelSmoothFollow();
      if (current.current === "following") changeMode("reading");
      return;
    }
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? el.clientHeight : 1;
    const remaining = el.scrollHeight - el.clientHeight - el.scrollTop - event.deltaY * unit;
    if (readingHistory) return;
    // User manually scrolling down to the foot while an assistant reply streams explicitly opts back into foot-following,
    // even if they had previously scrolled up into `reading` mode (which cleared `streamingCappedRef`).
    if (remaining <= downwardTolerance) {
      if (isStreamingRef.current && latestRoleRef.current === "assistant" && latestIdRef.current) {
        uncappedMessageIdRef.current = latestIdRef.current;
        cappedMessageIdRef.current = null;
        setStreamingCappedState(false);
      }
      if (current.current !== "following") {
        // Only re-enter follow mode — never snap `el.scrollTop = el.scrollHeight`
        // during wheel/scroll so native inertia glides cleanly to the bottom.
        changeMode("following");
      }
    }
  };

  const onScroll = () => {
    const el = viewport.current;
    if (!el) return;
    const top = el.scrollTop;
    const movement = top - lastTop.current;
    lastTop.current = top;
    if (navigationTarget.current !== null) {
      if (Math.abs(top - navigationTarget.current) <= 2) navigationTarget.current = null;
      return;
    }
    const distance = Math.max(0, el.scrollHeight - el.clientHeight - top);
    const applied = lastAppliedTopRef.current;
    const movedUpFromApplied =
      applied !== null && top <= applied - UPWARD_DRAG_EPSILON_PX;
    if ((movement <= -UPWARD_DRAG_EPSILON_PX || movedUpFromApplied) && distance > bottomTolerance) {
      cancelSmoothFollow();
      if (!readingHistory && current.current === "following") {
        changeMode("reading");
      }
      return;
    }
    if (readingHistory) return;
    if (
      movement > 0 &&
      distance <= downwardTolerance &&
      isStreamingRef.current &&
      latestRoleRef.current === "assistant" &&
      latestIdRef.current
    ) {
      uncappedMessageIdRef.current = latestIdRef.current;
      cappedMessageIdRef.current = null;
      setStreamingCappedState(false);
    }
    const next = modeAfterScroll(current.current, distance, movement);
    changeMode(next);
  };

  // Reset CapAtTop tracking when a new message arrives; user-sent messages always ToFoot.
  useLayout(() => {
    if (suspended) return;
    if (latest?.id !== prevLatestIdRef.current) {
      prevLatestIdRef.current = latest?.id;
      cappedMessageIdRef.current = null;
      uncappedMessageIdRef.current = null;
      setStreamingCappedState(false);
      if (latest?.role === "user" && !readingHistory) {
        changeMode("following");
        pinToBottom();
      }
    }
  }, [changeMode, latest?.id, latest?.role, pinToBottom, readingHistory, setStreamingCappedState, suspended]);

  // Only a changed message marks new content. Resizing a window or wrapping text does not.
  const lastBlock = latest?.blocks?.at(-1);
  const blockDetail =
    lastBlock?.type === "tool"
      ? lastBlock.tool.status
      : lastBlock && "text" in lastBlock
        ? lastBlock.text
        : undefined;
  useLayout(() => {
    if (suspended) return;
    if (current.current === "reading" && !readingHistory) changeMode("unread");
  }, [
    changeMode,
    latest?.id,
    latest?.text,
    latest?.reasoning,
    latest?.images?.length,
    latest?.blocks?.length,
    blockDetail,
    latest?.status,
    readingHistory,
    suspended,
  ]);

  // Whenever streaming ends while following:
  // - If CapAtTop held the viewport at the opening paragraphs of a long reply, stay put
  //   (switch cleanly to reading mode so the opening paragraphs are NEVER yanked off-screen).
  // - Otherwise snap unconditionally to exact bottom so zero trailing gap remains.
  useEffect(() => {
    const wasStreaming = wasStreamingRef.current;
    wasStreamingRef.current = isStreaming;
    if (
      wasStreaming &&
      !isStreaming &&
      current.current === "following" &&
      !readingHistory &&
      !suspended
    ) {
      if (cappedMessageIdRef.current && cappedMessageIdRef.current === latest?.id) {
        cappedMessageIdRef.current = null;
        setStreamingCappedState(false);
        changeMode("reading");
        return;
      }
      setStreamingCappedState(false);
      pinToBottom();
    }
  }, [changeMode, isStreaming, latest?.id, pinToBottom, readingHistory, setStreamingCappedState, suspended]);

  useLayout(() => {
    const el = viewport.current;
    const list = content.current;
    if (!el || !list || readingHistory || suspended) {
      cancelSmoothFollow();
      return;
    }
    if (!skipInitialPinRef.current) {
      pinToFollowTarget();
    }

    const handleTouchStart = () => {
      if (smoothRafRef.current !== null) cancelSmoothFollow();
    };
    const handlePointerDown = (event: PointerEvent) => {
      if (smoothRafRef.current === null) return;
      if (event.pointerType === "touch") {
        cancelSmoothFollow();
        return;
      }
      // Clicking directly on the viewport's scrollbar gutter cancels damped rAF
      // immediately so dragging the thumb upward never fights a pending frame.
      if (event.target === el) {
        const rect = el.getBoundingClientRect();
        if (event.clientX >= rect.left + el.clientWidth) {
          cancelSmoothFollow();
        }
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === "ArrowUp" ||
        event.key === "PageUp" ||
        event.key === "Home"
      ) {
        cancelSmoothFollow();
        if (
          (event.key === "PageUp" || event.key === "Home") &&
          el.scrollHeight > el.clientHeight &&
          current.current === "following"
        ) {
          changeMode("reading");
        }
      }
    };
    const handleSnapOnPolicyChange = () => {
      if (
        current.current === "following" &&
        (prefersReducedMotion() || (typeof document !== "undefined" && document.hidden))
      ) {
        pinToFollowTarget();
      }
    };

    el.addEventListener("touchstart", handleTouchStart, { passive: true });
    el.addEventListener("pointerdown", handlePointerDown, { passive: true });
    el.addEventListener("keydown", handleKeyDown);
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleSnapOnPolicyChange);
    }

    let mediaQuery: MediaQueryList | null = null;
    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      try {
        mediaQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
        mediaQuery.addEventListener?.("change", handleSnapOnPolicyChange);
      } catch {
        mediaQuery = null;
      }
    }

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(followBottomOnResize);
      try {
        observer.observe(list, { box: "border-box" });
      } catch {
        observer.observe(list);
      }
      observer.observe(el);
    }

    return () => {
      cancelSmoothFollow();
      observer?.disconnect();
      el.removeEventListener("touchstart", handleTouchStart);
      el.removeEventListener("pointerdown", handlePointerDown);
      el.removeEventListener("keydown", handleKeyDown);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleSnapOnPolicyChange);
      }
      mediaQuery?.removeEventListener?.("change", handleSnapOnPolicyChange);
    };
  }, [
    cancelSmoothFollow,
    changeMode,
    content,
    followBottomOnResize,
    viewport,
    pinToFollowTarget,
    readingHistory,
    suspended,
  ]);

  return {
    mode,
    followRole,
    streamingCapped,
    current,
    navigationTarget,
    pinToBottom,
    pinToFollowTarget,
    jumpToLatest,
    scrollToPosition,
    syncScrollTop,
    onScroll,
    onWheel,
  };
}
