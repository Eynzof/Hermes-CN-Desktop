// 51-feature closed-enum local aggregator for Schema v3 (`feature_usage_daily`).
//
// Strict 1:1 parity with `hermes-hub-infra/internal/telemetry/catalog.go:5-57` and
// `docs/PROTOCOL.md`. Persists device-wide inside global `v3` storage, freezes
// pending batches durably before POST (R2 P1-4), records UTC receipt day on 200
// (R2 P1-3), and tracks window/document listeners independently (P2-8).
import {
  isTelemetryFeatureId,
  TELEMETRY_FEATURE_GROUPS,
  TELEMETRY_FEATURE_IDS,
  VALID_ITEM_COUNT_BUCKETS,
  type ItemCountBucket,
  type ProfileCountBucket,
  type TelemetryFeatureGroup,
  type TelemetryFeatureId,
} from "./telemetry-catalog";
import {
  canRecordTelemetry,
  getTelemetryToggleEpoch,
  safeAddDocumentListener,
  safeAddWindowListener,
  safeSubscribeUiStore,
  safeUiStoreGeneration,
} from "./telemetry-gate";
import {
  clearPendingBatchUnpersisted,
  isPlausibleTimestamp,
  LEGACY_FEATURE_BUCKET_KEY,
  LEGACY_FEATURE_LAST_REPORTED_KEY,
  markPendingBatchUnpersisted,
  randomBatchId,
  readGlobalV3State,
  telemetryUtcDay,
  updateGlobalV3State,
  updateGlobalV3StateDurable,
  type StoredFeatureBucketEntry,
  type StoredPendingFeatureBatch,
} from "./telemetry-store";

export {
  isTelemetryFeatureId,
  TELEMETRY_FEATURE_GROUPS,
  TELEMETRY_FEATURE_IDS,
  type ItemCountBucket,
  type ProfileCountBucket,
  type TelemetryFeatureGroup,
  type TelemetryFeatureId,
};

/** Legacy per-profile keys retained only as exported references / cleanup targets. */
export const TELEMETRY_FEATURE_BUCKET_KEY = LEGACY_FEATURE_BUCKET_KEY;
export const TELEMETRY_FEATURE_LAST_REPORTED_KEY = LEGACY_FEATURE_LAST_REPORTED_KEY;
export const TELEMETRY_FEATURE_FLUSH_INTERVAL_MS = 60_000;
export const TELEMETRY_VISIT_DWELL_MS = 3_000;
export const MAX_FEATURE_COUNT = 9_999;
export const MAX_FEATURES_PER_REPORT = 60;

export interface FeatureBucketEntry {
  used: number;
  visit: number;
  configured: boolean;
  bucket?: ItemCountBucket;
}

export interface TelemetryFeatureItem {
  feature_id: TelemetryFeatureId;
  feature_group: TelemetryFeatureGroup;
  used_count: number;
  visit_count: number;
  configured: boolean;
  item_count_bucket?: ItemCountBucket;
}

export interface FeatureSnapshotResult {
  items: TelemetryFeatureItem[];
  counts: Record<string, { used: number; visit: number }>;
}

interface FeatureDirtyDelta {
  used: number;
  visit: number;
  configured?: boolean;
  bucket?: ItemCountBucket;
}

export function clampFeatureCount(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return 0;
  return Math.min(MAX_FEATURE_COUNT, Math.trunc(value));
}

export function sanitizeItemCountBucket(value: unknown): ItemCountBucket | undefined {
  return typeof value === "string" && VALID_ITEM_COUNT_BUCKETS.has(value)
    ? (value as ItemCountBucket)
    : undefined;
}

export function toItemCountBucket(count: number): ItemCountBucket {
  if (!Number.isFinite(count) || count <= 0) return "0";
  if (count === 1) return "1";
  if (count <= 5) return "2-5";
  return "6+";
}

export function toProfileCountBucket(count: number): ProfileCountBucket | undefined {
  if (!Number.isFinite(count) || count < 1) return undefined;
  if (count === 1) return "1";
  if (count <= 3) return "2-3";
  return "4+";
}

let dirtyDeltas = new Map<TelemetryFeatureId, FeatureDirtyDelta>();
let dirtyEpoch = -1;
let dirtyGeneration = -1;
let persistTimer: ReturnType<typeof setTimeout> | null = null;
let windowLifecycleInstalled = false;
let documentLifecycleInstalled = false;
let hydrationRecoveryInstalled = false;
/** Retryable copy of an uncommitted frozen delta so failed freezes survive profile reload (R3 P1-5). */
let uncommittedFrozen: {
  epoch: number;
  batch: StoredPendingFeatureBatch;
  dirtySnapshot: Map<TelemetryFeatureId, FeatureDirtyDelta>;
} | null = null;

function cancelPersistTimer(): void {
  if (persistTimer !== null) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
}

function ensureHydrationRecovery(): void {
  if (hydrationRecoveryInstalled) return;
  hydrationRecoveryInstalled = true;
  safeSubscribeUiStore(() => {
    if (uncommittedFrozen) syncDirtyState();
  });
}

function syncDirtyState(): void {
  const epoch = getTelemetryToggleEpoch();
  const gen = safeUiStoreGeneration();
  if (dirtyEpoch !== epoch) {
    cancelPersistTimer();
    dirtyDeltas.clear();
    uncommittedFrozen = null;
    dirtyEpoch = epoch;
    dirtyGeneration = gen;
    return;
  }
  if (dirtyGeneration !== gen) {
    cancelPersistTimer();
    dirtyDeltas.clear();
    dirtyGeneration = gen;
    if (uncommittedFrozen && uncommittedFrozen.epoch === epoch && canRecordTelemetry()) {
      const v3 = readGlobalV3State();
      const alreadyPersisted =
        v3.featurePending?.batchId === uncommittedFrozen.batch.batchId ||
        (typeof v3.featureLastSentAt === "number" && v3.featureLastSentAt >= uncommittedFrozen.batch.periodEndMs);
      if (!alreadyPersisted) {
        for (const [id, delta] of uncommittedFrozen.dirtySnapshot) {
          const cur = dirtyDeltas.get(id) ?? { used: 0, visit: 0 };
          cur.used = clampFeatureCount(cur.used + delta.used);
          cur.visit = clampFeatureCount(cur.visit + delta.visit);
          if (delta.configured !== undefined) cur.configured = delta.configured;
          if (delta.bucket !== undefined) cur.bucket = delta.bucket;
          dirtyDeltas.set(id, cur);
        }
        if (dirtyDeltas.size > 0) schedulePersist();
      }
      uncommittedFrozen = null;
    }
  }
}

function parseStoredFeatures(
  raw: Readonly<Record<string, StoredFeatureBucketEntry>> | undefined,
): Map<TelemetryFeatureId, FeatureBucketEntry> {
  const out = new Map<TelemetryFeatureId, FeatureBucketEntry>();
  if (!raw || typeof raw !== "object") return out;
  for (const [key, value] of Object.entries(raw)) {
    if (!isTelemetryFeatureId(key) || !value || typeof value !== "object" || Array.isArray(value)) continue;
    const used = clampFeatureCount(value.used);
    const visit = clampFeatureCount(value.visit);
    const configured = value.configured === true;
    const bucket = sanitizeItemCountBucket(value.bucket);
    if (used === 0 && visit === 0 && !configured && bucket === undefined) continue;
    out.set(key, { used, visit, configured, ...(bucket ? { bucket } : {}) });
  }
  return out;
}

function mergeWithDirtyDeltas(
  base: Map<TelemetryFeatureId, FeatureBucketEntry>,
): Map<TelemetryFeatureId, FeatureBucketEntry> {
  syncDirtyState();
  const merged = new Map<TelemetryFeatureId, FeatureBucketEntry>();
  for (const [id, entry] of base) merged.set(id, { ...entry });
  for (const [id, delta] of dirtyDeltas) {
    const existing = merged.get(id) ?? { used: 0, visit: 0, configured: false };
    const used = clampFeatureCount(existing.used + delta.used);
    const visit = clampFeatureCount(existing.visit + delta.visit);
    const configured = delta.configured !== undefined ? delta.configured : existing.configured;
    const bucket = delta.bucket !== undefined ? delta.bucket : existing.bucket;
    if (used === 0 && visit === 0 && !configured && bucket === undefined) merged.delete(id);
    else merged.set(id, { used, visit, configured, ...(bucket ? { bucket } : {}) });
  }
  return merged;
}

function serializeFeatureMap(
  map: ReadonlyMap<TelemetryFeatureId, FeatureBucketEntry>,
): Record<string, StoredFeatureBucketEntry> {
  const out: Record<string, StoredFeatureBucketEntry> = {};
  for (const [id, entry] of map) {
    const used = clampFeatureCount(entry.used);
    const visit = clampFeatureCount(entry.visit);
    const configured = entry.configured === true;
    const bucket = sanitizeItemCountBucket(entry.bucket);
    if (used === 0 && visit === 0 && !configured && bucket === undefined) continue;
    out[id] = { used, visit, configured, ...(bucket ? { bucket } : {}) };
  }
  return out;
}

export function flushFeatureTelemetryBucket(now = Date.now()): void {
  cancelPersistTimer();
  try {
    syncDirtyState();
    if (!canRecordTelemetry()) return;
    if (dirtyDeltas.size === 0) {
      if (
        uncommittedFrozen &&
        uncommittedFrozen.epoch === getTelemetryToggleEpoch() &&
        readGlobalV3State(now).featurePending?.batchId === uncommittedFrozen.batch.batchId
      ) {
        updateGlobalV3State((current) => current, now);
      }
      return;
    }
    const snapshot = new Map(dirtyDeltas);
    const wrote = updateGlobalV3State((current) => {
      const base = parseStoredFeatures(current.features);
      for (const [id, delta] of snapshot) {
        const existing = base.get(id) ?? { used: 0, visit: 0, configured: false };
        const used = clampFeatureCount(existing.used + delta.used);
        const visit = clampFeatureCount(existing.visit + delta.visit);
        const configured = delta.configured !== undefined ? delta.configured : existing.configured;
        const bucket = delta.bucket !== undefined ? delta.bucket : existing.bucket;
        if (used === 0 && visit === 0 && !configured && bucket === undefined) base.delete(id);
        else base.set(id, { used, visit, configured, ...(bucket ? { bucket } : {}) });
      }
      return { ...current, features: serializeFeatureMap(base) };
    }, now);
    if (wrote) dirtyDeltas.clear();
  } catch {}
}

const onWindowFeatureFlush = () => flushFeatureTelemetryBucket();
const onDocumentFeatureVisibilityFlush = () => {
  try {
    if (typeof document !== "undefined" && document.visibilityState === "hidden") {
      flushFeatureTelemetryBucket();
    }
  } catch {}
};

function ensureLifecycleFlush(): void {
  if (!windowLifecycleInstalled) {
    if (
      safeAddWindowListener("pagehide", onWindowFeatureFlush) &&
      safeAddWindowListener("beforeunload", onWindowFeatureFlush)
    ) {
      windowLifecycleInstalled = true;
    }
  }
  if (!documentLifecycleInstalled) {
    if (safeAddDocumentListener("visibilitychange", onDocumentFeatureVisibilityFlush)) {
      documentLifecycleInstalled = true;
    }
  }
}

function schedulePersist(): void {
  ensureLifecycleFlush();
  if (persistTimer !== null) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    flushFeatureTelemetryBucket();
  }, TELEMETRY_FEATURE_FLUSH_INTERVAL_MS);
}

function ensureDelta(featureId: TelemetryFeatureId): FeatureDirtyDelta {
  syncDirtyState();
  let delta = dirtyDeltas.get(featureId);
  if (!delta) {
    delta = { used: 0, visit: 0 };
    dirtyDeltas.set(featureId, delta);
  }
  return delta;
}

function currentCombinedMap(): Map<TelemetryFeatureId, FeatureBucketEntry> {
  return mergeWithDirtyDeltas(parseStoredFeatures(readGlobalV3State().features));
}

export function getLiveFeatureUsedCount(featureId: TelemetryFeatureId): number {
  return currentCombinedMap().get(featureId)?.used ?? 0;
}

export function recordFeatureUsed(
  featureId: TelemetryFeatureId,
  itemCountBucket?: ItemCountBucket,
): void {
  try {
    if (!isTelemetryFeatureId(featureId) || !canRecordTelemetry()) return;
    const delta = ensureDelta(featureId);
    delta.used = clampFeatureCount(delta.used + 1);
    const bucket = sanitizeItemCountBucket(itemCountBucket);
    if (bucket !== undefined) delta.bucket = bucket;
    schedulePersist();
  } catch {}
}

export function recordFeatureVisit(featureId: TelemetryFeatureId): void {
  try {
    if (!isTelemetryFeatureId(featureId) || !canRecordTelemetry()) return;
    const delta = ensureDelta(featureId);
    delta.visit = clampFeatureCount(delta.visit + 1);
    schedulePersist();
  } catch {}
}

export function setFeatureConfigured(
  featureId: TelemetryFeatureId,
  configured: boolean,
  itemCountBucket?: ItemCountBucket,
): void {
  try {
    if (!isTelemetryFeatureId(featureId) || !canRecordTelemetry()) return;
    const nextConfigured = configured === true;
    const bucket = sanitizeItemCountBucket(itemCountBucket);
    const current = currentCombinedMap().get(featureId);
    if (!current && !nextConfigured && bucket === undefined) return;
    if (
      current &&
      current.configured === nextConfigured &&
      (bucket === undefined || current.bucket === bucket)
    ) {
      return;
    }
    const delta = ensureDelta(featureId);
    delta.configured = nextConfigured;
    if (bucket !== undefined) delta.bucket = bucket;
    schedulePersist();
  } catch {}
}

export function clearFeatureTelemetryState(): void {
  cancelPersistTimer();
  dirtyDeltas.clear();
  uncommittedFrozen = null;
  dirtyEpoch = getTelemetryToggleEpoch();
  dirtyGeneration = safeUiStoreGeneration();
}

export function snapshotFeatureTelemetryForReport(): FeatureSnapshotResult {
  if (!canRecordTelemetry()) return { items: [], counts: {} };
  const combined = currentCombinedMap();
  const items: TelemetryFeatureItem[] = [];
  const counts: Record<string, { used: number; visit: number }> = {};
  const ids = [...combined.keys()].sort();
  for (const id of ids) {
    if (items.length >= MAX_FEATURES_PER_REPORT) break;
    if (!isTelemetryFeatureId(id)) continue;
    const entry = combined.get(id);
    if (!entry) continue;
    const used = clampFeatureCount(entry.used);
    const visit = clampFeatureCount(entry.visit);
    const configured = entry.configured === true;
    if (used === 0 && visit === 0 && !configured) continue;
    items.push({
      feature_id: id,
      feature_group: TELEMETRY_FEATURE_GROUPS[id],
      used_count: used,
      visit_count: visit,
      configured,
      ...(entry.bucket ? { item_count_bucket: entry.bucket } : {}),
    });
    if (used > 0 || visit > 0) counts[id] = { used, visit };
  }
  return { items, counts };
}

/**
 * Durably freeze a bounded pending `feature_usage_daily` batch inside global `v3`
 * storage and await native persistence commit BEFORE dispatch (R2 P1-4, R3 P1-4/P1-5).
 * Always returns the ORIGINAL immutable candidate batch so a concurrent same-generation
 * cache replacement can never piggyback on this persistence await.
 */
export async function freezeFeaturePendingBatchDurable(input: {
  periodStartMs: number;
  periodEndMs: number;
  installKind?: string;
  connectionMode?: string;
  profileCountBucket?: ProfileCountBucket;
  now: number;
}): Promise<{ batch: StoredPendingFeatureBatch; durable: boolean } | null> {
  if (!canRecordTelemetry()) return null;
  if (readGlobalV3State(input.now).featurePending) return null;

  syncDirtyState();
  const startEpoch = getTelemetryToggleEpoch();
  const { items } = snapshotFeatureTelemetryForReport();
  const pendingDirty = new Map(dirtyDeltas);
  cancelPersistTimer();
  dirtyDeltas.clear();

  const batch: StoredPendingFeatureBatch = {
    batchId: randomBatchId(),
    periodStartMs: input.periodStartMs,
    periodEndMs: input.periodEndMs,
    items: items.map((item) => ({ ...item })),
    ...(input.installKind ? { installKind: input.installKind } : {}),
    ...(input.connectionMode ? { connectionMode: input.connectionMode } : {}),
    ...(input.profileCountBucket ? { profileCountBucket: input.profileCountBucket } : {}),
  };

  markPendingBatchUnpersisted(batch.batchId);
  uncommittedFrozen = { epoch: startEpoch, batch, dirtySnapshot: pendingDirty };
  ensureHydrationRecovery();

  let wroteCandidate = false;
  const durable = await updateGlobalV3StateDurable((current) => {
    if (current.featurePending) return current;
    wroteCandidate = true;
    const live = parseStoredFeatures(current.features);
    for (const [id, delta] of pendingDirty) {
      const existing = live.get(id) ?? { used: 0, visit: 0, configured: false };
      const used = clampFeatureCount(existing.used + delta.used);
      const visit = clampFeatureCount(existing.visit + delta.visit);
      const configured = delta.configured !== undefined ? delta.configured : existing.configured;
      const bucket = delta.bucket !== undefined ? delta.bucket : existing.bucket;
      if (used === 0 && visit === 0 && !configured && bucket === undefined) live.delete(id);
      else live.set(id, { used, visit, configured, ...(bucket ? { bucket } : {}) });
    }
    for (const item of batch.items) {
      if (!isTelemetryFeatureId(item.feature_id)) continue;
      const entry = live.get(item.feature_id);
      if (!entry) continue;
      entry.used = Math.max(0, clampFeatureCount(entry.used) - clampFeatureCount(item.used_count));
      entry.visit = Math.max(0, clampFeatureCount(entry.visit) - clampFeatureCount(item.visit_count));
      if (entry.used === 0 && entry.visit === 0 && !entry.configured) live.delete(item.feature_id);
    }
    return { ...current, features: serializeFeatureMap(live), featurePending: batch };
  }, input.now);

  if (!wroteCandidate) {
    clearPendingBatchUnpersisted(batch.batchId);
    if (uncommittedFrozen?.batch.batchId === batch.batchId) uncommittedFrozen = null;
    if (startEpoch === getTelemetryToggleEpoch()) {
      for (const [id, delta] of pendingDirty) {
        const cur = dirtyDeltas.get(id) ?? { used: 0, visit: 0 };
        cur.used = clampFeatureCount(cur.used + delta.used);
        cur.visit = clampFeatureCount(cur.visit + delta.visit);
        if (delta.configured !== undefined) cur.configured = delta.configured;
        if (delta.bucket !== undefined) cur.bucket = delta.bucket;
        dirtyDeltas.set(id, cur);
      }
      if (dirtyDeltas.size > 0) schedulePersist();
    }
    return null;
  }

  if (durable) {
    if (readGlobalV3State(input.now).featurePending?.batchId === batch.batchId) {
      clearPendingBatchUnpersisted(batch.batchId);
    }
    if (uncommittedFrozen?.batch.batchId === batch.batchId) uncommittedFrozen = null;
  } else if (startEpoch !== getTelemetryToggleEpoch()) {
    if (uncommittedFrozen?.batch.batchId === batch.batchId) uncommittedFrozen = null;
  }
  return { batch, durable };
}

export async function persistExistingFeaturePendingDurable(
  batch: StoredPendingFeatureBatch,
  now: number,
  clearRetry = false,
): Promise<boolean> {
  markPendingBatchUnpersisted(batch.batchId);
  let wrote = false;
  const durable = await updateGlobalV3StateDurable((current) => {
    if (current.featurePending && current.featurePending.batchId !== batch.batchId) return current;
    wrote = true;
    const { featureRetry: _r, ...rest } = current;
    return {
      ...(clearRetry ? rest : current),
      featurePending: batch,
    };
  }, now);
  if (durable && wrote) {
    if (readGlobalV3State(now).featurePending?.batchId === batch.batchId) {
      clearPendingBatchUnpersisted(batch.batchId);
    }
    if (uncommittedFrozen?.batch.batchId === batch.batchId) uncommittedFrozen = null;
  }
  return durable && wrote;
}

/**
 * Atomically replace or clear a 413-rejected feature pending batch while requeuing
 * omitted feature counts back into live storage (R3 P1-4, P2-3).
 */
export async function compactAndPersistFeaturePendingDurable(
  prevBatchId: string,
  compacted: StoredPendingFeatureBatch | null,
  omitted: readonly StoredPendingFeatureBatch["items"][number][],
  now: number,
): Promise<boolean> {
  if (compacted) markPendingBatchUnpersisted(compacted.batchId);
  let wrote = false;
  const durable = await updateGlobalV3StateDurable((current) => {
    if (!current.featurePending || current.featurePending.batchId !== prevBatchId) return current;
    wrote = true;
    const live = parseStoredFeatures(current.features);
    for (const item of omitted) {
      if (!isTelemetryFeatureId(item.feature_id)) continue;
      const existing = live.get(item.feature_id) ?? { used: 0, visit: 0, configured: false };
      const used = clampFeatureCount(existing.used + clampFeatureCount(item.used_count));
      const visit = clampFeatureCount(existing.visit + clampFeatureCount(item.visit_count));
      const configured = existing.configured || item.configured;
      const bucket = existing.bucket ?? sanitizeItemCountBucket(item.item_count_bucket);
      if (used === 0 && visit === 0 && !configured && bucket === undefined) live.delete(item.feature_id);
      else live.set(item.feature_id, { used, visit, configured, ...(bucket ? { bucket } : {}) });
    }
    const { featurePending: _p, featureRetry: _r, ...rest } = current;
    return {
      ...rest,
      features: serializeFeatureMap(live),
      ...(compacted ? { featurePending: compacted } : {}),
    };
  }, now);
  if (durable && wrote) {
    clearPendingBatchUnpersisted(prevBatchId);
    if (uncommittedFrozen?.batch.batchId === prevBatchId) uncommittedFrozen = null;
    if (compacted && readGlobalV3State(now).featurePending?.batchId === compacted.batchId) {
      clearPendingBatchUnpersisted(compacted.batchId);
    }
  }
  return durable && wrote;
}

/** Discard a corrupt, pre-consent, or unshrinkable pending batch WITHOUT advancing cursor. */
export function discardFeaturePendingBatch(now = Date.now()): void {
  updateGlobalV3State((current) => {
    const { featurePending: _p, featureRetry: _r, ...rest } = current;
    return rest;
  }, now);
}

/** Clear ONLY the acknowledged pending batch, advance cursor to frozen periodEndMs, and record UTC receipt day (R2/R3 P1-3). */
export function acknowledgeFeaturePendingBatch(batchId: string, now = Date.now()): boolean {
  if (!canRecordTelemetry()) return false;
  let acked = false;
  updateGlobalV3State((current) => {
    const pending = current.featurePending;
    if (!pending || pending.batchId !== batchId) return current;
    acked = true;
    const prevCursor = isPlausibleTimestamp(current.featureLastSentAt, now) ?? 0;
    const nextCursor = Math.max(prevCursor, pending.periodEndMs);
    const { featurePending: _p, featureRetry: _r, ...rest } = current;
    return {
      ...rest,
      featureLastSentAt: nextCursor,
      featureLastReceiptUtcDay: telemetryUtcDay(now),
    };
  }, now);
  if (acked) {
    clearPendingBatchUnpersisted(batchId);
    if (uncommittedFrozen?.batch.batchId === batchId) uncommittedFrozen = null;
  }
  return acked;
}

export function resolveRouteFeatureId(pathname: string): TelemetryFeatureId | null {
  const clean = (pathname || "/").split(/[?#]/, 1)[0]!.replace(/\/+$/, "") || "/";
  if (clean === "/" || clean.startsWith("/tasks/")) return "chat_standard";
  if (clean === "/history") return "chat_history";
  if (clean === "/projects" || clean.startsWith("/projects/")) return "projects";
  if (clean === "/kanban") return "kanban";
  if (clean === "/artifacts") return "artifacts_hub";
  if (clean === "/groups" || clean.startsWith("/groups/")) return "groups_chat";
  if (clean === "/agents") return "agents_multi";
  if (clean === "/skills") return "skills";
  if (clean === "/mcp") return "mcp";
  if (clean === "/plugins") return "plugins";
  if (clean === "/cron") return "cron";
  if (clean === "/coding-agents") return "coding_agents";
  if (clean === "/subscriptions") return "model_oauth_sub";
  if (clean === "/models/moa") return "model_moa";
  if (clean === "/models/context") return "model_context";
  if (clean === "/web") return "web_search";
  if (clean === "/browser") return "browser_auto";
  if (clean === "/image-gen") return "image_gen";
  if (clean === "/voice") return "chat_voice_stt";
  if (clean === "/memory") return "memory_builtin";
  if (clean === "/memory/bridge" || clean === "/memconfig" || clean === "/openviking" || clean === "/hindsight") {
    return "memory_external";
  }
  if (clean === "/profiles" || clean === "/profiles/new") return "profiles_multi";
  if (clean === "/soul") return "soul_persona";
  if (clean === "/backup" || clean === "/config-migration") return "backup_migration";
  if (clean === "/background") return "background_daemon";
  if (clean === "/analytics") return "analytics_local";
  if (clean === "/console") return "pe_console";
  if (clean === "/mobile-access" || clean === "/webapp-access") return "mobile_web_access";
  if (clean === "/im/feishu") return "im_feishu";
  if (clean === "/im/weixin") return "im_weixin";
  if (clean === "/im/dingtalk") return "im_dingtalk";
  if (clean === "/im/wecom") return "im_wecom";
  if (clean === "/im/qq") return "im_qq";
  return null;
}

export function __resetFeatureTelemetryForTests(): void {
  cancelPersistTimer();
  dirtyDeltas.clear();
  uncommittedFrozen = null;
  dirtyEpoch = -1;
  dirtyGeneration = -1;
  windowLifecycleInstalled = false;
  documentLifecycleInstalled = false;
}
