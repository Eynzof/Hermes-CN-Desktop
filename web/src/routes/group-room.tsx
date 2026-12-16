import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Button, LoadingIndicator } from "@hermes/shared-ui";
import { ChevronLeft, Settings2 } from "lucide-react";
import { TopBar, TopBarActionButton } from "@/components/top-bar/top-bar";
import { GroupComposer, type GroupComposerHandle } from "@/components/group-chat/group-composer";
import { GroupPendingActions } from "@/components/group-chat/group-pending-actions";
import { GroupSettingsDialog } from "@/components/group-chat/group-settings-dialog";
import { GroupTimeline } from "@/components/group-chat/group-timeline";
import { MemberAvatar } from "@/components/group-chat/member-avatar";
import {
  useGroupCapabilities,
  useGroupRoom,
  useGroupRoomActions,
  useGroupsLiveSync,
  useSendGroupMessage,
} from "@/hooks/use-group-chat";
import { groupErrorText, ROUTING_LABELS } from "@/lib/group-chat/labels";
import { memberLabel } from "@/lib/group-chat/roster";
import { awaitingRoute, buildGroupTimeline, memberLiveStatus } from "@/lib/group-chat/timeline";
import s from "./group-room.module.css";

/** 离底部多近算「在看最新消息」：这时新消息到了自动滚到底。 */
const STICK_THRESHOLD_PX = 120;

export function GroupRoomRoute() {
  useGroupsLiveSync();
  const navigate = useNavigate();
  const { roomId: rawRoomId } = useParams();
  const roomId = rawRoomId ? decodeURIComponent(rawRoomId) : undefined;
  const { state, log, driver, busy } = useGroupRoom(roomId);
  const capabilities = useGroupCapabilities();
  const send = useSendGroupMessage(roomId);
  const actions = useGroupRoomActions(roomId);
  const composer = useRef<GroupComposerHandle>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const [draft, setDraft] = useState("");
  const [actionError, setActionError] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);

  const room = state.data?.room;
  const members = useMemo(() => room?.members ?? [], [room?.members]);
  const events = log.data?.events;
  const items = useMemo(
    () => buildGroupTimeline(events ?? [], members, { maxContinues: driver?.max_continues }),
    [events, members, driver?.max_continues],
  );
  const live = useMemo(() => memberLiveStatus(driver?.member_activity), [driver?.member_activity]);
  const targets = useMemo(
    () => members.map((member) => ({ handle: member.handle, label: memberLabel(member) })),
    [members],
  );
  const working = !!driver && (driver.working || driver.member_activity.length > 0);
  const routingPending = useMemo(
    () => !working && awaitingRoute(events ?? [], state.data?.context?.routing, targets.map((target) => target.handle)),
    [working, events, state.data?.context?.routing, targets],
  );
  const disbanded = !!room?.disbanded_at;
  const driverDown = (driver && !driver.running) || capabilities.data?.driver === false;

  // 新内容到了：用户本来就在底部附近才跟着滚，正在往上翻历史时不打扰。
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [items.length, live]);

  const run = useCallback(async (job: () => Promise<unknown>) => {
    setActionError("");
    try {
      await job();
    } catch (error) {
      setActionError(groupErrorText(error));
    }
  }, []);

  const submit = () => {
    const text = draft.trim();
    if (!text || send.isPending) return;
    setActionError("");
    stick.current = true;
    send.mutate(
      { text },
      {
        onSuccess: () => setDraft(""),
        onError: (error) => setActionError(groupErrorText(error)),
      },
    );
  };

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

  if (state.isError || !room) {
    return (
      <main className={s.page}>
        <TopBar title="群聊" />
        <div className={s.center}>
          <p>{state.error ? groupErrorText(state.error) : "找不到这个群。"}</p>
          <Button variant="outline" onClick={() => navigate("/groups")}>
            返回群聊列表
          </Button>
        </div>
      </main>
    );
  }

  const routing = state.data?.context?.routing ?? "everyone";
  const pauseBusy = actions.resume.isPending || actions.stop.isPending;

  return (
    <main className={s.page}>
      <TopBar
        title={
          <span className={s.title}>
            <button type="button" className={s.back} aria-label="返回群聊列表" onClick={() => navigate("/groups")}>
              <ChevronLeft size={16} />
            </button>
            {room.name}
          </span>
        }
        sub={`${members.length} 位成员 · ${ROUTING_LABELS[routing].title}`}
        right={
          <TopBarActionButton
            leadingIcon={<Settings2 size={12} />}
            disabled={disbanded}
            onClick={() => setSettingsOpen(true)}
          >
            群设置
          </TopBarActionButton>
        }
      />

      <div className={s.memberBar} aria-label="群成员">
        {members.map((member) => {
          const status = live.get(member.member_id);
          const name = memberLabel(member);
          const lead = routing === "lead" && state.data?.context?.lead_member_id === member.member_id;
          return (
            <button
              key={member.member_id}
              type="button"
              className={s.memberChip}
              data-phase={status?.phase ?? "idle"}
              title={`@${member.handle}`}
              onClick={() => composer.current?.mention(member.handle)}
            >
              <MemberAvatar name={name} seed={member.member_id} size={20} />
              <span>{name}</span>
              {lead ? <span className={s.leadBadge}>组长</span> : null}
              {status ? <span className={s.dot} aria-label={status.phase === "working" ? "正在回复" : "排队中"} /> : null}
            </button>
          );
        })}
      </div>

      <div
        ref={scroller}
        className={s.scroll}
        onScroll={(event) => {
          const el = event.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_THRESHOLD_PX;
        }}
      >
        <div className={s.column}>
          {!items.some((item) => item.type === "user" || item.type === "member") && !working ? (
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
            onContinue={(discussionEventId) => void run(() => actions.resume.mutateAsync(discussionEventId))}
            onStop={() => void run(() => actions.stop.mutateAsync())}
            onReply={(handle) => composer.current?.mention(handle)}
          />
        </div>
      </div>

      <div className={s.composerArea}>
        {driverDown && !disbanded ? (
          <div className={s.warn}>群聊服务没有运行，成员暂时不会回复。重启 Hermes 后再试。</div>
        ) : null}
        {driver?.last_error ? <div className={s.warn}>有成员没能加入讨论：{driver.last_error}</div> : null}
        <GroupPendingActions
          actions={driver?.pending_actions ?? []}
          members={members}
          busy={actions.approve.isPending || actions.retry.isPending}
          onApprove={(input) => void run(() => actions.approve.mutateAsync(input))}
          onRetry={(input) => void run(() => actions.retry.mutateAsync(input))}
        />
        {actionError ? (
          <div className={s.error} role="alert">
            {actionError}
          </div>
        ) : null}
        <GroupComposer
          ref={composer}
          value={draft}
          onChange={setDraft}
          targets={targets}
          sending={send.isPending}
          working={working || busy}
          stopping={actions.stop.isPending}
          disabled={disbanded}
          disabledReason="这个群已经解散"
          onSend={submit}
          onStop={() => void run(() => actions.stop.mutateAsync())}
        />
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
