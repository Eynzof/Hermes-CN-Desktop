import type { KeyboardEvent, MouseEvent } from "react";
import type { SessionVisualStatus } from "@/lib/session-activity";
import s from "./session-status-icon.module.css";

export type SessionStatusGlyphKind = SessionVisualStatus | "pinned_completed";

export const SESSION_STATUS_LABELS: Record<SessionStatusGlyphKind, string> = {
  needs_human: "待人工确认",
  running: "进行中",
  waiting: "后台等待中",
  error: "异常或已中断",
  completed: "已完成",
  pinned_completed: "已置顶",
};

export interface SessionStatusIconProps {
  status: SessionVisualStatus;
  /** When true for a completed session, renders the subtle pin glyph and disables 1-click archive. */
  pinnedCompleted?: boolean;
  /** Optional 1-click archive handler (active only for non-pinned `completed` or `error` rows). */
  onArchive?: () => void;
  /** Accessible label for the 1-click archive button (defaults to "归档对话"). */
  archiveAriaLabel?: string;
  /** Tooltip title for the 1-click archive button (defaults to "点击直接归档"). */
  archiveTitle?: string;
  /** Disables the 1-click archive action when row actions are locked. */
  disabled?: boolean;
  /** Marks non-interactive indicator as purely decorative (`aria-hidden="true"`). */
  decorative?: boolean;
  /** Enables spin animation for `running` status (defaults to `false` when `decorative` is true). */
  animated?: boolean;
  /** Optional custom accessible label for non-interactive mode. */
  label?: string;
  /** Optional custom tooltip for non-interactive mode. */
  title?: string;
  className?: string;
}

function RunningGlyph({ animated }: { animated: boolean }) {
  return (
    <svg
      className={animated ? `${s.svg} ${s.runningGlyph}` : s.svg}
      width={16}
      height={16}
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
    >
      <circle
        cx="10"
        cy="10"
        r="7"
        stroke="currentColor"
        strokeOpacity="0.22"
        strokeWidth="2.1"
      />
      <path
        d="M10 3A7 7 0 1 1 3.94 13.5"
        stroke="currentColor"
        strokeWidth="2.1"
        strokeLinecap="round"
      />
    </svg>
  );
}

function NeedsHumanGlyph() {
  return (
    <svg
      className={s.svg}
      width={16}
      height={16}
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
    >
      <circle
        cx="10"
        cy="10"
        r="7.25"
        fill="var(--status-tint)"
        stroke="currentColor"
        strokeWidth="1.6"
      />
      <path d="M10 6.5V10.6" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      <circle cx="10" cy="13.4" r="0.95" fill="currentColor" />
    </svg>
  );
}

function WaitingGlyph() {
  return (
    <svg
      className={s.svg}
      width={16}
      height={16}
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
    >
      <circle
        cx="10"
        cy="10"
        r="7.25"
        fill="var(--status-tint)"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <path
        d="M10 6.4V10L12.6 11.6"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function ErrorGlyph() {
  return (
    <svg
      className={s.svg}
      width={16}
      height={16}
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
    >
      <circle
        cx="10"
        cy="10"
        r="7.25"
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

function CompletedCheckGlyph() {
  return (
    <svg
      className={s.svg}
      width={16}
      height={16}
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
    >
      <circle
        cx="10"
        cy="10"
        r="7.25"
        fill="var(--status-tint)"
        stroke="currentColor"
        strokeWidth="1.6"
      />
      <path
        d="M6.8 10.2L9.05 12.45L13.35 7.85"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function ArchiveTrayGlyph() {
  return (
    <svg
      className={s.svg}
      width={16}
      height={16}
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
    >
      <rect
        x="2.75"
        y="3.75"
        width="14.5"
        height="3.2"
        rx="1.1"
        fill="var(--status-tint)"
        stroke="currentColor"
        strokeWidth="1.45"
      />
      <path
        d="M4.2 7V14.4C4.2 15.28 4.92 16 5.8 16H14.2C15.08 16 15.8 15.28 15.8 14.4V7"
        fill="var(--status-tint)"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinejoin="round"
      />
      <path d="M8.1 10.6H11.9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

function PinnedCompletedGlyph() {
  return (
    <svg
      className={s.svg}
      width={16}
      height={16}
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M12.6 3.7L16.3 7.4L14.5 9.2L13.4 8.9L10.9 11.4L11.4 13.7L9.9 15.2L7.3 12.6L4.2 15.7L7.3 12.6L4.8 10.1L6.3 8.6L8.6 9.1L11.1 6.6L10.8 5.5L12.6 3.7Z"
        fill="var(--status-tint)"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </svg>
  );
}

function renderGlyph(kind: SessionStatusGlyphKind, animated: boolean) {
  switch (kind) {
    case "needs_human":
      return <NeedsHumanGlyph />;
    case "running":
      return <RunningGlyph animated={animated} />;
    case "waiting":
      return <WaitingGlyph />;
    case "error":
      return <ErrorGlyph />;
    case "pinned_completed":
      return <PinnedCompletedGlyph />;
    case "completed":
      return <CompletedCheckGlyph />;
  }
}

const TONE_CLASS: Record<SessionStatusGlyphKind, string> = {
  needs_human: s.needsHuman,
  running: s.running,
  waiting: s.waiting,
  error: s.error,
  completed: s.completed,
  pinned_completed: s.pinnedCompleted,
};

export function SessionStatusIcon({
  status,
  pinnedCompleted = false,
  onArchive,
  archiveAriaLabel = "归档对话",
  archiveTitle = "点击直接归档",
  disabled = false,
  decorative = false,
  animated,
  label,
  title,
  className,
}: SessionStatusIconProps) {
  const isAnimated = animated ?? !decorative;
  const glyphKind: SessionStatusGlyphKind =
    pinnedCompleted && status === "completed" ? "pinned_completed" : status;
  const canOneClickArchive =
    Boolean(onArchive) &&
    !pinnedCompleted &&
    (status === "completed" || status === "error");

  if (canOneClickArchive && onArchive) {
    const handleArchiveClick = (event: MouseEvent<HTMLButtonElement>) => {
      event.stopPropagation();
      if (!disabled) onArchive();
    };
    const handleArchiveKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
      if (event.key === "Enter" || event.key === " ") {
        event.stopPropagation();
      }
    };

    const buttonClass = [
      s.slot,
      TONE_CLASS[glyphKind],
      s.archiveAction,
      s.swappable,
      className ?? "",
    ]
      .filter(Boolean)
      .join(" ");

    const primaryGlyph = status === "error" ? <ErrorGlyph /> : <CompletedCheckGlyph />;

    return (
      <button
        type="button"
        className={buttonClass}
        data-session-status={glyphKind}
        data-archive-action="true"
        aria-label={archiveAriaLabel}
        title={archiveTitle}
        disabled={disabled}
        onClick={handleArchiveClick}
        onKeyDown={handleArchiveKeyDown}
      >
        <span className={`${s.glyphLayer} ${s.primaryGlyphLayer}`}>
          {primaryGlyph}
        </span>
        <span className={`${s.glyphLayer} ${s.hoverArchiveLayer}`}>
          <ArchiveTrayGlyph />
        </span>
      </button>
    );
  }

  const accessibleLabel = label ?? SESSION_STATUS_LABELS[glyphKind];
  const spanClass = [s.slot, TONE_CLASS[glyphKind], className ?? ""]
    .filter(Boolean)
    .join(" ");

  return (
    <span
      className={spanClass}
      data-session-status={glyphKind}
      data-animated={glyphKind === "running" ? (isAnimated ? "true" : "false") : undefined}
      role={decorative ? undefined : "img"}
      aria-label={decorative ? undefined : accessibleLabel}
      aria-hidden={decorative ? "true" : undefined}
      title={title ?? (decorative ? undefined : accessibleLabel)}
    >
      {renderGlyph(glyphKind, isAnimated)}
    </span>
  );
}
