import {
  REMOTE_CONFIG_SIZE_LIMITS,
  RemoteConfigManifestSchema,
  type RemoteConfigManifest,
  type RemoteConfigModuleName,
} from "@hermes/protocol";
import { isAppVisible, subscribeAppVisibility } from "@/lib/app-visibility";
import { localizeRemoteConfigReason } from "@/lib/error-normalizer";
import { fetchExternalConditionalJSON } from "@/lib/transport";
import {
  compareVersionStamps,
  readRemoteConfigLkgCache,
  replaceMatchingLkg,
  writeRemoteConfigLkgCache,
  type RemoteConfigLkgCache,
} from "./cache";
import {
  resolveRemoteConfigChannel,
  resolveRemoteConfigManifestUrl,
  resolveRemoteConfigManifestUrls,
  type RemoteConfigChannel,
  type RemoteConfigManifestScope,
} from "./identity";
import { syncExtensions } from "./extensions";
import { evaluateLkgCacheForSync } from "./lkg-verify";
import {
  abortError,
  DEFAULT_FINAL_MIRROR_TIMEOUT_MS,
  DEFAULT_PRIMARY_MIRROR_TIMEOUT_MS,
  isBetterPartialAttempt,
  orderedRefreshScopeKey,
  prepareUpdatedAttemptForManifest,
  resolveAttemptTimeoutMs,
  resolveCachedManifestProvenance,
  resolveForcedProviderStatusMessage,
  withMirrorAttemptSignal,
  type PreparedUpdatedAttempt,
} from "./mirror-fetch";
import {
  buildBundledRemoteConfigState,
  buildStateFromLkgCache,
  clearVerifiedRevisionFloors,
  getRemoteConfigGeneration,
  getVerifiedRevisionFloor,
  isRevisionOlderThanInMemoryFloor,
  readCachedManifestRevision,
  recordVerifiedRevisionFloor,
  retainScopedExtensions,
  setRemoteConfigState,
  UNVERIFIED_LKG_TRUST,
  type VerifiedLkgTrust,
} from "./store";
import { verifyManifestWithRust } from "./verify";

export {
  DEFAULT_FINAL_MIRROR_TIMEOUT_MS,
  DEFAULT_PRIMARY_MIRROR_TIMEOUT_MS,
  resolveRemoteConfigChannel,
  resolveRemoteConfigManifestUrl,
  resolveRemoteConfigManifestUrls,
  type RemoteConfigChannel,
  type RemoteConfigManifestScope,
};

export const DEFAULT_INITIAL_DELAY_MS = 10_000;
export const DEFAULT_POLL_INTERVAL_MS = 30 * 60_000;
export const DEFAULT_POLL_JITTER_MS = 3 * 60_000;
export const RECOVERY_COOLDOWN_MS = 5 * 60_000;

export interface RefreshRemoteConfigOptions {
  force?: boolean;
  channel?: RemoteConfigChannel;
  manifestUrl?: string;
  fallbackManifestUrls?: readonly string[];
  mirrorTimeoutMs?: number;
  signal?: AbortSignal;
}

export type RefreshRemoteConfigResult =
  | { status: "disabled" }
  | { status: "not-modified"; revision: string | null; verified: boolean; manifestUrl?: string }
  | {
      status: "updated";
      revision: string;
      verified: boolean;
      fetchedModules: RemoteConfigModuleName[];
      manifestUrl?: string;
    }
  | { status: "error"; reason: string };

interface InFlightRefreshEntry {
  controller: AbortController;
  activeCallers: number;
  promise: Promise<RefreshRemoteConfigResult>;
}

const inFlightByScope = new Map<string, InFlightRefreshEntry>();
let lastSuccessAt = 0;
let lastFailed = false;
let pollerRefCount = 0;
let pollerCleanup: (() => void) | null = null;
/** Monotonic epoch incremented on every committed snapshot (200/304/disabled/reset) to block stale async hydration rollbacks. */
let appliedSnapshotEpoch = 0;
let resetEpoch = 0;

/**
 * Cryptographically re-verifies a cached LKG snapshot against `(channel, expectedManifestUrls)`,
 * Rust Ed25519 signature verification, and exact wire byte hashes of all 6 modules.
 */
export async function verifyLkgCacheTrust(
  lkg: RemoteConfigLkgCache | null,
  expectedChannel: RemoteConfigChannel,
  expectedManifestUrls: string | readonly string[],
): Promise<VerifiedLkgTrust> {
  if (!lkg) return UNVERIFIED_LKG_TRUST;
  const hasUrl =
    typeof expectedManifestUrls === "string"
      ? Boolean(expectedManifestUrls)
      : expectedManifestUrls.some(Boolean);
  if (!hasUrl) return UNVERIFIED_LKG_TRUST;
  const evaluated = await evaluateLkgCacheForSync(lkg, expectedChannel, expectedManifestUrls);
  return evaluated.trust;
}

function commitUpdatedAttempt(
  attempt: PreparedUpdatedAttempt,
  scope: RemoteConfigManifestScope,
  options: RefreshRemoteConfigOptions,
): RefreshRemoteConfigResult {
  // P1: Re-read the live shared verified anti-rollback floor immediately before any disk/store
  // write so concurrent startup hydration or another verified write raising the floor during slow
  // module downloads can never be overwritten by an older manifest revision.
  const liveFloor = getVerifiedRevisionFloor(scope.channel, scope.urls);
  if (liveFloor && compareVersionStamps(attempt.revision, liveFloor) < 0) {
    throw new Error("manifest_revision_rollback");
  }

  writeRemoteConfigLkgCache(attempt.nextLkg);
  appliedSnapshotEpoch += 1;

  const nextState = buildStateFromLkgCache(attempt.nextLkg, attempt.effectiveTrust, scope);
  lastSuccessAt = attempt.now;
  lastFailed = attempt.anyModuleFailed;

  setRemoteConfigState({
    ...retainScopedExtensions(nextState),
    refreshing: false,
    lastError: attempt.anyModuleFailed ? "部分远程配置模块拉取失败，已保留可用缓存" : null,
    providerStatusMessage: resolveForcedProviderStatusMessage(attempt, nextState, options.force),
  });

  return {
    status: "updated",
    revision: attempt.revision,
    verified: attempt.effectiveManifestVerified,
    fetchedModules: attempt.fetchedModules,
    manifestUrl: attempt.manifestUrl,
  };
}

async function runRefresh(
  options: RefreshRemoteConfigOptions,
  scope: RemoteConfigManifestScope,
): Promise<RefreshRemoteConfigResult> {
  const startResetEpoch = resetEpoch;
  const isReset = () => resetEpoch !== startResetEpoch;
  const { channel, urls: candidateUrls } = scope;
  if (candidateUrls.length === 0) {
    if (!isReset()) {
      appliedSnapshotEpoch += 1;
      setRemoteConfigState(buildBundledRemoteConfigState());
    }
    return { status: "disabled" };
  }

  setRemoteConfigState((prev) => ({ ...prev, refreshing: true, lastError: null }), {
    metadataOnly: true,
  });

  if (isReset()) return { status: "error", reason: "aborted_by_reset" };
  const existingLkg = readRemoteConfigLkgCache();
  let sameScopeLkg =
    existingLkg && existingLkg.channel === channel && candidateUrls.includes(existingLkg.manifestUrl)
      ? existingLkg
      : null;

  // R5 P1: If disk cache is older than the in-memory verified floor (e.g. a previous save
  // threw QuotaExceededError leaving older signed cache A on disk), NEVER send A's stale ETag.
  const cachedDiskRev = readCachedManifestRevision(sameScopeLkg, channel);
  const diskCacheStaleAgainstMemory = Boolean(
    sameScopeLkg && isRevisionOlderThanInMemoryFloor(cachedDiskRev, channel, candidateUrls),
  );

  if (diskCacheStaleAgainstMemory && sameScopeLkg?.etag) {
    const withoutEtag = { ...sameScopeLkg, etag: undefined };
    replaceMatchingLkg(sameScopeLkg, withoutEtag);
    sameScopeLkg = withoutEtag;
  }

  let bestPartialAttempt: PreparedUpdatedAttempt | null = null;
  let lastErrorReason: string | null = null;
  let rollbackReason: string | null = null;

  try {
    for (let candidateIdx = 0; candidateIdx < candidateUrls.length; candidateIdx += 1) {
      if (isReset()) return { status: "error", reason: "aborted_by_reset" };
      if (options.signal?.aborted) throw abortError();

      const candidateUrl = candidateUrls[candidateIdx]!;
      const hasMoreMirrors = candidateIdx < candidateUrls.length - 1;
      const attemptTimeoutMs = resolveAttemptTimeoutMs(options.mirrorTimeoutMs, hasMoreMirrors);

      // Per-URL ETag Isolation: NEVER send Mirror A's ETag to Mirror B!
      const isSameManifestUrlAsLkg = sameScopeLkg?.manifestUrl === candidateUrl;
      const initialEtag =
        options.force || diskCacheStaleAgainstMemory || !isSameManifestUrlAsLkg
          ? undefined
          : sameScopeLkg?.etag;

      try {
        let manifestResponse = await withMirrorAttemptSignal(
          options.signal,
          attemptTimeoutMs,
          candidateUrl,
          (attemptSignal) =>
            fetchExternalConditionalJSON<unknown>(candidateUrl, {
              etag: initialEtag,
              maxBytes: REMOTE_CONFIG_SIZE_LIMITS.manifest,
              signal: attemptSignal,
            }),
        );

        if (isReset()) return { status: "error", reason: "aborted_by_reset" };
        if (options.signal?.aborted) throw abortError();

        const now = Date.now();
        if (manifestResponse.status === 304) {
          if (!sameScopeLkg || !isSameManifestUrlAsLkg) {
            throw new Error("unexpected_304_without_matching_lkg");
          }
          const evaluated304 = await evaluateLkgCacheForSync(sameScopeLkg, channel, candidateUrls);
          if (isReset()) return { status: "error", reason: "aborted_by_reset" };
          if (options.signal?.aborted) throw abortError();

          // P2-1: Preserve any verified anti-rollback floor before dropping bad ETag / retrying.
          if (evaluated304.verifiedManifestRevision) {
            recordVerifiedRevisionFloor(channel, candidateUrls, evaluated304.verifiedManifestRevision);
          }

          const evaluatedRev = evaluated304.sanitizedLkg.manifest?.revision;
          const stale304AgainstMemory = isRevisionOlderThanInMemoryFloor(
            evaluatedRev,
            channel,
            candidateUrls,
          );
          const corrupt304Cache =
            evaluated304.manifestRejected || evaluated304.missingRequiredModuleBytes;

          if (stale304AgainstMemory || corrupt304Cache) {
            if (stale304AgainstMemory) {
              const withoutEtag = { ...sameScopeLkg, etag: undefined };
              replaceMatchingLkg(sameScopeLkg, withoutEtag);
              sameScopeLkg = withoutEtag;
            } else {
              const cleanedLkg: RemoteConfigLkgCache = {
                ...evaluated304.sanitizedLkg,
                etag: undefined,
              };
              replaceMatchingLkg(sameScopeLkg, cleanedLkg);
              sameScopeLkg = evaluated304.manifestRejected ? null : cleanedLkg;
              if (
                evaluated304.manifestRejected &&
                !getVerifiedRevisionFloor(channel, candidateUrls)
              ) {
                appliedSnapshotEpoch += 1;
                setRemoteConfigState({
                  ...buildBundledRemoteConfigState(),
                  refreshing: true,
                  lastError: null,
                });
              }
            }
            // Retry unconditionally without If-None-Match; on failure/304 fail over to next mirror.
            manifestResponse = await withMirrorAttemptSignal(
              options.signal,
              attemptTimeoutMs,
              candidateUrl,
              (attemptSignal) =>
                fetchExternalConditionalJSON<unknown>(candidateUrl, {
                  etag: undefined,
                  maxBytes: REMOTE_CONFIG_SIZE_LIMITS.manifest,
                  signal: attemptSignal,
                }),
            );
            if (isReset()) return { status: "error", reason: "aborted_by_reset" };
            if (options.signal?.aborted) throw abortError();
            if (manifestResponse.status === 304) {
              throw new Error(
                stale304AgainstMemory
                  ? "manifest_revision_rollback"
                  : "unexpected_304_on_corrupt_cache",
              );
            }
          } else {
            // P1: Pre-commit floor check before writing 304 snapshot.
            const liveFloor304 = getVerifiedRevisionFloor(channel, candidateUrls);
            if (
              liveFloor304 &&
              (!evaluatedRev || compareVersionStamps(evaluatedRev, liveFloor304) < 0)
            ) {
              throw new Error("manifest_revision_rollback");
            }
            lastSuccessAt = now;
            lastFailed = false;
            const updatedLkg: RemoteConfigLkgCache = {
              ...evaluated304.sanitizedLkg,
              etag: evaluated304.dropEtag
                ? undefined
                : (manifestResponse.etag ?? evaluated304.sanitizedLkg.etag),
              fetchedAt: now,
            };
            writeRemoteConfigLkgCache(updatedLkg);
            appliedSnapshotEpoch += 1;
            const hydrated = buildStateFromLkgCache(updatedLkg, evaluated304.trust, scope);
            setRemoteConfigState({
              ...retainScopedExtensions(hydrated),
              refreshing: false,
              providerStatusMessage: options.force
                ? `服务商预设已是最新（${hydrated.providers.version}）`
                : hydrated.providerStatusMessage,
            });
            return {
              status: "not-modified",
              revision: hydrated.revision,
              verified: evaluated304.trust.manifestVerified,
              manifestUrl: candidateUrl,
            };
          }
        }

        const parsedManifest = RemoteConfigManifestSchema.safeParse(manifestResponse.data);
        if (!parsedManifest.success) throw new Error("invalid_manifest_schema");
        const manifest: RemoteConfigManifest = parsedManifest.data;
        if (manifest.minClientSchemaVersion > 1) {
          throw new Error("unsupported_client_schema_version");
        }
        if (manifest.channel !== channel) {
          throw new Error(`manifest_channel_mismatch:${manifest.channel}`);
        }

        const verification = await verifyManifestWithRust(manifest);
        if (isReset()) return { status: "error", reason: "aborted_by_reset" };
        if (options.signal?.aborted) throw abortError();
        if (verification.action === "reject") {
          throw new Error(`manifest_signature_rejected:${verification.reason}`);
        }
        const manifestVerified = verification.verified;

        // R4 P1-1 + P2-5: Purely read cached provenance, then commit floor ONLY after reset/abort checks.
        const { trustedFloor, verifiedCachedRevision, acceptedCachedRevision } =
          await resolveCachedManifestProvenance(sameScopeLkg, channel, candidateUrls);
        if (isReset()) return { status: "error", reason: "aborted_by_reset" };
        if (options.signal?.aborted) throw abortError();
        if (verifiedCachedRevision) {
          recordVerifiedRevisionFloor(channel, candidateUrls, verifiedCachedRevision);
        }
        const liveFloor = getVerifiedRevisionFloor(channel, candidateUrls);
        const effectiveFloor =
          liveFloor && trustedFloor
            ? compareVersionStamps(liveFloor, trustedFloor) >= 0
              ? liveFloor
              : trustedFloor
            : (liveFloor ?? trustedFloor);
        if (effectiveFloor && compareVersionStamps(manifest.revision, effectiveFloor) < 0) {
          throw new Error("manifest_revision_rollback");
        }
        if (manifestVerified) {
          recordVerifiedRevisionFloor(channel, candidateUrls, manifest.revision);
        }

        const attemptResult = await prepareUpdatedAttemptForManifest({
          channel,
          candidateUrl,
          candidateUrls,
          manifest,
          manifestVerified,
          // The transport echoes the request ETag when a 200 omits the header.
          // That validator belongs to the previous representation.
          manifestEtag: manifestResponse.etag === initialEtag && manifest.revision !== cachedDiskRev
            ? undefined : manifestResponse.etag,
          now,
          sameScopeLkg,
          acceptedCachedRevision,
          mirrorTimeoutMs: options.mirrorTimeoutMs,
          signal: options.signal,
          isReset,
        });
        if (isReset() || attemptResult.status === "aborted_by_reset") {
          return { status: "error", reason: "aborted_by_reset" };
        }
        if (options.signal?.aborted || attemptResult.status === "aborted_by_signal") {
          throw abortError();
        }
        const { prepared } = attemptResult;

        // P2-2: Never accept or commit an empty partial result where ALL modules failed (0 usable).
        if (prepared.usableModuleCount <= 0) {
          throw new Error("all_modules_fetch_failed");
        }

        if (!prepared.anyModuleFailed) {
          return commitUpdatedAttempt(prepared, scope, options);
        }

        const shouldFailoverOnPartialModules =
          hasMoreMirrors &&
          (prepared.anySignedRequiredModuleFailed || prepared.fetchedModules.length === 0);

        if (shouldFailoverOnPartialModules) {
          if (isBetterPartialAttempt(prepared, bestPartialAttempt)) {
            bestPartialAttempt = prepared;
          }
          lastErrorReason = prepared.anySignedRequiredModuleFailed
            ? "signed_required_module_fetch_failed"
            : "all_modules_fetch_failed";
          continue;
        }

        return commitUpdatedAttempt(
          isBetterPartialAttempt(prepared, bestPartialAttempt) ? prepared : bestPartialAttempt!,
          scope,
          options,
        );
      } catch (attemptError) {
        if (isReset()) return { status: "error", reason: "aborted_by_reset" };
        if (options.signal?.aborted) throw attemptError;
        const reason = attemptError instanceof Error ? attemptError.message : String(attemptError);
        lastErrorReason = reason;
        if (reason === "manifest_revision_rollback") {
          rollbackReason = reason;
        }
      }
    }

    if (isReset()) return { status: "error", reason: "aborted_by_reset" };
    if (options.signal?.aborted) throw abortError();
    if (bestPartialAttempt && bestPartialAttempt.usableModuleCount > 0) {
      return commitUpdatedAttempt(bestPartialAttempt, scope, options);
    }
    throw new Error(rollbackReason ?? lastErrorReason ?? "remote_config_refresh_failed");
  } catch (error) {
    if (isReset()) return { status: "error", reason: "aborted_by_reset" };
    lastFailed = true;
    const reason = error instanceof Error ? error.message : String(error);
    setRemoteConfigState(
      (prev) => ({
        ...prev,
        refreshing: false,
        lastError: reason,
        providerStatusMessage: options.force
          ? localizeRemoteConfigReason(reason)
          : prev.providerStatusMessage,
      }),
      { metadataOnly: true },
    );
    return { status: "error", reason };
  }
}

/**
 * Asynchronously re-verifies any cached LKG snapshot against Rust Ed25519 + module
 * wire-byte hashes and promotes Tier 1 only when fully verified (safe offline startup).
 */
export async function hydrateVerifiedRemoteConfigFromLkg(options?: {
  channel?: RemoteConfigChannel;
  manifestUrl?: string;
  fallbackManifestUrls?: readonly string[];
}): Promise<boolean> {
  const scope = resolveRemoteConfigManifestUrls(options);
  const epoch = resetEpoch;
  const verified = await hydrateCoreFromLkg(scope);
  if (epoch !== resetEpoch) return false;
  await syncExtensions(scope, { cacheOnly: true, isReset: () => epoch !== resetEpoch });
  return epoch === resetEpoch && verified;
}

async function hydrateCoreFromLkg(scope: RemoteConfigManifestScope): Promise<boolean> {
  const startAppliedEpoch = appliedSnapshotEpoch;
  const startStoreGen = getRemoteConfigGeneration();
  const startResetEpoch = resetEpoch;
  const { channel, urls: allowedUrls } = scope;
  if (allowedUrls.length === 0) {
    if (
      appliedSnapshotEpoch === startAppliedEpoch &&
      getRemoteConfigGeneration() === startStoreGen &&
      resetEpoch === startResetEpoch
    ) {
      appliedSnapshotEpoch += 1;
      setRemoteConfigState(buildBundledRemoteConfigState());
    }
    return false;
  }

  const lkg = readRemoteConfigLkgCache();
  if (!lkg || lkg.channel !== channel || !allowedUrls.includes(lkg.manifestUrl)) {
    return false;
  }

  const cachedRevBeforeVerify = readCachedManifestRevision(lkg, channel);
  if (isRevisionOlderThanInMemoryFloor(cachedRevBeforeVerify, channel, allowedUrls)) {
    return false;
  }

  const evaluated = await evaluateLkgCacheForSync(lkg, channel, allowedUrls);

  if (
    appliedSnapshotEpoch !== startAppliedEpoch ||
    getRemoteConfigGeneration() !== startStoreGen ||
    resetEpoch !== startResetEpoch ||
    isRevisionOlderThanInMemoryFloor(
      evaluated.sanitizedLkg.manifest?.revision,
      channel,
      allowedUrls,
    )
  ) {
    return false;
  }
  const latestLkg = readRemoteConfigLkgCache();
  if (
    !latestLkg ||
    latestLkg.channel !== lkg.channel ||
    latestLkg.manifestUrl !== lkg.manifestUrl ||
    latestLkg.revision !== lkg.revision ||
    latestLkg.fetchedAt !== lkg.fetchedAt
  ) {
    return false;
  }

  if (evaluated.verifiedManifestRevision) {
    recordVerifiedRevisionFloor(channel, allowedUrls, evaluated.verifiedManifestRevision);
  }
  if (evaluated.mutatedCache) {
    writeRemoteConfigLkgCache(evaluated.sanitizedLkg);
  }
  appliedSnapshotEpoch += 1;
  const nextState = buildStateFromLkgCache(evaluated.sanitizedLkg, evaluated.trust, scope);
  setRemoteConfigState((prev) => ({
    ...retainScopedExtensions(nextState),
    refreshing: prev.refreshing,
    lastError: prev.lastError,
    providerStatusMessage: prev.providerStatusMessage,
  }));
  return evaluated.trust.manifestVerified;
}

/**
 * Triggers a scope-deduplicated unified remote config sync (P2-3):
 * - Shares an in-flight run ONLY when `(channel, overrideMode, ordered urls)` match identically.
 * - Independent scopes run concurrently without collision and honor their own `AbortSignal`.
 * - Shared-scope callers each observe their own `AbortSignal`; the underlying run aborts and
 *   evicts immediately once every active caller awaiting that scope has aborted.
 */
export function refreshRemoteConfig(
  options: RefreshRemoteConfigOptions = {},
): Promise<RefreshRemoteConfigResult> {
  const externalSignal = options.signal;
  if (externalSignal?.aborted) {
    return Promise.resolve({ status: "error", reason: abortError().message });
  }

  const scope = resolveRemoteConfigManifestUrls(options);
  const scopeKey = orderedRefreshScopeKey(scope);
  let entry = inFlightByScope.get(scopeKey);
  if (entry && entry.controller.signal.aborted) {
    inFlightByScope.delete(scopeKey);
    entry = undefined;
  }
  if (!entry) {
    const controller = new AbortController();
    const epoch = resetEpoch;
    const isReset = () => epoch !== resetEpoch;
    const signal = controller.signal;
    // Publish a real promise and attach the first caller before notifying store
    // listeners. A synchronous subscriber can safely join the very same run.
    const run = async (): Promise<RefreshRemoteConfigResult> => {
      if (isReset()) return { status: "error", reason: "aborted_by_reset" };
      if (signal.aborted) return { status: "error", reason: abortError().message };
      const result = await runRefresh({ ...options, signal }, scope);
      if (!isReset() && !signal.aborted && result.status !== "disabled") {
        await syncExtensions(scope, { ...options, signal, isReset });
      }
      return isReset() ? { status: "error", reason: "aborted_by_reset" } : result;
    };
    const created: InFlightRefreshEntry = {
      controller,
      activeCallers: 0,
      promise: Promise.resolve().then(run).finally(() => {
        if (inFlightByScope.get(scopeKey) === created) inFlightByScope.delete(scopeKey);
      }),
    };
    inFlightByScope.set(scopeKey, created);
    entry = created;
  }

  entry.activeCallers += 1;
  if (!externalSignal) {
    return entry.promise;
  }

  const targetEntry = entry;
  return new Promise<RefreshRemoteConfigResult>((resolve) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      targetEntry.activeCallers = Math.max(0, targetEntry.activeCallers - 1);
      if (targetEntry.activeCallers === 0) {
        if (inFlightByScope.get(scopeKey) === targetEntry) {
          inFlightByScope.delete(scopeKey);
        }
        targetEntry.controller.abort(externalSignal.reason);
      }
      resolve({ status: "error", reason: abortError().message });
    };
    externalSignal.addEventListener("abort", onAbort, { once: true });
    targetEntry.promise.then((result) => {
      if (settled) return;
      settled = true;
      externalSignal.removeEventListener("abort", onAbort);
      resolve(result);
    });
  });
}

export interface RemoteConfigPollerOptions {
  initialDelayMs?: number;
  pollIntervalMs?: number;
  pollJitterMs?: number;
  recoveryCooldownMs?: number;
  random?: () => number;
}

/**
 * Starts the singleton background poller (ref-counted so multiple mounts share
 * exactly one timer + visibility/online listener).
 */
export function startRemoteConfigPoller(options: RemoteConfigPollerOptions = {}): () => void {
  pollerRefCount += 1;
  if (!pollerCleanup) {
    const initialDelayMs = options.initialDelayMs ?? DEFAULT_INITIAL_DELAY_MS;
    const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    const pollJitterMs = options.pollJitterMs ?? DEFAULT_POLL_JITTER_MS;
    const recoveryCooldownMs = options.recoveryCooldownMs ?? RECOVERY_COOLDOWN_MS;
    const random = options.random ?? Math.random;

    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const nextPollDelay = (): number => {
      const jitter = (random() * 2 - 1) * pollJitterMs;
      return Math.max(60_000, Math.round(pollIntervalMs + jitter));
    };

    const scheduleNext = (delayMs: number) => {
      if (disposed) return;
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        if (disposed) return;
        const runAndReschedule = () => {
          scheduleNext(nextPollDelay());
        };
        if (isAppVisible()) {
          void refreshRemoteConfig().finally(runAndReschedule);
        } else {
          runAndReschedule();
        }
      }, Math.max(0, delayMs));
    };

    const maybeRecover = (reason: "visibility" | "online") => {
      if (disposed) return;
      if (reason === "visibility" && !isAppVisible()) return;
      const now = Date.now();
      if (!lastFailed && lastSuccessAt > 0 && now - lastSuccessAt < recoveryCooldownMs) {
        return;
      }
      void refreshRemoteConfig();
    };

    const { urls } = resolveRemoteConfigManifestUrls();
    let unsubVisibility = () => {};
    const onOnline = () => maybeRecover("online");

    if (urls.length > 0) {
      void hydrateVerifiedRemoteConfigFromLkg();
      scheduleNext(initialDelayMs);
      unsubVisibility = subscribeAppVisibility((visible) => {
        if (visible) maybeRecover("visibility");
      });
      if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
        window.addEventListener("online", onOnline);
      }
    }

    pollerCleanup = () => {
      disposed = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      unsubVisibility();
      if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
        window.removeEventListener("online", onOnline);
      }
      pollerCleanup = null;
    };
  }

  let released = false;
  return () => {
    if (released) return;
    released = true;
    pollerRefCount = Math.max(0, pollerRefCount - 1);
    if (pollerRefCount === 0) {
      pollerCleanup?.();
    }
  };
}

export function __resetRemoteConfigClientForTests(): void {
  pollerCleanup?.();
  pollerRefCount = 0;
  for (const entry of inFlightByScope.values()) {
    entry.controller.abort();
  }
  inFlightByScope.clear();
  lastSuccessAt = 0;
  lastFailed = false;
  resetEpoch += 1;
  appliedSnapshotEpoch += 1;
  clearVerifiedRevisionFloors();
  setRemoteConfigState(buildBundledRemoteConfigState());
}
