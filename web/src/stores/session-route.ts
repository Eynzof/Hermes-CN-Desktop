import { atom, getDefaultStore } from "jotai";
import type { RouteView } from "@hermes/protocol";
import type { ComposerAttachment } from "@/components/chat/composer-types";
import type { ReasoningEffort } from "@/lib/reasoning-effort";
import { launchProfile, sessionProfileOf } from "@/lib/session-profile";
import {
  parseRouteView,
  shouldSupersedeRoute,
  synthesizeLegacyRouteView,
  type AuthoritativeRouteOrigin,
  type AuthoritativeRouteRecord,
} from "@/lib/session-route";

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

export const sessionRouteByKeyAtom = atom<Record<string, AuthoritativeRouteRecord>>({});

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
    const record: AuthoritativeRouteRecord = {
      route: input.route,
      fromWireRouteView: input.fromWireRouteView,
      origin: input.origin,
      observedAt: input.observedAt ?? Date.now(),
      observedSeq: nextRouteObservationSeq(),
      ...(input.requestSeq !== undefined ? { requestSeq: input.requestSeq } : {}),
    };
    set(sessionRouteByKeyAtom, (prev) => {
      let next: Record<string, AuthoritativeRouteRecord> | null = null;
      for (const id of cleanIds) {
        const key = sessionRouteKey(owner, id);
        if (!key) continue;
        if (!shouldSupersedeRoute(prev[key], record)) continue;
        if (!next) next = { ...prev };
        next[key] = record;
      }
      return next ?? prev;
    });
  },
);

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
    const seq = mismatch.seq ?? nextRouteMismatchSeq();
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
      onlyIfCreatedAt?: number;
      /** Only clear mismatches created at or before this timestamp (legacy). */
      onlyIfOlderThan?: number;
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
          if (
            params.onlyIfCreatedAt !== undefined &&
            next[key]!.createdAt !== params.onlyIfCreatedAt
          ) {
            continue;
          }
          if (
            params.onlyIfOlderThan !== undefined &&
            next[key]!.createdAt > params.onlyIfOlderThan
          ) {
            continue;
          }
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
  store.set(routeMismatchByKeyAtom, {});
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
