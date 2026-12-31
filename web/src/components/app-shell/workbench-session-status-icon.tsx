import { registerEscapeHandler } from "@/lib/shortcut-registry";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { WorkbenchSemanticStatus } from "@/lib/workbench-session-summary";
import s from "./workbench-session-row.module.css";

export interface WorkbenchSessionStatusIconProps {
  kind: WorkbenchSemanticStatus;
  tooltip: string;
}

type TooltipPlacement = "bottom" | "top";

interface TooltipPosition {
  left: number;
  top: number;
  placement: TooltipPlacement;
}

const TOOLTIP_OFFSET_PX = 4;
const VIEWPORT_MARGIN_PX = 8;
export const STATUS_TOOLTIP_DWELL_MS = 180;

function RunningGlyph() {
  return (
    <svg
      className={`${s.statusSvg} ${s.statusSpin}`}
      width={16}
      height={16}
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
    >
      <circle cx="10" cy="10" r="6.5" stroke="currentColor" strokeOpacity="0.24" strokeWidth="1.8" />
      <path
        d="M10 3.5A6.5 6.5 0 0 1 16.5 10"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
      />
    </svg>
  );
}

function WaitingHourglassGlyph() {
  return (
    <svg
      className={s.statusSvg}
      width={16}
      height={16}
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M6.2 3.8H13.8M6.2 16.2H13.8M7 3.8V6.1C7 7.3 8.2 8.7 10 10C11.8 8.7 13 7.3 13 6.1V3.8M7 16.2V13.9C7 12.7 8.2 11.3 10 10C11.8 11.3 13 12.7 13 13.9V16.2"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function NeedsHumanGlyph() {
  return (
    <svg
      className={s.statusSvg}
      width={16}
      height={16}
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
    >
      <circle
        cx="10"
        cy="10"
        r="6.8"
        fill="var(--status-tint)"
        stroke="currentColor"
        strokeWidth="1.6"
      />
      <path d="M10 6.6V10.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      <circle cx="10" cy="13.2" r="0.9" fill="currentColor" />
    </svg>
  );
}

function ErrorGlyph() {
  return (
    <svg
      className={s.statusSvg}
      width={16}
      height={16}
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
    >
      <circle
        cx="10"
        cy="10"
        r="6.8"
        fill="var(--status-tint)"
        stroke="currentColor"
        strokeWidth="1.6"
      />
      <path
        d="M7.6 7.6L12.4 12.4M12.4 7.6L7.6 12.4"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

function RecommendedArchiveGlyph() {
  return (
    <svg
      className={s.statusSvg}
      width={16}
      height={16}
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
    >
      <rect
        x="3.2"
        y="4.2"
        width="13.6"
        height="3.1"
        rx="1"
        stroke="currentColor"
        strokeWidth="1.45"
      />
      <path
        d="M4.5 7.3V14.2C4.5 15.08 5.22 15.8 6.1 15.8H13.9C14.78 15.8 15.5 15.08 15.5 14.2V7.3"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinejoin="round"
      />
      <path d="M8.3 10.9H11.7" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" />
    </svg>
  );
}

function PinnedGlyph() {
  return (
    <svg
      className={s.statusSvg}
      width={16}
      height={16}
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M12.4 4L16 7.6L14.3 9.3L13.2 9L10.9 11.3L11.4 13.5L9.9 15L7.4 12.5L4.4 15.5L7.4 12.5L5 10.1L6.5 8.6L8.7 9.1L11 6.8L10.7 5.7L12.4 4Z"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function NeutralCompletedGlyph() {
  return (
    <svg
      className={s.statusSvg}
      width={16}
      height={16}
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M4.2 6.4C4.2 5.2 5.2 4.2 6.4 4.2H13.6C14.8 4.2 15.8 5.2 15.8 6.4V11.6C15.8 12.8 14.8 13.8 13.6 13.8H8.6L5.4 16V13.8H6.4C5.2 13.8 4.2 12.8 4.2 11.6V6.4Z"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function renderGlyph(kind: WorkbenchSemanticStatus) {
  switch (kind) {
    case "running":
      return <RunningGlyph />;
    case "waiting":
      return <WaitingHourglassGlyph />;
    case "needs_human":
      return <NeedsHumanGlyph />;
    case "error":
      return <ErrorGlyph />;
    case "recommended_archive":
      return <RecommendedArchiveGlyph />;
    case "pinned":
      return <PinnedGlyph />;
    case "completed":
      return <NeutralCompletedGlyph />;
  }
}

/**
 * Pure non-interactive semantic status icon rendered at the left edge of row 2.
 * Never triggers archive or navigation on click; reveals a portaled top-layer tooltip on hover/focus.
 */
export function WorkbenchSessionStatusIcon({ kind, tooltip }: WorkbenchSessionStatusIconProps) {
  const tooltipId = useId();
  const triggerRef = useRef<HTMLSpanElement>(null);
  const tooltipRef = useRef<HTMLSpanElement>(null);
  const hoverTimerRef = useRef<number | null>(null);
  const hoverScrollCleanupRef = useRef<(() => void) | null>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<TooltipPosition | null>(null);

  const clearHoverTimer = useCallback(() => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    if (hoverScrollCleanupRef.current) {
      hoverScrollCleanupRef.current();
      hoverScrollCleanupRef.current = null;
    }
  }, []);

  const handleShowImmediate = useCallback(() => {
    clearHoverTimer();
    if (!tooltip) return;
    setOpen(true);
  }, [clearHoverTimer, tooltip]);

  const handleMouseEnter = useCallback(() => {
    clearHoverTimer();
    if (!tooltip) return;
    if (typeof window !== "undefined") {
      const cancelOnScroll = () => clearHoverTimer();
      window.addEventListener("scroll", cancelOnScroll, { capture: true, passive: true });
      hoverScrollCleanupRef.current = () => {
        window.removeEventListener("scroll", cancelOnScroll, { capture: true });
      };
    }
    hoverTimerRef.current = window.setTimeout(() => {
      hoverTimerRef.current = null;
      if (hoverScrollCleanupRef.current) {
        hoverScrollCleanupRef.current();
        hoverScrollCleanupRef.current = null;
      }
      setOpen(true);
    }, STATUS_TOOLTIP_DWELL_MS);
  }, [clearHoverTimer, tooltip]);

  const handleHide = useCallback(() => {
    clearHoverTimer();
    setOpen(false);
    setPos(null);
  }, [clearHoverTimer]);

  useEffect(() => () => clearHoverTimer(), [clearHoverTimer]);

  useLayoutEffect(() => {
    if (!open || !tooltip) {
      setPos(null);
      return;
    }
    const triggerEl = triggerRef.current;
    const tooltipEl = tooltipRef.current;
    if (!triggerEl || !tooltipEl) return;

    const triggerRect = triggerEl.getBoundingClientRect();
    const tooltipRect = tooltipEl.getBoundingClientRect();
    const tooltipWidth = tooltipRect.width || tooltipEl.offsetWidth || 0;
    const tooltipHeight = tooltipRect.height || tooltipEl.offsetHeight || 24;
    const viewportW = window.innerWidth;
    const viewportH = window.innerHeight;

    let placement: TooltipPlacement = "bottom";
    let top = triggerRect.bottom + TOOLTIP_OFFSET_PX;

    if (
      top + tooltipHeight > viewportH - VIEWPORT_MARGIN_PX &&
      triggerRect.top - TOOLTIP_OFFSET_PX - tooltipHeight >= VIEWPORT_MARGIN_PX
    ) {
      placement = "top";
      top = triggerRect.top - TOOLTIP_OFFSET_PX - tooltipHeight;
    } else {
      const maxTop = Math.max(VIEWPORT_MARGIN_PX, viewportH - tooltipHeight - VIEWPORT_MARGIN_PX);
      top = Math.min(Math.max(VIEWPORT_MARGIN_PX, top), maxTop);
    }

    const maxLeft = Math.max(VIEWPORT_MARGIN_PX, viewportW - tooltipWidth - VIEWPORT_MARGIN_PX);
    const left = Math.min(Math.max(VIEWPORT_MARGIN_PX, triggerRect.left), maxLeft);

    setPos({
      left: Math.round(left),
      top: Math.round(top),
      placement,
    });
  }, [open, tooltip]);

  useEffect(() => {
    if (!open) return;
    const onScroll = () => handleHide();
    const onResize = () => handleHide();
    const onBlur = () => handleHide();
    const onPointerDown = () => handleHide();
    const unbindEscape = registerEscapeHandler({
      id: "session-status", priority: 35, allowInEditable: true,
      handler: () => { handleHide(); return true; },
    });

    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    window.addEventListener("blur", onBlur);
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("pointerdown", onPointerDown, true);
      unbindEscape();
    };
  }, [open, handleHide]);

  const portalTooltip =
    open && tooltip && typeof document !== "undefined"
      ? createPortal(
          <span
            ref={tooltipRef}
            id={tooltipId}
            className={s.statusTooltip}
            role="tooltip"
            data-status-tooltip="true"
            data-placement={pos?.placement ?? "bottom"}
            style={
              pos
                ? { left: `${pos.left}px`, top: `${pos.top}px` }
                : { left: 0, top: 0, visibility: "hidden" }
            }
          >
            {tooltip}
          </span>,
          document.body,
        )
      : null;

  return (
    <>
      <span
        ref={triggerRef}
        className={s.statusIcon}
        data-session-status={kind}
        role="img"
        aria-label={tooltip}
        aria-describedby={open && tooltip ? tooltipId : undefined}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleHide}
        onFocus={handleShowImmediate}
        onBlur={handleHide}
        onPointerDown={handleHide}
      >
        {renderGlyph(kind)}
      </span>
      {portalTooltip}
    </>
  );
}
