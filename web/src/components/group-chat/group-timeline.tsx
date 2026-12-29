import { memo, useMemo } from "react";
import type { BlobMotionState, BlobMotionTier } from "@/components/bots/blob-avatar";
import { Button, LoadingIndicator } from "@hermes/shared-ui";
import {
  AiModelIcon,
  ChatMuteIcon,
  ChatReplyIcon,
  ChatSpeakerIcon,
  NavArtifactsIcon,
  SysClockIcon,
} from "@hermes/icons";
import type { GroupRoomMember } from "@hermes/protocol";
import type { ChatToolItem } from "@/components/chat/chat-types";
import { MarkdownText } from "@/components/chat/markdown-renderer";
import { ToolChain } from "@/components/chat/tool-trace";
import { CopyButton } from "@/components/ui/copy-button";
import { useProfiles } from "@/hooks/use-profiles";
import type { SpeechPlaybackControls } from "@/hooks/use-speech-playback";
import { extractDeliverablesFromText } from "@/lib/group-chat/artifacts-extract";
import { splitMentions } from "@/lib/group-chat/mentions";
import { stripMarkdownPreview } from "@/lib/strip-markdown-preview";
import {
  isModelConfigFailure,
  resolveLocalMemberProfile,
  type GroupMemberLive,
  type GroupQuoteRef,
  type GroupTimelineItem,
  type GroupToolRecord,
} from "@/lib/group-chat/timeline";
import { useOpenAgentDialog } from "@/components/bots/agent-profile-card";
import { GroupMemberAvatar, GroupMemberCard, useMemberIdentity, useMemberName } from "./member-card";
import { GroupMessageAttachments } from "./group-attachments";
import { GroupRelayCard } from "./group-relay-card";
import { ProfileAvatar } from "@/components/bots/profile-avatar";
import s from "./group-timeline.module.css";

function clock(at: number): string {
  const d = new Date(at * 1000);
  const now = new Date();
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  return d.toDateString() === now.toDateString() ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

/** 引用条里的一句：取第一条有实际文字的行，去掉 Markdown 符号，太长截断。 */
export function replyQuote(text: string): string {
  for (const part of text.split("\n")) {
    const cleaned = stripMarkdownPreview(part);
    if (cleaned) {
      const chars = Array.from(cleaned);
      return chars.length > 60 ? `${chars.slice(0, 60).join("")}…` : cleaned;
    }
  }
  return "";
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

function QuoteRefHeader({
  quoteRef,
  onJump,
}: {
  quoteRef: GroupQuoteRef;
  onJump?: (seq: number) => void;
}) {
  return (
    <button
      type="button"
      className={s.quoteRef}
      data-testid="group-quote-ref"
      onClick={() => onJump?.(quoteRef.seq)}
      title={`定位到 ${quoteRef.author} 的原消息`}
    >
      <ChatReplyIcon size={12} aria-hidden="true" />
      <span className={s.quoteRefAuthor}>{quoteRef.author}</span>
      {quoteRef.quote ? <span className={s.quoteRefText}>{quoteRef.quote}</span> : null}
    </button>
  );
}

/** 「回复」：在输入框上方挂一条引用，接着这条消息的话题说；回复成员时顺便 @ TA。 */
export interface GroupReplyTarget {
  /** 引用条上的称呼：成员的名字；回复自己的话时是 null。 */
  name: string | null;
  handle?: string;
  quote: string;
  threadId?: string;
}

/** 「放回输入框」要放回的东西。 */
export interface GroupRestoreMessage {
  text: string;
  threadId?: string;
  /** 原来带的附件名：不能直接放回，要提示重新添加。 */
  attachments: string[];
}

interface GroupTimelineProps {
  items: readonly GroupTimelineItem[];
  members: readonly GroupRoomMember[];
  live: ReadonlyMap<string, GroupMemberLive>;
  leadMemberId?: string;
  maxRounds?: number | null;
  highlightedSeq?: number | null;
  /** 「自动挑人」的群正在挑谁来回答。 */
  routing?: boolean;
  /** 继续 / 停止按钮正在处理。 */
  pauseBusy?: boolean;
  onContinue: (discussionEventId: string) => void;
  onStop: () => void;
  onReply: (target: GroupReplyTarget) => void;
  /** 资料卡上的「@ 此成员」。 */
  onMention: (handle: string) => void;
  /** 点击引用头定位到原消息。 */
  onJumpToMessage?: (seq: number) => void;
  /** 点击成员产物卡在右侧「文件与产物」Tab 查看。 */
  onOpenDeliverables?: () => void;
  /** 朗读成员的回复；不给就不显示朗读。 */
  speech?: SpeechPlaybackControls;
  onError?: (message: string) => void;
  /** 用来下载消息里的附件。 */
  roomId?: string;
  /** 「放回输入框」：讨论停了没人回答的消息，把原话放回输入框、接着原来的话题；附件要重新加。 */
  onRestore?: (message: GroupRestoreMessage) => void;
}

function SpeakButton({ id, text, speech }: { id: string; text: string; speech: SpeechPlaybackControls }) {
  const status = speech.state.messageId === id ? speech.state.status : "idle";
  const busy = status === "preparing" || status === "speaking";
  return (
    <button
      type="button"
      data-speech-state={status}
      aria-pressed={busy}
      title={busy ? "停止朗读" : "朗读回复"}
      onClick={() => (busy ? speech.onStop() : speech.onSpeak(id, text))}
    >
      {status === "preparing" ? (
        <LoadingIndicator size="xs" />
      ) : status === "speaking" ? (
        <ChatMuteIcon aria-hidden="true" />
      ) : (
        <ChatSpeakerIcon aria-hidden="true" />
      )}
      <span>{busy ? "停止" : "朗读"}</span>
    </button>
  );
}

/** 将群聊工具记录适配为主对话通用的 ChatToolItem 结构，兼顾精简历史记录与完整载荷。 */
function groupToolsToChatTools(itemKey: string, tools: readonly GroupToolRecord[]): ChatToolItem[] {
  let cursorMs = 0;
  return tools.map((tool, index) => {
    let startedAt = tool.startedAt;
    let completedAt = tool.completedAt;
    if (startedAt !== undefined && completedAt === undefined && tool.durationMs !== undefined) {
      completedAt = startedAt + tool.durationMs;
    } else if (startedAt === undefined && tool.durationMs !== undefined) {
      startedAt = cursorMs;
      completedAt = cursorMs + tool.durationMs;
      cursorMs = completedAt;
    }
    return {
      tool_id: tool.id ?? `${itemKey}-tool-${index}`,
      name: tool.name,
      status: tool.status === "error" ? "error" : tool.status === "running" ? "running" : "done",
      startedAt: startedAt ?? Number.NaN,
      completedAt,
      context: tool.context,
      arguments: tool.arguments,
      summary: tool.summary,
      preview: tool.preview,
      error: tool.error,
    };
  });
}

function MemberMessage({
  item,
  member,
  isLead,
  highlighted,
  speech,
  onReply,
  onMention,
  onJumpToMessage,
  onOpenDeliverables,
  onError,
}: {
  item: Extract<GroupTimelineItem, { type: "member" }>;
  member: GroupRoomMember | undefined;
  isLead: boolean;
  highlighted: boolean;
  speech?: SpeechPlaybackControls;
  onReply: GroupTimelineProps["onReply"];
  onMention: GroupTimelineProps["onMention"];
  onJumpToMessage?: (seq: number) => void;
  onOpenDeliverables?: () => void;
  onError?: GroupTimelineProps["onError"];
}) {
  const name = useMemberName(member, item.name);
  const chatTools = useMemo(
    () => (item.tools.length ? groupToolsToChatTools(item.key, item.tools) : []),
    [item.key, item.tools],
  );
  const deliverables = useMemo(
    () =>
      extractDeliverablesFromText({
        text: item.text,
        seq: item.seq,
        eventId: item.eventId,
        memberId: item.memberId,
        authorName: name,
        createdAt: item.at,
        hasPublishArtifactTool: item.tools.some((t) => /publish_artifact|artifact/i.test(t.name)),
      }),
    [item.at, item.eventId, item.memberId, item.seq, item.text, item.tools, name],
  );

  return (
    <div
      className={s.memberRow}
      data-testid="group-member-message"
      data-seq={item.seq}
      data-highlighted={highlighted ? "true" : undefined}
    >
      {member ? (
        <KnownMemberHead member={member} onMention={onMention} onError={onError} />
      ) : (
        <span className={s.avatarSlot}>
          <ProfileAvatar profile={item.profile ?? item.memberId} fallbackSeed={item.memberId} size={32} />
        </span>
      )}
      <div className={s.memberBody}>
        <div className={s.memberMeta}>
          <span className={s.memberName}>{name}</span>
          {item.handle && item.handle !== name ? <span className={s.memberHandle}>@{item.handle}</span> : null}
          {isLead ? <span className={s.badge}>组长</span> : null}
          {item.roundIndex ? <span className={s.roundBadge}>R{item.roundIndex}</span> : null}
          <time>{clock(item.at)}</time>
        </div>
        {item.replyTo ? <QuoteRefHeader quoteRef={item.replyTo} onJump={onJumpToMessage} /> : null}
        {chatTools.length ? (
          <div className={s.toolWrap}>
            <ToolChain className={s.toolChain} tools={chatTools} />
            {item.toolsOmitted && item.toolsOmitted > 0 ? (
              <div className={s.toolsOmitted} data-testid="group-tools-omitted">
                另有 {item.toolsOmitted} 项工具调用已省略
              </div>
            ) : null}
          </div>
        ) : null}
        <div className={s.memberText}>
          <MarkdownText text={item.text} />
        </div>
        {deliverables.length > 0 ? (
          <div className={s.deliverableStack}>
            {deliverables.map((deliv) => (
              <div key={deliv.key} className={s.deliverableCard} data-testid="group-deliverable-card">
                <NavArtifactsIcon size={16} className={s.deliverableIcon} aria-hidden="true" />
                <div className={s.deliverableBody}>
                  <span className={s.deliverableTitle}>
                    {deliv.code ? `${deliv.title} · ${deliv.code}` : deliv.title}
                  </span>
                  <span className={s.deliverableSub}>
                    {deliv.kindLabel} · 已同步至群文件与产物列表
                  </span>
                </div>
                {onOpenDeliverables ? (
                  <button
                    type="button"
                    className={s.deliverableBtn}
                    onClick={onOpenDeliverables}
                  >
                    在右侧查看 ›
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}
        {item.text ? (
          <div className={s.actions}>
            <CopyButton text={item.text} showStatusIcon={false}>
              复制
            </CopyButton>
            {item.handle ? (
              <button
                type="button"
                title={`回复 ${name}`}
                onClick={() =>
                  onReply({ name, handle: item.handle, quote: replyQuote(item.text), threadId: item.threadId })
                }
              >
                <ChatReplyIcon aria-hidden="true" />
                <span>回复</span>
              </button>
            ) : null}
            {speech ? <SpeakButton id={item.key} text={item.text} speech={speech} /> : null}
            {speech?.error?.messageId === item.key ? <span className={s.actionError}>{speech.error.message}</span> : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** 可点的成员头像：点开资料卡。 */
function KnownMemberHead({
  member,
  size = 32,
  motionState = "idle",
  motionTier = "static",
  onMention,
  onError,
}: {
  member: GroupRoomMember;
  size?: number;
  motionState?: BlobMotionState;
  motionTier?: BlobMotionTier;
  onMention: GroupTimelineProps["onMention"];
  onError?: GroupTimelineProps["onError"];
}) {
  const { name } = useMemberIdentity(member);
  return (
    <GroupMemberCard
      member={member}
      onMention={onMention}
      onError={onError}
      trigger={
        <button type="button" className={s.avatarButton} aria-label={`查看 ${name} 的资料`} title={`查看 ${name} 的资料`}>
          <GroupMemberAvatar member={member} size={size} state={motionState} tier={motionTier} />
        </button>
      }
    />
  );
}

export const GroupTimeline = memo(function GroupTimeline({
  items,
  members,
  live,
  leadMemberId,
  maxRounds,
  highlightedSeq,
  routing,
  pauseBusy,
  onContinue,
  onStop,
  onReply,
  onMention,
  onJumpToMessage,
  onOpenDeliverables,
  speech,
  onError,
  roomId,
  onRestore,
}: GroupTimelineProps) {
  const handles = members.map((member) => member.handle);
  const byId = new Map(members.map((member) => [member.member_id, member]));
  const openAgentDialog = useOpenAgentDialog();
  const profileSummaries = useProfiles().data;
  const localProfileNames = useMemo(
    () => new Set((profileSummaries ?? []).map((row) => row.name)),
    [profileSummaries],
  );

  return (
    <div className={s.timeline}>
      {items.map((item) => {
        switch (item.type) {
          case "user":
            return (
              <div
                key={item.key}
                className={s.userRow}
                data-testid="group-user-message"
                data-seq={item.seq}
                data-highlighted={highlightedSeq === item.seq ? "true" : undefined}
              >
                <div className={s.userMeta}>
                  {item.scheduled ? <span className={s.badge}>定时任务</span> : null}
                  <span>{item.scheduled ? "定时消息" : "你"}</span>
                  <time>{clock(item.at)}</time>
                </div>
                {item.replyTo ? <QuoteRefHeader quoteRef={item.replyTo} onJump={onJumpToMessage} /> : null}
                {item.text ? (
                  <div className={s.userBubble}>
                    <MentionText text={item.text} handles={handles} />
                  </div>
                ) : null}
                <GroupMessageAttachments roomId={roomId} eventId={item.eventId} attachments={item.attachments} />
                {item.status === "queued" ? (
                  <div className={s.userStatus} data-status="queued" data-testid="group-queued">
                    <SysClockIcon aria-hidden="true" />
                    <span>排队中 · 前面的讨论结束后接着回答</span>
                  </div>
                ) : item.status === "unanswered" || item.status === "unreadable" ? (
                  <div className={s.userStatus} data-status={item.status} data-testid="group-unanswered">
                    <span>
                      {item.status === "unreadable"
                        ? "这条消息接不上前面的聊天记录，没人回答，可以放回输入框重新发"
                        : "讨论停止了，这条没人回答"}
                    </span>
                    {(item.text || item.attachments.length) && onRestore ? (
                      <button
                        type="button"
                        onClick={() =>
                          onRestore({
                            text: item.text,
                            threadId: item.threadId,
                            attachments: item.attachments.map((file) => file.name),
                          })}
                      >
                        放回输入框
                      </button>
                    ) : null}
                  </div>
                ) : null}
                {item.text || item.attachments.length ? (
                  <div className={s.actions}>
                    {item.text ? (
                      <CopyButton text={item.text} showStatusIcon={false}>
                        复制
                      </CopyButton>
                    ) : null}
                    <button
                      type="button"
                      title="接着这条消息的话题说"
                      onClick={() =>
                        onReply({
                          name: null,
                          quote: replyQuote(item.text) || item.attachments.map((file) => file.name).join("、"),
                          threadId: item.threadId,
                        })}
                    >
                      <ChatReplyIcon aria-hidden="true" />
                      <span>回复</span>
                    </button>
                  </div>
                ) : null}
              </div>
            );
          case "member":
            return (
              <MemberMessage
                key={item.key}
                item={item}
                member={byId.get(item.memberId)}
                isLead={Boolean(leadMemberId && leadMemberId === item.memberId)}
                highlighted={highlightedSeq === item.seq}
                speech={speech}
                onReply={onReply}
                onMention={onMention}
                onJumpToMessage={onJumpToMessage}
                onOpenDeliverables={onOpenDeliverables}
                onError={onError}
              />
            );
          case "passed":
            return (
              <div key={item.key} className={s.passedRow} data-testid="group-passed-notice">
                {item.text}
              </div>
            );
          case "notice": {
            const activeMember = item.memberId ? byId.get(item.memberId) : undefined;
            const localProfile = resolveLocalMemberProfile(activeMember);
            const canSwitchModel =
              item.tone === "error" &&
              Boolean(openAgentDialog) &&
              Boolean(localProfile) &&
              Boolean(item.profile && item.profile === localProfile) &&
              localProfileNames.has(localProfile!) &&
              isModelConfigFailure(item.reasonCode, item.errorText);
            const targetName =
              item.memberName ||
              activeMember?.display_name ||
              localProfile;
            return (
              <div
                key={item.key}
                className={s.notice}
                data-tone={item.tone}
                data-has-action={canSwitchModel ? "true" : undefined}
              >
                <span className={s.noticeText}>{item.text}</span>
                {canSwitchModel && localProfile && openAgentDialog ? (
                  <button
                    type="button"
                    className={s.noticeActionBtn}
                    data-testid="group-notice-switch-model"
                    aria-label={`为 ${targetName} 切换模型`}
                    onClick={() => openAgentDialog("model", localProfile)}
                  >
                    <AiModelIcon size={12} aria-hidden="true" />
                    <span>切换模型</span>
                  </button>
                ) : null}
              </div>
            );
          }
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
      <GroupRelayCard
        members={members}
        live={live}
        routing={routing}
        maxRounds={maxRounds}
        stopping={pauseBusy}
        onStop={onStop}
        onMention={onMention}
        onError={onError}
      />
    </div>
  );
});
