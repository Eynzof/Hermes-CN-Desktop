// 51-feature closed-enum local aggregator for Schema v3 (`feature_usage_daily`).
//
// Strict 1:1 parity with `hermes-hub-infra/internal/telemetry/catalog.go:5-57` and
// `docs/PROTOCOL.md`. Never records custom names, prompts, URLs, session IDs,
// project IDs, or local paths. Persists device-wide inside global `v3` storage
// (`hermes.telemetry-monthly-id`) so opt-out and delivery stay uniform across
// all profiles (P1-1), freezes pending batches across lost responses (P1-4),
// and guarantees zero writes in Demo Mode (H258) or first-run onboarding (#962).
import {
  canRecordTelemetry,
  getTelemetryToggleEpoch,
  safeAddDocumentListener,
  safeAddWindowListener,
  safeUiStoreGeneration,
} from "./telemetry-gate";
import {
  LEGACY_FEATURE_BUCKET_KEY,
  LEGACY_FEATURE_LAST_REPORTED_KEY,
  randomBatchId,
  readGlobalV3State,
  updateGlobalV3State,
  type StoredFeatureBucketEntry,
  type StoredPendingFeatureBatch,
} from "./telemetry-store";

/** Legacy per-profile keys retained only as exported references / cleanup targets. */
export const TELEMETRY_FEATURE_BUCKET_KEY = LEGACY_FEATURE_BUCKET_KEY;
export const TELEMETRY_FEATURE_LAST_REPORTED_KEY = LEGACY_FEATURE_LAST_REPORTED_KEY;
export const TELEMETRY_FEATURE_FLUSH_INTERVAL_MS = 60_000;
export const TELEMETRY_VISIT_DWELL_MS = 3_000;
export const MAX_FEATURE_COUNT = 9_999;
export const MAX_FEATURES_PER_REPORT = 60;

export type TelemetryFeatureGroup =
  | "workbench"
  | "collab"
  | "im"
  | "extensions"
  | "capabilities"
  | "system";

export type ItemCountBucket = "0" | "1" | "2-5" | "6+";
export type ProfileCountBucket = "1" | "2-3" | "4+";

const VALID_ITEM_COUNT_BUCKETS = new Set<string>(["0", "1", "2-5", "6+"]);

/**
 * Exact 51-item closed-enum catalog matching `hermes-hub-infra/internal/telemetry/catalog.go`.
 * - workbench: 15, collab: 6, im: 7, extensions: 5, capabilities: 10, system: 8
 */
export const TELEMETRY_FEATURE_GROUPS = {
  chat_standard: "workbench",
  chat_btw: "workbench",
  chat_model_switch: "workbench",
  chat_slash_cmd: "workbench",
  chat_attachment: "workbench",
  chat_voice_stt: "workbench",
  chat_voice_tts: "workbench",
  chat_preview_files: "workbench",
  chat_preview_artifacts: "workbench",
  chat_preview_trace: "workbench",
  chat_preview_subagents: "workbench",
  chat_cmd_k: "workbench",
  chat_history: "workbench",
  chat_export: "workbench",
  chat_folders: "workbench",
  agents_multi: "collab",
  groups_chat: "collab",
  swarm_zerg: "collab",
  kanban: "collab",
  artifacts_hub: "collab",
  projects: "collab",
  im_feishu: "im",
  im_weixin: "im",
  im_dingtalk: "im",
  im_wecom: "im",
  im_qq: "im",
  im_home_channel: "im",
  mobile_web_access: "im",
  skills: "extensions",
  mcp: "extensions",
  plugins: "extensions",
  cron: "extensions",
  coding_agents: "extensions",
  model_oauth_sub: "capabilities",
  model_local_llm: "capabilities",
  model_speed_test: "capabilities",
  model_moa: "capabilities",
  model_context: "capabilities",
  web_search: "capabilities",
  browser_auto: "capabilities",
  image_gen: "capabilities",
  memory_builtin: "capabilities",
  memory_external: "capabilities",
  profiles_multi: "system",
  soul_persona: "system",
  backup_migration: "system",
  background_daemon: "system",
  demo_mode: "system",
  feedback_in_app: "system",
  analytics_local: "system",
  pe_console: "system",
} as const satisfies Record<string, TelemetryFeatureGroup>;

export type TelemetryFeatureId = keyof typeof TELEMETRY_FEATURE_GROUPS;

export const TELEMETRY_FEATURE_IDS = Object.freeze(
  Object.keys(TELEMETRY_FEATURE_GROUPS) as TelemetryFeatureId[],
);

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

export function isTelemetryFeatureId(value: unknown): value is TelemetryFeatureId {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(TELEMETRY_FEATURE_GROUPS, value);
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
let lifecycleInstalled = false;

function cancelPersistTimer(): void {
  if (persistTimer !== null) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
}

function syncDirtyState(): void {
  const epoch = getTelemetryToggleEpoch();
  const gen = safeUiStoreGeneration();
  if (dirtyEpoch !== epoch || dirtyGeneration !== gen) {
    cancelPersistTimer();
    dirtyDeltas.clear();
    dirtyEpoch = epoch;
    dirtyGeneration = gen;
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
    if (dirtyDeltas.size === 0 || !canRecordTelemetry()) return;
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

function ensureLifecycleFlush(): void {
  if (lifecycleInstalled) return;
  const onFlush = () => flushFeatureTelemetryBucket();
  const winInstalled =
    safeAddWindowListener("pagehide", onFlush) && safeAddWindowListener("beforeunload", onFlush);
  safeAddDocumentListener("visibilitychange", () => {
    try {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        flushFeatureTelemetryBucket();
      }
    } catch {}
  });
  if (winInstalled) lifecycleInstalled = true;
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

/** Record a real user interaction for one of the 51 closed-enum features. */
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

/** Record a valid page visit (>= 3s dwell on a canonical route). */
export function recordFeatureVisit(featureId: TelemetryFeatureId): void {
  try {
    if (!isTelemetryFeatureId(featureId) || !canRecordTelemetry()) return;
    const delta = ensureDelta(featureId);
    delta.visit = clampFeatureCount(delta.visit + 1);
    schedulePersist();
  } catch {}
}

/** Update configured state (and optional coarse scale bucket) for a feature. */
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

/** Immediately wipe in-memory dirty deltas & timers (global storage cleared by telemetry-store). */
export function clearFeatureTelemetryState(): void {
  cancelPersistTimer();
  dirtyDeltas.clear();
  dirtyEpoch = getTelemetryToggleEpoch();
  dirtyGeneration = safeUiStoreGeneration();
}

/** Build deterministic, server-validated feature list from live global bucket + dirty deltas. */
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
 * Freeze a bounded pending `feature_usage_daily` batch inside global `v3` storage
 * and subtract its frozen counts from the live incremental bucket atomically (P1-4).
 */
export function freezeFeaturePendingBatch(input: {
  periodStartMs: number;
  periodEndMs: number;
  installKind?: string;
  connectionMode?: string;
  profileCountBucket?: ProfileCountBucket;
  now: number;
}): StoredPendingFeatureBatch | null {
  if (!canRecordTelemetry()) return null;
  flushFeatureTelemetryBucket(input.now);
  const existingPending = readGlobalV3State().featurePending;
  if (existingPending) return existingPending;

  const { items } = snapshotFeatureTelemetryForReport();
  const batch: StoredPendingFeatureBatch = {
    batchId: randomBatchId(),
    periodStartMs: input.periodStartMs,
    periodEndMs: input.periodEndMs,
    items: items.map((item) => ({ ...item })),
    ...(input.installKind ? { installKind: input.installKind } : {}),
    ...(input.connectionMode ? { connectionMode: input.connectionMode } : {}),
    ...(input.profileCountBucket ? { profileCountBucket: input.profileCountBucket } : {}),
  };

  const froze = updateGlobalV3State((current) => {
    if (current.featurePending) return current;
    const live = parseStoredFeatures(current.features);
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

  return froze ? (readGlobalV3State().featurePending ?? batch) : null;
}

/** Clear ONLY the acknowledged pending batch and advance cursor to its frozen periodEndMs. */
export function acknowledgeFeaturePendingBatch(batchId: string, now = Date.now()): boolean {
  if (!canRecordTelemetry()) return false;
  let acked = false;
  updateGlobalV3State((current) => {
    const pending = current.featurePending;
    if (!pending || pending.batchId !== batchId) return current;
    acked = true;
    const nextCursor = Math.max(current.featureLastSentAt ?? 0, pending.periodEndMs);
    const { featurePending: _p, featureRetry: _r, ...rest } = current;
    return { ...rest, featureLastSentAt: nextCursor };
  }, now);
  return acked;
}

/**
 * Pure canonical pathname → feature_id mapper for the centralized 3s route
 * dwell observer. Strips query strings, hashes, session IDs, project paths,
 * and room IDs — never retains URL params or dynamic segments.
 */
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
  dirtyEpoch = -1;
  dirtyGeneration = -1;
}
