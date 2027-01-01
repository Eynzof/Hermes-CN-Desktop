import {
  ApprovalBoundary,
  ApprovalFileDiff,
  ApprovalRuleProposal,
  type GatewayEvent,
  type HermesMessagePart,
} from "@hermes/protocol";
import { approvalChoices, promptRequestId } from "@hermes/gateway-client";
import { asGeneration } from "@hermes/gateway-client";
import { sessionOwnerKey } from "@/lib/connection-scope";
import { matchesActiveProgress } from "./resume-turn";
import { parseExecutedRoute, parseFallbackFrom } from "@/lib/session-route";
import {
  reduceInterruptedSessionEvent,
  reduceRouteMismatchFailureEvent,
  reduceSessionInfoEvent,
  reduceSessionUpdatedEvent,
} from "./route-events";
import {
  localizeProviderWaitNotice,
  normalizeCliThinkingProgress,
  normalizeProviderWaitNotice,
  normalizeReasoningText,
  providerWaitStatusKind,
} from "@/lib/reasoning-filter";
import { toolPreparingLabel } from "@/components/chat/tool-catalog";
import {
  reduceMoaAggregatingEvent,
  reduceMoaPhaseEvent,
  reduceMoaProgressEvent,
  reduceMoaReferenceEvent,
  reduceMoaStartedEvent,
  settleMoaMetadataOnOutput,
} from "./moa-events";
import {
  parseRetryWaitPayload,
  reduceStatusUpdateEvent,
  reduceTurnPhaseEvent,
} from "./retry-wait";
import type {
  ChatSessionRuntime,
  HermesToolPart,
  PendingApproval,
  PendingSecretPrompt,
} from "./types";
import {
  applyPersistedTurnReceipt,
  reconcileImMessageStartPrompt,
  resolveOffsetAwareDelta,
  upsertToolPartByCallId,
} from "./live-im-turn";
import {
  activeAssistantId,
  appendImageParts,
  appendNoticeMessage,
  appendReasoningPart,
  appendTextPart,
  assistantClientId,
  clearProviderStatus,
  completeToolPart,
  completionMetadata,
  ensureAssistantMessage,
  finalizeAssistantParts,
  GENERIC_TURN_FAILURE_TEXT,
  imagePartsFromPayload,
  isMoaStatusKind,
  isProviderStatusKind,
  isStreamingStatus,
  localizeWarningNotice,
  looseComparableText,
  mergeFinalTextPart,
  OPTIMISTIC_ASSISTANT_PROGRESS,
  payloadOf,
  pickErrorText,
  reasoningFromParts,
  resetCurrentSegmentText,
  resetStream,
  sessionIdFor,
  terminateRunningTools,
  textFromParts,
  updateActiveAssistant,
  updateMessage,
  updateToolParts,
  upsertProgressPart,
  withoutProgressParts,
} from "./parts";
import {
  envelopeString,
  eventTurnId,
  isUnboundPrompt,
  markActiveReplyIncomplete,
  noteEventSeq,
  receiveClarification,
  reduceAfterSettledTurn,
  rememberSettledTurn,
  routeToTurn,
  SETTLED_TURN_STREAM_EVENTS,
  settledTurnIdFor,
} from "./turn-routing";

function hasActiveBlockers(runtime: ChatSessionRuntime): boolean {
  return (
    runtime.pendingApprovals.some((item) => !item.expired) ||
    (runtime.pendingClarifications?.length ?? 0) > 0 ||
    (runtime.pendingSecrets?.length ?? 0) > 0
  );
}

function hasActiveAssistantStream(runtime: ChatSessionRuntime): boolean {
  return Boolean(
    runtime.activeAssistantId ||
      runtime.messages.some(
        (message) =>
          (message.role === "assistant" && message.status === "streaming") ||
          message.parts.some((part) => part.type === "tool" && part.state === "running"),
      ),
  );
}

function isCoreRepetitionStopNotice(text: unknown): boolean {
  if (typeof text !== "string") return false;
  return /response stopped\s*[—-]\s*repetition detected|fell into a repetition loop/i.test(text);
}

export function reduceGatewayEvent(
  runtime: ChatSessionRuntime,
  event: GatewayEvent,
  now = Date.now(),
): ChatSessionRuntime {
  if (event.type === "session.replay_gap") {
    // No event cursor is valid until we reattach. Preserve the visible prefix
    // and keep later deltas from being joined across missing text.
    return { ...markActiveReplyIncomplete(runtime), lastEventSeq: undefined };
  }
  const seen = noteEventSeq(runtime, event);
  const reduced = reduceGatewayEventInner(seen, event, now);
  // 被丢弃的事件只推进序号，不算有动静。
  if (reduced === seen) return seen;
  const next = reduced;
  // Stamp the last time we heard from the backend. `next === runtime` means
  // the event was a no-op (e.g. a late event from an interrupted turn that was
  // dropped) — don't count those as activity. Everything the gateway actually
  // applies resets the stall watchdog's silence timer.
  return { ...next, lastActivityAt: now };
}

/** Core prompts[] is the complete live queue at the resume watermark. The
 * separate open_requests channel can still have a batch clarification. */
export function restoreCanonicalPrompts(
  runtime: ChatSessionRuntime,
  sessionId: string,
  prompts: unknown[],
  pendingClarify: unknown,
): ChatSessionRuntime {
  let next: ChatSessionRuntime = {
    ...runtime,
    pendingApprovals: runtime.pendingApprovals.filter(card => card.expired),
    pendingClarifications: [],
  };
  for (const prompt of prompts) {
    if (!prompt || typeof prompt !== "object" || !("kind" in prompt)) continue;
    if (prompt.kind !== "approval" && prompt.kind !== "clarify") continue;
    next = reduceGatewayEvent(next, { type: `${prompt.kind}.request`, session_id: sessionId, payload: prompt });
  }
  if (pendingClarify && typeof pendingClarify === "object" && !("prompt_id" in pendingClarify)) {
    next = reduceGatewayEvent(next, { type: "clarify.request", session_id: sessionId, payload: pendingClarify });
  }
  return next;
}

function reduceGatewayEventInner(
  incoming: ChatSessionRuntime,
  event: GatewayEvent,
  now = Date.now(),
): ChatSessionRuntime {
  let runtime = incoming;
  const payload = payloadOf(event);
  const sessionId = sessionIdFor(runtime, event);

  // Titles are session metadata, independent of an interrupted or settled turn.
  if (event.type === "session.title") {
    const id = typeof payload.session_id === "string" ? payload.session_id.trim() : "";
    const title = typeof payload.title === "string" ? payload.title.trim() : "";
    if (!id || !title || !runtime.ownerProfile) return runtime;
    return { ...runtime, sessionTitle: { id, title, ownerKey: sessionOwnerKey(runtime.ownerProfile, id) } };
  }

  // A stopped turn can still have an approval on screen until Core settles it.
  // session.info can establish that a different generation has already started.
  if (runtime.interrupted && event.type !== "session.info" &&
      event.type !== "approval.settled" && event.type !== "clarify.settled") {
    if (event.type === "message.start") {
      // 新回合开始即解除屏蔽，远程发起的回合和 busy 重试都依赖这里恢复渲染
      return reduceGatewayEvent({ ...runtime, interrupted: undefined }, event, now);
    }
    if (event.type === "session.updated") {
      return reduceInterruptedSessionEvent(runtime, payload, now);
    }
    if (event.type !== "message.complete" && event.type !== "error" && event.type !== "turn.failed") {
      // 丢弃被中断回合迟到的流式事件；终态事件放行，让半截消息正常收尾
      return runtime;
    }
  }

  if (SETTLED_TURN_STREAM_EVENTS.has(event.type)) {
    const turnId = eventTurnId(event, payload);
    if (turnId && runtime.settledTurnIds?.includes(turnId)) return runtime;
  }
  const afterSettled = reduceAfterSettledTurn(runtime, event, payload, now, reduceGatewayEventInner);
  if (afterSettled !== undefined) return afterSettled;
  // A phase or a wait is never evidence of a new reply. Check it before
  // routeToTurn, which can legitimately allocate a row for new content.
  if (event.type === "turn.phase") {
    return matchesActiveProgress(runtime, event, payload) ? reduceTurnPhaseEvent(runtime, payload, now) : runtime;
  }
  const routed = routeToTurn(runtime, event, payload, sessionId, now);
  if (!routed) return runtime;
  runtime = routed;
  const startedAt = runtime.turnStartedAt ?? (runtime.turnJoinedMidway ? undefined : now);

  switch (event.type) {
    case "session.info":
      return reduceSessionInfoEvent(
        runtime,
        sessionId,
        payload,
        now,
        hasActiveBlockers,
        hasActiveAssistantStream,
      );

    case "session.updated":
      return reduceSessionUpdatedEvent(runtime, sessionId, payload, now);

    case "message.start": {
      const gatewayTurnId = eventTurnId(event, payload);
      const stableMessageId = typeof payload.message_id === "string" && payload.message_id
        ? payload.message_id
        : envelopeString(event, "message_id");
      const executedRoute = parseExecutedRoute(payload.executed_route);
      const fallbackFrom = parseFallbackFrom(payload.fallback_from);
      const activeId = isStreamingStatus(runtime.streamStatus) || gatewayTurnId ? runtime.activeAssistantId : undefined;
      const activeTurn = activeId && gatewayTurnId
        ? runtime.messages.find(message => message.id === activeId)?.metadata?.gatewayTurnId : undefined;
      const changedTurn = activeTurn !== undefined && activeTurn !== gatewayTurnId;
      const id = activeId && !changedTurn ? activeId
        : gatewayTurnId ? `gateway-assistant-${gatewayTurnId}` : assistantClientId(now);
      const started = ensureAssistantMessage(
        {
          ...runtime,
          streamStatus: "streaming",
          statusMessage: "",
          statusKind: undefined,
          statusUpdatedAt: undefined,
          retryWait: undefined,
          activeAssistantId: id,
          executionGeneration: asGeneration((event as Record<string, unknown>).execution_generation ?? payload.execution_generation)
            ?? (changedTurn ? undefined : runtime.executionGeneration),
          authorityEpoch: asGeneration((event as Record<string, unknown>).authority_epoch ?? payload.authority_epoch)
            ?? runtime.authorityEpoch,
          turnStartedAt: changedTurn ? now : startedAt,
          turnFirstTokenAt: undefined,
          turnJoinedMidway: changedTurn ? undefined : runtime.turnJoinedMidway,
          updatedAt: now,
        },
        sessionId,
        id,
        now,
        gatewayTurnId,
      );
      const startedWithPrompt = reconcileImMessageStartPrompt(
        changedTurn ? { ...started, activeStreamCursor: undefined } : started,
        event, payload, sessionId, id, gatewayTurnId, now,
      );
      if (stableMessageId || executedRoute || fallbackFrom !== undefined) {
        return updateMessage(startedWithPrompt, id, (message) => ({
          ...message,
          metadata: {
            ...message.metadata,
            ...(stableMessageId ? { messageId: stableMessageId } : {}),
            ...(executedRoute ? { executedRoute, ...(message.metadata?.model ? {} : { model: executedRoute.model }) } : {}),
            ...(fallbackFrom !== undefined ? { fallbackFrom } : {}),
          },
        }));
      }
      return startedWithPrompt;
    }

    case "message.delta": {
      const rawText = typeof payload.text === "string" ? payload.text : "";
      const images = imagePartsFromPayload(payload);
      if (!rawText && images.length === 0) return runtime;
      const decision = resolveOffsetAwareDelta(runtime, payload, eventTurnId(event, payload), rawText);
      if (decision.action === "drop") return runtime;
      const text = decision.action === "apply" ? decision.text : rawText;
      const resetSegment = decision.action === "apply" && decision.resetCurrentSegment;
      if (!text && !resetSegment && images.length === 0) return runtime;
      const id = activeAssistantId(runtime, now);
      return updateActiveAssistant(
        clearProviderStatus({
          ...runtime,
          streamStatus: "streaming",
          activeAssistantId: id,
          ...(decision.action === "apply" ? { activeStreamCursor: decision.cursor } : {}),
          turnStartedAt: startedAt,
          turnFirstTokenAt: runtime.turnFirstTokenAt ?? (text ? now : runtime.turnFirstTokenAt),
          updatedAt: now,
        }),
        sessionId,
        now,
        (message) => ({
          ...message,
          status: "streaming",
          ...(message.metadata?.moa
            ? { metadata: { ...message.metadata, moa: settleMoaMetadataOnOutput(message.metadata.moa, now) } }
            : {}),
          parts: appendImageParts(
            appendTextPart(
              resetSegment ? resetCurrentSegmentText(message.parts, decision.cursor.segment) : message.parts,
              text,
            ),
            images,
          ),
        }),
      );
    }

    case "message.interim": {
      // 伴随工具调用的中途正文（这一步的完整正文，权威）。在随后的
      // tool.start 之前到达，用它校正当前段（最后一个工具之后）的正文：
      // 没流式送达的（非流式 provider）在这里按顺序补上；流式送达但不完整
      // 的（回合中途 resume，之前的增量没有重放，只剩后半截）在这里补全。
      // 与已流式的正文一致时 mergeFinalTextPart 原样返回。
      const text = typeof payload.text === "string" ? payload.text : "";
      if (!text.trim()) return runtime;
      return updateActiveAssistant(
        clearProviderStatus({ ...runtime, streamStatus: "streaming", updatedAt: now }),
        sessionId,
        now,
        (message) => ({ ...message, status: "streaming", parts: mergeFinalTextPart(message.parts, text) }),
      );
    }

    case "moa.started":
      return reduceMoaStartedEvent(runtime, payload, sessionId, now);

    case "moa.progress":
      return reduceMoaProgressEvent(runtime, payload, sessionId, now);

    case "moa.phase":
      return reduceMoaPhaseEvent(runtime, payload, sessionId, now);

    case "moa.reference":
      return reduceMoaReferenceEvent(runtime, payload, sessionId, now);

    case "moa.aggregating":
      return reduceMoaAggregatingEvent(runtime, payload, sessionId, now);

    case "thinking.delta":
    case "reasoning.delta": {
      const progress = normalizeCliThinkingProgress(payload.text);
      const id = activeAssistantId(runtime, now);
      if (progress) {
        const nextRuntime = isMoaStatusKind(runtime.statusKind)
          ? {
              ...runtime,
              streamStatus: "streaming" as const,
              activeAssistantId: id,
              turnStartedAt: startedAt,
              updatedAt: now,
            }
          : clearProviderStatus({
              ...runtime,
              streamStatus: "streaming" as const,
              activeAssistantId: id,
              turnStartedAt: startedAt,
              updatedAt: now,
            });
        return updateActiveAssistant(
          nextRuntime,
          sessionId,
          now,
          (message) => ({
            ...message,
            status: "streaming",
            parts: upsertProgressPart(message.parts, progress),
          }),
        );
      }

      // 兼容旧版 Core：`_emit_wait_notice` 借道 `thinking_callback` 发出的等待/重连提示
      // 属于等待阶段反馈，必须透出到状态与进度行，绝不写入 `turnFirstTokenAt` 或推理正文。
      const waitNotice = normalizeProviderWaitNotice(payload.text);
      if (waitNotice) {
        const waitKind = providerWaitStatusKind(waitNotice);
        const displayWait = localizeProviderWaitNotice(waitNotice) || waitNotice;
        const parsedRetry = parseRetryWaitPayload(payload, waitKind, waitNotice, now, runtime.retryWait);
        return updateActiveAssistant(
          {
            ...runtime,
            streamStatus: "streaming",
            activeAssistantId: id,
            turnStartedAt: startedAt,
            statusMessage: displayWait,
            statusKind: waitKind,
            statusUpdatedAt: now,
            retryWait: parsedRetry.action === "set" ? parsedRetry.state : undefined,
            updatedAt: now,
          },
          sessionId,
          now,
          (message) => ({
            ...message,
            status: "streaming",
            parts: upsertProgressPart(message.parts, displayWait),
          }),
        );
      }

      // 只用 normalize 判断「是不是占位/空」，追加时保留原文：逐块 trim 会把
      // 落在增量边界上的空格全吃掉（"The user is" → "Theuseris"）。整段的
      // 首尾空白在渲染前（message-adapter）统一处理。
      const raw = typeof payload.text === "string" ? payload.text : "";
      if (!raw) {
        if (isProviderStatusKind(runtime.statusKind)) {
          const cleared = clearProviderStatus({ ...runtime, updatedAt: now });
          return runtime.activeAssistantId
            ? updateMessage(cleared, runtime.activeAssistantId, (message) => ({
                ...message,
                parts: withoutProgressParts(message.parts),
              }))
            : cleared;
        }
        return runtime;
      }
      // 纯空白增量（模型把空格单独作为一个 token）同样要保留。
      const text = !raw.trim() || normalizeReasoningText(raw) ? raw : "";
      if (!text) return runtime;
      return updateActiveAssistant(
        clearProviderStatus({
          ...runtime,
          streamStatus: "streaming",
          activeAssistantId: id,
          turnStartedAt: startedAt,
          turnFirstTokenAt: runtime.turnFirstTokenAt ?? (text.trim() ? now : runtime.turnFirstTokenAt),
          updatedAt: now,
        }),
        sessionId,
        now,
        (message) => ({
          ...message,
          status: "streaming",
          parts: appendReasoningPart(message.parts, text),
        }),
      );
    }

    case "reasoning.available": {
      const progress = normalizeCliThinkingProgress(payload.text);
      const id = activeAssistantId(runtime, now);
      if (progress) {
        return updateActiveAssistant(
          clearProviderStatus({
            ...runtime,
            activeAssistantId: id,
            updatedAt: now,
          }),
          sessionId,
          now,
          (message) => ({
            ...message,
            parts: upsertProgressPart(message.parts, progress),
          }),
        );
      }

      // 不把它当推理写进消息：Core（agent/conversation_loop.py）发的
      // reasoning.available 携带的是这一步的**助手正文**
      // （assistant_message.content[:500]），不是推理。旧实现把它覆盖写进
      // 本轮第一段推理，于是后面每一步的正文都会跳到最上面、和真正的
      // 推理混在一起——聊天窗口「顺序乱掉」的根因之一。正文本身已经由
      // message.delta / message.interim 按顺序送达。
      return runtime;
    }

    case "message.complete": {
      const id = activeAssistantId(runtime, now);
      const metadata = completionMetadata(payload, runtime, now);
      const isErrorCompletion = payload.status === "error";
      const repetitionStopText = isErrorCompletion && isCoreRepetitionStopNotice(payload.text);
      const assistantPayload = repetitionStopText ? { ...payload, text: "" } : payload;
      let next = updateActiveAssistant(
        {
          ...runtime,
          activeAssistantId: id,
          updatedAt: now,
        },
        sessionId,
        now,
        (message) => {
          const finalizedParts = finalizeAssistantParts(message, assistantPayload);
          const parts = isErrorCompletion ? terminateRunningTools(finalizedParts) : finalizedParts;
          if (parts.length === 0) return null;
          return {
            ...message,
            status: isErrorCompletion ? "error" : "complete",
            parts,
            metadata: metadata ? { ...message.metadata, ...metadata } : message.metadata,
          };
        },
      );

      const rawWarningText =
        typeof payload.warning === "string" && payload.warning.trim()
          ? payload.warning
          : undefined;
      const warningText = rawWarningText ? localizeWarningNotice(rawWarningText) : undefined;
      if (warningText) {
        next = appendNoticeMessage(next, sessionId, now + 1, warningText, "warning");
      }
      if (isErrorCompletion) {
        const fallbackError =
          repetitionStopText && typeof payload.text === "string" && payload.text.trim()
            ? payload.text.trim()
            : GENERIC_TURN_FAILURE_TEXT;
        next = appendNoticeMessage(next, sessionId, now + 2, pickErrorText(payload, fallbackError), "error");
      }

      next = applyPersistedTurnReceipt(next, event, payload, id);
      const waitingPrompt = next.messages.find((message) =>
        message.role === "assistant" && message.id !== id && isUnboundPrompt(message));
      return {
        ...next,
        pendingClarifications: [],
        pendingSecrets: [],
        streamStatus: isErrorCompletion ? "error" : "complete",
        settledTurn: { at: now, turnId: settledTurnIdFor(runtime, event, payload) },
        settledTurnIds: rememberSettledTurn(runtime, settledTurnIdFor(runtime, event, payload)),
        pendingTurnStart: undefined,
        activeStreamCursor: undefined,
        normalCompletionCount: payload.status === "complete"
          ? (runtime.normalCompletionCount ?? 0) + 1
          : runtime.normalCompletionCount,
        statusMessage: warningText ?? "",
        statusKind: warningText ? "warn" : undefined,
        statusUpdatedAt: warningText ? now : undefined,
        retryWait: undefined,
        turnStartedAt: undefined,
        turnFirstTokenAt: undefined,
        turnJoinedMidway: undefined,
        activeAssistantId: undefined,
        interrupted: undefined,
        updatedAt: now,
        // 后台回合结束了，本机刚发的那条还在等：继续等它。
        ...(waitingPrompt ? {
          streamStatus: "streaming" as const,
          activeAssistantId: waitingPrompt.id,
          turnStartedAt: waitingPrompt.createdAt,
          settledTurn: undefined,
        } : {}),
      };
    }

    case "tool.start": {
      const id = activeAssistantId(runtime, now);
      const clearWaitProgress = isProviderStatusKind(runtime.statusKind);
      const tool: HermesToolPart = {
        type: "tool",
        toolCallId: String(payload.tool_id ?? `tool-${now}`),
        name: String(payload.name ?? "tool"),
        state: "running",
        input: payload.args ?? (typeof payload.context === "string" ? { context: payload.context } : undefined),
        startedAt: now,
      };
      return updateActiveAssistant(
        clearProviderStatus({
          ...runtime,
          streamStatus: "streaming",
          activeAssistantId: id,
          turnStartedAt: startedAt,
          updatedAt: now,
        }),
        sessionId,
        now,
        (message) => ({
          ...message,
          status: "streaming",
          parts: upsertToolPartByCallId(clearWaitProgress ? withoutProgressParts(message.parts) : message.parts, tool),
        }),
      );
    }

    case "tool.generating": {
      // 模型正在流式生成工具调用参数（先于 tool.start，此刻还没有 tool part）。
      // 走 provider-status 通道展示轻量提示；tool.start/内容事件到达时由
      // clearProviderStatus 自然清除。
      const name = typeof payload.name === "string" ? payload.name : "";
      return {
        ...runtime,
        statusMessage: toolPreparingLabel(name),
        statusKind: "tool_generating",
        statusUpdatedAt: now,
        retryWait: undefined,
        updatedAt: now,
      };
    }

    case "tool.complete": {
      const id = activeAssistantId(runtime, now);
      return updateActiveAssistant(
        clearProviderStatus({
          ...runtime,
          activeAssistantId: id,
          updatedAt: now,
        }),
        sessionId,
        now,
        (message) => ({
          ...message,
          parts: updateToolParts(message.parts, payload, (tool) =>
            completeToolPart(tool, payload, now),
          ),
        }),
      );
    }

    case "clarify.request": {
      const requestId = promptRequestId(payload);
      if (!requestId) return runtime;
      return receiveClarification(runtime, { ...payload, request_id: requestId }, sessionId, now);
    }
    case "clarify.expire":
    case "clarify.settled":
    case "approval.expire":
    case "approval.settled": {
      const requestId = promptRequestId(payload);
      if (!requestId) return runtime;
      const generation = payload.execution_generation;
      const matches = (card: { requestId: string; executionGeneration?: number }) =>
        card.requestId === requestId && (generation === undefined || card.executionGeneration === undefined ||
          card.executionGeneration === generation);
      if (event.type === "clarify.expire" || event.type === "clarify.settled") {
        const cards = runtime.pendingClarifications ?? [];
        if (!cards.some(matches)) return runtime;
        return { ...runtime, pendingClarifications: cards.filter(card => !matches(card)), updatedAt: now };
      }
      if (!runtime.pendingApprovals.some(matches)) return runtime;
      const outcome = typeof payload.outcome === "string" ? payload.outcome.trim().toLowerCase() : "";
      const timedOut = event.type === "approval.expire" || outcome === "timeout" || outcome === "expired";
      return {
        ...runtime,
        pendingApprovals: runtime.pendingApprovals.flatMap((item) => {
          if (!matches(item)) return [item];
          if (timedOut && item.ruleProposal && item.ruleProposal.pattern_keys.length > 0) {
            return [{ ...item, expired: true }];
          }
          return [];
        }),
        updatedAt: now,
      };
    }

    case "sudo.request":
    case "secret.request": {
      const requestId = typeof payload.request_id === "string" ? payload.request_id : "";
      if (!requestId) return runtime;
      const kind = event.type === "sudo.request" ? "sudo" : "secret";
      const prompt: PendingSecretPrompt = {
        requestId,
        sessionId,
        kind,
        ...(typeof payload.command === "string" && payload.command ? { command: payload.command } : {}),
        ...(typeof payload.env_var === "string" && payload.env_var ? { envVar: payload.env_var } : {}),
        ...(typeof payload.prompt === "string" && payload.prompt ? { prompt: payload.prompt } : {}),
      };
      return {
        ...runtime,
        pendingSecrets: [
          ...(runtime.pendingSecrets ?? []).filter((item) => item.requestId !== prompt.requestId),
          prompt,
        ],
        updatedAt: now,
      };
    }
    case "sudo.expire":
    case "secret.expire":
      return {
        ...runtime,
        pendingSecrets: (runtime.pendingSecrets ?? []).filter((item) => item.requestId !== payload.request_id),
      };

    case "approval.request": {
      const requestId = promptRequestId(payload);
      if (!requestId) return runtime;
      const generation = payload.execution_generation;
      const choices = Number.isInteger(generation) && typeof payload.prompt_id === "string" && payload.prompt_id.trim()
        ? approvalChoices(payload) : undefined;
      const parsedFileDiff = payload.file_diff ? ApprovalFileDiff.safeParse(payload.file_diff) : null;
      const parsedBoundary = payload.boundary ? ApprovalBoundary.safeParse(payload.boundary) : null;
      const parsedRuleProposal = payload.rule_proposal ? ApprovalRuleProposal.safeParse(payload.rule_proposal) : null;
      const runsOn = typeof payload.runs_on === "string" && payload.runs_on.trim() ? payload.runs_on.trim() : undefined;
      const why = typeof payload.why === "string" && payload.why.trim() ? payload.why.trim() : undefined;
      const approval: PendingApproval = {
        requestId,
        sessionId,
        ...(Number.isInteger(generation) ? { executionGeneration: generation } : {}),
        ...(choices ? { choices } : {}),
        command: String(payload.command ?? payload.description ?? "有操作需要你确认"),
        reason:
          typeof payload.reason === "string"
            ? payload.reason
            : typeof payload.description === "string"
              ? payload.description
              : undefined,
        ...(parsedFileDiff?.success ? { fileDiff: parsedFileDiff.data } : {}),
        ...(runsOn ? { runsOn } : {}),
        ...(parsedBoundary?.success ? { boundary: parsedBoundary.data } : {}),
        ...(why ? { why } : {}),
        ...(parsedRuleProposal?.success && parsedRuleProposal.data.pattern_keys.length > 0
          ? { ruleProposal: parsedRuleProposal.data }
          : {}),
      };
      return {
        ...runtime,
        pendingApprovals: [
          ...runtime.pendingApprovals.filter((item) => item.requestId !== requestId),
          approval,
        ],
        updatedAt: now,
      };
    }

    case "status.update":
      if (isProviderStatusKind(payload.kind) && !matchesActiveProgress(runtime, event, payload)) return runtime;
      return reduceStatusUpdateEvent(runtime, payload, now, sessionId);

    case "turn.failed":
    case "error": {
      const routeMismatch = reduceRouteMismatchFailureEvent(runtime, event, payload, now);
      if (routeMismatch) return routeMismatch;
      const text = pickErrorText(payload, "发生错误");
      const erroredActive = runtime.activeAssistantId
        ? updateMessage(runtime, runtime.activeAssistantId, (message) => ({
            ...message,
            status: "error",
            parts: terminateRunningTools(withoutProgressParts(message.parts)),
          }))
        : runtime;
      const next = appendNoticeMessage(erroredActive, sessionId, now, text, "error");
      return {
        ...next,
        pendingClarifications: [],
        pendingSecrets: [],
        streamStatus: "error",
        settledTurn: { at: now, turnId: settledTurnIdFor(runtime, event, payload) },
        settledTurnIds: rememberSettledTurn(runtime, settledTurnIdFor(runtime, event, payload)),
        pendingTurnStart: undefined,
        statusMessage: text,
        statusKind: "error",
        statusUpdatedAt: now,
        retryWait: undefined,
        activeAssistantId: undefined,
        activeStreamCursor: undefined,
        interrupted: undefined,
        updatedAt: now,
      };
    }

    case "gateway.disconnected": {
      if (!isStreamingStatus(runtime.streamStatus)) return runtime;
      const id = runtime.activeAssistantId;
      const next = appendNoticeMessage(id
        ? updateMessage(runtime, id, (message) => ({
            ...message,
            status: "error",
            parts: terminateRunningTools(withoutProgressParts(message.parts)),
          }))
        : runtime, sessionId, now, "连接已断开", "error");
      return {
        ...next,
        streamStatus: "error",
        statusMessage: "连接已断开",
        statusKind: "error",
        statusUpdatedAt: now,
        retryWait: undefined,
        activeAssistantId: undefined,
        updatedAt: now,
      };
    }

    default:
      return runtime;
  }
}

