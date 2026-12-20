import {
  GroupsApproveResult,
  GroupsAttachmentDownloadResult,
  GroupsAttachmentUploadResult,
  GroupsCapabilitiesResult,
  GroupsContextResult,
  GroupsContinueResult,
  GroupsDisbandResult,
  GroupsDiscardResult,
  GroupsListResult,
  GroupsLogResult,
  GroupsRetryResult,
  GroupsRoomResult,
  GroupsSendResult,
  GroupsStateResult,
  GroupsStopResult,
  type GroupRoom,
  type GroupRoomEvent,
  type GroupRoutingMode,
} from "@hermes/protocol";
import { getGatewayClient } from "@/lib/gateway-client";
import { parseGatewayResult } from "@/lib/gateway-result";
import type { GroupAttachmentManifestEntry } from "./attachments";
import type { GroupRosterEntry } from "./roster";
import { newEventId } from "./roster";

/**
 * `groups.*` JSON-RPC 的薄封装。群聊由内核（dashboard 进程里的 hosted room
 * 服务）托管：成员回合、轮次、暂停都在内核里跑，桌面端只负责发消息和展示日志。
 */

async function call<T>(schema: { parse: (value: unknown) => T }, method: string, params: Record<string, unknown>, timeoutMs?: number): Promise<T> {
  const raw = await getGatewayClient().request(method, params, timeoutMs ? { timeoutMs } : undefined);
  return parseGatewayResult(schema, raw, method);
}

export function fetchGroupCapabilities() {
  return call(GroupsCapabilitiesResult, "groups.capabilities", {});
}

/** 列出全部群（分页拉完），最近有动静的在前。 */
export async function fetchGroupRooms(): Promise<GroupRoom[]> {
  const rooms: GroupRoom[] = [];
  let offset: number | null | undefined = 0;
  for (let page = 0; page < 20 && offset !== null && offset !== undefined; page += 1) {
    const result: GroupsListResult = await call(GroupsListResult, "groups.list", { limit: 200, offset });
    rooms.push(...result.rooms);
    offset = result.next_offset;
  }
  return rooms;
}

export function fetchGroupState(roomId: string) {
  return call(GroupsStateResult, "groups.state", { room_id: roomId });
}

/** 从 `sinceSeq` 之后把日志一页页拉完。`cursor` 是拉完后内核给的位置，下次从这里接着拉。 */
export async function fetchGroupLog(
  roomId: string,
  sinceSeq: number,
  limit = 500,
): Promise<{ events: GroupRoomEvent[]; cursor: number; latestSeq: number }> {
  const events: GroupRoomEvent[] = [];
  let cursor = sinceSeq;
  let latestSeq = sinceSeq;
  for (let page = 0; page < 200; page += 1) {
    const result = await call(GroupsLogResult, "groups.log", { room_id: roomId, since_seq: cursor, limit });
    events.push(...result.events);
    latestSeq = result.latest_seq;
    const next = Math.max(cursor, result.cursor);
    const advanced = next > cursor;
    cursor = next;
    if (!result.has_more || !advanced) break;
  }
  return { events, cursor, latestSeq };
}

export function createGroupRoom(input: { roomId: string; name: string; members: GroupRosterEntry[] }) {
  return call(GroupsRoomResult, "groups.create", {
    room_id: input.roomId,
    name: input.name,
    members: input.members,
  });
}

/**
 * 在群里发一句话。`threadId` 留空表示开新话题（用这条消息自己的 id）；
 * 回复某条消息时沿用它的话题。
 */
export function sendGroupMessage(input: {
  roomId: string;
  text: string;
  threadId?: string;
  eventId?: string;
  attachments?: GroupAttachmentManifestEntry[];
}) {
  const eventId = input.eventId ?? newEventId();
  return call(GroupsSendResult, "groups.send", {
    room_id: input.roomId,
    event_id: eventId,
    payload: {
      text: input.text,
      thread_id: input.threadId ?? eventId,
      ...(input.attachments?.length ? { attachments: input.attachments } : {}),
    },
  });
}

/** 先把附件存进群里（同一个 upload_id 重传不会存两份），发言时再引用返回的 attachment_id。 */
export function uploadGroupAttachment(input: {
  roomId: string;
  uploadId: string;
  kind: string;
  name: string;
  mime: string;
  dataBase64: string;
}) {
  return call(GroupsAttachmentUploadResult, "groups.attachment.upload", {
    room_id: input.roomId,
    upload_id: input.uploadId,
    kind: input.kind,
    name: input.name,
    mime: input.mime,
    data_base64: input.dataBase64,
  }, 120_000);
}

/** 读一条消息里的附件内容。 */
export function downloadGroupAttachment(input: { roomId: string; eventId: string; attachmentId: string }) {
  return call(GroupsAttachmentDownloadResult, "groups.attachment.download", {
    room_id: input.roomId,
    event_id: input.eventId,
    attachment_id: input.attachmentId,
  }, 120_000);
}

export function stopGroupRoom(roomId: string) {
  return call(GroupsStopResult, "groups.stop", { room_id: roomId, cancel_id: newEventId() });
}

export function continueGroupDiscussion(roomId: string, discussionEventId: string) {
  return call(GroupsContinueResult, "groups.continue", {
    room_id: roomId,
    discussion_event_id: discussionEventId,
  });
}

export function approveGroupAction(input: {
  roomId: string;
  memberId: string;
  taskId: string;
  executionGeneration: number;
  requestId: string;
  choice: "once" | "deny";
}) {
  return call(GroupsApproveResult, "groups.approve", {
    room_id: input.roomId,
    member_id: input.memberId,
    task_id: input.taskId,
    execution_generation: input.executionGeneration,
    request_id: input.requestId,
    choice: input.choice,
  });
}

export function retryGroupTask(input: { roomId: string; taskId: string; memberId?: string; executionGeneration?: number }) {
  return call(GroupsRetryResult, "groups.retry", {
    room_id: input.roomId,
    task_id: input.taskId,
    ...(input.memberId ? { member_id: input.memberId } : {}),
    ...(typeof input.executionGeneration === "number" ? { execution_generation: input.executionGeneration } : {}),
  });
}

/**
 * 丢弃一条结果不确定的回合：Hermes 在成员回答到一半时退出，内核不知道它做完没有，
 * 群会停在这里等你决定。丢弃后这一轮不会重试。只有托管这个群的网关提供这个操作。
 */
export function discardGroupTask(input: { roomId: string; taskId: string; memberId: string; executionGeneration: number }) {
  return call(GroupsDiscardResult, "groups.discard", {
    room_id: input.roomId,
    member_id: input.memberId,
    task_id: input.taskId,
    execution_generation: input.executionGeneration,
  });
}

export function renameGroupRoom(roomId: string, name: string) {
  return call(GroupsRoomResult, "groups.rename", { room_id: roomId, event_id: newEventId(), name });
}

export function setGroupContext(input: {
  roomId: string;
  purpose: string;
  notes: string;
  routing?: GroupRoutingMode;
  leadMemberId?: string;
}) {
  return call(GroupsContextResult, "groups.context", {
    room_id: input.roomId,
    event_id: newEventId(),
    purpose: input.purpose,
    notes: input.notes,
    ...(input.routing ? { routing: input.routing } : {}),
    ...(input.routing === "lead" ? { lead_member_id: input.leadMemberId ?? "" } : {}),
  });
}

export function updateGroupMembers(input: { roomId: string; expectedRevision: number; members: GroupRosterEntry[] }) {
  return call(GroupsRoomResult, "groups.members.update", {
    room_id: input.roomId,
    event_id: newEventId(),
    expected_revision: input.expectedRevision,
    members: input.members,
  });
}

export function disbandGroupRoom(roomId: string) {
  return call(GroupsDisbandResult, "groups.disband", { room_id: roomId, cancel_id: newEventId() });
}
