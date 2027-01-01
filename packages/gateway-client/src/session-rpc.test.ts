import { describe, expect, it, vi } from "vitest";
import { JsonRpcGatewayError } from "./core/json-rpc-channel";
import { SessionBindings } from "./session-bindings";
import { executeSessionAction, type CanonicalRpcErrorLike, type SessionRpcBridge } from "./session-rpc";

function makeCanonicalTracker(
  sessionId = "s1",
  profile = "work",
  revision = 2,
  executionGeneration = 3,
): SessionBindings {
  const tracker = new SessionBindings();
  tracker.noteDescribe({
    instance_id: "inst-1",
    profile_id: "/tmp/hermes",
    authority_epoch: 1,
    capabilities: ["durable-admission-v1", "event-replay-v1"],
  });
  tracker.noteSessionResult(
    "session.resume",
    sessionId,
    {
      session_id: sessionId,
      revision,
      execution_generation: executionGeneration,
      replay_epoch: "ep-1",
      subscription_id: "sub-1",
    },
    profile,
  );
  return tracker;
}

function makeBridge(
  handler: (method: string, params: Record<string, unknown>) => unknown,
): { bridge: SessionRpcBridge; calls: Array<{ method: string; params: Record<string, unknown> }> } {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const bridge: SessionRpcBridge = {
    send: async <T,>(method: string, params: Record<string, unknown> = {}) => {
      calls.push({ method, params });
      return (await handler(method, params)) as T;
    },
    replayOpenRequests: vi.fn(),
    isRpcError: (error): error is CanonicalRpcErrorLike => error instanceof JsonRpcGatewayError,
  };
  return { bridge, calls };
}

describe("executeSessionAction canonical mutation fence conflicts (H353 A-2)", () => {
  it("recognizes stale_generation in error.data.reason, syncs fresh fences, and retries model switch once", async () => {
    const tracker = makeCanonicalTracker("s1", "work", 2, 3);
    let mutateAttempts = 0;
    const { bridge, calls } = makeBridge((method) => {
      if (method === "session.mutate") {
        mutateAttempts += 1;
        if (mutateAttempts === 1) {
          throw new JsonRpcGatewayError("mutation refused", {
            code: 4001,
            data: { reason: "stale_generation", revision: 5, execution_generation: 4 },
          });
        }
        return {
          session_id: "s1",
          operation: "model",
          model: "gpt-5.4",
          provider: "openai",
          revision: 6,
          execution_generation: 4,
        };
      }
      throw new Error(`unexpected ${method}`);
    });

    const result = await executeSessionAction<Record<string, unknown>>(
      "config.set",
      { session_id: "s1", key: "model", model: "gpt-5.4", provider: "openai", profile: "work" },
      tracker,
      bridge,
    );

    expect(result.value).toBe("gpt-5.4");
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({
      method: "session.mutate",
      params: { expected_revision: 2, expected_generation: 3, operation: "model" },
    });
    expect(calls[1]).toMatchObject({
      method: "session.mutate",
      params: { expected_revision: 5, expected_generation: 4, operation: "model" },
    });
    expect(tracker.getSession("s1", "work")).toMatchObject({
      revision: 6,
      executionGeneration: 4,
    });
  });

  it("hydrates fences via session.resume when an auto-retried reasoning conflict omits revision/generation", async () => {
    const tracker = makeCanonicalTracker("s1", "work", 2, 3);
    let mutateAttempts = 0;
    const { bridge, calls } = makeBridge((method) => {
      if (method === "session.mutate") {
        mutateAttempts += 1;
        if (mutateAttempts === 1) {
          throw new JsonRpcGatewayError("stale_generation", {
            code: 4001,
            data: { reason: "stale_generation" },
          });
        }
        return { session_id: "s1", operation: "reasoning", revision: 8, execution_generation: 5 };
      }
      if (method === "session.resume") {
        return { session_id: "s1", revision: 7, execution_generation: 5 };
      }
      throw new Error(`unexpected ${method}`);
    });

    await executeSessionAction(
      "config.set",
      { session_id: "s1", key: "reasoning", value: "high", profile: "work" },
      tracker,
      bridge,
    );

    expect(calls.map((c) => c.method)).toEqual([
      "session.mutate",
      "session.resume",
      "session.mutate",
    ]);
    expect(calls[2]?.params).toMatchObject({
      expected_revision: 7,
      expected_generation: 5,
      operation: "reasoning",
    });
  });

  it("syncs fresh revision and execution_generation into tracker even when rename throws without silent retry", async () => {
    const tracker = makeCanonicalTracker("s1", "work", 2, 3);
    let mutateAttempts = 0;
    const { bridge, calls } = makeBridge((method) => {
      if (method === "session.mutate") {
        mutateAttempts += 1;
        if (mutateAttempts === 1) {
          throw new JsonRpcGatewayError("conflict", {
            code: 4001,
            data: { reason: "revision_conflict", revision: 5, execution_generation: 4 },
          });
        }
        return { session_id: "s1", operation: "rename", title: "Renamed", revision: 6 };
      }
      throw new Error(`unexpected ${method}`);
    });

    await expect(
      executeSessionAction(
        "session.title",
        { session_id: "s1", title: "Renamed", profile: "work" },
        tracker,
        bridge,
      ),
    ).rejects.toThrow("conflict");

    expect(mutateAttempts).toBe(1);
    expect(tracker.getSession("s1", "work")).toMatchObject({
      revision: 5,
      executionGeneration: 4,
    });

    // Next attempt immediately sends the synced fresh revision and succeeds.
    const next = await executeSessionAction<Record<string, unknown>>(
      "session.title",
      { session_id: "s1", title: "Renamed", profile: "work" },
      tracker,
      bridge,
    );
    expect(next.title).toBe("Renamed");
    expect(calls[1]?.params).toMatchObject({
      expected_revision: 5,
      operation: "rename",
    });
    expect(tracker.getSession("s1", "work")?.revision).toBe(6);
  });

  it("still syncs latest fresh fences into tracker when both auto-retry attempts conflict", async () => {
    const tracker = makeCanonicalTracker("s1", "work", 2, 3);
    let mutateAttempts = 0;
    const { bridge, calls } = makeBridge((method) => {
      if (method === "session.mutate") {
        mutateAttempts += 1;
        if (mutateAttempts === 1) {
          throw new JsonRpcGatewayError("revision_conflict", {
            code: 4001,
            data: { reason: "revision_conflict", revision: 5, execution_generation: 4 },
          });
        }
        if (mutateAttempts === 2) {
          throw new JsonRpcGatewayError("stale_generation", {
            code: 4001,
            data: { reason: "stale_generation", revision: 9, execution_generation: 6 },
          });
        }
        return { session_id: "s1", operation: "model", model: "deepseek-v4", revision: 10, execution_generation: 6 };
      }
      throw new Error(`unexpected ${method}`);
    });

    await expect(
      executeSessionAction(
        "config.set",
        { session_id: "s1", key: "model", model: "deepseek-v4", provider: "deepseek", profile: "work" },
        tracker,
        bridge,
      ),
    ).rejects.toThrow("stale_generation");

    expect(mutateAttempts).toBe(2);
    expect(tracker.getSession("s1", "work")).toMatchObject({
      revision: 9,
      executionGeneration: 6,
    });

    // Subsequent user click uses revision 9 / generation 6 and succeeds on the first try.
    await executeSessionAction(
      "config.set",
      { session_id: "s1", key: "model", model: "deepseek-v4", provider: "deepseek", profile: "work" },
      tracker,
      bridge,
    );
    expect(calls[2]?.params).toMatchObject({
      expected_revision: 9,
      expected_generation: 6,
      operation: "model",
    });
  });

  it("ignores negative revision/generation in conflict data and re-hydrates via session.resume", async () => {
    const tracker = makeCanonicalTracker("s1", "work", 2, 3);
    let mutateAttempts = 0;
    const { bridge, calls } = makeBridge((method) => {
      if (method === "session.mutate") {
        mutateAttempts += 1;
        if (mutateAttempts === 1) {
          throw new JsonRpcGatewayError("stale_generation", {
            code: 4001,
            data: { reason: "stale_generation", revision: -1, execution_generation: -2 },
          });
        }
        return { session_id: "s1", operation: "model", model: "gpt-5.4", revision: 11, execution_generation: 7 };
      }
      if (method === "session.resume") {
        return { session_id: "s1", revision: 10, execution_generation: 7 };
      }
      throw new Error(`unexpected ${method}`);
    });

    await executeSessionAction(
      "config.set",
      { session_id: "s1", key: "model", model: "gpt-5.4", provider: "openai", profile: "work" },
      tracker,
      bridge,
    );

    expect(calls.map((c) => c.method)).toEqual([
      "session.mutate",
      "session.resume",
      "session.mutate",
    ]);
    expect(calls[2]?.params).toMatchObject({
      expected_revision: 10,
      expected_generation: 7,
      operation: "model",
    });
  });

  it("clears stale cached revision when a non-retried rename conflict omits revision so next click auto-hydrates", async () => {
    const tracker = makeCanonicalTracker("s1", "work", 2, 3);
    let mutateAttempts = 0;
    const { bridge, calls } = makeBridge((method) => {
      if (method === "session.mutate") {
        mutateAttempts += 1;
        if (mutateAttempts === 1) {
          throw new JsonRpcGatewayError("revision_conflict", {
            code: 4001,
            data: { reason: "revision_conflict" },
          });
        }
        return { session_id: "s1", operation: "rename", title: "Fresh", revision: 8 };
      }
      if (method === "session.resume") {
        return { session_id: "s1", revision: 7, execution_generation: 4 };
      }
      throw new Error(`unexpected ${method}`);
    });

    await expect(
      executeSessionAction(
        "session.title",
        { session_id: "s1", title: "Fresh", profile: "work" },
        tracker,
        bridge,
      ),
    ).rejects.toThrow("revision_conflict");

    expect(mutateAttempts).toBe(1);
    expect(tracker.getSession("s1", "work")?.revision).toBeUndefined();

    // Next click automatically re-hydrates via session.resume instead of sending stale revision 2.
    const renamed = await executeSessionAction<Record<string, unknown>>(
      "session.title",
      { session_id: "s1", title: "Fresh", profile: "work" },
      tracker,
      bridge,
    );
    expect(renamed.title).toBe("Fresh");
    expect(calls.map((c) => c.method)).toEqual([
      "session.mutate",
      "session.resume",
      "session.mutate",
    ]);
    expect(calls[2]?.params).toMatchObject({
      expected_revision: 7,
      operation: "rename",
    });
  });
});
