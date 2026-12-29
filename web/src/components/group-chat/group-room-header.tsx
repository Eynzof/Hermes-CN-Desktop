import { useEffect, useRef, useState, type MouseEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { GroupRoom, GroupRoomMember, GroupRoutingMode } from "@hermes/protocol";
import { ChatPreviewRailIcon } from "@hermes/icons";
import { useShellToolbarSlot } from "@/components/app-shell/shell-toolbar-slot-context";
import { toolSemanticMeta } from "@/components/chat/tool-detail";
import { GroupRoutingPopover } from "@/components/group-chat/group-routing-popover";
import {
  GroupMemberAvatar,
  GroupMemberCard,
  useMemberIdentity,
} from "@/components/group-chat/member-card";
import type { GroupMemberLive } from "@/lib/group-chat/timeline";
import { onWindowDragMouseDown } from "@/lib/window-drag";
import s from "@/routes/group-room.module.css";

function formatElapsedShort(startedAt: number | undefined, nowMs: number): string {
  if (!startedAt) return "";
  const sec = Math.max(1, Math.floor((nowMs - startedAt * 1000) / 1000));
  return `${sec}s`;
}

/** 成员栏里的柔和胶囊：主点击看资料卡，悬停右侧 @ 快捷按钮或 Shift+点击直接 @ 插入输入框。 */
function MemberChip({
  member,
  status,
  lead,
  nowMs,
  onMention,
  onError,
}: {
  member: GroupRoomMember;
  status: GroupMemberLive | undefined;
  lead: boolean;
  nowMs: number;
  onMention: (handle: string) => void;
  onError: (message: string) => void;
}) {
  const { name } = useMemberIdentity(member);
  const chipRef = useRef<HTMLButtonElement | null>(null);
  const isWorking = status?.phase === "working";
  const isQueued = status?.phase === "queued";
  const blobState = isWorking ? (status.tool ? "tool" : "thinking") : "idle";

  const liveTag = isWorking
    ? `${status.tool ? toolSemanticMeta(status.tool).label : "回复中"}${status.startedAt ? ` ${formatElapsedShort(status.startedAt, nowMs)}` : ""}`
    : isQueued
      ? "排队中"
      : "";

  const handleMainClick = (event: MouseEvent<HTMLButtonElement>) => {
    if (event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      onMention(member.handle);
    }
  };

  return (
    <div className={s.memberChipWrap} data-phase={status?.phase ?? "idle"}>
      <GroupMemberCard
        member={member}
        side="bottom"
        onMention={onMention}
        onError={onError}
        trigger={
          <button
            ref={chipRef}
            type="button"
            className={s.memberChip}
            data-phase={status?.phase ?? "idle"}
            data-handle={member.handle}
            onClick={handleMainClick}
          >
            <span className={s.memberAvatarWrap} aria-hidden="true">
              <GroupMemberAvatar
                member={member}
                size={20}
                state={blobState}
                tier={isWorking ? "hero" : "interactive"}
                trackRef={chipRef}
              />
            </span>
            <span className={s.memberName}>{name}</span>
            {lead ? <span className={s.leadBadge}>组长</span> : null}
            {status ? (
              <span
                className={s.dot}
                aria-label={isWorking ? "正在回复" : "排队中"}
              />
            ) : null}
            {liveTag ? <span className={s.memberLiveTag}>{liveTag}</span> : null}
          </button>
        }
      />
      <button
        type="button"
        className={s.quickMentionBtn}
        data-testid={`quick-mention-${member.handle}`}
        aria-label="快捷点名"
        title={`在输入框中 @${member.handle}`}
        onClick={(event) => {
          event.stopPropagation();
          onMention(member.handle);
        }}
      >
        @
      </button>
    </div>
  );
}

export interface GroupRoomHeaderProps {
  headerRef: RefObject<HTMLElement | null>;
  room: GroupRoom;
  members: readonly GroupRoomMember[];
  routing: GroupRoutingMode;
  leadMemberId: string;
  routingModes?: readonly string[] | null;
  routingBusy: boolean;
  live: ReadonlyMap<string, GroupMemberLive>;
  working: boolean;
  maxRounds: number;
  pendingCount: number;
  collabOpen: boolean;
  onToggleCollab: () => void;
  onSelectRouting: (next: { routing: GroupRoutingMode; leadMemberId?: string }) => Promise<void> | void;
  onMention: (handle: string) => void;
  onError: (message: string) => void;
}

export function GroupRoomHeader({
  headerRef,
  room,
  members,
  routing,
  leadMemberId,
  routingModes,
  routingBusy,
  live,
  working,
  maxRounds,
  pendingCount,
  collabOpen,
  onToggleCollab,
  onSelectRouting,
  onMention,
  onError,
}: GroupRoomHeaderProps) {
  const toolbarSlot = useShellToolbarSlot();

  const hasWorkingTimer = Array.from(live.values()).some(
    (m) => m.phase === "working" && Boolean(m.startedAt),
  );
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!hasWorkingTimer) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [hasWorkingTimer]);

  const currentRound = Array.from(live.values()).reduce((max, row) => {
    const r = row.roundIndex ?? 0;
    return r > max ? r : max;
  }, 0);

  const collabToggleButton = (
    <button
      type="button"
      className={s.collabToggleBtn}
      data-active={collabOpen ? "true" : undefined}
      data-has-badge={pendingCount > 0 ? "true" : undefined}
      data-testid="group-collab-toggle"
      aria-label={collabOpen ? "收起群协作面板" : "打开群协作面板"}
      aria-pressed={collabOpen}
      title={collabOpen ? "收起群协作面板" : "打开群协作面板"}
      onClick={onToggleCollab}
    >
      <ChatPreviewRailIcon size={20} aria-hidden="true" />
      {pendingCount > 0 ? (
        <span className={s.collabBadge} aria-hidden="true">
          {pendingCount}
        </span>
      ) : null}
    </button>
  );

  return (
    <header
      ref={headerRef}
      className={s.frostedHeader}
      data-testid="group-frosted-header"
      data-right-pane-open={collabOpen ? "true" : undefined}
    >
      <div className={s.frostedBackdrop} aria-hidden="true" />
      <div
        className={s.headerTop}
        data-window-drag
        onMouseDown={onWindowDragMouseDown}
      >
        <div className={s.titleGroup}>
          <h1 className={s.titleText} title={room.name}>
            {room.name}
          </h1>
          <GroupRoutingPopover
            routing={routing}
            leadMemberId={leadMemberId}
            members={members}
            modes={routingModes}
            busy={routingBusy}
            onSelectRouting={onSelectRouting}
          />
          {working || currentRound > 0 ? (
            <span className={s.roundPill} data-testid="group-round-pill">
              <span className={s.roundDot} aria-hidden="true" />
              <span>
                {currentRound > 0 ? `第 ${currentRound}/${maxRounds} 轮` : "讨论进行中"}
              </span>
            </span>
          ) : null}
        </div>

        <div className={s.headerActions} data-no-drag>
          {toolbarSlot?.trailingSlot
            ? createPortal(collabToggleButton, toolbarSlot.trailingSlot)
            : collabToggleButton}
        </div>
      </div>

      <div className={s.memberBar} data-no-drag>
        <div className={s.memberList} aria-label="群成员">
          {members.map((member) => (
            <MemberChip
              key={member.member_id}
              member={member}
              status={live.get(member.member_id)}
              lead={routing === "lead" && leadMemberId === member.member_id}
              nowMs={nowMs}
              onMention={onMention}
              onError={onError}
            />
          ))}
        </div>
      </div>
    </header>
  );
}
