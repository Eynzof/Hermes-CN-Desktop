import { z } from "zod";

// 群聊（Hosted Group Chat）的 `groups.*` JSON-RPC 结果。
//
// 事实来源：Core `tui_gateway/contracts/groups_bot_relay.py` 与
// `gateway/hosted_rooms.py`。内核保证这些字段存在；这里统一 passthrough，
// 新内核多出的字段不会被丢掉，旧内核缺的可选字段走默认值。

export const GROUP_ROUTING_MODES = ["everyone", "lead", "auto"] as const;
export type GroupRoutingMode = (typeof GROUP_ROUTING_MODES)[number];

export const GroupRoomMember = z
  .object({
    member_id: z.string(),
    profile: z.string(),
    handle: z.string(),
    display_name: z.string().optional(),
    target: z.record(z.unknown()).nullable().optional(),
  })
  .passthrough();
export type GroupRoomMember = z.infer<typeof GroupRoomMember>;

export const GroupRoomActor = z
  .object({
    kind: z.string(),
    id: z.string(),
    profile: z.string().nullish(),
    display_name: z.string().nullish(),
    connection_id: z.string().nullish(),
  })
  .passthrough();
export type GroupRoomActor = z.infer<typeof GroupRoomActor>;

export const GroupRoomEvent = z
  .object({
    room_id: z.string(),
    seq: z.number(),
    event_id: z.string(),
    kind: z.string(),
    actor: GroupRoomActor,
    authority_epoch: z.number().nullish(),
    payload: z.record(z.unknown()),
    created_at: z.number(),
  })
  .passthrough();
export type GroupRoomEvent = z.infer<typeof GroupRoomEvent>;

export const GroupRoom = z
  .object({
    room_id: z.string(),
    name: z.string(),
    members: z.array(GroupRoomMember),
    authority_gateway_id: z.string().optional(),
    revision: z.number(),
    created_at: z.number(),
    updated_at: z.number(),
    disbanded_at: z.number().nullish(),
    latest_seq: z.number().nullish(),
  })
  .passthrough();
export type GroupRoom = z.infer<typeof GroupRoom>;

export const GroupRoomContext = z
  .object({
    purpose: z.string().default(""),
    notes: z.string().default(""),
    routing: z.enum(GROUP_ROUTING_MODES).catch("everyone").default("everyone"),
    lead_member_id: z.string().default(""),
  })
  .passthrough();
export type GroupRoomContext = z.infer<typeof GroupRoomContext>;

/** 正在排队 / 运行 / 停止中的一个成员回合。 */
export const GroupMemberActivity = z
  .object({
    member_id: z.string(),
    status: z.string(),
    thread_id: z.string().nullish(),
    round_index: z.number().nullish(),
    started_at: z.number().nullish(),
    tool: z.string().nullish(),
    progress_at: z.number().nullish(),
  })
  .passthrough();
export type GroupMemberActivity = z.infer<typeof GroupMemberActivity>;

/**
 * 群在等人处理的事：`approval`（成员要执行危险操作，等你批准）或 `retry`
 * （结果不确定的回合，确认后重试）。成员准备失败时 `member_id` 可能是列表。
 */
export const GroupPendingAction = z
  .object({
    kind: z.string(),
    member_id: z.unknown().optional(),
    task_id: z.string().optional(),
    execution_generation: z.number().optional(),
    request_id: z.string().nullish(),
    session_id: z.string().nullish(),
    approval: z.record(z.unknown()).nullish(),
  })
  .passthrough();
export type GroupPendingAction = z.infer<typeof GroupPendingAction>;

export const GroupDriverStatus = z
  .object({
    running: z.boolean(),
    working: z.boolean(),
    blocked: z.boolean(),
    counts: z.record(z.number()).default({}),
    pending_actions: z.array(GroupPendingAction).default([]),
    member_activity: z.array(GroupMemberActivity).default([]),
    last_error: z.string().nullish(),
    max_rounds: z.number().nullish(),
    max_continues: z.number().nullish(),
    routing_modes: z.array(z.string()).nullish(),
  })
  .passthrough();
export type GroupDriverStatus = z.infer<typeof GroupDriverStatus>;

export const GroupsCapabilitiesResult = z
  .object({
    protocol_version: z.number(),
    driver: z.boolean(),
    methods: z.array(z.string()).default([]),
    max_log_limit: z.number().default(500),
    /** 这个调用方能拉进新群的本机身份（profile）；旧内核没有这个字段。 */
    seatable_profiles: z.array(z.string()).nullish(),
  })
  .passthrough();
export type GroupsCapabilitiesResult = z.infer<typeof GroupsCapabilitiesResult>;

export const GroupsListResult = z
  .object({
    rooms: z.array(GroupRoom),
    next_offset: z.number().nullish(),
  })
  .passthrough();
export type GroupsListResult = z.infer<typeof GroupsListResult>;

export const GroupsRoomResult = z.object({ room: GroupRoom }).passthrough();
export type GroupsRoomResult = z.infer<typeof GroupsRoomResult>;

export const GroupsStateResult = z
  .object({
    room: GroupRoom,
    driver_status: GroupDriverStatus.nullish(),
    context: GroupRoomContext.nullish(),
    /** 内核会广播 `groups.changed`：客户端轮询只是兜底。 */
    change_events: z.boolean().nullish(),
  })
  .passthrough();
export type GroupsStateResult = z.infer<typeof GroupsStateResult>;

export const GroupsLogResult = z
  .object({
    events: z.array(GroupRoomEvent),
    cursor: z.number(),
    latest_seq: z.number(),
    has_more: z.boolean(),
  })
  .passthrough();
export type GroupsLogResult = z.infer<typeof GroupsLogResult>;

export const GroupsSendResult = z
  .object({
    event: GroupRoomEvent,
    accepted: z.boolean().default(true),
    driver_started: z.boolean().default(true),
  })
  .passthrough();
export type GroupsSendResult = z.infer<typeof GroupsSendResult>;

/** 群里的一个附件：`groups.attachment.upload` 存好后返回，发言时把其中几项写进 `attachments`。 */
export const GroupRoomAttachment = z
  .object({
    attachment_id: z.string(),
    kind: z.string(),
    name: z.string(),
    size: z.number(),
    mime: z.string(),
    sha256: z.string().optional(),
    state: z.string().optional(),
    event_id: z.string().nullish(),
  })
  .passthrough();
export type GroupRoomAttachment = z.infer<typeof GroupRoomAttachment>;
export const GroupsAttachmentUploadResult = GroupRoomAttachment;
/** `groups.attachment.download`：附件的内容（base64）。 */
export const GroupsAttachmentDownloadResult = GroupRoomAttachment.extend({ data_base64: z.string() });
export type GroupsAttachmentDownloadResult = z.infer<typeof GroupsAttachmentDownloadResult>;

export const GroupsStopResult = z.object({ cancelled: z.number() }).passthrough();
export const GroupsContinueResult = z.object({ continued: z.boolean().default(true) }).passthrough();
export const GroupsApproveResult = z.object({ approved: z.boolean().default(true) }).passthrough();
export const GroupsRetryResult = z.object({ retried: z.boolean().default(true) }).passthrough();
/** `groups.discard`：丢弃一条结果不确定的回合（只有托管这个群的网关才提供）。 */
export const GroupsDiscardResult = z.object({}).passthrough();
export const GroupsContextResult = z.object({ context: GroupRoomContext }).passthrough();
export const GroupsDisbandResult = z
  .object({
    tombstone: z.object({ room_id: z.string(), disbanded_at: z.number() }).passthrough(),
  })
  .passthrough();

/** `groups.changed` 事件：这些群有新动静（新消息、状态变化、改名……）。没带 `room_ids` 时表示不限于某几个群。 */
export const GroupsChangedPayload = z
  .object({ room_ids: z.array(z.string()).optional() })
  .passthrough();
export type GroupsChangedPayload = z.infer<typeof GroupsChangedPayload>;
