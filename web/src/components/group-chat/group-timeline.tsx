import { memo } from "react";
import { Button } from "@hermes/shared-ui";
import { CornerUpLeft, Wrench } from "lucide-react";
import type { GroupRoomMember } from "@hermes/protocol";
import { MarkdownText } from "@/components/chat/markdown-renderer";
import { splitMentions } from "@/lib/group-chat/mentions";
import { memberLabel } from "@/lib/group-chat/roster";
import type { GroupMemberLive, GroupTimelineItem } from "@/lib/group-chat/timeline";
import { MemberAvatar } from "./member-avatar";
import s from "./group-timeline.module.css";

function clock(at: number): string {
  const d = new Date(at * 1000);
  const now = new Date();
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  return d.toDateString() === now.toDateString() ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

function MentionText({ text, handles }: { text: string; handles: readonly string[] }) {
  return (
    <>
      {splitMentions(text, handles).map((part, index) =>
        part.mention ? (
          <span key={index} className={s.mention}>
            {part.text}
          </span>
        ) : (
          <span key={index}>{part.text}</span>
        ),
      )}
    </>
  );
}

interface GroupTimelineProps {
  items: readonly GroupTimelineItem[];
  members: readonly GroupRoomMember[];
  live: ReadonlyMap<string, GroupMemberLive>;
  /** 「自动挑人」的群正在挑谁来回答。 */
  routing?: boolean;
  /** 继续 / 停止按钮正在处理。 */
  pauseBusy?: boolean;
  onContinue: (discussionEventId: string) => void;
  onStop: () => void;
  /** 回复某个成员：在输入框里 @ 他。 */
  onReply: (handle: string) => void;
}

export const GroupTimeline = memo(function GroupTimeline({
  items,
  members,
  live,
  routing,
  pauseBusy,
  onContinue,
  onStop,
  onReply,
}: GroupTimelineProps) {
  const handles = members.map((member) => member.handle);
  const working = members.filter((member) => {
    const phase = live.get(member.member_id)?.phase;
    return phase === "working" || phase === "queued" || phase === "stopping";
  });

  return (
    <div className={s.timeline}>
      {items.map((item) => {
        switch (item.type) {
          case "user":
            return (
              <div key={item.key} className={s.userRow}>
                <div className={s.userMeta}>
                  {item.scheduled ? <span className={s.badge}>定时任务</span> : null}
                  <span>{item.scheduled ? "定时消息" : "你"}</span>
                  <time>{clock(item.at)}</time>
                </div>
                <div className={s.userBubble}>
                  <MentionText text={item.text} handles={handles} />
                </div>
              </div>
            );
          case "member":
            return (
              <div key={item.key} className={s.memberRow}>
                <MemberAvatar name={item.name} seed={item.memberId} />
                <div className={s.memberBody}>
                  <div className={s.memberMeta}>
                    <span className={s.memberName}>{item.name}</span>
                    {item.handle && item.handle !== item.name ? (
                      <span className={s.memberHandle}>@{item.handle}</span>
                    ) : null}
                    <time>{clock(item.at)}</time>
                    {item.handle ? (
                      <button
                        type="button"
                        className={s.replyButton}
                        aria-label={`回复 ${item.name}`}
                        title={`回复 ${item.name}`}
                        onClick={() => onReply(item.handle!)}
                      >
                        <CornerUpLeft size={12} />
                      </button>
                    ) : null}
                  </div>
                  {item.tools.length ? (
                    <div className={s.tools}>
                      {item.tools.map((tool, index) => (
                        <span key={index} className={s.tool} data-status={tool.status}>
                          <Wrench size={12} />
                          {tool.name}
                        </span>
                      ))}
                    </div>
                  ) : null}
                  <div className={s.memberText}>
                    <MarkdownText text={item.text} />
                  </div>
                </div>
              </div>
            );
          case "notice":
            return (
              <div key={item.key} className={s.notice} data-tone={item.tone}>
                {item.text}
              </div>
            );
          case "paused":
            return (
              <div key={item.key} className={s.paused} data-testid="group-paused">
                <span>
                  讨论暂停了：已经说了 {item.count} 条{item.reason ? `（${item.reason}）` : ""}。
                  {item.actionable ? "要继续吗？" : ""}
                </span>
                {item.actionable ? (
                  <span className={s.pausedActions}>
                    <Button
                      size="xs"
                      variant="solid"
                      tone="accent"
                      disabled={pauseBusy}
                      onClick={() => onContinue(item.discussionEventId)}
                    >
                      继续讨论
                    </Button>
                    <Button size="xs" variant="ghost" disabled={pauseBusy} onClick={onStop}>
                      到此为止
                    </Button>
                  </span>
                ) : null}
              </div>
            );
        }
      })}
      {routing && working.length === 0 ? (
        <div className={s.typingRow}>
          <span className={s.typingText}>正在挑选合适的成员回答…</span>
        </div>
      ) : null}
      {working.map((member) => {
        const status = live.get(member.member_id)!;
        const name = memberLabel(member);
        const text =
          status.phase === "queued"
            ? "排队中…"
            : status.phase === "stopping"
              ? "正在停止…"
              : status.tool
                ? `正在使用 ${status.tool}…`
                : "正在回复…";
        return (
          <div key={`typing-${member.member_id}`} className={s.typingRow}>
            <MemberAvatar name={name} seed={member.member_id} size={20} />
            <span className={s.memberName}>{name}</span>
            <span className={s.typingText}>{text}</span>
          </div>
        );
      })}
    </div>
  );
});
