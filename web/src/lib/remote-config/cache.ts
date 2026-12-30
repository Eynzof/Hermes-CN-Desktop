import type {
  RemoteConfigExtensionName,
  RemoteConfigExtensionsManifest,
  RemoteConfigManifest,
  RemoteConfigModuleName,
} from "@hermes/protocol";

export const REMOTE_CONFIG_CACHE_STORAGE_KEY = "hermes.remote-config.lkg.v1";

export interface CachedRemoteModuleEntry {
  sha256: string;
  version: string;
  bytes: number;
  /** Exact wire bytes in base64 so cache hits & 304/startup hydration can re-verify SHA-256. */
  rawBase64?: string;
  /** Verified wire digest recorded when this module was originally fetched (preserved across 503 fallback). */
  verifiedSha256?: string;
  verifiedBytes?: number;
  /** Manifest revision under which this module was originally fetched & verified. */
  sourceManifestRevision?: string;
  verified: boolean;
  data: unknown;
}

export interface RemoteConfigLkgCache {
  schemaVersion: 1;
  channel: "stable" | "canary";
  manifestUrl: string;
  etag?: string;
  fetchedAt: number;
  revision?: string;
  manifest?: RemoteConfigManifest;
  manifestVerified: boolean;
  modules: Partial<Record<RemoteConfigModuleName, CachedRemoteModuleEntry>>;
}

function safeStorage(): Storage | undefined {
  try {
    return typeof globalThis !== "undefined" ? globalThis.localStorage : undefined;
  } catch {
    return undefined;
  }
}

const DOTTED_REVISION_RE = /^\d+(?:\.\d+)+$/;
const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

function parseComparableDateMs(stamp: string): number | null {
  if (DATE_ONLY_RE.test(stamp)) {
    const ms = Date.parse(`${stamp}T00:00:00Z`);
    return Number.isNaN(ms) ? null : ms;
  }
  const ms = Date.parse(stamp);
  return Number.isNaN(ms) ? null : ms;
}

/**
 * Compares two revision or ISO date/timestamp stamps.
 * Returns `< 0` if `a` is older than `b`, `0` if equal, `> 0` if `a` is newer.
 */
export function compareVersionStamps(a: string | undefined, b: string | undefined): number {
  const sa = a?.trim() ?? "";
  const sb = b?.trim() ?? "";
  if (sa === sb) return 0;
  if (!sa) return -1;
  if (!sb) return 1;

  if (DOTTED_REVISION_RE.test(sa) && DOTTED_REVISION_RE.test(sb)) {
    const pa = sa.split(".").map(Number);
    const pb = sb.split(".").map(Number);
    const len = Math.max(pa.length, pb.length);
    for (let i = 0; i < len; i += 1) {
      const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
      if (diff !== 0) return diff;
    }
    return 0;
  }

  const da = parseComparableDateMs(sa);
  const db = parseComparableDateMs(sb);
  if (da !== null && db !== null) {
    if (da !== db) return da < db ? -1 : 1;
    return 0;
  }

  return sa.localeCompare(sb, "en", { numeric: true });
}

/**
 * Anti-rollback guard: ensures a stale cached or remote payload never overwrites
 * a newer snapshot bundled into an upgraded Desktop release.
 */
export function isRemoteNotOlderThanBundled(
  remoteStamp: string | undefined,
  bundledStamp: string | undefined,
): boolean {
  if (!bundledStamp?.trim()) return true;
  if (!remoteStamp?.trim()) return false;
  return compareVersionStamps(remoteStamp, bundledStamp) >= 0;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function readRemoteConfigLkgCache(
  storage: Pick<Storage, "getItem"> | undefined = safeStorage(),
): RemoteConfigLkgCache | null {
  try {
    const raw = storage?.getItem(REMOTE_CONFIG_CACHE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!isPlainObject(parsed) || parsed.schemaVersion !== 1) return null;
    const channel = parsed.channel === "canary" ? "canary" : "stable";
    const manifestUrl = typeof parsed.manifestUrl === "string" ? parsed.manifestUrl : "";
    const fetchedAt =
      typeof parsed.fetchedAt === "number" && Number.isFinite(parsed.fetchedAt)
        ? parsed.fetchedAt
        : 0;
    const etag = typeof parsed.etag === "string" && parsed.etag.trim() ? parsed.etag.trim() : undefined;
    const revision =
      typeof parsed.revision === "string" && parsed.revision.trim()
        ? parsed.revision.trim()
        : undefined;
    const manifestVerified = parsed.manifestVerified === true;
    const modules: Partial<Record<RemoteConfigModuleName, CachedRemoteModuleEntry>> = {};
    if (isPlainObject(parsed.modules)) {
      for (const name of [
        "about",
        "announcements",
        "changelog",
        "community",
        "providers",
        "recommendations",
      ] as const) {
        const entry = parsed.modules[name];
        if (!isPlainObject(entry)) continue;
        if (
          typeof entry.sha256 === "string" &&
          typeof entry.version === "string" &&
          typeof entry.bytes === "number" &&
          Number.isFinite(entry.bytes)
        ) {
          modules[name] = {
            sha256: entry.sha256,
            version: entry.version,
            bytes: entry.bytes,
            ...(typeof entry.rawBase64 === "string" && entry.rawBase64.length > 0
              ? { rawBase64: entry.rawBase64 }
              : {}),
            ...(typeof entry.verifiedSha256 === "string" && entry.verifiedSha256.length > 0
              ? { verifiedSha256: entry.verifiedSha256 }
              : {}),
            ...(typeof entry.verifiedBytes === "number" && Number.isFinite(entry.verifiedBytes)
              ? { verifiedBytes: entry.verifiedBytes }
              : {}),
            ...(typeof entry.sourceManifestRevision === "string" &&
            entry.sourceManifestRevision.trim().length > 0
              ? { sourceManifestRevision: entry.sourceManifestRevision.trim() }
              : {}),
            verified: entry.verified === true,
            data: entry.data,
          };
        }
      }
    }

    return {
      schemaVersion: 1,
      channel,
      manifestUrl,
      etag,
      fetchedAt,
      revision,
      manifest: isPlainObject(parsed.manifest) ? (parsed.manifest as RemoteConfigManifest) : undefined,
      manifestVerified,
      modules,
    };
  } catch {
    return null;
  }
}

export function writeRemoteConfigLkgCache(
  cache: RemoteConfigLkgCache,
  storage: Pick<Storage, "setItem"> | undefined = safeStorage(),
): boolean {
  try {
    if (!storage) return false;
    storage.setItem(REMOTE_CONFIG_CACHE_STORAGE_KEY, JSON.stringify(cache));
    return true;
  } catch {
    // Ignore storage quota or serialization errors; caller preserves in-memory floor.
    return false;
  }
}

export function clearRemoteConfigLkgCache(
  storage: Pick<Storage, "removeItem"> | undefined = safeStorage(),
): void {
  try {
    storage?.removeItem(REMOTE_CONFIG_CACHE_STORAGE_KEY);
    storage?.removeItem(extensionsStorageKey("stable"));
    storage?.removeItem(extensionsStorageKey("canary"));
  } catch {
    // Ignore storage errors.
  }
}

function sameCacheEntry(a: unknown, b: unknown): boolean {
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    // A malformed, deeply nested localStorage value is never a match.
    return false;
  }
}

/** Never clear a newer entry's validator after an async check of an older one. */
export function replaceMatchingLkg(expected: RemoteConfigLkgCache, next: RemoteConfigLkgCache): void {
  const live = readRemoteConfigLkgCache();
  if (live && sameCacheEntry(live, expected)) writeRemoteConfigLkgCache(next);
}

// Extension trust is never serialized. Only store the signed manifest and raw
// module bytes so all data consumed on cold start must pass the online checks.
export interface ExtensionsLkg {
  schemaVersion: 1;
  scopeKey: string;
  manifestUrl: string;
  manifest: RemoteConfigExtensionsManifest;
  etag?: string;
  modules: Partial<Record<RemoteConfigExtensionName, string>>;
}

function extensionsStorageKey(channel: "stable" | "canary"): string {
  return `hermes.remote-config.extensions.lkg.v1.${channel}`;
}

export function readExtensionsLkg(channel: "stable" | "canary"): ExtensionsLkg | null {
  try {
    const raw = safeStorage()?.getItem(extensionsStorageKey(channel));
    if (!raw) return null;
    const entry = JSON.parse(raw);
    if (!isPlainObject(entry) || entry.schemaVersion !== 1 ||
      typeof entry.scopeKey !== "string" || typeof entry.manifestUrl !== "string") return null;
    return {
      schemaVersion: 1,
      scopeKey: entry.scopeKey,
      manifestUrl: entry.manifestUrl,
      manifest: entry.manifest as RemoteConfigExtensionsManifest,
      etag: typeof entry.etag === "string" ? entry.etag : undefined,
      modules: isPlainObject(entry.modules) ? entry.modules : {},
    };
  } catch {
    return null;
  }
}

export function writeExtensionsLkg(channel: "stable" | "canary", cache: ExtensionsLkg): void {
  try {
    safeStorage()?.setItem(extensionsStorageKey(channel), JSON.stringify(cache));
  } catch {
    // A storage quota failure must not lower the live verified revision floor.
  }
}

export function matchesStoredExtensions(channel: "stable" | "canary", cache: ExtensionsLkg): boolean {
  return sameCacheEntry(readExtensionsLkg(channel), cache);
}

export function clearMatchingExtensionsEtag(channel: "stable" | "canary", cache: ExtensionsLkg): void {
  if (cache.etag && matchesStoredExtensions(channel, cache)) {
    writeExtensionsLkg(channel, { ...cache, etag: undefined });
  }
}
