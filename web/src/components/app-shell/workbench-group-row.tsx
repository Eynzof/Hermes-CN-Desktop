import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import type { GroupRoom } from "@hermes/protocol";
import {
  ChatMoreIcon,
  ChatMuteIcon,
  ChatPinIcon,
  ChatUnarchiveIcon,
  NavGroupsIcon,
} from "@hermes/icons";
import { Button } from "@hermes/shared-ui";
import { ProfileAvatar } from "@/components/bots/profile-avatar";
import { toolSemanticMeta } from "@/components/chat/tool-detail";
import { ROUTING_LABELS } from "@/lib/group-chat/labels";
import { GROUP_NAME_MAX_CHARS } from "@/lib/group-chat/roster";
import type { GroupRoomRuntimeSummary } from "@/stores/group-chat-ui";
import type { PendingArchiveEntry } from "./use-pending-archive-queue";
import { relTime } from "./workbench-chat-helpers";
import g from "./workbench-groups-pane.module.css";
import s from "./workbench-sidebar.module.css";

export interface WorkbenchGroupRowProps {
  room: GroupRoom;
  active: boolean;
  pinned: boolean;
  muted: boolean;
  archived: boolean;
  renaming: boolean;
  menuOpen: boolean;
  pendingArchive: PendingArchiveEntry | null;
  summary?: GroupRoomRuntimeSummary;
  now: Date;
  onSelect: () => void;
  onPrefetch?: () => void;
  onCancelPrefetch?: () => void;
  onOpenMenu: (x: number, y: number) => void;
  onCommitRename: (nextName: string) => void;
  onCancelRename: () => void;
  onCancelArchive: () => void;
  onCommitArchiveNow: () => void;
  onUnarchive: () => void;
}

function runningStatusText(summary: GroupRoomRuntimeSummary): string {
  const who = summary.activeMemberName || "成员";
  const action = summary.activeTool ? `${toolSemanticMeta(summary.activeTool).label}中` : "回复中";
  const round = summary.roundIndex && summary.roundIndex > 0 ? ` · 第 ${summary.roundIndex} 轮` : "";
  return `${who} ${action}${round}`;
}

export function WorkbenchGroupRow({
  room,
  active,
  pinned,
  muted,
  archived,
  renaming,
  menuOpen,
  pendingArchive,
  summary,
  now,
  onSelect,
  onPrefetch,
  onCancelPrefetch,
  onOpenMenu,
  onCommitRename,
  onCancelRename,
  onCancelArchive,
  onCommitArchiveNow,
  onUnarchive,
}: WorkbenchGroupRowProps) {
  const rowRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [draftName, setDraftName] = useState(room.name);
  const committedRef = useRef(false);

  useEffect(() => {
    if (!renaming) return;
    setDraftName(room.name);
    committedRef.current = false;
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
  }, [renaming, room.name]);

  const members = room.members ?? [];
  const previewMembers = members.slice(0, 3);
  const hasPending = Boolean(summary && summary.pendingCount > 0);
  const isWorking = Boolean(summary?.working);
  const statusTone: "pending" | "working" | undefined = hasPending
    ? "pending"
    : isWorking
      ? "working"
      : undefined;

  const commit = () => {
    if (committedRef.current) return;
    committedRef.current = true;
    const trimmed = draftName.trim();
    if (!trimmed || trimmed === room.name) {
      onCancelRename();
      return;
    }
    onCommitRename(trimmed);
  };

  const handleRenameKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      commit();
    } else if (event.key === "Escape") {
      event.preventDefault();
      committedRef.current = true;
      onCancelRename();
    }
  };

  const handleContextMenu = (event: MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    onOpenMenu(event.clientX, event.clientY);
  };

  const handleMoreClick = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    onOpenMenu(rect.left, rect.bottom + 4);
  };

  if (pendingArchive) {
    const isCollapsing = pendingArchive.phase === "collapsing";
    return (
      <div
        className={g.archiveWrap}
        data-archive-phase={pendingArchive.phase}
        data-testid={`group-pending-archive-${room.room_id}`}
        role="status"
        aria-live="polite"
      >
        <div className={g.archiveTray}>
          <span className={g.archiveLabel} title={room.name}>
            {isCollapsing ? "即将归档" : `即将归档 · ${pendingArchive.remainingSec}s`}
          </span>
          <div className={g.archiveActions}>
            <Button
              type="button"
              variant="outline"
              tone="neutral"
              size="xs"
              className={g.archiveUndoBtn}
              data-archive-undo-btn="true"
              aria-label={`撤销归档「${room.name}」`}
              disabled={isCollapsing}
              onClick={onCancelArchive}
            >
              撤销
            </Button>
            <Button
              type="button"
              variant="solid"
              tone="accent"
              size="xs"
              className={g.archiveCommitNowBtn}
              data-archive-commit-now-btn="true"
              aria-label={`立即归档「${room.name}」`}
              disabled={isCollapsing}
              onClick={onCommitArchiveNow}
            >
              立即归档
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={rowRef}
      className={g.groupRowWrap}
      data-active={active ? "true" : undefined}
      data-menu-open={menuOpen ? "true" : undefined}
      data-room-id={room.room_id}
      data-testid="workbench-group-row"
      onContextMenu={handleContextMenu}
    >
      <button
        type="button"
        className={g.groupRowBtn}
        data-active={active ? "true" : undefined}
        onClick={renaming ? undefined : onSelect}
        onMouseEnter={renaming ? undefined : onPrefetch}
        onMouseLeave={onCancelPrefetch}
        onFocus={renaming ? undefined : onPrefetch}
        onBlur={onCancelPrefetch}
        title={room.name}
      >
        <span className={g.avatarCol} aria-hidden="true">
          {statusTone && !muted ? (
            <span className={g.liveDot} data-tone={statusTone} />
          ) : null}
          <span className={g.groupAvatars}>
            {previewMembers.length > 0 ? (
              previewMembers.map((member, index) => (
                <span key={member.member_id} className={g.groupAvatarCell}>
                  <ProfileAvatar
                    profile={member.profile || member.member_id}
                    size={16}
                    tier="subtle"
                    trackRef={rowRef}
                    enterDelayMs={index * 40}
                  />
                </span>
              ))
            ) : (
              <NavGroupsIcon size={16} />
            )}
          </span>
        </span>

        <span className={s.rowMain}>
          <span className={g.titleLine}>
            {renaming ? (
              <input
                ref={inputRef}
                type="text"
                className={g.renameInput}
                value={draftName}
                maxLength={GROUP_NAME_MAX_CHARS}
                aria-label="重命名群聊"
                onClick={(event) => event.stopPropagation()}
                onChange={(event) => setDraftName(event.target.value)}
                onKeyDown={handleRenameKeyDown}
                onBlur={commit}
              />
            ) : (
              <span className={s.ttlText}>{room.name}</span>
            )}
            <span className={g.titleRight}>
              {muted ? (
                <ChatMuteIcon
                  size={12}
                  className={g.microIcon}
                  aria-label="已静音"
                />
              ) : null}
              {pinned && !archived ? (
                <ChatPinIcon
                  size={12}
                  className={g.microIcon}
                  aria-label="已置顶"
                />
              ) : null}
              {room.updated_at ? (
                <span className={s.rowTime}>{relTime(room.updated_at, now)}</span>
              ) : null}
            </span>
          </span>

          <span className={g.metaLine}>
            {hasPending ? (
              <span className={g.statusText} data-tone="pending">
                {summary?.pendingMemberName
                  ? `需你确认 · ${summary.pendingMemberName}`
                  : `待处理 · ${summary?.pendingCount ?? 1} 项`}
              </span>
            ) : isWorking && summary ? (
              <span className={g.statusText} data-tone="working">
                {runningStatusText(summary)}
              </span>
            ) : (
              <>
                {summary?.routing ? (
                  <span className={g.modeTag}>
                    {ROUTING_LABELS[summary.routing].title}
                  </span>
                ) : null}
                <span className={s.metaText}>{members.length} 位成员</span>
              </>
            )}
          </span>
        </span>
      </button>

      {archived ? (
        <button
          type="button"
          className={g.rowActionBtn}
          aria-label={`恢复群聊 ${room.name}`}
          title="恢复群聊"
          onClick={(event) => {
            event.stopPropagation();
            onUnarchive();
          }}
        >
          <ChatUnarchiveIcon size={12} aria-hidden="true" />
        </button>
      ) : !renaming ? (
        <button
          type="button"
          className={g.rowActionBtn}
          aria-label={`更多操作 ${room.name}`}
          title="更多操作"
          onClick={handleMoreClick}
        >
          <ChatMoreIcon size={12} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}
