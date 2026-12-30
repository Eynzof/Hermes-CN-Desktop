import { useCallback, useEffect, useMemo, useReducer, useRef } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { GroupAttachmentManifestEntry } from "@/lib/group-chat/attachments";
import { readComposerDraft, writeComposerDraft } from "@/lib/composer-drafts";
import {
  type GroupRoom,
  type GroupRoomEvent,
  type GroupRoutingMode,
  type GroupsStateResult,
} from "@hermes/protocol";
import { getGatewayClient } from "@/lib/gateway-client";
import { fetchJSON } from "@/lib/transport";
import { groupGatewayPhaseKey } from "@/lib/group-chat/gateway-phase-key";
import { useVisibleInterval } from "@/hooks/use-visible-interval";
import {
  approveGroupAction,
  continueGroupDiscussion,
  createGroupRoom,
  discardGroupTask,
  disbandGroupRoom,
  fetchGroupCapabilities,
  fetchGroupLog,
  fetchGroupRooms,
  fetchGroupState,
  renameGroupRoom,
  retryGroupTask,
  sendGroupMessage,
  setGroupContext,
  stopGroupRoom,
  updateGroupMembers,
} from "@/lib/group-chat/client";
import { applyLogDelta, changedRoomIds, mergeLocalEvent, type GroupLogData } from "@/lib/group-chat/sync";
import { isGroupNotFound } from "@/lib/group-chat/labels";
import { memberLabel, type GroupRosterEntry } from "@/lib/group-chat/roster";
import {
  groupRoomsSnapshotAtom,
  groupRoomSummariesAtom,
  type GroupRoomRuntimeSummary,
} from "@/stores/group-chat-ui";

export type { GroupLogData } from "@/lib/group-chat/sync";

export const groupQueryKeys = {
  all: ["groups"] as const,
  capabilities: ["groups", "capabilities"] as const,
  list: ["groups", "list"] as const,
  states: ["groups", "state"] as const,
  state: (roomId: string) => ["groups", "state", roomId] as const,
  log: (roomId: string) => ["groups", "log", roomId] as const,
};

/** 群在干活时轮询快一些（`groups.changed` 事件丢了也能跟上），空闲时慢一些。 */
const WORKING_POLL_MS = 3_000;
const IDLE_POLL_MS = 20_000;

export function useGroupCapabilities() {
  return useQuery({
    queryKey: groupQueryKeys.capabilities,
    queryFn: fetchGroupCapabilities,
    staleTime: 30_000,
    retry: 1,
  });
}

function summarizeGroupState(state: GroupsStateResult): GroupRoomRuntimeSummary {
  const { room, driver_status: driver, context } = state;
  const members = room.members ?? [];
  const memberById = new Map(members.map((m) => [m.member_id, m]));
  const nameOf = (id: unknown): string | undefined => {
    if (Array.isArray(id)) return id.map(nameOf).filter(Boolean).join("、") || undefined;
    if (typeof id !== "string" || !id) return undefined;
    const found = memberById.get(id);
    return found ? memberLabel(found) : id;
  };
  const activities = driver?.member_activity ?? [];
  const primary =
    activities.find((row) => row.status === "running") ??
    activities.find((row) => row.status === "stopping") ??
    activities[0];
  const pendingActions = driver?.pending_actions ?? [];
  const approvalAction = pendingActions.find((a) => a.kind === "approval") ?? pendingActions[0];
  return {
    roomId: room.room_id,
    working: Boolean(driver && (driver.working || activities.length > 0)),
    blocked: Boolean(driver?.blocked),
    pendingCount: pendingActions.length,
    pendingMemberName: approvalAction ? nameOf(approvalAction.member_id) : undefined,
    activeMemberId: primary?.member_id,
    activeMemberName: primary ? nameOf(primary.member_id) : undefined,
    activeTool: primary?.tool ?? undefined,
    roundIndex: typeof primary?.round_index === "number" ? primary.round_index : undefined,
    routing: context?.routing,
    leadMemberId: context?.lead_member_id || undefined,
    updatedAt: room.updated_at,
  };
}

function liveGroupRooms(rooms: GroupRoom[]) {
  return rooms.filter((room) => room.disbanded_at == null);
}

export function useGroupRooms() {
  const setSnapshot = useSetAtom(groupRoomsSnapshotAtom);
  const query = useQuery({
    queryKey: groupQueryKeys.list,
    queryFn: fetchGroupRooms,
    select: liveGroupRooms,
    staleTime: 5_000,
  });
  useEffect(() => {
    if (query.data) {
      setSnapshot(query.data);
    }
  }, [query.data, setSnapshot]);
  return query;
}

/** 桌面版看门狗对消息网关在做什么（Rust `gateway_telemetry::Phase`）。 */
export type GroupGatewayPhase = "off" | "starting" | "running" | "paused" | "stopped";

export { groupGatewayPhaseKey };
const GATEWAY_STARTING_POLL_MS = 2_000;
const GATEWAY_DOWN_POLL_MS = 5_000;
const GATEWAY_SETTLED_POLL_MS = 15_000;
/** 网关刚起来时群还在移交给它，过一会儿再拉一次列表。 */
export const GROUP_HANDOFF_SETTLE_MS = 5_000;

/**
 * 「启动中」最多拦多久（群里发言、新建群）。网关起来前建的群、发的话会横跨接管，内核 cn.4 接不上，
 * 所以先拦着；但网关反复起不来时，看门狗要试满 5 次（约 230 秒，加上每次启动本身的时间，Windows 上
 * 4～8 分钟）才转「已暂停」，而这时 Hermes 自己托管的群其实能用。真机上从 App 启动到网关接管：
 * Windows 约 50 秒、macOS 几秒。取 120 秒：比 Windows 实测多一倍多，慢一些的机器也能等到接管；
 * 真起不来时最多锁 2 分钟，之后只提示、不拦。
 */
export const GATEWAY_START_HOLD_MS = 120_000;

/** 这一段「启动中」从什么时候开始（各页面共用；看到不是 starting 就清掉）。 */
let startingSince: number | null = null;
/**
 * 第一次要网关状态是什么时候（冷启动后第一次状态回来之前，也按「启动中」拦，同样最多拦
 * GATEWAY_START_HOLD_MS）。只记一次：状态一旦回来过，react-query 缓存里就一直有值。
 */
let firstAskedAt: number | null = null;

export function __resetGroupGatewayHoldForTests(): void {
  startingSince = null;
  firstAskedAt = null;
}

async function readGroupGatewayPhase(): Promise<GroupGatewayPhase> {
  const status = await window.hermesDesktop?.managedGatewayStatus?.();
  const phase = status?.phase ?? "off";
  if (phase === "off" || phase === "running") return phase;
  // 看门狗每 10 秒才看一次，网关可能已经起来了（也可能是用户刚手动启动的）。
  const runtimeStatus = await fetchJSON<{ gateway_running?: boolean }>("/api/status").catch(() => null);
  return runtimeStatus?.gateway_running ? "running" : phase;
}

export async function fetchGroupGatewayPhase(): Promise<GroupGatewayPhase> {
  const phase = await readGroupGatewayPhase();
  startingSince = phase === "starting" ? (startingSince ?? Date.now()) : null;
  return phase;
}

export interface GroupGatewayState {
  phase: GroupGatewayPhase;
  /**
   * 现在要不要拦着建群、在群里发言：网关正在起来（马上要接管群），或者冷启动后第一次状态还没回来；
   * 这一段还没超过 GATEWAY_START_HOLD_MS，并且状态查询没出错。已暂停、已停止、查询出错都不拦；
   * 浏览器里、外接内核时没有看门狗，也不拦。
   */
  holdWrites: boolean;
  /** 拦着是因为第一次状态还没回来（不是确定在启动中）。 */
  checking: boolean;
}

/** 建群被拦时的说明（群列表的按钮、建群对话框共用）。 */
export function groupCreateHoldText(state: GroupGatewayState): string {
  if (!state.holdWrites) return "";
  return state.checking ? "正在确认群聊服务状态，稍等一下再建群" : "群聊服务启动中，稍等一下再建群";
}

/**
 * 有 bot 档案或消息平台时，群归网关所有，网关起来之前这些群不在列表里。
 * 返回网关的状态，列表据此提示「群聊服务启动中」；网关起来后重新拉群列表。
 * 浏览器里、外接内核时没有看门狗，一律是 off。
 */
export function useGroupGatewayPhase(): GroupGatewayPhase {
  return useGroupGatewayState().phase;
}

/** 网关状态，加上「启动中」现在要不要拦（见 GATEWAY_START_HOLD_MS）。 */
export function useGroupGatewayState(): GroupGatewayState {
  const queryClient = useQueryClient();
  const supported = typeof window !== "undefined" && Boolean(window.hermesDesktop?.managedGatewayStatus);
  if (supported && firstAskedAt === null) firstAskedAt = Date.now();
  const { data, isError } = useQuery({
    queryKey: groupGatewayPhaseKey,
    queryFn: fetchGroupGatewayPhase,
    enabled: supported,
    refetchInterval: (query) => {
      const phase = query.state.data;
      if (phase === "starting") return GATEWAY_STARTING_POLL_MS;
      return phase === "paused" || phase === "stopped" ? GATEWAY_DOWN_POLL_MS : GATEWAY_SETTLED_POLL_MS;
    },
  });
  const previous = useRef<GroupGatewayPhase | undefined>(undefined);
  useEffect(() => {
    const was = previous.current;
    previous.current = data;
    if (data !== "running" || was === undefined || was === "running") return;
    const refresh = () => void queryClient.invalidateQueries({ queryKey: groupQueryKeys.all });
    refresh();
    const timer = window.setTimeout(refresh, GROUP_HANDOFF_SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [data, queryClient]);

  // 到了上限就重画一次，不拦了。
  const checking = supported && data === undefined;
  const since = data === "starting" ? startingSince : checking ? firstAskedAt : null;
  const holdUntil = since === null ? 0 : since + GATEWAY_START_HOLD_MS;
  const [, wake] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    if (!holdUntil) return;
    const left = holdUntil - Date.now();
    if (left <= 0) return;
    const timer = window.setTimeout(wake, left);
    return () => window.clearTimeout(timer);
  }, [holdUntil]);
  const holding = (data === "starting" || checking) && !isError && holdUntil > Date.now();
  return { phase: data ?? "off", holdWrites: holding, checking: holding && checking };
}

/**
 * 串行化的刷新：正在刷新时又来了新信号，就在这次结束后再刷一次，
 * 不会并发也不会漏掉最后一次变化。
 */
export function createCoalescedRunner(run: () => Promise<unknown>): () => Promise<void> {
  let running: Promise<void> | null = null;
  let dirty = false;
  return () => {
    if (running) {
      dirty = true;
      return running;
    }
    running = (async () => {
      try {
        do {
          dirty = false;
          await run().catch(() => undefined);
        } while (dirty);
      } finally {
        running = null;
      }
    })();
    return running;
  };
}

/** 从缓存的游标往后增量拉日志。游标只按内核返回的结果推进（见 `GroupLogData.lastSeq`）。 */
export async function loadLogDelta(queryClient: QueryClient, roomId: string): Promise<GroupLogData> {
  const key = groupQueryKeys.log(roomId);
  const since = queryClient.getQueryData<GroupLogData>(key)?.lastSeq ?? 0;
  const delta = await fetchGroupLog(roomId, since);
  // 拉取期间可能有本地事件（刚发出的消息）并进了缓存：以拉完时的缓存为准，别把它覆盖掉。
  return applyLogDelta(queryClient.getQueryData<GroupLogData>(key), since, delta);
}

/** 把一条刚发出的事件直接并进日志缓存，不用等下一次刷新；不推进游标，缓存没加载出来时不动。 */
function mergeEventIntoLog(queryClient: QueryClient, roomId: string, event: GroupRoomEvent) {
  queryClient.setQueryData<GroupLogData>(groupQueryKeys.log(roomId), (previous) => mergeLocalEvent(previous, event));
}

/**
 * 订阅 `groups.changed`：群列表和打开着的群跟着内核刷新。
 * 群聊页面挂载时调用一次即可。
 */
export function useGroupsLiveSync() {
  const queryClient = useQueryClient();
  const runners = useRef(new Map<string, () => Promise<void>>());

  const runnerFor = useCallback(
    (key: string, run: () => Promise<unknown>) => {
      let runner = runners.current.get(key);
      if (!runner) {
        runner = createCoalescedRunner(run);
        runners.current.set(key, runner);
      }
      return runner;
    },
    [],
  );

  useEffect(() => {
    const client = getGatewayClient();
    const refreshList = runnerFor("list", () =>
      queryClient.refetchQueries({ queryKey: groupQueryKeys.list, exact: true, type: "active" }),
    );
    const refreshRoom = (roomId: string) =>
      runnerFor(`room:${roomId}`, () =>
        queryClient.refetchQueries({ queryKey: groupQueryKeys.state(roomId), exact: true, type: "active" }),
      )();
    const refreshOpenRooms = runnerFor("rooms", () =>
      queryClient.refetchQueries({ queryKey: groupQueryKeys.states, type: "active" }),
    );

    const offChanged = client.on("groups.changed", (event) => {
      const roomIds = changedRoomIds((event as { payload?: unknown }).payload);
      void refreshList();
      // 没说是哪些群：打开着的群都刷新一遍。
      if (roomIds === null) void refreshOpenRooms();
      else for (const roomId of roomIds) void refreshRoom(roomId);
    });
    // 重连后事件可能丢了：整体刷新一次。
    let wasOpen = client.state === "open";
    const offState = client.onState((state) => {
      if (state === "open" && !wasOpen) {
        void queryClient.invalidateQueries({ queryKey: groupQueryKeys.all });
      }
      wasOpen = state === "open";
    });
    return () => {
      offChanged();
      offState();
    };
  }, [queryClient, runnerFor]);
}

/**
 * 一个群的实时数据：`groups.state`（成员状态、待审批、上下文）和增量拉取的日志。
 * state 发现有新事件（latest_seq 变大）时自动补拉日志。
 */
export function useGroupRoom(roomId: string | undefined) {
  const queryClient = useQueryClient();
  const setSummaries = useSetAtom(groupRoomSummariesAtom);
  const rooms = useAtomValue(groupRoomsSnapshotAtom);
  const listed = !rooms || rooms.some((room) => room.room_id === roomId && room.disbanded_at == null);
  const enabled = !!roomId;

  const state = useQuery<GroupsStateResult>({
    queryKey: groupQueryKeys.state(roomId ?? ""),
    queryFn: () => fetchGroupState(roomId!),
    enabled,
    staleTime: 1_000,
  });

  useEffect(() => {
    // A stale state response can arrive after the list already removed the room.
    if (!listed || !roomId || state.data?.room.room_id !== roomId ||
        state.data.room.disbanded_at != null || isGroupNotFound(state.error)) return;
    const summary = summarizeGroupState(state.data);
    setSummaries((prev) => ({ ...prev, [roomId]: summary }));
    return () => {
      setSummaries((prev) => prev[roomId] === summary ? withoutSummary(prev, roomId) : prev);
    };
  }, [listed, roomId, setSummaries, state.data, state.error]);

  const log = useQuery<GroupLogData>({
    queryKey: groupQueryKeys.log(roomId ?? ""),
    queryFn: () => loadLogDelta(queryClient, roomId!),
    enabled,
    staleTime: Infinity,
  });

  const refreshLog = useMemo(
    () =>
      roomId
        ? createCoalescedRunner(() =>
            queryClient.refetchQueries({ queryKey: groupQueryKeys.log(roomId), exact: true, type: "active" }),
          )
        : () => Promise.resolve(),
    [queryClient, roomId],
  );

  const latestSeq = state.data?.room.latest_seq ?? 0;
  const lastSeq = log.data?.lastSeq ?? 0;
  useEffect(() => {
    if (log.isSuccess && latestSeq > lastSeq) void refreshLog();
  }, [latestSeq, lastSeq, log.isSuccess, refreshLog]);

  const driver = state.data?.driver_status ?? null;
  const busy = !!driver && (driver.working || driver.pending_actions.length > 0 || driver.member_activity.length > 0);
  const changeEvents = state.data?.change_events === true;
  useVisibleInterval(
    () => void state.refetch(),
    enabled ? (busy || !changeEvents ? WORKING_POLL_MS : IDLE_POLL_MS) : null,
    { catchUpOnVisible: true },
  );

  return { state, log, driver, busy };
}

function useRoomRefresh(roomId: string | undefined) {
  const queryClient = useQueryClient();
  return useCallback(async () => {
    if (!roomId) return;
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: groupQueryKeys.state(roomId) }),
      queryClient.invalidateQueries({ queryKey: groupQueryKeys.list }),
    ]);
  }, [queryClient, roomId]);
}

export function useCreateGroupRoom() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      roomId: string;
      name: string;
      members: GroupRosterEntry[];
      routing?: GroupRoutingMode;
      leadMemberId?: string;
      purpose?: string;
      notes?: string;
      initialMessage?: string;
    }) => {
      const { room } = await createGroupRoom(input);
      const routing = input.routing ?? "everyone";
      const purpose = input.purpose?.trim() ?? "";
      const notes = input.notes?.trim() ?? "";
      if (routing !== "everyone" || purpose || notes) {
        await setGroupContext({
          roomId: room.room_id,
          purpose,
          notes,
          routing,
          leadMemberId: input.leadMemberId,
        });
      }
      const initialText = input.initialMessage?.trim();
      if (initialText) {
        await sendGroupMessage({ roomId: room.room_id, text: initialText });
      }
      return room;
    },
    onSuccess: (room: GroupRoom) => {
      queryClient.setQueryData<GroupRoom[]>(groupQueryKeys.list, (rooms) =>
        rooms ? [room, ...rooms.filter((r) => r.room_id !== room.room_id)] : rooms,
      );
      void queryClient.invalidateQueries({ queryKey: groupQueryKeys.list });
    },
  });
}

export function useSendGroupMessage(roomId: string | undefined) {
  const queryClient = useQueryClient();
  const refresh = useRoomRefresh(roomId);
  return useMutation({
    mutationFn: (input: { text: string; threadId?: string; eventId?: string; attachments?: GroupAttachmentManifestEntry[] }) =>
      sendGroupMessage({ roomId: roomId!, ...input }),
    onSuccess: (result) => {
      if (roomId) mergeEventIntoLog(queryClient, roomId, result.event);
      void refresh();
    },
    // 群聊页发送时先清掉存着的草稿；发送失败而页面已经离开时，在这里把原话放回草稿。
    onError: (_error, input) => {
      const target = { kind: "group" as const, roomId };
      if (roomId && input.text && !readComposerDraft(target).trim()) writeComposerDraft(target, input.text);
    },
  });
}

function withoutSummary(summaries: Record<string, GroupRoomRuntimeSummary>, id: string) {
  if (!summaries[id]) return summaries;
  const next = { ...summaries };
  delete next[id];
  return next;
}

function useDisbandSuccess() {
  const queryClient = useQueryClient();
  const setSummaries = useSetAtom(groupRoomSummariesAtom);
  const setSnapshot = useSetAtom(groupRoomsSnapshotAtom);
  return ({ tombstone }: Awaited<ReturnType<typeof disbandGroupRoom>>) => {
    // Use the receipt, since the open room may have changed while disbanding.
    const id = tombstone.room_id;
    const remove = (rooms?: GroupRoom[]) => rooms?.filter((room) => room.room_id !== id);
    setSummaries((prev) => withoutSummary(prev, id));
    setSnapshot(remove);
    queryClient.setQueryData<GroupRoom[]>(groupQueryKeys.list, remove);
    void queryClient.invalidateQueries({ queryKey: groupQueryKeys.list });
  };
}

/** 停止、继续、审批、重试、丢弃、改名、设置、改成员、解散：成功后刷新这个群。 */
export function useGroupRoomActions(roomId: string | undefined) {
  const onDisband = useDisbandSuccess();
  const refresh = useRoomRefresh(roomId);
  const onSuccess = () => void refresh();
  const need = () => {
    if (!roomId) throw new Error("没有打开的群聊");
    return roomId;
  };

  const stop = useMutation({ mutationFn: () => stopGroupRoom(need()), onSuccess });
  const resume = useMutation({
    mutationFn: (discussionEventId: string) => continueGroupDiscussion(need(), discussionEventId),
    onSuccess,
  });
  const approve = useMutation({
    mutationFn: (input: {
      memberId: string;
      taskId: string;
      executionGeneration: number;
      requestId: string;
      choice: "once" | "deny";
    }) => approveGroupAction({ roomId: need(), ...input }),
    onSuccess,
  });
  const retry = useMutation({
    mutationFn: (input: { taskId: string; memberId?: string; executionGeneration?: number }) =>
      retryGroupTask({ roomId: need(), ...input }),
    onSuccess,
  });
  const discard = useMutation({
    mutationFn: (input: { taskId: string; memberId: string; executionGeneration: number }) =>
      discardGroupTask({ roomId: need(), ...input }),
    onSuccess,
  });
  const rename = useMutation({ mutationFn: (name: string) => renameGroupRoom(need(), name), onSuccess });
  const context = useMutation({
    mutationFn: (input: { purpose?: string; notes?: string; routing?: GroupRoutingMode; leadMemberId?: string }) =>
      setGroupContext({ roomId: need(), ...input }),
    onSuccess,
  });
  const members = useMutation({
    mutationFn: (input: { expectedRevision: number; members: GroupRosterEntry[] }) =>
      updateGroupMembers({ roomId: need(), ...input }),
    onSuccess,
  });
  const disband = useMutation({
    mutationFn: () => disbandGroupRoom(need()),
    onSuccess: onDisband,
  });

  return { stop, resume, approve, retry, discard, rename, context, members, disband };
}

/** 侧栏快捷管理用：按 roomId 直接改名或解散任意群。 */
export function useGroupSidebarMutations() {
  const onDisband = useDisbandSuccess();
  const queryClient = useQueryClient();
  const rename = useMutation({
    mutationFn: ({ roomId, name }: { roomId: string; name: string }) => renameGroupRoom(roomId, name),
    onSuccess: (result) => {
      queryClient.setQueryData<GroupRoom[]>(groupQueryKeys.list, (rooms) =>
        rooms?.map((r) => (r.room_id === result.room.room_id ? result.room : r)),
      );
      void queryClient.invalidateQueries({ queryKey: groupQueryKeys.state(result.room.room_id) });
      void queryClient.invalidateQueries({ queryKey: groupQueryKeys.list });
    },
  });
  const disband = useMutation({
    mutationFn: (roomId: string) => disbandGroupRoom(roomId),
    onSuccess: onDisband,
  });
  return { rename, disband };
}
