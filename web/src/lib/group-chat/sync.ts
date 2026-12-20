import type { GroupRoomEvent } from "@hermes/protocol";
import { newEventId } from "./roster";
import { mergeRoomEvents } from "./timeline";

/** 一个群的日志缓存。 */
export interface GroupLogData {
  events: GroupRoomEvent[];
  /**
   * 从内核 `groups.log` 拉到的位置，下次从这里往后拉。只按内核返回的结果推进：
   * 本地先并进来的事件（比如刚发出去的消息）不算，否则它前面还没拉到的事件就再也拉不回来了。
   */
  lastSeq: number;
}

/** 一次 `groups.log` 增量拉取的结果：拉到的事件，以及拉完后的游标。 */
export interface GroupLogDelta {
  events: readonly GroupRoomEvent[];
  cursor: number;
}

/**
 * 把一次增量拉取并进缓存。`current` 是拉取结束时的缓存（拉取期间可能有本地事件并进来），
 * `since` 是这次拉取的起点。游标只往前走。
 */
export function applyLogDelta(current: GroupLogData | undefined, since: number, delta: GroupLogDelta): GroupLogData {
  const fetchedMax = delta.events.reduce((max, event) => Math.max(max, event.seq), 0);
  return {
    events: mergeRoomEvents(current?.events ?? [], delta.events),
    lastSeq: Math.max(current?.lastSeq ?? 0, since, delta.cursor, fetchedMax),
  };
}

/**
 * 把一条刚从内核拿到的事件（比如发消息的回包）先放进缓存，不用等下一次刷新。
 * 不推进游标；缓存还没加载出来时什么都不做，等日志正常加载。
 */
export function mergeLocalEvent(previous: GroupLogData | undefined, event: GroupRoomEvent): GroupLogData | undefined {
  if (!previous) return previous;
  return { events: mergeRoomEvents(previous.events, [event]), lastSeq: previous.lastSeq };
}

/**
 * `groups.changed` 事件要刷新哪些群：带了 `room_ids` 就刷新这些；
 * 没带（或者读不懂）就刷新所有打开着的群，返回 null。
 */
export function changedRoomIds(payload: unknown): string[] | null {
  if (!payload || typeof payload !== "object") return null;
  const ids = (payload as { room_ids?: unknown }).room_ids;
  if (!Array.isArray(ids)) return null;
  return ids.filter((id): id is string => typeof id === "string" && id.length > 0);
}

/** 一次发言尝试：草稿文字、回复的话题和它的 event_id。 */
export interface PendingSend {
  text: string;
  eventId: string;
  /** 回复某条消息时接着的话题；新话题是 undefined。 */
  threadId?: string;
  /** 带的附件（输入框里附件的 id，按顺序拼起来）；附件换了也要换新 id。 */
  attachmentKey?: string;
}

/**
 * 发言用的 event_id。同一份草稿重发时沿用上次的 id：内核按 event_id 去重，
 * 请求其实已经到了内核、只是回包丢了时，重发不会在群里多出一条。草稿或回复的话题改过就换新 id。
 */
export function sendAttemptFor(
  pending: PendingSend | null,
  text: string,
  make: () => string = newEventId,
  threadId?: string,
  attachmentKey?: string,
): PendingSend {
  if (pending && pending.text === text && pending.threadId === threadId && (pending.attachmentKey || "") === (attachmentKey || "")) {
    return pending;
  }
  return {
    text,
    eventId: make(),
    ...(threadId ? { threadId } : {}),
    ...(attachmentKey ? { attachmentKey } : {}),
  };
}
