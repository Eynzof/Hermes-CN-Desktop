import { atom } from "jotai";
import type { ApprovalFileDiff } from "@hermes/protocol";
import type { CanonicalApprovalChoice } from "@hermes/gateway-client";
import { clarifyChoiceLabel } from "@/lib/gateway-server-requests";
import { resolveSessionIdAliases } from "@/lib/session-map";
import type {
  ChatSessionRuntime,
  PendingApproval,
  PendingClarification,
  PendingSecretPrompt,
} from "./chat-runtime/types";

export const MAX_SETTLED_DECISIONS_PER_SESSION = 20;

export type SettledDecisionKind = "approval" | "clarification" | "secret";
export type SettledDecisionTone = "approved" | "denied" | "answered" | "skipped";

export interface SettledDecisionDetail {
  title: string;
  command?: string;
  reason?: string;
  why?: string;
  runsOn?: string;
  fileDiff?: Pick<ApprovalFileDiff, "path" | "diff" | "partial">;
  question?: string;
  choices?: string[];
  chosenAnswer?: string;
  chosenOptions?: string[];
  envVar?: string;
  secretKind?: "sudo" | "secret";
}

export interface SettledDecision {
  id: string;
  /** Profile scope owning this session (`default` when omitted). */
  profile: string;
  sessionId: string;
  requestId: string;
  kind: SettledDecisionKind;
  tone: SettledDecisionTone;
  /** Compact 1-line conclusion displayed in DecisionOutcomeRow. */
  summary: string;
  /** Short outcome badge shown in the read-only review dialog. */
  outcomeLabel: string;
  /** Epoch ms when the user settled this decision. */
  settledAt: number;
  /** Read-only snapshot of the prompt and chosen outcome (never stores raw secret values). */
  detail: SettledDecisionDetail;
}

export type SettledDecisionInput = Omit<SettledDecision, "id" | "settledAt" | "profile"> & {
  id?: string;
  profile?: string | null;
  settledAt?: number;
};

export function normalizeSettledProfile(profile: string | null | undefined): string {
  return profile?.trim() || "default";
}

/** Composite `${profile}:${sessionId}` storage key preventing multi-profile collisions. */
export function settledDecisionsKey(
  profile: string | null | undefined,
  sessionId: string | null | undefined,
): string | null {
  const cleanSession = sessionId?.trim();
  if (!cleanSession) return null;
  return `${normalizeSettledProfile(profile)}:${cleanSession}`;
}

export function selectSettledDecisions(
  bySession: Record<string, SettledDecision[]>,
  profile: string | null | undefined,
  sessionId: string | null | undefined,
): SettledDecision[] {
  const key = settledDecisionsKey(profile, sessionId);
  if (!key) return [];
  return bySession[key] ?? [];
}

function compactSnippet(text: string | undefined, maxChars = 72): string {
  const clean = (text ?? "").replace(/\s+/g, " ").trim();
  if (!clean) return "";
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, maxChars - 1)}…`;
}

export function buildSettledApprovalDecision(
  approval: PendingApproval,
  choice: CanonicalApprovalChoice,
  settledAt = Date.now(),
  profile?: string | null,
): SettledDecision {
  const normalizedProfile = normalizeSettledProfile(profile);
  const target = approval.fileDiff?.path
    ? approval.fileDiff.path
    : compactSnippet(approval.command, 64);

  const outcomeByChoice: Record<
    CanonicalApprovalChoice,
    { label: string; prefix: string; tone: SettledDecisionTone }
  > = {
    once: { label: "已允许本次执行", prefix: "已允许本次执行", tone: "approved" },
    session: { label: "本会话允许同类操作", prefix: "已在本会话允许", tone: "approved" },
    always: { label: "始终允许同类操作", prefix: "已始终允许", tone: "approved" },
    deny: { label: "已拒绝", prefix: "已拒绝", tone: "denied" },
  };
  const meta = outcomeByChoice[choice];
  const summary = target ? `${meta.prefix}：${target}` : meta.prefix;

  return {
    id: `approval:${normalizedProfile}:${approval.sessionId}:${approval.requestId}`,
    profile: normalizedProfile,
    sessionId: approval.sessionId,
    requestId: approval.requestId,
    kind: "approval",
    tone: meta.tone,
    summary,
    outcomeLabel: meta.label,
    settledAt,
    detail: {
      title: approval.fileDiff ? "受保护文件写入审批" : "命令执行审批",
      ...(approval.command ? { command: approval.command } : {}),
      ...(approval.reason ? { reason: approval.reason } : {}),
      ...(approval.why ? { why: approval.why } : {}),
      ...(approval.runsOn ? { runsOn: approval.runsOn } : {}),
      ...(approval.fileDiff
        ? {
            fileDiff: {
              path: approval.fileDiff.path,
              diff: approval.fileDiff.diff,
              partial: approval.fileDiff.partial,
            },
          }
        : {}),
    },
  };
}

function parseChosenOptions(answer: string, choices: readonly string[], multiSelect: boolean): string[] {
  if (multiSelect) {
    try {
      const parsed = JSON.parse(answer);
      if (Array.isArray(parsed)) {
        return parsed.filter((item): item is string => typeof item === "string");
      }
    } catch {
      // User typed a custom free-text response instead of picking checkboxes.
    }
  }
  return choices.includes(answer) ? [answer] : [];
}

export function buildSettledClarificationDecision(
  request: PendingClarification,
  questionText: string,
  choices: readonly string[],
  multiSelect: boolean,
  answer: string,
  qid?: string,
  settledAt = Date.now(),
  profile?: string | null,
): SettledDecision {
  const normalizedProfile = normalizeSettledProfile(profile);
  const chosenOptions = parseChosenOptions(answer, choices, multiSelect);
  const displayAnswer =
    chosenOptions.length > 0
      ? chosenOptions.map((opt) => clarifyChoiceLabel(opt)).join("、")
      : answer.trim();
  const isPickedOption = chosenOptions.length > 0;
  const prefix = isPickedOption ? "已选择" : "已回复";
  const snippet = compactSnippet(displayAnswer, 72);

  return {
    id: qid
      ? `clarify:${normalizedProfile}:${request.sessionId}:${request.requestId}:${qid}`
      : `clarify:${normalizedProfile}:${request.sessionId}:${request.requestId}`,
    profile: normalizedProfile,
    sessionId: request.sessionId,
    requestId: request.requestId,
    kind: "clarification",
    tone: "answered",
    summary: snippet ? `${prefix}：${snippet}` : prefix,
    outcomeLabel: isPickedOption ? "已选择方案" : "已提交补充回答",
    settledAt,
    detail: {
      title: "补充信息确认",
      question: questionText,
      choices: [...choices],
      chosenAnswer: displayAnswer,
      chosenOptions,
    },
  };
}

export function buildSettledSecretDecision(
  request: PendingSecretPrompt,
  action: "submit" | "skip",
  settledAt = Date.now(),
  profile?: string | null,
): SettledDecision {
  const normalizedProfile = normalizeSettledProfile(profile);
  const isSudo = request.kind === "sudo";
  const target = isSudo
    ? compactSnippet(request.command, 60)
    : (request.envVar?.trim() || "密钥");

  const summary =
    action === "submit"
      ? isSudo
        ? target
          ? `已提交 sudo 密码：${target}`
          : "已提交 sudo 密码"
        : `已提交密钥：${target}`
      : isSudo
        ? target
          ? `已跳过 sudo 密码：${target}`
          : "已跳过 sudo 密码"
        : `已跳过密钥填写：${target}`;

  // SECURITY: Never store raw password or secret values in settled decision history.
  return {
    id: `secret:${normalizedProfile}:${request.sessionId}:${request.requestId}`,
    profile: normalizedProfile,
    sessionId: request.sessionId,
    requestId: request.requestId,
    kind: "secret",
    tone: action === "submit" ? "approved" : "skipped",
    summary,
    outcomeLabel: action === "submit" ? (isSudo ? "已提交密码" : "已提交密钥") : "已跳过",
    settledAt,
    detail: {
      title: isSudo ? "sudo 密码确认" : `密钥确认（${target}）`,
      ...(isSudo && request.command ? { command: request.command } : {}),
      ...(!isSudo && request.prompt ? { reason: request.prompt } : {}),
      ...(!isSudo && request.envVar ? { envVar: request.envVar } : {}),
      secretKind: request.kind,
    },
  };
}

/** Keyed by `${profile}:${sessionId}` (see `settledDecisionsKey`). */
export const settledDecisionsBySessionAtom = atom<Record<string, SettledDecision[]>>({});

export const recordSettledDecisionAtom = atom(
  null,
  (get, set, input: SettledDecisionInput) => {
    const profile = normalizeSettledProfile(input.profile);
    const sessionId = input.sessionId?.trim();
    const key = settledDecisionsKey(profile, sessionId);
    if (!key || !sessionId) return;
    const settledAt = input.settledAt ?? Date.now();
    const entry: SettledDecision = {
      ...input,
      profile,
      sessionId,
      settledAt,
      id: input.id ?? `${input.kind}:${key}:${input.requestId}:${settledAt}`,
    };
    const map = get(settledDecisionsBySessionAtom);
    const existing = map[key] ?? [];
    const deduped = existing.filter((item) => item.id !== entry.id);
    const nextList = [...deduped, entry].slice(-MAX_SETTLED_DECISIONS_PER_SESSION);
    set(settledDecisionsBySessionAtom, {
      ...map,
      [key]: nextList,
    });
  },
);

export type ClearSettledDecisionsTarget =
  | string
  | {
      sessionId?: string | null;
      sessionIds?: readonly (string | null | undefined)[];
      profile?: string | null;
    };

export const clearSettledDecisionsForSessionAtom = atom(
  null,
  (get, set, target: ClearSettledDecisionsTarget) => {
    const profile =
      typeof target === "string"
        ? normalizeSettledProfile("default")
        : normalizeSettledProfile(target.profile);
    const rawIds =
      typeof target === "string"
        ? [target]
        : [target.sessionId, ...(target.sessionIds ?? [])];

    const keysToDelete = new Set<string>();
    for (const rawId of rawIds) {
      const cleanId = rawId?.trim();
      if (!cleanId) continue;
      for (const alias of resolveSessionIdAliases(cleanId, { includeExpired: true })) {
        const key = settledDecisionsKey(profile, alias);
        if (key) keysToDelete.add(key);
      }
    }
    if (keysToDelete.size === 0) return;

    const map = get(settledDecisionsBySessionAtom);
    let changed = false;
    let next: Record<string, SettledDecision[]> | null = null;
    for (const key of keysToDelete) {
      if (!(key in map)) continue;
      if (!next) next = { ...map };
      delete next[key];
      changed = true;
    }
    if (changed && next) {
      set(settledDecisionsBySessionAtom, next);
    }
  },
);

export function hasPendingDecisionCards(
  runtime:
    | Pick<ChatSessionRuntime, "pendingApprovals" | "pendingClarifications" | "pendingSecrets">
    | undefined,
): boolean {
  if (!runtime) return false;
  return (
    runtime.pendingApprovals.length > 0 ||
    (runtime.pendingClarifications?.length ?? 0) > 0 ||
    (runtime.pendingSecrets?.length ?? 0) > 0
  );
}

/**
 * Returns true when a gateway event transitions a session out of an active turn
 * into a terminal/idle state with no remaining pending decision cards.
 */
export function shouldClearSettledOnTurnTransition(
  before: ChatSessionRuntime | undefined,
  after: ChatSessionRuntime | undefined,
  eventType?: string,
): boolean {
  if (!after || after === before) return false;
  if (hasPendingDecisionCards(after)) return false;

  const wasStreaming =
    before?.streamStatus === "streaming" || before?.streamStatus === "connecting";
  const isTerminalStatus =
    after.streamStatus === "idle" ||
    after.streamStatus === "complete" ||
    after.streamStatus === "error";

  if (wasStreaming && isTerminalStatus) {
    return true;
  }

  if (
    (eventType === "message.complete" ||
      eventType === "error" ||
      eventType === "turn.failed") &&
    after.lastActivityAt !== before?.lastActivityAt &&
    isTerminalStatus
  ) {
    return true;
  }

  return false;
}

export interface TimelineDecisionBoundaryMessage {
  role: string;
  status?: string;
  createdAt: number;
  compacted?: boolean;
  stats?: { durationMs?: number };
}

/**
 * Latest wall-clock boundary (epoch ms) across non-compacted user messages and
 * completed assistant replies. Settled decisions strictly older than this
 * boundary belong to an earlier turn and must not render beneath newer messages.
 */
export function latestSettledDecisionBoundaryAt(
  messages: readonly TimelineDecisionBoundaryMessage[] | undefined,
): number | undefined {
  if (!messages?.length) return undefined;
  let latest: number | undefined;
  for (const message of messages) {
    if (message.compacted) continue;
    if (
      typeof message.createdAt !== "number" ||
      !Number.isFinite(message.createdAt) ||
      message.createdAt <= 0
    ) {
      continue;
    }
    let boundaryAt: number | undefined;
    if (message.role === "user") {
      boundaryAt = message.createdAt;
    } else if (message.role === "assistant" && message.status !== "streaming") {
      const durationMs =
        typeof message.stats?.durationMs === "number" &&
        Number.isFinite(message.stats.durationMs) &&
        message.stats.durationMs > 0
          ? message.stats.durationMs
          : 0;
      boundaryAt = message.createdAt + durationMs;
    }
    if (boundaryAt !== undefined && (latest === undefined || boundaryAt > latest)) {
      latest = boundaryAt;
    }
  }
  return latest;
}

/**
 * Render-time safety net for `DetailPendingOverlays`: when no pending cards are
 * active, drops any settled decision that predates the latest completed
 * assistant reply / user message (or the latest settled turn when idle).
 */
export function filterVisibleSettledDecisions(
  decisions: readonly SettledDecision[],
  options: {
    hasPendingCards: boolean;
    latestTimelineBoundaryAt?: number;
    runtimeIsBusy?: boolean;
    settledTurnAt?: number;
  },
): SettledDecision[] {
  if (decisions.length === 0) return [];
  if (options.hasPendingCards) return [...decisions];
  const timelineBoundary = options.latestTimelineBoundaryAt;
  const settledTurnBoundary =
    !options.runtimeIsBusy &&
    typeof options.settledTurnAt === "number" &&
    Number.isFinite(options.settledTurnAt)
      ? options.settledTurnAt
      : undefined;
  return decisions.filter((decision) => {
    if (timelineBoundary !== undefined && decision.settledAt < timelineBoundary) {
      return false;
    }
    if (settledTurnBoundary !== undefined && decision.settledAt <= settledTurnBoundary) {
      return false;
    }
    return true;
  });
}
