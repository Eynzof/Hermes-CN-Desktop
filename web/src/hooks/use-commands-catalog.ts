import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CommandsCatalogResult } from "@hermes/protocol";
import { useGateway } from "@/hooks/use-gateway";
import { useActiveProfileName } from "@/hooks/use-profiles";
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
const catalogCache = new Map<string, { data: CommandsCatalogResult | null; fetchedAt: number }>();
const lastCatalogAttemptByKey = new Map<string, number>();
const lastFocusCatalogAtByKey = new Map<string, number>();
const inFlightCatalogCountByKey = new Map<string, number>();
const latestSeqByKey = new Map<string, number>();
let globalSeqCounter = 0;

interface CatalogInvalidationEvent {
  profile?: string | null;
  fromSkillsSync?: boolean;
}

const invalidationListeners = new Set<(event: CatalogInvalidationEvent) => void>();

function normalizeProfileKey(profile?: string | null): string {
  return profile?.trim() || "default";
}

function nextSeqForKey(key: string): number {
  const next = ++globalSeqCounter;
  latestSeqByKey.set(key, next);
  return next;
}

function bumpSeqForProfile(profile?: string | null): void {
  const prefix = profile ? `${normalizeProfileKey(profile)}|` : null;
  for (const key of Array.from(latestSeqByKey.keys())) {
    if (!prefix || key.startsWith(prefix)) {
      latestSeqByKey.set(key, ++globalSeqCounter);
    }
  }
}

function isRecentlyFetchedByFocus(key: string, now: number): boolean {
  const lastFocusAt = lastFocusCatalogAtByKey.get(key);
  return lastFocusAt !== undefined && now - lastFocusAt < CATALOG_FOCUS_REFETCH_MIN_GAP_MS;
}

function clearCacheForProfile(profile?: string | null, options?: { keepRecentFocus?: boolean }): void {
  const now = Date.now();
  if (!profile) {
    catalogCache.clear();
    bumpSeqForProfile(null);
    return;
  }
  const prefix = `${normalizeProfileKey(profile)}|`;
  for (const key of Array.from(catalogCache.keys())) {
    if (!key.startsWith(prefix)) continue;
    if (options?.keepRecentFocus && isRecentlyFetchedByFocus(key, now)) continue;
    catalogCache.delete(key);
  }
  for (const key of Array.from(latestSeqByKey.keys())) {
    if (!key.startsWith(prefix)) continue;
    if (options?.keepRecentFocus && isRecentlyFetchedByFocus(key, now)) continue;
    latestSeqByKey.set(key, ++globalSeqCounter);
  }
}

/** Clear cached Core `commands.catalog` snapshots after skill mutations so `/` stays in sync. */
export function invalidateCommandsCatalogCache(): void {
  clearCacheForProfile(null);
  for (const listener of invalidationListeners) {
    listener({ fromSkillsSync: false });
  }
}

/** Invalidate cached `commands.catalog` for a single profile (e.g. after external skill import). */
export function invalidateCommandsCatalogForProfile(
  profile: string | null | undefined,
  options?: { fromSkillsSync?: boolean },
): void {
  const target = normalizeProfileKey(profile);
  const fromSkillsSync = options?.fromSkillsSync ?? true;
  clearCacheForProfile(target, { keepRecentFocus: fromSkillsSync });
  for (const listener of invalidationListeners) {
    listener({ profile: target, fromSkillsSync });
  }
}

export function __resetCommandsCatalogCacheForTests(): void {
  catalogCache.clear();
  lastCatalogAttemptByKey.clear();
  lastFocusCatalogAtByKey.clear();
  inFlightCatalogCountByKey.clear();
  latestSeqByKey.clear();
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
      const requestId = ++latestRequestIdRef.current;
      const keySeq = nextSeqForKey(requestKey);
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
        if (latestSeqByKey.get(requestKey) === keySeq) {
          catalogCache.set(requestKey, { data: result, fetchedAt: Date.now() });
        }
        if (isCurrent()) {
          setRawCatalog(result);
        }
      } catch {
        // Older Core or disconnected gateway: fall back cleanly to built-in catalog.
        if (latestSeqByKey.get(requestKey) === keySeq) {
          catalogCache.set(requestKey, { data: null, fetchedAt: Date.now() });
        }
        if (isCurrent()) {
          setRawCatalog(null);
        }
      } finally {
        const remaining = (inFlightCatalogCountByKey.get(requestKey) ?? 1) - 1;
        if (remaining <= 0) inFlightCatalogCountByKey.delete(requestKey);
        else inFlightCatalogCountByKey.set(requestKey, remaining);
        if (isCurrent()) {
          setLoading(false);
        }
      }
    },
    [cacheKey, connectionState, cwd, enabled, getCommandsCatalog, profile, sessionId],
  );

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
    const onInvalidate = (event: CatalogInvalidationEvent) => {
      if (event.profile && event.profile !== profileKey) return;
      if (event.fromSkillsSync) {
        const currentKey = activeKeyRef.current;
        if ((inFlightCatalogCountByKey.get(currentKey) ?? 0) > 0) return;
        if (isRecentlyFetchedByFocus(currentKey, Date.now())) return;
      }
      void fetchCatalog(true);
    };
    invalidationListeners.add(onInvalidate);
    return () => {
      invalidationListeners.delete(onInvalidate);
    };
  }, [fetchCatalog, profileKey]);

  useEffect(() => {
    if (!enabled || typeof window === "undefined") return;
    const onFocus = () => {
      const currentKey = activeKeyRef.current;
      if ((inFlightCatalogCountByKey.get(currentKey) ?? 0) > 0) return;
      const now = Date.now();
      const last = lastCatalogAttemptByKey.get(currentKey) ?? 0;
      if (now - last < CATALOG_FOCUS_REFETCH_MIN_GAP_MS) return;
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
