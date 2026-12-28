import {
  SessionBranchResult,
  SessionEditResult,
  SessionMutateResult,
  SessionRegenerateResult,
  SessionUndoResult,
  type MessagesResponse,
} from "@hermes/protocol";
import { GatewayRpcError, getGatewayClient } from "@/lib/gateway-client";
import { parseGatewayResult } from "@/lib/gateway-result";
import { ensureGatewayRuntime } from "@/lib/gateway-runtime";
import {
  fetchSessionMutationSnapshot,
  randomRequestId,
  type SessionMutationSnapshot,
} from "@/lib/session-mutations";
import { resolvePersistentSessionId } from "@/lib/session-map";
import { sessionProfileOf, wireProfile } from "@/lib/session-profile";
import { fetchSessionMessages } from "@/hooks/use-sessions";
import { messagesResponseToHermesUIMessages } from "@/components/chat/message-adapter";

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? "");
}

/** True when a gateway RPC returned -32601 / method-not-found. */
export function isGatewayMethodNotFound(error: unknown): boolean {
  if (error instanceof GatewayRpcError && error.code === -32601) return true;
  return /method not found|unknown method|-32601|not implemented/i.test(errorText(error));
}

/**
 * True when Core refused a rewind/edit target because the row lives inside a
 * compacted archive segment (non-retryable — never re-aim across compression).
 */
export function isCompactedRewindRefusal(error: unknown): boolean {
  return /\bcompacted:|compressed away|segment_ordinal/i.test(errorText(error));
}

/**
 * True when Core refused a row-addressed RPC (`session.edit`, `session.branch`,
 * canonical `session.mutate(rewind)`) with a stale `row_id` (e.g. 4018) that may
 * heal after refreshing the persisted transcript once.
 */
export function isStaleRowIdError(error: unknown): boolean {
  if (isCompactedRewindRefusal(error)) return false;
  if (error instanceof GatewayRpcError && error.code === 4018) return true;
  return /stale[_\s-]?target|row_id\s+\d+\s+not found|target row_id|not found in history|message_id.*not found/i.test(
    errorText(error),
  );
}

/** True when canonical `session.mutate` reported stale revision/generation fences. */
function isFenceConflictError(error: unknown): boolean {
  return /revision_conflict|stale_generation/i.test(errorText(error));
}

export interface CanonicalMutateDeps {
  request?: <T = unknown>(method: string, params?: Record<string, unknown>, opts?: { timeoutMs?: number }) => Promise<T>;
  fetchSnapshot?: (persistentId: string, profile?: string | null) => Promise<SessionMutationSnapshot>;
  newRequestId?: () => string;
}

/**
 * Execute canonical `session.mutate` (`operation: "rewind" | "branch"`) using
 * fresh revision/generation fences from `GET /api/sessions/{id}/mutation-snapshot`.
 * Retries once on `revision_conflict` / `stale_generation`.
 */
export async function callCanonicalSessionMutate(
  sessionId: string,
  operation: "rewind" | "branch",
  payload: Record<string, unknown>,
  opts?: {
    persistentSessionId?: string;
    profile?: string | null;
    deps?: CanonicalMutateDeps;
  },
): Promise<SessionMutateResult> {
  ensureGatewayRuntime();
  const request = opts?.deps?.request ?? ((m, p, o) => getGatewayClient().request(m, p, o));
  const persistentId = opts?.persistentSessionId ?? resolvePersistentSessionId(sessionId) ?? sessionId;
  const profile = opts?.profile ?? sessionProfileOf(persistentId) ?? sessionProfileOf(sessionId);
  const wiredProfile = wireProfile(profile);
  const fetchSnap =
    opts?.deps?.fetchSnapshot ??
    ((id, prof) => fetchSessionMutationSnapshot(id, undefined, prof));
  const nextId = opts?.deps?.newRequestId ?? randomRequestId;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const snapshot = await fetchSnap(persistentId, profile);
    if (!snapshot.exists) {
      throw new Error("未找到当前会话记录，请刷新后重试");
    }
    try {
      const raw = await request(
        "session.mutate",
        {
          session_id: sessionId,
          request_id: nextId(),
          expected_revision: snapshot.runtime_revision,
          ...(typeof snapshot.runtime_generation === "number"
            ? { expected_generation: snapshot.runtime_generation }
            : {}),
          operation,
          payload,
          ...(wiredProfile ? { profile: wiredProfile } : {}),
        },
        { timeoutMs: 60_000 },
      );
      return parseGatewayResult(SessionMutateResult, raw, "session.mutate");
    } catch (error) {
      if (attempt === 0 && isFenceConflictError(error)) continue;
      throw error;
    }
  }
  throw new Error("对话状态已变更，请重试");
}

export interface StaleRowMatchHint {
  role: "user" | "assistant";
  /** Original row id that became stale. */
  previousRowId: number;
  /** Optional text snippet used to re-locate the row after refreshing history. */
  matchText?: string;
  /** Optional 0-based active ordinal among same-role messages. */
  sameRoleOrdinal?: number;
}

/**
 * Re-fetch `/api/sessions/{id}/messages` once and locate the refreshed durable `rowId`
 * corresponding to a stale message row. Returns `null` if no unambiguous match exists.
 */
export async function reloadFreshRowId(
  sessionId: string,
  hint: StaleRowMatchHint,
  opts?: {
    persistentSessionId?: string;
    profile?: string | null;
    loadMessages?: (id: string, profile: string | null) => Promise<MessagesResponse>;
  },
): Promise<number | null> {
  const persistentId = opts?.persistentSessionId ?? resolvePersistentSessionId(sessionId) ?? sessionId;
  const profile = opts?.profile ?? sessionProfileOf(persistentId) ?? sessionProfileOf(sessionId) ?? null;
  const loader = opts?.loadMessages ?? ((id, prof) => fetchSessionMessages(id, undefined, prof));

  let response: MessagesResponse;
  try {
    response = await loader(persistentId, profile);
  } catch {
    return null;
  }

  const uiMessages = messagesResponseToHermesUIMessages(response).filter(
    (msg) => msg.role === hint.role && !msg.metadata?.compacted,
  );
  const extractRowId = (raw: unknown): number | null => {
    if (typeof raw === "number" && Number.isInteger(raw) && raw > 0) return raw;
    if (typeof raw === "string" && /^\d+$/.test(raw)) return Number(raw);
    return null;
  };
  const extractText = (parts: (typeof uiMessages)[number]["parts"]): string =>
    parts
      .filter((p): p is Extract<typeof p, { type: "text" }> => p.type === "text")
      .map((p) => p.text)
      .join("")
      .trim();

  // 1. Prefer exact text match (choosing the closest ordinal when duplicated).
  const targetText = hint.matchText?.trim();
  if (targetText) {
    const matches = uiMessages
      .map((msg, ordinal) => ({ msg, ordinal, rowId: extractRowId(msg.metadata?.persistedId) }))
      .filter((entry) => entry.rowId !== null && extractText(entry.msg.parts) === targetText);
    if (matches.length === 1) {
      return matches[0]!.rowId;
    }
    if (matches.length > 1 && hint.sameRoleOrdinal !== undefined) {
      matches.sort(
        (a, b) => Math.abs(a.ordinal - hint.sameRoleOrdinal!) - Math.abs(b.ordinal - hint.sameRoleOrdinal!),
      );
      return matches[0]!.rowId;
    }
  }

  // 2. Fallback to same-role ordinal if exact text wasn't matched.
  if (hint.sameRoleOrdinal !== undefined && uiMessages[hint.sameRoleOrdinal]) {
    const rowId = extractRowId(uiMessages[hint.sameRoleOrdinal]!.metadata?.persistedId);
    if (rowId !== null) return rowId;
  }

  return null;
}

export interface ResilientUndoParams {
  turns?: number;
  intent?: "undo" | "retry";
  /** Durable user row id for canonical `session.mutate(operation="rewind")` fallback. */
  targetRowId?: number;
  /** Original prompt text for stale-rowId reload matching if canonical rewind needs retry. */
  targetText?: string;
  targetUserOrdinal?: number;
  expectedRoute?: string;
  persistentSessionId?: string;
  profile?: string | null;
}

/**
 * Run `session.undo`, seamlessly falling back to canonical `session.mutate(operation="rewind")`
 * when the connected gateway is canonical-only (`-32601` on `session.undo`), with 1-time stale
 * `rowId` reload retry.
 */
export async function requestResilientUndo(
  sessionId: string,
  params: ResilientUndoParams,
  deps?: CanonicalMutateDeps & {
    loadMessages?: (id: string, profile: string | null) => Promise<MessagesResponse>;
  },
): Promise<SessionUndoResult> {
  ensureGatewayRuntime();
  const request = deps?.request ?? ((m, p, o) => getGatewayClient().request(m, p, o));
  const persistentId = params.persistentSessionId ?? resolvePersistentSessionId(sessionId) ?? sessionId;
  const wiredProfile = wireProfile(params.profile ?? sessionProfileOf(persistentId) ?? sessionProfileOf(sessionId));

  try {
    const raw = await request(
      "session.undo",
      {
        session_id: sessionId,
        ...(params.turns !== undefined ? { turns: params.turns } : {}),
        ...(params.intent ? { intent: params.intent } : {}),
        ...(wiredProfile ? { profile: wiredProfile } : {}),
      },
      { timeoutMs: 60_000 },
    );
    return parseGatewayResult(SessionUndoResult, raw, "session.undo");
  } catch (error) {
    if (!isGatewayMethodNotFound(error) || params.targetRowId === undefined) {
      throw error;
    }
    return await executeCanonicalRewindWithRetry(sessionId, params.targetRowId, params, deps);
  }
}

async function executeCanonicalRewindWithRetry(
  sessionId: string,
  rowId: number,
  params: Pick<
    ResilientUndoParams,
    "turns" | "targetText" | "targetUserOrdinal" | "expectedRoute" | "persistentSessionId" | "profile"
  >,
  deps?: CanonicalMutateDeps & {
    loadMessages?: (id: string, profile: string | null) => Promise<MessagesResponse>;
  },
): Promise<SessionUndoResult> {
  const expectedRoute = params.expectedRoute?.trim() || undefined;
  const runRewind = async (targetId: number) =>
    callCanonicalSessionMutate(
      sessionId,
      "rewind",
      {
        target_message_id: targetId,
        ...(expectedRoute ? { expected_route: expectedRoute } : {}),
      },
      { persistentSessionId: params.persistentSessionId, profile: params.profile, deps },
    );

  let receipt: SessionMutateResult;
  try {
    receipt = await runRewind(rowId);
  } catch (error) {
    if (!isStaleRowIdError(error)) throw error;
    const freshRowId = await reloadFreshRowId(
      sessionId,
      {
        role: "user",
        previousRowId: rowId,
        matchText: params.targetText,
        sameRoleOrdinal: params.targetUserOrdinal,
      },
      {
        persistentSessionId: params.persistentSessionId,
        profile: params.profile,
        loadMessages: deps?.loadMessages,
      },
    );
    if (freshRowId === null) throw error;
    receipt = await runRewind(freshRowId);
  }

  const targetContent =
    typeof receipt.target_message?.content === "string"
      ? receipt.target_message.content
      : params.targetText ?? null;
  const removed =
    typeof receipt.rewound_count === "number"
      ? receipt.rewound_count
      : typeof receipt.removed === "number"
        ? receipt.removed
        : Math.max(1, params.turns ?? 1);
  return SessionUndoResult.parse({
    removed,
    turns: params.turns ?? 1,
    text: targetContent,
  });
}

/**
 * Thrown when canonical `session.mutate(rewind)` already committed, and the
 * subsequent `prompt.submit` failed (e.g. `4009 route_mismatch`). Recovery MUST
 * re-submit with a fresh `submission_id` and `expected_route` WITHOUT rewinding again.
 */
export class PostRewindSubmitError extends Error {
  readonly causeError: unknown;
  readonly phase = "post_rewind_submit" as const;
  readonly submittedText: string;
  readonly submissionId: string;
  readonly originalBranch?: { stored_session_id?: string | null; title?: string | null };

  constructor(opts: {
    cause: unknown;
    submittedText: string;
    submissionId: string;
    originalBranch?: { stored_session_id?: string | null; title?: string | null };
  }) {
    super(opts.cause instanceof Error ? opts.cause.message : String(opts.cause));
    this.name = "PostRewindSubmitError";
    this.causeError = opts.cause;
    this.submittedText = opts.submittedText;
    this.submissionId = opts.submissionId;
    this.originalBranch = opts.originalBranch;
  }
}

export interface ResilientEditParams {
  rowId: number;
  text: string;
  keepOriginal?: boolean;
  branchName?: string;
  /** Original prompt text before edit, used to re-locate rowId on 4018 stale retry. */
  originalText?: string;
  userOrdinal?: number;
  expectedRoute?: string;
  /** True when resuming after a post-rewind 4009 failure — skips branch/rewind and only submits. */
  skipRewind?: boolean;
  /** Optional explicit submission_id for claim-stage 4009 correlation. */
  submissionId?: string;
  persistentSessionId?: string;
  profile?: string | null;
}

/**
 * Run `session.edit` with:
 * 1) 1-time automatic reload & retry on stale `rowId` (4018), and
 * 2) canonical `session.mutate(operation="rewind")` + `prompt.submit` fallback on `-32601`.
 */
export async function requestResilientEdit(
  sessionId: string,
  params: ResilientEditParams,
  deps?: CanonicalMutateDeps & {
    loadMessages?: (id: string, profile: string | null) => Promise<MessagesResponse>;
  },
): Promise<SessionEditResult> {
  ensureGatewayRuntime();
  const request = deps?.request ?? ((m, p, o) => getGatewayClient().request(m, p, o));
  const persistentId = params.persistentSessionId ?? resolvePersistentSessionId(sessionId) ?? sessionId;
  const explicitProfile = params.profile?.trim();
  const wiredProfile = wireProfile(
    explicitProfile || sessionProfileOf(persistentId) || sessionProfileOf(sessionId),
  );
  const expectedRoute = params.expectedRoute?.trim() || undefined;
  const nextId = deps?.newRequestId ?? randomRequestId;

  const submitCanonicalText = async (
    originalBranch?: { stored_session_id?: string | null; title?: string | null },
  ): Promise<SessionEditResult> => {
    const submissionId = params.submissionId?.trim() || nextId();
    try {
      const submitReceipt = (await request(
        "prompt.submit",
        {
          session_id: sessionId,
          text: params.text,
          submission_id: submissionId,
          ...(wiredProfile ? { profile: wiredProfile } : {}),
          ...(expectedRoute ? { expected_route: expectedRoute } : {}),
        },
        { timeoutMs: 120_000 },
      )) as Record<string, unknown> | null;

      return SessionEditResult.parse({
        edited: true,
        ...(originalBranch ? { original: originalBranch } : {}),
        status: typeof submitReceipt?.status === "string" ? submitReceipt.status : "started",
        turn_id: typeof submitReceipt?.turn_id === "string" ? submitReceipt.turn_id : undefined,
        message_id: typeof submitReceipt?.message_id === "string" ? submitReceipt.message_id : undefined,
      });
    } catch (submitErr) {
      throw new PostRewindSubmitError({
        cause: submitErr,
        submittedText: params.text,
        submissionId,
        originalBranch,
      });
    }
  };

  if (params.skipRewind) {
    return await submitCanonicalText();
  }

  const callEdit = async (targetRowId: number): Promise<SessionEditResult> => {
    const raw = await request(
      "session.edit",
      {
        session_id: sessionId,
        row_id: targetRowId,
        text: params.text,
        ...(params.keepOriginal ? { keep_original: true } : {}),
        ...(params.branchName ? { branch_name: params.branchName } : {}),
        ...(wiredProfile ? { profile: wiredProfile } : {}),
      },
      { timeoutMs: 120_000 },
    );
    return parseGatewayResult(SessionEditResult, raw, "session.edit");
  };

  try {
    return await callEdit(params.rowId);
  } catch (error) {
    if (isStaleRowIdError(error)) {
      const freshRowId = await reloadFreshRowId(
        sessionId,
        {
          role: "user",
          previousRowId: params.rowId,
          matchText: params.originalText,
          sameRoleOrdinal: params.userOrdinal,
        },
        {
          persistentSessionId: params.persistentSessionId,
          profile: params.profile,
          loadMessages: deps?.loadMessages,
        },
      );
      if (freshRowId !== null) {
        return await callEdit(freshRowId);
      }
      throw error;
    }

    if (!isGatewayMethodNotFound(error)) {
      throw error;
    }

    // Canonical fallback: optionally branch original, then guarded rewind to rowId, then guarded submit.
    let originalBranch: { stored_session_id?: string | null; title?: string | null } | undefined;
    if (params.keepOriginal) {
      const branchReceipt = await callCanonicalSessionMutate(
        sessionId,
        "branch",
        params.branchName ? { title: params.branchName } : {},
        { persistentSessionId: params.persistentSessionId, profile: params.profile, deps },
      );
      if (branchReceipt.branched_session_id) {
        originalBranch = {
          stored_session_id: branchReceipt.branched_session_id,
          title: branchReceipt.title ?? params.branchName ?? null,
        };
      }
    }

    await executeCanonicalRewindWithRetry(
      sessionId,
      params.rowId,
      {
        turns: 1,
        targetText: params.originalText,
        targetUserOrdinal: params.userOrdinal,
        expectedRoute,
        persistentSessionId: params.persistentSessionId,
        profile: params.profile,
      },
      deps,
    );

    return await submitCanonicalText(originalBranch);
  }
}

export interface ResilientRegenerateParams {
  targetRowId?: number;
  targetText?: string;
  userOrdinal?: number;
  expectedRoute?: string;
  /** True when resuming after a post-rewind 4009 failure — skips rewind and only submits. */
  skipRewind?: boolean;
  /** Optional explicit submission_id for claim-stage 4009 correlation. */
  submissionId?: string;
  persistentSessionId?: string;
  profile?: string | null;
}

async function resolveLatestUserRowForRegenerate(
  sessionId: string,
  params: ResilientRegenerateParams,
  loadMessages?: (id: string, profile: string | null) => Promise<MessagesResponse>,
): Promise<{ rowId: number; text: string }> {
  const expectedText = params.targetText?.trim();
  const explicitRowId =
    typeof params.targetRowId === "number" &&
    Number.isInteger(params.targetRowId) &&
    params.targetRowId > 0
      ? params.targetRowId
      : undefined;
  // H192 P0-3: Canonical regenerate MUST NEVER guess a historical row when the
  // visible turn lacks a verified persisted rowId (an unpersisted live turn can
  // share identical text with an earlier persisted row at ordinal 0).
  if (explicitRowId === undefined) {
    throw new Error("当前回复对应的提问尚未完成落库，无法安全重新生成，请稍候刷新后重试");
  }
  if (expectedText) {
    return { rowId: explicitRowId, text: expectedText };
  }
  const persistentId = params.persistentSessionId ?? resolvePersistentSessionId(sessionId) ?? sessionId;
  const profile =
    params.profile?.trim() || sessionProfileOf(persistentId) || sessionProfileOf(sessionId) || null;
  const loader = loadMessages ?? ((id, prof) => fetchSessionMessages(id, undefined, prof));
  const history = await loader(persistentId, profile);
  const users = messagesResponseToHermesUIMessages(history).filter(
    (msg) => msg.role === "user" && !msg.metadata?.compacted,
  );
  const lastUser = users.at(-1);
  if (!lastUser) {
    throw new Error("未找到可重新生成的上一轮提问，请刷新后重试");
  }
  const rawId = lastUser.metadata?.persistedId;
  const persistedRowId =
    typeof rawId === "number" && Number.isInteger(rawId) && rawId > 0
      ? rawId
      : typeof rawId === "string" && /^\d+$/.test(rawId)
        ? Number(rawId)
        : undefined;
  const persistedText = lastUser.parts
    .filter((p): p is Extract<typeof p, { type: "text" }> => p.type === "text")
    .map((p) => p.text)
    .join("")
    .trim();

  if (persistedRowId === undefined || !persistedText) {
    throw new Error("上一轮提问尚未完成落库，无法安全重新生成，请刷新后重试");
  }
  if (explicitRowId !== persistedRowId) {
    throw new Error("对话历史已变化，无法精确匹配待重新生成的消息行，请刷新后重试");
  }
  if (params.userOrdinal !== undefined && users.length - 1 !== params.userOrdinal) {
    throw new Error("上一轮消息尚未落库或对话历史已变动，已取消重新生成，请刷新后重试");
  }
  return { rowId: persistedRowId, text: persistedText };
}

/**
 * Regenerate the latest turn: uses `session.regenerate` on legacy gateways and
 * guarded canonical `session.mutate(rewind, expected_route)` + `prompt.submit(expected_route)`
 * on canonical `hermes-gateway-v1` (or `-32601` fallback).
 */
export async function requestResilientRegenerate(
  sessionId: string,
  params: ResilientRegenerateParams = {},
  deps?: CanonicalMutateDeps & {
    loadMessages?: (id: string, profile: string | null) => Promise<MessagesResponse>;
    isCanonicalGateway?: boolean;
  },
): Promise<SessionRegenerateResult> {
  ensureGatewayRuntime();
  const request = deps?.request ?? ((m, p, o) => getGatewayClient().request(m, p, o));
  const isCanonical = deps?.isCanonicalGateway ?? Boolean(getGatewayClient().isCanonicalGateway);
  const persistentId = params.persistentSessionId ?? resolvePersistentSessionId(sessionId) ?? sessionId;
  const explicitProfile = params.profile?.trim();
  const wiredProfile = wireProfile(
    explicitProfile || sessionProfileOf(persistentId) || sessionProfileOf(sessionId),
  );
  const expectedRoute = params.expectedRoute?.trim() || undefined;
  const nextId = deps?.newRequestId ?? randomRequestId;

  const submitCanonicalPrompt = async (
    text: string,
    removed: number,
  ): Promise<SessionRegenerateResult> => {
    const submissionId = params.submissionId?.trim() || nextId();
    try {
      const submitReceipt = (await request(
        "prompt.submit",
        {
          session_id: sessionId,
          text,
          submission_id: submissionId,
          ...(wiredProfile ? { profile: wiredProfile } : {}),
          ...(expectedRoute ? { expected_route: expectedRoute } : {}),
        },
        { timeoutMs: 120_000 },
      )) as Record<string, unknown> | null;

      return SessionRegenerateResult.parse({
        regenerated: true,
        removed,
        text,
        status: typeof submitReceipt?.status === "string" ? submitReceipt.status : "started",
        turn_id: typeof submitReceipt?.turn_id === "string" ? submitReceipt.turn_id : undefined,
        message_id: typeof submitReceipt?.message_id === "string" ? submitReceipt.message_id : undefined,
        client_message_id:
          typeof submitReceipt?.client_message_id === "string"
            ? submitReceipt.client_message_id
            : undefined,
      });
    } catch (submitErr) {
      throw new PostRewindSubmitError({
        cause: submitErr,
        submittedText: text,
        submissionId,
      });
    }
  };

  if (params.skipRewind) {
    const cleanText = params.targetText?.trim();
    if (!cleanText) {
      throw new Error("缺少待重发的提问文本，无法继续重新生成");
    }
    return await submitCanonicalPrompt(cleanText, 0);
  }

  const runCanonicalRegenerate = async (): Promise<SessionRegenerateResult> => {
    const target = await resolveLatestUserRowForRegenerate(sessionId, params, deps?.loadMessages);
    const rewound = await executeCanonicalRewindWithRetry(
      sessionId,
      target.rowId,
      {
        turns: 1,
        targetText: target.text,
        targetUserOrdinal: params.userOrdinal,
        expectedRoute,
        persistentSessionId: params.persistentSessionId,
        profile: params.profile,
      },
      deps,
    );
    return await submitCanonicalPrompt(target.text, rewound.removed);
  };

  if (isCanonical) {
    return await runCanonicalRegenerate();
  }

  try {
    const raw = await request(
      "session.regenerate",
      {
        session_id: sessionId,
        ...(wiredProfile ? { profile: wiredProfile } : {}),
      },
      { timeoutMs: 120_000 },
    );
    return parseGatewayResult(SessionRegenerateResult, raw, "session.regenerate");
  } catch (error) {
    if (!isGatewayMethodNotFound(error)) throw error;
    return await runCanonicalRegenerate();
  }
}

export interface ResilientBranchParams {
  name?: string;
  beforeRowId?: number;
  throughRowId?: number;
  count?: number;
  idempotencyKey?: string;
  matchRole?: "user" | "assistant";
  matchText?: string;
  sameRoleOrdinal?: number;
  persistentSessionId?: string;
  profile?: string | null;
}

/**
 * Run `session.branch` with 1-time stale `rowId` reload retry and canonical
 * `session.mutate(operation="branch")` fallback on `-32601`.
 */
export async function requestResilientBranch(
  sessionId: string,
  params?: ResilientBranchParams,
  deps?: CanonicalMutateDeps & {
    loadMessages?: (id: string, profile: string | null) => Promise<MessagesResponse>;
  },
): Promise<SessionBranchResult> {
  ensureGatewayRuntime();
  const request = deps?.request ?? ((m, p, o) => getGatewayClient().request(m, p, o));
  const persistentId = params?.persistentSessionId ?? resolvePersistentSessionId(sessionId) ?? sessionId;
  const wiredProfile = wireProfile(params?.profile ?? sessionProfileOf(persistentId) ?? sessionProfileOf(sessionId));

  const callBranch = async (throughRowId?: number): Promise<SessionBranchResult> => {
    const raw = await request(
      "session.branch",
      {
        session_id: sessionId,
        ...(params?.name ? { name: params.name } : {}),
        ...(params?.beforeRowId !== undefined ? { before_row_id: params.beforeRowId } : {}),
        ...(throughRowId !== undefined ? { through_row_id: throughRowId } : {}),
        ...(params?.count !== undefined ? { count: params.count } : {}),
        ...(params?.idempotencyKey ? { idempotency_key: params.idempotencyKey } : {}),
        ...(wiredProfile ? { profile: wiredProfile } : {}),
      },
      { timeoutMs: 60_000 },
    );
    return parseGatewayResult(SessionBranchResult, raw, "session.branch");
  };

  try {
    return await callBranch(params?.throughRowId);
  } catch (error) {
    if (isStaleRowIdError(error) && params?.throughRowId !== undefined && params.matchRole) {
      const freshRowId = await reloadFreshRowId(
        sessionId,
        {
          role: params.matchRole,
          previousRowId: params.throughRowId,
          matchText: params.matchText,
          sameRoleOrdinal: params.sameRoleOrdinal,
        },
        {
          persistentSessionId: params.persistentSessionId,
          profile: params.profile,
          loadMessages: deps?.loadMessages,
        },
      );
      if (freshRowId !== null) {
        return await callBranch(freshRowId);
      }
      throw error;
    }

    if (!isGatewayMethodNotFound(error)) {
      throw error;
    }

    const receipt = await callCanonicalSessionMutate(
      sessionId,
      "branch",
      {
        ...(params?.name ? { title: params.name } : {}),
        ...(params?.throughRowId !== undefined ? { through_message_id: params.throughRowId } : {}),
      },
      { persistentSessionId: params?.persistentSessionId, profile: params?.profile, deps },
    );
    const childId = receipt.branched_session_id?.trim();
    if (!childId) {
      throw new Error("分叉未返回新会话 ID，请重试");
    }
    return SessionBranchResult.parse({
      session_id: childId,
      stored_session_id: childId,
      title: receipt.title ?? params?.name ?? "分叉对话",
      parent: sessionId,
    });
  }
}
