// Schema v3 stability & update outcome local aggregation (`stability_daily` & `update_outcome`).
//
// Strict parity with `hermes-hub-infra/internal/telemetry/report.go` & `docs/PROTOCOL.md`.
// Only closed-enum snake_case error codes are ever recorded — zero stack traces,
// raw messages, URLs, paths, or user content. Persists device-wide inside global `v3`
// storage (`hermes.telemetry-monthly-id`) so opt-out and delivery stay uniform across
// profiles (P1-1), freezes pending batches across lost responses (P1-4), and cancels
// active update stages on any gate change (P1-2).
import type { SoftwareUpdateComponent, SoftwareUpdateState } from "@hermes/protocol";
import {
  canRecordTelemetry,
  getTelemetryToggleEpoch,
  safeAddDocumentListener,
  safeAddWindowListener,
  safeUiStoreGeneration,
  subscribeTelemetryGateChange,
} from "./telemetry-gate";
import {
  LEGACY_STABILITY_BUCKET_KEY,
  LEGACY_STABILITY_LAST_REPORTED_KEY,
  randomBatchId,
  readGlobalV3State,
  updateGlobalV3State,
  type StoredPendingStabilityBatch,
  type StoredStabilityBucket,
} from "./telemetry-store";

/** Legacy per-profile keys retained only as exported references / cleanup targets. */
export const TELEMETRY_STABILITY_BUCKET_KEY = LEGACY_STABILITY_BUCKET_KEY;
export const TELEMETRY_STABILITY_LAST_REPORTED_KEY = LEGACY_STABILITY_LAST_REPORTED_KEY;
export const TELEMETRY_STABILITY_FLUSH_INTERVAL_MS = 60_000;
export const MAX_STABILITY_BUCKETS = 16;
export const MAX_STABILITY_COUNT = 9_999;

export type UpdateOutcomeComponent = "shell" | "runtime" | "ui";
export type UpdateOutcomeStage = "check" | "download" | "verify" | "install";
export type UpdateOutcomeResult = "success" | "failed" | "fallback" | "cancelled";
export type UpdateMirrorSource = "cnb" | "r2" | "github" | "hub" | "unknown";

export type StabilityCategory =
  | "rust_panic"
  | "frontend_boundary"
  | "core_crash"
  | "ws_disconnect"
  | "turn_error";

export const UPDATE_ERROR_CODES: ReadonlySet<string> = new Set([
  "update_check_failed",
  "update_download_failed",
  "update_verify_failed",
  "update_install_failed",
  "update_bridge_error",
  "update_draft_save_failed",
  "update_unknown_error",
]);

export const STABILITY_ERROR_CODES: ReadonlySet<string> = new Set([
  "render_error",
  "type_error",
  "range_error",
  "reference_error",
  "syntax_error",
  "chunk_load_error",
  "ws_connection_lost",
  "ws_protocol_error",
  "ws_auth_failed",
  "ws_connect_failed",
  "turn_stream_error",
  "turn_rate_limit",
  "turn_timeout",
  "turn_auth_error",
  "turn_network_error",
  "turn_context_overflow",
  "turn_provider_error",
  "turn_unknown_error",
  "core_unreachable",
  "core_crash_exit",
  ...UPDATE_ERROR_CODES,
  "unknown_error",
]);

const VALID_STABILITY_CATEGORIES = new Set<string>([
  "rust_panic",
  "frontend_boundary",
  "core_crash",
  "ws_disconnect",
  "turn_error",
]);

const CODE_PATTERN = /^[a-z0-9_]{1,48}$/;

export interface StabilityErrorBucket {
  category: StabilityCategory;
  error_code: string;
  count: number;
}

export interface UpdateOutcomeInput {
  component: UpdateOutcomeComponent;
  stage: UpdateOutcomeStage;
  outcome: UpdateOutcomeResult;
  mirrorSource?: string | null;
  durationMs: number;
  bytes: number;
  errorCode?: string | null;
}

function safeHostname(raw: string | undefined): string {
  if (!raw) return "";
  try {
    return new URL(raw).hostname.toLowerCase();
  } catch {
    return "";
  }
}

// Compile-time brand isolation: derive official mirror hostnames strictly from
// `__DESKTOP_IDENTITY__` when `communityFeaturesEnabled === true` so isolated
// builds embed zero brand host literals in this module.
const OFFICIAL_HUB_HOST = __DESKTOP_IDENTITY__.communityFeaturesEnabled
  ? safeHostname(__DESKTOP_IDENTITY__.telemetryUrl)
  : "";
const OFFICIAL_R2_HOST = __DESKTOP_IDENTITY__.communityFeaturesEnabled
  ? safeHostname(__DESKTOP_IDENTITY__.downloadUrl || __DESKTOP_IDENTITY__.aboutUrl)
  : "";

export function sanitizeStabilityErrorCode(code: unknown): string {
  const normalized = typeof code === "string" ? code.trim().toLowerCase() : "";
  if (STABILITY_ERROR_CODES.has(normalized) && CODE_PATTERN.test(normalized)) {
    return normalized;
  }
  return "unknown_error";
}

export function sanitizeUpdateErrorCode(code: unknown): string | undefined {
  const normalized = typeof code === "string" ? code.trim().toLowerCase() : "";
  if (!normalized) return undefined;
  return UPDATE_ERROR_CODES.has(normalized) ? normalized : "update_unknown_error";
}

export function classifyFrontendBoundaryError(error: unknown): string {
  if (error instanceof Error) {
    const name = error.name || "";
    const msg = error.message || "";
    if (/chunk|loading css|dynamically imported module|failed to fetch/i.test(msg)) {
      return "chunk_load_error";
    }
    if (name === "TypeError") return "type_error";
    if (name === "RangeError") return "range_error";
    if (name === "ReferenceError") return "reference_error";
    if (name === "SyntaxError") return "syntax_error";
  }
  return "render_error";
}

export function classifyTurnError(message: unknown): string {
  const text = typeof message === "string" ? message.toLowerCase() : "";
  if (!text) return "turn_unknown_error";
  if (/429|rate.?limit|quota|too many requests/.test(text)) return "turn_rate_limit";
  if (/timeout|timed out|deadline/.test(text)) return "turn_timeout";
  if (/401|403|unauthor|api.?key|invalid.?token|auth/.test(text)) return "turn_auth_error";
  if (/context|token.?limit|maximum context|too long/.test(text)) return "turn_context_overflow";
  if (/network|econn|enotfound|fetch failed|disconnected|socket/.test(text)) return "turn_network_error";
  if (/500|502|503|504|overloaded|upstream|provider/.test(text)) return "turn_provider_error";
  return "turn_stream_error";
}

export function classifyMirrorSource(raw: unknown): UpdateMirrorSource {
  const value = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (!value) return "unknown";
  if (value.includes("cnb")) return "cnb";
  if (value.includes("r2") || value.includes("cloudflare") || (OFFICIAL_R2_HOST && value.includes(OFFICIAL_R2_HOST))) {
    return "r2";
  }
  if (value.includes("github")) return "github";
  if (value.includes("hub") || (OFFICIAL_HUB_HOST && value.includes(OFFICIAL_HUB_HOST))) {
    return "hub";
  }
  return "unknown";
}

export function classifyUpdateErrorCode(code: unknown, stage: UpdateOutcomeStage): string | undefined {
  const raw = typeof code === "string" ? code.trim().toLowerCase() : "";
  if (!raw) return undefined;
  if (raw === "bridge_error") return "update_bridge_error";
  if (raw === "draft_save_failed") return "update_draft_save_failed";
  if (raw.includes("verify") || raw.includes("sig") || raw.includes("hash") || raw.includes("sha256")) {
    return "update_verify_failed";
  }
  if (raw.includes("download") || raw.includes("network") || raw.includes("timeout")) {
    return "update_download_failed";
  }
  if (stage === "check") return "update_check_failed";
  if (stage === "download") return "update_download_failed";
  if (stage === "verify") return "update_verify_failed";
  if (stage === "install") return "update_install_failed";
  return "update_unknown_error";
}

function clampCount(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return 0;
  return Math.min(MAX_STABILITY_COUNT, Math.trunc(value));
}

function bucketKey(category: StabilityCategory, errorCode: string): string {
  return `${category}:${errorCode}`;
}

let dirtyDeltas = new Map<string, StabilityErrorBucket>();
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

function parseStoredBuckets(raw: readonly StoredStabilityBucket[] | undefined): Map<string, StabilityErrorBucket> {
  const out = new Map<string, StabilityErrorBucket>();
  if (!Array.isArray(raw)) return out;
  for (const item of raw) {
    if (out.size >= MAX_STABILITY_BUCKETS) break;
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    if (typeof item.category !== "string" || !VALID_STABILITY_CATEGORIES.has(item.category)) continue;
    const category = item.category as StabilityCategory;
    const errorCode = sanitizeStabilityErrorCode(item.error_code);
    const count = clampCount(item.count);
    if (count < 1) continue;
    const key = bucketKey(category, errorCode);
    const prev = out.get(key);
    out.set(key, {
      category,
      error_code: errorCode,
      count: clampCount((prev?.count ?? 0) + count),
    });
  }
  return out;
}

function mergeWithDirtyDeltas(base: Map<string, StabilityErrorBucket>): Map<string, StabilityErrorBucket> {
  syncDirtyState();
  const merged = new Map<string, StabilityErrorBucket>();
  for (const [k, v] of base) merged.set(k, { ...v });
  for (const [k, delta] of dirtyDeltas) {
    const existing = merged.get(k);
    if (!existing && merged.size >= MAX_STABILITY_BUCKETS) continue;
    merged.set(k, {
      category: delta.category,
      error_code: delta.error_code,
      count: clampCount((existing?.count ?? 0) + delta.count),
    });
  }
  return merged;
}

function serializeBucketMap(map: ReadonlyMap<string, StabilityErrorBucket>): StabilityErrorBucket[] {
  return [...map.values()]
    .filter((entry) => entry.count >= 1)
    .sort((a, b) => b.count - a.count || a.category.localeCompare(b.category) || a.error_code.localeCompare(b.error_code))
    .slice(0, MAX_STABILITY_BUCKETS);
}

export function flushStabilityTelemetryBucket(now = Date.now()): void {
  cancelPersistTimer();
  try {
    syncDirtyState();
    if (dirtyDeltas.size === 0 || !canRecordTelemetry()) return;
    const snapshot = new Map(dirtyDeltas);
    const wrote = updateGlobalV3State((current) => {
      const base = parseStoredBuckets(current.stability);
      for (const [k, delta] of snapshot) {
        const existing = base.get(k);
        if (!existing && base.size >= MAX_STABILITY_BUCKETS) continue;
        base.set(k, {
          category: delta.category,
          error_code: delta.error_code,
          count: clampCount((existing?.count ?? 0) + delta.count),
        });
      }
      return { ...current, stability: serializeBucketMap(base) };
    }, now);
    if (wrote) dirtyDeltas.clear();
  } catch {}
}

function ensureLifecycleFlush(): void {
  if (lifecycleInstalled) return;
  const onFlush = () => flushStabilityTelemetryBucket();
  const winInstalled =
    safeAddWindowListener("pagehide", onFlush) && safeAddWindowListener("beforeunload", onFlush);
  safeAddDocumentListener("visibilitychange", () => {
    try {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        flushStabilityTelemetryBucket();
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
    flushStabilityTelemetryBucket();
  }, TELEMETRY_STABILITY_FLUSH_INTERVAL_MS);
}

/** Record a closed-enum stability error counter into the bounded device-wide bucket. */
export function recordStabilityError(category: StabilityCategory, errorCode: string): void {
  try {
    if (!VALID_STABILITY_CATEGORIES.has(category) || !canRecordTelemetry()) return;
    syncDirtyState();
    const safeCode = sanitizeStabilityErrorCode(errorCode);
    const key = bucketKey(category, safeCode);
    const combined = mergeWithDirtyDeltas(parseStoredBuckets(readGlobalV3State().stability));
    if (!combined.has(key) && combined.size >= MAX_STABILITY_BUCKETS) return;
    const prev = dirtyDeltas.get(key);
    dirtyDeltas.set(key, {
      category,
      error_code: safeCode,
      count: clampCount((prev?.count ?? 0) + 1),
    });
    schedulePersist();
  } catch {}
}

export function clearStabilityTelemetryState(): void {
  cancelPersistTimer();
  dirtyDeltas.clear();
  dirtyEpoch = getTelemetryToggleEpoch();
  dirtyGeneration = safeUiStoreGeneration();
  invalidateActiveUpdateStage();
}

export function snapshotStabilityErrorsForReport(): {
  errors: StabilityErrorBucket[];
  counts: Record<string, number>;
} {
  if (!canRecordTelemetry()) return { errors: [], counts: {} };
  const merged = mergeWithDirtyDeltas(parseStoredBuckets(readGlobalV3State().stability));
  const errors = serializeBucketMap(merged);
  const counts: Record<string, number> = {};
  for (const item of errors) {
    counts[bucketKey(item.category, item.error_code)] = item.count;
  }
  return { errors, counts };
}

/** Freeze a bounded pending stability batch inside global `v3` storage (P1-4). */
export function freezeStabilityPendingBatch(input: {
  periodStartMs: number;
  periodEndMs: number;
  now: number;
}): StoredPendingStabilityBatch | null {
  if (!canRecordTelemetry()) return null;
  flushStabilityTelemetryBucket(input.now);
  const existingPending = readGlobalV3State().stabilityPending;
  if (existingPending) return existingPending;

  const { errors } = snapshotStabilityErrorsForReport();
  if (errors.length === 0) return null;

  const batch: StoredPendingStabilityBatch = {
    batchId: randomBatchId(),
    periodStartMs: input.periodStartMs,
    periodEndMs: input.periodEndMs,
    errors: errors.map((e) => ({ ...e })),
  };

  const froze = updateGlobalV3State((current) => {
    if (current.stabilityPending) return current;
    const live = parseStoredBuckets(current.stability);
    for (const item of batch.errors) {
      if (!VALID_STABILITY_CATEGORIES.has(item.category)) continue;
      const key = bucketKey(item.category as StabilityCategory, sanitizeStabilityErrorCode(item.error_code));
      const existing = live.get(key);
      if (!existing) continue;
      const remaining = existing.count - clampCount(item.count);
      if (remaining <= 0) live.delete(key);
      else live.set(key, { ...existing, count: remaining });
    }
    return {
      ...current,
      stability: serializeBucketMap(live),
      stabilityPending: batch,
    };
  }, input.now);

  return froze ? (readGlobalV3State().stabilityPending ?? batch) : null;
}

export function acknowledgeStabilityPendingBatch(batchId: string, now = Date.now()): boolean {
  if (!canRecordTelemetry()) return false;
  let acked = false;
  updateGlobalV3State((current) => {
    const pending = current.stabilityPending;
    if (!pending || pending.batchId !== batchId) return current;
    acked = true;
    const nextCursor = Math.max(current.stabilityLastSentAt ?? 0, pending.periodEndMs);
    const { stabilityPending: _p, stabilityRetry: _r, ...rest } = current;
    return { ...rest, stabilityLastSentAt: nextCursor };
  }, now);
  return acked;
}

// ── Software Update State Machine Observer ──────────────────────────────────

let activeUpdateStage: {
  stage: UpdateOutcomeStage;
  startedAt: number;
  component: UpdateOutcomeComponent;
  explicitComponent: boolean;
} | null = null;
let pendingCheckComponent: UpdateOutcomeComponent | null = null;
let gateUnsubscribed = false;

export function invalidateActiveUpdateStage(): void {
  activeUpdateStage = null;
  pendingCheckComponent = null;
}

function ensureUpdateGateSubscription(): void {
  if (gateUnsubscribed) return;
  gateUnsubscribed = true;
  subscribeTelemetryGateChange(() => {
    invalidateActiveUpdateStage();
  });
}

function explicitComponentOf(raw: unknown): UpdateOutcomeComponent | null {
  const value = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (value === "runtime") return "runtime";
  if (value === "ui") return "ui";
  if (value === "app" || value === "shell") return "shell";
  return null;
}

function resolveStateComponent(state: SoftwareUpdateState): { component: UpdateOutcomeComponent; explicit: boolean } {
  const fromCurrent = explicitComponentOf(state.currentComponent);
  if (fromCurrent) return { component: fromCurrent, explicit: true };
  const fromTarget = explicitComponentOf(state.targets[0]?.kind);
  if (fromTarget) return { component: fromTarget, explicit: true };
  return { component: "shell", explicit: false };
}

function phaseToStage(phase: SoftwareUpdateState["phase"]): UpdateOutcomeStage | null {
  if (phase === "checking") return "check";
  if (phase === "downloading") return "download";
  if (phase === "applying") return "install";
  return null;
}

/** Remember which component was requested in `checkSoftwareUpdate(component)`. */
export function markSoftwareUpdateCheckRequested(component: SoftwareUpdateComponent = "all"): void {
  ensureUpdateGateSubscription();
  if (!canRecordTelemetry()) {
    pendingCheckComponent = null;
    return;
  }
  pendingCheckComponent = explicitComponentOf(component);
}

/**
 * Transition observer called from `acceptSoftwareUpdateState(next)`.
 * - Enforces eligible start & gate continuity (P1-2): never tracks or emits when
 *   telemetry is blocked (including non-replay `#/guide`), and requires an eligible
 *   start for every terminal outcome.
 * - Carries requested check component and tracks same-phase component switches.
 */
export function observeSoftwareUpdateTransition(
  prev: SoftwareUpdateState,
  next: SoftwareUpdateState,
  now = Date.now(),
): UpdateOutcomeInput | null {
  ensureUpdateGateSubscription();
  if (!canRecordTelemetry()) {
    invalidateActiveUpdateStage();
    return null;
  }

  const prevStage = phaseToStage(prev.phase);
  const nextStage = phaseToStage(next.phase);

  // Follow same-phase component changes (e.g. downloading runtime -> downloading ui).
  if (prev.phase === next.phase) {
    if (nextStage && activeUpdateStage && activeUpdateStage.stage === nextStage) {
      const nextExplicit = explicitComponentOf(next.currentComponent);
      if (nextExplicit && nextExplicit !== activeUpdateStage.component) {
        const finished = activeUpdateStage;
        activeUpdateStage = {
          stage: nextStage,
          startedAt: now,
          component: nextExplicit,
          explicitComponent: true,
        };
        return {
          component: finished.component,
          stage: finished.stage,
          outcome: "success",
          mirrorSource: prev.downloadSource ?? next.downloadSource,
          durationMs: Math.max(0, Math.min(3_600_000, Math.trunc(now - finished.startedAt))),
          bytes: Math.max(0, Math.min(2_147_483_648, Math.trunc(prev.downloadedBytes || 0))),
        };
      }
    }
    return null;
  }

  if (nextStage) {
    const resolved = resolveStateComponent(next);
    const component =
      nextStage === "check" && !resolved.explicit && pendingCheckComponent
        ? pendingCheckComponent
        : resolved.component;
    const explicitComponent =
      resolved.explicit || (nextStage === "check" && pendingCheckComponent !== null);
    activeUpdateStage = { stage: nextStage, startedAt: now, component, explicitComponent };
    return null;
  }

  // Require an eligible start for any terminal outcome.
  if (!prevStage || !activeUpdateStage || activeUpdateStage.stage !== prevStage) {
    invalidateActiveUpdateStage();
    return null;
  }

  const startedAt = activeUpdateStage.startedAt;
  const nextExplicit = explicitComponentOf(next.currentComponent);
  const nextResolved = resolveStateComponent(next);
  const component: UpdateOutcomeComponent = nextExplicit
    ? nextExplicit
    : activeUpdateStage.explicitComponent
      ? activeUpdateStage.component
      : nextResolved.explicit
        ? nextResolved.component
        : activeUpdateStage.component;
  invalidateActiveUpdateStage();

  const durationMs = Math.max(0, Math.min(3_600_000, Math.trunc(now - startedAt)));
  const bytes = Math.max(0, Math.min(2_147_483_648, Math.trunc(next.downloadedBytes || prev.downloadedBytes || 0)));
  const mirrorSource = next.downloadSource ?? prev.downloadSource;

  if (next.phase === "error") {
    return {
      component,
      stage: prevStage,
      outcome: "failed",
      mirrorSource,
      durationMs,
      bytes,
      errorCode: classifyUpdateErrorCode(next.error?.code, prevStage) ?? "update_unknown_error",
    };
  }

  if (prevStage === "download" && (next.phase === "available" || next.phase === "idle")) {
    return {
      component,
      stage: "download",
      outcome: "cancelled",
      mirrorSource,
      durationMs,
      bytes,
    };
  }

  if (
    (prevStage === "check" && (next.phase === "idle" || next.phase === "available" || next.phase === "ready" || next.phase === "completed")) ||
    (prevStage === "download" && (next.phase === "ready" || next.phase === "waiting" || next.phase === "completed")) ||
    (prevStage === "install" && (next.phase === "completed" || next.phase === "idle"))
  ) {
    return {
      component,
      stage: prevStage,
      outcome: "success",
      mirrorSource,
      durationMs,
      bytes,
    };
  }

  return null;
}

export function __resetStabilityTelemetryForTests(): void {
  cancelPersistTimer();
  dirtyDeltas.clear();
  dirtyEpoch = -1;
  dirtyGeneration = -1;
  invalidateActiveUpdateStage();
}
