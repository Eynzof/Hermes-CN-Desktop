import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Button, LoadingIndicator } from "@hermes/shared-ui";
import {
  ChatReplyIcon,
  CtrlChevronLeftIcon,
  CtrlCloseIcon,
  UiSlidersIcon,
} from "@hermes/icons";
import type { GroupRoomMember } from "@hermes/protocol";
import { TopBar } from "@/components/top-bar/top-bar";
import { AgentDialogsProvider } from "@/components/bots/agent-profile-card";
import { onWindowDragMouseDown } from "@/lib/window-drag";
import { GroupComposer, type GroupComposerHandle } from "@/components/group-chat/group-composer";
import { GroupPendingActions } from "@/components/group-chat/group-pending-actions";
import { GroupSettingsDialog } from "@/components/group-chat/group-settings-dialog";
import {
  GroupTimeline,
  replyQuote,
  type GroupReplyTarget,
  type GroupRestoreMessage,
} from "@/components/group-chat/group-timeline";
import {
  GroupMemberAvatar,
  GroupMemberCard,
  MemberDirectoryProvider,
  useMemberIdentity,
} from "@/components/group-chat/member-card";
import {
  useGroupCapabilities,
  useGroupRoom,
  useGroupRoomActions,
  useGroupsLiveSync,
  useSendGroupMessage,
  useGroupGatewayState,
} from "@/hooks/use-group-chat";
import { groupErrorText, isGroupNotFound, isNothingToRetry, ROUTING_LABELS } from "@/lib/group-chat/labels";
import { memberLabel } from "@/lib/group-chat/roster";
import { useSpeechPlayback } from "@/hooks/use-speech-playback";
import { useComposerBottomInset } from "@/hooks/use-composer-bottom-inset";
import { sendAttemptFor, type PendingSend } from "@/lib/group-chat/sync";
import {
  forgetGroupUploads,
  groupAttachmentKey,
  groupAttachmentSendProblem,
  newGroupUploadCache,
  uploadGroupAttachments,
  type GroupAttachmentManifestEntry,
} from "@/lib/group-chat/attachments";
import { readComposerDraft, writeComposerDraft } from "@/lib/composer-drafts";
import type { ComposerAttachment } from "@/components/chat/composer-types";
import { revokeAttachmentPreview } from "@/components/chat/goose-composer-attachments";
import {
  awaitingRoute,
  buildGroupTimeline,
  handedOffThreads,
  memberLiveStatus,
  type GroupMemberLive,
} from "@/lib/group-chat/timeline";
import s from "./group-room.module.css";

/** 群里正有成员在回答（或排着队等回答）。 */
function workingNow(driver: { working: boolean; member_activity: readonly unknown[] } | null | undefined): boolean {
  return !!driver && (driver.working || driver.member_activity.length > 0);
}

/** 离底部多近算「在看最新消息」：这时新消息到了自动滚到底。 */
const STICK_THRESHOLD_PX = 120;

export function GroupRoomRoute() {
  const { roomId } = useParams();
  // 换群时整个页面重来：草稿、附件、回复引用都是每个群自己的。
  return (
    <MemberDirectoryProvider>
      <AgentDialogsProvider>
        <GroupRoom key={roomId} />
      </AgentDialogsProvider>
    </MemberDirectoryProvider>
  );
}

/** 成员栏里的一个成员：点开资料卡（@ 此成员、发消息、编辑资料）。 */
function MemberChip({
  member,
  status,
  lead,
  onMention,
  onError,
}: {
  member: GroupRoomMember;
  status: GroupMemberLive | undefined;
  lead: boolean;
  onMention: (handle: string) => void;
  onError: (message: string) => void;
}) {
  const { name } = useMemberIdentity(member);
  const chipRef = useRef<HTMLButtonElement | null>(null);
  const isWorking = status?.phase === "working";
  const blobState = isWorking ? (status.tool ? "tool" : "thinking") : "idle";
  return (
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
          title={`查看 ${name} 的资料（可 @ 成员或发消息）`}
        >
          <span className={s.memberAvatarWrap} aria-hidden="true">
            <GroupMemberAvatar
              member={member}
              size={24}
              state={blobState}
              tier={isWorking ? "hero" : "interactive"}
              trackRef={chipRef}
            />
          </span>
          <span className={s.memberName}>{name}</span>
          {lead ? <span className={s.leadBadge}>组长</span> : null}
          {status ? <span className={s.dot} aria-label={status.phase === "working" ? "正在回复" : "排队中"} /> : null}
        </button>
      }
    />
  );
}

function GroupRoom() {
  useGroupsLiveSync();
  const navigate = useNavigate();
  const { roomId: rawRoomId } = useParams();
  const roomId = rawRoomId ? decodeURIComponent(rawRoomId) : undefined;
  const { state, log, driver } = useGroupRoom(roomId);
  const capabilities = useGroupCapabilities();
  const send = useSendGroupMessage(roomId);
  const actions = useGroupRoomActions(roomId);
  const composer = useRef<GroupComposerHandle>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const composerDockRef = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLElement>(null);
  const [headerHeight, setHeaderHeight] = useState(100);
  const stick = useRef(true);
  const handleComposerInsetChange = useCallback(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, []);
  useComposerBottomInset(bodyRef, composerDockRef, {
    onInsetChange: handleComposerInsetChange,
  });
  const pendingSend = useRef<PendingSend | null>(null);
  // 草稿按群存，离开再回来还在（和普通对话一样）。
  const [draft, setDraftState] = useState(() => readComposerDraft({ kind: "group", roomId }));
  const setDraft = useCallback((text: string) => {
    setDraftState(text);
    writeComposerDraft({ kind: "group", roomId }, text);
  }, [roomId]);
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([]);
  const uploaded = useRef(newGroupUploadCache());
  const [uploading, setUploading] = useState(false);
  const [actionError, setActionError] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  // 「回复」某条消息：输入框上方挂一条引用，发出去接着那条消息的话题。
  const [reply, setReply] = useState<GroupReplyTarget | null>(null);
  // 「放回输入框」带附件的消息时提示：附件要重新添加。
  const [restoreNote, setRestoreNote] = useState("");
  // 发送是异步的：回包到的时候看「现在」的草稿、回复对象、附件，不看点发送那一刻的。
  const latest = useRef({ draft, reply, attachments });
  latest.current = { draft, reply, attachments };
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const { controls: speech } = useSpeechPlayback();

  const room = state.data?.room;
  const members = useMemo(() => room?.members ?? [], [room?.members]);
  const events = log.data?.events;
  const items = useMemo(
    () => buildGroupTimeline(events ?? [], members, { maxContinues: driver?.max_continues, working: workingNow(driver) }),
    [events, members, driver],
  );
  const live = useMemo(() => memberLiveStatus(driver?.member_activity), [driver?.member_activity]);
  const targets = useMemo(
    () => members.map((member) => ({ handle: member.handle, label: memberLabel(member), profile: member.profile })),
    [members],
  );
  const working = workingNow(driver);
  // 「排队发送」只在新消息真要等的时候说：有人正在回复、群被挡着（结果不确定的一轮）、或者有事
  // 要你先处理（审批、群准备失败）。被搁置的一轮（deferred，比如网关接管群时丢了的那轮）只留下
  // 「重试」卡片，不挡后面的消息，这时还是「发送」。
  const queueHeld =
    working ||
    !!driver?.blocked ||
    (driver?.pending_actions ?? []).some(
      (action) =>
        !((action.kind === "retry" || action.kind === "discard") && !String(action.task_id ?? "").startsWith("prepare:")),
    );
  const attachmentsSupported = !!capabilities.data?.methods.includes("groups.attachment.upload");
  const routingPending = useMemo(
    () => !working && awaitingRoute(events ?? [], state.data?.context?.routing, targets.map((target) => target.handle)),
    [working, events, state.data?.context?.routing, targets],
  );
  const driverDown = (driver && !driver.running) || capabilities.data?.driver === false;
  // 日志还没成功加载过：不显示「群已建好」，也先不让发言（发了也看不到前面的记录）。
  const logMissing = !log.data;
  // 网关正在起来、马上要接管群：这时发的话可能横跨移交，内核 cn.4 接不上，等它起来再发。
  // 最多拦 GATEWAY_START_HOLD_MS；已暂停、已停止、状态查不到都不拦。
  // 冷启动后第一次状态回来之前也先拦着。
  const gatewayHold = useGroupGatewayState();
  const composerBlocked = logMissing
    ? "聊天记录还没加载出来"
    : gatewayHold.holdWrites
      ? gatewayHold.checking
        ? "正在确认群聊服务状态，稍等一下再发"
        : "群聊服务启动中，稍等一下再发"
      : "";
  // 群聊服务接管之前的话题：回复、放回输入框时另起话题（见 handedOffThreads）。
  const handedOff = useMemo(() => handedOffThreads(events ?? []), [events]);
  // 群卡在「成员没能加入讨论」时现在的原因：优先用群状态里的 last_error（每次准备失败都更新）；
  // 日志里的 prepare_failed 只在第一次卡住时写一条，之后可能已经过时。
  const stallError = useMemo(() => {
    if (driver?.last_error) return driver.last_error;
    for (let index = (events?.length ?? 0) - 1; index >= 0; index -= 1) {
      const event = events![index]!;
      if (event.kind === "member.unavailable" && event.payload.reason_code === "prepare_failed") {
        return typeof event.payload.error === "string" ? event.payload.error : "";
      }
    }
    return "";
  }, [events, driver?.last_error]);

  // 新内容到了：用户本来就在底部附近才跟着滚，正在往上翻历史时不打扰。
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [items.length, live]);

  // 动态量测毛玻璃顶栏高度（多成员换行时自动同步 scroll-padding-top 与正文顶部留白，避免遮挡）。
  useEffect(() => {
    const el = headerRef.current;
    if (!el) return;
    const measure = () => {
      const next = Math.ceil(el.getBoundingClientRect().height);
      if (next > 0) setHeaderHeight((prev) => (Math.abs(prev - next) >= 2 ? next : prev));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [members.length]);

  const run = useCallback(async (job: () => Promise<unknown>) => {
    setActionError("");
    try {
      await job();
    } catch (error) {
      setActionError(groupErrorText(error));
    }
  }, []);
  // 同一个操作还没返回时再点不再发请求。用 ref 同步上锁：按钮靠 isPending 重绘禁用前，
  // 0.1 秒内连点两下会发两次（QA 实测「停止全部讨论」写了两条 room.stop_requested）。
  const inFlight = useRef(new Set<string>());
  const runOnce = useCallback(
    (key: string, job: () => Promise<unknown>) => {
      if (inFlight.current.has(key)) return;
      inFlight.current.add(key);
      void run(job).finally(() => inFlight.current.delete(key));
    },
    [run],
  );

  const updateAttachment = useCallback((id: string, patch: Partial<ComposerAttachment>) => {
    setAttachments((current) => current.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  }, []);

  const submit = async () => {
    const text = draft.trim();
    const files = attachments;
    const replyAtSubmit = reply;
    if ((!text && !files.length) || send.isPending || uploading || composerBlocked || !roomId) return;
    const draftTarget = { kind: "group" as const, roomId };
    setActionError("");
    stick.current = true;
    // 附件先存进群（重试时已存好的跳过），再发言引用它们。
    let manifest: GroupAttachmentManifestEntry[] = [];
    if (files.length) {
      setUploading(true);
      try {
        manifest = await uploadGroupAttachments(roomId, files, uploaded.current, updateAttachment);
      } catch (error) {
        if (alive.current) setActionError(groupErrorText(error));
        return;
      } finally {
        if (alive.current) setUploading(false);
      }
      // 上传途中离开了群：不再发言（草稿还存着，回来自己再发）。
      if (!alive.current) return;
      // 上传途中附件被改过：不发，免得发出去的和看到的不一样。
      if (latest.current.attachments.map((item) => item.id).join(",") !== files.map((item) => item.id).join(",")) {
        setActionError("上传时附件改过了，请确认后再点发送。");
        return;
      }
    }
    // 同一份草稿重发时沿用同一个 event_id：上次其实已经发到内核、只是没收到回包时，不会发出两条。
    // 附件重新上传过（过期、冲突）就算另一份，换新 id。
    const attempt = sendAttemptFor(
      pendingSend.current,
      text,
      undefined,
      replyAtSubmit?.threadId,
      groupAttachmentKey(uploaded.current, files),
    );
    pendingSend.current = attempt;
    // 先把存着的草稿清掉：发送途中离开群，回来不会看到这句又发一遍。失败时放回去
    // （还在这个页面由下面的 onError 放；已经离开由 useSendGroupMessage 放）。
    if (latest.current.draft.trim() === text) writeComposerDraft(draftTarget, "");
    send.mutate(
      { text, eventId: attempt.eventId, threadId: attempt.threadId, attachments: manifest },
      {
        onSuccess: () => {
          if (pendingSend.current === attempt) pendingSend.current = null;
          // 发送途中又打的字、换的回复对象留着。
          if (latest.current.draft.trim() === text) setDraft("");
          if (latest.current.reply === replyAtSubmit) setReply(null);
          setRestoreNote("");
          // 上传时附件对象被换过（带上了进度），按 id 清。
          const sent = new Set(files.map((file) => file.id));
          files.forEach(revokeAttachmentPreview);
          setAttachments((current) => current.filter((item) => !sent.has(item.id)));
          for (const id of sent) uploaded.current.entries.delete(id);
        },
        onError: (error) => {
          writeComposerDraft(draftTarget, latest.current.draft);
          const problem = manifest.length ? groupAttachmentSendProblem(error) : null;
          if (problem) forgetGroupUploads(uploaded.current, files.map((file) => file.id));
          setActionError(
            problem === "conflict"
              ? "这批附件已经用在一条发言里，可能已经发出去了。先看看群里有没有这条消息；没有的话再点发送（附件会重新上传）。"
              : problem === "expired"
                ? "附件在群里过期了，再点一次发送会重新上传。"
                : groupErrorText(error),
          );
        },
      },
    );
  };

  // 讨论停了没人回答的消息：原话放回输入框、接着原来的话题；附件不能直接放回，提示重新添加。
  const restore = useCallback((message: GroupRestoreMessage) => {
    if (message.text) setDraft(draft.trim() ? `${draft.trimEnd()}\n${message.text}` : message.text);
    if (message.threadId && !handedOff.has(message.threadId)) {
      setReply({
        name: null,
        quote: replyQuote(message.text) || message.attachments.join("、"),
        threadId: message.threadId,
      });
    }
    setRestoreNote(message.attachments.length ? `原来带的附件要重新添加：${message.attachments.join("、")}` : "");
    requestAnimationFrame(() => composer.current?.focus());
  }, [draft, setDraft, handedOff]);

  if (!roomId) return null;

  if (state.isLoading || (log.isLoading && !log.data)) {
    return (
      <main className={s.page}>
        <TopBar title="群聊" />
        <div className={s.center}>
          <LoadingIndicator size="sm" />
        </div>
      </main>
    );
  }

  if (!room || isGroupNotFound(state.error)) {
    return (
      <main className={s.page}>
        <TopBar title="群聊" />
        <div className={s.center}>
          <p>{state.error ? groupErrorText(state.error) : "找不到这个群。"}</p>
          <div className={s.centerActions}>
            {state.isError && !isGroupNotFound(state.error) ? (
              <Button variant="outline" disabled={state.isFetching} onClick={() => void state.refetch()}>
                重试
              </Button>
            ) : null}
            <Button variant="outline" onClick={() => navigate("/groups")}>
              返回群聊列表
            </Button>
          </div>
        </div>
      </main>
    );
  }

  const routing = state.data?.context?.routing ?? "everyone";
  const pauseBusy = actions.resume.isPending || actions.stop.isPending;
  const mention = (handle: string) => composer.current?.mention(handle);
  // 回复谁就在开头 @ 谁；换一条回复或取消回复时，把上一次回复加的 @ 去掉。
  const startReply = (target: GroupReplyTarget) => {
    const previous = reply?.handle;
    // 接管前的话题接不上：引用条照常挂着、照常 @ 对方，但另起话题。
    setReply(target.threadId && handedOff.has(target.threadId) ? { ...target, threadId: undefined } : target);
    if (target.handle) {
      composer.current?.mention(target.handle, previous);
      return;
    }
    if (previous) composer.current?.unmention(previous);
    composer.current?.focus();
  };
  const cancelReply = () => {
    if (reply?.handle) composer.current?.unmention(reply.handle);
    setReply(null);
  };

  const pageStyle = {
    "--h-group-header-h": `${headerHeight}px`,
  } as CSSProperties;

  return (
    <main className={s.page} style={pageStyle}>
      <header
        ref={headerRef}
        className={s.frostedHeader}
        data-testid="group-frosted-header"
      >
        <div className={s.frostedBackdrop} aria-hidden="true" />
        <div
          className={s.headerTop}
          data-window-drag
          onMouseDown={onWindowDragMouseDown}
        >
          <div className={s.titleGroup}>
            <button
              type="button"
              className={s.back}
              aria-label="返回群聊列表"
              data-no-drag
              onClick={() => navigate("/groups")}
            >
              <CtrlChevronLeftIcon size={16} />
            </button>
            <h1 className={s.titleText} title={room.name}>
              {room.name}
            </h1>
            <span className={s.sub} title={`${members.length} 位成员 · ${ROUTING_LABELS[routing].title}`}>
              {`${members.length} 位成员 · ${ROUTING_LABELS[routing].title}`}
            </span>
          </div>
        </div>

        <div className={s.memberBar} data-no-drag>
          <div className={s.memberList} aria-label="群成员">
            {members.map((member) => (
              <MemberChip
                key={member.member_id}
                member={member}
                status={live.get(member.member_id)}
                lead={routing === "lead" && state.data?.context?.lead_member_id === member.member_id}
                onMention={mention}
                onError={setActionError}
              />
            ))}
          </div>
          <Button
            variant="outline"
            size="sm"
            className={s.memberSettings}
            leadingIcon={<UiSlidersIcon size={12} />}
            onClick={() => setSettingsOpen(true)}
          >
            群设置
          </Button>
        </div>
      </header>

      <div ref={bodyRef} className={s.body} data-part="group-chat-body">
        <div
          ref={scroller}
          className={s.scroll}
          onScroll={(event) => {
            const el = event.currentTarget;
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_THRESHOLD_PX;
          }}
        >
          <div className={s.column}>
            {log.isError && logMissing ? (
              <div className={s.intro} role="alert">
                <p>聊天记录没有加载出来：{groupErrorText(log.error)}</p>
                <Button size="sm" variant="outline" disabled={log.isFetching} onClick={() => void log.refetch()}>
                  重试
                </Button>
              </div>
            ) : !logMissing && !items.some((item) => item.type === "user" || item.type === "member") && !working ? (
              <div className={s.intro}>
                <p>群已建好。说一句话，{routing === "everyone" ? "每个成员都会" : "合适的成员会"}依次回答；输入 @ 可以点名。</p>
                {state.data?.context?.purpose ? <p className={s.purpose}>群目标：{state.data.context.purpose}</p> : null}
              </div>
            ) : null}
            <GroupTimeline
              items={items}
              members={members}
              live={live}
              routing={routingPending}
              pauseBusy={pauseBusy}
              onContinue={(discussionEventId) => runOnce("resume", () => actions.resume.mutateAsync(discussionEventId))}
              onStop={() => runOnce("stop", () => actions.stop.mutateAsync())}
              onReply={startReply}
              onMention={mention}
              speech={speech}
              onError={setActionError}
              roomId={roomId}
              onRestore={restore}
            />
          </div>
        </div>

        <div ref={composerDockRef} className={s.composerDock} data-part="composer-dock">
          <div className={s.composerBackdrop} data-part="composer-backdrop" aria-hidden="true" />
          <div className={s.composerArea} data-part="composer-area">
            {state.isError ? (
              <div className={s.warn}>暂时连不上群聊服务：{groupErrorText(state.error)}。会自动重试。</div>
            ) : null}
            {log.isError && !logMissing ? (
              <div className={s.warn}>
                最新消息没有拉下来：{groupErrorText(log.error)}
                <Button size="xs" variant="ghost" disabled={log.isFetching} onClick={() => void log.refetch()}>
                  重试
                </Button>
              </div>
            ) : null}
            {driverDown ? (
              <div className={s.warn}>群聊服务没有运行，成员暂时不会回复。重启 Hermes 后再试。</div>
            ) : null}
            {driver?.last_error ? <div className={s.warn}>有成员没能加入讨论：{driver.last_error}</div> : null}
            <GroupPendingActions
              actions={driver?.pending_actions ?? []}
              members={members}
              busy={
                actions.approve.isPending || actions.retry.isPending || actions.discard.isPending || actions.stop.isPending
              }
              onApprove={(input) => runOnce("pending-action", () => actions.approve.mutateAsync(input))}
              onRetry={(input) => runOnce("pending-action", () => actions.retry.mutateAsync(input))}
              onDiscard={(input) => runOnce("pending-action", () => actions.discard.mutateAsync(input))}
              stallError={stallError}
              onClearStall={(attempt) =>
                runOnce("pending-action", async () => {
                  // 停止后卡住的讨论不再挑出来；再准备一次，群就不再算「卡住」。重试要原样带上卡片的成员和执行代次，
                  // 少了内核回 invalid_params。停止失败就不再准备（错误显示出来）；准备时说「已经不卡了」不算错。
                  await actions.stop.mutateAsync();
                  try {
                    await actions.retry.mutateAsync(attempt);
                  } catch (error) {
                    if (!isNothingToRetry(error)) throw error;
                  }
                })}
            />
            {restoreNote ? (
              <div className={s.warn} role="status" data-testid="group-restore-note">
                {restoreNote}
              </div>
            ) : null}
            {actionError ? (
              <div className={s.error} role="alert">
                {actionError}
              </div>
            ) : null}
            {reply ? (
              <div className={s.replyChip} data-testid="group-reply-chip">
                <ChatReplyIcon size={12} aria-hidden="true" />
                <span className={s.replyLabel}>{reply.name ? `回复 ${reply.name}` : "接着这条说"}</span>
                {reply.quote ? <span className={s.replyQuote}>{reply.quote}</span> : null}
                <button type="button" className={s.replyCancel} aria-label="取消回复" title="取消回复" onClick={cancelReply}>
                  <CtrlCloseIcon size={12} />
                </button>
              </div>
            ) : null}
            <GroupComposer
              ref={composer}
              value={draft}
              onChange={setDraft}
              targets={targets}
              sending={send.isPending || uploading}
              working={queueHeld}
              stopping={actions.stop.isPending}
              disabled={!!composerBlocked}
              disabledReason={composerBlocked}
              onSend={() => void submit()}
              attachments={attachmentsSupported ? attachments : undefined}
              onAttachmentsChange={attachmentsSupported ? setAttachments : undefined}
              onStop={() => runOnce("stop", () => actions.stop.mutateAsync())}
            />
          </div>
        </div>
      </div>

      <GroupSettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        room={room}
        context={state.data?.context}
        routingModes={driver?.routing_modes}
        busy={working}
        onDisbanded={() => navigate("/groups")}
      />
    </main>
  );
}
