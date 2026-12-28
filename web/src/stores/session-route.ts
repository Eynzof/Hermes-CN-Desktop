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

export function nextRouteObservationSeq(): number {
  routeObservationSeq += 1;
  return routeObservationSeq;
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
  createdAt: number;
}

export const routeMismatchByKeyAtom = atom<Record<string, ActiveRouteMismatch>>({});

export const setRouteMismatchAtom = atom(
  null,
  (_get, set, mismatch: ActiveRouteMismatch) => {
    const key = sessionRouteKey(mismatch.profile, mismatch.sessionId);
    if (!key) return;
    set(routeMismatchByKeyAtom, (prev) => ({ ...prev, [key]: mismatch }));
  },
);

export const clearRouteMismatchAtom = atom(
  null,
  (
    _get,
    set,
    params: { profile?: string | null; sessionIds: ReadonlyArray<string | null | undefined> },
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
