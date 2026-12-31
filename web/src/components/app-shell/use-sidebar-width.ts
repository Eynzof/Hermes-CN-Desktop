import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";

export const WORKBENCH_SIDEBAR_PANE_WIDTH_KEY = "hermes.workbench.sidebar-pane-width.v1";

export const WORKBENCH_RAIL_WIDTH = 72;
export const DEFAULT_WORKBENCH_PANE_WIDTH = 320;
export const MIN_WORKBENCH_PANE_WIDTH = 240;
export const MAX_WORKBENCH_PANE_WIDTH = 460;
export const MIN_MAIN_CANVAS_WIDTH = 480;
export const DEFAULT_WORKBENCH_SIDEBAR_WIDTH =
  WORKBENCH_RAIL_WIDTH + DEFAULT_WORKBENCH_PANE_WIDTH;

export function getMaxWorkbenchPaneWidth(viewportWidth?: number): number {
  if (typeof viewportWidth !== "number" || !Number.isFinite(viewportWidth) || viewportWidth <= 0) {
    return MAX_WORKBENCH_PANE_WIDTH;
  }
  const viewportCap = Math.floor(viewportWidth - MIN_MAIN_CANVAS_WIDTH - WORKBENCH_RAIL_WIDTH);
  return Math.max(MIN_WORKBENCH_PANE_WIDTH, Math.min(MAX_WORKBENCH_PANE_WIDTH, viewportCap));
}

export function clampWorkbenchPaneWidth(paneWidth: number, viewportWidth?: number): number {
  const maxWidth = getMaxWorkbenchPaneWidth(viewportWidth);
  if (!Number.isFinite(paneWidth)) {
    return Math.min(DEFAULT_WORKBENCH_PANE_WIDTH, maxWidth);
  }
  const rounded = Math.round(paneWidth);
  return Math.max(MIN_WORKBENCH_PANE_WIDTH, Math.min(rounded, maxWidth));
}

export function readStoredWorkbenchPaneWidth(): number {
  if (typeof window === "undefined") return DEFAULT_WORKBENCH_PANE_WIDTH;
  try {
    const raw = window.localStorage.getItem(WORKBENCH_SIDEBAR_PANE_WIDTH_KEY);
    if (raw === null || raw.trim() === "") return DEFAULT_WORKBENCH_PANE_WIDTH;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return DEFAULT_WORKBENCH_PANE_WIDTH;
    return clampWorkbenchPaneWidth(parsed);
  } catch {
    return DEFAULT_WORKBENCH_PANE_WIDTH;
  }
}

export function writeStoredWorkbenchPaneWidth(paneWidth: number): number {
  const clamped = clampWorkbenchPaneWidth(paneWidth);
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(WORKBENCH_SIDEBAR_PANE_WIDTH_KEY, String(clamped));
    } catch {}
  }
  return clamped;
}

export function resetStoredWorkbenchPaneWidth(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(WORKBENCH_SIDEBAR_PANE_WIDTH_KEY);
  } catch {}
}

function readViewportWidth(): number {
  if (typeof window === "undefined") return 1440;
  return window.innerWidth || 1440;
}

export interface UseSidebarWidthOptions {
  /** Optional host shell ref updated directly during drag to avoid mid-drag React renders and :root writes. */
  shellRef?: RefObject<HTMLElement | null>;
  /** Optional resize separator handle ref whose aria-valuenow is updated directly during drag. */
  handleRef?: RefObject<HTMLElement | null>;
}

export function useSidebarWidth(options?: UseSidebarWidthOptions) {
  const shellRef = options?.shellRef;
  const handleRef = options?.handleRef;
  const [preferredPaneWidth, setPreferredPaneWidth] = useState<number>(() =>
    readStoredWorkbenchPaneWidth(),
  );
  const [viewportWidth, setViewportWidth] = useState<number>(() => readViewportWidth());
  const [resizing, setResizing] = useState(false);
  const cleanupRef = useRef<(() => void) | null>(null);

  const maxPaneWidth = getMaxWorkbenchPaneWidth(viewportWidth);
  const paneWidth = clampWorkbenchPaneWidth(preferredPaneWidth, viewportWidth);
  const sidebarWidth = WORKBENCH_RAIL_WIDTH + paneWidth;
  const maxSidebarWidth = WORKBENCH_RAIL_WIDTH + maxPaneWidth;

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onWindowResize = () => {
      setViewportWidth(readViewportWidth());
    };
    window.addEventListener("resize", onWindowResize);
    return () => {
      window.removeEventListener("resize", onWindowResize);
    };
  }, []);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const rootStyle = document.documentElement.style;
    rootStyle.setProperty("--h-workbench-pane-w", `${paneWidth}px`);
    rootStyle.setProperty("--h-workbench-sidebar-w", `${sidebarWidth}px`);
  }, [paneWidth, sidebarWidth]);

  useEffect(() => {
    if (typeof document === "undefined") return;
    return () => {
      const rootStyle = document.documentElement.style;
      rootStyle.removeProperty("--h-workbench-pane-w");
      rootStyle.removeProperty("--h-workbench-sidebar-w");
    };
  }, []);

  useEffect(
    () => () => {
      cleanupRef.current?.();
    },
    [],
  );

  const onResizeStart = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (typeof event.button === "number" && event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      cleanupRef.current?.();

      const startX = event.clientX;
      const startPaneWidth = paneWidth;
      let pendingPaneWidth = startPaneWidth;
      let rafId = 0;

      const prevUserSelect = document.body.style.userSelect;
      const prevWebkitUserSelect = document.body.style.webkitUserSelect;
      const prevCursor = document.body.style.cursor;
      document.body.style.userSelect = "none";
      document.body.style.webkitUserSelect = "none";
      document.body.style.cursor = "col-resize";

      setResizing(true);

      const applyLiveWidth = (nextPane: number) => {
        const nextSidebar = WORKBENCH_RAIL_WIDTH + nextPane;
        const shellEl = shellRef?.current;
        if (shellEl) {
          shellEl.style.setProperty("--h-workbench-pane-w", `${nextPane}px`);
          shellEl.style.setProperty("--h-workbench-sidebar-w", `${nextSidebar}px`);
        }
        const handleEl = handleRef?.current;
        if (handleEl) {
          handleEl.setAttribute("aria-valuenow", String(nextSidebar));
        }
      };

      const commitFrame = () => {
        rafId = 0;
        if (shellRef?.current) {
          applyLiveWidth(pendingPaneWidth);
          return;
        }
        setPreferredPaneWidth((prev) => (prev === pendingPaneWidth ? prev : pendingPaneWidth));
      };

      const onMove = (move: globalThis.PointerEvent) => {
        const nextWidth = clampWorkbenchPaneWidth(
          startPaneWidth + (move.clientX - startX),
          readViewportWidth(),
        );
        pendingPaneWidth = nextWidth;
        if (typeof window.requestAnimationFrame !== "function") {
          commitFrame();
          return;
        }
        if (!rafId) {
          let executedSync = false;
          const nextRafId = window.requestAnimationFrame(() => {
            executedSync = true;
            commitFrame();
          });
          if (!executedSync) {
            rafId = nextRafId;
          }
        }
      };

      const finish = (persist: boolean, resetState = true) => {
        if (rafId) {
          window.cancelAnimationFrame(rafId);
          rafId = 0;
        }
        if (persist) {
          if (shellRef?.current) {
            applyLiveWidth(pendingPaneWidth);
          }
          setPreferredPaneWidth((prev) => (prev === pendingPaneWidth ? prev : pendingPaneWidth));
          writeStoredWorkbenchPaneWidth(pendingPaneWidth);
        } else if (shellRef?.current) {
          applyLiveWidth(startPaneWidth);
        } else {
          setPreferredPaneWidth((prev) => (prev === startPaneWidth ? prev : startPaneWidth));
        }
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
        window.removeEventListener("blur", onCancel);
        document.body.style.userSelect = prevUserSelect;
        document.body.style.webkitUserSelect = prevWebkitUserSelect;
        document.body.style.cursor = prevCursor;
        cleanupRef.current = null;
        if (resetState) setResizing(false);
      };

      const onUp = () => finish(true);
      const onCancel = () => finish(false);

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
      window.addEventListener("blur", onCancel);
      cleanupRef.current = () => finish(false, false);
    },
    [handleRef, paneWidth, shellRef],
  );

  const onResizeReset = useCallback(() => {
    cleanupRef.current?.();
    resetStoredWorkbenchPaneWidth();
    setPreferredPaneWidth(DEFAULT_WORKBENCH_PANE_WIDTH);
    setResizing(false);
  }, []);

  return {
    paneWidth,
    sidebarWidth,
    maxSidebarWidth,
    resizing,
    onResizeStart,
    onResizeReset,
  };
}
