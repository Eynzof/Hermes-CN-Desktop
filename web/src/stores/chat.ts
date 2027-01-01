import { stoppingTurnsAtom } from "./stopping-turn";
import { atom, type Atom } from "jotai";
import { sessionStorageKey } from "@/lib/connection-scope";
import type { ChatNoticeAction } from "@/components/chat/chat-types";
import type { UserMessageAttachment } from "@/lib/user-attachments";
import {
  type GatewayEvent,
  type HermesMessagePart,
  type HermesUIMessage,
  type SessionSwarmMode,
} from "@hermes/protocol";
import type { ConnectionState } from "@/lib/gateway-client";
import { imagePartFromSource } from "@/lib/message-images";
import { notifyFromGatewayEvent } from "@/lib/notifications";
import { resolvePersistentSessionId } from "@/lib/session-map";
import { sessionProfileOf } from "@/lib/session-profile";
import { getUiTurnStats, readUiValue, recordUiTurnStats, removeUiValue, stableTextHash, writeUiValue } from "@/lib/ui-store";
import {
  countersFromGatewayUsage,
  countersFromMetadata,
  diffSessionUsage,
  turnUsageFromCore,
  type TurnUsage,
  type UsageCounters,
} from "@/lib/turn-usage";
import { queryClient } from "@/lib/query-client";
import { readSessionModelOverride } from "@/lib/session-model-override";
import { readLastUsedModel } from "@/lib/last-used-model";
import { routeCliDelegationGatewayEventAtom } from "@/stores/cli-delegations";
import { routeSubagentGatewayEventAtom } from "@/stores/subagents";
import { trackChatPromptSubmission, trackCompletedTurnProvider, trackSwarmModeChange, trackToolExecutionStart, trackTurnStabilityError } from "@/lib/telemetry-hooks";
import { clearSettledDecisionsForSessionAtom, shouldClearSettledOnTurnTransition } from "./settled-decisions";
import { resetWikiRecallStateAtom } from "./wiki-recall";
import {
  createEmptyChatRuntime,
  EMPTY_CHAT_RUNTIME,
  isPersistentErrorNotice,
  type AssistantTurnBlock,
  type ChatRuntimeBySession,
  type ChatSessionRuntime,
  type ClarificationQuestion,
  type ImageEntry,
  type PendingApproval,
  type PendingClarification,
  type PendingSecretPrompt,
  type PromptReceipt,
  type RetryWaitState,
  type StreamStatus,
  type ToolEntry,
} from "./chat-runtime/types";
import {
  MAX_CACHED_SESSION_RUNTIMES,
  pruneIdleSessionRuntimes,
  touchLru,
} from "./chat-runtime/lru";
import {
  appendNoticeMessage,
  assistantClientId,
  isStreamingStatus,
  looseComparableText,
  OPTIMISTIC_ASSISTANT_PROGRESS,
  reasoningFromParts,
  resetStream,
  terminateRunningTools,
  textFromParts,
  updateMessage,
  userClientId,
  withoutProgressParts,
} from "./chat-runtime/parts";

import {
  applyPromptReceipt,
  attachSteerToAssistant,
  eventSeq,
  isUnboundPrompt,
  markActiveReplyIncomplete,
  nextClarificationIndex,
  rebaseSessionEventSeq,
  rememberSettledTurn,
} from "./chat-runtime/turn-routing";
import { reduceGatewayEvent, restoreCanonicalPrompts } from "./chat-runtime/reducer";

export {
  createEmptyChatRuntime,
  EMPTY_CHAT_RUNTIME,
  eventSeq,
  MAX_CACHED_SESSION_RUNTIMES,
  nextClarificationIndex,
  pruneIdleSessionRuntimes,
  reduceGatewayEvent,
};
export type {
  AssistantTurnBlock,
  ChatRuntimeBySession,
  ChatSessionRuntime,
  ClarificationQuestion,
  ImageEntry,
  PendingApproval,
  PendingClarification,
  PendingSecretPrompt,
  RetryWaitState,
  PromptReceipt,
  StreamStatus,
  ToolEntry,
};

export const gwConnectionAtom = atom<ConnectionState>("idle");
const GW_SESSION_ID_KEY = "hermes.gateway-session-id";

const gwSessionIdBaseAtom = atom<string | null>(
  readUiValue<string | null>(sessionStorageKey(GW_SESSION_ID_KEY), null),
);

/**
 * The live gateway session ID assigned by the backend on session.create or
 * session.resume. Persisted to the UI store so an in-flight turn can be
 * reattached after page refresh (F5).
 *
 * Setting to `null` removes the persisted key so a stale gateway session ID
 * doesn't linger after the turn completes or is explicitly closed.
 */
export const gwSessionIdAtom = atom(
  (get) => get(gwSessionIdBaseAtom),
  (_get, set, next: string | null) => {
    set(gwSessionIdBaseAtom, next);
    if (next) {
      writeUiValue(sessionStorageKey(GW_SESSION_ID_KEY), next);
    } else {
      removeUiValue(sessionStorageKey(GW_SESSION_ID_KEY));
    }
  },
);

export const chatRuntimeBySessionAtom = atom<ChatRuntimeBySession>({});

/** Narrow derived atom for the active gateway session's stream status (string equality prevents 60 FPS re-renders on text deltas). */
export const activeGwStreamStatusAtom = atom<StreamStatus>((get) => {
  const id = get(gwSessionIdAtom);
  if (!id) return "idle";
  return get(chatRuntimeBySessionAtom)[id]?.streamStatus ?? "idle";
});

const sessionRuntimeAtomCache = new Map<string, Atom<ChatSessionRuntime>>();
const sessionStreamStatusAtomCache = new Map<string, Atom<StreamStatus>>();
const emptyRuntimeAtom: Atom<ChatSessionRuntime> = atom(() => EMPTY_CHAT_RUNTIME);
const idleStreamStatusAtom: Atom<StreamStatus> = atom(() => "idle" as StreamStatus);

/**
 * Per-session derived runtime atom (bounded LRU cache). Subscribers to one
 * session receive the exact same `ChatSessionRuntime` reference (or
 * `EMPTY_CHAT_RUNTIME`) while unrelated sessions stream at 60 FPS.
 */
export function getSessionRuntimeAtom(sessionId: string | null | undefined): Atom<ChatSessionRuntime> {
  if (!sessionId) return emptyRuntimeAtom;
  const cached = sessionRuntimeAtomCache.get(sessionId);
  if (cached) return touchLru(sessionRuntimeAtomCache, sessionId, cached);
  const created = atom((get) => get(chatRuntimeBySessionAtom)[sessionId] ?? EMPTY_CHAT_RUNTIME);
  return touchLru(sessionRuntimeAtomCache, sessionId, created);
}

/** Per-session derived stream-status atom (string equality prevents token-level re-renders). */
export function getSessionStreamStatusAtom(sessionId: string | null | undefined): Atom<StreamStatus> {
  if (!sessionId) return idleStreamStatusAtom;
  const cached = sessionStreamStatusAtomCache.get(sessionId);
  if (cached) return touchLru(sessionStreamStatusAtomCache, sessionId, cached);
  const created = atom<StreamStatus>(
    (get) => get(chatRuntimeBySessionAtom)[sessionId]?.streamStatus ?? "idle",
  );
  return touchLru(sessionStreamStatusAtomCache, sessionId, created);
}

// Profile switches and backup restores replace Core; drop live runtime and recall state while keeping durable IDs.
export const resetGatewaySessionsAtom = atom(null, (_get, set) => {
  set(gwSessionIdAtom, null); set(chatRuntimeBySessionAtom, {}); set(resetWikiRecallStateAtom);
});

function updateSessionRuntime(
  state: ChatRuntimeBySession,
  sessionId: string,
  updater: (runtime: ChatSessionRuntime) => ChatSessionRuntime,
): ChatRuntimeBySession {
  const existing = state[sessionId];
  const current = existing ?? createEmptyChatRuntime();
  const next = updater(current);
  if (existing && next === existing) return state;
  return {
    ...state,
    [sessionId]: next,
  };
}

export const ensureChatSessionAtom = atom(null, (get, set, sessionId: string) => {
  const activeGwId = get(gwSessionIdAtom);
  set(chatRuntimeBySessionAtom, (state) => {
    if (state[sessionId]) return state;
    const next = { ...state, [sessionId]: createEmptyChatRuntime() };
    return pruneIdleSessionRuntimes(next, [activeGwId, sessionId]);
  });
});

export const resetChatSessionAtom = atom(null, (get, set, sessionId: string) => {
  const activeGwId = get(gwSessionIdAtom);
  set(chatRuntimeBySessionAtom, (state) =>
    pruneIdleSessionRuntimes(
      {
        ...state,
        [sessionId]: createEmptyChatRuntime(),
      },
      [activeGwId, sessionId],
    ),
  );
});

/** A rejected frame can advance lastEventSeq during a history read. Compare
 * turn identity and settle against the latest state, preserving the binding. */
export const settleDetachedTurnAtom = atom(null, (get, set, id: string, before: ChatSessionRuntime) => {
  const runtime = get(chatRuntimeBySessionAtom)[id];
  if (!runtime || !isStreamingStatus(runtime.streamStatus) ||
      runtime.ownerProfile !== before.ownerProfile || runtime.activeAssistantId !== before.activeAssistantId ||
      runtime.localPromptCount !== before.localPromptCount || runtime.turnStartedAt !== before.turnStartedAt) return;
  const now = Date.now();
  const active = runtime.messages.find(message => message.id === runtime.activeAssistantId);
  const turnId = active?.metadata?.gatewayTurnId;
  set(chatRuntimeBySessionAtom, state => ({
    ...state,
    [id]: {
      ...resetStream(runtime, now),
      streamStatus: "idle",
      messages: runtime.messages.filter(message => message.metadata?.persistedId != null && message.status !== "streaming"),
      interrupted: undefined,
      settledTurn: { at: now, turnId, admissionId: active?.metadata?.admissionId, inputId: active?.metadata?.clientMessageId },
      settledTurnIds: rememberSettledTurn(runtime, turnId),
    },
  }));
  get(stoppingTurnsAtom)[id]?.finish("finished");
});

export const resetStreamStateAtom = atom(null, (_get, set, sessionId: string) => {
  const now = Date.now();
  set(chatRuntimeBySessionAtom, (state) =>
    updateSessionRuntime(state, sessionId, (runtime) => ({
      ...resetStream(runtime, now),
      streamStatus: "idle",
    })),
  );
});

// 手动终止后屏蔽旧回合迟到的流式事件，等待该回合真正结束。
// 故意保留 activeAssistantId / turnStartedAt，迟到的 message.complete 才能收尾正确的消息。
export const markSessionInterruptedAtom = atom(null, (get, set, sessionId: string) => {
  const waiting = get(stoppingTurnsAtom)[sessionId]?.waiting;
  const now = Date.now();
  set(chatRuntimeBySessionAtom, (state) =>
    updateSessionRuntime(state, sessionId, (runtime) => ({
      ...runtime,
      interrupted: true,
      messages: runtime.messages.map(message => message.id === runtime.activeAssistantId
        ? { ...message, parts: withoutProgressParts(message.parts) } : message),
      pendingClarifications: [],
      pendingSecrets: [],
      streamStatus: waiting ? runtime.streamStatus : "idle",
      statusMessage: "",
      statusKind: undefined,
      statusUpdatedAt: undefined,
      retryWait: undefined,
      updatedAt: now,
    })),
  );
});

function isRecoverableStoredAssistant(liveAssistant: HermesUIMessage, storedAssistant: HermesUIMessage): boolean {
  if (storedAssistant.role !== "assistant" || storedAssistant.status !== "complete") return false;
  // 落库的是进行中的回合：写到一半的内容不能当成已经结束。
  if (storedAssistant.metadata?.turnOpen) return false;
  const liveTurn = liveAssistant.metadata?.gatewayTurnId;
  const storedTurn = storedAssistant.metadata?.gatewayTurnId;
  if (liveTurn && storedTurn && liveTurn !== storedTurn) return false;

  // Tool-stage snapshots can include all the live text while a call is
  // still running. Only a terminal reason can recover a tool turn as finished.
  const reason = storedAssistant.metadata?.finishReason;
  if (storedAssistant.parts.some(part => part.type === "tool") &&
      (!reason || reason === "tool_calls" || reason === "function_call")) return false;
  if (reason === "interrupted" || reason === "error") return false;

  const liveText = looseComparableText(textFromParts(withoutProgressParts(liveAssistant.parts)));
  const storedText = looseComparableText(textFromParts(storedAssistant.parts));
  if (liveText && storedText) {
    return liveText === storedText || (liveText.length >= 4 && storedText.includes(liveText));
  }
  if (liveText && !storedText) {
    return false;
  }

  const liveReasoning = looseComparableText(reasoningFromParts(withoutProgressParts(liveAssistant.parts)));
  const storedReasoning = looseComparableText(reasoningFromParts(storedAssistant.parts));
  if (liveReasoning && storedReasoning) {
    return liveReasoning === storedReasoning ||
      (liveReasoning.length >= 4 && storedReasoning.includes(liveReasoning));
  }

  const liveHasOnlyProgress = withoutProgressParts(liveAssistant.parts).length === 0;
  const storedHasContent = storedText.length > 0 ||
    storedReasoning.length > 0 ||
    storedAssistant.parts.some((part) => part.type === "tool");
  return liveHasOnlyProgress && storedHasContent;
}

/**
 * 自愈：同一回合（同一条用户消息之后）已经有一条完成的回复，后面又挂着一条
 * 空的、或者与它正文相同的 streaming 助手消息——这是回合结束后迟到的流式事件
 * 留下的残片，Core 不会再为它发 message.complete。返回这条残片的 id。
 */
function strandedAssistantId(runtime: ChatSessionRuntime): string | undefined {
  if (runtime.pendingApprovals.some((item) => !item.expired) || (runtime.pendingClarifications?.length ?? 0) > 0
    || (runtime.pendingSecrets?.length ?? 0) > 0) return undefined;
  const activeCandidate = runtime.activeAssistantId
    ? runtime.messages.find((message) => message.id === runtime.activeAssistantId)
    : undefined;
  const liveAssistant = activeCandidate ?? [...runtime.messages]
    .reverse()
    .find((message) => message.role === "assistant" && message.status === "streaming");
  if (!liveAssistant || liveAssistant.role !== "assistant") return undefined;
  // A confirmed running generation may be attached before its prompt appears in REST.
  if (runtime.turnJoinedMidway && runtime.executionGeneration != null && liveAssistant.metadata?.joinedMidway) return undefined;
  const liveIndex = runtime.messages.indexOf(liveAssistant);
  let completedReply: HermesUIMessage | undefined;
  for (let index = liveIndex - 1; index >= 0; index--) {
    const message = runtime.messages[index];
    if (message.role === "user") break;
    if (message.role === "assistant" && message.status === "complete") {
      completedReply = message;
      break;
    }
  }
  if (!completedReply) return undefined;
  // 编号不同就是另一个回合刚开始，不是上一条留下的残片。
  const turns = [liveAssistant, completedReply].map((message) => message.metadata?.gatewayTurnId);
  if (turns[0] && turns[1] && turns[0] !== turns[1]) return undefined;
  const liveParts = withoutProgressParts(liveAssistant.parts);
  const empty = liveParts.every((part) => (part.type === "text" || part.type === "reasoning") && !part.text.trim());
  if (empty) return liveAssistant.id;
  if (liveParts.some((part) => part.type !== "text" && part.type !== "reasoning")) return undefined;
  const liveText = looseComparableText(textFromParts(liveParts));
  return liveText && liveText === looseComparableText(textFromParts(completedReply.parts))
    ? liveAssistant.id
    : undefined;
}

function recoverableAssistantId(
  runtime: ChatSessionRuntime,
  storedMessages: HermesUIMessage[],
): string | undefined {
  const activeCandidate = runtime.activeAssistantId
    ? runtime.messages.find((message) => message.id === runtime.activeAssistantId)
    : undefined;
  const fallbackCandidate = [...runtime.messages]
    .reverse()
    .find((message) => message.role === "assistant" && message.status === "streaming");
  const liveAssistant = activeCandidate ?? fallbackCandidate;
  if (!liveAssistant) return undefined;

  const liveIndex = runtime.messages.indexOf(liveAssistant);
  let userIndex = liveIndex - 1;
  while (userIndex >= 0 && runtime.messages[userIndex]?.role !== "user") userIndex--;
  const user = runtime.messages[userIndex];
  const boundary = user?.metadata?.historyBoundaryId;
  const turnId = liveAssistant.metadata?.gatewayTurnId;
  if (turnId && storedMessages.some(row => row.metadata?.gatewayTurnId === turnId && isRecoverableStoredAssistant(liveAssistant, row))) {
    return liveAssistant.id;
  }
  const boundaryIndex = typeof boundary === "string"
    ? storedMessages.findIndex(message => message.id === boundary) : -1;
  if (typeof boundary === "string" && boundaryIndex < 0) return undefined;

  const history = storedMessages.slice(boundaryIndex + 1);
  // Older Core has no turn IDs. Locate the submitted user by its position
  // after the captured boundary. Identical text and second-resolution clocks
  // cannot distinguish two prompts. Background follow-ups need an explicit ID.
  if (!user || boundary === undefined ||
      runtime.messages.slice(userIndex + 1, liveIndex).some(message => message.role === "assistant")) return undefined;
  // An empty snapshot starts at the beginning, even when the first
  // submission ran before any history query existed.
  const submitted = runtime.messages.slice(0, userIndex + 1)
    .filter(message => message.role === "user" && (boundary === null || message.metadata?.historyBoundaryId === boundary)).length;
  let users = 0;
  let reply: HermesUIMessage | undefined;
  for (const row of history) {
    if (row.role === "user") {
      users++;
      if (users > submitted) return undefined;
    } else if (users === submitted && row.role === "assistant" && !reply) {
      reply = row;
    }
  }
  return reply && isRecoverableStoredAssistant(liveAssistant, reply) ? liveAssistant.id : undefined;
}

export const recoverCompletedTurnFromStoredMessagesAtom = atom(
  null,
  (_get, set, params: { sessionId: string; storedMessages: HermesUIMessage[]; now?: number }) => {
    const now = params.now ?? Date.now();
    set(chatRuntimeBySessionAtom, (state) => {
      const runtime = state[params.sessionId];
      if (!runtime || !isStreamingStatus(runtime.streamStatus)) return state;

      const assistantId = strandedAssistantId(runtime) ??
        (params.storedMessages.length > 0 ? recoverableAssistantId(runtime, params.storedMessages) : undefined);
      if (!assistantId) {
        const hasActiveBlockers =
          runtime.pendingApprovals.some((item) => !item.expired) ||
          (runtime.pendingClarifications?.length ?? 0) > 0 ||
          (runtime.pendingSecrets?.length ?? 0) > 0;
        const hasStreamingAssistant = runtime.messages.some(
          (message) => message.role === "assistant" && message.status === "streaming",
        );
        const hasRunningTool = runtime.messages.some((message) =>
          message.parts.some((part) => part.type === "tool" && part.state === "running"),
        );
        const isPhantomStreaming =
          !runtime.activeAssistantId &&
          runtime.turnStartedAt === undefined &&
          !hasActiveBlockers &&
          !hasStreamingAssistant &&
          !hasRunningTool;
        if (!isPhantomStreaming) return state;
        return {
          ...state,
          [params.sessionId]: {
            ...resetStream(runtime, now),
            streamStatus: runtime.messages.length > 0 ? "complete" : "idle",
            pendingApprovals: runtime.pendingApprovals.filter((item) => item.expired && item.ruleProposal),
            updatedAt: now,
          },
        };
      }
      const recovered = runtime.messages.find((message) => message.id === assistantId);
      const messages = runtime.messages.filter((message) => message.id !== assistantId);
      const reply = [...messages].reverse().find((message) => message.role === "assistant" && message.status === "complete");

      return {
        ...state,
        [params.sessionId]: {
          ...resetStream(runtime, now),
          messages,
          settledTurn: { at: now, turnId: reply?.metadata?.gatewayTurnId ?? recovered?.metadata?.gatewayTurnId },
          streamStatus: "complete",
          pendingApprovals: runtime.pendingApprovals.filter((item) => item.expired && item.ruleProposal),
          updatedAt: now,
        },
      };
    });
  },
);

export const startPromptAtom = atom(
  null,
  (get, set, params: {
    sessionId: string; text: string; ownerProfile?: string; retry?: boolean; images?: ImageEntry[];
    attachments?: UserMessageAttachment[]; now?: number; historyBoundaryId?: string | null; clientMessageId?: string;
  }) => {
    const owner = get(chatRuntimeBySessionAtom)[params.sessionId]?.ownerProfile;
    if (params.ownerProfile && owner && owner !== params.ownerProfile) throw new Error("当前对话已切换");
    set(clearSettledDecisionsForSessionAtom, { profile: params.ownerProfile ?? owner, sessionId: params.sessionId });
    const now = params.now ?? Date.now();
    trackChatPromptSubmission(params.text, params.retry); const assistantId = assistantClientId(now);
    const userParts: HermesMessagePart[] = [];
    if (params.text) userParts.push({ type: "text", text: params.text });
    for (const image of params.images ?? []) {
      const part = imagePartFromSource(image);
      if (part) userParts.push(part);
    }
    const hasAttachments = Boolean(params.attachments?.length);
    const userMeta = (params.historyBoundaryId !== undefined || params.clientMessageId || hasAttachments)
      ? { ...(params.historyBoundaryId !== undefined ? { historyBoundaryId: params.historyBoundaryId } : {}), ...(params.clientMessageId ? { clientMessageId: params.clientMessageId } : {}), ...(hasAttachments ? { clientAttachments: params.attachments } : {}) }
      : undefined;
    set(gwSessionIdAtom, params.sessionId);
    set(chatRuntimeBySessionAtom, (state) =>
      updateSessionRuntime(state, params.sessionId, (runtime) => ({
        ...resetStream(runtime, now),
        interrupted: undefined,
        settledTurn: undefined,
        ownerProfile: params.ownerProfile ?? runtime.ownerProfile,
        executionGeneration: undefined,
        authorityEpoch: undefined,
        localPromptCount: (runtime.localPromptCount ?? 0) + (params.retry ? 0 : 1),
        messages: [
          ...(params.retry
            ? runtime.messages.filter((message) => message.id !== userClientId(now) && message.id !== assistantId)
            : runtime.messages),
          {
            id: userClientId(now),
            sessionId: params.sessionId,
            role: "user",
            createdAt: now,
            status: "complete",
            parts: userParts.length || hasAttachments ? userParts : [{ type: "text", text: params.text }],
            ...(userMeta ? { metadata: userMeta } : {}),
          },
          {
            id: assistantId,
            sessionId: params.sessionId,
            role: "assistant",
            createdAt: now,
            status: "streaming",
            parts: [{ type: "progress", text: OPTIMISTIC_ASSISTANT_PROGRESS }],
            ...(params.clientMessageId ? { metadata: { clientMessageId: params.clientMessageId } } : {}),
          },
        ],
        streamStatus: "streaming",
        pendingApprovals: [],
        turnStartedAt: now,
        turnFirstTokenAt: undefined,
        turnJoinedMidway: undefined,
        activeAssistantId: assistantId,
      })),
    );
  },
);

/** Core 接受了一条消息：按回执把乐观显示的提问和回复挂到它真正的回合上。 */
export const bindPromptReceiptAtom = atom(
  null,
  (_get, set, params: { sessionId: string; clientMessageId: string; receipt: PromptReceipt }) => {
    const { receipt, clientMessageId } = params;
    set(chatRuntimeBySessionAtom, (state) => {
      const runtime = state[params.sessionId];
      const reply = runtime?.messages.find((message) =>
        message.role === "assistant" && message.metadata?.clientMessageId === clientMessageId);
      if (!runtime || !isUnboundPrompt(reply)) return state;
      const next = applyPromptReceipt(runtime, reply, receipt);
      return next === runtime ? state : { ...state, [params.sessionId]: next };
    });
  },
);

/** 重连后没能补齐漏掉的事件：当前回复缺了一段，合并时以历史补全。 */
export const markReplyIncompleteAtom = atom(null, (_get, set, sessionId: string) => {
  set(chatRuntimeBySessionAtom, (state) =>
    state[sessionId] ? updateSessionRuntime(state, sessionId, markActiveReplyIncomplete) : state,
  );
});

/** 重连后服务端 replay_epoch 重置时重置高水位（#4）。 */
export const rebaseEventSeqAtom = atom(null, (_get, set, params: { sessionId: string; lastEventSeq: number }) => {
  set(chatRuntimeBySessionAtom, (state) =>
    state[params.sessionId] ? updateSessionRuntime(state, params.sessionId, (r) => rebaseSessionEventSeq(r, params.lastEventSeq)) : state);
});

/** 中途转向（session.redirect）：已有输出时追加 steer part；尚无输出时归位为前置用户气泡或与上一条去重。 */
export const appendSteerAtom = atom(
  null,
  (get, set, params: { sessionId: string; text: string }): boolean => {
    const text = params.text.trim();
    if (!text) return false;
    const runtime = get(chatRuntimeBySessionAtom)[params.sessionId];
    const activeId = runtime?.activeAssistantId;
    if (!runtime || !activeId || !isStreamingStatus(runtime.streamStatus)) return false;
    if (!runtime.messages.some((message) => message.id === activeId)) return false;
    set(chatRuntimeBySessionAtom, (state) =>
      updateSessionRuntime(state, params.sessionId, (current) => {
        const now = Date.now();
        const active = current.messages.find((message) => message.id === activeId);
        if (!active) return current;
        return attachSteerToAssistant(current, activeId, {
          id: `${activeId}-prompt-${now}-${current.messages.length}`,
          sessionId: params.sessionId, role: "user", createdAt: Math.min(active.createdAt, now),
          status: "complete", parts: [{ type: "text", text }],
        }, [], now);
      }),
    );
    return true;
  },
);

/** Append a standalone system/notice message to a session — used for client-side
 *  command results (e.g. manual /compress) that aren't part of a model turn. */
export const appendNoticeAtom = atom(
  null,
  (
    _get,
    set,
    params: {
      sessionId: string;
      text: string;
      level?: "info" | "warning" | "error" | "system";
      action?: ChatNoticeAction;
      now?: number;
    },
  ) => {
    const now = params.now ?? Date.now();
    set(chatRuntimeBySessionAtom, (state) =>
      updateSessionRuntime(state, params.sessionId, (runtime) =>
        appendNoticeMessage(runtime, params.sessionId, now, params.text, params.level ?? "system", params.action),
      ),
    );
  },
);

function textForStatsHash(message: HermesUIMessage): string {
  return message.parts
    .flatMap((part) => {
      if (part.type === "text" || part.type === "reasoning") return [part.text];
      if (part.type === "image") return [part.url, part.path, part.name, part.alt].filter(Boolean) as string[];
      if (part.type === "tool") {
        let output = "";
        if (typeof part.output === "string") {
          output = part.output;
        } else if (part.output !== undefined) {
          try {
            output = JSON.stringify(part.output);
          } catch {
            output = String(part.output);
          }
        }
        return [part.name, output];
      }
      return [];
    })
    .join("\n");
}

function assistantTurnIndex(runtime: ChatSessionRuntime, id: string): number | undefined {
  let index = 0;
  for (const message of runtime.messages) {
    if (message.role !== "assistant") continue;
    index += 1;
    if (message.id === id) return index;
  }
  return undefined;
}

// 同会话上一轮的累计用量（旧内核没有 turn_usage 时算差值用）。按消息 id 记住
// 「这一轮的基线」：jotai 的 updater 可能对同一事件执行不止一次，重复执行时
// 仍然用同一个基线，不会把本轮算成 0。
const sessionUsageBaselines = new Map<string, {
  messageId: string;
  baseline: UsageCounters | null;
  current: UsageCounters;
  fresh: boolean;
}>();

export function __resetTurnUsageBaselinesForTests(): void {
  sessionUsageBaselines.clear();
}

async function previousSessionUsage(
  sessionId: string,
  profile?: string,
): Promise<{ baseline: UsageCounters | null; hasRows: boolean }> {
  const rows = await getUiTurnStats(sessionId, profile);
  let latest: { at: number; counters: UsageCounters } | null = null;
  for (const row of rows) {
    const counters = countersFromMetadata((row.metadata as Record<string, unknown> | undefined)?.sessionUsage);
    if (!counters) continue;
    const at = row.completedAt ?? row.createdAt ?? 0;
    if (!latest || at >= latest.at) latest = { at, counters };
  }
  return { baseline: latest?.counters ?? null, hasRows: rows.length > 0 };
}

async function resolveTurnUsage(
  sessionId: string,
  messageId: string,
  turnIndex: number | undefined,
  rawUsage: unknown,
  rawTurnUsage: unknown,
  profile?: string,
): Promise<{ turn: TurnUsage | null; current: UsageCounters | null }> {
  const current = countersFromGatewayUsage(rawUsage);
  const fromCore = turnUsageFromCore(rawTurnUsage);
  if (!fromCore && !current) return { turn: null, current: null };
  const baselineKey = profile ? `${profile}:${sessionId}` : sessionId;
  let entry = sessionUsageBaselines.get(baselineKey);
  if (!entry || entry.messageId !== messageId) {
    let baseline = entry?.current ?? null;
    let fresh = false;
    if (!entry && !fromCore && current) {
      const previous = await previousSessionUsage(sessionId, profile);
      baseline = previous.baseline;
      // 本地没有这个会话的任何记录、而且这是运行时里的第一条助手消息：全新会话。
      fresh = !previous.hasRows && turnIndex === 1;
    }
    entry = { messageId, baseline, current: current ?? entry?.current ?? ZERO_USAGE, fresh };
    sessionUsageBaselines.set(baselineKey, entry);
  }
  if (fromCore) return { turn: fromCore, current };
  if (!current) return { turn: null, current: null };
  return { turn: diffSessionUsage(current, entry.baseline, entry.fresh), current };
}

const ZERO_USAGE: UsageCounters = {
  input: 0, output: 0, total: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, calls: 0,
};

/** 本轮实际用的服务商：内核给的优先，其次会话所选模型，再次 /api/model/info。 */
function resolveTurnProvider(sessionIds: string[], model: string | undefined): string | undefined {
  const matches = (candidate: { model?: string; provider?: string } | null | undefined) =>
    candidate?.provider && (!model || !candidate.model || candidate.model === model)
      ? candidate.provider
      : undefined;
  for (const id of sessionIds) {
    const provider = matches(readSessionModelOverride(id));
    if (provider) return provider;
  }
  try {
    for (const [, info] of queryClient.getQueriesData<{ model?: string; provider?: string }>({ queryKey: ["model-info"] })) {
      const provider = matches(info);
      if (provider) return provider;
    }
  } catch {}
  return matches(readLastUsedModel());
}

function persistCompletedTurnStats(before: ChatSessionRuntime, runtime: ChatSessionRuntime, event: GatewayEvent): void {
  if (event.type !== "message.complete" || !event.session_id || before.messages === runtime.messages) return;
  // A dropped frame or an empty reply may leave an older assistant at the tail.
  // Only account for a message that this reduction actually settled.
  const settled = new Set(before.messages.filter((m) => m.role === "assistant" && m.status !== "streaming").map((m) => m.id));
  const message = runtime.messages.find((m) => m.role === "assistant" && m.status !== "streaming" && !settled.has(m.id));
  const metadata = message?.metadata;
  if (!message || !metadata) return;

  const persistentSessionId = resolvePersistentSessionId(event.session_id) ?? event.session_id;
  const ownerProfile = runtime.ownerProfile?.trim() || sessionProfileOf(event.session_id) || sessionProfileOf(persistentSessionId);
  const payload = (event.payload ?? {}) as Record<string, unknown>;
  const timing = metadata.timing;
  const turnIndex = assistantTurnIndex(runtime, message.id);
  const gatewaySessionId = event.session_id;
  void (async () => {
    const { turn, current } = await resolveTurnUsage(
      persistentSessionId, message.id, turnIndex, payload.usage, payload.turn_usage, ownerProfile,
    ).catch(() => ({ turn: null, current: null }));
    if (!turn && !current) return;
    // Older gateways may supply only one field. Full routes also survive
    // message.start → message.complete via the reducer's metadata.
    const route = payload.executed_route as Record<string, unknown> | undefined;
    const executedModel = typeof route?.model === "string" ? route.model.trim() : "";
    const executedProvider = typeof route?.provider === "string" ? route.provider.trim() : "";
    const model = turn?.model ?? (executedModel || metadata.executedRoute?.model.trim() || metadata.model);
    const provider = turn?.provider ?? (executedProvider || metadata.executedRoute?.provider.trim()
      || resolveTurnProvider([persistentSessionId, gatewaySessionId], model)); trackCompletedTurnProvider(provider);
    await recordUiTurnStats({
      id: `${persistentSessionId}:${message.id}`,
      sessionId: persistentSessionId,
      ...(ownerProfile ? { profile: ownerProfile } : {}),
      gatewaySessionId: gatewaySessionId === persistentSessionId ? undefined : gatewaySessionId,
      clientMessageId: message.id,
      turnIndex,
      contentHash: stableTextHash(textForStatsHash(message)),
      // turnUsage：本轮用量（统计与埋点只认带它的行）；sessionUsage：会话累计值，
      // 留给下一轮算差值。
      metadata: {
        ...metadata,
        ...(model ? { model } : {}),
        ...(turn ? { turnUsage: turn } : {}),
        ...(current ? { sessionUsage: current } : {}),
      },
      model,
      provider,
      startedAt: timing?.startedAt,
      firstTokenAt: timing?.firstTokenAt,
      completedAt: timing?.completedAt,
      ttftMs: timing?.ttftMs,
      durationMs: timing?.durationMs,
      // 不知道本轮用量（升级前的老会话）时不写 token 列，免得把累计值当单轮。
      tokensInput: turn?.input,
      tokensOutput: turn?.output,
      tokensTotal: turn?.total,
      cacheRead: turn?.cacheRead,
      cacheWrite: turn?.cacheWrite,
      reasoningTokens: turn?.reasoning,
      apiCalls: turn?.calls,
      costUsd: metadata.costUsd ?? undefined,
      costStatus: metadata.costStatus,
      finishReason: metadata.finishReason,
      status: message.status,
    });
  })().catch(() => {});
}

export const applyGatewayEventAtom = atom(null, (get, set, event: GatewayEvent, preserveRoute = false, owner?: string) => {
  if (!event.session_id) return;
  const stop = get(stoppingTurnsAtom)[event.session_id];
  const before = get(chatRuntimeBySessionAtom)[event.session_id];
  const interrupted = stop && event.type === "session.info" && before?.interrupted;
  if (stop && (event.type === "message.complete" || event.type === "error" || (!stop.waiting && event.type === "message.start"))) {
    stop.finish("finished");
  }
  // 通知决策需要 reduce 前的快照（pendingApprovals / activeAssistantId 是
  // 防重放依据），在 set 之外读取——jotai 不承诺 updater 恰好执行一次。
  // 副作用本身 fire-and-forget，绝不影响 reducer。
  try {
    notifyFromGatewayEvent(event, before);
  } catch {}
  const activeGwId = get(gwSessionIdAtom);
  set(chatRuntimeBySessionAtom, (state) => {
    const updated = updateSessionRuntime(state, event.session_id!, (runtime) => {
      const next = reduceGatewayEvent(owner && !runtime.ownerProfile ? { ...runtime, ownerProfile: owner } : runtime, event);
      persistCompletedTurnStats(runtime, next, event);
      return preserveRoute && next.route !== runtime.route ? { ...next, route: runtime.route } : next;
    });
    return updated === state
      ? state
      : pruneIdleSessionRuntimes(updated, [activeGwId, event.session_id]);
  });
  const after = get(chatRuntimeBySessionAtom)[event.session_id];
  if (event.type === "tool.start" && after !== before) trackToolExecutionStart(event.payload);
  if (interrupted && !after?.interrupted) {
    stop.finish("finished");
  }
  if (shouldClearSettledOnTurnTransition(before, after, event.type)) {
    set(clearSettledDecisionsForSessionAtom, { profile: after?.ownerProfile ?? owner, sessionId: event.session_id });
  }
  // Route subagent activity into its own store (issue #238). Self-contained in
  // stores/subagents.ts; chat timeline reduction is untouched.
  set(routeSubagentGatewayEventAtom, event);
  // Route CLI delegation activity (Claude Code / Codex, P-047) the same way.
  set(routeCliDelegationGatewayEventAtom, event);
});

export const setSessionErrorAtom = atom(
  null,
  (_get, set, params: { sessionId: string; message: string; since?: number }) => {
    const now = Date.now(); trackTurnStabilityError(params.message);
    set(chatRuntimeBySessionAtom, (state) =>
      updateSessionRuntime(state, params.sessionId, (runtime) => {
        if (params.since !== undefined && runtime.activeAssistantId !== assistantClientId(params.since)) return runtime;
        const erroredActive = runtime.activeAssistantId
          ? updateMessage(runtime, runtime.activeAssistantId, (message) => ({
              ...message,
              status: "error",
              parts: terminateRunningTools(withoutProgressParts(message.parts)),
            }))
          : runtime;
        // P0-3：错误只显示一次，统一作为时间线里的错误卡。带 since 的是某次
        // 发送的失败，已经由那条消息下的「未发送 · 重新发送」呈现，不再追加。
        const withNotice = params.since === undefined
          ? appendNoticeMessage(erroredActive, params.sessionId, now, params.message, "error")
          : erroredActive;
        return {
          ...withNotice,
          streamStatus: "error",
          statusMessage: params.message,
          statusKind: "error",
          statusUpdatedAt: now,
          activeAssistantId: undefined,
          turnStartedAt: undefined,
          turnFirstTokenAt: undefined,
          turnJoinedMidway: undefined,
          updatedAt: now,
        };
      }),
    );
  },
);

export const drainLiveMessagesAtom = atom(
  null,
  (_get, set, sessionId: string): HermesUIMessage[] => {
    let drained: HermesUIMessage[] = [];
    set(chatRuntimeBySessionAtom, (state) => {
      const rt = state[sessionId];
      if (!rt || rt.messages.length === 0) return state;
      const keep = rt.messages.filter(isPersistentErrorNotice);
      drained = rt.messages.filter((message) => !isPersistentErrorNotice(message));
      if (keep.length === rt.messages.length) return state;
      return {
        ...state,
        [sessionId]: {
          ...rt,
          messages: keep,
        },
      };
    });
    return drained;
  },
);

export const terminateSessionStreamAtom = atom(null, (_get, set, sessionId: string | null | undefined) => {
  if (!sessionId) return;
  const now = Date.now();
  set(chatRuntimeBySessionAtom, (state) => {
    const rt = state[sessionId];
    if (!rt || (rt.streamStatus !== "streaming" && rt.streamStatus !== "connecting")) return state;
    const activeId = rt.activeAssistantId;
    const marked = activeId
      ? updateMessage(rt, activeId, (message) => ({
          ...message,
          status: "error",
          parts: terminateRunningTools(withoutProgressParts(message.parts)),
        }))
      : rt;
    return {
      ...state,
      [sessionId]: {
        ...marked,
        streamStatus: "error",
        statusMessage: "连接已断开",
        statusKind: "error",
        statusUpdatedAt: now,
        activeAssistantId: undefined,
        updatedAt: now,
      },
    };
  });
});

export const terminateAllStreamsAtom = atom(null, (_get, set) => {
  const now = Date.now();
  set(chatRuntimeBySessionAtom, (state) => {
    let changed = false;
    const next: ChatRuntimeBySession = {};
    for (const [sessionId, rt] of Object.entries(state)) {
      if (rt.streamStatus === "streaming" || rt.streamStatus === "connecting") {
        changed = true;
        const activeId = rt.activeAssistantId;
        const marked = activeId
          ? updateMessage(rt, activeId, (message) => ({
              ...message,
              status: "error",
              parts: terminateRunningTools(withoutProgressParts(message.parts)),
            }))
          : rt;
        next[sessionId] = {
          ...marked,
          streamStatus: "error",
          statusMessage: "连接已断开",
          statusKind: "error",
          statusUpdatedAt: now,
          activeAssistantId: undefined,
          updatedAt: now,
        };
      } else {
        next[sessionId] = rt;
      }
    }
    return changed ? next : state;
  });
});

// Transient counterpart to terminateAllStreamsAtom for a *recoverable* gateway
// drop (sleep/wake, dashboard restart). The backend session survives the socket
// drop, so we must NOT freeze the in-flight turn as a terminal error or clear
// activeAssistantId — otherwise post-reconnect deltas would start a brand-new
// assistant message and the original reply looks lost. Instead we keep the
// message + activeAssistantId intact and show a transient "reconnecting" status;
// once the socket reconnects, session.resume re-pins the live turn and the
// remaining deltas flow onto the SAME message (message.delta flips the status
// back to "streaming"). If the reconnect ultimately fails, the gateway bridge
// calls terminateAllStreams() to surface a real error. See
// docs/gateway-connection-overhaul.md (P0-2).
export const markStreamsReconnectingAtom = atom(null, (_get, set) => {
  const now = Date.now();
  set(chatRuntimeBySessionAtom, (state) => {
    let changed = false;
    const next: ChatRuntimeBySession = {};
    for (const [sessionId, rt] of Object.entries(state)) {
      if (rt.streamStatus === "streaming") {
        changed = true;
        next[sessionId] = {
          ...rt,
          // keep messages + activeAssistantId untouched so the turn can resume
          streamStatus: "connecting",
          statusMessage: "连接断开，正在重新连接…",
          statusKind: "info",
          statusUpdatedAt: now,
          updatedAt: now,
        };
      } else {
        next[sessionId] = rt;
      }
    }
    return changed ? next : state;
  });
});

export const removeApprovalAtom = atom(
  null,
  (_get, set, params: { sessionId: string; requestId: string }) => {
    set(chatRuntimeBySessionAtom, (state) =>
      updateSessionRuntime(state, params.sessionId, (runtime) => ({
        ...runtime,
        pendingApprovals: runtime.pendingApprovals.filter(
          (item) => item.requestId !== params.requestId,
        ),
      })),
    );
  },
);

export const setSessionYoloAtom = atom(
  null,
  (_get, set, params: { sessionId: string; enabled: boolean }) => {
    const now = Date.now();
    set(chatRuntimeBySessionAtom, (state) =>
      updateSessionRuntime(state, params.sessionId, (runtime) => ({
        ...runtime,
        sessionYolo: params.enabled,
        updatedAt: now,
      })),
    );
  },
);

export const setSessionSwarmModeAtom = atom(
  null,
  (_get, set, params: { sessionId: string; mode: SessionSwarmMode }) => {
    const now = Date.now(); trackSwarmModeChange(params.mode);
    set(chatRuntimeBySessionAtom, (state) =>
      updateSessionRuntime(state, params.sessionId, (runtime) => ({
        ...runtime,
        sessionSwarmMode: params.mode,
        updatedAt: now,
      })),
    );
  },
);

export const restorePendingPromptsAtom = atom(null, (_get, set, sessionId: string, pending: unknown,
  prompts: unknown, openCards: GatewayEvent[] = []) => {
  if (!Array.isArray(prompts)) return set(restorePendingClarificationAtom, sessionId, pending);
  set(chatRuntimeBySessionAtom, state => updateSessionRuntime(state, sessionId, runtime => {
    // Restore from the fenced snapshot even when a previous live notification
    // was already deduplicated on this link. Do not re-notify the user.
    const cards = restoreCanonicalPrompts(runtime, sessionId, prompts, pending);
    return openCards.reduce((next, event) => reduceGatewayEvent(next, event), cards);
  }));
});

// Legacy resume carries only the oldest clarification.
export const restorePendingClarificationAtom = atom(null, (_get, set, sessionId: string, pending: unknown) => {
  set(chatRuntimeBySessionAtom, (state) => updateSessionRuntime(state, sessionId, (runtime) => {
    const cards = runtime.pendingClarifications ?? [];
    if (!pending) return cards.length ? { ...runtime, pendingClarifications: [] } : runtime;
    if (typeof pending !== "object" || !("request_id" in pending)) return runtime;
    // Core returns its oldest unresolved request. Earlier cards in our queue
    // may have expired while the transport was detached.
    const index = cards.findIndex(card => card.requestId === pending.request_id);
    const current = cards.length && index !== 0
      ? { ...runtime, pendingClarifications: index < 0 ? [] : cards.slice(index) }
      : runtime;
    return reduceGatewayEvent(current, { type: "clarify.request", session_id: sessionId, payload: pending });
  }));
});

export const removeSecretPromptAtom = atom(null, (_get, set, request: Pick<PendingSecretPrompt, "sessionId" | "requestId">) => {
  set(chatRuntimeBySessionAtom, (state) => updateSessionRuntime(state, request.sessionId, (runtime) => ({
    ...runtime,
    pendingSecrets: (runtime.pendingSecrets ?? []).filter((r) => r.requestId !== request.requestId),
  })));
});

export const removeClarificationAtom = atom(null, (_get, set, request: PendingClarification) => {
  set(chatRuntimeBySessionAtom, (state) => updateSessionRuntime(state, request.sessionId, (runtime) => ({
    ...runtime,
    pendingClarifications: (runtime.pendingClarifications ?? []).filter((r) => r.requestId !== request.requestId),
  })));
});

/** 记下批量提问里某一题的答案；会话或卡片已经不在时什么都不做。 */
export const answerClarificationQuestionAtom = atom(
  null,
  (_get, set, target: { sessionId: string; requestId: string; qid: string; answer: string }) => {
    set(chatRuntimeBySessionAtom, (state) => {
      const cards = state[target.sessionId]?.pendingClarifications;
      if (!cards?.some((card) => card.requestId === target.requestId)) return state;
      return updateSessionRuntime(state, target.sessionId, (runtime) => ({
        ...runtime,
        pendingClarifications: cards.map((card) => card.requestId === target.requestId
          ? { ...card, answers: { ...card.answers, [target.qid]: target.answer } }
          : card),
      }));
    });
  },
);

// ── Hydration ────────────────────────────────────────────────────────────────

/**
 * Re-read persisted chat atoms from the UI store's current kvCache.
 *
 * Call this AFTER `initUiStore()` completes to ensure atoms reflect
 * persisted values even if they were created at module-import time
 * before the UI store was initialized.
 *
 * Currently handles:
 * - gwSessionIdAtom: so an in-flight gateway session can be reattached
 *   after page refresh (F5).
 */
export function hydratePersistedChatAtoms(
  store: ReturnType<typeof import("jotai/vanilla")["createStore"]>,
): void {
  // Gateway session ID
  const gwId = readUiValue<string | null>(sessionStorageKey(GW_SESSION_ID_KEY), null);
  if (store.get(gwSessionIdAtom) !== gwId) {
    store.set(gwSessionIdAtom, gwId);
  }
}
