import { describe, expect, it } from "vitest";
import { createDebugStreamCoalescer, type CoalescedDelta } from "./debug-stream-coalescer";

describe("createDebugStreamCoalescer", () => {
  it("absorbs streaming deltas and emits one summary when the stream ends", () => {
    const out: CoalescedDelta[] = [];
    let t = 1000;
    const c = createDebugStreamCoalescer((e) => out.push(e), () => t++);
    for (let i = 0; i < 300; i += 1) expect(c.accept("reasoning.delta", "s1", { text: "ab" })).toBe(true);
    for (let i = 0; i < 20; i += 1) expect(c.accept("message.delta", "s1", { text: "x" })).toBe(true);
    expect(out).toHaveLength(0);
    expect(c.accept("message.complete", "s1", {})).toBe(false);
    expect(out.map((e) => [e.eventType, e.count, e.chars])).toEqual([
      ["reasoning.delta", 300, 600],
      ["message.delta", 20, 20],
    ]);
  });

  it("keeps sessions apart and flushes the rest on demand", () => {
    const out: CoalescedDelta[] = [];
    const c = createDebugStreamCoalescer((e) => out.push(e));
    c.accept("reasoning.delta", "a", {});
    c.accept("reasoning.delta", "b", {});
    c.accept("tool.start", "a", {});
    expect(out.map((e) => e.sessionId)).toEqual(["a"]);
    c.flushAll();
    expect(out.map((e) => e.sessionId)).toEqual(["a", "b"]);
  });

  it("passes non-delta events through untouched", () => {
    const out: CoalescedDelta[] = [];
    const c = createDebugStreamCoalescer((e) => out.push(e));
    expect(c.accept("gateway.ready", null, {})).toBe(false);
    expect(out).toHaveLength(0);
  });
});
