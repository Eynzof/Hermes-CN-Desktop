import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { CtrlCloseIcon } from "@hermes/icons";
import {
  RIGHT_PANEL_OVERLAY_MAX_WIDTH,
  useRightPanelLayout,
} from "@/components/chat/use-right-panel-layout";
import { moveAt, moveMs, prefersReducedMotion } from "@/lib/monoid-move-motion";
import { isUiStoreReady, readUiValue, removeUiValue, writeUiValue } from "@/lib/ui-store";
import s from "./artifacts-drawer-shell.module.css";

export const ARTIFACTS_DRAWER_WIDTH_STORAGE_KEY = "hermes.artifacts-drawer-width";
export const MIN_DRAWER_WIDTH = 360;
export const MIN_LIST_PANE_WIDTH = 280;
export const ARTIFACTS_DRAWER_SPLIT_THRESHOLD = MIN_DRAWER_WIDTH + MIN_LIST_PANE_WIDTH;
export const FALLBACK_DEFAULT_DRAWER_WIDTH = 560;
export const MAX_DEFAULT_DRAWER_WIDTH = 720;
export const DRAWER_ANIMATION_MS = 260;
export const DRAWER_FALLBACK_BUFFER_MS = 80;

const KEYBOARD_STEP_PX = 24;
const KEYBOARD_SHIFT_STEP_PX = 64;
const MOVE_SAMPLES = Array.from({ length: 29 }, (_, i) => moveAt(i / 28));

function slideFrames(from: number, to: number): Keyframe[] {
  return MOVE_SAMPLES.map((progress) => ({
    transform: `translate3d(${from + (to - from) * progress}px, 0, 0)`,
  }));
}

export type ArtifactsDrawerPhase = "closed" | "opening" | "open" | "closing";

export function computeMaxDrawerWidth(workspaceWidth?: number): number {
  if (typeof workspaceWidth !== "number" || !Number.isFinite(workspaceWidth) || workspaceWidth <= 0) {
    return 960;
  }
  return Math.max(
    MIN_DRAWER_WIDTH,
    Math.min(Math.floor(workspaceWidth * 0.75), workspaceWidth - MIN_LIST_PANE_WIDTH),
  );
}

export function computeDefaultDrawerWidth(workspaceWidth?: number): number {
  if (typeof workspaceWidth !== "number" || !Number.isFinite(workspaceWidth) || workspaceWidth <= 0) {
    return FALLBACK_DEFAULT_DRAWER_WIDTH;
  }
  const ideal = Math.round(workspaceWidth * 0.5);
  return Math.max(
    MIN_DRAWER_WIDTH,
    Math.min(ideal, MAX_DEFAULT_DRAWER_WIDTH, computeMaxDrawerWidth(workspaceWidth)),
  );
}

export function clampDrawerWidth(desiredWidth: number, workspaceWidth?: number): number {
  const maxWidth = computeMaxDrawerWidth(workspaceWidth);
  return Math.max(MIN_DRAWER_WIDTH, Math.min(Math.round(desiredWidth), maxWidth));
}

function parseStoredWidth(raw: unknown): number | null {
  const num = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : Number.NaN;
  if (!Number.isFinite(num) || num < MIN_DRAWER_WIDTH) return null;
  return Math.round(num);
}

function readPersistedDrawerWidth(): number | null {
  const fromStore = parseStoredWidth(readUiValue<unknown>(ARTIFACTS_DRAWER_WIDTH_STORAGE_KEY, null));
  if (fromStore !== null) return fromStore;
  if (typeof window === "undefined") return null;
  try {
    return parseStoredWidth(window.localStorage.getItem(ARTIFACTS_DRAWER_WIDTH_STORAGE_KEY));
  } catch {
    return null;
  }
}

function persistDrawerWidth(width: number | null): void {
  if (width === null) {
    if (isUiStoreReady()) {
      removeUiValue(ARTIFACTS_DRAWER_WIDTH_STORAGE_KEY);
    }
    if (typeof window !== "undefined") {
      try {
        window.localStorage.removeItem(ARTIFACTS_DRAWER_WIDTH_STORAGE_KEY);
      } catch {
        // Ignore storage errors (private browsing / sandboxed iframes).
      }
    }
    return;
  }
  const rounded = Math.round(width);
  if (isUiStoreReady()) {
    writeUiValue(ARTIFACTS_DRAWER_WIDTH_STORAGE_KEY, rounded);
  }
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(ARTIFACTS_DRAWER_WIDTH_STORAGE_KEY, String(rounded));
    } catch {
      // Ignore storage errors.
    }
  }
}

interface DrawerMotionState {
  phase: ArtifactsDrawerPhase;
  displayedKey: string | null;
  lockedWidth: number | null;
  durationMs: number;
}

function reduceDrawerMotion(
  prev: DrawerMotionState,
  activeKey: string | null,
  targetWidth: number,
  reducedMotion: boolean,
): DrawerMotionState {
  const isOpen = activeKey !== null;
  const wasOpen = prev.phase === "open" || prev.phase === "opening";

  if (!wasOpen && isOpen) {
    return {
      phase: reducedMotion ? "open" : "opening",
      displayedKey: activeKey,
      lockedWidth: null,
      durationMs: moveMs(targetWidth),
    };
  }

  if (wasOpen && !isOpen) {
    const durationMs = moveMs(targetWidth);
    if (reducedMotion) {
      return {
        phase: "closed",
        displayedKey: null,
        lockedWidth: null,
        durationMs,
      };
    }
    return {
      phase: "closing",
      displayedKey: prev.displayedKey,
      lockedWidth: targetWidth,
      durationMs,
    };
  }

  if (isOpen && prev.displayedKey !== activeKey) {
    return {
      ...prev,
      displayedKey: activeKey,
    };
  }

  return prev;
}

function settleDrawerMotion(prev: DrawerMotionState): DrawerMotionState {
  if (prev.phase === "opening") {
    return { ...prev, phase: "open", lockedWidth: null };
  }
  if (prev.phase === "closing") {
    return { ...prev, phase: "closed", displayedKey: null, lockedWidth: null };
  }
  return prev;
}

export interface ArtifactsDrawerShellProps {
  /** Active artifact key (`slug`); null closes the drawer smoothly. */
  activeKey: string | null;
  /** Measured width of `.workspace` container for clamping and default width calculation. */
  workspaceWidth?: number;
  /** Called when drag-resizing starts/stops so sibling panes can pause transitions too. */
  onResizingChange?: (resizing: boolean) => void;
  /** Optional close callback used to auto-dismiss narrow overlay when GlobalTerminalDock opens. */
  onClose?: () => void;
  /** Render the drawer interior for the currently displayed key (preserved while closing). */
  renderContent: (displayedKey: string) => ReactNode;
}

export function ArtifactsDrawerShell({
  activeKey,
  workspaceWidth,
  onResizingChange,
  onClose,
  renderContent,
}: ArtifactsDrawerShellProps) {
  const shellRef = useRef<HTMLDivElement>(null);
  const drawerRef = useRef<HTMLElement>(null);
  const handleRef = useRef<HTMLDivElement>(null);
  const workspaceWidthRef = useRef(workspaceWidth);
  workspaceWidthRef.current = workspaceWidth;

  const [customWidth, setCustomWidth] = useState<number | null>(() => readPersistedDrawerWidth());
  const [resizing, setResizing] = useState(false);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const closeTopRef = useRef(0);

  const layout = useRightPanelLayout({
    containerRef: shellRef,
    hostWidthOverride: workspaceWidth,
    open: activeKey !== null,
    onAutoDismiss: onClose,
    preferredWidth: customWidth,
    fallbackWidth: FALLBACK_DEFAULT_DRAWER_WIDTH,
    splitThreshold: ARTIFACTS_DRAWER_SPLIT_THRESHOLD,
    minMainWidth: MIN_LIST_PANE_WIDTH,
    overlayMaxWidth: RIGHT_PANEL_OVERLAY_MAX_WIDTH,
    minPanelWidth: MIN_DRAWER_WIDTH,
    maxPanelWidth: computeMaxDrawerWidth(workspaceWidth),
    computeDefaultSplitWidth: (w) => computeDefaultDrawerWidth(w),
  });
  const maxWidth = layout.maxSplitWidth;
  const targetWidth = layout.renderedWidth;
  const reduced = prefersReducedMotion();

  const [motionState, setMotionState] = useState<DrawerMotionState>(() => ({
    phase: activeKey !== null ? "open" : "closed",
    displayedKey: activeKey,
    lockedWidth: null,
    durationMs: moveMs(targetWidth),
  }));

  const nextMotion = reduceDrawerMotion(
    motionState,
    activeKey,
    targetWidth,
    reduced,
  );
  if (nextMotion !== motionState) {
    setMotionState(nextMotion);
  }
  const activeMotion = nextMotion;
  const isLogicallyOpen = activeMotion.phase === "open" || activeMotion.phase === "opening";
  const isMounted = activeMotion.phase !== "closed" && activeMotion.displayedKey !== null;
  const innerWidth = activeMotion.lockedWidth ?? targetWidth;

  // Keep split-mode closing aligned with .workspace's exact vertical offset inside .page
  // (which owns position: relative so narrow overlay can still cover TopBar from top: 0).
  if (activeMotion.phase === "closing" && !layout.isOverlay) {
    const parentTop = shellRef.current?.parentElement?.offsetTop;
    if (typeof parentTop === "number" && Number.isFinite(parentTop)) {
      closeTopRef.current = parentTop;
    }
  }

  // Run compositor-only WAAPI translate3d slide on .drawer so .listPane never reflows mid-motion.
  const runIdRef = useRef(0);
  const interruptedRef = useRef<{ panel: HTMLElement; visible: number } | null>(null);
  useLayoutEffect(() => {
    const previous = interruptedRef.current;
    interruptedRef.current = null;
    const { phase, durationMs } = activeMotion;
    if (phase !== "opening" && phase !== "closing") return;
    const panel = drawerRef.current;
    const run = ++runIdRef.current;
    let done = false;
    const finish = () => {
      if (done || runIdRef.current !== run) return;
      done = true;
      setMotionState((current) =>
        current.phase === phase ? settleDrawerMotion(current) : current,
      );
    };
    if (!panel || layout.snap || reduced || !innerWidth || typeof panel.animate !== "function") {
      return finish();
    }

    const from = previous?.panel === panel
      ? Math.max(0, Math.min(innerWidth, innerWidth - previous.visible))
      : phase === "opening" ? innerWidth : 0;
    const to = phase === "opening" ? 0 : innerWidth;
    const duration = durationMs * Math.abs(to - from) / innerWidth;
    if (duration < 1) return finish();

    let animation: Animation;
    try {
      animation = panel.animate(slideFrames(from, to), {
        duration,
        easing: "linear",
        fill: "both",
      });
    } catch {
      return finish();
    }
    animation.onfinish = finish;
    animation.oncancel = finish;
    const timeout = window.setTimeout(finish, duration + DRAWER_FALLBACK_BUFFER_MS);
    const media = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    media?.addEventListener?.("change", finish);
    return () => {
      ++runIdRef.current;
      window.clearTimeout(timeout);
      media?.removeEventListener?.("change", finish);
      if (!done && panel.isConnected && typeof DOMMatrix === "function") {
        const transform = getComputedStyle(panel).transform;
        if (transform && transform !== "none") {
          interruptedRef.current = { panel, visible: innerWidth - new DOMMatrix(transform).m41 };
        }
      }
      animation.onfinish = animation.oncancel = null;
      animation.cancel();
    };
  }, [activeMotion.phase, activeMotion.durationMs, innerWidth, layout.snap, reduced]);

  useLayoutEffect(() => {
    if (activeMotion.phase === "closed" || layout.isOverlay) {
      dragCleanupRef.current?.();
    }
  }, [activeMotion.phase, layout.isOverlay]);

  useEffect(() => () => {
    dragCleanupRef.current?.();
  }, []);

  const handleResizePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!layout.resizable) return;
      event.preventDefault();
      dragCleanupRef.current?.();

      const startX = Number.isFinite(event.clientX) ? event.clientX : 0;
      const startWidth = targetWidth;
      let latestWidth = startWidth;

      const prevBodyCursor = document.body.style.cursor;
      const prevBodySelect = document.body.style.userSelect;
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";

      const applyLiveWidth = (next: number) => {
        const px = `${next}px`;
        if (shellRef.current) {
          shellRef.current.style.width = px;
          shellRef.current.style.flexBasis = layout.isOverlay ? "0px" : px;
        }
        if (drawerRef.current) {
          drawerRef.current.style.width = px;
        }
        handleRef.current?.setAttribute("aria-valuenow", String(next));
      };

      setResizing(true);
      onResizingChange?.(true);
      setMotionState((current) =>
        current.phase === "opening" ? settleDrawerMotion(current) : current,
      );

      const onMove = (move: globalThis.PointerEvent) => {
        if (!Number.isFinite(move.clientX)) return;
        const next = clampDrawerWidth(
          startWidth + (startX - move.clientX),
          workspaceWidthRef.current,
        );
        if (next !== latestWidth) {
          latestWidth = next;
          applyLiveWidth(next);
        }
      };

      const finish = (commitPersist: boolean, notifyState = true) => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
        window.removeEventListener("blur", onCancel);
        document.body.style.cursor = prevBodyCursor;
        document.body.style.userSelect = prevBodySelect;
        dragCleanupRef.current = null;
        if (commitPersist) {
          if (latestWidth !== startWidth) {
            setCustomWidth(latestWidth);
          }
          persistDrawerWidth(latestWidth);
        } else {
          applyLiveWidth(startWidth);
        }
        if (notifyState) {
          setResizing(false);
          onResizingChange?.(false);
        }
      };

      const onUp = () => finish(true);
      const onCancel = () => finish(false);

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
      window.addEventListener("blur", onCancel);
      dragCleanupRef.current = () => finish(false, false);
    },
    [layout.isOverlay, layout.resizable, onResizingChange, targetWidth],
  );

  const handleResizeDoubleClick = useCallback(() => {
    setCustomWidth(null);
    persistDrawerWidth(null);
  }, []);

  const handleResizeKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      const step = event.shiftKey ? KEYBOARD_SHIFT_STEP_PX : KEYBOARD_STEP_PX;
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        const next = clampDrawerWidth(targetWidth + step, workspaceWidthRef.current);
        setCustomWidth(next);
        persistDrawerWidth(next);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        const next = clampDrawerWidth(targetWidth - step, workspaceWidthRef.current);
        setCustomWidth(next);
        persistDrawerWidth(next);
      } else if (event.key === "Home") {
        event.preventDefault();
        setCustomWidth(MIN_DRAWER_WIDTH);
        persistDrawerWidth(MIN_DRAWER_WIDTH);
      } else if (event.key === "End") {
        event.preventDefault();
        const next = computeMaxDrawerWidth(workspaceWidthRef.current);
        setCustomWidth(next);
        persistDrawerWidth(next);
      } else if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        setCustomWidth(null);
        persistDrawerWidth(null);
      }
    },
    [targetWidth],
  );

  // Reserve the full split width immediately on open; release flex flow immediately on close
  // while sliding the opaque .drawer out over the expanded gallery grid.
  const shellStyle: CSSProperties = {
    width: activeMotion.phase === "closed" ? 0 : innerWidth,
    flexBasis: isLogicallyOpen && !layout.isOverlay ? innerWidth : 0,
    ...(activeMotion.phase === "closing" && !layout.isOverlay
      ? { top: closeTopRef.current }
      : undefined),
  };

  return (
    <div
      ref={shellRef}
      className={s.shell}
      data-testid="artifacts-drawer-shell"
      data-state={activeMotion.phase}
      data-overlay={layout.isOverlay ? "true" : undefined}
      data-resizing={resizing ? "true" : undefined}
      data-snap={layout.snap ? "true" : undefined}
      aria-hidden={!isLogicallyOpen ? "true" : undefined}
      style={shellStyle}
    >
      {isLogicallyOpen && layout.resizable ? (
        <div
          ref={handleRef}
          className={s.resizeHandle}
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label="调整产物预览抽屉宽度"
          aria-valuemin={MIN_DRAWER_WIDTH}
          aria-valuemax={maxWidth}
          aria-valuenow={targetWidth}
          data-resizing={resizing ? "true" : undefined}
          title="拖动调整抽屉宽度，双击恢复默认宽度"
          onPointerDown={handleResizePointerDown}
          onDoubleClick={handleResizeDoubleClick}
          onKeyDown={handleResizeKeyDown}
        />
      ) : null}

      {isMounted && activeMotion.displayedKey ? (
        <aside
          ref={drawerRef}
          className={s.drawer}
          aria-label="产物预览抽屉"
          data-testid="artifacts-preview-drawer"
          data-state={activeMotion.phase}
          data-resizing={resizing ? "true" : undefined}
          style={{ width: innerWidth }}
        >
          {renderContent(activeMotion.displayedKey)}
        </aside>
      ) : null}
    </div>
  );
}

export function ArtifactsDrawerHeader({
  title,
  subtitle,
  onClose,
}: {
  title: string;
  subtitle: string;
  onClose: () => void;
}) {
  return (
    <div className={s.drawerHeader}>
      <div className={s.drawerTitleBlock}>
        <div className={s.drawerTitle}>{title}</div>
        <div className={s.drawerSub}>{subtitle}</div>
      </div>
      <button
        type="button"
        className={s.closeBtn}
        data-testid="artifacts-drawer-close"
        aria-label="关闭预览抽屉"
        title="关闭预览抽屉 (Esc)"
        onClick={onClose}
      >
        <CtrlCloseIcon size={16} aria-hidden="true" />
      </button>
    </div>
  );
}
