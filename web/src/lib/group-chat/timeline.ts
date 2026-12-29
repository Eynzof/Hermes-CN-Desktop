import type { GroupMemberActivity, GroupRoomEvent, GroupRoomMember } from "@hermes/protocol";
import { messageAttachments, type GroupMessageAttachment } from "./attachments";
import { isHandoffMismatch, resolveGroupEventReason } from "./labels";
import { parseMentions } from "./mentions";
import { memberLabel } from "./roster";

/**
 * 把群聊的事件日志（`groups.log`，按 seq 单调递增）折叠成界面要画的时间线。
 *
 * 事件种类见 Core `gateway/hosted_rooms.py::_EVENT_KINDS_BY_ACTOR`。暂停/继续的
 * 判定参考了官方桌面端 `hermes-bots/canonical-group-routed.tsx`（MIT）。
 */

export interface GroupToolRecord {
  id?: string;
  name: string;
  status: "ok" | "error" | "running";
  context?: string;
  arguments?: Record<string, unknown>;
  summary?: string;
  preview?: string;
  error?: string;
  startedAt?: number;
  completedAt?: number;
  durationMs?: number;
}

export interface GroupQuoteRef {
  seq: number;
  author: string;
  quote: string;
}

export type GroupTimelineItem =
  | {
      type: "user";
      key: string;
      seq: number;
      eventId: string;
      text: string;
      at: number;
      threadId?: string;
      replyTo?: GroupQuoteRef;
      /** 定时任务发到群里的消息。 */
      scheduled: boolean;
      attachments: GroupMessageAttachment[];
      /** queued：前面的讨论还没完，排着队；unanswered：讨论停止了，这条没人回答。 */
      status?: GroupUserMessageStatus;
    }
  | {
      type: "member";
      key: string;
      seq: number;
      eventId?: string;
      memberId: string;
      /** 发言时成员对应的档案名（成员离群后头像靠它查名册）。 */
      profile?: string;
      name: string;
      handle?: string;
      text: string;
      at: number;
      threadId?: string;
      roundIndex?: number;
      replyTo?: GroupQuoteRef;
      tools: GroupToolRecord[];
      toolsOmitted?: number;
    }
  | {
      type: "passed";
      key: string;
      seq: number;
      memberId: string;
      name: string;
      text: string;
      at: number;
    }
  | {
      type: "notice";
      key: string;
      seq: number;
      tone: "info" | "warn" | "error";
      text: string;
      at: number;
      memberId?: string;
      profile?: string;
      memberName?: string;
      reasonCode?: string;
      errorText?: string;
    }
  | {
      type: "paused";
      key: string;
      seq: number;
      discussionEventId: string;
      /** 这轮讨论暂停前一共说了几条。 */
      count: number;
      /** 「继续 / 停止」还有意义：之后没有别的事把讨论推走。 */
      actionable: boolean;
      reason: string;
      at: number;
    };

export type GroupUserMessageStatus = "queued" | "unanswered" | "unreadable";

const MODEL_CONFIG_FAILURE_REASON_CODES = new Set([
  "missing_config", "model_unavailable", "provider_auth_or_access",
  "provider_quota_limit", "provider_rate_limit", "provider_server_error", "context_overflow",
]);

const NON_MODEL_FAILURE_REASON_CODES = new Set([
  "cancelled", "user_stop", "stopped", "max_rounds", "max_messages", "silent_round",
  "queued_expired", "delivery_timeout", "runtime_offline", "runtime_draining",
  "handoff_interrupted", "history_unreadable", "agent_blocked", "member_unavailable",
]);

const MODEL_CONFIG_FAILURE_ERROR_RE =
  /\b(?:http\s*)?(?:401|402|403|404|429)\b|\bmodel\b[^.\n]{0,160}\b(?:is(?:n't| not)\s+(?:loaded|available|found|supported|valid)|does\s+not\s+exist|not\s+found|not\s+loaded|unavailable|deprecated)\b|\b(?:not\s+loaded|currently\s+serving|model[_ ]not[_ ]found|unknown\s+model|invalid\s+model|no\s+such\s+model|does\s+not\s+exist|missing[_ ]config|unauthori[sz]ed|forbidden|invalid[_ ]api[_ ]key|incorrect\s+api\s+key|missing\s+api\s+key|no\s+api\s+key|api\s+key\s+not\s+valid|authentication\s*(?:failed|error)?|access\s+denied|launch_credentials_unavailable|unsupported_country_region_territory|rate[_ ]?limit(?:ed)?|too\s+many\s+requests|quota\s+exceeded|insufficient[_ ](?:balance|quota|credit)|credit\s+balance|payment\s+required|provider\s+(?:said|error|unavailable|not\s+configured|failed)|invalid\s+provider|unknown\s+provider|invalid\s+endpoint|endpoint\s+(?:not\s+found|unavailable|invalid|error)|base[_ ]?url|declared\s+by\s+multiple\s+configured\s+providers|does\s+not\s+support\s+(?:tools|function\s+calling|images|vision|multimodal|reasoning))\b|模型[^。\n]{0,40}(?:不可用|不存在|未加载|无效|未配置|还没配置|不支持)|鉴权失败|密钥无效|拒绝了\s*API\s*Key|尚未配置模型服务|访问凭证|无权访问|余额不足|额度不足|欠费|限流|请求过于频繁|模型配置|模型服务|当前模型不支持|服务商|端点/i;

/** 判断成员回合失败是否由模型 / 鉴权 / 限流 / 端点等模型配置问题引起，避免对取消、轮次上限等误触发切换模型。 */
export function isModelConfigFailure(reasonCode?: string, errorText?: string): boolean {
  const code = (reasonCode ?? "").trim().toLowerCase();
  if (code) {
    if (MODEL_CONFIG_FAILURE_REASON_CODES.has(code)) return true;
    if (NON_MODEL_FAILURE_REASON_CODES.has(code)) return false;
  }
  const text = (errorText ?? "").trim();
  return text ? MODEL_CONFIG_FAILURE_ERROR_RE.test(text) : false;
}

/**
 * 用户消息排队到哪了，和内核挑下一轮讨论的规则一致（hosted_room_discussion._pending_discussion）：
 * 每个话题只看最新一条用户消息；停止之前发的不再回答；讨论结束（settled / bounded）后
 * 除非又「继续」，就算答完了。还没答完的里面最早那条正在讨论，后面的都在排队。
 * 停止之前发的、话题里之后也没有成员发言的，算「没人回答」。
 */
export function userMessageStates(events: readonly GroupRoomEvent[]): Map<number, GroupUserMessageStatus | "active"> {
  const ordered = [...events].sort((a, b) => a.seq - b.seq);
  let lastStop = 0;
  const continuedAt = new Map<string, number>();
  const latestInThread = new Map<string, GroupRoomEvent>();
  const lastMemberInThread = new Map<string, number>();
  for (const event of ordered) {
    if (event.kind === "room.stop_requested") lastStop = event.seq;
    if (event.kind === "room.continued") continuedAt.set(discussionOf(event), event.seq);
    const thread = str(event.payload.thread_id);
    if (event.kind === "message.user") latestInThread.set(thread || event.event_id, event);
    if (event.kind === "message.member" && thread) lastMemberInThread.set(thread, event.seq);
  }
  const completed = new Set<string>();
  // 内核 cn.5 读不了前面记录、直接结束掉的讨论（history_unreadable）：结束了，但没人回答。
  const unreadable = new Set<string>();
  for (const event of ordered) {
    if (event.kind !== "room.activity" || !["settled", "bounded"].includes(str(event.payload.status))) continue;
    const discussion = discussionOf(event);
    if (event.seq > (continuedAt.get(discussion) ?? 0)) completed.add(discussion);
    if (str(event.payload.reason_code) === "history_unreadable") unreadable.add(discussion);
  }
  const result = new Map<number, GroupUserMessageStatus | "active">();
  let head = true;
  for (const [thread, event] of [...latestInThread].sort((a, b) => a[1].seq - b[1].seq)) {
    if (completed.has(event.event_id)) {
      if (unreadable.has(event.event_id) && (lastMemberInThread.get(thread) ?? 0) < event.seq) {
        result.set(event.seq, "unreadable");
      }
      continue;
    }
    if (event.seq < lastStop) {
      if ((lastMemberInThread.get(thread) ?? 0) < event.seq) result.set(event.seq, "unanswered");
      continue;
    }
    result.set(event.seq, head ? "active" : "queued");
    head = false;
  }
  return result;
}

/** 群现在的权威代数：日志里最大的 `authority_epoch`（老内核不带这个字段时是 0）。 */
export function currentAuthorityEpoch(events: readonly GroupRoomEvent[]): number {
  let current = 0;
  for (const event of events) {
    if (typeof event.authority_epoch === "number" && event.authority_epoch > current) current = event.authority_epoch;
  }
  return current;
}

/**
 * 群聊服务接管这个群之前就有的话题（话题里有消息的 `authority_epoch` 比现在小）。
 *
 * 没装智能体时群由 Hermes 自己托管；网关起来后（新建第一个智能体、或者冷启动时网关还没起来就建了群）
 * 群会移交给网关，权威代数变大。内核 cn.4 接不上移交之前的话题：回复、放回、继续这类话题都会让
 * 整个群卡住（成员不再回复）。所以这些话题不再沿用，另起一个话题（和 1.0.3 的「回复」一样只 @ 对方）。
 */
export function handedOffThreads(events: readonly GroupRoomEvent[]): Set<string> {
  const current = currentAuthorityEpoch(events);
  const result = new Set<string>();
  if (!current) return result;
  for (const event of events) {
    if (event.kind !== "message.user" && event.kind !== "message.member") continue;
    const thread = str(event.payload.thread_id);
    if (thread && typeof event.authority_epoch === "number" && event.authority_epoch < current) result.add(thread);
  }
  return result;
}

/** 按 seq 合并两段日志并去重，结果有序。 */
export function mergeRoomEvents(
  existing: readonly GroupRoomEvent[],
  incoming: readonly GroupRoomEvent[],
): GroupRoomEvent[] {
  if (!incoming.length) return existing as GroupRoomEvent[];
  const bySeq = new Map<number, GroupRoomEvent>();
  for (const event of existing) bySeq.set(event.seq, event);
  for (const event of incoming) bySeq.set(event.seq, event);
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

const str = (value: unknown): string => (typeof value === "string" ? value : "");
const discussionOf = (event: GroupRoomEvent) => str(event.payload.discussion_event_id);
const isBounded = (event: GroupRoomEvent) =>
  event.kind === "room.activity" && event.payload.status === "bounded";

export interface PausedDiscussion {
  count: number;
  actionable: boolean;
}

/**
 * 日志里每个 `bounded`（讨论到上限暂停）事件：暂停前说了几条，以及「继续 / 停止」
 * 是否还有意义。停止、改成员、同一话题里的新消息、之后的「继续」都会让旧的暂停失效；
 * 「继续」次数用完也不能再继续。
 */
export function pausedDiscussions(
  events: readonly GroupRoomEvent[],
  maxContinues: number,
): Map<number, PausedDiscussion> {
  const ordered = [...events].sort((a, b) => a.seq - b.seq);
  const said = new Map<string, number>();
  const grants = new Map<string, number>();
  const counts = new Map<number, number>();
  for (const event of ordered) {
    const discussion = discussionOf(event);
    if (!discussion) continue;
    if (event.kind === "message.member") said.set(discussion, (said.get(discussion) ?? 0) + 1);
    if (event.kind === "room.continued") grants.set(discussion, (grants.get(discussion) ?? 0) + 1);
    if (isBounded(event)) counts.set(event.seq, said.get(discussion) ?? 0);
  }

  // 倒着扫：哪些暂停之后已经有事把讨论推走了。
  const moved = new Set<number>();
  const laterDiscussions = new Set<string>();
  const laterThreads = new Set<string>();
  let laterStop = false;
  for (let index = ordered.length - 1; index >= 0; index -= 1) {
    const event = ordered[index]!;
    const discussion = discussionOf(event);
    const thread = str(event.payload.thread_id);
    if (
      isBounded(event) &&
      (laterStop || laterDiscussions.has(discussion) || (thread && laterThreads.has(thread)))
    ) {
      moved.add(event.seq);
    }
    if (event.kind === "room.stop_requested" || event.kind === "room.members_changed") laterStop = true;
    if (discussion && (event.kind === "room.continued" || isBounded(event))) laterDiscussions.add(discussion);
    if (event.kind === "message.user" && thread) laterThreads.add(thread);
  }

  // 停止、改成员、同话题新消息只要发生在这轮讨论的起点之后，就算比暂停事件还早，
  // 内核也会拒绝继续。
  let lastStop = 0;
  const sourceSeq = new Map<string, number>();
  const lastUserInThread = new Map<string, number>();
  for (const event of ordered) {
    if (event.kind === "room.stop_requested" || event.kind === "room.members_changed") lastStop = event.seq;
    if (event.kind === "message.user") {
      sourceSeq.set(event.event_id, event.seq);
      const thread = str(event.payload.thread_id);
      if (thread) lastUserInThread.set(thread, event.seq);
    }
  }

  // 群聊服务接管之前暂停的讨论，内核接不上（见 handedOffThreads），不能「继续」。
  const epoch = currentAuthorityEpoch(ordered);
  const result = new Map<number, PausedDiscussion>();
  for (const event of ordered) {
    if (!isBounded(event)) continue;
    const discussion = discussionOf(event);
    const source = sourceSeq.get(discussion) ?? event.seq;
    const thread = str(event.payload.thread_id);
    const handedOff = typeof event.authority_epoch === "number" && event.authority_epoch < epoch;
    const fenced = handedOff || lastStop > source || (!!thread && (lastUserInThread.get(thread) ?? 0) > source);
    result.set(event.seq, {
      count: counts.get(event.seq) ?? 0,
      actionable:
        !!discussion && !fenced && !moved.has(event.seq) && (grants.get(discussion) ?? 0) < maxContinues,
    });
  }
  return result;
}

function parseToolArgs(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    return Object.keys(record).length > 0 ? record : undefined;
  }
  if (typeof value === "string" && value.trim().startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(value);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const record = parsed as Record<string, unknown>;
        return Object.keys(record).length > 0 ? record : undefined;
      }
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function parseToolText(value: unknown): string | undefined {
  if (typeof value === "string") return value.trim() ? value : undefined;
  if (value && typeof value === "object") {
    try {
      return JSON.stringify(value);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function normalizeEpochMs(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
  return value < 1e11 ? Math.round(value * 1000) : Math.round(value);
}

function parseDurationMs(raw: Record<string, unknown>): number | undefined {
  for (const key of ["duration_ms", "durationMs", "elapsed_ms", "elapsedMs"]) {
    const value = raw[key];
    if (typeof value === "number" && Number.isFinite(value) && value > 0) return Math.round(value);
  }
  for (const key of ["duration_s", "elapsed_seconds", "duration_seconds"]) {
    const value = raw[key];
    if (typeof value === "number" && Number.isFinite(value) && value > 0) return Math.round(value * 1000);
  }
  return undefined;
}

interface MessageToolsBundle {
  tools: GroupToolRecord[];
  omitted: number;
}

/** 每条成员回复用了哪些工具（`turn.tools`，按 message_event_id 对应），保留 `duration_s` 与 `omitted`。 */
function toolsByMessage(events: readonly GroupRoomEvent[]): Map<string, MessageToolsBundle> {
  const byMessage = new Map<string, MessageToolsBundle>();
  for (const event of events) {
    if (event.kind !== "turn.tools") continue;
    const messageId = str(event.payload.message_event_id);
    const tools = event.payload.tools;
    if (!messageId || !Array.isArray(tools)) continue;
    const omittedRaw = event.payload.omitted;
    const omitted =
      typeof omittedRaw === "number" && Number.isFinite(omittedRaw) && omittedRaw > 0
        ? Math.floor(omittedRaw)
        : 0;
    byMessage.set(messageId, {
      omitted,
      tools: tools.flatMap((tool): GroupToolRecord[] => {
        if (!tool || typeof tool !== "object") return [];
        const raw = tool as Record<string, unknown>;
        const name = str(raw.name);
        if (!name) return [];
        const status: GroupToolRecord["status"] =
          raw.status === "error" ? "error" : raw.status === "running" ? "running" : "ok";
        const id = str(raw.tool_id) || str(raw.id) || undefined;
        const context = str(raw.context).trim() || undefined;
        const args = parseToolArgs(raw.arguments ?? raw.args ?? raw.input);
        const summary = parseToolText(raw.summary ?? raw.output ?? raw.result);
        const preview = parseToolText(raw.preview);
        const error = str(raw.error).trim() || undefined;
        const startedAt = normalizeEpochMs(raw.started_at ?? raw.startedAt);
        const completedAt = normalizeEpochMs(raw.completed_at ?? raw.completedAt);
        const durationMs = parseDurationMs(raw);
        return [
          {
            name,
            status,
            ...(id ? { id } : {}),
            ...(context ? { context } : {}),
            ...(args ? { arguments: args } : {}),
            ...(summary ? { summary } : {}),
            ...(preview ? { preview } : {}),
            ...(error ? { error } : {}),
            ...(startedAt !== undefined ? { startedAt } : {}),
            ...(completedAt !== undefined ? { completedAt } : {}),
            ...(durationMs !== undefined ? { durationMs } : {}),
          },
        ];
      }),
    });
  }
  return byMessage;
}

function compactQuotePreview(text: string, fallback = ""): string {
  for (const line of text.split("\n")) {
    const cleaned = line
      .replace(/^#{1,6}\s+/, "")
      .replace(/[*_`~>]/g, "")
      .trim();
    if (cleaned) {
      const chars = Array.from(cleaned);
      return chars.length > 64 ? `${chars.slice(0, 64).join("")}…` : cleaned;
    }
  }
  return fallback;
}

function namesOf(ids: unknown, roster: Map<string, GroupRoomMember>): string[] {
  if (!Array.isArray(ids)) return [];
  return ids.flatMap((id) => {
    const member = typeof id === "string" ? roster.get(id) : undefined;
    return member ? [memberLabel(member)] : [];
  });
}

export interface BuildTimelineOptions {
  /** 一轮讨论最多「继续」几次；内核没给时按 0 处理（不显示继续按钮）。 */
  maxContinues?: number | null;
  /** 群里正有成员在回答：这时才把后面的消息标成「排队中」。 */
  working?: boolean;
}

export function buildGroupTimeline(
  events: readonly GroupRoomEvent[],
  members: readonly GroupRoomMember[],
  options: BuildTimelineOptions = {},
): GroupTimelineItem[] {
  // 已被移出群的成员仍要能显示名字：从改成员事件里补回旧名单。
  const roster = new Map<string, GroupRoomMember>();
  for (const event of events) {
    if (event.kind === "room.members_changed" && Array.isArray(event.payload.previous_members)) {
      for (const member of event.payload.previous_members as GroupRoomMember[]) {
        if (member && typeof member.member_id === "string") roster.set(member.member_id, member);
      }
    }
  }
  for (const member of members) roster.set(member.member_id, member);

  const nameOf = (id: string, actorLabel?: string | null) => {
    const member = roster.get(id);
    return actorLabel?.trim() || (member ? memberLabel(member) : id);
  };
  const pauses = pausedDiscussions(events, options.maxContinues ?? 0);
  const states = userMessageStates(events);
  const tools = toolsByMessage(events);
  const items: GroupTimelineItem[] = [];
  const lastInThread = new Map<string, { seq: number; author: string; quote: string; isUser: boolean }>();
  type NoticeMeta = Partial<
    Pick<Extract<GroupTimelineItem, { type: "notice" }>, "memberId" | "profile" | "memberName" | "reasonCode" | "errorText">
  >;
  const notice = (event: GroupRoomEvent, tone: "info" | "warn" | "error", text: string, extra?: NoticeMeta) => {
    items.push({ type: "notice", key: `n${event.seq}`, seq: event.seq, tone, text, at: event.created_at, ...extra });
  };

  for (const event of events) {
    const payload = event.payload;
    const memberId = str(payload.member_id);
    const code = str(payload.reason_code).trim();
    const reason = resolveGroupEventReason(payload);
    switch (event.kind) {
      case "message.user":
      {
        const state = states.get(event.seq);
        const status =
          state === "unanswered" || state === "unreadable" || (state === "queued" && options.working) ? state : undefined;
        const text = str(payload.text);
        const threadId = str(payload.thread_id) || undefined;
        const scheduled = /^cron(-notice)?:/.test(event.actor.id);
        const attachments = messageAttachments(payload.attachments);
        const prev = threadId ? lastInThread.get(threadId) : undefined;
        const replyTo = prev ? { seq: prev.seq, author: prev.author, quote: prev.quote } : undefined;
        items.push({
          type: "user",
          key: `u${event.seq}`,
          seq: event.seq,
          eventId: event.event_id,
          text,
          at: event.created_at,
          threadId,
          ...(replyTo ? { replyTo } : {}),
          scheduled,
          attachments,
          ...(status ? { status } : {}),
        });
        if (threadId) {
          lastInThread.set(threadId, {
            seq: event.seq,
            author: scheduled ? "定时消息" : "你",
            quote: compactQuotePreview(text, attachments.map((a) => a.name).join("、")),
            isUser: true,
          });
        }
        break;
      }
      case "message.member": {
        const id = event.actor.kind === "member" ? event.actor.id : memberId;
        const member = roster.get(id);
        const name = nameOf(id, event.actor.display_name);
        const text = str(payload.text);
        const threadId = str(payload.thread_id) || undefined;
        const roundRaw = payload.round_index;
        const roundIndex =
          typeof roundRaw === "number" && Number.isFinite(roundRaw) && roundRaw > 0
            ? Math.floor(roundRaw)
            : undefined;
        const bundle = tools.get(event.event_id);
        const prev = threadId ? lastInThread.get(threadId) : undefined;
        const lastTimelineMsg = [...items]
          .reverse()
          .find((entry) => entry.type === "user" || entry.type === "member");
        const shouldShowReply =
          prev !== undefined &&
          (!prev.isUser || (lastTimelineMsg !== undefined && lastTimelineMsg.seq !== prev.seq));
        const replyTo = shouldShowReply
          ? { seq: prev.seq, author: prev.author, quote: prev.quote }
          : undefined;
        items.push({
          type: "member",
          key: `m${event.seq}`,
          seq: event.seq,
          eventId: event.event_id,
          memberId: id,
          profile: str(event.actor.profile) || member?.profile || undefined,
          name,
          handle: member?.handle,
          text,
          at: event.created_at,
          threadId,
          ...(roundIndex !== undefined ? { roundIndex } : {}),
          ...(replyTo ? { replyTo } : {}),
          tools: bundle?.tools ?? [],
          ...(bundle && bundle.omitted > 0 ? { toolsOmitted: bundle.omitted } : {}),
        });
        if (threadId) {
          lastInThread.set(threadId, {
            seq: event.seq,
            author: name,
            quote: compactQuotePreview(text),
            isUser: false,
          });
        }
        break;
      }
      case "turn.settled":
        if (payload.passed === true) {
          const passedId = memberId || (event.actor.kind === "member" ? event.actor.id : "");
          if (passedId) {
            const passedName = nameOf(passedId, event.actor.display_name);
            items.push({
              type: "passed",
              key: `ps${event.seq}`,
              seq: event.seq,
              memberId: passedId,
              name: passedName,
              text: `${passedName} 本轮无新增补充`,
              at: event.created_at,
            });
          }
        }
        break;
      case "turn.failed": {
        const id = memberId || (event.actor.kind === "member" ? event.actor.id : "");
        const member = id ? roster.get(id) : undefined;
        const displayName = nameOf(id, event.actor.kind === "member" ? event.actor.display_name : undefined);
        const profile = str(event.actor.profile).trim() || str(payload.profile).trim() || member?.profile || undefined;
        const rawError = str(payload.error).trim();
        const rawReason = str(payload.reason).trim();
        const errorText =
          (rawError && rawError.toLowerCase() !== "unknown" ? rawError : "") ||
          (rawReason && rawReason.toLowerCase() !== "unknown" ? rawReason : "") ||
          reason ||
          undefined;
        notice(event, "error", `${displayName} 没能回复${reason ? `：${reason}` : ""}`, {
          ...(id ? { memberId: id } : {}),
          ...(profile ? { profile } : {}),
          ...(displayName ? { memberName: displayName } : {}),
          ...(code ? { reasonCode: code } : {}),
          ...(errorText ? { errorText } : {}),
        });
        break;
      }
      case "turn.cancelled":
        notice(event, "info", `${nameOf(memberId)} 的回复已取消`);
        break;
      case "turn.deferred":
        notice(event, "warn", `${nameOf(memberId)} 的回复暂缓${reason ? `：${reason}` : ""}`);
        break;
      case "member.unavailable":
        if (code === "prepare_failed") {
          notice(
            event,
            "warn",
            isHandoffMismatch(payload.error)
              ? "这条消息接在群聊服务接管这个群之前的话题上，成员接不上，没有回复"
              : "成员没能被唤起，没有回复",
          );
          break;
        }
        notice(
          event,
          "warn",
          `${memberId ? `${nameOf(memberId)} 暂时联系不上` : "有成员暂时联系不上"}${reason ? `：${reason}` : ""}`,
        );
        break;
      case "room.stop_requested":
        notice(event, "info", "已停止讨论");
        break;
      case "room.disbanded":
        notice(event, "info", "群已解散");
        break;
      case "room.renamed":
        notice(event, "info", `群名改为「${str(payload.name)}」`);
        break;
      case "room.context_set":
        // 建群时顺手写入的设置不算「更新」：第一条消息之前的不显示。
        if (items.some((item) => item.type === "user" || item.type === "member")) {
          notice(event, "info", "群设置已更新");
        }
        break;
      case "authority.lost":
        notice(event, "warn", "这个群已交给另一个 Hermes 网关管理");
        break;
      case "room.continued":
        notice(event, "info", "你让大家接着讨论");
        break;
      case "room.routed": {
        const names = namesOf(payload.member_ids, roster);
        const text = payload.fallback
          ? "没挑出合适的人，改为所有人一起回答"
          : payload.everyone
            ? "所有人一起回答"
            : names.length
              ? `交给 ${names.join("、")} 回答`
              : "";
        if (text) notice(event, "info", text);
        break;
      }
      case "room.assignment": {
        const lead = nameOf(str(payload.lead_member_id));
        const names = namesOf(payload.member_ids, roster);
        const text = payload.fallback
          ? `组长 ${lead} 没有分配，自己来回答`
          : names.length
            ? `组长 ${lead} 把问题交给 ${names.join("、")}`
            : "";
        if (text) notice(event, "info", text);
        break;
      }
      case "room.members_changed": {
        const before = new Map(
          (Array.isArray(payload.previous_members) ? (payload.previous_members as GroupRoomMember[]) : []).map(
            (member) => [member.member_id, member],
          ),
        );
        const after = new Map(
          (Array.isArray(payload.members) ? (payload.members as GroupRoomMember[]) : []).map((member) => [
            member.member_id,
            member,
          ]),
        );
        for (const [id, member] of before) {
          if (!after.has(id)) notice(event, "info", `${memberLabel(member)} 离开了群`);
        }
        for (const [id, member] of after) {
          if (!before.has(id)) notice(event, "info", `${memberLabel(member)} 加入了群`);
        }
        break;
      }
      case "room.activity":
        if (isBounded(event)) {
          const paused = pauses.get(event.seq) ?? { count: 0, actionable: false };
          items.push({
            type: "paused",
            key: `p${event.seq}`,
            seq: event.seq,
            discussionEventId: discussionOf(event),
            count: paused.count,
            actionable: paused.actionable,
            reason: resolveGroupEventReason(payload),
            at: event.created_at,
          });
        }
        break;
      default:
        // turn.settled / turn.started / turn.tools / room.created 等只影响状态，不单独显示。
        break;
    }
  }
  // `notice` 在 members_changed 里一次可能推多条，key 要唯一。
  const seen = new Map<string, number>();
  for (const item of items) {
    const count = seen.get(item.key) ?? 0;
    seen.set(item.key, count + 1);
    if (count) item.key = `${item.key}.${count}`;
  }
  return items;
}

export type GroupMemberPhase = "idle" | "queued" | "working" | "stopping";

export interface GroupMemberLive {
  phase: GroupMemberPhase;
  /** 正在用的工具。 */
  tool?: string;
  startedAt?: number;
  roundIndex?: number;
  threadId?: string;
}

/** 每个成员此刻在干什么（来自 `groups.state.driver_status.member_activity`）。 */
export function memberLiveStatus(
  activity: readonly GroupMemberActivity[] | undefined,
): Map<string, GroupMemberLive> {
  const live = new Map<string, GroupMemberLive>();
  for (const row of activity ?? []) {
    const phase: GroupMemberPhase =
      row.status === "running" ? "working" : row.status === "stopping" ? "stopping" : "queued";
    const previous = live.get(row.member_id);
    // 同一成员有多条时，运行中的优先。
    if (previous && previous.phase === "working") continue;
    live.set(row.member_id, {
      phase,
      ...(row.tool ? { tool: row.tool } : {}),
      ...(typeof row.started_at === "number" ? { startedAt: row.started_at } : {}),
      ...(typeof row.round_index === "number" ? { roundIndex: row.round_index } : {}),
      ...(typeof row.thread_id === "string" && row.thread_id ? { threadId: row.thread_id } : {}),
    });
  }
  return live;
}

/**
 * 「自动挑人」的群里，最新一条消息还在等内核挑人回答。内核的路由调用最长约 20 秒
 * （`auxiliary.group_router.timeout`），这段时间既没有成员在跑、也不会有新事件，界面要单独提示。
 * 内核的规则：@ 了人或 @all、定时任务、在已有话题里的回复都不走路由。
 */
export function awaitingRoute(
  events: readonly GroupRoomEvent[],
  routing: string | undefined,
  handles: readonly string[],
): boolean {
  if (routing !== "auto") return false;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]!;
    if (event.kind === "message.user") {
      if (/^cron(-notice)?:/.test(event.actor.id)) return false;
      const mentions = parseMentions(str(event.payload.text), handles);
      if (mentions.everyone || mentions.handles.length > 0) return false;
      const thread = str(event.payload.thread_id);
      return !thread || !events.slice(0, index).some((earlier) => str(earlier.payload.thread_id) === thread);
    }
    // 之后已经有挑人结果、成员轮次或停止：路由已经结束。
    if (event.kind === "room.stop_requested" || discussionOf(event)) return false;
  }
  return false;
}
