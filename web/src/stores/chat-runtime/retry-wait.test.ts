import { describe, expect, it } from "vitest";
import type { GatewayEvent } from "@hermes/protocol";
import { createEmptyChatRuntime, reduceGatewayEvent } from "@/stores/chat";
import {
  formatRetryWaitLabel,
  parseRetryWaitPayload,
  retryWaitCumulativeElapsedMs,
  retryWaitRemainingSeconds,
} from "./retry-wait";

function ev(type: string, payload: Record<string, unknown>, sessionId = "s1"): GatewayEvent {
  return { type, session_id: sessionId, payload } as GatewayEvent;
}

describe("retry-wait state & reducer (H175)", () => {
  const baseNow = 1_800_000_000_000;

  it("parses structured retry fields from status.update and turn.phase", () => {
    let rt = createEmptyChatRuntime(baseNow);
    rt = reduceGatewayEvent(rt, ev("message.start", {}), baseNow);

    const retryAtMs = baseNow + 15_000;
    rt = reduceGatewayEvent(
      rt,
      ev("status.update", {
        kind: "provider_wait",
        text: "⏳ waiting on provider — retrying in 15s (attempt 2/3)",
        attempt: 2,
        max_attempts: 3,
        retry_in_s: 15,
        retry_at_ms: retryAtMs,
        can_retry_now: true,
      }),
      baseNow,
    );

    expect(rt.retryWait).toEqual({
      attempt: 2,
      maxAttempts: 3,
      retryInS: 15,
      firstWaitStartedAt: baseNow,
      attemptStartedAt: baseNow,
      carriedFromEarlierAttempt: false,
      retryAtMs,
      canRetryNow: true,
      reasonLabel: "模型响应异常",
    });
    expect(retryWaitRemainingSeconds(rt.retryWait!, baseNow + 1_000)).toBe(14);
    expect(formatRetryWaitLabel(rt.retryWait!, 14)).toBe("模型响应异常，第 2/3 次重试 · 14 秒后尝试");
    expect(formatRetryWaitLabel(rt.retryWait!, 0)).toBe("正在发起第 2/3 次重试…");
  });

  it("handles turn.phase rate_limited and clears retryWait on connecting/can_retry_now=false", () => {
    let rt = createEmptyChatRuntime(baseNow);
    rt = reduceGatewayEvent(rt, ev("message.start", {}), baseNow);

    rt = reduceGatewayEvent(
      rt,
      ev("turn.phase", {
        phase: "rate_limited",
        attempt: 1,
        max_attempts: 3,
        retry_in_s: 12,
        retry_at_ms: baseNow + 12_000,
        can_retry_now: true,
        reason: "Rate limited",
      }),
      baseNow,
    );
    expect(rt.retryWait?.reasonLabel).toBe("请求触发限流");
    expect(formatRetryWaitLabel(rt.retryWait!, 12)).toBe("请求触发限流，第 1/3 次重试 · 12 秒后尝试");

    rt = reduceGatewayEvent(
      rt,
      ev("turn.phase", { phase: "connecting", can_retry_now: false }),
      baseNow + 2_000,
    );
    expect(rt.retryWait).toBeUndefined();
  });

  it("extracts countdown and attempt counts from legacy Core text via regex fallback", () => {
    const parsedEn = parseRetryWaitPayload(
      {},
      "provider_wait",
      "⏳ waiting on provider — retrying in 15s (attempt 2/3)",
      baseNow,
    );
    expect(parsedEn.action).toBe("set");
    if (parsedEn.action === "set") {
      expect(parsedEn.state.attempt).toBe(2);
      expect(parsedEn.state.maxAttempts).toBe(3);
      expect(parsedEn.state.retryInS).toBe(15);
      expect(parsedEn.state.retryAtMs).toBe(baseNow + 15_000);
      expect(parsedEn.state.canRetryNow).toBe(true);
    }

    const parsedZh = parseRetryWaitPayload({}, "provider_retry", "⏳ 模型服务繁忙，15s 后重试 (第 1/5 次)", baseNow);
    expect(parsedZh.action).toBe("set");
    if (parsedZh.action === "set") {
      expect(parsedZh.state.attempt).toBe(1);
      expect(parsedZh.state.maxAttempts).toBe(5);
      expect(parsedZh.state.retryInS).toBe(15);
      expect(parsedZh.state.reasonLabel).toBe("模型服务繁忙");
    }

    // Ordinary first-chunk waiting notice (not a retry backoff) must NOT trigger retry countdown.
    const parsedPlainWait = parseRetryWaitPayload(
      {},
      "provider_wait",
      "⏳ waiting on demo-model — 25s waiting for the first stream chunk",
      baseNow,
    );
    expect(parsedPlainWait.action).toBe("none");
  });

  it("clears retryWait automatically on text delta, reasoning delta, tool.start, complete, and error", () => {
    const seedWaiting = () => {
      let rt = createEmptyChatRuntime(baseNow);
      rt = reduceGatewayEvent(rt, ev("message.start", {}), baseNow);
      return reduceGatewayEvent(
        rt,
        ev("status.update", {
          kind: "provider_wait",
          text: "⏳ waiting on provider — retrying in 15s (attempt 2/3)",
          attempt: 2,
          max_attempts: 3,
          retry_in_s: 15,
          retry_at_ms: baseNow + 15_000,
          can_retry_now: true,
        }),
        baseNow,
      );
    };

    expect(reduceGatewayEvent(seedWaiting(), ev("message.delta", { text: "你好" }), baseNow + 1000).retryWait).toBeUndefined();
    expect(reduceGatewayEvent(seedWaiting(), ev("reasoning.delta", { text: "先分析问题" }), baseNow + 1000).retryWait).toBeUndefined();
    expect(reduceGatewayEvent(seedWaiting(), ev("tool.start", { tool_id: "t1", name: "terminal" }), baseNow + 1000).retryWait).toBeUndefined();
    expect(reduceGatewayEvent(seedWaiting(), ev("status.update", { kind: "ready", text: "ready" }), baseNow + 1000).retryWait).toBeUndefined();
    expect(reduceGatewayEvent(seedWaiting(), ev("message.complete", { text: "done", status: "complete" }), baseNow + 1000).retryWait).toBeUndefined();
    expect(reduceGatewayEvent(seedWaiting(), ev("error", { message: "boom" }), baseNow + 1000).retryWait).toBeUndefined();
  });

  it("prefers relative duration (retry_in_s, delay_seconds, retry_after) over skewed server retry_at_ms", () => {
    // Server clock is 60s behind client clock: retry_at_ms appears in the past.
    const skewedPast = parseRetryWaitPayload(
      {
        attempt: 2,
        max_attempts: 3,
        retry_in_s: 15,
        retry_at_ms: baseNow - 45_000,
        can_retry_now: true,
      },
      "provider_retry",
      "retrying in 15s",
      baseNow,
    );
    expect(skewedPast.action).toBe("set");
    if (skewedPast.action === "set") {
      expect(skewedPast.state.retryAtMs).toBe(baseNow + 15_000);
      expect(retryWaitRemainingSeconds(skewedPast.state, baseNow)).toBe(15);
    }

    // Supports delay_seconds and retry_after relative fields too.
    const fromDelaySeconds = parseRetryWaitPayload(
      {
        attempt: 1,
        max_attempts: 4,
        delay_seconds: 20,
        retry_at_ms: baseNow - 10_000,
        can_retry_now: true,
      },
      "provider_retry",
      "",
      baseNow,
    );
    expect(fromDelaySeconds.action).toBe("set");
    if (fromDelaySeconds.action === "set") {
      expect(fromDelaySeconds.state.retryInS).toBe(20);
      expect(fromDelaySeconds.state.retryAtMs).toBe(baseNow + 20_000);
      expect(retryWaitRemainingSeconds(fromDelaySeconds.state, baseNow + 3_000)).toBe(17);
    }

    const fromRetryAfter = parseRetryWaitPayload(
      {
        retry_after: 9,
        retry_at_ms: baseNow + 120_000,
        can_retry_now: true,
      },
      "rate_limited",
      "429",
      baseNow,
    );
    expect(fromRetryAfter.action).toBe("set");
    if (fromRetryAfter.action === "set") {
      expect(fromRetryAfter.state.retryInS).toBe(9);
      expect(fromRetryAfter.state.retryAtMs).toBe(baseNow + 9_000);
      expect(retryWaitRemainingSeconds(fromRetryAfter.state, baseNow)).toBe(9);
    }
  });

  it("does not clear retryWait when unrelated non-provider status.update events arrive", () => {
    let rt = createEmptyChatRuntime(baseNow);
    rt = reduceGatewayEvent(rt, ev("message.start", {}), baseNow);
    rt = reduceGatewayEvent(
      rt,
      ev("status.update", {
        kind: "provider_retry",
        text: "⏳ 模型响应异常，15s 后重试 (attempt 2/3)",
        attempt: 2,
        max_attempts: 3,
        retry_in_s: 15,
        can_retry_now: true,
      }),
      baseNow,
    );
    expect(rt.retryWait?.attempt).toBe(2);

    // Non-provider status updates (lifecycle, warn, status, compressing) must NOT clear retryWait.
    for (const nonProvider of [
      { kind: "status", text: "background sync" },
      { kind: "lifecycle", text: "heartbeat" },
      { kind: "warn", text: "memory warning" },
      { kind: "compressing", text: "" },
    ]) {
      rt = reduceGatewayEvent(rt, ev("status.update", nonProvider), baseNow + 1_000);
      expect(rt.retryWait).toBeDefined();
      expect(rt.retryWait?.attempt).toBe(2);
      expect(rt.retryWait?.retryAtMs).toBe(baseNow + 15_000);
    }

    // Explicit provider retry clear (can_retry_now: false) clears retryWait.
    rt = reduceGatewayEvent(
      rt,
      ev("status.update", { kind: "provider_retry", can_retry_now: false, text: "" }),
      baseNow + 2_000,
    );
    expect(rt.retryWait).toBeUndefined();
  });

  it("preserves firstWaitStartedAt across consecutive retry attempts and resets only after clearing (H247 0.5)", () => {
    let rt = createEmptyChatRuntime(baseNow);
    rt = reduceGatewayEvent(rt, ev("message.start", {}), baseNow);

    // Attempt 1 at T+0 (15s wait)
    rt = reduceGatewayEvent(
      rt,
      ev("turn.phase", {
        phase: "rate_limited",
        attempt: 1,
        max_attempts: 3,
        retry_in_s: 15,
        can_retry_now: true,
      }),
      baseNow,
    );
    expect(rt.retryWait?.firstWaitStartedAt).toBe(baseNow);

    // Attempt 2 arrives at T+15s (30s wait) — MUST preserve original anchor at baseNow
    rt = reduceGatewayEvent(
      rt,
      ev("turn.phase", {
        phase: "retrying",
        attempt: 2,
        max_attempts: 3,
        retry_in_s: 30,
        can_retry_now: true,
        reason: "Rate limited",
      }),
      baseNow + 15_000,
    );
    expect(rt.retryWait?.firstWaitStartedAt).toBe(baseNow);
    expect(retryWaitCumulativeElapsedMs(rt.retryWait!, baseNow + 20_000)).toBe(20_000);
    expect(formatRetryWaitLabel(rt.retryWait!, 25, false, baseNow + 20_000)).toBe(
      "请求触发限流，第 2/3 次重试 · 25 秒后尝试 · 已累计等待 0:20",
    );

    // Attempt 3 arrives at T+45s via status.update — anchor STILL preserved
    rt = reduceGatewayEvent(
      rt,
      ev("status.update", {
        kind: "provider_retry",
        text: "retrying in 60s (attempt 3/3)",
        attempt: 3,
        max_attempts: 3,
        retry_in_s: 60,
        can_retry_now: true,
      }),
      baseNow + 45_000,
    );
    expect(rt.retryWait?.firstWaitStartedAt).toBe(baseNow);
    expect(retryWaitCumulativeElapsedMs(rt.retryWait!, baseNow + 65_000)).toBe(65_000);
    expect(formatRetryWaitLabel(rt.retryWait!, 40, false, baseNow + 65_000)).toContain("已累计等待 1:05");

    // Once cleared by ready, a brand new retry cycle gets a fresh anchor
    rt = reduceGatewayEvent(rt, ev("status.update", { kind: "ready", text: "ready" }), baseNow + 70_000);
    expect(rt.retryWait).toBeUndefined();
    rt = reduceGatewayEvent(
      rt,
      ev("turn.phase", { phase: "rate_limited", attempt: 1, max_attempts: 3, retry_in_s: 10, can_retry_now: true }),
      baseNow + 100_000,
    );
    expect(rt.retryWait?.firstWaitStartedAt).toBe(baseNow + 100_000);
  });

  it("formats long reset windows using local timezone (HH:MM today, MM-DD HH:MM cross-day)", () => {
    const todayNow = new Date(2026, 11, 29, 10, 0, 0).getTime();
    const sameDayReset = new Date(2026, 11, 29, 10, 15, 0).getTime();
    const parsedSameDay = parseRetryWaitPayload(
      {
        attempt: 1,
        max_attempts: 3,
        retry_in_s: 900,
        reset_at: new Date(sameDayReset).toISOString(),
        can_retry_now: true,
      },
      "rate_limited",
      "Rate limited",
      todayNow,
    );
    expect(parsedSameDay.action).toBe("set");
    if (parsedSameDay.action === "set") {
      expect(parsedSameDay.state.resetAtMs).toBe(sameDayReset);
      expect(formatRetryWaitLabel(parsedSameDay.state, 900, false, todayNow)).toBe(
        "请求触发限流，第 1/3 次重试 · 预计 10:15 恢复（约 15 分钟后）",
      );
    }

    const lateNightNow = new Date(2026, 11, 29, 23, 30, 0).getTime();
    const nextDayReset = new Date(2026, 11, 30, 1, 0, 0).getTime();
    const parsedCrossDay = parseRetryWaitPayload(
      {
        attempt: 1,
        max_attempts: 2,
        reset_at_ms: nextDayReset,
        can_retry_now: true,
      },
      "rate_limited",
      "Rate limited",
      lateNightNow,
    );
    expect(parsedCrossDay.action).toBe("set");
    if (parsedCrossDay.action === "set") {
      expect(formatRetryWaitLabel(parsedCrossDay.state, 5_400, false, lateNightNow)).toBe(
        "请求触发限流，第 1/2 次重试 · 预计 12-30 01:00 恢复（约 1 小时 30 分钟后）",
      );
      // Even 2 seconds later on attempt 1 (without retry_in_s, only reset_at_ms),
      // carriedFromEarlierAttempt is false so it MUST NOT falsely append `已累计等待 0:02` (P1-5).
      expect(parsedCrossDay.state.carriedFromEarlierAttempt).toBe(false);
      expect(formatRetryWaitLabel(parsedCrossDay.state, 5_398, false, lateNightNow + 2_000)).not.toContain(
        "已累计等待",
      );
    }
  });

  it("preserves firstWaitStartedAt across legacy thinking_callback wait notices in reducer.ts (P1-5)", () => {
    let rt = createEmptyChatRuntime(baseNow);
    rt = reduceGatewayEvent(rt, ev("message.start", {}), baseNow);

    // Attempt 1 via legacy thinking_callback wait notice
    rt = reduceGatewayEvent(
      rt,
      ev("reasoning.delta", {
        text: "⏳ waiting on provider — retrying in 15s (attempt 1/3)",
      }),
      baseNow,
    );
    expect(rt.retryWait?.firstWaitStartedAt).toBe(baseNow);
    expect(rt.retryWait?.carriedFromEarlierAttempt).toBe(false);

    // Attempt 2 arrives 15s later via legacy thinking_callback wait notice — anchor preserved!
    rt = reduceGatewayEvent(
      rt,
      ev("reasoning.delta", {
        text: "⏳ waiting on provider — retrying in 30s (attempt 2/3)",
      }),
      baseNow + 15_000,
    );
    expect(rt.retryWait?.firstWaitStartedAt).toBe(baseNow);
    expect(rt.retryWait?.attemptStartedAt).toBe(baseNow + 15_000);
    expect(rt.retryWait?.carriedFromEarlierAttempt).toBe(true);
    expect(formatRetryWaitLabel(rt.retryWait!, 25, false, baseNow + 20_000)).toContain("已累计等待 0:20");
  });

  it("handles status.update(kind=reasoning_adjusted) as a deduplicated Chinese system notice without retry countdown or fallback", () => {
    let rt = createEmptyChatRuntime(baseNow);
    rt = reduceGatewayEvent(rt, ev("message.start", {}), baseNow);

    // 1. Clean localized Chinese text from Core -> subtle system notice, no retryWait, no fallback statusKind
    rt = reduceGatewayEvent(
      rt,
      ev("status.update", {
        kind: "reasoning_adjusted",
        text: "当前模型不支持「中」，本次已改用「高」。",
        provider: "custom",
        model: "deepseek-v4.1-flash",
      }),
      baseNow + 500,
    );
    expect(rt.retryWait).toBeUndefined();
    expect(rt.statusKind).not.toBe("fallback");
    const systemNotices = () => rt.messages.filter((m) => m.role === "system");
    expect(systemNotices()).toHaveLength(1);
    expect(systemNotices()[0]?.parts).toEqual([
      { type: "notice", level: "system", text: "当前模型不支持「中」，本次已改用「高」。" },
    ]);

    // 2. Duplicate event on same session/route -> deduplicated (still 1 notice)
    rt = reduceGatewayEvent(
      rt,
      ev("status.update", {
        kind: "reasoning_adjusted",
        text: "当前模型不支持「中」，本次已改用「高」。",
        provider: "custom",
        model: "deepseek-v4.1-flash",
      }),
      baseNow + 1_000,
    );
    expect(systemNotices()).toHaveLength(1);

    // 3. Raw English validation error with structured fields -> localized to Chinese, never leaking raw English
    rt = reduceGatewayEvent(
      rt,
      ev("status.update", {
        kind: "reasoning_adjusted",
        text: "DeepSeek V4.1 reasoning_effort must be low, high, xhigh, max",
        requested_effort: "none",
        applied_effort: "low",
        provider: "custom",
        model: "deepseek-v4.1-flash",
      }),
      baseNow + 1_500,
    );
    expect(systemNotices()).toHaveLength(2);
    expect(systemNotices()[1]?.parts).toEqual([
      { type: "notice", level: "system", text: "当前模型无法关闭思考，已使用最低档。" },
    ]);

    // 4. Omitted action with raw English text -> safe Chinese fallback
    rt = reduceGatewayEvent(
      rt,
      ev("status.update", {
        kind: "reasoning_adjusted",
        text: "Unknown parameter: 'reasoning_effort'",
        action: "omitted",
        provider: "custom",
        model: "other-model",
      }),
      baseNow + 2_000,
    );
    expect(systemNotices()).toHaveLength(3);
    expect(systemNotices()[2]?.parts).toEqual([
      { type: "notice", level: "system", text: "当前模型不支持指定思考深度，已使用模型默认设置。" },
    ]);
  });
});
