import { useRef } from "react";
import { Popover } from "@hermes/shared-ui";
import { ChatMoreIcon, ChatPinIcon } from "@hermes/icons";
import type { SessionSummary } from "@hermes/protocol";
import { SessionStatusIcon } from "@/components/session-status-icon";
import { SessionUnreadDot } from "@/components/session-origin-badge";
import { SessionRowMenu } from "@/components/session-actions";
import { sessionDisplayTitle } from "@/lib/session-title";
import { getSourceMeta } from "@/lib/source-meta";
import type { SessionVisualState } from "@/lib/session-activity";
import { HistoryModelCell, HistoryProfileBadge, HistorySourceBadge } from "./history-badges";
import s from "./history.module.css";

export interface HistorySessionRowProps {
  session: SessionSummary;
  rowKey: string;
  owner: string;
  ownerLabel?: string;
  visualState: SessionVisualState;
  statusKind: "running" | "done" | "failed";
  bulkMode: boolean;
  bulkBusy: boolean;
  selected: boolean;
  pinned: boolean;
  unread: boolean;
  live: boolean;
  menuOpen: boolean;
  branching: boolean;
  archivedScope: boolean;
  workspacePath: string;
  workspaceName: string;
  updatedDisplay: string;
  onSelect: (session: SessionSummary, shiftKey?: boolean) => void;
  onToggleSelected: (rowKey: string, checked: boolean, shiftKey?: boolean) => void;
  onHover: (session: SessionSummary) => void;
  onLeave: () => void;
  onOpenMenu: (rowKey: string) => void;
  onCloseMenu: () => void;
  onTogglePin: (sessionId: string, owner: string) => void;
  onRename: (session: SessionSummary) => void;
  onBranch: (session: SessionSummary) => void;
  onExport: (session: SessionSummary) => void;
  onArchive: (session: SessionSummary) => void;
  onUnarchive: (session: SessionSummary) => void;
  onDelete: (session: SessionSummary) => void;
}

export function HistorySessionRow({
  session,
  rowKey,
  owner,
  ownerLabel,
  visualState,
  statusKind,
  bulkMode,
  bulkBusy,
  selected,
  pinned,
  unread,
  live,
  menuOpen,
  branching,
  archivedScope,
  workspacePath,
  workspaceName,
  updatedDisplay,
  onSelect,
  onToggleSelected,
  onHover,
  onLeave,
  onOpenMenu,
  onCloseMenu,
  onTogglePin,
  onRename,
  onBranch,
  onExport,
  onArchive,
  onUnarchive,
  onDelete,
}: HistorySessionRowProps) {
  const meta = getSourceMeta(session.source);
  const menuDisabled = live || bulkBusy;
  const pendingShiftRef = useRef(false);

  return (
    <div
      className={s.convRow}
      data-status={statusKind}
      data-visual-status={visualState.status}
      data-selected={selected ? "true" : undefined}
      data-bulk={bulkMode ? "true" : undefined}
      onClick={(event) => onSelect(session, event.shiftKey)}
      onMouseEnter={() => onHover(session)}
      onMouseLeave={onLeave}
    >
      {bulkMode ? (
        <span className={s.cellSelect}>
          <input
            type="checkbox"
            checked={selected}
            disabled={bulkBusy}
            aria-label={`选择对话 ${sessionDisplayTitle(session)}`}
            onChange={(event) => {
              const shiftKey = pendingShiftRef.current;
              pendingShiftRef.current = false;
              onToggleSelected(rowKey, event.currentTarget.checked, shiftKey);
            }}
            onClick={(event) => {
              event.stopPropagation();
              pendingShiftRef.current = event.shiftKey;
            }}
          />
        </span>
      ) : null}
      <span className={s.cellTitle}>
        <SessionStatusIcon
          status={visualState.status}
          pinnedCompleted={pinned && visualState.status === "completed"}
        />
        {pinned && visualState.status !== "completed" ? (
          <ChatPinIcon size={12} className={s.titlePin} aria-hidden="true" />
        ) : null}
        <span className={s.titleText}>{sessionDisplayTitle(session)}</span>
        {unread ? <SessionUnreadDot /> : null}
        {ownerLabel ? (
          <HistoryProfileBadge label={ownerLabel} title={`所属档案：${owner}`} />
        ) : null}
        {visualState.status === "needs_human" ? (
          <span className={s.statusTag} data-tone="needs_human">
            {visualState.pendingApprovalCount > 0
              ? `待确认 · ${visualState.pendingApprovalCount}`
              : "待确认"}
          </span>
        ) : visualState.status === "waiting" ? (
          <span className={s.statusTag} data-tone="waiting">
            {visualState.waitingTaskCount > 0
              ? `等待中 · ${visualState.waitingTaskCount}`
              : "等待中"}
          </span>
        ) : null}
      </span>
      <HistorySourceBadge meta={meta} session={session} />
      <HistoryModelCell model={session.model} />
      <span className={s.cellMono} title={workspacePath || undefined}>
        {workspaceName || "—"}
      </span>
      <span className={s.cellTimestamp}>{updatedDisplay}</span>
      {menuOpen ? (
        <Popover.Root
          open
          onOpenChange={(open) => {
            if (!open) onCloseMenu();
          }}
        >
          <Popover.Trigger asChild>
            <button
              type="button"
              className={s.cellMore}
              aria-label="对话操作"
              title="对话操作"
              onClick={(event) => event.stopPropagation()}
            >
              <ChatMoreIcon size={16} />
            </button>
          </Popover.Trigger>
          <SessionRowMenu
            pinned={pinned}
            disabled={branching}
            archived={archivedScope}
            onTogglePin={() => onTogglePin(session.id, owner)}
            onRename={() => onRename(session)}
            onBranch={() => onBranch(session)}
            onExport={() => onExport(session)}
            onArchive={() => onArchive(session)}
            onUnarchive={() => onUnarchive(session)}
            onDelete={() => onDelete(session)}
          />
        </Popover.Root>
      ) : (
        <button
          type="button"
          className={s.cellMore}
          aria-label="对话操作"
          aria-haspopup="menu"
          aria-expanded="false"
          title={live ? "对话进行中，暂时无法操作" : "对话操作"}
          disabled={menuDisabled}
          onClick={(event) => {
            event.stopPropagation();
            if (!menuDisabled) onOpenMenu(rowKey);
          }}
        >
          <ChatMoreIcon size={16} />
        </button>
      )}
    </div>
  );
}
