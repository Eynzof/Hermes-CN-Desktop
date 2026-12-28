import type { GatewayEvent, HermesUIMessage } from "@hermes/protocol";
import { activeAdmissions, asGeneration, runningTurnStartedAt } from "@/lib/gateway-reconnect";
import { isStreamingStatus, OPTIMISTIC_ASSISTANT_PROGRESS } from "./parts";
import type { ChatSessionRuntime } from "./types";
import { envelopeString, eventTurnId } from "./turn-routing";

/** Core may know that a turn is running without knowing when it started.
 * Treat the timestamp strictly as timing data. Never replace a live reply
 * with a snapshot, which normally omits all messages. */
export function joinRunningTurn(
  runtime: ChatSessionRuntime, sessionId: string, payload: Record<string, unknown>, now: number,
): ChatSessionRuntime {
  const snapshot = { ...payload, session_id: sessionId };
  const entries = activeAdmissions(snapshot, runtime.ownerProfile);
  if (payload.running !== true && !entries.length) return runtime;
  const active = runtime.messages.find(message => message.id === runtime.activeAssistantId);
  const meta = active?.metadata;
  const matching = entries.find(entry => (
    (entry.admissionId && entry.admissionId === meta?.admissionId) ||
    (entry.inputId && entry.inputId === meta?.clientMessageId)
  ));
  const pending = matching ?? entries.find(entry => entry.status === "started") ?? entries[0];
  const executionGeneration = pending?.generation ?? asGeneration(payload.execution_generation);
  const authorityEpoch = asGeneration(payload.authority_epoch);
  const current = isStreamingStatus(runtime.streamStatus);
  if (current && ((meta?.admissionId && pending?.admissionId && pending.admissionId !== meta.admissionId) ||
      (runtime.executionGeneration != null && executionGeneration != null && executionGeneration < runtime.executionGeneration))) {
    return runtime;
  }
  if (runtime.settledTurn || runtime.interrupted) {
    const known = pending?.admissionId && runtime.messages.some(m => m.metadata?.admissionId === pending.admissionId);
    if (known || !pending || !executionGeneration ||
        (runtime.executionGeneration != null && executionGeneration <= runtime.executionGeneration)) return runtime;
  }
  const seconds = runningTurnStartedAt(snapshot);
  const startedAt = runtime.turnStartedAt ?? (seconds == null ? undefined : Math.round(seconds * 1000));
  const joined: ChatSessionRuntime = {
    ...runtime,
    streamStatus: "streaming",
    turnStartedAt: startedAt,
    turnJoinedMidway: current && runtime.turnStartedAt != null ? runtime.turnJoinedMidway : true,
    executionGeneration: executionGeneration ?? runtime.executionGeneration,
    authorityEpoch: authorityEpoch ?? runtime.authorityEpoch,
    ...(runtime.streamStatus === "connecting" || !current
      ? { statusMessage: "", statusKind: undefined, statusUpdatedAt: undefined } : {}),
    updatedAt: now,
  };
  if (active) {
    // A warm resume must keep the identical message objects, including all
    // text and tool parts already reduced from the stream.
    if (!pending || meta?.admissionId || (meta?.clientMessageId && !matching)) return joined;
  } else if (seconds && !pending) {
    return joined; // Legacy timed resume projects its first row with the first delta.
  }

  // A cold canonical attach can precede both REST persistence and the first
  // delta. Use input identity to join the durable row once it arrives.
  const createdAt = startedAt ?? now;
  const identity = pending?.admissionId ?? pending?.inputId ?? String(now);
  const messages: HermesUIMessage[] = [...runtime.messages];
  const at = active ? messages.indexOf(active) : messages.length;
  const prior = messages[at - 1];
  if (pending?.text?.trim() && (!active || (runtime.turnJoinedMidway && prior?.role !== "user")) &&
      !messages.some(m => m.role === "user" && m.metadata?.clientMessageId === pending.inputId)) {
    messages.splice(at, 0, {
      id: "resumed-user-" + identity, sessionId, role: "user", status: "complete", createdAt,
      parts: [{ type: "text", text: pending.text }],
      metadata: { clientMessageId: pending.inputId, admissionId: pending.admissionId },
    });
  }
  if (active) {
    if (pending?.admissionId && !meta?.admissionId) {
      messages[messages.indexOf(active)] = { ...active, metadata: { ...meta, admissionId: pending.admissionId } };
    }
    return { ...joined, messages };
  }
  const id = "resumed-assistant-" + identity;
  messages.push({
    id, sessionId, role: "assistant", status: "streaming", createdAt,
    parts: [{ type: "progress", text: OPTIMISTIC_ASSISTANT_PROGRESS }],
    metadata: {
      joinedMidway: true, admissionId: pending?.admissionId, clientMessageId: pending?.inputId,
      promptQueued: pending?.status === "queued",
    },
  });
  return { ...joined, messages, activeAssistantId: id, interrupted: undefined, settledTurn: undefined };
}

/** Progress is incidental to an existing turn. It cannot create one. */
export function matchesActiveProgress(
  runtime: ChatSessionRuntime, event: GatewayEvent, payload: Record<string, unknown>,
): boolean {
  if (!isStreamingStatus(runtime.streamStatus) || runtime.interrupted || runtime.settledTurn) return false;
  const active = runtime.messages.find(message => message.id === runtime.activeAssistantId);
  if (!active || active.status !== "streaming") return false;
  const frame = event as Record<string, unknown>;
  const meta = active.metadata;
  const turn = eventTurnId(event, payload);
  const outerAdmission = envelopeString(event, "admission_id");
  const admission = outerAdmission ?? payload.admission_id;
  if (outerAdmission && payload.admission_id && outerAdmission !== payload.admission_id) return false;
  const gen = asGeneration(frame.execution_generation ?? payload.execution_generation);
  const epoch = asGeneration(frame.authority_epoch ?? payload.authority_epoch);
  if ((turn && meta?.gatewayTurnId && turn !== meta.gatewayTurnId) ||
      (admission && meta?.admissionId && admission !== meta.admissionId) ||
      (gen != null && runtime.executionGeneration != null && gen !== runtime.executionGeneration) ||
      (epoch != null && runtime.authorityEpoch != null && epoch !== runtime.authorityEpoch)) return false;
  if (meta?.admissionId) return admission === meta.admissionId || Boolean(turn && turn === meta.gatewayTurnId);
  if (admission || turn || gen != null) {
    return Boolean((turn && turn === meta?.gatewayTurnId) || (gen != null && gen === runtime.executionGeneration));
  }
  return true; // Legacy streams have no identity fields.
}
