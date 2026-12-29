// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPageState, installExitFlushHost, registerDraftFlusher, trackDraftWrite } from "./exit-flush-host";
import { writeComposerDraftByKey } from "./composer-drafts";
import { __resetUiStoreForTests } from "./ui-store";

const listen = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/webviewWindow", () => ({ getCurrentWebviewWindow: () => ({ listen }) }));

function pendingWrite<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

let exit: () => Promise<void>;
let stop: () => void;
const ack = vi.fn();
const persist = vi.fn();
const unlisten = vi.fn();

beforeEach(async () => {
  vi.clearAllMocks();
  vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  window.__HERMES_RUNTIME__ = { platform: "tauri" };
  window.hermesDesktop = { exitFlushAck: ack, uiStoreSetKv: persist } as unknown as Window["hermesDesktop"];
  listen.mockImplementation(async (_event, handler) => {
    exit = handler;
    return unlisten;
  });
  stop = await installExitFlushHost();
});

afterEach(() => {
  stop();
  vi.restoreAllMocks();
  delete window.__HERMES_RUNTIME__;
  delete window.hermesDesktop;
  __resetUiStoreForTests();
});

describe("exit flush handshake", () => {
  it("acknowledges receipt before editor and debounced composer writes, and completion only after both", async () => {
    expect(listen).toHaveBeenCalledWith("app-will-exit", expect.any(Function));
    const editor = pendingWrite<void>();
    const saved = pendingWrite<boolean>();
    const flush = vi.fn(() => editor.promise);
    const unregister = registerDraftFlusher(flush);
    persist.mockReturnValueOnce(saved.promise);
    writeComposerDraftByKey("draft", "not sent");
    const pending = exit();
    await exit();
    expect(ack.mock.calls).toEqual([[false]]);
    expect(ack).toHaveBeenCalledBefore(flush);
    await vi.waitFor(() => expect(persist).toHaveBeenCalledOnce());
    expect(persist).toHaveBeenCalledWith(expect.objectContaining({ key: "draft", value: "not sent" }));
    expect(ack.mock.calls).toEqual([[false]]);
    saved.resolve(true);
    await Promise.resolve();
    expect(ack.mock.calls).toEqual([[false]]);
    editor.resolve();
    await pending;
    unregister();
    expect(ack.mock.calls).toEqual([[false], [true]]);
    expect(flush).toHaveBeenCalledOnce();
  });

  it("also waits for UI writes queued while an editor is saving", async () => {
    const saved = pendingWrite<boolean>();
    persist.mockReturnValueOnce(saved.promise);
    const unregister = registerDraftFlusher(async () => {
      await Promise.resolve();
      writeComposerDraftByKey("draft", "late");
    });
    const pending = exit();
    await vi.waitFor(() => expect(persist).toHaveBeenCalledOnce());
    expect(ack.mock.calls).toEqual([[false]]);
    saved.resolve(true);
    await pending;
    unregister();
    expect(ack.mock.calls).toEqual([[false], [true]]);
  });

  it("does not confirm a rejected UI store write", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    persist.mockRejectedValueOnce(new Error("disk full"));
    writeComposerDraftByKey("draft", "private");
    await exit();
    expect(ack.mock.calls).toEqual([[false]]);
  });

  it("drains composer writes even when another editor cannot save", async () => {
    const unregister = registerDraftFlusher(async () => { throw new Error("quota"); });
    writeComposerDraftByKey("draft", "second");
    await expect(flushPageState()).rejects.toThrow("quota");
    unregister();
    expect(persist).toHaveBeenCalledOnce();
  });

  it("waits for outstanding writes from unmounted editors", async () => {
    const previous = pendingWrite<void>();
    trackDraftWrite(previous.promise);
    const pending = exit();
    await Promise.resolve();
    expect(ack.mock.calls).toEqual([[false]]);
    previous.resolve();
    await pending;
    expect(ack.mock.calls).toEqual([[false], [true]]);
  });

  it("does not register outside macOS desktop", async () => {
    window.__HERMES_RUNTIME__ = { platform: "web" };
    await installExitFlushHost();
    expect(listen).toHaveBeenCalledOnce();
  });
});
