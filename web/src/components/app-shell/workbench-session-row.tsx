import { Popover } from "@hermes/shared-ui";
import { ChatMoreIcon, ModelBrandIcon } from "@hermes/icons";
import type { SessionSummary } from "@hermes/protocol";
import type { SessionVisualState } from "@/lib/session-activity";
import { sessionDisplayTitle } from "@/lib/session-title";
import { lastActivitySec } from "@/lib/sidebar-session-lists";
import { SessionStatusIcon } from "@/components/session-status-icon";
import { SessionRowMenu, type UseSessionRowActions } from "@/components/session-actions";
import type { SessionMoveTarget } from "@/components/session-actions/session-row-menu";
import { compactModelBadge, relTime } from "./workbench-chat-helpers";
import s from "./workbench-sidebar.module.css";

export interface WorkbenchSessionRowProps {
  session: SessionSummary;
  visualState: SessionVisualState;
  active: boolean;
  meta: string;
  now: Date;
  projectName?: string;
  /** When true, the row sits under a collapsible project group header so projectName stays sr-only. */
  groupedUnderProject?: boolean;
  /** Cross-profile tag: localized display label & underlying slug. */
  profileLabel?: string;
  profileSlug?: string;
  pinned: boolean;
  /** True only in the Pinned section when completed, to render the subtle pin and block 1-click archive. */
  pinnedCompleted?: boolean;
  /** True only in non-pinned completed/error rows so they expose the 1-click archive icon button. */
  allowQuickArchive?: boolean;
  menuDisabled?: boolean;
  actions: UseSessionRowActions;
  onClick: () => void;
  onHover?: () => void;
  onBranch: () => void;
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
  meta,
  now,
  projectName,
  groupedUnderProject = false,
  profileLabel,
  profileSlug,
  pinned,
  pinnedCompleted = false,
  allowQuickArchive = false,
  menuDisabled = false,
  actions,
  onClick,
  onHover,
  onBranch,
  branching = false,
  moveTargets,
  currentProjectId,
  onMoveToProject,
  onUnarchive,
}: WorkbenchSessionRowProps) {
  const title = sessionDisplayTitle(session);
  const actionMenuDisabled = menuDisabled || actions.isDeleting || branching;
  const modelLabel = compactModelBadge(session.model);
  const timeText = relTime(lastActivitySec(session), now);
  const showInlineTime = visualState.status !== "running";
  const hasVisibleProject = Boolean(projectName && !groupedUnderProject);
  const hasLeftMeta = Boolean(meta || hasVisibleProject || profileLabel);
  const showMetaRow = hasLeftMeta || Boolean(modelLabel) || Boolean(projectName);
  const profileTitle = profileSlug
    ? profileLabel && profileLabel !== profileSlug
      ? `档案 ${profileLabel} (${profileSlug})`
      : `档案 ${profileSlug}`
    : undefined;

  return (
    <div
      className={s.sessionRow}
      data-active={active ? "true" : undefined}
      data-visual-status={visualState.status}
      role="button"
      tabIndex={0}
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
      <SessionStatusIcon
        status={visualState.status}
        pinnedCompleted={pinnedCompleted}
        onArchive={
          allowQuickArchive && !session.archived
            ? () => actions.handleArchive(session)
            : undefined
        }
        disabled={actionMenuDisabled}
      />
      <div className={s.rowMain}>
        <div className={s.ttl}>
          <span className={s.ttlText}>{title}</span>
          {showInlineTime ? <span className={s.rowTime}>{timeText}</span> : null}
        </div>
        {showMetaRow ? (
          <div className={s.meta}>
            {meta ? (
              <span className={s.metaText} data-status-tone={visualState.status}>
                {meta}
              </span>
            ) : null}
            {projectName ? (
              groupedUnderProject ? (
                <span className={s.srOnly}>{projectName}</span>
              ) : (
                <span className={s.metaProject} title={projectName}>
                  {projectName}
                </span>
              )
            ) : null}
            {profileLabel ? (
              <span className={s.metaProfile} title={profileTitle}>
                {profileLabel}
              </span>
            ) : null}
            {modelLabel ? (
              <span
                className={s.metaModel}
                data-model-badge="true"
                data-align={hasLeftMeta ? "end" : "start"}
                title={session.model ?? undefined}
              >
                <ModelBrandIcon model={session.model} size={12} aria-hidden="true" />
                <span className={s.metaModelText}>{modelLabel}</span>
              </span>
            ) : null}
          </div>
        ) : null}
      </div>
      <Popover.Root
        open={!actionMenuDisabled && actions.openMenuId === session.id}
        onOpenChange={(open) => {
          actions.setOpenMenuId(open && !actionMenuDisabled ? session.id : null);
        }}
      >
        <Popover.Trigger asChild>
          <button
            type="button"
            className={s.rowMore}
            aria-label="对话操作"
            title={menuDisabled ? "对话进行中，暂时无法操作" : "对话操作"}
            disabled={actionMenuDisabled}
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => event.stopPropagation()}
          >
            <ChatMoreIcon size={16} />
          </button>
        </Popover.Trigger>
        <SessionRowMenu
          pinned={pinned}
          archived={Boolean(session.archived)}
          disabled={actionMenuDisabled}
          onTogglePin={() => actions.togglePin(session.id)}
          onRename={() => actions.startRename(session)}
          onBranch={onBranch}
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
}
