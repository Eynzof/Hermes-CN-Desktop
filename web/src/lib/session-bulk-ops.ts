import {
  deleteSessionFenced,
  describeSessionMutationError,
  patchSessionFenced,
  type SessionRef,
} from "@/lib/session-mutations";
import {
  assertConnectionFence,
  captureConnectionFence,
  isConnectionFenceValid,
  isConnectionSwitchedError,
  type BackendConnectionFence,
} from "@/lib/connection-fence";
import { isDemoMode } from "@/demo/flag";
import { runtime } from "@/lib/runtime";
import { scopedSessionKey } from "@/lib/session-key";
import { explicitProfile } from "@/lib/session-profile";
import { deleteJSON, postJSON } from "@/lib/transport";
import { MutationOkResponse, type SearchResult, type SessionSummary, type SessionsResponse } from "@hermes/protocol";
import type { QueryClient } from "@tanstack/react-query";

/**
 * Whether session archive reads (`archived=include`) and writes (`PATCH /api/sessions/{id}`)
 * must target Core's native session router directly instead of Desktop's local Rust `api_proxy`
 * archive subresource (`POST/DELETE /api/sessions/{id}/archive` + `include_archived=true`).
 *
 * True in Remote mode (Rust `api_proxy` skips local archive interception) and on non-Tauri
 * browser surfaces served directly by Core (Gateway Webapp, standalone Core dashboard,
 * explicit non-companion `platform: "web"`, or production web bundles without desktop IPC).
 * False in Demo mode (`demo/rest-router.ts`), Tauri/Electron Managed & Local desktop modes,
 * Browser Companion Local mode (proxied through Rust `api_proxy`), Vite dev (`hermesSessionArchivePlugin`),
 * and jsdom/node unit tests that simulate Managed desktop without setting a web surface.
 */
export function usesCoreSessionArchive(): boolean {
  if (typeof window === "undefined") return false;
  if (isDemoMode()) return false;
  if (runtime.isRemote?.()) return true;
  if (runtime.isGatewayWebapp?.()) return true;
  const rt = window.__HERMES_RUNTIME__;
  const hasDesktopBridge =
    runtime.platform === "tauri" ||
    runtime.platform === "electron" ||
    Boolean(window.__TAURI_INTERNALS__) ||
    typeof window.hermesDesktop?.request === "function";
  if (hasDesktopBridge || rt?.browserCompanion) return false;
  return (
    Boolean(window.__HERMES_UI_SURFACE__) ||
    window.__HERMES_DASHBOARD_PROFILE__ !== undefined ||
    rt?.platform === "web" ||
    Boolean(import.meta.env?.PROD)
  );
}

// v1.0 内核在没有网关的 Desktop 后端里，每次删除都要拿 profile 的独占维护锁；
// 并发删除会互相撞锁，返回 409 "Exclusive maintenance refused"。和上游 Desktop
// 一样逐个删除。
export const DELETE_SESSION_CONCURRENCY = 1;

/** 要操作（删除/归档）的对话：列表行要连档案一起给（同一个 id 可能在几个档案里）。 */
export type SessionTarget = string | SessionRef;

export interface NormalizedSessionTarget {
  id: string;
  profile?: string;
  connection?: string;
  key: string;
}

export interface DeleteSessionsFailure {
  id: string;
  profile?: string;
  key?: string;
  error: string;
}

export interface DeleteSessionsResult {
  requestedIds: string[];
  requestedTargets: NormalizedSessionTarget[];
  succeededIds: string[];
  succeededTargets: NormalizedSessionTarget[];
  failed: DeleteSessionsFailure[];
  failedTargets: Array<NormalizedSessionTarget & { error: string }>;
  successCount: number;
  failureCount: number;
  abortedByConnectionSwitch: boolean;
  fence: BackendConnectionFence;
}

export interface ArchiveTargetRef {
  id: string;
  profile: string;
  connection: string;
  key: string;
  cacheProfile?: string;
}

export interface ArchiveSessionsFailure {
  id: string;
  profile: string;
  key: string;
  error: string;
}

export interface ArchiveSessionsResult {
  archived: boolean;
  requestedTargets: ArchiveTargetRef[];
  succeededTargets: ArchiveTargetRef[];
  failed: ArchiveSessionsFailure[];
  successCount: number;
  failureCount: number;
  abortedByConnectionSwitch: boolean;
  fence: BackendConnectionFence;
}

/**
 * Deduplicate targets by P0-6 `(connection, profile, session_id)` composite key
 * so identical `session_id` values from different profiles are never dropped.
 */
export function normalizeSessionTargets(
  targets: Iterable<SessionTarget>,
): NormalizedSessionTarget[] {
  const seen = new Set<string>();
  const out: NormalizedSessionTarget[] = [];
  for (const target of targets) {
    const id = (typeof target === "string" ? target : target.id).trim();
    if (!id) continue;
    const profile =
      typeof target === "string" ? undefined : target.profile?.trim() || undefined;
    const key = scopedSessionKey({ id, profile });
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ id, profile, key });
  }
  return out;
}

function groupNormalizedTargetsByProfile<T extends { profile?: string }>(
  targets: readonly T[],
): T[] {
  const buckets = new Map<string, T[]>();
  for (const target of targets) {
    const bucketKey = target.profile ? `p:${target.profile}` : "__unscoped__";
    const list = buckets.get(bucketKey);
    if (list) list.push(target);
    else buckets.set(bucketKey, [target]);
  }
  const ordered: T[] = [];
  for (const list of buckets.values()) {
    ordered.push(...list);
  }
  return ordered;
}

// v1.0 内核的 DELETE 必须带 mutation-snapshot 读到的修改凭据，裸 DELETE 一律 409。
export async function deleteSessionRequest(
  id: string,
  profile?: string,
  fence?: BackendConnectionFence,
): Promise<void> {
  await deleteSessionFenced({ id, profile }, undefined, undefined, undefined, { fence });
}

export async function deleteSessionsInBatches(
  ids: Iterable<SessionTarget>,
  deleteOne?: (id: string, profile?: string) => Promise<void>,
  concurrency = DELETE_SESSION_CONCURRENCY,
): Promise<DeleteSessionsResult> {
  const fence = captureConnectionFence();
  const targets = groupNormalizedTargetsByProfile(normalizeSessionTargets(ids)).map((target) => ({
    ...target,
    connection: fence.connectionScope,
  }));
  const requestedIds = targets.map((target) => target.id);
  const succeededKeys = new Set<string>();
  const failedByKey = new Map<string, NormalizedSessionTarget & { error: string }>();
  const workers = Math.max(1, Math.floor(concurrency));
  let cursor = 0;
  let abortedByConnectionSwitch = false;
  const runDelete = deleteOne ?? ((id: string, profile?: string) => deleteSessionRequest(id, profile, fence));

  async function runWorker(): Promise<void> {
    while (cursor < targets.length) {
      if (abortedByConnectionSwitch || !isConnectionFenceValid(fence)) {
        abortedByConnectionSwitch = true;
        break;
      }
      const target = targets[cursor]!;
      cursor += 1;
      try {
        await runDelete(target.id, target.profile);
        succeededKeys.add(target.key);
      } catch (error) {
        if (isConnectionSwitchedError(error) || !isConnectionFenceValid(fence)) {
          abortedByConnectionSwitch = true;
        }
        failedByKey.set(target.key, {
          ...target,
          error: describeSessionMutationError(error),
        });
        if (abortedByConnectionSwitch) break;
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(workers, targets.length) }, () => runWorker()),
  );

  if (abortedByConnectionSwitch) {
    const abortMessage = describeSessionMutationError("connection_switched");
    for (const target of targets) {
      if (!succeededKeys.has(target.key) && !failedByKey.has(target.key)) {
        failedByKey.set(target.key, { ...target, error: abortMessage });
      }
    }
  }

  const succeededTargets = targets.filter((target) => succeededKeys.has(target.key));
  const failedTargets = targets.flatMap((target) => {
    const item = failedByKey.get(target.key);
    return item ? [item] : [];
  });
  const failed: DeleteSessionsFailure[] = failedTargets.map((item) =>
    item.profile !== undefined
      ? { id: item.id, profile: item.profile, key: item.key, error: item.error }
      : { id: item.id, error: item.error },
  );

  return {
    requestedIds,
    requestedTargets: targets,
    succeededIds: succeededTargets.map((target) => target.id),
    succeededTargets,
    failed,
    failedTargets,
    successCount: succeededTargets.length,
    failureCount: failedTargets.length,
    abortedByConnectionSwitch,
    fence,
  };
}

export async function archiveSessionRequest(
  id: string,
  profile: string,
  archived: boolean,
  fence?: BackendConnectionFence,
): Promise<void> {
  assertConnectionFence(fence);
  // Core's HTTP router does not expose POST/DELETE /api/sessions/{id}/archive
  // (that subresource is intercepted locally by Desktop's Rust api_proxy only
  // in non-remote desktop / browser-companion local modes). In Remote mode and
  // direct browser/Webapp surfaces without Rust api_proxy, archive via Core's
  // fenced PATCH /api/sessions/{id}.
  if (usesCoreSessionArchive()) {
    await patchSessionFenced({ id, profile }, { archived }, undefined, undefined, { fence });
    return;
  }
  const path = `/api/sessions/${encodeURIComponent(id)}/archive?profile=${encodeURIComponent(profile)}`;
  if (archived) {
    await postJSON(path, {}, MutationOkResponse);
  } else {
    await deleteJSON(path, undefined, MutationOkResponse);
  }
}

export async function archiveSessionsInBatches(
  rawTargets: Iterable<{ id: string; profile?: string | null; cacheProfile?: string }>,
  archived: boolean,
  archiveOne?: (id: string, profile: string, archived: boolean) => Promise<void>,
  onProgress?: (completed: number, total: number) => void,
): Promise<ArchiveSessionsResult> {
  const fence = captureConnectionFence();
  const seen = new Set<string>();
  const normalized: ArchiveTargetRef[] = [];
  for (const raw of rawTargets) {
    const id = raw.id.trim();
    if (!id) continue;
    const profile = explicitProfile(raw.profile);
    const key = scopedSessionKey({ id, profile, connection: fence.connectionScope });
    if (seen.has(key)) continue;
    seen.add(key);
    normalized.push({
      id,
      profile,
      connection: fence.connectionScope,
      key,
      ...(raw.cacheProfile ? { cacheProfile: raw.cacheProfile } : {}),
    });
  }

  const ordered = groupNormalizedTargetsByProfile(normalized);
  const succeededTargets: ArchiveTargetRef[] = [];
  const failed: ArchiveSessionsFailure[] = [];
  let completed = 0;
  let abortedByConnectionSwitch = false;
  const runArchive = archiveOne ?? ((id: string, profile: string, arch: boolean) => archiveSessionRequest(id, profile, arch, fence));

  for (const target of ordered) {
    if (abortedByConnectionSwitch || !isConnectionFenceValid(fence)) {
      abortedByConnectionSwitch = true;
      failed.push({
        id: target.id,
        profile: target.profile,
        key: target.key,
        error: describeSessionMutationError("connection_switched"),
      });
      completed += 1;
      onProgress?.(completed, ordered.length);
      continue;
    }
    try {
      await runArchive(target.id, target.profile, archived);
      succeededTargets.push(target);
    } catch (error) {
      if (isConnectionSwitchedError(error) || !isConnectionFenceValid(fence)) {
        abortedByConnectionSwitch = true;
      }
      failed.push({
        id: target.id,
        profile: target.profile,
        key: target.key,
        error: describeSessionMutationError(error),
      });
    }
    completed += 1;
    onProgress?.(completed, ordered.length);
  }

  return {
    archived,
    requestedTargets: ordered,
    succeededTargets,
    failed,
    successCount: succeededTargets.length,
    failureCount: failed.length,
    abortedByConnectionSwitch,
    fence,
  };
}

export function describeArchiveFailure(result: ArchiveSessionsResult): string | null {
  if (result.failed.length === 0) return null;
  const action = result.archived ? "归档" : "取消归档";
  const sample = result.failed[0]?.error ? `：${result.failed[0].error}` : "";
  return `已${action} ${result.successCount} 个对话，${result.failureCount} 个失败${sample}`;
}

export interface RemovedArchiveCacheEntries {
  listRows: Array<{ queryKey: readonly unknown[]; row: SessionSummary; index: number }>;
  searchItems: Array<{ queryKey: readonly unknown[]; items: SearchResult[] }>;
}

/** Capture only the target row(s) removed by an optimistic archive so rollback never overwrites sibling mutations. */
export function captureRemovedArchiveCacheEntries(
  qc: QueryClient,
  lists: { queryKey: readonly unknown[] },
  searches: { queryKey: readonly unknown[] },
  id: string,
): RemovedArchiveCacheEntries {
  const listRows: RemovedArchiveCacheEntries["listRows"] = [];
  for (const [queryKey, data] of qc.getQueriesData<SessionsResponse>(lists)) {
    if (!data) continue;
    const index = data.sessions.findIndex((session) => session.id === id);
    if (index >= 0) listRows.push({ queryKey, row: data.sessions[index]!, index });
  }
  const searchItems: RemovedArchiveCacheEntries["searchItems"] = [];
  for (const [queryKey, data] of qc.getQueriesData<{ results: SearchResult[] }>(searches)) {
    const items = data?.results.filter((result) => result.session_id === id) ?? [];
    if (items.length > 0) searchItems.push({ queryKey, items });
  }
  return { listRows, searchItems };
}

/** Surgically re-insert only the removed target row(s) while preserving sibling reads, renames, and arriving rows. */
export function restoreRemovedArchiveCacheEntries(
  qc: QueryClient,
  removed: RemovedArchiveCacheEntries,
  id: string,
): void {
  for (const { queryKey, row, index } of removed.listRows) {
    qc.setQueryData<SessionsResponse>(queryKey, (current) => {
      if (!current || current.sessions.some((s) => s.id === row.id)) return current;
      const at = Math.min(index, current.sessions.length);
      return {
        ...current,
        sessions: [...current.sessions.slice(0, at), row, ...current.sessions.slice(at)],
        total: current.total + 1,
      };
    });
  }
  for (const { queryKey, items } of removed.searchItems) {
    qc.setQueryData<{ results: SearchResult[] }>(queryKey, (current) => {
      if (!current || current.results.some((r) => r.session_id === id)) return current;
      return { ...current, results: [...items, ...current.results] };
    });
  }
}
