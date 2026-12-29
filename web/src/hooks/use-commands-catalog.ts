import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CommandsCatalogResult, GatewayEvent } from "@hermes/protocol";
import { useGateway } from "@/hooks/use-gateway";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { getGatewayClient } from "@/lib/gateway-client";
import { buildSlashCatalog, type SlashCommandEntry } from "@/lib/slash-catalog";

export interface UseCommandsCatalogOptions {
  sessionId?: string;
  cwd?: string;
  profile?: string | null;
  skillsAvailable?: boolean;
  includeSessionCommands?: boolean;
  enabled?: boolean;
}

export const CATALOG_FOCUS_REFETCH_MIN_GAP_MS = 2_000;

const CATALOG_CACHE_TTL_MS = 60_000;
const SKILLS_CHANGED_COALESCE_MS = 20;
const FOCUS_SYNC_COALESCE_WINDOW_MS = 150;

interface PendingTrailingRefresh {
  immediate: boolean;
  minDelayMs: number;
}

const catalogCache = new Map<string, { data: CommandsCatalogResult | null; fetchedAt: number }>();
const lastCatalogAttemptByKey = new Map<string, number>();
const lastFocusCatalogAtByKey = new Map<string, number>();
const inFlightCatalogCountByKey = new Map<string, number>();
const latestSeqByKey = new Map<string, number>();
const pendingTrailingRefreshByKey = new Map<string, PendingTrailingRefresh>();
const trailingTimerByKey = new Map<string, ReturnType<typeof setTimeout>>();
const activeRefetchersByKey = new Map<string, Set<() => void>>();
const keyStateListeners = new Map<string, Set<(data: CommandsCatalogResult | null) => void>>();
const gatewaySkillsUnsubscribes = new Map<object, () => void>();
const seenSkillsChangedEvents = new WeakSet<object>();
let globalSeqCounter = 0;

function normalizeProfileKey(profile?: string | null): string {
  return profile?.trim() || "default";
}

function nextSeqForKey(key: string): number {
  const next = ++globalSeqCounter;
  latestSeqByKey.set(key, next);
  return next;
}

function isCoveredBySameFocusRefresh(
  key: string,
  now: number,
  skillsRequestStartedAt?: number,
): boolean {
  const lastFocusAt = lastFocusCatalogAtByKey.get(key);
  if (lastFocusAt === undefined) return false;
  if (now - lastFocusAt >= CATALOG_FOCUS_REFETCH_MIN_GAP_MS) return false;
  if (skillsRequestStartedAt !== undefined) {
    return Math.abs(skillsRequestStartedAt - lastFocusAt) <= FOCUS_SYNC_COALESCE_WINDOW_MS;
  }
  return true;
}

function clearTrailingTimer(key: string): void {
  const timer = trailingTimerByKey.get(key);
  if (timer !== undefined) {
    clearTimeout(timer);
    trailingTimerByKey.delete(key);
  }
}

function matchingKeysForProfiles(profiles: readonly string[] | null): string[] {
  const allKeys = new Set<string>();
  for (const key of catalogCache.keys()) allKeys.add(key);
  for (const key of latestSeqByKey.keys()) allKeys.add(key);
  for (const key of activeRefetchersByKey.keys()) allKeys.add(key);
  for (const key of inFlightCatalogCountByKey.keys()) allKeys.add(key);
  if (profiles === null) return Array.from(allKeys);
  const prefixes = profiles.map((p) => `${normalizeProfileKey(p)}|`);
  return Array.from(allKeys).filter((key) => prefixes.some((prefix) => key.startsWith(prefix)));
}

function triggerSingleRefetch(key: string): void {
  const refetchers = activeRefetchersByKey.get(key);
  if (!refetchers || refetchers.size === 0) return;
  const first = refetchers.values().next().value;
  first?.();
}

function notifyKeyStateListeners(key: string, data: CommandsCatalogResult | null): void {
  const listeners = keyStateListeners.get(key);
  if (!listeners) return;
  for (const listener of listeners) {
    listener(data);
  }
}

function flushPendingTrailingRefresh(key: string): void {
  const pending = pendingTrailingRefreshByKey.get(key);
  if (!pending) return;
  if ((inFlightCatalogCountByKey.get(key) ?? 0) > 0) return;

  const refetchers = activeRefetchersByKey.get(key);
  if (!refetchers || refetchers.size === 0) {
    pendingTrailingRefreshByKey.delete(key);
    clearTrailingTimer(key);
    return;
  }

  const now = Date.now();
  const last = lastCatalogAttemptByKey.get(key) ?? 0;
  const throttleRemaining = pending.immediate
    ? 0
    : Math.max(0, CATALOG_FOCUS_REFETCH_MIN_GAP_MS - (now - last));
  const delay = pending.immediate ? 0 : Math.max(throttleRemaining, pending.minDelayMs);

  if (delay <= 0) {
    pendingTrailingRefreshByKey.delete(key);
    clearTrailingTimer(key);
    triggerSingleRefetch(key);
    return;
  }

  clearTrailingTimer(key);
  const timer = setTimeout(() => {
    trailingTimerByKey.delete(key);
    if ((inFlightCatalogCountByKey.get(key) ?? 0) > 0) return;
    if (!pendingTrailingRefreshByKey.has(key)) return;
    pendingTrailingRefreshByKey.delete(key);
    triggerSingleRefetch(key);
  }, delay);
  trailingTimerByKey.set(key, timer);
}

function scheduleTrailingRefresh(
  key: string,
  options?: { immediate?: boolean; minDelayMs?: number },
): void {
  const immediate = options?.immediate ?? false;
  const minDelayMs = options?.minDelayMs ?? 0;
  const prev = pendingTrailingRefreshByKey.get(key);
  const mergedImmediate = immediate || (prev?.immediate ?? false);
  const mergedMinDelay = mergedImmediate ? 0 : Math.max(minDelayMs, prev?.minDelayMs ?? 0);
  pendingTrailingRefreshByKey.set(key, {
    immediate: mergedImmediate,
    minDelayMs: mergedMinDelay,
  });

  if ((inFlightCatalogCountByKey.get(key) ?? 0) > 0) {
    clearTrailingTimer(key);
    return;
  }

  flushPendingTrailingRefresh(key);
}

function extractProfilesFromSkillsChangedEvent(event: GatewayEvent): string[] | null {
  const names: string[] = [];
  if (typeof event.profile === "string" && event.profile.trim()) {
    names.push(event.profile.trim());
  }
  const payload =
    event.payload && typeof event.payload === "object"
      ? (event.payload as Record<string, unknown>)
      : null;
  if (payload) {
    if (typeof payload.profile === "string" && payload.profile.trim()) {
      names.push(payload.profile.trim());
    }
    if (Array.isArray(payload.profiles)) {
      for (const item of payload.profiles) {
        if (typeof item === "string" && item.trim()) names.push(item.trim());
      }
    }
  }
  return names.length > 0 ? Array.from(new Set(names)) : null;
}

function invalidateCommandsCatalogFromServer(profiles: readonly string[] | null): void {
  const keys = matchingKeysForProfiles(profiles);
  if (profiles === null) {
    catalogCache.clear();
  }
  for (const key of keys) {
    catalogCache.delete(key);
    nextSeqForKey(key);
    if ((activeRefetchersByKey.get(key)?.size ?? 0) > 0) {
      scheduleTrailingRefresh(key, {
        immediate: false,
        minDelayMs: SKILLS_CHANGED_COALESCE_MS,
      });
    }
  }
}

function handleSkillsChangedGatewayEvent(event: GatewayEvent): void {
  if (!event || typeof event !== "object") return;
  if (seenSkillsChangedEvents.has(event)) return;
  seenSkillsChangedEvents.add(event);
  invalidateCommandsCatalogFromServer(extractProfilesFromSkillsChangedEvent(event));
}

function ensureGatewaySkillsChangedListener(): void {
  let client: ReturnType<typeof getGatewayClient> | undefined;
  try {
    client = getGatewayClient();
  } catch {
    return;
  }
  if (!client || typeof client.on !== "function") return;
  if (gatewaySkillsUnsubscribes.has(client)) return;
  const off = client.on("skills.changed", handleSkillsChangedGatewayEvent);
  gatewaySkillsUnsubscribes.set(client, off);
}

/** Clear cached Core `commands.catalog` snapshots after explicit skill mutations so `/` stays in sync. */
export function invalidateCommandsCatalogCache(): void {
  const keys = matchingKeysForProfiles(null);
  catalogCache.clear();
  for (const key of keys) {
    nextSeqForKey(key);
    pendingTrailingRefreshByKey.delete(key);
    clearTrailingTimer(key);
    if ((activeRefetchersByKey.get(key)?.size ?? 0) > 0) {
      triggerSingleRefetch(key);
    }
  }
}

/** Invalidate cached `commands.catalog` for a single profile (e.g. after external skill import). */
export function invalidateCommandsCatalogForProfile(
  profile: string | null | undefined,
  options?: { fromSkillsSync?: boolean; skillsRequestStartedAt?: number },
): void {
  const target = normalizeProfileKey(profile);
  const fromSkillsSync = options?.fromSkillsSync ?? true;
  const now = Date.now();
  const keys = matchingKeysForProfiles([target]);
  for (const key of keys) {
    if (
      fromSkillsSync &&
      isCoveredBySameFocusRefresh(key, now, options?.skillsRequestStartedAt)
    ) {
      continue;
    }
    catalogCache.delete(key);
    nextSeqForKey(key);
    if ((activeRefetchersByKey.get(key)?.size ?? 0) === 0) continue;
    if ((inFlightCatalogCountByKey.get(key) ?? 0) > 0) {
      scheduleTrailingRefresh(key, { immediate: !fromSkillsSync });
    } else {
      pendingTrailingRefreshByKey.delete(key);
      clearTrailingTimer(key);
      triggerSingleRefetch(key);
    }
  }
}

export function __resetCommandsCatalogCacheForTests(): void {
  catalogCache.clear();
  lastCatalogAttemptByKey.clear();
  lastFocusCatalogAtByKey.clear();
  inFlightCatalogCountByKey.clear();
  latestSeqByKey.clear();
  pendingTrailingRefreshByKey.clear();
  for (const timer of trailingTimerByKey.values()) {
    clearTimeout(timer);
  }
  trailingTimerByKey.clear();
  activeRefetchersByKey.clear();
  keyStateListeners.clear();
  for (const off of gatewaySkillsUnsubscribes.values()) {
    try {
      off();
    } catch {
      // ignore teardown errors from mocked clients
    }
  }
  gatewaySkillsUnsubscribes.clear();
  globalSeqCounter = 0;
}

/**
 * Fetch Core's `commands.catalog` over the gateway and build the localized
 * Chinese slash command catalog (gracefully falling back to the verified Core
 * `v1.0-stable` built-in command table when offline, on older kernels, or in
 * isolated renders without a QueryClient).
 */
export function useCommandsCatalog({
  sessionId,
  cwd,
  profile,
  skillsAvailable = true,
  includeSessionCommands = true,
  enabled = true,
}: UseCommandsCatalogOptions = {}) {
  const gateway = useGateway();
  const activeProfile = useActiveProfileName();
  const getCommandsCatalog = gateway?.getCommandsCatalog;
  const connectionState = gateway?.connectionState;
  const profileKey = normalizeProfileKey(profile || activeProfile);
  const cacheKey = `${profileKey}|${sessionId ?? ""}|${cwd ?? ""}`;

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const activeKeyRef = useRef(cacheKey);
  const latestRequestIdRef = useRef(0);
  if (activeKeyRef.current !== cacheKey) {
    activeKeyRef.current = cacheKey;
    latestRequestIdRef.current += 1;
  }

  const [rawCatalog, setRawCatalog] = useState<CommandsCatalogResult | null>(() => {
    const cached = catalogCache.get(cacheKey);
    return cached && Date.now() - cached.fetchedAt < CATALOG_CACHE_TTL_MS ? cached.data : null;
  });
  const [loading, setLoading] = useState(false);

  const fetchCatalog = useCallback(
    async (force = false) => {
      if (!enabled || connectionState !== "open" || typeof getCommandsCatalog !== "function") {
        if (mountedRef.current) setLoading(false);
        return;
      }
      const requestKey = cacheKey;
      const cached = catalogCache.get(requestKey);
      if (!force && cached && Date.now() - cached.fetchedAt < CATALOG_CACHE_TTL_MS) {
        if (mountedRef.current && activeKeyRef.current === requestKey) {
          setRawCatalog(cached.data);
          setLoading(false);
        }
        return;
      }
      if (!force && (inFlightCatalogCountByKey.get(requestKey) ?? 0) > 0) {
        return;
      }

      pendingTrailingRefreshByKey.delete(requestKey);
      clearTrailingTimer(requestKey);

      const requestId = ++latestRequestIdRef.current;
      const keySeq = nextSeqForKey(requestKey);
      const isFreshSeq = () => latestSeqByKey.get(requestKey) === keySeq;
      const isCurrent = () =>
        mountedRef.current &&
        activeKeyRef.current === requestKey &&
        latestRequestIdRef.current === requestId;

      lastCatalogAttemptByKey.set(requestKey, Date.now());
      inFlightCatalogCountByKey.set(requestKey, (inFlightCatalogCountByKey.get(requestKey) ?? 0) + 1);
      setLoading(true);
      try {
        const result = await getCommandsCatalog({
          sessionId,
          cwd: cwd || undefined,
          profile,
        });
        if (isFreshSeq()) {
          catalogCache.set(requestKey, { data: result, fetchedAt: Date.now() });
          notifyKeyStateListeners(requestKey, result);
          if (isCurrent()) {
            setRawCatalog(result);
          }
        }
      } catch {
        // Older Core or disconnected gateway: fall back cleanly to built-in catalog.
        if (isFreshSeq()) {
          catalogCache.set(requestKey, { data: null, fetchedAt: Date.now() });
          notifyKeyStateListeners(requestKey, null);
          if (isCurrent()) {
            setRawCatalog(null);
          }
        }
      } finally {
        const remaining = (inFlightCatalogCountByKey.get(requestKey) ?? 1) - 1;
        if (remaining <= 0) {
          inFlightCatalogCountByKey.delete(requestKey);
          flushPendingTrailingRefresh(requestKey);
        } else {
          inFlightCatalogCountByKey.set(requestKey, remaining);
        }
        if (isCurrent()) {
          setLoading(false);
        }
      }
    },
    [cacheKey, connectionState, cwd, enabled, getCommandsCatalog, profile, sessionId],
  );

  useEffect(() => {
    if (!enabled) return;
    ensureGatewaySkillsChangedListener();
  }, [enabled]);

  useEffect(() => {
    if (!enabled || connectionState !== "open" || typeof getCommandsCatalog !== "function") {
      return;
    }
    const trigger = () => {
      void fetchCatalog(true);
    };
    const onState = (data: CommandsCatalogResult | null) => {
      if (mountedRef.current && activeKeyRef.current === cacheKey) {
        setRawCatalog(data);
      }
    };
    let refetchers = activeRefetchersByKey.get(cacheKey);
    if (!refetchers) {
      refetchers = new Set();
      activeRefetchersByKey.set(cacheKey, refetchers);
    }
    refetchers.add(trigger);

    let listeners = keyStateListeners.get(cacheKey);
    if (!listeners) {
      listeners = new Set();
      keyStateListeners.set(cacheKey, listeners);
    }
    listeners.add(onState);

    return () => {
      refetchers?.delete(trigger);
      if (refetchers && refetchers.size === 0) {
        activeRefetchersByKey.delete(cacheKey);
        pendingTrailingRefreshByKey.delete(cacheKey);
        clearTrailingTimer(cacheKey);
      }
      listeners?.delete(onState);
      if (listeners && listeners.size === 0) {
        keyStateListeners.delete(cacheKey);
      }
    };
  }, [cacheKey, connectionState, enabled, fetchCatalog, getCommandsCatalog]);

  useEffect(() => {
    const cached = catalogCache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < CATALOG_CACHE_TTL_MS) {
      setRawCatalog(cached.data);
      setLoading(false);
      return;
    }
    // Clear stale catalog from the previous profile/session immediately while the new scope loads.
    setRawCatalog(null);
    // Defer uncached slash-catalog RPC past the first paint frame so session
    // switches never contend with command discovery on the critical render path.
    if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
      let cancelled = false;
      const rafId = window.requestAnimationFrame(() => {
        if (!cancelled) void fetchCatalog(false);
      });
      return () => {
        cancelled = true;
        window.cancelAnimationFrame(rafId);
      };
    }
    void fetchCatalog(false);
  }, [cacheKey, fetchCatalog]);

  useEffect(() => {
    if (!enabled || typeof window === "undefined") return;
    const onFocus = () => {
      const currentKey = activeKeyRef.current;
      const now = Date.now();
      const last = lastCatalogAttemptByKey.get(currentKey) ?? 0;
      if (now - last < CATALOG_FOCUS_REFETCH_MIN_GAP_MS) return;
      if ((inFlightCatalogCountByKey.get(currentKey) ?? 0) > 0) {
        // An older RPC started >= 2s ago is still in flight: invalidate its sequence so its
        // late payload cannot regress state, and queue ONE coalesced trailing refresh.
        catalogCache.delete(currentKey);
        nextSeqForKey(currentKey);
        scheduleTrailingRefresh(currentKey, { immediate: false });
        return;
      }
      lastFocusCatalogAtByKey.set(currentKey, now);
      void fetchCatalog(true);
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [enabled, fetchCatalog]);

  const commands = useMemo<SlashCommandEntry[]>(
    () =>
      buildSlashCatalog(rawCatalog, {
        skillsAvailable,
        includeSessionCommands,
      }),
    [includeSessionCommands, rawCatalog, skillsAvailable],
  );

  return {
    commands,
    rawCatalog,
    loading,
    refetch: () => fetchCatalog(true),
  };
}
