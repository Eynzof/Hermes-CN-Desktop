import type { MoaTurnMetadata, MoaTurnSlotState } from "@hermes/protocol";
import { formatMoaReferencePosition, parseMoaSlotLabel } from "@/lib/moa-display";
import { activeAssistantId, updateActiveAssistant, upsertProgressPart } from "./parts";
import type { ChatSessionRuntime } from "./types";

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function finiteNonNegNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function parseAggregatorPayload(payload: Record<string, any>): {
  aggregator?: string;
  aggregatorProvider?: string;
  aggregatorModel?: string;
  aggregatorReasoningEffort?: string | null;
} {
  const raw = payload.aggregator;
  const explicitProvider = nonEmptyString(payload.aggregator_provider);
  const explicitModel = nonEmptyString(payload.aggregator_model);
  if (raw && typeof raw === "object") {
    const provider = nonEmptyString(raw.provider) ?? explicitProvider;
    const model = nonEmptyString(raw.model) ?? explicitModel;
    const label = provider && model ? `${provider}:${model}` : model || provider;
    const effort =
      raw.reasoning_effort === null
        ? null
        : nonEmptyString(raw.reasoning_effort);
    return {
      aggregator: label,
      aggregatorProvider: provider,
      aggregatorModel: model,
      ...(effort !== undefined ? { aggregatorReasoningEffort: effort } : {}),
    };
  }
  const aggStr = nonEmptyString(raw);
  if (aggStr || explicitProvider || explicitModel) {
    const parsed = parseMoaSlotLabel(aggStr, explicitProvider, explicitModel);
    return {
      aggregator: aggStr || (parsed.provider && parsed.model ? `${parsed.provider}:${parsed.model}` : parsed.model),
      aggregatorProvider: parsed.provider || undefined,
      aggregatorModel: parsed.model || undefined,
    };
  }
  return {};
}

function normalizeSlotStatus(value: unknown): MoaTurnSlotState["status"] {
  if (value === "pending" || value === "running" || value === "ok" || value === "failed" || value === "skipped") {
    return value;
  }
  return "ok";
}

function mergeMoaMetadata(
  existing: MoaTurnMetadata | undefined,
  patch: Partial<MoaTurnMetadata>,
): MoaTurnMetadata {
  return {
    ...(existing ?? {}),
    ...patch,
  };
}

function upsertSlot(
  slots: readonly MoaTurnSlotState[] | undefined,
  incoming: MoaTurnSlotState,
): MoaTurnSlotState[] {
  const list = [...(slots ?? [])];
  const byIndex = list.findIndex((item) => item.index === incoming.index);
  const byLabel =
    byIndex === -1 && incoming.label
      ? list.findIndex((item) => item.label === incoming.label)
      : -1;
  const targetIndex = byIndex !== -1 ? byIndex : byLabel;
  if (targetIndex !== -1) {
    list[targetIndex] = { ...list[targetIndex]!, ...incoming };
  } else {
    list.push(incoming);
  }
  list.sort((a, b) => a.index - b.index);
  return list;
}

export function reduceMoaStartedEvent(
  runtime: ChatSessionRuntime,
  payload: Record<string, any>,
  sessionId: string,
  now: number,
): ChatSessionRuntime {
  const preset = nonEmptyString(payload.preset);
  const fanout = nonEmptyString(payload.fanout);
  const agg = parseAggregatorPayload(payload);
  const rawRefs = Array.isArray(payload.references) ? payload.references : [];
  const slots: MoaTurnSlotState[] = rawRefs.map((ref: any, idx: number) => {
    const index =
      typeof ref?.index === "number" && Number.isFinite(ref.index) && ref.index >= 1
        ? Math.floor(ref.index)
        : idx + 1;
    const provider = nonEmptyString(ref?.provider);
    const model = nonEmptyString(ref?.model);
    const label =
      nonEmptyString(ref?.label) ||
      (provider && model ? `${provider}:${model}` : model || provider || `reference-${index}`);
    const parsed = parseMoaSlotLabel(label, provider, model);
    const effort =
      ref?.reasoning_effort === null
        ? null
        : nonEmptyString(ref?.reasoning_effort);
    return {
      index,
      label,
      ...(parsed.provider ? { provider: parsed.provider } : {}),
      ...(parsed.model ? { model: parsed.model } : {}),
      ...(effort !== undefined ? { reasoning_effort: effort } : {}),
      status: "running",
    };
  });
  const refsTotal = slots.length > 0 ? slots.length : finiteNonNegNumber(payload.refs_total);
  const progressLabel =
    refsTotal && refsTotal > 0 ? `并行参考中 (0/${refsTotal})` : "并行参考中…";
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
      metadata: {
        ...message.metadata,
        moa: mergeMoaMetadata(message.metadata?.moa, {
          ...(preset ? { preset } : {}),
          ...(fanout ? { fanout } : {}),
          ...agg,
          phase: "references",
          refsDone: 0,
          ...(refsTotal !== undefined ? { refsTotal } : {}),
          startedAt: message.metadata?.moa?.startedAt ?? runtime.turnStartedAt ?? now,
          ...(slots.length > 0 ? { slots } : {}),
        }),
      },
      parts: upsertProgressPart(message.parts, progressLabel),
    }),
  );
}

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
    (message) => {
      const prevMoa = message.metadata?.moa;
      let nextSlots = prevMoa?.slots;
      if (label && prevMoa?.slots?.length) {
        const parsed = parseMoaSlotLabel(label);
        nextSlots = prevMoa.slots.map((slot) => {
          if (slot.status === "ok" || slot.status === "failed" || slot.status === "skipped") {
            return slot;
          }
          if (slot.label === label || (parsed.model && slot.model === parsed.model)) {
            return { ...slot, status: "ok" as const };
          }
          return slot;
        });
      }
      return {
        ...message,
        status: "streaming",
        metadata: {
          ...message.metadata,
          moa: mergeMoaMetadata(prevMoa, {
            phase: "references",
            ...(refsDone !== undefined ? { refsDone } : {}),
            ...(refsTotal !== undefined ? { refsTotal } : {}),
            startedAt: prevMoa?.startedAt ?? runtime.turnStartedAt ?? now,
            ...(nextSlots ? { slots: nextSlots } : {}),
          }),
        },
        parts: upsertProgressPart(message.parts, progressLabel),
      };
    },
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
  const agg = parseAggregatorPayload(payload);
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
    const baseRuntime: ChatSessionRuntime = {
      ...runtime,
      streamStatus: "streaming",
      turnStartedAt: runtime.turnStartedAt ?? now,
      statusMessage,
      statusKind: "moa_aggregating",
      statusUpdatedAt: now,
      updatedAt: now,
    };
    if (!runtime.activeAssistantId) return baseRuntime;
    return updateActiveAssistant(baseRuntime, sessionId, now, (message) => ({
      ...message,
      metadata: {
        ...message.metadata,
        moa: mergeMoaMetadata(message.metadata?.moa, {
          ...agg,
          phase: "aggregating",
          ...(refsDone !== undefined ? { refsDone } : {}),
          ...(refsTotal !== undefined ? { refsTotal } : {}),
        }),
      },
    }));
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
        metadata: {
          ...message.metadata,
          moa: mergeMoaMetadata(message.metadata?.moa, {
            ...agg,
            phase: "references",
            ...(refsDone !== undefined ? { refsDone } : {}),
            ...(refsTotal !== undefined ? { refsTotal } : {}),
            startedAt: message.metadata?.moa?.startedAt ?? runtime.turnStartedAt ?? now,
          }),
        },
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
  const provider = nonEmptyString(payload.provider);
  const model = nonEmptyString(payload.model);
  const reasoningEffort =
    payload.reasoning_effort === null
      ? null
      : nonEmptyString(payload.reasoning_effort);
  const durationMs = finiteNonNegNumber(payload.duration_ms);
  const outputTokens = finiteNonNegNumber(payload.output_tokens);
  const status = nonEmptyString(payload.status);
  const error = nonEmptyString(payload.error);
  if (!label && !text && !error) return runtime;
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
    (message) => {
      const prevMoa = message.metadata?.moa;
      const resolvedLabel = label || (provider && model ? `${provider}:${model}` : model || "reference");
      const parsed = parseMoaSlotLabel(resolvedLabel, provider, model);
      const existingRefsCount = message.parts.filter((part) => part.type === "moa_reference").length;
      const slotIndex =
        typeof index === "number" && Number.isFinite(index)
          ? Math.max(1, Math.floor(index))
          : existingRefsCount + 1;
      const nextSlots = upsertSlot(prevMoa?.slots, {
        index: slotIndex,
        label: resolvedLabel,
        ...(parsed.provider ? { provider: parsed.provider } : {}),
        ...(parsed.model ? { model: parsed.model } : {}),
        ...(reasoningEffort !== undefined ? { reasoning_effort: reasoningEffort } : {}),
        status: normalizeSlotStatus(status),
        ...(durationMs !== undefined ? { duration_ms: durationMs } : {}),
        ...(outputTokens !== undefined ? { output_tokens: outputTokens } : {}),
        ...(error ? { error } : {}),
      });
      const doneCount = nextSlots.filter(
        (slot) => slot.status === "ok" || slot.status === "failed" || slot.status === "skipped",
      ).length;
      const totalCount =
        typeof count === "number" && Number.isFinite(count) && count > 0
          ? Math.max(Math.floor(count), nextSlots.length)
          : prevMoa?.refsTotal !== undefined
            ? Math.max(prevMoa.refsTotal, nextSlots.length)
            : nextSlots.length;
      return {
        ...message,
        status: "streaming",
        metadata: {
          ...message.metadata,
          moa: mergeMoaMetadata(prevMoa, {
            phase: prevMoa?.phase ?? "references",
            refsDone: Math.max(prevMoa?.refsDone ?? 0, doneCount),
            refsTotal: totalCount,
            startedAt: prevMoa?.startedAt ?? runtime.turnStartedAt ?? now,
            slots: nextSlots,
          }),
        },
        parts: [
          ...message.parts,
          {
            type: "moa_reference",
            label: resolvedLabel,
            text,
            index,
            count,
            ...(provider !== undefined ? { provider } : {}),
            ...(model !== undefined ? { model } : {}),
            ...(reasoningEffort !== undefined ? { reasoning_effort: reasoningEffort } : {}),
            ...(durationMs !== undefined ? { duration_ms: durationMs } : {}),
            ...(outputTokens !== undefined ? { output_tokens: outputTokens } : {}),
            ...(status !== undefined ? { status } : {}),
            ...(error !== undefined ? { error } : {}),
          },
        ],
      };
    },
  );
}

export function reduceMoaAggregatingEvent(
  runtime: ChatSessionRuntime,
  payload: Record<string, any>,
  sessionId: string,
  now: number,
): ChatSessionRuntime {
  const aggregator = typeof payload.aggregator === "string" ? payload.aggregator : "";
  const agg = parseAggregatorPayload(payload);
  const refCount = finiteNonNegNumber(payload.ref_count);
  const baseRuntime: ChatSessionRuntime = {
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
  if (!runtime.activeAssistantId) return baseRuntime;
  return updateActiveAssistant(baseRuntime, sessionId, now, (message) => ({
    ...message,
    metadata: {
      ...message.metadata,
      moa: mergeMoaMetadata(message.metadata?.moa, {
        ...agg,
        phase: "aggregating",
        ...(refCount !== undefined ? { refsTotal: Math.max(refCount, message.metadata?.moa?.refsTotal ?? 0) } : {}),
      }),
    },
  }));
}

export function settleMoaMetadataOnOutput(
  moa: MoaTurnMetadata | undefined,
  now: number,
): MoaTurnMetadata | undefined {
  if (!moa || moa.phase === "done") return moa;
  return {
    ...moa,
    phase: "done",
    completedAt: moa.completedAt ?? now,
  };
}
