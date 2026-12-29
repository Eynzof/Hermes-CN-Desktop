import { scopedSessionKey } from "@/lib/session-key";
import { explicitProfile } from "@/lib/session-profile";
import { isLegacyBareKeyOwner } from "@/lib/session-ui-state";

export const WORKBENCH_SESSION_ORDER_STORAGE_KEY = "hermes.workbench.session-order.v1";

export type WorkbenchSessionOrderMap = Record<string, string[]>;

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string" && item.trim().length > 0);
}

function dedupeIds(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of ids) {
    const id = raw.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

export function readWorkbenchSessionOrderMap(): WorkbenchSessionOrderMap {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(WORKBENCH_SESSION_ORDER_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const result: WorkbenchSessionOrderMap = {};
    for (const [groupKey, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!groupKey.trim() || !isStringArray(value)) continue;
      const clean = dedupeIds(value);
      if (clean.length > 0) result[groupKey] = clean;
    }
    return result;
  } catch {
    return {};
  }
}

export function writeWorkbenchSessionOrderMap(map: WorkbenchSessionOrderMap): void {
  if (typeof window === "undefined") return;
  try {
    const normalized: WorkbenchSessionOrderMap = {};
    for (const [groupKey, ids] of Object.entries(map)) {
      if (!groupKey.trim()) continue;
      const clean = dedupeIds(ids);
      if (clean.length > 0) normalized[groupKey] = clean;
    }
    if (Object.keys(normalized).length === 0) {
      window.localStorage.removeItem(WORKBENCH_SESSION_ORDER_STORAGE_KEY);
    } else {
      window.localStorage.setItem(WORKBENCH_SESSION_ORDER_STORAGE_KEY, JSON.stringify(normalized));
    }
  } catch {
    // Ignore storage quota / private-mode errors gracefully.
  }
}

function lookupOrderRank(
  rank: ReadonlyMap<string, number>,
  item: { id: string; profile?: string | null },
): number | undefined {
  const scoped = scopedSessionKey({ id: item.id, profile: item.profile });
  const scopedIdx = rank.get(scoped);
  if (scopedIdx !== undefined) return scopedIdx;
  const folderKey = `${explicitProfile(item.profile)}::${item.id}`;
  const folderIdx = rank.get(folderKey);
  if (folderIdx !== undefined) return folderIdx;
  if (item.profile === undefined || item.profile === null || isLegacyBareKeyOwner(item.profile)) {
    return rank.get(item.id);
  }
  return undefined;
}

/**
 * Apply a saved per-group session order to a list of sessions:
 * - Sessions not present in `savedIds` (newly created/arrived) are placed at the top
 *   in their original order (typically most-recently-active first).
 * - Sessions present in `savedIds` follow the saved order (matching by P0-6 composite
 *   key first, with legacy bare-key fallback only where ownership is unambiguous).
 * - Deleted/absent session IDs in `savedIds` are naturally ignored.
 */
export function applyGroupSessionOrder<T extends { id: string; profile?: string | null }>(
  sessions: readonly T[],
  savedIds: readonly string[] | undefined,
): T[] {
  if (!savedIds || savedIds.length === 0 || sessions.length <= 1) {
    return [...sessions];
  }
  const rank = new Map<string, number>();
  savedIds.forEach((id, index) => {
    if (!rank.has(id)) rank.set(id, index);
  });

  const newcomers: T[] = [];
  const ordered: Array<{ item: T; index: number }> = [];
  for (const item of sessions) {
    const idx = lookupOrderRank(rank, item);
    if (idx === undefined) {
      newcomers.push(item);
    } else {
      ordered.push({ item, index: idx });
    }
  }

  ordered.sort((a, b) => a.index - b.index);
  return [...newcomers, ...ordered.map((entry) => entry.item)];
}

/**
 * Reorder `visibleIds` by moving `activeId` to `overId`'s position.
 * Returns `null` if either ID is missing or positions are unchanged.
 */
export function reorderGroupSessionIds(
  visibleIds: readonly string[],
  activeId: string,
  overId: string,
): string[] | null {
  if (activeId === overId) return null;
  const from = visibleIds.indexOf(activeId);
  const to = visibleIds.indexOf(overId);
  if (from < 0 || to < 0 || from === to) return null;
  const next = [...visibleIds];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

export function saveGroupSessionOrder(
  currentMap: WorkbenchSessionOrderMap,
  groupKey: string,
  orderedIds: readonly string[],
  liveIds?: ReadonlySet<string>,
): WorkbenchSessionOrderMap {
  const clean = dedupeIds(orderedIds).filter((id) => !liveIds || liveIds.has(id));
  const next: WorkbenchSessionOrderMap = { ...currentMap };
  if (clean.length === 0) {
    delete next[groupKey];
  } else {
    next[groupKey] = clean;
  }
  writeWorkbenchSessionOrderMap(next);
  return next;
}

export function resetGroupSessionOrder(
  currentMap: WorkbenchSessionOrderMap,
  groupKey: string,
): WorkbenchSessionOrderMap {
  if (!(groupKey in currentMap)) return currentMap;
  const next: WorkbenchSessionOrderMap = { ...currentMap };
  delete next[groupKey];
  writeWorkbenchSessionOrderMap(next);
  return next;
}

/**
 * Remove deleted session IDs from all groups in the order map.
 * Returns the original map reference when nothing changed.
 */
export function pruneWorkbenchSessionOrderMap(
  currentMap: WorkbenchSessionOrderMap,
  liveIds: ReadonlySet<string>,
): WorkbenchSessionOrderMap {
  let changed = false;
  const next: WorkbenchSessionOrderMap = {};
  for (const [groupKey, ids] of Object.entries(currentMap)) {
    const kept = ids.filter((id) => liveIds.has(id));
    if (kept.length !== ids.length) changed = true;
    if (kept.length > 0) {
      next[groupKey] = kept;
    } else if (ids.length > 0) {
      changed = true;
    }
  }
  if (!changed) return currentMap;
  writeWorkbenchSessionOrderMap(next);
  return next;
}

export function hasCustomGroupOrder(
  orderMap: WorkbenchSessionOrderMap,
  groupKey: string,
  visibleSessions: readonly { id: string; profile?: string | null }[],
): boolean {
  const saved = orderMap[groupKey];
  if (!saved || saved.length === 0 || visibleSessions.length < 2) return false;
  const rank = new Map<string, number>();
  saved.forEach((id, index) => {
    if (!rank.has(id)) rank.set(id, index);
  });
  let matchCount = 0;
  for (const item of visibleSessions) {
    if (lookupOrderRank(rank, item) !== undefined) {
      matchCount += 1;
      if (matchCount >= 2) return true;
    }
  }
  return false;
}

export function __resetWorkbenchSessionOrderForTests(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(WORKBENCH_SESSION_ORDER_STORAGE_KEY);
  } catch {}
}
