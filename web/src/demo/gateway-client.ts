import type { GatewayEvent, HermesMessagePart, HermesUIMessage } from "@hermes/protocol";
import type { Operation, SessionOwner } from "@hermes/gateway-client";
import type {
  ConnectionState,
  GatewayClientLike,
  GatewayRequestOptions,
} from "@/lib/gateway-client-types";
import { DEMO_WORKSPACE_ROOT } from "./fixtures/media";
import type { DemoSessionRecord } from "./fixtures/sessions";
import { buildSimulatedReplyPlan } from "./gateway-reply-planner";
import type { DemoStore } from "./store";

const DEMO_REPLAY_EPOCH = "demo-epoch-1";

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export class DemoGatewayClient implements GatewayClientLike {
  private _state: ConnectionState = "open";
  private readonly stateListeners = new Set<(state: ConnectionState) => void>();
  private readonly typedListeners = new Map<string, Set<(ev: GatewayEvent) => void>>();
  private readonly anyListeners = new Set<(ev: GatewayEvent) => void>();
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private readonly receipts = new Set<string>();
  private readonly sessionProfiles = new Map<string, string>();
  private seq = 100;
  private disposed = false;

  readonly socketOpen = true;
  readonly isAuthSuspended = false;
  readonly replayEpoch = DEMO_REPLAY_EPOCH;
  readonly isCanonicalGateway = true;
  readonly supportsRouteGuard = true;
  readonly describeState = "resolved" as const;
  readonly confirmedWithoutRouteGuard = false;
  readonly pausedDeliveries = [];

  constructor(private readonly store: DemoStore) {
    for (const [id, rec] of store.sessions.entries()) {
      this.sessionProfiles.set(id, rec.summary.profile ?? "default");
    }
  }

  get state(): ConnectionState {
    return this._state;
  }

  hasCapability(): boolean {
    return true;
  }

  resolveEventProfile(sessionId: string): string | undefined {
    return this.sessionProfiles.get(sessionId) ?? this.store.sessions.get(sessionId)?.summary.profile ?? "default";
  }

  hasSubmissionReceipt(id: string, profile: string, submission: string): boolean {
    return this.receipts.has(`${profile}:${id}:${submission}`);
  }

  hasWantedSession(): boolean {
    return false;
  }

  setActiveSessionResolver(): void {}
  hasAmbiguousProfile(): boolean {
    return false;
  }
  invalidateSessionReplay(): void {}
  isForeignEventForProfile(): boolean {
    return false;
  }
  clearModelConfirmToken(): void {}

  async connect(): Promise<void> {
    this._state = "open";
  }

  enableAutoReconnect(): void {}
  disableAutoReconnect(): void {}
  forceReconnect(): void {}

  close(): void {
    this.disposed = true;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    this.stateListeners.clear();
    this.typedListeners.clear();
    this.anyListeners.clear();
    this._state = "closed";
  }

  on(type: string, cb: (ev: GatewayEvent) => void): () => void {
    let set = this.typedListeners.get(type);
    if (!set) {
      set = new Set();
      this.typedListeners.set(type, set);
    }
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

  private emit(ev: GatewayEvent): void {
    if (this.disposed) return;
    this.typedListeners.get(ev.type)?.forEach((cb) => cb(ev));
    this.anyListeners.forEach((cb) => cb(ev));
  }

  private schedule(ms: number, fn: () => void): void {
    if (this.disposed) return;
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      if (!this.disposed) fn();
    }, ms);
    this.timers.add(timer);
  }

  private ensureSession(sessionId: string, profile: string): DemoSessionRecord {
    const existing = this.store.sessions.get(sessionId);
    if (existing) {
      this.sessionProfiles.set(sessionId, existing.summary.profile ?? profile);
      return existing;
    }
    const nowSec = Math.floor(Date.now() / 1000);
    const created: DemoSessionRecord = {
      summary: {
        id: sessionId,
        parent_session_id: null,
        source: "gui",
        user_id: "demo-user",
        model: this.store.modelInfo.model,
        provider: this.store.modelInfo.provider,
        title: null,
        preview: "",
        cwd: DEMO_WORKSPACE_ROOT,
        started_at: nowSec,
        ended_at: null,
        last_activity_at: nowSec,
        last_active: nowSec,
        end_reason: null,
        message_count: 0,
        tool_call_count: 0,
        input_tokens: 0,
        output_tokens: 0,
        estimated_cost_usd: 0,
        is_active: false,
        profile,
        session_surface_mode: "local",
      },
      route: {
        model: this.store.modelInfo.model,
        provider: this.store.modelInfo.provider,
        provider_label: "DeepSeek",
        api_mode: "chat_completions",
        source: "profile_default",
        revision: 1,
        token: "demo-route-ds-v1",
        pending: null,
        conflict: null,
      },
      messages: [],
      uiMessages: [],
    };
    this.store.sessions.set(sessionId, created);
    this.sessionProfiles.set(sessionId, profile);
    return created;
  }

  private runSimulatedTurn(
    sessionId: string,
    profile: string,
    text: string,
    submissionId: string,
  ): Record<string, unknown> {
    const record = this.ensureSession(sessionId, profile);
    const turnId = this.store.nextId("demo-turn");
    const admissionId = this.store.nextId("demo-adm");
    const messageId = this.store.nextId("demo-msg");
    const toolId = this.store.nextId("demo-tc");
    const subId = `demo-sub-${sessionId}`;
    this.receipts.add(`${profile}:${sessionId}:${submissionId}`);

    const cleanPrompt = text.trim() || "演示对话";
    if (!record.summary.title) {
      record.summary.title = cleanPrompt.slice(0, 28);
    }

    const plan = buildSimulatedReplyPlan(cleanPrompt);
    const baseMeta = {
      session_id: sessionId,
      profile,
      replay_epoch: DEMO_REPLAY_EPOCH,
      subscription_id: subId,
      turn_id: turnId,
      admission_id: admissionId,
      client_message_id: submissionId,
      message_id: messageId,
    };

    const nextSeq = () => ++this.seq;
    const startedAt = Date.now();

    this.schedule(15, () => {
      this.emit({
        ...baseMeta,
        type: "message.start",
        seq: nextSeq(),
        session_seq: this.seq,
        payload: {
          executed_route: { model: record.route.model, provider: record.route.provider },
          route: record.route,
        },
      } as GatewayEvent);
    });

    this.schedule(30, () => {
      this.emit({
        ...baseMeta,
        type: "reasoning.delta",
        seq: nextSeq(),
        session_seq: this.seq,
        payload: { text: plan.reasoning },
      } as GatewayEvent);
    });

    this.schedule(45, () => {
      this.emit({
        ...baseMeta,
        type: "tool.start",
        seq: nextSeq(),
        session_seq: this.seq,
        payload: { tool_id: toolId, name: plan.toolName, context: plan.toolContext },
      } as GatewayEvent);
    });

    this.schedule(70, () => {
      this.emit({
        ...baseMeta,
        type: "tool.complete",
        seq: nextSeq(),
        session_seq: this.seq,
        payload: {
          tool_id: toolId,
          name: plan.toolName,
          summary: plan.toolSummary,
          duration_s: 0.24,
        },
      } as GatewayEvent);
    });

    plan.chunks.forEach((chunk, index) => {
      this.schedule(90 + index * 25, () => {
        this.emit({
          ...baseMeta,
          type: "message.delta",
          seq: nextSeq(),
          session_seq: this.seq,
          payload: { text: chunk },
        } as GatewayEvent);
      });
    });

    const fullText = plan.chunks.join("");
    const finishDelay = 90 + plan.chunks.length * 25 + 20;
    this.schedule(finishDelay, () => {
      const completedAt = Date.now();
      const userPersistedId = record.messages.length + 1;
      const assistantPersistedId = userPersistedId + 1;

      const userUi: HermesUIMessage = {
        id: `demo-u-${userPersistedId}-${startedAt}`,
        sessionId,
        role: "user",
        createdAt: startedAt,
        status: "complete",
        parts: [{ type: "text", text: cleanPrompt }],
        metadata: { persistedId: userPersistedId, clientMessageId: submissionId },
      };

      const assistantParts: HermesMessagePart[] = [
        { type: "reasoning", text: plan.reasoning },
        {
          type: "tool",
          toolCallId: toolId,
          name: plan.toolName,
          state: "done",
          preview: plan.toolSummary,
          startedAt,
          completedAt,
        },
      ];
      if (plan.imageUrl) {
        assistantParts.push({
          type: "image",
          url: plan.imageUrl,
          alt: "演示生成封面图",
          name: "demo-cover.png",
          mimeType: "image/png",
        });
      }
      assistantParts.push({ type: "text", text: fullText });

      const assistantUi: HermesUIMessage = {
        id: messageId,
        sessionId,
        role: "assistant",
        createdAt: completedAt,
        status: "complete",
        parts: assistantParts,
        metadata: {
          persistedId: assistantPersistedId,
          messageId,
          gatewayTurnId: turnId,
          clientMessageId: submissionId,
          model: record.route.model,
          finishReason: "stop",
          executedRoute: { model: record.route.model, provider: record.route.provider },
          usage: {
            tokensInput: 1_240,
            tokensOutput: 360,
            tokensTotal: 1_600,
            cacheRead: 780,
            apiCalls: 1,
            contextUsed: 4_800,
            contextMax: 128_000,
            contextPercent: 4,
          },
          timing: { ttftMs: 90, durationMs: completedAt - startedAt, startedAt, completedAt },
        },
      };

      record.uiMessages.push(userUi, assistantUi);
      record.messages.push(
        {
          id: userPersistedId,
          session_id: sessionId,
          role: "user",
          content: cleanPrompt,
          timestamp: Math.floor(startedAt / 1000),
          active: 1,
          compacted: 0,
        },
        {
          id: assistantPersistedId,
          session_id: sessionId,
          role: "assistant",
          content: fullText,
          ...(plan.imageUrl ? { images: [{ url: plan.imageUrl, alt: "演示生成封面图", mimeType: "image/png" }] } : {}),
          timestamp: Math.floor(completedAt / 1000),
          finish_reason: "stop",
          active: 1,
          compacted: 0,
        },
      );
      record.summary.message_count = record.messages.length;
      record.summary.preview = fullText.slice(0, 80);
      record.summary.last_active = Math.floor(completedAt / 1000);
      record.summary.last_activity_at = record.summary.last_active;

      this.emit({
        ...baseMeta,
        type: "message.complete",
        seq: nextSeq(),
        session_seq: this.seq,
        payload: {
          text: fullText,
          reasoning: plan.reasoning,
          executed_route: { model: record.route.model, provider: record.route.provider },
          usage: {
            model: record.route.model,
            input: 1_240,
            output: 360,
            total: 1_600,
            cache_read: 780,
            calls: 1,
            context_used: 4_800,
            context_max: 128_000,
            context_percent: 4,
            finish_reason: "stop",
          },
          status: "completed",
        },
      } as GatewayEvent);
    });

    return {
      status: "started",
      session_id: sessionId,
      turn_id: turnId,
      admission_id: admissionId,
      client_message_id: submissionId,
      message_id: messageId,
    };
  }

  async submitOperation(
    operation: Operation,
    options?: GatewayRequestOptions | number,
  ): Promise<Record<string, unknown>> {
    if (typeof options === "object") {
      options.dispatch?.beforeSend();
      options.dispatch?.onDispatched();
    }
    const owner = operation.owner as SessionOwner;
    const payload = (operation.frozen_payload ?? {}) as Record<string, unknown>;
    if (operation.op === "submit" || operation.op === "edit" || operation.op === "regenerate") {
      const submissionId =
        String(payload.client_message_id ?? operation.submission_id ?? this.store.nextId("sub"));
      const text = String(payload.text ?? payload.message ?? "");
      const reply = this.runSimulatedTurn(
        owner.session_id,
        owner.profile_id || "default",
        text,
        submissionId,
      );
      if (typeof options === "object") options.dispatch?.onReply?.(reply);
      return reply;
    }
    const ok = { ok: true, session_id: owner.session_id };
    if (typeof options === "object") options.dispatch?.onReply?.(ok);
    return ok;
  }

  async request<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    options?: GatewayRequestOptions | number,
  ): Promise<T> {
    if (typeof options === "object") {
      options.dispatch?.beforeSend();
      options.dispatch?.onDispatched();
    }
    const result = this.handleRpc(method, params);
    if (typeof options === "object") options.dispatch?.onReply?.(result);
    return result as T;
  }

  private handleRpc(method: string, params: Record<string, unknown>): unknown {
    // Profiles / Agents roster
    if (method === "profiles.list") {
      return { profiles: clone(this.store.roster) };
    }
    if (method === "profiles.configure") {
      const name = String(params.name ?? "");
      const row = this.store.roster.find((r) => r.name === name);
      if (row) {
        if (typeof params.description === "string") {
          row.description = params.description;
          const prof = this.store.profiles.find((p) => p.name === name);
          if (prof) prof.description = params.description;
        }
        if (params.ui_meta && typeof params.ui_meta === "object") {
          row.ui_meta = { ...(row.ui_meta ?? {}), ...(params.ui_meta as Record<string, unknown>) };
          for (const key of Object.keys(params.ui_meta as Record<string, unknown>)) {
            row.ui_meta_revisions[key] = (row.ui_meta_revisions[key] ?? 0) + 1;
          }
        }
      }
      return { applied: { ui_meta: true, description: true } };
    }
    if (method === "profiles.get_asset") return { found: false };
    if (method === "profiles.set_asset") return { ok: true };

    // Multi-agent Group Chat
    if (method === "groups.capabilities") {
      return {
        protocol_version: 2,
        driver: true,
        methods: [
          "groups.list", "groups.state", "groups.log", "groups.send",
          "groups.create", "groups.rename", "groups.context", "groups.members.update",
          "groups.stop", "groups.continue", "groups.disband",
        ],
        max_log_limit: 500,
        seatable_profiles: this.store.profiles.map((p) => p.name),
      };
    }
    if (method === "groups.list") {
      return { rooms: this.store.listGroupRooms(), next_offset: null };
    }
    if (method === "groups.create") {
      const roomId = this.store.nextId("demo-room");
      const nowSec = Math.floor(Date.now() / 1000);
      const memberProfiles = Array.isArray(params.members) ? params.members.map(String) : ["desktop-dev", "office-ops"];
      const members = memberProfiles.map((prof, idx) => {
        const rosterRow = this.store.roster.find((r) => r.name === prof);
        return {
          member_id: `m-${idx + 1}`,
          profile: prof,
          handle: prof,
          display_name: rosterRow?.display_name ?? prof,
        };
      });
      const room = {
        room_id: roomId,
        name: String(params.name || "新建演示群聊"),
        members,
        authority_gateway_id: "demo-gateway-v1",
        revision: 1,
        created_at: nowSec,
        updated_at: nowSec,
        latest_seq: 0,
      };
      this.store.groups.set(roomId, {
        room,
        context: {
          purpose: String(params.purpose || "演示模式多智能体协作房间"),
          notes: "",
          routing: "everyone",
          lead_member_id: members[0]?.member_id ?? "",
        },
        driver_status: {
          running: true,
          working: false,
          blocked: false,
          counts: {},
          pending_actions: [],
          member_activity: [],
        },
        events: [],
      });
      this.emit({ type: "groups.changed", payload: { room_ids: [roomId] } });
      return { room: clone(room) };
    }
    if (method === "groups.state") {
      const roomId = String(params.room_id ?? "");
      const state = this.store.groups.get(roomId);
      if (!state) throw new Error(`群聊 ${roomId} 不存在`);
      return {
        room: clone(state.room),
        driver_status: clone(state.driver_status),
        context: clone(state.context),
        change_events: true,
      };
    }
    if (method === "groups.log") {
      const roomId = String(params.room_id ?? "");
      const sinceSeq = typeof params.since_seq === "number" ? params.since_seq : 0;
      const state = this.store.groups.get(roomId);
      if (!state) return { events: [], cursor: sinceSeq, latest_seq: 0, has_more: false };
      const events = state.events.filter((e) => e.seq > sinceSeq);
      const latestSeq = state.room.latest_seq ?? state.events.length;
      return { events: clone(events), cursor: latestSeq, latest_seq: latestSeq, has_more: false };
    }
    if (method === "groups.send") {
      const roomId = String(params.room_id ?? "");
      const payload = (params.payload ?? {}) as Record<string, unknown>;
      const text = String(payload.text ?? "");
      const eventId = String(params.event_id ?? this.store.nextId("evt"));
      const threadId = String(payload.thread_id ?? eventId);
      const userEvent = this.store.appendGroupEvent(roomId, {
        event_id: eventId,
        kind: "message.user",
        actor: { kind: "user", id: "demo-user", display_name: "我" },
        authority_epoch: 1,
        payload: { thread_id: threadId, text },
        created_at: Math.floor(Date.now() / 1000),
      });
      const state = this.store.groups.get(roomId);
      if (state && state.room.members.length > 0) {
        const responder = state.room.members[0]!;
        this.schedule(180, () => {
          this.store.appendGroupEvent(roomId, {
            event_id: this.store.nextId("evt-demo-reply"),
            kind: "message.member",
            actor: {
              kind: "member",
              id: responder.member_id,
              profile: responder.profile,
              display_name: responder.display_name ?? responder.handle,
            },
            authority_epoch: 1,
            payload: {
              thread_id: threadId,
              member_id: responder.member_id,
              text: `收到（演示模拟接力）：已同步记录你的问题「${text.slice(0, 40)}」。正式模式中群内成员会按 @ 路由真正并行协同处理并产出成果。`,
            },
            created_at: Math.floor(Date.now() / 1000),
          });
          this.emit({ type: "groups.changed", payload: { room_ids: [roomId] } });
        });
      }
      return { event: userEvent, accepted: true, driver_started: true };
    }
    if (method === "groups.rename") {
      const roomId = String(params.room_id ?? "");
      const state = this.store.groups.get(roomId);
      if (state && typeof params.name === "string") {
        state.room.name = params.name;
        state.room.revision += 1;
      }
      return { room: state ? clone(state.room) : null };
    }
    if (method === "groups.context") {
      const roomId = String(params.room_id ?? "");
      const state = this.store.groups.get(roomId);
      if (state) {
        if (typeof params.purpose === "string") state.context.purpose = params.purpose;
        if (typeof params.notes === "string") state.context.notes = params.notes;
        if (typeof params.routing === "string") state.context.routing = params.routing as typeof state.context.routing;
      }
      return { context: state ? clone(state.context) : { purpose: "", notes: "", routing: "everyone", lead_member_id: "" } };
    }
    if (method === "groups.stop") return { cancelled: 0 };
    if (method === "groups.continue") return { continued: true };

    // Sessions
    if (method === "session.create") {
      const profile = String(params.profile || this.store.activeProfile || "default");
      const id = this.store.nextId("demo-chat");
      const rec = this.ensureSession(id, profile);
      if (typeof params.title === "string" && params.title.trim()) rec.summary.title = params.title.trim();
      return {
        session_id: id,
        stored_session_id: id,
        profile,
        message_count: 0,
        replay_epoch: DEMO_REPLAY_EPOCH,
        subscription_id: `demo-sub-${id}`,
        route: clone(rec.route),
        info: { model: rec.route.model, provider: rec.route.provider, route: clone(rec.route), session_surface_mode: "local" },
      };
    }
    if (method === "session.resume") {
      const sid = String(params.session_id ?? "demo-dev-feature");
      const existing = this.store.sessions.get(sid);
      const profile = String(params.profile || existing?.summary.profile || "default");
      const rec = this.ensureSession(sid, profile);
      return {
        session_id: sid,
        resumed: sid,
        profile: rec.summary.profile ?? profile,
        message_count: rec.messages.length,
        last_sequence: this.seq,
        replay_epoch: DEMO_REPLAY_EPOCH,
        subscription_id: `demo-sub-${sid}`,
        messages_omitted: true,
        yolo: false,
        session_surface_mode: rec.summary.session_surface_mode ?? "local",
        active_turn: null,
        route: clone(rec.route),
        info: {
          model: rec.route.model,
          provider: rec.route.provider,
          yolo: false,
          route: clone(rec.route),
          session_surface_mode: rec.summary.session_surface_mode ?? "local",
        },
      };
    }
    if (method === "prompt.submit") {
      const sid = String(params.session_id ?? "demo-dev-feature");
      const profile = String(params.profile || this.sessionProfiles.get(sid) || "default");
      const subId = String(params.client_message_id ?? this.store.nextId("sub"));
      return this.runSimulatedTurn(sid, profile, String(params.text ?? ""), subId);
    }
    if (method === "session.title") {
      const sid = String(params.session_id ?? "");
      const title = String(params.title ?? "");
      const rec = this.store.sessions.get(sid);
      if (rec && title) rec.summary.title = title;
      return { title };
    }
    if (method === "session.usage") {
      const sid = String(params.session_id ?? "");
      const rec = this.store.sessions.get(sid);
      const input = rec?.summary.input_tokens ?? 2_400;
      const output = rec?.summary.output_tokens ?? 820;
      return {
        model: rec?.route.model ?? this.store.modelInfo.model,
        provider: rec?.route.provider ?? this.store.modelInfo.provider,
        route: rec ? clone(rec.route) : undefined,
        input,
        output,
        cache_read: rec?.summary.cache_read_tokens ?? 1_600,
        total: input + output,
        calls: rec?.summary.api_call_count ?? 3,
        context_used: Math.min(24_000, input + output + 3_200),
        context_max: 128_000,
        context_percent: 14,
        compressions: 0,
        cost_usd: rec?.summary.estimated_cost_usd ?? 0.01,
      };
    }
    if (method === "session.active_list") return { sessions: [] };
    if (method === "session.context_inventory") {
      return {
        status: "ready",
        groups: [
          { id: "system", tokens: 2_840, items: [{ id: "soul", kind: "system", name: "SOUL.md 与系统提示", tokens: 1_240, has_text: false }, { id: "memory", kind: "memory", name: "MEMORY.md 与 USER.md", tokens: 1_600, has_text: false }] },
          { id: "tools", tokens: 4_120, items: [{ id: "mcp", kind: "tool", name: "已启用工具与 MCP", tokens: 4_120, has_text: false }] },
          { id: "history", tokens: 7_420, items: [{ id: "msgs", kind: "history", name: "当前对话历史", tokens: 7_420, has_text: false }] },
        ],
        deferred: [],
        estimated_total: 14_380,
        context_max: 128_000,
        context_percent: 11,
        context_used: 14_380,
        context_estimated: true,
        model: this.store.modelInfo.model,
      };
    }
    if (method === "session.context_breakdown") {
      return {
        categories: [
          { id: "system", tokens: 2_840 },
          { id: "tools", tokens: 4_120 },
          { id: "history", tokens: 7_420 },
        ],
        estimated_total: 14_380,
        context_max: 128_000,
        context_percent: 11,
        context_used: 14_380,
        context_estimated: true,
        model: this.store.modelInfo.model,
      };
    }
    if (method === "model.options") return clone(this.store.modelOptions);
    if (method === "commands.catalog") {
      return {
        pairs: [["/help", "查看演示快捷说明"], ["/clear", "新建演示对话"], ["/compact", "压缩上下文"]],
        sub: {},
        canon: {},
        commands: {},
        categories: [{ name: "常用指令", commands: [["/help", "查看演示快捷说明"]] }],
        skills: {},
        skill_count: this.store.skills.length,
        warning: "",
        plugin_discovery_error: "",
        plugin_commands: {},
        plugin_busy_commands: [],
        retired: {},
      };
    }
    if (method === "complete.slash") return { items: [], replace_from: 0 };
    if (method === "config.get") {
      return { cwd: DEMO_WORKSPACE_ROOT, value: "0", model: this.store.modelInfo.model };
    }
    if (method === "config.set") {
      return { status: "ok", key: String(params.key ?? ""), value: String(params.value ?? ""), scope: "session" };
    }
    if (method === "reload.mcp" || method === "reload.env") {
      return { status: "ok", message: "演示模式已在内存中刷新配置" };
    }
    if (method === "rollback.list") return { checkpoints: [] };
    if (method === "approval.save_rule") return { status: "saved", pattern_keys: [] };
    if (method === "session.cwd.set" || method === "session.workspace.move") {
      const sid = String(params.session_id ?? "");
      const cwd = String(params.cwd ?? DEMO_WORKSPACE_ROOT);
      const rec = this.store.sessions.get(sid);
      if (rec) rec.summary.cwd = cwd;
      return { cwd, branch: "feat/shortcut-export-redact" };
    }

    return { ok: true };
  }
}
