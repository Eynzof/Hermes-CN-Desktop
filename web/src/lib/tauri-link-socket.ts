import { invokeCommand, safeUnlisten, type TauriIpcError } from "./tauri-bridge-parts/ipc-helpers";

interface LinkClose {
  linkId: number;
  code: number | null;
  reason: string;
  origin: string;
  terminalAuth: boolean;
  retryable: boolean;
}

interface LinkStatus {
  linkId: number;
  oldestIdx: number;
  latestIdx: number;
  overflowed: boolean;
  closed: LinkClose | null;
}

interface Poll extends LinkStatus {
  frames: { idx: number; data: string }[];
}

type Wake = Pick<LinkStatus, "linkId" | "latestIdx" | "overflowed"> & { closed: boolean };
type Close = Omit<LinkClose, "code"> & { code?: number };

function ipcFailure(linkId: number, error: unknown): Close {
  const raw = (error as TauriIpcError | undefined)?.raw ?? error;
  const payload = raw && typeof raw === "object"
    ? raw as { code?: unknown; message?: unknown; reason?: unknown } : {};
  const reason = [payload.reason, payload.message, raw, error instanceof Error && error.message]
    .find((s): s is string => typeof s === "string") ?? "Gateway IPC failed";
  const value = typeof payload.code === "string" ? payload.code.toLowerCase() : payload.code;
  const code = typeof value === "number" ? value
    : value === "4401" || value === "auth_session_expired" || reason.includes("AUTH_SESSION_EXPIRED") ? 4401
    : value === "4403" || value === "origin_violation" ? 4403 : undefined;
  const terminalAuth = code === 4401 || code === 4403;
  return { linkId, code, reason, origin: "ipc", terminalAuth, retryable: !terminalAuth };
}

const IPC_TIMEOUT = new Error("Gateway IPC timed out");

async function bounded<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(IPC_TIMEOUT), 5_000); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** WebSocket subset consumed by GatewayClient. Only poll carries frame data.
 * The unconditional first pull covers a wake that raced the open reply. */
export class TauriLinkSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  readyState: number = TauriLinkSocket.CONNECTING;
  onopen: (() => void) | null = null;
  onclose: ((ev: Close) => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;

  private linkId = 0;
  private ackIdx = 0;
  private unlisten: (() => void) | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private polling = false;
  private dirty = false;
  private writing = false;
  private readonly outgoing: string[] = [];

  constructor(readonly url: string) {
    void this.open();
  }

  private async open() {
    try {
      const { listen } = await import("@tauri-apps/api/event");
      if (this.readyState !== TauriLinkSocket.CONNECTING) return;
      const off = await listen<Wake>("gateway-link-wake", ({ payload }) => {
        if (payload.linkId === this.linkId && (payload.closed || payload.overflowed || payload.latestIdx > this.ackIdx)) {
          this.wake();
        }
      });
      if (this.readyState !== TauriLinkSocket.CONNECTING) return safeUnlisten(off);
      this.unlisten = off;
      const link = await invokeCommand<LinkStatus>("gateway_link_open");
      this.linkId = link.linkId;
      if (this.readyState !== TauriLinkSocket.CONNECTING) return this.release();
      if (link.closed) return this.finish(link.closed);
      if (link.overflowed) return this.overflow();
      this.readyState = TauriLinkSocket.OPEN;
      this.onopen?.();
      void this.flush();
      this.wake();
    } catch (error) {
      this.fail(error);
    }
  }

  private overflow() {
    this.finish({ linkId: this.linkId, origin: "spool_overflow", reason: "unknown_delivery",
      terminalAuth: false, retryable: true, code: 1009 });
  }

  /** A classified terminal link needs no liveness RPC. A clean close may
   * still carry a tail: let drain reduce it before releasing the link. */
  async checkStatus(): Promise<boolean> {
    try {
      const status = await bounded(invokeCommand<LinkStatus>("gateway_link_status", { linkId: this.linkId }));
      if (this.readyState !== TauriLinkSocket.OPEN || status.linkId !== this.linkId) return false;
      if (status.overflowed) {
        if (status.closed) this.finish(status.closed);
        else this.overflow();
        return false;
      }
      if (status.closed) {
        if (status.latestIdx === this.ackIdx) this.finish(status.closed);
        else this.wake();
        return false;
      }
      return true;
    } catch (error) {
      this.fail(error);
      return false;
    }
  }

  private wake() {
    if (this.readyState !== TauriLinkSocket.OPEN) return;
    this.dirty = true;
    if (!this.polling) void this.drain();
  }

  private async poll(): Promise<Poll> {
    const args = { linkId: this.linkId, ackIdx: this.ackIdx, maxFrames: 128 };
    try {
      return await bounded(invokeCommand<Poll>("gateway_link_poll", args));
    } catch (error) {
      if (error !== IPC_TIMEOUT || this.readyState !== TauriLinkSocket.OPEN) throw error;
      // Losing the IPC callback itself must not wedge the poller. Only poll
      // is replayable, using the identical ACK. Late replies have no reducer.
      const status = await bounded(invokeCommand<LinkStatus>("gateway_link_status", { linkId: args.linkId }));
      if (status.linkId !== args.linkId || this.readyState !== TauriLinkSocket.OPEN) throw error;
      if (status.oldestIdx === args.ackIdx + 1 && (status.latestIdx === args.ackIdx || status.overflowed)) {
        return { ...status, frames: [] };
      }
      return bounded(invokeCommand<Poll>("gateway_link_poll", args));
    }
  }

  private async drain() {
    this.polling = true;
    clearTimeout(this.timer);
    try {
      while (this.readyState === TauriLinkSocket.OPEN && this.dirty) {
        this.dirty = false;
        const page = await this.poll();
        if (this.readyState !== TauriLinkSocket.OPEN) return;
        if (page.linkId !== this.linkId || page.oldestIdx !== this.ackIdx + 1) {
          throw new Error("Gateway poll cursor mismatch");
        }
        if (page.overflowed) return page.closed ? this.finish(page.closed) : this.overflow();
        for (const frame of page.frames) {
          if (frame.idx !== this.ackIdx + 1) throw new Error("Gateway frame gap");
          this.onmessage?.({ data: frame.data });
          if (this.readyState !== TauriLinkSocket.OPEN) return;
          // Reduction is synchronous. A thrown handler or replacement never ACKs this frame.
          this.ackIdx = frame.idx;
        }
        if (this.ackIdx === page.latestIdx && page.closed) return this.finish(page.closed);
        if (page.frames.length) this.dirty = true; // commit the final ACK even when idle
        else if (page.latestIdx !== this.ackIdx) throw new Error("Gateway poll made no progress");
      }
    } catch (error) {
      this.fail(error);
    } finally {
      this.polling = false;
      // A hidden WebView can lose a wake. A low-rate pull repairs that gap
      // without a second consumer or a second source of truth.
      if (this.readyState === TauriLinkSocket.OPEN) this.timer = setTimeout(() => this.wake(), 2_000);
    }
  }

  send(data: string) {
    if (this.readyState === TauriLinkSocket.CLOSED) throw new Error("Gateway link closed");
    if (this.outgoing.length >= 256) throw new Error("Gateway send queue full");
    this.outgoing.push(data);
    void this.flush();
  }

  private async flush() {
    if (this.writing || this.readyState !== TauriLinkSocket.OPEN) return;
    this.writing = true;
    try {
      while (this.readyState === TauriLinkSocket.OPEN && this.outgoing.length) {
        const closed = await bounded(invokeCommand<LinkClose | null>("gateway_link_send", {
          linkId: this.linkId, data: this.outgoing.shift(),
        }));
        if (closed) {
          this.wake(); // drain all preceding frames before the classified close
          break;
        }
      }
    } catch (error) {
      this.fail(error);
    } finally {
      this.writing = false;
    }
  }

  close() {
    this.finish({ linkId: this.linkId, origin: "client", reason: "closed", code: 1000, terminalAuth: false, retryable: false });
  }

  private release() {
    if (this.linkId) void invokeCommand("gateway_link_close", { linkId: this.linkId }).catch(() => {});
  }

  private fail(error: unknown) {
    const close = ipcFailure(this.linkId, error);
    if (error === IPC_TIMEOUT) close.origin = "ipc_timeout";
    this.finish(close);
  }

  private finish(event: LinkClose | Close) {
    if (this.readyState === TauriLinkSocket.CLOSED) return;
    this.readyState = TauriLinkSocket.CLOSED;
    clearTimeout(this.timer);
    safeUnlisten(this.unlisten);
    this.unlisten = null;
    this.outgoing.length = 0;
    this.release();
    try {
      if (event.origin === "ipc" && !event.terminalAuth) this.onerror?.(event);
    } finally {
      this.onclose?.({ ...event, code: event.code ?? undefined });
    }
  }
}
