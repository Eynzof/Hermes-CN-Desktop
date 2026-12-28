import { afterEach, describe, expect, it, vi } from "vitest";
import type { ComposerAttachment } from "@/components/chat/composer-types";
import {
  canSteerQueuedEntry,
  deserializeQueue,
  enqueue,
  entriesFor,
  hasNonSerializableAttachments,
  rebindEntriesRoute,
  removeEntry,
  serializeQueue,
  shouldAutoDrainOnSettle,
  updateEntry,
  type QueuedPromptEntry,
} from "./composer-queue";

function entry(overrides: Partial<QueuedPromptEntry>): QueuedPromptEntry {
  return { id: "e1", text: "hi", attachments: [], queuedAt: 1, ...overrides };
}

describe("queue reducers", () => {
  it("enqueues per session and lists in order", () => {
    let state = {};
    state = enqueue(state, "s1", entry({ id: "a" }));
    state = enqueue(state, "s1", entry({ id: "b" }));
    state = enqueue(state, "s2", entry({ id: "c" }));
    expect(entriesFor(state, "s1").map((e) => e.id)).toEqual(["a", "b"]);
    expect(entriesFor(state, "s2").map((e) => e.id)).toEqual(["c"]);
    expect(entriesFor(state, "missing")).toEqual([]);
  });

  it("removes an entry and drops empty session keys", () => {
    let state = enqueue({}, "s1", entry({ id: "a" }));
    state = removeEntry(state, "s1", "a");
    expect(state).toEqual({});
  });

  it("updates an entry's text in place", () => {
    let state = enqueue({}, "s1", entry({ id: "a", text: "old" }));
    state = updateEntry(state, "s1", "a", { text: "new" });
    expect(entriesFor(state, "s1")[0]!.text).toBe("new");
  });

  it("rebinds queued entries' route token/model/provider when user switches model in Composer (H192)", () => {
    let state = enqueue(
      {},
      "s1",
      entry({
        id: "a",
        routeToken: "rt1:11111111111111111111111111111111",
        routeModel: "old-model",
        routeProvider: "openai",
      }),
    );
    state = enqueue(
      state,
      "s1",
      entry({
        id: "b",
        routeToken: "rt1:11111111111111111111111111111111",
        routeModel: "old-model",
        routeProvider: "openai",
      }),
    );
    const rebound = rebindEntriesRoute(state, "s1", {
      token: "rt1:22222222222222222222222222222222",
      model: "qwen3:32b",
      provider: "custom:strata",
    });
    expect(entriesFor(rebound, "s1")).toEqual([
      expect.objectContaining({
        id: "a",
        routeToken: "rt1:22222222222222222222222222222222",
        routeModel: "qwen3:32b",
        routeProvider: "custom:strata",
      }),
      expect.objectContaining({
        id: "b",
        routeToken: "rt1:22222222222222222222222222222222",
        routeModel: "qwen3:32b",
        routeProvider: "custom:strata",
      }),
    ]);

    const restored = deserializeQueue(serializeQueue(rebound));
    expect(entriesFor(restored, "s1")[0]).toMatchObject({
      routeToken: "rt1:22222222222222222222222222222222",
      routeModel: "qwen3:32b",
      routeProvider: "custom:strata",
    });
  });
});

describe("shouldAutoDrainOnSettle", () => {
  it("fires only on a busy→idle transition with a non-empty queue", () => {
    expect(shouldAutoDrainOnSettle({ isBusy: false, wasBusy: true, queueLength: 1, userInterrupted: false, completedNormally: true })).toBe(true);
    expect(shouldAutoDrainOnSettle({ isBusy: true, wasBusy: true, queueLength: 1, userInterrupted: false, completedNormally: true })).toBe(false);
    expect(shouldAutoDrainOnSettle({ isBusy: false, wasBusy: false, queueLength: 1, userInterrupted: false, completedNormally: true })).toBe(false);
    expect(shouldAutoDrainOnSettle({ isBusy: false, wasBusy: true, queueLength: 0, userInterrupted: false, completedNormally: true })).toBe(false);
  });

  it("leaves queued messages actionable after an error or an unconfirmed ending", () => {
    expect(shouldAutoDrainOnSettle({ isBusy: false, wasBusy: true, queueLength: 1, userInterrupted: false, completedNormally: false })).toBe(false);
  });

  it("suppresses one drain after an explicit Stop", () => {
    expect(shouldAutoDrainOnSettle({ isBusy: false, wasBusy: true, queueLength: 2, userInterrupted: true, completedNormally: true })).toBe(false);
  });
});

describe("serialization", () => {
  it("round-trips path attachments and drops transient browser files", () => {
    const pathAttachment = { id: "p", source: "path", path: "/a/b.txt", name: "b.txt", kind: "file", status: "ready" } as ComposerAttachment;
    const browserAttachment = { id: "f", source: "browser", name: "x.png", kind: "image", status: "ready", file: {} as File, previewUrl: "blob:x" } as ComposerAttachment;
    const state = enqueue({}, "s1", entry({ attachments: [pathAttachment, browserAttachment] }));
    const restored = deserializeQueue(serializeQueue(state));
    expect(entriesFor(restored, "s1")[0]!.attachments).toEqual([
      { id: "p", source: "path", path: "/a/b.txt", name: "b.txt", kind: "file", status: "ready" },
    ]);
  });

  it("tolerates malformed JSON", () => {
    expect(deserializeQueue("not json")).toEqual({});
    expect(deserializeQueue(null)).toEqual({});
  });

  // Persisted state survives app reinstalls; a corrupt entry must never be
  // restored into app state, or it renders as "[object Object]" under the
  // composer and wedges send until the user wipes app data (issue #224).
  it("drops entries whose text is not a string", () => {
    const raw = JSON.stringify({
      s1: [
        { id: "bad", text: {}, attachments: [], queuedAt: 1 },
        { id: "ok", text: "hello", attachments: [], queuedAt: 2 },
      ],
    });
    const restored = deserializeQueue(raw);
    expect(entriesFor(restored, "s1").map((e) => e.id)).toEqual(["ok"]);
  });

  it("drops malformed entries, keys, and attachments without throwing", () => {
    const raw = JSON.stringify({
      s1: "not-an-array",
      s2: [
        null,
        { id: 5, text: "wrong id type", attachments: [], queuedAt: 1 },
        { id: "missing-fields" },
        {
          id: "good",
          text: "ok",
          queuedAt: 3,
          attachments: [null, "x", { source: "path", path: "/a", id: "p", name: "a", kind: "file", status: "ready" }],
        },
      ],
    });
    const restored = deserializeQueue(raw);
    expect(Object.keys(restored)).toEqual(["s2"]);
    const entries = entriesFor(restored, "s2");
    expect(entries.map((e) => e.id)).toEqual(["good"]);
    expect(entries[0]!.attachments.map((a) => a.id)).toEqual(["p"]);
  });

  it("returns {} when the top-level value is an array or primitive", () => {
    expect(deserializeQueue("[]")).toEqual({});
    expect(deserializeQueue("42")).toEqual({});
    expect(deserializeQueue('"str"')).toEqual({});
  });

  it("preserves already-uploaded attachments through serialization round-trip", () => {
    const uploadedAttachment = { id: "u1", source: "uploaded", uploadedPath: "/tmp/x.pdf", uploadedName: "x.pdf", name: "x.pdf", kind: "file", status: "done" } as ComposerAttachment;
    const state = enqueue({}, "s1", entry({ attachments: [uploadedAttachment] }));
    const restored = deserializeQueue(serializeQueue(state));
    expect(entriesFor(restored, "s1")[0]!.attachments).toHaveLength(1);
    expect(entriesFor(restored, "s1")[0]!.attachments[0]!.source).toBe("uploaded");
    expect(entriesFor(restored, "s1")[0]!.attachments[0]!.uploadedPath).toBe("/tmp/x.pdf");
  });

  it("strips browser attachments without uploadedPath during deserialization", () => {
    const browserAttachment = { id: "b1", source: "browser", name: "img.png", kind: "image", status: "ready", file: {} as File } as ComposerAttachment;
    const pathAttachment = { id: "p1", source: "path", path: "/a/b.txt", name: "b.txt", kind: "file", status: "ready" } as ComposerAttachment;
    const state = enqueue({}, "s1", entry({ attachments: [browserAttachment, pathAttachment] }));
    const restored = deserializeQueue(serializeQueue(state));
    // Browser attachments still dropped (no way to recover the File data),
    // but path attachments survive.
    expect(entriesFor(restored, "s1")[0]!.attachments).toHaveLength(1);
    expect(entriesFor(restored, "s1")[0]!.attachments[0]!.source).toBe("path");
  });
});

describe("hasNonSerializableAttachments", () => {
  it("returns false for empty state", () => {
    expect(hasNonSerializableAttachments({})).toBe(false);
  });

  it("returns false when all attachments are path or uploaded", () => {
    const state = enqueue({}, "s1", {
      id: "q1", text: "hi", attachments: [
        { source: "path", path: "/a/b.txt", name: "b.txt", kind: "file", status: "ready" } as ComposerAttachment,
        { source: "uploaded", uploadedPath: "/tmp/x.pdf", name: "x.pdf", kind: "file", status: "done" } as ComposerAttachment,
      ], queuedAt: 1,
    });
    expect(hasNonSerializableAttachments(state)).toBe(false);
  });

  it("returns true when any attachment is browser-sourced", () => {
    const state = enqueue({}, "s1", {
      id: "q1", text: "hi", attachments: [
        { source: "browser", name: "img.png", kind: "image", status: "ready" } as ComposerAttachment,
      ], queuedAt: 1,
    });
    expect(hasNonSerializableAttachments(state)).toBe(true);
  });

  it("returns false for null / malformed attachments (tolerated)", () => {
    // hasNonSerializableAttachments iterates safely and doesn't throw
    const state = { s1: [{ id: "q1", text: "hi", attachments: [null, undefined, "x" as any], queuedAt: 1 }] };
    expect(() => hasNonSerializableAttachments(state)).not.toThrow();
    expect(hasNonSerializableAttachments(state)).toBe(false);
  });
});

describe("canSteerQueuedEntry", () => {
  it("only lets plain text be delivered mid-reply", () => {
    expect(canSteerQueuedEntry(entry({ text: "改用 Python" }))).toBe(true);
    expect(canSteerQueuedEntry(entry({ text: "   " }))).toBe(false);
    expect(canSteerQueuedEntry(entry({ text: "/compress" }))).toBe(false);
    expect(
      canSteerQueuedEntry(entry({ text: "看图", attachments: [{ id: "a" } as ComposerAttachment] })),
    ).toBe(false);
  });
});

describe("beforeunload warning", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("installs a beforeunload listener that warns only when browser-sourced attachments are queued", async () => {
    const handlers = new Map<string, EventListener>();
    const storage = new Map<string, string>();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (k: string) => storage.get(k) ?? null,
        setItem: (k: string, v: string) => storage.set(k, v),
        removeItem: (k: string) => storage.delete(k),
      },
      addEventListener: vi.fn((type: string, handler: EventListener) => {
        handlers.set(type, handler);
      }),
    });

    vi.resetModules();
    const mod = await import("./composer-queue");
    const handler = handlers.get("beforeunload");
    expect(handler).toBeTypeOf("function");

    // Serializable path attachment -> should not block unload.
    const pathEntry = mod.enqueueQueuedPrompt(
      "s1",
      {
        text: "with path",
        attachments: [{ id: "p1", source: "path", path: "/a.txt", name: "a.txt", kind: "file", status: "ready" } as ComposerAttachment],
      },
      1,
    )!;
    const okEvent = { preventDefault: vi.fn(), returnValue: "" } as unknown as BeforeUnloadEvent;
    handler!(okEvent);
    expect(okEvent.preventDefault).not.toHaveBeenCalled();

    // Non-serializable browser attachment -> must prevent unload with warning.
    const browserEntry = mod.enqueueQueuedPrompt(
      "s1",
      {
        text: "with browser file",
        attachments: [{ id: "b1", source: "browser", name: "img.png", kind: "image", status: "ready", file: {} as File } as ComposerAttachment],
      },
      2,
    )!;
    const warnEvent = { preventDefault: vi.fn(), returnValue: "" } as unknown as BeforeUnloadEvent;
    handler!(warnEvent);
    expect(warnEvent.preventDefault).toHaveBeenCalledTimes(1);
    expect(warnEvent.returnValue).toBeTruthy();

    mod.removeQueuedPrompt("s1", pathEntry.id);
    mod.removeQueuedPrompt("s1", browserEntry.id);
  });
});
