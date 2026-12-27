import { useEffect, useState } from "react";
import type { GroupRoomMember } from "@hermes/protocol";
import { Button } from "@hermes/shared-ui";
import { ChatStopIcon } from "@hermes/icons";
import type { BlobMotionState } from "@/components/bots/blob-avatar";
import { toolSemanticMeta } from "@/components/chat/tool-detail";
import type { GroupMemberLive } from "@/lib/group-chat/timeline";
import {
  GroupMemberAvatar,
  GroupMemberCard,
  useMemberIdentity,
  useMemberName,
} from "./member-card";
import s from "./group-timeline.module.css";

function liveToolActionText(toolName: string): string {
  const { kind, label } = toolSemanticMeta(toolName);
  if (kind === "terminal" || kind === "read" || kind === "edit" || kind === "search" || kind === "web") {
    return `正在${label}…`;
  }
  return `正在使用 ${label}…`;
}

function formatElapsed(startedAt: number | undefined, nowMs: number): string {
  if (!startedAt) return "";
  const sec = Math.max(1, Math.floor((nowMs - startedAt * 1000) / 1000));
  return `${sec}s`;
}

function RelayMemberTrigger({
  member,
  status,
  onMention,
  onError,
}: {
  member: GroupRoomMember;
  status: GroupMemberLive;
  onMention: (handle: string) => void;
  onError?: (message: string) => void;
}) {
  const { name } = useMemberIdentity(member);
  const motionState: BlobMotionState =
    status.phase === "working" ? (status.tool ? "tool" : "thinking") : "idle";
  return (
    <GroupMemberCard
      member={member}
      onMention={onMention}
      onError={onError}
      trigger={
        <button
          type="button"
          className={s.avatarButton}
          aria-label={`查看 ${name} 的资料`}
          title={`查看 ${name} 的资料`}
        >
          <GroupMemberAvatar
            member={member}
            size={28}
            state={motionState}
            tier={status.phase === "working" ? "hero" : "subtle"}
          />
        </button>
      }
    />
  );
}

function QueuedMemberName({ member }: { member: GroupRoomMember }) {
  const name = useMemberName(member, member.handle);
  return <>{name}</>;
}

function ActiveMemberLine({
  member,
  status,
  nowMs,
  onMention,
  onError,
}: {
  member: GroupRoomMember;
  status: GroupMemberLive;
  nowMs: number;
  onMention: (handle: string) => void;
  onError?: (message: string) => void;
}) {
  const { name } = useMemberIdentity(member);
  const action =
    status.phase === "stopping"
      ? "正在停止…"
      : status.phase === "queued"
        ? "排队中…"
        : status.tool
          ? liveToolActionText(status.tool)
          : "正在回复…";
  const elapsed = status.phase === "working" ? formatElapsed(status.startedAt, nowMs) : "";

  return (
    <div className={s.relayActiveItem}>
      <RelayMemberTrigger
        member={member}
        status={status}
        onMention={onMention}
        onError={onError}
      />
      <div className={s.relayText}>
        <div className={s.relayPrimary}>
          <span className={s.memberName}>{name}</span>
          <span className={s.relayAction}>{action}</span>
          {elapsed ? <span className={s.relayElapsed}>· {elapsed}</span> : null}
        </div>
      </div>
    </div>
  );
}

export interface GroupRelayCardProps {
  members: readonly GroupRoomMember[];
  live: ReadonlyMap<string, GroupMemberLive>;
  routing?: boolean;
  maxRounds?: number | null;
  stopping?: boolean;
  onStop: () => void;
  onMention: (handle: string) => void;
  onError?: (message: string) => void;
}

export function GroupRelayCard({
  members,
  live,
  routing,
  maxRounds,
  stopping,
  onStop,
  onMention,
  onError,
}: GroupRelayCardProps) {
  const activeMembers = members.filter((member) => {
    const phase = live.get(member.member_id)?.phase;
    return phase === "working" || phase === "stopping";
  });
  const queuedMembers = members.filter(
    (member) => live.get(member.member_id)?.phase === "queued",
  );
  const primaryList = activeMembers.length > 0 ? activeMembers : queuedMembers.slice(0, 1);
  const trailingQueue = activeMembers.length > 0 ? queuedMembers : queuedMembers.slice(1);

  const hasTimer = primaryList.some((m) => Boolean(live.get(m.member_id)?.startedAt));
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!hasTimer) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [hasTimer]);

  if (primaryList.length === 0 && !routing) return null;

  const roundIndex = primaryList.reduce((max, member) => {
    const r = live.get(member.member_id)?.roundIndex ?? 0;
    return r > max ? r : max;
  }, 0);

  return (
    <div className={s.relayCard} data-testid="group-relay-card" role="status">
      <div className={s.relayMain}>
        {primaryList.length === 0 && routing ? (
          <div className={s.relayPrimary}>
            <span className={s.relayAction}>正在挑选合适的成员回答…</span>
          </div>
        ) : (
          <div className={s.relayActiveList}>
            {primaryList.map((member) => (
              <ActiveMemberLine
                key={member.member_id}
                member={member}
                status={live.get(member.member_id)!}
                nowMs={nowMs}
                onMention={onMention}
                onError={onError}
              />
            ))}
          </div>
        )}

        {trailingQueue.length > 0 || roundIndex > 0 ? (
          <div className={s.relayMeta}>
            {roundIndex > 0 ? (
              <span className={s.relayRound}>
                第 {roundIndex}/{maxRounds ?? 3} 轮
              </span>
            ) : null}
            {trailingQueue.length > 0 ? (
              <span className={s.relayQueue}>
                随后接力：
                {trailingQueue.map((member, index) => (
                  <span key={member.member_id}>
                    {index > 0 ? " → " : ""}
                    <QueuedMemberName member={member} />
                  </span>
                ))}
              </span>
            ) : null}
          </div>
        ) : null}
      </div>

      {primaryList.length > 0 ? (
        <Button
          size="xs"
          variant="outline"
          tone="danger"
          leadingIcon={<ChatStopIcon size={12} aria-hidden="true" />}
          disabled={stopping}
          onClick={onStop}
        >
          停止本轮
        </Button>
      ) : null}
    </div>
  );
}
