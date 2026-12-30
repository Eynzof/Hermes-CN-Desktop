import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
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

export function useSidebarWidth() {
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
    return () => {
      rootStyle.removeProperty("--h-workbench-pane-w");
      rootStyle.removeProperty("--h-workbench-sidebar-w");
    };
  }, [paneWidth, sidebarWidth]);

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

      const commit = () => {
        rafId = 0;
        setPreferredPaneWidth((prev) => (prev === pendingPaneWidth ? prev : pendingPaneWidth));
      };

      const onMove = (move: globalThis.PointerEvent) => {
        const nextWidth = clampWorkbenchPaneWidth(
          startPaneWidth + (move.clientX - startX),
          readViewportWidth(),
        );
        pendingPaneWidth = nextWidth;
        if (typeof window.requestAnimationFrame !== "function") {
          commit();
          return;
        }
        if (!rafId) {
          rafId = window.requestAnimationFrame(commit);
        }
      };

      const finish = (persist: boolean, resetState = true) => {
        if (rafId) {
          window.cancelAnimationFrame(rafId);
          rafId = 0;
        }
        if (persist) {
          commit();
          writeStoredWorkbenchPaneWidth(pendingPaneWidth);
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
    [paneWidth],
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
