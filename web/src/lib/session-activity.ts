import { sessionOwnerKey } from "@/lib/connection-scope";
import { scopedSessionKey } from "@/lib/session-key";
import { explicitProfile, isSharedSessionId, sessionProfileOf } from "@/lib/session-profile";
import { atom } from "jotai";
import type { HermesMessagePart, HermesUIMessage, SessionSummary } from "@hermes/protocol";
import { resolvePersistentSessionId, resolveSessionIdAliases } from "@/lib/session-map";
import { stripMarkdownPreview } from "@/lib/strip-markdown-preview";
import type { GatewayRemoteSessionStatus } from "@/stores/gateway-active-sessions";
import {
  chatRuntimeBySessionAtom,
  type ChatRuntimeBySession,
  type ChatSessionRuntime,
  type StreamStatus,
} from "@/stores/chat";
import { delegationsForProfile, type CliDelegationEntry } from "@/stores/cli-delegations";
import { subagentsForProfile, type SubagentProgress } from "@/stores/subagents";

export type SessionVisualStatus =
  | "needs_human"
  | "running"
  | "waiting"
  | "error"
  | "completed";

export const WAITING_RUNTIME_STATUS_KINDS: ReadonlySet<string> = new Set([
  "provider_wait",
  "provider_retry",
  "moa_aggregating",
]);

export interface SessionVisualStatusInput {
  runtimeBySession?: ChatRuntimeBySession;
  summaryBySession?: ChatSessionSummaryMap;
  subagentsBySession?: Readonly<Record<string, readonly SubagentProgress[]>>;
  cliDelegationsBySession?: Readonly<Record<string, readonly CliDelegationEntry[]>>;
  /** Live remote/IM statuses from `session.active_list`, keyed by P0-6 `(connection, profile, session_id)`. */
  remoteActiveByKey?: Readonly<Record<string, GatewayRemoteSessionStatus>>;
}

export interface SessionVisualState {
  status: SessionVisualStatus;
  /** Active (non-expired) human blockers: command/file approvals + clarifications + secret prompts. */
  pendingHumanCount: number;
  /** Active (non-expired) command/file approval requests specifically. */
  pendingApprovalCount: number;
  /** Active queued/running background subagents and running CLI delegations for this session. */
  waitingTaskCount: number;
  /** Active provider/aggregator wait statusKind when applicable. */
  waitingKind?: string;
  /** True when an error/interrupted session was specifically interrupted. */
  interrupted: boolean;
}

export function isSessionActiveStatus(status: SessionVisualStatus): boolean {
  return status === "needs_human" || status === "running" || status === "waiting";
}

export function isRuntimeRunning(runtime: ChatSessionRuntime | undefined): boolean {
  if (!runtime) return false;
  if (runtime.pendingClarifications?.length || runtime.pendingSecrets?.length) return true;
  if (
    runtime.streamStatus === "error" ||
    runtime.streamStatus === "complete" ||
    runtime.streamStatus === "idle"
  ) {
    return false;
  }
  return (
    runtime.streamStatus === "connecting" ||
    runtime.streamStatus === "streaming" ||
    runtime.pendingApprovals.length > 0 ||
    runtime.messages.some((message) =>
      message.parts.some((part) => part.type === "tool" && part.state === "running"),
    )
  );
}

/** True while any tool part in the live runtime is still executing. */
export function hasRunningTool(runtime: ChatSessionRuntime): boolean {
  return runtime.messages.some((message) =>
    message.parts.some((part) => part.type === "tool" && part.state === "running"),
  );
}

function runtimeOwnerMatches(
  sessionId: string,
  runtimeSessionId: string,
  runtimeOwnerProfile: string | undefined,
  expectedOwner: string | undefined,
): boolean {
  if (!expectedOwner) return true;
  const declared = runtimeOwnerProfile?.trim();
  if (declared) return explicitProfile(declared) === expectedOwner;
  if (isSharedSessionId(sessionId) || isSharedSessionId(runtimeSessionId)) {
    return explicitProfile(undefined) === expectedOwner;
  }
  const recorded = sessionProfileOf(runtimeSessionId) ?? sessionProfileOf(sessionId);
  return !recorded || explicitProfile(recorded) === expectedOwner;
}

function findRuntimeForSession(
  sessionId: string,
  runtimeBySession: ChatRuntimeBySession,
  ownerProfile?: string,
): ChatSessionRuntime | undefined {
  const expectedOwner = ownerProfile ? explicitProfile(ownerProfile) : undefined;
  for (const [runtimeSessionId, runtime] of Object.entries(runtimeBySession)) {
    if (!runtimeOwnerMatches(sessionId, runtimeSessionId, runtime.ownerProfile, expectedOwner)) continue;
    if (
      runtimeSessionId === sessionId ||
      resolvePersistentSessionId(runtimeSessionId) === sessionId
    ) {
      return runtime;
    }
  }
  return undefined;
}

function collectUniqueSessionEntries<T extends { id: string }>(
  sessionId: string,
  bySession: Readonly<Record<string, readonly T[]>> | undefined,
): T[] {
  if (!bySession) return [];
  const seen = new Set<string>();
  const collected: T[] = [];
  for (const [entrySessionId, items] of Object.entries(bySession)) {
    if (!items?.length) continue;
    if (
      entrySessionId === sessionId ||
      resolvePersistentSessionId(entrySessionId) === sessionId ||
      sessionIdMatches(sessionId, entrySessionId)
    ) {
      for (const item of items) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        collected.push(item);
      }
    }
  }
  return collected;
}

/**
 * Pure 5-state semantic visual status derivation shared by the left sidebar
 * and the `/history` route.
 *
 * Strict priority order:
 *   P1 needs_human > P2 running > P3 waiting > P4 error > P5 completed
 *
 * Background subagents (`subagentsBySessionAtom`) and CLI delegations
 * (`cliDelegationsBySessionAtom`) are both keyed by gateway `session_id` and
 * matched against `session.id` through `resolvePersistentSessionId` /
 * `sessionIdMatches` aliases.
 */
export function deriveSessionVisualState(
  session: SessionSummary,
  input: SessionVisualStatusInput = {},
): SessionVisualState {
  const owner = session.profile?.trim() || undefined;
  const runtime = input.runtimeBySession
    ? findRuntimeForSession(session.id, input.runtimeBySession, owner)
    : undefined;
  const summary =
    !runtime && input.summaryBySession
      ? findSummaryForSession(session.id, input.summaryBySession, owner)
      : undefined;
  const remoteStatus = input.remoteActiveByKey
    ? input.remoteActiveByKey[scopedSessionKey({ id: session.id, profile: owner })]
    : undefined;

  const streamStatus: StreamStatus | undefined = runtime?.streamStatus ?? summary?.streamStatus;
  const isTerminalRuntime = streamStatus === "complete" || streamStatus === "error";

  const pendingApprovalCount = runtime
    ? runtime.pendingApprovals.filter((item) => !item.expired).length
    : (summary?.pendingApprovalCount ?? 0);
  const pendingClarificationCount = runtime
    ? (runtime.pendingClarifications?.length ?? 0)
    : (summary?.pendingClarificationCount ?? 0);
  const pendingSecretCount = runtime
    ? (runtime.pendingSecrets?.length ?? 0)
    : (summary?.pendingSecretCount ?? 0);
  const pendingHumanCount =
    pendingApprovalCount + pendingClarificationCount + pendingSecretCount;

  const subagents = subagentsForProfile(
    collectUniqueSessionEntries(session.id, input.subagentsBySession),
    explicitProfile(owner),
  );
  const cliDelegations = delegationsForProfile(
    collectUniqueSessionEntries(session.id, input.cliDelegationsBySession),
    explicitProfile(owner),
  );
  const activeSubagents = subagents.filter(
    (item) => item.status === "queued" || item.status === "running",
  ).length;
  const activeCliDelegations = cliDelegations.filter(
    (item) => item.status === "running",
  ).length;
  const waitingTaskCount = activeSubagents + activeCliDelegations;

  const rawWaitingKind = runtime ? runtime.statusKind : summary?.waitingKind;
  const waitingKind =
    !isTerminalRuntime && rawWaitingKind && WAITING_RUNTIME_STATUS_KINDS.has(rawWaitingKind)
      ? rawWaitingKind
      : undefined;

  const runtimeInterrupted = runtime ? runtime.interrupted === true : summary?.interrupted === true;
  const interrupted = runtimeInterrupted || session.end_reason === "interrupted";
  const runningTool = runtime
    ? !isTerminalRuntime && hasRunningTool(runtime)
    : Boolean(!isTerminalRuntime && summary?.hasRunningTool);
  const streamActive = streamStatus === "connecting" || streamStatus === "streaming";
  const hasLiveRecord = Boolean(runtime || summary);
  const firstTurnActiveFallback =
    !hasLiveRecord && session.is_active === true && session.message_count === 0;

  // P1: Needs human confirmation (non-expired approvals, clarifications, secret prompts, or remote waiting/needs_human)
  if (pendingHumanCount > 0 || remoteStatus === "waiting" || remoteStatus === "needs_human") {
    return {
      status: "needs_human",
      pendingHumanCount: pendingHumanCount > 0 ? pendingHumanCount : 1,
      pendingApprovalCount,
      waitingTaskCount,
      waitingKind,
      interrupted: false,
    };
  }

  // P2: Actively running (connecting/streaming, running tool, remote active_list working/starting, or first-turn fallback).
  // When the backend explicitly signals a provider/MoA wait statusKind during a
  // live stream without an active tool, yield to P3 waiting so those wait phases
  // remain observable instead of being permanently shadowed by streamStatus="streaming".
  const isProviderWaiting = Boolean(
    waitingKind && !runningTool && streamStatus !== "connecting",
  );
  const remoteRunning =
    remoteStatus === "working" || remoteStatus === "starting" || remoteStatus === "running";
  if ((streamActive && !isProviderWaiting) || runningTool || remoteRunning || firstTurnActiveFallback) {
    return {
      status: "running",
      pendingHumanCount: 0,
      pendingApprovalCount: 0,
      waitingTaskCount,
      waitingKind,
      interrupted: false,
    };
  }

  // P3: Waiting / background monitoring (provider wait/retry/MoA aggregation or active subagents/CLI delegations)
  if (waitingKind || waitingTaskCount > 0) {
    return {
      status: "waiting",
      pendingHumanCount: 0,
      pendingApprovalCount: 0,
      waitingTaskCount,
      waitingKind,
      interrupted: false,
    };
  }

  // P4: Error or interrupted
  if (
    streamStatus === "error" ||
    runtimeInterrupted ||
    session.end_reason === "error" ||
    session.end_reason === "interrupted"
  ) {
    return {
      status: "error",
      pendingHumanCount: 0,
      pendingApprovalCount: 0,
      waitingTaskCount: 0,
      interrupted,
    };
  }

  // P5: Completed (default for all normal historical sessions)
  return {
    status: "completed",
    pendingHumanCount: 0,
    pendingApprovalCount: 0,
    waitingTaskCount: 0,
    interrupted: false,
  };
}

export function deriveSessionVisualStatus(
  session: SessionSummary,
  input: SessionVisualStatusInput = {},
): SessionVisualStatus {
  return deriveSessionVisualState(session, input).status;
}

export function isSessionRunning(
  session: SessionSummary,
  runtimeBySession: ChatRuntimeBySession = {},
): boolean {
  const runtime = findRuntimeForSession(session.id, runtimeBySession);
  if (runtime) return isRuntimeRunning(runtime);

  return session.is_active === true && session.message_count === 0;
}

function unixSecondsFromRuntimeMs(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return Math.floor(Date.now() / 1000);
  }
  // Runtime timestamps are created from Date.now() in the renderer, while the
  // REST session API reports Unix seconds. Keep small test fixtures untouched.
  return value > 100_000_000_000 ? Math.floor(value / 1000) : value;
}

function textFromPart(part: HermesMessagePart): string {
  if (part.type === "text" || part.type === "reasoning" || part.type === "progress") {
    return part.text;
  }
  if (part.type === "notice") return part.text;
  if (part.type === "image") {
    return part.alt || part.name || part.title || "";
  }
  if (part.type === "tool") return part.name;
  return "";
}

function compactText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function messageText(message: HermesUIMessage): string {
  return compactText(message.parts.map(textFromPart).filter(Boolean).join(" "));
}

function firstUserPreview(runtime: ChatSessionRuntime): string | undefined {
  const user = runtime.messages.find((message) => message.role === "user");
  const preview = user ? messageText(user) : "";
  return preview || undefined;
}

function runtimeStartedAt(runtime: ChatSessionRuntime): number {
  const firstMessageCreatedAt = runtime.messages[0]?.createdAt;
  return unixSecondsFromRuntimeMs(runtime.turnStartedAt ?? firstMessageCreatedAt ?? runtime.updatedAt);
}

function sessionMatchesRuntimeId(session: SessionSummary, runtimeSessionId: string): boolean {
  const persistentSessionId = resolvePersistentSessionId(runtimeSessionId);
  return (
    session.id === runtimeSessionId ||
    session.id === persistentSessionId ||
    resolvePersistentSessionId(session.id) === persistentSessionId
  );
}

export function sessionIdMatches(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  return resolveSessionIdAliases(a, { includeExpired: true }).includes(b);
}

function liveRuntimeSessionSummary(
  sessionId: string,
  runtime: ChatSessionRuntime,
): SessionSummary | null {
  if (!isRuntimeRunning(runtime)) return null;
  const persistentSessionId = resolvePersistentSessionId(sessionId) ?? sessionId;
  const preview = firstUserPreview(runtime);
  const model = runtime.messages.find((message) => message.metadata?.model)?.metadata?.model ?? "";

  return {
    id: persistentSessionId,
    source: "gateway",
    user_id: null,
    model,
    title: null,
    preview,
    started_at: runtimeStartedAt(runtime),
    ended_at: null,
    end_reason: null,
    message_count: runtime.messages.length,
    input_tokens: 0,
    output_tokens: 0,
    estimated_cost_usd: null,
    is_active: true,
  };
}

export function mergeLiveRuntimeSessions(
  sessions: readonly SessionSummary[],
  runtimeBySession: ChatRuntimeBySession = {},
): SessionSummary[] {
  const merged = [...sessions];
  const synthetic: SessionSummary[] = [];

  for (const [runtimeSessionId, runtime] of Object.entries(runtimeBySession)) {
    if (merged.some((session) => sessionMatchesRuntimeId(session, runtimeSessionId))) {
      continue;
    }
    const summary = liveRuntimeSessionSummary(runtimeSessionId, runtime);
    if (summary) synthetic.push(summary);
  }

  synthetic.sort((a, b) => b.started_at - a.started_at);
  return [...synthetic, ...merged];
}

export interface ChatSessionSummary {
  ownerProfile?: string;
  sessionTitle?: ChatSessionRuntime["sessionTitle"];
  running: boolean;
  streamStatus: StreamStatus;
  pendingApprovalCount: number;
  pendingClarificationCount?: number;
  pendingSecretCount?: number;
  hasRunningTool?: boolean;
  waitingKind?: string;
  interrupted?: boolean;
  startedAt: number;
  model: string;
  preview?: string;
  /** Clean single-line preview of the latest settled message (only populated when not running to avoid 60 FPS churn). */
  latestMessagePreview?: string;
  /** Latest discrete live status phrase from the runtime (e.g. tool/wait status). */
  statusMessage?: string;
  messageCount: number;
}

export type ChatSessionSummaryMap = Record<string, ChatSessionSummary>;

function latestSettledMessagePreview(runtime: ChatSessionRuntime): string | undefined {
  for (let i = runtime.messages.length - 1; i >= 0; i -= 1) {
    const message = runtime.messages[i];
    if (message.role !== "assistant") continue;
    const text = compactText(
      message.parts
        .filter((part): part is Extract<HermesMessagePart, { type: "text" | "notice" }> => part.type === "text" || part.type === "notice")
        .map((part) => part.text)
        .filter(Boolean)
        .join(" "),
    );
    const cleaned = stripMarkdownPreview(text, 120);
    if (cleaned) return cleaned;
  }
  for (let i = runtime.messages.length - 1; i >= 0; i -= 1) {
    const message = runtime.messages[i];
    if (message.role !== "user") continue;
    const cleaned = stripMarkdownPreview(messageText(message), 120);
    if (cleaned) return cleaned;
  }
  return undefined;
}

function buildChatSessionSummary(runtime: ChatSessionRuntime): ChatSessionSummary {
  const running = isRuntimeRunning(runtime);
  const isTerminalRuntime = runtime.streamStatus === "complete" || runtime.streamStatus === "error";
  const waitingKind =
    !isTerminalRuntime && runtime.statusKind && WAITING_RUNTIME_STATUS_KINDS.has(runtime.statusKind)
      ? runtime.statusKind
      : undefined;
  const statusMessage = runtime.statusMessage?.trim() || undefined;
  return {
    running,
    ownerProfile: runtime.ownerProfile,
    sessionTitle: runtime.sessionTitle,
    streamStatus: runtime.streamStatus,
    pendingApprovalCount: runtime.pendingApprovals.filter((item) => !item.expired).length,
    pendingClarificationCount: runtime.pendingClarifications?.length ?? 0,
    pendingSecretCount: runtime.pendingSecrets?.length ?? 0,
    hasRunningTool: !isTerminalRuntime && hasRunningTool(runtime),
    waitingKind,
    interrupted: runtime.interrupted === true,
    startedAt: running ? runtimeStartedAt(runtime) : 0,
    model: running
      ? runtime.messages.find((message) => message.metadata?.model)?.metadata?.model ?? ""
      : "",
    preview: running ? firstUserPreview(runtime) : undefined,
    latestMessagePreview: !running ? latestSettledMessagePreview(runtime) : undefined,
    statusMessage,
    messageCount: running ? runtime.messages.length : 0,
  };
}

function sameChatSessionSummary(a: ChatSessionSummary | undefined, b: ChatSessionSummary): boolean {
  return Boolean(
    a &&
      a.running === b.running &&
      a.ownerProfile === b.ownerProfile &&
      a.sessionTitle === b.sessionTitle &&
      a.streamStatus === b.streamStatus &&
      a.pendingApprovalCount === b.pendingApprovalCount &&
      a.pendingClarificationCount === b.pendingClarificationCount &&
      a.pendingSecretCount === b.pendingSecretCount &&
      a.hasRunningTool === b.hasRunningTool &&
      a.waitingKind === b.waitingKind &&
      a.interrupted === b.interrupted &&
      a.startedAt === b.startedAt &&
      a.model === b.model &&
      a.preview === b.preview &&
      a.latestMessagePreview === b.latestMessagePreview &&
      a.statusMessage === b.statusMessage &&
      a.messageCount === b.messageCount,
  );
}

/**
 * Lightweight, referentially-stable summary of live session status.
 *
 * Returns the exact previous map reference whenever streaming text/reasoning
 * deltas do not change discrete session state (running / pending approvals /
 * message count), shielding Sidebar, Panel, History, and TaskCard from 60 FPS
 * re-renders while an assistant reply streams.
 */
const prevSummaryMapByStore = new WeakMap<ChatRuntimeBySession, ChatSessionSummaryMap>();
let lastSummaryMap: ChatSessionSummaryMap = {};

export const chatSessionSummaryMapAtom = atom<ChatSessionSummaryMap>((get) => {
  const runtimeBySession = get(chatRuntimeBySessionAtom);
  const cached = prevSummaryMapByStore.get(runtimeBySession);
  if (cached) return cached;

  const entries = Object.entries(runtimeBySession);
  const prevKeys = Object.keys(lastSummaryMap);
  let changed = entries.length !== prevKeys.length;
  const next: ChatSessionSummaryMap = {};

  for (const [sessionId, runtime] of entries) {
    const candidate = buildChatSessionSummary(runtime);
    const prev = lastSummaryMap[sessionId];
    if (sameChatSessionSummary(prev, candidate)) {
      next[sessionId] = prev!;
    } else {
      changed = true;
      next[sessionId] = candidate;
    }
  }

  const result = changed ? next : lastSummaryMap;
  if (changed) lastSummaryMap = result;
  prevSummaryMapByStore.set(runtimeBySession, result);
  return result;
});

export function findSummaryForSession(
  sessionId: string,
  summaryBySession: ChatSessionSummaryMap,
  ownerProfile?: string,
): ChatSessionSummary | undefined {
  const expectedOwner = ownerProfile ? explicitProfile(ownerProfile) : undefined;
  const direct = summaryBySession[sessionId];
  if (direct && runtimeOwnerMatches(sessionId, sessionId, direct.ownerProfile, expectedOwner)) {
    return direct;
  }
  for (const [runtimeSessionId, summary] of Object.entries(summaryBySession)) {
    if (!runtimeOwnerMatches(sessionId, runtimeSessionId, summary.ownerProfile, expectedOwner)) continue;
    if (resolvePersistentSessionId(runtimeSessionId) === sessionId) {
      return summary;
    }
  }
  return undefined;
}

export function isSessionRunningFromSummary(
  session: SessionSummary,
  summaryBySession: ChatSessionSummaryMap = {},
): boolean {
  const summary = findSummaryForSession(
    session.id,
    summaryBySession,
    session.profile?.trim() || undefined,
  );
  if (summary) return summary.running;
  return session.is_active === true && session.message_count === 0;
}

export function mergeLiveRuntimeSummaries(
  sessions: readonly SessionSummary[],
  summaryBySession: ChatSessionSummaryMap = {},
): SessionSummary[] {
  const merged = [...sessions];
  const synthetic: SessionSummary[] = [];

  for (const [runtimeSessionId, summary] of Object.entries(summaryBySession)) {
    if (!summary.running) continue;
    const { sessionTitle, ownerProfile } = summary;
    if (sessionTitle && (!ownerProfile || sessionTitle.ownerKey !== sessionOwnerKey(ownerProfile, sessionTitle.id))) continue;
    if (merged.some((session) => (!ownerProfile || !session.profile || session.profile === ownerProfile) &&
      sessionMatchesRuntimeId(session, runtimeSessionId))) {
      continue;
    }
    const persistentSessionId = resolvePersistentSessionId(runtimeSessionId) ?? runtimeSessionId;
    synthetic.push({
      id: sessionTitle?.id ?? persistentSessionId,
      profile: ownerProfile,
      source: "gateway",
      user_id: null,
      model: summary.model,
      title: sessionTitle?.title ?? null,
      preview: summary.preview,
      started_at: summary.startedAt,
      ended_at: null,
      end_reason: null,
      message_count: summary.messageCount,
      input_tokens: 0,
      output_tokens: 0,
      estimated_cost_usd: null,
      is_active: true,
    });
  }

  synthetic.sort((a, b) => b.started_at - a.started_at);
  return [...synthetic, ...merged];
}
