// 看板事件流 `/api/plugins/kanban/events` 的连接。
//
// 打包态（Tauri）一律走 Rust 中继（src/commands/kanban_events.rs）：webview 直连会被
// 内核的 Origin 校验拒掉（Windows），远程连接还要 OAuth 票据，这些凭据都在 Rust 侧。
// 浏览器 / 开发态直接开 WebSocket，地址由网关地址 `/api/ws?token=…` 改路径得到
// （开发服务器的 /api 代理带 ws: true）。断线按 1→15 秒退避重连，每次重连都重新取
// 查询参数，从最后一帧续上。

import { runtime } from "@/lib/runtime";
import { getDemoKanbanEventsOpener } from "@/demo/flag";
import {
  buildPluginWebappSubprotocols,
  buildWebappWsTarget,
  mintWebappSocketTicket,
} from "@/lib/webapp-auth";

export interface KanbanEventsQuery {
  /** 看板 slug；'' = 内核当前看板。 */
  board: string;
  /** 从这个事件 id 之后开始；undefined = 从尾部开始。 */
  since: number | undefined;
}

export const KANBAN_EVENTS_PATH = "/api/plugins/kanban/events";

/**
 * 这些关闭码不再重连：
 * - 1008 = 凭据 / 看板不存在，1001 = 看板被归档（内核 accept 之后关流）；
 * - 4401 / 4403 / 4404 = 握手阶段就被内核拒绝（HTTP 401/403/404）或登录已失效，
 *   由 Rust 中继 / 浏览器伴侣换算成 4000 + 状态码。重试只会每 15 秒再抓一次
 *   Dashboard、再铸两张票。
 */
export const FINAL_CLOSE_CODES: ReadonlySet<number> = new Set([1001, 1008, 4401, 4403, 4404]);
const MAX_BACKOFF_MS = 15_000;

/** 由网关地址推出事件流地址：保留令牌 / 票据和远程路径前缀。 */
export function kanbanEventsUrl(gatewayUrl: string, query: KanbanEventsQuery): string {
  const url = new URL(gatewayUrl, typeof window === "undefined" ? "http://localhost" : window.location.href);
  url.protocol = url.protocol === "https:" || url.protocol === "wss:" ? "wss:" : "ws:";
  const prefix = url.pathname.endsWith("/api/ws") ? url.pathname.slice(0, -"/api/ws".length) : "";
  url.pathname = `${prefix}${KANBAN_EVENTS_PATH}`;
  if (query.board) url.searchParams.set("board", query.board);
  if (query.since !== undefined) url.searchParams.set("since", String(query.since));
  return url.toString();
}

interface Channel {
  close(): void;
}

interface ChannelHandlers {
  onMessage(data: unknown): void;
  onOpen(): void;
  onClose(code: number | undefined): void;
}

function parse(raw: unknown): unknown {
  if (typeof raw !== "string") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function nativeChannel(query: KanbanEventsQuery, handlers: ChannelHandlers): Channel {
  if (runtime.isGatewayWebapp()) {
    let ws: WebSocket | null = null;
    let done = false;
    void (async () => {
      try {
        const { ticket } = await mintWebappSocketTicket("plugin", {
          plugin: "kanban",
          profile: runtime.getCurrentProfile(),
        });
        if (done) return;
        const target = new URL(buildWebappWsTarget(KANBAN_EVENTS_PATH));
        if (query.board) target.searchParams.set("board", query.board);
        if (query.since !== undefined) target.searchParams.set("since", String(query.since));
        ws = new WebSocket(target.toString(), buildPluginWebappSubprotocols(ticket));
        ws.onopen = () => handlers.onOpen();
        ws.onmessage = (event) => handlers.onMessage(parse(event.data));
        ws.onclose = (event) => {
          if (done) return;
          done = true;
          handlers.onClose(event.code);
        };
      } catch (err) {
        if (done) return;
        done = true;
        const status = (err as { status?: number } | null)?.status;
        handlers.onClose(status === 401 ? 4401 : status === 403 ? 4403 : undefined);
      }
    })();
    return {
      close() {
        done = true;
        try {
          ws?.close();
        } catch {}
      },
    };
  }
  let ws: WebSocket;
  try {
    ws = new WebSocket(kanbanEventsUrl(runtime.getGatewayUrl(), query));
  } catch {
    queueMicrotask(() => handlers.onClose(undefined));
    return { close: () => undefined };
  }
  let done = false;
  ws.onopen = () => handlers.onOpen();
  ws.onmessage = (event) => handlers.onMessage(parse(event.data));
  ws.onclose = (event) => {
    if (done) return;
    done = true;
    handlers.onClose(event.code);
  };
  return {
    close() {
      done = true;
      try {
        ws.close();
      } catch {}
    },
  };
}

interface RelayMessage {
  connectionId: string;
  data: string;
}

interface RelayClosed {
  connectionId: string;
  message: string;
  code?: number;
}

/** `kanban_events_open` 的结果：`rejected` 是握手被拒时的 HTTP 状态码。 */
interface RelayOpened {
  rejected?: number | null;
}

function relayId(): string {
  try {
    if (typeof crypto?.randomUUID === "function") return crypto.randomUUID();
  } catch {}
  return `kanban-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function relayChannel(query: KanbanEventsQuery, handlers: ChannelHandlers): Channel {
  const connectionId = relayId();
  let closed = false;
  const unlisten: Array<() => void> = [];
  const finish = (code: number | undefined) => {
    if (closed) return;
    closed = true;
    unlisten.forEach((fn) => fn());
    handlers.onClose(code);
  };
  void (async () => {
    try {
      const [{ invoke }, { listen }] = await Promise.all([
        import("@tauri-apps/api/core"),
        import("@tauri-apps/api/event"),
      ]);
      unlisten.push(
        await listen<RelayMessage>("kanban-events-message", (event) => {
          if (!closed && event.payload.connectionId === connectionId) handlers.onMessage(parse(event.payload.data));
        }),
      );
      unlisten.push(
        await listen<RelayClosed>("kanban-events-closed", (event) => {
          if (event.payload.connectionId === connectionId) finish(event.payload.code);
        }),
      );
      if (closed) {
        unlisten.forEach((fn) => fn());
        return;
      }
      const opened = await invoke<RelayOpened | null>("kanban_events_open", {
        input: { connectionId, board: query.board || null, since: query.since ?? null },
      });
      if (opened?.rejected) {
        finish(4000 + opened.rejected);
        return;
      }
      if (closed) {
        void invoke("kanban_events_close", { input: { connectionId } }).catch(() => undefined);
        return;
      }
      handlers.onOpen();
    } catch {
      finish(undefined);
    }
  })();
  return {
    close() {
      if (closed) return;
      closed = true;
      unlisten.forEach((fn) => fn());
      void import("@tauri-apps/api/core")
        .then(({ invoke }) => invoke("kanban_events_close", { input: { connectionId } }))
        .catch(() => undefined);
    },
  };
}

export type ChannelFactory = (query: KanbanEventsQuery, handlers: ChannelHandlers) => Channel;

function defaultFactory(): ChannelFactory {
  return runtime.platform === "tauri" ? relayChannel : nativeChannel;
}

/**
 * 打开事件流，返回关闭函数。`query` 每次（重）连都会重新调用。
 * 连上又断了会退避重连；被内核明确拒绝（见 FINAL_CLOSE_CODES）就不再连，
 * 看板的轮询照常兜底。
 */
export function openKanbanEvents(
  query: () => KanbanEventsQuery,
  onMessage: (data: unknown) => void,
  factory: ChannelFactory = defaultFactory(),
): () => void {
  const demoOpener = getDemoKanbanEventsOpener();
  if (demoOpener) {
    return demoOpener(query, onMessage);
  }
  let stopped = false;
  let channel: Channel | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let backoff = 1_000;

  const connect = () => {
    if (stopped) return;
    channel = factory(query(), {
      onMessage: (data) => {
        if (!stopped) onMessage(data);
      },
      onOpen: () => {
        backoff = 1_000;
      },
      onClose: (code) => {
        channel = null;
        if (stopped || (code !== undefined && FINAL_CLOSE_CODES.has(code))) return;
        timer = setTimeout(connect, backoff);
        backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
      },
    });
  };

  connect();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    channel?.close();
    channel = null;
  };
}
