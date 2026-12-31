import {
  ActiveTurnSnapshot,
  PersistedTurnReceipt,
  SessionSurfaceMode,
  type ActiveTurnSnapshot as ActiveTurnSnapshotType,
  type GatewayEvent,
  type HermesMessagePart,
  type HermesUIMessage,
  type SessionSurfaceMode as SessionSurfaceModeType,
} from "@hermes/protocol";
import type { ActiveStreamCursor, ChatSessionRuntime, HermesToolPart } from "./types";
import { appendToolPart, OPTIMISTIC_ASSISTANT_PROGRESS, textFromParts, withoutProgressParts } from "./parts";
import { envelopeString } from "./turn-routing";

export const TRUNCATED_PREFIX_OMISSION_MARKER =
  "\n\n…（前文部分内容已省略，本轮完成后自动补齐）…\n\n";

export function parseSessionSurfaceMode(raw: unknown): SessionSurfaceModeType | undefined {
  const parsed = SessionSurfaceMode.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

export function upsertToolPartByCallId(
  parts: HermesMessagePart[],
  tool: HermesToolPart,
): HermesMessagePart[] {
  const existingIndex = parts.findIndex(
    (part) => part.type === "tool" && part.toolCallId === tool.toolCallId,
  );
  if (existingIndex === -1) return appendToolPart(parts, tool);
  return parts.map((part, idx) => {
    if (idx !== existingIndex || part.type !== "tool") return part;
    return {
      ...part,
      name: tool.name || part.name,
      input: tool.input !== undefined ? tool.input : part.input,
      state: part.state === "done" || part.state === "error" ? part.state : tool.state,
    };
  });
}

function buildActiveTurnParts(snapshot: ActiveTurnSnapshotType, startedAt: number): HermesMessagePart[] {
  const parts: HermesMessagePart[] = [];
  if (snapshot.text) {
    parts.push({
      type: "text",
      text: snapshot.truncated
        ? `${snapshot.text}${TRUNCATED_PREFIX_OMISSION_MARKER}`
        : snapshot.text,
    });
  } else if (snapshot.truncated) {
    parts.push({ type: "text", text: TRUNCATED_PREFIX_OMISSION_MARKER.trim() });
  }
  for (const tool of snapshot.tools.slice(0, 16)) {
    parts.push({
      type: "tool",
      toolCallId: tool.tool_id,
      name: tool.name,
      state: "running",
      startedAt,
    });
  }
  return parts;
}

/**
 * Install Core's bounded `session.resume.active_turn` snapshot onto the runtime.
 * Warm resumes that are already ahead on the same `(turn_id, attempt, segment)`
 * keep their existing live parts; cold/behind attaches hydrate prefix + active tools.
 */
export function applyActiveTurnSnapshot(
  runtime: ChatSessionRuntime,
  sessionId: string,
  rawActiveTurn: unknown,
  now: number,
): ChatSessionRuntime {
  const parsed = ActiveTurnSnapshot.safeParse(rawActiveTurn);
  if (!parsed.success) return runtime;
  const snap = parsed.data;
  const attempt = snap.attempt || 1;
  const cursor: ActiveStreamCursor = {
    turnId: snap.turn_id,
    segment: snap.segment,
    attempt,
    offset: snap.offset,
    truncated: snap.truncated,
  };

  const existingActive = runtime.activeAssistantId
    ? runtime.messages.find((m) => m.id === runtime.activeAssistantId)
    : undefined;
  const existingByTurn = runtime.messages.find(
    (m) => m.role === "assistant" && m.metadata?.gatewayTurnId === snap.turn_id,
  );
  const target =
    existingByTurn ??
    (existingActive?.status === "streaming" &&
    (!existingActive.metadata?.gatewayTurnId || existingActive.metadata.gatewayTurnId === snap.turn_id)
      ? existingActive
      : undefined);

  const prevCursor = runtime.activeStreamCursor;
  const sameSegment = prevCursor?.turnId === snap.turn_id &&
    prevCursor.attempt === attempt && prevCursor.segment === snap.segment;
  const warmAhead = target && sameSegment && prevCursor.offset >= snap.offset &&
    !prevCursor.truncated && textFromParts(withoutProgressParts(target.parts)).length > 0;

  // A tool-only turn may never have emitted a text delta (and thus has no
  // cursor). The snapshot lists only running calls, not the completed prefix.
  const warmTools = existingByTurn?.status === "streaming" &&
    (!prevCursor || (sameSegment && prevCursor.offset === 0)) &&
    snap.tools.length > 0 && !snap.text && !snap.truncated && snap.offset === 0 &&
    !textFromParts(existingByTurn.parts) &&
    existingByTurn.parts.some(part => part.type === "tool") &&
    existingByTurn.parts.every(part => part.type !== "tool" || part.state !== "running" ||
      snap.tools.some(tool => tool.tool_id === part.toolCallId));

  if ((warmAhead || warmTools) && target) {
    let nextParts = warmTools
      ? target.parts.filter(part => part.type !== "progress" || part.text !== OPTIMISTIC_ASSISTANT_PROGRESS)
      : target.parts;
    for (const tool of snap.tools.slice(0, 16)) {
      nextParts = upsertToolPartByCallId(nextParts, {
        type: "tool",
        toolCallId: tool.tool_id,
        name: tool.name,
        state: "running",
        startedAt: runtime.turnStartedAt ?? now,
      });
    }
    return {
      ...runtime,
      streamStatus: "streaming",
      activeAssistantId: target.id,
      activeStreamCursor: warmAhead ? prevCursor : cursor,
      messages: runtime.messages.map((m) => (m.id === target.id ? { ...m, parts: nextParts } : m)),
      updatedAt: now,
    };
  }

  const startedAt = runtime.turnStartedAt ?? now;
  const hydratedParts = buildActiveTurnParts(snap, startedAt);
  const targetId = target?.id ?? `gateway-assistant-${snap.turn_id}`;

  const nextMessages: HermesUIMessage[] = target
    ? runtime.messages.map((m) => {
        if (m.id !== target.id) return m;
        return {
          ...m,
          status: "streaming",
          parts: hydratedParts.length > 0 ? hydratedParts : m.parts,
          metadata: {
            ...m.metadata,
            gatewayTurnId: snap.turn_id,
            joinedMidway: true,
            ...(snap.admission_id ? { admissionId: snap.admission_id } : {}),
          },
        };
      })
    : [
        ...runtime.messages,
        {
          id: targetId,
          sessionId,
          role: "assistant",
          createdAt: startedAt,
          status: "streaming",
          parts: hydratedParts,
          metadata: {
            gatewayTurnId: snap.turn_id,
            joinedMidway: true,
            ...(snap.admission_id ? { admissionId: snap.admission_id } : {}),
          },
        },
      ];

  return {
    ...runtime,
    streamStatus: "streaming",
    activeAssistantId: targetId,
    activeStreamCursor: cursor,
    turnJoinedMidway: true,
    messages: nextMessages,
    updatedAt: now,
  };
}

export type OffsetDeltaDecision =
  | { action: "legacy" }
  | { action: "drop" }
  | {
      action: "apply";
      text: string;
      resetCurrentSegment: boolean;
      cursor: ActiveStreamCursor;
    };

/**
 * Resolve UTF-16 `offset` / `attempt` / `segment` semantics for `message.delta`
 * per H228 §二 (IM Observer mirroring & retry attempt reset).
 */
export function resolveOffsetAwareDelta(
  runtime: ChatSessionRuntime,
  payload: Record<string, unknown>,
  turnId: string | undefined,
  text: string,
): OffsetDeltaDecision {
  const hasOffset = typeof payload.offset === "number" && Number.isInteger(payload.offset) && payload.offset >= 0;
  const hasAttempt = typeof payload.attempt === "number" && Number.isInteger(payload.attempt) && payload.attempt >= 1;
  const hasSegment = typeof payload.segment === "number" && Number.isInteger(payload.segment) && payload.segment >= 0;

  const existing = runtime.activeStreamCursor;
  if (!hasOffset && !hasAttempt && !hasSegment && !existing) {
    return { action: "legacy" };
  }

  const effectiveTurnId = turnId ?? existing?.turnId ?? "";
  const deltaAttempt = hasAttempt ? (payload.attempt as number) : 1;
  const deltaSegment = hasSegment ? (payload.segment as number) : (existing?.turnId === effectiveTurnId ? existing.segment : 0);
  const deltaOffset = hasOffset ? (payload.offset as number) : undefined;

  if (!existing || (effectiveTurnId && existing.turnId && existing.turnId !== effectiveTurnId)) {
    const startOffset = deltaOffset ?? 0;
    return {
      action: "apply",
      text,
      resetCurrentSegment: false,
      cursor: {
        turnId: effectiveTurnId,
        segment: deltaSegment,
        attempt: deltaAttempt,
        offset: startOffset + text.length,
        truncated: false,
      },
    };
  }

  // Older attempt -> drop stale chunks.
  if (deltaAttempt < existing.attempt) {
    return { action: "drop" };
  }

  // Newer attempt -> discard previous attempt's current-segment text and rebuild from offset 0.
  if (deltaAttempt > existing.attempt) {
    const startOffset = deltaOffset ?? 0;
    return {
      action: "apply",
      text,
      resetCurrentSegment: true,
      cursor: {
        turnId: effectiveTurnId || existing.turnId,
        segment: deltaSegment,
        attempt: deltaAttempt,
        offset: startOffset + text.length,
        truncated: false,
      },
    };
  }

  // Same attempt: compare segment.
  if (deltaSegment < existing.segment) {
    return { action: "drop" };
  }
  if (deltaSegment > existing.segment) {
    const startOffset = deltaOffset ?? 0;
    return {
      action: "apply",
      text,
      resetCurrentSegment: false,
      cursor: {
        turnId: effectiveTurnId || existing.turnId,
        segment: deltaSegment,
        attempt: deltaAttempt,
        offset: startOffset + text.length,
        truncated: false,
      },
    };
  }

  // Same attempt & same segment: enforce UTF-16 offset de-duplication / partial overlap slicing.
  if (deltaOffset !== undefined) {
    const chunkEnd = deltaOffset + text.length;
    if (chunkEnd <= existing.offset) {
      return { action: "drop" };
    }
    const sliceStart = deltaOffset < existing.offset ? existing.offset - deltaOffset : 0;
    const appendText = sliceStart > 0 ? text.slice(sliceStart) : text;
    return {
      action: "apply",
      text: appendText,
      resetCurrentSegment: false,
      cursor: {
        ...existing,
        offset: chunkEnd,
      },
    };
  }

  return {
    action: "apply",
    text,
    resetCurrentSegment: false,
    cursor: {
      ...existing,
      offset: existing.offset + text.length,
    },
  };
}

function findPendingInputIdForAdmission(
  pendingAdmissions: readonly unknown[] | undefined,
  admissionId: string | undefined,
): { inputId?: string; displayText?: string; displayTruncated?: boolean; hidden?: boolean } {
  if (!admissionId || !Array.isArray(pendingAdmissions)) return {};
  for (const raw of pendingAdmissions) {
    if (!raw || typeof raw !== "object") continue;
    const rec = raw as Record<string, unknown>;
    if (rec.admission_id !== admissionId) continue;
    const inputId =
      typeof rec.input_id === "string" && rec.input_id.trim()
        ? rec.input_id.trim()
        : typeof rec.request_id === "string" && rec.request_id.trim()
          ? rec.request_id.trim()
          : undefined;
    const hidden = rec.display_kind === "hidden" || rec.automation === true;
    const displayText =
      typeof rec.display_text === "string"
        ? rec.display_text
        : typeof rec.text === "string"
          ? rec.text
          : undefined;
    return {
      inputId,
      displayText,
      displayTruncated: rec.display_truncated === true,
      hidden,
    };
  }
  return {};
}

/**
 * Reconcile IM user prompt from `message.start` (`display_text`, `display_truncated`)
 * and `session.info.pending` by `admission_id` — guaranteeing zero duplicate user bubbles.
 */
export function reconcileImMessageStartPrompt(
  runtime: ChatSessionRuntime,
  event: GatewayEvent,
  payload: Record<string, unknown>,
  sessionId: string,
  assistantId: string,
  gatewayTurnId: string | undefined,
  now: number,
): ChatSessionRuntime {
  const admissionId =
    envelopeString(event, "admission_id") ??
    (typeof payload.admission_id === "string" && payload.admission_id ? payload.admission_id : undefined);
  const displayKind = typeof payload.display_kind === "string" ? payload.display_kind : undefined;
  if (displayKind === "hidden") return runtime;

  const pendingInfo = findPendingInputIdForAdmission(runtime.pendingAdmissions, admissionId);
  if (pendingInfo.hidden) return runtime;

  const rawDisplayText =
    typeof payload.display_text === "string" && payload.display_text
      ? payload.display_text
      : pendingInfo.displayText;
  if (!rawDisplayText || !rawDisplayText.trim()) return runtime;

  const displayTruncated = payload.display_truncated === true || pendingInfo.displayTruncated === true;
  const inputId = pendingInfo.inputId;

  // Already present by admission_id, input_id, or turn_id? Do not duplicate!
  const alreadyPresent = runtime.messages.some(
    (m) =>
      m.role === "user" &&
      ((admissionId && m.metadata?.admissionId === admissionId) ||
        (inputId && m.metadata?.clientMessageId === inputId) ||
        (gatewayTurnId && m.metadata?.gatewayTurnId === gatewayTurnId)),
  );
  if (alreadyPresent) return runtime;

  const assistantIdx = runtime.messages.findIndex((m) => m.id === assistantId);
  const insertAt = assistantIdx >= 0 ? assistantIdx : runtime.messages.length;
  const userMessage: HermesUIMessage = {
    id: `im-user-${admissionId ?? gatewayTurnId ?? now}`,
    sessionId,
    role: "user",
    createdAt: Math.min(runtime.turnStartedAt ?? now, now),
    status: "complete",
    parts: [{ type: "text", text: displayTruncated ? `${rawDisplayText}…` : rawDisplayText }],
    metadata: {
      ...(admissionId ? { admissionId } : {}),
      ...(gatewayTurnId ? { gatewayTurnId } : {}),
      ...(inputId ? { clientMessageId: inputId } : {}),
    },
  };

  const nextMessages = [...runtime.messages];
  nextMessages.splice(insertAt, 0, userMessage);
  return { ...runtime, messages: nextMessages };
}

/**
 * Bind `message.complete.payload.persisted_turn` row IDs (`user_row_ids` / `user_row_id`
 * and `final_assistant_row_id`) and `submission_id` onto the settled live messages so
 * subsequent REST history refreshes merge deterministically with zero duplicates.
 */
export function applyPersistedTurnReceipt(
  runtime: ChatSessionRuntime,
  event: GatewayEvent,
  payload: Record<string, unknown>,
  assistantId: string,
): ChatSessionRuntime {
  const parsed = PersistedTurnReceipt.safeParse(payload.persisted_turn);
  if (!parsed.success) return runtime;
  const receipt = parsed.data;
  const admissionId =
    envelopeString(event, "admission_id") ??
    (typeof payload.admission_id === "string" && payload.admission_id ? payload.admission_id : undefined);
  const submissionId =
    typeof receipt.submission_id === "string" && receipt.submission_id.trim()
      ? receipt.submission_id.trim()
      : undefined;
  const userRowIds = Array.from(
    new Set(
      [
        ...(Array.isArray(receipt.user_row_ids) ? receipt.user_row_ids : []),
        ...(typeof receipt.user_row_id === "number" ? [receipt.user_row_id] : []),
      ].filter((id): id is number => typeof id === "number" && Number.isFinite(id)),
    ),
  );
  const userRowId = userRowIds[0];
  const finalAssistantRowId =
    typeof receipt.final_assistant_row_id === "number" ? receipt.final_assistant_row_id : undefined;
  const allRowIds = Array.from(
    new Set(
      [
        ...(Array.isArray(receipt.row_ids) ? receipt.row_ids : []),
        ...userRowIds,
        ...(finalAssistantRowId !== undefined ? [finalAssistantRowId] : []),
      ].filter((id): id is number => typeof id === "number" && Number.isFinite(id)),
    ),
  );

  if (allRowIds.length === 0 && !submissionId) {
    return runtime;
  }

  const assistantIdx = runtime.messages.findIndex((m) => m.id === assistantId);
  const assistantTurnId =
    assistantIdx >= 0 ? runtime.messages[assistantIdx]?.metadata?.gatewayTurnId : undefined;

  let targetUserIdx = -1;
  if (userRowId !== undefined || submissionId || allRowIds.length > 0) {
    targetUserIdx = runtime.messages.findIndex(
      (m) =>
        m.role === "user" &&
        ((admissionId && m.metadata?.admissionId === admissionId) ||
          (submissionId && m.metadata?.clientMessageId === submissionId) ||
          (assistantTurnId && m.metadata?.gatewayTurnId === assistantTurnId)),
    );
    if (targetUserIdx === -1 && assistantIdx > 0 && runtime.messages[assistantIdx - 1]?.role === "user") {
      targetUserIdx = assistantIdx - 1;
    }
  }

  const mergeRowIds = (prev: readonly number[] | undefined, incoming: readonly number[]): number[] =>
    Array.from(new Set([...(prev ?? []), ...incoming]));

  let changed = false;
  const messages = runtime.messages.map((message, index) => {
    if (index === assistantIdx && (finalAssistantRowId !== undefined || allRowIds.length > 0)) {
      changed = true;
      return {
        ...message,
        metadata: {
          ...message.metadata,
          ...(finalAssistantRowId !== undefined ? { persistedId: finalAssistantRowId } : {}),
          ...(allRowIds.length > 0
            ? { persistedRowIds: mergeRowIds(message.metadata?.persistedRowIds, allRowIds) }
            : {}),
          ...(admissionId && !message.metadata?.admissionId ? { admissionId } : {}),
        },
      };
    }
    if (index === targetUserIdx && (userRowId !== undefined || submissionId || (assistantIdx === -1 && allRowIds.length > 0))) {
      changed = true;
      const userAttachedRowIds = assistantIdx === -1 ? allRowIds : userRowIds;
      return {
        ...message,
        metadata: {
          ...message.metadata,
          ...(userRowId !== undefined ? { persistedId: userRowId } : {}),
          ...(userAttachedRowIds.length > 0
            ? { persistedRowIds: mergeRowIds(message.metadata?.persistedRowIds, userAttachedRowIds) }
            : {}),
          ...(submissionId && !message.metadata?.clientMessageId ? { clientMessageId: submissionId } : {}),
        },
      };
    }
    return message;
  });

  return changed ? { ...runtime, messages } : runtime;
}
