import {
  deleteSessionFenced,
  describeSessionMutationError,
  type SessionRef,
} from "@/lib/session-mutations";
import { scopedSessionKey } from "@/lib/session-key";
import { explicitProfile } from "@/lib/session-profile";
import { deleteJSON, postJSON } from "@/lib/transport";
import { MutationOkResponse } from "@hermes/protocol";

// v1.0 内核在没有网关的 Desktop 后端里，每次删除都要拿 profile 的独占维护锁；
// 并发删除会互相撞锁，返回 409 "Exclusive maintenance refused"。和上游 Desktop
// 一样逐个删除。
export const DELETE_SESSION_CONCURRENCY = 1;

/** 要操作（删除/归档）的对话：列表行要连档案一起给（同一个 id 可能在几个档案里）。 */
export type SessionTarget = string | SessionRef;

export interface NormalizedSessionTarget {
  id: string;
  profile?: string;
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
}

export interface ArchiveTargetRef {
  id: string;
  profile: string;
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
export async function deleteSessionRequest(id: string, profile?: string): Promise<void> {
  await deleteSessionFenced({ id, profile });
}

export async function deleteSessionsInBatches(
  ids: Iterable<SessionTarget>,
  deleteOne: (id: string, profile?: string) => Promise<void> = deleteSessionRequest,
  concurrency = DELETE_SESSION_CONCURRENCY,
): Promise<DeleteSessionsResult> {
  const targets = groupNormalizedTargetsByProfile(normalizeSessionTargets(ids));
  const requestedIds = targets.map((target) => target.id);
  const succeededKeys = new Set<string>();
  const failedByKey = new Map<string, NormalizedSessionTarget & { error: string }>();
  const workers = Math.max(1, Math.floor(concurrency));
  let cursor = 0;

  async function runWorker(): Promise<void> {
    while (cursor < targets.length) {
      const target = targets[cursor]!;
      cursor += 1;
      try {
        await deleteOne(target.id, target.profile);
        succeededKeys.add(target.key);
      } catch (error) {
        failedByKey.set(target.key, {
          ...target,
          error: describeSessionMutationError(error),
        });
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(workers, targets.length) }, () => runWorker()),
  );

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
  };
}

export async function archiveSessionRequest(
  id: string,
  profile: string,
  archived: boolean,
): Promise<void> {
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
  archiveOne: (id: string, profile: string, archived: boolean) => Promise<void> = archiveSessionRequest,
  onProgress?: (completed: number, total: number) => void,
): Promise<ArchiveSessionsResult> {
  const seen = new Set<string>();
  const normalized: ArchiveTargetRef[] = [];
  for (const raw of rawTargets) {
    const id = raw.id.trim();
    if (!id) continue;
    const profile = explicitProfile(raw.profile);
    const key = scopedSessionKey({ id, profile });
    if (seen.has(key)) continue;
    seen.add(key);
    normalized.push({
      id,
      profile,
      key,
      ...(raw.cacheProfile ? { cacheProfile: raw.cacheProfile } : {}),
    });
  }

  const ordered = groupNormalizedTargetsByProfile(normalized);
  const succeededTargets: ArchiveTargetRef[] = [];
  const failed: ArchiveSessionsFailure[] = [];
  let completed = 0;

  for (const target of ordered) {
    try {
      await archiveOne(target.id, target.profile, archived);
      succeededTargets.push(target);
    } catch (error) {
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
  };
}

export function describeArchiveFailure(result: ArchiveSessionsResult): string | null {
  if (result.failed.length === 0) return null;
  const action = result.archived ? "归档" : "取消归档";
  const sample = result.failed[0]?.error ? `：${result.failed[0].error}` : "";
  return `已${action} ${result.successCount} 个对话，${result.failureCount} 个失败${sample}`;
}
