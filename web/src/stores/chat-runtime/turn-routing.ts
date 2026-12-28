import type {
  GatewayEvent,
  HermesMessagePart,
  HermesUIMessage,
} from "@hermes/protocol";
import { normalizeReasoningText } from "@/lib/reasoning-filter";
import type {
  ChatSessionRuntime,
  ClarificationQuestion,
  PendingClarification,
  PromptReceipt,
} from "./types";
import {
  activeAssistantId,
  ensureAssistantMessage,
  imagePartsFromPayload,
  isStreamingStatus,
  looseComparableText,
  payloadOf,
  sessionIdFor,
  textFromParts,
  updateMessage,
  withoutProgressParts,
} from "./parts";

// 回合结束后仍可能到达的流式事件。Core 在回合外收到的 message.start 会新开一个
// 「回合」并给后续事件盖上这个新 turn_id，所以 turn_id 不同并不说明真有新回合；
// 只有真正的内容才能开新回合。
export const SETTLED_TURN_STREAM_EVENTS = new Set([
  "message.start",
  "message.delta",
  "message.interim",
  "message.complete",
  "thinking.delta",
  "reasoning.delta",
  "reasoning.available",
  "tool.start",
  "tool.generating",
  "tool.complete",
  "turn.phase",
  "moa.started",
  "moa.progress",
  "moa.phase",
  "moa.reference",
  "moa.aggregating",
]);

export function eventTurnId(event: GatewayEvent, payload: Record<string, any>): string | undefined {
  const fromPayload = payload.turn_id;
  if (typeof fromPayload === "string" && fromPayload) return fromPayload;
  const fromEnvelope = (event as { turn_id?: unknown }).turn_id;
  return typeof fromEnvelope === "string" && fromEnvelope ? fromEnvelope : undefined;
}

export function envelopeString(
  event: GatewayEvent,
  key: "message_id" | "client_message_id" | "submission_id" | "admission_id",
): string | undefined {
  const value = (event as Record<string, unknown>)[key];
  return typeof value === "string" && value ? value : undefined;
}

export function eventSeq(event: GatewayEvent): number | undefined {
  const rec = event as { session_seq?: unknown; seq?: unknown };
  if (typeof rec.session_seq === "number" && Number.isFinite(rec.session_seq)) return rec.session_seq;
  if (typeof rec.seq === "number" && Number.isFinite(rec.seq)) return rec.seq;
  return undefined;
}

export function rememberSettledTurn(runtime: ChatSessionRuntime, turnId: string | undefined): string[] | undefined {
  if (!turnId || runtime.settledTurnIds?.includes(turnId)) return runtime.settledTurnIds;
  return [...(runtime.settledTurnIds ?? []), turnId].slice(-50);
}

/** 本机刚发出、还不知道编号的那条乐观回复。 */
export function isUnboundPrompt(message: HermesUIMessage | undefined): message is HermesUIMessage {
  const meta = message?.metadata;
  return Boolean(message?.status === "streaming" && (meta?.clientMessageId || meta?.admissionId) && !meta.gatewayTurnId);
}

function admissionConflict(message: HermesUIMessage | undefined, admissionId: string | undefined): boolean {
  const known = message?.metadata?.admissionId;
  return Boolean(known && admissionId && known !== admissionId);
}

export function bindReplyToTurn(
  runtime: ChatSessionRuntime,
  assistantId: string,
  turnId: string,
  messageId: string | undefined,
  admissionId?: string,
): ChatSessionRuntime {
  const index = runtime.messages.findIndex((message) => message.id === assistantId);
  if (index === -1 || admissionConflict(runtime.messages[index], admissionId)) return runtime;
  return {
    ...runtime,
    messages: runtime.messages.map((message, at) => {
      const prompt = at === index - 1 && message.role === "user" && !message.metadata?.gatewayTurnId;
      if ((at !== index && !prompt) || admissionConflict(message, admissionId)) return message;
      return {
        ...message,
        metadata: {
          ...message.metadata,
          gatewayTurnId: turnId,
          ...(admissionId && !prompt ? { admissionId } : {}),
          ...(messageId && !prompt ? { messageId } : {}),
          promptQueued: undefined,
        },
      };
    }),
  };
}

/**
 * 带回合编号的流式事件只写进那个回合自己的回复。
 *
 * 以前一律写进「当前活动的回复」，所以后台进程触发的回合、漏掉结束事件的上一回合，
 * 都可能写进别人的气泡。这里先按编号找到（或新建）这一回合的回复并设为当前，
 * 后面各事件的处理逻辑不变。没有编号的旧内核不受影响。
 */
export function routeToTurn(
  runtime: ChatSessionRuntime,
  event: GatewayEvent,
  payload: Record<string, any>,
  sessionId: string,
  now: number,
): ChatSessionRuntime | null {
  if (!SETTLED_TURN_STREAM_EVENTS.has(event.type)) return runtime;
  const turnId = eventTurnId(event, payload);
  const eventAdmissionId =
    (typeof payload.admission_id === "string" && payload.admission_id) ||
    envelopeString(event, "admission_id");
  const active = runtime.activeAssistantId
    ? runtime.messages.find((message) => message.id === runtime.activeAssistantId)
    : undefined;
  // Without a distinct turn to route to, a contradictory frame must not
  // fall through to the reducer's active-assistant shortcut.
  if (!turnId || active?.metadata?.gatewayTurnId === turnId) {
    return admissionConflict(active, eventAdmissionId) ? null : runtime;
  }
  const messageId = envelopeString(event, "message_id");
  const starts = event.type === "message.start";

  const known = runtime.messages.find((message) =>
    message.role === "assistant" && message.metadata?.gatewayTurnId === turnId);
  if (known) return admissionConflict(known, eventAdmissionId) ? null : { ...runtime, activeAssistantId: known.id };

  // 上一回合没等到结束事件的，不再显示「正在输出」。
  const closed = (list: HermesUIMessage[]) => list.map((message) =>
    message === active && message.metadata?.gatewayTurnId && message.status === "streaming"
      ? { ...message, status: "complete" as const, parts: withoutProgressParts(message.parts) }
      : message);

  // 本机刚发出、还在等回合开始的那条。
  const eventClientOrSubmissionId =
    envelopeString(event, "client_message_id") ??
    envelopeString(event, "submission_id") ??
    (typeof payload.submission_id === "string" && payload.submission_id ? payload.submission_id : undefined);
  const exact = eventAdmissionId && runtime.messages.find((message) =>
    isUnboundPrompt(message) && message.metadata?.admissionId === eventAdmissionId);
  const pending = exact || (isUnboundPrompt(active) ? active : runtime.messages.find(isUnboundPrompt));
  if (pending) {
    const meta = pending.metadata;
    const mine = !admissionConflict(pending, eventAdmissionId) && (
      (eventClientOrSubmissionId !== undefined && meta?.clientMessageId === eventClientOrSubmissionId) ||
      (eventAdmissionId !== undefined && meta?.admissionId === eventAdmissionId) ||
      (meta?.promptQueued === true && starts) ||
      // A started receipt retires clientMessageId. Older cores omit admission_id on stream frames.
      (!meta?.clientMessageId && pending === active)
    );
    if (mine) {
      return bindReplyToTurn({ ...runtime, messages: closed(runtime.messages), activeAssistantId: pending.id },
        pending.id, turnId, messageId, eventAdmissionId);
    }
  } else if (active && !active.metadata?.gatewayTurnId && !admissionConflict(active, eventAdmissionId)) {
    return bindReplyToTurn(runtime, active.id, turnId, messageId, eventAdmissionId);
  }

  // 别的回合（后台进程通知等），单独一条，排在还没轮到的提问前面。
  const messages = closed(runtime.messages);
  const pendingAt = pending ? messages.findIndex((message) => message.id === pending.id) : -1;
  const insertAt = pendingAt === -1 ? messages.length
    : messages[pendingAt - 1]?.role === "user" ? pendingAt - 1 : pendingAt;
  const id = `gateway-assistant-${turnId}`;
  messages.splice(insertAt, 0, {
    id,
    sessionId,
    role: "assistant",
    createdAt: active ? now : runtime.turnStartedAt ?? now,
    status: "streaming",
    parts: [],
    metadata: {
      gatewayTurnId: turnId,
      ...(messageId ? { messageId } : {}),
      ...(eventAdmissionId ? { admissionId: eventAdmissionId } : {}),
      ...(starts ? {} : { joinedMidway: true }),
    },
  });
  return {
    ...runtime,
    messages,
    settledTurnIds: rememberSettledTurn(runtime, active?.metadata?.gatewayTurnId),
    activeAssistantId: id,
    ...(active ? { turnStartedAt: now, turnFirstTokenAt: undefined, turnJoinedMidway: undefined } : {}),
  };
}

/** 序号跳了：中间有事件没收到，这条回复不再完整，合并时用历史补上缺的部分。 */
export function noteEventSeq(runtime: ChatSessionRuntime, event: GatewayEvent): ChatSessionRuntime {
  const seq = eventSeq(event);
  if (seq === undefined) return runtime;
  const last = runtime.lastEventSeq;
  if (last !== undefined && seq <= last) return runtime;
  const from = (event as { session_seq_from?: unknown }).session_seq_from;
  const first = typeof from === "number" ? from : seq;
  const next = { ...runtime, lastEventSeq: seq };
  return last !== undefined && first > last + 1 ? markActiveReplyIncomplete(next) : next;
}

export function rebaseSessionEventSeq(runtime: ChatSessionRuntime, nextSeq: number): ChatSessionRuntime {
  return { ...markActiveReplyIncomplete(runtime), lastEventSeq: nextSeq };
}

export function markActiveReplyIncomplete(runtime: ChatSessionRuntime): ChatSessionRuntime {
  if (!runtime.messages.some((message) => message.role === "assistant" && message.status === "streaming")) return runtime;
  return {
    ...runtime,
    messages: runtime.messages.map((message) => message.role === "assistant" && message.status === "streaming"
      ? {
        ...message,
        metadata: { ...message.metadata, joinedMidway: true },
        // 空的一段隔开缺口前后的文字：后面来的内容不能接在缺口前那句话的末尾。
        parts: message.parts.some((part) => part.type !== "progress")
          ? [...message.parts, { type: "text" as const, text: "" }]
          : message.parts,
      }
      : message),
  };
}

export function settledTurnIdFor(runtime: ChatSessionRuntime, event: GatewayEvent, payload: Record<string, any>): string | undefined {
  const active = runtime.activeAssistantId
    ? runtime.messages.find((message) => message.id === runtime.activeAssistantId)
    : undefined;
  return active?.metadata?.gatewayTurnId ?? eventTurnId(event, payload);
}

/** 当前用户消息之后最后一条已完成助手回复的正文（宽松比较用）。 */
function settledReplyText(runtime: ChatSessionRuntime): string {
  for (let index = runtime.messages.length - 1; index >= 0; index--) {
    const message = runtime.messages[index];
    if (message.role === "user") return "";
    if (message.role === "assistant" && message.status === "complete") {
      return looseComparableText(textFromParts(message.parts));
    }
  }
  return "";
}

/** 这个事件是否带着能开启新回合的真实内容。 */
function carriesTurnContent(runtime: ChatSessionRuntime, event: GatewayEvent, payload: Record<string, any>): boolean {
  switch (event.type) {
    case "message.delta":
      return (typeof payload.text === "string" && payload.text.length > 0) || imagePartsFromPayload(payload).length > 0;
    case "message.interim":
    case "message.complete": {
      const text = looseComparableText(typeof payload.text === "string" ? payload.text : "");
      return text.length > 0 && text !== settledReplyText(runtime);
    }
    case "thinking.delta":
    case "reasoning.delta":
      return normalizeReasoningText(payload.text).length > 0;
    case "tool.start":
    case "moa.started":
    case "moa.progress":
    case "moa.phase":
    case "moa.reference":
      return true;
    default:
      return false;
  }
}

/**
 * 回合已结束时处理流式事件。返回 undefined 表示放行（按原逻辑处理），否则
 * 返回处理后的运行时（丢弃时原样返回）。
 */
export function reduceAfterSettledTurn(
  runtime: ChatSessionRuntime,
  event: GatewayEvent,
  payload: Record<string, any>,
  now: number,
  reduceInner: (incoming: ChatSessionRuntime, event: GatewayEvent, now: number) => ChatSessionRuntime,
): ChatSessionRuntime | undefined {
  const settled = runtime.settledTurn;
  if (!settled || runtime.activeAssistantId) return undefined;
  if (event.type === "session.info") {
    // Core 报告有一个在本回合结束之后才开始的回合正在运行：真的新回合
    // （例如重连期间开始的），恢复正常处理。
    const startedSeconds = typeof payload.turn_started_at === "number" ? payload.turn_started_at : undefined;
    if (payload.running && startedSeconds && startedSeconds * 1000 > settled.at) {
      return reduceInner({ ...runtime, settledTurn: undefined, pendingTurnStart: undefined }, event, now);
    }
    return undefined;
  }
  if (!SETTLED_TURN_STREAM_EVENTS.has(event.type)) return undefined;

  const turnId = eventTurnId(event, payload);
  // 属于刚结束那一回合的迟到事件：一律丢弃。
  if (turnId && settled.turnId && turnId === settled.turnId) return runtime;

  if (event.type === "message.start") {
    const messageId = typeof payload.message_id === "string" && payload.message_id ? payload.message_id : undefined;
    return { ...runtime, pendingTurnStart: { at: now, turnId, messageId } };
  }

  const pending = runtime.pendingTurnStart;
  const otherTurn = turnId !== undefined && turnId !== settled.turnId;
  if (!carriesTurnContent(runtime, event, payload) || (!pending && !otherTurn)) {
    // 空增量、重复的整段正文、或者既没有新的 message.start 也没有别的 turn_id
    // 的迟到事件。迟到的空 message.complete 也只是清掉记下的 start。
    if (event.type === "message.complete" && pending) return { ...runtime, pendingTurnStart: undefined };
    return runtime;
  }

  // 真的新回合：先补上记下的（或隐含的）message.start，再处理这条内容。
  const opened = reduceInner(
    { ...runtime, settledTurn: undefined, pendingTurnStart: undefined },
    {
      type: "message.start",
      session_id: event.session_id,
      payload: {
        ...(pending?.turnId ?? turnId ? { turn_id: pending?.turnId ?? turnId } : {}),
        ...(pending?.messageId ? { message_id: pending.messageId } : {}),
      },
    } as GatewayEvent,
    // 按记下的 start 时间开回合：消息 id、创建时间和计时都从真正的开始算起。
    pending?.at ?? now,
  );
  return reduceInner(opened, event, now);
}

function clarificationOptions(raw: Record<string, unknown>): Pick<ClarificationQuestion, "choices" | "multiSelect"> {
  const choices = Array.isArray(raw.choices) ? raw.choices : [];
  return {
    choices: choices.filter((choice): choice is string => typeof choice === "string"),
    multiSelect: raw.multi_select === true,
  };
}

function clarificationQuestions(raw: unknown): ClarificationQuestion[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry): ClarificationQuestion[] => {
    const { qid, question } = entry ?? {};
    if (typeof qid !== "string" || !qid || typeof question !== "string") return [];
    const text = question.trim();
    return text ? [{ qid, question: text, ...clarificationOptions(entry) }] : [];
  });
}

/** 按顺序找到第一道还没答案的题；单题卡片或全部答完时返回 -1。 */
export function nextClarificationIndex({ questions = [], answers = {} }: Pick<PendingClarification, "questions" | "answers">): number {
  return questions.findIndex(({ qid }) => !Object.hasOwn(answers, qid));
}

/** 载荷带的已答内容；缺失、null 或不是对象都算没带。 */
function answersIn({ answers }: Record<string, unknown>): object | undefined {
  return typeof answers === "object" && answers !== null ? answers : undefined;
}

/** 载荷 → 卡片；既没有有效的批量题，也没有单题文本时返回 undefined。 */
function clarificationCard(
  payload: Record<string, unknown>,
  target: Pick<PendingClarification, "requestId" | "sessionId">,
  knownAnswers: Record<string, string> = {},
): PendingClarification | undefined {
  const questions = clarificationQuestions(payload.questions);
  if (questions.length === 0) {
    const { question } = payload;
    return typeof question === "string" ? { ...target, question, ...clarificationOptions(payload) } : undefined;
  }
  const incoming = new Map(Object.entries(answersIn(payload) ?? {}));
  const answers = { ...knownAnswers };
  for (const { qid } of questions) {
    const value: unknown = incoming.get(qid);
    if (typeof value === "string") answers[qid] = value;
  }
  return { ...target, question: "", choices: [], multiSelect: false, questions, answers };
}

export function receiveClarification(
  runtime: ChatSessionRuntime,
  payload: Record<string, unknown> & { request_id: string },
  sessionId: string,
  now: number,
): ChatSessionRuntime {
  const cards = runtime.pendingClarifications ?? [];
  const position = cards.findIndex((card) => card.requestId === payload.request_id);
  const generation = payload.execution_generation;
  const known = cards[position]?.executionGeneration === generation ? cards[position] : undefined;
  // 重发的请求不带已答的题，用它覆盖会让用户从头再答。
  if (known && !answersIn(payload)) return runtime;

  const card = clarificationCard(payload, { requestId: payload.request_id, sessionId }, known?.answers);
  if (!card) return runtime;
  if (typeof generation === "number" && Number.isInteger(generation)) card.executionGeneration = generation;
  const finished = card.questions !== undefined && nextClarificationIndex(card) < 0;
  if (finished && !known) return runtime;

  const replacement = finished ? [] : [card];
  return {
    ...runtime,
    pendingClarifications: position >= 0
      ? cards.flatMap((item, index) => index === position ? replacement : [item])
      : [...cards, ...replacement],
    updatedAt: now,
  };
}

const hasVisibleAssistantOutput = (parts: readonly HermesMessagePart[]) =>
  parts.some((p) => p.type === "tool" || p.type === "image" || p.type === "moa_reference" || (p.type === "text" && Boolean(p.text.trim())));

export function attachSteerToAssistant(
  runtime: ChatSessionRuntime,
  targetId: string,
  userMessage: HermesUIMessage,
  drop: readonly (HermesUIMessage | undefined)[],
  now: number,
): ChatSessionRuntime {
  const cleaned = runtime.messages.filter((message) => !drop.includes(message));
  const at = cleaned.findIndex((message) => message.id === targetId);
  const target = at >= 0 ? cleaned[at] : undefined;
  if (!target) return runtime;
  const prev = at > 0 ? cleaned[at - 1] : undefined;
  const text = looseComparableText(textFromParts(userMessage.parts));
  const hasImages = userMessage.parts.some((p) => p.type === "image");
  const dup = !hasImages && prev?.role === "user" && Boolean(text) && looseComparableText(textFromParts(prev.parts)) === text;
  if (!hasVisibleAssistantOutput(target.parts) && target.metadata?.joinedMidway !== true) {
    if (dup) return { ...runtime, messages: cleaned, activeAssistantId: target.id, updatedAt: now };
    if (prev?.role !== "user") {
      const turnId = target.metadata?.gatewayTurnId;
      cleaned.splice(at, 0, turnId ? { ...userMessage, metadata: { ...userMessage.metadata, gatewayTurnId: turnId } } : userMessage);
      return { ...runtime, messages: cleaned, activeAssistantId: target.id, updatedAt: now };
    }
  }
  const parts: HermesMessagePart[] = userMessage.parts.flatMap((part) =>
    part.type === "text" ? (part.text.trim() ? [{ type: "steer" as const, text: part.text.trim() }] : []) : [part]);
  return updateMessage({ ...runtime, messages: cleaned, activeAssistantId: target.id, updatedAt: now }, target.id, (m) => ({
    ...m, parts: [...withoutProgressParts(m.parts), ...parts],
  }));
}

export function applyPromptReceipt(
  runtime: ChatSessionRuntime,
  reply: HermesUIMessage,
  receipt: PromptReceipt,
): ChatSessionRuntime {
  const at = runtime.messages.indexOf(reply);
  const receiptAdmissionId = typeof receipt.admission_id === "string" && receipt.admission_id
    ? receipt.admission_id
    : undefined;
  if (at < 0 || admissionConflict(reply, receiptAdmissionId)) return runtime;
  const admissionId = receiptAdmissionId ?? reply.metadata?.admissionId;
  const receiptTurnId =
    typeof receipt.turn_id === "string" && receipt.turn_id
      ? receipt.turn_id
      : undefined;
  const candidates = runtime.messages.slice(0, at).reverse().filter((message) =>
    message.role === "assistant" && message.metadata?.gatewayTurnId && !admissionConflict(message, admissionId));
  const other = candidates.find((message) => message.status === "streaming");
  // H192 P1-1: If message.start/complete carrying receiptAdmissionId already arrived
  // BEFORE a `queued` receipt, collapse it instead of marking reply as promptQueued!
  const earlyAdmissionCandidate = admissionId
    ? candidates.find((message) => message.metadata?.admissionId === admissionId)
    : undefined;

  if (receipt.status === "queued" && !earlyAdmissionCandidate) {
    return updateMessage(runtime, reply.id, (message) => ({
      ...message,
      metadata: {
        ...message.metadata,
        promptQueued: true,
        ...(receiptAdmissionId ? { admissionId: receiptAdmissionId } : {}),
      },
    }));
  }
  if ((receipt.status === "steered" || receipt.status === "redirected") && other) {
    const prompt = runtime.messages[at - 1];
    if (prompt?.role !== "user") {
      return { ...runtime, messages: runtime.messages.filter((m) => m !== reply), activeAssistantId: other.id };
    }
    return attachSteerToAssistant(runtime, other.id, prompt, [reply, prompt], runtime.updatedAt);
  }
  // Canonical prompt.submit receipts often return only admission_id (aliased into
  // turn_id by normalizeCanonicalResult), while message.start/delta/complete emit
  // an independent turn_id. Only pre-bind gatewayTurnId when turn_id is distinct
  // from admission_id; otherwise record admissionId and adopt the real turn_id.
  if (receiptTurnId && receiptTurnId !== receiptAdmissionId) {
    const messageId = typeof receipt.message_id === "string" ? receipt.message_id : undefined;
    if (runtime.messages.some((m) => m.metadata?.gatewayTurnId === receiptTurnId && admissionConflict(m, admissionId))) {
      return runtime;
    }
    return bindReplyToTurn(runtime, reply.id, receiptTurnId, messageId, admissionId);
  }

  // 没有独立 turn_id 回执（子进程回合或 canonical 仅返回 admission_id）：
  // 去掉 clientMessageId 避免卡在 waitingPrompt，同时保留 admissionId 供后续关联。
  const adoptable = {
    ...runtime,
    messages: runtime.messages.map((message) => {
      if (message !== reply && (!reply.metadata?.clientMessageId ||
          message.metadata?.clientMessageId !== reply.metadata.clientMessageId ||
          admissionConflict(message, admissionId))) return message;
      const { clientMessageId: _dropped, ...metadata } = message.metadata ?? {};
      return {
        ...message,
        metadata: {
          ...metadata,
          ...(receiptAdmissionId ? { admissionId: receiptAdmissionId } : {}),
        },
      };
    }),
  };
  // 回执之前就到了的事件（含已完成的快速回合）可能已经另开了一条，收回到原乐观气泡。
  const candidate =
    earlyAdmissionCandidate ??
    (other && other.createdAt >= reply.createdAt && other.id === runtime.activeAssistantId
      ? other
      : candidates.find((message) => message.createdAt >= reply.createdAt && message.status === "complete"));
  if (!candidate) return adoptable;
  const { gatewayTurnId, messageId } = candidate.metadata ?? {};
  const moved: ChatSessionRuntime = {
    ...adoptable,
    activeAssistantId: candidate.status === "complete" ? undefined : reply.id,
    ...(candidate.status === "complete"
      ? {
          streamStatus: "complete" as const,
          turnStartedAt: undefined,
          turnFirstTokenAt: undefined,
          turnJoinedMidway: undefined,
        }
      : {}),
    messages: adoptable.messages.flatMap((message) => {
      if (message.id === candidate.id) return [];
      return [
        message.id === reply.id
          ? {
              ...message,
              status: candidate.status,
              parts: candidate.parts,
              metadata: {
                ...message.metadata,
                ...(candidate.metadata?.executedRoute ? { executedRoute: candidate.metadata.executedRoute } : {}),
                ...(candidate.metadata?.fallbackFrom !== undefined ? { fallbackFrom: candidate.metadata.fallbackFrom } : {}),
              },
            }
          : message,
      ];
    }),
  };
  return bindReplyToTurn(moved, reply.id, gatewayTurnId!, messageId, admissionId ?? candidate.metadata?.admissionId);
}

