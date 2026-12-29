import { atom } from "jotai";
import type {
  RecommendationSlotId,
  RemotePlacementItem,
  RemoteRecommendationsFeed,
} from "@hermes/protocol";
import { compareSemVer, parseSemVer } from "./announcements-feed";
import { isCommunityFeaturesEnabled } from "./remote-config/identity";
import { readUiValue, subscribeUiKey, writeUiValue } from "./ui-store";

export const HIDE_COMMUNITY_RECOMMENDATIONS_KEY = "hermes.hide-community-recommendations";
export const DISMISSED_RECOMMENDATIONS_KEY = "hermes.dismissed-recommendations";

export const BUNDLED_RECOMMENDATIONS_FEED: RemoteRecommendationsFeed = {
  schemaVersion: 1,
  updatedAt: "2026-12-30T04:00:00Z",
  placements: [
    {
      id: "rec-web-agentkey-2026",
      revision: 1,
      slot: "web_search.top",
      capabilityCategory: "web_search",
      vendorId: "agentkey",
      title: "AgentKey",
      domainLabel: "agentkey.app",
      badge: "partner",
      badgeLabel: "社区生态伙伴",
      summary:
        "一套账号为 Agent 统一接入网页搜索、正文提取、社媒与金融实时数据，省去分别申请多平台 API Key 与分开管理额度的麻烦。",
      icon: "agentkey",
      primaryAction: {
        type: "external_link",
        label: "前往 AgentKey",
        url: "https://agentkey.app/@eynzof",
      },
      conditions: {
        onlyWhenUnconfigured: false,
      },
      priority: 100,
      dismissible: true,
      publishedAt: "2026-12-30T04:00:00Z",
      expiresAt: "2027-06-30T00:00:00Z",
    },
    {
      id: "rec-models-transit-guide-2026",
      revision: 1,
      slot: "models.header_banner",
      capabilityCategory: "provider_featured",
      vendorId: "hermes-transit-review",
      title: "中转站与服务商实测对比",
      domainLabel: "hermesagent.org.cn",
      badge: "community_pick",
      badgeLabel: "社区指南",
      summary: "想知道哪家中转站或服务商更划算、更稳定？查看社区持续更新的实测数据。",
      primaryAction: {
        type: "external_link",
        label: "看看测评",
        url: "https://hermesagent.org.cn/transit",
      },
      priority: 80,
      dismissible: true,
      publishedAt: "2026-12-30T04:00:00Z",
      expiresAt: "2027-12-31T00:00:00Z",
    },
  ],
};

function safeStorage(): Storage | undefined {
  try {
    return typeof globalThis !== "undefined" ? globalThis.localStorage : undefined;
  } catch {
    return undefined;
  }
}

function normalizeDismissedMap(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, number> = {};
  for (const [id, rev] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof rev === "number" && Number.isInteger(rev) && rev >= 1) {
      out[id] = rev;
    }
  }
  return out;
}

const prefListeners = new Set<() => void>();

function notifyPrefListeners(): void {
  prefListeners.forEach((listener) => listener());
}

export function subscribeRecommendationPrefs(listener: () => void): () => void {
  prefListeners.add(listener);
  const unsubHide = subscribeUiKey(HIDE_COMMUNITY_RECOMMENDATIONS_KEY, listener);
  const unsubDismissed = subscribeUiKey(DISMISSED_RECOMMENDATIONS_KEY, listener);
  return () => {
    prefListeners.delete(listener);
    unsubHide();
    unsubDismissed();
  };
}

/**
 * Union read across `ui-store` (cross-profile global prefs) and `localStorage`:
 * if either layer has hidden community recommendations, stays hidden across
 * profile switches and reloads.
 */
export function readHideCommunityRecommendations(
  storage: Pick<Storage, "getItem"> | undefined = safeStorage(),
): boolean {
  const fromUi = readUiValue<unknown>(HIDE_COMMUNITY_RECOMMENDATIONS_KEY, undefined);
  let fromLocal = false;
  try {
    const raw = storage?.getItem(HIDE_COMMUNITY_RECOMMENDATIONS_KEY);
    fromLocal = raw === "true" || raw === "1";
  } catch {
    fromLocal = false;
  }
  return fromUi === true || fromLocal;
}

export function writeHideCommunityRecommendations(
  hide: boolean,
  storage: Pick<Storage, "setItem"> | undefined = safeStorage(),
): void {
  const hidden = hide === true;
  writeUiValue(HIDE_COMMUNITY_RECOMMENDATIONS_KEY, hidden);
  try {
    storage?.setItem(HIDE_COMMUNITY_RECOMMENDATIONS_KEY, hidden ? "true" : "false");
  } catch {
    // Ignore storage quota errors.
  }
  notifyPrefListeners();
}

/**
 * Union read of per-card dismissed revisions across `ui-store` and `localStorage`.
 */
export function readDismissedRecommendations(
  storage: Pick<Storage, "getItem"> | undefined = safeStorage(),
): Record<string, number> {
  const fromUi = normalizeDismissedMap(readUiValue<unknown>(DISMISSED_RECOMMENDATIONS_KEY, {}));
  let fromLocal: Record<string, number> = {};
  try {
    const raw = storage?.getItem(DISMISSED_RECOMMENDATIONS_KEY);
    if (raw) fromLocal = normalizeDismissedMap(JSON.parse(raw));
  } catch {
    fromLocal = {};
  }
  const merged: Record<string, number> = { ...fromLocal };
  for (const [id, rev] of Object.entries(fromUi)) {
    merged[id] = Math.max(merged[id] ?? 0, rev);
  }
  return merged;
}

export function dismissRecommendationItem(
  id: string,
  revision: number,
  storage: Pick<Storage, "getItem" | "setItem"> | undefined = safeStorage(),
): Record<string, number> {
  const current = readDismissedRecommendations(storage);
  if ((current[id] ?? 0) >= revision) return current;
  const next = { ...current, [id]: revision };
  writeUiValue(DISMISSED_RECOMMENDATIONS_KEY, next);
  try {
    storage?.setItem(DISMISSED_RECOMMENDATIONS_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors.
  }
  notifyPrefListeners();
  return next;
}

const hideCommunityRecommendationsBaseAtom = atom<boolean>(readHideCommunityRecommendations());
hideCommunityRecommendationsBaseAtom.onMount = (setValue) => {
  const sync = () => setValue(readHideCommunityRecommendations());
  sync();
  return subscribeRecommendationPrefs(sync);
};

export const hideCommunityRecommendationsAtom = atom(
  (get) => get(hideCommunityRecommendationsBaseAtom),
  (_get, set, hide: boolean) => {
    const hidden = hide === true;
    writeHideCommunityRecommendations(hidden);
    set(hideCommunityRecommendationsBaseAtom, hidden);
  },
);

const dismissedRecommendationsBaseAtom = atom<Record<string, number>>(readDismissedRecommendations());
dismissedRecommendationsBaseAtom.onMount = (setValue) => {
  const sync = () => setValue(readDismissedRecommendations());
  sync();
  return subscribeRecommendationPrefs(sync);
};

export const dismissedRecommendationsAtom = atom(
  (get) => get(dismissedRecommendationsBaseAtom),
  (_get, set, entry: { id: string; revision: number }) => {
    const next = dismissRecommendationItem(entry.id, entry.revision);
    set(dismissedRecommendationsBaseAtom, next);
  },
);

/**
 * Whether community promo surfaces (PlacementSlots, `/models` banner, partner/prime badges)
 * should be visible right now. Always `false` on Enterprise/Pure builds or when the user
 * disabled "显示社区服务商推荐".
 */
export function areCommunityRecommendationsVisible(hideRecommendations: boolean): boolean {
  return isCommunityFeaturesEnabled() && !hideRecommendations;
}

export function placementUsesApplyPreset(item: RemotePlacementItem): boolean {
  return (
    item.primaryAction.type === "apply_preset" ||
    item.secondaryAction?.type === "apply_preset"
  );
}

/**
 * Tier 1 Fail-Closed gate for remote recommendations: removes any `apply_preset`
 * placements unless the manifest Ed25519 signature was verified.
 */
export function filterRecommendationsByVerification(
  placements: readonly RemotePlacementItem[],
  verified: boolean,
): RemotePlacementItem[] {
  if (verified) return [...placements];
  return placements.filter((item) => !placementUsesApplyPreset(item));
}

export interface PlacementFilterContext {
  communityFeaturesEnabled?: boolean;
  hideAll?: boolean;
  configured?: boolean;
  appVersion?: string | null;
  coreVersion?: string | null;
  platform?: string | null;
  channel?: string | null;
  dismissed?: Record<string, number>;
  /** Whether remote `apply_preset` actions are backed by a verified manifest. */
  allowApplyPreset?: boolean;
  now?: number;
}

function matchesVersionRange(
  current: string | null | undefined,
  min?: string,
  max?: string,
): boolean {
  if (!min && !max) return true;
  if (!current || !parseSemVer(current)) return false;
  if (min && compareSemVer(current, min) < 0) return false;
  if (max && compareSemVer(current, max) > 0) return false;
  return true;
}

function matchesPlatform(
  targets: readonly string[] | undefined,
  clientPlatform?: string | null,
): boolean {
  if (!targets || targets.length === 0) return true;
  const normalized = clientPlatform?.trim().toLowerCase();
  if (!normalized) return false;
  const osOnly = normalized.split("-")[0];
  return targets.some((target) => target === normalized || target === osOnly);
}

/**
 * Strictly local placement filter & selector:
 * 1. `communityFeaturesEnabled === true`
 * 2. `!hideAll`
 * 3. `slot` match & not expired
 * 4. version / platform / channel match
 * 5. `onlyWhenUnconfigured` check
 * 6. per-card `dismissed[id] < revision`
 * 7. Tier 1 `apply_preset` gate
 * 8. Highest `priority`, strictly MAX 1 card per slot.
 */
export function selectPlacementForSlot(
  placements: readonly RemotePlacementItem[],
  slot: RecommendationSlotId,
  context: PlacementFilterContext = {},
): RemotePlacementItem | null {
  const communityEnabled = context.communityFeaturesEnabled ?? isCommunityFeaturesEnabled();
  if (!communityEnabled) return null;
  if (context.hideAll) return null;

  const now = context.now ?? Date.now();
  const channel = context.channel?.trim().toLowerCase() || "stable";
  const dismissed = context.dismissed ?? {};
  const allowApplyPreset = context.allowApplyPreset ?? false;

  const candidates = placements.filter((item) => {
    if (item.slot !== slot) return false;
    if (!item.dismissible) return false;
    if (placementUsesApplyPreset(item) && !allowApplyPreset) return false;
    if (Date.parse(item.expiresAt) <= now) return false;
    if ((dismissed[item.id] ?? 0) >= item.revision) return false;

    const cond = item.conditions;
    if (cond) {
      if (cond.onlyWhenUnconfigured === true && context.configured === true) return false;
      if (!matchesVersionRange(context.appVersion, cond.minAppVersion, cond.maxAppVersion)) {
        return false;
      }
      if (!matchesVersionRange(context.coreVersion, cond.minCoreVersion, cond.maxCoreVersion)) {
        return false;
      }
      if (!matchesPlatform(cond.platforms, context.platform)) return false;
      if (cond.channels && cond.channels.length > 0 && !cond.channels.includes(channel as any)) {
        return false;
      }
    }

    return true;
  });

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => {
    if (b.priority !== a.priority) return b.priority - a.priority;
    return Date.parse(b.publishedAt) - Date.parse(a.publishedAt);
  });
  return candidates[0] ?? null;
}
