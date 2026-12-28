import {
  ROUTE_GUARD_CAPABILITY,
  type CanonicalDescribeState,
} from "./route-guard";

export interface Authority {
  backend_id: string;
  principal: string;
}
export interface SessionOwner extends Authority {
  profile_id: string;
  session_id: string;
}
export function ownerKey(owner: SessionOwner): string {
  return JSON.stringify([owner.backend_id, owner.principal, owner.profile_id, owner.session_id]);
}

export type CanonicalApprovalChoice = "once" | "deny" | "session" | "always";

export interface CanonicalPromptMeta {
  kind: "approval" | "clarify";
  executionGeneration: number;
  choices?: CanonicalApprovalChoice[];
}

export interface CanonicalSessionMeta {
  sessionId: string;
  executionGeneration?: number;
  revision?: number;
  subscriptionId?: string;
  replayEpoch?: string;
  profile?: string;
  unknownExecution?: boolean;
  prompts: Map<string, CanonicalPromptMeta>;
  confirmTokens: Map<string, string>;
}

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

/** Core puts the overflow epoch inside payload, unlike normal live frames. */
export function eventReplayEpoch(frame: Record<string, unknown>): string | undefined {
  return asNonEmptyString(frame.replay_epoch) ??
    (frame.type === "session.replay_gap" ? asNonEmptyString(asRecord(frame.payload)?.replay_epoch) : undefined);
}

/** The authority's prompt_id wins over any legacy request_id on the same event. */
export function promptRequestId(payload: Record<string, unknown>): string {
  return asNonEmptyString(payload.prompt_id) ?? asNonEmptyString(payload.request_id) ?? "";
}

const PROMPT_EVENTS = new Set([
  "approval.request",
  "clarify.request",
  "approval.settled",
  "clarify.settled",
]);

/** Keep the legacy ID alias for event consumers such as notification deduplication. */
export function normalizePromptPayload(type: unknown, raw: unknown, frameGeneration?: unknown): unknown {
  if (typeof type !== "string" || !PROMPT_EVENTS.has(type)) return raw;
  const payload = asRecord(raw);
  const id = payload && asNonEmptyString(payload.prompt_id);
  if (!id || !payload) return raw;
  const generation = asInt(payload.execution_generation) ?? asInt(frameGeneration);
  return { ...payload, request_id: id, ...(generation !== undefined ? { execution_generation: generation } : {}) };
}

function isApprovalChoice(choice: unknown): choice is CanonicalApprovalChoice {
  return choice === "once" || choice === "deny" || choice === "session" || choice === "always";
}

export function approvalChoices(
  payload: Record<string, unknown>,
): CanonicalApprovalChoice[] | undefined {
  return Array.isArray(payload.choices) ? payload.choices.filter(isApprovalChoice) : undefined;
}

export function normalizeApprovalChoice(
  input: unknown,
  offered?: CanonicalApprovalChoice[],
): CanonicalApprovalChoice {
  // Core approval/gate.py aliases all mean single-use. PendingControls checks
  // membership *before* reaching that alias handling.
  const choice = input === "approve" || input === "approved" || input === "allow" ? "once" : input;
  if (!isApprovalChoice(choice) || (offered && !offered.includes(choice))) {
    throw new Error("当前审批不支持此选项");
  }
  return choice;
}

export function pendingPrompts(raw: unknown) {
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

export class SessionBindings {
  // Core attaches before replying to resume. Keep unverified frames away
  // from metadata and listeners until a receipt proves the binding.
  private earlyFrames: Record<string, unknown>[] = [];

  constructor(private readonly releaseFrame?: (frame: Record<string, unknown>) => void,
    readonly authority: Authority = { backend_id: "managed", principal: "local" }) {}

  owner(session_id: string, profile_id: string): SessionOwner {
    return { ...this.authority, profile_id, session_id };
  }

  forget(id: string, profile: string) {
    this.sessions.delete(this.sessionKey(profile, id));
  }


  private _isCanonical = false;
  private _capabilities: string[] = [];
  private _describeState: CanonicalDescribeState = "pending";
  private sessions = new Map<string, CanonicalSessionMeta>();
  private readonly resuming = new Set<Record<string, unknown>[]>();

  /** Core attaches the live stream before finishing the resume reply. Fold in
   * only prompt changes after its snapshot, before the UI resets its runtime. */
  async reconcileResume<T>(reply: Promise<T>): Promise<T> {
    const events: Record<string, unknown>[] = [];
    this.resuming.add(events);
    try {
      return this.reconcilePrompts(await reply, events);
    } finally {
      this.resuming.delete(events);
    }
  }

  reconcilePrompts<T>(result: T, events: Record<string, unknown>[]): T {
    const snapshot = asRecord(result);
    const last = asInt(snapshot?.last_sequence);
    if (!events.length || !snapshot || last === undefined || !Array.isArray(snapshot.prompts)) {
      return result;
    }
    const prompts = new Map<string, Record<string, unknown>>();
    for (const raw of snapshot.prompts) {
      const prompt = asRecord(raw);
      if (prompt) prompts.set(promptRequestId(prompt), prompt);
    }
    for (const frame of events) {
      if (
        frame.session_id !== snapshot.session_id ||
        frame.replay_epoch !== snapshot.replay_epoch ||
        (frame.subscription_id && frame.subscription_id !== snapshot.subscription_id) ||
        (asInt(frame.session_seq) ?? asInt(frame.seq) ?? -1) <= last
      ) {
        continue;
      }
      const payload = asRecord(normalizePromptPayload(frame.type, frame.payload, frame.execution_generation));
      if (!payload) continue;
      const id = promptRequestId(payload);
      if (frame.type === "approval.request" || frame.type === "clarify.request") {
        prompts.set(id, payload);
      } else {
        const current = prompts.get(id);
        if (
          current &&
          frame.type === `${current.kind}.settled` &&
          current.execution_generation === payload.execution_generation
        ) {
          prompts.delete(id);
        }
      }
    }
    return { ...result, prompts: [...prompts.values()] };
  }

  noteHello() { this._isCanonical = true; }

  get isCanonicalGateway(): boolean {
    return this._isCanonical;
  }

  get describeState(): CanonicalDescribeState {
    return this._describeState;
  }

  get confirmedWithoutRouteGuard(): boolean {
    return (
      this._describeState === "not_canonical" ||
      (this._describeState === "resolved" && !this._capabilities.includes(ROUTE_GUARD_CAPABILITY))
    );
  }

  get capabilities(): readonly string[] {
    return this._capabilities;
  }

  hasCapability(name: string): boolean {
    return this._capabilities.includes(name);
  }

  private sessionKey(profile: string | undefined, sessionId: string): string {
    return ownerKey(this.owner(sessionId, profile?.trim() ?? ""));
  }

  private matchingEntries(sessionId: string): CanonicalSessionMeta[] {
    const out: CanonicalSessionMeta[] = [];
    for (const meta of this.sessions.values()) {
      if (meta.sessionId === sessionId) out.push(meta);
    }
    return out;
  }

  hasAmbiguousProfile(sessionId: string): boolean {
    const profiles = new Set(
      this.matchingEntries(sessionId)
        .map((meta) => meta.profile)
        .filter((profile): profile is string => Boolean(profile)),
    );
    return profiles.size > 1;
  }

  private ensureSession(sessionId: string, profile?: string): CanonicalSessionMeta {
    const cleanProfile = asNonEmptyString(profile);
    const key = this.sessionKey(cleanProfile, sessionId);
    let meta = this.sessions.get(key);
    if (!meta) {
      meta = {
        sessionId,
        ...(cleanProfile ? { profile: cleanProfile } : {}),
        prompts: new Map(),
        confirmTokens: new Map(),
      };
      this.sessions.set(key, meta);
    } else if (cleanProfile && !meta.profile) {
      meta.profile = cleanProfile;
    }
    return meta;
  }

  getSession(sessionId: string, profile?: string): CanonicalSessionMeta | undefined {
    const cleanProfile = asNonEmptyString(profile);
    // H192 P1-2: When an explicit profile is supplied, NEVER fall back to an unscoped
    // session entry (prevents cross-profile metadata/subscription/confirmToken bleed).
    if (cleanProfile) {
      return this.sessions.get(this.sessionKey(cleanProfile, sessionId));
    }
    const unscoped = this.sessions.get(this.sessionKey(undefined, sessionId));
    if (unscoped) return unscoped;
    const matches = this.matchingEntries(sessionId);
    if (matches.length === 1) return matches[0];
    return undefined;
  }

  /**
   * Map a real Core event frame (which carries replay_epoch/subscription_id rather
   * than profile) back to its verified unique ownerProfile (H192 P1-2).
   */
  resolveProfileForEvent(
    sessionId: string,
    replayEpoch?: string,
    subscriptionId?: string,
  ): string | undefined {
    const cleanEpoch = asNonEmptyString(replayEpoch);
    const cleanSub = asNonEmptyString(subscriptionId);
    const scoped = this.matchingEntries(sessionId).filter((entry) =>
      entry.profile && (!cleanEpoch || entry.replayEpoch === cleanEpoch) &&
      (!cleanSub || entry.subscriptionId === cleanSub));
    return scoped.length === 1 ? scoped[0]!.profile : undefined;
  }

  /** Returns true when an incoming event frame conflicts with the active subscription for (profile, sessionId) (H192 P0-A). */
  isForeignEventForProfile(
    sessionId: string,
    mountedProfile: string | undefined,
    replayEpoch?: string,
    subscriptionId?: string,
  ): boolean {
    const cleanProfile = asNonEmptyString(mountedProfile);
    const cleanEpoch = asNonEmptyString(replayEpoch);
    const cleanSub = asNonEmptyString(subscriptionId);
    const resolvedOwner = this.resolveProfileForEvent(sessionId, cleanEpoch, cleanSub);
    if (resolvedOwner) return Boolean(cleanProfile && resolvedOwner !== cleanProfile);
    return Boolean(cleanEpoch || cleanSub || this.hasAmbiguousProfile(sessionId));
  }

  /** Invalidate only after the runtime has verified and routed the gap using
   * the old binding. A gap itself is never proof of a new subscription. */
  invalidateSessionReplay(sessionId: string, profile: string): void {
    const meta = this.getSession(sessionId, profile);
    if (!meta) return;
    meta.replayEpoch = undefined;
    meta.subscriptionId = undefined;
  }

  /** Invalidate a cached confirmation challenge token on user cancel (H192 P0-6). */
  clearConfirmToken(sessionId: string, operation = "model", profile?: string): void {
    const meta = this.getSession(sessionId, profile);
    meta?.confirmTokens.delete(operation);
  }

  resetDescribeForNewSocket(): void {
    this._describeState = "pending";
    this._capabilities = [];
  }

  noteDescribe(result: unknown): void {
    const rec = asRecord(result);
    if (!rec) {
      this._describeState = "failed";
      this._capabilities = [];
      return;
    }
    // H192 P1-1 / P1-8: capabilities MUST be a valid array of strings; null, missing,
    // or arrays containing non-string elements MUST fail closed instead of stripping route guards.
    if (typeof rec.instance_id === "string" && typeof rec.authority_epoch === "number") {
      this._isCanonical = true;
      if (
        Array.isArray(rec.capabilities) &&
        rec.capabilities.every((c): c is string => typeof c === "string")
      ) {
        this._describeState = "resolved";
        this._capabilities = rec.capabilities;
      } else {
        this._describeState = "failed";
        this._capabilities = [];
      }
    } else {
      this._describeState = "failed";
      this._capabilities = [];
    }
  }

  noteNotCanonical(): void {
    this._capabilities = [];
    if (this._isCanonical) {
      // Already proven canonical (e.g. desktop_protocol="hermes-gateway-v1") on an older
      // runtime without runtime.describe (-32601): stay canonical with confirmed empty capabilities.
      this._describeState = "resolved";
      return;
    }
    this._isCanonical = false;
    this._describeState = "not_canonical";
  }

  noteDescribeFailed(): void {
    this._capabilities = [];
    this._describeState = "failed";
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
    const binding = method === "session.resume" || method === "session.create";
    const epoch = asNonEmptyString(rec.replay_epoch);
    const effectiveProfile = asNonEmptyString(profile) ?? asNonEmptyString(rec.profile);
    // Unscoped auxiliary results cannot establish ownership or shadow a known binding.
    if (!binding && !effectiveProfile && !this.sessions.has(this.sessionKey(undefined, sid))) return;
    if (binding && epoch && effectiveProfile) {
      // Core gives each LiveSession a private epoch. Only retire the exact
      // unscoped predecessor, never import its confirmation tokens.
      const key = this.sessionKey(undefined, sid);
      if (this.sessions.get(key)?.replayEpoch === epoch) this.sessions.delete(key);
    }
    const meta = this.ensureSession(sid, effectiveProfile);
    if (effectiveProfile) meta.profile = effectiveProfile;

    const gen = asInt(rec.execution_generation);
    if (gen !== undefined) meta.executionGeneration = gen;
    const rev = asInt(rec.revision);
    if (rev !== undefined) meta.revision = rev;
    const sub = asNonEmptyString(rec.subscription_id);
    if (binding && epoch && meta.replayEpoch !== epoch) {
      meta.prompts.clear();
      meta.confirmTokens.clear();
    }
    if (binding && Array.isArray(rec.pending)) {
      meta.unknownExecution = rec.pending.some(item => item?.status === "unknown");
    }
    if (binding && (epoch || sub)) {
      meta.subscriptionId = sub;
      meta.replayEpoch = epoch;
    }
    const seq = asInt(rec.last_sequence);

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
    if (binding && this.earlyFrames.length && (epoch || sub)) {
      const ready: Record<string, unknown>[] = [];
      this.earlyFrames = this.earlyFrames.filter((frame) => {
        if (frame.session_id !== sid || !this.matchesIdentity(meta, frame)) return true;
        ready.push(frame);
        return false;
      });
      for (const frame of ready) {
        // reconcileResume already folded prompt settlements into the snapshot.
        if (PROMPT_EVENTS.has(String(frame.type)) && (asInt(frame.session_seq) ?? asInt(frame.seq) ?? 0) <= (seq ?? -1)) continue;
        this.recordFrame(meta, frame);
        this.releaseFrame?.(frame);
      }
    }
  }

  private matchesIdentity(entry: CanonicalSessionMeta, frame: Record<string, unknown>): boolean {
    const profile = asNonEmptyString(frame.profile) ?? asNonEmptyString(asRecord(frame.payload)?.profile);
    const epoch = eventReplayEpoch(frame);
    const sub = asNonEmptyString(frame.subscription_id);
    return (!profile || entry.profile === profile) && (!epoch || entry.replayEpoch === epoch) &&
      (!sub || entry.subscriptionId === sub);
  }

  noteEvent(rawFrame: Record<string, unknown>): boolean {
    const sid = asNonEmptyString(rawFrame.session_id);
    if (!sid) return true;
    const eventType = asNonEmptyString(rawFrame.type);
    // Always capture prompt events for any in-flight session.resume reconciliation
    // BEFORE epoch/binding guards: reconcileResumePrompts filters strictly by
    // (session_id, replay_epoch, seq > last_sequence).
    if (eventType && PROMPT_EVENTS.has(eventType)) {
      for (const events of this.resuming) events.push(rawFrame);
    }
    const payload = asRecord(rawFrame.payload);
    const frameProfile = asNonEmptyString(rawFrame.profile) ?? asNonEmptyString(payload?.profile);
    const frameEpoch = eventReplayEpoch(rawFrame);
    const frameSub = asNonEmptyString(rawFrame.subscription_id);
    const matches = this.matchingEntries(sid).filter((meta) => this.matchesIdentity(meta, rawFrame));
    let meta = matches.length === 1 ? matches[0] : undefined;
    // Ring eviction can rotate the epoch before overflow is reported. A
    // gap may ask the sole owner to revalidate, but cannot bind the new
    // epoch, route other frames or disambiguate colliding profile IDs.
    if (!meta && eventType === "session.replay_gap" && frameEpoch && !frameSub) {
      const owner = this.resolveProfileForEvent(sid);
      if (owner && (!frameProfile || frameProfile === owner)) return true;
    }
    if (!meta && (frameEpoch || frameSub)) {
      if (this.earlyFrames.length >= 2_000) this.earlyFrames.shift();
      this.earlyFrames.push(rawFrame);
      return false;
    }
    if (!meta && matches.length) return false;
    meta ??= this.ensureSession(sid, frameProfile);
    this.recordFrame(meta, rawFrame);
    return true;
  }

  private recordFrame(meta: CanonicalSessionMeta, rawFrame: Record<string, unknown>): void {
    const eventType = asNonEmptyString(rawFrame.type);
    const payload = asRecord(rawFrame.payload);
    // latest_seq is the server's head, not a sequence the viewer received.
    if (eventType === "session.replay_gap") return;
    // Never invent or overwrite meta.replayEpoch from an incoming event frame:
    // only authoritative session.resume / session.create receipts bind replayEpoch.

    // A delayed progress tick has no authority to retarget a later Stop.
    if (eventType === "status.update") return;
    const gen = asInt(rawFrame.execution_generation);
    if (eventType === "approval.settled" || eventType === "clarify.settled") {
      if (!payload) return;
      const id = promptRequestId(payload);
      const prompt = meta.prompts.get(id);
      const settledGen = asInt(payload.execution_generation) ?? gen;
      if (
        prompt &&
        eventType === `${prompt.kind}.settled` &&
        (settledGen === undefined || prompt.executionGeneration === settledGen)
      ) {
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
      const effectiveGen = payloadGen ?? gen;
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
    this.earlyFrames = [];
    for (const meta of this.sessions.values()) {
      meta.subscriptionId = undefined;
    }
  }

  resetAll(): void {
    this._isCanonical = false;
    this._capabilities = [];
    this._describeState = "pending";
    this.earlyFrames = [];
    this.sessions.clear();
  }
}
