import { useCallback, useEffect, useMemo, useState } from "react";
import type { CommandsCatalogResult } from "@hermes/protocol";
import { useGateway } from "@/hooks/use-gateway";
import { buildSlashCatalog, type SlashCommandEntry } from "@/lib/slash-catalog";

export interface UseCommandsCatalogOptions {
  sessionId?: string;
  cwd?: string;
  profile?: string | null;
  skillsAvailable?: boolean;
  includeSessionCommands?: boolean;
  enabled?: boolean;
}

const CATALOG_CACHE_TTL_MS = 60_000;
const catalogCache = new Map<string, { data: CommandsCatalogResult | null; fetchedAt: number }>();
const invalidationListeners = new Set<() => void>();

/** Clear cached Core `commands.catalog` snapshots after skill mutations so `/` stays in sync. */
export function invalidateCommandsCatalogCache(): void {
  catalogCache.clear();
  for (const listener of invalidationListeners) listener();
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
  const getCommandsCatalog = gateway?.getCommandsCatalog;
  const connectionState = gateway?.connectionState;
  const cacheKey = `${profile ?? "default"}|${sessionId ?? ""}|${cwd ?? ""}`;

  const [rawCatalog, setRawCatalog] = useState<CommandsCatalogResult | null>(() => {
    const cached = catalogCache.get(cacheKey);
    return cached && Date.now() - cached.fetchedAt < CATALOG_CACHE_TTL_MS ? cached.data : null;
  });
  const [loading, setLoading] = useState(false);

  const fetchCatalog = useCallback(
    async (force = false) => {
      if (!enabled || connectionState !== "open" || typeof getCommandsCatalog !== "function") {
        return;
      }
      const cached = catalogCache.get(cacheKey);
      if (!force && cached && Date.now() - cached.fetchedAt < CATALOG_CACHE_TTL_MS) {
        setRawCatalog(cached.data);
        return;
      }
      setLoading(true);
      try {
        const result = await getCommandsCatalog({
          sessionId,
          cwd: cwd || undefined,
          profile,
        });
        catalogCache.set(cacheKey, { data: result, fetchedAt: Date.now() });
        setRawCatalog(result);
      } catch {
        // Older Core or disconnected gateway: fall back cleanly to built-in catalog.
        catalogCache.set(cacheKey, { data: null, fetchedAt: Date.now() });
        setRawCatalog(null);
      } finally {
        setLoading(false);
      }
    },
    [cacheKey, connectionState, cwd, enabled, getCommandsCatalog, profile, sessionId],
  );

  useEffect(() => {
    const cached = catalogCache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < CATALOG_CACHE_TTL_MS) {
      setRawCatalog(cached.data);
      return;
    }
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
    const onInvalidate = () => {
      void fetchCatalog(true);
    };
    invalidationListeners.add(onInvalidate);
    return () => {
      invalidationListeners.delete(onInvalidate);
    };
  }, [fetchCatalog]);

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
