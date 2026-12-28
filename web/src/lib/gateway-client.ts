import { invalidateAttachedSessions } from "./session-map";
import type { GatewayEvent } from "@hermes/protocol";
import { runtime } from "./runtime";
import { launchProfile, setExplicitProfileRouting } from "./session-profile";
import { CanonicalSessionTracker, ROUTE_GUARD_CAPABILITY, normalizeCanonicalResult } from "./gateway-canonical";
import { isGuardedCanonicalWrite, RouteUnconfirmedError, type CanonicalDescribeState } from "./gateway-model-parse";
import { executeCanonicalRequest } from "./gateway-canonical-rpc";
import { sendCanonicalDescribeProbe, sendCapabilityAdvertisement } from "./gateway-handshake";
import { installGatewayWakeListeners } from "./gateway-wake";
import { openGatewaySocket } from "./gateway-transport";
import { connectWebappWithTicket, handleWebappUnauthenticatedResponse } from "./webapp-auth";
import { assertCompatible, ensureBackendCompatible, getVersionCheckState } from "./version-check";
import {
  METHOD_NOT_FOUND, clarifyPayloadFromRequest, expireEventForCancel, isServerRequestFrame,
  translateLegacyAnswer, translateServerRequest, type OpenServerRequest, type ServerRequestFrame,
} from "./gateway-server-requests";
import {
  GatewayRpcError, parseGatewayFrameParams, type ConnectionState, type GatewayClientLike,
  type GatewayConnectOptions, type GatewayDispatchObserver, type GatewayRequestOptions, type GatewaySocket, type GatewaySocketFactory,
} from "./gateway-client-types";

export {
  GatewayRpcError, parseGatewayFrameParams, type ConnectionState, type GatewayClientLike,
  type GatewayConnectOptions, type GatewayDispatchObserver, type GatewayRequestOptions, type GatewaySocketFactory,
};

const DEFAULT_RPC_TIMEOUT_MS = 120_000;
const DEFAULT_CONNECT_TIMEOUT_MS = 15_000;

// 对齐官方桌面端(apps/desktop use-gateway-boot.ts):min(15s, 1s·2^min(n,4))。
// 上限压在 15s 还有一个服务端原因:WS 断开后空闲会话只有 20s 回收宽限
// (_WS_ORPHAN_REAP_GRACE_S),首批重试必须落在宽限内。
const RECONNECT_BASE_DELAY_MS = 1_000;
const RECONNECT_MAX_DELAY_MS = 15_000;
const RECONNECT_EXP_CAP = 4;
const RECONNECT_MAX_ATTEMPTS = Infinity;

interface PendingRequest {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class GatewayClient {
  private readonly socketFactory: GatewaySocketFactory;

  constructor(socketFactory?: GatewaySocketFactory) {
    this.socketFactory = socketFactory ?? openGatewaySocket;
  }

  private ws: GatewaySocket | null = null;
  private connectPromise: Promise<void> | null = null;
  private _state: ConnectionState = "idle";
  private stateListeners = new Set<(s: ConnectionState) => void>();
  private typedListeners = new Map<string, Set<(ev: GatewayEvent) => void>>();
  private anyListeners = new Set<(ev: GatewayEvent) => void>();
  private pending = new Map<string, PendingRequest>();
  private nextId = 1;
  private lateReceipts = new EventTarget();
  private abortConnect: ((reason?: string, state?: ConnectionState) => void) | null = null;
  /** 服务端请求（新内核）：按 id 记着还没答完的，撤回和断线回放都按它对。 */
  private openServerRequests = new Map<string, OpenServerRequest>();
  /** 规范 `hermes-gateway-v1` Session Authority 协议状态与代次跟踪。 */
  private readonly canonical = new CanonicalSessionTracker((params) => this.dispatchEventFrame(params));
  /**
   * 当前连接的网关是否接受 `client.capabilities {server_requests: true}`。
   * null = 还没答复；false = 旧内核（cn.27 没有这个方法）。只用于诊断，
   * 应答走哪套协议按 request_id 判断（见 gateway-server-requests.ts）。
   */
  private _serverRequests: boolean | null = null;
  private describePromise: Promise<void> | null = null;

  get serverRequestsSupported(): boolean | null { return this._serverRequests; }
  get isCanonicalGateway(): boolean {
    return this.canonical.isCanonicalGateway || runtime.isNativeGateway();
  }
  hasCapability(name: string): boolean {
    return this.canonical.hasCapability(name);
  }
  get supportsRouteGuard(): boolean {
    return this.canonical.hasCapability(ROUTE_GUARD_CAPABILITY);
  }
  get describeState(): CanonicalDescribeState {
    return this.canonical.describeState;
  }
  get confirmedWithoutRouteGuard(): boolean {
    return this.canonical.confirmedWithoutRouteGuard;
  }

  private autoReconnect = false;
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private intentionalClose = false;
  /** Set when the gateway closed with an auth code (4401/4403): the session is
   * dead, so blind reconnecting is pointless. Cleared by an explicit
   * forceReconnect (issued after the user re-logs in). */
  private authSuspended = false;

  private cleanupWakeListeners: (() => void) | null = null;

  get state() { return this._state; }
  get isAuthSuspended() { return this.authSuspended; }

  private setState(s: ConnectionState) {
    if (this._state === s) return;
    this._state = s;
    this.stateListeners.forEach((cb) => cb(s));
  }

  enableAutoReconnect() {
    this.autoReconnect = true;
    this.installWakeListeners();
  }

  disableAutoReconnect() {
    this.autoReconnect = false;
    this.cancelReconnect();
    this.removeWakeListeners();
  }

  connect(options?: GatewayConnectOptions | number): Promise<void> {
    if (this.ws?.readyState === WebSocket.OPEN) return Promise.resolve();
    if (this.connectPromise) return this.connectPromise;
    this.intentionalClose = false;
    this.cancelReconnect();
    const webapp = runtime.isGatewayWebapp();
    const version = getVersionCheckState();
    if (!webapp && (runtime.platform === "web" || version.kind === "ok" || version.kind === "deferred")) {
      return this.connectVerified(options);
    }

    // A ticket/version request is part of the same cancellable connection.
    // Once replaced, its late reply must neither dial nor suspend its successor.
    const preparing = new Promise<void>((resolve, reject) => {
      let active = true;
      const release = () => {
        if (!active) return;
        active = false;
        this.connectPromise = null;
        this.abortConnect = null;
      };
      this.abortConnect = (reason = "WebSocket closed") => {
        release();
        reject(new Error(reason));
      };
      const dial = (protocols?: string[]) => {
        if (!active) return Promise.resolve();
        release();
        return this.connectVerified(options, protocols);
      };
      const ready = webapp ? connectWebappWithTicket(runtime.getCurrentProfile(), {
        isClosed: () => !active,
        dial,
        onAuthDenied: () => {
          if (!active) return;
          this.authSuspended = true;
          this.cancelReconnect();
        },
        onRetryableError: () => {
          if (!active) return;
          this.setState("error");
          this.scheduleReconnect();
        },
      }) : ensureBackendCompatible().then(() => dial());
      ready.then(resolve, (error) => {
        if (active && !webapp && getVersionCheckState().kind === "unavailable") {
          this.setState("error");
          this.scheduleReconnect();
        }
        release();
        reject(error);
      });
    });
    this.connectPromise = preparing;
    return preparing;
  }

  private connectVerified(options?: GatewayConnectOptions | number, protocols?: string[]): Promise<void> {
    if (this.ws?.readyState === WebSocket.OPEN) return Promise.resolve();
    if (this.connectPromise) return this.connectPromise;

    const connectTimeoutMs =
      typeof options === "number"
        ? options
        : options?.timeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;

    let promise: Promise<void>;
    let syncConnectFailed = false;
    promise = new Promise<void>((resolve, reject) => {
      let settled = false;
      let connectTimer: ReturnType<typeof setTimeout> | null = null;
      let ws: GatewaySocket;
      const isCurrentSocket = () => this.ws === ws;
      const clearConnectTimer = () => {
        if (!connectTimer) return;
        clearTimeout(connectTimer);
        connectTimer = null;
      };
      const clearConnectState = () => {
        clearConnectTimer();
        if (this.connectPromise === promise) {
          this.connectPromise = null;
        }
        this.abortConnect = null;
      };
      const settleOpen = () => {
        if (!isCurrentSocket()) return;
        if (settled) return;
        settled = true;
        clearConnectState();
        this.cancelReconnect();
        this.reconnectAttempts = 0;
        this.authSuspended = false;
        // 本连接的第一帧：声明会应答服务端请求。必须在任何 session.resume /
        // prompt.submit 之前写出，否则新内核会把这条连接当成老客户端。
        this.advertiseCapabilities(ws);
        // 每条新 socket 建立时重置旧能力缓存；凡原生网关或已识别规范网关的连接立即协商 runtime.describe。
        this.canonical.resetDescribeForNewSocket();
        if (runtime.isNativeGateway() || this.canonical.isCanonicalGateway) {
          this.probeCanonicalRuntime(ws);
        }
        this.setState("open");
        resolve();
      };
      const settleConnectError = (err: Error, state: ConnectionState) => {
        if (settled) return;
        settled = true;
        clearConnectState();
        this.setState(state);
        reject(err);
      };
      const abortConnect = (reason = "WebSocket closed", state: ConnectionState = "idle") => {
        settleConnectError(new Error(reason), state);
      };

      // Hard version-compatibility gate: refuse to open a WebSocket against an
      // unchecked or incompatible backend. The cached state is invalidated by
      // runtime reconnect / profile-switch helpers in runtime.ts.
      try {
        assertCompatible();
        ws = this.socketFactory(runtime.getGatewayUrl(), protocols);
      } catch (e) {
        syncConnectFailed = true;
        this.connectPromise = null;
        this.setState("error");
        if (getVersionCheckState().kind !== "mismatch") this.scheduleReconnect();
        reject(e instanceof Error ? e : new Error(String(e)));
        return;
      }
      // A CLOSING socket can be replaced before onclose runs. Its callbacks
      // are ignored after replacement, so retire its subscriptions here too.
      if (this.ws && this.ws !== ws) this.emitDisconnect();
      this.ws = ws;
      this.abortConnect = abortConnect;

      connectTimer = setTimeout(() => {
        if (!isCurrentSocket()) return;
        if (settled) return;
        this.ws = null;
        try { ws.close(); } catch {}
        settleConnectError(new Error("WebSocket connection timeout"), "error");
        this.scheduleReconnect();
      }, connectTimeoutMs);

      ws.onopen = settleOpen;

      ws.onclose = (ev?: { code?: number; reason?: string; origin?: string }) => {
        if (!isCurrentSocket()) return;

        this.ws = null;

        if (!settled) {
          settleConnectError(new Error("WebSocket closed"), "closed");
        } else {
          this.setState("closed");
        }

        this.rejectPending(ev?.origin === "spool_overflow" || ev?.origin === "ipc_timeout" ? "unknown_delivery" : "WebSocket closed");

        // 4401 = credentials rejected, 4403 = host/origin rejected. Neither is
        // fixed by reconnecting — suppress the loop and surface an auth event
        // so the UI prompts re-login (4401) or explains the block (4403).
        const code = ev?.code;
        if (code === 4401 || code === 4403) {
          this.authSuspended = true;
          this.cancelReconnect();
          if (code === 4401 && runtime.isGatewayWebapp() && runtime.isAuthRequired()) {
            handleWebappUnauthenticatedResponse(401, '{"error":"session_expired"}');
          }
          this.emit({
            type: "gateway.auth_required",
            payload: { code, reason: ev?.reason ?? null },
          } as unknown as GatewayEvent);
          this.emitDisconnect();
          return;
        }

        if (!this.intentionalClose) {
          this.emitDisconnect();
          this.scheduleReconnect();
        }
      };

      ws.onerror = () => {
        // A terminal link error is followed synchronously by onclose with
        // the peer code/reason. Leave the socket current for that dispatch.
        if (!isCurrentSocket() || ws.readyState === WebSocket.CLOSED) return;
        this.ws = null;
        if (!settled) {
          settleConnectError(new Error("WebSocket connection failed"), "error");
        } else {
          this.setState("error");
        }
        this.rejectPending("WebSocket connection failed");
        try { ws.close(); } catch {}
        if (!this.intentionalClose) {
          this.emitDisconnect();
          this.scheduleReconnect();
        }
      };

      ws.onmessage = (ev: { data: string }) => {
        if (!isCurrentSocket()) return;
        try {
          this.handleFrame(JSON.parse(ev.data));
        } catch (error) {
          this.emit({
            type: "gateway.protocol_error",
            payload: { message: "Malformed gateway frame" },
          });
          if (runtime.platform === "tauri") throw error; // do not ACK a failed reduction
        }
      };
    });

    if (!syncConnectFailed) {
      // A state listener may immediately request another connection or close.
      this.connectPromise = promise;
      this.setState("connecting");
    }
    return promise;
  }

  private rejectPending(message: string) {
    this.pending.forEach(({ reject, timer }) => {
      clearTimeout(timer);
      reject(new Error(message));
    });
    this.pending.clear();
  }

  private emitDisconnect() {
    this.canonical.resetSubscriptions();
    invalidateAttachedSessions();
    this.emit({
      type: "gateway.disconnected",
      payload: { message: "WebSocket connection lost" },
    });
  }

  private scheduleReconnect() {
    if (!this.autoReconnect || this.intentionalClose) return;
    // Auth-suspended: a dead session won't heal by reconnecting. Wait for an
    // explicit forceReconnect after the user re-authenticates.
    if (this.authSuspended) return;
    if (this.reconnectTimer) return;
    if (this.reconnectAttempts >= RECONNECT_MAX_ATTEMPTS) return;

    const delay = Math.min(
      RECONNECT_BASE_DELAY_MS * Math.pow(2, Math.min(this.reconnectAttempts, RECONNECT_EXP_CAP)),
      RECONNECT_MAX_DELAY_MS,
    );
    const jitter = delay * 0.2 * Math.random();

    this.reconnectAttempts += 1;
    const timer = setTimeout(async () => {
      try { await runtime.refreshGatewayUrl(); } catch {}
      // A close, auth rejection or explicit reconnect can race the refresh.
      if (this.reconnectTimer !== timer) return;
      this.reconnectTimer = null;
      this.connect().catch(() => {});
    }, delay + jitter);
    this.reconnectTimer = timer;
  }

  private cancelReconnect() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private handshakeHost(ws: GatewaySocket) {
    return {
      ws,
      isCurrentSocket: () => this.ws === ws,
      nextFrameId: () => `w${this.nextId++}`,
      timeoutMs: DEFAULT_CONNECT_TIMEOUT_MS,
      pending: this.pending,
      onServerRequestsSupport: (supported: boolean | null) => {
        this._serverRequests = supported;
      },
      canonical: this.canonical,
    };
  }

  private advertiseCapabilities(ws: GatewaySocket) {
    sendCapabilityAdvertisement(this.handshakeHost(ws));
  }

  private probeCanonicalRuntime(ws: GatewaySocket) {
    const promise = sendCanonicalDescribeProbe(this.handshakeHost(ws), (settled) => {
      if (this.describePromise === settled) this.describePromise = null;
    });
    this.describePromise = promise;
  }

  private async ensureCanonicalDescribe(socket: GatewaySocket): Promise<void> {
    if (this.describePromise) {
      await this.describePromise;
    }
    if (
      (this.canonical.describeState === "pending" || this.canonical.describeState === "failed") &&
      this.ws === socket && socket.readyState === WebSocket.OPEN
    ) {
      this.probeCanonicalRuntime(socket);
      if (this.describePromise) {
        await this.describePromise;
      }
    }
  }

  private sendFrame(frame: Record<string, unknown>): boolean {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    try {
      ws.send(JSON.stringify({ jsonrpc: "2.0", ...frame }));
      return true;
    } catch {
      return false;
    }
  }

  private handleServerRequest(request: ServerRequestFrame) {
    const translated = translateServerRequest(request);
    if (!translated) {
      this.sendFrame({
        id: request.id,
        error: { code: METHOD_NOT_FOUND, message: `Hermes CN Desktop 不处理 ${request.method}` },
      });
      return;
    }
    this.openServerRequests.set(request.id, translated.open);
    this.emit(translated.event);
  }

  /** 新协议的 response 帧。没连上时抛错，卡片保留、用户可重试（服务端请求在重连后仍有效）。 */
  private respondServerRequest(id: string, result: Record<string, unknown>) {
    if (!this.sendFrame({ id, result })) throw new Error("WebSocket not connected");
    this.openServerRequests.delete(id);
  }

  /** `session.resume` 的 open_requests：断线期间没答完的服务端请求，原样重新交给界面。 */
  private replayOpenRequests(result: unknown) {
    if (!result || typeof result !== "object") return;
    const record = result as Record<string, unknown>;
    const entries = Array.isArray(record.open_requests) ? record.open_requests : [];
    const requests = entries.filter(isServerRequestFrame);
    if (!requests.length) return;
    // 界面恢复提问卡片读的是 pending_clarify；新内核不再给这个字段，从回放里补上。
    const clarify = requests.find((request) => request.method === "clarify");
    if (clarify && record.pending_clarify == null) {
      record.pending_clarify = clarifyPayloadFromRequest(clarify.id, clarify.params ?? {});
    }
    // resume 的调用方拿到结果后会先重置该会话的运行时，回放要排在那之后。
    setTimeout(() => requests.forEach((request) => this.handleServerRequest(request)), 0);
  }

  private handleRequestCancel(payload: unknown, sessionId: unknown) {
    if (!payload || typeof payload !== "object") return;
    const { id, method } = payload as { id?: unknown; method?: unknown };
    if (typeof id !== "string") return;
    const open = this.openServerRequests.get(id);
    this.openServerRequests.delete(id);
    const expire = expireEventForCancel(open, {
      id,
      method: typeof method === "string" ? method : "",
      sessionId: typeof sessionId === "string" ? sessionId : "",
    });
    if (expire) this.emit(expire);
  }

  private handleFrame(frame: any) {
    if (isServerRequestFrame(frame)) {
      this.handleServerRequest(frame);
      return;
    }

    if (frame.id != null && this.pending.has(String(frame.id))) {
      const p = this.pending.get(String(frame.id))!;
      this.pending.delete(String(frame.id));
      clearTimeout(p.timer);
      if (frame.error) {
        const data =
          frame.error.data && typeof frame.error.data === "object" && !Array.isArray(frame.error.data)
            ? (frame.error.data as Record<string, unknown>)
            : undefined;
        p.reject(new GatewayRpcError(frame.error.code, frame.error.message ?? `RPC error ${frame.error.code}`, data));
      } else {
        p.resolve(frame.result);
      }
      return;
    }

    if (frame.id != null && !frame.error && "result" in frame) {
      this.lateReceipts.dispatchEvent(new Event(String(frame.id)));
      return;
    }

    if (frame.method === "event" && frame.params) {
      if (this.canonical.noteEvent(frame.params)) this.dispatchEventFrame(frame.params);
    }
  }

  private dispatchEventFrame(params: Record<string, unknown>) {
    if (params.type === "request.cancel") this.handleRequestCancel(params.payload, params.session_id);
    const ev = parseGatewayFrameParams(params);
    if (ev.type === "gateway.ready") this.noteReady(ev.payload);
    this.emit(ev);
  }

  /** Core 的事件约定版本；0 表示旧内核，不认识 client_message_id 和 since_seq。 */
  eventProtocol = 0;
  /** 事件序号属于哪个内核进程；内核重启后会变。 */
  replayEpoch: string | undefined;

  private noteReady(payload: unknown) {
    const ready = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
    this.eventProtocol = typeof ready.cn_event_protocol === "number" ? ready.cn_event_protocol : 0;
    this.replayEpoch = typeof ready.replay_epoch === "string" ? ready.replay_epoch : undefined;
  }

  private emit(ev: GatewayEvent) {
    this.typedListeners.get(ev.type)?.forEach((cb) => cb(ev));
    this.anyListeners.forEach((cb) => cb(ev));
  }

  async request<T = unknown>(
    method: string,
    params?: Record<string, unknown>,
    options?: GatewayRequestOptions | number,
  ): Promise<T> {
    const rawParams = params ?? {};
    // 界面按旧协议应答（clarify/sudo/secret 的 *.respond）；request_id 是服务端
    // 请求的 id 时改走新协议。
    const answer = translateLegacyAnswer(method, rawParams);
    if (answer?.kind === "respond") {
      await this.connect();
      this.respondServerRequest(answer.id, answer.result);
      return answer.reply as T;
    }
    if (answer?.kind === "lock") {
      const locked = await this.send<{ status?: string; remaining?: unknown }>("clarify.lock", answer.params, options);
      // expired：这次提问已结束（超时 / 被撤回），卡片直接收起。
      return (locked?.status === "expired" ? { ...locked, remaining: [] } : locked) as T;
    }

    const connectTimeoutMs = typeof options === "number" ? undefined : options?.connectTimeoutMs;
    const guardedWrite = isGuardedCanonicalWrite(method, rawParams);

    // Even a confirmed -32601 belongs only to the socket that answered it.
    // Never reconnect in send() after translating a guarded call for this peer.
    // session.events.since and the following resume must share one socket.
    let negotiatedSocket = method === "session.resume" && this.socketOpen ? this.ws! : undefined;
    if (guardedWrite) {
      await this.connect(connectTimeoutMs === undefined ? undefined : { timeoutMs: connectTimeoutMs });
      if (typeof options === "object") options.dispatch?.beforeSend();
      if (!this.ws) throw new Error("WebSocket not connected");
      negotiatedSocket = this.ws;
      await this.ensureCanonicalDescribe(negotiatedSocket);
      const state = this.canonical.describeState;
      if (this.ws !== negotiatedSocket || (state !== "resolved" && state !== "not_canonical")) {
        throw new RouteUnconfirmedError("无法确认内核路由守卫能力，已阻止无保护写入，请重连后重试。");
      }
    } else if (!this.isCanonicalGateway && this.describePromise) {
      await this.describePromise;
    }

    if (this.isCanonicalGateway && !(guardedWrite && this.canonical.describeState === "not_canonical")) {
      return executeCanonicalRequest<T>(method, rawParams, this.canonical, {
        send: (rpcMethod, rpcParams) => this.send(rpcMethod, rpcParams, options, negotiatedSocket),
        replayOpenRequests: (res) => this.replayOpenRequests(res),
        isRpcError: (err): err is GatewayRpcError => err instanceof GatewayRpcError,
      });
    }

    let legacyParams = params;
    if (guardedWrite) {
      const { expected_route: _dropped, ...rest } = rawParams;
      if (method === "session.mutate" && rest.payload && typeof rest.payload === "object") {
        const { expected_route: _token, ...payload } = rest.payload as Record<string, unknown>;
        rest.payload = payload;
      }
      legacyParams = rest;
    }
    const initialOwner = method === "session.create" || method === "session.resume" ? launchProfile() : undefined;
    const result = await this.send<T>(method, legacyParams, options, negotiatedSocket);
    const sid = typeof rawParams.session_id === "string" ? rawParams.session_id : undefined;
    const profile = typeof rawParams.profile === "string" ? rawParams.profile : undefined;
    const wasCanonical = this.canonical.isCanonicalGateway;
    // A non-native socket may first identify the authority on this very
    // receipt, before wireProfile() starts sending an explicit launch owner.
    const unscoped = result && typeof result === "object" && "replay_epoch" in result ? initialOwner : undefined;
    this.canonical.noteSessionResult(method, sid, result, profile ?? unscoped);
    if (this.canonical.isCanonicalGateway) {
      setExplicitProfileRouting(true);
      // Non-native connection just identified as canonical via session.resume/create:
      // immediately negotiate runtime.describe so subsequent writes enforce route-guard-v1.
      if (
        (!wasCanonical || this.canonical.describeState === "pending") &&
        !this.describePromise &&
        this.ws?.readyState === WebSocket.OPEN
      ) {
        this.probeCanonicalRuntime(this.ws);
      }
    }
    if (method === "session.resume") {
      this.replayOpenRequests(result);
      // This first resume may itself have identified the authority.
      if (this.canonical.isCanonicalGateway) return normalizeCanonicalResult(method, result, rawParams) as T;
    }
    return result;
  }

  private async send<T = unknown>(
    method: string,
    params?: Record<string, unknown>,
    options?: GatewayRequestOptions | number,
    negotiatedSocket?: GatewaySocket,
  ): Promise<T> {
    const timeoutMs =
      typeof options === "number"
        ? options
        : options?.timeoutMs ?? DEFAULT_RPC_TIMEOUT_MS;
    const connectTimeoutMs =
      typeof options === "number"
        ? undefined
        : options?.connectTimeoutMs;

    if (!negotiatedSocket) {
      await this.connect(connectTimeoutMs === undefined ? undefined : { timeoutMs: connectTimeoutMs });
    }

    const reply = new Promise<T>((resolve, reject) => {
      const socket = negotiatedSocket ?? this.ws;
      if (!socket || socket !== this.ws || socket.readyState !== WebSocket.OPEN) {
        reject(new Error("WebSocket not connected"));
        return;
      }
      const id = `w${this.nextId++}`;
      const dispatch = typeof options === "object" ? options.dispatch : undefined;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        const receipt = dispatch?.lateReceipt;
        if (receipt && !receipt.signal.aborted) {
          this.lateReceipts.addEventListener(id, receipt.acknowledge, { once: true, signal: receipt.signal });
        }
        reject(new Error(`RPC timeout: ${method}`));
      }, timeoutMs);

      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      try {
        dispatch?.beforeSend();
        socket.send(JSON.stringify({ jsonrpc: "2.0", id, method, params: params ?? {} }));
        dispatch?.onDispatched();
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
    return method === "session.resume" ? this.canonical.reconcileResume(reply) : reply;
  }

  on(type: string, cb: (ev: GatewayEvent) => void): () => void {
    if (!this.typedListeners.has(type)) this.typedListeners.set(type, new Set());
    const set = this.typedListeners.get(type)!;
    set.add(cb);
    return () => set.delete(cb);
  }

  onAny(cb: (ev: GatewayEvent) => void): () => void {
    this.anyListeners.add(cb);
    return () => this.anyListeners.delete(cb);
  }

  onState(cb: (s: ConnectionState) => void): () => void {
    this.stateListeners.add(cb);
    cb(this._state);
    return () => this.stateListeners.delete(cb);
  }

  // 主动触发一次"假定连接已死"路径：tear down 当前 ws / 在飞 connect，
  // 重置 backoff，立刻重连。给 powerMonitor.on('resume') 这种外部信号用。
  forceReconnect(reason = "manual"): void {
    // An explicit reconnect (e.g. after re-login) clears the auth-suspend gate.
    this.authSuspended = false;
    this.intentionalClose = false;
    if (this.autoReconnect) this.installWakeListeners();
    this.handleWake(reason, true, true);
  }

  private installWakeListeners(): void {
    if (this.cleanupWakeListeners) return;
    this.cleanupWakeListeners = installGatewayWakeListeners((reason, forceful) => {
      this.handleWake(reason, forceful);
    });
  }

  private removeWakeListeners(): void {
    this.cleanupWakeListeners?.();
    this.cleanupWakeListeners = null;
  }

  private handleWake(_reason: string, forceful: boolean, manual = false): void {
    if (!manual && (!this.autoReconnect || this.intentionalClose || this.authSuspended)) return;

    // forceful=false 是 "提示" 路径（visibility/online）——已经 OPEN 的连接
    // 没必要 tear down。对齐官方桌面端，不主动发 synthetic ping；
    // 半开 socket 由下一次 RPC timeout / WebSocket close-error 兜住，
    // 不至于让窗口每次切回前台都闪 "连接已断开"。
    if (!forceful && this.ws?.readyState === WebSocket.OPEN) {
      return;
    }

    // 强行抛弃当前 socket / 在飞的 connect promise——OS 唤醒后它们都不可信。
    this.cancelReconnect();
    this.reconnectAttempts = 0;

    if (this.ws || this.connectPromise) {
      this.detachSocket("WebSocket connection lost", "closed");
      this.emitDisconnect();
    }

    // 立即重连——不走 scheduleReconnect 的 backoff（已经被重置但还有 1s base
    // delay），因为唤醒事件就是"现在"。
    this.connect().catch(() => {});
  }

  get socketOpen() { return this.ws?.readyState === WebSocket.OPEN; }
  resolveEventProfile(sessionId: string, replayEpoch?: string, subscriptionId?: string) {
    return this.canonical.resolveProfileForEvent(sessionId, replayEpoch, subscriptionId);
  }
  hasAmbiguousProfile(sessionId: string) { return this.canonical.hasAmbiguousProfile(sessionId); }
  invalidateSessionReplay(sessionId: string, profile: string) { this.canonical.invalidateSessionReplay(sessionId, profile); }
  isForeignEventForProfile(sessionId: string, mountedProfile: string | undefined, replayEpoch?: string, subscriptionId?: string) {
    return this.canonical.isForeignEventForProfile(sessionId, mountedProfile, replayEpoch, subscriptionId);
  }
  clearModelConfirmToken(sessionId: string, profile?: string) {
    this.canonical.clearConfirmToken(sessionId, "model", profile);
  }
  private detachSocket(reason: string, state: ConnectionState) {
    const ws = this.ws;
    const abort = this.abortConnect;
    this.ws = null;
    this.connectPromise = null;
    this.abortConnect = null;
    this.rejectPending(reason);
    abort?.(reason, state);
    try { ws?.close(); } catch {}
    this.setState(state);
  }

  close() {
    this.intentionalClose = true;
    this.canonical.resetAll();
    invalidateAttachedSessions();
    this.cancelReconnect();
    this.removeWakeListeners();
    this.detachSocket("WebSocket closed", "idle");
  }
}

let instance: GatewayClient | null = null;

export function getGatewayClient(): GatewayClientLike {
  if (instance) return instance;
  instance = new GatewayClient();
  return instance;
}

export function forceExistingGatewayReconnect(reason = "runtime-restart"): void {
  instance?.forceReconnect(reason);
}

export function closeExistingGateway(): void {
  instance?.close();
}
