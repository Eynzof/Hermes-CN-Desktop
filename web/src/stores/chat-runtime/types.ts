import type {
  ApprovalBoundary,
  ApprovalFileDiff,
  ApprovalRuleProposal,
  HermesMessagePart,
  HermesUIMessage,
  RouteView,
  SessionSurfaceMode,
  SessionSwarmMode,
} from "@hermes/protocol";
import type { CanonicalApprovalChoice } from "@hermes/gateway-client";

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
  | {
      type: "moa_reference";
      label: string;
      text: string;
      index?: number;
      count?: number;
      provider?: string;
      model?: string;
      reasoningEffort?: string | null;
      durationMs?: number;
      outputTokens?: number;
      status?: string;
      error?: string;
    }
  | { type: "steer"; text: string };

export interface PendingApproval {
  requestId: string;
  executionGeneration?: number;
  choices?: CanonicalApprovalChoice[];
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
  executionGeneration?: number;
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

export interface RetryWaitState {
  /** 1-based current retry attempt, when reported by Core or extracted from legacy copy. */
  attempt?: number;
  /** Maximum retry attempts in this backoff cycle, when known. */
  maxAttempts?: number;
  /** Initial backoff wait duration in seconds, when known. */
  retryInS?: number;
  /** Unix epoch ms timestamp when the next retry is scheduled to fire. */
  retryAtMs: number;
  /** Whether the user may trigger `session.retry_now` to skip remaining backoff. */
  canRetryNow: boolean;
  /** Concise localized cause label (e.g. "模型响应异常", "请求触发限流", "模型服务繁忙"). */
  reasonLabel?: string;
}

export interface ActiveStreamCursor {
  turnId: string;
  segment: number;
  attempt: number;
  /** Next expected UTF-16 code-unit offset in the current segment/attempt. */
  offset: number;
  /** True when `session.resume.active_turn` delivered a truncated prefix (`text.length < offset`). */
  truncated?: boolean;
}

export interface ChatSessionRuntime {
  /** Captured at attachment/send, independent of the most recently visited profile. */
  ownerProfile?: string;
  /** H200 Batch 4: server-authoritative surface mode (`local`, `live_im`, `detached`, `read_only`). */
  sessionSurfaceMode?: SessionSurfaceMode;
  /** H200 Batch 4: UTF-16 offset / attempt / segment cursor for bounded active_turn & live IM deltas. */
  activeStreamCursor?: ActiveStreamCursor;
  sessionTitle?: { id: string; title: string; ownerKey: string };
  executionGeneration?: number;
  authorityEpoch?: number;
  /** Counts distinct locally submitted turns even after their optimistic rows have drained. */
  localPromptCount?: number;
  messages: HermesUIMessage[];
  streamStatus: StreamStatus;
  queueHeld?: boolean;
  pendingAdmissions?: unknown[];
  pendingApprovals: PendingApproval[];
  pendingClarifications?: PendingClarification[];
  /** sudo 密码 / 密钥输入（旧内核 sudo.request、secret.request；新内核 sudo、secret 服务端请求）。 */
  pendingSecrets?: PendingSecretPrompt[];
  /** P0-2: Per-session restart-free YOLO toggle synced via session.info / session.resume / config.set("yolo"). */
  sessionYolo?: boolean;
  /** Per-session Swarm / Zerg orchestration mode synced via session.info / session.resume / config.set("swarm_mode"). */
  sessionSwarmMode?: SessionSwarmMode;
  /** H192: Latest authoritative server route synced from session.info / session.updated / session.resume. */
  route?: RouteView;
  statusMessage: string;
  statusKind?: string;
  statusUpdatedAt?: number;
  /** Active API retry backoff wait countdown state (H175 / Core P-208). */
  retryWait?: RetryWaitState;
  /** Deduplication keys for one-time `status.update(kind="reasoning_adjusted")` notices. */
  seenReasoningAdjustments?: string[];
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
  settledTurn?: { at: number; turnId?: string; admissionId?: string; inputId?: string };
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

export type HermesToolPart = Extract<HermesMessagePart, { type: "tool" }>;

export interface PromptReceipt {
  admission_id?: unknown;
  status?: unknown;
  turn_id?: unknown;
  message_id?: unknown;
  client_message_id?: unknown;
}

/** Shared immutable empty runtime so idle session selectors never allocate a fresh object on every unrelated update. */
export const EMPTY_CHAT_RUNTIME: ChatSessionRuntime = Object.freeze({
  messages: Object.freeze([]) as unknown as HermesUIMessage[],
  streamStatus: "idle" as const,
  pendingApprovals: Object.freeze([]) as unknown as PendingApproval[],
  statusMessage: "",
  updatedAt: 0,
});

export function createEmptyChatRuntime(now = Date.now()): ChatSessionRuntime {
  return {
    messages: [],
    streamStatus: "idle",
    pendingApprovals: [],
    statusMessage: "",
    updatedAt: now,
  };
}

export function isPersistentErrorNotice(message: HermesUIMessage): boolean {
  return (
    message.role === "system" &&
    message.status === "error" &&
    message.parts.some((part) => part.type === "notice" && part.level === "error")
  );
}
