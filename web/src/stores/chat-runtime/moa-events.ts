import { formatMoaReferencePosition } from "@/lib/moa-display";
import { activeAssistantId, updateActiveAssistant, upsertProgressPart } from "./parts";
import type { ChatSessionRuntime } from "./types";

export function reduceMoaProgressEvent(
  runtime: ChatSessionRuntime,
  payload: Record<string, any>,
  sessionId: string,
  now: number,
): ChatSessionRuntime {
  const label = typeof payload.label === "string" ? payload.label.trim() : "";
  const refsDone =
    typeof payload.refs_done === "number" && Number.isFinite(payload.refs_done)
      ? Math.max(0, Math.floor(payload.refs_done))
      : undefined;
  const refsTotal =
    typeof payload.refs_total === "number" && Number.isFinite(payload.refs_total)
      ? Math.max(0, Math.floor(payload.refs_total))
      : undefined;
  if (refsDone === undefined && refsTotal === undefined && !label) return runtime;
  const counter =
    refsTotal !== undefined && refsTotal > 0 && refsDone !== undefined
      ? ` (${Math.min(refsDone, refsTotal)}/${refsTotal})`
      : "";
  const progressLabel = counter
    ? label
      ? `并行参考中${counter} · ${label}`
      : `并行参考中${counter}`
    : label
      ? `并行参考中 · ${label}`
      : "并行参考中…";
  const id = activeAssistantId(runtime, now);
  return updateActiveAssistant(
    {
      ...runtime,
      streamStatus: "streaming",
      activeAssistantId: id,
      turnStartedAt: runtime.turnStartedAt ?? now,
      statusMessage: progressLabel,
      statusKind: "moa_progress",
      statusUpdatedAt: now,
      updatedAt: now,
    },
    sessionId,
    now,
    (message) => ({
      ...message,
      status: "streaming",
      parts: upsertProgressPart(message.parts, progressLabel),
    }),
  );
}

export function reduceMoaPhaseEvent(
  runtime: ChatSessionRuntime,
  payload: Record<string, any>,
  sessionId: string,
  now: number,
): ChatSessionRuntime {
  const phase = typeof payload.phase === "string" ? payload.phase.trim().toLowerCase() : "";
  if (!phase) return runtime;
  const aggregator = typeof payload.aggregator === "string" ? payload.aggregator.trim() : "";
  const refsDone =
    typeof payload.refs_done === "number" && Number.isFinite(payload.refs_done)
      ? Math.max(0, Math.floor(payload.refs_done))
      : undefined;
  const refsTotal =
    typeof payload.refs_total === "number" && Number.isFinite(payload.refs_total)
      ? Math.max(0, Math.floor(payload.refs_total))
      : undefined;
  if (phase === "aggregator" || phase === "aggregating") {
    const statusMessage = aggregator
      ? `汇总模型 ${aggregator} 正在综合参考意见…`
      : "正在综合参考意见…";
    return {
      ...runtime,
      streamStatus: "streaming",
      turnStartedAt: runtime.turnStartedAt ?? now,
      statusMessage,
      statusKind: "moa_aggregating",
      statusUpdatedAt: now,
      updatedAt: now,
    };
  }
  if (phase === "references" || phase === "reference" || phase === "fanout") {
    const statusMessage =
      refsTotal !== undefined && refsTotal > 0
        ? `并行参考中 (${Math.min(refsDone ?? 0, refsTotal)}/${refsTotal})`
        : "并行参考中…";
    const id = activeAssistantId(runtime, now);
    return updateActiveAssistant(
      {
        ...runtime,
        streamStatus: "streaming",
        activeAssistantId: id,
        turnStartedAt: runtime.turnStartedAt ?? now,
        statusMessage,
        statusKind: "moa_progress",
        statusUpdatedAt: now,
        updatedAt: now,
      },
      sessionId,
      now,
      (message) => ({
        ...message,
        status: "streaming",
        parts: upsertProgressPart(message.parts, statusMessage),
      }),
    );
  }
  return {
    ...runtime,
    streamStatus: "streaming",
    turnStartedAt: runtime.turnStartedAt ?? now,
    statusMessage: "MoA 协作处理中…",
    statusKind: "moa_progress",
    statusUpdatedAt: now,
    updatedAt: now,
  };
}

export function reduceMoaReferenceEvent(
  runtime: ChatSessionRuntime,
  payload: Record<string, any>,
  sessionId: string,
  now: number,
): ChatSessionRuntime {
  const label = typeof payload.label === "string" ? payload.label : "";
  const text = typeof payload.text === "string" ? payload.text : "";
  const index = typeof payload.index === "number" ? payload.index : undefined;
  const count = typeof payload.count === "number" ? payload.count : undefined;
  if (!label && !text) return runtime;
  const id = activeAssistantId(runtime, now);
  const position = formatMoaReferencePosition(index, count);
  const progressLabel = `参考模型 ${label || "?"} 已完成${position}…`;
  return updateActiveAssistant(
    {
      ...runtime,
      streamStatus: "streaming",
      activeAssistantId: id,
      turnStartedAt: runtime.turnStartedAt ?? now,
      statusMessage: progressLabel,
      statusKind: "moa_reference",
      statusUpdatedAt: now,
      updatedAt: now,
    },
    sessionId,
    now,
    (message) => ({
      ...message,
      status: "streaming",
      parts: [
        ...message.parts,
        { type: "moa_reference", label: label || "reference", text, index, count },
      ],
    }),
  );
}

export function reduceMoaAggregatingEvent(
  runtime: ChatSessionRuntime,
  payload: Record<string, any>,
  now: number,
): ChatSessionRuntime {
  const aggregator = typeof payload.aggregator === "string" ? payload.aggregator : "";
  return {
    ...runtime,
    streamStatus: "streaming",
    turnStartedAt: runtime.turnStartedAt ?? now,
    statusMessage: aggregator
      ? `汇总模型 ${aggregator} 正在综合参考意见…`
      : "正在综合参考意见…",
    statusKind: "moa_aggregating",
    statusUpdatedAt: now,
    updatedAt: now,
  };
}
