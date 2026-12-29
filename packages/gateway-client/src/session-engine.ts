import {
  JsonRpcGatewayError, JsonRpcRequestChannel, type HelloHandshakeResult, type ServerRequest,
} from "./core/json-rpc-channel";
import {
  decideLivenessForceClose, LIVENESS_REPROBE_DELAY_MS, probeGatewayLiveness,
} from "./core/gateway-liveness-policy";
import { eventReplayEpoch, ownerKey, SessionBindings, type SessionOwner } from "./session-bindings";
import { normalizeCanonicalResult } from "./session-actions";
import {
  byteLength, makeHello, MAX_REPLAY_FRAMES, recoverSession, resumeResult, sequence,
  type Cursor, type Frame, type ReadHistory,
} from "./recovery";

const MAX_IDLE_WANTED = 64;

export function endsTurn(type: unknown) {
  return type === "message.complete" || type === "turn.failed" || type === "error";
}

export interface WantedSession extends Cursor {
  working?: boolean;
  needsSnapshot?: boolean;
}
export type WantedSessions = Map<string, WantedSession>;
export interface Question {
  id: string;
  method: string;
  params: Frame;
}
export interface SessionLink {
  send: (text: string) => void | Promise<void>;
  event: (frame: Frame) => void;
  ready: (folded: boolean) => void;
  restored: (owner: SessionOwner, result: Frame) => void;
  failed: (owner: SessionOwner, error: unknown) => void;
  request: (request: Question, owner?: SessionOwner) => boolean;
  redial: (error: Error) => void;
  rest?: ReadHistory;
  ambiguous?: (sessionId: string) => boolean;
  active?: (owner: SessionOwner) => boolean;
  replayEndedTurn?: () => void;
  clientIdentity?: () => { name: string; version?: string | null; kind?: string | null } | null;
}
interface Barrier {
  cursor: WantedSession;
  held: Frame[];
  overflow: boolean;
  bytes: number;
  promise?: Promise<Frame>;
}

function questions(snapshot: Frame): Question[] {
  if (!Array.isArray(snapshot.open_requests)) return [];
  return snapshot.open_requests.filter((q): q is Question =>
    typeof q?.id === "string" && typeof q.method === "string" && !!q.params);
}

function requestKey(owner: SessionOwner, id: string) {
  return JSON.stringify([ownerKey(owner), id]);
}

// One engine instance owns exactly one socket generation. Only the desired
// subscriptions and last committed cursors survive a new generation.
export class CanonicalSessionEngine {
  private readonly channel: JsonRpcRequestChannel;
  private readonly flights = new Map<string, Barrier>();
  private readonly pending = new Map<string, Question>();
  private readonly scoped = new Map<string, Map<string, Question>>();
  private readonly fromHello = new Set<string>();
  private readonly open = new Map<string, { owner: SessionOwner; question: Question }>();
  private readonly cancelled = new Set<string>();
  private readonly gaps = new Map<string, { count: number; at: number; timer?: ReturnType<typeof setTimeout> }>();
  private readonly resolving = new Set<string>();
  private readonly hello = new Map<string, string>();
  private retired = false;
  private ready = false;
  private readyTimer?: ReturnType<typeof setTimeout>;
  private legacyFallback = false;
  private probing = false;
  private failures = 0;
  private reprobe?: ReturnType<typeof setTimeout>;
  private writeTail?: Promise<void>;
  private dispatch?: () => void;
  private readonly capabilityIds = new Set<string>();
  private readonly replyListeners = new Map<string, (result: unknown) => void>();
  private nextId = 0;
  private late = new EventTarget();
  serverRequestsSupported: boolean | null = null;

  constructor(
    readonly bindings: SessionBindings,
    readonly wanted: WantedSessions,
    private readonly link: SessionLink,
  ) {
    for (const cursor of wanted.values()) this.barrier(cursor);
    this.channel = new JsonRpcRequestChannel({
      createRequestId: () => "w" + ++this.nextId,
      onEvent: event => this.ingest(event as unknown as Frame),
      ...(link.clientIdentity ? { clientIdentity: link.clientIdentity } : {}),
      helloHandshake: {
        params: () => {
          const cursors = [...wanted.values()].filter(c => !link.ambiguous?.(c.owner.session_id));
          const params = makeHello(cursors);
          for (const c of cursors) {
            if (Object.hasOwn(params.watermarks!, c.owner.session_id)) this.hello.set(c.owner.session_id, ownerKey(c.owner));
          }
          return { ...params };
        },
        timeoutMs: 10_000,
        onResult: answer => this.start(true, answer),
        onUnsupported: () => queueMicrotask(() => this.start(false)),
      },
    });
    this.channel.onRequest(request => this.question(request));
    this.channel.attach({ send: text => this.write(text) });
    // Some legacy dashboard peers never emit gateway.ready.
    this.readyTimer = setTimeout(() => {
      this.legacyFallback = true;
      void this.channel.request("client.capabilities", { server_requests: true }).catch(() => {});
      this.start(false);
    }, 1500);
  }

  private write(text: string) {
    if (this.retired) throw new Error("WebSocket closed");
    if (text.includes('"client.capabilities"') && text.includes('"server_requests"')) {
      this.capabilityIds.add(JSON.parse(text).id);
    }
    // Native links queue IPC sends internally. Promise-based adapters also
    // serialize here, and a rejected write retires the entire pending map.
    const dispatch = this.dispatch;
    this.dispatch = undefined;
    const write = () => {
      if (this.retired) return;
      const sent = this.link.send(text);
      dispatch?.();
      return sent;
    };
    const sent = this.writeTail ? this.writeTail.then(write) : write();
    if (sent) {
      const tail = Promise.resolve(sent).catch(error => {
        if (this.retired) return;
        this.detach(new Error("unknown_delivery"));
        this.link.redial(error);
      });
      this.writeTail = tail;
      void tail.then(() => { if (this.writeTail === tail) this.writeTail = undefined; });
    }
  }

  handleFrame(text: string) {
    if (this.retired) return;
    if (text.length > 16 * 1024 * 1024 ||
        (text.length > 4 * 1024 * 1024 && new TextEncoder().encode(text).length > 16 * 1024 * 1024)) {
      this.invalidateAll();
      this.link.redial(new Error("Oversize gateway frame"));
      return;
    }
    // Core's channel starts its handshake before invoking onEvent. Once
    // the legacy timer has started recovery, a late ready is metadata only.
    if (this.legacyFallback && text.includes('"gateway.ready"')) {
      const late = JSON.parse(text);
      if (late?.method === "event" && late.id == null && late.params?.type === "gateway.ready") {
        this.legacyFallback = false;
        this.link.event(late.params);
        return;
      }
    }
    const frame = this.channel.handleFrame(text);
    if (!frame) throw new Error("Malformed gateway frame");
    if (frame.id != null && !frame.method) {
      const id = String(frame.id);
      if (this.capabilityIds.delete(id)) this.serverRequestsSupported = !frame.error;
      const onReply = this.replyListeners.get(id);
      if (onReply) {
        this.replyListeners.delete(id);
        if (!frame.error && "result" in frame) onReply(frame.result);
      }
      if (!frame.error && "result" in frame) this.late.dispatchEvent(new Event(id));
    }
  }

  private start(folded: boolean, answer?: HelloHandshakeResult) {
    if (this.retired || this.ready) return;
    clearTimeout(this.readyTimer);
    this.ready = true;
    if (folded) {
      this.bindings.noteHello();
      this.serverRequestsSupported = true;
    }
    const windows = new Map<string, Frame>();
    for (const replay of Array.isArray(answer?.per_session_replay) ? answer.per_session_replay : []) {
      const key = this.hello.get(replay?.session_id);
      if (key) windows.set(key, replay);
    }
    for (const q of questions({ open_requests: answer?.open_requests })) {
      if (!this.cancelled.has(q.id) && !this.pending.has(q.id)) {
        this.pending.set(q.id, q);
        this.fromHello.add(q.id);
      }
    }
    // Install all barriers before opening the link to consumers. Bound the
    // reconnect fan-out so 256+ wanted sessions cannot fill the IPC queue.
    const queue = [...this.wanted.values()];
    for (const cursor of queue) this.barrier(cursor);
    const worker = async () => {
      while (queue.length && !this.retired) {
        const cursor = queue.shift()!;
        const key = ownerKey(cursor.owner);
        if (!this.flights.has(key)) continue;
        await this.resume(cursor.owner, { window: windows.get(key), automatic: true }).catch(() => {});
      }
    };
    for (let i = 0; i < 6 && queue.length; i++) void worker();
    this.link.ready(folded);
    this.flushQuestions();
  }

  private barrier(cursor: WantedSession): Barrier {
    const key = ownerKey(cursor.owner);
    const current = this.flights.get(key);
    if (current) return current;
    const barrier: Barrier = { cursor, held: [], overflow: false, bytes: 0 };
    this.flights.set(key, barrier);
    return barrier;
  }

  request<T>(method: string, params: Frame, timeout?: number,
    observer?: {
      beforeSend(): void;
      onDispatched(): void;
      onReply?: (result: unknown) => void;
      lateReceipt?: { signal: AbortSignal; acknowledge(): void };
    }) {
    try {
      observer?.beforeSend();
    } catch (error) {
      if (error instanceof Error) Object.assign(error, { beforeDispatch: true });
      throw error;
    }
    this.dispatch = observer && (() => observer.onDispatched());
    const id = "w" + (this.nextId + 1);
    if (observer?.onReply) this.replyListeners.set(id, observer.onReply);
    const reply = this.channel.request<T>(method, params, timeout);
    this.dispatch = undefined;
    return reply.catch(error => {
      this.replyListeners.delete(id);
      if (error instanceof Error && error.message.startsWith("request timed out")) {
        const receipt = observer?.lateReceipt;
        if (receipt && !receipt.signal.aborted) {
          this.late.addEventListener(id, receipt.acknowledge, { once: true, signal: receipt.signal });
        }
        throw new Error("RPC timeout: " + method);
      }
      throw error;
    });
  }

  private owners(id: string) {
    return [...this.wanted.values()].filter(c => c.owner.session_id === id);
  }

  // This is also the eviction order. Keep active viewers, unresolved
  // questions and running sessions subscribed independently of the idle cap.
  private touch(cursor: WantedSession) {
    const key = ownerKey(cursor.owner);
    this.wanted.delete(key);
    this.wanted.set(key, cursor);
  }

  private trimIdle() {
    if (this.wanted.size <= MAX_IDLE_WANTED) return;
    const protectedKeys = new Set([...this.open.values()].map(entry => ownerKey(entry.owner)));
    const idle = [...this.wanted].filter(([key, c]) => {
      const { session_id, profile_id } = c.owner;
      return !c.working && !this.link.active?.(c.owner) && !this.flights.has(key) && !this.gaps.get(key)?.timer &&
        !protectedKeys.has(key) && !this.scoped.get(key)?.size &&
        !this.bindings.getSession(session_id, profile_id)?.prompts.size;
    });
    for (const [key, { owner }] of idle.slice(0, Math.max(0, idle.length - MAX_IDLE_WANTED))) {
      const { session_id, profile_id: profile } = owner;
      const subscription_id = this.bindings.getSession(session_id, profile)?.subscriptionId;
      this.wanted.delete(key);
      this.gaps.delete(key);
      this.scoped.delete(key);
      this.bindings.forget(session_id, profile);
      // No end_reason. Evict only this viewer's exact subscription.
      if (subscription_id) void this.channel.request("session.detach", { session_id, profile, subscription_id })
        .catch(() => {});
    }
  }

  adoptSnapshot(owner: SessionOwner, result: Frame) {
    this.remember(owner, result);
    for (const { owner: bound, question } of this.restoreQuestions(owner, result)) this.render(question, bound);
    this.flushQuestions(owner.session_id);
  }

  remember(owner: SessionOwner, result: Frame) {
    const key = ownerKey(owner);
    const cursor = this.wanted.get(key) ?? { owner, applied: 0 };
    if (typeof result.replay_epoch === "string") cursor.epoch = result.replay_epoch;
    if (typeof result.last_sequence === "number") cursor.applied = result.last_sequence;
    cursor.working = result.running === true || (Array.isArray(result.pending) &&
      result.pending.some(entry => entry?.status === "started" || entry?.status === "queued"));
    this.touch(cursor);
    if (!this.flights.has(key)) this.trimIdle();
  }

  resume(owner: SessionOwner, opts: {
    window?: Frame; automatic?: boolean; from?: number; epoch?: string; params?: Frame;
  } = {}): Promise<Frame> {
    const key = ownerKey(owner);
    const old = this.wanted.get(key);
    const cursor = old ?? { owner, applied: opts.from ?? 0, epoch: opts.epoch };
    this.wanted.set(key, cursor);
    const b = this.barrier(cursor);
    const retry = this.gaps.get(key);
    if (retry?.timer) {
      clearTimeout(retry.timer);
      retry.timer = undefined;
    }
    if (b.promise) return b.promise;
    const send = <T>(method: string, params: Frame) => this.channel.request<T>(method, params, 300_000);
    b.promise = recoverSession({
      send, cursor, replay: opts.window, held: b.held, rest: this.link.rest, params: opts.params,
      forceSnapshot: cursor.needsSnapshot, overflowed: () => b.overflow,
      resetOverflow: () => { b.held.length = 0; b.bytes = 0; b.overflow = false; },
      firstAttach: !old && opts.from === undefined,
    }).then(recovery => {
      if (this.retired || this.wanted.get(key) !== cursor) throw new Error("Stale session generation");
      const id = String(recovery.snapshot.session_id);
      const logical = { ...owner, session_id: id };
      const raw = this.bindings.reconcilePrompts(resumeResult(recovery), recovery.events);
      const result = normalizeCanonicalResult("session.resume", raw, {}) as Frame;
      if (id !== owner.session_id) {
        this.wanted.delete(key);
        this.bindings.forget(owner.session_id, owner.profile_id);
      }
      this.remember(logical, { ...recovery.snapshot, last_sequence: recovery.applied });
      this.bindings.noteSessionResult("session.resume", id, recovery.snapshot, owner.profile_id);
      const bound = this.wanted.get(ownerKey(logical))!;
      bound.needsSnapshot = false;
      for (const event of recovery.events) {
        if (Number(sequence(event)) > Number(recovery.snapshot.last_sequence)) {
          this.bindings.noteEvent(event);
          if (endsTurn(event.type)) bound.working = false;
          if (event.type === "message.start" || event.type === "message.delta") bound.working = true;
        }
        if (event.type === "request.cancel") this.cancel(event);
      }
      this.flights.delete(key);
      const render = this.restoreQuestions(logical, result);
      if (opts.automatic) this.link.restored(owner, result);
      for (const entry of render) this.render(entry.question, entry.owner);
      this.flushQuestions(id);
      if (recovery.events.some(event => endsTurn(event.type))) this.link.replayEndedTurn?.();
      for (const frame of b.held.slice(recovery.covered)) this.ingest(frame);
      this.trimIdle();
      return result;
    }).catch(error => {
      this.flights.delete(key);
      if (!this.retired && this.wanted.get(key) === cursor) {
        cursor.needsSnapshot = true;
        if (opts.automatic) this.link.failed(owner, error);
        this.trimIdle();
      }
      throw error;
    });
    return b.promise;
  }

  private recoverGap(cursor: WantedSession) {
    const { owner } = cursor;
    const key = ownerKey(owner);
    cursor.needsSnapshot = true;
    const now = Date.now();
    const prev = this.gaps.get(key);
    if (prev?.timer) return;
    const budget = prev && now - prev.at < 5_000 ? prev : { count: 0, at: now };
    this.gaps.set(key, budget);
    budget.at = now;
    this.link.event({ type: "session.replay_gap", session_id: owner.session_id,
      profile: owner.profile_id, payload: { replay_epoch: cursor.epoch } });
    const delay = [0, 250, 500][budget.count++];
    if (delay == null) {
      this.link.failed(owner, new Error("Repeated replay gaps"));
      return;
    }
    const recover = () => {
      budget.timer = undefined;
      if (!this.retired && this.wanted.get(key) === cursor) {
        void this.resume(owner, { automatic: true }).catch(() => {});
      }
    };
    if (delay) budget.timer = setTimeout(recover, delay);
    else recover();
  }

  // Recheck buffered frames after a late subscription binding. They still
  // pass the same owner, epoch, sequence and outstanding-barrier checks.
  ingest(frame: Frame) {
    if (this.retired) return;
    if (frame.type === "gateway.ready") {
      clearTimeout(this.readyTimer);
      this.link.event(frame);
      if ((frame.payload as Frame)?.resumed_handshake !== true) this.start(false);
      return;
    }
    const id = String(frame.session_id ?? "");
    if (frame.type === "request.cancel") {
      this.cancel(frame);
      if (sequence(frame) == null) {
        this.link.event(frame);
        return;
      }
    }
    const owners = id ? this.owners(id) : [];
    if (!owners.length) {
      if (this.bindings.noteEvent(frame)) this.link.event(frame);
      return;
    }
    const epoch = eventReplayEpoch(frame);
    const matches = owners.filter(c => (!frame.profile || frame.profile === c.owner.profile_id) &&
      (!epoch || c.epoch === epoch) && (!frame.subscription_id ||
        this.bindings.getSession(id, c.owner.profile_id)?.subscriptionId === frame.subscription_id));
    let selected = matches.length ? matches : owners.filter(c => !frame.profile || c.owner.profile_id === frame.profile);
    if (owners.length > 1 && !matches.length && !frame.profile && !frame.subscription_id &&
        frame.type !== "session.replay_gap") {
      // A sibling may already be sending on its rotated epoch. Its scoped
      // resume will prove which barrier owns the frame. Leave healthy peers alone.
      selected = owners.filter(c => this.flights.has(ownerKey(c.owner)) && (!c.epoch || c.needsSnapshot));
    }
    if (!matches.length && frame.subscription_id) {
      const subscribed = owners.find(c => this.bindings.getSession(id, c.owner.profile_id)?.subscriptionId === frame.subscription_id);
      if (subscribed && !this.flights.has(ownerKey(subscribed.owner)) && (!frame.profile || frame.profile === subscribed.owner.profile_id)) {
        this.recoverGap(subscribed);
        return;
      }
      // A new subscription can start sending before the resume receipt.
      selected = selected.filter(c => this.flights.has(ownerKey(c.owner)) &&
        (subscribed ? c === subscribed : !c.epoch || c.epoch === epoch || c.needsSnapshot));
      if (!selected.length) {
        this.bindings.noteEvent(frame);
        return;
      }
    }
    for (const cursor of selected) {
      const { owner } = cursor;
      const b = this.flights.get(ownerKey(owner));
      if (b) {
        if (b.held.length < MAX_REPLAY_FRAMES && (b.bytes += byteLength(frame)) <= 8 * 1024 * 1024) b.held.push(frame);
        else b.overflow = true;
        continue;
      }
      const seq = sequence(frame);
      const gap = frame.type === "session.replay_gap";
      if (cursor.needsSnapshot || gap || (cursor.epoch && (epoch !== cursor.epoch || matches.length !== 1 ||
          seq == null || seq > cursor.applied + 1))) {
        this.recoverGap(cursor);
        continue;
      }
      if (seq != null && seq <= cursor.applied) continue;
      if (!this.bindings.noteEvent(frame)) continue;
      this.link.event(frame);
      if (seq != null) cursor.applied = seq;
      if (frame.type === "message.start" || frame.type === "message.delta") cursor.working = true;
      this.touch(cursor);
      if (endsTurn(frame.type)) {
        cursor.working = false;
        this.trimIdle();
      }
    }
  }

  private question(request: ServerRequest) {
    // The channel calls the handler before resolving a response. Replay
    // entries acquire their owner from the enclosing scoped resume below.
    if (request.replayed) return true;
    const { id, params, method } = request;
    if (this.cancelled.has(id)) return true;
    if (this.pending.size >= MAX_REPLAY_FRAMES) return false;
    this.fromHello.delete(id);
    this.pending.set(id, { id, params, method });
    this.flushQuestions(params.session_id);
    return true;
  }

  private cancel(frame: Frame) {
    const id = (frame.payload as Frame)?.id;
    if (typeof id !== "string") return;
    if (this.cancelled.size >= MAX_REPLAY_FRAMES) this.cancelled.delete(this.cancelled.values().next().value!);
    this.cancelled.add(id);
    this.pending.delete(id);
    this.fromHello.delete(id);
    for (const entries of this.scoped.values()) entries.delete(id);
    for (const [key, entry] of this.open) if (entry.question.id === id) this.open.delete(key);
  }

  private restoreQuestions(owner: SessionOwner, result: Frame) {
    const entries = questions(result).filter(q => !this.cancelled.has(q.id) &&
      (!q.params.session_id || q.params.session_id === owner.session_id));
    const ids = new Set(entries.map(q => q.id));
    for (const [key, entry] of this.open) {
      if (ownerKey(entry.owner) === ownerKey(owner) && !ids.has(entry.question.id)) {
        this.open.delete(key);
        this.link.event({ type: "request.cancel", session_id: owner.session_id, profile: owner.profile_id,
          payload: { id: entry.question.id, method: entry.question.method } });
      }
    }
    // Keep scoped proof separate from the unscoped hello union. Wait for
    // *all* owners before returning cards to either the reducer or the handler.
    const key = ownerKey(owner);
    const candidates = this.owners(owner.session_id);
    this.scoped.set(key, new Map(entries.map(q => [q.id, q])));
    result.open_requests = [];
    if (candidates.some(c => this.flights.has(ownerKey(c.owner)) || c.needsSnapshot)) return [];
    const claims = new Map<string, { owner: SessionOwner; question: Question } | null>();
    for (const c of candidates) {
      for (const question of this.scoped.get(ownerKey(c.owner))?.values() ?? []) {
        claims.set(question.id, claims.has(question.id) ? null : { owner: c.owner, question });
      }
    }
    for (const [id, q] of this.pending) {
      if (q.params.session_id !== owner.session_id) continue;
      if (claims.has(id) || this.fromHello.has(id)) {
        this.pending.delete(id);
        this.fromHello.delete(id);
      }
    }
    const verified = [...claims.values()].filter(entry => entry !== null);
    result.open_requests = verified.filter(e => ownerKey(e.owner) === key).map(e => e.question);
    return verified;
  }

  private render(question: Question, owner?: SessionOwner) {
    if (owner) {
      const key = requestKey(owner, question.id);
      if (this.open.has(key)) return;
      this.open.set(key, { owner, question });
    }
    if (!this.link.request(question, owner)) {
      this.write(JSON.stringify({ jsonrpc: "2.0", id: question.id,
        error: { code: -32601, message: "Unsupported request " + question.method } }));
    }
  }

  private flushQuestions(sessionId?: string) {
    if (this.retired || !this.ready) return;
    for (const [id, question] of this.pending) {
      const sid = String(question.params.session_id ?? "");
      if (sessionId && sessionId !== sid) continue;
      const candidates = this.owners(sid);
      if (candidates.some(c => this.flights.has(ownerKey(c.owner)) || c.needsSnapshot)) continue;
      this.pending.delete(id);
      if (this.cancelled.has(id)) continue;
      if (candidates.length < 2 && !this.link.ambiguous?.(sid)) {
        this.render(question, candidates[0]?.owner);
      } else if (!this.resolving.has(id) && ![...this.open.values()].some(e => e.question.id === id)) {
        this.resolving.add(id);
        // srq-* has no profile or replay epoch. Only a scoped open_requests
        // list is proof of ownership. Each lookup renews that subscription.
        void Promise.allSettled(candidates.map(c => this.resume(c.owner, { automatic: true })))
          .finally(() => this.resolving.delete(id));
      }
    }
  }

  assertAnswer(id: string, params: Frame) {
    const matches = [...this.open.values()].filter(e => e.question.id === id);
    if (this.cancelled.has(id) || this.pending.has(id) || this.resolving.has(id) ||
        matches.length > 1 || (!matches.length && this.bindings.isCanonicalGateway)) {
      throw new Error("Server request is no longer available");
    }
    const owner = matches[0]?.owner;
    if (owner && (this.owners(owner.session_id).some(c => this.flights.has(ownerKey(c.owner)) || c.needsSnapshot) ||
        [...this.scoped.values()].filter(set => set.has(id)).length > 1 ||
        (params.profile && owner.profile_id !== params.profile) ||
        (params.session_id && owner.session_id !== params.session_id))) throw new Error("Server request owner mismatch");
    return owner;
  }

  respond(id: string, result: Frame, params: Frame) {
    const owner = this.assertAnswer(id, params);
    this.write(JSON.stringify({ jsonrpc: "2.0", id, result }));
    if (owner) {
      this.open.delete(requestKey(owner, id));
      this.scoped.get(ownerKey(owner))?.delete(id);
    }
    this.cancelled.add(id);
  }

  async probe() {
    if (this.retired || this.probing || this.reprobe) return;
    this.probing = true;
    try {
      await probeGatewayLiveness(this.channel);
      this.failures = 0;
    } catch (error) {
      if (this.retired) return;
      if (error instanceof JsonRpcGatewayError && error.code === -32601) {
        this.failures = 0;
        return;
      }
      const decision = decideLivenessForceClose({
        workingSessionCount: [...this.wanted.values()].filter(c => c.working).length,
        consecutiveFailures: ++this.failures,
      });
      if (decision.close) this.link.redial(new Error(decision.reason));
      else this.reprobe = setTimeout(() => {
        this.reprobe = undefined;
        void this.probe();
      }, LIVENESS_REPROBE_DELAY_MS);
    } finally {
      this.probing = false;
    }
  }

  invalidateAll() {
    for (const c of this.wanted.values()) c.needsSnapshot = true;
  }

  detach(error: Error) {
    this.retired = true;
    clearTimeout(this.reprobe);
    clearTimeout(this.readyTimer);
    this.channel.detach(error);
    for (const gap of this.gaps.values()) clearTimeout(gap.timer);
    this.flights.clear();
    this.pending.clear();
    this.scoped.clear();
    this.open.clear();
    this.replyListeners.clear();
  }
}
