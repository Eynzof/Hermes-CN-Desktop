/**
 * Canonical `hermes-gateway-v1` Session Authority RPC execution helpers.
 *
 * Extracted from `gateway-client.ts` to keep transport/lifecycle separate from
 * canonical replay and revision-fenced writes. Conflicts require explicit user confirmation.
 */

import { recoverSession, resumeResult } from "./recovery";
import {
  translateCanonicalRequest,
  normalizeCanonicalResult,
  type CanonicalAction,
  type SessionBindings,
} from "./session-actions";

export interface CanonicalRpcErrorLike {
  readonly code?: number;
  readonly message: string;
  readonly data?: Record<string, unknown>;
}

export interface SessionRpcBridge {
  send<T = unknown>(
    method: string,
    params?: Record<string, unknown>,
  ): Promise<T>;
  replayOpenRequests(result: unknown): void;
  isRpcError(error: unknown): error is CanonicalRpcErrorLike;
}

export async function executeSessionAction<T>(
  method: string,
  rawParams: Record<string, unknown>,
  tracker: SessionBindings,
  bridge: SessionRpcBridge,
): Promise<T> {
  const action = translateCanonicalRequest(method, rawParams, tracker);
  const sid = typeof rawParams.session_id === "string" ? rawParams.session_id : undefined;
  const profile = typeof rawParams.profile === "string" ? rawParams.profile : undefined;

  switch (action.kind) {
    case "noop":
      return action.result as T;

    case "resume-with-replay": {
      const owner = tracker.owner(action.sessionId, action.profile ?? "default");
      const recovered = await recoverSession({
        cursor: { owner, applied: action.lastSequence, epoch: action.replayEpoch },
        send: bridge.send, held: [], overflowed: () => false,
      });
      const raw = resumeResult(recovered);
      tracker.noteSessionResult(method, sid, raw, owner.profile_id);
      bridge.replayOpenRequests(raw);
      return normalizeCanonicalResult(method, raw, rawParams) as T;
    }
    case "mutate": {
      const raw = await executeCanonicalMutation(action, tracker, bridge);
      return normalizeCanonicalResult(method, raw, rawParams) as T;
    }

    case "send": {
      const raw = await bridge.send<unknown>(action.method, action.params);
      // Translation may have supplied a verified owner (e.g. usage → stats).
      // Recording against rawParams would create an empty, unscoped twin.
      const owner = typeof action.params.profile === "string" ? action.params.profile : profile;
      tracker.noteSessionResult(action.method, sid, raw, owner);
      if (action.method === "session.resume") bridge.replayOpenRequests(raw);
      return normalizeCanonicalResult(method, raw, rawParams) as T;
    }

    case "passthrough": {
      const raw = await bridge.send<unknown>(method, rawParams);
      tracker.noteSessionResult(method, sid, raw, profile);
      if (method === "session.resume") bridge.replayOpenRequests(raw);
      return normalizeCanonicalResult(method, raw, rawParams) as T;
    }
  }
}

const FENCE_CONFLICT_REASONS = new Set([
  "revision_conflict",
  "stale_generation",
  "generation_conflict",
]);

const AUTO_RETRY_FENCE_OPS = new Set<
  Extract<CanonicalAction, { kind: "mutate" }>["operation"]
>(["workspace", "model", "reasoning"]);

function isFenceConflictError(
  error: unknown,
  bridge: SessionRpcBridge,
): error is CanonicalRpcErrorLike {
  if (!bridge.isRpcError(error)) return false;
  const reason = typeof error.data?.reason === "string" ? error.data.reason : undefined;
  const code = typeof error.data?.code === "string" ? error.data.code : undefined;
  if (
    (reason && FENCE_CONFLICT_REASONS.has(reason)) ||
    (code && FENCE_CONFLICT_REASONS.has(code))
  ) {
    return true;
  }
  return (
    error.message.includes("revision_conflict") ||
    error.message.includes("stale_generation") ||
    error.message.includes("generation_conflict")
  );
}

async function executeCanonicalMutation(
  action: Extract<CanonicalAction, { kind: "mutate" }>,
  tracker: SessionBindings,
  bridge: SessionRpcBridge,
): Promise<unknown> {
  let resolvedId = action.sessionId;
  const hydrateFences = async () => {
    const snap = await bridge.send<Record<string, unknown>>("session.resume", {
      session_id: resolvedId,
      omit_messages: true,
      ...(action.profile ? { profile: action.profile } : {}),
    });
    if (typeof snap?.session_id === "string") resolvedId = snap.session_id.trim() || resolvedId;
    tracker.noteSessionResult("session.resume", resolvedId, snap, action.profile);
    return tracker.getSession(resolvedId, action.profile);
  };

  let meta = tracker.getSession(resolvedId, action.profile);
  if (
    meta?.revision === undefined ||
    (action.needsGeneration && meta.executionGeneration === undefined)
  ) {
    meta = await hydrateFences();
  }

  const makeRequestId = () =>
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `mut-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (
      action.operation === "workspace" &&
      (meta?.revision === undefined || meta.executionGeneration === undefined)
    ) {
      throw new Error("无法确认当前对话的状态，请重新打开对话后再更改工作目录。");
    }
    const mutateParams: Record<string, unknown> = {
      session_id: resolvedId,
      request_id: makeRequestId(),
      expected_revision: meta?.revision ?? 0,
      ...(action.needsGeneration && meta?.executionGeneration !== undefined
        ? { expected_generation: meta.executionGeneration }
        : {}),
      operation: action.operation,
      payload: action.payload,
      ...(action.profile ? { profile: action.profile } : {}),
    };

    try {
      const raw = await bridge.send("session.mutate", mutateParams);
      tracker.noteSessionResult("session.mutate", resolvedId, raw, action.profile ?? meta?.profile);
      return raw;
    } catch (error) {
      if (isFenceConflictError(error, bridge)) {
        const freshRev =
          typeof error.data?.revision === "number" &&
          Number.isInteger(error.data.revision) &&
          error.data.revision >= 0
            ? error.data.revision
            : undefined;
        const freshGen =
          typeof error.data?.execution_generation === "number" &&
          Number.isInteger(error.data.execution_generation) &&
          error.data.execution_generation >= 0
            ? error.data.execution_generation
            : undefined;
        const syncProfile = action.profile ?? meta?.profile;
        if (freshRev !== undefined || freshGen !== undefined) {
          tracker.noteSessionResult(
            "session.mutate",
            resolvedId,
            {
              session_id: resolvedId,
              ...(freshRev !== undefined ? { revision: freshRev } : {}),
              ...(freshGen !== undefined ? { execution_generation: freshGen } : {}),
            },
            syncProfile,
          );
          meta = tracker.getSession(resolvedId, syncProfile);
        }
        if (attempt === 0 && AUTO_RETRY_FENCE_OPS.has(action.operation)) {
          if (freshRev === undefined || (action.needsGeneration && freshGen === undefined)) {
            meta = await hydrateFences();
          }
          continue;
        }
        // Clear any stale cached fence not refreshed by the conflict response so the next
        // mutation re-hydrates via session.resume instead of looping on stale fences.
        const currentMeta = meta ?? tracker.getSession(resolvedId, syncProfile);
        if (currentMeta) {
          if (freshRev === undefined) currentMeta.revision = undefined;
          if (action.needsGeneration && freshGen === undefined) {
            currentMeta.executionGeneration = undefined;
          }
        }
      }
      throw error;
    }
  }
  throw new Error("session.mutate retry exhausted");
}
