import type { PreviewPanel } from "@/lib/preview-rail";
import {
  MOVE_EASE_LINEAR_CSS,
  MOVE_END,
  MOVE_K,
  MOVE_LEAST_MS,
  MOVE_MOST_MS,
  MOVE_WHOLE_FRAMES_MS,
  moveAt,
  moveMs,
  prefersReducedMotion,
} from "@/lib/monoid-move-motion";

/**
 * Critically damped Move spring parameters (reused from shared Monoid/Invar kernel):
 *   - Curve: f(t) = (1 - (1 + k*t) * exp(-k*t)) / (1 - (1 + k) * exp(-k)), k = 7.4
 *     Zero velocity jump on frame 0, peak speed near 13.5%, ~88.8% at t = 0.5, zero overshoot.
 *   - Duration: move_ms(d) = clamp(round((200 + 7.5 * sqrt(d)) / 50) * 50, 200, 500)
 *     350ms for 360-480px rails, 400ms for 720-840px rails, 450ms for 920px wide rails.
 */
export const RAIL_MOVE_K = MOVE_K;
export const RAIL_MOVE_END = MOVE_END;
export const RAIL_MOVE_WHOLE_FRAMES_MS = MOVE_WHOLE_FRAMES_MS;
export const RAIL_MOVE_LEAST_MS = MOVE_LEAST_MS;
export const RAIL_MOVE_MOST_MS = MOVE_MOST_MS;
export const RAIL_MOVE_FALLBACK_BUFFER_MS = 80;
export const RAIL_EASE_OUT_FALLBACK = "cubic-bezier(0.2, 0.7, 0.2, 1)";

export const railMoveEase = moveAt;

/** 31-stop CSS `linear()` encoding of `railMoveEase` (exact match to --h-ease-move). */
export const RAIL_MOVE_EASE_CSS = MOVE_EASE_LINEAR_CSS;

/** Distance-scaled Move duration in ms, snapped to 50ms whole-frame steps in [200, 500]. */
export const railMoveDurationMs = moveMs;

export { prefersReducedMotion };

export type PreviewRailPhase = "closed" | "opening" | "open" | "closing";

export interface RailMotionState {
  sessionId: string;
  open: boolean;
  phase: PreviewRailPhase;
  /** Tab kept mounted while open and throughout the closing slide so content never unmounts at 0ms. */
  displayedPanel: PreviewPanel | null;
  /** Width locked on the inner pane during closing so content never squishes or reflows. */
  lockedWidth: number | null;
  /** Symmetric open/close/resize transition duration (ms) from `railMoveDurationMs`. */
  durationMs: number;
  /** Suppresses transition for one commit on session switches so panels snap to their saved state. */
  snap: boolean;
}

export interface RailMotionInput {
  sessionId: string;
  open: boolean;
  active: PreviewPanel | null;
  targetWidth: number;
  reducedMotion: boolean;
  /** Snap immediately to closed (0px) when closing for a mutually exclusive right pane. */
  instantClose?: boolean;
}

export function createInitialRailMotionState(input: {
  sessionId: string;
  open: boolean;
  active: PreviewPanel | null;
  targetWidth: number;
}): RailMotionState {
  return {
    sessionId: input.sessionId,
    open: input.open,
    phase: input.open ? "open" : "closed",
    displayedPanel: input.open ? input.active : null,
    lockedWidth: null,
    durationMs: railMoveDurationMs(input.targetWidth),
    snap: false,
  };
}

/**
 * Pure state transition for PreviewRail open/close/session-switch changes.
 * Symmetric: open (0 -> W) and close (W -> 0) compute identical `railMoveDurationMs(W)`
 * and preserve `displayedPanel` + `lockedWidth` until the close transition settles.
 */
export function reduceRailMotionState(
  prev: RailMotionState,
  input: RailMotionInput,
): RailMotionState {
  // Switching sessions snaps directly to the target session's saved state without playing
  // a cross-session slide animation or leaking the previous session's tab content.
  if (prev.sessionId !== input.sessionId) {
    return {
      sessionId: input.sessionId,
      open: input.open,
      phase: input.open ? "open" : "closed",
      displayedPanel: input.open ? input.active : null,
      lockedWidth: null,
      durationMs: railMoveDurationMs(input.targetWidth),
      snap: prev.open !== input.open || prev.phase === "opening" || prev.phase === "closing",
    };
  }

  // User opened the rail (from closed or reversing mid-close).
  if (!prev.open && input.open) {
    const durationMs = railMoveDurationMs(input.targetWidth);
    return {
      sessionId: input.sessionId,
      open: true,
      phase: input.reducedMotion ? "open" : "opening",
      displayedPanel: input.active,
      lockedWidth: null,
      durationMs,
      snap: false,
    };
  }

  // User closed the rail (from open or reversing mid-open).
  // Keep displayedPanel and lock inner width until transitionend settles to "closed",
  // unless reducedMotion or a mutually exclusive right pane (instantClose) requires zero-frame handoff.
  if (prev.open && !input.open) {
    const durationMs = railMoveDurationMs(input.targetWidth);
    if (input.reducedMotion || input.instantClose) {
      return {
        sessionId: input.sessionId,
        open: false,
        phase: "closed",
        displayedPanel: null,
        lockedWidth: null,
        durationMs,
        snap: Boolean(input.instantClose),
      };
    }
    return {
      sessionId: input.sessionId,
      open: false,
      phase: "closing",
      displayedPanel: prev.displayedPanel,
      lockedWidth: input.targetWidth,
      durationMs,
      snap: false,
    };
  }

  // If a closing animation was already in flight when a mutually exclusive right pane opened,
  // settle immediately so both right panels never occupy horizontal layout space together.
  if (!input.open && input.instantClose && prev.phase === "closing") {
    return {
      sessionId: input.sessionId,
      open: false,
      phase: "closed",
      displayedPanel: null,
      lockedWidth: null,
      durationMs: prev.durationMs,
      snap: true,
    };
  }

  // Active tab switched while open.
  if (input.open && input.active && prev.displayedPanel !== input.active) {
    return {
      ...prev,
      displayedPanel: input.active,
    };
  }

  return prev;
}

/** Settles an in-flight `opening` -> `open` or `closing` -> `closed` transition. */
export function settleRailMotionState(prev: RailMotionState): RailMotionState {
  if (prev.phase === "opening") {
    return {
      ...prev,
      phase: "open",
      lockedWidth: null,
    };
  }
  if (prev.phase === "closing") {
    return {
      ...prev,
      phase: "closed",
      displayedPanel: null,
      lockedWidth: null,
    };
  }
  return prev;
}
