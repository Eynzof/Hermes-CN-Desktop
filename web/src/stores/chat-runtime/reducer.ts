import {
  ApprovalBoundary,
  ApprovalFileDiff,
  ApprovalRuleProposal,
  type GatewayEvent,
  type HermesMessagePart,
} from "@hermes/protocol";
import {
  localizeProviderWaitNotice,
  normalizeCliThinkingProgress,
  normalizeProviderWaitNotice,
  normalizeReasoningText,
  providerWaitStatusKind,
} from "@/lib/reasoning-filter";
import type {
  ChatSessionRuntime,
  HermesToolPart,
  PendingApproval,
  PendingSecretPrompt,
} from "./types";
import {
  activeAssistantId,
  appendImageParts,
  appendNoticeMessage,
  appendReasoningPart,
  appendTextPart,
  appendToolPart,
  assistantClientId,
  clearProviderStatus,
  completeToolPart,
  completionMetadata,
  ensureAssistantMessage,
  finalizeAssistantParts,
  GENERIC_TURN_FAILURE_TEXT,
  imagePartsFromPayload,
  isProviderStatusKind,
  isStreamingStatus,
  localizeStatusUpdate,
  looseComparableText,
  mergeFinalTextPart,
  OPTIMISTIC_ASSISTANT_PROGRESS,
  payloadOf,
  pickErrorText,
  reasoningFromParts,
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
  noteEventSeq,
  promptRequestId,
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

function reduceGatewayEventInner(
  incoming: ChatSessionRuntime,
  event: GatewayEvent,
  now = Date.now(),
): ChatSessionRuntime {
  let runtime = incoming;
  const payload = payloadOf(event);
  const sessionId = sessionIdFor(runtime, event);

  if (runtime.interrupted) {
    if (event.type === "message.start") {
      // 新回合开始即解除屏蔽，远程发起的回合和 busy 重试都依赖这里恢复渲染
      return reduceGatewayEvent({ ...runtime, interrupted: undefined }, event, now);
    }
    if (event.type === "session.info" && typeof payload.yolo === "boolean") {
      return payload.yolo !== runtime.sessionYolo
        ? { ...runtime, sessionYolo: payload.yolo, updatedAt: now }
        : runtime;
    }
    if (event.type !== "message.complete" && event.type !== "error") {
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
  runtime = routeToTurn(runtime, event, payload, sessionId, now);

  switch (event.type) {
    case "session.info": {
      const nextYolo = typeof payload.yolo === "boolean" ? payload.yolo : undefined;
      const withYolo: ChatSessionRuntime =
        nextYolo !== undefined && nextYolo !== runtime.sessionYolo
          ? { ...runtime, sessionYolo: nextYolo, updatedAt: now }
          : runtime;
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
      // P0-9：重连 / resume 后 live 运行时被清空。Core 在 session.info 里带上
      // 回合真正的开始时间：计时器接着走，而不是从 0 重新开始；这一回合的
      // 首 token 已经错过，TTFT 不再记录成 0ms。
      const startedSeconds = typeof payload.turn_started_at === "number" ? payload.turn_started_at : undefined;
      if (!payload.running || !startedSeconds) return withYolo;
      const startedAt = Math.round(startedSeconds * 1000);
      // 刷新 / resume 时回合还在进行：运行时已被清空成 idle，这里标回「进行中」。
      // 否则界面不显示「停止」，回合结束时也没有 busy→idle，排队消息不会自动发送。
      // 已结束的回合（settledTurn）由 reduceAfterSettledTurn 判断，不在这里翻回。
      const joined: ChatSessionRuntime = isStreamingStatus(withYolo.streamStatus) || withYolo.settledTurn
        ? withYolo
        : { ...withYolo, streamStatus: "streaming", updatedAt: now };
      if (joined.turnStartedAt !== undefined && joined.turnStartedAt <= startedAt) return joined;
      return {
        ...joined,
        turnStartedAt: startedAt,
        turnJoinedMidway: withYolo.turnFirstTokenAt === undefined && withYolo.turnStartedAt === undefined
          ? true
          : withYolo.turnJoinedMidway,
      };
    }

    case "message.start": {
      const gatewayTurnId = eventTurnId(event, payload);
      const stableMessageId = typeof payload.message_id === "string" && payload.message_id
        ? payload.message_id
        : envelopeString(event, "message_id");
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
          activeAssistantId: id,
          turnStartedAt: changedTurn ? now : runtime.turnStartedAt ?? now,
          turnFirstTokenAt: undefined,
          turnJoinedMidway: changedTurn ? undefined : runtime.turnJoinedMidway,
          updatedAt: now,
        },
        sessionId,
        id,
        now,
        gatewayTurnId,
      );
      // P0-2：Core 给了稳定消息 id 就记在消息上，合并历史时按它对齐。
      return stableMessageId
        ? updateMessage(started, id, (message) => ({ ...message, metadata: { ...message.metadata, messageId: stableMessageId } }))
        : started;
    }

    case "message.delta": {
      const text = typeof payload.text === "string" ? payload.text : "";
      const images = imagePartsFromPayload(payload);
      // Empty delta must not create an assistant message block — it's a
      // no-op that prevents "重复发送3条空消息".  The backend may
      // emit empty-string deltas during reasoning↔content transitions.
      if (!text && images.length === 0) return runtime;
      const id = activeAssistantId(runtime, now);
      const next = updateActiveAssistant(
        clearProviderStatus({
          ...runtime,
          streamStatus: "streaming",
          activeAssistantId: id,
          turnStartedAt: runtime.turnStartedAt ?? now,
          turnFirstTokenAt: runtime.turnFirstTokenAt ?? (text ? now : runtime.turnFirstTokenAt),
          updatedAt: now,
        }),
        sessionId,
        now,
        (message) => ({
          ...message,
          status: "streaming",
          parts: appendImageParts(appendTextPart(message.parts, text), images),
        }),
      );
      return next;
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

    case "moa.reference": {
      // 一个 reference 模型的完整输出块（label + 全文），在聚合器回答之前
      // 逐个到达。追加为独立的 moa_reference part；同时用 provider-status
      // 通道提示进度（message.delta 到达时自动清除）。
      const label = typeof payload.label === "string" ? payload.label : "";
      const text = typeof payload.text === "string" ? payload.text : "";
      const index = typeof payload.index === "number" ? payload.index : undefined;
      const count = typeof payload.count === "number" ? payload.count : undefined;
      if (!label && !text) return runtime;
      const id = activeAssistantId(runtime, now);
      const progressLabel =
        index !== undefined && count !== undefined
          ? `参考模型 ${label || "?"} 已完成（${index + 1}/${count}）…`
          : `参考模型 ${label || "?"} 已完成…`;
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

    case "moa.aggregating": {
      // references 齐了，聚合器开始综合；它的回答走普通 message.delta 流，
      // 到达时 clearProviderStatus 会清掉这条状态。
      const aggregator = typeof payload.aggregator === "string" ? payload.aggregator : "";
      return {
        ...runtime,
        statusMessage: aggregator
          ? `汇总模型 ${aggregator} 正在整合各模型的意见…`
          : "汇总模型正在整合各模型的意见…",
        statusKind: "moa_aggregating",
        statusUpdatedAt: now,
        updatedAt: now,
      };
    }

    case "thinking.delta":
    case "reasoning.delta": {
      const progress = normalizeCliThinkingProgress(payload.text);
      const id = activeAssistantId(runtime, now);
      if (progress) {
        return updateActiveAssistant(
          clearProviderStatus({
            ...runtime,
            streamStatus: "streaming",
            activeAssistantId: id,
            turnStartedAt: runtime.turnStartedAt ?? now,
            updatedAt: now,
          }),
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
        return updateActiveAssistant(
          {
            ...runtime,
            streamStatus: "streaming",
            activeAssistantId: id,
            turnStartedAt: runtime.turnStartedAt ?? now,
            statusMessage: displayWait,
            statusKind: waitKind,
            statusUpdatedAt: now,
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
          turnStartedAt: runtime.turnStartedAt ?? now,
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

      const warningText =
        typeof payload.warning === "string" && payload.warning.trim()
          ? payload.warning
          : undefined;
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
        normalCompletionCount: payload.status === "complete"
          ? (runtime.normalCompletionCount ?? 0) + 1
          : runtime.normalCompletionCount,
        statusMessage: warningText ?? "",
        statusKind: warningText ? "warn" : undefined,
        statusUpdatedAt: warningText ? now : undefined,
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
          turnStartedAt: runtime.turnStartedAt ?? now,
          updatedAt: now,
        }),
        sessionId,
        now,
        (message) => ({
          ...message,
          status: "streaming",
          parts: appendToolPart(clearWaitProgress ? withoutProgressParts(message.parts) : message.parts, tool),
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
        statusMessage: name ? `正在准备调用 ${name}…` : "正在准备调用工具…",
        statusKind: "tool_generating",
        statusUpdatedAt: now,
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
      return { ...runtime, pendingClarifications: (runtime.pendingClarifications ?? []).filter((r) => r.requestId !== payload.request_id) };

    case "approval.expire": {
      const requestId = payload.request_id;
      return {
        ...runtime,
        pendingApprovals: runtime.pendingApprovals.flatMap((item) => {
          if (item.requestId !== requestId) return [item];
          if (item.ruleProposal && item.ruleProposal.pattern_keys.length > 0) {
            return [{ ...item, expired: true }];
          }
          return [];
        }),
        updatedAt: now,
      };
    }

    case "approval.settled": {
      const requestId = payload.request_id ?? payload.prompt_id;
      const outcome = typeof payload.outcome === "string" ? payload.outcome.trim().toLowerCase() : "";
      const timedOut = outcome === "timeout" || outcome === "expired";
      return {
        ...runtime,
        pendingApprovals: runtime.pendingApprovals.flatMap((item) => {
          if (item.requestId !== requestId) return [item];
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
      const requestId = promptRequestId(payload);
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
      const requestId = String(payload.request_id ?? `approval-${now}`);
      const parsedFileDiff = payload.file_diff ? ApprovalFileDiff.safeParse(payload.file_diff) : null;
      const parsedBoundary = payload.boundary ? ApprovalBoundary.safeParse(payload.boundary) : null;
      const parsedRuleProposal = payload.rule_proposal ? ApprovalRuleProposal.safeParse(payload.rule_proposal) : null;
      const runsOn = typeof payload.runs_on === "string" && payload.runs_on.trim() ? payload.runs_on.trim() : undefined;
      const why = typeof payload.why === "string" && payload.why.trim() ? payload.why.trim() : undefined;
      const approval: PendingApproval = {
        requestId,
        sessionId,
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

    case "status.update": {
      const kind = typeof payload.kind === "string" ? payload.kind : "status";
      const text = typeof payload.text === "string" ? payload.text : "";
      const isReadyClear = kind === "ready" || text === "ready";
      const localized = localizeStatusUpdate(kind, text);
      const nextStatusMessage = localized !== undefined ? localized : runtime.statusMessage;
      const nextRuntime: ChatSessionRuntime = {
        ...runtime,
        statusMessage: nextStatusMessage,
        statusKind: isReadyClear ? undefined : kind,
        statusUpdatedAt: isReadyClear ? undefined : now,
        updatedAt: now,
      };
      if (
        runtime.activeAssistantId &&
        (kind === "provider_wait" || kind === "provider_retry" || kind === "provider_stalled") &&
        nextStatusMessage
      ) {
        return updateMessage(nextRuntime, runtime.activeAssistantId, (message) => ({
          ...message,
          parts: upsertProgressPart(message.parts, nextStatusMessage),
        }));
      }
      if (runtime.activeAssistantId && isReadyClear && isProviderStatusKind(runtime.statusKind)) {
        return updateMessage(nextRuntime, runtime.activeAssistantId, (message) => ({
          ...message,
          parts: withoutProgressParts(message.parts),
        }));
      }
      return nextRuntime;
    }

    case "error": {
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
        activeAssistantId: undefined,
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
        activeAssistantId: undefined,
        updatedAt: now,
      };
    }

    default:
      return runtime;
  }
}

