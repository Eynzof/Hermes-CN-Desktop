import { atom } from "jotai";
import type { RemoteRecommendationsFeed } from "@hermes/protocol";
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

function isStoredCommunityFeed(raw: unknown): raw is CommunityFeed {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const feed = raw as CommunityFeed;
  return (
    typeof feed.groupsPageUrl === "string" &&
    Array.isArray(feed.channels) &&
    feed.channels.length > 0 &&
    feed.channels.every(
      (ch) =>
        typeof ch?.id === "string" &&
        typeof ch.label === "string" &&
        typeof ch.note === "string" &&
        (ch.image === undefined || ch.image.startsWith("data:image/")),
    )
  );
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
 * - Anti-rollback against newer bundled snapshots after a Desktop upgrade
 * - Tier 1 Fail-Closed gate for new remote providers, critical banners, and `apply_preset`
 */
export function buildStateFromLkgCache(lkg: RemoteConfigLkgCache | null): RemoteConfigState {
  const base = buildBundledRemoteConfigState();
  if (!isCommunityFeaturesEnabled() || !lkg) {
    return base;
  }

  let providers = base.providers;
  const providersMod = lkg.modules.providers;
  if (providersMod) {
    const verified = providersMod.verified === true;
    const normalized = normalizeRemoteProviderCatalogPayload(providersMod.data, {
      allowNewRemoteProviders: verified,
    });
    if (normalized) {
      providers = mergeProviderCatalog(BUILTIN_PROVIDER_CATALOG, normalized, {
        allowNewRemoteProviders: verified,
      });
      syncRemoteTelemetryIds(providers, verified);
    }
  }

  let about = base.about;
  const aboutMod = lkg.modules.about;
  if (aboutMod) {
    const parsed = parseAboutConfig(aboutMod.data);
    if (parsed && isRemoteNotOlderThanBundled(parsed.updatedAt, BUNDLED_ABOUT_CONFIG.updatedAt)) {
      about = parsed;
    }
  }

  let changelog = base.changelog;
  const changelogMod = lkg.modules.changelog;
  if (changelogMod) {
    const parsed = parseChangelogFeed(changelogMod.data);
    if (
      parsed &&
      isRemoteNotOlderThanBundled(parsed.updatedAt, BUNDLED_CHANGELOG_FEED.updatedAt)
    ) {
      changelog = parsed;
    }
  }

  let community = base.community;
  const communityMod = lkg.modules.community;
  if (communityMod && isStoredCommunityFeed(communityMod.data)) {
    if (isRemoteNotOlderThanBundled(communityMod.data.updatedAt, BUNDLED_COMMUNITY_FEED.updatedAt)) {
      community = withBundledCommunityImages(communityMod.data);
    }
  }

  let announcements = base.announcements;
  let announcementsLoaded = false;
  let announcementsVerified = false;
  const announcementsMod = lkg.modules.announcements;
  if (announcementsMod) {
    const parsed = parseAnnouncementsFeed(announcementsMod.data);
    if (parsed) {
      announcements = parsed;
      announcementsLoaded = true;
      announcementsVerified = announcementsMod.verified === true;
    }
  }

  let recommendations = base.recommendations;
  let recommendationsVerified = false;
  const recMod = lkg.modules.recommendations;
  if (recMod && recMod.data && typeof recMod.data === "object") {
    const rawRec = recMod.data as RemoteRecommendationsFeed;
    if (
      rawRec.schemaVersion === 1 &&
      Array.isArray(rawRec.placements) &&
      isRemoteNotOlderThanBundled(rawRec.updatedAt, BUNDLED_RECOMMENDATIONS_FEED.updatedAt)
    ) {
      const verified = recMod.verified === true;
      recommendations = {
        ...rawRec,
        placements: filterRecommendationsByVerification(rawRec.placements, verified),
      };
      recommendationsVerified = verified;
    }
  }

  return {
    ...base,
    channel: lkg.channel,
    revision: lkg.revision ?? null,
    manifestVerified: lkg.manifestVerified,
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
