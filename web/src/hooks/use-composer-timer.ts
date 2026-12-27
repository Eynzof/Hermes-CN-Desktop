import { useEffect, useState, type RefObject } from "react";
import { formatElapsedTimer } from "@/lib/format";

export function useComposerTimer(runtimeIsBusy: boolean, turnStartedAt: number | undefined) {
  const [elapsedMs, setElapsedMs] = useState(0);

  useEffect(() => {
    if (!runtimeIsBusy || !turnStartedAt) {
      setElapsedMs(0);
      return;
    }

    setElapsedMs(Date.now() - turnStartedAt);
    const timer = window.setInterval(() => {
      setElapsedMs(Date.now() - (turnStartedAt ?? Date.now()));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [runtimeIsBusy, turnStartedAt]);

  return elapsedMs;
}

/**
 * Update a textarea's loading placeholder at 1Hz directly on the DOM node so
 * neither DetailRoute nor GooseComposer re-renders once per second during turns.
 */
export function useLiveLoadingPlaceholder(
  textareaRef: RefObject<HTMLTextAreaElement | null>,
  active: boolean,
  prefix: string | undefined,
  turnStartedAt: number | undefined,
): void {
  useEffect(() => {
    if (!active || !prefix || !turnStartedAt) return;
    const sync = () => {
      const el = textareaRef.current;
      if (!el) return;
      el.placeholder = `${prefix} · ${formatElapsedTimer(Math.max(0, Date.now() - turnStartedAt))}`;
    };
    sync();
    const timer = window.setInterval(sync, 1000);
    return () => window.clearInterval(timer);
  }, [active, prefix, textareaRef, turnStartedAt]);
}
