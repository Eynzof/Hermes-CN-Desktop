import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { useAtomValue } from "jotai";
import { terminalDockModeAtom, type TerminalDockMode } from "@/stores/terminal";

const useIsomorphicLayoutEffect =
  typeof window === "undefined" ? useEffect : useLayoutEffect;

/**
 * Unified right-panel responsive layout engine aligned with Monoid (`panel_node.pion`).
 *
 * Core invariants:
 * - Main conversation column hard floor: 360px (`MIN_CHAT_COLUMN_WIDTH`)
 * - Split <-> Overlay threshold: 721px (`360 + 360 + 1`, `RIGHT_PANEL_SPLIT_THRESHOLD`)
 * - Overlay width when `0 < hostWidth < 721`: `min(460, hostWidth)` (`RIGHT_PANEL_OVERLAY_MAX_WIDTH`)
 * - Overlay is non-modal (no scrim), out of flex flow (`flex-basis: 0`), hides resize handle & wide toggle
 * - Crossing breakpoint or host resize while open triggers 2-rAF `snap` (zero CSS transition flicker)
 * - Narrowing NEVER overwrites persisted user drag width; widening restores it losslessly
 */
export const MIN_CHAT_COLUMN_WIDTH = 360;
export const RIGHT_PANEL_SPLIT_THRESHOLD = 721;
export const RIGHT_PANEL_OVERLAY_MAX_WIDTH = 460;
export const RIGHT_PANEL_MIN_WIDTH = 320;
export const RIGHT_PANEL_MAX_WIDTH = 920;

export const RIGHT_PANEL_DEFAULT_RATIO = 0.38;
export const RIGHT_PANEL_DEFAULT_MIN_WIDTH = 360;
export const RIGHT_PANEL_ARTIFACTS_RATIO = 0.48;
export const RIGHT_PANEL_ARTIFACTS_MIN_WIDTH = 480;
export const OVERLAY_HEADER_EXPOSED_MIN_WIDTH = 220;

export type RightPanelDefaultVariant = "default" | "artifacts";

export interface RightPanelOverlayState {
  open: boolean;
  isOverlay: boolean;
  renderedWidth: number;
  hostWidth: number | undefined;
}

export interface SplitDefaultWidthOptions {
  variant?: RightPanelDefaultVariant;
  fallbackWidth?: number;
  minMainWidth?: number;
  minPanelWidth?: number;
  maxPanelWidth?: number;
}

export interface RightPanelLayoutInput {
  hostWidth?: number;
  /** User's explicit dragged/persisted width preference (null/undefined = dynamic default). */
  preferredWidth?: number | null;
  isWide?: boolean;
  variant?: RightPanelDefaultVariant;
  fallbackWidth?: number;
  splitThreshold?: number;
  minMainWidth?: number;
  overlayMaxWidth?: number;
  minPanelWidth?: number;
  maxPanelWidth?: number;
  wideTargetWidth?: number;
  /** Optional override for Split default width calculation (e.g. ArtifactsDrawerShell 50% capped at 720). */
  computeDefaultSplitWidth?: (hostWidth: number, maxSplitWidth: number) => number;
}

export interface RightPanelLayoutResult {
  mode: "split" | "overlay";
  isOverlay: boolean;
  hostWidth: number | undefined;
  renderedWidth: number;
  defaultWidth: number;
  maxSplitWidth: number;
  resizable: boolean;
  canToggleWide: boolean;
  mainColumnWidth: number | undefined;
  exposedMainWidth: number | undefined;
}

export interface UseRightPanelLayoutOptions
  extends Omit<RightPanelLayoutInput, "hostWidth"> {
  /** Element whose `parentElement.clientWidth` defines available host width. */
  containerRef: RefObject<HTMLElement | null>;
  /** Optional externally measured host width (takes precedence over parent ResizeObserver). */
  hostWidthOverride?: number;
  /** Whether the panel is logically open (used to suppress transition on live host resize). */
  open: boolean;
  /** Optional mounted flag (e.g. while closing animation is in flight). Defaults to `open`. */
  mounted?: boolean;
  /** Optional session/scope key; changing it while open re-adopts the incoming `variant`. */
  variantResetKey?: string;
  /** Optional callback invoked to auto-dismiss narrow overlay (z=32) when GlobalTerminalDock opens or maximizes. */
  onAutoDismiss?: () => void;
}

export interface UseRightPanelLayoutReturn extends RightPanelLayoutResult {
  /** True for 2 animation frames after crossing breakpoint or resizing host while open. */
  snap: boolean;
  /** Default width variant locked for the current open period (stable across in-panel tab switches). */
  effectiveVariant: RightPanelDefaultVariant;
}

function isValidWidth(value: number | undefined | null): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

export function computeSplitDefaultWidth(
  hostWidth: number | undefined,
  options?: SplitDefaultWidthOptions,
): number {
  const variant = options?.variant ?? "default";
  const fallbackWidth = options?.fallbackWidth ?? 480;
  const minMainWidth = options?.minMainWidth ?? MIN_CHAT_COLUMN_WIDTH;
  const minPanelWidth = options?.minPanelWidth ?? RIGHT_PANEL_MIN_WIDTH;
  const maxPanelWidth = options?.maxPanelWidth ?? RIGHT_PANEL_MAX_WIDTH;

  if (!isValidWidth(hostWidth)) {
    return Math.max(minPanelWidth, Math.min(fallbackWidth, maxPanelWidth));
  }

  const ratio =
    variant === "artifacts" ? RIGHT_PANEL_ARTIFACTS_RATIO : RIGHT_PANEL_DEFAULT_RATIO;
  const ratioFloor =
    variant === "artifacts"
      ? RIGHT_PANEL_ARTIFACTS_MIN_WIDTH
      : RIGHT_PANEL_DEFAULT_MIN_WIDTH;
  const ideal = Math.max(ratioFloor, Math.floor(hostWidth * ratio));
  const maxAllowed = Math.max(
    minPanelWidth,
    Math.min(maxPanelWidth, Math.floor(hostWidth - minMainWidth)),
  );
  return Math.max(minPanelWidth, Math.min(ideal, maxAllowed));
}

export function computeOverlayHeaderRightInset(
  hostWidth: number | undefined,
  overlayWidth: number,
): number {
  if (!isValidWidth(hostWidth)) return 16;
  const exposedWidth = hostWidth - overlayWidth;
  return exposedWidth >= OVERLAY_HEADER_EXPOSED_MIN_WIDTH
    ? Math.round(overlayWidth) + 16
    : 16;
}

export function resolveRightPanelLayout(
  input: RightPanelLayoutInput,
): RightPanelLayoutResult {
  const splitThreshold = input.splitThreshold ?? RIGHT_PANEL_SPLIT_THRESHOLD;
  const minMainWidth = input.minMainWidth ?? MIN_CHAT_COLUMN_WIDTH;
  const overlayMaxWidth = input.overlayMaxWidth ?? RIGHT_PANEL_OVERLAY_MAX_WIDTH;
  const minPanelWidth = input.minPanelWidth ?? RIGHT_PANEL_MIN_WIDTH;
  const maxPanelWidth = input.maxPanelWidth ?? RIGHT_PANEL_MAX_WIDTH;
  const wideTargetWidth = input.wideTargetWidth ?? maxPanelWidth;
  const variant = input.variant ?? "default";
  const fallbackWidth = input.fallbackWidth ?? 480;

  const hostWidth = isValidWidth(input.hostWidth) ? Math.round(input.hostWidth) : undefined;
  const isOverlay = hostWidth !== undefined && hostWidth < splitThreshold;

  const maxSplitWidth =
    hostWidth !== undefined
      ? Math.max(minPanelWidth, Math.min(maxPanelWidth, hostWidth - minMainWidth))
      : maxPanelWidth;

  const defaultWidth =
    hostWidth !== undefined && input.computeDefaultSplitWidth
      ? Math.max(
          minPanelWidth,
          Math.min(Math.round(input.computeDefaultSplitWidth(hostWidth, maxSplitWidth)), maxSplitWidth),
        )
      : computeSplitDefaultWidth(hostWidth, {
          variant,
          fallbackWidth,
          minMainWidth,
          minPanelWidth,
          maxPanelWidth,
        });

  if (isOverlay && hostWidth !== undefined) {
    const renderedWidth = Math.max(0, Math.min(overlayMaxWidth, hostWidth));
    return {
      mode: "overlay",
      isOverlay: true,
      hostWidth,
      renderedWidth,
      defaultWidth,
      maxSplitWidth,
      resizable: false,
      canToggleWide: false,
      mainColumnWidth: hostWidth,
      exposedMainWidth: Math.max(0, hostWidth - renderedWidth),
    };
  }

  const desired = input.isWide
    ? wideTargetWidth
    : isValidWidth(input.preferredWidth)
      ? Math.round(input.preferredWidth)
      : defaultWidth;
  const renderedWidth = Math.max(minPanelWidth, Math.min(desired, maxSplitWidth));

  return {
    mode: "split",
    isOverlay: false,
    hostWidth,
    renderedWidth,
    defaultWidth,
    maxSplitWidth,
    resizable: true,
    canToggleWide: true,
    mainColumnWidth: hostWidth !== undefined ? Math.max(0, hostWidth - renderedWidth) : undefined,
    exposedMainWidth: undefined,
  };
}

interface SnapTrackerState {
  prevOpen: boolean;
  prevOverlay: boolean;
  prevHostWidth: number | undefined;
  snapping: boolean;
  snapToken: number;
}

export function useRightPanelLayout({
  containerRef,
  hostWidthOverride,
  open,
  mounted,
  variantResetKey,
  onAutoDismiss,
  preferredWidth,
  isWide,
  variant,
  fallbackWidth,
  splitThreshold,
  minMainWidth,
  overlayMaxWidth,
  minPanelWidth,
  maxPanelWidth,
  wideTargetWidth,
  computeDefaultSplitWidth,
}: UseRightPanelLayoutOptions): UseRightPanelLayoutReturn {
  const [measuredHostWidth, setMeasuredHostWidth] = useState<number | undefined>(() =>
    isValidWidth(hostWidthOverride) ? Math.round(hostWidthOverride) : undefined,
  );

  // Lock default width variant while the panel remains open so switching tabs
  // (e.g. 文件 <-> 产物) never resizes the rail or flips compact breakpoints mid-session.
  // Opening from closed (or switching sessions while open) adopts the target variant cleanly.
  const requestedVariant: RightPanelDefaultVariant = variant ?? "default";
  const [variantLock, setVariantLock] = useState<{
    prevOpen: boolean;
    prevResetKey: string | undefined;
    lockedVariant: RightPanelDefaultVariant;
  }>(() => ({
    prevOpen: open,
    prevResetKey: variantResetKey,
    lockedVariant: requestedVariant,
  }));

  let effectiveVariant = variantLock.lockedVariant;
  if (variantLock.prevOpen !== open || variantLock.prevResetKey !== variantResetKey) {
    const openingFromClosed = !variantLock.prevOpen && open;
    const resetChanged = variantLock.prevResetKey !== variantResetKey;
    effectiveVariant =
      openingFromClosed || (resetChanged && open)
        ? requestedVariant
        : variantLock.lockedVariant;
    setVariantLock({
      prevOpen: open,
      prevResetKey: variantResetKey,
      lockedVariant: effectiveVariant,
    });
  }

  const hasOverride = isValidWidth(hostWidthOverride);
  const effectiveHostWidth = hasOverride
    ? Math.round(hostWidthOverride)
    : measuredHostWidth;

  useIsomorphicLayoutEffect(() => {
    if (hasOverride || typeof window === "undefined") return;

    const sync = () => {
      const parentWidth = containerRef.current?.parentElement?.clientWidth;
      if (isValidWidth(parentWidth)) {
        const rounded = Math.round(parentWidth);
        setMeasuredHostWidth((prev) => (prev === rounded ? prev : rounded));
      }
    };

    sync();
    window.addEventListener("resize", sync);
    const parent = containerRef.current?.parentElement;
    const ro =
      parent && typeof ResizeObserver !== "undefined" ? new ResizeObserver(sync) : null;
    if (parent && ro) ro.observe(parent);

    return () => {
      window.removeEventListener("resize", sync);
      ro?.disconnect();
    };
  }, [containerRef, hasOverride, open]);

  // Post-commit sync catches parent layout or ref-based measurements committed after child layout effects.
  useEffect(() => {
    if (hasOverride || typeof window === "undefined") return;
    const parentWidth = containerRef.current?.parentElement?.clientWidth;
    if (isValidWidth(parentWidth)) {
      const rounded = Math.round(parentWidth);
      setMeasuredHostWidth((prev) => (prev === rounded ? prev : rounded));
    }
  }, [containerRef, hasOverride, open]);

  const layout = resolveRightPanelLayout({
    hostWidth: effectiveHostWidth,
    preferredWidth,
    isWide,
    variant: effectiveVariant,
    fallbackWidth,
    splitThreshold,
    minMainWidth,
    overlayMaxWidth,
    minPanelWidth,
    maxPanelWidth,
    wideTargetWidth,
    computeDefaultSplitWidth,
  });

  const isActive = mounted ?? open;
  const [snapState, setSnapState] = useState<SnapTrackerState>(() => ({
    prevOpen: open,
    prevOverlay: layout.isOverlay,
    prevHostWidth: layout.hostWidth,
    snapping: false,
    snapToken: 0,
  }));

  if (
    snapState.prevOpen !== open ||
    snapState.prevOverlay !== layout.isOverlay ||
    snapState.prevHostWidth !== layout.hostWidth ||
    (!isActive && snapState.snapping)
  ) {
    const openingFromClosed = !snapState.prevOpen && open;
    const crossedBreakpoint = snapState.prevOverlay !== layout.isOverlay;
    const resizedHost =
      snapState.prevHostWidth !== undefined &&
      layout.hostWidth !== undefined &&
      snapState.prevHostWidth !== layout.hostWidth;
    const firstOverlayMeasure =
      snapState.prevHostWidth === undefined &&
      layout.hostWidth !== undefined &&
      layout.isOverlay;
    const shouldSnap =
      !openingFromClosed &&
      isActive &&
      (crossedBreakpoint || resizedHost || firstOverlayMeasure);

    const nextSnapping =
      !isActive || openingFromClosed
        ? false
        : shouldSnap
          ? true
          : snapState.snapping;

    setSnapState({
      prevOpen: open,
      prevOverlay: layout.isOverlay,
      prevHostWidth: layout.hostWidth,
      snapping: nextSnapping,
      snapToken: shouldSnap ? snapState.snapToken + 1 : snapState.snapToken,
    });
  }

  useEffect(() => {
    if (!snapState.snapping) return;
    const scheduledToken = snapState.snapToken;
    if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") {
      setSnapState((cur) =>
        cur.snapping && cur.snapToken === scheduledToken
          ? { ...cur, snapping: false }
          : cur,
      );
      return;
    }
    let innerRaf = 0;
    const outerRaf = window.requestAnimationFrame(() => {
      innerRaf = window.requestAnimationFrame(() => {
        setSnapState((cur) =>
          cur.snapping && cur.snapToken === scheduledToken
            ? { ...cur, snapping: false }
            : cur,
        );
      });
    });
    return () => {
      window.cancelAnimationFrame(outerRaf);
      if (innerRaf) window.cancelAnimationFrame(innerRaf);
    };
  }, [snapState.snapping, snapState.snapToken]);

  const terminalDockMode = useAtomValue(terminalDockModeAtom);
  const prevTerminalModeRef = useRef<TerminalDockMode>(terminalDockMode);
  useEffect(() => {
    const prev = prevTerminalModeRef.current;
    prevTerminalModeRef.current = terminalDockMode;
    if (prev === terminalDockMode) return;
    const expandedTerminal =
      (prev === "closed" && (terminalDockMode === "drawer" || terminalDockMode === "maximized")) ||
      (prev === "drawer" && terminalDockMode === "maximized");
    if (expandedTerminal && open && layout.isOverlay) {
      onAutoDismiss?.();
    }
  }, [layout.isOverlay, onAutoDismiss, open, terminalDockMode]);

  return {
    ...layout,
    snap: snapState.snapping,
    effectiveVariant,
  };
}

/**
 * Coordinates independent right-panel overlay reporters (e.g. PreviewRail & CheckpointDrawer)
 * so closing one panel never clobbers an active overlay state reported by another, and enforces
 * race-free mutual exclusion when a preview panel newly opens while checkpoints are open.
 */
export function useMergedRightOverlay(
  previewPanel: string | null,
  checkpointsOpen: boolean,
  closeCheckpoints: () => void,
) {
  const prevPreviewPanelRef = useRef<string | null>(previewPanel);
  useIsomorphicLayoutEffect(() => {
    const prev = prevPreviewPanelRef.current;
    prevPreviewPanelRef.current = previewPanel;
    if (previewPanel !== null && previewPanel !== prev && checkpointsOpen) {
      closeCheckpoints();
    }
  }, [checkpointsOpen, closeCheckpoints, previewPanel]);

  const [states, setStates] = useState<Record<string, RightPanelOverlayState>>({});
  const report = useCallback((slot: string, next: RightPanelOverlayState) => {
    setStates((prev) => {
      const cur = prev[slot];
      if (
        cur &&
        cur.open === next.open &&
        cur.isOverlay === next.isOverlay &&
        cur.renderedWidth === next.renderedWidth &&
        cur.hostWidth === next.hostWidth
      ) {
        return prev;
      }
      return { ...prev, [slot]: next };
    });
  }, []);

  const reportPreview = useCallback(
    (next: RightPanelOverlayState) => report("preview", next),
    [report],
  );
  const reportCheckpoint = useCallback(
    (next: RightPanelOverlayState) => report("checkpoint", next),
    [report],
  );

  const active = Object.values(states).find((item) => item.open && item.isOverlay);
  const isOverlayActive = Boolean(active) && (previewPanel !== null || checkpointsOpen);

  return {
    isOverlayActive,
    headerRightInset:
      isOverlayActive && active
        ? computeOverlayHeaderRightInset(active.hostWidth, active.renderedWidth)
        : undefined,
    reportPreview,
    reportCheckpoint,
  };
}
