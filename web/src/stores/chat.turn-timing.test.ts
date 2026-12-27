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

describe("provider wait notices and TTFT accuracy", () => {
  it("surfaces status.update provider_wait without polluting turnFirstTokenAt", () => {
    let runtime = reduceGatewayEvent(createEmptyChatRuntime(0), ev("message.start"), 1_000);
    runtime = reduceGatewayEvent(
      runtime,
      ev("status.update", { kind: "provider_wait", text: "仍在等待 demo-model 响应（已 25 秒）…" }),
      26_000,
    );

    expect(runtime.statusKind).toBe("provider_wait");
    expect(runtime.statusMessage).toBe("仍在等待 demo-model 响应（已 25 秒）…");
    expect(runtime.turnFirstTokenAt).toBeUndefined();
    expect(runtime.messages.find((m) => m.role === "assistant")?.parts).toEqual([
      { type: "progress", text: "仍在等待 demo-model 响应（已 25 秒）…" },
    ]);

    runtime = reduceGatewayEvent(runtime, ev("message.delta", { text: "在的" }), 71_000);
    expect(runtime.turnFirstTokenAt).toBe(71_000);
    expect(runtime.statusKind).toBeUndefined();
    expect(runtime.statusMessage).toBe("");

    runtime = reduceGatewayEvent(runtime, ev("message.complete", { text: "在的", status: "complete" }), 72_000);
    const assistant = runtime.messages.find((m) => m.role === "assistant");
    expect(assistant?.metadata?.timing?.ttftMs).toBe(70_000);
    expect(assistant?.metadata?.timing?.durationMs).toBe(71_000);
  });

  it("does not pollute turnFirstTokenAt or reasoning when legacy Core emits wait_notice over thinking.delta", () => {
    let runtime = reduceGatewayEvent(createEmptyChatRuntime(0), ev("message.start"), 1_000);
    runtime = reduceGatewayEvent(
      runtime,
      ev("thinking.delta", {
        text: "⏳ waiting on demo-model — 60s waiting for the first stream chunk (auto-reconnect: stream stale watchdog in 240s)",
      }),
      61_000,
    );

    expect(runtime.turnFirstTokenAt).toBeUndefined();
    expect(runtime.statusKind).toBe("provider_wait");
    expect(runtime.statusMessage).toContain("等待");
    const streamingAssistant = runtime.messages.find((m) => m.role === "assistant");
    expect(streamingAssistant?.parts.some((p) => p.type === "reasoning")).toBe(false);
    expect(streamingAssistant?.parts.some((p) => p.type === "progress")).toBe(true);

    // Near-deadline update & prefill progress must also stay out of reasoning and TTFT.
    runtime = reduceGatewayEvent(
      runtime,
      ev("thinking.delta", {
        text: "⏳ still waiting on demo-model — 75s waiting for the first provider event (auto-reconnect: TTFB watchdog in 10s)",
      }),
      76_000,
    );
    expect(runtime.turnFirstTokenAt).toBeUndefined();

    runtime = reduceGatewayEvent(
      runtime,
      ev("thinking.delta", { text: "⚙ processing prompt — 42%" }),
      78_000,
    );
    expect(runtime.turnFirstTokenAt).toBeUndefined();
    expect(runtime.statusKind).toBe("provider_wait");

    // Reconnect wait notice maps to provider_retry without polluting TTFT.
    runtime = reduceGatewayEvent(
      runtime,
      ev("thinking.delta", { text: "⚠ no output from provider for 90s — reconnecting..." }),
      91_000,
    );
    expect(runtime.turnFirstTokenAt).toBeUndefined();
    expect(runtime.statusKind).toBe("provider_retry");

    // Real first reasoning token records accurate TTFT.
    runtime = reduceGatewayEvent(runtime, ev("reasoning.delta", { text: "先分析问题" }), 95_000);
    expect(runtime.turnFirstTokenAt).toBe(95_000);
    expect(runtime.statusKind).toBeUndefined();

    runtime = reduceGatewayEvent(runtime, ev("message.delta", { text: "回答好了" }), 96_000);
    runtime = reduceGatewayEvent(runtime, ev("message.complete", { text: "回答好了", status: "complete" }), 97_000);
    const assistant = runtime.messages.find((m) => m.role === "assistant");
    expect(assistant?.metadata?.timing?.ttftMs).toBe(94_000);
  });

  it("clears provider_wait progress when tool.start arrives", () => {
    let runtime = reduceGatewayEvent(createEmptyChatRuntime(0), ev("message.start"), 1_000);
    runtime = reduceGatewayEvent(
      runtime,
      ev("status.update", { kind: "provider_wait", text: "仍在等待 demo-model 响应（已 25 秒）…" }),
      26_000,
    );
    expect(
      runtime.messages.find((m) => m.role === "assistant")?.parts.some((p) => p.type === "progress"),
    ).toBe(true);
    runtime = reduceGatewayEvent(
      runtime,
      ev("tool.start", { tool_id: "t1", name: "read_file" }),
      30_000,
    );

    expect(runtime.statusKind).toBeUndefined();
    const assistant = runtime.messages.find((m) => m.role === "assistant");
    expect(assistant?.parts.some((p) => p.type === "progress")).toBe(false);
    expect(assistant?.parts.some((p) => p.type === "tool" && p.name === "read_file")).toBe(true);
  });
});
