import { stoppingTurnsAtom } from "./stopping-turn";
import { toolResultError } from "@/lib/tool-result";
import { atom, type Atom } from "jotai";
import { sessionStorageKey } from "@/lib/connection-scope";
import {
  ApprovalBoundary,
  ApprovalFileDiff,
  ApprovalRuleProposal,
  type GatewayEvent,
  type GatewayMessageUsageT,
  type HermesMessageMetadata,
  type HermesMessagePart,
  type HermesUIMessage,
} from "@hermes/protocol";
import type { ConnectionState } from "@/lib/gateway-client";
import {
  normalizeCliThinkingProgress,
  normalizeReasoningText,
} from "@/lib/reasoning-filter";
import {
  dedupeImageParts,
  imagePartFromSource,
} from "@/lib/message-images";
import { notifyFromGatewayEvent } from "@/lib/notifications";
import { resolvePersistentSessionId } from "@/lib/session-map";
import { getUiTurnStats, readUiValue, recordUiTurnStats, removeUiValue, stableTextHash, writeUiValue } from "@/lib/ui-store";
import {
  countersFromGatewayUsage,
  countersFromMetadata,
  diffSessionUsage,
  turnUsageFromCore,
  type TurnUsage,
  type UsageCounters,
} from "@/lib/turn-usage";
import { queryClient } from "@/lib/query-client";
import { readSessionModelOverride } from "@/lib/session-model-override";
import { readLastUsedModel } from "@/lib/last-used-model";
import { routeCliDelegationGatewayEventAtom } from "@/stores/cli-delegations";
import { routeSubagentGatewayEventAtom } from "@/stores/subagents";

export interface ToolEntry {
  tool_id: string;
  name: string;
  context?: string;
  preview?: string;
  summary?: string;
  error?: string;
  status: "running" | "done" | "error";
  startedAt: number;
  completedAt?: number;
}

export interface ImageEntry {
  url?: string;
  alt?: string;
  title?: string;
  name?: string;
  mimeType?: string;
}

export type AssistantTurnBlock =
  | { type: "text"; text: string }
  | { type: "reasoning"; text: string }
  | { type: "progress"; text: string }
  | { type: "image"; image: ImageEntry }
  | { type: "tool"; tool: ToolEntry }
  | { type: "moa_reference"; label: string; text: string; index?: number; count?: number }
  | { type: "steer"; text: string };

export interface PendingApproval {
  requestId: string;
  sessionId: string;
  command: string;
  reason?: string;
  /** P0-2: Guarded file write unified diff preview (redacted server-side). */
  fileDiff?: ApprovalFileDiff;
  /** P0-2: Execution backend/location identifier ("local", "docker", "ssh", "device", ...). */
  runsOn?: string;
  /** P0-2: Execution sandbox boundary facts. */
  boundary?: ApprovalBoundary;
  /** P0-2: Policy explanation line. */
  why?: string;
  /** P0-2: Narrow command pattern rule proposal eligible for saving after expiration. */
  ruleProposal?: ApprovalRuleProposal;
  /** P0-2: True after approval.expire when a saveable rule_proposal keeps the card visible. */
  expired?: boolean;
}

export interface PendingSecretPrompt {
  requestId: string;
  sessionId: string;
  kind: "sudo" | "secret";
  /** sudo：要执行的命令（服务端已脱敏，旧内核不给）。 */
  command?: string;
  /** secret：要写入的环境变量名与提示语。 */
  envVar?: string;
  prompt?: string;
}

export interface ClarificationQuestion {
  qid: string;
  question: string;
  choices: string[];
  multiSelect: boolean;
}

export interface PendingClarification {
  requestId: string;
  sessionId: string;
  question: string;
  choices: string[];
  multiSelect: boolean;
  /** 批量提问的各题，按提问顺序；单题卡片没有这个字段。 */
  questions?: ClarificationQuestion[];
  /** 批量提问里已答的题：qid → 答案（空字符串表示跳过，也算已答）。 */
  answers?: Record<string, string>;
}

export type StreamStatus = "idle" | "connecting" | "streaming" | "complete" | "error";

export interface ChatSessionRuntime {
  /** Counts distinct locally submitted turns even after their optimistic rows have drained. */
  localPromptCount?: number;
  messages: HermesUIMessage[];
  streamStatus: StreamStatus;
  pendingApprovals: PendingApproval[];
  pendingClarifications?: PendingClarification[];
  /** sudo 密码 / 密钥输入（旧内核 sudo.request、secret.request；新内核 sudo、secret 服务端请求）。 */
  pendingSecrets?: PendingSecretPrompt[];
  /** P0-2: Per-session restart-free YOLO toggle synced via session.info / session.resume / config.set("yolo"). */
  sessionYolo?: boolean;
  statusMessage: string;
  statusKind?: string;
  statusUpdatedAt?: number;
  updatedAt: number;
  /**
   * Wall-clock ms of the last *backend* event reduced for this session. Unlike
   * {@link updatedAt} (also bumped by local atom mutations like manual
   * interrupt / reset), this only advances when the gateway actually sends
   * something, so the stall watchdog can tell a live turn apart from a wedged
   * one where the backend has gone completely silent. See `session-activity.ts`.
   */
  lastActivityAt?: number;
  /** Advances only on an explicit successful gateway receipt for this session. */
  normalCompletionCount?: number;
  turnStartedAt?: number;
  turnFirstTokenAt?: number;
  /**
   * 本回合是 resume / 重连之后接上的：开头的增量没看到，首 token 时间无法
   * 测量。为真时不记录 TTFT（而不是记成 0ms）。
   */
  turnJoinedMidway?: boolean;
  activeAssistantId?: string;
  interrupted?: boolean;
  /**
   * 最近一次结束的回合（message.complete / error / 自愈收尾）。之后到达的、
   * 属于它（或不带 turn_id）的迟到流式事件一律丢弃：不新建助手消息，也不把
   * 会话改回进行中。本地发起新回合（startPrompt）时清除。
   */
  settledTurn?: { at: number; turnId?: string };
  /** 最近结束的几个回合的编号：它们的迟到事件按编号丢弃，不会写进后来的回合。 */
  settledTurnIds?: string[];
  /** 已处理的最后一个事件序号（Core 按会话递增）。重连时从这里补漏掉的事件。 */
  lastEventSeq?: number;
  /**
   * 回合结束后收到的 message.start。先只记下来，等这一回合真的有内容
   * （正文、推理、工具）时才开新回合：迟到或重复的 start 后面只跟空的
   * thinking/reasoning 增量，不能把会话卡在「正在输出」。
   */
  pendingTurnStart?: { at: number; turnId?: string; messageId?: string };
}

export type ChatRuntimeBySession = Record<string, ChatSessionRuntime>;

type HermesToolPart = Extract<HermesMessagePart, { type: "tool" }>;

export const gwConnectionAtom = atom<ConnectionState>("idle");
const GW_SESSION_ID_KEY = "hermes.gateway-session-id";

const gwSessionIdBaseAtom = atom<string | null>(
  readUiValue<string | null>(sessionStorageKey(GW_SESSION_ID_KEY), null),
);

/**
 * The live gateway session ID assigned by the backend on session.create or
 * session.resume. Persisted to the UI store so an in-flight turn can be
 * reattached after page refresh (F5).
 *
 * Setting to `null` removes the persisted key so a stale gateway session ID
 * doesn't linger after the turn completes or is explicitly closed.
 */
export const gwSessionIdAtom = atom(
  (get) => get(gwSessionIdBaseAtom),
  (_get, set, next: string | null) => {
    set(gwSessionIdBaseAtom, next);
    if (next) {
      writeUiValue(sessionStorageKey(GW_SESSION_ID_KEY), next);
    } else {
      removeUiValue(sessionStorageKey(GW_SESSION_ID_KEY));
    }
  },
);

export const chatRuntimeBySessionAtom = atom<ChatRuntimeBySession>({});

/** Shared immutable empty runtime so idle session selectors never allocate a fresh object on every unrelated update. */
export const EMPTY_CHAT_RUNTIME: ChatSessionRuntime = Object.freeze({
  messages: Object.freeze([]) as unknown as HermesUIMessage[],
  streamStatus: "idle" as const,
  pendingApprovals: Object.freeze([]) as unknown as PendingApproval[],
  statusMessage: "",
  updatedAt: 0,
});

/** Narrow derived atom for the active gateway session's stream status (string equality prevents 60 FPS re-renders on text deltas). */
export const activeGwStreamStatusAtom = atom<StreamStatus>((get) => {
  const id = get(gwSessionIdAtom);
  if (!id) return "idle";
  return get(chatRuntimeBySessionAtom)[id]?.streamStatus ?? "idle";
});

const SESSION_ATOM_CACHE_LIMIT = 64;
const sessionRuntimeAtomCache = new Map<string, Atom<ChatSessionRuntime>>();
const sessionStreamStatusAtomCache = new Map<string, Atom<StreamStatus>>();

function touchLru<T>(cache: Map<string, T>, key: string, value: T): T {
  cache.delete(key);
  cache.set(key, value);
  if (cache.size > SESSION_ATOM_CACHE_LIMIT) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) cache.delete(oldestKey);
  }
  return value;
}

/**
 * Per-session derived runtime atom (bounded LRU cache). Subscribers to one
 * session receive the exact same `ChatSessionRuntime` reference (or
 * `EMPTY_CHAT_RUNTIME`) while unrelated sessions stream at 60 FPS.
 */
export function getSessionRuntimeAtom(sessionId: string | null | undefined): Atom<ChatSessionRuntime> {
  if (!sessionId) return emptyRuntimeAtom;
  const cached = sessionRuntimeAtomCache.get(sessionId);
  if (cached) return touchLru(sessionRuntimeAtomCache, sessionId, cached);
  const created = atom((get) => get(chatRuntimeBySessionAtom)[sessionId] ?? EMPTY_CHAT_RUNTIME);
  return touchLru(sessionRuntimeAtomCache, sessionId, created);
}

const emptyRuntimeAtom: Atom<ChatSessionRuntime> = atom(() => EMPTY_CHAT_RUNTIME);
const idleStreamStatusAtom: Atom<StreamStatus> = atom(() => "idle" as StreamStatus);

/** Per-session derived stream-status atom (string equality prevents token-level re-renders). */
export function getSessionStreamStatusAtom(sessionId: string | null | undefined): Atom<StreamStatus> {
  if (!sessionId) return idleStreamStatusAtom;
  const cached = sessionStreamStatusAtomCache.get(sessionId);
  if (cached) return touchLru(sessionStreamStatusAtomCache, sessionId, cached);
  const created = atom<StreamStatus>(
    (get) => get(chatRuntimeBySessionAtom)[sessionId]?.streamStatus ?? "idle",
  );
  return touchLru(sessionStreamStatusAtomCache, sessionId, created);
}

/** Maximum number of session runtimes kept resident in memory before idle LRU pruning runs. */
export const MAX_CACHED_SESSION_RUNTIMES = 24;

function isSessionRuntimeEvictable(runtime: ChatSessionRuntime): boolean {
  if (runtime.streamStatus === "streaming" || runtime.streamStatus === "connecting") return false;
  if (runtime.pendingApprovals.length > 0) return false;
  if ((runtime.pendingClarifications?.length ?? 0) > 0) return false;
  if ((runtime.pendingSecrets?.length ?? 0) > 0) return false;
  if (runtime.messages.some(isPersistentErrorNotice)) return false;
  return true;
}

/**
 * Evict the oldest idle background session runtimes once the map exceeds
 * `maxSessions`, preventing unbounded heap growth during multi-day desktop
 * uptime. Never evicts pinned sessions, active/reconnecting turns, sessions
 * with pending approvals/clarifications/secrets, or unread persistent errors.
 */
export function pruneIdleSessionRuntimes(
  state: ChatRuntimeBySession,
  pinnedSessionIds: Iterable<string | null | undefined> = [],
  maxSessions = MAX_CACHED_SESSION_RUNTIMES,
): ChatRuntimeBySession {
  const keys = Object.keys(state);
  if (keys.length <= maxSessions) return state;

  const pinned = new Set<string>();
  for (const id of pinnedSessionIds) {
    if (id) pinned.add(id);
  }

  const evictable: Array<[string, number]> = [];
  for (const id of keys) {
    if (pinned.has(id)) continue;
    const rt = state[id];
    if (rt && isSessionRuntimeEvictable(rt)) {
      evictable.push([id, rt.updatedAt]);
    }
  }
  if (evictable.length === 0) return state;

  const excess = keys.length - maxSessions;
  evictable.sort((a, b) => a[1] - b[1]);
  const toDrop = new Set(evictable.slice(0, excess).map(([id]) => id));
  if (toDrop.size === 0) return state;

  const next: ChatRuntimeBySession = {};
  for (const id of keys) {
    if (!toDrop.has(id)) next[id] = state[id]!;
  }
  return next;
}

// Profile switches and backup restores replace the Core process. Its gateway
// IDs no longer exist, even when we later return to a previously opened profile.
// Keep the durable ID map so old deep links can resume their stored sessions.
export const resetGatewaySessionsAtom = atom(null, (_get, set) => {
  set(gwSessionIdAtom, null);
  set(chatRuntimeBySessionAtom, {});
});

const GENERIC_TURN_FAILURE_TEXT =
  "模型调用失败。常见原因是 API Key 失效、没有这个模型的权限，或者网络连不上服务商。请到“模型”页检查后重试。";
const PROVIDER_STATUS_KINDS = new Set([
  "provider_wait",
  "provider_retry",
  "provider_stalled",
  "tool_generating",
  "moa_reference",
  "moa_aggregating",
]);
const OPTIMISTIC_ASSISTANT_PROGRESS = "正在唤醒 Hermes…";

export function createEmptyChatRuntime(now = Date.now()): ChatSessionRuntime {
  return {
    messages: [],
    streamStatus: "idle",
    pendingApprovals: [],
    statusMessage: "",
    updatedAt: now,
  };
}

function assistantClientId(now: number): string {
  return `live-assistant-${now}`;
}

function userClientId(now: number): string {
  return `live-user-${now}`;
}

function systemClientId(now: number): string {
  return `live-system-${now}`;
}

function payloadOf(event: GatewayEvent): Record<string, any> {
  return event.payload && typeof event.payload === "object"
    ? event.payload as Record<string, any>
    : {};
}

function pickErrorText(payload: Record<string, any>, fallback = GENERIC_TURN_FAILURE_TEXT): string {
  for (const key of ["error", "message", "warning", "detail"] as const) {
    const value = payload[key];
    if (typeof value === "string" && value.trim().length > 0) return value.trim();
  }
  return fallback;
}

function resetStream(runtime: ChatSessionRuntime, now: number): ChatSessionRuntime {
  return {
    ...runtime,
    pendingClarifications: [],
    pendingSecrets: [],
    statusMessage: "",
    statusKind: undefined,
    statusUpdatedAt: undefined,
    activeAssistantId: undefined,
    pendingTurnStart: undefined,
    turnStartedAt: undefined,
    turnFirstTokenAt: undefined,
    turnJoinedMidway: undefined,
    updatedAt: now,
  };
}

function isProviderStatusKind(kind: string | undefined): boolean {
  return kind !== undefined && PROVIDER_STATUS_KINDS.has(kind);
}

function clearProviderStatus(runtime: ChatSessionRuntime): ChatSessionRuntime {
  if (!isProviderStatusKind(runtime.statusKind)) return runtime;
  return {
    ...runtime,
    statusMessage: "",
    statusKind: undefined,
    statusUpdatedAt: undefined,
  };
}

function sessionIdFor(runtime: ChatSessionRuntime, event: GatewayEvent): string {
  return event.session_id ?? runtime.messages[0]?.sessionId ?? "";
}

function isStreamingStatus(status: StreamStatus): boolean {
  return status === "streaming" || status === "connecting";
}

function textFromParts(parts: HermesMessagePart[]): string {
  return parts
    .filter((part): part is Extract<HermesMessagePart, { type: "text" }> => part.type === "text")
    .map((part) => part.text)
    .join("");
}

function reasoningFromParts(parts: HermesMessagePart[]): string {
  return parts
    .filter((part): part is Extract<HermesMessagePart, { type: "reasoning" }> => part.type === "reasoning")
    .map((part) => part.text)
    .join("");
}

function looseComparableText(value: string | undefined): string {
  return (value ?? "")
    .replace(/\s+/g, "")
    .replace(/[*_`~]/g, "")
    .replace(/[，。！？、：；,.!?:;"'“”‘’（）()[\]{}<>《》\-—–]/g, "")
    .toLowerCase();
}

function withoutProgressParts(parts: HermesMessagePart[]): HermesMessagePart[] {
  return parts.filter((part) => part.type !== "progress");
}

function imagePartsFromPayload(payload: Record<string, any>): HermesMessagePart[] {
  const sources = Array.isArray(payload.images)
    ? payload.images
    : payload.image !== undefined
      ? [payload.image]
      : payload.image_url !== undefined
        ? [payload.image_url]
        : [];

  return dedupeImageParts(
    sources.flatMap((source: unknown, index: number) => {
      const part = imagePartFromSource(source, `image-${index + 1}`);
      return part ? [part] : [];
    }),
  );
}

function appendImageParts(parts: HermesMessagePart[], images: HermesMessagePart[]): HermesMessagePart[] {
  if (!images.length) return parts;
  const progressIndex = parts.findIndex((part) => part.type === "progress");
  const base = progressIndex === -1
    ? parts
    : [...parts.slice(0, progressIndex), ...parts.slice(progressIndex + 1)];
  const currentImages = base.filter((part): part is Extract<HermesMessagePart, { type: "image" }> =>
    part.type === "image"
  );
  const nextImages = dedupeImageParts([
    ...currentImages,
    ...images.filter((part): part is Extract<HermesMessagePart, { type: "image" }> => part.type === "image"),
  ]);
  const imageKeys = new Set(nextImages.map((part) => part.url || part.path || part.name || part.alt).filter(Boolean));
  const withoutDuplicateImages = base.filter((part) => {
    if (part.type !== "image") return true;
    const key = part.url || part.path || part.name || part.alt;
    return !key || !imageKeys.has(key);
  });
  const merged = [...withoutDuplicateImages, ...nextImages];
  return progressIndex === -1
    ? merged
    : [
      ...merged.slice(0, progressIndex),
      parts[progressIndex]!,
      ...merged.slice(progressIndex),
    ];
}

function terminateRunningTools(parts: HermesMessagePart[]): HermesMessagePart[] {
  let changed = false;
  const next = parts.map((part) => {
    if (part.type === "tool" && part.state === "running") {
      changed = true;
      return { ...part, state: "error" as const };
    }
    return part;
  });
  return changed ? next : parts;
}

function appendTextPart(parts: HermesMessagePart[], text: string): HermesMessagePart[] {
  if (!text) return parts;
  const next = withoutProgressParts(parts);
  const last = next[next.length - 1];
  if (last?.type === "text") {
    next[next.length - 1] = { ...last, text: last.text + text };
  } else {
    next.push({ type: "text", text });
  }
  return next;
}

function appendReasoningPart(parts: HermesMessagePart[], text: string): HermesMessagePart[] {
  if (!text) return parts;
  const next = withoutProgressParts(parts);
  const last = next[next.length - 1];
  if (last?.type === "reasoning") {
    next[next.length - 1] = { ...last, text: last.text + text };
  } else {
    next.push({ type: "reasoning", text });
  }
  return next;
}

function upsertFinalSegmentReasoning(parts: HermesMessagePart[], text: string): HermesMessagePart[] {
  let start = 0;
  parts.forEach((part, index) => {
    if (part.type === "tool" || part.type === "steer") start = index + 1;
  });
  const existing = parts.findIndex((part, index) => index >= start && part.type === "reasoning");
  if (existing !== -1) {
    return parts.map((part, index) => (index === existing ? { type: "reasoning", text } : part));
  }
  // 这一步没有流式推理：插在最后一段的开头（推理先于正文）。
  return [...parts.slice(0, start), { type: "reasoning", text }, ...parts.slice(start)];
}

function upsertProgressPart(parts: HermesMessagePart[], text: string): HermesMessagePart[] {
  if (!text) return parts;
  const index = parts.findIndex((part) => part.type === "progress");
  if (index === -1) return [...parts, { type: "progress", text }];
  return parts.map((part, idx) =>
    idx === index && part.type === "progress" ? { ...part, text } : part,
  );
}

function appendToolPart(parts: HermesMessagePart[], tool: HermesToolPart): HermesMessagePart[] {
  const progressIndex = parts.findIndex((part) => part.type === "progress");
  if (progressIndex === -1) return [...parts, tool];
  return [
    ...parts.slice(0, progressIndex),
    tool,
    ...parts.slice(progressIndex),
  ];
}

function mergeFinalTextPart(parts: HermesMessagePart[], finalText: string): HermesMessagePart[] {
  if (!finalText) return parts;
  const next = withoutProgressParts(parts);
  // 工具调用与中途转向（steer）都是段落边界：final text 只代表最后一个
  // 边界之后的回答，边界之前的正文必须原样保留在原来的位置。
  let lastToolIndex = -1;
  next.forEach((part, index) => {
    if (part.type === "tool" || part.type === "steer") lastToolIndex = index;
  });
  const finalSegmentStart = lastToolIndex + 1;
  const existingFinalSegment = textFromParts(next.slice(finalSegmentStart));

  if (existingFinalSegment === finalText) return next;

  // message.complete.text is the authoritative final assistant response. In a
  // tool-bearing turn it represents only the text after the final tool call;
  // earlier commentary must remain intact. Replace that trailing text segment
  // instead of appending when streamed deltas diverge: an out-of-order WS batch
  // can otherwise produce "corrupt partial + complete final" in one live row.
  let inserted = false;
  const reconciled = next.flatMap((part, index) => {
    if (index < finalSegmentStart || part.type !== "text") return [part];
    if (inserted) return [];
    inserted = true;
    return [{ ...part, text: finalText }];
  });

  return inserted ? reconciled : [...reconciled, { type: "text", text: finalText }];
}

function findToolMatch(tool: HermesToolPart, payload: Record<string, any>): boolean {
  if (payload.tool_id) return tool.toolCallId === payload.tool_id;
  if (!payload.name) return false;
  return tool.state === "running" && tool.name === payload.name;
}

function updateToolParts(
  parts: HermesMessagePart[],
  payload: Record<string, any>,
  updater: (tool: HermesToolPart) => HermesToolPart,
): HermesMessagePart[] {
  return parts.map((part) => {
    if (part.type !== "tool" || !findToolMatch(part, payload)) return part;
    return updater(part);
  });
}

function completeToolPart(tool: HermesToolPart, payload: Record<string, any>, now: number): HermesToolPart {
  const duration = payload.duration_s;
  const completedAt =
    typeof duration === "number" && Number.isFinite(duration) && duration >= 0 && tool.startedAt
      ? tool.startedAt + duration * 1000
      : now;
  const output =
    typeof payload.inline_diff === "string"
      ? payload.inline_diff
      : typeof payload.summary === "string"
        ? payload.summary
        : tool.output;

  const errorText = (typeof payload.error === "string" && payload.error.trim())
    ? payload.error
    : toolResultError(payload.result);

  return {
    ...tool,
    state: errorText || payload.error === true ? "error" : "done",
    output,
    errorText,
    completedAt,
  };
}

function updateMessage(
  runtime: ChatSessionRuntime,
  id: string,
  updater: (message: HermesUIMessage) => HermesUIMessage | null,
): ChatSessionRuntime {
  let changed = false;
  const messages = runtime.messages.flatMap((message) => {
    if (message.id !== id) return [message];
    changed = true;
    const next = updater(message);
    return next ? [next] : [];
  });
  return changed ? { ...runtime, messages } : runtime;
}

function ensureAssistantMessage(
  runtime: ChatSessionRuntime,
  sessionId: string,
  id: string,
  now: number,
  gatewayTurnId?: string,
): ChatSessionRuntime {
  if (runtime.messages.some((message) => message.id === id)) {
    return updateMessage(runtime, id, (message) => ({
      ...message,
      ...(gatewayTurnId ? { metadata: { ...message.metadata, gatewayTurnId } } : {}),
      status: message.status === "error" ? "error" : "streaming",
    }));
  }

  const createdAt = runtime.turnStartedAt ?? now;
  return {
    ...runtime,
    messages: [
      ...runtime.messages,
      {
        id,
        sessionId,
        role: "assistant",
        createdAt,
        ...(gatewayTurnId ? { metadata: { gatewayTurnId } } : {}),
        status: "streaming",
        parts: [],
      },
    ],
  };
}

function activeAssistantId(runtime: ChatSessionRuntime, now: number): string {
  return runtime.activeAssistantId ?? assistantClientId(now);
}

function updateActiveAssistant(
  runtime: ChatSessionRuntime,
  sessionId: string,
  now: number,
  updater: (message: HermesUIMessage) => HermesUIMessage | null,
): ChatSessionRuntime {
  const id = activeAssistantId(runtime, now);
  const ensured = ensureAssistantMessage(
    { ...runtime, activeAssistantId: id },
    sessionId,
    id,
    now,
  );
  return updateMessage(ensured, id, updater);
}

function appendNoticeMessage(
  runtime: ChatSessionRuntime,
  sessionId: string,
  now: number,
  text: string,
  level: "info" | "warning" | "error" | "system",
): ChatSessionRuntime {
  const trimmed = text.trim();
  if (!trimmed) return runtime;
  return {
    ...runtime,
    messages: [
      ...runtime.messages,
      {
        id: systemClientId(now),
        sessionId,
        role: "system",
        createdAt: now,
        status: level === "error" ? "error" : "complete",
        parts: [{ type: "notice", level, text: trimmed }],
      },
    ],
  };
}

// Map backend status.update lifecycle signals to localized, user-facing text.
// Returns "" to clear the status line, undefined to leave it unchanged.
function localizeStatusUpdate(kind: string, text: string): string | undefined {
  if (kind === "compressing") return "正在压缩上下文…";
  // session.compress pins a neutral "ready" status when compaction settles —
  // surface nothing rather than a raw English "ready" string in the timeline.
  if (kind === "ready" || text === "ready") return "";
  return text || undefined;
}

function gatewayUsageMetadata(usage: GatewayMessageUsageT | undefined): HermesMessageMetadata["usage"] | undefined {
  if (!usage) return undefined;
  const next: NonNullable<HermesMessageMetadata["usage"]> = {};
  if (typeof usage.input === "number") next.tokensInput = usage.input;
  if (typeof usage.output === "number") next.tokensOutput = usage.output;
  if (typeof usage.prompt === "number") next.tokensPrompt = usage.prompt;
  if (typeof usage.completion === "number") next.tokensCompletion = usage.completion;
  if (typeof usage.total === "number") next.tokensTotal = usage.total;
  if (typeof usage.cache_read === "number") next.cacheRead = usage.cache_read;
  if (typeof usage.cache_write === "number") next.cacheWrite = usage.cache_write;
  if (typeof usage.calls === "number") next.apiCalls = usage.calls;
  if (typeof usage.context_used === "number") next.contextUsed = usage.context_used;
  if (typeof usage.context_max === "number") next.contextMax = usage.context_max;
  if (typeof usage.context_percent === "number") next.contextPercent = usage.context_percent;
  return Object.keys(next).length > 0 ? next : undefined;
}

function completionMetadata(
  payload: Record<string, any>,
  runtime: ChatSessionRuntime,
  now: number,
): HermesMessageMetadata | undefined {
  const usage =
    payload.usage && typeof payload.usage === "object"
      ? (payload.usage as GatewayMessageUsageT)
      : undefined;
  const startedAt = runtime.turnStartedAt;
  const firstTokenAt = runtime.turnFirstTokenAt;
  const timing: NonNullable<HermesMessageMetadata["timing"]> = {};
  if (typeof startedAt === "number") timing.startedAt = startedAt;
  if (typeof firstTokenAt === "number") timing.firstTokenAt = firstTokenAt;
  timing.completedAt = now;
  if (typeof startedAt === "number" && typeof firstTokenAt === "number" && firstTokenAt >= startedAt &&
      !runtime.turnJoinedMidway) {
    timing.ttftMs = firstTokenAt - startedAt;
  }
  if (typeof startedAt === "number" && now >= startedAt) {
    timing.durationMs = now - startedAt;
  }

  const metadata: HermesMessageMetadata = {};
  const usageMetadata = gatewayUsageMetadata(usage);
  if (usageMetadata) metadata.usage = usageMetadata;
  if (Object.keys(timing).length > 0) metadata.timing = timing;
  if (typeof usage?.model === "string" && usage.model) metadata.model = usage.model;
  const finishReason =
    typeof usage?.finish_reason === "string"
      ? usage.finish_reason
      : typeof payload.finish_reason === "string"
        ? payload.finish_reason
        : typeof payload.status === "string" && payload.status !== "complete"
          ? payload.status
          : undefined;
  if (finishReason) metadata.finishReason = finishReason;
  if (typeof usage?.cost_usd === "number" || usage?.cost_usd === null) {
    metadata.costUsd = usage.cost_usd;
  }
  if (typeof usage?.cost_status === "string") metadata.costStatus = usage.cost_status;

  return Object.keys(metadata).length > 0 ? metadata : undefined;
}

function finalizeAssistantParts(
  message: HermesUIMessage,
  payload: Record<string, any>,
): HermesMessagePart[] {
  let parts = withoutProgressParts(message.parts);
  const finalText = typeof payload.text === "string" ? payload.text : "";
  // payload.reasoning 是**最后一步**的推理（Core result.last_reasoning）。
  // 只放回最后一段（最后一个工具之后），绝不覆盖本轮第一段推理；旧实现
  // upsert 到第一段，多步回合里最后一步的推理会跳到最上面，没有
  // payload.reasoning 时还会把全部推理拼起来塞进第一段。
  const finalReasoning = typeof payload.reasoning === "string"
    ? normalizeReasoningText(payload.reasoning)
    : "";

  parts = mergeFinalTextPart(parts, finalText);
  if (finalReasoning) {
    parts = upsertFinalSegmentReasoning(parts, finalReasoning);
  }
  parts = appendImageParts(parts, imagePartsFromPayload(payload));

  return parts;
}

// 回合结束后仍可能到达的流式事件。Core 在回合外收到的 message.start 会新开一个
// 「回合」并给后续事件盖上这个新 turn_id，所以 turn_id 不同并不说明真有新回合；
// 只有真正的内容才能开新回合。
const SETTLED_TURN_STREAM_EVENTS = new Set([
  "message.start",
  "message.delta",
  "message.interim",
  "message.complete",
  "thinking.delta",
  "reasoning.delta",
  "reasoning.available",
  "tool.start",
  "tool.generating",
  "tool.complete",
  "moa.reference",
  "moa.aggregating",
]);

function eventTurnId(event: GatewayEvent, payload: Record<string, any>): string | undefined {
  const fromPayload = payload.turn_id;
  if (typeof fromPayload === "string" && fromPayload) return fromPayload;
  const fromEnvelope = (event as { turn_id?: unknown }).turn_id;
  return typeof fromEnvelope === "string" && fromEnvelope ? fromEnvelope : undefined;
}

function envelopeString(event: GatewayEvent, key: "message_id" | "client_message_id"): string | undefined {
  const value = (event as Record<string, unknown>)[key];
  return typeof value === "string" && value ? value : undefined;
}

export function eventSeq(event: GatewayEvent): number | undefined {
  const value = (event as { session_seq?: unknown }).session_seq;
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function rememberSettledTurn(runtime: ChatSessionRuntime, turnId: string | undefined): string[] | undefined {
  if (!turnId || runtime.settledTurnIds?.includes(turnId)) return runtime.settledTurnIds;
  return [...(runtime.settledTurnIds ?? []), turnId].slice(-50);
}

/** 本机刚发出、还不知道编号的那条乐观回复。 */
function isUnboundPrompt(message: HermesUIMessage | undefined): message is HermesUIMessage {
  return Boolean(message && message.status === "streaming" && message.metadata?.clientMessageId && !message.metadata.gatewayTurnId);
}

function bindReplyToTurn(
  runtime: ChatSessionRuntime,
  assistantId: string,
  turnId: string,
  messageId: string | undefined,
): ChatSessionRuntime {
  const index = runtime.messages.findIndex((message) => message.id === assistantId);
  if (index === -1) return runtime;
  return {
    ...runtime,
    messages: runtime.messages.map((message, at) => {
      const prompt = at === index - 1 && message.role === "user" && !message.metadata?.gatewayTurnId;
      if (at !== index && !prompt) return message;
      return {
        ...message,
        metadata: {
          ...message.metadata,
          gatewayTurnId: turnId,
          ...(messageId && !prompt ? { messageId } : {}),
          promptQueued: undefined,
        },
      };
    }),
  };
}

/**
 * 带回合编号的流式事件只写进那个回合自己的回复。
 *
 * 以前一律写进「当前活动的回复」，所以后台进程触发的回合、漏掉结束事件的上一回合，
 * 都可能写进别人的气泡。这里先按编号找到（或新建）这一回合的回复并设为当前，
 * 后面各事件的处理逻辑不变。没有编号的旧内核不受影响。
 */
function routeToTurn(
  runtime: ChatSessionRuntime,
  event: GatewayEvent,
  payload: Record<string, any>,
  sessionId: string,
  now: number,
): ChatSessionRuntime {
  if (!SETTLED_TURN_STREAM_EVENTS.has(event.type)) return runtime;
  const turnId = eventTurnId(event, payload);
  if (!turnId) return runtime;
  const active = runtime.activeAssistantId
    ? runtime.messages.find((message) => message.id === runtime.activeAssistantId)
    : undefined;
  if (active?.metadata?.gatewayTurnId === turnId) return runtime;
  const messageId = envelopeString(event, "message_id");
  const starts = event.type === "message.start";

  const known = runtime.messages.find((message) =>
    message.role === "assistant" && message.metadata?.gatewayTurnId === turnId);
  if (known) return { ...runtime, activeAssistantId: known.id };

  // 上一回合没等到结束事件的，不再显示「正在输出」。
  const closed = (list: HermesUIMessage[]) => list.map((message) =>
    message === active && message.metadata?.gatewayTurnId && message.status === "streaming"
      ? { ...message, status: "complete" as const, parts: withoutProgressParts(message.parts) }
      : message);

  // 本机刚发出、还在等回合开始的那条。
  const pending = isUnboundPrompt(active) ? active : runtime.messages.find(isUnboundPrompt);
  if (pending) {
    const mine = pending.metadata?.clientMessageId === envelopeString(event, "client_message_id") ||
      // Core 把这条消息排进了队列：上一回合结束后开始的下一个回合就是它。
      (pending.metadata?.promptQueued === true && starts);
    if (mine) {
      return bindReplyToTurn({ ...runtime, messages: closed(runtime.messages), activeAssistantId: pending.id }, pending.id, turnId, messageId);
    }
  } else if (active && !active.metadata?.gatewayTurnId) {
    return bindReplyToTurn(runtime, active.id, turnId, messageId);
  }

  // 别的回合（后台进程通知等），单独一条，排在还没轮到的提问前面。
  const messages = closed(runtime.messages);
  const pendingAt = pending ? messages.findIndex((message) => message.id === pending.id) : -1;
  const insertAt = pendingAt === -1 ? messages.length
    : messages[pendingAt - 1]?.role === "user" ? pendingAt - 1 : pendingAt;
  const id = `gateway-assistant-${turnId}`;
  messages.splice(insertAt, 0, {
    id,
    sessionId,
    role: "assistant",
    createdAt: active ? now : runtime.turnStartedAt ?? now,
    status: "streaming",
    parts: [],
    metadata: {
      gatewayTurnId: turnId,
      ...(messageId ? { messageId } : {}),
      ...(starts ? {} : { joinedMidway: true }),
    },
  });
  return {
    ...runtime,
    messages,
    settledTurnIds: rememberSettledTurn(runtime, active?.metadata?.gatewayTurnId),
    activeAssistantId: id,
    ...(active ? { turnStartedAt: now, turnFirstTokenAt: undefined, turnJoinedMidway: undefined } : {}),
  };
}

/** 序号跳了：中间有事件没收到，这条回复不再完整，合并时用历史补上缺的部分。 */
function noteEventSeq(runtime: ChatSessionRuntime, event: GatewayEvent): ChatSessionRuntime {
  const seq = eventSeq(event);
  if (seq === undefined) return runtime;
  const last = runtime.lastEventSeq;
  if (last !== undefined && seq <= last) return runtime;
  const from = (event as { session_seq_from?: unknown }).session_seq_from;
  const first = typeof from === "number" ? from : seq;
  const next = { ...runtime, lastEventSeq: seq };
  return last !== undefined && first > last + 1 ? markActiveReplyIncomplete(next) : next;
}

function markActiveReplyIncomplete(runtime: ChatSessionRuntime): ChatSessionRuntime {
  if (!runtime.messages.some((message) => message.role === "assistant" && message.status === "streaming")) return runtime;
  return {
    ...runtime,
    messages: runtime.messages.map((message) => message.role === "assistant" && message.status === "streaming"
      ? {
        ...message,
        metadata: { ...message.metadata, joinedMidway: true },
        // 空的一段隔开缺口前后的文字：后面来的内容不能接在缺口前那句话的末尾。
        parts: message.parts.some((part) => part.type !== "progress")
          ? [...message.parts, { type: "text" as const, text: "" }]
          : message.parts,
      }
      : message),
  };
}

function settledTurnIdFor(runtime: ChatSessionRuntime, event: GatewayEvent, payload: Record<string, any>): string | undefined {
  const active = runtime.activeAssistantId
    ? runtime.messages.find((message) => message.id === runtime.activeAssistantId)
    : undefined;
  return active?.metadata?.gatewayTurnId ?? eventTurnId(event, payload);
}

/** 当前用户消息之后最后一条已完成助手回复的正文（宽松比较用）。 */
function settledReplyText(runtime: ChatSessionRuntime): string {
  for (let index = runtime.messages.length - 1; index >= 0; index--) {
    const message = runtime.messages[index];
    if (message.role === "user") return "";
    if (message.role === "assistant" && message.status === "complete") {
      return looseComparableText(textFromParts(message.parts));
    }
  }
  return "";
}

/** 这个事件是否带着能开启新回合的真实内容。 */
function carriesTurnContent(runtime: ChatSessionRuntime, event: GatewayEvent, payload: Record<string, any>): boolean {
  switch (event.type) {
    case "message.delta":
      return (typeof payload.text === "string" && payload.text.length > 0) || imagePartsFromPayload(payload).length > 0;
    case "message.interim":
    case "message.complete": {
      const text = looseComparableText(typeof payload.text === "string" ? payload.text : "");
      return text.length > 0 && text !== settledReplyText(runtime);
    }
    case "thinking.delta":
    case "reasoning.delta":
      return normalizeReasoningText(payload.text).length > 0;
    case "tool.start":
    case "moa.reference":
      return true;
    default:
      return false;
  }
}

/**
 * 回合已结束时处理流式事件。返回 undefined 表示放行（按原逻辑处理），否则
 * 返回处理后的运行时（丢弃时原样返回）。
 */
function reduceAfterSettledTurn(
  runtime: ChatSessionRuntime,
  event: GatewayEvent,
  payload: Record<string, any>,
  now: number,
): ChatSessionRuntime | undefined {
  const settled = runtime.settledTurn;
  if (!settled || runtime.activeAssistantId) return undefined;
  if (event.type === "session.info") {
    // Core 报告有一个在本回合结束之后才开始的回合正在运行：真的新回合
    // （例如重连期间开始的），恢复正常处理。
    const startedSeconds = typeof payload.turn_started_at === "number" ? payload.turn_started_at : undefined;
    if (payload.running && startedSeconds && startedSeconds * 1000 > settled.at) {
      return reduceGatewayEventInner({ ...runtime, settledTurn: undefined, pendingTurnStart: undefined }, event, now);
    }
    return undefined;
  }
  if (!SETTLED_TURN_STREAM_EVENTS.has(event.type)) return undefined;

  const turnId = eventTurnId(event, payload);
  // 属于刚结束那一回合的迟到事件：一律丢弃。
  if (turnId && settled.turnId && turnId === settled.turnId) return runtime;

  if (event.type === "message.start") {
    const messageId = typeof payload.message_id === "string" && payload.message_id ? payload.message_id : undefined;
    return { ...runtime, pendingTurnStart: { at: now, turnId, messageId } };
  }

  const pending = runtime.pendingTurnStart;
  const otherTurn = turnId !== undefined && turnId !== settled.turnId;
  if (!carriesTurnContent(runtime, event, payload) || (!pending && !otherTurn)) {
    // 空增量、重复的整段正文、或者既没有新的 message.start 也没有别的 turn_id
    // 的迟到事件。迟到的空 message.complete 也只是清掉记下的 start。
    if (event.type === "message.complete" && pending) return { ...runtime, pendingTurnStart: undefined };
    return runtime;
  }

  // 真的新回合：先补上记下的（或隐含的）message.start，再处理这条内容。
  const opened = reduceGatewayEventInner(
    { ...runtime, settledTurn: undefined, pendingTurnStart: undefined },
    {
      type: "message.start",
      session_id: event.session_id,
      payload: {
        ...(pending?.turnId ?? turnId ? { turn_id: pending?.turnId ?? turnId } : {}),
        ...(pending?.messageId ? { message_id: pending.messageId } : {}),
      },
    } as GatewayEvent,
    // 按记下的 start 时间开回合：消息 id、创建时间和计时都从真正的开始算起。
    pending?.at ?? now,
  );
  return reduceGatewayEventInner(opened, event, now);
}

/** 需要用户回应的请求的编号；缺失或为空时返回空字符串。 */
function promptRequestId({ request_id: id }: Record<string, unknown>): string {
  return typeof id === "string" ? id : "";
}

function clarificationOptions(raw: Record<string, unknown>): Pick<ClarificationQuestion, "choices" | "multiSelect"> {
  const choices = Array.isArray(raw.choices) ? raw.choices : [];
  return {
    choices: choices.filter((choice): choice is string => typeof choice === "string"),
    multiSelect: raw.multi_select === true,
  };
}

function clarificationQuestions(raw: unknown): ClarificationQuestion[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry): ClarificationQuestion[] => {
    const { qid, question } = entry ?? {};
    if (typeof qid !== "string" || !qid || typeof question !== "string") return [];
    const text = question.trim();
    return text ? [{ qid, question: text, ...clarificationOptions(entry) }] : [];
  });
}

/** 按顺序找到第一道还没答案的题；单题卡片或全部答完时返回 -1。 */
export function nextClarificationIndex({ questions = [], answers = {} }: Pick<PendingClarification, "questions" | "answers">): number {
  return questions.findIndex(({ qid }) => !Object.hasOwn(answers, qid));
}

/** 载荷带的已答内容；缺失、null 或不是对象都算没带。 */
function answersIn({ answers }: Record<string, unknown>): object | undefined {
  return typeof answers === "object" && answers !== null ? answers : undefined;
}

/** 载荷 → 卡片；既没有有效的批量题，也没有单题文本时返回 undefined。 */
function clarificationCard(
  payload: Record<string, unknown>,
  target: Pick<PendingClarification, "requestId" | "sessionId">,
  knownAnswers: Record<string, string> = {},
): PendingClarification | undefined {
  const questions = clarificationQuestions(payload.questions);
  if (questions.length === 0) {
    const { question } = payload;
    return typeof question === "string" ? { ...target, question, ...clarificationOptions(payload) } : undefined;
  }
  const incoming = new Map(Object.entries(answersIn(payload) ?? {}));
  const answers = { ...knownAnswers };
  for (const { qid } of questions) {
    const value: unknown = incoming.get(qid);
    if (typeof value === "string") answers[qid] = value;
  }
  return { ...target, question: "", choices: [], multiSelect: false, questions, answers };
}

function receiveClarification(
  runtime: ChatSessionRuntime,
  payload: Record<string, unknown> & { request_id: string },
  sessionId: string,
  now: number,
): ChatSessionRuntime {
  const cards = runtime.pendingClarifications ?? [];
  const position = cards.findIndex((card) => card.requestId === payload.request_id);
  const known = cards[position];
  // 重发的请求不带已答的题，用它覆盖会让用户从头再答。
  if (known && !answersIn(payload)) return runtime;

  const card = clarificationCard(payload, { requestId: payload.request_id, sessionId }, known?.answers);
  if (!card) return runtime;
  const finished = card.questions !== undefined && nextClarificationIndex(card) < 0;
  if (finished && !known) return runtime;

  const replacement = finished ? [] : [card];
  return {
    ...runtime,
    pendingClarifications: known
      ? cards.flatMap((item, index) => index === position ? replacement : [item])
      : [...cards, ...replacement],
    updatedAt: now,
  };
}

export function reduceGatewayEvent(
  runtime: ChatSessionRuntime,
  event: GatewayEvent,
  now = Date.now(),
): ChatSessionRuntime {
  const seen = noteEventSeq(runtime, event);
  const reduced = reduceGatewayEventInner(seen, event, now);
  // 被丢弃的事件只推进序号，不算有动静。
  if (reduced === seen) return seen;
  const next = reduced;
  // Stamp the last time we heard from the backend. `next === runtime` means
  // the event was a no-op (e.g. a late event from an interrupted turn that was
  // dropped) — don't count those as activity. Everything the gateway actually
  // applies resets the stall watchdog's silence timer.
  return { ...next, lastActivityAt: now };
}

function reduceGatewayEventInner(
  incoming: ChatSessionRuntime,
  event: GatewayEvent,
  now = Date.now(),
): ChatSessionRuntime {
  let runtime = incoming;
  const payload = payloadOf(event);
  const sessionId = sessionIdFor(runtime, event);

  if (runtime.interrupted) {
    if (event.type === "message.start") {
      // 新回合开始即解除屏蔽，远程发起的回合和 busy 重试都依赖这里恢复渲染
      return reduceGatewayEvent({ ...runtime, interrupted: undefined }, event, now);
    }
    if (event.type === "session.info" && typeof payload.yolo === "boolean") {
      return payload.yolo !== runtime.sessionYolo
        ? { ...runtime, sessionYolo: payload.yolo, updatedAt: now }
        : runtime;
    }
    if (event.type !== "message.complete" && event.type !== "error") {
      // 丢弃被中断回合迟到的流式事件；终态事件放行，让半截消息正常收尾
      return runtime;
    }
  }

  if (SETTLED_TURN_STREAM_EVENTS.has(event.type)) {
    const turnId = eventTurnId(event, payload);
    if (turnId && runtime.settledTurnIds?.includes(turnId)) return runtime;
  }
  const afterSettled = reduceAfterSettledTurn(runtime, event, payload, now);
  if (afterSettled !== undefined) return afterSettled;
  runtime = routeToTurn(runtime, event, payload, sessionId, now);

  switch (event.type) {
    case "session.info": {
      const nextYolo = typeof payload.yolo === "boolean" ? payload.yolo : undefined;
      const withYolo: ChatSessionRuntime =
        nextYolo !== undefined && nextYolo !== runtime.sessionYolo
          ? { ...runtime, sessionYolo: nextYolo, updatedAt: now }
          : runtime;
      // P0-9：重连 / resume 后 live 运行时被清空。Core 在 session.info 里带上
      // 回合真正的开始时间：计时器接着走，而不是从 0 重新开始；这一回合的
      // 首 token 已经错过，TTFT 不再记录成 0ms。
      const startedSeconds = typeof payload.turn_started_at === "number" ? payload.turn_started_at : undefined;
      if (!payload.running || !startedSeconds) return withYolo;
      const startedAt = Math.round(startedSeconds * 1000);
      // 刷新 / resume 时回合还在进行：运行时已被清空成 idle，这里标回「进行中」。
      // 否则界面不显示「停止」，回合结束时也没有 busy→idle，排队消息不会自动发送。
      // 已结束的回合（settledTurn）由 reduceAfterSettledTurn 判断，不在这里翻回。
      const joined: ChatSessionRuntime = isStreamingStatus(withYolo.streamStatus) || withYolo.settledTurn
        ? withYolo
        : { ...withYolo, streamStatus: "streaming", updatedAt: now };
      if (joined.turnStartedAt !== undefined && joined.turnStartedAt <= startedAt) return joined;
      return {
        ...joined,
        turnStartedAt: startedAt,
        turnJoinedMidway: withYolo.turnFirstTokenAt === undefined && withYolo.turnStartedAt === undefined
          ? true
          : withYolo.turnJoinedMidway,
      };
    }

    case "message.start": {
      const gatewayTurnId = eventTurnId(event, payload);
      const stableMessageId = typeof payload.message_id === "string" && payload.message_id
        ? payload.message_id
        : envelopeString(event, "message_id");
      const activeId = isStreamingStatus(runtime.streamStatus) || gatewayTurnId ? runtime.activeAssistantId : undefined;
      const activeTurn = activeId && gatewayTurnId
        ? runtime.messages.find(message => message.id === activeId)?.metadata?.gatewayTurnId : undefined;
      const changedTurn = activeTurn !== undefined && activeTurn !== gatewayTurnId;
      const id = activeId && !changedTurn ? activeId
        : gatewayTurnId ? `gateway-assistant-${gatewayTurnId}` : assistantClientId(now);
      const started = ensureAssistantMessage(
        {
          ...runtime,
          streamStatus: "streaming",
          statusMessage: "",
          statusKind: undefined,
          statusUpdatedAt: undefined,
          activeAssistantId: id,
          turnStartedAt: changedTurn ? now : runtime.turnStartedAt ?? now,
          turnFirstTokenAt: undefined,
          turnJoinedMidway: changedTurn ? undefined : runtime.turnJoinedMidway,
          updatedAt: now,
        },
        sessionId,
        id,
        now,
        gatewayTurnId,
      );
      // P0-2：Core 给了稳定消息 id 就记在消息上，合并历史时按它对齐。
      return stableMessageId
        ? updateMessage(started, id, (message) => ({ ...message, metadata: { ...message.metadata, messageId: stableMessageId } }))
        : started;
    }

    case "message.delta": {
      const text = typeof payload.text === "string" ? payload.text : "";
      const images = imagePartsFromPayload(payload);
      // Empty delta must not create an assistant message block — it's a
      // no-op that prevents "重复发送3条空消息".  The backend may
      // emit empty-string deltas during reasoning↔content transitions.
      if (!text && images.length === 0) return runtime;
      const id = activeAssistantId(runtime, now);
      const next = updateActiveAssistant(
        clearProviderStatus({
          ...runtime,
          streamStatus: "streaming",
          activeAssistantId: id,
          turnStartedAt: runtime.turnStartedAt ?? now,
          turnFirstTokenAt: runtime.turnFirstTokenAt ?? (text ? now : runtime.turnFirstTokenAt),
          updatedAt: now,
        }),
        sessionId,
        now,
        (message) => ({
          ...message,
          status: "streaming",
          parts: appendImageParts(appendTextPart(message.parts, text), images),
        }),
      );
      return next;
    }

    case "message.interim": {
      // 伴随工具调用的中途正文（这一步的完整正文，权威）。在随后的
      // tool.start 之前到达，用它校正当前段（最后一个工具之后）的正文：
      // 没流式送达的（非流式 provider）在这里按顺序补上；流式送达但不完整
      // 的（回合中途 resume，之前的增量没有重放，只剩后半截）在这里补全。
      // 与已流式的正文一致时 mergeFinalTextPart 原样返回。
      const text = typeof payload.text === "string" ? payload.text : "";
      if (!text.trim()) return runtime;
      return updateActiveAssistant(
        clearProviderStatus({ ...runtime, streamStatus: "streaming", updatedAt: now }),
        sessionId,
        now,
        (message) => ({ ...message, status: "streaming", parts: mergeFinalTextPart(message.parts, text) }),
      );
    }

    case "moa.reference": {
      // 一个 reference 模型的完整输出块（label + 全文），在聚合器回答之前
      // 逐个到达。追加为独立的 moa_reference part；同时用 provider-status
      // 通道提示进度（message.delta 到达时自动清除）。
      const label = typeof payload.label === "string" ? payload.label : "";
      const text = typeof payload.text === "string" ? payload.text : "";
      const index = typeof payload.index === "number" ? payload.index : undefined;
      const count = typeof payload.count === "number" ? payload.count : undefined;
      if (!label && !text) return runtime;
      const id = activeAssistantId(runtime, now);
      const progressLabel =
        index !== undefined && count !== undefined
          ? `参考模型 ${label || "?"} 已完成（${index + 1}/${count}）…`
          : `参考模型 ${label || "?"} 已完成…`;
      return updateActiveAssistant(
        {
          ...runtime,
          streamStatus: "streaming",
          activeAssistantId: id,
          turnStartedAt: runtime.turnStartedAt ?? now,
          statusMessage: progressLabel,
          statusKind: "moa_reference",
          statusUpdatedAt: now,
          updatedAt: now,
        },
        sessionId,
        now,
        (message) => ({
          ...message,
          status: "streaming",
          parts: [
            ...message.parts,
            { type: "moa_reference", label: label || "reference", text, index, count },
          ],
        }),
      );
    }

    case "moa.aggregating": {
      // references 齐了，聚合器开始综合；它的回答走普通 message.delta 流，
      // 到达时 clearProviderStatus 会清掉这条状态。
      const aggregator = typeof payload.aggregator === "string" ? payload.aggregator : "";
      return {
        ...runtime,
        statusMessage: aggregator
          ? `汇总模型 ${aggregator} 正在整合各模型的意见…`
          : "汇总模型正在整合各模型的意见…",
        statusKind: "moa_aggregating",
        statusUpdatedAt: now,
        updatedAt: now,
      };
    }

    case "thinking.delta":
    case "reasoning.delta": {
      const progress = normalizeCliThinkingProgress(payload.text);
      const id = activeAssistantId(runtime, now);
      if (progress) {
        return updateActiveAssistant(
          clearProviderStatus({
            ...runtime,
            streamStatus: "streaming",
            activeAssistantId: id,
            turnStartedAt: runtime.turnStartedAt ?? now,
            updatedAt: now,
          }),
          sessionId,
          now,
          (message) => ({
            ...message,
            status: "streaming",
            parts: upsertProgressPart(message.parts, progress),
          }),
        );
      }

      // 只用 normalize 判断「是不是占位/空」，追加时保留原文：逐块 trim 会把
      // 落在增量边界上的空格全吃掉（"The user is" → "Theuseris"）。整段的
      // 首尾空白在渲染前（message-adapter）统一处理。
      const raw = typeof payload.text === "string" ? payload.text : "";
      // 纯空白增量（模型把空格单独作为一个 token）同样要保留。
      const text = !raw.trim() || normalizeReasoningText(raw) ? raw : "";
      return updateActiveAssistant(
        clearProviderStatus({
          ...runtime,
          streamStatus: "streaming",
          activeAssistantId: id,
          turnStartedAt: runtime.turnStartedAt ?? now,
          turnFirstTokenAt: runtime.turnFirstTokenAt ?? (text ? now : runtime.turnFirstTokenAt),
          updatedAt: now,
        }),
        sessionId,
        now,
        (message) => ({
          ...message,
          status: "streaming",
          parts: appendReasoningPart(message.parts, text),
        }),
      );
    }

    case "reasoning.available": {
      const progress = normalizeCliThinkingProgress(payload.text);
      const id = activeAssistantId(runtime, now);
      if (progress) {
        return updateActiveAssistant(
          clearProviderStatus({
            ...runtime,
            activeAssistantId: id,
            updatedAt: now,
          }),
          sessionId,
          now,
          (message) => ({
            ...message,
            parts: upsertProgressPart(message.parts, progress),
          }),
        );
      }

      // 不把它当推理写进消息：Core（agent/conversation_loop.py）发的
      // reasoning.available 携带的是这一步的**助手正文**
      // （assistant_message.content[:500]），不是推理。旧实现把它覆盖写进
      // 本轮第一段推理，于是后面每一步的正文都会跳到最上面、和真正的
      // 推理混在一起——聊天窗口「顺序乱掉」的根因之一。正文本身已经由
      // message.delta / message.interim 按顺序送达。
      return runtime;
    }

    case "message.complete": {
      const id = activeAssistantId(runtime, now);
      const metadata = completionMetadata(payload, runtime, now);
      const isErrorCompletion = payload.status === "error";
      let next = updateActiveAssistant(
        {
          ...runtime,
          activeAssistantId: id,
          updatedAt: now,
        },
        sessionId,
        now,
        (message) => {
          const finalizedParts = finalizeAssistantParts(message, payload);
          const parts = isErrorCompletion ? terminateRunningTools(finalizedParts) : finalizedParts;
          if (parts.length === 0) return null;
          return {
            ...message,
            status: isErrorCompletion ? "error" : "complete",
            parts,
            metadata: metadata ? { ...message.metadata, ...metadata } : message.metadata,
          };
        },
      );

      const warningText =
        typeof payload.warning === "string" && payload.warning.trim()
          ? payload.warning
          : undefined;
      if (warningText) {
        next = appendNoticeMessage(next, sessionId, now + 1, warningText, "warning");
      }
      if (isErrorCompletion) {
        next = appendNoticeMessage(next, sessionId, now + 2, pickErrorText(payload), "error");
      }

      const waitingPrompt = next.messages.find((message) =>
        message.role === "assistant" && message.id !== id && isUnboundPrompt(message));
      return {
        ...next,
        pendingClarifications: [],
        pendingSecrets: [],
        streamStatus: isErrorCompletion ? "error" : "complete",
        settledTurn: { at: now, turnId: settledTurnIdFor(runtime, event, payload) },
        settledTurnIds: rememberSettledTurn(runtime, settledTurnIdFor(runtime, event, payload)),
        pendingTurnStart: undefined,
        normalCompletionCount: payload.status === "complete"
          ? (runtime.normalCompletionCount ?? 0) + 1
          : runtime.normalCompletionCount,
        statusMessage: warningText ?? "",
        statusKind: warningText ? "warn" : undefined,
        statusUpdatedAt: warningText ? now : undefined,
        turnStartedAt: undefined,
        turnFirstTokenAt: undefined,
        turnJoinedMidway: undefined,
        activeAssistantId: undefined,
        interrupted: undefined,
        updatedAt: now,
        // 后台回合结束了，本机刚发的那条还在等：继续等它。
        ...(waitingPrompt ? {
          streamStatus: "streaming" as const,
          activeAssistantId: waitingPrompt.id,
          turnStartedAt: waitingPrompt.createdAt,
          settledTurn: undefined,
        } : {}),
      };
    }

    case "tool.start": {
      const id = activeAssistantId(runtime, now);
      const tool: HermesToolPart = {
        type: "tool",
        toolCallId: String(payload.tool_id ?? `tool-${now}`),
        name: String(payload.name ?? "tool"),
        state: "running",
        input: payload.args ?? (typeof payload.context === "string" ? { context: payload.context } : undefined),
        startedAt: now,
      };
      return updateActiveAssistant(
        clearProviderStatus({
          ...runtime,
          streamStatus: "streaming",
          activeAssistantId: id,
          turnStartedAt: runtime.turnStartedAt ?? now,
          updatedAt: now,
        }),
        sessionId,
        now,
        (message) => ({
          ...message,
          status: "streaming",
          parts: appendToolPart(message.parts, tool),
        }),
      );
    }

    case "tool.generating": {
      // 模型正在流式生成工具调用参数（先于 tool.start，此刻还没有 tool part）。
      // 走 provider-status 通道展示轻量提示；tool.start/内容事件到达时由
      // clearProviderStatus 自然清除。
      const name = typeof payload.name === "string" ? payload.name : "";
      return {
        ...runtime,
        statusMessage: name ? `正在准备调用 ${name}…` : "正在准备调用工具…",
        statusKind: "tool_generating",
        statusUpdatedAt: now,
        updatedAt: now,
      };
    }

    case "tool.complete": {
      const id = activeAssistantId(runtime, now);
      return updateActiveAssistant(
        clearProviderStatus({
          ...runtime,
          activeAssistantId: id,
          updatedAt: now,
        }),
        sessionId,
        now,
        (message) => ({
          ...message,
          parts: updateToolParts(message.parts, payload, (tool) =>
            completeToolPart(tool, payload, now),
          ),
        }),
      );
    }

    case "clarify.request": {
      const requestId = promptRequestId(payload);
      if (!requestId) return runtime;
      return receiveClarification(runtime, { ...payload, request_id: requestId }, sessionId, now);
    }
    case "clarify.expire":
      return { ...runtime, pendingClarifications: (runtime.pendingClarifications ?? []).filter((r) => r.requestId !== payload.request_id) };

    case "approval.expire": {
      const requestId = payload.request_id;
      return {
        ...runtime,
        pendingApprovals: runtime.pendingApprovals.flatMap((item) => {
          if (item.requestId !== requestId) return [item];
          if (item.ruleProposal && item.ruleProposal.pattern_keys.length > 0) {
            return [{ ...item, expired: true }];
          }
          return [];
        }),
        updatedAt: now,
      };
    }

    case "approval.settled": {
      const requestId = payload.request_id ?? payload.prompt_id;
      const outcome = typeof payload.outcome === "string" ? payload.outcome.trim().toLowerCase() : "";
      const timedOut = outcome === "timeout" || outcome === "expired";
      return {
        ...runtime,
        pendingApprovals: runtime.pendingApprovals.flatMap((item) => {
          if (item.requestId !== requestId) return [item];
          if (timedOut && item.ruleProposal && item.ruleProposal.pattern_keys.length > 0) {
            return [{ ...item, expired: true }];
          }
          return [];
        }),
        updatedAt: now,
      };
    }

    case "sudo.request":
    case "secret.request": {
      const requestId = promptRequestId(payload);
      if (!requestId) return runtime;
      const kind = event.type === "sudo.request" ? "sudo" : "secret";
      const prompt: PendingSecretPrompt = {
        requestId,
        sessionId,
        kind,
        ...(typeof payload.command === "string" && payload.command ? { command: payload.command } : {}),
        ...(typeof payload.env_var === "string" && payload.env_var ? { envVar: payload.env_var } : {}),
        ...(typeof payload.prompt === "string" && payload.prompt ? { prompt: payload.prompt } : {}),
      };
      return {
        ...runtime,
        pendingSecrets: [
          ...(runtime.pendingSecrets ?? []).filter((item) => item.requestId !== prompt.requestId),
          prompt,
        ],
        updatedAt: now,
      };
    }
    case "sudo.expire":
    case "secret.expire":
      return {
        ...runtime,
        pendingSecrets: (runtime.pendingSecrets ?? []).filter((item) => item.requestId !== payload.request_id),
      };

    case "approval.request": {
      const requestId = String(payload.request_id ?? `approval-${now}`);
      const parsedFileDiff = payload.file_diff ? ApprovalFileDiff.safeParse(payload.file_diff) : null;
      const parsedBoundary = payload.boundary ? ApprovalBoundary.safeParse(payload.boundary) : null;
      const parsedRuleProposal = payload.rule_proposal ? ApprovalRuleProposal.safeParse(payload.rule_proposal) : null;
      const runsOn = typeof payload.runs_on === "string" && payload.runs_on.trim() ? payload.runs_on.trim() : undefined;
      const why = typeof payload.why === "string" && payload.why.trim() ? payload.why.trim() : undefined;
      const approval: PendingApproval = {
        requestId,
        sessionId,
        command: String(payload.command ?? payload.description ?? "有操作需要你确认"),
        reason:
          typeof payload.reason === "string"
            ? payload.reason
            : typeof payload.description === "string"
              ? payload.description
              : undefined,
        ...(parsedFileDiff?.success ? { fileDiff: parsedFileDiff.data } : {}),
        ...(runsOn ? { runsOn } : {}),
        ...(parsedBoundary?.success ? { boundary: parsedBoundary.data } : {}),
        ...(why ? { why } : {}),
        ...(parsedRuleProposal?.success && parsedRuleProposal.data.pattern_keys.length > 0
          ? { ruleProposal: parsedRuleProposal.data }
          : {}),
      };
      return {
        ...runtime,
        streamStatus: "streaming",
        pendingApprovals: [
          ...runtime.pendingApprovals.filter((item) => item.requestId !== requestId),
          approval,
        ],
        updatedAt: now,
      };
    }

    case "status.update": {
      const kind = typeof payload.kind === "string" ? payload.kind : "status";
      const text = typeof payload.text === "string" ? payload.text : "";
      const localized = localizeStatusUpdate(kind, text);
      return {
        ...runtime,
        statusMessage: localized !== undefined ? localized : runtime.statusMessage,
        statusKind: kind,
        statusUpdatedAt: now,
        updatedAt: now,
      };
    }

    case "error": {
      const text = pickErrorText(payload, "发生错误");
      const erroredActive = runtime.activeAssistantId
        ? updateMessage(runtime, runtime.activeAssistantId, (message) => ({
            ...message,
            status: "error",
            parts: terminateRunningTools(withoutProgressParts(message.parts)),
          }))
        : runtime;
      const next = appendNoticeMessage(erroredActive, sessionId, now, text, "error");
      return {
        ...next,
        pendingClarifications: [],
        pendingSecrets: [],
        streamStatus: "error",
        settledTurn: { at: now, turnId: settledTurnIdFor(runtime, event, payload) },
        settledTurnIds: rememberSettledTurn(runtime, settledTurnIdFor(runtime, event, payload)),
        pendingTurnStart: undefined,
        statusMessage: text,
        statusKind: "error",
        statusUpdatedAt: now,
        activeAssistantId: undefined,
        interrupted: undefined,
        updatedAt: now,
      };
    }

    case "gateway.disconnected": {
      if (!isStreamingStatus(runtime.streamStatus)) return runtime;
      const id = runtime.activeAssistantId;
      const next = appendNoticeMessage(id
        ? updateMessage(runtime, id, (message) => ({
            ...message,
            status: "error",
            parts: terminateRunningTools(withoutProgressParts(message.parts)),
          }))
        : runtime, sessionId, now, "连接已断开", "error");
      return {
        ...next,
        streamStatus: "error",
        statusMessage: "连接已断开",
        statusKind: "error",
        statusUpdatedAt: now,
        activeAssistantId: undefined,
        updatedAt: now,
      };
    }

    default:
      return runtime;
  }
}

function updateSessionRuntime(
  state: ChatRuntimeBySession,
  sessionId: string,
  updater: (runtime: ChatSessionRuntime) => ChatSessionRuntime,
): ChatRuntimeBySession {
  const existing = state[sessionId];
  const current = existing ?? createEmptyChatRuntime();
  const next = updater(current);
  if (existing && next === existing) return state;
  return {
    ...state,
    [sessionId]: next,
  };
}

export const ensureChatSessionAtom = atom(null, (get, set, sessionId: string) => {
  const activeGwId = get(gwSessionIdAtom);
  set(chatRuntimeBySessionAtom, (state) => {
    if (state[sessionId]) return state;
    const next = { ...state, [sessionId]: createEmptyChatRuntime() };
    return pruneIdleSessionRuntimes(next, [activeGwId, sessionId]);
  });
});

export const resetChatSessionAtom = atom(null, (get, set, sessionId: string) => {
  const activeGwId = get(gwSessionIdAtom);
  set(chatRuntimeBySessionAtom, (state) =>
    pruneIdleSessionRuntimes(
      {
        ...state,
        [sessionId]: createEmptyChatRuntime(),
      },
      [activeGwId, sessionId],
    ),
  );
});

export const resetStreamStateAtom = atom(null, (_get, set, sessionId: string) => {
  const now = Date.now();
  set(chatRuntimeBySessionAtom, (state) =>
    updateSessionRuntime(state, sessionId, (runtime) => ({
      ...resetStream(runtime, now),
      streamStatus: "idle",
    })),
  );
});

// 手动终止后屏蔽旧回合迟到的流式事件，等待该回合真正结束。
// 故意保留 activeAssistantId / turnStartedAt，迟到的 message.complete 才能收尾正确的消息。
export const markSessionInterruptedAtom = atom(null, (get, set, sessionId: string) => {
  const waiting = get(stoppingTurnsAtom)[sessionId]?.waiting;
  const now = Date.now();
  set(chatRuntimeBySessionAtom, (state) =>
    updateSessionRuntime(state, sessionId, (runtime) => ({
      ...runtime,
      interrupted: true,
      pendingClarifications: [],
      pendingSecrets: [],
      streamStatus: waiting ? runtime.streamStatus : "idle",
      statusMessage: "",
      statusKind: undefined,
      statusUpdatedAt: undefined,
      updatedAt: now,
    })),
  );
});

function isRecoverableStoredAssistant(liveAssistant: HermesUIMessage, storedAssistant: HermesUIMessage): boolean {
  if (storedAssistant.role !== "assistant" || storedAssistant.status !== "complete") return false;
  // 落库的是进行中的回合：写到一半的内容不能当成已经结束。
  if (storedAssistant.metadata?.turnOpen) return false;
  const liveTurn = liveAssistant.metadata?.gatewayTurnId;
  const storedTurn = storedAssistant.metadata?.gatewayTurnId;
  if (liveTurn && storedTurn && liveTurn !== storedTurn) return false;

  // Tool-stage snapshots can include all the live text while a call is
  // still running. Only a terminal reason can recover a tool turn as finished.
  const reason = storedAssistant.metadata?.finishReason;
  if (storedAssistant.parts.some(part => part.type === "tool") &&
      (!reason || reason === "tool_calls" || reason === "function_call")) return false;
  if (reason === "interrupted" || reason === "error") return false;

  const liveText = looseComparableText(textFromParts(withoutProgressParts(liveAssistant.parts)));
  const storedText = looseComparableText(textFromParts(storedAssistant.parts));
  if (liveText && storedText) {
    return liveText === storedText || (liveText.length >= 4 && storedText.includes(liveText));
  }
  if (liveText && !storedText) {
    return false;
  }

  const liveReasoning = looseComparableText(reasoningFromParts(withoutProgressParts(liveAssistant.parts)));
  const storedReasoning = looseComparableText(reasoningFromParts(storedAssistant.parts));
  if (liveReasoning && storedReasoning) {
    return liveReasoning === storedReasoning ||
      (liveReasoning.length >= 4 && storedReasoning.includes(liveReasoning));
  }

  const liveHasOnlyProgress = withoutProgressParts(liveAssistant.parts).length === 0;
  const storedHasContent = storedText.length > 0 ||
    storedReasoning.length > 0 ||
    storedAssistant.parts.some((part) => part.type === "tool");
  return liveHasOnlyProgress && storedHasContent;
}

/**
 * 自愈：同一回合（同一条用户消息之后）已经有一条完成的回复，后面又挂着一条
 * 空的、或者与它正文相同的 streaming 助手消息——这是回合结束后迟到的流式事件
 * 留下的残片，Core 不会再为它发 message.complete。返回这条残片的 id。
 */
function strandedAssistantId(runtime: ChatSessionRuntime): string | undefined {
  if (runtime.pendingApprovals.some((item) => !item.expired) || (runtime.pendingClarifications?.length ?? 0) > 0
    || (runtime.pendingSecrets?.length ?? 0) > 0) return undefined;
  const activeCandidate = runtime.activeAssistantId
    ? runtime.messages.find((message) => message.id === runtime.activeAssistantId)
    : undefined;
  const liveAssistant = activeCandidate ?? [...runtime.messages]
    .reverse()
    .find((message) => message.role === "assistant" && message.status === "streaming");
  if (!liveAssistant || liveAssistant.role !== "assistant") return undefined;
  const liveIndex = runtime.messages.indexOf(liveAssistant);
  let completedReply: HermesUIMessage | undefined;
  for (let index = liveIndex - 1; index >= 0; index--) {
    const message = runtime.messages[index];
    if (message.role === "user") break;
    if (message.role === "assistant" && message.status === "complete") {
      completedReply = message;
      break;
    }
  }
  if (!completedReply) return undefined;
  // 编号不同就是另一个回合刚开始，不是上一条留下的残片。
  const turns = [liveAssistant, completedReply].map((message) => message.metadata?.gatewayTurnId);
  if (turns[0] && turns[1] && turns[0] !== turns[1]) return undefined;
  const liveParts = withoutProgressParts(liveAssistant.parts);
  const empty = liveParts.every((part) => (part.type === "text" || part.type === "reasoning") && !part.text.trim());
  if (empty) return liveAssistant.id;
  if (liveParts.some((part) => part.type !== "text" && part.type !== "reasoning")) return undefined;
  const liveText = looseComparableText(textFromParts(liveParts));
  return liveText && liveText === looseComparableText(textFromParts(completedReply.parts))
    ? liveAssistant.id
    : undefined;
}

function recoverableAssistantId(
  runtime: ChatSessionRuntime,
  storedMessages: HermesUIMessage[],
): string | undefined {
  const activeCandidate = runtime.activeAssistantId
    ? runtime.messages.find((message) => message.id === runtime.activeAssistantId)
    : undefined;
  const fallbackCandidate = [...runtime.messages]
    .reverse()
    .find((message) => message.role === "assistant" && message.status === "streaming");
  const liveAssistant = activeCandidate ?? fallbackCandidate;
  if (!liveAssistant) return undefined;

  const liveIndex = runtime.messages.indexOf(liveAssistant);
  let userIndex = liveIndex - 1;
  while (userIndex >= 0 && runtime.messages[userIndex]?.role !== "user") userIndex--;
  const user = runtime.messages[userIndex];
  const boundary = user?.metadata?.historyBoundaryId;
  const turnId = liveAssistant.metadata?.gatewayTurnId;
  if (turnId && storedMessages.some(row => row.metadata?.gatewayTurnId === turnId && isRecoverableStoredAssistant(liveAssistant, row))) {
    return liveAssistant.id;
  }
  const boundaryIndex = typeof boundary === "string"
    ? storedMessages.findIndex(message => message.id === boundary) : -1;
  if (typeof boundary === "string" && boundaryIndex < 0) return undefined;

  const history = storedMessages.slice(boundaryIndex + 1);
  // Older Core has no turn IDs. Locate the submitted user by its position
  // after the captured boundary. Identical text and second-resolution clocks
  // cannot distinguish two prompts. Background follow-ups need an explicit ID.
  if (!user || boundary === undefined ||
      runtime.messages.slice(userIndex + 1, liveIndex).some(message => message.role === "assistant")) return undefined;
  // An empty snapshot starts at the beginning, even when the first
  // submission ran before any history query existed.
  const submitted = runtime.messages.slice(0, userIndex + 1)
    .filter(message => message.role === "user" && (boundary === null || message.metadata?.historyBoundaryId === boundary)).length;
  let users = 0;
  let reply: HermesUIMessage | undefined;
  for (const row of history) {
    if (row.role === "user") {
      users++;
      if (users > submitted) return undefined;
    } else if (users === submitted && row.role === "assistant" && !reply) {
      reply = row;
    }
  }
  return reply && isRecoverableStoredAssistant(liveAssistant, reply) ? liveAssistant.id : undefined;
}

export const recoverCompletedTurnFromStoredMessagesAtom = atom(
  null,
  (_get, set, params: { sessionId: string; storedMessages: HermesUIMessage[]; now?: number }) => {
    const now = params.now ?? Date.now();
    set(chatRuntimeBySessionAtom, (state) => {
      const runtime = state[params.sessionId];
      if (!runtime || !isStreamingStatus(runtime.streamStatus)) return state;

      const assistantId = strandedAssistantId(runtime) ??
        (params.storedMessages.length > 0 ? recoverableAssistantId(runtime, params.storedMessages) : undefined);
      if (!assistantId) return state;
      const recovered = runtime.messages.find((message) => message.id === assistantId);
      const messages = runtime.messages.filter((message) => message.id !== assistantId);
      const reply = [...messages].reverse().find((message) => message.role === "assistant" && message.status === "complete");

      return {
        ...state,
        [params.sessionId]: {
          ...resetStream(runtime, now),
          messages,
          settledTurn: { at: now, turnId: reply?.metadata?.gatewayTurnId ?? recovered?.metadata?.gatewayTurnId },
          streamStatus: "complete",
          pendingApprovals: runtime.pendingApprovals.filter((item) => item.expired && item.ruleProposal),
          updatedAt: now,
        },
      };
    });
  },
);

export const startPromptAtom = atom(
  null,
  (_get, set, params: { sessionId: string; text: string; retry?: boolean; images?: ImageEntry[]; now?: number; historyBoundaryId?: string | null; clientMessageId?: string }) => {
    const now = params.now ?? Date.now();
    const assistantId = assistantClientId(now);
    const userParts: HermesMessagePart[] = [];
    if (params.text) userParts.push({ type: "text", text: params.text });
    for (const image of params.images ?? []) {
      const part = imagePartFromSource(image);
      if (part) userParts.push(part);
    }
    set(gwSessionIdAtom, params.sessionId);
    set(chatRuntimeBySessionAtom, (state) =>
      updateSessionRuntime(state, params.sessionId, (runtime) => ({
        ...resetStream(runtime, now),
        interrupted: undefined,
        settledTurn: undefined,
        localPromptCount: (runtime.localPromptCount ?? 0) + (params.retry ? 0 : 1),
        messages: [
          ...(params.retry
            ? runtime.messages.filter((message) => message.id !== userClientId(now) && message.id !== assistantId)
            : runtime.messages),
          {
            id: userClientId(now),
            sessionId: params.sessionId,
            role: "user",
            createdAt: now,
            status: "complete",
            parts: userParts.length ? userParts : [{ type: "text", text: params.text }],
            ...(params.historyBoundaryId !== undefined || params.clientMessageId ? {
              metadata: {
                ...(params.historyBoundaryId !== undefined ? { historyBoundaryId: params.historyBoundaryId } : {}),
                ...(params.clientMessageId ? { clientMessageId: params.clientMessageId } : {}),
              },
            } : {}),
          },
          {
            id: assistantId,
            sessionId: params.sessionId,
            role: "assistant",
            createdAt: now,
            status: "streaming",
            parts: [{ type: "progress", text: OPTIMISTIC_ASSISTANT_PROGRESS }],
            ...(params.clientMessageId ? { metadata: { clientMessageId: params.clientMessageId } } : {}),
          },
        ],
        streamStatus: "streaming",
        pendingApprovals: [],
        turnStartedAt: now,
        turnFirstTokenAt: undefined,
        turnJoinedMidway: undefined,
        activeAssistantId: assistantId,
      })),
    );
  },
);

export interface PromptReceipt {
  status?: unknown;
  turn_id?: unknown;
  message_id?: unknown;
  client_message_id?: unknown;
}

/** Core 接受了一条消息：按回执把乐观显示的提问和回复挂到它真正的回合上。 */
export const bindPromptReceiptAtom = atom(
  null,
  (_get, set, params: { sessionId: string; clientMessageId: string; receipt: PromptReceipt }) => {
    const { receipt, clientMessageId } = params;
    set(chatRuntimeBySessionAtom, (state) => {
      const runtime = state[params.sessionId];
      const reply = runtime?.messages.find((message) =>
        message.role === "assistant" && message.metadata?.clientMessageId === clientMessageId);
      if (!runtime || !isUnboundPrompt(reply)) return state;
      const next = applyPromptReceipt(runtime, reply, receipt);
      return next === runtime ? state : { ...state, [params.sessionId]: next };
    });
  },
);

function applyPromptReceipt(runtime: ChatSessionRuntime, reply: HermesUIMessage, receipt: PromptReceipt): ChatSessionRuntime {
  const at = runtime.messages.indexOf(reply);
  const other = runtime.messages.slice(0, at).reverse().find((message) =>
    message.role === "assistant" && message.status === "streaming" && message.metadata?.gatewayTurnId);

  if (typeof receipt.turn_id === "string" && receipt.turn_id) {
    const messageId = typeof receipt.message_id === "string" ? receipt.message_id : undefined;
    return bindReplyToTurn(runtime, reply.id, receipt.turn_id, messageId);
  }
  if (receipt.status === "queued") {
    return updateMessage(runtime, reply.id, (message) => ({
      ...message, metadata: { ...message.metadata, promptQueued: true },
    }));
  }
  if ((receipt.status === "steered" || receipt.status === "redirected") && other) {
    // Core 把它当成对正在跑的那个回合的补充：放进那条回复里，不另开气泡。
    const prompt = runtime.messages[at - 1];
    const parts: HermesMessagePart[] = (prompt?.role === "user" ? prompt.parts : []).flatMap((part) =>
      part.type === "text" ? [{ type: "steer" as const, text: part.text }] : [part]);
    const joined = updateMessage(runtime, other.id, (message) => ({
      ...message, parts: [...withoutProgressParts(message.parts), ...parts],
    }));
    return {
      ...joined,
      messages: joined.messages.filter((message) => message !== reply && message !== prompt),
      activeAssistantId: other.id,
    };
  }
  // 没有回执编号（子进程跑的回合）：事件里也不会有，按老办法认当前这条。
  const adoptable = {
    ...runtime,
    messages: runtime.messages.map((message) => {
      if (message.metadata?.clientMessageId !== reply.metadata?.clientMessageId) return message;
      const { clientMessageId: _dropped, ...metadata } = message.metadata ?? {};
      return { ...message, metadata };
    }),
  };
  // 回执之前就到了的事件已经另开了一条，收回来。
  if (!other || other.createdAt < reply.createdAt || other.id !== runtime.activeAssistantId) return adoptable;
  const { gatewayTurnId, messageId } = other.metadata ?? {};
  const moved = {
    ...adoptable,
    activeAssistantId: reply.id,
    messages: adoptable.messages.flatMap((message) => {
      if (message.id === other.id) return [];
      return [message.id === reply.id ? { ...message, parts: other.parts } : message];
    }),
  };
  return bindReplyToTurn(moved, reply.id, gatewayTurnId!, messageId);
}

/** 重连后没能补齐漏掉的事件：当前回复缺了一段，合并时以历史补全。 */
export const markReplyIncompleteAtom = atom(null, (_get, set, sessionId: string) => {
  set(chatRuntimeBySessionAtom, (state) =>
    state[sessionId] ? updateSessionRuntime(state, sessionId, markActiveReplyIncomplete) : state,
  );
});

/**
 * 把一条已被 Core 接受的中途转向消息（session.redirect）挂到当前回复上：
 * 作为 steer part 追加在此刻已输出内容之后，之后的流式输出自然落在它下面。
 * 没有进行中的回复时返回 false，调用方应回落到排队。
 */
export const appendSteerAtom = atom(
  null,
  (get, set, params: { sessionId: string; text: string }): boolean => {
    const text = params.text.trim();
    if (!text) return false;
    const runtime = get(chatRuntimeBySessionAtom)[params.sessionId];
    const activeId = runtime?.activeAssistantId;
    if (!runtime || !activeId || !isStreamingStatus(runtime.streamStatus)) return false;
    if (!runtime.messages.some((message) => message.id === activeId)) return false;
    set(chatRuntimeBySessionAtom, (state) =>
      updateSessionRuntime(state, params.sessionId, (current) =>
        updateMessage({ ...current, updatedAt: Date.now() }, activeId, (message) => ({
          ...message,
          parts: [...withoutProgressParts(message.parts), { type: "steer", text }],
        })),
      ),
    );
    return true;
  },
);

/** Append a standalone system/notice message to a session — used for client-side
 *  command results (e.g. manual /compress) that aren't part of a model turn. */
export const appendNoticeAtom = atom(
  null,
  (
    _get,
    set,
    params: {
      sessionId: string;
      text: string;
      level?: "info" | "warning" | "error" | "system";
      now?: number;
    },
  ) => {
    const now = params.now ?? Date.now();
    set(chatRuntimeBySessionAtom, (state) =>
      updateSessionRuntime(state, params.sessionId, (runtime) =>
        appendNoticeMessage(runtime, params.sessionId, now, params.text, params.level ?? "system"),
      ),
    );
  },
);

function textForStatsHash(message: HermesUIMessage): string {
  return message.parts
    .flatMap((part) => {
      if (part.type === "text" || part.type === "reasoning") return [part.text];
      if (part.type === "image") return [part.url, part.path, part.name, part.alt].filter(Boolean) as string[];
      if (part.type === "tool") {
        let output = "";
        if (typeof part.output === "string") {
          output = part.output;
        } else if (part.output !== undefined) {
          try {
            output = JSON.stringify(part.output);
          } catch {
            output = String(part.output);
          }
        }
        return [part.name, output];
      }
      return [];
    })
    .join("\n");
}

function latestCompletedAssistant(runtime: ChatSessionRuntime): HermesUIMessage | undefined {
  return [...runtime.messages].reverse().find(
    (message) => message.role === "assistant" && message.status !== "streaming" && message.metadata,
  );
}

function assistantTurnIndex(runtime: ChatSessionRuntime, id: string): number | undefined {
  let index = 0;
  for (const message of runtime.messages) {
    if (message.role !== "assistant") continue;
    index += 1;
    if (message.id === id) return index;
  }
  return undefined;
}

// 同会话上一轮的累计用量（旧内核没有 turn_usage 时算差值用）。按消息 id 记住
// 「这一轮的基线」：jotai 的 updater 可能对同一事件执行不止一次，重复执行时
// 仍然用同一个基线，不会把本轮算成 0。
const sessionUsageBaselines = new Map<string, {
  messageId: string;
  baseline: UsageCounters | null;
  current: UsageCounters;
  fresh: boolean;
}>();

export function __resetTurnUsageBaselinesForTests(): void {
  sessionUsageBaselines.clear();
}

async function previousSessionUsage(
  sessionId: string,
): Promise<{ baseline: UsageCounters | null; hasRows: boolean }> {
  const rows = await getUiTurnStats(sessionId);
  let latest: { at: number; counters: UsageCounters } | null = null;
  for (const row of rows) {
    const counters = countersFromMetadata((row.metadata as Record<string, unknown> | undefined)?.sessionUsage);
    if (!counters) continue;
    const at = row.completedAt ?? row.createdAt ?? 0;
    if (!latest || at >= latest.at) latest = { at, counters };
  }
  return { baseline: latest?.counters ?? null, hasRows: rows.length > 0 };
}

async function resolveTurnUsage(
  sessionId: string,
  messageId: string,
  turnIndex: number | undefined,
  rawUsage: unknown,
  rawTurnUsage: unknown,
): Promise<{ turn: TurnUsage | null; current: UsageCounters | null }> {
  const current = countersFromGatewayUsage(rawUsage);
  const fromCore = turnUsageFromCore(rawTurnUsage);
  let entry = sessionUsageBaselines.get(sessionId);
  if (!entry || entry.messageId !== messageId) {
    let baseline = entry?.current ?? null;
    let fresh = false;
    if (!entry && !fromCore && current) {
      const previous = await previousSessionUsage(sessionId);
      baseline = previous.baseline;
      // 本地没有这个会话的任何记录、而且这是运行时里的第一条助手消息：全新会话。
      fresh = !previous.hasRows && turnIndex === 1;
    }
    entry = { messageId, baseline, current: current ?? entry?.current ?? ZERO_USAGE, fresh };
    sessionUsageBaselines.set(sessionId, entry);
  }
  if (fromCore) return { turn: fromCore, current };
  if (!current) return { turn: null, current: null };
  return { turn: diffSessionUsage(current, entry.baseline, entry.fresh), current };
}

const ZERO_USAGE: UsageCounters = {
  input: 0, output: 0, total: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, calls: 0,
};

/** 本轮实际用的服务商：内核给的优先，其次会话所选模型，再次 /api/model/info。 */
function resolveTurnProvider(sessionIds: string[], model: string | undefined): string | undefined {
  const matches = (candidate: { model?: string; provider?: string } | null | undefined) =>
    candidate?.provider && (!model || !candidate.model || candidate.model === model)
      ? candidate.provider
      : undefined;
  for (const id of sessionIds) {
    const provider = matches(readSessionModelOverride(id));
    if (provider) return provider;
  }
  try {
    for (const [, info] of queryClient.getQueriesData<{ model?: string; provider?: string }>({ queryKey: ["model-info"] })) {
      const provider = matches(info);
      if (provider) return provider;
    }
  } catch {}
  return matches(readLastUsedModel());
}

function persistCompletedTurnStats(runtime: ChatSessionRuntime, event: GatewayEvent): void {
  if (event.type !== "message.complete" || !event.session_id) return;
  const message = latestCompletedAssistant(runtime);
  const metadata = message?.metadata;
  if (!message || !metadata) return;

  const persistentSessionId = resolvePersistentSessionId(event.session_id) ?? event.session_id;
  const payload = (event.payload ?? {}) as Record<string, unknown>;
  const timing = metadata.timing;
  const turnIndex = assistantTurnIndex(runtime, message.id);
  const gatewaySessionId = event.session_id;
  void (async () => {
    const { turn, current } = await resolveTurnUsage(
      persistentSessionId,
      message.id,
      turnIndex,
      payload.usage,
      payload.turn_usage,
    ).catch(() => ({ turn: null, current: null }));
    const provider = turn?.provider ?? resolveTurnProvider([persistentSessionId, gatewaySessionId], metadata.model);
    await recordUiTurnStats({
      id: `${persistentSessionId}:${message.id}`,
      sessionId: persistentSessionId,
      gatewaySessionId: gatewaySessionId === persistentSessionId ? undefined : gatewaySessionId,
      clientMessageId: message.id,
      turnIndex,
      contentHash: stableTextHash(textForStatsHash(message)),
      // turnUsage：本轮用量（统计与埋点只认带它的行）；sessionUsage：会话累计值，
      // 留给下一轮算差值。
      metadata: {
        ...metadata,
        ...(turn ? { turnUsage: turn } : {}),
        ...(current ? { sessionUsage: current } : {}),
      },
      model: metadata.model,
      provider,
      startedAt: timing?.startedAt,
      firstTokenAt: timing?.firstTokenAt,
      completedAt: timing?.completedAt,
      ttftMs: timing?.ttftMs,
      durationMs: timing?.durationMs,
      // 不知道本轮用量（升级前的老会话）时不写 token 列，免得把累计值当单轮。
      tokensInput: turn?.input,
      tokensOutput: turn?.output,
      tokensTotal: turn?.total,
      cacheRead: turn?.cacheRead,
      cacheWrite: turn?.cacheWrite,
      reasoningTokens: turn?.reasoning,
      apiCalls: turn?.calls,
      costUsd: metadata.costUsd ?? undefined,
      costStatus: metadata.costStatus,
      finishReason: metadata.finishReason,
      status: message.status,
      createdAt: Date.now(),
    });
  })().catch(() => {});
}

export const applyGatewayEventAtom = atom(null, (get, set, event: GatewayEvent) => {
  if (!event.session_id) return;
  const stop = get(stoppingTurnsAtom)[event.session_id];
  if (stop && (event.type === "message.complete" || event.type === "error" || (!stop.waiting && event.type === "message.start"))) {
    stop.finish("finished");
  }
  // 通知决策需要 reduce 前的快照（pendingApprovals / activeAssistantId 是
  // 防重放依据），在 set 之外读取——jotai 不承诺 updater 恰好执行一次。
  // 副作用本身 fire-and-forget，绝不影响 reducer。
  try {
    notifyFromGatewayEvent(event, get(chatRuntimeBySessionAtom)[event.session_id]);
  } catch {}
  const activeGwId = get(gwSessionIdAtom);
  set(chatRuntimeBySessionAtom, (state) => {
    const updated = updateSessionRuntime(state, event.session_id!, (runtime) => {
      const next = reduceGatewayEvent(runtime, event);
      persistCompletedTurnStats(next, event);
      return next;
    });
    return updated === state
      ? state
      : pruneIdleSessionRuntimes(updated, [activeGwId, event.session_id]);
  });
  // Route subagent activity into its own store (issue #238). Self-contained in
  // stores/subagents.ts; chat timeline reduction is untouched.
  set(routeSubagentGatewayEventAtom, event);
  // Route CLI delegation activity (Claude Code / Codex, P-047) the same way.
  set(routeCliDelegationGatewayEventAtom, event);
});

export const setSessionErrorAtom = atom(
  null,
  (_get, set, params: { sessionId: string; message: string; since?: number }) => {
    const now = Date.now();
    set(chatRuntimeBySessionAtom, (state) =>
      updateSessionRuntime(state, params.sessionId, (runtime) => {
        if (params.since !== undefined && runtime.activeAssistantId !== assistantClientId(params.since)) return runtime;
        const erroredActive = runtime.activeAssistantId
          ? updateMessage(runtime, runtime.activeAssistantId, (message) => ({
              ...message,
              status: "error",
              parts: terminateRunningTools(withoutProgressParts(message.parts)),
            }))
          : runtime;
        // P0-3：错误只显示一次，统一作为时间线里的错误卡。带 since 的是某次
        // 发送的失败，已经由那条消息下的「未发送 · 重新发送」呈现，不再追加。
        const withNotice = params.since === undefined
          ? appendNoticeMessage(erroredActive, params.sessionId, now, params.message, "error")
          : erroredActive;
        return {
          ...withNotice,
          streamStatus: "error",
          statusMessage: params.message,
          statusKind: "error",
          statusUpdatedAt: now,
          activeAssistantId: undefined,
          turnStartedAt: undefined,
          turnFirstTokenAt: undefined,
          turnJoinedMidway: undefined,
          updatedAt: now,
        };
      }),
    );
  },
);

function isPersistentErrorNotice(message: HermesUIMessage): boolean {
  return (
    message.role === "system" &&
    message.status === "error" &&
    message.parts.some((part) => part.type === "notice" && part.level === "error")
  );
}

export const drainLiveMessagesAtom = atom(
  null,
  (_get, set, sessionId: string): HermesUIMessage[] => {
    let drained: HermesUIMessage[] = [];
    set(chatRuntimeBySessionAtom, (state) => {
      const rt = state[sessionId];
      if (!rt || rt.messages.length === 0) return state;
      const keep = rt.messages.filter(isPersistentErrorNotice);
      drained = rt.messages.filter((message) => !isPersistentErrorNotice(message));
      if (keep.length === rt.messages.length) return state;
      return {
        ...state,
        [sessionId]: {
          ...rt,
          messages: keep,
        },
      };
    });
    return drained;
  },
);

export const terminateSessionStreamAtom = atom(null, (_get, set, sessionId: string | null | undefined) => {
  if (!sessionId) return;
  const now = Date.now();
  set(chatRuntimeBySessionAtom, (state) => {
    const rt = state[sessionId];
    if (!rt || (rt.streamStatus !== "streaming" && rt.streamStatus !== "connecting")) return state;
    const activeId = rt.activeAssistantId;
    const marked = activeId
      ? updateMessage(rt, activeId, (message) => ({
          ...message,
          status: "error",
          parts: terminateRunningTools(withoutProgressParts(message.parts)),
        }))
      : rt;
    return {
      ...state,
      [sessionId]: {
        ...marked,
        streamStatus: "error",
        statusMessage: "连接已断开",
        statusKind: "error",
        statusUpdatedAt: now,
        activeAssistantId: undefined,
        updatedAt: now,
      },
    };
  });
});

export const terminateAllStreamsAtom = atom(null, (_get, set) => {
  const now = Date.now();
  set(chatRuntimeBySessionAtom, (state) => {
    let changed = false;
    const next: ChatRuntimeBySession = {};
    for (const [sessionId, rt] of Object.entries(state)) {
      if (rt.streamStatus === "streaming" || rt.streamStatus === "connecting") {
        changed = true;
        const activeId = rt.activeAssistantId;
        const marked = activeId
          ? updateMessage(rt, activeId, (message) => ({
              ...message,
              status: "error",
              parts: terminateRunningTools(withoutProgressParts(message.parts)),
            }))
          : rt;
        next[sessionId] = {
          ...marked,
          streamStatus: "error",
          statusMessage: "连接已断开",
          statusKind: "error",
          statusUpdatedAt: now,
          activeAssistantId: undefined,
          updatedAt: now,
        };
      } else {
        next[sessionId] = rt;
      }
    }
    return changed ? next : state;
  });
});

// Transient counterpart to terminateAllStreamsAtom for a *recoverable* gateway
// drop (sleep/wake, dashboard restart). The backend session survives the socket
// drop, so we must NOT freeze the in-flight turn as a terminal error or clear
// activeAssistantId — otherwise post-reconnect deltas would start a brand-new
// assistant message and the original reply looks lost. Instead we keep the
// message + activeAssistantId intact and show a transient "reconnecting" status;
// once the socket reconnects, session.resume re-pins the live turn and the
// remaining deltas flow onto the SAME message (message.delta flips the status
// back to "streaming"). If the reconnect ultimately fails, the gateway bridge
// calls terminateAllStreams() to surface a real error. See
// docs/gateway-connection-overhaul.md (P0-2).
export const markStreamsReconnectingAtom = atom(null, (_get, set) => {
  const now = Date.now();
  set(chatRuntimeBySessionAtom, (state) => {
    let changed = false;
    const next: ChatRuntimeBySession = {};
    for (const [sessionId, rt] of Object.entries(state)) {
      if (rt.streamStatus === "streaming") {
        changed = true;
        next[sessionId] = {
          ...rt,
          // keep messages + activeAssistantId untouched so the turn can resume
          streamStatus: "connecting",
          statusMessage: "连接断开，正在重新连接…",
          statusKind: "info",
          statusUpdatedAt: now,
          updatedAt: now,
        };
      } else {
        next[sessionId] = rt;
      }
    }
    return changed ? next : state;
  });
});

export const removeApprovalAtom = atom(
  null,
  (_get, set, params: { sessionId: string; requestId: string }) => {
    set(chatRuntimeBySessionAtom, (state) =>
      updateSessionRuntime(state, params.sessionId, (runtime) => ({
        ...runtime,
        pendingApprovals: runtime.pendingApprovals.filter(
          (item) => item.requestId !== params.requestId,
        ),
      })),
    );
  },
);

export const setSessionYoloAtom = atom(
  null,
  (_get, set, params: { sessionId: string; enabled: boolean }) => {
    const now = Date.now();
    set(chatRuntimeBySessionAtom, (state) =>
      updateSessionRuntime(state, params.sessionId, (runtime) => ({
        ...runtime,
        sessionYolo: params.enabled,
        updatedAt: now,
      })),
    );
  },
);

// A resumed session returns a snapshot instead of replaying clarify.request.
export const restorePendingClarificationAtom = atom(null, (_get, set, sessionId: string, pending: unknown) => {
  set(chatRuntimeBySessionAtom, (state) => updateSessionRuntime(state, sessionId, (runtime) => {
    const cards = runtime.pendingClarifications ?? [];
    if (!pending) return cards.length ? { ...runtime, pendingClarifications: [] } : runtime;
    if (typeof pending !== "object" || !("request_id" in pending)) return runtime;
    // Core returns its oldest unresolved request. Earlier cards in our queue
    // may have expired while the transport was detached.
    const index = cards.findIndex(card => card.requestId === pending.request_id);
    const current = cards.length && index !== 0
      ? { ...runtime, pendingClarifications: index < 0 ? [] : cards.slice(index) }
      : runtime;
    return reduceGatewayEvent(current, { type: "clarify.request", session_id: sessionId, payload: pending });
  }));
});

export const removeSecretPromptAtom = atom(null, (_get, set, request: Pick<PendingSecretPrompt, "sessionId" | "requestId">) => {
  set(chatRuntimeBySessionAtom, (state) => updateSessionRuntime(state, request.sessionId, (runtime) => ({
    ...runtime,
    pendingSecrets: (runtime.pendingSecrets ?? []).filter((r) => r.requestId !== request.requestId),
  })));
});

export const removeClarificationAtom = atom(null, (_get, set, request: PendingClarification) => {
  set(chatRuntimeBySessionAtom, (state) => updateSessionRuntime(state, request.sessionId, (runtime) => ({
    ...runtime,
    pendingClarifications: (runtime.pendingClarifications ?? []).filter((r) => r.requestId !== request.requestId),
  })));
});

/** 记下批量提问里某一题的答案；会话或卡片已经不在时什么都不做。 */
export const answerClarificationQuestionAtom = atom(
  null,
  (_get, set, target: { sessionId: string; requestId: string; qid: string; answer: string }) => {
    set(chatRuntimeBySessionAtom, (state) => {
      const cards = state[target.sessionId]?.pendingClarifications;
      if (!cards?.some((card) => card.requestId === target.requestId)) return state;
      return updateSessionRuntime(state, target.sessionId, (runtime) => ({
        ...runtime,
        pendingClarifications: cards.map((card) => card.requestId === target.requestId
          ? { ...card, answers: { ...card.answers, [target.qid]: target.answer } }
          : card),
      }));
    });
  },
);

// ── Hydration ────────────────────────────────────────────────────────────────

/**
 * Re-read persisted chat atoms from the UI store's current kvCache.
 *
 * Call this AFTER `initUiStore()` completes to ensure atoms reflect
 * persisted values even if they were created at module-import time
 * before the UI store was initialized.
 *
 * Currently handles:
 * - gwSessionIdAtom: so an in-flight gateway session can be reattached
 *   after page refresh (F5).
 */
export function hydratePersistedChatAtoms(
  store: ReturnType<typeof import("jotai/vanilla")["createStore"]>,
): void {
  // Gateway session ID
  const gwId = readUiValue<string | null>(sessionStorageKey(GW_SESSION_ID_KEY), null);
  if (store.get(gwSessionIdAtom) !== gwId) {
    store.set(gwSessionIdAtom, gwId);
  }
}
