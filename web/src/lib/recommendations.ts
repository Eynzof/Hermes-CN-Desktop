import { atom } from "jotai";
import type {
  RecommendationSlotId,
  RemotePlacementItem,
  RemoteRecommendationsFeed,
} from "@hermes/protocol";
import { compareSemVer, matchesTargetPlatform, parseSemVer } from "./announcements-feed";
import { isCommunityFeaturesEnabled } from "./remote-config/identity";
import { readUiValue, subscribeUiKey, writeUiValue } from "./ui-store";

export const HIDE_COMMUNITY_RECOMMENDATIONS_KEY = "hermes.hide-community-recommendations";
export const DISMISSED_RECOMMENDATIONS_KEY = "hermes.dismissed-recommendations";
export const RECOMMENDATION_DISMISS_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface DismissedRecommendationEntry {
  revision: number;
  dismissedUntilMs: number;
}

export type DismissedRecommendationsMap = Record<string, DismissedRecommendationEntry>;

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

function normalizeDismissedEntry(raw: unknown): DismissedRecommendationEntry | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const candidate = raw as Partial<DismissedRecommendationEntry>;
  const { revision, dismissedUntilMs } = candidate;
  if (typeof revision !== "number" || !Number.isInteger(revision) || revision < 1) {
    return null;
  }
  if (
    typeof dismissedUntilMs !== "number" ||
    !Number.isFinite(dismissedUntilMs) ||
    dismissedUntilMs <= 0
  ) {
    return null;
  }
  return { revision, dismissedUntilMs };
}

function normalizeDismissedMap(raw: unknown): DismissedRecommendationsMap {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: DismissedRecommendationsMap = {};
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!id) continue;
    const entry = normalizeDismissedEntry(value);
    if (entry) {
      out[id] = entry;
    }
  }
  return out;
}

function mergeDismissedEntries(
  existing: DismissedRecommendationEntry | undefined,
  incoming: DismissedRecommendationEntry,
): DismissedRecommendationEntry {
  if (!existing) return incoming;
  if (incoming.dismissedUntilMs !== existing.dismissedUntilMs) {
    return incoming.dismissedUntilMs > existing.dismissedUntilMs ? incoming : existing;
  }
  return incoming.revision >= existing.revision ? incoming : existing;
}

const prefListeners = new Set<() => void>();

function notifyPrefListeners(): void {
  prefListeners.forEach((listener) => listener());
}

export function subscribeRecommendationPrefs(listener: () => void): () => void {
  prefListeners.add(listener);
  const unsubDismissed = subscribeUiKey(DISMISSED_RECOMMENDATIONS_KEY, listener);
  return () => {
    prefListeners.delete(listener);
    unsubDismissed();
  };
}

/**
 * @deprecated Global hide-all toggle has been removed; Community builds always ignore
 * legacy `hermes.hide-community-recommendations` flags so users dismiss cards per-slot for 7 days.
 */
export function readHideCommunityRecommendations(
  _storage: Pick<Storage, "getItem"> | undefined = safeStorage(),
): boolean {
  return false;
}

/**
 * @deprecated Global hide-all toggle has been removed; kept as a no-op for signature compatibility.
 */
export function writeHideCommunityRecommendations(
  _hide: boolean,
  _storage: Pick<Storage, "setItem"> | undefined = safeStorage(),
): void {
  // No-op: global hide-all is no longer supported.
}

/**
 * Union read of per-card 7-day dismiss records across `ui-store` and `localStorage`.
 * Legacy plain-number entries without a valid `dismissedUntilMs` are ignored.
 * When both layers have an entry for the same card, keeps the latest valid expiry.
 */
export function readDismissedRecommendations(
  storage: Pick<Storage, "getItem"> | undefined = safeStorage(),
): DismissedRecommendationsMap {
  const fromUi = normalizeDismissedMap(readUiValue<unknown>(DISMISSED_RECOMMENDATIONS_KEY, {}));
  let fromLocal: DismissedRecommendationsMap = {};
  try {
    const raw = storage?.getItem(DISMISSED_RECOMMENDATIONS_KEY);
    if (raw) fromLocal = normalizeDismissedMap(JSON.parse(raw));
  } catch {
    fromLocal = {};
  }
  const merged: DismissedRecommendationsMap = { ...fromLocal };
  for (const [id, entry] of Object.entries(fromUi)) {
    merged[id] = mergeDismissedEntries(merged[id], entry);
  }
  return merged;
}

export function dismissRecommendationItem(
  id: string,
  revision: number,
  storage: Pick<Storage, "getItem" | "setItem"> | undefined = safeStorage(),
  now: number = Date.now(),
): DismissedRecommendationsMap {
  const current = readDismissedRecommendations(storage);
  const dismissedUntilMs = now + RECOMMENDATION_DISMISS_TTL_MS;
  const existing = current[id];
  if (
    existing &&
    existing.revision >= revision &&
    existing.dismissedUntilMs >= dismissedUntilMs
  ) {
    return current;
  }
  const next: DismissedRecommendationsMap = {
    ...current,
    [id]: {
      revision,
      dismissedUntilMs:
        existing && existing.revision >= revision
          ? Math.max(existing.dismissedUntilMs, dismissedUntilMs)
          : dismissedUntilMs,
    },
  };
  writeUiValue(DISMISSED_RECOMMENDATIONS_KEY, next);
  try {
    storage?.setItem(DISMISSED_RECOMMENDATIONS_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors.
  }
  notifyPrefListeners();
  return next;
}

export function isRecommendationDismissed(
  entry: DismissedRecommendationEntry | unknown,
  itemRevision: number,
  now: number = Date.now(),
): boolean {
  const normalized = normalizeDismissedEntry(entry);
  if (!normalized) return false;
  return normalized.dismissedUntilMs > now && normalized.revision >= itemRevision;
}

const hideCommunityRecommendationsBaseAtom = atom<boolean>(false);

/**
 * @deprecated Global hide-all toggle has been removed; kept for backward-compatible imports.
 * Always resolves to `false`.
 */
export const hideCommunityRecommendationsAtom = atom(
  (get) => get(hideCommunityRecommendationsBaseAtom),
  (_get, set, _hide: boolean) => {
    set(hideCommunityRecommendationsBaseAtom, false);
  },
);

const dismissedRecommendationsBaseAtom = atom<DismissedRecommendationsMap>(
  readDismissedRecommendations(),
);
dismissedRecommendationsBaseAtom.onMount = (setValue) => {
  const sync = () => setValue(readDismissedRecommendations());
  sync();
  return subscribeRecommendationPrefs(sync);
};

export const dismissedRecommendationsAtom = atom(
  (get) => get(dismissedRecommendationsBaseAtom),
  (_get, set, entry: { id: string; revision: number; now?: number }) => {
    const next = dismissRecommendationItem(entry.id, entry.revision, safeStorage(), entry.now);
    set(dismissedRecommendationsBaseAtom, next);
  },
);

/**
 * Whether community promo surfaces (PlacementSlots, `/models` banner, partner/prime badges)
 * should be visible right now. Always `false` on Enterprise/Pure builds and always `true`
 * on Community builds (legacy global hide-all flags are ignored).
 */
export function areCommunityRecommendationsVisible(_hideRecommendations = false): boolean {
  return isCommunityFeaturesEnabled();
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
  /** @deprecated Global hide-all has been removed; ignored by selector. */
  hideAll?: boolean;
  configured?: boolean;
  appVersion?: string | null;
  coreVersion?: string | null;
  platform?: string | null;
  channel?: string | null;
  dismissed?: DismissedRecommendationsMap;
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
  return matchesTargetPlatform(targets, clientPlatform);
}

/**
 * Strictly local placement filter & selector:
 * 1. `communityFeaturesEnabled === true` (Enterprise / Pure builds stay hidden)
 * 2. `slot` match & not expired
 * 3. version / platform / channel match
 * 4. `onlyWhenUnconfigured` check
 * 5. per-card 7-day dismiss check (`!(entry.dismissedUntilMs > now && entry.revision >= item.revision)`)
 * 6. Tier 1 `apply_preset` gate
 * 7. Highest `priority`, strictly MAX 1 card per slot.
 */
export function selectPlacementForSlot(
  placements: readonly RemotePlacementItem[],
  slot: RecommendationSlotId,
  context: PlacementFilterContext = {},
): RemotePlacementItem | null {
  const communityEnabled = context.communityFeaturesEnabled ?? isCommunityFeaturesEnabled();
  if (!communityEnabled) return null;

  const now = context.now ?? Date.now();
  const channel = context.channel?.trim().toLowerCase() || "stable";
  const dismissed = context.dismissed ?? {};
  const allowApplyPreset = context.allowApplyPreset ?? false;

  const candidates = placements.filter((item) => {
    if (item.slot !== slot) return false;
    if (!item.dismissible) return false;
    if (placementUsesApplyPreset(item) && !allowApplyPreset) return false;
    if (Date.parse(item.expiresAt) <= now) return false;
    if (isRecommendationDismissed(dismissed[item.id], item.revision, now)) return false;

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
