import { atom } from "jotai";
import {
  RemoteConfigManifestSchema,
  RemoteProvidersV2Schema,
  RemoteRecommendationsFeedSchema,
  parseRemoteAnnouncementsFeed,
  type RemoteConfigModuleName,
  type RemoteErrorHints,
  type RemoteMcpDirectory,
  type RemoteRecommendationsFeed,
} from "@hermes/protocol";
import {
  BUNDLED_ABOUT_CONFIG,
  parseAboutConfig,
  sanitizeHttpsUrl,
  type AboutConfig,
} from "@/lib/about-config";
import {
  EMPTY_ANNOUNCEMENTS_FEED,
  type AnnouncementsFeed,
} from "@/lib/announcements-feed";
import {
  BUNDLED_CHANGELOG_FEED,
  parseChangelogFeed,
  type ChangelogFeed,
} from "@/lib/changelog-feed";
import {
  BUNDLED_COMMUNITY_FEED,
  type CommunityChannel,
  type CommunityFeed,
} from "@/lib/community-feed";
import {
  BUILTIN_PROVIDER_CATALOG,
  BUILTIN_PROVIDER_CATALOG_VERSION,
  mergeProviderCatalog,
  normalizeRemoteProviderCatalogPayload,
  type ProviderCatalog,
  type ProviderModelNotice,
} from "@/lib/provider-catalog";
import {
  BUNDLED_RECOMMENDATIONS_FEED,
  filterRecommendationsByVerification,
} from "@/lib/recommendations";
import { registerRemoteTelemetryProviderIds } from "@/lib/telemetry-dimensions";
import {
  compareVersionStamps,
  isRemoteNotOlderThanBundled,
  readRemoteConfigLkgCache,
  type RemoteConfigLkgCache,
} from "./cache";
import {
  isCommunityFeaturesEnabled,
  resolveRemoteConfigManifestUrls,
  type RemoteConfigChannel,
} from "./identity";

/**
 * Cryptographically established Tier 1 trust for a specific hydration pass.
 * NEVER read blindly from `localStorage` booleans: cold-start synchronous hydration
 * always defaults to Tier 2 (`manifestVerified: false`, empty `verifiedModules`), and
 * Tier 1 is ONLY granted after Rust Ed25519 manifest verification + raw module byte
 * SHA-256 verification succeed in `client.ts`.
 */
export interface VerifiedLkgTrust {
  manifestVerified: boolean;
  verifiedModules: ReadonlySet<RemoteConfigModuleName>;
  /** Optional re-parsed data derived directly from verified raw module bytes. */
  verifiedData?: Partial<Record<RemoteConfigModuleName, unknown>>;
}

export const UNVERIFIED_LKG_TRUST: VerifiedLkgTrust = {
  manifestVerified: false,
  verifiedModules: new Set(),
};

/** Constructed only after verifying the extension signature and all known module bytes. */
export interface VerifiedRemoteConfigExtensions {
  scopeKey: string;
  revision: string;
  verified: true;
  mcpDirectory: RemoteMcpDirectory | null;
  errorHints: RemoteErrorHints | null;
}

export interface RemoteConfigState {
  extensions: VerifiedRemoteConfigExtensions | null;
  channel: RemoteConfigChannel;
  /** Canonical `(channel, sorted mirror URLs)` scope key that produced this snapshot (P2-4). */
  scopeKey?: string;
  revision: string | null;
  manifestVerified: boolean;
  /** Whether announcements were hydrated from unified remote-config (vs empty floor). */
  announcementsLoaded: boolean;
  announcementsVerified: boolean;
  recommendationsVerified: boolean;
  refreshing: boolean;
  lastFetchedAt: number | null;
  lastError: string | null;
  providerStatusMessage: string;
  providers: ProviderCatalog;
  featuredOrder: string[];
  hiddenProviderIds: string[];
  modelNotices: Record<string, Record<string, ProviderModelNotice>>;
  about: AboutConfig;
  changelog: ChangelogFeed;
  community: CommunityFeed;
  announcements: AnnouncementsFeed;
  recommendations: RemoteRecommendationsFeed;
}

const BUILTIN_PROVIDER_IDS = new Set(BUILTIN_PROVIDER_CATALOG.providers.map((p) => p.id));

function withBundledCommunityImages(feed: CommunityFeed): CommunityFeed {
  const bundled = new Map(BUNDLED_COMMUNITY_FEED.channels.map((ch) => [ch.id, ch.image]));
  return {
    ...feed,
    channels: feed.channels.map((ch) => ({
      ...ch,
      image: ch.image ?? bundled.get(ch.id),
    })),
  };
}

/**
 * Strictly validates and normalizes a cached `CommunityFeed` object.
 * Rejects any non-string optional fields (`meta`, `help`, `groupNumber`, `platform`)
 * or malformed URLs/images so corrupt cache values can NEVER crash React rendering.
 */
export function parseStoredCommunityFeed(raw: unknown): CommunityFeed | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const feed = raw as Record<string, unknown>;
  const groupsPageUrl = sanitizeHttpsUrl(feed.groupsPageUrl);
  if (!groupsPageUrl || !Array.isArray(feed.channels) || feed.channels.length === 0) {
    return null;
  }
  if (feed.updatedAt !== undefined && typeof feed.updatedAt !== "string") {
    return null;
  }

  const channels: CommunityChannel[] = [];
  const seen = new Set<string>();
  for (const entry of feed.channels) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
    const ch = entry as Record<string, unknown>;
    if (
      typeof ch.id !== "string" ||
      !ch.id.trim() ||
      seen.has(ch.id) ||
      typeof ch.label !== "string" ||
      !ch.label.trim() ||
      typeof ch.note !== "string" ||
      !ch.note.trim()
    ) {
      return null;
    }
    if (ch.platform !== undefined && typeof ch.platform !== "string") return null;
    if (ch.meta !== undefined && typeof ch.meta !== "string") return null;
    if (ch.help !== undefined && typeof ch.help !== "string") return null;
    if (ch.groupNumber !== undefined && typeof ch.groupNumber !== "string") return null;
    if (ch.recommended !== undefined && typeof ch.recommended !== "boolean") return null;
    if (
      ch.image !== undefined &&
      (typeof ch.image !== "string" || !ch.image.startsWith("data:image/"))
    ) {
      return null;
    }
    seen.add(ch.id);
    channels.push({
      id: ch.id.trim().slice(0, 40),
      platform: (ch.platform?.trim() || "other").slice(0, 40),
      label: ch.label.trim().slice(0, 40),
      note: ch.note.trim().slice(0, 200),
      ...(ch.meta !== undefined && ch.meta.trim() ? { meta: ch.meta.trim().slice(0, 40) } : {}),
      ...(ch.help !== undefined && ch.help.trim() ? { help: ch.help.trim().slice(0, 200) } : {}),
      ...(ch.groupNumber !== undefined && ch.groupNumber.trim()
        ? { groupNumber: ch.groupNumber.trim().slice(0, 40) }
        : {}),
      ...(ch.recommended !== undefined ? { recommended: ch.recommended } : {}),
      ...(ch.image !== undefined ? { image: ch.image } : {}),
    });
    if (channels.length > 6) return null;
  }

  return {
    ...(feed.updatedAt !== undefined ? { updatedAt: feed.updatedAt } : {}),
    groupsPageUrl,
    channels,
  };
}

export function isStoredCommunityFeed(raw: unknown): raw is CommunityFeed {
  return parseStoredCommunityFeed(raw) !== null;
}

/**
 * Checks whether a cached module's `data` field strictly conforms to its module schema
 * (used on 304 / startup hydration to detect tampered or corrupted `localStorage` data).
 */
export function isCachedModuleDataStructurallyValid(
  name: RemoteConfigModuleName,
  data: unknown,
): boolean {
  try {
    switch (name) {
      case "providers":
        return RemoteProvidersV2Schema.safeParse(data).success;
      case "recommendations":
        return RemoteRecommendationsFeedSchema.safeParse(data).success;
      case "announcements":
        return parseRemoteAnnouncementsFeed(data) !== null;
      case "changelog":
        return parseChangelogFeed(data) !== null;
      case "about":
        return parseAboutConfig(data) !== null;
      case "community":
        return parseStoredCommunityFeed(data) !== null;
    }
  } catch {
    return false;
  }
}

function syncRemoteTelemetryIds(catalog: ProviderCatalog, verified: boolean): void {
  if (!verified || !isCommunityFeaturesEnabled()) {
    registerRemoteTelemetryProviderIds([]);
    return;
  }
  const newRemoteIds = catalog.providers
    .filter((p) => !BUILTIN_PROVIDER_IDS.has(p.id))
    .map((p) => p.id);
  registerRemoteTelemetryProviderIds(newRemoteIds);
}

/** Pure builder — does NOT mutate global telemetry state until committed via `setRemoteConfigState`. */
export function buildBundledRemoteConfigState(): RemoteConfigState {
  return {
    channel: "stable",
    extensions: null,
    revision: null,
    manifestVerified: false,
    announcementsLoaded: false,
    announcementsVerified: false,
    recommendationsVerified: false,
    refreshing: false,
    lastFetchedAt: null,
    lastError: null,
    providerStatusMessage: "",
    providers: BUILTIN_PROVIDER_CATALOG,
    featuredOrder: BUILTIN_PROVIDER_CATALOG.featuredOrder ?? [],
    hiddenProviderIds: BUILTIN_PROVIDER_CATALOG.hiddenProviderIds ?? [],
    modelNotices: BUILTIN_PROVIDER_CATALOG.modelNotices ?? {},
    about: BUNDLED_ABOUT_CONFIG,
    changelog: BUNDLED_CHANGELOG_FEED,
    community: BUNDLED_COMMUNITY_FEED,
    announcements: EMPTY_ANNOUNCEMENTS_FEED,
    recommendations: BUNDLED_RECOMMENDATIONS_FEED,
  };
}

/**
 * Purely hydrates a runtime state snapshot from a persisted LKG cache while enforcing:
 * - Enterprise / Pure brand isolation (`communityFeaturesEnabled === false` -> bundled only)
 * - Strict `(channel, manifestUrl)` scoping (prevents canary cache leaking into stable cold start)
 * - Strict per-module schema validation with corrupt-entry isolation (never throws)
 * - Complete anti-rollback against newer bundled snapshots after a Desktop upgrade
 * - Tier 1 Fail-Closed gate bound exclusively to `trust` (NEVER trusting raw localStorage booleans!)
 *
 * Pure function: does NOT mutate global telemetry allowlist until committed via `setRemoteConfigState`.
 */
export function buildStateFromLkgCache(
  lkg: RemoteConfigLkgCache | null,
  trust: VerifiedLkgTrust = UNVERIFIED_LKG_TRUST,
  scope?: { channel: RemoteConfigChannel; url: string; urls?: readonly string[] },
): RemoteConfigState {
  const base = buildBundledRemoteConfigState();
  const expected = scope ?? resolveRemoteConfigManifestUrls();
  const allowedUrls =
    expected.urls && expected.urls.length > 0
      ? expected.urls
      : expected.url
        ? [expected.url]
        : [];
  if (!isCommunityFeaturesEnabled() || allowedUrls.length === 0 || !lkg) {
    return base;
  }
  if (lkg.channel !== expected.channel || !allowedUrls.includes(lkg.manifestUrl)) {
    return base;
  }

  const manifestVerified = trust.manifestVerified === true;
  const isModuleVerified = (name: RemoteConfigModuleName): boolean =>
    manifestVerified && trust.verifiedModules.has(name);
  const readModulePayload = (name: RemoteConfigModuleName): unknown => {
    if (isModuleVerified(name) && trust.verifiedData && Object.hasOwn(trust.verifiedData, name)) {
      return trust.verifiedData[name];
    }
    return lkg.modules[name]?.data;
  };

  let providers = base.providers;
  const providersVerified = isModuleVerified("providers");
  if (lkg.modules.providers) {
    try {
      const parsedProviders = RemoteProvidersV2Schema.safeParse(readModulePayload("providers"));
      if (
        parsedProviders.success &&
        isRemoteNotOlderThanBundled(parsedProviders.data.version, BUILTIN_PROVIDER_CATALOG_VERSION)
      ) {
        const normalized = normalizeRemoteProviderCatalogPayload(parsedProviders.data, {
          allowNewRemoteProviders: providersVerified,
        });
        if (normalized) {
          providers = mergeProviderCatalog(BUILTIN_PROVIDER_CATALOG, normalized, {
            allowNewRemoteProviders: providersVerified,
            rejectOlderCatalog: true,
          });
        }
      }
    } catch {
      providers = base.providers;
    }
  }

  let about = base.about;
  if (lkg.modules.about) {
    try {
      const parsed = parseAboutConfig(readModulePayload("about"));
      if (parsed && isRemoteNotOlderThanBundled(parsed.updatedAt, BUNDLED_ABOUT_CONFIG.updatedAt)) {
        about = parsed;
      }
    } catch {
      about = base.about;
    }
  }

  let changelog = base.changelog;
  if (lkg.modules.changelog) {
    try {
      const parsed = parseChangelogFeed(readModulePayload("changelog"));
      if (
        parsed &&
        isRemoteNotOlderThanBundled(parsed.updatedAt, BUNDLED_CHANGELOG_FEED.updatedAt)
      ) {
        changelog = parsed;
      }
    } catch {
      changelog = base.changelog;
    }
  }

  let community = base.community;
  if (lkg.modules.community) {
    try {
      const parsedCommunity = parseStoredCommunityFeed(readModulePayload("community"));
      if (
        parsedCommunity &&
        isRemoteNotOlderThanBundled(parsedCommunity.updatedAt, BUNDLED_COMMUNITY_FEED.updatedAt)
      ) {
        community = withBundledCommunityImages(parsedCommunity);
      }
    } catch {
      community = base.community;
    }
  }

  let announcements = base.announcements;
  let announcementsLoaded = false;
  let announcementsVerified = false;
  if (lkg.modules.announcements) {
    try {
      const parsed = parseRemoteAnnouncementsFeed(readModulePayload("announcements"));
      if (parsed) {
        announcements = parsed;
        announcementsLoaded = true;
        announcementsVerified = isModuleVerified("announcements");
      }
    } catch {
      announcements = base.announcements;
      announcementsLoaded = false;
      announcementsVerified = false;
    }
  }

  let recommendations = base.recommendations;
  let recommendationsVerified = false;
  if (lkg.modules.recommendations) {
    try {
      const parsedRec = RemoteRecommendationsFeedSchema.safeParse(
        readModulePayload("recommendations"),
      );
      if (
        parsedRec.success &&
        isRemoteNotOlderThanBundled(
          parsedRec.data.updatedAt,
          BUNDLED_RECOMMENDATIONS_FEED.updatedAt,
        )
      ) {
        const verified = isModuleVerified("recommendations");
        recommendations = {
          ...parsedRec.data,
          placements: filterRecommendationsByVerification(parsedRec.data.placements, verified),
        };
        recommendationsVerified = verified;
      }
    } catch {
      recommendations = base.recommendations;
      recommendationsVerified = false;
    }
  }

  const parsedManifest = lkg.manifest ? RemoteConfigManifestSchema.safeParse(lkg.manifest) : null;
  const derivedRevision =
    parsedManifest?.success && parsedManifest.data.channel === expected.channel
      ? parsedManifest.data.revision
      : null;

  return {
    ...base,
    channel: lkg.channel,
    scopeKey: scopeFloorKey(expected.channel, allowedUrls),
    revision: derivedRevision,
    manifestVerified,
    announcementsLoaded,
    announcementsVerified,
    recommendationsVerified,
    lastFetchedAt: lkg.fetchedAt > 0 ? lkg.fetchedAt : null,
    providers,
    featuredOrder: providers.featuredOrder ?? [],
    hiddenProviderIds: providers.hiddenProviderIds ?? [],
    modelNotices: providers.modelNotices ?? {},
    about,
    changelog,
    community,
    announcements,
    recommendations,
  };
}

type Listener = () => void;

/**
 * Per-(channel, canonical mirror-set) highest cryptographically Ed25519-verified
 * revision seen in this process. Official mirrors for a channel share one floor
 * so failover to a lagging mirror can never downgrade past a verified revision.
 */
const verifiedRevisionFloorByScope = new Map<string, string>();

export function scopeFloorKey(
  channel: RemoteConfigChannel,
  manifestUrls: string | readonly string[],
): string {
  const urls = (typeof manifestUrls === "string" ? [manifestUrls] : manifestUrls)
    .map((u) => u.trim())
    .filter(Boolean);
  const canonical = Array.from(new Set(urls)).sort().join("\0");
  return `${channel}\0${canonical}`;
}

export function getVerifiedRevisionFloor(
  channel: RemoteConfigChannel,
  manifestUrls: string | readonly string[],
): string | undefined {
  return verifiedRevisionFloorByScope.get(scopeFloorKey(channel, manifestUrls));
}

export function recordVerifiedRevisionFloor(
  channel: RemoteConfigChannel,
  manifestUrls: string | readonly string[],
  revision: string | undefined,
): void {
  if (!revision?.trim()) return;
  const key = scopeFloorKey(channel, manifestUrls);
  const existing = verifiedRevisionFloorByScope.get(key);
  if (!existing || compareVersionStamps(revision, existing) > 0) {
    verifiedRevisionFloorByScope.set(key, revision);
  }
}

export function clearVerifiedRevisionFloors(): void {
  verifiedRevisionFloorByScope.clear();
}

/**
 * Extracts the manifest revision from a cached LKG snapshot strictly from its
 * schema-valid `manifest` payload for the matching `channel` (never trusting outer `lkg.revision`).
 */
export function readCachedManifestRevision(
  lkg: RemoteConfigLkgCache | null,
  expectedChannel: RemoteConfigChannel,
): string | undefined {
  if (!lkg?.manifest) return undefined;
  const parsed = RemoteConfigManifestSchema.safeParse(lkg.manifest);
  if (!parsed.success || parsed.data.channel !== expectedChannel) return undefined;
  return parsed.data.revision;
}

/**
 * True when a cached LKG revision is strictly older than this process's verified
 * revision floor (or current higher in-memory state revision for the same scope),
 * e.g. when `localStorage.setItem` threw `QuotaExceededError` while saving a newer revision.
 */
export function isRevisionOlderThanInMemoryFloor(
  candidateRevision: string | undefined,
  channel: RemoteConfigChannel,
  manifestUrls: string | readonly string[],
  currentInMemoryState: RemoteConfigState = currentState,
): boolean {
  const targetScopeKey = scopeFloorKey(channel, manifestUrls);
  const verifiedFloor = verifiedRevisionFloorByScope.get(targetScopeKey);
  if (verifiedFloor) {
    if (!candidateRevision || compareVersionStamps(candidateRevision, verifiedFloor) < 0) {
      return true;
    }
  }
  if (
    currentInMemoryState.channel === channel &&
    currentInMemoryState.scopeKey === targetScopeKey &&
    currentInMemoryState.revision &&
    candidateRevision &&
    compareVersionStamps(candidateRevision, currentInMemoryState.revision) < 0
  ) {
    return true;
  }
  return false;
}

let stateGeneration = 0;
let currentState: RemoteConfigState = buildStateFromLkgCache(readRemoteConfigLkgCache());
syncRemoteTelemetryIds(currentState.providers, currentState.manifestVerified);
const listeners = new Set<Listener>();

function emit(): void {
  listeners.forEach((listener) => listener());
}

export function getRemoteConfigGeneration(): number {
  return stateGeneration;
}

export function getRemoteConfigState(): RemoteConfigState {
  return currentState;
}

/** Replacing the core snapshot must not drop a separately verified snapshot in the same scope. */
export function retainScopedExtensions(next: RemoteConfigState): RemoteConfigState {
  const extensions = currentState.extensions;
  return extensions && extensions.scopeKey === next.scopeKey ? { ...next, extensions } : next;
}

export function setRemoteConfigState(
  updater: RemoteConfigState | ((prev: RemoteConfigState) => RemoteConfigState),
  options?: { metadataOnly?: boolean },
): RemoteConfigState {
  const next = typeof updater === "function" ? updater(currentState) : updater;
  currentState = next;
  if (!options?.metadataOnly) {
    stateGeneration += 1;
    syncRemoteTelemetryIds(next.providers, next.manifestVerified);
  }
  emit();
  return next;
}

export function subscribeRemoteConfigState(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function rehydrateRemoteConfigStoreFromLkg(): RemoteConfigState {
  const expected = resolveRemoteConfigManifestUrls();
  const lkg = readRemoteConfigLkgCache();
  if (expected.urls.length > 0) {
    const sameScopeLkg =
      lkg && lkg.channel === expected.channel && expected.urls.includes(lkg.manifestUrl)
        ? lkg
        : null;
    const cachedRev = readCachedManifestRevision(sameScopeLkg, expected.channel);
    if (isRevisionOlderThanInMemoryFloor(cachedRev, expected.channel, expected.urls, currentState)) {
      return currentState;
    }
  }
  const next = buildStateFromLkgCache(lkg, UNVERIFIED_LKG_TRUST, expected);
  return setRemoteConfigState(next);
}

// Jotai atoms synchronized with the singleton snapshot so both default-store
// and custom-Provider React subtrees share one source of truth without duplicate fetches.
const remoteConfigStateBaseAtom = atom<RemoteConfigState>(currentState);
remoteConfigStateBaseAtom.onMount = (setValue) => {
  const sync = () => setValue(currentState);
  sync();
  return subscribeRemoteConfigState(sync);
};

export const remoteConfigStateAtom = atom((get) => get(remoteConfigStateBaseAtom));
export const remoteConfigExtensionsAtom = atom((get) =>
  isCommunityFeaturesEnabled() ? get(remoteConfigStateBaseAtom).extensions : null,
);
export const remoteConfigProvidersAtom = atom((get) => get(remoteConfigStateBaseAtom).providers);
export const remoteConfigAboutAtom = atom((get) => get(remoteConfigStateBaseAtom).about);
export const remoteConfigChangelogAtom = atom((get) => get(remoteConfigStateBaseAtom).changelog);
export const remoteConfigCommunityAtom = atom((get) => get(remoteConfigStateBaseAtom).community);
export const remoteConfigAnnouncementsAtom = atom((get) => ({
  feed: get(remoteConfigStateBaseAtom).announcements,
  loaded: get(remoteConfigStateBaseAtom).announcementsLoaded,
  verified: get(remoteConfigStateBaseAtom).announcementsVerified,
  lastFetchedAt: get(remoteConfigStateBaseAtom).lastFetchedAt,
  refreshing: get(remoteConfigStateBaseAtom).refreshing,
}));
export const remoteConfigRecommendationsAtom = atom((get) => ({
  feed: get(remoteConfigStateBaseAtom).recommendations,
  verified: get(remoteConfigStateBaseAtom).recommendationsVerified,
}));
