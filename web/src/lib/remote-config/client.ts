import {
  REMOTE_CONFIG_MODULE_NAMES,
  REMOTE_CONFIG_SIZE_LIMITS,
  RemoteConfigManifestSchema,
  RemoteProvidersV2Schema,
  type RemoteConfigManifest,
  type RemoteConfigModuleName,
} from "@hermes/protocol";
import { isAppVisible, subscribeAppVisibility } from "@/lib/app-visibility";
import { BUILTIN_PROVIDER_CATALOG_VERSION } from "@/lib/provider-catalog";
import { fetchExternalConditionalJSON } from "@/lib/transport";
import {
  compareVersionStamps,
  isRemoteNotOlderThanBundled,
  readRemoteConfigLkgCache,
  writeRemoteConfigLkgCache,
  type CachedRemoteModuleEntry,
  type RemoteConfigLkgCache,
} from "./cache";
import {
  resolveRemoteConfigChannel,
  resolveRemoteConfigManifestUrl,
  resolveRemoteConfigManifestUrls,
  type RemoteConfigChannel,
  type RemoteConfigManifestScope,
} from "./identity";
import {
  evaluateLkgCacheForSync,
  reverifyCachedModuleBytes,
  reverifyCarriedOverModuleBytes,
} from "./lkg-verify";
import {
  abortError,
  DEFAULT_FINAL_MIRROR_TIMEOUT_MS,
  DEFAULT_PRIMARY_MIRROR_TIMEOUT_MS,
  fetchModuleWithMirrorFallback,
  isBetterPartialAttempt,
  resolveAttemptTimeoutMs,
  resolveCachedManifestProvenance,
  withMirrorAttemptSignal,
  type PreparedUpdatedAttempt,
} from "./mirror-fetch";
import {
  buildBundledRemoteConfigState,
  buildStateFromLkgCache,
  clearVerifiedRevisionFloors,
  getRemoteConfigGeneration,
  getRemoteConfigState,
  isRevisionOlderThanInMemoryFloor,
  readCachedManifestRevision,
  recordVerifiedRevisionFloor,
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

let inFlightRefresh: Promise<RefreshRemoteConfigResult> | null = null;
let inFlightAbort: AbortController | null = null;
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
  writeRemoteConfigLkgCache(attempt.nextLkg);
  appliedSnapshotEpoch += 1;

  const nextState = buildStateFromLkgCache(attempt.nextLkg, attempt.effectiveTrust, scope);
  lastSuccessAt = attempt.now;
  lastFailed = attempt.anyModuleFailed;

  let providerStatusMessage = nextState.providerStatusMessage;
  if (options.force) {
    if (attempt.providersFailed) {
      providerStatusMessage = "远程服务商预设刷新失败，已保留当前可用预设";
    } else if (attempt.providersUpdated && attempt.providersRolledBack) {
      providerStatusMessage = `当前内置服务商预设已是更新版本（${nextState.providers.version}）`;
    } else if (attempt.providersUpdated) {
      providerStatusMessage = `服务商预设已更新到 ${nextState.providers.version}`;
    } else if (attempt.anyModuleFailed) {
      providerStatusMessage = "部分远程配置刷新失败，服务商预设保持当前版本";
    } else {
      providerStatusMessage = `服务商预设已是最新（${nextState.providers.version}）`;
    }
  }

  setRemoteConfigState({
    ...nextState,
    refreshing: false,
    lastError: attempt.anyModuleFailed ? "部分远程配置模块拉取失败，已保留可用缓存" : null,
    providerStatusMessage,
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
): Promise<RefreshRemoteConfigResult> {
  const startResetEpoch = resetEpoch;
  const isReset = () => resetEpoch !== startResetEpoch;
  const scope = resolveRemoteConfigManifestUrls(options);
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

  const existingLkg = readRemoteConfigLkgCache();
  const sameScopeLkg =
    existingLkg && existingLkg.channel === channel && candidateUrls.includes(existingLkg.manifestUrl)
      ? existingLkg
      : null;

  // R5 P1: If disk cache is older than the in-memory verified floor (e.g. a previous save
  // threw QuotaExceededError leaving older signed cache A on disk), NEVER send A's stale ETag.
  const cachedDiskRev = readCachedManifestRevision(sameScopeLkg, channel);
  const diskCacheStaleAgainstMemory = Boolean(
    sameScopeLkg && isRevisionOlderThanInMemoryFloor(cachedDiskRev, channel, candidateUrls),
  );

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

          const evaluatedRev = evaluated304.sanitizedLkg.manifest?.revision;
          const stale304AgainstMemory = isRevisionOlderThanInMemoryFloor(
            evaluatedRev,
            channel,
            candidateUrls,
          );

          if (stale304AgainstMemory) {
            // Never publish or write back stale disk cache A; retry unconditionally without If-None-Match.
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
              throw new Error("manifest_revision_rollback");
            }
          } else {
            lastSuccessAt = now;
            lastFailed = false;
            if (evaluated304.verifiedManifestRevision) {
              recordVerifiedRevisionFloor(channel, candidateUrls, evaluated304.verifiedManifestRevision);
            }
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
              ...hydrated,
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

        // R4 P1-1 + Multi-Mirror Anti-Rollback: floor MUST come exclusively from a
        // cryptographically Ed25519-verified manifest across this channel's mirror set.
        const { trustedFloor, acceptedCachedRevision } = await resolveCachedManifestProvenance(
          sameScopeLkg,
          channel,
          candidateUrls,
        );
        if (isReset()) return { status: "error", reason: "aborted_by_reset" };
        if (options.signal?.aborted) throw abortError();
        if (trustedFloor && compareVersionStamps(manifest.revision, trustedFloor) < 0) {
          throw new Error("manifest_revision_rollback");
        }
        if (manifestVerified) {
          recordVerifiedRevisionFloor(channel, candidateUrls, manifest.revision);
        }

        const nextModules: Partial<Record<RemoteConfigModuleName, CachedRemoteModuleEntry>> = {};
        const fetchedModules: RemoteConfigModuleName[] = [];
        const verifiedModules = new Set<RemoteConfigModuleName>();
        const verifiedData: Partial<Record<RemoteConfigModuleName, unknown>> = {};
        let anyModuleFailed = false;
        let anySignedRequiredModuleFailed = false;
        let failedModuleCount = 0;
        let providersFailed = false;
        let providersUpdated = false;
        let providersRolledBack = false;

        const moduleMirrorOrder = [
          candidateUrl,
          ...candidateUrls.filter((u) => u !== candidateUrl),
        ];

        const carryOverPriorModule = async (name: RemoteConfigModuleName) => {
          const prevMod = sameScopeLkg?.modules[name];
          if (!prevMod) return;
          const candidate: CachedRemoteModuleEntry = {
            ...prevMod,
            sourceManifestRevision: prevMod.sourceManifestRevision ?? acceptedCachedRevision,
          };
          const carried = await reverifyCarriedOverModuleBytes(name, candidate, manifest.revision);
          if (carried) {
            nextModules[name] = {
              sha256: carried.verifiedSha256,
              version: prevMod.version,
              bytes: carried.verifiedBytes,
              rawBase64: carried.rawBase64,
              verifiedSha256: carried.verifiedSha256,
              verifiedBytes: carried.verifiedBytes,
              sourceManifestRevision: carried.sourceManifestRevision,
              verified: false,
              data: carried.data,
            };
          }
        };

        for (const name of REMOTE_CONFIG_MODULE_NAMES) {
          if (isReset()) return { status: "error", reason: "aborted_by_reset" };
          if (options.signal?.aborted) throw abortError();

          const modMeta = manifest.modules[name];
          const cachedMod = sameScopeLkg?.modules[name];

          const reverifiedCache = await reverifyCachedModuleBytes(
            name,
            cachedMod,
            modMeta,
            manifestVerified,
          );
          if (isReset()) return { status: "error", reason: "aborted_by_reset" };
          if (reverifiedCache) {
            nextModules[name] = {
              sha256: modMeta.sha256,
              version: modMeta.version,
              bytes: modMeta.bytes,
              rawBase64: reverifiedCache.rawBase64,
              verifiedSha256: modMeta.sha256,
              verifiedBytes: modMeta.bytes,
              sourceManifestRevision: manifest.revision,
              verified: manifestVerified,
              data: reverifiedCache.data,
            };
            if (manifestVerified) {
              verifiedModules.add(name);
              verifiedData[name] = reverifiedCache.data;
            }
            continue;
          }

          const modFetch = await fetchModuleWithMirrorFallback({
            name,
            modMeta,
            manifestVerified,
            manifestMirrorOrder: moduleMirrorOrder,
            mirrorTimeoutMs: options.mirrorTimeoutMs,
            signal: options.signal,
            isReset,
          });
          if (modFetch.status === "aborted_by_reset") {
            return { status: "error", reason: "aborted_by_reset" };
          }
          if (modFetch.status === "aborted_by_signal") {
            throw abortError();
          }
          if (modFetch.status === "failed") {
            anyModuleFailed = true;
            failedModuleCount += 1;
            if (modMeta.signedRequired) anySignedRequiredModuleFailed = true;
            if (name === "providers") providersFailed = true;
            await carryOverPriorModule(name);
            continue;
          }

          nextModules[name] = {
            sha256: modMeta.sha256,
            version: modMeta.version,
            bytes: modMeta.bytes,
            rawBase64: modFetch.rawBase64,
            verifiedSha256: modMeta.sha256,
            verifiedBytes: modMeta.bytes,
            sourceManifestRevision: manifest.revision,
            verified: manifestVerified,
            data: modFetch.data,
          };
          if (manifestVerified) {
            verifiedModules.add(name);
            verifiedData[name] = modFetch.data;
          }
          fetchedModules.push(name);
          if (name === "providers") {
            providersUpdated = true;
            const v2 = RemoteProvidersV2Schema.safeParse(modFetch.data);
            if (
              v2.success &&
              !isRemoteNotOlderThanBundled(v2.data.version, BUILTIN_PROVIDER_CATALOG_VERSION)
            ) {
              providersRolledBack = true;
            }
          }
        }

        if (isReset()) return { status: "error", reason: "aborted_by_reset" };
        if (options.signal?.aborted) throw abortError();

        const effectiveManifestVerified =
          manifestVerified &&
          !anyModuleFailed &&
          verifiedModules.size === REMOTE_CONFIG_MODULE_NAMES.length;

        for (const name of REMOTE_CONFIG_MODULE_NAMES) {
          if (nextModules[name]) {
            nextModules[name] = { ...nextModules[name]!, verified: effectiveManifestVerified };
          }
        }

        const effectiveTrust: VerifiedLkgTrust = effectiveManifestVerified
          ? { manifestVerified: true, verifiedModules, verifiedData }
          : UNVERIFIED_LKG_TRUST;

        const nextLkg: RemoteConfigLkgCache = {
          schemaVersion: 1,
          channel,
          manifestUrl: candidateUrl,
          etag: anyModuleFailed ? undefined : manifestResponse.etag,
          fetchedAt: now,
          revision: manifest.revision,
          manifest,
          manifestVerified: effectiveManifestVerified,
          modules: nextModules,
        };

        const prepared: PreparedUpdatedAttempt = {
          manifestUrl: candidateUrl,
          revision: manifest.revision,
          now,
          nextLkg,
          effectiveTrust,
          effectiveManifestVerified,
          fetchedModules,
          verifiedModuleCount: verifiedModules.size,
          anyModuleFailed,
          anySignedRequiredModuleFailed,
          failedModuleCount,
          providersFailed,
          providersUpdated,
          providersRolledBack,
        };

        if (!anyModuleFailed) {
          return commitUpdatedAttempt(prepared, scope, options);
        }

        const shouldFailoverOnPartialModules =
          hasMoreMirrors &&
          (anySignedRequiredModuleFailed ||
            failedModuleCount === REMOTE_CONFIG_MODULE_NAMES.length ||
            fetchedModules.length === 0);

        if (shouldFailoverOnPartialModules) {
          if (isBetterPartialAttempt(prepared, bestPartialAttempt)) {
            bestPartialAttempt = prepared;
          }
          lastErrorReason = anySignedRequiredModuleFailed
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
    if (bestPartialAttempt) {
      return commitUpdatedAttempt(bestPartialAttempt, scope, options);
    }
    throw new Error(rollbackReason ?? lastErrorReason ?? "remote_config_refresh_failed");
  } catch (error) {
    lastFailed = true;
    const reason = error instanceof Error ? error.message : String(error);
    if (!isReset()) {
      setRemoteConfigState(
        (prev) => ({
          ...prev,
          refreshing: false,
          lastError: reason,
          providerStatusMessage: options.force ? reason : prev.providerStatusMessage,
        }),
        { metadataOnly: true },
      );
    }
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
  const startAppliedEpoch = appliedSnapshotEpoch;
  const startStoreGen = getRemoteConfigGeneration();
  const startResetEpoch = resetEpoch;

  const scope = resolveRemoteConfigManifestUrls(options);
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
    ...nextState,
    refreshing: prev.refreshing,
    lastError: prev.lastError,
    providerStatusMessage: prev.providerStatusMessage,
  }));
  return evaluated.trust.manifestVerified;
}

/**
 * Triggers a deduplicated unified remote config sync. Failures never lock out
 * subsequent retries (fixing the old `pending ??=` permanent-lockout bug).
 */
export function refreshRemoteConfig(
  options: RefreshRemoteConfigOptions = {},
): Promise<RefreshRemoteConfigResult> {
  if (inFlightRefresh) return inFlightRefresh;
  const controller = new AbortController();
  const externalSignal = options.signal;
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort();
    else externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }
  inFlightAbort = controller;
  const run = runRefresh({ ...options, signal: controller.signal }).finally(() => {
    externalSignal?.removeEventListener("abort", onExternalAbort);
    if (inFlightRefresh === run) {
      inFlightRefresh = null;
      inFlightAbort = null;
    }
  });
  inFlightRefresh = run;
  return run;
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
  inFlightAbort?.abort();
  inFlightAbort = null;
  inFlightRefresh = null;
  lastSuccessAt = 0;
  lastFailed = false;
  resetEpoch += 1;
  appliedSnapshotEpoch += 1;
  clearVerifiedRevisionFloors();
  setRemoteConfigState(buildBundledRemoteConfigState());
}
