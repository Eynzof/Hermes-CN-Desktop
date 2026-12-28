import { describe, expect, it, vi } from "vitest";
import type { GatewayEvent } from "@hermes/protocol";
import { createDeltaCoalescer } from "./gateway-delta-coalescer";

function delta(sessionId: string, text: string): GatewayEvent {
  return { type: "message.delta", session_id: sessionId, payload: { text } } as GatewayEvent;
}

/** A manual frame scheduler so tests fire the rAF flush deterministically. */
function makeFrame() {
  let cb: (() => void) | null = null;
  let handle = 0;
  return {
    requestFrame: (fn: () => void) => {
      cb = fn;
      return ++handle;
    },
    cancelFrame: () => {
      cb = null;
    },
    run: () => {
      const fn = cb;
      cb = null;
      fn?.();
    },
    pending: () => cb !== null,
  };
}

function setup() {
  const applied: GatewayEvent[] = [];
  const frame = makeFrame();
  const coalescer = createDeltaCoalescer((e) => applied.push(e), {
    requestFrame: frame.requestFrame,
    cancelFrame: frame.cancelFrame,
  });
  return { applied, frame, coalescer };
}

describe("createDeltaCoalescer", () => {
  it("merges consecutive pure-text deltas into one apply per frame", () => {
    const { applied, frame, coalescer } = setup();

    coalescer.dispatch(delta("s1", "Hello "));
    coalescer.dispatch(delta("s1", "world"));
    expect(applied).toEqual([]); // nothing applied until the frame fires

    frame.run();
    expect(applied).toHaveLength(1);
    expect(applied[0].type).toBe("message.delta");
    expect(applied[0].session_id).toBe("s1");
    expect((applied[0].payload as Record<string, unknown>).text).toBe("Hello world");
  });

  it("两个回合的正文不合在一起，并记下合并的起始序号", () => {
    const { applied, coalescer } = setup();
    const from = (turn: string, seq: number, text: string) =>
      ({ ...delta("s1", text), turn_id: turn, session_seq: seq }) as GatewayEvent;
    coalescer.dispatch(from("t1", 1, "甲"));
    coalescer.dispatch(from("t1", 2, "乙"));
    coalescer.dispatch(from("t2", 3, "丙"));
    coalescer.flush();
    expect(applied).toMatchObject([
      { turn_id: "t1", session_seq: 2, session_seq_from: 1, payload: { text: "甲乙" } },
      { turn_id: "t2", session_seq: 3, session_seq_from: 3, payload: { text: "丙" } },
    ]);
  });

  it("flushes buffered deltas before a non-delta event, preserving order", () => {
    const { applied, coalescer } = setup();

    coalescer.dispatch(delta("s1", "Hi"));
    coalescer.dispatch({ type: "message.complete", session_id: "s1", payload: {} } as GatewayEvent);

    expect(applied.map((e) => e.type)).toEqual(["message.delta", "message.complete"]);
    expect((applied[0].payload as Record<string, unknown>).text).toBe("Hi");
  });

  it("does not merge image-bearing deltas; flushes prior text then applies as-is", () => {
    const { applied, coalescer } = setup();

    coalescer.dispatch(delta("s1", "before "));
    coalescer.dispatch({
      type: "message.delta",
      session_id: "s1",
      payload: { text: "img", images: ["data:image/png;base64,AAAA"] },
    } as GatewayEvent);

    expect(applied).toHaveLength(2);
    expect((applied[0].payload as Record<string, unknown>).text).toBe("before ");
    expect((applied[1].payload as Record<string, unknown>).images).toEqual([
      "data:image/png;base64,AAAA",
    ]);
  });

  it("flush() applies pending deltas immediately and cancels the frame", () => {
    const { applied, frame, coalescer } = setup();

    coalescer.dispatch(delta("s1", "abc"));
    expect(applied).toEqual([]);
    expect(frame.pending()).toBe(true);

    coalescer.flush();
    expect(applied).toHaveLength(1);
    expect((applied[0].payload as Record<string, unknown>).text).toBe("abc");
    expect(frame.pending()).toBe(false);
  });

  it("buffers deltas per session independently", () => {
    const { applied, frame, coalescer } = setup();

    coalescer.dispatch(delta("s1", "a"));
    coalescer.dispatch(delta("s2", "x"));
    coalescer.dispatch(delta("s1", "b"));
    frame.run();

    expect(applied).toHaveLength(2);
    const bySession = Object.fromEntries(
      applied.map((e) => [e.session_id, (e.payload as Record<string, unknown>).text]),
    );
    expect(bySession).toEqual({ s1: "ab", s2: "x" });
  });

  it("applies immediately when no frame scheduler is available", () => {
    vi.stubGlobal("requestAnimationFrame", undefined);
    try {
      const applied: GatewayEvent[] = [];
      const coalescer = createDeltaCoalescer((e) => applied.push(e));
      coalescer.dispatch(delta("s1", "z"));
      // No scheduler → no buffering; the delta is applied synchronously.
      expect(applied).toHaveLength(1);
      expect((applied[0].payload as Record<string, unknown>).text).toBe("z");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each(["replay_epoch", "subscription_id", "profile", "admission_id"])(
    "never merges text across different %s values on the same session and turn",
    (key) => {
      const { applied, coalescer } = setup();
      for (const id of ["x", "y"]) {
        coalescer.dispatch({ ...delta("same", id), turn_id: "same", [key]: id } as GatewayEvent);
      }
      coalescer.flush();
      expect(applied.map((event) => event.payload)).toEqual([{ text: "x" }, { text: "y" }]);
    },
  );
});
