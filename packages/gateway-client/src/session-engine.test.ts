import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CanonicalSessionEngine, ROUTE_GUARD_CAPABILITY, SessionBindings, executeSessionAction, makeHello, ownerKey,
  recoverSession, resumeResult, translateCanonicalRequest,
  type Frame, type Question, type Send, type SessionOwner, type WantedSessions,
} from "./index";

const owner = (profile_id = "work", session_id = "s"): SessionOwner =>
  ({ backend_id: "local", principal: "user", profile_id, session_id });
const cursor = (profile = "work", id = "s") => ({ owner: owner(profile, id), applied: 0, epoch: profile + "-e" });
const snapshot = (extra: Frame = {}) => ({
  session_id: "s", replay_epoch: "work-e", revision: 3, execution_generation: 5,
  subscription_id: "sub", authority_epoch: 6, last_sequence: 0, ...extra,
});
const delta = (seq: number, epoch = "work-e") =>
  ({ session_id: "s", type: "message.delta", seq, replay_epoch: epoch, payload: { text: String(seq) } });
const question: Question = { id: "srq-1", method: "sudo", params: { session_id: "s", command: "echo" } };
const ready = (folded: boolean) => ({ method: "event", params: { type: "gateway.ready", payload: { resumed_handshake: folded } } });
function harness(cursors = [cursor()]) {
  const wanted: WantedSessions = new Map(cursors.map(c => [ownerKey(c.owner), c]));
  const sent: Array<{ id: string; method: string; params: Frame }> = [];
  const link = {
    send: (text: string) => { sent.push(JSON.parse(text)); },
    event: vi.fn(), request: vi.fn(() => true), ready: vi.fn(), redial: vi.fn(),
    restored: vi.fn(), failed: vi.fn(),
  };
  const bindings = new SessionBindings(undefined, owner());
  const engine = new CanonicalSessionEngine(bindings, wanted, link);
  const receive = (value: Frame) => engine.handleFrame(JSON.stringify(value));
  const reply = (index: number, result: Frame) => receive({ id: sent[index].id, result });
  return { engine, wanted, sent, link, bindings, receive, reply };
}
const flush = async () => { for (let n = 0; n < 12; n++) await Promise.resolve(); };
afterEach(() => { vi.useRealTimers(); });

describe("canonical link recovery", () => {
  it("qualifies opaque components and caps both keys and UTF-8 bytes without partial collisions", () => {
    expect(new Set([owner(), owner("a"), { ...owner(), principal: "b" },
      { ...owner(), backend_id: "c" }, owner("work", "s:1")].map(ownerKey)).size).toBe(5);
    const cursors = [cursor(), cursor("other"), cursor("other", "巨".repeat(50_000)),
      ...Array.from({ length: 300 }, (_, i) => cursor("work", "id" + i))];
    const hello = makeHello(cursors);
    expect(Object.keys(hello.watermarks!)).toHaveLength(256);
    expect(hello.session_profiles).toEqual(Object.fromEntries(
      Object.keys(hello.watermarks!).map(id => [id, "work"])));
    expect(hello.session_epochs!["id0"]).toBe("work-e");
    expect(hello.watermarks).not.toHaveProperty("s");
    expect(new TextEncoder().encode(JSON.stringify(makeHello(cursors, 1024))).length).toBeLessThanOrEqual(1024);
  });

  it("excludes both copies, subscribes every owner, and routes srq only by scoped open_requests", async () => {
    const { receive, reply, link, sent, engine } = harness([cursor(), cursor("home"), cursor("work", "unique")]);
    receive(ready(true));
    expect(sent[0]).toMatchObject({ method: "client.hello", params: {
      session_profiles: { unique: "work" }, watermarks: { unique: 0 },
    } });
    expect(Object.keys(sent[0].params.watermarks as Frame)).toEqual(["unique"]);
    receive({ ...question });
    reply(0, { per_session_replay: [{ session_id: "unique", replay_epoch: "work-e", events: [] }], open_requests: [question] });
    await flush();
    expect(sent.slice(1).map(s => s.method)).toEqual(["session.events.since", "session.events.since", "session.resume"]);
    expect(sent.slice(1).map(s => s.params.profile)).toEqual(["work", "home", "work"]);
    expect(link.request).not.toHaveBeenCalled();
    reply(1, { events: [], replay_epoch: "work-e" });
    reply(2, { events: [], replay_epoch: "home-e" });
    reply(3, snapshot({ session_id: "unique" }));
    await flush();
    expect(sent.slice(4).map(s => s.method)).toEqual(["session.resume", "session.resume"]);
    reply(4, snapshot({ open_requests: [] }));
    reply(5, snapshot({ open_requests: [question], replay_epoch: "home-e", subscription_id: "sub-home" }));
    await flush();
    expect(link.request).toHaveBeenCalledExactlyOnceWith(question, owner("home"));
    expect(() => engine.respond(question.id, {}, { profile: "work" })).toThrow();
    receive({ method: "event", params: { type: "request.cancel", session_id: "s", replay_epoch: "home-e", seq: 1,
      payload: { id: question.id } } });
    expect(() => engine.respond(question.id, {}, { profile: "home" })).toThrow();
    engine.detach(new Error("end"));
  });

  it("checks an ambiguous live question against renewed subscriptions and deduplicates its delivery", async () => {
    const { receive, reply, sent, engine, link } = harness([cursor(), cursor("home")]);
    receive(ready(false));
    const answer = async (base: number, questions: Question[]) => {
      reply(base, { events: [], replay_epoch: "work-e" });
      reply(base + 1, { events: [], replay_epoch: "home-e" });
      await flush();
      reply(base + 2, snapshot({ open_requests: questions }));
      reply(base + 3, snapshot({ replay_epoch: "home-e", open_requests: [] }));
      await flush();
    };
    await answer(1, []);
    receive({ ...question });
    receive({ ...question });
    expect(link.request).not.toHaveBeenCalled();
    await answer(5, [question]);
    expect(sent.slice(-2).map(s => s.params.omit_messages)).toEqual([true, true]);
    expect(link.request).toHaveBeenCalledExactlyOnceWith(question, owner());
    engine.respond(question.id, { value: "ok" }, { profile: "work" });
    expect(sent.at(-1)).toMatchObject({ id: question.id, result: { value: "ok" } });
    engine.detach(new Error("end"));
  });

  it.each([false, true])("waits for both scoped responses before showing a question, duplicate owner=%s", async duplicate => {
    const { receive, reply, engine, link } = harness([cursor(), cursor("home")]);
    receive(ready(false));
    receive({ ...question });
    reply(1, { events: [], replay_epoch: "work-e" });
    reply(2, { events: [], replay_epoch: "home-e" });
    await flush();
    reply(3, snapshot({ open_requests: [question] }));
    await flush();
    expect(link.request).not.toHaveBeenCalled();
    expect(link.restored).toHaveBeenCalledWith(owner(), expect.objectContaining({ open_requests: [] }));
    expect(() => engine.assertAnswer(question.id, {})).toThrow();
    reply(4, snapshot({ replay_epoch: "home-e", subscription_id: "sub2", open_requests: duplicate ? [question] : [] }));
    await flush();
    if (duplicate) {
      expect(link.request).not.toHaveBeenCalled();
      expect(() => engine.assertAnswer(question.id, {})).toThrow();
    } else {
      expect(link.request).toHaveBeenCalledExactlyOnceWith(question, owner());
      expect(engine.assertAnswer(question.id, {})).toEqual(owner());
    }
    engine.detach(new Error("end"));
  });

  it("folds a settlement after the snapshot watermark before restoring prompts", async () => {
    const { receive, reply, engine, link } = harness();
    receive(ready(false));
    reply(1, { events: [], replay_epoch: "work-e" });
    await flush();
    const prompt = { kind: "approval", prompt_id: "p", execution_generation: 5, choices: ["deny"] };
    receive({ method: "event", params: { ...delta(1), type: "approval.settled", payload: prompt } });
    reply(2, snapshot({ prompts: [prompt] }));
    await flush();
    expect(link.restored).toHaveBeenCalledExactlyOnceWith(owner(), expect.objectContaining({ pending_prompts: [] }));
    engine.detach(new Error("end"));
  });

  it("a cancellation during hello prevents a stale replay from reviving the question", async () => {
    const { receive, reply, link, engine } = harness();
    receive(ready(true));
    receive({ ...question });
    receive({ method: "event", params: { type: "request.cancel", session_id: "s", payload: { id: question.id } } });
    reply(0, { open_requests: [question], per_session_replay: [{ session_id: "s", replay_epoch: "work-e", events: [] }] });
    await flush();
    reply(1, snapshot({ open_requests: [question] }));
    await flush();
    expect(link.request).not.toHaveBeenCalled();
    expect(() => engine.respond(question.id, {}, {})).toThrow();
    engine.detach(new Error("end"));
  });

  it("falls back on the same channel and never advances over a live 1 → 3 hole", async () => {
    const { receive, reply, sent, wanted, link, engine } = harness();
    receive(ready(true));
    receive({ id: sent[0].id, error: { code: -32601, message: "unsupported" } });
    await flush();
    expect(sent.map(s => s.method)).toEqual(["client.hello", "client.capabilities", "session.events.since"]);
    reply(2, { events: [delta(1)], replay_epoch: "work-e" });
    await flush();
    reply(3, snapshot({ last_sequence: 1 }));
    await flush();
    receive({ method: "event", params: delta(3) });
    expect(wanted.get(ownerKey(owner()))?.applied).toBe(1);
    expect(link.event).not.toHaveBeenCalledWith(delta(3));
    expect(sent[4].method).toBe("session.resume");
    reply(4, snapshot({ last_sequence: 3, running: true }));
    await flush();
    expect(sent[5].method).toBe("session.transcript");
    reply(5, { session_id: "s", rows: [], next_cursor: "eof" });
    await flush();
    reply(6, snapshot({ last_sequence: 3, running: true }));
    await flush();
    expect(link.restored).toHaveBeenLastCalledWith(owner(), expect.objectContaining({
      partial: true, replay: expect.objectContaining({ accepted: false, reset: true }),
    }));
    expect(wanted.get(ownerKey(owner()))?.applied).toBe(3);
    engine.detach(new Error("end"));
  });

  it.each([false, true])("isolates a rotating profile while its sibling is paging=%s", async paging => {
    const { receive, reply, sent, engine, link, wanted } = harness([cursor(), cursor("home")]);
    receive(ready(false));
    reply(1, { events: [], replay_epoch: "work-e" });
    reply(2, { events: [], replay_epoch: "home-e" });
    await flush();
    reply(3, snapshot());
    reply(4, snapshot({ replay_epoch: "home-e", subscription_id: "sub2" }));
    await flush();
    const gap = (epoch: string) => receive({ method: "event", params: {
      type: "session.replay_gap", session_id: "s", payload: { replay_epoch: epoch },
    } });
    if (paging) {
      gap("work-e");
      reply(5, snapshot());
      await flush();
      expect(sent[6].method).toBe("session.transcript");
    }
    const start = sent.length;
    gap("home-e");
    receive({ method: "event", params: delta(1, "home-new") });
    reply(start, snapshot({ replay_epoch: "home-new", subscription_id: "h2" }));
    await flush();
    expect(sent.slice(start).map(call => call.params.profile)).toEqual(["home", "home"]);
    if (paging) {
      reply(6, { session_id: "s", rows: [] });
      await flush();
      reply(start + 2, snapshot());
      await flush();
    }
    reply(start + 1, { session_id: "s", rows: [] });
    await flush();
    reply(sent.length - 1, snapshot({ replay_epoch: "home-new", subscription_id: "h3", last_sequence: 1 }));
    await flush();
    receive({ method: "event", params: delta(1) });
    expect(wanted.get(ownerKey(owner()))).toMatchObject({ applied: 1, epoch: "work-e", needsSnapshot: false });
    expect(wanted.get(ownerKey(owner("home")))).toMatchObject({ applied: 1, epoch: "home-new" });
    expect(sent.filter(s => s.method === "session.transcript" && s.params.profile === "work")).toHaveLength(paging ? 1 : 0);
    expect(link.event).toHaveBeenCalledWith(delta(1));
    expect(link.failed).not.toHaveBeenCalled();
    engine.detach(new Error("end"));
  });

  it("rebases a compressed physical reference onto the returned logical owner", async () => {
    const { receive, reply, sent, wanted, engine } = harness();
    receive(ready(false));
    reply(1, { events: [], replay_epoch: "work-e" });
    await flush();
    reply(2, snapshot({ session_id: "logical" }));
    await flush();
    expect(sent[3].params.session_id).toBe("logical");
    reply(3, { session_id: "logical", rows: [], next_cursor: "eof" });
    await flush();
    reply(4, snapshot({ session_id: "logical" }));
    await flush();
    expect([...wanted.keys()]).toEqual([ownerKey(owner("work", "logical"))]);
    engine.detach(new Error("end"));
  });

  it("does not renegotiate hello if gateway.ready arrives after the legacy deadline", async () => {
    vi.useFakeTimers();
    const { engine, link, receive, sent, reply } = harness();
    await vi.advanceTimersByTimeAsync(1501);
    expect(sent.map(s => s.method)).toEqual(["client.capabilities", "session.events.since"]);
    receive(ready(true));
    reply(1, { events: [], replay_epoch: "work-e" });
    await flush();
    reply(2, snapshot({ open_requests: [question] }));
    await flush();
    expect(sent.map(s => s.method)).toEqual(["client.capabilities", "session.events.since", "session.resume"]);
    expect(link.ready).toHaveBeenCalledExactlyOnceWith(false);
    expect(link.request).toHaveBeenCalledExactlyOnceWith(question, owner());
    expect(link.event).toHaveBeenCalledWith(ready(true).params);
    engine.detach(new Error("end"));
  });

  it("adopts a warm detached session with a single cold resume and checks its early tail", async () => {
    const { engine, receive, sent, reply, wanted } = harness([]);
    receive(ready(false));
    const attached = engine.resume(owner());
    receive({ method: "event", params: delta(402) });
    reply(1, snapshot({ last_sequence: 401, running: true, messages: [], messages_omitted: true }));
    await flush();
    expect(sent.map(s => s.method)).toEqual(["client.capabilities", "session.resume"]);
    expect(await attached).toMatchObject({ replay: { last_sequence: 401, events: [delta(402)] }, messages_omitted: true });
    expect(wanted.get(ownerKey(owner()))).toMatchObject({ applied: 402, epoch: "work-e" });
    engine.detach(new Error("end"));
  });

  it.each(["live", "held"])("a %s terminal error ends the work signal", async phase => {
    const { engine, wanted, receive, reply } = harness();
    receive(ready(false));
    reply(1, { events: [], replay_epoch: "work-e" });
    await flush();
    const fail = () => receive({ method: "event", params: { ...delta(1), type: "error" } });
    if (phase === "held") fail();
    reply(2, snapshot({ running: true }));
    await flush();
    if (phase === "live") fail();
    expect(wanted.get(ownerKey(owner()))).toMatchObject({ applied: 1, working: false });
    engine.detach(new Error("end"));
  });

  it("bounds idle subscriptions by recency while keeping the selected session, open questions and work", async () => {
    const { engine, link, wanted, receive, reply } = harness([]);
    receive(ready(false));
    Object.assign(link, { active: (o: SessionOwner) => o.session_id === "selected" });
    const add = (id: string, running = false) => engine.remember(owner("work", id), snapshot({ session_id: id, running }));
    add("selected");
    add("busy", true);
    const q = engine.resume(owner());
    reply(1, snapshot({ open_requests: [question] }));
    await q;
    for (let i = 0; i < 64; i++) add(String(i));
    add("0");
    add("64");
    expect(wanted.size).toBe(67);
    for (const id of ["selected", "busy", "s", "0", "64"]) expect(wanted.has(ownerKey(owner("work", id)))).toBe(true);
    expect(wanted.has(ownerKey(owner("work", "1")))).toBe(false);
    engine.detach(new Error("end"));
  });

  it("isolates pending calls and defers the first failed five-second probe only during work", async () => {
    vi.useFakeTimers();
    const { engine, wanted, sent, link } = harness();
    engine.handleFrame(JSON.stringify(ready(false)));
    wanted.get(ownerKey(owner()))!.working = true;
    void engine.probe();
    await vi.advanceTimersByTimeAsync(4999);
    expect(link.redial).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3001);
    expect(sent.filter(s => s.method === "gateway.ping")).toHaveLength(2);
    expect(link.redial).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5000);
    expect(link.redial).toHaveBeenCalledOnce();
    const abandoned = engine.request("session.list", {});
    engine.detach(new Error("generation changed"));
    await expect(abandoned).rejects.toThrow("generation changed");
  });

  it("serializes asynchronous sends, rejecting all pending work when IPC fails", async () => {
    const { engine, link, sent } = harness([]);
    let fail!: (reason: Error) => void;
    link.send = vi.fn(() => new Promise<void>((_, reject) => { fail = reject; }));
    const outcomes = Promise.allSettled([engine.request("one", {}), engine.request("two", {})]);
    expect(link.send).toHaveBeenCalledTimes(1);
    fail(new Error("ipc"));
    expect((await outcomes).map(x => x.status)).toEqual(["rejected", "rejected"]);
    expect(link.redial).toHaveBeenCalledOnce();
    expect(sent).toEqual([]);
  });
});

describe("snapshot fence", () => {
  it.each(["512/513", "refused", "declined", "truncated", "snapshot_required", "epoch", "5001", "oversize"])(
    "recovers %s from pages and returns a false replay barrier", async reason => {
      const calls: string[] = [];
      const send = (async (method: string, params: Frame) => {
        calls.push(method);
        if (method === "session.events.since") {
          if (reason === "5001" || reason === "oversize") throw { code: reason === "5001" ? 5001 : 1009 };
          if (reason === "declined") return { accepted: false, events: [], replay_epoch: "work-e" };
          if (reason === "512/513") return { replay_epoch: "work-e", events: Array.from({ length: 512 }, (_, i) => delta(i + 1)) };
          return { events: [], replay_epoch: reason === "epoch" ? "expired" : "work-e", [reason]: true };
        }
        if (method === "session.transcript") {
          const n = Number(params.cursor ?? 0);
          return { session_id: "s", rows: n === 2 ? [] : [{ row_id: n + 1 }], next_cursor: String(n + 1) };
        }
        expect(params).toEqual({ profile: "work", session_id: "s", omit_messages: true });
        return snapshot({ running: true, last_sequence: reason === "512/513" ? 513 : 0,
          pending: [{ status: "started" }], prompts: [{ prompt_id: "p" }], open_requests: [question], queue_held: true });
      }) as Send;
      const result = await recoverSession({ cursor: cursor(), held: [], send, overflowed: () => false });
      expect(resumeResult(result)).toMatchObject({
        replay: { accepted: false, reset: true }, messages: [{ row_id: 1 }, { row_id: 2 }],
        partial: true, pending: [{ status: "started" }], prompts: [{ prompt_id: "p" }],
        open_requests: [question], queue_held: true,
      });
      expect(calls).toEqual(["session.events.since", "session.resume", "session.transcript",
        "session.transcript", "session.transcript", "session.resume"]);
    });

  it("keeps a contiguous delta that arrived while paging across subscription renewal", async () => {
    const held: Frame[] = [];
    const send = (async (method: string) => {
      if (method === "session.resume") return held.length
        ? snapshot({ last_sequence: 1, subscription_id: "after" }) : snapshot({ subscription_id: "before" });
      held.push({ ...delta(1), subscription_id: "before" });
      return { session_id: "s", rows: [] };
    }) as Send;
    const result = await recoverSession({ cursor: cursor(), send, held, forceSnapshot: true, overflowed: () => false });
    expect(result.events).toEqual([{ ...delta(1), subscription_id: "after" }]);
    expect(result.applied).toBe(1);
    expect(result.baseline).toBe(0);
  });

  it("ignores foreign frames while paging but retries a same-epoch replay_gap", async () => {
    const held: Frame[] = [];
    let pages = 0;
    const send = (async (method: string) => {
      if (method === "session.resume") return snapshot();
      if (++pages === 1) held.push({ session_id: "s", type: "session.replay_gap", payload: { replay_epoch: "work-e" } });
      held.push(delta(4, "foreign"), { ...delta(4), profile: "other" });
      return { session_id: "s", rows: [] };
    }) as Send;
    const result = await recoverSession({ cursor: cursor(), send, held, forceSnapshot: true, overflowed: () => false });
    expect(pages).toBe(2);
    expect(result.applied).toBe(0);
  });

  it("discards an overflowed tail only under a fresh, revalidated fence", async () => {
    let overflow = true, calls = 0;
    const send = (async (method: string) => method === "session.resume" ?
      snapshot({ last_sequence: ++calls === 1 ? 100 : 4097 }) : { session_id: "s", rows: [] }) as Send;
    const result = await recoverSession({ cursor: cursor(), send, held: [], forceSnapshot: true,
      overflowed: () => overflow, resetOverflow: () => { overflow = false; } });
    expect(result).toMatchObject({ applied: 4097, replayAccepted: false, baseline: 4097 });
    expect(calls).toBe(3);
  });

  it("keeps both resume fences when transcript storage fails over to REST", async () => {
    const pages = vi.fn(async () => [{ id: 92, role: "user" }]);
    const send = vi.fn(async (method: string) => {
      if (method === "session.transcript") throw { code: 5001, data: { reason: "storage_unavailable" } };
      return snapshot();
    });
    const result = await recoverSession({ cursor: cursor(), send: send as Send, held: [], rest: pages,
      forceSnapshot: true, overflowed: () => false });
    expect(result.rows).toEqual([{ id: 92, role: "user" }]);
    expect(pages).toHaveBeenCalledExactlyOnceWith(owner());
    expect(send.mock.calls.map(call => call[0])).toEqual(["session.resume", "session.transcript", "session.resume"]);
  });

  it("rejects a permanently moving fence after three reads", async () => {
    let revision = 0;
    const send = (async (method: string) => method === "session.resume" ?
      snapshot({ revision: ++revision }) : { session_id: "s", rows: [] }) as Send;
    await expect(recoverSession({ cursor: cursor(), send, held: [], forceSnapshot: true,
      overflowed: () => false })).rejects.toThrow("validate");
    expect(revision).toBe(6);
  });
});

describe("prompt.submit empty attachments omission (H224 P0)", () => {
  const guardedBindings = () => {
    const tracker = new SessionBindings(undefined, owner());
    tracker.noteDescribe({
      instance_id: "inst-h224",
      profile_id: "/tmp/hermes",
      authority_epoch: 1,
      capabilities: ["durable-admission-v1", ROUTE_GUARD_CAPABILITY],
    });
    return tracker;
  };

  it.each([
    ["omitted", {}],
    ["empty array", { attachments: [] }],
    ["null", { attachments: null }],
    ["empty images", { images: [] }],
    ["whitespace images", { images: ["", "   "] }],
  ])("omits attachments from prompt.submit wire params when %s while preserving expected_route and submission_id", (_label, extra) => {
    const tracker = guardedBindings();
    const token = "rt1:404131f792eba16a20fb198ca7b112dd";
    const action = translateCanonicalRequest(
      "prompt.submit",
      {
        session_id: "s-mobile",
        text: "Desktop follow-up",
        submission_id: "sub-h224-1",
        profile: "default",
        expected_route: token,
        ...extra,
      },
      tracker,
    );
    expect(action).toEqual({
      kind: "send",
      method: "prompt.submit",
      params: {
        session_id: "s-mobile",
        text: "Desktop follow-up",
        submission_id: "sub-h224-1",
        profile: "default",
        expected_route: token,
      },
    });
    if (action.kind === "send") {
      expect(action.params).not.toHaveProperty("attachments");
    }
  });

  it("preserves explicit non-empty attachments and images through translateCanonicalRequest and executeSessionAction", async () => {
    const tracker = guardedBindings();
    const token = "rt1:404131f792eba16a20fb198ca7b112dd";
    const explicit = [{ path: "/tmp/uploads/report.pdf", mime: "application/pdf" }];
    const sent: Array<{ method: string; params: Record<string, unknown> }> = [];
    const bridge = {
      send: async <T,>(method: string, params: Record<string, unknown> = {}) => {
        sent.push({ method, params });
        return { admission_id: "adm-1", request_id: String(params.submission_id ?? ""), status: "started" } as T;
      },
      replayOpenRequests: () => {},
      isRpcError: (_e: unknown): _e is never => false,
    };

    await executeSessionAction(
      "prompt.submit",
      {
        session_id: "s-mobile",
        text: "plain retry",
        submission_id: "sub-plain",
        attachments: [],
        profile: "default",
        expected_route: token,
      },
      tracker,
      bridge,
    );
    await executeSessionAction(
      "prompt.submit",
      {
        session_id: "s-mobile",
        text: "with pdf",
        submission_id: "sub-pdf",
        attachments: explicit,
        profile: "default",
        expected_route: token,
      },
      tracker,
      bridge,
    );
    await executeSessionAction(
      "prompt.submit",
      {
        session_id: "s-mobile",
        text: "with image",
        submission_id: "sub-img",
        images: ["/tmp/uploads/photo.webp"],
        profile: "default",
        expected_route: token,
      },
      tracker,
      bridge,
    );

    expect(sent[0]).toEqual({
      method: "prompt.submit",
      params: {
        session_id: "s-mobile",
        text: "plain retry",
        submission_id: "sub-plain",
        profile: "default",
        expected_route: token,
      },
    });
    expect(sent[0].params).not.toHaveProperty("attachments");
    expect(sent[1]).toEqual({
      method: "prompt.submit",
      params: {
        session_id: "s-mobile",
        text: "with pdf",
        submission_id: "sub-pdf",
        profile: "default",
        expected_route: token,
        attachments: explicit,
      },
    });
    expect(sent[2]).toEqual({
      method: "prompt.submit",
      params: {
        session_id: "s-mobile",
        text: "with image",
        submission_id: "sub-img",
        profile: "default",
        expected_route: token,
        attachments: [{ path: "/tmp/uploads/photo.webp", mime: "image/webp" }],
      },
    });
  });

  it("maps images when attachments is explicitly empty [] and prefers non-empty explicit attachments over images (R2 P0-1)", async () => {
    const tracker = guardedBindings();
    const token = "rt1:404131f792eba16a20fb198ca7b112dd";
    const sent: Array<{ method: string; params: Record<string, unknown> }> = [];
    const bridge = {
      send: async <T,>(method: string, params: Record<string, unknown> = {}) => {
        sent.push({ method, params });
        return { admission_id: "adm-mixed", request_id: String(params.submission_id ?? ""), status: "started" } as T;
      },
      replayOpenRequests: () => {},
      isRpcError: (_e: unknown): _e is never => false,
    };

    const mixedAction = translateCanonicalRequest(
      "prompt.submit",
      {
        session_id: "s-mobile",
        text: "mixed empty attachments + image",
        submission_id: "sub-mixed-1",
        attachments: [],
        images: ["/tmp/uploads/mixed.webp"],
        profile: "default",
        expected_route: token,
      },
      tracker,
    );
    expect(mixedAction).toEqual({
      kind: "send",
      method: "prompt.submit",
      params: {
        session_id: "s-mobile",
        text: "mixed empty attachments + image",
        submission_id: "sub-mixed-1",
        profile: "default",
        expected_route: token,
        attachments: [{ path: "/tmp/uploads/mixed.webp", mime: "image/webp" }],
      },
    });

    // Same mixed shape dispatched & retried through executeSessionAction preserves media.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await executeSessionAction(
        "prompt.submit",
        {
          session_id: "s-mobile",
          text: "mixed retry",
          submission_id: "sub-mixed-retry",
          attachments: [],
          images: ["/tmp/uploads/retry.webp"],
          profile: "default",
          expected_route: token,
        },
        tracker,
        bridge,
      );
    }
    expect(sent).toEqual([
      {
        method: "prompt.submit",
        params: {
          session_id: "s-mobile",
          text: "mixed retry",
          submission_id: "sub-mixed-retry",
          profile: "default",
          expected_route: token,
          attachments: [{ path: "/tmp/uploads/retry.webp", mime: "image/webp" }],
        },
      },
      {
        method: "prompt.submit",
        params: {
          session_id: "s-mobile",
          text: "mixed retry",
          submission_id: "sub-mixed-retry",
          profile: "default",
          expected_route: token,
          attachments: [{ path: "/tmp/uploads/retry.webp", mime: "image/webp" }],
        },
      },
    ]);

    // Non-empty explicit attachments still take precedence over images.
    const explicitWins = translateCanonicalRequest(
      "prompt.submit",
      {
        session_id: "s-mobile",
        text: "explicit wins",
        submission_id: "sub-explicit-wins",
        attachments: [{ path: "/tmp/uploads/explicit.png", mime: "image/png" }],
        images: ["/tmp/uploads/ignored.webp"],
        profile: "default",
        expected_route: token,
      },
      tracker,
    );
    expect(explicitWins).toEqual({
      kind: "send",
      method: "prompt.submit",
      params: {
        session_id: "s-mobile",
        text: "explicit wins",
        submission_id: "sub-explicit-wins",
        profile: "default",
        expected_route: token,
        attachments: [{ path: "/tmp/uploads/explicit.png", mime: "image/png" }],
      },
    });
  });
});
