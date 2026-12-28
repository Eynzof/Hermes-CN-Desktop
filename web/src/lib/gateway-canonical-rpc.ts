/**
 * Canonical `hermes-gateway-v1` Session Authority RPC execution helpers.
 *
 * Extracted from `gateway-client.ts` to keep transport/lifecycle separate from
 * canonical replay and `session.mutate` revision/generation fence retry logic.
 */

import {
  translateCanonicalRequest,
  normalizeCanonicalResult,
  type CanonicalAction,
  type CanonicalSessionTracker,
} from "./gateway-canonical";

export interface CanonicalRpcErrorLike {
  readonly code?: number;
  readonly message: string;
  readonly data?: Record<string, unknown>;
}

export interface CanonicalRpcBridge {
  send<T = unknown>(
    method: string,
    params?: Record<string, unknown>,
  ): Promise<T>;
  replayOpenRequests(result: unknown): void;
  isRpcError(error: unknown): error is CanonicalRpcErrorLike;
}

export async function executeCanonicalRequest<T>(
  method: string,
  rawParams: Record<string, unknown>,
  tracker: CanonicalSessionTracker,
  bridge: CanonicalRpcBridge,
): Promise<T> {
  const action = translateCanonicalRequest(method, rawParams, tracker);
  const sid = typeof rawParams.session_id === "string" ? rawParams.session_id : undefined;
  const profile = typeof rawParams.profile === "string" ? rawParams.profile : undefined;

  switch (action.kind) {
    case "noop":
      return action.result as T;

    case "resume-with-replay": {
      const eventsResult = await bridge.send<Record<string, unknown>>(
        "session.events.since",
        {
          session_id: action.sessionId,
          last_sequence: action.lastSequence,
          ...(action.replayEpoch ? { replay_epoch: action.replayEpoch } : {}),
          ...(action.profile ? { profile: action.profile } : {}),
        },
      );
      const needsSnapshot =
        eventsResult?.snapshot_required === true ||
        eventsResult?.reset === true ||
        eventsResult?.truncated === true;
      const resumeResult = await bridge.send<Record<string, unknown>>(
        "session.resume",
        {
          session_id: action.sessionId,
          omit_messages: !needsSnapshot,
          ...(action.profile ? { profile: action.profile } : {}),
        },
      );
      tracker.noteSessionResult("session.resume", action.sessionId, resumeResult, action.profile);
      const resumedLastSequence =
        typeof resumeResult?.last_sequence === "number" ? resumeResult.last_sequence : undefined;
      const merged: Record<string, unknown> = {
        ...(resumeResult && typeof resumeResult === "object" ? resumeResult : {}),
        replay: {
          session_id: action.sessionId,
          events: Array.isArray(eventsResult?.events) ? eventsResult.events : [],
          truncated: eventsResult?.truncated === true,
          reset: eventsResult?.snapshot_required === true || eventsResult?.reset === true,
          ...(resumedLastSequence !== undefined ? { last_sequence: resumedLastSequence } : {}),
        },
      };
      if (merged.open_requests == null && Array.isArray(eventsResult?.open_requests)) {
        merged.open_requests = eventsResult.open_requests;
      }
      bridge.replayOpenRequests(merged);
      return normalizeCanonicalResult("session.resume", merged, rawParams) as T;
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

async function executeCanonicalMutation(
  action: Extract<CanonicalAction, { kind: "mutate" }>,
  tracker: CanonicalSessionTracker,
  bridge: CanonicalRpcBridge,
): Promise<unknown> {
  let resolvedId = action.sessionId;
  const hydrateFences = async () => {
    const snap = await bridge.send<Record<string, unknown>>("session.resume", {
      session_id: resolvedId,
      omit_messages: true,
      ...(action.profile ? { profile: action.profile } : {}),
    });
    // A rotated or reset transcript tip resumes as its logical owner. Both
    // the fences and every subsequent mutation belong to that owner.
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
    if (action.operation === "workspace" && (meta?.revision === undefined || meta.executionGeneration === undefined)) {
      throw new Error("无法确认当前对话的状态，请重新打开对话后再更改工作目录。");
    }
    const expectedRevision = meta?.revision ?? 0;
    const expectedGeneration = meta?.executionGeneration;
    const mutateParams: Record<string, unknown> = {
      session_id: resolvedId,
      request_id: makeRequestId(),
      expected_revision: expectedRevision,
      ...(action.needsGeneration && expectedGeneration !== undefined
        ? { expected_generation: expectedGeneration }
        : {}),
      operation: action.operation,
      payload: action.payload,
      ...(action.profile ? { profile: action.profile } : {}),
    };

    try {
      const raw = await bridge.send<unknown>("session.mutate", mutateParams);
      tracker.noteSessionResult("session.mutate", resolvedId, raw, action.profile);
      return raw;
    } catch (error) {
      const isFenceConflict =
        bridge.isRpcError(error) &&
        /revision_conflict|stale_generation/i.test(
          `${error.message} ${String(error.data?.reason ?? "")}`,
        );
      if (attempt === 0 && isFenceConflict) {
        const freshRev =
          typeof error.data?.revision === "number" ? error.data.revision : undefined;
        const freshGen =
          typeof error.data?.execution_generation === "number"
            ? error.data.execution_generation
            : undefined;
        if (freshRev !== undefined && (!action.needsGeneration || freshGen !== undefined)) {
          tracker.noteSessionResult(
            "session.mutate",
            resolvedId,
            {
              session_id: resolvedId,
              revision: freshRev,
              ...(freshGen !== undefined ? { execution_generation: freshGen } : {}),
            },
            action.profile,
          );
          meta = tracker.getSession(resolvedId, action.profile);
        } else {
          meta = await hydrateFences();
        }
        continue;
      }
      throw error;
    }
  }
  throw new Error("对话状态已变更，请重试");
}
