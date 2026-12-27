import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RefObject, WheelEvent } from "react";
import type { ChatMessage } from "./chat-types";

const useLayout = typeof window === "undefined" ? useEffect : useLayoutEffect;
const bottomTolerance = 8;
const downwardTolerance = 120;

type ScrollMode = "following" | "reading" | "unread";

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

  const changeMode = useCallback((next: ScrollMode) => {
    if (next === current.current) return;
    current.current = next;
    setMode(next);
  }, []);

  const pinToBottom = useCallback(() => {
    const el = viewport.current;
    if (!el || current.current !== "following") return;
    el.scrollTop = el.scrollHeight;
    lastTop.current = el.scrollTop;
  }, [viewport]);

  const syncScrollTop = useCallback((nextTop: number, detach = false) => {
    const el = viewport.current;
    if (!el) return;
    if (detach && current.current === "following") changeMode("reading");
    el.scrollTop = nextTop;
    lastTop.current = el.scrollTop;
  }, [viewport, changeMode]);

  const jumpToLatest = useCallback(() => {
    navigationTarget.current = null;
    changeMode("following");
    pinToBottom();
  }, [changeMode, pinToBottom]);

  const scrollToPosition = useCallback((top: number, behavior: ScrollBehavior, historical: boolean) => {
    const el = viewport.current;
    if (!el) return;
    const distance = el.scrollHeight - el.clientHeight - top;
    changeMode(!historical && distance <= bottomTolerance ? "following" : "reading");
    navigationTarget.current = top;
    el.scrollTo({ top, behavior });
    lastTop.current = el.scrollTop;
  }, [viewport, changeMode]);

  const onWheel = (event: WheelEvent<HTMLDivElement>) => {
    const el = event.currentTarget;
    if (event.ctrlKey || event.deltaY === 0 || el.scrollHeight <= el.clientHeight) return;
    if (navigationTarget.current !== null) {
      navigationTarget.current = null;
      el.scrollTo({ top: el.scrollTop, behavior: "instant" });
    }
    if (event.deltaY < 0) {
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

  useLayout(() => {
    const el = viewport.current;
    const list = content.current;
    if (!el || !list || readingHistory || suspended) return;
    pinToBottom();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(pinToBottom);
    try {
      observer.observe(list, { box: "border-box" });
    } catch {
      observer.observe(list);
    }
    observer.observe(el);
    return () => observer.disconnect();
  }, [content, viewport, pinToBottom, readingHistory, suspended]);

  return { mode, current, navigationTarget, pinToBottom, jumpToLatest, scrollToPosition, syncScrollTop, onScroll, onWheel };
}
