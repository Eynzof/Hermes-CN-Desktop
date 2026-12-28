import type {
  GatewayEvent,
  HermesUIMessage,
} from "@hermes/protocol";
import { normalizeReasoningText } from "@/lib/reasoning-filter";
import type {
  ChatSessionRuntime,
  ClarificationQuestion,
  PendingClarification,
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

export function envelopeString(event: GatewayEvent, key: "message_id" | "client_message_id"): string | undefined {
  const value = (event as Record<string, unknown>)[key];
  return typeof value === "string" && value ? value : undefined;
}

export function eventSeq(event: GatewayEvent): number | undefined {
  const value = (event as { session_seq?: unknown }).session_seq;
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function rememberSettledTurn(runtime: ChatSessionRuntime, turnId: string | undefined): string[] | undefined {
  if (!turnId || runtime.settledTurnIds?.includes(turnId)) return runtime.settledTurnIds;
  return [...(runtime.settledTurnIds ?? []), turnId].slice(-50);
}

/** 本机刚发出、还不知道编号的那条乐观回复。 */
export function isUnboundPrompt(message: HermesUIMessage | undefined): message is HermesUIMessage {
  return Boolean(message && message.status === "streaming" && message.metadata?.clientMessageId && !message.metadata.gatewayTurnId);
}

export function bindReplyToTurn(
  runtime: ChatSessionRuntime,
  assistantId: string,
  turnId: string,
  messageId: string | undefined,
): ChatSessionRuntime {
  const index = runtime.messages.findIndex((message) => message.id === assistantId);
  if (index === -1) return runtime;
  return {
    ...runtime,
    messages: runtime.messages.map((message, at) => {
      const prompt = at === index - 1 && message.role === "user" && !message.metadata?.gatewayTurnId;
      if (at !== index && !prompt) return message;
      return {
        ...message,
        metadata: {
          ...message.metadata,
          gatewayTurnId: turnId,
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
): ChatSessionRuntime {
  if (!SETTLED_TURN_STREAM_EVENTS.has(event.type)) return runtime;
  const turnId = eventTurnId(event, payload);
  if (!turnId) return runtime;
  const active = runtime.activeAssistantId
    ? runtime.messages.find((message) => message.id === runtime.activeAssistantId)
    : undefined;
  if (active?.metadata?.gatewayTurnId === turnId) return runtime;
  const messageId = envelopeString(event, "message_id");
  const starts = event.type === "message.start";

  const known = runtime.messages.find((message) =>
    message.role === "assistant" && message.metadata?.gatewayTurnId === turnId);
  if (known) return { ...runtime, activeAssistantId: known.id };

  // 上一回合没等到结束事件的，不再显示「正在输出」。
  const closed = (list: HermesUIMessage[]) => list.map((message) =>
    message === active && message.metadata?.gatewayTurnId && message.status === "streaming"
      ? { ...message, status: "complete" as const, parts: withoutProgressParts(message.parts) }
      : message);

  // 本机刚发出、还在等回合开始的那条。
  const pending = isUnboundPrompt(active) ? active : runtime.messages.find(isUnboundPrompt);
  if (pending) {
    const mine = pending.metadata?.clientMessageId === envelopeString(event, "client_message_id") ||
      // Core 把这条消息排进了队列：上一回合结束后开始的下一个回合就是它。
      (pending.metadata?.promptQueued === true && starts);
    if (mine) {
      return bindReplyToTurn({ ...runtime, messages: closed(runtime.messages), activeAssistantId: pending.id }, pending.id, turnId, messageId);
    }
  } else if (active && !active.metadata?.gatewayTurnId) {
    return bindReplyToTurn(runtime, active.id, turnId, messageId);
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

