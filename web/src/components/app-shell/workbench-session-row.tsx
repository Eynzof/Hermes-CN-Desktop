import { memo, type MouseEvent } from "react";
import {
  ChatArchiveIcon,
  ChatUnarchiveIcon,
  ModelBrandIcon,
  resolveModelBrand,
} from "@hermes/icons";
import type { SessionSummary } from "@hermes/protocol";
import type { SessionVisualState } from "@/lib/session-activity";
import { sessionDisplayTitle } from "@/lib/session-title";
import { lastActivitySec } from "@/lib/sidebar-session-lists";
import {
  formatHoverRelativeTime,
  resolveWorkbenchSemanticStatus,
} from "@/lib/workbench-session-summary";
import type { WorkbenchDisplayMode } from "@/lib/workbench-view-prefs";
import { compactModelBadge } from "./workbench-chat-helpers";
import { WorkbenchSessionStatusIcon } from "./workbench-session-status-icon";
import r from "./workbench-session-row.module.css";

export interface WorkbenchSessionRowProps {
  session: SessionSummary;
  visualState: SessionVisualState;
  active: boolean;
  /** Second-line cleaned summary / live status text (never a timestamp). */
  summary: string;
  /** Standard (2-row) vs Compact (1-row dense) display mode. */
  displayMode?: WorkbenchDisplayMode;
  now: Date;
  /** Optional virtual folder label shown on ungrouped/active rows (sr-only when nested inside folder). */
  folderName?: string;
  /** When true, the row sits under a collapsible folder header so folderName stays sr-only. */
  groupedUnderFolder?: boolean;
  /** Cross-profile tag: localized display label & underlying slug. */
  profileLabel?: string;
  profileSlug?: string;
  pinned: boolean;
  /** Enables the hover-revealed 1-click archive button on Row 1 right. */
  allowQuickArchive?: boolean;
  actionsDisabled?: boolean;
  /** True while this row's right-click context menu is open. */
  contextMenuOpen?: boolean;
  onClick: (session: SessionSummary) => void;
  onHover?: (session: SessionSummary) => void;
  onContextMenu?: (session: SessionSummary, event: MouseEvent<HTMLDivElement>) => void;
  onQuickArchive?: (session: SessionSummary) => void;
  onUnarchive?: (session: SessionSummary) => void;
}

function WorkbenchSessionRowInner({
  session,
  visualState,
  active,
  summary,
  displayMode = "standard",
  now,
  folderName,
  groupedUnderFolder = false,
  profileLabel,
  profileSlug,
  pinned,
  allowQuickArchive = false,
  actionsDisabled = false,
  contextMenuOpen = false,
  onClick,
  onHover,
  onContextMenu,
  onQuickArchive,
  onUnarchive,
}: WorkbenchSessionRowProps) {
  const title = sessionDisplayTitle(session);
  const semanticStatus = resolveWorkbenchSemanticStatus(session, visualState, pinned);
  const hoverTime = formatHoverRelativeTime(lastActivitySec(session), now);

  const hasVisibleFolder = Boolean(folderName && !groupedUnderFolder);
  const hasRestTopMeta = Boolean(hasVisibleFolder || profileLabel);
  const showQuickUnarchive = Boolean(session.archived && onUnarchive && !actionsDisabled);
  const showQuickArchive = Boolean(
    !session.archived && allowQuickArchive && onQuickArchive && !actionsDisabled,
  );
  const hasTopActions = showQuickUnarchive || showQuickArchive;

  const modelBrand = session.model ? resolveModelBrand({ model: session.model }) : "unknown";
  const modelFallbackLabel =
    session.model && modelBrand === "unknown" ? compactModelBadge(session.model) : "";

  const profileTitle = profileSlug
    ? profileLabel && profileLabel !== profileSlug
      ? `档案 ${profileLabel} (${profileSlug})`
      : `档案 ${profileSlug}`
    : undefined;

  const handleClick = () => {
    onClick(session);
  };
  const handleHover = onHover ? () => onHover(session) : undefined;
  const handleContextMenu = onContextMenu
    ? (event: MouseEvent<HTMLDivElement>) => onContextMenu(session, event)
    : undefined;

  const renderQuickArchiveButton = () => (
    <div
      className={r.topActions}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      {showQuickUnarchive ? (
        <button
          type="button"
          className={r.actionBtn}
          data-unarchive-action="true"
          aria-label="取消归档"
          title="取消归档"
          disabled={actionsDisabled}
          onClick={(event) => {
            event.stopPropagation();
            onUnarchive?.(session);
          }}
        >
          <ChatUnarchiveIcon size={12} aria-hidden="true" />
        </button>
      ) : showQuickArchive ? (
        <button
          type="button"
          className={r.actionBtn}
          data-archive-action="true"
          aria-label="归档对话"
          title="归档"
          disabled={actionsDisabled}
          onClick={(event) => {
            event.stopPropagation();
            onQuickArchive?.(session);
          }}
        >
          <ChatArchiveIcon size={12} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );

  const renderBrandSlot = (hideOnHover: boolean) =>
    session.model ? (
      <span
        className={r.brandSlot}
        data-model-badge="true"
        data-hide-on-hover={hideOnHover ? "true" : undefined}
        data-has-hover-time={!hideOnHover && hoverTime ? "true" : undefined}
        title={session.model}
      >
        {modelBrand !== "unknown" ? (
          <ModelBrandIcon model={session.model} size={12} aria-hidden="true" />
        ) : (
          <span className={r.brandFallbackBadge}>{modelFallbackLabel}</span>
        )}
      </span>
    ) : null;

  if (displayMode === "compact") {
    return (
      <div
        className={r.row}
        data-display-mode="compact"
        data-active={active ? "true" : undefined}
        data-visual-status={visualState.status}
        data-semantic-status={semanticStatus.kind}
        data-menu-open={contextMenuOpen ? "true" : undefined}
        data-session-id={session.id}
        role="button"
        tabIndex={0}
        aria-label={title}
        onClick={handleClick}
        onContextMenu={handleContextMenu}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            handleClick();
          }
        }}
        onMouseEnter={handleHover}
        onFocus={handleHover}
        title={title}
      >
        <div className={r.compactLine}>
          <WorkbenchSessionStatusIcon
            kind={semanticStatus.kind}
            tooltip={semanticStatus.tooltip}
          />
          <span className={r.title}>{title}</span>
          {folderName && groupedUnderFolder ? (
            <span className={r.srOnly}>{folderName}</span>
          ) : null}
          <div className={r.compactRight}>
            {profileLabel ? (
              <span
                className={r.profileTag}
                data-hide-on-hover={hasTopActions ? "true" : undefined}
                title={profileTitle}
              >
                {profileLabel}
              </span>
            ) : null}
            {renderBrandSlot(hasTopActions)}
            {hasTopActions ? renderQuickArchiveButton() : null}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className={r.row}
      data-display-mode="standard"
      data-active={active ? "true" : undefined}
      data-visual-status={visualState.status}
      data-semantic-status={semanticStatus.kind}
      data-menu-open={contextMenuOpen ? "true" : undefined}
      data-session-id={session.id}
      role="button"
      tabIndex={0}
      aria-label={title}
      onClick={handleClick}
      onContextMenu={handleContextMenu}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          handleClick();
        }
      }}
      onMouseEnter={handleHover}
      onFocus={handleHover}
      title={title}
    >
      {/* Row 1: Left-aligned title + restrained badges (rest) / 1-click archive button (hover) */}
      <div className={r.topLine}>
        <span className={r.title}>{title}</span>

        {hasRestTopMeta ? (
          <span
            className={r.topRestMeta}
            data-hide-on-hover={hasTopActions ? "true" : undefined}
          >
            {hasVisibleFolder ? (
              <span className={r.projectTag} title={folderName}>
                {folderName}
              </span>
            ) : null}
            {profileLabel ? (
              <span className={r.profileTag} title={profileTitle}>
                {profileLabel}
              </span>
            ) : null}
          </span>
        ) : null}

        {folderName && groupedUnderFolder ? (
          <span className={r.srOnly}>{folderName}</span>
        ) : null}

        {hasTopActions ? renderQuickArchiveButton() : null}
      </div>

      {/* Row 2: Non-clickable semantic status icon + summary + brand icon (rest) / relative time (hover) */}
      <div className={r.bottomLine}>
        <div className={r.bottomLeft}>
          <WorkbenchSessionStatusIcon
            kind={semanticStatus.kind}
            tooltip={semanticStatus.tooltip}
          />
          <span
            className={r.summaryText}
            data-status-tone={visualState.status}
            data-row-summary="true"
          >
            {summary}
          </span>
        </div>

        <div className={r.bottomRight}>
          {renderBrandSlot(false)}
          {hoverTime ? (
            <span className={r.hoverTime} data-hover-time="true">
              {hoverTime}
            </span>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function areVisualStatesEqual(a: SessionVisualState, b: SessionVisualState): boolean {
  return (
    a === b ||
    (a.status === b.status &&
      a.pendingHumanCount === b.pendingHumanCount &&
      a.pendingApprovalCount === b.pendingApprovalCount &&
      a.waitingTaskCount === b.waitingTaskCount &&
      a.waitingKind === b.waitingKind &&
      a.interrupted === b.interrupted)
  );
}

function areWorkbenchSessionRowPropsEqual(
  prev: WorkbenchSessionRowProps,
  next: WorkbenchSessionRowProps,
): boolean {
  return (
    prev.session === next.session &&
    areVisualStatesEqual(prev.visualState, next.visualState) &&
    prev.active === next.active &&
    prev.summary === next.summary &&
    prev.displayMode === next.displayMode &&
    prev.now.getTime() === next.now.getTime() &&
    prev.folderName === next.folderName &&
    prev.groupedUnderFolder === next.groupedUnderFolder &&
    prev.profileLabel === next.profileLabel &&
    prev.profileSlug === next.profileSlug &&
    prev.pinned === next.pinned &&
    prev.allowQuickArchive === next.allowQuickArchive &&
    prev.actionsDisabled === next.actionsDisabled &&
    prev.contextMenuOpen === next.contextMenuOpen &&
    prev.onClick === next.onClick &&
    prev.onHover === next.onHover &&
    prev.onContextMenu === next.onContextMenu &&
    prev.onQuickArchive === next.onQuickArchive &&
    prev.onUnarchive === next.onUnarchive
  );
}

export const WorkbenchSessionRow = memo(
  WorkbenchSessionRowInner,
  areWorkbenchSessionRowPropsEqual,
);
WorkbenchSessionRow.displayName = "WorkbenchSessionRow";
