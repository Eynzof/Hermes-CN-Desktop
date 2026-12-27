import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

export const TIMELINE_BOTTOM_INSET_VAR = "--h-timeline-bottom-inset";

const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

export interface UseComposerBottomInsetOptions {
  /** Called synchronously whenever the measured composer dock height changes. */
  onInsetChange?: (heightPx: number) => void;
}

/**
 * Measure the untransformed layout height of a floating composer dock in whole
 * pixels. Prefers `ResizeObserverEntry.borderBoxSize` and `offsetHeight` so
 * GPU landing transforms never skew the reported inset.
 */
export function measureComposerDockHeight(
  el: HTMLElement | null,
  entry?: ResizeObserverEntry,
): number {
  const borderBoxSize = entry?.borderBoxSize;
  const firstBox = Array.isArray(borderBoxSize)
    ? borderBoxSize[0]
    : (borderBoxSize as ResizeObserverSize | undefined);
  const blockSize = firstBox?.blockSize;
  if (typeof blockSize === "number" && Number.isFinite(blockSize) && blockSize > 0) {
    return Math.ceil(blockSize);
  }
  if (!el) return 0;
  const offset = el.offsetHeight;
  if (typeof offset === "number" && Number.isFinite(offset) && offset > 0) {
    return Math.ceil(offset);
  }
  const rectHeight = el.getBoundingClientRect?.().height ?? 0;
  return Number.isFinite(rectHeight) && rectHeight > 0 ? Math.ceil(rectHeight) : 0;
}

/**
 * Observe a floating bottom composer dock with `ResizeObserver` and sync its
 * live height into `--h-timeline-bottom-inset` on `targetRef` without React
 * re-renders. Consumers (timeline bottom padding, `scroll-padding-bottom`, and
 * floating bottom-right controls) stay automatically clear of the composer as
 * it grows for multiline input, attachment trays, or queued prompt banners.
 */
export function useComposerBottomInset(
  targetRef: RefObject<HTMLElement | null>,
  dockRef: RefObject<HTMLElement | null>,
  options?: UseComposerBottomInsetOptions,
): void {
  const onInsetChangeRef = useRef(options?.onInsetChange);
  onInsetChangeRef.current = options?.onInsetChange;

  useIsomorphicLayoutEffect(() => {
    const target = targetRef.current;
    const dock = dockRef.current;
    if (!target || !dock) return;

    let lastApplied: number | null = null;

    const applyHeight = (height: number) => {
      // Preserve the CSS default fallback in non-layout environments (e.g. jsdom)
      // when nothing has measured a positive dock height yet.
      if (height <= 0 && lastApplied === null) return;
      if (height === lastApplied) return;
      lastApplied = height;
      target.style.setProperty(TIMELINE_BOTTOM_INSET_VAR, `${height}px`);
      onInsetChangeRef.current?.(height);
    };

    applyHeight(measureComposerDockHeight(dock));

    if (typeof ResizeObserver === "undefined") {
      return () => {
        target.style.removeProperty(TIMELINE_BOTTOM_INSET_VAR);
      };
    }

    const observer = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      applyHeight(measureComposerDockHeight(dock, entry));
    });
    try {
      observer.observe(dock, { box: "border-box" });
    } catch {
      observer.observe(dock);
    }

    return () => {
      observer.disconnect();
      target.style.removeProperty(TIMELINE_BOTTOM_INSET_VAR);
    };
  }, [targetRef, dockRef]);
}
