// Telemetry consent transitions & bucket flush orchestration (R3 P1-1 & P1-2).
// Extracted from telemetry.ts to keep every source module strictly under 800 lines.
import { readUiValue, writeUiValue } from "./ui-store";
import {
  bumpTelemetryToggleEpoch,
  getTelemetryToggleEpoch,
  isTelemetryEnvironmentSuppressed,
  isTelemetryGuideBlocked,
  safeHasNativeUiKvPersistence,
  safeIsDemoMode,
  safePatchUiCacheOnly,
  safeRemoveUiValueDurable,
  safeRunTelemetryTransaction,
  safeUiStoreGeneration,
  safeWriteUiValueDurable,
  TELEMETRY_ENABLED_KEY,
} from "./telemetry-gate";
import {
  ALL_TELEMETRY_CLEANUP_KEYS,
  clearAllGlobalTelemetryStorage,
  clearUnpersistedPendingBatches,
  pauseTelemetryScrubber,
  readCurrentMonthlyId,
  resetGlobalTelemetryStateForReenable,
  resetGlobalTelemetryStateForReenableDurable,
  resumeTelemetryScrubber,
  runWithTelemetryScrubberPaused,
  TOKEN_USAGE_LAST_REPORTED_KEY,
  USAGE_MIN_ALLOWED_KEY,
} from "./telemetry-store";
import { clearPerfTelemetryState, flushPerfTelemetryBucket } from "./telemetry-perf";
import { clearFeatureTelemetryState, flushFeatureTelemetryBucket } from "./telemetry-features";
import { clearStabilityTelemetryState, flushStabilityTelemetryBucket } from "./telemetry-stability";

/** Flush pending in-memory counters into global storage before Demo or profile transitions. */
export function flushAllTelemetryBucketsNow(now = Date.now()): void {
  flushPerfTelemetryBucket(now);
  flushFeatureTelemetryBucket(now);
  flushStabilityTelemetryBucket(now);
}

/** 关闭统计时清掉设备级全部统计 id、ping 时间戳、功能桶、稳定性桶、挂起批次和待发游标。 */
export function clearTelemetryLocalState(): void {
  if (safeIsDemoMode()) return;
  clearPerfTelemetryState();
  clearFeatureTelemetryState();
  clearStabilityTelemetryState();
  clearAllGlobalTelemetryStorage();
}

/**
 * R2/R3 P1-1 & P1-2 clean-slate consent transitions:
 * - Opt-out: pauses scrubber first, closes memory gate immediately, enqueues durable
 *   `enabled = false` as Operation #1 on native storage, clears memory immediately, and
 *   only issues native removals after `enabled = false` commits `true` (retaining disabled
 *   state in memory if the flag write fails; disabled hydration retries cleanup).
 * - Re-enable: runs strict serial durable cleanup -> new consent floor -> token cursor ->
 *   clean random monthly ID, and commits `enabled = true` LAST ONLY if every prior write
 *   returned `true` and neither `toggleEpoch` nor `uiStoreGeneration` changed; aborts and
 *   reverts memory consent to `false` on any prerequisite failure.
 */
export function setTelemetryEnabledPreference(next: boolean, now = Date.now()): void {
  if (safeIsDemoMode()) return;
  const opEpoch = bumpTelemetryToggleEpoch();
  const originGen = safeUiStoreGeneration();
  const enabled = next === true;
  const wasDisabled = readUiValue<unknown>(TELEMETRY_ENABLED_KEY, undefined) === false;
  const stillCurrent = () =>
    opEpoch === getTelemetryToggleEpoch() &&
    originGen === safeUiStoreGeneration() &&
    !safeIsDemoMode();

  if (!enabled) {
    clearPerfTelemetryState();
    clearFeatureTelemetryState();
    clearStabilityTelemetryState();
    clearUnpersistedPendingBatches();
    if (!safeHasNativeUiKvPersistence()) {
      runWithTelemetryScrubberPaused(() => {
        const flagPromise = safeWriteUiValueDurable(TELEMETRY_ENABLED_KEY, false);
        safePatchUiCacheOnly(undefined, ALL_TELEMETRY_CLEANUP_KEYS, ALL_TELEMETRY_CLEANUP_KEYS);
        void flagPromise.then((ok) => {
          if (!ok || !stillCurrent()) return;
          runWithTelemetryScrubberPaused(() => {
            for (const key of ALL_TELEMETRY_CLEANUP_KEYS) void safeRemoveUiValueDurable(key);
          });
        });
      });
      return;
    }
    pauseTelemetryScrubber();
    // Operation #1 on native queue MUST be `enabled = false`, before any removals.
    const falseCommitted = safeWriteUiValueDurable(TELEMETRY_ENABLED_KEY, false);
    safePatchUiCacheOnly(undefined, ALL_TELEMETRY_CLEANUP_KEYS, ALL_TELEMETRY_CLEANUP_KEYS);
    void safeRunTelemetryTransaction(async () => {
      try {
        const ok = await falseCommitted;
        if (!ok || !stillCurrent()) return;
        for (const key of ALL_TELEMETRY_CLEANUP_KEYS) {
          if (!stillCurrent()) return;
          await safeRemoveUiValueDurable(key);
        }
      } finally {
        resumeTelemetryScrubber();
      }
    });
    return;
  }

  if (wasDisabled) {
    const prevId = readCurrentMonthlyId();
    clearPerfTelemetryState();
    clearFeatureTelemetryState();
    clearStabilityTelemetryState();
    clearUnpersistedPendingBatches();
    if (!safeHasNativeUiKvPersistence()) {
      runWithTelemetryScrubberPaused(() => {
        clearAllGlobalTelemetryStorage();
        if (!isTelemetryGuideBlocked() && !isTelemetryEnvironmentSuppressed()) {
          writeUiValue(USAGE_MIN_ALLOWED_KEY, now);
          writeUiValue(TOKEN_USAGE_LAST_REPORTED_KEY, now);
          resetGlobalTelemetryStateForReenable(now, prevId);
        }
        const okPromise = safeWriteUiValueDurable(TELEMETRY_ENABLED_KEY, true);
        void okPromise.then((ok) => {
          if (!ok && stillCurrent()) {
            runWithTelemetryScrubberPaused(() => {
              safePatchUiCacheOnly({ [TELEMETRY_ENABLED_KEY]: false }, undefined, [TELEMETRY_ENABLED_KEY]);
            });
          }
        });
      });
      return;
    }
    pauseTelemetryScrubber();
    // Keep memory consent false until cleanup + floor + cursor + clean monthly-id all commit.
    safePatchUiCacheOnly({ [TELEMETRY_ENABLED_KEY]: false });
    void safeRunTelemetryTransaction(async () => {
      const rollbackToDisabled = () => {
        if (!stillCurrent()) return;
        clearPerfTelemetryState();
        clearFeatureTelemetryState();
        clearStabilityTelemetryState();
        clearUnpersistedPendingBatches();
        safePatchUiCacheOnly({ [TELEMETRY_ENABLED_KEY]: false }, undefined, [TELEMETRY_ENABLED_KEY]);
      };
      try {
        for (const key of ALL_TELEMETRY_CLEANUP_KEYS) {
          if (!stillCurrent()) return;
          if (!(await safeRemoveUiValueDurable(key))) {
            rollbackToDisabled();
            return;
          }
        }
        if (!stillCurrent()) return;
        if (!isTelemetryGuideBlocked() && !isTelemetryEnvironmentSuppressed()) {
          if (!(await safeWriteUiValueDurable(USAGE_MIN_ALLOWED_KEY, now)) || !stillCurrent()) {
            rollbackToDisabled();
            return;
          }
          if (!(await safeWriteUiValueDurable(TOKEN_USAGE_LAST_REPORTED_KEY, now)) || !stillCurrent()) {
            rollbackToDisabled();
            return;
          }
          if (!(await resetGlobalTelemetryStateForReenableDurable(now, prevId)) || !stillCurrent()) {
            rollbackToDisabled();
            return;
          }
        }
        if (!stillCurrent()) return;
        if (!(await safeWriteUiValueDurable(TELEMETRY_ENABLED_KEY, true))) {
          rollbackToDisabled();
        }
      } catch {
        rollbackToDisabled();
      } finally {
        resumeTelemetryScrubber();
      }
    });
    return;
  }

  writeUiValue(TELEMETRY_ENABLED_KEY, true);
}
