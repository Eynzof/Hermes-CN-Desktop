import { joinRunningTurn } from "./resume-turn";
import { applyActiveTurnSnapshot, parseSessionSurfaceMode } from "./live-im-turn";
import type { GatewayEvent, SessionSwarmMode } from "@hermes/protocol";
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
  payload: Record<string, unknown>,
  now: number,
): ChatSessionRuntime {
  const route = extractRouteFromUpdatedEvent(payload, runtime.route)?.route;
  return route ? { ...runtime, route, updatedAt: now } : runtime;
}

function parseSessionSwarmMode(value: unknown): SessionSwarmMode | undefined {
  return value === "off" || value === "swarm" || value === "zerg" ? value : undefined;
}

export function reduceSessionInfoEvent(
  runtime: ChatSessionRuntime,
  sessionId: string,
  payload: Record<string, unknown>,
  now: number,
  hasActiveBlockers: (rt: ChatSessionRuntime) => boolean,
  hasActiveAssistantStream: (rt: ChatSessionRuntime) => boolean,
): ChatSessionRuntime {
  const nextYolo = typeof payload.yolo === "boolean" ? payload.yolo : undefined;
  const nextSwarmMode = parseSessionSwarmMode(payload.swarm_mode);
  const nextSurfaceMode = parseSessionSurfaceMode(payload.session_surface_mode);
  const routeInfo = extractRouteFromSessionPayload(payload);
  let withYolo: ChatSessionRuntime =
    nextYolo !== undefined && nextYolo !== runtime.sessionYolo
      ? { ...runtime, sessionYolo: nextYolo, updatedAt: now }
      : runtime;
  if (nextSwarmMode !== undefined && nextSwarmMode !== withYolo.sessionSwarmMode) {
    withYolo = { ...withYolo, sessionSwarmMode: nextSwarmMode, updatedAt: now };
  }
  if (nextSurfaceMode && nextSurfaceMode !== withYolo.sessionSurfaceMode) {
    withYolo = { ...withYolo, sessionSurfaceMode: nextSurfaceMode, updatedAt: now };
  }
  if (routeInfo?.route) {
    withYolo = { ...withYolo, route: routeInfo.route, updatedAt: now };
  }
  if (typeof payload.queue_held === "boolean" || Array.isArray(payload.pending)) {
    withYolo = { ...withYolo,
      ...(typeof payload.queue_held === "boolean" ? { queueHeld: payload.queue_held } : {}),
      ...(Array.isArray(payload.pending) ? { pendingAdmissions: payload.pending } : {}),
    };
  }
  const joined = joinRunningTurn(withYolo, sessionId, payload, now);
  const withActiveTurn = payload.active_turn
    ? applyActiveTurnSnapshot(joined, sessionId, payload.active_turn, now)
    : joined;
  if (withActiveTurn !== withYolo) return withActiveTurn;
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
  return withYolo;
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
