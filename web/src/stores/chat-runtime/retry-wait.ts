import {
  formatCumulativeWaitClock,
  formatLocalResetTime,
  formatRemainingDurationZh,
  parseTimestampMs,
} from "@/lib/local-clock";
import type { RetryWaitState } from "./types";

declare module "./types" {
  interface RetryWaitState {
    /** Epoch ms when the first wait in this consecutive retry chain began (never resets on attempt 2/3). */
    firstWaitStartedAt?: number;
    /** Epoch ms when the current retry attempt's wait started. */
    attemptStartedAt?: number;
    /** True only when `firstWaitStartedAt` was carried over from an earlier retry attempt in the chain. */
    carriedFromEarlierAttempt?: boolean;
    /** Optional provider-declared absolute reset epoch ms for long rate-limit windows. */
    resetAtMs?: number;
  }
}

const LONG_RESET_WINDOW_SECONDS = 120;

function finitePositiveNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

function finitePositiveInt(value: unknown): number | undefined {
  const num = finitePositiveNumber(value);
  return num !== undefined ? Math.round(num) : undefined;
}

function deriveRetryReasonLabel(kindOrPhase: string, reason: string, text: string): string {
  const combined = `${reason} ${text}`;
  if (kindOrPhase === "rate_limited" || /rate\s*limit|触发限流|被限流|429/i.test(combined)) {
    return "请求触发限流";
  }
  if (/overloaded|temporarily unavailable|free model is busy|服务繁忙|不可用/i.test(combined)) {
    return "模型服务繁忙";
  }
  return "模型响应异常";
}

// Legacy Core fallback regexes when structured fields are absent:
// - `⏳ waiting on provider — retrying in 15s (attempt 2/3)`
// - `⏳ Provider temporarily unavailable — retrying automatically in 30s (cycle 1/5)`
// - `⏱️ Rate limited. Waiting 12.5s (attempt 2/3)...`
// - `⏳ 模型响应异常，15s 后重试 (attempt 2/3)` / `被限流，15 秒后重试`
const LEGACY_RETRY_WAIT_SECONDS_RE =
  /(?:retrying(?:\s+automatically)?\s+in|waiting)\s+(\d+(?:\.\d+)?)\s*s\b|(\d+(?:\.\d+)?)\s*(?:s|秒)\s*后(?:自动)?(?:重试|尝试)/i;
const LEGACY_RETRY_ATTEMPT_PAIR_RE =
  /(?:attempt|cycle|retry)\s*(\d+)\s*\/\s*(\d+)|第\s*(\d+)\s*\/\s*(\d+)\s*次/i;
const LEGACY_RETRY_ATTEMPT_SINGLE_RE = /重试第\s*(\d+)\s*次|第\s*(\d+)\s*次重试/;
const LEGACY_RETRY_SIGNAL_RE =
  /retrying|rate\s*limit|overloaded|temporarily unavailable|重试|限流|服务繁忙/i;

export type RetryWaitParseResult =
  | { action: "set"; state: RetryWaitState }
  | { action: "clear" }
  | { action: "none" };

/**
 * Parse retry wait countdown metadata from a `status.update`, `turn.phase`, or legacy
 * wait-notice payload. Prefers Core P-208 structured fields (`retry_at_ms`, `retry_in_s`,
 * `attempt`, `max_attempts`, `can_retry_now`) and gracefully falls back to regex extraction
 * on legacy Core text.
 */
export function parseRetryWaitPayload(
  payload: Record<string, unknown>,
  kindOrPhase: string,
  text: string,
  now: number,
  previous?: RetryWaitState,
): RetryWaitParseResult {
  if (payload.can_retry_now === false) {
    return { action: "clear" };
  }

  const carriedFromEarlierAttempt =
    typeof previous?.firstWaitStartedAt === "number" && Number.isFinite(previous.firstWaitStartedAt);
  const firstWaitStartedAt = carriedFromEarlierAttempt ? previous!.firstWaitStartedAt! : now;
  const attemptStartedAt = now;
  const rawResetAt = payload.reset_at ?? payload.reset_at_ms ?? payload.resets_at;
  const parsedResetAtMs =
    typeof rawResetAt === "number" || typeof rawResetAt === "string" || rawResetAt instanceof Date
      ? parseTimestampMs(rawResetAt)
      : null;
  const resetAtMs = parsedResetAtMs !== null && parsedResetAtMs > now ? parsedResetAtMs : undefined;

  const reason = typeof payload.reason === "string" ? payload.reason : "";
  const structuredAttempt = finitePositiveInt(payload.attempt);
  const structuredMax = finitePositiveInt(payload.max_attempts);
  // Prefer relative duration fields (`retry_in_s` / `delay_seconds` / `retry_after`)
  // anchored to local receive time `now` over server absolute `retry_at_ms` so
  // client/server clock skew cannot jump the countdown to 0 or negative.
  const structuredInS =
    finitePositiveNumber(payload.retry_in_s) ??
    finitePositiveNumber(payload.delay_seconds) ??
    finitePositiveNumber(payload.retry_after);
  const structuredAtMs = finitePositiveNumber(payload.retry_at_ms);
  const hasStructured =
    structuredInS !== undefined ||
    structuredAtMs !== undefined ||
    resetAtMs !== undefined ||
    payload.can_retry_now === true;

  if (hasStructured) {
    const retryAtMs =
      structuredInS !== undefined
        ? now + Math.round(structuredInS * 1000)
        : structuredAtMs !== undefined
          ? Math.round(structuredAtMs)
          : resetAtMs !== undefined
            ? resetAtMs
            : now;
    return {
      action: "set",
      state: {
        ...(structuredAttempt !== undefined ? { attempt: structuredAttempt } : {}),
        ...(structuredMax !== undefined ? { maxAttempts: structuredMax } : {}),
        ...(structuredInS !== undefined ? { retryInS: structuredInS } : {}),
        ...(resetAtMs !== undefined ? { resetAtMs } : {}),
        firstWaitStartedAt,
        attemptStartedAt,
        carriedFromEarlierAttempt,
        retryAtMs,
        canRetryNow: payload.can_retry_now !== false,
        reasonLabel: deriveRetryReasonLabel(kindOrPhase, reason, text),
      },
    };
  }

  // Legacy Core fallback: extract countdown seconds and attempt counts from retry text.
  const trimmed = text.trim();
  if (!trimmed || !LEGACY_RETRY_SIGNAL_RE.test(trimmed)) {
    return { action: "none" };
  }
  const waitMatch = LEGACY_RETRY_WAIT_SECONDS_RE.exec(trimmed);
  const rawSeconds = waitMatch?.[1] ?? waitMatch?.[2];
  const parsedSeconds = rawSeconds ? Number.parseFloat(rawSeconds) : Number.NaN;
  if (!Number.isFinite(parsedSeconds) || parsedSeconds <= 0) {
    return { action: "none" };
  }

  let attempt: number | undefined;
  let maxAttempts: number | undefined;
  const pairMatch = LEGACY_RETRY_ATTEMPT_PAIR_RE.exec(trimmed);
  if (pairMatch) {
    const a = Number.parseInt(pairMatch[1] ?? pairMatch[3] ?? "", 10);
    const m = Number.parseInt(pairMatch[2] ?? pairMatch[4] ?? "", 10);
    if (Number.isFinite(a) && a > 0) attempt = a;
    if (Number.isFinite(m) && m > 0) maxAttempts = m;
  } else {
    const singleMatch = LEGACY_RETRY_ATTEMPT_SINGLE_RE.exec(trimmed);
    const a = Number.parseInt(singleMatch?.[1] ?? singleMatch?.[2] ?? "", 10);
    if (Number.isFinite(a) && a > 0) attempt = a;
  }

  return {
    action: "set",
    state: {
      ...(attempt !== undefined ? { attempt } : {}),
      ...(maxAttempts !== undefined ? { maxAttempts } : {}),
      retryInS: parsedSeconds,
      firstWaitStartedAt,
      attemptStartedAt,
      carriedFromEarlierAttempt,
      retryAtMs: now + Math.round(parsedSeconds * 1000),
      canRetryNow: true,
      reasonLabel: deriveRetryReasonLabel(kindOrPhase, reason, trimmed),
    },
  };
}

export function retryWaitRemainingSeconds(retryWait: RetryWaitState, nowMs: number): number {
  const remainingMs = retryWait.retryAtMs - nowMs;
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) return 0;
  return Math.ceil(remainingMs / 1000);
}

/**
 * Total elapsed wait duration across consecutive retry attempts, anchored to
 * `firstWaitStartedAt` so attempt 2/3 never resets elapsed time back to `0:01`.
 */
export function retryWaitCumulativeElapsedMs(retryWait: RetryWaitState, nowMs: number): number {
  if (typeof retryWait.firstWaitStartedAt !== "number" || !Number.isFinite(retryWait.firstWaitStartedAt)) {
    return 0;
  }
  return Math.max(0, nowMs - retryWait.firstWaitStartedAt);
}

export function formatRetryWaitLabel(
  retryWait: RetryWaitState,
  remainingSeconds: number,
  retryingNow = false,
  nowMs?: number,
): string {
  const attemptSeq =
    retryWait.attempt !== undefined && retryWait.maxAttempts !== undefined
      ? `第 ${retryWait.attempt}/${retryWait.maxAttempts} 次重试`
      : retryWait.attempt !== undefined
        ? `第 ${retryWait.attempt} 次重试`
        : "自动重试";

  if (retryingNow || remainingSeconds <= 0) {
    if (retryWait.attempt !== undefined && retryWait.maxAttempts !== undefined) {
      return `正在发起第 ${retryWait.attempt}/${retryWait.maxAttempts} 次重试…`;
    }
    if (retryWait.attempt !== undefined) {
      return `正在发起第 ${retryWait.attempt} 次重试…`;
    }
    return "正在发起重试…";
  }

  const lead = retryWait.reasonLabel || "模型响应异常";
  const effectiveNowMs = nowMs ?? (retryWait.retryAtMs - remainingSeconds * 1000);
  const longResetTargetMs =
    retryWait.resetAtMs !== undefined && retryWait.resetAtMs - effectiveNowMs >= LONG_RESET_WINDOW_SECONDS * 1000
      ? retryWait.resetAtMs
      : remainingSeconds >= LONG_RESET_WINDOW_SECONDS
        ? retryWait.retryAtMs
        : undefined;

  let baseLabel: string;
  if (longResetTargetMs !== undefined) {
    const localClock = formatLocalResetTime(longResetTargetMs, effectiveNowMs);
    const remainingForTarget = Math.max(
      remainingSeconds,
      Math.ceil((longResetTargetMs - effectiveNowMs) / 1000),
    );
    const approx = formatRemainingDurationZh(remainingForTarget);
    baseLabel = localClock
      ? `${lead}，${attemptSeq} · 预计 ${localClock} 恢复（约 ${approx}后）`
      : `${lead}，${attemptSeq} · 约 ${approx}后尝试`;
  } else {
    baseLabel = `${lead}，${attemptSeq} · ${remainingSeconds} 秒后尝试`;
  }

  // Append cumulative wait time ONLY when this wait explicitly carried an anchor from
  // a previous retry attempt (never on attempt 1, even when retry_in_s is absent and only reset_at exists).
  if (retryWait.carriedFromEarlierAttempt && retryWait.firstWaitStartedAt !== undefined) {
    const cumulativeMs = retryWaitCumulativeElapsedMs(retryWait, effectiveNowMs);
    if (cumulativeMs >= 1_000) {
      return `${baseLabel} · 已累计等待 ${formatCumulativeWaitClock(cumulativeMs)}`;
    }
  }

  return baseLabel;
}

import {
  appendNoticeMessage,
  isProviderStatusKind,
  localizeReasoningAdjustedNotice,
  localizeStatusUpdate,
  updateMessage,
  upsertProgressPart,
  withoutProgressParts,
} from "./parts";
import type { ChatSessionRuntime } from "./types";

export function reduceStatusUpdateEvent(
  runtime: ChatSessionRuntime,
  payload: Record<string, unknown>,
  now: number,
  sessionId = "",
): ChatSessionRuntime {
  const kind = typeof payload.kind === "string" ? payload.kind : "status";
  const text = typeof payload.text === "string" ? payload.text : "";
  if (kind === "reasoning_adjusted") {
    const noticeText = localizeReasoningAdjustedNotice(payload, text);
    const explicitKey =
      typeof payload.dedupe_key === "string" && payload.dedupe_key.trim()
        ? payload.dedupe_key.trim()
        : typeof payload.key === "string" && payload.key.trim()
          ? payload.key.trim()
          : "";
    const provider = typeof payload.provider === "string" ? payload.provider : (runtime.route?.provider ?? "");
    const model = typeof payload.model === "string" ? payload.model : (runtime.route?.model ?? "");
    const dedupeKey = explicitKey || `${provider}:${model}|${noticeText}`;
    const alreadySeen =
      Boolean(runtime.seenReasoningAdjustments?.includes(dedupeKey)) ||
      runtime.messages.some(
        (msg) =>
          msg.role === "system" &&
          msg.parts.some((part) => part.type === "notice" && part.text === noticeText),
      );
    if (alreadySeen) return runtime;
    const nextSeen = [...(runtime.seenReasoningAdjustments ?? []), dedupeKey].slice(-32);
    const targetSessionId = sessionId || runtime.messages[0]?.sessionId || "";
    return {
      ...appendNoticeMessage(runtime, targetSessionId, now, noticeText, "system"),
      seenReasoningAdjustments: nextSeen,
      updatedAt: now,
    };
  }
  const isReadyClear = kind === "ready" || text === "ready";
  const isProviderKind =
    kind === "provider_wait" || kind === "provider_retry" || kind === "provider_stalled";
  // Only explicit `ready` or provider retry/wait/stalled status updates may update or
  // clear `retryWait`. Unrelated non-provider `status.update` events (lifecycle, warn,
  // compressing, generic status) must preserve an active retry countdown.
  let nextRetryWait = runtime.retryWait;
  if (isReadyClear) {
    nextRetryWait = undefined;
  } else if (isProviderKind) {
    const parsedRetry = parseRetryWaitPayload(payload, kind, text, now, runtime.retryWait);
    nextRetryWait = parsedRetry.action === "set" ? parsedRetry.state : undefined;
  }
  const localized = localizeStatusUpdate(kind, text);
  const nextStatusMessage = localized !== undefined ? localized : runtime.statusMessage;
  const nextRuntime: ChatSessionRuntime = {
    ...runtime,
    statusMessage: nextStatusMessage,
    statusKind: isReadyClear ? undefined : kind,
    statusUpdatedAt: isReadyClear ? undefined : now,
    retryWait: nextRetryWait,
    updatedAt: now,
  };
  if (runtime.activeAssistantId && isProviderKind && nextStatusMessage) {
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

export function reduceTurnPhaseEvent(
  runtime: ChatSessionRuntime,
  payload: Record<string, unknown>,
  now: number,
): ChatSessionRuntime {
  const phase = typeof payload.phase === "string" ? payload.phase.trim() : "";
  if (!phase) return runtime;
  const text = typeof payload.text === "string" ? payload.text : "";
  if (phase === "retrying" || phase === "rate_limited") {
    const parsedRetry = parseRetryWaitPayload(payload, phase, text, now, runtime.retryWait);
    if (parsedRetry.action === "clear") {
      return runtime.retryWait !== undefined
        ? { ...runtime, retryWait: undefined, updatedAt: now }
        : runtime;
    }
    if (parsedRetry.action === "set") {
      const retryState = parsedRetry.state;
      const displayLabel = formatRetryWaitLabel(
        retryState,
        retryWaitRemainingSeconds(retryState, now),
        false,
        now,
      );
      const nextRuntime: ChatSessionRuntime = {
        ...runtime,
        statusMessage: displayLabel,
        statusKind: "provider_retry",
        statusUpdatedAt: now,
        retryWait: retryState,
        updatedAt: now,
      };
      if (runtime.activeAssistantId) {
        return updateMessage(nextRuntime, runtime.activeAssistantId, (message) => ({
          ...message,
          parts: upsertProgressPart(message.parts, displayLabel),
        }));
      }
      return nextRuntime;
    }
    return runtime;
  }
  if (runtime.retryWait !== undefined) {
    const clearStatus =
      runtime.statusKind === "provider_retry" || runtime.statusKind === "provider_wait";
    const nextRuntime: ChatSessionRuntime = {
      ...runtime,
      retryWait: undefined,
      ...(clearStatus ? { statusMessage: "", statusKind: undefined, statusUpdatedAt: undefined } : {}),
      updatedAt: now,
    };
    if (runtime.activeAssistantId && clearStatus) {
      return updateMessage(nextRuntime, runtime.activeAssistantId, (message) => ({
        ...message,
        parts: withoutProgressParts(message.parts),
      }));
    }
    return nextRuntime;
  }
  return runtime;
}
