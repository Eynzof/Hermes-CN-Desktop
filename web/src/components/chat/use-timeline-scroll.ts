import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RefObject, WheelEvent } from "react";
import type { ChatMessage } from "./chat-types";

const useLayout = typeof window === "undefined" ? useEffect : useLayoutEffect;
const bottomTolerance = 8;
const downwardTolerance = 120;
const SMOOTH_FOLLOW_SNAP_EPSILON_PX = 1.5;
const SMOOTH_FOLLOW_LARGE_JUMP_PX = 400;
const SMOOTH_FOLLOW_TAU_MS = 45;
const MIN_SCROLL_DT_MS = 4;
const MAX_SCROLL_DT_MS = 50;

type ScrollMode = "following" | "reading" | "unread";

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

export function modeAfterScroll(mode: ScrollMode, distance: number, movement: number): ScrollMode {
  if (movement < -1 && distance > bottomTolerance) {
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
  const navigationTarget = useRef<number | null>(null);
  const isStreamingRef = useRef(latest?.status === "streaming");
  isStreamingRef.current = latest?.status === "streaming";
  const smoothRafRef = useRef<number | null>(null);
  const smoothLastTsRef = useRef(0);

  const cancelSmoothFollow = useCallback(() => {
    if (smoothRafRef.current !== null && typeof window !== "undefined") {
      window.cancelAnimationFrame(smoothRafRef.current);
      smoothRafRef.current = null;
    }
    smoothLastTsRef.current = 0;
  }, []);

  const changeMode = useCallback((next: ScrollMode) => {
    if (next !== "following") cancelSmoothFollow();
    if (next === current.current) return;
    current.current = next;
    setMode(next);
  }, [cancelSmoothFollow]);

  const pinToBottom = useCallback(() => {
    cancelSmoothFollow();
    const el = viewport.current;
    if (!el || current.current !== "following") return;
    el.scrollTop = el.scrollHeight;
    lastTop.current = el.scrollTop;
  }, [cancelSmoothFollow, viewport]);

  const followBottomOnResize = useCallback(() => {
    const el = viewport.current;
    if (!el || current.current !== "following") return;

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
    const gap = target - el.scrollTop;
    if (gap <= 0) {
      cancelSmoothFollow();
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
      if (
        !node ||
        current.current !== "following" ||
        prefersReducedMotion() ||
        (typeof document !== "undefined" && document.hidden)
      ) {
        smoothLastTsRef.current = 0;
        return;
      }

      const nextTarget = Math.max(0, node.scrollHeight - node.clientHeight);
      const remaining = nextTarget - node.scrollTop;
      if (remaining <= SMOOTH_FOLLOW_SNAP_EPSILON_PX || remaining > SMOOTH_FOLLOW_LARGE_JUMP_PX) {
        node.scrollTop = nextTarget;
        lastTop.current = node.scrollTop;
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

      if (nextTarget - node.scrollTop <= SMOOTH_FOLLOW_SNAP_EPSILON_PX) {
        node.scrollTop = nextTarget;
        lastTop.current = node.scrollTop;
        smoothLastTsRef.current = 0;
        return;
      }
      smoothRafRef.current = window.requestAnimationFrame(stepFollow);
    };

    smoothRafRef.current = window.requestAnimationFrame(stepFollow);
  }, [cancelSmoothFollow, pinToBottom, viewport]);

  const syncScrollTop = useCallback((nextTop: number, detach = false) => {
    cancelSmoothFollow();
    const el = viewport.current;
    if (!el) return;
    if (detach && current.current === "following") changeMode("reading");
    el.scrollTop = nextTop;
    lastTop.current = el.scrollTop;
  }, [cancelSmoothFollow, viewport, changeMode]);

  const jumpToLatest = useCallback(() => {
    navigationTarget.current = null;
    changeMode("following");
    pinToBottom();
  }, [changeMode, pinToBottom]);

  const scrollToPosition = useCallback((top: number, behavior: ScrollBehavior, historical: boolean) => {
    cancelSmoothFollow();
    const el = viewport.current;
    if (!el) return;
    const distance = el.scrollHeight - el.clientHeight - top;
    changeMode(!historical && distance <= bottomTolerance ? "following" : "reading");
    navigationTarget.current = top;
    el.scrollTo({ top, behavior });
    lastTop.current = el.scrollTop;
  }, [cancelSmoothFollow, viewport, changeMode]);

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
    if (movement < -1) {
      cancelSmoothFollow();
    }
    if (navigationTarget.current !== null) {
      if (Math.abs(top - navigationTarget.current) <= 2) navigationTarget.current = null;
      return;
    }
    if (readingHistory) return;
    const distance = el.scrollHeight - el.clientHeight - top;
    const next = modeAfterScroll(current.current, distance, movement);
    changeMode(next);
  };

  // Only a changed message marks new content. Resizing a window or wrapping text does not.
  const lastBlock = latest?.blocks?.at(-1);
  const blockDetail = lastBlock?.type === "tool" ? lastBlock.tool.status
    : lastBlock && "text" in lastBlock ? lastBlock.text : undefined;
  useLayout(() => {
    if (suspended) return;
    if (current.current === "reading" && !readingHistory) changeMode("unread");
  }, [changeMode, latest?.id, latest?.text, latest?.reasoning, latest?.images?.length,
    latest?.blocks?.length, blockDetail, latest?.status, readingHistory, suspended]);

  // If streaming ends while a damped catch-up frame is still in flight, finish
  // cleanly on the exact bottom pixel with zero trailing gap.
  useEffect(() => {
    if (latest?.status !== "streaming" && smoothRafRef.current !== null && current.current === "following") {
      pinToBottom();
    }
  }, [latest?.status, pinToBottom]);

  useLayout(() => {
    const el = viewport.current;
    const list = content.current;
    if (!el || !list || readingHistory || suspended) {
      cancelSmoothFollow();
      return;
    }
    pinToBottom();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(followBottomOnResize);
    try {
      observer.observe(list, { box: "border-box" });
    } catch {
      observer.observe(list);
    }
    observer.observe(el);
    return () => {
      cancelSmoothFollow();
      observer.disconnect();
    };
  }, [cancelSmoothFollow, content, followBottomOnResize, viewport, pinToBottom, readingHistory, suspended]);

  return { mode, current, navigationTarget, pinToBottom, jumpToLatest, scrollToPosition, syncScrollTop, onScroll, onWheel };
}
