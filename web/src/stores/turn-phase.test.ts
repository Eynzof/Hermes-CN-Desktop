import { describe, expect, it } from "vitest";
import { createStore } from "jotai";
import { parseGatewayEvent, type GatewayEvent } from "@hermes/protocol";
import {
  reduceTurnPhase,
  routeTurnPhaseGatewayEventAtom,
  turnPhaseBySessionAtom,
} from "./turn-phase";

const ev = (type: string, session_id: string | undefined, payload?: unknown): GatewayEvent =>
  parseGatewayEvent({ type, session_id, payload });

describe("turn-phase store (Core P-096)", () => {
  it("parses turn.phase as a known event and keeps the Chinese text", () => {
    const e = ev("turn.phase", "s1", { phase: "retrying", text: "重试第 2 次（APITimeoutError），4.5 秒后", attempt: 2, max_attempts: 3, retry_in_s: 4.5, reason: "APITimeoutError", at: 1 });
    const s = reduceTurnPhase({}, e, 1000);
    expect(s.s1).toEqual({
      phase: "retrying",
      text: "重试第 2 次（APITimeoutError），4.5 秒后",
      since: 1000,
      at: 1,
      model: undefined,
      attempt: 2,
      maxAttempts: 3,
      retryInS: 4.5,
      reason: "APITimeoutError",
    });
  });

  it("falls back to the phase name when text is missing and ignores bad payloads", () => {
    expect(reduceTurnPhase({}, ev("turn.phase", "s1", { phase: "connecting" }), 1).s1.text).toBe("connecting");
    const empty = {};
    expect(reduceTurnPhase(empty, ev("turn.phase", "s1", { phase: "" }))).toBe(empty);
  });

  it("clears on message.start / message.complete / error, per session", () => {
    let s = reduceTurnPhase({}, ev("turn.phase", "s1", { phase: "connecting", text: "连接模型中" }));
    s = reduceTurnPhase(s, ev("turn.phase", "s2", { phase: "compacting", text: "上下文压缩中" }));
    s = reduceTurnPhase(s, ev("message.complete", "s1", {}));
    expect(Object.keys(s)).toEqual(["s2"]);
    s = reduceTurnPhase(s, ev("error", "s2", { message: "x" }));
    expect(s).toEqual({});
  });

  it("returns the same object for unrelated events (no re-render)", () => {
    const s = reduceTurnPhase({}, ev("turn.phase", "s1", { phase: "streaming", text: "正在生成" }));
    expect(reduceTurnPhase(s, ev("message.delta", "s1", { text: "hi" }))).toBe(s);
    expect(reduceTurnPhase(s, ev("message.complete", "other", {}))).toBe(s);
  });

  it("tool.start keeps description through the protocol schema", () => {
    const e = ev("tool.start", "s1", { tool_id: "t", name: "terminal", description: "运行 pnpm test" });
    expect((e.payload as { description?: string }).description).toBe("运行 pnpm test");
  });

  it("route atom only writes on change", () => {
    const store = createStore();
    const before = store.get(turnPhaseBySessionAtom);
    store.set(routeTurnPhaseGatewayEventAtom, ev("message.delta", "s1", { text: "x" }));
    expect(store.get(turnPhaseBySessionAtom)).toBe(before);
    store.set(routeTurnPhaseGatewayEventAtom, ev("turn.phase", "s1", { phase: "waiting_first_token", text: "等待首个 token" }));
    expect(store.get(turnPhaseBySessionAtom).s1.text).toBe("等待首个 token");
  });
});
