import { describe, expect, it } from "vitest";
import type { GatewayEvent } from "@hermes/protocol";
import { createEmptyChatRuntime, reduceGatewayEvent } from "./chat";
import { isRuntimeRunning } from "@/lib/session-activity";

const ev = (type: string, payload: Record<string, unknown> = {}) =>
  ({ type, session_id: "s1", payload }) as GatewayEvent;

describe("P0-9 turn timing across reconnect / resume", () => {
  it("keeps the real turn start from session.info instead of restarting at 0", () => {
    const runtime = reduceGatewayEvent(createEmptyChatRuntime(0), ev("session.info", { running: true, turn_started_at: 100 }), 130_000);
    expect(runtime.turnStartedAt).toBe(100_000);
  });

  it("does not record a 0 ms TTFT for a turn joined midway", () => {
    let runtime = reduceGatewayEvent(createEmptyChatRuntime(0), ev("session.info", { running: true, turn_started_at: 100 }), 130_000);
    runtime = reduceGatewayEvent(runtime, ev("message.delta", { text: "后半段" }), 130_100);
    runtime = reduceGatewayEvent(runtime, ev("message.complete", { text: "后半段", status: "complete" }), 131_000);
    const assistant = runtime.messages.find((m) => m.role === "assistant");
    expect(assistant?.metadata?.timing?.ttftMs).toBeUndefined();
    expect(assistant?.metadata?.timing?.durationMs).toBe(31_000);
  });

  it("still measures TTFT for a turn seen from the start", () => {
    let runtime = reduceGatewayEvent(createEmptyChatRuntime(0), ev("message.start"), 1_000);
    runtime = reduceGatewayEvent(runtime, ev("message.delta", { text: "好" }), 1_800);
    runtime = reduceGatewayEvent(runtime, ev("message.complete", { text: "好", status: "complete" }), 2_000);
    expect(runtime.messages.find((m) => m.role === "assistant")?.metadata?.timing?.ttftMs).toBe(800);
  });

  it("marks a turn joined midway as running so its completion is a busy→idle settle", () => {
    let runtime = reduceGatewayEvent(createEmptyChatRuntime(0), ev("session.info", { running: true, turn_started_at: 100 }), 130_000);
    expect(isRuntimeRunning(runtime)).toBe(true);
    runtime = reduceGatewayEvent(runtime, ev("message.complete", { text: "完成", status: "complete" }), 131_000);
    expect(isRuntimeRunning(runtime)).toBe(false);
    expect(runtime.normalCompletionCount).toBe(1);
  });

  it("does not reopen a settled turn from a stale running session.info", () => {
    let runtime = reduceGatewayEvent(createEmptyChatRuntime(0), ev("message.start"), 100_000);
    runtime = reduceGatewayEvent(runtime, ev("message.complete", { text: "好", status: "complete" }), 102_000);
    runtime = reduceGatewayEvent(runtime, ev("session.info", { running: true, turn_started_at: 100 }), 103_000);
    expect(isRuntimeRunning(runtime)).toBe(false);
  });

  it("ignores session.info for an idle session", () => {
    const empty = createEmptyChatRuntime(0);
    expect(reduceGatewayEvent(empty, ev("session.info", { running: false, turn_started_at: null }), 5).turnStartedAt).toBeUndefined();
  });
});
