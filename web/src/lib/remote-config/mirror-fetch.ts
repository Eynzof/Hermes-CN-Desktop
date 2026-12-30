import {
  REMOTE_CONFIG_SIZE_LIMITS,
  RemoteConfigManifestSchema,
  type RemoteConfigManifestModule,
  type RemoteConfigModuleName,
} from "@hermes/protocol";
import { fetchExternalConditionalJSON } from "@/lib/transport";
import {
  compareVersionStamps,
  type RemoteConfigLkgCache,
} from "./cache";
import type { RemoteConfigChannel } from "./identity";
import { parseAndValidateModulePayload } from "./lkg-verify";
import {
  getVerifiedRevisionFloor,
  recordVerifiedRevisionFloor,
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
  anyModuleFailed: boolean;
  anySignedRequiredModuleFailed: boolean;
  failedModuleCount: number;
  providersFailed: boolean;
  providersUpdated: boolean;
  providersRolledBack: boolean;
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
    return await work(controller.signal);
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
 * Derives the anti-rollback floor EXCLUSIVELY from cryptographically Ed25519-verified
 * manifests for `(channel, scopeUrls)` — NEVER trusting outer `lkg.revision` (R4 P1-1).
 * Official mirrors for a channel share one floor so failover to a lagging mirror can
 * never roll back below a verified revision received from another official mirror.
 */
export async function resolveCachedManifestProvenance(
  sameScopeLkg: RemoteConfigLkgCache | null,
  channel: RemoteConfigChannel,
  scopeUrls: readonly string[],
): Promise<{ trustedFloor?: string; acceptedCachedRevision?: string }> {
  let trustedFloor = getVerifiedRevisionFloor(channel, scopeUrls);
  let acceptedCachedRevision: string | undefined;

  if (sameScopeLkg?.manifest) {
    const parsed = RemoteConfigManifestSchema.safeParse(sameScopeLkg.manifest);
    if (parsed.success && parsed.data.channel === channel && parsed.data.minClientSchemaVersion <= 1) {
      const check = await verifyManifestWithRust(parsed.data);
      if (check.action === "accept") {
        acceptedCachedRevision = parsed.data.revision;
        if (check.verified) {
          recordVerifiedRevisionFloor(channel, scopeUrls, parsed.data.revision);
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
 * Fetches a single remote-config module across ordered mirror origins while enforcing
 * exact raw-byte length + SHA-256 verification against the already-verified manifest.
 * Because SHA-256 pins the exact wire payload, falling back to another mirror origin
 * for a failed/tampered/timed-out module is 100% cryptographically safe.
 */
export async function fetchModuleWithMirrorFallback(params: {
  name: RemoteConfigModuleName;
  modMeta: RemoteConfigManifestModule;
  manifestVerified: boolean;
  manifestMirrorOrder: readonly string[];
  mirrorTimeoutMs?: number;
  signal?: AbortSignal;
  isReset: () => boolean;
}): Promise<
  | { status: "ok"; data: unknown; rawBase64: string }
  | { status: "aborted_by_reset" }
  | { status: "aborted_by_signal" }
  | { status: "failed" }
> {
  const { name, modMeta, manifestVerified, manifestMirrorOrder, mirrorTimeoutMs, signal, isReset } =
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
          maxBytes: REMOTE_CONFIG_SIZE_LIMITS[name],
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
      const validated = await parseAndValidateModulePayload(name, modRes.data, manifestVerified);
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

export function isBetterPartialAttempt(
  candidate: PreparedUpdatedAttempt,
  currentBest: PreparedUpdatedAttempt | null,
): boolean {
  if (!currentBest) return true;
  const revDiff = compareVersionStamps(candidate.revision, currentBest.revision);
  if (revDiff !== 0) return revDiff > 0;
  if (candidate.anySignedRequiredModuleFailed !== currentBest.anySignedRequiredModuleFailed) {
    return !candidate.anySignedRequiredModuleFailed;
  }
  return candidate.verifiedModuleCount > currentBest.verifiedModuleCount;
}
