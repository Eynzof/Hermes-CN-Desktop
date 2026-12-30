// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import {
  attachTerminalStream,
  startTerminalGuarded,
  type SequencedTerminalEventPayload,
  type TerminalAttachResult,
  type TerminalBridgeApi,
} from "./terminal-bridge";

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
    const onAttached = vi.fn();

    const dispose = attachTerminalStream({
      terminalId: "term-1",
      afterSeq: 0,
      bridge,
      onEvent: (event) => received.push(event),
      onAttached,
    });

    // Must subscribe BEFORE attach so no live frame is lost in the window.
    expect(callOrder).toEqual(["subscribe", "attach"]);

    // Live events arriving before attach resolves: seq 2 (duplicate of snapshot), seq 3 (newer),
    // plus an unrelated terminal's event that must be ignored.
    emit({ terminalId: "term-other", seq: 1, kind: "data", data: "noise" });
    emit({ terminalId: "term-1", seq: 2, kind: "data", data: "chunk-2-live" });
    emit({ terminalId: "term-1", seq: 3, kind: "data", data: "chunk-3-live" });

    // Buffered until snapshot arrives.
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

    // Stale/duplicate live events after attach must be dropped; strictly higher seq passes.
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

    // Tab closed or component unmounted before terminal_start resolves.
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
});
