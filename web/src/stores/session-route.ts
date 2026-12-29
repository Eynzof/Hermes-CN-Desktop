import { useCallback, useEffect, useMemo, useRef } from "react";
import { atom, getDefaultStore, useAtomValue, useSetAtom } from "jotai";
import type { ConfigSetResult, RouteView } from "@hermes/protocol";
import type { ComposerAttachment } from "@/components/chat/composer-types";
import { requestConfigSet } from "@/lib/gateway-rpc";
import type { ReasoningEffort } from "@/lib/reasoning-effort";
import { launchProfile, sessionProfileOf } from "@/lib/session-profile";
import {
  parseRouteView,
  shouldSupersedeRoute,
  synthesizeLegacyRouteView,
  type AuthoritativeRouteOrigin,
  type AuthoritativeRouteRecord,
} from "@/lib/session-route";
import { rebindQueuedPromptsRoute } from "@/stores/composer-queue";

type JotaiStore = ReturnType<typeof getDefaultStore>;

let routeObservationSeq = 0;
let routeMismatchSeq = 0;

export function currentRouteObservationSeq(): number {
  return routeObservationSeq;
}

export function nextRouteObservationSeq(): number {
  routeObservationSeq += 1;
  return routeObservationSeq;
}

export function currentRouteMismatchSeq(): number {
  return routeMismatchSeq;
}

export function nextRouteMismatchSeq(): number {
  routeMismatchSeq += 1;
  return routeMismatchSeq;
}

export function sessionRouteKey(
  profile: string | null | undefined,
  sessionId: string | null | undefined,
): string | null {
  const id = (sessionId ?? "").trim();
  if (!id) return null;
  const owner = (profile ?? "").trim() || launchProfile();
  return JSON.stringify([owner, id]);
}

// The foreground Detail may show a Bot Chat owned by a different profile
// than the launch profile. Do not infer this binding from the most recent RPC.
export const mountedSessionOwnerAtom = atom<{
  profile: string;
  sessionIds: readonly (string | undefined)[];
} | null>(null);

export const sessionRouteByKeyAtom = atom<Record<string, AuthoritativeRouteRecord>>({});

export interface PendingReasoningRecord {
  effort: ReasoningEffort;
  previousEffort: ReasoningEffort | null;
  deferredOnServer: boolean;
}

export const pendingReasoningByKeyAtom = atom<Record<string, PendingReasoningRecord>>({});

export interface RouteTransitionRecord {
  fromModel: string;
  toModel: string;
  seq: number;
  observedAt: number;
}

export const routeTransitionByKeyAtom = atom<Record<string, RouteTransitionRecord>>({});

/** Compact single-line route switch text (e.g. `旧模型 → 新模型`). */
export function formatRouteChangeNotice(fromModel: string, toModel: string): string {
  const from = fromModel.trim();
  const to = toModel.trim();
  if (!from || !to || from === to) return "";
  return `${from} → ${to}`;
}

export interface RecordSessionRouteInput {
  profile?: string | null;
  sessionIds: ReadonlyArray<string | null | undefined>;
  route: RouteView;
  fromWireRouteView: boolean;
  origin: AuthoritativeRouteOrigin;
  observedAt?: number;
  /** Monotonic route observation seq captured when an async REST/stats read started (P1-3 fence). */
  requestSeq?: number;
}

export const recordSessionRouteAtom = atom(
  null,
  (_get, set, input: RecordSessionRouteInput) => {
    const cleanIds = [...new Set(input.sessionIds.map((id) => (id ?? "").trim()).filter(Boolean))];
    if (cleanIds.length === 0) return;
    const owner =
      (input.profile ?? "").trim() ||
      cleanIds.map((id) => sessionProfileOf(id)).find(Boolean) ||
      launchProfile();
    const observedAt = input.observedAt ?? Date.now();
    const record: AuthoritativeRouteRecord = {
      route: input.route,
      fromWireRouteView: input.fromWireRouteView,
      origin: input.origin,
      observedAt,
      observedSeq: nextRouteObservationSeq(),
      ...(input.requestSeq !== undefined ? { requestSeq: input.requestSeq } : {}),
    };
    const transitions: Array<{ key: string; fromModel: string; toModel: string }> = [];
    set(sessionRouteByKeyAtom, (prev) => {
      let next: Record<string, AuthoritativeRouteRecord> | null = null;
      for (const id of cleanIds) {
        const key = sessionRouteKey(owner, id);
        if (!key) continue;
        const prior = prev[key];
        if (!shouldSupersedeRoute(prior, record)) continue;
        if (
          input.origin === "ws_event" &&
          prior?.route.model &&
          record.route.model &&
          prior.route.model !== record.route.model
        ) {
          transitions.push({ key, fromModel: prior.route.model, toModel: record.route.model });
        }
        if (!next) next = { ...prev };
        next[key] = record;
      }
      return next ?? prev;
    });
    if (transitions.length > 0) {
      set(routeTransitionByKeyAtom, (prev) => {
        const next = { ...prev };
        for (const item of transitions) {
          next[item.key] = {
            fromModel: item.fromModel,
            toModel: item.toModel,
            seq: record.observedSeq,
            observedAt,
          };
        }
        return next;
      });
    }
  },
);

export const clearPendingRouteAtom = atom(
  null,
  (
    _get,
    set,
    params: {
      profile?: string | null;
      sessionIds: ReadonlyArray<string | null | undefined>;
    },
  ) => {
    const keys = params.sessionIds
      .map((id) => sessionRouteKey(params.profile, id))
      .filter((k): k is string => Boolean(k));
    if (keys.length === 0) return;
    set(sessionRouteByKeyAtom, (prev) => {
      let changed = false;
      const next = { ...prev };
      for (const key of keys) {
        const existing = next[key];
        if (!existing?.route.pending) continue;
        next[key] = {
          ...existing,
          observedSeq: nextRouteObservationSeq(),
          route: { ...existing.route, pending: null },
        };
        changed = true;
      }
      return changed ? next : prev;
    });
  },
);

export const setPendingReasoningAtom = atom(
  null,
  (
    _get,
    set,
    params: {
      profile?: string | null;
      sessionIds: ReadonlyArray<string | null | undefined>;
      record: PendingReasoningRecord | null;
    },
  ) => {
    const keys = params.sessionIds
      .map((id) => sessionRouteKey(params.profile, id))
      .filter((k): k is string => Boolean(k));
    if (keys.length === 0) return;
    set(pendingReasoningByKeyAtom, (prev) => {
      const next = { ...prev };
      let changed = false;
      for (const key of keys) {
        if (params.record) {
          next[key] = params.record;
          changed = true;
        } else if (key in next) {
          delete next[key];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  },
);

export function readPendingReasoning(
  map: Record<string, PendingReasoningRecord>,
  profile: string | null | undefined,
  sessionIds: ReadonlyArray<string | null | undefined>,
): PendingReasoningRecord | null {
  for (const id of sessionIds) {
    const key = sessionRouteKey(profile, id);
    if (key && map[key]) return map[key]!;
  }
  return null;
}

export function readRouteTransition(
  map: Record<string, RouteTransitionRecord>,
  profile: string | null | undefined,
  sessionIds: ReadonlyArray<string | null | undefined>,
): RouteTransitionRecord | null {
  let best: RouteTransitionRecord | null = null;
  for (const id of sessionIds) {
    const key = sessionRouteKey(profile, id);
    const candidate = key ? map[key] : undefined;
    if (candidate && (!best || candidate.seq > best.seq)) best = candidate;
  }
  return best;
}

export function readSessionRouteRecord(
  map: Record<string, AuthoritativeRouteRecord>,
  profile: string | null | undefined,
  sessionIds: ReadonlyArray<string | null | undefined>,
): AuthoritativeRouteRecord | null {
  let best: AuthoritativeRouteRecord | undefined;
  for (const rawId of sessionIds) {
    const key = sessionRouteKey(profile, rawId);
    if (!key) continue;
    const candidate = map[key];
    if (candidate && shouldSupersedeRoute(best, candidate)) {
      best = candidate;
    }
  }
  return best ?? null;
}

export function readSessionRouteFromStore(
  store: JotaiStore,
  profile: string | null | undefined,
  sessionIds: ReadonlyArray<string | null | undefined>,
): AuthoritativeRouteRecord | null {
  return readSessionRouteRecord(store.get(sessionRouteByKeyAtom), profile, sessionIds);
}

export interface RouteMismatchDraft {
  text: string;
  attachments: ComposerAttachment[];
  workspacePath?: string;
  reasoningEffort?: ReasoningEffort;
  skillCommandNames?: string[];
}

export interface ActiveRouteMismatch {
  profile: string;
  sessionId: string;
  expectedModel?: string;
  expectedProvider?: string;
  expectedToken?: string;
  actualRoute: RouteView;
  draft?: RouteMismatchDraft;
  actionKind: "send" | "edit" | "regenerate" | "queue";
  /** True when canonical rewind already succeeded before prompt.submit hit 4009 (P1-2). */
  rewindCompleted?: boolean;
  /** Exact text submitted to prompt.submit (used for post-rewind resend without re-rewinding). */
  submittedText?: string;
  /** Submission ID correlated with this failure (P1-1). */
  submissionId?: string;
  /** True when a claim-stage 4009 could not be matched to a known local submission (disables 1-click resend). */
  unmatchedClaim?: boolean;
  editParams?: {
    rowId: number;
    text: string;
    keepOriginal?: boolean;
    originalText?: string;
    userOrdinal?: number;
  };
  regenerateParams?: {
    targetRowId?: number;
    targetText?: string;
    userOrdinal?: number;
    isLastTurn?: boolean;
  };
  queuedEntryId?: string;
  /** Strictly monotonic sequence number replacing wall-clock ms ordering (H192 P1-6). */
  seq?: number;
  /** Correlation group ID shared across retries of the same recovery flow to clear stale notices (H192 P1-6). */
  recoveryGroupId?: string;
  createdAt: number;
}

export interface PendingRouteSubmission {
  profile: string;
  sessionIds: string[];
  submissionId: string;
  admissionId?: string;
  actionKind: "send" | "edit" | "regenerate" | "queue";
  expectedModel?: string;
  expectedProvider?: string;
  expectedToken?: string;
  draft?: RouteMismatchDraft;
  editParams?: ActiveRouteMismatch["editParams"];
  regenerateParams?: ActiveRouteMismatch["regenerateParams"];
  rewindCompleted?: boolean;
  submittedText?: string;
  queuedEntryId?: string;
  userMessageId?: string;
  assistantMessageId?: string;
  createdAt: number;
}

const MAX_PENDING_SUBMISSIONS = 64;
const MAX_SETTLED_CLAIMS = 128;
const pendingSubmissions = new Map<string, PendingRouteSubmission>();
const settledClaimKeys = new Set<string>();

function pendingSubmissionKey(profile: string, submissionId: string): string {
  return JSON.stringify([profile.trim() || launchProfile(), submissionId.trim()]);
}

function settledClaimKey(profile: string, kind: "sub" | "adm", id: string): string {
  return JSON.stringify([profile.trim() || launchProfile(), kind, id.trim()]);
}

function markClaimSettled(profile: string, submissionId?: string, admissionId?: string): void {
  const keys = [
    submissionId?.trim() ? settledClaimKey(profile, "sub", submissionId) : "",
    admissionId?.trim() ? settledClaimKey(profile, "adm", admissionId) : "",
  ].filter(Boolean);
  for (const key of keys) {
    settledClaimKeys.delete(key);
    settledClaimKeys.add(key);
  }
  while (settledClaimKeys.size > MAX_SETTLED_CLAIMS) {
    const oldest = settledClaimKeys.values().next().value;
    if (oldest === undefined) break;
    settledClaimKeys.delete(oldest);
  }
}

/** Register an in-flight submission so claim-stage 4009 events correlate strictly by (profile, sessionId, submission_id). */
export function registerPendingRouteSubmission(entry: PendingRouteSubmission): void {
  const sid = entry.submissionId.trim();
  if (!sid) return;
  const key = pendingSubmissionKey(entry.profile, sid);
  pendingSubmissions.delete(key);
  pendingSubmissions.set(key, entry);
  while (pendingSubmissions.size > MAX_PENDING_SUBMISSIONS) {
    const oldest = pendingSubmissions.keys().next().value;
    if (oldest === undefined) break;
    pendingSubmissions.delete(oldest);
  }
}

export function bindPendingRouteSubmissionAdmission(
  profile: string,
  submissionId: string,
  admissionId: string,
): void {
  const key = pendingSubmissionKey(profile, submissionId);
  const existing = pendingSubmissions.get(key);
  if (existing && admissionId.trim()) {
    existing.admissionId = admissionId.trim();
  }
}

/**
 * Look up and consume a pending submission matching `(profile, sessionIds, submissionId | admissionId)`.
 * Returns `"duplicate"` when a duplicate claim-stage failure frame arrives for an already-settled
 * submission so it never overwrites the active banner with `unmatchedClaim: true` (P1-1 / P1-3).
 */
export function consumePendingRouteSubmission(params: {
  profile: string;
  sessionIds: ReadonlyArray<string | null | undefined>;
  submissionId?: string;
  admissionId?: string;
}): PendingRouteSubmission | "duplicate" | null {
  const owner = params.profile.trim() || launchProfile();
  const cleanSessionIds = new Set(
    params.sessionIds.map((id) => (id ?? "").trim()).filter(Boolean),
  );
  if (cleanSessionIds.size === 0) return null;

  const matchesSession = (entry: PendingRouteSubmission) =>
    entry.profile === owner && entry.sessionIds.some((id) => cleanSessionIds.has(id));

  if (params.submissionId?.trim()) {
    const key = pendingSubmissionKey(owner, params.submissionId);
    const direct = pendingSubmissions.get(key);
    if (direct && matchesSession(direct)) {
      pendingSubmissions.delete(key);
      markClaimSettled(owner, direct.submissionId, direct.admissionId ?? params.admissionId);
      return direct;
    }
    if (settledClaimKeys.has(settledClaimKey(owner, "sub", params.submissionId))) {
      return "duplicate";
    }
  }
  if (params.admissionId?.trim()) {
    const targetAdm = params.admissionId.trim();
    for (const [key, entry] of pendingSubmissions.entries()) {
      if (entry.admissionId === targetAdm && matchesSession(entry)) {
        pendingSubmissions.delete(key);
        markClaimSettled(owner, entry.submissionId, targetAdm);
        return entry;
      }
    }
    if (settledClaimKeys.has(settledClaimKey(owner, "adm", targetAdm))) {
      return "duplicate";
    }
  }
  return null;
}

export function deletePendingRouteSubmission(profile: string, submissionId: string | undefined): void {
  if (!submissionId?.trim()) return;
  pendingSubmissions.delete(pendingSubmissionKey(profile, submissionId));
}

export const routeMismatchByKeyAtom = atom<Record<string, ActiveRouteMismatch>>({});

export const setRouteMismatchAtom = atom(
  null,
  (_get, set, mismatch: ActiveRouteMismatch) => {
    const key = sessionRouteKey(mismatch.profile, mismatch.sessionId);
    if (!key) return;
    const seq = nextRouteMismatchSeq();
    const stamped: ActiveRouteMismatch = {
      ...mismatch,
      seq,
      recoveryGroupId: mismatch.recoveryGroupId ?? `rec-${seq}`,
    };
    set(routeMismatchByKeyAtom, (prev) => ({ ...prev, [key]: stamped }));
  },
);

export const clearRouteMismatchAtom = atom(
  null,
  (
    _get,
    set,
    params: {
      profile?: string | null;
      sessionIds: ReadonlyArray<string | null | undefined>;
      /** A banner action may only dismiss the exact failure the user saw. */
      onlyIfSeq?: number;
      /** Only clear mismatches whose monotonic seq <= this value so same-ms delayed receipts never wipe newer failures (H192 P1-6). */
      onlyIfSeqAtMost?: number;
    },
  ) => {
    const keys = params.sessionIds
      .map((id) => sessionRouteKey(params.profile, id))
      .filter((k): k is string => Boolean(k));
    if (keys.length === 0) return;
    set(routeMismatchByKeyAtom, (prev) => {
      let changed = false;
      const next = { ...prev };
      for (const key of keys) {
        if (key in next) {
          if (
            params.onlyIfSeqAtMost !== undefined &&
            (next[key]!.seq ?? 0) > params.onlyIfSeqAtMost
          ) {
            continue;
          }
          if (params.onlyIfSeq !== undefined && (next[key]!.seq ?? 0) !== params.onlyIfSeq) continue;
          delete next[key];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  },
);

export function readRouteMismatch(
  map: Record<string, ActiveRouteMismatch>,
  profile: string | null | undefined,
  sessionIds: ReadonlyArray<string | null | undefined>,
): ActiveRouteMismatch | null {
  for (const id of sessionIds) {
    const key = sessionRouteKey(profile, id);
    if (key && map[key]) return map[key]!;
  }
  return null;
}

export function __resetSessionRouteStoreForTests(store: JotaiStore = getDefaultStore()): void {
  routeObservationSeq = 0;
  routeMismatchSeq = 0;
  pendingSubmissions.clear();
  settledClaimKeys.clear();
  store.set(sessionRouteByKeyAtom, {});
  store.set(pendingReasoningByKeyAtom, {});
  store.set(routeTransitionByKeyAtom, {});
  store.set(routeMismatchByKeyAtom, {});
}

export interface UseMidTurnRouteControlsOptions {
  ownerProfile: string;
  taskId?: string;
  restSessionId?: string;
  runtimeSessionId?: string;
  queueKey: string | null;
  runtimeIsBusy: boolean;
  authoritativeRoute: RouteView | null;
  activeReasoningEffort: ReasoningEffort | null;
  ensureGatewaySession: () => Promise<string>;
  setSessionModel: (
    sessionId: string,
    model: string,
    provider?: string,
    confirmed?: boolean,
    ownerProfile?: string | null,
  ) => Promise<ConfigSetResult>;
  clearModelConfirmToken?: (sessionId: string, ownerProfile?: string | null) => void;
  setSessionReasoningEffort: (
    sessionId: string,
    effort: ReasoningEffort,
    ownerProfile?: string | null,
  ) => Promise<ConfigSetResult>;
  setPickedEffort: (sessionIds: ReadonlyArray<string | null | undefined>, effort: ReasoningEffort | null) => void;
  appendNotice: (input: { sessionId: string; text: string; level?: "info" | "warning" | "error" | "system" }) => void;
}

/**
 * Coordinates mid-turn next-turn model cancel, deferred reasoning effort queue/apply,
 * and single-line system route-change indicators (`旧模型 → 新模型`) without mutating
 * the running turn's displayed effort or existing `session-route.ts` invariants.
 */
export function useMidTurnRouteControls({
  ownerProfile,
  taskId,
  restSessionId,
  runtimeSessionId,
  queueKey,
  runtimeIsBusy,
  authoritativeRoute,
  activeReasoningEffort,
  ensureGatewaySession,
  setSessionModel,
  clearModelConfirmToken,
  setSessionReasoningEffort,
  setPickedEffort,
  appendNotice,
}: UseMidTurnRouteControlsOptions) {
  const sessionIds = useMemo(
    () => [runtimeSessionId, restSessionId, taskId],
    [restSessionId, runtimeSessionId, taskId],
  );
  const pendingReasoningMap = useAtomValue(pendingReasoningByKeyAtom);
  const routeTransitionMap = useAtomValue(routeTransitionByKeyAtom);
  const clearPendingRoute = useSetAtom(clearPendingRouteAtom);
  const setPendingReasoning = useSetAtom(setPendingReasoningAtom);

  const pendingReasoning = useMemo(
    () => readPendingReasoning(pendingReasoningMap, ownerProfile, sessionIds),
    [ownerProfile, pendingReasoningMap, sessionIds],
  );
  const routeTransition = useMemo(
    () => readRouteTransition(routeTransitionMap, ownerProfile, sessionIds),
    [ownerProfile, routeTransitionMap, sessionIds],
  );

  // Announce effective route transitions (`旧模型 → 新模型`) once per monotonic seq.
  const announcedTransitionSeqRef = useRef<number>(routeTransition?.seq ?? 0);
  const announcedSessionRef = useRef<string | undefined>(taskId);
  if (announcedSessionRef.current !== taskId) {
    announcedSessionRef.current = taskId;
    announcedTransitionSeqRef.current = routeTransition?.seq ?? 0;
  }
  useEffect(() => {
    if (!routeTransition || routeTransition.seq <= announcedTransitionSeqRef.current) return;
    announcedTransitionSeqRef.current = routeTransition.seq;
    const sid = runtimeSessionId ?? taskId;
    const text = formatRouteChangeNotice(routeTransition.fromModel, routeTransition.toModel);
    if (sid && text) {
      appendNotice({ sessionId: sid, text, level: "system" });
    }
  }, [appendNotice, routeTransition, runtimeSessionId, taskId]);

  // Promote deferred next-turn reasoning effort cleanly once the busy turn settles.
  const wasBusyRef = useRef(runtimeIsBusy);
  useEffect(() => {
    const settled = wasBusyRef.current && !runtimeIsBusy;
    wasBusyRef.current = runtimeIsBusy;
    if (!settled || !pendingReasoning) return;
    const { effort: targetEffort, deferredOnServer: alreadyOnServer, previousEffort } = pendingReasoning;
    setPendingReasoning({ profile: ownerProfile, sessionIds, record: null });
    setPickedEffort([runtimeSessionId, taskId], targetEffort);
    if (!alreadyOnServer) {
      void ensureGatewaySession()
        .then((sid) => setSessionReasoningEffort(sid, targetEffort, ownerProfile))
        .catch(() => setPickedEffort([runtimeSessionId, taskId], previousEffort));
    }
  }, [ensureGatewaySession, ownerProfile, pendingReasoning, runtimeIsBusy, runtimeSessionId, sessionIds, setPendingReasoning, setPickedEffort, setSessionReasoningEffort, taskId]);

  const onReasoningEffortSelect = useCallback(async (effort: ReasoningEffort) => {
    if (runtimeIsBusy) {
      if (effort === activeReasoningEffort) {
        setPendingReasoning({ profile: ownerProfile, sessionIds, record: null });
        return;
      }
      const previousEffort = pendingReasoning?.previousEffort ?? activeReasoningEffort;
      let deferredOnServer = false;
      try {
        const sid = await ensureGatewaySession();
        const result = await requestConfigSet({
          session_id: sid,
          key: "reasoning",
          value: effort,
          ...(ownerProfile ? { profile: ownerProfile } : {}),
        });
        deferredOnServer = Boolean(result.deferred || result.status === "deferred");
      } catch {
        // Legacy Core or busy refusal: retain client-side pending slot and apply on settle.
      }
      setPendingReasoning({ profile: ownerProfile, sessionIds, record: { effort, previousEffort, deferredOnServer } });
      return;
    }

    setPendingReasoning({ profile: ownerProfile, sessionIds, record: null });
    setPickedEffort([runtimeSessionId, taskId], effort);
    try {
      const gatewaySessionId = await ensureGatewaySession();
      await setSessionReasoningEffort(gatewaySessionId, effort, ownerProfile);
    } catch (error) {
      setPickedEffort([runtimeSessionId, taskId], null);
      console.error("设置思考强度失败：", error);
    }
  }, [activeReasoningEffort, ensureGatewaySession, ownerProfile, pendingReasoning?.previousEffort, runtimeIsBusy, runtimeSessionId, sessionIds, setPendingReasoning, setPickedEffort, setSessionReasoningEffort, taskId]);

  const onCancelPendingReasoning = useCallback(async () => {
    if (!pendingReasoning) return;
    const { previousEffort: prev, deferredOnServer } = pendingReasoning;
    setPendingReasoning({ profile: ownerProfile, sessionIds, record: null });
    if (deferredOnServer && prev) {
      try {
        const sid = await ensureGatewaySession();
        await requestConfigSet({ session_id: sid, key: "reasoning", value: prev, ...(ownerProfile ? { profile: ownerProfile } : {}) });
      } catch {}
    }
  }, [ensureGatewaySession, ownerProfile, pendingReasoning, sessionIds, setPendingReasoning]);

  const onCancelPendingRoute = useCallback(async () => {
    if (!authoritativeRoute?.pending) return;
    const committedModel = authoritativeRoute.model?.trim();
    const committedProvider = authoritativeRoute.provider?.trim() || undefined;
    clearPendingRoute({ profile: ownerProfile, sessionIds });
    if (queueKey && committedModel) {
      rebindQueuedPromptsRoute(queueKey, { token: authoritativeRoute.token || undefined, model: committedModel, provider: committedProvider });
    }
    try {
      const sid = await ensureGatewaySession();
      clearModelConfirmToken?.(sid, ownerProfile);
      if (committedModel) {
        await setSessionModel(sid, committedModel, committedProvider, false, ownerProfile);
        clearPendingRoute({ profile: ownerProfile, sessionIds: [...sessionIds, sid] });
      }
    } catch {}
  }, [authoritativeRoute, clearModelConfirmToken, clearPendingRoute, ensureGatewaySession, ownerProfile, queueKey, sessionIds, setSessionModel]);

  return {
    pendingReasoningEffort: pendingReasoning?.effort ?? null,
    onReasoningEffortSelect,
    onCancelPendingReasoning,
    onCancelPendingRoute,
  };
}

export function recordRouteFromConfigSetResult(
  store: JotaiStore,
  params: {
    profile: string;
    sessionIds: ReadonlyArray<string | null | undefined>;
    model: string;
    provider?: string;
    result: {
      route?: unknown;
      deferred?: boolean;
      status?: string;
      model?: string;
      provider?: string;
      value?: string;
      revision?: number;
    };
  },
): void {
  const { result, profile, sessionIds, model, provider } = params;
  const wireRoute = parseRouteView(result.route);
  if (wireRoute) {
    store.set(recordSessionRouteAtom, {
      profile,
      sessionIds,
      route: wireRoute,
      fromWireRouteView: true,
      origin: "rpc_mutate",
    });
    return;
  }
  if (result.deferred || result.status === "deferred") {
    const existing = readSessionRouteFromStore(store, profile, sessionIds)?.route;
    if (existing) {
      store.set(recordSessionRouteAtom, {
        profile,
        sessionIds,
        route: {
          ...existing,
          pending: { model, provider: provider ?? "", token: "", state: "queued" },
        },
        fromWireRouteView: Boolean(existing.token),
        origin: "rpc_mutate",
      });
    }
    return;
  }
  const synth = synthesizeLegacyRouteView({
    model: result.model ?? result.value ?? model,
    provider: result.provider ?? provider,
    revision: result.revision,
  });
  if (synth) {
    store.set(recordSessionRouteAtom, {
      profile,
      sessionIds,
      route: synth,
      fromWireRouteView: false,
      origin: "rpc_mutate",
    });
  }
}
