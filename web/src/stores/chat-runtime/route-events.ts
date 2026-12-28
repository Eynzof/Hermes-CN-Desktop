import type { GatewayEvent } from "@hermes/protocol";
import {
  extractRouteFromSessionPayload,
  extractRouteFromUpdatedEvent,
  extractRouteMismatch,
} from "@/lib/session-route";
import type { ChatSessionRuntime } from "./types";
import {
  appendNoticeMessage,
  isStreamingStatus,
  resetStream,
  withoutProgressParts,
} from "./parts";
import { rememberSettledTurn, settledTurnIdFor } from "./turn-routing";

export function reduceInterruptedSessionEvent(
  runtime: ChatSessionRuntime,
  event: GatewayEvent,
  payload: Record<string, unknown>,
  now: number,
): ChatSessionRuntime {
  let updated = runtime;
  if (
    event.type === "session.info" &&
    typeof payload.yolo === "boolean" &&
    payload.yolo !== updated.sessionYolo
  ) {
    updated = { ...updated, sessionYolo: payload.yolo, updatedAt: now };
  }
  const routeOutcome =
    event.type === "session.updated"
      ? extractRouteFromUpdatedEvent(payload, updated.route)
      : extractRouteFromSessionPayload(payload);
  if (routeOutcome?.route) {
    updated = { ...updated, route: routeOutcome.route, updatedAt: now };
  }
  return updated;
}

export function reduceSessionInfoEvent(
  runtime: ChatSessionRuntime,
  payload: Record<string, unknown>,
  now: number,
  hasActiveBlockers: (rt: ChatSessionRuntime) => boolean,
  hasActiveAssistantStream: (rt: ChatSessionRuntime) => boolean,
): ChatSessionRuntime {
  const nextYolo = typeof payload.yolo === "boolean" ? payload.yolo : undefined;
  const routeInfo = extractRouteFromSessionPayload(payload);
  let withYolo: ChatSessionRuntime =
    nextYolo !== undefined && nextYolo !== runtime.sessionYolo
      ? { ...runtime, sessionYolo: nextYolo, updatedAt: now }
      : runtime;
  if (routeInfo?.route) {
    withYolo = { ...withYolo, route: routeInfo.route, updatedAt: now };
  }
  if (payload.running === false) {
    if (
      isStreamingStatus(withYolo.streamStatus) &&
      !hasActiveBlockers(withYolo) &&
      !hasActiveAssistantStream(withYolo)
    ) {
      return {
        ...resetStream(withYolo, now),
        streamStatus: "idle",
      };
    }
    return withYolo;
  }
  const startedSeconds =
    typeof payload.turn_started_at === "number" ? payload.turn_started_at : undefined;
  if (!payload.running || !startedSeconds) return withYolo;
  if (withYolo.settledTurn) return withYolo;
  const startedAt = Math.round(startedSeconds * 1000);
  const joined: ChatSessionRuntime = isStreamingStatus(withYolo.streamStatus)
    ? withYolo
    : { ...withYolo, streamStatus: "streaming", updatedAt: now };
  if (joined.turnStartedAt !== undefined && joined.turnStartedAt <= startedAt) return joined;
  return {
    ...joined,
    turnStartedAt: startedAt,
    turnJoinedMidway:
      withYolo.turnFirstTokenAt === undefined && withYolo.turnStartedAt === undefined
        ? true
        : withYolo.turnJoinedMidway,
  };
}

export function reduceSessionUpdatedEvent(
  runtime: ChatSessionRuntime,
  sessionId: string,
  payload: Record<string, unknown>,
  now: number,
): ChatSessionRuntime {
  const outcome = extractRouteFromUpdatedEvent(payload, runtime.route);
  if (!outcome) return runtime;
  let next: ChatSessionRuntime = outcome.route
    ? { ...runtime, route: outcome.route, updatedAt: now }
    : runtime;
  if (outcome.deferredRefused) {
    const target = outcome.deferredRefused.targetModel;
    const activeModel = outcome.route?.model ?? runtime.route?.model;
    const reason = outcome.deferredRefused.reason ? `（${outcome.deferredRefused.reason}）` : "";
    const text = target
      ? `延迟切换模型 ${target} 未生效${reason}，已恢复为 ${activeModel ?? "原模型"}。`
      : `延迟切换模型未生效${reason}。`;
    next = appendNoticeMessage(next, sessionId, now, text, "warning");
  }
  return next;
}

export function reduceRouteMismatchFailureEvent(
  runtime: ChatSessionRuntime,
  event: GatewayEvent,
  payload: Record<string, unknown>,
  now: number,
): ChatSessionRuntime | null {
  const outer = event as { submission_id?: unknown; admission_id?: unknown; client_message_id?: unknown };
  const mismatch = extractRouteMismatch({
    ...payload,
    ...(outer.submission_id !== undefined && payload.submission_id === undefined
      ? { submission_id: outer.submission_id }
      : {}),
    ...(outer.admission_id !== undefined && payload.admission_id === undefined
      ? { admission_id: outer.admission_id }
      : {}),
    ...(outer.client_message_id !== undefined && payload.client_message_id === undefined
      ? { client_message_id: outer.client_message_id }
      : {}),
  });
  if (!mismatch) return null;
  const targetSubId = mismatch.submissionId;
  const cleanedMessages = runtime.messages.filter((message) => {
    if (targetSubId && message.metadata?.clientMessageId === targetSubId) {
      return withoutProgressParts(message.parts).length > 0;
    }
    if (!targetSubId && runtime.activeAssistantId && message.id === runtime.activeAssistantId) {
      return withoutProgressParts(message.parts).length > 0;
    }
    return true;
  });
  return {
    ...runtime,
    route: mismatch.actualRoute,
    messages: cleanedMessages,
    pendingClarifications: [],
    pendingSecrets: [],
    streamStatus: "idle",
    settledTurn: { at: now, turnId: settledTurnIdFor(runtime, event, payload) },
    settledTurnIds: rememberSettledTurn(runtime, settledTurnIdFor(runtime, event, payload)),
    pendingTurnStart: undefined,
    statusMessage: "",
    statusKind: undefined,
    statusUpdatedAt: undefined,
    retryWait: undefined,
    activeAssistantId: undefined,
    interrupted: undefined,
    updatedAt: now,
  };
}
