// Schema v3 stability & update outcome local aggregation (`stability_daily` & `update_outcome`).
//
// Strict parity with `hermes-hub-infra/internal/telemetry/report.go` & `docs/PROTOCOL.md`.
// Only closed-enum snake_case error codes are ever recorded — zero stack traces,
// raw messages, URLs, paths, or user content.
import type { SoftwareUpdateState } from "@hermes/protocol";
import { isDemoMode } from "@/demo/flag";
import {
  canRecordTelemetry,
  safeReadUiValue,
  safeRemoveUiValue,
  safeUiStoreGeneration,
  safeWriteUiValue,
} from "./telemetry-gate";

export const TELEMETRY_STABILITY_BUCKET_KEY = "hermes.telemetry-stability-bucket";
export const TELEMETRY_STABILITY_LAST_REPORTED_KEY = "hermes.telemetry-stability-last-reported-at";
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

export const STABILITY_ERROR_CODES = new Set<string>([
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
  "update_check_failed",
  "update_download_failed",
  "update_verify_failed",
  "update_install_failed",
  "update_bridge_error",
  "update_draft_save_failed",
  "update_unknown_error",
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

export function sanitizeStabilityErrorCode(code: unknown): string {
  const normalized = typeof code === "string" ? code.trim().toLowerCase() : "";
  if (STABILITY_ERROR_CODES.has(normalized) && CODE_PATTERN.test(normalized)) {
    return normalized;
  }
  return "unknown_error";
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
  if (value.includes("r2") || value.includes("cloudflare") || value.includes("hermesagent.org.cn")) return "r2";
  if (value.includes("github")) return "github";
  if (value.includes("hub") || value.includes("wanderminds")) return "hub";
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

let stabilityMemory = new Map<string, StabilityErrorBucket>();
let hydratedGeneration = -1;
let dirty = false;
let persistTimer: ReturnType<typeof setTimeout> | null = null;
let lifecycleInstalled = false;

function cancelPersistTimer(): void {
  if (persistTimer !== null) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
}

function hydrateIfNeeded(): void {
  if (isDemoMode()) return;
  const currentGen = safeUiStoreGeneration();
  if (hydratedGeneration === currentGen) return;
  hydratedGeneration = currentGen;
  stabilityMemory = new Map();
  dirty = false;
  cancelPersistTimer();

  const raw = safeReadUiValue<unknown>(TELEMETRY_STABILITY_BUCKET_KEY, null);
  if (!Array.isArray(raw)) return;
  for (const item of raw) {
    if (stabilityMemory.size >= MAX_STABILITY_BUCKETS) break;
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.category !== "string" || !VALID_STABILITY_CATEGORIES.has(rec.category)) continue;
    const category = rec.category as StabilityCategory;
    const errorCode = sanitizeStabilityErrorCode(rec.error_code);
    const count = clampCount(rec.count);
    if (count < 1) continue;
    const key = bucketKey(category, errorCode);
    const prev = stabilityMemory.get(key);
    stabilityMemory.set(key, {
      category,
      error_code: errorCode,
      count: clampCount((prev?.count ?? 0) + count),
    });
  }
}

function serializeBuckets(): StabilityErrorBucket[] {
  return [...stabilityMemory.values()]
    .filter((entry) => entry.count >= 1)
    .sort((a, b) => b.count - a.count || a.category.localeCompare(b.category) || a.error_code.localeCompare(b.error_code))
    .slice(0, MAX_STABILITY_BUCKETS);
}

export function flushStabilityTelemetryBucket(): void {
  cancelPersistTimer();
  if (!dirty || !canRecordTelemetry()) return;
  if (hydratedGeneration !== safeUiStoreGeneration()) return;
  dirty = false;
  safeWriteUiValue(TELEMETRY_STABILITY_BUCKET_KEY, serializeBuckets());
}

function ensureLifecycleFlush(): void {
  if (lifecycleInstalled || typeof window === "undefined") return;
  lifecycleInstalled = true;
  window.addEventListener("pagehide", flushStabilityTelemetryBucket);
  window.addEventListener("beforeunload", flushStabilityTelemetryBucket);
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") flushStabilityTelemetryBucket();
    });
  }
}

function schedulePersist(): void {
  dirty = true;
  ensureLifecycleFlush();
  if (persistTimer !== null) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    flushStabilityTelemetryBucket();
  }, TELEMETRY_STABILITY_FLUSH_INTERVAL_MS);
}

/** Record a closed-enum stability error counter into the bounded local bucket. */
export function recordStabilityError(category: StabilityCategory, errorCode: string): void {
  if (!VALID_STABILITY_CATEGORIES.has(category) || !canRecordTelemetry()) return;
  hydrateIfNeeded();
  const safeCode = sanitizeStabilityErrorCode(errorCode);
  const key = bucketKey(category, safeCode);
  const existing = stabilityMemory.get(key);
  if (!existing && stabilityMemory.size >= MAX_STABILITY_BUCKETS) return;
  stabilityMemory.set(key, {
    category,
    error_code: safeCode,
    count: clampCount((existing?.count ?? 0) + 1),
  });
  schedulePersist();
}

export function clearStabilityTelemetryState(): void {
  cancelPersistTimer();
  stabilityMemory.clear();
  dirty = false;
  hydratedGeneration = safeUiStoreGeneration();
  if (!isDemoMode()) {
    safeRemoveUiValue(TELEMETRY_STABILITY_BUCKET_KEY);
    safeRemoveUiValue(TELEMETRY_STABILITY_LAST_REPORTED_KEY);
  }
}

export function snapshotStabilityErrorsForReport(): {
  errors: StabilityErrorBucket[];
  counts: Record<string, number>;
} {
  if (!canRecordTelemetry()) return { errors: [], counts: {} };
  hydrateIfNeeded();
  const errors = serializeBuckets();
  const counts: Record<string, number> = {};
  for (const item of errors) {
    counts[bucketKey(item.category, item.error_code)] = item.count;
  }
  return { errors, counts };
}

export function acknowledgeStabilityErrorsFlushed(
  flushedCounts: Readonly<Record<string, number>>,
): void {
  if (!canRecordTelemetry()) return;
  hydrateIfNeeded();
  for (const [key, delta] of Object.entries(flushedCounts)) {
    const existing = stabilityMemory.get(key);
    if (!existing) continue;
    const remaining = existing.count - clampCount(delta);
    if (remaining <= 0) stabilityMemory.delete(key);
    else stabilityMemory.set(key, { ...existing, count: remaining });
  }
  cancelPersistTimer();
  dirty = false;
  safeWriteUiValue(TELEMETRY_STABILITY_BUCKET_KEY, serializeBuckets());
}

// ── Software Update State Machine Observer ──────────────────────────────────

let activeUpdateStage: { stage: UpdateOutcomeStage; startedAt: number; component: UpdateOutcomeComponent } | null = null;

function resolveUpdateComponent(state: SoftwareUpdateState): UpdateOutcomeComponent {
  const raw = (state.currentComponent ?? state.targets[0]?.kind ?? "shell").toLowerCase();
  if (raw === "runtime") return "runtime";
  if (raw === "ui") return "ui";
  return "shell";
}

function phaseToStage(phase: SoftwareUpdateState["phase"]): UpdateOutcomeStage | null {
  if (phase === "checking") return "check";
  if (phase === "downloading") return "download";
  if (phase === "applying") return "install";
  return null;
}

/**
 * Pure transition observer called from `acceptSoftwareUpdateState(next)`.
 * Returns an `UpdateOutcomeInput` whenever an active check/download/install
 * stage reaches a terminal outcome (`success`, `failed`, or `cancelled`).
 */
export function observeSoftwareUpdateTransition(
  prev: SoftwareUpdateState,
  next: SoftwareUpdateState,
  now = Date.now(),
): UpdateOutcomeInput | null {
  if (prev.phase === next.phase) return null;

  const nextStage = phaseToStage(next.phase);
  if (nextStage) {
    activeUpdateStage = {
      stage: nextStage,
      startedAt: now,
      component: resolveUpdateComponent(next),
    };
    return null;
  }

  const prevStage = phaseToStage(prev.phase);
  if (!prevStage) return null;

  const startedAt = activeUpdateStage?.stage === prevStage ? activeUpdateStage.startedAt : now;
  const component =
    activeUpdateStage?.stage === prevStage
      ? activeUpdateStage.component
      : resolveUpdateComponent(next.targets.length > 0 ? next : prev);
  activeUpdateStage = null;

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
  stabilityMemory.clear();
  dirty = false;
  hydratedGeneration = -1;
  activeUpdateStage = null;
}
