import { invalidateAttachedSessions } from "./session-map";
import type { GatewayEvent } from "@hermes/protocol";
import { runtime } from "./runtime";
import { isSharedSessionId, launchProfile, setExplicitProfileRouting } from "./session-profile";
import {
  CanonicalSessionEngine, JsonRpcGatewayError, ROUTE_GUARD_CAPABILITY, RouteUnconfirmedError, SessionBindings,
  endsTurn, executeSessionAction, isGuardedCanonicalWrite, normalizeCanonicalResult, ownerKey,
  type CanonicalDescribeState, type Envelope, type Frame, type Operation, type OutboxNotice, type SessionOwner, type WantedSessions,
} from "@hermes/gateway-client";
import { gatewayAuthority } from "./connection-scope";
import { SessionOutbox, operationForWrite } from "./session-outbox";
import { readSessionHistory } from "./session-history";
import { installGatewayWakeListeners } from "./gateway-wake";
import { openGatewaySocket } from "./gateway-transport";
import { connectWebappWithTicket, handleWebappUnauthenticatedResponse } from "./webapp-auth";
import { assertCompatible, ensureBackendCompatible, getVersionCheckState } from "./version-check";
import {
  METHOD_NOT_FOUND, ServerRequestCards, legacyRequests,
  translateLegacyAnswer, translateServerRequest, type ServerRequestFrame,
} from "./gateway-server-requests";
import {
  GatewayRpcError, parseGatewayFrameParams, type ConnectionState, type GatewayClientLike,
  type GatewayConnectOptions, type GatewayDispatchObserver, type GatewayRequestOptions, type GatewaySocket, type GatewaySocketFactory,
} from "./gateway-client-types";
import { getDemoGatewayClient, isDemoMode } from "@/demo/flag";
import { recordStabilityError } from "./telemetry-stability";
export { GatewayRpcError, parseGatewayFrameParams, type ConnectionState, type GatewayClientLike, type GatewayConnectOptions, type GatewayDispatchObserver, type GatewayRequestOptions, type GatewaySocketFactory };

const DEFAULT_RPC_TIMEOUT_MS = 120_000;
const DEFAULT_CONNECT_TIMEOUT_MS = 15_000;

// 对齐官方桌面端(apps/desktop use-gateway-boot.ts):min(15s, 1s·2^min(n,4))。
// 上限压在 15s 还有一个服务端原因:WS 断开后空闲会话只有 20s 回收宽限
// (_WS_ORPHAN_REAP_GRACE_S),首批重试必须落在宽限内。
const RECONNECT_BASE_DELAY_MS = 1_000;
const RECONNECT_MAX_DELAY_MS = 15_000;
const RECONNECT_EXP_CAP = 4;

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
  private engine?: CanonicalSessionEngine;
  private readonly wanted: WantedSessions = new Map();
  private active?: (owner: SessionOwner) => boolean;
  setActiveSessionResolver(resolve?: (owner: SessionOwner) => boolean) { this.active = resolve; }
  private readonly delivery = new SessionOutbox(
    () => this.emit({ type: "gateway.outbox_paused", payload: {} }),
    owner => this.emit({ type: "gateway.outbox_refused", payload: { owner } }),
  );
  get pausedDeliveries() { return this.delivery.pauses; }
  async clearPaused(notice: OutboxNotice) {
    const { owner } = notice;
    if (ownerKey(owner) !== ownerKey(this.canonical.owner(owner.session_id, owner.profile_id))) throw new Error("Stale owner");
    await this.delivery.clearPaused(notice);
  }
  hasSubmissionReceipt(id: string, profile: string, submission: string) {
    return this.delivery.hasReceipt(this.canonical.owner(id, profile), submission);
  }

  async submitOperation(operation: Operation, options?: GatewayRequestOptions | number) {
    const socket = this.ws;
    if (!socket || !this.engine) throw new Error("WebSocket not connected");
    await this.ensureCanonicalDescribe(socket);
    if (socket !== this.ws) throw new Error("Stale session generation");
    this.delivery.verifyWrite(this.canonical, operation);
    return this.delivery.outbox.enqueue(operation, (method, params) => {
      this.delivery.verifyWrite(this.canonical, operation);
      return this.send<Frame>(method, params, options, socket);
    }, typeof options === "object" ? () => options.dispatch?.beforeSend() : undefined);
  }

  private restoreOutbox(socket: GatewaySocket, receiptsOnly = false) {
    if (!this.isCanonicalGateway || this.describeState !== "resolved") return;
    const engine = this.engine;
    if (!engine) return;
    void this.delivery.restore(this.canonical, async (row: Envelope) => {
      if (socket !== this.ws) throw new Error("Stale session generation");
      if (!row.admission_id) {
        this.delivery.verifyWrite(this.canonical, row);
        const snapshot = await engine.resume(row.owner, { automatic: true });
        if (snapshot.session_id !== row.owner.session_id) throw new Error("Session owner changed");
      }
      await this.delivery.outbox.recover(row, (method, params) => {
        if (method !== "prompt.receipt") this.delivery.verifyWrite(this.canonical, row);
        return this.send<Frame>(method, params, undefined, socket);
      });
    }, receiptsOnly).catch(() => {
      if (this.ws === socket) this.emit({ type: "gateway.outbox_unavailable", payload: {} });
    });
  }
  hasWantedSession(id: string, profile: string) {
    return this.wanted.has(ownerKey(this.canonical.owner(id, profile)));
  }
  private abortConnect: ((reason?: string, state?: ConnectionState) => void) | null = null;
  /** 服务端请求（新内核）：按 id 记着还没答完的，撤回和断线回放都按它对。 */
  private readonly openServerRequests = new ServerRequestCards(event => this.emit(event));
  /** 规范 `hermes-gateway-v1` Session Authority 协议状态与代次跟踪。 */
  private canonical = this.newBindings();
  private newBindings() {
    return new SessionBindings(params => this.engine?.ingest(params), gatewayAuthority());
  }
  private describePromise: Promise<void> | null = null;
  get serverRequestsSupported(): boolean | null { return this.engine?.serverRequestsSupported ?? null; }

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
    if (this.connectPromise) return this.connectPromise;
    if (this.ws?.readyState === WebSocket.OPEN) return Promise.resolve();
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
      const onRetryableError = () => {
        if (!active) return;
        release(); // An error listener may synchronously start the next connection.
        this.setState("error");
        if (!this.connectPromise) this.scheduleReconnect();
      };
      const ready = webapp ? connectWebappWithTicket(runtime.getCurrentProfile(), {
        isClosed: () => !active,
        dial,
        onAuthDenied: () => {
          if (!active) return;
          this.authSuspended = true;
          this.cancelReconnect();
        },
        onRetryableError,
      }) : ensureBackendCompatible().then(() => dial());
      ready.then(resolve, (error) => {
        if (active && !webapp && getVersionCheckState().kind === "unavailable") onRetryableError();
        else release();
        reject(error);
      });
    });
    this.connectPromise = preparing;
    return preparing;
  }

  private connectVerified(options?: GatewayConnectOptions | number, protocols?: string[]): Promise<void> {
    if (this.connectPromise) return this.connectPromise;
    if (this.ws?.readyState === WebSocket.OPEN) return Promise.resolve();

    const connectTimeoutMs =
      typeof options === "number"
        ? options
        : options?.timeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;

    let promise: Promise<void>;
    let syncConnectFailed = false;
    promise = new Promise<void>((resolve, reject) => {
      let settled = false;
      let ready = false;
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
        settled = ready = true;
        clearConnectState();
        this.cancelReconnect();
        this.reconnectAttempts = 0;
        this.authSuspended = false;
        if (runtime.isNativeGateway() || this.canonical.isCanonicalGateway) this.probeCanonicalRuntime(ws);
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

      // Retire the previous channel before even constructing a new link.
      if (this.ws) {
        this.ws = null;
        this.rejectPending("WebSocket closed");
        this.emitDisconnect(true);
      }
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
      this.ws = ws;
      this.abortConnect = abortConnect;

      connectTimer = setTimeout(() => {
        if (!isCurrentSocket()) return;
        if (settled) return;
        this.ws = null;
        this.rejectPending("WebSocket connection timeout");
        try { ws.close(); } catch {}
        settleConnectError(new Error("WebSocket connection timeout"), "error");
        this.scheduleReconnect();
      }, connectTimeoutMs);

      ws.onopen = () => {
        if (!isCurrentSocket() || settled) return;
        const scope = gatewayAuthority();
        if (scope.backend_id !== this.canonical.authority.backend_id || scope.principal !== this.canonical.authority.principal) {
          this.canonical = this.newBindings();
          this.wanted.clear();
        }
        this.canonical.resetDescribeForNewSocket();
        this.engine = new CanonicalSessionEngine(this.canonical, this.wanted, {
          send: text => ws.send(text),
          ready: settleOpen,
          ambiguous: isSharedSessionId,
          active: owner => this.active?.(owner) ?? false,
          replayEndedTurn: () => this.restoreOutbox(ws, true),
          rest: readSessionHistory,
          event: frame => this.dispatchEventFrame(frame),
          restored: (owner, result) => this.emit({ type: "gateway.restored", payload: { owner, result } }),
          failed: (owner, error) => this.emit({ type: "gateway.recovery_failed", payload: { owner, error } }),
          request: (question, owner) => this.handleServerRequest(question, owner),
          redial: () => { if (isCurrentSocket()) this.forceReconnect("liveness"); },
          clientIdentity: () => runtime.isGatewayWebapp() ? { name: "webapp", kind: "webapp" } : { name: "desktop", kind: "desktop" },
        });
      };

      ws.onclose = (ev?: { code?: number; reason?: string; origin?: string }) => {
        if (!isCurrentSocket()) return;

        this.ws = null;

        if (ev?.code === 1009 || ev?.origin === "spool_overflow") this.engine?.invalidateAll();
        this.rejectPending(ev?.origin === "spool_overflow" || ev?.origin === "ipc_timeout" ? "unknown_delivery" : "WebSocket closed");
        const wasReady = ready;
        if (ev?.code === 4401 || ev?.code === 4403) this.authSuspended = true;
        if (!settled) settleConnectError(new Error("WebSocket closed"), "closed");
        else this.setState("closed");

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
          this.emitDisconnect(false, "ws_auth_failed");
          return;
        }

        if (!this.intentionalClose) {
          this.emitDisconnect(false, wasReady ? "ws_connection_lost" : "ws_dial_failed");
          if (ev?.origin && this.autoReconnect && wasReady) this.connect().catch(() => {});
          else this.scheduleReconnect();
        }
      };

      ws.onerror = () => {
        // A terminal link error is followed synchronously by onclose with
        // the peer code/reason. Leave the socket current for that dispatch.
        if (!isCurrentSocket() || ws.readyState === WebSocket.CLOSED) return;
        const wasReady = ready;
        this.ws = null;
        this.rejectPending("WebSocket connection failed");
        if (!settled) {
          settleConnectError(new Error("WebSocket connection failed"), "error");
        } else {
          this.setState("error");
        }
        try { ws.close(); } catch {}
        if (!this.intentionalClose) {
          this.emitDisconnect(false, wasReady ? "ws_connection_lost" : "ws_dial_failed");
          this.scheduleReconnect();
        }
      };

      ws.onmessage = (ev: { data: string }) => {
        if (!isCurrentSocket()) return;
        try {
          this.engine?.handleFrame(ev.data);
        } catch (error) {
          recordStabilityError("ws_disconnect", "ws_protocol_error");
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
    this.engine?.detach(new Error(message));
    this.engine = undefined;
    this.describePromise = null;
    this.openServerRequests.clear();
  }

  private emitDisconnect(deliberate = false, errorCode = "ws_connection_lost") {
    if (!deliberate) recordStabilityError("ws_disconnect", errorCode);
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

  private probeCanonicalRuntime(ws: GatewaySocket) {
    const promise = this.send("runtime.describe", {}, DEFAULT_CONNECT_TIMEOUT_MS, ws).then(result => {
      if (this.ws !== ws) return;
      this.canonical.noteDescribe(result);
      if (this.canonical.isCanonicalGateway) {
        setExplicitProfileRouting(true);
        this.restoreOutbox(ws);
      }
    }, error => {
      if (this.ws !== ws) return;
      if (error instanceof GatewayRpcError && error.code === METHOD_NOT_FOUND) this.canonical.noteNotCanonical();
      else this.canonical.noteDescribeFailed();
    }).finally(() => {
      if (this.describePromise === promise) this.describePromise = null;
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

  private handleServerRequest(request: ServerRequestFrame, owner?: SessionOwner) {
    const translated = translateServerRequest(request);
    if (!translated) return false;
    this.openServerRequests.remember(translated.open, owner);
    const meta = owner && this.canonical.getSession(owner.session_id, owner.profile_id);
    this.emit({ ...translated.event, ...(owner ? { profile: owner.profile_id, replay_epoch: meta?.replayEpoch,
      subscription_id: meta?.subscriptionId } : {}) });
    return true;
  }

  private replayLegacy(result: unknown) {
    const engine = this.engine;
    const entries = legacyRequests(result);
    if (entries.length) setTimeout(() => {
      if (engine === this.engine) for (const request of entries) this.handleServerRequest(request);
    }, 0);
  }

  private dispatchEventFrame(params: Record<string, unknown>) {
    if (params.type === "request.cancel") this.openServerRequests.cancel(params);
    const ev = parseGatewayFrameParams(params);
    if (ev.type === "gateway.ready") this.noteReady(ev.payload);
    this.emit(ev);
    if (endsTurn(ev.type) && this.ws) this.restoreOutbox(this.ws, true);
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
      if (!this.engine || !this.socketOpen) throw new Error("WebSocket not connected");
      this.engine.respond(answer.id, answer.result, rawParams);
      this.openServerRequests.delete(answer.id);
      return answer.reply as T;
    }
    if (answer?.kind === "lock") {
      if (!this.engine || !this.socketOpen) throw new Error("WebSocket not connected");
      this.engine.assertAnswer(String(rawParams.request_id), rawParams);
      const locked = await this.send<{ status?: string; remaining?: unknown }>("clarify.lock", answer.params, options, this.ws!);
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
      if (!this.engine || this.connectPromise) await this.connect();
      const engine = this.engine;
      if (!engine || (negotiatedSocket && negotiatedSocket !== this.ws)) throw new Error("WebSocket not connected");
      const sid = String(rawParams.session_id ?? "");
      if (sid && !rawParams.profile && this.canonical.hasAmbiguousProfile(sid)) throw new Error("缺少明确的 profile 参数");
      const profile = String(rawParams.profile || this.canonical.getSession(sid)?.profile || launchProfile());
      if (method === "session.resume" && sid) {
        const { since_seq, since_session_id, epoch, ...params } = rawParams;
        return engine.resume(this.canonical.owner(sid, profile), {
          from: typeof since_seq === "number" ? since_seq : undefined,
          epoch: this.canonical.getSession(sid, profile)?.replayEpoch ?? (typeof epoch === "string" ? epoch : undefined),
          params,
        }).catch(asGatewayError) as Promise<T>;
      }
      const result = await executeSessionAction<T>(method, rawParams, this.canonical, {
        send: <R>(rpcMethod: string, rpcParams: Frame = {}) => {
          if (rpcMethod === "prompt.submit" || (rpcMethod === "session.mutate" &&
              (rpcParams.operation === "rewind" || rpcParams.operation === "branch"))) {
            const owner = this.canonical.owner(sid, profile);
            return this.submitOperation(operationForWrite(owner, this.canonical, rpcMethod, rpcParams), options) as Promise<R>;
          }
          if (rpcMethod === "session.resume") {
            return engine.resume(this.canonical.owner(sid, profile), { params: rpcParams }) as Promise<R>;
          }
          return this.send<R>(rpcMethod, rpcParams, options, this.ws!);
        },
        replayOpenRequests: (res) => this.replayLegacy(res),
        isRpcError: (err): err is GatewayRpcError => err instanceof GatewayRpcError,
      });
      if (engine !== this.engine) throw new Error("Stale session generation");
      const record = result as Frame;
      if (method === "session.create" && record?.session_id) {
        engine.remember(this.canonical.owner(String(record.session_id), profile), record);
      }
      if (method === "session.close" || method === "session.detach") this.wanted.delete(ownerKey(this.canonical.owner(sid, profile)));
      if (method === "prompt.submit") {
        const cursor = this.wanted.get(ownerKey(this.canonical.owner(sid, profile)));
        if (cursor) cursor.working = record?.status === "started" || record?.status === "queued";
      }
      return result;
    }

    let legacyParams = params;
    if (guardedWrite) {
      const { expected_route: _dropped, ...rest } = rawParams;
      if (
        method === "prompt.submit" &&
        (!Array.isArray(rest.attachments) || rest.attachments.length === 0)
      ) {
        delete rest.attachments;
      }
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
      const record = result as Frame;
      if (record?.session_id && (method === "session.resume" || method === "session.create")) {
        this.engine?.adoptSnapshot(this.canonical.owner(String(record.session_id), profile ?? unscoped ?? launchProfile()), record);
      }
      setExplicitProfileRouting(true);
      // An external peer can identify itself in its first resume.
      if ((!wasCanonical || this.canonical.describeState === "pending") &&
          !this.describePromise && this.ws?.readyState === WebSocket.OPEN) {
        this.probeCanonicalRuntime(this.ws);
      }
    }
    if (method === "session.resume") {
      if (this.canonical.isCanonicalGateway) return normalizeCanonicalResult(method, result, rawParams) as T;
      this.replayLegacy(result);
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

    const socket = negotiatedSocket ?? this.ws;
    if (!socket || socket !== this.ws || socket.readyState !== WebSocket.OPEN || !this.engine) {
      throw new Error("WebSocket not connected");
    }
    const dispatch = typeof options === "object" ? options.dispatch : undefined;
    const reply = this.engine.request<T>(method, params ?? {}, timeoutMs, dispatch).catch(asGatewayError);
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

  private handleWake(reason: string, forceful: boolean, manual = false): void {
    if (!manual && (!this.autoReconnect || this.intentionalClose || this.authSuspended)) return;

    if (!manual && this.ws?.readyState === WebSocket.OPEN) {
      const engine = this.engine;
      if ("checkStatus" in this.ws) void this.ws.checkStatus().then(open => { if (open) void engine?.probe(); });
      else void engine?.probe();
      return;
    }
    if (!manual && !forceful && this.connectPromise) return;

    this.cancelReconnect();
    this.reconnectAttempts = 0;

    if (this.ws || this.connectPromise) {
      const wasOpen = this._state === "open";
      this.detachSocket("WebSocket connection lost", "closed");
      this.emitDisconnect(manual && reason !== "liveness", wasOpen || reason === "liveness" ? "ws_connection_lost" : "ws_dial_failed");
    }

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
    this.wanted.clear();
    invalidateAttachedSessions();
    this.cancelReconnect();
    this.removeWakeListeners();
    this.detachSocket("WebSocket closed", "idle");
  }
}

function asGatewayError(error: unknown): never {
  if (error instanceof JsonRpcGatewayError) {
    throw new GatewayRpcError(error.code ?? -32603, error.message, error.data as Frame | undefined);
  }
  throw error;
}

let instance: GatewayClient | null = null;

export function getGatewayClient(): GatewayClientLike {
  return getDemoGatewayClient() ?? (instance ??= new GatewayClient());
}
export function forceExistingGatewayReconnect(reason = "runtime-restart"): void { if (!isDemoMode()) instance?.forceReconnect(reason); }
export function closeExistingGateway(): void { if (!isDemoMode()) instance?.close(); }
export function suspendLiveGatewayForDemo(): void { instance?.disableAutoReconnect(); instance?.close(); }
