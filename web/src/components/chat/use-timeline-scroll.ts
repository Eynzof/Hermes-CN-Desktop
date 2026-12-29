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

type ScrollMode = "following" | "reading" | "unread";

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
) {
  const [mode, setMode] = useState<ScrollMode>("following");
  const current = useRef<ScrollMode>("following");
  const lastTop = useRef(0);
  const lastAppliedTopRef = useRef<number | null>(null);
  const navigationTarget = useRef<number | null>(null);
  const isStreaming = latest?.status === "streaming";
  const isStreamingRef = useRef(isStreaming);
  isStreamingRef.current = isStreaming;
  const smoothRafRef = useRef<number | null>(null);
  const smoothLastTsRef = useRef(0);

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
  }, []);

  const changeMode = useCallback(
    (next: ScrollMode) => {
      if (next !== "following") {
        cancelSmoothFollow();
        lastAppliedTopRef.current = null;
      }
      if (next === current.current) return;
      current.current = next;
      setMode(next);
    },
    [cancelSmoothFollow],
  );

  const pinToBottom = useCallback(() => {
    cancelSmoothFollow();
    const el = viewport.current;
    if (!el || current.current !== "following") return;
    el.scrollTop = el.scrollHeight;
    lastTop.current = el.scrollTop;
    lastAppliedTopRef.current = el.scrollTop;
  }, [cancelSmoothFollow, viewport]);

  const followBottomOnResize = useCallback(() => {
    const el = viewport.current;
    if (!el || current.current !== "following") return;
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
      pinToBottom();
      return;
    }

    const target = Math.max(0, el.scrollHeight - el.clientHeight);
    const applied = lastAppliedTopRef.current;
    if (
      applied !== null &&
      el.scrollTop <= applied - UPWARD_DRAG_EPSILON_PX &&
      target - el.scrollTop > bottomTolerance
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
      pinToBottom();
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

      const nextTarget = Math.max(0, node.scrollHeight - node.clientHeight);
      const prevApplied = lastAppliedTopRef.current;
      // If user dragged the scrollbar upward by even 0.5-1px since our last
      // programmatic write, abort immediately and yield control to reading mode.
      if (
        prevApplied !== null &&
        node.scrollTop <= prevApplied - UPWARD_DRAG_EPSILON_PX &&
        nextTarget - node.scrollTop > bottomTolerance
      ) {
        smoothLastTsRef.current = 0;
        lastTop.current = node.scrollTop;
        changeMode("reading");
        return;
      }

      // If reduced-motion or tab hide activates mid-glide while still following,
      // snap cleanly to the exact bottom instead of stranding a partial gap.
      if (prefersReducedMotion() || (typeof document !== "undefined" && document.hidden)) {
        pinToBottom();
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
  }, [cancelSmoothFollow, changeMode, pinToBottom, viewport]);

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

  const jumpToLatest = useCallback(() => {
    navigationTarget.current = null;
    changeMode("following");
    pinToBottom();
  }, [changeMode, pinToBottom]);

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
    if (readingHistory || current.current === "following") return;
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? el.clientHeight : 1;
    const remaining = el.scrollHeight - el.clientHeight - el.scrollTop - event.deltaY * unit;
    // Only re-enter follow mode — never snap `el.scrollTop = el.scrollHeight`
    // during wheel/scroll so native inertia (or discrete wheel smoothing) glides
    // cleanly to the bottom without an abrupt jump.
    if (remaining <= downwardTolerance) changeMode("following");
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
    const next = modeAfterScroll(current.current, distance, movement);
    changeMode(next);
  };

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

  // Whenever streaming ends while following (regardless of whether a rAF frame
  // is currently pending), snap unconditionally so zero trailing gap remains.
  useEffect(() => {
    if (
      latest?.status !== "streaming" &&
      current.current === "following" &&
      !readingHistory &&
      !suspended
    ) {
      pinToBottom();
    }
  }, [latest?.status, pinToBottom, readingHistory, suspended]);

  useLayout(() => {
    const el = viewport.current;
    const list = content.current;
    if (!el || !list || readingHistory || suspended) {
      cancelSmoothFollow();
      return;
    }
    pinToBottom();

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
        pinToBottom();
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
    pinToBottom,
    readingHistory,
    suspended,
  ]);

  return {
    mode,
    current,
    navigationTarget,
    pinToBottom,
    jumpToLatest,
    scrollToPosition,
    syncScrollTop,
    onScroll,
    onWheel,
  };
}
