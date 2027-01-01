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

const MIB = 1024 * 1024;
const MAX_OUTBOUND_FRAME_BYTES = 72 * MIB;
const IPC_TIMEOUT_MS = 5_000;
const LARGE_SEND_TIMEOUT_MS = 30_000;

function exceedsUtf8Limit(data: string, limit: number): boolean {
  // A UTF-16 code unit costs 1–3 bytes. Ordinary messages and ASCII Base64
  // need no second copy of the frame, even at the limit.
  if (data.length > limit) return true;
  if (data.length * 3 <= limit || !/[^\x00-\x7f]/.test(data)) return false;

  const encoder = new TextEncoder();
  const buffer = new Uint8Array(64 * 1024);
  let bytes = 0;
  for (let offset = 0; offset < data.length;) {
    // One extra code unit lets encodeInto stop before a split surrogate pair.
    const { read, written } = encoder.encodeInto(data.slice(offset, offset + buffer.length + 1), buffer);
    bytes += written;
    if (bytes > limit) return true;
    offset += read;
  }
  return false;
}

function validationReply(data: string, message: string): string | null {
  // Parse only rejected writes. A notification or a server-request response
  // has no local pending call to settle.
  let frame;
  try {
    frame = JSON.parse(data);
  } catch {
    return null;
  }
  if (typeof frame?.method !== "string" ||
      (typeof frame.id !== "string" && !Number.isFinite(frame.id))) return null;
  return JSON.stringify({ jsonrpc: "2.0", id: frame.id, error: { code: -32600, message } });
}

async function bounded<T>(promise: Promise<T>, timeoutMs = IPC_TIMEOUT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(IPC_TIMEOUT), timeoutMs); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** WebSocket subset consumed by GatewayClient. Only poll delivers peer frames.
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
  private readonly outgoing: { data: string; timeoutMs: number }[] = [];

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
    if (exceedsUtf8Limit(data, MAX_OUTBOUND_FRAME_BYTES)) {
      throw new Error("单条消息或附件过大（超过 72 MB 传输上限），请压缩或拆分后重试。");
    }
    const timeoutMs = exceedsUtf8Limit(data, MIB) ? LARGE_SEND_TIMEOUT_MS : IPC_TIMEOUT_MS;
    this.outgoing.push({ data, timeoutMs });
    void this.flush();
  }

  private async flush() {
    if (this.writing || this.readyState !== TauriLinkSocket.OPEN) return;
    this.writing = true;
    try {
      while (this.readyState === TauriLinkSocket.OPEN && this.outgoing.length) {
        const { data, timeoutMs } = this.outgoing.shift()!;
        let closed: LinkClose | null;
        try {
          closed = await bounded(invokeCommand<LinkClose | null>("gateway_link_send", {
            linkId: this.linkId, data,
          }), timeoutMs);
        } catch (error) {
          const failure = error as TauriIpcError;
          if (failure?.code !== "invalid_request") throw error;
          if (this.readyState !== TauriLinkSocket.OPEN) return;
          // Rust rejected this frame before enqueue. No peer cursor or ACK
          // belongs to the synthetic error, and subsequent writes can proceed.
          const reply = validationReply(data, failure.message || "消息未能发送，请检查内容后重试。");
          if (reply) this.onmessage?.({ data: reply });
          continue;
        }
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
