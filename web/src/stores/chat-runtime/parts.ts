import type {
  GatewayEvent,
  GatewayMessageUsageT,
  HermesMessageMetadata,
  HermesMessagePart,
  HermesNoticeAction,
  HermesUIMessage,
} from "@hermes/protocol";
import type { ChatNoticeAction } from "@/components/chat/chat-types";
import { dedupeImageParts, imagePartFromSource } from "@/lib/message-images";
import { presentError } from "@/lib/error-presentation";
import { localizeProviderWaitNotice, normalizeReasoningText } from "@/lib/reasoning-filter";
import { normalizeReasoningEffortDisplay, reasoningEffortShortLabel } from "@/lib/reasoning-effort";
import { localizeKnownCoreBoundaryText } from "@/components/chat/adapter/system-boundary";
import { parseExecutedRoute, parseFallbackFrom } from "@/lib/session-route";
import { parseToolResultRecord, toolResultError } from "@/lib/tool-result";
import type { ChatSessionRuntime, HermesToolPart, StreamStatus } from "./types";

export const GENERIC_TURN_FAILURE_TEXT =
  "模型调用失败。常见原因是 API Key 失效、没有这个模型的权限，或者网络连不上服务商。请到“模型”页检查后重试。";

export const PROVIDER_STATUS_KINDS = new Set([
  "provider_wait",
  "provider_retry",
  "provider_stalled",
  "tool_generating",
  "moa_progress",
  "moa_reference",
  "moa_aggregating",
]);

export const MOA_STATUS_KINDS = new Set([
  "moa_progress",
  "moa_reference",
  "moa_aggregating",
]);

export const OPTIMISTIC_ASSISTANT_PROGRESS = "正在唤醒 Hermes…";

export function assistantClientId(now: number): string {
  return `live-assistant-${now}`;
}

export function userClientId(now: number): string {
  return `live-user-${now}`;
}

export function systemClientId(now: number): string {
  return `live-system-${now}`;
}

export function payloadOf(event: GatewayEvent): Record<string, any> {
  return event.payload && typeof event.payload === "object"
    ? (event.payload as Record<string, any>)
    : {};
}

export function pickErrorText(
  payload: Record<string, any>,
  fallback = GENERIC_TURN_FAILURE_TEXT,
): string {
  for (const key of ["error", "message", "warning", "detail"] as const) {
    const value = payload[key];
    if (typeof value === "string" && value.trim().length > 0) return value.trim();
  }
  return fallback;
}

export function resetStream(runtime: ChatSessionRuntime, now: number): ChatSessionRuntime {
  return {
    ...runtime,
    pendingClarifications: [],
    pendingSecrets: [],
    statusMessage: "",
    statusKind: undefined,
    statusUpdatedAt: undefined,
    retryWait: undefined,
    activeAssistantId: undefined,
    activeStreamCursor: undefined,
    pendingTurnStart: undefined,
    turnStartedAt: undefined,
    turnFirstTokenAt: undefined,
    turnJoinedMidway: undefined,
    updatedAt: now,
  };
}

export function isProviderStatusKind(kind: string | undefined): boolean {
  return kind !== undefined && PROVIDER_STATUS_KINDS.has(kind);
}

export function isMoaStatusKind(kind: string | undefined): boolean {
  return kind !== undefined && MOA_STATUS_KINDS.has(kind);
}

export function clearProviderStatus(runtime: ChatSessionRuntime): ChatSessionRuntime {
  if (!isProviderStatusKind(runtime.statusKind) && runtime.retryWait === undefined) return runtime;
  return {
    ...runtime,
    ...(isProviderStatusKind(runtime.statusKind)
      ? {
          statusMessage: "",
          statusKind: undefined,
          statusUpdatedAt: undefined,
        }
      : {}),
    retryWait: undefined,
  };
}

export function sessionIdFor(runtime: ChatSessionRuntime, event: GatewayEvent): string {
  return event.session_id ?? runtime.messages[0]?.sessionId ?? "";
}

export function isStreamingStatus(status: StreamStatus): boolean {
  return status === "streaming" || status === "connecting";
}

export function textFromParts(parts: HermesMessagePart[]): string {
  return parts
    .filter((part): part is Extract<HermesMessagePart, { type: "text" }> => part.type === "text")
    .map((part) => part.text)
    .join("");
}

export function reasoningFromParts(parts: HermesMessagePart[]): string {
  return parts
    .filter((part): part is Extract<HermesMessagePart, { type: "reasoning" }> => part.type === "reasoning")
    .map((part) => part.text)
    .join("");
}

export function looseComparableText(value: string | undefined): string {
  return (value ?? "")
    .replace(/\s+/g, "")
    .replace(/[*_`~]/g, "")
    .replace(/[，。！？、：；,.!?:;"'“”‘’（）()[\]{}<>《》\-—–]/g, "")
    .toLowerCase();
}

export function withoutProgressParts(parts: HermesMessagePart[]): HermesMessagePart[] {
  return parts.filter((part) => part.type !== "progress");
}

export function imagePartsFromPayload(payload: Record<string, any>): HermesMessagePart[] {
  const sources = Array.isArray(payload.images)
    ? payload.images
    : payload.image !== undefined
      ? [payload.image]
      : payload.image_url !== undefined
        ? [payload.image_url]
        : [];

  return dedupeImageParts(
    sources.flatMap((source: unknown, index: number) => {
      const part = imagePartFromSource(source, `image-${index + 1}`);
      return part ? [part] : [];
    }),
  );
}

export function appendImageParts(
  parts: HermesMessagePart[],
  images: HermesMessagePart[],
): HermesMessagePart[] {
  if (!images.length) return parts;
  const progressIndex = parts.findIndex((part) => part.type === "progress");
  const base =
    progressIndex === -1
      ? parts
      : [...parts.slice(0, progressIndex), ...parts.slice(progressIndex + 1)];
  const currentImages = base.filter(
    (part): part is Extract<HermesMessagePart, { type: "image" }> => part.type === "image",
  );
  const nextImages = dedupeImageParts([
    ...currentImages,
    ...images.filter(
      (part): part is Extract<HermesMessagePart, { type: "image" }> => part.type === "image",
    ),
  ]);
  const imageKeys = new Set(
    nextImages.map((part) => part.url || part.path || part.name || part.alt).filter(Boolean),
  );
  const withoutDuplicateImages = base.filter((part) => {
    if (part.type !== "image") return true;
    const key = part.url || part.path || part.name || part.alt;
    return !key || !imageKeys.has(key);
  });
  const merged = [...withoutDuplicateImages, ...nextImages];
  return progressIndex === -1
    ? merged
    : [...merged.slice(0, progressIndex), parts[progressIndex]!, ...merged.slice(progressIndex)];
}

export function terminateRunningTools(parts: HermesMessagePart[]): HermesMessagePart[] {
  let changed = false;
  const next = parts.map((part) => {
    if (part.type === "tool" && part.state === "running") {
      changed = true;
      return { ...part, state: "error" as const };
    }
    return part;
  });
  return changed ? next : parts;
}

export function resetCurrentSegmentText(
  parts: HermesMessagePart[],
  segment?: number,
): HermesMessagePart[] {
  const next = withoutProgressParts(parts);
  if (segment === 0) {
    return next.filter((part) => part.type !== "text");
  }
  let lastBoundary = -1;
  next.forEach((part, index) => {
    if (part.type === "tool" || part.type === "steer") lastBoundary = index;
  });
  return next.filter((part, index) => index <= lastBoundary || part.type !== "text");
}

export function appendTextPart(parts: HermesMessagePart[], text: string): HermesMessagePart[] {
  if (!text) return parts;
  const next = withoutProgressParts(parts);
  const last = next[next.length - 1];
  if (last?.type === "text") {
    next[next.length - 1] = { ...last, text: last.text + text };
  } else {
    next.push({ type: "text", text });
  }
  return next;
}

export function appendReasoningPart(parts: HermesMessagePart[], text: string): HermesMessagePart[] {
  if (!text) return parts;
  const next = withoutProgressParts(parts);
  const last = next[next.length - 1];
  if (last?.type === "reasoning") {
    next[next.length - 1] = { ...last, text: last.text + text };
  } else {
    next.push({ type: "reasoning", text });
  }
  return next;
}

export function upsertFinalSegmentReasoning(
  parts: HermesMessagePart[],
  text: string,
): HermesMessagePart[] {
  let start = 0;
  parts.forEach((part, index) => {
    if (part.type === "tool" || part.type === "steer") start = index + 1;
  });
  const existing = parts.findIndex((part, index) => index >= start && part.type === "reasoning");
  if (existing !== -1) {
    return parts.map((part, index) => (index === existing ? { type: "reasoning", text } : part));
  }
  return [...parts.slice(0, start), { type: "reasoning", text }, ...parts.slice(start)];
}

export function upsertProgressPart(parts: HermesMessagePart[], text: string): HermesMessagePart[] {
  if (!text) return parts;
  const index = parts.findIndex((part) => part.type === "progress");
  if (index === -1) return [...parts, { type: "progress", text }];
  return parts.map((part, idx) =>
    idx === index && part.type === "progress" ? { ...part, text } : part,
  );
}

export function appendToolPart(
  parts: HermesMessagePart[],
  tool: HermesToolPart,
): HermesMessagePart[] {
  const progressIndex = parts.findIndex((part) => part.type === "progress");
  if (progressIndex === -1) return [...parts, tool];
  return [...parts.slice(0, progressIndex), tool, ...parts.slice(progressIndex)];
}

export function mergeFinalTextPart(
  parts: HermesMessagePart[],
  finalText: string,
): HermesMessagePart[] {
  if (!finalText) return parts;
  const next = withoutProgressParts(parts);
  let lastToolIndex = -1;
  next.forEach((part, index) => {
    if (part.type === "tool" || part.type === "steer") lastToolIndex = index;
  });
  const finalSegmentStart = lastToolIndex + 1;
  const existingFinalSegment = textFromParts(next.slice(finalSegmentStart));

  if (existingFinalSegment === finalText) return next;

  let inserted = false;
  const reconciled = next.flatMap((part, index) => {
    if (index < finalSegmentStart || part.type !== "text") return [part];
    if (inserted) return [];
    inserted = true;
    return [{ ...part, text: finalText }];
  });

  return inserted ? reconciled : [...reconciled, { type: "text", text: finalText }];
}

function findToolMatch(tool: HermesToolPart, payload: Record<string, any>): boolean {
  if (payload.tool_id) return tool.toolCallId === payload.tool_id;
  if (!payload.name) return false;
  return tool.state === "running" && tool.name === payload.name;
}

export function updateToolParts(
  parts: HermesMessagePart[],
  payload: Record<string, any>,
  updater: (tool: HermesToolPart) => HermesToolPart,
): HermesMessagePart[] {
  return parts.map((part) => {
    if (part.type !== "tool" || !findToolMatch(part, payload)) return part;
    return updater(part);
  });
}

export function completeToolPart(
  tool: HermesToolPart,
  payload: Record<string, any>,
  now: number,
): HermesToolPart {
  const duration = payload.duration_s;
  const completedAt =
    typeof duration === "number" && Number.isFinite(duration) && duration >= 0 && tool.startedAt
      ? tool.startedAt + duration * 1000
      : now;
  const effectiveName = typeof payload.name === "string" && payload.name ? payload.name : tool.name;
  const isPublishArtifact = effectiveName.trim().toLowerCase() === "publish_artifact";
  const output =
    isPublishArtifact && payload.result !== undefined
      ? payload.result
      : typeof payload.inline_diff === "string" && payload.inline_diff
        ? payload.inline_diff
        : typeof payload.summary === "string"
          ? payload.summary
          : payload.result !== undefined
            ? payload.result
            : tool.output;

  const parsedResult = parseToolResultRecord(payload.result);
  const isErrorFlag = payload.is_error === true || payload.error === true;
  const explicitError =
    typeof payload.error === "string" && payload.error.trim()
      ? payload.error
      : toolResultError(parsedResult ?? payload.result);
  const errorText =
    explicitError ??
    (isErrorFlag
      ? (typeof payload.result === "string" && payload.result.trim() && !parsedResult
          ? payload.result.trim()
          : typeof parsedResult?.exit_code === "number" && parsedResult.exit_code !== 0
            ? `命令退出码 ${parsedResult.exit_code}`
            : typeof payload.summary === "string" && payload.summary.trim()
              ? payload.summary.trim()
              : "工具执行失败")
      : undefined);

  return {
    ...tool,
    ...(tool.input === undefined && payload.args !== undefined ? { input: payload.args } : {}),
    state: errorText || isErrorFlag ? "error" : "done",
    output,
    errorText,
    completedAt,
  };
}

export function updateMessage(
  runtime: ChatSessionRuntime,
  id: string,
  updater: (message: HermesUIMessage) => HermesUIMessage | null,
): ChatSessionRuntime {
  let changed = false;
  const messages = runtime.messages.flatMap((message) => {
    if (message.id !== id) return [message];
    changed = true;
    const next = updater(message);
    return next ? [next] : [];
  });
  return changed ? { ...runtime, messages } : runtime;
}

export function ensureAssistantMessage(
  runtime: ChatSessionRuntime,
  sessionId: string,
  id: string,
  now: number,
  gatewayTurnId?: string,
): ChatSessionRuntime {
  if (runtime.messages.some((message) => message.id === id)) {
    return updateMessage(runtime, id, (message) => ({
      ...message,
      ...(gatewayTurnId ? { metadata: { ...message.metadata, gatewayTurnId } } : {}),
      status: message.status === "error" ? "error" : "streaming",
    }));
  }

  const createdAt = runtime.turnStartedAt ?? now;
  return {
    ...runtime,
    messages: [
      ...runtime.messages,
      {
        id,
        sessionId,
        role: "assistant",
        createdAt,
        ...(gatewayTurnId ? { metadata: { gatewayTurnId } } : {}),
        status: "streaming",
        parts: [],
      },
    ],
  };
}

export function activeAssistantId(runtime: ChatSessionRuntime, now: number): string {
  return runtime.activeAssistantId ?? assistantClientId(now);
}

export function updateActiveAssistant(
  runtime: ChatSessionRuntime,
  sessionId: string,
  now: number,
  updater: (message: HermesUIMessage) => HermesUIMessage | null,
): ChatSessionRuntime {
  const id = activeAssistantId(runtime, now);
  const ensured = ensureAssistantMessage({ ...runtime, activeAssistantId: id }, sessionId, id, now);
  return updateMessage(ensured, id, updater);
}

export function appendNoticeMessage(
  runtime: ChatSessionRuntime,
  sessionId: string,
  now: number,
  text: string,
  level: "info" | "warning" | "error" | "system",
  action?: ChatNoticeAction,
): ChatSessionRuntime {
  const trimmed = text.trim();
  if (!trimmed) return runtime;
  const protocolAction = action?.kind === "open_checkpoints" ? action : undefined;
  const clientNoticeAction = action?.kind === "interrupt_and_switch_model" ? action : undefined;
  return {
    ...runtime,
    messages: [
      ...runtime.messages,
      {
        id: systemClientId(now),
        sessionId,
        role: "system",
        createdAt: now,
        status: level === "error" ? "error" : "complete",
        parts: [{ type: "notice", level, text: trimmed, ...(protocolAction ? { action: protocolAction } : {}) }],
        ...(clientNoticeAction ? { metadata: { clientNoticeAction } } : {}),
      },
    ],
  };
}

export function localizeWarningNotice(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const boundary = localizeKnownCoreBoundaryText(trimmed);
  if (boundary) return boundary.text;
  const localizedWait = localizeProviderWaitNotice(trimmed);
  if (localizedWait && localizedWait !== trimmed) return localizedWait;
  // Already Chinese: preserve as-is.
  if (/[\u4e00-\u9fff]/.test(trimmed)) return trimmed;
  const presented = presentError(trimmed);
  if (presented.title !== "这次回复出错了") {
    return `${presented.title}。${presented.hint}`;
  }
  return trimmed;
}

const RAW_REASONING_ERROR_LEAK_RE =
  // copy-allow: detect raw provider English validation errors so reasoning_adjusted never leaks English
  /\b(?:invalid_request_error|bad_request|traceback|must be (?:low|one of)|chat_template_kwargs|extra inputs are not permitted|unknown parameter|unrecognized request argument)\b|\{"error"/i;

export function localizeReasoningAdjustedNotice(
  payload: Record<string, unknown>,
  rawText: string,
): string {
  const trimmed = rawText.trim();
  if (trimmed && /[\u4e00-\u9fff]/.test(trimmed) && !RAW_REASONING_ERROR_LEAK_RE.test(trimmed)) {
    return trimmed;
  }
  const requested = normalizeReasoningEffortDisplay(
    payload.requested_effort ?? payload.from_effort ?? payload.requested,
  );
  const applied = normalizeReasoningEffortDisplay(
    payload.applied_effort ?? payload.effective_effort ?? payload.to_effort ?? payload.applied,
  );
  const action = typeof payload.action === "string" ? payload.action.trim().toLowerCase() : "";

  if (requested === "none" && applied && applied !== "none") {
    return applied === "low" || applied === "minimal"
      ? "当前模型无法关闭思考，已使用最低档。"
      : `当前模型无法关闭思考，已改用「${reasoningEffortShortLabel(applied)}」。`;
  }
  if (requested && applied && requested !== applied) {
    return `当前模型不支持「${reasoningEffortShortLabel(requested)}」，本次已改用「${reasoningEffortShortLabel(applied)}」。`;
  }
  if (action === "omit" || action === "omitted" || payload.omitted === true) {
    return "当前模型不支持指定思考深度，已使用模型默认设置。";
  }
  return "当前模型不支持指定思考深度，已自动调整为兼容设置。";
}

export function localizeStatusUpdate(kind: string, text: string): string | undefined {
  if (kind === "compressing" || kind === "compacting") return "正在压缩上下文…";
  if (kind === "compacted") return "上下文压缩完成";
  if (kind === "ready" || text === "ready") return "";
  if (kind === "reasoning_adjusted") return localizeReasoningAdjustedNotice({}, text);
  if (kind === "provider_wait") return localizeProviderWaitNotice(text) || "等待模型响应中…";
  if (kind === "provider_retry") return (text ? localizeProviderWaitNotice(text) : "") || "正在自动重试模型请求…";
  if (kind === "provider_stalled") return (text ? localizeProviderWaitNotice(text) : "") || "模型响应停滞，正在等待恢复…";
  if (kind === "fallback") return (text ? localizeProviderWaitNotice(text) : "") || "正在切换至备用模型…";
  if (kind === "warn") return text ? localizeWarningNotice(text) : undefined;
  if (kind === "lifecycle") {
    if (!text) return undefined;
    const mapped = localizeProviderWaitNotice(text);
    if (mapped !== text) return mapped;
    if (/^starting\b/i.test(text.trim())) return "正在启动内核…";
    if (/^initializing\b/i.test(text.trim())) return "正在初始化会话…";
    return text;
  }
  if (!text) return undefined;
  const mapped = localizeProviderWaitNotice(text);
  return mapped || text;
}

export function gatewayUsageMetadata(
  usage: GatewayMessageUsageT | undefined,
): HermesMessageMetadata["usage"] | undefined {
  if (!usage) return undefined;
  const next: NonNullable<HermesMessageMetadata["usage"]> = {};
  if (typeof usage.input === "number") next.tokensInput = usage.input;
  if (typeof usage.output === "number") next.tokensOutput = usage.output;
  if (typeof usage.prompt === "number") next.tokensPrompt = usage.prompt;
  if (typeof usage.completion === "number") next.tokensCompletion = usage.completion;
  if (typeof usage.total === "number") next.tokensTotal = usage.total;
  if (typeof usage.cache_read === "number") next.cacheRead = usage.cache_read;
  if (typeof usage.cache_write === "number") next.cacheWrite = usage.cache_write;
  if (typeof usage.reasoning === "number") next.reasoningTokens = usage.reasoning;
  if (typeof usage.calls === "number") next.apiCalls = usage.calls;
  if (typeof usage.context_used === "number") next.contextUsed = usage.context_used;
  if (typeof usage.context_max === "number") next.contextMax = usage.context_max;
  if (typeof usage.context_percent === "number") next.contextPercent = usage.context_percent;
  return Object.keys(next).length > 0 ? next : undefined;
}

export function completionMetadata(
  payload: Record<string, any>,
  runtime: ChatSessionRuntime,
  now: number,
): HermesMessageMetadata | undefined {
  const usage =
    payload.usage && typeof payload.usage === "object"
      ? (payload.usage as GatewayMessageUsageT)
      : undefined;
  const startedAt = runtime.turnStartedAt;
  const firstTokenAt = runtime.turnFirstTokenAt;
  const timing: NonNullable<HermesMessageMetadata["timing"]> = {};
  if (typeof startedAt === "number") timing.startedAt = startedAt;
  if (typeof firstTokenAt === "number") timing.firstTokenAt = firstTokenAt;
  timing.completedAt = now;
  if (
    typeof startedAt === "number" &&
    typeof firstTokenAt === "number" &&
    firstTokenAt >= startedAt &&
    !runtime.turnJoinedMidway
  ) {
    timing.ttftMs = firstTokenAt - startedAt;
  }
  if (typeof startedAt === "number" && now >= startedAt) {
    timing.durationMs = now - startedAt;
  }

  const metadata: HermesMessageMetadata = {};
  const usageMetadata = gatewayUsageMetadata(usage);
  const turnUsage =
    payload.turn_usage && typeof payload.turn_usage === "object"
      ? (payload.turn_usage as Record<string, unknown>)
      : undefined;
  if (typeof turnUsage?.reasoning === "number") {
    metadata.usage = { ...(usageMetadata ?? {}), reasoningTokens: turnUsage.reasoning };
  } else if (usageMetadata) {
    metadata.usage = usageMetadata;
  }
  if (Object.keys(timing).length > 0) metadata.timing = timing;
  if (typeof usage?.model === "string" && usage.model) metadata.model = usage.model;
  const finishReason =
    typeof usage?.finish_reason === "string"
      ? usage.finish_reason
      : typeof payload.finish_reason === "string"
        ? payload.finish_reason
        : typeof payload.status === "string" && payload.status !== "complete"
          ? payload.status
          : undefined;
  if (finishReason) metadata.finishReason = finishReason;
  if (typeof usage?.cost_usd === "number" || usage?.cost_usd === null) {
    metadata.costUsd = usage.cost_usd;
  }
  if (typeof usage?.cost_status === "string") metadata.costStatus = usage.cost_status;
  const executedRoute = parseExecutedRoute(payload.executed_route);
  if (executedRoute) {
    metadata.executedRoute = executedRoute;
    if (!metadata.model) metadata.model = executedRoute.model;
  }
  const fallbackFrom = parseFallbackFrom(payload.fallback_from);
  if (fallbackFrom !== undefined) {
    metadata.fallbackFrom = fallbackFrom;
  }

  return Object.keys(metadata).length > 0 ? metadata : undefined;
}

export function finalizeAssistantParts(
  message: HermesUIMessage,
  payload: Record<string, any>,
): HermesMessagePart[] {
  let parts = withoutProgressParts(message.parts);
  const finalText = typeof payload.text === "string" ? payload.text : "";
  const finalReasoning =
    typeof payload.reasoning === "string" ? normalizeReasoningText(payload.reasoning) : "";

  parts = mergeFinalTextPart(parts, finalText);
  if (finalReasoning) {
    parts = upsertFinalSegmentReasoning(parts, finalReasoning);
  }
  parts = appendImageParts(parts, imagePartsFromPayload(payload));

  return parts;
}
