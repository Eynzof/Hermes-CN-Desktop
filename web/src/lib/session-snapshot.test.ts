import { describe, it, expect, vi } from "vitest";
import {
  isDefinitiveMissingSessionError,
  reattachAfterReconnect,
  type ReattachAfterReconnectDeps,
} from "@hermes/gateway-client";

function makeDeps(overrides: Partial<ReattachAfterReconnectDeps> = {}): {
  deps: ReattachAfterReconnectDeps;
  resume: ReturnType<typeof vi.fn>;
  onResumed: ReturnType<typeof vi.fn>;
  onResumeFailed: ReturnType<typeof vi.fn>;
} {
  const resume = vi.fn(async (persistentId: string) => ({ session_id: `gw-${persistentId}` }));
  const onResumed = vi.fn();
  const onResumeFailed = vi.fn();
  const deps: ReattachAfterReconnectDeps = {
    getActiveSessionId: () => "gw-old",
    resolvePersistentId: (id) => (id === "gw-old" ? "sess-1" : id),
    resume,
    onResumed,
    onResumeFailed,
    ...overrides,
  };
  return { deps, resume, onResumed, onResumeFailed };
}

describe("reattachAfterReconnect", () => {
  it("no-ops when there is no active session", async () => {
    const { deps, resume, onResumed, onResumeFailed } = makeDeps({
      getActiveSessionId: () => null,
    });
    await reattachAfterReconnect(deps);
    expect(resume).not.toHaveBeenCalled();
    expect(onResumed).not.toHaveBeenCalled();
    expect(onResumeFailed).not.toHaveBeenCalled();
  });

  it("resumes the resolved persistent id and reports the new gateway id", async () => {
    const { deps, resume, onResumed, onResumeFailed } = makeDeps();
    await reattachAfterReconnect(deps);
    expect(resume).toHaveBeenCalledWith("sess-1", undefined);
    expect(onResumed).toHaveBeenCalledWith("gw-sess-1", "sess-1", undefined, undefined, undefined);
    expect(onResumeFailed).not.toHaveBeenCalled();
  });

  it("prefers the server-reported resumed persistent id when present", async () => {
    const { deps, onResumed } = makeDeps({
      resume: vi.fn(async () => ({ session_id: "gw-new", resumed: "sess-canonical", pending_clarify: { request_id: "waiting" } })),
    });
    await reattachAfterReconnect(deps);
    expect(onResumed).toHaveBeenCalledWith("gw-new", "sess-canonical", { request_id: "waiting" }, undefined, undefined);
  });

  it("reports the in-flight turn start so a reloaded page can show the turn as running", async () => {
    const { deps, onResumed } = makeDeps({
      resume: vi.fn(async () => ({ session_id: "gw-new", running: true, turn_started_at: 1_796_559_532.5 })),
    });
    await reattachAfterReconnect(deps);
    expect(onResumed).toHaveBeenCalledWith("gw-new", "sess-1", undefined, 1_796_559_532.5, undefined);
  });

  it("does not report a turn start when the resumed session is idle", async () => {
    const { deps, onResumed } = makeDeps({
      resume: vi.fn(async () => ({ session_id: "gw-new", running: false, turn_started_at: 1_796_559_532.5 })),
    });
    await reattachAfterReconnect(deps);
    expect(onResumed).toHaveBeenCalledWith("gw-new", "sess-1", undefined, undefined, undefined);
  });

  it("Core 说没有回合在跑：收起/断开期间结束的回合交给调用方收尾（F-19），在 onResumed 之后", async () => {
    const order: string[] = [];
    const onTurnNotRunning = vi.fn(() => order.push("settle"));
    const { deps } = makeDeps({
      resume: vi.fn(async () => ({ session_id: "gw-new", running: false })),
      onResumed: vi.fn(() => order.push("resumed")),
      onTurnNotRunning,
    });
    await reattachAfterReconnect(deps);
    expect(onTurnNotRunning).toHaveBeenCalledWith("gw-old", "gw-new");
    expect(order).toEqual(["resumed", "settle"]);
  });

  it("回合还在跑、或老内核不返回 running：不收尾", async () => {
    for (const result of [
      { session_id: "gw-new", running: true, turn_started_at: 1_796_559_532.5 },
      { session_id: "gw-new" },
    ]) {
      const onTurnNotRunning = vi.fn();
      const { deps } = makeDeps({ resume: vi.fn(async () => result), onTurnNotRunning });
      await reattachAfterReconnect(deps);
      expect(onTurnNotRunning).not.toHaveBeenCalled();
    }
  });

  it("resume 期间切到了别的对话：不收尾", async () => {
    let active = "gw-old";
    const onTurnNotRunning = vi.fn();
    const { deps } = makeDeps({
      getActiveSessionId: () => active,
      resume: vi.fn(async () => {
        active = "gw-other";
        return { session_id: "gw-new", running: false };
      }),
      onTurnNotRunning,
    });
    await reattachAfterReconnect(deps);
    expect(onTurnNotRunning).not.toHaveBeenCalled();
  });

  it("档案只算一次：恢复用的档案和给新网关会话记的档案是同一个", async () => {
    const resolveOwner = vi.fn(() => "restored-a");
    const { deps, resume, onResumed } = makeDeps({ resolveOwner });
    await reattachAfterReconnect(deps);
    expect(resolveOwner).toHaveBeenCalledTimes(1);
    expect(resolveOwner).toHaveBeenCalledWith("gw-old", "sess-1");
    expect(resume).toHaveBeenCalledWith("sess-1", "restored-a");
    expect(onResumed).toHaveBeenCalledWith("gw-sess-1", "sess-1", undefined, undefined, "restored-a");
  });

  it("escalates to onResumeFailed when resume rejects (session gone)", async () => {
    const { deps, onResumed, onResumeFailed } = makeDeps({
      resume: vi.fn(async () => {
        throw new Error("Session not found");
      }),
    });
    await reattachAfterReconnect(deps);
    expect(onResumed).not.toHaveBeenCalled();
    expect(onResumeFailed).toHaveBeenCalledTimes(1);
  });

  it("escalates to onResumeFailed when resume returns no session_id", async () => {
    const { deps, onResumed, onResumeFailed } = makeDeps({
      resume: vi.fn(async () => ({ session_id: "" })),
    });
    await reattachAfterReconnect(deps);
    expect(onResumed).not.toHaveBeenCalled();
    expect(onResumeFailed).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])("does not overwrite a newly activated session when the old resume settles (failure=%s)", async (fails) => {
    let activeSessionId = "gw-old";
    let finish!: () => void;
    const waiting = new Promise<void>((resolve) => { finish = resolve; });
    const { deps, onResumed, onResumeFailed } = makeDeps({
      getActiveSessionId: () => activeSessionId,
      resume: async () => {
        await waiting;
        if (fails) throw new Error("Session not found");
        return { session_id: "gw-resumed" };
      },
    });
    const reattaching = reattachAfterReconnect(deps);
    activeSessionId = "gw-new-conversation";
    finish();
    await reattaching;

    expect(onResumed).not.toHaveBeenCalled();
    expect(onResumeFailed).not.toHaveBeenCalled();
  });
});

describe("isDefinitiveMissingSessionError", () => {
  it.each([
    new Error("Session not found"),
    new Error("unknown conversation id"),
    "conversation was reaped",
  ])("accepts explicit missing-session failures", (error) => {
    expect(isDefinitiveMissingSessionError(error)).toBe(true);
  });

  it.each([
    new Error("Request timed out after 300000ms"),
    new Error("WebSocket disconnected"),
    new Error("HTTP 503 Service Unavailable"),
  ])("keeps transient resume failures recoverable", (error) => {
    expect(isDefinitiveMissingSessionError(error)).toBe(false);
  });
});
