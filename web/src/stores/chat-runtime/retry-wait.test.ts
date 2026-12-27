import { describe, expect, it } from "vitest";
import type { GatewayEvent } from "@hermes/protocol";
import { createEmptyChatRuntime, reduceGatewayEvent } from "@/stores/chat";
import { formatRetryWaitLabel, parseRetryWaitPayload, retryWaitRemainingSeconds } from "./retry-wait";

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
});
