// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  attachTerminalStream,
  startAndAttachTerminalStream,
  startTerminalGuarded,
  terminalBridge,
  type SequencedTerminalEventPayload,
  type TerminalAttachResult,
  type TerminalBridgeApi,
} from "./terminal-bridge";

afterEach(() => {
  delete (window as { hermesDesktop?: unknown }).hermesDesktop;
  window.history.replaceState({}, "", "/");
  vi.restoreAllMocks();
});

function createMockBridge() {
  const listeners = new Set<(event: SequencedTerminalEventPayload) => void>();
  const callOrder: string[] = [];
  let resolveAttach!: (value: TerminalAttachResult) => void;

  const attachPromise = new Promise<TerminalAttachResult>((resolve) => {
    resolveAttach = resolve;
  });

  const bridge: TerminalBridgeApi = {
    isSupported: () => true,
    list: vi.fn(async () => []),
    start: vi.fn(),
    attach: vi.fn(() => {
      callOrder.push("attach");
      return attachPromise;
    }),
    write: vi.fn(async () => true),
    resize: vi.fn(async () => true),
    close: vi.fn(async () => true),
    openExternal: vi.fn(),
    subscribeOutput: vi.fn((handler) => {
      callOrder.push("subscribe");
      listeners.add(handler);
      return () => {
        listeners.delete(handler);
      };
    }),
  };

  return {
    bridge,
    callOrder,
    emit(event: SequencedTerminalEventPayload) {
      for (const listener of listeners) listener(event);
    },
    resolveAttach,
  };
}

describe("terminal-bridge (H277b)", () => {
  it("subscribes to terminal-output before calling terminal_attach and deduplicates strictly by seq", async () => {
    const { bridge, callOrder, emit, resolveAttach } = createMockBridge();
    const received: SequencedTerminalEventPayload[] = [];
    const replayFlags: boolean[] = [];
    const timeline: string[] = [];
    const onAttached = vi.fn();

    const dispose = attachTerminalStream({
      terminalId: "term-1",
      afterSeq: 0,
      bridge,
      onEvent: (event, meta) => {
        received.push(event);
        replayFlags.push(Boolean(meta?.isReplay));
        timeline.push(`${meta?.isReplay ? "replay" : "live"}:${event.seq}`);
      },
      onAttached,
      onReplayEnd: () => {
        timeline.push("replay-end");
      },
    });

    // Must subscribe BEFORE attach so no live frame is lost in the window.
    expect(callOrder).toEqual(["subscribe", "attach"]);

    emit({ terminalId: "term-other", seq: 1, kind: "data", data: "noise" });
    emit({ terminalId: "term-1", seq: 2, kind: "data", data: "chunk-2-live" });
    emit({ terminalId: "term-1", seq: 3, kind: "data", data: "chunk-3-live" });

    expect(received).toHaveLength(0);

    resolveAttach({
      terminalId: "term-1",
      alive: true,
      exitCode: null,
      lastSeq: 2,
      truncated: true,
      chunks: [
        { terminalId: "term-1", seq: 1, kind: "data", data: "chunk-1-snap" },
        { terminalId: "term-1", seq: 2, kind: "data", data: "chunk-2-snap" },
      ],
    });

    await Promise.resolve();
    await Promise.resolve();

    expect(onAttached).toHaveBeenCalledWith(
      expect.objectContaining({ terminalId: "term-1", truncated: true, lastSeq: 2 }),
    );
    expect(received.map((e) => [e.seq, e.data])).toEqual([
      [1, "chunk-1-snap"],
      [2, "chunk-2-snap"],
      [3, "chunk-3-live"],
    ]);
    expect(replayFlags).toEqual([true, true, false]);
    expect(timeline).toEqual(["replay:1", "replay:2", "replay-end", "live:3"]);

    emit({ terminalId: "term-1", seq: 2, kind: "data", data: "dup-2" });
    emit({ terminalId: "term-1", seq: 3, kind: "data", data: "dup-3" });
    emit({ terminalId: "term-1", seq: 4, kind: "exit", exitCode: 0 });

    expect(received.map((e) => [e.seq, e.kind, e.exitCode ?? null])).toEqual([
      [1, "data", null],
      [2, "data", null],
      [3, "data", null],
      [4, "exit", 0],
    ]);

    dispose();
  });

  it("P1-1: keeps buffering live frames until terminal_attach reconciles so live seq=2 never drops snapshot seq=1", async () => {
    const listeners = new Set<(event: SequencedTerminalEventPayload) => void>();
    const callOrder: string[] = [];
    let resolveListen!: () => void;
    let resolveStart!: (value: {
      terminalId: string;
      cwd: string;
      shell: string;
      profile: string;
      hermesHome: string;
    }) => void;
    let resolveAttach!: (value: TerminalAttachResult) => void;

    const bridge: TerminalBridgeApi = {
      isSupported: () => true,
      list: vi.fn(async () => []),
      start: vi.fn(
        () =>
          new Promise<{
            terminalId: string;
            cwd: string;
            shell: string;
            profile: string;
            hermesHome: string;
          }>((resolve) => {
            callOrder.push("start");
            resolveStart = resolve;
          }),
      ),
      attach: vi.fn(
        () =>
          new Promise<TerminalAttachResult>((resolve) => {
            callOrder.push("attach");
            resolveAttach = resolve;
          }),
      ),
      write: vi.fn(async () => true),
      resize: vi.fn(async () => true),
      close: vi.fn(async () => true),
      openExternal: vi.fn(),
      subscribeOutput: vi.fn(() => () => {}),
      subscribeOutputReady: vi.fn(
        (handler) =>
          new Promise<() => void>((resolve) => {
            callOrder.push("listen-begin");
            resolveListen = () => {
              callOrder.push("listen-ready");
              listeners.add(handler);
              resolve(() => {
                listeners.delete(handler);
              });
            };
          }),
      ),
    };

    const emit = (ev: SequencedTerminalEventPayload) => {
      for (const fn of listeners) fn(ev);
    };

    const received: SequencedTerminalEventPayload[] = [];
    const onStarted = vi.fn();

    const dispose = startAndAttachTerminalStream({
      input: { purpose: "shell", cols: 100, rows: 30 },
      bridge,
      onStarted,
      onEvent: (ev) => received.push(ev),
    });

    // Must await listen readiness BEFORE invoking terminal_start.
    expect(callOrder).toEqual(["listen-begin"]);
    resolveListen();
    await Promise.resolve();
    await Promise.resolve();
    expect(callOrder).toEqual(["listen-begin", "listen-ready", "start"]);

    resolveStart({
      terminalId: "term-fresh-1",
      cwd: "/tmp",
      shell: "/bin/zsh",
      profile: "default",
      hermesHome: "/tmp/.hermes",
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(onStarted).toHaveBeenCalledTimes(1);
    expect(callOrder).toEqual(["listen-begin", "listen-ready", "start", "attach"]);

    // Adversarial race: live seq=2 arrives BEFORE attach resolves with seq=1!
    emit({ terminalId: "term-fresh-1", seq: 2, kind: "data", data: "second-frame" });
    expect(received).toHaveLength(0);

    resolveAttach({
      terminalId: "term-fresh-1",
      alive: true,
      exitCode: null,
      lastSeq: 1,
      truncated: false,
      chunks: [{ terminalId: "term-fresh-1", seq: 1, kind: "data", data: "first-frame" }],
    });
    await Promise.resolve();
    await Promise.resolve();

    // Subsequent live seq=3 arrives directly; duplicate seq=2 is ignored.
    emit({ terminalId: "term-fresh-1", seq: 2, kind: "data", data: "dup-second" });
    emit({ terminalId: "term-fresh-1", seq: 3, kind: "data", data: "third-frame" });

    expect(received.map((e) => [e.seq, e.data])).toEqual([
      [1, "first-frame"],
      [2, "second-frame"],
      [3, "third-frame"],
    ]);

    dispose();
  });

  it("closes orphan PTY immediately when terminal_start resolves after cancellation/unmount", async () => {
    let resolveStart!: (value: {
      terminalId: string;
      cwd: string;
      shell: string;
      profile: string;
      hermesHome: string;
    }) => void;
    const start = vi.fn(
      () =>
        new Promise<{
          terminalId: string;
          cwd: string;
          shell: string;
          profile: string;
          hermesHome: string;
        }>((resolve) => {
          resolveStart = resolve;
        }),
    );
    const close = vi.fn(async () => true);

    let cancelled = false;
    const pending = startTerminalGuarded(
      { purpose: "shell", cols: 100, rows: 30 },
      () => cancelled,
      { start, close },
    );

    cancelled = true;
    resolveStart({
      terminalId: "term-orphan-99",
      cwd: "/tmp",
      shell: "/bin/zsh",
      profile: "default",
      hermesHome: "/tmp/.hermes",
    });

    const result = await pending;
    expect(result).toBeNull();
    expect(close).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledWith({ terminalId: "term-orphan-99" });
  });

  it("P2-2: disables local terminal bridge when Demo Mode is active", async () => {
    const flag = await import("@/demo/flag");
    vi.spyOn(flag, "isDemoMode").mockReturnValue(true);
    (window as { hermesDesktop?: unknown }).hermesDesktop = {
      windowType: "tauri",
      terminalStart: vi.fn(),
    };
    expect(terminalBridge.isSupported()).toBe(false);
  });
});

describe("terminalBridge.write ordering", () => {
  const write = (data: string, terminalId = "a") => terminalBridge.write({ terminalId, data });

  it("sends the first key immediately and coalesces only queued writes to the same PTY", async () => {
    let release!: (ok: boolean) => void;
    const held = new Promise<boolean>((resolve) => { release = resolve; });
    const terminalWrite = vi.fn(async (_input: { data: string; terminalId: string }) => true)
      .mockReturnValueOnce(held);
    Object.defineProperty(window, "hermesDesktop", { configurable: true, value: { terminalWrite } });

    const first = write("h");
    const rest = Array.from("ermes\r中文🌎".repeat(100), (s) => write(s));
    await write("ls", "b");
    const beforeRelease = terminalWrite.mock.calls.map(([input]) => input);
    release(true);
    await Promise.all([first, ...rest]);
    expect(beforeRelease).toEqual([
      { terminalId: "a", data: "h" },
      { terminalId: "b", data: "ls" },
    ]);
    expect(terminalWrite).toHaveBeenCalledTimes(3);
    expect(terminalWrite.mock.calls[2]?.[0]).toEqual({ terminalId: "a", data: "ermes\r中文🌎".repeat(100) });
  });

  it.each(["reject", "false"])("reports %s and never sends a queued Enter after a failed prefix", async (reason) => {
    const terminalWrite = vi.fn(async () => true).mockImplementationOnce(async () => {
      if (reason === "reject") throw new Error("write failed");
      return false;
    });
    Object.defineProperty(window, "hermesDesktop", { configurable: true, value: { terminalWrite } });

    const results = await Promise.allSettled([write("prefix"), write("\r")]);
    expect(results.map((r) => r.status)).toEqual(["rejected", "rejected"]);
    expect(terminalWrite).toHaveBeenCalledTimes(1);
    await expect(write("next")).resolves.toBe(true);
    expect(terminalWrite).toHaveBeenCalledTimes(2);
  });

  it("cancels pending input on explicit close without waiting on a blocked writer", async () => {
    let release!: (ok: boolean) => void;
    const terminalWrite = vi.fn(async () => true)
      .mockImplementationOnce(() => new Promise<boolean>((resolve) => { release = resolve; }));
    const terminalClose = vi.fn(async () => true);
    Object.defineProperty(window, "hermesDesktop", { configurable: true, value: { terminalWrite, terminalClose } });
    const first = write("one");
    const next = write("two");
    await terminalBridge.close({ terminalId: "a" });
    release(true);
    await first;
    await expect(next).rejects.toThrow();
    expect(terminalWrite).toHaveBeenCalledTimes(1);
  });
});
