// @vitest-environment jsdom
import { createRef } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createStore, Provider as JotaiProvider } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SequencedTerminalEventPayload, TerminalAttachResult } from "@/lib/terminal-bridge";

const writeSpy = vi.fn(async () => true);
const attachSpy = vi.fn<() => Promise<TerminalAttachResult>>();
const clipboardSpy = vi.fn(async () => true);
let outputHandler: ((event: SequencedTerminalEventPayload) => void) | null = null;
let mockSelectionText = "";
let selectionChangeHandler: (() => void) | null = null;
const oscHandlers = new Map<number, (data: string) => boolean>();

vi.mock("@hermes/shared-ui", async () => {
  const actual = await vi.importActual<typeof import("@hermes/shared-ui")>("@hermes/shared-ui");
  return {
    ...actual,
    useTheme: () => ({
      config: { theme: "light-modern" },
      update: vi.fn(),
    }),
  };
});

vi.mock("@xterm/xterm", () => ({
  Terminal: class MockReplayTerminal {
    cols = 80;
    rows = 24;
    options: Record<string, unknown> = {};
    unicode = { activeVersion: "6" };
    private writeQueue: Promise<void> = Promise.resolve();
    parser = {
      registerOscHandler: (ident: number, cb: (data: string) => boolean) => {
        oscHandlers.set(ident, cb);
        return { dispose: () => oscHandlers.delete(ident) };
      },
    };
    loadAddon() {}
    open() {}
    attachCustomKeyEventHandler() {}
    onSelectionChange(cb: () => void) {
      selectionChangeHandler = cb;
      return {
        dispose() {
          if (selectionChangeHandler === cb) selectionChangeHandler = null;
        },
      };
    }
    onData() {
      return { dispose() {} };
    }
    getSelection() {
      return mockSelectionText;
    }
    hasSelection() {
      return mockSelectionText.length > 0;
    }
    clearSelection() {
      mockSelectionText = "";
    }
    clear() {}
    focus() {}
    write(data: string, callback?: () => void) {
      // Simulate xterm's real asynchronous WriteBuffer parsing in FIFO order.
      this.writeQueue = this.writeQueue.then(async () => {
        await Promise.resolve();
        const matches = data.matchAll(/\x1b\](\d+);([^\x07\x1b]*)(?:\x07|\x1b\\)/g);
        for (const match of matches) {
          const ident = Number(match[1]);
          const payload = match[2] ?? "";
          oscHandlers.get(ident)?.(payload);
        }
        callback?.();
      });
    }
    writeln() {}
    paste() {}
    selectAll() {}
    dispose() {}
  },
}));

vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit() {}
  },
}));
vi.mock("@xterm/addon-search", () => ({
  SearchAddon: class {
    onDidChangeResults() {
      return { dispose() {} };
    }
    findNext() {
      return false;
    }
    findPrevious() {
      return false;
    }
    clearDecorations() {}
  },
}));
vi.mock("@xterm/addon-serialize", () => ({
  SerializeAddon: class {
    serialize() {
      return "";
    }
  },
}));
vi.mock("@xterm/addon-unicode11", () => ({
  Unicode11Addon: class {},
}));
vi.mock("@xterm/addon-web-links", () => ({
  WebLinksAddon: class {},
}));
vi.mock("./terminal-webgl-gate", () => ({
  probeWebglSupport: () => ({ supported: false, reason: "test" }),
  releaseWebglContexts: vi.fn(),
}));

vi.mock("@/lib/terminal-bridge", async () => {
  const actual = await vi.importActual<typeof import("@/lib/terminal-bridge")>(
    "@/lib/terminal-bridge",
  );
  const mockBridge = {
    isSupported: () => true,
    list: vi.fn(async () => []),
    start: vi.fn(),
    attach: (...args: unknown[]) => attachSpy(...(args as [])),
    write: (...args: unknown[]) => writeSpy(...(args as [])),
    resize: vi.fn(async () => true),
    close: vi.fn(async () => true),
    openExternal: vi.fn(),
    subscribeOutput: (handler: (event: SequencedTerminalEventPayload) => void) => {
      outputHandler = handler;
      return () => {
        if (outputHandler === handler) outputHandler = null;
      };
    },
    subscribeOutputReady: async (handler: (event: SequencedTerminalEventPayload) => void) => {
      outputHandler = handler;
      return () => {
        if (outputHandler === handler) outputHandler = null;
      };
    },
  };
  return {
    ...actual,
    terminalBridge: mockBridge,
    writeTerminalClipboardText: (...args: unknown[]) => clipboardSpy(...(args as [])),
    attachTerminalStream: (opts: Parameters<typeof actual.attachTerminalStream>[0]) =>
      actual.attachTerminalStream({ ...opts, bridge: mockBridge }),
    startAndAttachTerminalStream: (
      opts: Parameters<typeof actual.startAndAttachTerminalStream>[0],
    ) => actual.startAndAttachTerminalStream({ ...opts, bridge: mockBridge }),
  };
});

import { EmbeddedTerminal, type EmbeddedTerminalHandle } from "./embedded-terminal";

beforeEach(() => {
  writeSpy.mockClear();
  attachSpy.mockReset();
  clipboardSpy.mockReset();
  clipboardSpy.mockResolvedValue(true);
  mockSelectionText = "";
  selectionChangeHandler = null;
  oscHandlers.clear();
  outputHandler = null;
});

afterEach(() => {
  cleanup();
});

describe("EmbeddedTerminal OSC 10/11 replay suppression (H285b R1 fix)", () => {
  it("suppresses OSC 10/11 replies during terminal_attach history replay, then answers live queries only while alive", async () => {
    attachSpy.mockResolvedValue({
      terminalId: "pty-live-1",
      hermesHome: "/Users/test/runtime/hermes-home",
      hermesBin: "/Users/test/runtime/desktop-bin/hermes",
      hermesReady: true,
      alive: true,
      exitCode: null,
      lastSeq: 1,
      truncated: false,
      chunks: [
        {
          seq: 1,
          terminalId: "pty-live-1",
          kind: "data",
          data: "old output \x1b]10;?\x07\x1b]11;?\x07",
        },
      ],
    });

    const onAttached = vi.fn();
    const store = createStore();
    render(
      <JotaiProvider store={store}>
        <EmbeddedTerminal existingTerminalId="pty-live-1" active onAttached={onAttached} />
      </JotaiProvider>,
    );

    await waitFor(() => {
      expect(attachSpy).toHaveBeenCalledTimes(1);
    });
    expect(onAttached).toHaveBeenCalledWith(
      expect.objectContaining({
        terminalId: "pty-live-1",
        hermesHome: "/Users/test/runtime/hermes-home",
        hermesBin: "/Users/test/runtime/desktop-bin/hermes",
        hermesReady: true,
      }),
    );
    // Flush async xterm write queue completely
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    // Historical OSC 10/11 query inside snapshot.chunks MUST NOT emit any terminalBridge.write!
    expect(writeSpy).not.toHaveBeenCalled();

    // Live OSC 11 query arriving AFTER replay settles MUST reply when alive === true
    await act(async () => {
      outputHandler?.({
        seq: 2,
        terminalId: "pty-live-1",
        kind: "data",
        data: "\x1b]11;?\x07",
      });
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(writeSpy).toHaveBeenCalledTimes(1);
    expect(writeSpy).toHaveBeenCalledWith({
      terminalId: "pty-live-1",
      data: "\x1b]11;rgb:ffff/ffff/ffff\x1b\\",
    });

    // After PTY exits, subsequent OSC 11 queries MUST NOT write to the dead PTY.
    writeSpy.mockClear();
    await act(async () => {
      outputHandler?.({
        seq: 3,
        terminalId: "pty-live-1",
        kind: "exit",
        exitCode: 0,
      });
      outputHandler?.({
        seq: 4,
        terminalId: "pty-live-1",
        kind: "data",
        data: "\x1b]11;?\x07",
      });
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(writeSpy).not.toHaveBeenCalled();
  });

  it("never emits OSC 10/11 replies when attaching to an already-exited session", async () => {
    attachSpy.mockResolvedValue({
      terminalId: "pty-dead-1",
      hermesHome: "/Users/test/runtime/hermes-home",
      hermesBin: null,
      hermesReady: false,
      alive: false,
      exitCode: 0,
      lastSeq: 1,
      truncated: false,
      chunks: [
        {
          seq: 1,
          terminalId: "pty-dead-1",
          kind: "data",
          data: "done \x1b]11;?\x07",
        },
      ],
    });

    const store = createStore();
    render(
      <JotaiProvider store={store}>
        <EmbeddedTerminal existingTerminalId="pty-dead-1" active />
      </JotaiProvider>,
    );

    await waitFor(() => {
      expect(attachSpy).toHaveBeenCalledTimes(1);
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(writeSpy).not.toHaveBeenCalled();
  });

  it("RC1-P2-03: notifies ⌘C on macOS and Ctrl+C on Windows when selection clipboard write fails", async () => {
    const platformDesc = Object.getOwnPropertyDescriptor(navigator, "platform");
    const uaDesc = Object.getOwnPropertyDescriptor(navigator, "userAgent");
    const setHost = (platform: string, userAgent: string) => {
      Object.defineProperty(navigator, "platform", { configurable: true, value: platform });
      Object.defineProperty(navigator, "userAgent", { configurable: true, value: userAgent });
    };

    attachSpy.mockResolvedValue({
      terminalId: "pty-copy-1",
      hermesHome: "/Users/test/runtime/hermes-home",
      hermesBin: "/Users/test/runtime/desktop-bin/hermes",
      hermesReady: true,
      alive: true,
      exitCode: null,
      lastSeq: 1,
      truncated: false,
      chunks: [],
    });
    clipboardSpy.mockResolvedValue(false);

    try {
      setHost("MacIntel", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)");
      const macNotify = vi.fn();
      const macView = render(
        <JotaiProvider store={createStore()}>
          <EmbeddedTerminal existingTerminalId="pty-copy-1" active onNotify={macNotify} />
        </JotaiProvider>,
      );
      await waitFor(() => expect(attachSpy).toHaveBeenCalledTimes(1));
      act(() => {
        mockSelectionText = "error stack";
        selectionChangeHandler?.();
      });
      fireEvent.click(screen.getByTestId("terminal-ask-assistant-pill"));
      await waitFor(() => {
        expect(macNotify).toHaveBeenCalledWith("复制失败，请按 ⌘C 重试");
      });
      macView.unmount();

      setHost("Win32", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
      const winNotify = vi.fn();
      const winView = render(
        <JotaiProvider store={createStore()}>
          <EmbeddedTerminal existingTerminalId="pty-copy-1" active onNotify={winNotify} />
        </JotaiProvider>,
      );
      await waitFor(() => expect(attachSpy).toHaveBeenCalledTimes(2));
      act(() => {
        mockSelectionText = "error stack";
        selectionChangeHandler?.();
      });
      fireEvent.click(screen.getByTestId("terminal-ask-assistant-pill"));
      await waitFor(() => {
        expect(winNotify).toHaveBeenCalledWith("复制失败，请按 Ctrl+C 重试");
      });
      expect(winNotify.mock.calls[0]?.[0]).not.toContain("⌘");
      winView.unmount();
    } finally {
      if (platformDesc) Object.defineProperty(navigator, "platform", platformDesc);
      if (uaDesc) Object.defineProperty(navigator, "userAgent", uaDesc);
    }
  });
});

it("does not report a stale write failure after closing or replacing the terminal", async () => {
  let fail!: (error: Error) => void;
  writeSpy.mockReturnValueOnce(new Promise<boolean>((_, reject) => { fail = reject; }));
  attachSpy.mockResolvedValue({
    terminalId: "closing",
    alive: true,
    exitCode: null,
    lastSeq: 0,
    truncated: false,
    chunks: [],
  });
  const onError = vi.fn();
  const ref = createRef<EmbeddedTerminalHandle>();
  render(
    <JotaiProvider store={createStore()}>
      <EmbeddedTerminal ref={ref} existingTerminalId="closing" onError={onError} />
    </JotaiProvider>,
  );
  await waitFor(() => expect(attachSpy).toHaveBeenCalledOnce());
  await act(async () => {
    ref.current?.insertCommand("test");
    ref.current?.close();
    fail(new Error("closed"));
  });
  expect(writeSpy).toHaveBeenCalledOnce();
  expect(onError).not.toHaveBeenCalled();
});
