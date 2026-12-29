import { IDBDatabase, IDBFactory } from "fake-indexeddb";
import { describe, expect, it, vi } from "vitest";
import {
  DurableOutbox, IndexedOutbox, OUTBOX_TTL, OutboxPaused, activeAdmissions, freezeOperation, ownerKey,
  type Dispatch, type Frame, type Operation,
} from "./index";

const owner = { backend_id: "server", principal: "alice", profile_id: "work", session_id: "s" };
function operation(): Operation {
  return {
    owner, op: "edit", submission_id: "submit", branch_request_id: "branch", branch_payload: { title: "before" },
    rewind_request_id: "rewind", expected_revision: 1, expected_generation: 2, target_message_id: 45,
    frozen_payload: { text: "new", expected_route: "frozen" },
  };
}
const submit = (): Operation => ({
  owner, op: "submit", submission_id: "submit", expected_revision: 2, expected_generation: 3,
  frozen_payload: { text: "new", expected_route: "frozen" },
});
const mutation = (p: Frame) => ({ session_id: "s", operation: p.operation, revision: 2,
  ...(p.operation === "branch" ? { branched_session_id: "child" } : { rewound_count: 4 }) });

describe("IndexedDB crash-durable outbox", () => {
  it.each(["branch", "rewind", "prompt.submit"])("resumes interrupted %s using the same frozen intent", async interrupted => {
    const db = new IDBFactory();
    const first = new DurableOutbox(new IndexedOutbox(db));
    const original = operation();
    const sent: Frame[] = [];
    const sending = first.enqueue(original, async (method, params) => {
      const [durable] = await new IndexedOutbox(db).list();
      expect(durable).toMatchObject({
        owner_key: ownerKey(owner), branch_request_id: "branch", rewind_request_id: "rewind",
        submission_id: "submit", expected_revision: 1, expected_generation: 2,
        frozen_payload: { text: "new", expected_route: "frozen" },
      });
      expect(durable.frozen_payload).not.toHaveProperty("attachments");
      if (interrupted === (params.operation ?? method)) {
        sent.push(params);
        throw new Error("lost receipt");
      }
      return mutation(params);
    });
    original.frozen_payload.text = "changed";
    original.frozen_payload.expected_route = "unconfirmed";
    await expect(sending).rejects.toThrow("lost receipt");
    const second = new DurableOutbox(new IndexedOutbox(db));
    const [row] = await second.pending(owner);
    expect(row.branch_confirmed).toBe(interrupted !== "branch");
    expect(row.rewind_confirmed).toBe(interrupted === "prompt.submit");
    const calls: Frame[] = [];
    const receipt = await second.recover(row, async (method, params) => {
      calls.push(params);
      return method === "prompt.submit" ? { admission_id: "A", status: "started" } : mutation(params);
    });
    expect(sent[0]).toEqual(calls[0]);
    expect(calls.at(-1)).toMatchObject({ submission_id: "submit", expected_route: "frozen", text: "new" });
    expect(calls.at(-1)).not.toHaveProperty("attachments");
    if (interrupted !== "prompt.submit") expect(calls.at(-2)).toMatchObject({
      expected_revision: 2, expected_generation: 2, request_id: "rewind",
      payload: { target_message_id: 45, expected_route: "frozen" },
    });
    expect(receipt).toMatchObject({ admission_id: "A", client_message_id: "submit", removed: 4 });
    expect(receipt).not.toHaveProperty("turn_id");
    const third = new DurableOutbox(new IndexedOutbox(db));
    const read = vi.fn<Dispatch>().mockResolvedValue({ admission_id: "A", status: "terminal" });
    await third.recover((await third.pending(owner))[0], read);
    expect(read).toHaveBeenCalledExactlyOnceWith("prompt.receipt", { profile: "work", session_id: "s", admission_id: "A" });
    expect(await third.pending(owner)).toEqual([]);
  });

  it.each([
    ["default", "/abs/path/hermes-home"], ["work", "/abs/path/hermes-home/profiles/work"],
    ["work", "C:\\Hermes\\profiles\\work"],
  ])("accepts the authority home for logical profile %s (%s)", async (profile_id, home) => {
    const current = { ...owner, profile_id };
    const ref = { profile_id: home, session_id: current.session_id };
    const receipt = { ref, admission_id: "A", sequence: 1, status: "started", authority_epoch: 3, execution_generation: 1 };
    const outbox = new DurableOutbox(new IndexedOutbox(new IDBFactory()));
    await outbox.enqueue({ ...submit(), owner: current }, async () => receipt);
    const [row] = await outbox.pending(current);
    expect(row.admission_id).toBe("A");
    const pending = { ...receipt, text: "hello", input_id: "submit" };
    expect(activeAdmissions({ session_id: "s", pending: [
      pending, { ...pending, profile: "other" }, { ...pending, ref: { ...ref, session_id: "other" } },
    ] }, profile_id)).toEqual([expect.objectContaining({ admissionId: "A", text: "hello" })]);
    await expect(outbox.recover(row, async () => ({ ...receipt, admission_id: "B", status: "terminal" })))
      .rejects.toThrow("Invalid admission receipt");
    await expect(outbox.recover(row, async () => ({ ...receipt, ref: { ...ref, session_id: "other" }, status: "terminal" })))
      .rejects.toThrow("Invalid admission receipt");
    await outbox.recover(row, async () => ({ ...receipt, status: "terminal" }));
    expect(await outbox.pending(current)).toEqual([]);
  });

  it("rejects an empty admission ID without settling the frozen operation", async () => {
    const outbox = new DurableOutbox(new IndexedOutbox(new IDBFactory()));
    await expect(outbox.enqueue(submit(), async () => ({
      ref: { session_id: "s", profile_id: "/abs/path/hermes-home/profiles/work" },
      status: "terminal", admission_id: "",
    }))).rejects.toThrow("Invalid admission receipt");
    expect(await outbox.pending(owner)).toHaveLength(1);
  });

  it("retires old uncommitted pauses on reload without dispatching them", async () => {
    const store = new IndexedOutbox(new IDBFactory());
    await store.put({ ...freezeOperation(submit()), paused: "unknown" });
    const outbox = new DurableOutbox(store);
    expect(await outbox.pending(owner)).toEqual([]);
    expect(await store.list()).toEqual([]);
  });

  it.each([[4009, "route_mismatch"], [4001, "revision_conflict"], [4001, "unknown_execution"],
    [4001, "invalid_params"]] as const)("surfaces %s %s without leaving an uncommitted row", async (code, reason) => {
    const db = new IDBFactory();
    const outbox = new DurableOutbox(new IndexedOutbox(db));
    const send = vi.fn<Dispatch>().mockRejectedValue({ code, data: { reason } });
    await expect(outbox.enqueue(operation(), send)).rejects.toMatchObject({ code });
    const next = new DurableOutbox(new IndexedOutbox(db));
    expect(await next.pending(owner)).toEqual([]);
    expect(send).toHaveBeenCalledOnce();
    await next.enqueue(submit(), async () => ({ status: "terminal", admission_id: "B" }));
  });

  it.each(["branch", "rewind", "admission"])("clears a confirmed %s pause only by the same owner's exact version", async stage => {
    const db = new IDBFactory();
    const outbox = new DurableOutbox(new IndexedOutbox(db));
    const send = vi.fn<Dispatch>(async (method, params) => {
      if (stage === "branch" && params.operation === "rewind") throw { code: 4001, data: { reason: "revision_conflict" } };
      if (method === "session.mutate") return mutation(params);
      if (stage === "rewind") throw { code: 4009, data: { reason: "route_mismatch" } };
      return { status: "unknown", admission_id: "A" };
    });
    await expect(outbox.enqueue(operation(), send)).rejects.toBeDefined();
    const next = new DurableOutbox(new IndexedOutbox(db));
    const [row] = await next.pending(owner);
    expect(row.paused).toBe(stage === "branch" ? "revision_conflict" : stage === "rewind" ? "route_mismatch" : "unknown");
    await expect(next.enqueue(operation(), send)).rejects.toBeInstanceOf(OutboxPaused);
    await next.clearPaused({ ...row, owner: { ...owner, profile_id: "other" } });
    await next.clearPaused({ ...row, version: row.version + 1 });
    expect(await next.pending(owner)).toEqual([row]);
    await next.clearPaused(row);
    expect(await next.pending(owner)).toEqual([]);
    expect(send).toHaveBeenCalledTimes(stage === "branch" ? 2 : 3);
  });

  it("unknown pauses FIFO for this owner and a terminal receipt settles immediately", async () => {
    const changed = vi.fn();
    const outbox = new DurableOutbox(new IndexedOutbox(new IDBFactory()), changed);
    const send = vi.fn<Dispatch>().mockResolvedValue({ status: "unknown", admission_id: "A" });
    await expect(outbox.enqueue(submit(), send)).rejects.toThrow("后续消息已暂停");
    await expect(outbox.enqueue({ ...submit(), submission_id: "follower" }, send)).rejects.toThrow("后续消息已暂停");
    expect(changed).toHaveBeenCalledWith(expect.objectContaining({ paused: "unknown" }));
    expect(send).toHaveBeenCalledOnce();
    const other = { ...owner, principal: "bob" };
    await outbox.enqueue({ ...submit(), owner: other }, async () => ({ status: "terminal", admission_id: "B" }));
    expect(await outbox.pending(other)).toEqual([]);
    const [paused] = await outbox.pending(owner);
    expect(paused.paused).toBe("unknown");
    const check = vi.fn<Dispatch>().mockResolvedValue({ status: "terminal", admission_id: "A" });
    await outbox.recover(paused, check);
    expect(check).toHaveBeenCalledExactlyOnceWith("prompt.receipt", { profile: "work", session_id: "s", admission_id: "A" });
    expect(await outbox.pending(owner)).toEqual([]);
  });

  it("omits empty attachments on freeze, enqueue, retry, and legacy recovery while preserving non-empty attachments", async () => {
    for (const emptyPayload of [
      { text: "plain", expected_route: "rt1:aaa" },
      { text: "plain", attachments: [], expected_route: "rt1:aaa" },
      { text: "plain", attachments: null, expected_route: "rt1:aaa" },
    ]) {
      const frozen = freezeOperation({ ...submit(), frozen_payload: emptyPayload });
      expect(frozen.frozen_payload).toEqual({
        text: "plain",
        expected_route: "rt1:aaa",
        session_id: "s",
        profile: "work",
        submission_id: "submit",
      });
      expect(frozen.frozen_payload).not.toHaveProperty("attachments");
    }

    // Legacy persisted outbox rows saved with `attachments: []` before the fix
    // must also omit `attachments` when recovered after reconnect.
    const db = new IDBFactory();
    const store = new IndexedOutbox(db);
    const legacyRow = {
      ...freezeOperation({ ...submit(), submission_id: "legacy-sub" }),
      frozen_payload: {
        text: "from-old-client",
        attachments: [],
        expected_route: "rt1:legacy",
        session_id: "s",
        profile: "work",
        submission_id: "legacy-sub",
      },
    };
    await store.put(legacyRow);
    const recoveredPayloads: Frame[] = [];
    const outbox = new DurableOutbox(new IndexedOutbox(db));
    const [pendingLegacy] = await outbox.pending(owner);
    await outbox.recover(pendingLegacy, async (_method, params) => {
      recoveredPayloads.push(params);
      return { admission_id: "A-legacy", status: "terminal" };
    });
    expect(recoveredPayloads).toEqual([{
      text: "from-old-client",
      expected_route: "rt1:legacy",
      session_id: "s",
      profile: "work",
      submission_id: "legacy-sub",
    }]);
    expect(recoveredPayloads[0]).not.toHaveProperty("attachments");

    // Explicit non-empty attachments must survive freeze, interrupted send, and recovery verbatim.
    const media = [{ path: "/tmp/uploads/diagram.png", mime: "image/png" }];
    const mediaDb = new IDBFactory();
    const first = new DurableOutbox(new IndexedOutbox(mediaDb));
    const mediaOp: Operation = {
      ...submit(),
      submission_id: "media-sub",
      frozen_payload: { text: "see image", attachments: media, expected_route: "rt1:media" },
    };
    await expect(first.enqueue(mediaOp, async () => { throw new Error("disconnect"); })).rejects.toThrow("disconnect");
    const second = new DurableOutbox(new IndexedOutbox(mediaDb));
    const [pendingMedia] = await second.pending(owner);
    expect(pendingMedia.frozen_payload.attachments).toEqual(media);
    const mediaSent: Frame[] = [];
    await second.recover(pendingMedia, async (_method, params) => {
      mediaSent.push(params);
      return { admission_id: "A-media", status: "terminal" };
    });
    expect(mediaSent).toEqual([{
      text: "see image",
      attachments: media,
      expected_route: "rt1:media",
      session_id: "s",
      profile: "work",
      submission_id: "media-sub",
    }]);
  });

  it("excludes a competing tab and expires old entries while preserving a newer same-ID copy", async () => {
    const db = new IDBFactory();
    const a = new IndexedOutbox(db);
    const b = new IndexedOutbox(db);
    await a.lease(ownerKey(owner), async () => {
      await expect(b.lease(ownerKey(owner), async () => {})).rejects.toThrow("标签页");
    });
    await b.lease(ownerKey(owner), async check => check());
    await a.put(freezeOperation(submit(), Date.now() - OUTBOX_TTL));
    const live = freezeOperation({ ...submit(), owner: { ...owner, profile_id: "other" } });
    await b.put(live);
    await expect(a.put(live)).rejects.toThrow("Stale outbox version");
    expect(await b.list()).toEqual([live]);
  });
});

it("never resurrects a first send cancelled while storage was committing", async () => {
  const store = new IndexedOutbox(new IDBFactory());
  const outbox = new DurableOutbox(store);
  const cancelled = Object.assign(new Error("expired"), { beforeDispatch: true });
  await expect(outbox.enqueue(submit(), async () => { throw cancelled; })).rejects.toThrow("expired");
  expect(await store.list()).toEqual([]);
  await expect(outbox.enqueue(submit(), async () => { throw new Error("offline"); })).rejects.toThrow("offline");
  await expect(outbox.enqueue(submit(), async () => { throw cancelled; })).rejects.toThrow("expired");
  expect(await store.list()).toHaveLength(1);
});

it("reopens IndexedDB after a failed first open", async () => {
  const factory = new IDBFactory();
  const open = vi.spyOn(factory, "open").mockImplementationOnce(() => {
    const request = { error: new Error("temporary database error") } as IDBOpenDBRequest;
    queueMicrotask(() => request.onerror?.call(request, new Event("error")));
    return request;
  });
  const store = new IndexedOutbox(factory);
  await expect(store.list()).rejects.toThrow("temporary database error");
  await expect(store.list()).resolves.toEqual([]);
  expect(open).toHaveBeenCalledTimes(2);
});

it.each([false, true])("preserves the task outcome when IndexedDB lease release fails (failed=%s)", async failed => {
  const store = new IndexedOutbox(new IDBFactory());
  const transaction = vi.spyOn(IDBDatabase.prototype, "transaction");
  try {
    const result = store.lease("sender", async () => {
      transaction.mockImplementationOnce(() => { throw new Error("release failed"); });
      if (failed) throw new Error("original");
      return "sent";
    });
    if (failed) await expect(result).rejects.toThrow("original");
    else await expect(result).resolves.toBe("sent");
  } finally {
    transaction.mockRestore();
  }
});
