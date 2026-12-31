import { GatewayRpcError, getGatewayClient } from "@/lib/gateway-client";
import { ensureGatewayRuntime } from "@/lib/gateway-runtime";
import { sessionProfileOf, wireProfile } from "@/lib/session-profile";

/**
 * Exact closed allowlist of actions accepted by Core `tui_gateway/methods_session_control.py`
 * (`session.control`). Never fabricate or send actions outside this set.
 */
export const SESSION_CONTROL_ACTIONS = [
  "goal.pause",
  "goal.resume",
  "goal.clear",
  "goal.unwait",
  "subgoal.add",
  "subgoal.remove",
  "subgoal.clear",
  "loop.pause",
  "loop.resume",
  "loop.stop",
  "heartbeat.pause",
  "heartbeat.resume",
  "heartbeat.clear",
] as const;

export type SessionControlAction = (typeof SESSION_CONTROL_ACTIONS)[number];

const SESSION_CONTROL_ACTION_SET: ReadonlySet<string> = new Set(SESSION_CONTROL_ACTIONS);

/** Mirrors `packages/gateway-client/src/core/gateway-contract.generated.ts`. */
export interface GoalContractSnapshot {
  outcome?: string;
  verification?: string;
  constraints?: string;
  boundaries?: string;
  stop_when?: string;
}

export interface GoalGateSnapshot {
  command: string;
  timeout_seconds: number;
  max_retries: number;
  attempts: number;
  last_exit_code?: number | null;
}

export interface WaitBarrierUntil {
  type: "until";
  until_at: number;
  reason?: string;
}

export interface WaitBarrierTarget {
  type: "session" | "pid";
  target: string | number;
  reason?: string;
}

export interface GoalSnapshot {
  title: string;
  status: string;
  turns_used: number;
  max_turns: number;
  contract: GoalContractSnapshot;
  subgoals: string[];
  gates: GoalGateSnapshot[];
  created_at?: number | null;
  updated_at?: number | null;
  paused_reason?: string | null;
  last_verdict?: string | null;
  last_reason?: string | null;
  wait_barrier?: WaitBarrierUntil | WaitBarrierTarget | null;
}

export interface LoopSnapshot {
  prompt: string;
  status: string;
  mode: string;
  interval_seconds: number;
  current_delay: number;
  times: number;
  until: string;
  max_ticks: number;
  ticks_fired: number;
  created_at: number;
  last_fired_at: number;
  next_due_at: number;
  awaiting_response: boolean;
  deferred_by_goal: boolean;
  paused_reason?: string | null;
  last_stop_reason?: string | null;
}

export interface HeartbeatSnapshot {
  prompt: string;
  status: string;
  interval_seconds: number;
  created_at: number;
  last_fired_at: number;
  fire_count: number;
}

export interface SessionControlSnapshot {
  goal: GoalSnapshot | null;
  loop: LoopSnapshot | null;
  heartbeat: HeartbeatSnapshot | null;
  revision: string;
  updated_at: number;
}

export interface SessionControlArgs {
  text?: string | null;
  index?: number | null;
}

export interface SessionControlDispatch {
  type: string | null;
  output: string | null;
  notice: string | null;
  message: string | null;
  display: string | null;
}

export interface SessionControlResult {
  control: SessionControlSnapshot;
  dispatch: SessionControlDispatch;
}

export type CadenceOptionKey = "off" | "60" | "300" | "900" | "1800" | "self_paced";

const CADENCE_INTERVAL_TOKENS: Readonly<Record<Exclude<CadenceOptionKey, "off" | "self_paced">, string>> = {
  "60": "1m",
  "300": "5m",
  "900": "15m",
  "1800": "30m",
};

export const EMPTY_SESSION_CONTROL_SNAPSHOT: SessionControlSnapshot = {
  goal: null,
  loop: null,
  heartbeat: null,
  revision: "",
  updated_at: 0,
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asOptionalString(value: unknown): string | null | undefined {
  if (value === null) return null;
  return typeof value === "string" ? value : undefined;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function asOptionalNumber(value: unknown): number | null | undefined {
  if (value === null) return null;
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asBoolean(value: unknown, fallback = false): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function normalizeContract(raw: unknown): GoalContractSnapshot {
  const rec = asRecord(raw);
  if (!rec) return {};
  const contract: GoalContractSnapshot = {};
  for (const key of ["outcome", "verification", "constraints", "boundaries", "stop_when"] as const) {
    if (typeof rec[key] === "string" && rec[key].trim()) {
      contract[key] = rec[key].trim();
    }
  }
  return contract;
}

function normalizeGates(raw: unknown): GoalGateSnapshot[] {
  if (!Array.isArray(raw)) return [];
  const out: GoalGateSnapshot[] = [];
  for (const item of raw) {
    const rec = asRecord(item);
    if (!rec || typeof rec.command !== "string") continue;
    out.push({
      command: rec.command,
      timeout_seconds: asNumber(rec.timeout_seconds, 300),
      max_retries: asNumber(rec.max_retries, 3),
      attempts: asNumber(rec.attempts, 0),
      ...(rec.last_exit_code === null || typeof rec.last_exit_code === "number"
        ? { last_exit_code: rec.last_exit_code }
        : {}),
    });
  }
  return out;
}

function normalizeWaitBarrier(raw: unknown): WaitBarrierUntil | WaitBarrierTarget | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const reason = typeof rec.reason === "string" ? rec.reason : undefined;
  if (rec.type === "until" && typeof rec.until_at === "number" && Number.isFinite(rec.until_at)) {
    return { type: "until", until_at: rec.until_at, ...(reason !== undefined ? { reason } : {}) };
  }
  if (
    (rec.type === "session" || rec.type === "pid") &&
    (typeof rec.target === "string" || typeof rec.target === "number")
  ) {
    return { type: rec.type, target: rec.target, ...(reason !== undefined ? { reason } : {}) };
  }
  return null;
}

function normalizeGoal(raw: unknown): GoalSnapshot | null {
  const rec = asRecord(raw);
  if (!rec || typeof rec.title !== "string") return null;
  const subgoals = Array.isArray(rec.subgoals)
    ? rec.subgoals.filter((entry): entry is string => typeof entry === "string")
    : [];
  const goal: GoalSnapshot = {
    title: rec.title,
    status: asString(rec.status, "active"),
    turns_used: asNumber(rec.turns_used, 0),
    max_turns: asNumber(rec.max_turns, 20),
    contract: normalizeContract(rec.contract),
    subgoals,
    gates: normalizeGates(rec.gates),
    wait_barrier: normalizeWaitBarrier(rec.wait_barrier),
  };
  const createdAt = asOptionalNumber(rec.created_at);
  if (createdAt !== undefined) goal.created_at = createdAt;
  const updatedAt = asOptionalNumber(rec.updated_at);
  if (updatedAt !== undefined) goal.updated_at = updatedAt;
  const pausedReason = asOptionalString(rec.paused_reason);
  if (pausedReason !== undefined) goal.paused_reason = pausedReason;
  const lastVerdict = asOptionalString(rec.last_verdict);
  if (lastVerdict !== undefined) goal.last_verdict = lastVerdict;
  const lastReason = asOptionalString(rec.last_reason);
  if (lastReason !== undefined) goal.last_reason = lastReason;
  return goal;
}

function normalizeLoop(raw: unknown): LoopSnapshot | null {
  const rec = asRecord(raw);
  if (!rec || typeof rec.prompt !== "string") return null;
  const loop: LoopSnapshot = {
    prompt: rec.prompt,
    status: asString(rec.status, "active"),
    mode: asString(rec.mode, "interval"),
    interval_seconds: asNumber(rec.interval_seconds, 0),
    current_delay: asNumber(rec.current_delay, 0),
    times: asNumber(rec.times, 0),
    until: asString(rec.until, ""),
    max_ticks: asNumber(rec.max_ticks, 0),
    ticks_fired: asNumber(rec.ticks_fired, 0),
    created_at: asNumber(rec.created_at, 0),
    last_fired_at: asNumber(rec.last_fired_at, 0),
    next_due_at: asNumber(rec.next_due_at, 0),
    awaiting_response: asBoolean(rec.awaiting_response, false),
    deferred_by_goal: asBoolean(rec.deferred_by_goal, false),
  };
  const pausedReason = asOptionalString(rec.paused_reason);
  if (pausedReason !== undefined) loop.paused_reason = pausedReason;
  const lastStopReason = asOptionalString(rec.last_stop_reason);
  if (lastStopReason !== undefined) loop.last_stop_reason = lastStopReason;
  return loop;
}

function normalizeHeartbeat(raw: unknown): HeartbeatSnapshot | null {
  const rec = asRecord(raw);
  if (!rec || typeof rec.prompt !== "string") return null;
  return {
    prompt: rec.prompt,
    status: asString(rec.status, "active"),
    interval_seconds: asNumber(rec.interval_seconds, 0),
    created_at: asNumber(rec.created_at, 0),
    last_fired_at: asNumber(rec.last_fired_at, 0),
    fire_count: asNumber(rec.fire_count, 0),
  };
}

/**
 * Normalize a wire `SessionControlSnapshot` (either bare or `{ control: ... }` envelope).
 * Returns `null` when the payload does not carry a recognizable control snapshot.
 */
export function normalizeSessionControlSnapshot(raw: unknown): SessionControlSnapshot | null {
  const outer = asRecord(raw);
  if (!outer) return null;
  const rec = "control" in outer ? asRecord(outer.control) : outer;
  if (!rec) return null;
  const hasControlKeys =
    "goal" in rec || "loop" in rec || "heartbeat" in rec || "revision" in rec;
  if (!hasControlKeys) return null;
  return {
    goal: normalizeGoal(rec.goal),
    loop: normalizeLoop(rec.loop),
    heartbeat: normalizeHeartbeat(rec.heartbeat),
    revision: asString(rec.revision, ""),
    updated_at: asNumber(rec.updated_at, 0),
  };
}

function normalizeDispatch(raw: unknown): SessionControlDispatch {
  const rec = asRecord(raw);
  return {
    type: typeof rec?.type === "string" ? rec.type : null,
    output: typeof rec?.output === "string" ? rec.output : null,
    notice: typeof rec?.notice === "string" ? rec.notice : null,
    message: typeof rec?.message === "string" ? rec.message : null,
    display: typeof rec?.display === "string" ? rec.display : null,
  };
}

export function isSessionControlEmpty(snapshot: SessionControlSnapshot | null | undefined): boolean {
  return !snapshot || (!snapshot.goal && !snapshot.loop && !snapshot.heartbeat);
}

export function isControlMethodUnsupportedError(error: unknown): boolean {
  if (error instanceof GatewayRpcError && error.code === -32601) return true;
  if (error && typeof error === "object" && (error as { code?: unknown }).code === -32601) {
    return true;
  }
  const raw = error instanceof Error ? error.message : String(error ?? "");
  return /unknown method|method not found|-32601/i.test(raw);
}

function sessionWireProfile(sessionId: string, profile?: string | null): string | undefined {
  const explicit = profile?.trim();
  return wireProfile(explicit || sessionProfileOf(sessionId));
}

export async function requestSessionControlRead(
  sessionId: string,
  ownerProfile?: string | null,
): Promise<SessionControlSnapshot> {
  const sid = sessionId.trim();
  if (!sid) throw new Error("缺少有效会话 ID，无法读取目标与循环状态");
  ensureGatewayRuntime();
  const profile = sessionWireProfile(sid, ownerProfile);
  const raw = await getGatewayClient().request(
    "session.control.read",
    {
      session_id: sid,
      ...(profile ? { profile } : {}),
    },
    { timeoutMs: 10_000 },
  );
  return normalizeSessionControlSnapshot(raw) ?? EMPTY_SESSION_CONTROL_SNAPSHOT;
}

export async function requestSessionControlAction(
  sessionId: string,
  action: SessionControlAction,
  args?: SessionControlArgs | null,
  ownerProfile?: string | null,
): Promise<SessionControlResult> {
  const sid = sessionId.trim();
  if (!sid) throw new Error("缺少有效会话 ID");
  if (!SESSION_CONTROL_ACTION_SET.has(action)) {
    throw new Error(`不支持的控制动作：${String(action)}`);
  }

  let validatedArgs: SessionControlArgs | undefined;
  if (action === "subgoal.add") {
    const text = typeof args?.text === "string" ? args.text.trim() : "";
    if (!text) throw new Error("请输入子目标内容");
    validatedArgs = { text };
  } else if (action === "subgoal.remove") {
    const index = args?.index;
    if (typeof index !== "number" || !Number.isInteger(index) || index < 1) {
      throw new Error("子目标序号必须为大于等于 1 的整数");
    }
    validatedArgs = { index };
  }

  ensureGatewayRuntime();
  const profile = sessionWireProfile(sid, ownerProfile);
  const raw = await getGatewayClient().request(
    "session.control",
    {
      session_id: sid,
      action,
      ...(validatedArgs ? { args: validatedArgs } : {}),
      ...(profile ? { profile } : {}),
    },
    { timeoutMs: 15_000 },
  );
  const rec = asRecord(raw);
  const control = normalizeSessionControlSnapshot(rec) ?? EMPTY_SESSION_CONTROL_SNAPSHOT;
  return {
    control,
    dispatch: normalizeDispatch(rec?.dispatch),
  };
}

export interface BuildLoopCadenceArgOptions {
  prompt: string;
  until?: string;
  times?: number;
  quietHeartbeat?: boolean;
}

/**
 * Construct a real Core `/loop` argument string matching `hermes_cli/loops.py::parse_loop_args`.
 * - Fixed interval (`60`/`300`/`900`/`1800`) prepends `1m`/`5m`/`15m`/`30m`.
 * - `self_paced` omits the interval token so Core activates adaptive cadence.
 */
export function buildLoopCadenceArg(
  mode: Exclude<CadenceOptionKey, "off">,
  options: BuildLoopCadenceArgOptions,
): string {
  const cleanPrompt = options.prompt.trim().replace(/\s+/g, " ");
  if (!cleanPrompt) throw new Error("缺少循环检查说明，无法切换节拍");
  const parts: string[] = [];
  if (mode !== "self_paced") {
    parts.push(CADENCE_INTERVAL_TOKENS[mode]);
  }
  parts.push(cleanPrompt);
  if (typeof options.times === "number" && Number.isInteger(options.times) && options.times > 0) {
    parts.push("--times", String(options.times));
  }
  if (options.quietHeartbeat) {
    parts.push("--later", "--forever");
  }
  const cleanUntil = (options.until ?? "").trim().replace(/\s+/g, " ");
  if (cleanUntil) {
    parts.push("--until", cleanUntil);
  }
  return parts.join(" ");
}

function extractLoopDispatchError(raw: unknown): string | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  if (typeof rec.error === "string" && rec.error.trim()) return rec.error.trim();
  const type = typeof rec.type === "string" ? rec.type.trim().toLowerCase() : "";
  const candidates = [rec.output, rec.notice, rec.warning, rec.message, rec.display]
    .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    .map((v) => v.trim());
  if (type === "error") {
    return candidates[0] || "循环节拍更新失败";
  }
  for (const text of candidates) {
    if (
      /^\/loop\s*:/i.test(text) ||
      /^[✗✘×]/.test(text) ||
      /^error\s*:/i.test(text)
    ) {
      return text;
    }
  }
  return null;
}

function loopMatchesRequestedCadence(
  loop: LoopSnapshot | null,
  mode: Exclude<CadenceOptionKey, "off">,
): boolean {
  if (!loop || loop.status === "done") return false;
  if (mode === "self_paced") return loop.mode === "self_paced";
  const expectedSec = Number(mode);
  return loop.mode !== "self_paced" && loop.interval_seconds === expectedSec;
}

/**
 * Switch loop/heartbeat cadence using only real Core RPCs:
 * - `"off"` calls `session.control` (`loop.stop` and/or `heartbeat.clear` when present).
 * - Interval or `"self_paced"` dispatches real `/loop` via `command.dispatch`, checks for
 *   dispatch errors, re-reads and verifies `control.loop` via `session.control.read`, and
 *   only clears a superseded legacy `heartbeat` after the new loop is confirmed persisted.
 */
export async function requestSetLoopCadence(
  sessionId: string,
  mode: CadenceOptionKey,
  currentSnapshot: SessionControlSnapshot | null,
  ownerProfile?: string | null,
): Promise<SessionControlResult> {
  const sid = sessionId.trim();
  if (!sid) throw new Error("缺少有效会话 ID");

  if (mode === "off") {
    let latestControl = currentSnapshot ?? EMPTY_SESSION_CONTROL_SNAPSHOT;
    let latestDispatch = normalizeDispatch(null);
    if (latestControl.loop) {
      const stopped = await requestSessionControlAction(sid, "loop.stop", undefined, ownerProfile);
      latestControl = stopped.control;
      latestDispatch = stopped.dispatch;
    }
    if (latestControl.heartbeat) {
      const cleared = await requestSessionControlAction(sid, "heartbeat.clear", undefined, ownerProfile);
      latestControl = cleared.control;
      latestDispatch = cleared.dispatch;
    }
    return {
      control: latestControl,
      dispatch: latestDispatch,
    };
  }

  const existingLoop = currentSnapshot?.loop ?? null;
  const existingHeartbeat = currentSnapshot?.heartbeat ?? null;
  const existingGoal = currentSnapshot?.goal ?? null;
  const prompt =
    existingLoop?.prompt.trim() ||
    existingHeartbeat?.prompt.trim() ||
    (existingGoal?.title.trim() ? `巡检当前目标推进进度：${existingGoal.title.trim()}` : "");
  const until = existingLoop?.until.trim() || existingGoal?.contract.stop_when?.trim() || "";
  const times = existingLoop?.times ?? 0;
  // Preserve `--later --forever` both on initial Goal/Heartbeat activation AND when modifying
  // an existing unlimited quiet heartbeat loop (`max_ticks <= 0 && times <= 0`).
  const isUnlimitedExistingLoop = Boolean(
    existingLoop && existingLoop.max_ticks <= 0 && existingLoop.times <= 0,
  );
  const quietHeartbeat =
    (!existingLoop && Boolean(existingHeartbeat || existingGoal)) || isUnlimitedExistingLoop;
  const arg = buildLoopCadenceArg(mode, { prompt, until, times, quietHeartbeat });

  ensureGatewayRuntime();
  const profile = sessionWireProfile(sid, ownerProfile);
  const dispatchRaw = await getGatewayClient().request("command.dispatch", {
    session_id: sid,
    name: "loop",
    arg,
    ...(profile ? { profile } : {}),
  });

  const dispatchError = extractLoopDispatchError(dispatchRaw);
  if (dispatchError) {
    throw new Error(dispatchError);
  }

  let control = await requestSessionControlRead(sid, ownerProfile);
  if (!loopMatchesRequestedCadence(control.loop, mode)) {
    throw new Error("循环节拍未能更新生效，请检查当前会话状态后重试");
  }

  // Only clear a superseded legacy heartbeat AFTER the new `/loop` snapshot is verified persisted.
  if (existingHeartbeat && !existingLoop && control.heartbeat) {
    const cleared = await requestSessionControlAction(
      sid,
      "heartbeat.clear",
      undefined,
      ownerProfile,
    ).catch(() => null);
    if (cleared?.control) {
      control = cleared.control;
    }
  }

  return {
    control,
    dispatch: normalizeDispatch(dispatchRaw),
  };
}
