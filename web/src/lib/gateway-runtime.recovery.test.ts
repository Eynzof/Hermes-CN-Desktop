// @vitest-environment jsdom
import { IDBFactory } from "fake-indexeddb";
import { IndexedOutbox, freezeOperation } from "@hermes/gateway-client";
import { gatewayAuthority } from "./connection-scope";
import { pausedDeliveriesAtom } from "@/stores/paused-deliveries";
import { QueryClient } from "@tanstack/react-query";
import { createStore } from "jotai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GatewayClient } from "./gateway-client";
import {
  __resetGatewayRuntimeForTests,
  acquireGatewayRuntime,
  reattachActiveSessionAfterReconnect,
  resumeMountedSession,
  resyncActiveSessionAfterHidden,
} from "./gateway-runtime";
import { runtime } from "./runtime";
import { historyFromSnapshot } from "./session-history";
import { isGatewaySessionAttached, rememberSessionMapping } from "./session-map";
import { __resetSessionProfilesForTests, rememberSessionProfile, setExplicitProfileRouting } from "./session-profile";
import { chatRuntimeBySessionAtom, createEmptyChatRuntime, gwSessionIdAtom } from "@/stores/chat";
import { mountedSessionOwnerAtom } from "@/stores/session-route";
import { activeSessionIdAtom } from "@/stores/ui";

const gateway = vi.hoisted(() => ({ client: null as GatewayClient | null }));
vi.mock("./gateway-client", async (original) => ({
  ...await original<typeof import("./gateway-client")>(),
  getGatewayClient: () => gateway.client,
}));

afterEach(() => {
  __resetGatewayRuntimeForTests();
  gateway.client?.close();
  gateway.client = null;
  __resetSessionProfilesForTests();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

interface Call {
  id: string;
  method: string;
  params: Record<string, unknown>;
}

// Drive the actual canonical tracker, RPC adapter, event coalescer and reducer.
// Only the socket is synthetic. Keep replies pending to exercise overlap.
async function openGateway(beforeOpen?: (store: ReturnType<typeof createStore>) => void, alreadyOpen = false) {
  vi.spyOn(runtime, "isNativeGateway").mockReturnValue(true);
  setExplicitProfileRouting(true);
  const store = createStore();
  store.set(gwSessionIdAtom, null);
  store.set(activeSessionIdAtom, null);
  const calls: Call[] = [];
  const frame = (body: object) => socket.onmessage?.({ data: JSON.stringify({ jsonrpc: "2.0", ...body }) });
  const transcript: Record<string, unknown>[] = [];
  const methods: string[] = [];
  const snapshots = new Map<string, Record<string, unknown>>();
  const fence = new Set<string>();
  const key = (call: Call) => JSON.stringify([call.params.session_id, call.params.profile]);
  const reply = (call: Call, result: object) => {
    if (call.method === "session.resume" && "replay_epoch" in result) {
      result = { last_sequence: 0, revision: 1, execution_generation: 1, ...result };
      const snapshot = result as Record<string, unknown>;
      snapshots.set(key({ ...call, params: { ...call.params, session_id: snapshot.session_id } }), snapshot);
    }
    frame({ id: call.id, result });
  };
  const socket = {
    readyState: WebSocket.OPEN,
    onopen: null as (() => void) | null,
    onclose: null as ((event: { code: number }) => void) | null,
    onmessage: null as ((e: { data: string }) => void) | null,
    close: vi.fn(),
    send(text: string) {
      const call = JSON.parse(text) as Call;
      methods.push(call.method);
      if (call.method === "client.capabilities") return reply(call, { ok: true });
      if (call.method === "runtime.describe") {
        return reply(call, { instance_id: "gateway", authority_epoch: 1, capabilities: [] });
      }
      if (call.method === "session.events.since") {
        return reply(call, { replay_epoch: call.params.replay_epoch, events: [], last_sequence: call.params.last_sequence });
      }
      if (call.method === "session.transcript") {
        fence.add(key(call));
        return reply(call, { session_id: call.params.session_id, rows: call.params.cursor ? [] : transcript, next_cursor: "eof" });
      }
      if (call.method === "session.resume" && fence.delete(key(call))) {
        return reply(call, snapshots.get(key(call))!);
      }
      calls.push(call);
    },
  };
  const client = new GatewayClient(() => socket as unknown as WebSocket);
  gateway.client = client;
  const queries = new QueryClient();
  const invalidate = vi.spyOn(queries, "invalidateQueries");
  if (!alreadyOpen) acquireGatewayRuntime(store, queries);
  beforeOpen?.(store);
  const connecting = client.connect();
  socket.onopen!();
  socket.onmessage?.({ data: JSON.stringify({ method: "event", params: { type: "gateway.ready" } }) });
  await connecting;
  if (alreadyOpen) acquireGatewayRuntime(store, queries);
  const event = (params: object) => frame({ method: "event", params });
  const bind = async (sid: string, owner: string, epoch: string) => {
    const binding = client.request("session.resume", { session_id: sid, profile: owner });
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    reply(calls.shift()!, { session_id: sid, replay_epoch: epoch, subscription_id: "sub-" + epoch });
    await binding;
  };
  const gap = (sid: string, epoch: string) =>
    event({ type: "session.replay_gap", session_id: sid, payload: { replay_epoch: epoch, latest_seq: 99 } });
  return { store, client, calls, reply, invalidate, socket, event, bind, gap, queries, transcript, methods };
}

describe("gateway session recovery", () => {
  it("settles a terminal error through a receipt read on the same profile", async () => {
    const db = new IDBFactory();
    vi.stubGlobal("indexedDB", db);
    const { client, bind, calls, reply, event, methods } = await openGateway();
    const sid = "errored", profile = "work";
    const ref = { profile_id: "/abs/path/hermes-home/profiles/work", session_id: sid };
    await bind(sid, profile, "e");
    const sending = client.request("prompt.submit", { session_id: sid, profile, text: "test", submission_id: "send" });
    await vi.waitFor(() => expect(calls[0]?.method).toBe("prompt.submit"));
    reply(calls.shift()!, { ref, status: "started", admission_id: "a" });
    await sending;
    const storage = new IndexedOutbox(db);
    expect(await storage.list()).toHaveLength(1);
    event({ session_id: sid, type: "error", seq: 1, replay_epoch: "e", payload: { message: "turn ended" } });
    await vi.waitFor(() => expect(calls[0]).toMatchObject({
      method: "prompt.receipt", params: { profile, session_id: sid, admission_id: "a" },
    }));
    reply(calls.shift()!, { ref, status: "terminal", admission_id: "a", outcome: "failed" });
    await vi.waitFor(async () => expect(await storage.list()).toEqual([]));
    expect(methods.filter(method => method === "prompt.submit")).toHaveLength(1);
  });

  it.each(["unknown", "route_mismatch"] as const)("removes the restored %s notice without rerunning the request", async reason => {
    const db = new IDBFactory(), storage = new IndexedOutbox(db);
    vi.stubGlobal("indexedDB", db);
    const owner = { ...gatewayAuthority(), profile_id: "work", session_id: "paused" };
    const row = freezeOperation({ owner, op: "edit", submission_id: "sub", rewind_request_id: "rw",
      expected_generation: 3, expected_revision: 4, frozen_payload: { text: "private" } });
    await storage.put({ ...row, paused: reason, rewind_confirmed: true,
      ...(reason === "unknown" ? { admission_id: "a" } : {}) });
    const { store, client, methods, calls, reply } = await openGateway();
    await vi.waitFor(() => expect(store.get(pausedDeliveriesAtom)).toHaveLength(1));
    const [visible] = store.get(pausedDeliveriesAtom);
    expect(visible).toMatchObject({ owner, paused: reason, submission_id: "sub" });
    expect(visible).not.toHaveProperty("frozen_payload");
    if (reason === "unknown") {
      await vi.waitFor(() => expect(calls[0]?.method).toBe("prompt.receipt"));
      reply(calls.shift()!, { admission_id: "a", status: "unknown", ref: {
        profile_id: "/abs/path/hermes-home/profiles/work", session_id: owner.session_id,
      } });
    }
    await client.clearPaused(visible);
    expect(await storage.list()).toEqual([]);
    expect(store.get(pausedDeliveriesAtom)).toEqual([]);
    expect(methods).not.toContain("prompt.submit");
    expect(methods).not.toContain("session.mutate");
  });

  it("isolates compaction summaries that share a durable message row", () => {
    const summary = { row_id: 8, role: "system", row_kind: "compaction", text: "summary" };
    const { messages } = historyFromSnapshot("s", "work", [
      summary, { row_id: 8, role: "user", text: "retained" }, summary, { ...summary, row_id: 10 },
    ]);
    expect(new Set(messages.map(m => m.id)).size).toBe(4);
    expect(messages[1]).toMatchObject({ id: 8, content: "retained" });
    expect(messages[0]).toMatchObject({ row_id: 8, _compressed_summary: true });
    expect(messages[0].id).toBeLessThan(0);
    expect(messages[3].id).toBe(10);
  });

  it("holds early frames for the logical ID until the recovered physical ID has been rebound", async () => {
    const { store, client, calls, reply, event, bind, gap } = await openGateway();
    const previous = "physical", next = "logical";
    store.set(gwSessionIdAtom, previous);
    store.set(mountedSessionOwnerAtom, { profile: "work", sessionIds: [previous, next] });
    await bind(previous, "work", "old");
    let duringRestore: number | undefined;
    const unsub = client.onAny(frame => {
      if (frame.type !== "gateway.restored") return;
      for (const [type, seq] of [["message.delta", 4], ["message.complete", 5]]) {
        event({ session_id: next, replay_epoch: "fresh", seq, type, turn_id: "T",
          payload: { text: "after", status: "complete" } });
      }
      duringRestore = store.get(chatRuntimeBySessionAtom)[next]?.lastEventSeq;
    });
    gap(previous, "old");
    reply(calls.shift()!, { session_id: next, replay_epoch: "fresh", subscription_id: "new",
      last_sequence: 3, running: true, prompts: [], pending: [] });
    await vi.waitFor(() => expect(store.get(gwSessionIdAtom)).toBe(next));
    unsub();
    expect(duringRestore).toBeUndefined();
    expect(store.get(chatRuntimeBySessionAtom)[next]).toMatchObject({ lastEventSeq: 5, streamStatus: "complete" });
  });

  it("preserves the full history query on cold attach to a warm Core session", async () => {
    const { store, calls, reply, queries, methods, event } = await openGateway();
    const sid = "warm", key = ["session-messages", "work", sid];
    const cache = { session_id: sid, messages: [{ id: 78, images: ["image"], display_metadata: { input_id: "xyz" } }] };
    queries.setQueryData(key, cache);
    const attached = resumeMountedSession(store, queries, sid, "work");
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    reply(calls.shift()!, { session_id: sid, replay_epoch: "e", subscription_id: "sub", last_sequence: 513,
      running: true, messages_omitted: true, messages: [], pending: [], prompts: [] });
    await attached;
    expect(methods.filter(m => m.startsWith("session."))).toEqual(["session.resume"]);
    expect(queries.getQueryData(key)).toEqual(cache);
    const rt = () => store.get(chatRuntimeBySessionAtom)[sid]!;
    expect(rt().lastEventSeq).toBe(513);
    const active = rt().activeAssistantId;
    expect(active).toBeTruthy();
    event({ type: "message.delta", session_id: sid, replay_epoch: "e", seq: 514, payload: { text: "tail" } });
    await vi.waitFor(() => expect(rt().lastEventSeq).toBe(514));
    expect(rt().activeAssistantId).toBe(active);
  });

  it("commits fenced pages and restores a partial bubble, open questions and held FIFO before the next delta", async () => {
    const { store, bind, calls, reply, event, gap, queries, transcript } = await openGateway();
    const sid = "active";
    store.set(gwSessionIdAtom, sid);
    store.set(mountedSessionOwnerAtom, { profile: "work", sessionIds: [sid] });
    await bind(sid, "work", "e");
    transcript.push({ row_id: 4, role: "user", text: "one" }, { row_id: 9, role: "assistant", text: "two" });
    gap(sid, "e");
    const request = { id: "srq-1", method: "clarify", params: { session_id: sid, questions: [{ qid: "q", question: "why?" }] } };
    reply(calls.shift()!, {
      session_id: sid, replay_epoch: "e", subscription_id: "new", last_sequence: 513, running: true,
      pending: [{ admission_id: "adm", status: "started", execution_generation: 1 }], queue_held: true,
      prompts: [{ prompt_id: "p", kind: "approval", execution_generation: 1, command: "ls", choices: ["once"] }],
      open_requests: [request],
    });
    const live = () => store.get(chatRuntimeBySessionAtom)[sid]!;
    await vi.waitFor(() => expect(live()?.lastEventSeq).toBe(513));
    expect(queries.getQueryData(["session-messages", "work", sid])).toMatchObject({
      messages: [{ id: 4, content: "one" }, { id: 9, content: "two" }],
    });
    expect(live().pendingApprovals.map(c => c.requestId)).toEqual(["p"]);
    expect(live().pendingClarifications?.map(c => c.requestId)).toEqual(["srq-1"]);
    expect(live().queueHeld).toBe(true);
    expect(live().pendingAdmissions).toMatchObject([{ admission_id: "adm" }]);
    const active = live().activeAssistantId;
    expect(active).toBeTruthy();
    expect(live().messages.at(-1)?.metadata?.joinedMidway).toBe(true);
    event({ type: "message.delta", session_id: sid, seq: 514, replay_epoch: "e", admission_id: "adm",
      turn_id: "T", payload: { text: "tail" } });
    await vi.waitFor(() => expect(live()?.lastEventSeq).toBe(514));
    expect(live().activeAssistantId).toBe(active);
    expect(live().messages.filter(m => m.role === "assistant")).toHaveLength(1);
    expect(live().messages.at(-1)?.parts).toContainEqual({ type: "text", text: "tail" });
  });

  it.each(["payload", "envelope"])("resubscribes only the matching profile after replay_gap (%s) without reusing its cursor", async (source) => {
    const { store, client, calls, reply, event, invalidate, socket } = await openGateway();
    const sid = "shared";
    for (const profile of ["chief", "cfo"]) {
      const binding = client.request("session.resume", { session_id: sid, profile });
      await vi.waitFor(() => expect(calls).toHaveLength(1));
      reply(calls.shift()!, {
        session_id: sid, replay_epoch: profile, subscription_id: "sub-" + profile, last_sequence: 90,
      });
      await binding;
    }
    store.set(mountedSessionOwnerAtom, { profile: "chief", sessionIds: [sid] });
    store.set(gwSessionIdAtom, sid);
    rememberSessionMapping(sid, sid);
    const gap = (epoch: string) => event({
      type: "session.replay_gap", session_id: sid,
      ...(source === "envelope" ? { replay_epoch: epoch } : {}),
      payload: { latest_seq: 999, ...(source === "payload" ? { replay_epoch: epoch } : {}) },
    });
    event({ type: "message.start", session_id: sid, seq: 91, replay_epoch: "chief", payload: {} });
    gap("cfo");
    const foreign = calls.shift()!;
    expect(foreign.params.profile).toBe("cfo");
    reply(foreign, { session_id: sid, replay_epoch: "cfo", subscription_id: "new-cfo", last_sequence: 90 });
    expect(store.get(chatRuntimeBySessionAtom)[sid]?.lastEventSeq).toBe(91);
    expect(isGatewaySessionAttached(sid)).toBe(true);
    gap("chief");
    const partial = store.get(chatRuntimeBySessionAtom)[sid];
    expect(partial?.lastEventSeq).toBeUndefined();
    expect(partial?.messages.at(-1)?.metadata?.joinedMidway).toBe(true);
    expect(isGatewaySessionAttached(sid)).toBe(false);
    expect(client.hasWantedSession(sid, "chief")).toBe(true);
    expect(client.resolveEventProfile(sid, "cfo")).toBe("cfo");
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({
      method: "session.resume", params: { session_id: sid, profile: "chief", omit_messages: true },
    });
    expect(calls[0]!.params).not.toHaveProperty("since_seq");
    // A new-epoch event can beat the resume receipt. It must survive the old watermark.
    event({ type: "message.delta", session_id: sid, replay_epoch: "fresh", seq: 2, payload: { text: "continued" } });
    reply(calls[0]!, {
      session_id: sid, subscription_id: "new-sub", replay_epoch: "fresh", last_sequence: 1,
      running: true, prompts: [],
    });
    await vi.waitFor(() => expect(isGatewaySessionAttached(sid)).toBe(true));
    event({ type: "message.complete", session_id: sid, replay_epoch: "fresh", seq: 3, payload: { status: "complete" } });
    const resumed = store.get(chatRuntimeBySessionAtom)[sid];
    expect(resumed?.lastEventSeq).toBe(3);
    expect(resumed?.messages.at(-1)?.parts).toContainEqual({ type: "text", text: "continued" });
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: ["session-messages", "cfo", sid], exact: true });
    expect(socket.close).not.toHaveBeenCalled();
    expect(client.state).toBe("open");
  });

  it.each([false, true])("preserves the verified owner of an unmounted active gap across colliding session IDs (stale registry = %s)", async (staleRegistry) => {
    const { store, client, bind, gap, calls, reply } = await openGateway();
    const sid = "unmounted-shared";
    await bind(sid, "work", "a");
    await bind(sid, "personal", "b");
    store.set(gwSessionIdAtom, sid);
    rememberSessionMapping(sid, "stored-work", staleRegistry ? "work" : undefined);
    if (staleRegistry) rememberSessionProfile(sid, "personal");
    expect(store.get(mountedSessionOwnerAtom)).toBeNull();
    expect(client.resolveEventProfile(sid)).toBeUndefined();
    gap(sid, "a");
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({
      method: "session.resume", params: { session_id: sid, profile: "work" },
    });
    reply(calls[0]!, {
      session_id: sid, stored_session_id: "stored-work", profile: "work", replay_epoch: "c", subscription_id: "new",
    });
    await vi.waitFor(() => expect(isGatewaySessionAttached(sid)).toBe(true));
    expect(store.get(chatRuntimeBySessionAtom)[sid]?.ownerProfile).toBe("work");
    expect(client.resolveEventProfile(sid, "b")).toBe("personal");
  });

  it("discards a held gap from an older epoch without invalidating the new subscription", async () => {
    const { store, client, bind, gap, calls, reply, queries } = await openGateway();
    const sid = "old-gap";
    await bind(sid, "work", "before");
    store.set(gwSessionIdAtom, sid);
    rememberSessionProfile(sid, "work");
    const opening = resumeMountedSession(store, queries, sid, "work");
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    gap(sid, "before");
    reply(calls[0]!, { session_id: sid, replay_epoch: "after", subscription_id: "fresh" });
    await opening;
    expect(isGatewaySessionAttached(sid)).toBe(true);
    expect(client.resolveEventProfile(sid, "after", "fresh")).toBe("work");
    expect(calls).toHaveLength(1);
  });

  it("revalidates a same-epoch gap inside the ordinary open barrier", async () => {
    const { store, bind, gap, calls, reply, queries } = await openGateway();
    const sid = "open-gap";
    await bind(sid, "work", "epoch");
    const opening = resumeMountedSession(store, queries, sid, "work");
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    gap(sid, "epoch");
    reply(calls[0]!, { session_id: sid, replay_epoch: "epoch", subscription_id: "old" });
    await opening;
    expect(calls).toHaveLength(1);
    expect(isGatewaySessionAttached(sid)).toBe(true);
  });

  it.each([false, true])("coalesces gap bursts and caps consecutive recovery with backoff (background = %s)", async (background) => {
    const { store, bind, gap, calls, reply, event, invalidate } = await openGateway();
    const sid = "burst";
    await bind(sid, "work", "epoch");
    const selected = background ? "other" : sid;
    store.set(gwSessionIdAtom, selected);
    if (background) store.set(mountedSessionOwnerAtom, { profile: "personal", sessionIds: ["other"] });
    event({ type: "message.start", session_id: sid, replay_epoch: "epoch", seq: 1, payload: {} });
    vi.useFakeTimers();
    gap(sid, "epoch");
    for (const [index, delay] of [0, 250, 500].entries()) {
      if (delay) {
        await vi.advanceTimersByTimeAsync(delay - 1);
        expect(calls).toHaveLength(index);
      }
      await vi.advanceTimersByTimeAsync(delay ? 1 : 0);
      expect(calls).toHaveLength(index + 1);
      expect(calls[index]).toMatchObject({ method: "session.resume", params: { profile: "work", session_id: sid } });
      for (let n = 0; n < 5; n++) gap(sid, "epoch");
      expect(calls).toHaveLength(index + 1);
      reply(calls[index]!, { session_id: sid, replay_epoch: "epoch", subscription_id: "s-" + index, running: true });
      await vi.advanceTimersByTimeAsync(0);
      gap(sid, "epoch");
    }
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toHaveLength(3);
    expect(store.get(gwSessionIdAtom)).toBe(selected);
    expect(isGatewaySessionAttached(sid)).toBe(false);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["session-messages", "work", sid] });
  });

  it("bounds consecutive gaps just after each receipt and merges duplicate gaps during backoff", async () => {
    const { store, bind, calls, gap, reply } = await openGateway();
    const sid = "post-receipt";
    await bind(sid, "work", "epoch");
    store.set(gwSessionIdAtom, sid);
    vi.useFakeTimers();
    for (const [index, delay] of [0, 250, 500].entries()) {
      gap(sid, "epoch");
      if (delay) {
        await vi.advanceTimersByTimeAsync(delay - 1);
        expect(calls).toHaveLength(index);
        gap(sid, "epoch");
      }
      await vi.advanceTimersByTimeAsync(delay ? 1 : 0);
      expect(calls).toHaveLength(index + 1);
      reply(calls[index]!, { session_id: sid, replay_epoch: "epoch", subscription_id: "new-" + index });
      await vi.advanceTimersByTimeAsync(0);
      expect(isGatewaySessionAttached(sid)).toBe(true);
    }
    gap(sid, "epoch");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toHaveLength(3);
    // An explicit foreground resync must still be able to recover.
    const resync = resyncActiveSessionAfterHidden("visible");
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(4);
    reply(calls[3]!, { session_id: sid, replay_epoch: "new", subscription_id: "resynced" });
    await resync;
    expect(isGatewaySessionAttached(sid)).toBe(true);
    await vi.advanceTimersByTimeAsync(5_000);
    gap(sid, "new");
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(5);
    reply(calls[4]!, { session_id: sid, replay_epoch: "new", subscription_id: "after-quiet" });
    await vi.advanceTimersByTimeAsync(0);
    expect(isGatewaySessionAttached(sid)).toBe(true);
  });

  it("cancels a queued gap retry after the socket generation changes", async () => {
    const { store, client, bind, gap, calls, reply, socket } = await openGateway();
    const sid = "retry-cancel";
    await bind(sid, "work", "epoch");
    store.set(gwSessionIdAtom, sid);
    vi.useFakeTimers();
    gap(sid, "epoch");
    await vi.advanceTimersByTimeAsync(0);
    gap(sid, "epoch");
    reply(calls[0]!, { session_id: sid, replay_epoch: "epoch", subscription_id: "old" });
    await vi.advanceTimersByTimeAsync(0);
    client.close();
    const pending = client.connect();
    socket.onopen!();
    socket.onmessage?.({ data: JSON.stringify({ method: "event", params: { type: "gateway.ready" } }) });
    await pending;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toHaveLength(1);
  });

  it("drains overlapping visibility and reconnect triggers once against the latest session after failure", async () => {
    const { client, store } = await openGateway();
    store.set(gwSessionIdAtom, "first");
    let reject!: (error: Error) => void;
    const request = vi.spyOn(client, "request")
      .mockReturnValueOnce(new Promise((_resolve, fail) => { reject = fail; }))
      .mockResolvedValue({ session_id: "latest" });
    const first = reattachActiveSessionAfterReconnect();
    const visible = resyncActiveSessionAfterHidden("visible");
    store.set(gwSessionIdAtom, "latest");
    const reopened = reattachActiveSessionAfterReconnect();
    expect(request).toHaveBeenCalledTimes(1);
    reject(new Error("old socket went away"));
    await Promise.all([first, visible, reopened]);
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[1]![1]).toMatchObject({ session_id: "latest" });
    expect(store.get(gwSessionIdAtom)).toBe("latest");
  });

  it("uses a rotated gap epoch only to request a fresh binding for the sole verified owner", async () => {
    const { store, client, calls, reply, event } = await openGateway();
    const sid = "rotated";
    const first = client.request("session.resume", { session_id: sid, profile: "work" });
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    reply(calls.shift()!, { session_id: sid, replay_epoch: "old", subscription_id: "sub" });
    await first;
    store.set(gwSessionIdAtom, sid);
    // The verified binding may be the only owner hint before UI persistence.
    event({ type: "session.replay_gap", session_id: sid, payload: { replay_epoch: "rotated", latest_seq: 2 } });
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ method: "session.resume", params: { session_id: sid, profile: "work" } });
    expect(client.resolveEventProfile(sid, "rotated")).toBeUndefined();
    reply(calls[0]!, { session_id: sid, replay_epoch: "authoritative", subscription_id: "next" });
    await vi.waitFor(() => expect(client.resolveEventProfile(sid, "authoritative")).toBe("work"));
  });

  it("keeps the gap signal when a resume already holds a full queue of live frames", async () => {
    const { store, client, calls, reply, event } = await openGateway();
    const sid = "overflow";
    store.set(gwSessionIdAtom, sid);
    rememberSessionProfile(sid, "work");
    const first = client.request("session.resume", { session_id: sid, profile: "work" });
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    const binding = { session_id: sid, replay_epoch: "ep", subscription_id: "sub" };
    reply(calls.shift()!, binding);
    await first;
    const pending = reattachActiveSessionAfterReconnect();
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    for (let seq = 1; seq <= 2_001; seq++) {
      event({ type: "message.delta", session_id: sid, session_seq: seq, replay_epoch: "ep", payload: { text: "." } });
    }
    event({ type: "session.replay_gap", session_id: sid, payload: { replay_epoch: "ep", latest_seq: 2_002 } });
    reply(calls.shift()!, { ...binding, last_sequence: 2002, subscription_id: "new" });
    await pending;
    expect(calls).toEqual([]);
    expect(client.resolveEventProfile(sid, "ep", "new")).toBe("work");
  });

  it("rebinds a streaming background session without replacing the foreground chat", async () => {
    const { store, client, calls, reply, event } = await openGateway();
    const sid = "background";
    store.set(gwSessionIdAtom, "foreground");
    rememberSessionProfile(sid, "work");
    rememberSessionMapping(sid, sid);
    const first = client.request("session.resume", { session_id: sid, profile: "work" });
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    reply(calls.shift()!, { session_id: sid, replay_epoch: "a", subscription_id: "old" });
    await first;
    event({ type: "message.start", session_id: sid, replay_epoch: "a", seq: 1, payload: {} });
    event({ type: "session.replay_gap", session_id: sid, payload: { replay_epoch: "a", latest_seq: 30 } });
    expect(isGatewaySessionAttached(sid)).toBe(false);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ method: "session.resume", params: { session_id: sid, profile: "work" } });
    reply(calls[0]!, { session_id: sid, replay_epoch: "b", subscription_id: "new", running: true, last_sequence: 1 });
    await vi.waitFor(() => expect(isGatewaySessionAttached(sid)).toBe(true));
    expect(store.get(gwSessionIdAtom)).toBe("foreground");
    event({ type: "message.complete", session_id: sid, replay_epoch: "b", seq: 2, payload: { status: "complete" } });
    expect(store.get(chatRuntimeBySessionAtom)[sid]?.streamStatus).toBe("complete");
  });

  it("keeps auth suspension when foreground resync runs after 4401", async () => {
    const { client, socket } = await openGateway();
    socket.onclose!({ code: 4401 });
    const force = vi.spyOn(client, "forceReconnect");
    await resyncActiveSessionAfterHidden("visible");
    expect(force).not.toHaveBeenCalled();
    expect(client.state).toBe("closed");
  });

  it.each([true, false])("restores a cold-start alias and owner (socket already open = %s)", async (alreadyOpen) => {
    const { calls, store, reply } = await openGateway((store) => {
      rememberSessionMapping("cold-gw", "cold-persistent");
      rememberSessionProfile("cold-gw", "work");
      store.set(activeSessionIdAtom, "cold-persistent");
      store.set(chatRuntimeBySessionAtom, { "cold-gw": createEmptyChatRuntime() });
    }, alreadyOpen);
    expect(store.get(gwSessionIdAtom)).toBe("cold-gw");
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({
      method: "session.resume", params: { session_id: "cold-persistent", profile: "work" },
    });
    reply(calls[0]!, { session_id: "fresh-gw", stored_session_id: "cold-persistent" });
    await vi.waitFor(() => expect(store.get(gwSessionIdAtom)).toBe("fresh-gw"));
  });
});
