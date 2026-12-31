import {
  RollbackDiffResult,
  RollbackListResult,
  RollbackRestoreResult,
  RollbackSessionDiffResult,
} from "@hermes/protocol";
import { GatewayRpcError, getGatewayClient } from "@/lib/gateway-client";
import { isHttpStatus } from "@/lib/http-error";
import { parseGatewayResult } from "@/lib/gateway-result";
import { ensureGatewayRuntime } from "@/lib/gateway-runtime";
import { wireProfile } from "@/lib/session-profile";

export interface RollbackListOptions {
  profile?: string | null;
  /** Unix seconds or ISO-8601 timestamp marking the start of an undo span. */
  undoSince?: number | string;
  /** Durable user row id bounding the undo span (Core P-190). */
  undoMessageId?: number;
}

export interface RollbackDiffOptions {
  profile?: string | null;
}

export interface RollbackRestoreOptions {
  /** Commit hash or 1-based checkpoint index ("1", "abc1234"). */
  hash: string;
  /** Restore a single relative file path when set; otherwise whole-tree restore. */
  filePath?: string;
  /** false/omitted = safe restore keeping user hand-edits; true = force overwrite (--all). */
  all?: boolean;
  /** Core P-190: restore disk files only and return history_removed: 0. */
  skipHistoryRewind?: boolean;
  profile?: string | null;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? "");
}

/** True when the backend does not expose the rollback RPC method at all. */
export function isRollbackUnsupportedError(error: unknown): boolean {
  if (error instanceof GatewayRpcError && error.code === -32601) return true;
  if (isHttpStatus(error, 404, 501)) return true;
  return /method not found|unknown method|-32601|not implemented/i.test(errorText(error));
}

/** True when `rollback.list` rejected P-190 `undo_since` / `undo_message_id` params on an older Core. */
export function isUnsupportedUndoListParamError(error: unknown): boolean {
  const text = errorText(error);
  if (error instanceof GatewayRpcError && (error.code === 4000 || error.code === 4001)) {
    return /invalid_params|extra_forbidden|unexpected|undo_since|undo_message_id|unknown/i.test(text);
  }
  return /undo_since|undo_message_id|extra inputs are not permitted|extra_forbidden|unexpected keyword/i.test(text);
}

/**
 * True when an older Core rejected `skip_history_rewind` on `rollback.restore`
 * (typically JSON-RPC 4000/4001 `invalid_params` / `extra_forbidden`).
 */
export function isSkipHistoryRewindUnsupportedError(error: unknown): boolean {
  const text = errorText(error);
  if (error instanceof GatewayRpcError && (error.code === 4000 || error.code === 4001)) {
    return /skip_history_rewind|invalid_params|extra_forbidden|extra inputs|unknown|unexpected/i.test(text);
  }
  return /skip_history_rewind|extra inputs are not permitted|extra_forbidden|unexpected keyword/i.test(text);
}

/** True when Core refused checkpoints because the session uses a container/remote terminal backend. */
export function isContainerCheckpointError(error: unknown): boolean {
  return /unsupported_terminal_backend|container|docker|modal|daytona|singularity|ssh|remote backend|host checkpoints/i.test(
    errorText(error),
  );
}

/**
 * List filesystem checkpoints for a live gateway session (`rollback.list`).
 * Gracefully degrades on older Core kernels that reject `undo_since` / `undo_message_id`.
 */
export async function requestRollbackList(
  sessionId: string,
  opts?: RollbackListOptions,
): Promise<RollbackListResult> {
  ensureGatewayRuntime();
  const profile = wireProfile(opts?.profile);
  const baseParams: Record<string, unknown> = {
    session_id: sessionId,
    ...(profile ? { profile } : {}),
  };
  const hasUndoParams = opts?.undoSince !== undefined || opts?.undoMessageId !== undefined;
  const fullParams: Record<string, unknown> = {
    ...baseParams,
    ...(opts?.undoSince !== undefined ? { undo_since: opts.undoSince } : {}),
    ...(opts?.undoMessageId !== undefined ? { undo_message_id: opts.undoMessageId } : {}),
  };

  try {
    return parseGatewayResult(
      RollbackListResult,
      await getGatewayClient().request("rollback.list", fullParams, { timeoutMs: 30_000 }),
      "rollback.list",
    );
  } catch (error) {
    if (hasUndoParams && isUnsupportedUndoListParamError(error)) {
      return parseGatewayResult(
        RollbackListResult,
        await getGatewayClient().request("rollback.list", baseParams, { timeoutMs: 30_000 }),
        "rollback.list",
      );
    }
    throw error;
  }
}

/** Fetch unified diff & stat between a checkpoint and the working tree (`rollback.diff`). */
export async function requestRollbackDiff(
  sessionId: string,
  hash: string,
  opts?: RollbackDiffOptions,
): Promise<RollbackDiffResult> {
  ensureGatewayRuntime();
  const profile = wireProfile(opts?.profile);
  return parseGatewayResult(
    RollbackDiffResult,
    await getGatewayClient().request(
      "rollback.diff",
      {
        session_id: sessionId,
        hash,
        ...(profile ? { profile } : {}),
      },
      { timeoutMs: 30_000 },
    ),
    "rollback.diff",
  );
}

/** Restore one file or the entire working tree to a checkpoint (`rollback.restore`). */
export async function requestRollbackRestore(
  sessionId: string,
  opts: RollbackRestoreOptions,
): Promise<RollbackRestoreResult> {
  ensureGatewayRuntime();
  const profile = wireProfile(opts.profile);
  return parseGatewayResult(
    RollbackRestoreResult,
    await getGatewayClient().request(
      "rollback.restore",
      {
        session_id: sessionId,
        hash: opts.hash,
        ...(opts.filePath ? { file_path: opts.filePath } : {}),
        ...(opts.all !== undefined ? { all: opts.all } : {}),
        ...(opts.skipHistoryRewind !== undefined
          ? { skip_history_rewind: opts.skipHistoryRewind }
          : {}),
        ...(profile ? { profile } : {}),
      },
      { timeoutMs: 60_000 },
    ),
    "rollback.restore",
  );
}

/** Fetch cumulative session diff from the earliest retained checkpoint (`rollback.session_diff`). */
export async function requestRollbackSessionDiff(
  sessionId: string,
  opts?: RollbackDiffOptions,
): Promise<RollbackSessionDiffResult> {
  ensureGatewayRuntime();
  const profile = wireProfile(opts?.profile);
  return parseGatewayResult(
    RollbackSessionDiffResult,
    await getGatewayClient().request(
      "rollback.session_diff",
      {
        session_id: sessionId,
        ...(profile ? { profile } : {}),
      },
      { timeoutMs: 30_000 },
    ),
    "rollback.session_diff",
  );
}
