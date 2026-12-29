import { useEffect, useMemo, useState } from "react";
import type {
  GroupRoom,
  GroupRoomContext,
  GroupRoomMember,
  GroupRoutingMode,
} from "@hermes/protocol";
import { Button } from "@hermes/shared-ui";
import {
  AiModelIcon,
  ChatEditIcon,
  ChatMentionIcon,
  CtrlPlusIcon,
  DocFileIcon,
  ImChatBubbleIcon,
  NavArtifactsIcon,
} from "@hermes/icons";
import { useOpenAgentDialog } from "@/components/bots/agent-profile-card";
import { ProfileAvatar } from "@/components/bots/profile-avatar";
import { toolSemanticMeta } from "@/components/chat/tool-detail";
import { useGroupCandidates } from "@/components/group-chat/create-group-dialog";
import {
  GroupMemberAvatar,
  useMemberIdentity,
} from "@/components/group-chat/member-card";
import { useOpenAgentChat } from "@/hooks/use-agents";
import { useGroupRoomActions } from "@/hooks/use-group-chat";
import { useProfiles } from "@/hooks/use-profiles";
import type {
  GroupAggregatedAttachment,
  GroupDeliverableRef,
} from "@/lib/group-chat/artifacts-extract";
import { groupErrorText, ROUTING_LABELS } from "@/lib/group-chat/labels";
import {
  GROUP_MAX_MEMBERS,
  memberLabel,
  mergeGroupRoster,
  rosterProblemText,
} from "@/lib/group-chat/roster";
import { resolveLocalMemberProfile, type GroupMemberLive } from "@/lib/group-chat/timeline";
import s from "./group-collab-rail.module.css";

function formatElapsedSec(startedAt: number | undefined, nowMs: number): string {
  if (!startedAt) return "";
  const sec = Math.max(1, Math.floor((nowMs - startedAt * 1000) / 1000));
  return `${sec}s`;
}

function CollabMemberCard({
  member,
  status,
  isLead,
  canPromoteLead,
  nowMs,
  localProfileNames,
  onMention,
  onPromoteLead,
  onError,
}: {
  member: GroupRoomMember;
  status: GroupMemberLive | undefined;
  isLead: boolean;
  canPromoteLead: boolean;
  nowMs: number;
  localProfileNames: ReadonlySet<string>;
  onMention: (handle: string) => void;
  onPromoteLead: () => void;
  onError: (msg: string) => void;
}) {
  const { name, profile } = useMemberIdentity(member);
  const openChat = useOpenAgentChat();
  const openAgentDialog = useOpenAgentDialog();
  const localProfile = resolveLocalMemberProfile(member);
  const localIdentity = localProfile ? profile : undefined;
  const canSwitchModel = Boolean(
    openAgentDialog &&
      localProfile &&
      localIdentity &&
      localProfileNames.has(localProfile),
  );
  const isWorking = status?.phase === "working";
  const motionState = isWorking ? (status?.tool ? "tool" : "thinking") : "idle";

  const statusText = isWorking
    ? `${status?.tool ? toolSemanticMeta(status.tool).label : "回复中"}${status?.startedAt ? ` ${formatElapsedSec(status.startedAt, nowMs)}` : ""}`
    : status?.phase === "queued"
      ? "排队接力中"
      : "待命";

  const handlePrivateChat = () => {
    openChat.mutate(member.profile, {
      onError: (err) => onError(groupErrorText(err)),
    });
  };

  return (
    <div
      className={s.memberCard}
      data-phase={status?.phase ?? "idle"}
      data-testid={`collab-member-${member.member_id}`}
    >
      <GroupMemberAvatar
        member={member}
        size={32}
        state={motionState}
        tier={isWorking ? "hero" : "subtle"}
      />
      <div className={s.memberInfo}>
        <div className={s.memberTop}>
          <span className={s.memberName}>{name}</span>
          <span className={s.memberHandle}>@{member.handle}</span>
          {isLead ? <span className={s.leadBadge}>组长</span> : null}
        </div>
        <div className={s.memberMetaRow}>
          {localIdentity?.model ? (
            canSwitchModel && localProfile && openAgentDialog ? (
              <button
                type="button"
                className={s.memberModelBtn}
                title="切换模型"
                aria-label={`为 ${name} 切换模型（${localIdentity.model}）`}
                onClick={() => openAgentDialog("model", localProfile)}
              >
                {localIdentity.model}
              </button>
            ) : (
              <span className={s.memberModel} title={localIdentity.model}>
                {localIdentity.model}
              </span>
            )
          ) : null}
          {localIdentity?.model ? <span aria-hidden="true">·</span> : null}
          <span className={s.memberLive} data-phase={status?.phase ?? "idle"}>
            {statusText}
          </span>
        </div>
        {localIdentity?.description ? (
          <div className={s.memberDesc}>{localIdentity.description}</div>
        ) : null}
        <div className={s.memberActions}>
          <button
            type="button"
            className={s.miniBtn}
            onClick={() => onMention(member.handle)}
            aria-label={`@ ${name}`}
          >
            <ChatMentionIcon size={12} aria-hidden="true" />
            <span>点名</span>
          </button>
          <button
            type="button"
            className={s.miniBtn}
            disabled={!profile || openChat.isPending}
            onClick={handlePrivateChat}
          >
            <ImChatBubbleIcon size={12} aria-hidden="true" />
            <span>私聊</span>
          </button>
          {canSwitchModel && localProfile && openAgentDialog ? (
            <button
              type="button"
              className={s.miniBtn}
              data-testid={`collab-member-model-${member.member_id}`}
              title={`为 ${name} 切换模型`}
              onClick={() => openAgentDialog("model", localProfile)}
            >
              <AiModelIcon size={12} aria-hidden="true" />
              <span>换模型</span>
            </button>
          ) : null}
          {canPromoteLead && !isLead ? (
            <button type="button" className={s.miniBtn} onClick={onPromoteLead}>
              设为组长
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export interface CollabMembersTabProps {
  room: GroupRoom;
  context: GroupRoomContext | null | undefined;
  live: ReadonlyMap<string, GroupMemberLive>;
  busy: boolean;
  attachments: readonly GroupAggregatedAttachment[];
  deliverables: readonly GroupDeliverableRef[];
  onMention: (handle: string) => void;
  onOpenFilesTab: () => void;
  onJumpToMessage: (seq: number) => void;
}

export function CollabMembersTab({
  room,
  context,
  live,
  busy,
  attachments,
  deliverables,
  onMention,
  onOpenFilesTab,
  onJumpToMessage,
}: CollabMembersTabProps) {
  const actions = useGroupRoomActions(room.room_id);
  const { rows: candidates } = useGroupCandidates();
  const profileSummaries = useProfiles().data;
  const localProfileNames = useMemo(
    () => new Set((profileSummaries ?? []).map((row) => row.name)),
    [profileSummaries],
  );
  const routing: GroupRoutingMode = context?.routing ?? "everyone";
  const leadId = context?.lead_member_id ?? "";

  const [editingContext, setEditingContext] = useState(false);
  const [purposeDraft, setPurposeDraft] = useState(context?.purpose ?? "");
  const [notesDraft, setNotesDraft] = useState(context?.notes ?? "");
  const [adjusting, setAdjusting] = useState(false);
  const [selectedProfiles, setSelectedProfiles] = useState<string[]>(() =>
    room.members.map((m) => m.profile),
  );
  const [error, setError] = useState("");
  const [nowMs, setNowMs] = useState(() => Date.now());

  const hasWorking = Array.from(live.values()).some((item) => item.phase === "working");
  useEffect(() => {
    if (!hasWorking) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [hasWorking]);

  useEffect(() => {
    if (!editingContext) {
      setPurposeDraft(context?.purpose ?? "");
      setNotesDraft(context?.notes ?? "");
    }
  }, [context?.notes, context?.purpose, editingContext]);

  useEffect(() => {
    if (!adjusting) {
      setSelectedProfiles(room.members.map((m) => m.profile));
    }
  }, [adjusting, room.members]);

  const saveContext = async () => {
    setError("");
    try {
      await actions.context.mutateAsync({
        purpose: purposeDraft.trim(),
        notes: notesDraft.trim(),
        routing,
        leadMemberId: routing === "lead" ? leadId : undefined,
      });
      setEditingContext(false);
    } catch (err) {
      setError(groupErrorText(err));
    }
  };

  const promoteLead = async (memberId: string) => {
    setError("");
    try {
      await actions.context.mutateAsync({
        purpose: context?.purpose ?? "",
        notes: context?.notes ?? "",
        routing: "lead",
        leadMemberId: memberId,
      });
    } catch (err) {
      setError(groupErrorText(err));
    }
  };

  const saveMembers = async () => {
    setError("");
    const built = mergeGroupRoster(room.members, selectedProfiles);
    if ("problem" in built) {
      setError(rosterProblemText(built.problem));
      return;
    }
    try {
      await actions.members.mutateAsync({
        expectedRevision: room.revision,
        members: built.roster,
      });
      setAdjusting(false);
    } catch (err) {
      setError(groupErrorText(err));
    }
  };

  const candidateRows = [
    ...candidates,
    ...room.members
      .filter((member) => !candidates.some((row) => row.profile === member.profile))
      .map((member) => ({
        profile: member.profile,
        label: memberLabel(member),
        meta: "这个身份已不可用",
      })),
  ];

  const totalFiles = attachments.length + deliverables.length;

  return (
    <>
      <section className={s.card} data-testid="collab-context-card">
        <div className={s.cardHead}>
          <h3 className={s.cardTitle}>群目标与共享笔记</h3>
          {!editingContext ? (
            <button
              type="button"
              className={s.subtleLinkBtn}
              onClick={() => setEditingContext(true)}
            >
              <ChatEditIcon size={12} aria-hidden="true" />
              <span>编辑</span>
            </button>
          ) : null}
        </div>

        {editingContext ? (
          <>
            <label className={s.metaLabel} htmlFor="collab-purpose-input">
              群目标
            </label>
            <textarea
              id="collab-purpose-input"
              className={s.textArea}
              rows={2}
              value={purposeDraft}
              placeholder="群里讨论要达成的目标与评审红线…"
              onChange={(event) => setPurposeDraft(event.target.value)}
            />
            <label className={s.metaLabel} htmlFor="collab-notes-input">
              共享笔记（全体成员可见）
            </label>
            <textarea
              id="collab-notes-input"
              className={s.textArea}
              rows={3}
              value={notesDraft}
              placeholder="背景资料、关键约束与分工约定…"
              onChange={(event) => setNotesDraft(event.target.value)}
            />
            <div className={s.editActions}>
              <Button
                size="xs"
                variant="ghost"
                disabled={actions.context.isPending}
                onClick={() => setEditingContext(false)}
              >
                取消
              </Button>
              <Button
                size="xs"
                variant="solid"
                tone="accent"
                loading={actions.context.isPending}
                onClick={() => void saveContext()}
              >
                保存
              </Button>
            </div>
          </>
        ) : (
          <>
            <div>
              <div className={s.metaLabel}>群目标</div>
              {context?.purpose ? (
                <p className={s.bodyText}>{context.purpose}</p>
              ) : (
                <p className={s.emptyText}>暂未设置群目标，点击右上角「编辑」补充。</p>
              )}
            </div>
            <div>
              <div className={s.metaLabel}>共享笔记（全体成员可见）</div>
              {context?.notes ? (
                <p className={s.bodyText}>{context.notes}</p>
              ) : (
                <p className={s.emptyText}>暂未添加共享笔记。</p>
              )}
            </div>
          </>
        )}

        <div className={s.cardFootHint}>
          保存后从下一条消息开始生效 · 调度模式：{ROUTING_LABELS[routing].title}
        </div>
      </section>

      {error ? (
        <div className={s.errorBox} role="alert">
          {error}
        </div>
      ) : null}

      <section aria-label="成员名册与分工">
        <div className={s.sectionHead}>
          <h3 className={s.sectionTitle}>
            成员名册与分工（{room.members.length}/{GROUP_MAX_MEMBERS}）
          </h3>
          <button
            type="button"
            className={s.linkBtn}
            disabled={busy && !adjusting}
            title={busy ? "当前讨论结束后可调整成员" : undefined}
            onClick={() => setAdjusting((open) => !open)}
          >
            <CtrlPlusIcon size={12} aria-hidden="true" />
            <span>{adjusting ? "收起" : "调整成员"}</span>
          </button>
        </div>

        {adjusting ? (
          <div className={s.adjustBox} data-testid="collab-adjust-members">
            <div className={s.adjustList}>
              {candidateRows.map((row) => {
                const checked = selectedProfiles.includes(row.profile);
                const disabled =
                  busy || (!checked && selectedProfiles.length >= GROUP_MAX_MEMBERS);
                return (
                  <label
                    key={row.profile}
                    className={s.adjustOption}
                    data-disabled={disabled ? "true" : undefined}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={disabled}
                      onChange={() =>
                        setSelectedProfiles((curr) =>
                          curr.includes(row.profile)
                            ? curr.filter((p) => p !== row.profile)
                            : [...curr, row.profile],
                        )
                      }
                    />
                    <ProfileAvatar profile={row.profile} size={20} />
                    <span className={s.adjustOptionText}>
                      <span className={s.adjustOptionName}>{row.label}</span>
                      <span className={s.adjustOptionMeta}>{row.meta}</span>
                    </span>
                  </label>
                );
              })}
            </div>
            {busy ? (
              <div className={s.metaLabel}>当前讨论结束后可调整成员。</div>
            ) : null}
            <div className={s.editActions}>
              <Button size="xs" variant="ghost" onClick={() => setAdjusting(false)}>
                取消
              </Button>
              <Button
                size="xs"
                variant="solid"
                tone="accent"
                disabled={busy}
                loading={actions.members.isPending}
                onClick={() => void saveMembers()}
              >
                保存成员（{selectedProfiles.length}/{GROUP_MAX_MEMBERS}）
              </Button>
            </div>
          </div>
        ) : null}

        <div className={s.memberList}>
          {room.members.map((member) => (
            <CollabMemberCard
              key={member.member_id}
              member={member}
              status={live.get(member.member_id)}
              isLead={routing === "lead" && leadId === member.member_id}
              canPromoteLead={routing === "lead"}
              nowMs={nowMs}
              localProfileNames={localProfileNames}
              onMention={onMention}
              onPromoteLead={() => void promoteLead(member.member_id)}
              onError={setError}
            />
          ))}
        </div>
      </section>

      {totalFiles > 0 ? (
        <section aria-label="群内文件与产物摘要">
          <div className={s.sectionHead}>
            <h3 className={s.sectionTitle}>群内文件与产物（{totalFiles}）</h3>
            <button type="button" className={s.subtleLinkBtn} onClick={onOpenFilesTab}>
              查看全部 →
            </button>
          </div>
          <div className={s.fileList}>
            {deliverables.slice(0, 2).map((item) => (
              <div key={item.key} className={s.fileCard}>
                <span className={s.fileIcon} aria-hidden="true">
                  <NavArtifactsIcon size={16} />
                </span>
                <button
                  type="button"
                  className={s.fileInfo}
                  style={{ border: 0, background: "transparent", padding: 0, textAlign: "left", cursor: "pointer" }}
                  onClick={() => onJumpToMessage(item.seq)}
                >
                  <span className={s.fileName}>
                    {item.code ? `${item.title} · ${item.code}` : item.title}
                  </span>
                  <span className={s.fileMeta}>{item.authorName}</span>
                </button>
                <span className={s.fileKindTag}>产物</span>
              </div>
            ))}
            {attachments.slice(0, 2).map((item) => (
              <div key={item.key} className={s.fileCard}>
                <span className={s.fileIcon} aria-hidden="true">
                  <DocFileIcon size={16} />
                </span>
                <button
                  type="button"
                  className={s.fileInfo}
                  style={{ border: 0, background: "transparent", padding: 0, textAlign: "left", cursor: "pointer" }}
                  onClick={() => onJumpToMessage(item.seq)}
                >
                  <span className={s.fileName}>{item.attachment.name}</span>
                  <span className={s.fileMeta}>{item.senderName}</span>
                </button>
                <span className={s.fileKindTag}>附件</span>
              </div>
            ))}
          </div>
        </section>
      ) : null}
    </>
  );
}
