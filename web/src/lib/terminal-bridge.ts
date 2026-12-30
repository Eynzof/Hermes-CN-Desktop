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

export const terminalBridge: TerminalBridgeApi = {
  isSupported(): boolean {
    if (typeof window === "undefined") return false;
    if (runtime.isRemote()) return false;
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
    const desktop = getDesktopBridge();
    if (desktop?.terminalWrite) {
      return desktop.terminalWrite(input);
    }
    if (hasNativeTauriRuntime()) {
      return invokeCommand<boolean>("terminal_write", { input });
    }
    return false;
  },

  async resize(input: { terminalId: string; cols: number; rows: number }): Promise<boolean> {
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
};

export interface AttachTerminalStreamOptions {
  terminalId: string;
  afterSeq?: number;
  onEvent: (event: SequencedTerminalEventPayload) => void;
  onAttached?: (snapshot: TerminalAttachResult) => void;
  onError?: (error: Error) => void;
  bridge?: Pick<TerminalBridgeApi, "attach" | "subscribeOutput">;
}

/**
 * Subscribe to live `terminal-output` events BEFORE invoking `terminal_attach`,
 * buffer overlapping live frames, replay snapshot chunks, and deduplicate
 * strictly by monotonic `seq` so no output is lost or duplicated.
 */
export function attachTerminalStream(options: AttachTerminalStreamOptions): () => void {
  const {
    terminalId,
    afterSeq = 0,
    onEvent,
    onAttached,
    onError,
    bridge = terminalBridge,
  } = options;

  let disposed = false;
  let attached = false;
  let lastSeq = afterSeq;
  const buffered: SequencedTerminalEventPayload[] = [];

  const deliver = (event: SequencedTerminalEventPayload) => {
    if (disposed || event.terminalId !== terminalId) return;
    if (typeof event.seq === "number") {
      if (event.seq <= lastSeq) return;
      lastSeq = event.seq;
    }
    onEvent(event);
  };

  // 1. Subscribe FIRST so live frames emitted concurrently with attach are buffered.
  const unsubscribe = bridge.subscribeOutput((event) => {
    if (disposed || event.terminalId !== terminalId) return;
    if (!attached) {
      buffered.push(event);
      return;
    }
    deliver(event);
  });

  // 2. Attach & replay bounded ring buffer after `afterSeq`.
  void bridge
    .attach({ terminalId, afterSeq })
    .then((snapshot) => {
      if (disposed) return;
      onAttached?.(snapshot);
      for (const chunk of snapshot.chunks) {
        deliver(chunk);
      }
      if (typeof snapshot.lastSeq === "number" && snapshot.lastSeq > lastSeq) {
        lastSeq = snapshot.lastSeq;
      }
      attached = true;
      const pending = buffered.splice(0);
      pending.sort((a, b) => {
        if (typeof a.seq === "number" && typeof b.seq === "number") {
          return a.seq - b.seq;
        }
        return 0;
      });
      for (const item of pending) {
        deliver(item);
      }
    })
    .catch((err) => {
      if (disposed) return;
      // Fallback: still switch stream to live delivery if attach is unavailable in mock mode.
      attached = true;
      const pending = buffered.splice(0);
      for (const item of pending) {
        deliver(item);
      }
      onError?.(err instanceof Error ? err : new Error(String(err)));
    });

  return () => {
    disposed = true;
    buffered.length = 0;
    unsubscribe();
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
