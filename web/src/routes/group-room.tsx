import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { useAtom, useAtomValue } from "jotai";
import { useNavigate, useParams } from "react-router-dom";
import { Button, LoadingIndicator } from "@hermes/shared-ui";
import { ChatReplyIcon, CtrlCloseIcon } from "@hermes/icons";
import type { GroupRoutingMode } from "@hermes/protocol";
import { TopBar } from "@/components/top-bar/top-bar";
import { AgentDialogsProvider } from "@/components/bots/agent-profile-card";
import { GroupComposer, type GroupComposerHandle } from "@/components/group-chat/group-composer";
import { GroupCollabRail } from "@/components/group-chat/group-collab-rail";
import { GroupPendingActions } from "@/components/group-chat/group-pending-actions";
import { GroupRoomHeader } from "@/components/group-chat/group-room-header";
import {
  GroupTimeline,
  replyQuote,
  type GroupReplyTarget,
  type GroupRestoreMessage,
} from "@/components/group-chat/group-timeline";
import { MemberDirectoryProvider } from "@/components/group-chat/member-card";
import {
  useGroupCapabilities,
  useGroupRoom,
  useGroupRoomActions,
  useGroupsLiveSync,
  useSendGroupMessage,
  useGroupGatewayState,
} from "@/hooks/use-group-chat";
import {
  extractGroupAttachments,
  extractGroupDeliverables,
} from "@/lib/group-chat/artifacts-extract";
import { groupErrorText, isGroupNotFound, isNothingToRetry } from "@/lib/group-chat/labels";
import { memberLabel } from "@/lib/group-chat/roster";
import {
  forgetRememberedGroupRooms,
  nextActiveGroupDestination,
} from "@/lib/group-route-memory";
import {
  archiveGroupRoomLocal,
  readArchivedGroupIds,
} from "@/lib/group-ui-state";
import {
  groupCollabRailOpenAtom,
  groupCollabRailTabAtom,
  groupRoomsSnapshotAtom,
} from "@/stores/group-chat-ui";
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

function GroupRoom() {
  useGroupsLiveSync();
  const navigate = useNavigate();
  const { roomId: rawRoomId } = useParams();
  const roomId = rawRoomId ? decodeURIComponent(rawRoomId) : undefined;
  const { state, log, driver } = useGroupRoom(roomId);
  const capabilities = useGroupCapabilities();
  const send = useSendGroupMessage(roomId);
  const actions = useGroupRoomActions(roomId);
  const knownRooms = useAtomValue(groupRoomsSnapshotAtom);
  const [collabOpen, setCollabOpen] = useAtom(groupCollabRailOpenAtom);
  const [collabTab, setCollabTab] = useAtom(groupCollabRailTabAtom);

  const composer = useRef<GroupComposerHandle>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const composerDockRef = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLElement>(null);
  const [headerHeight, setHeaderHeight] = useState(100);
  const [highlightedSeq, setHighlightedSeq] = useState<number | null>(null);
  const highlightTimerRef = useRef<number | null>(null);
  const stick = useRef(true);
  const handleComposerInsetChange = useCallback(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, []);
  useComposerBottomInset(bodyRef, composerDockRef, {
    onInsetChange: handleComposerInsetChange,
  });
  const pendingSend = useRef<PendingSend | null>(null);
  const [draft, setDraftState] = useState(() => readComposerDraft({ kind: "group", roomId }));
  const setDraft = useCallback(
    (text: string) => {
      setDraftState(text);
      writeComposerDraft({ kind: "group", roomId }, text);
    },
    [roomId],
  );
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([]);
  const uploaded = useRef(newGroupUploadCache());
  const [uploading, setUploading] = useState(false);
  const [actionError, setActionError] = useState("");
  const [reply, setReply] = useState<GroupReplyTarget | null>(null);
  const [restoreNote, setRestoreNote] = useState("");
  const latest = useRef({ draft, reply, attachments });
  latest.current = { draft, reply, attachments };
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
      }
    };
  }, []);
  const { controls: speech } = useSpeechPlayback();

  const fallbackRoom = useMemo(
    () => knownRooms?.find((candidate) => candidate.room_id === roomId && candidate.disbanded_at == null),
    [knownRooms, roomId],
  );
  const room = state.data?.room ?? (state.isLoading ? fallbackRoom : undefined);
  const members = useMemo(() => room?.members ?? [], [room?.members]);
  const events = log.data?.events;
  const items = useMemo(
    () =>
      buildGroupTimeline(events ?? [], members, {
        maxContinues: driver?.max_continues,
        working: workingNow(driver),
      }),
    [events, members, driver],
  );
  const live = useMemo(() => memberLiveStatus(driver?.member_activity), [driver?.member_activity]);
  const aggregatedAttachments = useMemo(
    () => extractGroupAttachments(events ?? []),
    [events],
  );
  const aggregatedDeliverables = useMemo(
    () => extractGroupDeliverables(events ?? [], members),
    [events, members],
  );
  const targets = useMemo(
    () => members.map((member) => ({ handle: member.handle, label: memberLabel(member), profile: member.profile })),
    [members],
  );
  const working = workingNow(driver);

  const queueHeld =
    working ||
    !!driver?.blocked ||
    (driver?.pending_actions ?? []).some(
      (action) =>
        !((action.kind === "retry" || action.kind === "discard") && !String(action.task_id ?? "").startsWith("prepare:")),
    );
  const attachmentsSupported = !!capabilities.data?.methods.includes("groups.attachment.upload");
  const routingPending = useMemo(
    () =>
      !working &&
      awaitingRoute(
        events ?? [],
        state.data?.context?.routing,
        targets.map((target) => target.handle),
      ),
    [working, events, state.data?.context?.routing, targets],
  );
  const driverDown = (driver && !driver.running) || capabilities.data?.driver === false;
  const logMissing = !log.data;
  const gatewayHold = useGroupGatewayState();
  const composerBlocked = logMissing
    ? "聊天记录还没加载出来"
    : gatewayHold.holdWrites
      ? gatewayHold.checking
        ? "正在确认群聊服务状态，稍等一下再发"
        : "群聊服务启动中，稍等一下再发"
      : "";
  const handedOff = useMemo(() => handedOffThreads(events ?? []), [events]);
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

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [items.length, live]);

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

  const jumpToMessage = useCallback((seq: number) => {
    const container = scroller.current;
    const target = container?.querySelector<HTMLElement>(`[data-seq="${seq}"]`);
    if (target && typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ behavior: "smooth", block: "center" });
    }
    setHighlightedSeq(seq);
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current);
    }
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlightedSeq((curr) => (curr === seq ? null : curr));
    }, 1_800);
  }, []);

  const submit = async () => {
    const text = draft.trim();
    const files = attachments;
    const replyAtSubmit = reply;
    if ((!text && !files.length) || send.isPending || uploading || composerBlocked || !roomId) return;
    const draftTarget = { kind: "group" as const, roomId };
    setActionError("");
    stick.current = true;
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
      if (!alive.current) return;
      if (latest.current.attachments.map((item) => item.id).join(",") !== files.map((item) => item.id).join(",")) {
        setActionError("上传时附件改过了，请确认后再点发送。");
        return;
      }
    }
    const attempt = sendAttemptFor(
      pendingSend.current,
      text,
      undefined,
      replyAtSubmit?.threadId,
      groupAttachmentKey(uploaded.current, files),
    );
    pendingSend.current = attempt;
    if (latest.current.draft.trim() === text) writeComposerDraft(draftTarget, "");
    send.mutate(
      { text, eventId: attempt.eventId, threadId: attempt.threadId, attachments: manifest },
      {
        onSuccess: () => {
          if (pendingSend.current === attempt) pendingSend.current = null;
          if (latest.current.draft.trim() === text) setDraft("");
          if (latest.current.reply === replyAtSubmit) setReply(null);
          setRestoreNote("");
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

  const restore = useCallback(
    (message: GroupRestoreMessage) => {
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
    },
    [draft, setDraft, handedOff],
  );

  if (!roomId) return null;

  if (!room && state.isLoading) {
    return (
      <main className={s.page}>
        <div className={s.mainPane}>
          <TopBar title="群聊" />
          <div className={s.center}>
            <LoadingIndicator size="sm" />
          </div>
        </div>
      </main>
    );
  }

  if (!room || isGroupNotFound(state.error)) {
    return (
      <main className={s.page}>
        <div className={s.mainPane}>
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
                前往群聊工作台
              </Button>
            </div>
          </div>
        </div>
      </main>
    );
  }

  const routing: GroupRoutingMode = state.data?.context?.routing ?? "everyone";
  const leadMemberId = state.data?.context?.lead_member_id ?? "";
  const pauseBusy = actions.resume.isPending || actions.stop.isPending;
  const mention = (handle: string) => composer.current?.mention(handle);

  const startReply = (target: GroupReplyTarget) => {
    const previous = reply?.handle;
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

  const handleSelectRouting = async (next: { routing: GroupRoutingMode; leadMemberId?: string }) => {
    await run(() =>
      actions.context.mutateAsync({
        purpose: state.data?.context?.purpose ?? "",
        notes: state.data?.context?.notes ?? "",
        routing: next.routing,
        leadMemberId: next.routing === "lead" ? next.leadMemberId : undefined,
      }),
    );
  };

  const handleArchiveRoom = () => {
    const nextArchived = archiveGroupRoomLocal(room.room_id);
    forgetRememberedGroupRooms([room.room_id]);
    navigate(nextActiveGroupDestination(room.room_id, knownRooms, nextArchived));
  };

  const handleDisbandedRoom = () => {
    forgetRememberedGroupRooms([room.room_id]);
    navigate(nextActiveGroupDestination(room.room_id, knownRooms, readArchivedGroupIds()));
  };

  const pageStyle = {
    "--h-group-header-h": `${headerHeight}px`,
  } as CSSProperties;

  return (
    <main className={s.page} style={pageStyle}>
      <div className={s.mainPane}>
        <GroupRoomHeader
          headerRef={headerRef}
          room={room}
          members={members}
          routing={routing}
          leadMemberId={leadMemberId}
          routingModes={driver?.routing_modes}
          routingBusy={Boolean(actions.context?.isPending)}
          live={live}
          working={working}
          maxRounds={driver?.max_rounds ?? 3}
          pendingCount={driver?.pending_actions?.length ?? 0}
          collabOpen={collabOpen}
          onToggleCollab={() => setCollabOpen((open) => !open)}
          onSelectRouting={handleSelectRouting}
          onMention={mention}
          onError={setActionError}
        />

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
              {log.isLoading && !log.data ? (
                <div className={s.intro} data-testid="group-log-loading">
                  <LoadingIndicator size="sm" />
                </div>
              ) : log.isError && logMissing ? (
                <div className={s.intro} role="alert">
                  <p>聊天记录没有加载出来：{groupErrorText(log.error)}</p>
                  <Button size="sm" variant="outline" disabled={log.isFetching} onClick={() => void log.refetch()}>
                    重试
                  </Button>
                </div>
              ) : !logMissing && !items.some((item) => item.type === "user" || item.type === "member") && !working ? (
                <div className={s.intro}>
                  <p>
                    群已建好。说一句话，{routing === "everyone" ? "每个成员都会" : "合适的成员会"}依次回答；输入 @ 可以点名。
                  </p>
                  {state.data?.context?.purpose ? <p className={s.purpose}>群目标：{state.data.context.purpose}</p> : null}
                </div>
              ) : null}
              <GroupTimeline
                items={items}
                members={members}
                live={live}
                leadMemberId={routing === "lead" ? leadMemberId : undefined}
                maxRounds={driver?.max_rounds}
                highlightedSeq={highlightedSeq}
                routing={routingPending}
                pauseBusy={pauseBusy}
                onContinue={(discussionEventId) => runOnce("resume", () => actions.resume.mutateAsync(discussionEventId))}
                onStop={() => runOnce("stop", () => actions.stop.mutateAsync())}
                onReply={startReply}
                onMention={mention}
                onJumpToMessage={jumpToMessage}
                onOpenDeliverables={() => {
                  setCollabTab("files");
                  setCollabOpen(true);
                }}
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
              {driver?.last_error ? <div className={s.warn}>有成员未能加入讨论：{groupErrorText(driver.last_error)}</div> : null}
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
                    await actions.stop.mutateAsync();
                    try {
                      await actions.retry.mutateAsync(attempt);
                    } catch (error) {
                      if (!isNothingToRetry(error)) throw error;
                    }
                  })
                }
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
      </div>

      <GroupCollabRail
        room={room}
        context={state.data?.context}
        driver={driver}
        live={live}
        busy={working}
        open={collabOpen}
        onClose={() => setCollabOpen(false)}
        activeTab={collabTab}
        onSelectTab={setCollabTab}
        attachments={aggregatedAttachments}
        deliverables={aggregatedDeliverables}
        onMention={mention}
        onJumpToMessage={jumpToMessage}
        onArchived={handleArchiveRoom}
        onDisbanded={handleDisbandedRoom}
      />
    </main>
  );
}
