import {
  REMOTE_CONFIG_MODULE_NAMES,
  REMOTE_CONFIG_SIZE_LIMITS,
  RemoteConfigManifestSchema,
  RemoteProvidersV2Schema,
  type RemoteConfigManifest,
  type RemoteConfigManifestModule,
  type RemoteConfigExtensionName,
  type RemoteConfigModuleName,
} from "@hermes/protocol";
import { BUILTIN_PROVIDER_CATALOG_VERSION } from "@/lib/provider-catalog";
import { fetchExternalConditionalJSON } from "@/lib/transport";
import {
  compareVersionStamps,
  isRemoteNotOlderThanBundled,
  type CachedRemoteModuleEntry,
  type RemoteConfigLkgCache,
} from "./cache";
import type { RemoteConfigChannel, RemoteConfigManifestScope } from "./identity";
import {
  parseAndValidateModulePayload,
  reverifyCachedModuleBytes,
  reverifyCarriedOverModuleBytes,
} from "./lkg-verify";
import {
  getVerifiedRevisionFloor,
  UNVERIFIED_LKG_TRUST,
  type RemoteConfigState,
  type VerifiedLkgTrust,
} from "./store";
import { verifyManifestWithRust, verifyModuleRawBytes } from "./verify";

export const DEFAULT_PRIMARY_MIRROR_TIMEOUT_MS = 8_000;
export const DEFAULT_FINAL_MIRROR_TIMEOUT_MS = 15_000;

export interface PreparedUpdatedAttempt {
  manifestUrl: string;
  revision: string;
  now: number;
  nextLkg: RemoteConfigLkgCache;
  effectiveTrust: VerifiedLkgTrust;
  effectiveManifestVerified: boolean;
  fetchedModules: RemoteConfigModuleName[];
  verifiedModuleCount: number;
  /** Number of modules (reused from cache or freshly fetched) valid for this manifest. */
  usableModuleCount: number;
  anyModuleFailed: boolean;
  anySignedRequiredModuleFailed: boolean;
  failedModuleCount: number;
  providersFailed: boolean;
  providersUpdated: boolean;
  providersRolledBack: boolean;
}

/**
 * Exact ordered scope key used to deduplicate in-flight refreshes (P2-3):
 * only refreshes with identical `channel`, override mode, and ordered `urls` share one run.
 */
export function orderedRefreshScopeKey(scope: RemoteConfigManifestScope): string {
  return `${scope.channel}\0${scope.isExplicitOverride ? "1" : "0"}\0${scope.urls.join("\0")}`;
}

export function resolveForcedProviderStatusMessage(
  attempt: Pick<
    PreparedUpdatedAttempt,
    "providersFailed" | "providersUpdated" | "providersRolledBack" | "anyModuleFailed"
  >,
  nextState: Pick<RemoteConfigState, "providers" | "providerStatusMessage">,
  force: boolean | undefined,
): string {
  if (!force) return nextState.providerStatusMessage;
  if (attempt.providersFailed) {
    return "远程服务商预设刷新失败，已保留当前可用预设";
  }
  if (attempt.providersUpdated && attempt.providersRolledBack) {
    return `当前内置服务商预设已是更新版本（${nextState.providers.version}）`;
  }
  if (attempt.providersUpdated) {
    return `服务商预设已更新到 ${nextState.providers.version}`;
  }
  if (attempt.anyModuleFailed) {
    return "部分远程配置刷新失败，服务商预设保持当前版本";
  }
  return `服务商预设已是最新（${nextState.providers.version}）`;
}

export function abortError(): DOMException | Error {
  if (typeof DOMException !== "undefined") {
    return new DOMException("操作已取消。", "AbortError");
  }
  const error = new Error("操作已取消。");
  error.name = "AbortError";
  return error;
}

export function mirrorTimeoutError(url: string, timeoutMs: number): Error {
  const err = new Error(`remote_config_mirror_timeout:${url}:${timeoutMs}ms`);
  err.name = "TimeoutError";
  return err;
}

export function resolveAttemptTimeoutMs(
  mirrorTimeoutMs: number | undefined,
  hasMoreMirrors: boolean,
): number {
  if (
    typeof mirrorTimeoutMs === "number" &&
    Number.isFinite(mirrorTimeoutMs) &&
    mirrorTimeoutMs > 0
  ) {
    return mirrorTimeoutMs;
  }
  return hasMoreMirrors ? DEFAULT_PRIMARY_MIRROR_TIMEOUT_MS : DEFAULT_FINAL_MIRROR_TIMEOUT_MS;
}

/**
 * Wraps a per-mirror network call with a bounded timeout while preserving instant
 * cancellation from the caller's `parentSignal`. Distinguishes caller abort from
 * mirror timeout so failover activates promptly on a hung primary without continuing
 * after an explicit caller abort.
 */
export async function withMirrorAttemptSignal<T>(
  parentSignal: AbortSignal | undefined,
  timeoutMs: number,
  url: string,
  work: (attemptSignal: AbortSignal) => Promise<T>,
): Promise<T> {
  if (parentSignal?.aborted) {
    throw abortError();
  }
  const controller = new AbortController();
  let timedOut = false;
  const onParentAbort = () => controller.abort(parentSignal?.reason);
  parentSignal?.addEventListener("abort", onParentAbort, { once: true });
  let timer: ReturnType<typeof setTimeout> | null = null;
  if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
    timer = setTimeout(() => {
      if (controller.signal.aborted) return;
      timedOut = true;
      controller.abort(mirrorTimeoutError(url, timeoutMs));
    }, timeoutMs);
  }
  try {
    const result = await work(controller.signal);
    if (controller.signal.aborted) throw abortError();
    return result;
  } catch (error) {
    if (parentSignal?.aborted) {
      throw abortError();
    }
    if (timedOut) {
      throw mirrorTimeoutError(url, timeoutMs);
    }
    throw error;
  } finally {
    if (timer !== null) clearTimeout(timer);
    parentSignal?.removeEventListener("abort", onParentAbort);
  }
}

export function buildModuleFetchUrl(
  manifestUrl: string,
  modulePath: string,
  sha256: string,
): string {
  const origin = new URL(manifestUrl).origin;
  return `${origin}${modulePath}?v=${sha256.slice(0, 12)}`;
}

/**
 * Purely derives cached manifest provenance for `(channel, scopeUrls)` without mutating
 * the global floor map (P2-5: caller commits `verifiedCachedRevision` only after checking
 * `resetEpoch` and `signal.aborted` so a reset can never be undone by an in-flight verify).
 */
export async function resolveCachedManifestProvenance(
  sameScopeLkg: RemoteConfigLkgCache | null,
  channel: RemoteConfigChannel,
  scopeUrls: readonly string[],
): Promise<{
  trustedFloor?: string;
  verifiedCachedRevision?: string;
  acceptedCachedRevision?: string;
}> {
  let trustedFloor = getVerifiedRevisionFloor(channel, scopeUrls);
  let verifiedCachedRevision: string | undefined;
  let acceptedCachedRevision: string | undefined;

  if (sameScopeLkg?.manifest) {
    const parsed = RemoteConfigManifestSchema.safeParse(sameScopeLkg.manifest);
    if (parsed.success && parsed.data.channel === channel && parsed.data.minClientSchemaVersion <= 1) {
      const check = await verifyManifestWithRust(parsed.data);
      if (check.action === "accept") {
        acceptedCachedRevision = parsed.data.revision;
        if (check.verified) {
          verifiedCachedRevision = parsed.data.revision;
          if (!trustedFloor || compareVersionStamps(parsed.data.revision, trustedFloor) > 0) {
            trustedFloor = parsed.data.revision;
          }
        }
      }
    }
  }

  return { trustedFloor, verifiedCachedRevision, acceptedCachedRevision };
}

/**
 * Fetches a single remote-config module across ordered mirror origins while enforcing
 * exact raw-byte length + SHA-256 verification against the already-verified manifest.
 * Because SHA-256 pins the exact wire payload, falling back to another mirror origin
 * for a failed/tampered/timed-out module is 100% cryptographically safe.
 */
export async function fetchModuleWithMirrorFallback<T>(params: {
  name: RemoteConfigModuleName | RemoteConfigExtensionName;
  modMeta: Pick<RemoteConfigManifestModule, "path" | "sha256" | "bytes">;
  maxBytes: number;
  parse: (data: unknown) => T | null | Promise<T | null>;
  manifestMirrorOrder: readonly string[];
  mirrorTimeoutMs?: number;
  signal?: AbortSignal;
  isReset: () => boolean;
}): Promise<
  | { status: "ok"; data: T; rawBase64: string }
  | { status: "aborted_by_reset" }
  | { status: "aborted_by_signal" }
  | { status: "failed" }
> {
  const { name, modMeta, maxBytes, parse, manifestMirrorOrder, mirrorTimeoutMs, signal, isReset } =
    params;

  for (let i = 0; i < manifestMirrorOrder.length; i += 1) {
    if (isReset()) return { status: "aborted_by_reset" };
    if (signal?.aborted) return { status: "aborted_by_signal" };

    const mirrorUrl = manifestMirrorOrder[i]!;
    const modUrl = buildModuleFetchUrl(mirrorUrl, modMeta.path, modMeta.sha256);
    const timeoutMs = resolveAttemptTimeoutMs(mirrorTimeoutMs, i < manifestMirrorOrder.length - 1);

    try {
      const modRes = await withMirrorAttemptSignal(signal, timeoutMs, modUrl, (attemptSignal) =>
        fetchExternalConditionalJSON<unknown>(modUrl, {
          maxBytes,
          signal: attemptSignal,
          verifyRaw: async (rawBytes, rawSha256Hint) => {
            const check = await verifyModuleRawBytes(rawBytes, modMeta, rawSha256Hint);
            if (!check.ok) {
              throw new Error(`module_${name}_integrity_failed:${check.reason}`);
            }
          },
        }),
      );
      if (isReset()) return { status: "aborted_by_reset" };
      if (signal?.aborted) return { status: "aborted_by_signal" };
      if (modRes.status !== 200) continue;

      // SHA-256 + byte length already matched exact manifest digest; schema failure cannot be
      // repaired by fetching identical bytes from another mirror.
      const validated = await parse(modRes.data);
      if (isReset()) return { status: "aborted_by_reset" };
      if (signal?.aborted) return { status: "aborted_by_signal" };
      if (validated === null) return { status: "failed" };

      return { status: "ok", data: validated, rawBase64: modRes.rawBase64 };
    } catch {
      if (isReset()) return { status: "aborted_by_reset" };
      if (signal?.aborted) return { status: "aborted_by_signal" };
      // Try next mirror origin for this module.
    }
  }

  return { status: "failed" };
}

/**
 * Fetches or cache-reuses all 6 modules for an already-validated manifest, falling back
 * per-module across `candidateUrls` and carrying over verified prior modules on partial error.
 */
export async function prepareUpdatedAttemptForManifest(params: {
  channel: RemoteConfigChannel;
  candidateUrl: string;
  candidateUrls: readonly string[];
  manifest: RemoteConfigManifest;
  manifestVerified: boolean;
  manifestEtag?: string;
  now: number;
  sameScopeLkg: RemoteConfigLkgCache | null;
  acceptedCachedRevision?: string;
  mirrorTimeoutMs?: number;
  signal?: AbortSignal;
  isReset: () => boolean;
}): Promise<
  | { status: "ok"; prepared: PreparedUpdatedAttempt }
  | { status: "aborted_by_reset" }
  | { status: "aborted_by_signal" }
> {
  const {
    channel,
    candidateUrl,
    candidateUrls,
    manifest,
    manifestVerified,
    manifestEtag,
    now,
    sameScopeLkg,
    acceptedCachedRevision,
    mirrorTimeoutMs,
    signal,
    isReset,
  } = params;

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

  const moduleMirrorOrder = [candidateUrl, ...candidateUrls.filter((u) => u !== candidateUrl)];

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
    if (isReset()) return { status: "aborted_by_reset" };
    if (signal?.aborted) return { status: "aborted_by_signal" };

    const modMeta = manifest.modules[name];
    const cachedMod = sameScopeLkg?.modules[name];

    const reverifiedCache = await reverifyCachedModuleBytes(
      name,
      cachedMod,
      modMeta,
      manifestVerified,
    );
    if (isReset()) return { status: "aborted_by_reset" };
    if (signal?.aborted) return { status: "aborted_by_signal" };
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
      maxBytes: REMOTE_CONFIG_SIZE_LIMITS[name],
      parse: (data) => parseAndValidateModulePayload(name, data, manifestVerified),
      manifestMirrorOrder: moduleMirrorOrder,
      mirrorTimeoutMs,
      signal,
      isReset,
    });
    if (isReset() || modFetch.status === "aborted_by_reset") return { status: "aborted_by_reset" };
    if (signal?.aborted || modFetch.status === "aborted_by_signal") return { status: "aborted_by_signal" };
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

  if (isReset()) return { status: "aborted_by_reset" };
  if (signal?.aborted) return { status: "aborted_by_signal" };

  const usableModuleCount = REMOTE_CONFIG_MODULE_NAMES.length - failedModuleCount;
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
    etag: anyModuleFailed ? undefined : manifestEtag,
    fetchedAt: now,
    revision: manifest.revision,
    manifest,
    manifestVerified: effectiveManifestVerified,
    modules: nextModules,
  };

  return {
    status: "ok",
    prepared: {
      manifestUrl: candidateUrl,
      revision: manifest.revision,
      now,
      nextLkg,
      effectiveTrust,
      effectiveManifestVerified,
      fetchedModules,
      verifiedModuleCount: verifiedModules.size,
      usableModuleCount,
      anyModuleFailed,
      anySignedRequiredModuleFailed,
      failedModuleCount,
      providersFailed,
      providersUpdated,
      providersRolledBack,
    },
  };
}

export function isBetterPartialAttempt(
  candidate: PreparedUpdatedAttempt,
  currentBest: PreparedUpdatedAttempt | null,
): boolean {
  // P2-2: Never accept a 0-usable-module partial attempt.
  if (candidate.usableModuleCount <= 0) return false;
  if (!currentBest) return true;
  const revDiff = compareVersionStamps(candidate.revision, currentBest.revision);
  if (revDiff !== 0) return revDiff > 0;
  if (candidate.anySignedRequiredModuleFailed !== currentBest.anySignedRequiredModuleFailed) {
    return !candidate.anySignedRequiredModuleFailed;
  }
  if (candidate.usableModuleCount !== currentBest.usableModuleCount) {
    return candidate.usableModuleCount > currentBest.usableModuleCount;
  }
  return candidate.verifiedModuleCount > currentBest.verifiedModuleCount;
}
