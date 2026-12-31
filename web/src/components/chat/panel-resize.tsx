// 右侧面板（子Agent 监视 / 预览）的左缘拖宽控件。
//
// 交互与视觉对齐预览面板内部的目录/内容竖直分割条（file-preview-tab 的
// splitter）：8px 条 + 圆角 grip、hover 变 accent；这里旋转 90° 做水平
// 拖宽。当调用方传入 `storageKey` 时，宽度会持久化至 `localStorage`。
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

import s from "./panel-resize.module.css";

export const DEFAULT_MIN_PANEL_WIDTH = 320;
export const PREVIEW_RAIL_WIDTH_STORAGE_KEY = "hermes:preview-rail:width";

export type WidthPreviewPhase = "start" | "move" | "commit" | "cancel";

export interface UsePanelWidthOptions {
  /** Opt in to imperative drag feedback. React state changes only on release. */
  onPreviewWidth?: (width: number, phase: WidthPreviewPhase) => void;
  /** Optional localStorage key to persist the panel width across sessions. */
  storageKey?: string;
  /**
   * Optional absolute upper bound used when reading persisted width on mount so
   * opening on a narrow window never truncates the user's saved Split preference.
   */
  storedMax?: number;
}

function clampWidth(value: number, min: number, max: number): number {
  const safeMax = Math.max(min, max);
  return Math.max(min, Math.min(value, safeMax));
}

function readStoredPanelWidth(
  storageKey: string | undefined,
  min: number,
  max: number,
): number | null {
  if (!storageKey || typeof window === "undefined") return null;
  try {
    const raw = window.localStorage?.getItem(storageKey);
    if (!raw) return null;
    const parsed = Number.parseFloat(raw);
    if (!Number.isFinite(parsed) || parsed <= 0) return null;
    return Math.round(clampWidth(parsed, min, max));
  } catch {
    return null;
  }
}

function writeStoredPanelWidth(storageKey: string | undefined, width: number): void {
  if (!storageKey || typeof window === "undefined") return;
  try {
    window.localStorage?.setItem(storageKey, String(Math.round(width)));
  } catch {
    // Ignore quota or privacy-mode storage errors.
  }
}

function clearStoredPanelWidth(storageKey: string | undefined): void {
  if (!storageKey || typeof window === "undefined") return;
  try {
    window.localStorage?.removeItem(storageKey);
  } catch {
    // Ignore quota or privacy-mode storage errors.
  }
}

/** 右侧面板拖宽：向左拖增宽（dx 取 startX - clientX），夹在 [min, max]，按 rAF 合帧避免 120Hz+ 指针事件触发全树回流。 */
export function usePanelWidth(
  defaultWidth: number,
  min: number = DEFAULT_MIN_PANEL_WIDTH,
  max: number = 840,
  options?: UsePanelWidthOptions,
) {
  const storageKey = options?.storageKey;
  const onPreviewWidth = options?.onPreviewWidth;
  const storedUpperBound = options?.storedMax ?? max;
  const initialStored = useRef<number | null | undefined>(undefined);
  if (initialStored.current === undefined) {
    initialStored.current = readStoredPanelWidth(storageKey, min, storedUpperBound);
  }

  const [width, setWidth] = useState<number>(() =>
    initialStored.current !== null && initialStored.current !== undefined
      ? initialStored.current
      : clampWidth(defaultWidth, min, storedUpperBound),
  );
  const [hasPersistedWidth, setHasPersistedWidth] = useState<boolean>(
    () => initialStored.current !== null && initialStored.current !== undefined,
  );
  const [hasUserWidth, setHasUserWidth] = useState<boolean>(
    () => initialStored.current !== null && initialStored.current !== undefined,
  );
  const [resizing, setResizing] = useState(false);
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => () => {
    cleanupRef.current?.();
  }, []);

  const onResizeStart = useCallback(
    (event: ReactPointerEvent, startWidthOverride?: number, maxOverride?: number) => {
      event.preventDefault();
      cleanupRef.current?.();
      const effectiveMax =
        typeof maxOverride === "number" && Number.isFinite(maxOverride) ? maxOverride : max;
      const startX = event.clientX;
      const prevWidth = width;
      const prevHasUserWidth = hasUserWidth;
      const startWidth =
        typeof startWidthOverride === "number" && Number.isFinite(startWidthOverride)
          ? clampWidth(startWidthOverride, min, effectiveMax)
          : clampWidth(width, min, effectiveMax);
      const handle = event.currentTarget;
      const pointerId = event.pointerId;
      let pendingWidth = startWidth;
      let moved = false;
      let rafId = 0;
      if (onPreviewWidth) {
        handle.setAttribute("data-resizing", "true");
        onPreviewWidth(startWidth, "start");
      } else {
        setResizing(true);
        if (startWidth !== width) setWidth(startWidth);
      }

      const paint = () => {
        rafId = 0;
        if (onPreviewWidth) onPreviewWidth(pendingWidth, "move");
        else setWidth((prev) => (prev === pendingWidth ? prev : pendingWidth));
      };

      const onMove = (move: globalThis.PointerEvent) => {
        if (move.pointerId !== pointerId) return;
        if (!moved && Math.abs(startX - move.clientX) < 1) return;
        moved = true;
        pendingWidth = clampWidth(startWidth + (startX - move.clientX), min, effectiveMax);
        if (!onPreviewWidth) setHasUserWidth(true);
        if (typeof window.requestAnimationFrame !== "function") {
          paint();
          return;
        }
        if (!rafId) {
          rafId = window.requestAnimationFrame(paint);
        }
      };

      const finish = (flush: boolean, resetState = true) => {
        if (rafId) {
          window.cancelAnimationFrame(rafId);
          rafId = 0;
        }
        if (onPreviewWidth) {
          handle.removeAttribute("data-resizing");
          // A click must not pin a dynamic default or exit wide mode.
          if (flush && moved) {
            pendingWidth = Math.round(pendingWidth);
            onPreviewWidth(pendingWidth, "commit");
          } else {
            onPreviewWidth(startWidth, "cancel");
          }
        }
        if (flush && (moved || !onPreviewWidth)) {
          setWidth(pendingWidth);
          if (moved || prevHasUserWidth) {
            setHasUserWidth(true);
            if (storageKey) {
              writeStoredPanelWidth(storageKey, pendingWidth);
              setHasPersistedWidth(true);
            }
          }
        } else if (resetState && !onPreviewWidth) {
          setWidth(prevWidth);
          setHasUserWidth(prevHasUserWidth);
        }
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
        window.removeEventListener("blur", onCancel);
        cleanupRef.current = null;
        if (resetState && !onPreviewWidth) setResizing(false);
      };
      const onUp = (up: globalThis.PointerEvent) => {
        if (up.pointerId === pointerId) finish(true);
      };
      const onCancel = (cancel: Event) => {
        if (!("pointerId" in cancel) || cancel.pointerId === pointerId) finish(false);
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
      window.addEventListener("blur", onCancel);
      cleanupRef.current = () => finish(false, false);
    },
    [hasUserWidth, max, min, onPreviewWidth, storageKey, width],
  );

  const cancelResize = useCallback(() => cleanupRef.current?.(), []);
  const resetWidth = useCallback(() => {
    cleanupRef.current?.();
    clearStoredPanelWidth(storageKey);
    setHasPersistedWidth(false);
    setHasUserWidth(false);
    setWidth(clampWidth(defaultWidth, min, storedUpperBound));
    setResizing(false);
  }, [defaultWidth, min, storageKey, storedUpperBound]);

  return {
    width,
    preferredWidth: hasUserWidth ? width : null,
    resizing,
    hasPersistedWidth,
    onResizeStart,
    cancelResize,
    resetWidth,
  };
}

/** 面板左缘的隐形拖宽热区；宿主需 position: relative，热区居中跨左缘分隔线，仅在悬停或拖拽时轻柔高亮。 */
export function PanelResizeHandle({
  ariaLabel,
  resizing = false,
  onPointerDown,
}: {
  ariaLabel: string;
  resizing?: boolean;
  onPointerDown: (event: ReactPointerEvent) => void;
}) {
  return (
    <div
      className={s.handle}
      role="separator"
      aria-orientation="vertical"
      aria-label={ariaLabel}
      data-resizing={resizing ? "true" : undefined}
      onPointerDown={onPointerDown}
    />
  );
}
