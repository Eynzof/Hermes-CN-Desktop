/**
 * Canonical `hermes-gateway-v1` Session Authority protocol adapter.
 *
 * Legacy standalone `hermes dashboard` (`tui_gateway`) and canonical Gateway
 * (`gateway/session_controls.py::AuthorityConnection`) share the `/api/ws`
 * JSON-RPC transport, but canonical Session Authority enforces strict Pydantic
 * schemas (`extra="forbid"`) and blocks legacy `session.*`/`prompt.*` fallbacks:
 *
 * - `prompt.submit`: requires `submission_id` (forbids `client_message_id` and `images`,
 *   uses `attachments: [{ path, mime }]`).
 * - `session.create`: uses `reasoning` (not `reasoning_effort`) and `source: "gui"`
 *   (not `"desktop"`).
 * - `session.resume`: forbids `since_seq`/`since_session_id`/`epoch`; reconnect replay
 *   goes through `session.events.since` followed by `session.resume({ omit_messages: true })`.
 * - `session.interrupt`, `session.redirect`, `session.steer`: require `execution_generation`.
 * - `approval.respond`, `clarify.respond`: require exact `{ session_id, execution_generation, prompt_id, choice|answer }`.
 * - `session.close` -> `session.detach({ session_id, subscription_id, end_reason })`.
 * - `session.usage` -> `session.stats`.
 * - `session.title` (write), `session.compress`, `config.set(model|reasoning)` -> `session.mutate`.
 *
 * This module stays pure (no Jotai/React imports) so every translation rule is
 * unit-tested directly against Core's canonical wire contracts.
 */

export type CanonicalApprovalChoice = "once" | "deny" | "session" | "always";

export interface CanonicalPromptMeta {
  kind: "approval" | "clarify";
  executionGeneration: number;
  choices?: CanonicalApprovalChoice[];
}

export interface CanonicalSessionMeta {
  executionGeneration?: number;
  revision?: number;
  subscriptionId?: string;
  replayEpoch?: string;
  lastSequence?: number;
  profile?: string;
  prompts: Map<string, CanonicalPromptMeta>;
  confirmTokens: Map<string, string>;
}

export type CanonicalAction =
  | { kind: "passthrough" }
  | { kind: "send"; method: string; params: Record<string, unknown> }
  | { kind: "noop"; result: Record<string, unknown> }
  | {
      kind: "resume-with-replay";
      sessionId: string;
      profile?: string;
      lastSequence: number;
      replayEpoch?: string;
    }
  | {
      kind: "mutate";
      sessionId: string;
      operation: "rename" | "model" | "reasoning" | "compress";
      payload: Record<string, unknown>;
      profile?: string;
      needsGeneration: boolean;
    };

function newSubmissionId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `sub-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

export function mimeFromAttachmentPath(filePath: string): string {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".svg")) return "image/svg+xml";
  if (lower.endsWith(".pdf")) return "application/pdf";
  return "application/octet-stream";
}

import { parseProviderModelValue, ROUTE_GUARD_CAPABILITY } from "./gateway-model-parse";

export { parseProviderModelValue, ROUTE_GUARD_CAPABILITY };

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) ? value : undefined;
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** The authority's prompt_id wins over any legacy request_id on the same event. */
export function promptRequestId(payload: Record<string, unknown>): string {
  return asNonEmptyString(payload.prompt_id) ?? asNonEmptyString(payload.request_id) ?? "";
}

const PROMPT_EVENTS = new Set(["approval.request", "clarify.request", "approval.settled", "clarify.settled"]);

/** Keep the legacy ID alias for event consumers such as notification deduplication. */
export function normalizePromptPayload(type: unknown, raw: unknown): unknown {
  if (typeof type !== "string" || !PROMPT_EVENTS.has(type)) return raw;
  const payload = asRecord(raw);
  const id = payload && asNonEmptyString(payload.prompt_id);
  return id ? { ...payload, request_id: id } : raw;
}

function isApprovalChoice(choice: unknown): choice is CanonicalApprovalChoice {
  return choice === "once" || choice === "deny" || choice === "session" || choice === "always";
}

export function approvalChoices(payload: Record<string, unknown>): CanonicalApprovalChoice[] | undefined {
  return Array.isArray(payload.choices) ? payload.choices.filter(isApprovalChoice) : undefined;
}

function approvalChoice(input: unknown, offered?: CanonicalApprovalChoice[]): CanonicalApprovalChoice {
  // Core approval/gate.py aliases all mean single-use. PendingControls checks
  // membership *before* reaching that alias handling.
  const choice = input === "approve" || input === "approved" || input === "allow" ? "once" : input;
  if (!isApprovalChoice(choice) || (offered && !offered.includes(choice))) {
    throw new Error("当前审批不支持此选项");
  }
  return choice;
}

function pendingPrompts(raw: unknown) {
  if (!Array.isArray(raw)) return undefined;
  return raw.flatMap((item) => {
    const prompt = asRecord(item);
    if (!prompt || (prompt.kind !== "approval" && prompt.kind !== "clarify")) return [];
    const request_id = promptRequestId(prompt);
    const execution_generation = asInt(prompt.execution_generation);
    if (!request_id || execution_generation === undefined) return [];
    return [{ ...prompt, kind: prompt.kind, request_id, execution_generation } as const];
  });
}

export class CanonicalSessionTracker {
  private _isCanonical = false;
  private _capabilities: string[] = [];
  private sessions = new Map<string, CanonicalSessionMeta>();
  private readonly resuming = new Set<Record<string, unknown>[]>();

  /** Core attaches the live stream before finishing the resume reply. Fold in
   * only prompt changes after its snapshot, before the UI resets its runtime. */
  async reconcileResume<T>(reply: Promise<T>): Promise<T> {
    const events: Record<string, unknown>[] = [];
    this.resuming.add(events);
    try {
      const result = await reply;
      const snapshot = asRecord(result);
      const last = asInt(snapshot?.last_sequence);
      if (!events.length || !snapshot || last === undefined || !Array.isArray(snapshot.prompts)) return result;
      const prompts = new Map<string, Record<string, unknown>>();
      for (const raw of snapshot.prompts) {
        const prompt = asRecord(raw);
        if (prompt) prompts.set(promptRequestId(prompt), prompt);
      }
      for (const frame of events) {
        if (frame.session_id !== snapshot.session_id || frame.replay_epoch !== snapshot.replay_epoch ||
            (asInt(frame.seq) ?? asInt(frame.session_seq) ?? -1) <= last) continue;
        const payload = asRecord(frame.payload);
        if (!payload) continue;
        const id = promptRequestId(payload);
        if (frame.type === "approval.request" || frame.type === "clarify.request") {
          prompts.set(id, payload);
        } else {
          const current = prompts.get(id);
          if (current && frame.type === `${current.kind}.settled` &&
              current.execution_generation === payload.execution_generation) prompts.delete(id);
        }
      }
      return { ...result, prompts: [...prompts.values()] };
    } finally {
      this.resuming.delete(events);
    }
  }

  get isCanonicalGateway(): boolean {
    return this._isCanonical;
  }

  get capabilities(): readonly string[] {
    return this._capabilities;
  }

  hasCapability(name: string): boolean {
    return this._capabilities.includes(name);
  }

  private ensureSession(sessionId: string): CanonicalSessionMeta {
    let meta = this.sessions.get(sessionId);
    if (!meta) {
      meta = { prompts: new Map(), confirmTokens: new Map() };
      this.sessions.set(sessionId, meta);
    }
    return meta;
  }

  getSession(sessionId: string): CanonicalSessionMeta | undefined {
    return this.sessions.get(sessionId);
  }

  noteDescribe(result: unknown): void {
    const rec = asRecord(result);
    if (!rec) return;
    if (typeof rec.instance_id === "string" && typeof rec.authority_epoch === "number") {
      this._isCanonical = true;
      if (Array.isArray(rec.capabilities)) {
        this._capabilities = rec.capabilities.filter((c): c is string => typeof c === "string");
      }
    }
  }

  noteNotCanonical(): void {
    this._isCanonical = false;
    this._capabilities = [];
  }

  noteSessionResult(
    method: string,
    sessionId: string | undefined,
    result: unknown,
    profile?: string,
  ): void {
    const rec = asRecord(result);
    if (!rec) return;

    const info = asRecord(rec.info);
    if (
      info?.desktop_protocol === "hermes-gateway-v1" ||
      (typeof rec.execution_generation === "number" && typeof rec.subscription_id === "string")
    ) {
      this._isCanonical = true;
    }

    const sid = asNonEmptyString(rec.session_id) ?? asNonEmptyString(sessionId);
    if (!sid) return;

    const meta = this.ensureSession(sid);
    if (profile) meta.profile = profile;

    const gen = asInt(rec.execution_generation);
    if (gen !== undefined) meta.executionGeneration = gen;
    const rev = asInt(rec.revision);
    if (rev !== undefined) meta.revision = rev;
    const sub = asNonEmptyString(rec.subscription_id);
    if (sub) meta.subscriptionId = sub;
    const epoch = asNonEmptyString(rec.replay_epoch);
    if (epoch) meta.replayEpoch = epoch;
    const seq = asInt(rec.last_sequence);
    if (seq !== undefined) meta.lastSequence = seq;

    const prompts = pendingPrompts(rec.prompts);
    if (prompts) {
      // A snapshot is authoritative even when every prompt settled while offline.
      if (method === "session.resume") meta.prompts.clear();
      for (const prompt of prompts) {
        meta.prompts.set(prompt.request_id, {
          kind: prompt.kind,
          executionGeneration: prompt.execution_generation,
          ...(prompt.kind === "approval" ? { choices: approvalChoices(prompt) } : {}),
        });
      }
    }

    if (
      method === "session.mutate" &&
      (rec.confirm_required === true || rec.status === "confirmation_required")
    ) {
      const token = asNonEmptyString(rec.confirm);
      if (token) meta.confirmTokens.set("model", token);
    } else if (
      method === "session.mutate" &&
      rec.operation === "model" &&
      !rec.confirm_required &&
      rec.status !== "confirmation_required"
    ) {
      meta.confirmTokens.delete("model");
    }

    if (method === "session.detach" && rec.detached === true) {
      meta.subscriptionId = undefined;
    }
  }

  noteEvent(rawFrame: Record<string, unknown>): void {
    const sid = asNonEmptyString(rawFrame.session_id);
    if (!sid) return;
    const meta = this.ensureSession(sid);

    const seq = asInt(rawFrame.seq) ?? asInt(rawFrame.session_seq);
    if (seq !== undefined) meta.lastSequence = seq;
    const epoch = asNonEmptyString(rawFrame.replay_epoch);
    if (epoch) meta.replayEpoch = epoch;

    const payload = asRecord(rawFrame.payload);
    const gen = asInt(rawFrame.execution_generation);
    const eventType = asNonEmptyString(rawFrame.type);
    if (eventType && PROMPT_EVENTS.has(eventType)) {
      for (const events of this.resuming) events.push(rawFrame);
    }
    if (eventType === "approval.settled" || eventType === "clarify.settled") {
      // A cleanup can refer to the previous generation. It must not move the
      // session's generation fence back or remove a newer prompt with this ID.
      if (!payload) return;
      const id = promptRequestId(payload);
      const prompt = meta.prompts.get(id);
      const settledGen = asInt(payload.execution_generation) ?? gen;
      if (prompt && eventType === `${prompt.kind}.settled` &&
          (settledGen === undefined || prompt.executionGeneration === settledGen)) {
        meta.prompts.delete(id);
      }
      return;
    }
    if (gen !== undefined) meta.executionGeneration = gen;
    if (!payload) return;
    const payloadGen = asInt(payload.execution_generation);
    if (payloadGen !== undefined) meta.executionGeneration = payloadGen;
    const payloadRev = asInt(payload.revision);
    if (payloadRev !== undefined) meta.revision = payloadRev;

    if (eventType === "approval.request" || eventType === "clarify.request") {
      const promptId = promptRequestId(payload);
      const effectiveGen = payloadGen ?? gen ?? meta.executionGeneration;
      if (promptId && effectiveGen !== undefined) {
        meta.prompts.set(promptId, {
          kind: eventType === "approval.request" ? "approval" : "clarify",
          executionGeneration: effectiveGen,
          ...(eventType === "approval.request" ? { choices: approvalChoices(payload) } : {}),
        });
      }
    }
  }

  resetSubscriptions(): void {
    for (const meta of this.sessions.values()) {
      meta.subscriptionId = undefined;
    }
  }

  resetAll(): void {
    this._isCanonical = false;
    this._capabilities = [];
    this.sessions.clear();
  }
}

/**
 * Translate a client RPC request into canonical `hermes-gateway-v1` wire format.
 * Only called when `tracker.isCanonicalGateway` is true.
 */
export function translateCanonicalRequest(
  method: string,
  params: Record<string, unknown>,
  tracker: CanonicalSessionTracker,
  idGen: () => string = newSubmissionId,
): CanonicalAction {
  const sessionId = asNonEmptyString(params.session_id);
  const profile = asNonEmptyString(params.profile);
  const meta = sessionId ? tracker.getSession(sessionId) : undefined;
  const effectiveProfile = profile ?? meta?.profile;

  switch (method) {
    case "session.create": {
      const out: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(params)) {
        if (value === undefined) continue;
        if (key === "reasoning_effort") {
          out.reasoning = value;
        } else if (key === "source") {
          out.source = value === "desktop" ? "gui" : value;
        } else if (key === "cols" || key === "parent_session_id" || key === "messages") {
          // Legacy-only keys rejected by CanonicalCreateParams (extra="forbid").
          continue;
        } else {
          out[key] = value;
        }
      }
      if (!out.source) out.source = "gui";
      return { kind: "send", method: "session.create", params: out };
    }

    case "session.resume": {
      const hasReplayCursor =
        typeof params.since_seq === "number" ||
        params.since_session_id !== undefined ||
        params.epoch !== undefined;
      if (hasReplayCursor && sessionId) {
        return {
          kind: "resume-with-replay",
          sessionId,
          profile: effectiveProfile,
          lastSequence: typeof params.since_seq === "number" ? Math.max(0, params.since_seq) : 0,
          // Always prefer the session-scoped replay_epoch from prior session.resume;
          // process-wide gateway.ready epochs differ and cause Core to reject replay.
          replayEpoch: meta?.replayEpoch ?? asNonEmptyString(params.epoch),
        };
      }
      const out: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(params)) {
        if (
          value === undefined ||
          key === "since_seq" ||
          key === "since_session_id" ||
          key === "epoch"
        ) {
          continue;
        }
        out[key] = value;
      }
      if (out.omit_messages === undefined) out.omit_messages = true;
      return { kind: "send", method: "session.resume", params: out };
    }

    case "prompt.submit": {
      const submissionId =
        asNonEmptyString(params.submission_id) ??
        asNonEmptyString(params.input_id) ??
        asNonEmptyString(params.client_message_id) ??
        idGen();
      const out: Record<string, unknown> = {
        session_id: params.session_id,
        text: params.text,
        submission_id: submissionId,
      };
      if (effectiveProfile) out.profile = effectiveProfile;
      if (params.queued === true) out.queued = true;
      if (Array.isArray(params.attachments)) {
        out.attachments = params.attachments;
      } else if (Array.isArray(params.images) && params.images.length > 0) {
        out.attachments = params.images
          .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
          .map((filePath) => ({ path: filePath, mime: mimeFromAttachmentPath(filePath) }));
      }
      for (const passthroughKey of [
        "display_kind",
        "title_preview",
        "clarify_batch",
        "voice_turn",
        "voice_context",
        "voice_aside",
        "interrupted",
      ] as const) {
        if (params[passthroughKey] !== undefined) out[passthroughKey] = params[passthroughKey];
      }
      const expectedRoute = asNonEmptyString(params.expected_route);
      if (expectedRoute && tracker.hasCapability(ROUTE_GUARD_CAPABILITY)) {
        out.expected_route = expectedRoute;
      }
      return { kind: "send", method: "prompt.submit", params: out };
    }

    case "prompt.replace_queued": {
      const out: Record<string, unknown> = { ...params };
      if (effectiveProfile && !asNonEmptyString(out.profile)) {
        out.profile = effectiveProfile;
      }
      if (!tracker.hasCapability(ROUTE_GUARD_CAPABILITY)) {
        delete out.expected_route;
      } else {
        const expectedRoute = asNonEmptyString(out.expected_route);
        if (expectedRoute) out.expected_route = expectedRoute;
        else delete out.expected_route;
      }
      return { kind: "send", method: "prompt.replace_queued", params: out };
    }

    case "session.mutate": {
      const out: Record<string, unknown> = { ...params };
      if (effectiveProfile && !asNonEmptyString(out.profile)) {
        out.profile = effectiveProfile;
      }
      if (out.operation === "rewind") {
        const payload = asRecord(out.payload);
        if (payload && "expected_route" in payload) {
          const expectedRoute = asNonEmptyString(payload.expected_route);
          if (expectedRoute && tracker.hasCapability(ROUTE_GUARD_CAPABILITY)) {
            out.payload = { ...payload, expected_route: expectedRoute };
          } else {
            const { expected_route: _dropped, ...rest } = payload;
            out.payload = rest;
          }
        }
      }
      return { kind: "send", method: "session.mutate", params: out };
    }

    case "session.interrupt": {
      const gen = asInt(params.execution_generation) ?? meta?.executionGeneration ?? 0;
      return {
        kind: "send",
        method: "session.interrupt",
        params: {
          session_id: params.session_id,
          execution_generation: gen,
          ...(effectiveProfile ? { profile: effectiveProfile } : {}),
          ...(params.hold_queue === true ? { hold_queue: true } : {}),
        },
      };
    }

    case "session.retry_now": {
      return {
        kind: "send",
        method: "session.retry_now",
        params: {
          session_id: params.session_id,
          ...(effectiveProfile ? { profile: effectiveProfile } : {}),
        },
      };
    }

    case "session.redirect":
    case "session.steer": {
      const gen = asInt(params.execution_generation) ?? meta?.executionGeneration ?? 0;
      return {
        kind: "send",
        method,
        params: {
          session_id: params.session_id,
          text: params.text,
          execution_generation: gen,
          ...(effectiveProfile ? { profile: effectiveProfile } : {}),
        },
      };
    }

    case "approval.respond":
    case "clarify.respond": {
      const promptId = promptRequestId(params);
      if (!promptId) throw new Error("缺少待处理请求的编号");
      const promptMeta = meta?.prompts.get(promptId);
      const gen =
        asInt(params.execution_generation) ??
        promptMeta?.executionGeneration ??
        meta?.executionGeneration ??
        0;
      return {
        kind: "send",
        method,
        params: {
          session_id: params.session_id,
          execution_generation: gen,
          prompt_id: promptId,
          ...(method === "approval.respond"
            ? { choice: approvalChoice(params.choice, promptMeta?.choices) }
            : { answer: typeof params.answer === "string" ? params.answer : "" }),
          ...(effectiveProfile ? { profile: effectiveProfile } : {}),
        },
      };
    }

    case "session.close": {
      if (sessionId && meta?.subscriptionId) {
        return {
          kind: "send",
          method: "session.detach",
          params: {
            session_id: sessionId,
            subscription_id: meta.subscriptionId,
            end_reason: "client_close",
            ...(effectiveProfile ? { profile: effectiveProfile } : {}),
          },
        };
      }
      return { kind: "noop", result: { ok: true, closed: true } };
    }

    case "session.usage": {
      return {
        kind: "send",
        method: "session.stats",
        params: {
          session_id: params.session_id,
          ...(effectiveProfile ? { profile: effectiveProfile } : {}),
        },
      };
    }

    case "session.title": {
      const title = asNonEmptyString(params.title);
      if (!title) {
        return { kind: "noop", result: { session_key: sessionId ?? "" } };
      }
      if (!sessionId) return { kind: "passthrough" };
      return {
        kind: "mutate",
        sessionId,
        operation: "rename",
        payload: { title },
        profile: effectiveProfile,
        needsGeneration: false,
      };
    }

    case "session.compress": {
      if (!sessionId) return { kind: "passthrough" };
      const focus = asNonEmptyString(params.focus_topic);
      return {
        kind: "mutate",
        sessionId,
        operation: "compress",
        payload: focus ? { focus } : {},
        profile: effectiveProfile,
        needsGeneration: true,
      };
    }

    case "config.set": {
      const key = asNonEmptyString(params.key);
      if (!sessionId || (key !== "model" && key !== "reasoning")) {
        return { kind: "passthrough" };
      }
      if (key === "reasoning") {
        const value = asNonEmptyString(params.value) ?? "";
        return {
          kind: "mutate",
          sessionId,
          operation: "reasoning",
          payload: { effort: value || null },
          profile: effectiveProfile,
          needsGeneration: true,
        };
      }
      // key === "model": prefer structured { model, provider } directly; fall back to
      // legacy string value parsing only when callers haven't passed structured fields.
      const structuredModel = asNonEmptyString(params.model);
      const structuredProvider = asNonEmptyString(params.provider);
      const parsed = structuredModel
        ? { model: structuredModel, provider: structuredProvider }
        : parseProviderModelValue(asNonEmptyString(params.value) ?? "");
      const effectiveProvider = structuredProvider ?? parsed.provider;
      const confirmToken =
        params.confirm_expensive_model === true
          ? asNonEmptyString(params.confirm) ?? meta?.confirmTokens.get("model")
          : asNonEmptyString(params.confirm);
      return {
        kind: "mutate",
        sessionId,
        operation: "model",
        payload: {
          model: parsed.model,
          ...(effectiveProvider ? { provider: effectiveProvider } : {}),
          ...(confirmToken ? { confirm: confirmToken } : {}),
        },
        profile: effectiveProfile,
        needsGeneration: true,
      };
    }

    default:
      return { kind: "passthrough" };
  }
}

/**
 * Normalize a canonical RPC result into the shape existing UI callers expect.
 */
export function normalizeCanonicalResult(
  originalMethod: string,
  rawResult: unknown,
  originalParams: Record<string, unknown>,
): unknown {
  const rec = asRecord(rawResult);
  if (!rec) return rawResult;

  if (originalMethod === "prompt.submit") {
    const clientMessageId =
      asNonEmptyString(rec.request_id) ??
      asNonEmptyString(originalParams.client_message_id) ??
      asNonEmptyString(originalParams.submission_id);
    return {
      ...rec,
      ...(clientMessageId ? { client_message_id: clientMessageId } : {}),
      ...(asNonEmptyString(rec.admission_id) && !rec.turn_id
        ? { turn_id: rec.admission_id }
        : {}),
    };
  }

  if (originalMethod === "session.resume") {
    const stored = asNonEmptyString(rec.stored_session_id) ?? asNonEmptyString(rec.session_id);
    const prompts = pendingPrompts(rec.prompts);
    const pendingClarify = rec.pending_clarify ?? prompts?.find((item) => item.kind === "clarify");
    return {
      ...rec,
      ...(stored && !rec.resumed ? { resumed: stored } : {}),
      ...(prompts && { pending_prompts: prompts }),
      ...(pendingClarify !== undefined ? { pending_clarify: pendingClarify } : {}),
    };
  }

  if (originalMethod === "session.title") {
    return {
      ...rec,
      title: asNonEmptyString(rec.title) ?? asNonEmptyString(originalParams.title),
      session_key: asNonEmptyString(rec.session_id) ?? asNonEmptyString(originalParams.session_id),
    };
  }

  if (originalMethod === "config.set" && originalParams.key === "model") {
    return {
      ...rec,
      key: "model",
      value:
        asNonEmptyString(rec.model) ??
        asNonEmptyString(originalParams.model) ??
        asNonEmptyString(originalParams.value),
      ...(rec.status === "confirmation_required" ? { confirm_required: true } : {}),
      ...(rec.status === "deferred" ? { deferred: true } : {}),
    };
  }

  if (originalMethod === "config.set" && originalParams.key === "reasoning") {
    return {
      ...rec,
      key: "reasoning",
      value: asNonEmptyString(originalParams.value),
    };
  }

  return rawResult;
}
