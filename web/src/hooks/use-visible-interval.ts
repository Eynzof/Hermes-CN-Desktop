import { useEffect, useRef } from "react";
import { isAppVisible, subscribeAppVisibility } from "@/lib/app-visibility";

/**
 * setInterval that only ticks while the window is on screen (P0-6).
 *
 * `delayMs = null` disables it. With `catchUpOnVisible`, the callback also
 * runs once as soon as the window comes back, so the view is fresh without
 * waiting for the next tick.
 */
export function useVisibleInterval(
  callback: () => void,
  delayMs: number | null,
  { catchUpOnVisible = false }: { catchUpOnVisible?: boolean } = {},
): void {
  const saved = useRef(callback);
  useEffect(() => {
    saved.current = callback;
  }, [callback]);

  useEffect(() => {
    if (delayMs == null) return;
    let timer: number | null = null;
    const start = () => {
      if (timer === null) timer = window.setInterval(() => saved.current(), delayMs);
    };
    const stop = () => {
      if (timer !== null) window.clearInterval(timer);
      timer = null;
    };
    if (isAppVisible()) start();
    const unsubscribe = subscribeAppVisibility((visible) => {
      if (!visible) {
        stop();
        return;
      }
      if (catchUpOnVisible) saved.current();
      start();
    });
    return () => {
      unsubscribe();
      stop();
    };
  }, [delayMs, catchUpOnVisible]);
}
