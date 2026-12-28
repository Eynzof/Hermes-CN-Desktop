import { describe, expect, it, vi } from "vitest";
import { CanonicalSessionTracker, translateCanonicalRequest } from "./gateway-canonical";
import { executeCanonicalRequest, type CanonicalRpcBridge } from "./gateway-canonical-rpc";
import { parseGatewayFrameParams } from "./gateway-client-types";

const sid = "shared";
const binding = { session_id: sid, replay_epoch: "ep", subscription_id: "sub", execution_generation: 0 };
const prompt = { kind: "clarify", prompt_id: "ask", execution_generation: 2, question: "Q?", choices: ["A"] };
const frame = { type: "clarify.request", session_id: sid, replay_epoch: "ep", session_seq: 3, payload: prompt };

describe("canonical prompt identity", () => {
  it.each(["default", "work"])("keeps a translated read receipt on its wire owner (%s)", async (profile) => {
    const tracker = new CanonicalSessionTracker();
    tracker.noteSessionResult("session.create", undefined, binding, profile);
    expect(tracker.noteEvent(frame)).toBe(true);
    const send = vi.fn().mockResolvedValue({ usage: {}, revision: 4 });
    const bridge: CanonicalRpcBridge = { send, replayOpenRequests() {}, isRpcError: (e): e is Error => e instanceof Error };
    await executeCanonicalRequest("session.usage", { session_id: sid }, tracker, bridge);
    expect(send).toHaveBeenCalledWith("session.stats", { session_id: sid, profile });
    expect(tracker.getSession(sid)).toBe(tracker.getSession(sid, profile));
    expect(tracker.getSession(sid, profile)?.revision).toBe(4);
    await executeCanonicalRequest("session.context_inventory", { session_id: sid, item: "tools" }, tracker, bridge);
    expect(send).toHaveBeenLastCalledWith("session.context_inventory", { session_id: sid, item: "tools", profile });
    expect(translateCanonicalRequest("clarify.respond", {
      session_id: sid, request_id: "ask", answer: "A",
    }, tracker)).toMatchObject({ params: { profile, execution_generation: 2, prompt_id: "ask" } });
  });

  it("a verified owner supersedes the unscoped binding only for the same replay epoch", () => {
    const tracker = new CanonicalSessionTracker();
    tracker.noteSessionResult("session.create", undefined, binding);
    tracker.noteSessionResult("session.resume", sid, { ...binding, subscription_id: "current" }, "default");
    expect(tracker.noteEvent(frame)).toBe(true);
    expect(tracker.getSession(sid, "default")?.prompts.get("ask")?.executionGeneration).toBe(2);
    expect(tracker.getSession(sid, "work")).toBeUndefined();
    tracker.noteSessionResult("session.resume", sid, { ...binding, replay_epoch: "work" }, "work");
    expect(tracker.noteEvent({ ...frame, replay_epoch: "work", payload: { ...prompt, execution_generation: 5 } })).toBe(true);
    for (const [profile, generation] of [["default", 2], ["work", 5]] as const) {
      expect(translateCanonicalRequest("clarify.respond", {
        session_id: sid, profile, request_id: "ask", answer: "A",
      }, tracker)).toMatchObject({ params: { profile, execution_generation: generation } });
    }
    expect(() => translateCanonicalRequest("clarify.respond", { session_id: sid, request_id: "ask" }, tracker)).toThrow(/profile/);
  });

  it("keeps an early frame's envelope generation through resume and UI dispatch", async () => {
    const release = vi.fn();
    const tracker = new CanonicalSessionTracker(release);
    const resume = tracker.reconcileResume(Promise.resolve({ ...binding, last_sequence: 2, prompts: [] }));
    const { execution_generation, ...payload } = prompt;
    const event = { ...frame, payload, execution_generation };
    expect(tracker.noteEvent(event)).toBe(false);
    const snapshot = await resume;
    tracker.noteSessionResult("session.resume", sid, snapshot, "work");
    expect(release).toHaveBeenCalledOnce();
    expect(parseGatewayFrameParams(release.mock.calls[0][0]).payload).toMatchObject({ request_id: "ask", execution_generation: 2 });
    expect(snapshot.prompts).toEqual([expect.objectContaining({ execution_generation: 2 })]);
    expect(tracker.getSession(sid, "work")?.prompts.get("ask")?.executionGeneration).toBe(2);
  });

  it.each(["approval.respond", "clarify.respond"])("never guesses a generation for %s", (method) => {
    const tracker = new CanonicalSessionTracker();
    tracker.noteSessionResult("session.create", undefined, binding, "default");
    const params = { session_id: sid, profile: "default", request_id: "absent", choice: "once", answer: "A" };
    expect(() => translateCanonicalRequest(method, params, tracker)).toThrow();
    tracker.noteEvent({ ...frame, type: "message.start", execution_generation: 3, payload: {} });
    expect(() => translateCanonicalRequest(method, params, tracker)).toThrow();
    expect(translateCanonicalRequest(method, { ...params, execution_generation: 3 }, tracker)).toMatchObject({
      params: { profile: "default", execution_generation: 3 },
    });
  });
});
