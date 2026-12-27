import { Popover } from "@hermes/shared-ui";
import {
  ChatArchiveIcon,
  ChatMoreIcon,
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
import { SessionRowMenu, type UseSessionRowActions } from "@/components/session-actions";
import type { SessionMoveTarget } from "@/components/session-actions/session-row-menu";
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
  projectName?: string;
  /** When true, the row sits under a collapsible project group header so projectName stays sr-only. */
  groupedUnderProject?: boolean;
  /** Cross-profile tag: localized display label & underlying slug. */
  profileLabel?: string;
  profileSlug?: string;
  pinned: boolean;
  /** Enables the hover-revealed 1-click archive button on Row 1 right. */
  allowQuickArchive?: boolean;
  menuDisabled?: boolean;
  actions: UseSessionRowActions;
  onClick: () => void;
  onHover?: () => void;
  onBranch: () => void;
  onCopySessionId?: () => void;
  branching?: boolean;
  moveTargets?: SessionMoveTarget[];
  currentProjectId?: string | null;
  onMoveToProject?: (projectId: string) => void;
  onUnarchive?: () => void;
}

export function WorkbenchSessionRow({
  session,
  visualState,
  active,
  summary,
  displayMode = "standard",
  now,
  projectName,
  groupedUnderProject = false,
  profileLabel,
  profileSlug,
  pinned,
  allowQuickArchive = false,
  menuDisabled = false,
  actions,
  onClick,
  onHover,
  onBranch,
  onCopySessionId,
  branching = false,
  moveTargets,
  currentProjectId,
  onMoveToProject,
  onUnarchive,
}: WorkbenchSessionRowProps) {
  const title = sessionDisplayTitle(session);
  const actionMenuDisabled = menuDisabled || actions.isDeleting || branching;
  const menuOpen = !actionMenuDisabled && actions.openMenuId === session.id;
  const semanticStatus = resolveWorkbenchSemanticStatus(session, visualState, pinned);
  const hoverTime = formatHoverRelativeTime(lastActivitySec(session), now);

  const hasVisibleProject = Boolean(projectName && !groupedUnderProject);
  const hasRestTopMeta = Boolean(hasVisibleProject || profileLabel);
  const showQuickUnarchive = Boolean(session.archived && onUnarchive && !actionMenuDisabled);
  const showQuickArchive = Boolean(!session.archived && allowQuickArchive && !actionMenuDisabled);
  const hasTopActions = !actionMenuDisabled;

  const modelBrand = session.model ? resolveModelBrand({ model: session.model }) : "unknown";
  const modelFallbackLabel =
    session.model && modelBrand === "unknown" ? compactModelBadge(session.model) : "";

  const profileTitle = profileSlug
    ? profileLabel && profileLabel !== profileSlug
      ? `档案 ${profileLabel} (${profileSlug})`
      : `档案 ${profileSlug}`
    : undefined;

  const renderActionButtons = () => (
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
          disabled={actionMenuDisabled}
          onClick={(event) => {
            event.stopPropagation();
            onUnarchive?.();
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
          disabled={actionMenuDisabled}
          onClick={(event) => {
            event.stopPropagation();
            actions.handleArchive(session);
          }}
        >
          <ChatArchiveIcon size={12} aria-hidden="true" />
        </button>
      ) : null}

      <Popover.Root
        open={menuOpen}
        onOpenChange={(open) => {
          actions.setOpenMenuId(open && !actionMenuDisabled ? session.id : null);
        }}
      >
        <Popover.Trigger asChild>
          <button
            type="button"
            className={r.actionBtn}
            aria-label="对话操作"
            title="更多操作"
            disabled={actionMenuDisabled}
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => event.stopPropagation()}
          >
            <ChatMoreIcon size={16} aria-hidden="true" />
          </button>
        </Popover.Trigger>
        <SessionRowMenu
          pinned={pinned}
          archived={Boolean(session.archived)}
          disabled={actionMenuDisabled}
          onTogglePin={() => actions.togglePin(session.id)}
          onRename={() => actions.startRename(session)}
          onBranch={onBranch}
          onCopySessionId={onCopySessionId}
          onExport={() => void actions.handleExport(session)}
          onArchive={() => actions.handleArchive(session)}
          onUnarchive={session.archived ? onUnarchive : undefined}
          onDelete={() => actions.openDeleteDialog([session])}
          moveTargets={moveTargets}
          currentProjectId={currentProjectId}
          onMoveToProject={onMoveToProject}
        />
      </Popover.Root>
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
          <ModelBrandIcon model={session.model} size={16} aria-hidden="true" />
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
        data-menu-open={menuOpen ? "true" : undefined}
        data-session-id={session.id}
        role="button"
        tabIndex={0}
        aria-label={title}
        onClick={onClick}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            onClick();
          }
        }}
        onMouseEnter={onHover}
        onFocus={onHover}
        title={title}
      >
        <div className={r.compactLine}>
          <WorkbenchSessionStatusIcon
            kind={semanticStatus.kind}
            tooltip={semanticStatus.tooltip}
          />
          <span className={r.title}>{title}</span>
          {projectName && groupedUnderProject ? (
            <span className={r.srOnly}>{projectName}</span>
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
            {hasTopActions ? renderActionButtons() : null}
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
      data-menu-open={menuOpen ? "true" : undefined}
      data-session-id={session.id}
      role="button"
      tabIndex={0}
      aria-label={title}
      onClick={onClick}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onClick();
        }
      }}
      onMouseEnter={onHover}
      onFocus={onHover}
      title={title}
    >
      {/* Row 1: Left-aligned title + restrained badges (rest) / quick archive & more menu (hover) */}
      <div className={r.topLine}>
        <span className={r.title}>{title}</span>

        {hasRestTopMeta ? (
          <span
            className={r.topRestMeta}
            data-hide-on-hover={hasTopActions ? "true" : undefined}
          >
            {hasVisibleProject ? (
              <span className={r.projectTag} title={projectName}>
                {projectName}
              </span>
            ) : null}
            {profileLabel ? (
              <span className={r.profileTag} title={profileTitle}>
                {profileLabel}
              </span>
            ) : null}
          </span>
        ) : null}

        {projectName && groupedUnderProject ? (
          <span className={r.srOnly}>{projectName}</span>
        ) : null}

        {hasTopActions ? renderActionButtons() : null}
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
