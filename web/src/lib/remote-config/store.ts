import { atom } from "jotai";
import {
  RemoteProvidersV2Schema,
  RemoteRecommendationsFeedSchema,
  type RemoteConfigModuleName,
  type RemoteRecommendationsFeed,
} from "@hermes/protocol";
import { BUNDLED_ABOUT_CONFIG, parseAboutConfig, type AboutConfig } from "@/lib/about-config";
import {
  EMPTY_ANNOUNCEMENTS_FEED,
  parseAnnouncementsFeed,
  type AnnouncementsFeed,
} from "@/lib/announcements-feed";
import {
  BUNDLED_CHANGELOG_FEED,
  parseChangelogFeed,
  type ChangelogFeed,
} from "@/lib/changelog-feed";
import { BUNDLED_COMMUNITY_FEED, type CommunityFeed } from "@/lib/community-feed";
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
  isRemoteNotOlderThanBundled,
  readRemoteConfigLkgCache,
  type RemoteConfigLkgCache,
} from "./cache";
import { isCommunityFeaturesEnabled } from "./identity";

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

export interface RemoteConfigState {
  channel: "stable" | "canary";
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

export function isStoredCommunityFeed(raw: unknown): raw is CommunityFeed {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const feed = raw as Record<string, unknown>;
  if (typeof feed.groupsPageUrl !== "string" || !Array.isArray(feed.channels) || feed.channels.length === 0) {
    return false;
  }
  if (feed.updatedAt !== undefined && typeof feed.updatedAt !== "string") {
    return false;
  }
  return feed.channels.every((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
    const ch = entry as Record<string, unknown>;
    return (
      typeof ch.id === "string" &&
      typeof ch.label === "string" &&
      typeof ch.note === "string" &&
      (ch.image === undefined || (typeof ch.image === "string" && ch.image.startsWith("data:image/")))
    );
  });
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

export function buildBundledRemoteConfigState(): RemoteConfigState {
  syncRemoteTelemetryIds(BUILTIN_PROVIDER_CATALOG, false);
  return {
    channel: "stable",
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
 * Hydrates runtime state from a persisted LKG cache while strictly enforcing:
 * - Enterprise / Pure brand isolation (`communityFeaturesEnabled === false` -> bundled only)
 * - Strict per-module schema validation with corrupt-entry isolation (never throws)
 * - Complete anti-rollback against newer bundled snapshots after a Desktop upgrade
 * - Tier 1 Fail-Closed gate bound exclusively to `trust` (NEVER trusting raw localStorage booleans!)
 */
export function buildStateFromLkgCache(
  lkg: RemoteConfigLkgCache | null,
  trust: VerifiedLkgTrust = UNVERIFIED_LKG_TRUST,
): RemoteConfigState {
  const base = buildBundledRemoteConfigState();
  if (!isCommunityFeaturesEnabled() || !lkg) {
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
  syncRemoteTelemetryIds(providers, providersVerified);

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
      const rawCommunity = readModulePayload("community");
      if (
        isStoredCommunityFeed(rawCommunity) &&
        isRemoteNotOlderThanBundled(rawCommunity.updatedAt, BUNDLED_COMMUNITY_FEED.updatedAt)
      ) {
        community = withBundledCommunityImages(rawCommunity);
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
      const parsed = parseAnnouncementsFeed(readModulePayload("announcements"));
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

  return {
    ...base,
    channel: lkg.channel,
    revision: lkg.revision ?? null,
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

let currentState: RemoteConfigState = buildStateFromLkgCache(readRemoteConfigLkgCache());
const listeners = new Set<Listener>();

function emit(): void {
  listeners.forEach((listener) => listener());
}

export function getRemoteConfigState(): RemoteConfigState {
  return currentState;
}

export function setRemoteConfigState(
  updater: RemoteConfigState | ((prev: RemoteConfigState) => RemoteConfigState),
): RemoteConfigState {
  const next = typeof updater === "function" ? updater(currentState) : updater;
  currentState = next;
  emit();
  return next;
}

export function subscribeRemoteConfigState(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function rehydrateRemoteConfigStoreFromLkg(): RemoteConfigState {
  const next = buildStateFromLkgCache(readRemoteConfigLkgCache());
  currentState = next;
  emit();
  return next;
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
