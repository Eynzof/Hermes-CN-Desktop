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
  type RemoteConfigChannel,
} from "./identity";
import {
  evaluateLkgCacheForSync,
  parseAndValidateModulePayload,
  reverifyCachedModuleBytes,
  reverifyCarriedOverModuleBytes,
} from "./lkg-verify";
import {
  buildBundledRemoteConfigState,
  buildStateFromLkgCache,
  clearVerifiedRevisionFloors,
  getRemoteConfigGeneration,
  getRemoteConfigState,
  getVerifiedRevisionFloor,
  isRevisionOlderThanInMemoryFloor,
  readCachedManifestRevision,
  recordVerifiedRevisionFloor,
  setRemoteConfigState,
  UNVERIFIED_LKG_TRUST,
  type VerifiedLkgTrust,
} from "./store";
import { verifyManifestWithRust, verifyModuleRawBytes } from "./verify";

export { resolveRemoteConfigChannel, resolveRemoteConfigManifestUrl, type RemoteConfigChannel };

export const DEFAULT_INITIAL_DELAY_MS = 10_000;
export const DEFAULT_POLL_INTERVAL_MS = 30 * 60_000;
export const DEFAULT_POLL_JITTER_MS = 3 * 60_000;
export const RECOVERY_COOLDOWN_MS = 5 * 60_000;

export interface RefreshRemoteConfigOptions {
  force?: boolean;
  channel?: RemoteConfigChannel;
  manifestUrl?: string;
  signal?: AbortSignal;
}

export type RefreshRemoteConfigResult =
  | { status: "disabled" }
  | { status: "not-modified"; revision: string | null; verified: boolean }
  | { status: "updated"; revision: string; verified: boolean; fetchedModules: RemoteConfigModuleName[] }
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
 * Derives the anti-rollback floor EXCLUSIVELY from cryptographically Ed25519-verified
 * manifests for `(channel, manifestUrl)` — NEVER trusting outer `lkg.revision` (R4 P1-1).
 */
async function resolveCachedManifestProvenance(
  sameChannelLkg: RemoteConfigLkgCache | null,
  channel: RemoteConfigChannel,
  manifestUrl: string,
): Promise<{ trustedFloor?: string; acceptedCachedRevision?: string }> {
  let trustedFloor = getVerifiedRevisionFloor(channel, manifestUrl);
  let acceptedCachedRevision: string | undefined;

  if (sameChannelLkg?.manifest) {
    const parsed = RemoteConfigManifestSchema.safeParse(sameChannelLkg.manifest);
    if (parsed.success && parsed.data.channel === channel && parsed.data.minClientSchemaVersion <= 1) {
      const check = await verifyManifestWithRust(parsed.data);
      if (check.action === "accept") {
        acceptedCachedRevision = parsed.data.revision;
        if (check.verified) {
          recordVerifiedRevisionFloor(channel, manifestUrl, parsed.data.revision);
          if (!trustedFloor || compareVersionStamps(parsed.data.revision, trustedFloor) > 0) {
            trustedFloor = parsed.data.revision;
          }
        }
      }
    }
  }

  return { trustedFloor, acceptedCachedRevision };
}

/**
 * Cryptographically re-verifies a cached LKG snapshot against `(channel, manifestUrl)`,
 * Rust Ed25519 signature verification, and exact wire byte hashes of all 6 modules.
 */
export async function verifyLkgCacheTrust(
  lkg: RemoteConfigLkgCache | null,
  expectedChannel: RemoteConfigChannel,
  expectedManifestUrl: string,
): Promise<VerifiedLkgTrust> {
  if (!lkg || !expectedManifestUrl) return UNVERIFIED_LKG_TRUST;
  const evaluated = await evaluateLkgCacheForSync(lkg, expectedChannel, expectedManifestUrl);
  return evaluated.trust;
}

function buildModuleFetchUrl(manifestUrl: string, modulePath: string, sha256: string): string {
  const origin = new URL(manifestUrl).origin;
  return `${origin}${modulePath}?v=${sha256.slice(0, 12)}`;
}

async function runRefresh(
  options: RefreshRemoteConfigOptions,
): Promise<RefreshRemoteConfigResult> {
  const startResetEpoch = resetEpoch;
  const { channel, url: manifestUrl } = resolveRemoteConfigManifestUrl(options);
  if (!manifestUrl) {
    if (resetEpoch === startResetEpoch) {
      appliedSnapshotEpoch += 1;
      setRemoteConfigState(buildBundledRemoteConfigState());
    }
    return { status: "disabled" };
  }

  setRemoteConfigState((prev) => ({ ...prev, refreshing: true, lastError: null }), {
    metadataOnly: true,
  });

  const existingLkg = readRemoteConfigLkgCache();
  const sameChannelLkg =
    existingLkg && existingLkg.channel === channel && existingLkg.manifestUrl === manifestUrl
      ? existingLkg
      : null;

  // R5 P1: If disk cache is older than the in-memory verified floor (e.g. a previous save
  // threw QuotaExceededError leaving older signed cache A on disk), NEVER send A's stale ETag.
  const cachedDiskRev = readCachedManifestRevision(sameChannelLkg, channel);
  const diskCacheStaleAgainstMemory = Boolean(
    sameChannelLkg && isRevisionOlderThanInMemoryFloor(cachedDiskRev, channel, manifestUrl),
  );
  const initialEtag =
    options.force || diskCacheStaleAgainstMemory ? undefined : sameChannelLkg?.etag;

  try {
    let manifestResponse = await fetchExternalConditionalJSON<unknown>(manifestUrl, {
      etag: initialEtag,
      maxBytes: REMOTE_CONFIG_SIZE_LIMITS.manifest,
      signal: options.signal,
    });

    if (resetEpoch !== startResetEpoch) {
      return { status: "error", reason: "aborted_by_reset" };
    }

    const now = Date.now();
    if (manifestResponse.status === 304) {
      // Check whether applying the cached 304 snapshot would roll back behind the in-memory floor.
      let evaluated304 = sameChannelLkg
        ? await evaluateLkgCacheForSync(sameChannelLkg, channel, manifestUrl)
        : null;
      if (resetEpoch !== startResetEpoch) {
        return { status: "error", reason: "aborted_by_reset" };
      }

      const evaluatedRev = evaluated304?.sanitizedLkg.manifest?.revision;
      const stale304AgainstMemory = isRevisionOlderThanInMemoryFloor(
        evaluatedRev,
        channel,
        manifestUrl,
      );

      if (stale304AgainstMemory) {
        // Never publish or write back stale disk cache A; retry unconditionally without If-None-Match.
        manifestResponse = await fetchExternalConditionalJSON<unknown>(manifestUrl, {
          etag: undefined,
          maxBytes: REMOTE_CONFIG_SIZE_LIMITS.manifest,
          signal: options.signal,
        });
        if (resetEpoch !== startResetEpoch) {
          return { status: "error", reason: "aborted_by_reset" };
        }
        if (manifestResponse.status === 304) {
          throw new Error("manifest_revision_rollback");
        }
        evaluated304 = null;
      }

      if (manifestResponse.status === 304) {
        lastSuccessAt = now;
        lastFailed = false;
        if (sameChannelLkg && evaluated304) {
          if (evaluated304.verifiedManifestRevision) {
            recordVerifiedRevisionFloor(channel, manifestUrl, evaluated304.verifiedManifestRevision);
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
          const hydrated = buildStateFromLkgCache(updatedLkg, evaluated304.trust, {
            channel,
            url: manifestUrl,
          });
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
          };
        }
        setRemoteConfigState(
          (prev) => ({ ...prev, refreshing: false, lastFetchedAt: now }),
          { metadataOnly: true },
        );
        return {
          status: "not-modified",
          revision: getRemoteConfigState().revision,
          verified: getRemoteConfigState().manifestVerified,
        };
      }
    }

    const parsedManifest = RemoteConfigManifestSchema.safeParse(manifestResponse.data);
    if (!parsedManifest.success) {
      throw new Error("invalid_manifest_schema");
    }
    const manifest: RemoteConfigManifest = parsedManifest.data;
    if (manifest.minClientSchemaVersion > 1) {
      throw new Error("unsupported_client_schema_version");
    }
    if (manifest.channel !== channel) {
      throw new Error(`manifest_channel_mismatch:${manifest.channel}`);
    }

    const verification = await verifyManifestWithRust(manifest);
    if (verification.action === "reject") {
      throw new Error(`manifest_signature_rejected:${verification.reason}`);
    }
    const manifestVerified = verification.verified;

    // R4 P1-1: Anti-rollback floor MUST come exclusively from a cryptographically verified
    // manifest for this `(channel, manifestUrl)` — NEVER from untrusted outer `cache.revision`.
    const { trustedFloor, acceptedCachedRevision } = await resolveCachedManifestProvenance(
      sameChannelLkg,
      channel,
      manifestUrl,
    );
    if (trustedFloor && compareVersionStamps(manifest.revision, trustedFloor) < 0) {
      throw new Error("manifest_revision_rollback");
    }
    if (manifestVerified) {
      recordVerifiedRevisionFloor(channel, manifestUrl, manifest.revision);
    }

    const nextModules: Partial<Record<RemoteConfigModuleName, CachedRemoteModuleEntry>> = {};
    const fetchedModules: RemoteConfigModuleName[] = [];
    const verifiedModules = new Set<RemoteConfigModuleName>();
    const verifiedData: Partial<Record<RemoteConfigModuleName, unknown>> = {};
    let anyModuleFailed = false;
    let providersFailed = false;
    let providersUpdated = false;
    let providersRolledBack = false;

    const carryOverPriorModule = async (name: RemoteConfigModuleName) => {
      const prevMod = sameChannelLkg?.modules[name];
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
      const modMeta = manifest.modules[name];
      const cachedMod = sameChannelLkg?.modules[name];

      const reverifiedCache = await reverifyCachedModuleBytes(
        name,
        cachedMod,
        modMeta,
        manifestVerified,
      );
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

      const modUrl = buildModuleFetchUrl(manifestUrl, modMeta.path, modMeta.sha256);
      try {
        const modRes = await fetchExternalConditionalJSON<unknown>(modUrl, {
          maxBytes: REMOTE_CONFIG_SIZE_LIMITS[name],
          signal: options.signal,
          verifyRaw: async (rawBytes, rawSha256Hint) => {
            const check = await verifyModuleRawBytes(rawBytes, modMeta, rawSha256Hint);
            if (!check.ok) {
              throw new Error(`module_${name}_integrity_failed:${check.reason}`);
            }
          },
        });
        if (modRes.status !== 200) {
          anyModuleFailed = true;
          if (name === "providers") providersFailed = true;
          await carryOverPriorModule(name);
          continue;
        }
        const validated = await parseAndValidateModulePayload(name, modRes.data, manifestVerified);
        if (validated === null) {
          anyModuleFailed = true;
          if (name === "providers") providersFailed = true;
          await carryOverPriorModule(name);
          continue;
        }
        nextModules[name] = {
          sha256: modMeta.sha256,
          version: modMeta.version,
          bytes: modMeta.bytes,
          rawBase64: modRes.rawBase64,
          verifiedSha256: modMeta.sha256,
          verifiedBytes: modMeta.bytes,
          sourceManifestRevision: manifest.revision,
          verified: manifestVerified,
          data: validated,
        };
        if (manifestVerified) {
          verifiedModules.add(name);
          verifiedData[name] = validated;
        }
        fetchedModules.push(name);
        if (name === "providers") {
          providersUpdated = true;
          const v2 = RemoteProvidersV2Schema.safeParse(validated);
          if (
            v2.success &&
            !isRemoteNotOlderThanBundled(v2.data.version, BUILTIN_PROVIDER_CATALOG_VERSION)
          ) {
            providersRolledBack = true;
          }
        }
      } catch {
        anyModuleFailed = true;
        if (name === "providers") providersFailed = true;
        await carryOverPriorModule(name);
      }
    }

    if (resetEpoch !== startResetEpoch) {
      return { status: "error", reason: "aborted_by_reset" };
    }

    const effectiveManifestVerified =
      manifestVerified &&
      !anyModuleFailed &&
      verifiedModules.size === REMOTE_CONFIG_MODULE_NAMES.length;

    for (const name of REMOTE_CONFIG_MODULE_NAMES) {
      if (nextModules[name]) {
        nextModules[name] = {
          ...nextModules[name]!,
          verified: effectiveManifestVerified,
        };
      }
    }

    const effectiveTrust: VerifiedLkgTrust = effectiveManifestVerified
      ? { manifestVerified: true, verifiedModules, verifiedData }
      : UNVERIFIED_LKG_TRUST;

    const nextLkg: RemoteConfigLkgCache = {
      schemaVersion: 1,
      channel,
      manifestUrl,
      etag: anyModuleFailed ? undefined : manifestResponse.etag,
      fetchedAt: now,
      revision: manifest.revision,
      manifest,
      manifestVerified: effectiveManifestVerified,
      modules: nextModules,
    };
    writeRemoteConfigLkgCache(nextLkg);
    appliedSnapshotEpoch += 1;

    const nextState = buildStateFromLkgCache(nextLkg, effectiveTrust, {
      channel,
      url: manifestUrl,
    });
    lastSuccessAt = now;
    lastFailed = anyModuleFailed;

    let providerStatusMessage = nextState.providerStatusMessage;
    if (options.force) {
      if (providersFailed) {
        providerStatusMessage = "远程服务商预设刷新失败，已保留当前可用预设";
      } else if (providersUpdated && providersRolledBack) {
        providerStatusMessage = `当前内置服务商预设已是更新版本（${nextState.providers.version}）`;
      } else if (providersUpdated) {
        providerStatusMessage = `服务商预设已更新到 ${nextState.providers.version}`;
      } else if (anyModuleFailed) {
        providerStatusMessage = "部分远程配置刷新失败，服务商预设保持当前版本";
      } else {
        providerStatusMessage = `服务商预设已是最新（${nextState.providers.version}）`;
      }
    }

    setRemoteConfigState({
      ...nextState,
      refreshing: false,
      lastError: anyModuleFailed ? "部分远程配置模块拉取失败，已保留可用缓存" : null,
      providerStatusMessage,
    });

    return {
      status: "updated",
      revision: manifest.revision,
      verified: effectiveManifestVerified,
      fetchedModules,
    };
  } catch (error) {
    lastFailed = true;
    const reason = error instanceof Error ? error.message : String(error);
    if (resetEpoch === startResetEpoch) {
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
 *
 * Monotonic generation barrier: if a live refresh or newer store write commits while
 * verification is in flight, this stale hydration returns immediately BEFORE building
 * state, writing the store, or registering any telemetry provider IDs.
 */
export async function hydrateVerifiedRemoteConfigFromLkg(
  options?: { channel?: RemoteConfigChannel; manifestUrl?: string },
): Promise<boolean> {
  const startAppliedEpoch = appliedSnapshotEpoch;
  const startStoreGen = getRemoteConfigGeneration();
  const startResetEpoch = resetEpoch;

  const { channel, url: manifestUrl } = resolveRemoteConfigManifestUrl(options);
  if (!manifestUrl) {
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
  if (!lkg || lkg.channel !== channel || lkg.manifestUrl !== manifestUrl) {
    return false;
  }

  // R5 P1: Never hydrate a stale disk cache behind this process's verified in-memory floor
  // (e.g. remount after exiting Demo Mode following a QuotaExceededError on saving a newer revision).
  const cachedRevBeforeVerify = readCachedManifestRevision(lkg, channel);
  if (isRevisionOlderThanInMemoryFloor(cachedRevBeforeVerify, channel, manifestUrl)) {
    return false;
  }

  const evaluated = await evaluateLkgCacheForSync(lkg, channel, manifestUrl);

  // Strict stale-hydration barrier: discard BEFORE buildStateFromLkgCache, store write,
  // disk write, or telemetry registration if ANY newer snapshot was committed while awaiting,
  // OR if the evaluated cache revision is older than the in-memory verified floor.
  if (
    appliedSnapshotEpoch !== startAppliedEpoch ||
    getRemoteConfigGeneration() !== startStoreGen ||
    resetEpoch !== startResetEpoch ||
    isRevisionOlderThanInMemoryFloor(
      evaluated.sanitizedLkg.manifest?.revision,
      channel,
      manifestUrl,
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
    recordVerifiedRevisionFloor(channel, manifestUrl, evaluated.verifiedManifestRevision);
  }
  if (evaluated.mutatedCache) {
    writeRemoteConfigLkgCache(evaluated.sanitizedLkg);
  }
  appliedSnapshotEpoch += 1;
  const nextState = buildStateFromLkgCache(evaluated.sanitizedLkg, evaluated.trust, {
    channel,
    url: manifestUrl,
  });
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

    const { url } = resolveRemoteConfigManifestUrl();
    let unsubVisibility = () => {};
    const onOnline = () => maybeRecover("online");

    if (url) {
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
