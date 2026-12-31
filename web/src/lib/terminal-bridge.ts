import { isDemoMode } from "@/demo/flag";
import {
  runtime,
  type ExternalTerminalResult,
  type TerminalEventPayload,
  type TerminalOpenExternalInput,
  type TerminalStartInput,
  type TerminalStartResult,
} from "@/lib/runtime";
import { invokeCommand, safeUnlisten } from "@/lib/tauri-bridge-parts/ipc-helpers";

export interface TerminalSessionInfo {
  terminalId: string;
  profile: string;
  cwd: string;
  shell: string;
  pid: number | null;
  alive: boolean;
  exitCode: number | null;
  createdAtMs: number;
  lastSeq: number;
  hermesHome?: string | null;
  hermesBin?: string | null;
  hermesReady?: boolean;
}

export interface SequencedTerminalEventPayload extends TerminalEventPayload {
  seq?: number;
}

export interface TerminalAttachInput {
  terminalId: string;
  afterSeq?: number | null;
}

export interface TerminalAttachResult {
  terminalId: string;
  alive: boolean;
  exitCode: number | null;
  lastSeq: number;
  truncated: boolean;
  chunks: SequencedTerminalEventPayload[];
  hermesHome?: string | null;
  hermesBin?: string | null;
  hermesReady?: boolean;
}

export interface TerminalEventMeta {
  isReplay: boolean;
}

export interface TerminalBridgeApi {
  isSupported(): boolean;
  list(): Promise<TerminalSessionInfo[]>;
  start(input: TerminalStartInput): Promise<TerminalStartResult>;
  attach(input: TerminalAttachInput): Promise<TerminalAttachResult>;
  write(input: { terminalId: string; data: string }): Promise<boolean>;
  resize(input: { terminalId: string; cols: number; rows: number }): Promise<boolean>;
  close(input: { terminalId: string }): Promise<boolean>;
  openExternal(input: TerminalOpenExternalInput): Promise<ExternalTerminalResult>;
  subscribeOutput(handler: (event: SequencedTerminalEventPayload) => void): () => void;
  /** Optional async subscription that resolves only once the underlying Tauri event listener is registered. */
  subscribeOutputReady?(handler: (event: SequencedTerminalEventPayload) => void): Promise<() => void>;
}

type ExtendedDesktopTerminal = NonNullable<Window["hermesDesktop"]> & {
  terminalList?: () => Promise<TerminalSessionInfo[]>;
  terminalAttach?: (input: TerminalAttachInput) => Promise<TerminalAttachResult>;
};

function getDesktopBridge(): ExtendedDesktopTerminal | undefined {
  if (typeof window === "undefined") return undefined;
  return window.hermesDesktop as ExtendedDesktopTerminal | undefined;
}

function hasNativeTauriRuntime(): boolean {
  if (typeof window === "undefined") return false;
  if (isDemoMode()) return false;
  return Boolean(window.__TAURI_INTERNALS__) || runtime.platform === "tauri";
}

interface WriteQueue {
  tail?: Promise<boolean>;
  pending?: { terminalId: string; data: string };
}

// One IPC in flight per PTY, shared by keyboard, paste, OSC replies and command
// actions across remounts. The Rust mutex only orders requests once they arrive.
const writers = new Map<string, WriteQueue>();
const MAX_COALESCED_CHARS = 16 * 1024;

function writeInOrder({ terminalId, data }: { terminalId: string; data: string }): Promise<boolean> {
  const queue: WriteQueue = writers.get(terminalId) ?? {};
  if (queue.pending && queue.tail && queue.pending.data.length + data.length <= MAX_COALESCED_CHARS) {
    queue.pending.data += data;
    return queue.tail;
  }

  writers.set(terminalId, queue);
  const input = { terminalId, data };
  const send = async () => {
    if (writers.get(terminalId) !== queue) throw new Error("终端会话已关闭。");
    if (queue.pending === input) queue.pending = undefined;
    const desktop = getDesktopBridge();
    const ok = desktop?.terminalWrite
      ? await desktop.terminalWrite(input)
      : await invokeCommand<boolean>("terminal_write", { input });
    if (!ok) throw new Error("写入终端失败。");
    return true;
  };

  // No timer on the first key. Reject the entire unsent suffix on failure:
  // in particular, an Enter must never execute a partially written command.
  if (queue.tail) queue.pending = input;
  const done = (queue.tail ? queue.tail.then(send) : send()).finally(() => {
    if (queue.tail === done && writers.get(terminalId) === queue) writers.delete(terminalId);
  });
  queue.tail = done;
  return done;
}

export const terminalBridge: TerminalBridgeApi = {
  isSupported(): boolean {
    if (typeof window === "undefined") return false;
    if (isDemoMode() || runtime.isRemote()) return false;
    const desktop = getDesktopBridge();
    return Boolean(desktop?.terminalStart || hasNativeTauriRuntime());
  },

  async list(): Promise<TerminalSessionInfo[]> {
    if (isDemoMode() || runtime.isRemote()) return [];
    const desktop = getDesktopBridge();
    if (desktop?.terminalList) {
      return desktop.terminalList();
    }
    if (!hasNativeTauriRuntime()) return [];
    return invokeCommand<TerminalSessionInfo[]>("terminal_list");
  },

  async start(input: TerminalStartInput): Promise<TerminalStartResult> {
    if (isDemoMode()) {
      throw new Error("演示模式已禁用真实本地终端");
    }
    const desktop = getDesktopBridge();
    if (desktop?.terminalStart) {
      return desktop.terminalStart(input);
    }
    if (hasNativeTauriRuntime()) {
      return invokeCommand<TerminalStartResult>("terminal_start", { input });
    }
    throw new Error("终端只能在桌面端使用。");
  },

  async attach(input: TerminalAttachInput): Promise<TerminalAttachResult> {
    if (isDemoMode()) {
      throw new Error("演示模式已禁用真实本地终端");
    }
    const desktop = getDesktopBridge();
    if (desktop?.terminalAttach) {
      return desktop.terminalAttach(input);
    }
    if (hasNativeTauriRuntime()) {
      return invokeCommand<TerminalAttachResult>("terminal_attach", {
        input: {
          terminalId: input.terminalId,
          afterSeq: input.afterSeq ?? 0,
        },
      });
    }
    throw new Error("当前环境不支持终端会话回放。");
  },

  async write(input: { terminalId: string; data: string }): Promise<boolean> {
    if (isDemoMode()) return false;
    if (!getDesktopBridge()?.terminalWrite && !hasNativeTauriRuntime()) return false;
    return writeInOrder(input);
  },

  async resize(input: { terminalId: string; cols: number; rows: number }): Promise<boolean> {
    if (isDemoMode()) return false;
    const desktop = getDesktopBridge();
    if (desktop?.terminalResize) {
      return desktop.terminalResize(input);
    }
    if (hasNativeTauriRuntime()) {
      return invokeCommand<boolean>("terminal_resize", { input });
    }
    return false;
  },

  async close(input: { terminalId: string }): Promise<boolean> {
    writers.delete(input.terminalId);
    if (isDemoMode()) return false;
    const desktop = getDesktopBridge();
    if (desktop?.terminalClose) {
      return desktop.terminalClose(input);
    }
    if (hasNativeTauriRuntime()) {
      return invokeCommand<boolean>("terminal_close", { input });
    }
    return false;
  },

  async openExternal(input: TerminalOpenExternalInput): Promise<ExternalTerminalResult> {
    if (isDemoMode()) {
      throw new Error("演示模式不打开系统终端。");
    }
    const desktop = getDesktopBridge();
    if (desktop?.terminalOpenExternal) {
      return desktop.terminalOpenExternal(input);
    }
    if (hasNativeTauriRuntime()) {
      return invokeCommand<ExternalTerminalResult>("terminal_open_external", { input });
    }
    throw new Error("当前环境不支持打开系统终端。");
  },

  subscribeOutput(handler: (event: SequencedTerminalEventPayload) => void): () => void {
    const desktop = getDesktopBridge();
    if (desktop?.onTerminalOutput) {
      return desktop.onTerminalOutput(handler as (event: TerminalEventPayload) => void);
    }
    if (!hasNativeTauriRuntime()) {
      return () => {};
    }
    let unlisten: (() => void) | null = null;
    let disposed = false;
    import("@tauri-apps/api/event")
      .then(({ listen }) =>
        listen<SequencedTerminalEventPayload>("terminal-output", (event) => {
          handler(event.payload);
        }),
      )
      .then((fn) => {
        if (disposed) safeUnlisten(fn);
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      safeUnlisten(unlisten);
    };
  },

  async subscribeOutputReady(
    handler: (event: SequencedTerminalEventPayload) => void,
  ): Promise<() => void> {
    // In real Tauri WebView (`__TAURI_INTERNALS__`), directly await `listen()`
    // registration BEFORE sending `terminal_start` / `terminal_attach` so early
    // frames cannot slip past an unregistered async listener.
    if (typeof window !== "undefined" && Boolean(window.__TAURI_INTERNALS__) && !isDemoMode()) {
      try {
        const { listen } = await import("@tauri-apps/api/event");
        const unlisten = await listen<SequencedTerminalEventPayload>("terminal-output", (event) => {
          handler(event.payload);
        });
        return () => safeUnlisten(unlisten);
      } catch {
        // Fall through to desktop shim.
      }
    }
    return this.subscribeOutput(handler);
  },
};

function sortBySeqAsc(events: SequencedTerminalEventPayload[]): SequencedTerminalEventPayload[] {
  return events.sort((a, b) => {
    if (typeof a.seq === "number" && typeof b.seq === "number") {
      return a.seq - b.seq;
    }
    return 0;
  });
}

function subscribeWithReadiness(
  bridge: Pick<TerminalBridgeApi, "subscribeOutput" | "subscribeOutputReady">,
  handler: (event: SequencedTerminalEventPayload) => void,
  onReady: () => void,
  isDisposed: () => boolean,
): () => void {
  let activeUnsub: (() => void) | null = null;
  if (bridge.subscribeOutputReady) {
    void bridge
      .subscribeOutputReady(handler)
      .then((unsub) => {
        if (isDisposed()) {
          safeUnlisten(unsub);
          return;
        }
        activeUnsub = unsub;
        onReady();
      })
      .catch(() => {
        if (isDisposed()) return;
        activeUnsub = bridge.subscribeOutput(handler);
        onReady();
      });
  } else {
    activeUnsub = bridge.subscribeOutput(handler);
    onReady();
  }
  return () => {
    safeUnlisten(activeUnsub);
    activeUnsub = null;
  };
}

export interface AttachTerminalStreamOptions {
  terminalId: string;
  afterSeq?: number;
  onEvent: (event: SequencedTerminalEventPayload, meta?: TerminalEventMeta) => void;
  onAttached?: (snapshot: TerminalAttachResult) => void;
  onReplayEnd?: (snapshot: TerminalAttachResult | null) => void;
  onError?: (error: Error) => void;
  bridge?: Pick<TerminalBridgeApi, "attach" | "subscribeOutput" | "subscribeOutputReady">;
}

/**
 * Subscribe to live `terminal-output` events (awaiting Tauri `listen` readiness)
 * BEFORE invoking `terminal_attach`, buffer overlapping live frames while
 * `reconciled === false`, replay snapshot chunks in `seq` order, then drain
 * buffered live frames strictly above `lastSeq`.
 */
export function attachTerminalStream(options: AttachTerminalStreamOptions): () => void {
  const {
    terminalId,
    afterSeq = 0,
    onEvent,
    onAttached,
    onReplayEnd,
    onError,
    bridge = terminalBridge,
  } = options;

  let disposed = false;
  let reconciled = false;
  let lastSeq = afterSeq;
  const buffered: SequencedTerminalEventPayload[] = [];

  const deliver = (event: SequencedTerminalEventPayload, isReplay: boolean) => {
    if (disposed || event.terminalId !== terminalId) return;
    if (typeof event.seq === "number") {
      if (event.seq <= lastSeq) return;
      lastSeq = event.seq;
    }
    onEvent(event, { isReplay });
  };

  const flushBuffered = () => {
    reconciled = true;
    for (const item of sortBySeqAsc(buffered.splice(0))) {
      deliver(item, false);
    }
  };

  const unsub = subscribeWithReadiness(
    bridge,
    (event) => {
      if (disposed || event.terminalId !== terminalId) return;
      if (!reconciled) {
        buffered.push(event);
        return;
      }
      deliver(event, false);
    },
    () => {
      void bridge
        .attach({ terminalId, afterSeq })
        .then((snapshot) => {
          if (disposed) return;
          onAttached?.(snapshot);
          for (const chunk of snapshot.chunks) {
            deliver(chunk, true);
          }
          if (typeof snapshot.lastSeq === "number" && snapshot.lastSeq > lastSeq) {
            lastSeq = snapshot.lastSeq;
          }
          onReplayEnd?.(snapshot);
          flushBuffered();
        })
        .catch((err) => {
          if (disposed) return;
          onReplayEnd?.(null);
          flushBuffered();
          onError?.(err instanceof Error ? err : new Error(String(err)));
        });
    },
    () => disposed,
  );

  return () => {
    disposed = true;
    buffered.length = 0;
    unsub();
  };
}

export interface StartAndAttachTerminalStreamOptions {
  input: TerminalStartInput;
  onStarted: (result: TerminalStartResult) => void;
  onEvent: (event: SequencedTerminalEventPayload, meta?: TerminalEventMeta) => void;
  onAttached?: (snapshot: TerminalAttachResult) => void;
  onReplayEnd?: (snapshot: TerminalAttachResult | null) => void;
  onError?: (error: Error) => void;
  bridge?: Pick<
    TerminalBridgeApi,
    "start" | "attach" | "close" | "subscribeOutput" | "subscribeOutputReady"
  >;
}

/**
 * Unified fresh-start + attach stream state machine (P1-1):
 * 1. Awaits listener registration before invoking `terminal_start`.
 * 2. Guards late `terminal_start` resolution with automatic `terminal_close`.
 * 3. Keeps `reconciled === false` until `terminal_attach` settles so live frames
 *    (e.g. `seq=2`) arriving ahead of attach never advance `lastSeq` and drop `seq=1`.
 */
export function startAndAttachTerminalStream(
  options: StartAndAttachTerminalStreamOptions,
): () => void {
  const {
    input,
    onStarted,
    onEvent,
    onAttached,
    onReplayEnd,
    onError,
    bridge = terminalBridge,
  } = options;

  let disposed = false;
  let reconciled = false;
  let terminalId: string | null = null;
  let lastSeq = 0;
  const buffered: SequencedTerminalEventPayload[] = [];

  const deliver = (event: SequencedTerminalEventPayload, isReplay: boolean) => {
    if (disposed || !terminalId || event.terminalId !== terminalId) return;
    if (typeof event.seq === "number") {
      if (event.seq <= lastSeq) return;
      lastSeq = event.seq;
    }
    onEvent(event, { isReplay });
  };

  const flushBuffered = () => {
    reconciled = true;
    const relevant = buffered.splice(0).filter((ev) => ev.terminalId === terminalId);
    for (const item of sortBySeqAsc(relevant)) {
      deliver(item, false);
    }
  };

  const unsub = subscribeWithReadiness(
    bridge,
    (event) => {
      if (disposed) return;
      if (!reconciled) {
        buffered.push(event);
        return;
      }
      deliver(event, false);
    },
    () => {
      void startTerminalGuarded(input, () => disposed, bridge)
        .then((result) => {
          if (!result || disposed) return;
          terminalId = result.terminalId;
          onStarted(result);

          // Stay in `reconciled === false` until `attach` finishes replaying seq >= 1.
          void bridge
            .attach({ terminalId: result.terminalId, afterSeq: 0 })
            .then((snapshot) => {
              if (disposed) return;
              onAttached?.(snapshot);
              for (const chunk of snapshot.chunks) {
                deliver(chunk, true);
              }
              if (typeof snapshot.lastSeq === "number" && snapshot.lastSeq > lastSeq) {
                lastSeq = snapshot.lastSeq;
              }
              onReplayEnd?.(snapshot);
              flushBuffered();
            })
            .catch(() => {
              if (disposed) return;
              // Graceful fallback for legacy mocks without terminal_attach: flush live buffer in seq order.
              onReplayEnd?.(null);
              flushBuffered();
            });
        })
        .catch((err) => {
          if (disposed) return;
          onError?.(err instanceof Error ? err : new Error(String(err)));
        });
    },
    () => disposed,
  );

  return () => {
    disposed = true;
    buffered.length = 0;
    unsub();
  };
}

/**
 * Guard `terminal_start` against unmount/close races: if the caller was
 * cancelled before `terminal_start` resolves, immediately invoke
 * `terminal_close` on the late-arriving ID so no orphan PTY is leaked.
 */
export async function startTerminalGuarded(
  input: TerminalStartInput,
  isCancelled: () => boolean,
  bridge: Pick<TerminalBridgeApi, "start" | "close"> = terminalBridge,
): Promise<TerminalStartResult | null> {
  const result = await bridge.start(input);
  if (isCancelled()) {
    void bridge.close({ terminalId: result.terminalId }).catch(() => {});
    return null;
  }
  return result;
}

export async function readTerminalClipboardText(): Promise<string> {
  if (hasNativeTauriRuntime()) {
    try {
      const mod = await import("@tauri-apps/plugin-clipboard-manager");
      if (typeof mod.readText === "function") {
        const text = await mod.readText();
        if (typeof text === "string") return text;
      }
    } catch {
      // Fall through to Web Clipboard API.
    }
  }
  if (typeof navigator !== "undefined" && navigator.clipboard?.readText) {
    try {
      return await navigator.clipboard.readText();
    } catch {
      return "";
    }
  }
  return "";
}

export async function writeTerminalClipboardText(text: string): Promise<boolean> {
  if (!text) return false;
  if (hasNativeTauriRuntime()) {
    try {
      const mod = await import("@tauri-apps/plugin-clipboard-manager");
      if (typeof mod.writeText === "function") {
        await mod.writeText(text);
        return true;
      }
    } catch {
      // Fall through to Web Clipboard API.
    }
  }
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback.
    }
  }
  if (typeof document !== "undefined" && typeof document.execCommand === "function") {
    try {
      const textarea = document.createElement("textarea");
      textarea.value = text;
      textarea.style.position = "fixed";
      textarea.style.left = "-9999px";
      textarea.style.top = "0";
      document.body.appendChild(textarea);
      textarea.focus();
      textarea.select();
      const ok = document.execCommand("copy");
      textarea.remove();
      return ok;
    } catch {
      return false;
    }
  }
  return false;
}
