// What each route needs before it can paint without a skeleton. Registered
// once at startup; lib/route-hold.ts runs these on every press and holds the
// old screen until they settle (max 300ms).
//
// Rule: only prefetch what is NOT cached yet. Cached data (fresh or stale)
// renders immediately and refreshes in the background (SWR), so it must never
// delay a navigation.
import type { QueryClient } from "@tanstack/react-query";
import type { SessionsResponse } from "@hermes/protocol";
import { prefetchSessionMessages } from "@/hooks/use-sessions";
import { configQueryOptions } from "@/hooks/use-config";
import { envQueryOptions } from "@/hooks/use-env";
import { skillsQueryOptions } from "@/hooks/use-skills";
import { registerRoutePrefetcher } from "./route-hold";

export interface RoutePrefetchDeps {
  queryClient: QueryClient;
  activeProfile: () => string;
  /** pathname -> lazy route chunk loader (same import() as React.lazy uses). */
  routeChunk: (pathname: string) => (() => Promise<unknown>) | null;
  /** Current value of the active-session atom. */
  activeSessionId?: () => string | null;
}

function ensureQuery(qc: QueryClient, options: { queryKey: readonly unknown[]; queryFn: (ctx: { signal?: AbortSignal }) => Promise<unknown> }) {
  if (qc.getQueryData(options.queryKey) !== undefined) return null;
  return qc.prefetchQuery(options as Parameters<QueryClient["prefetchQuery"]>[0]);
}

/** Is `id` a persisted session the REST API knows (vs. a live gateway id)? */
export function isKnownSession(qc: QueryClient, profile: string, id: string): boolean {
  return qc
    .getQueriesData<SessionsResponse>({ queryKey: ["sessions", profile] })
    .some(([, page]) => page?.sessions?.some((session) => session.id === id) ?? false);
}

export function prefetchSessionIfNeeded(qc: QueryClient, profile: string, id: string): Promise<void> | null {
  if (qc.getQueryData(["session-messages", profile, id]) !== undefined) return null;
  if (!isKnownSession(qc, profile, id)) return null;
  return prefetchSessionMessages(qc, profile, id);
}

export function installRoutePrefetchers({ queryClient: qc, activeProfile, routeChunk, activeSessionId }: RoutePrefetchDeps): () => void {
  // Once a chunk has loaded, navigating to its route stays synchronous.
  const loadedChunks = new Set<() => Promise<unknown>>();
  const disposers = [
    // Route code: start the lazy chunk on press.
    registerRoutePrefetcher((pathname) => {
      const load = routeChunk(pathname);
      if (!load || loadedChunks.has(load)) return null;
      return load().then(() => {
        loadedChunks.add(load);
      });
    }),

    registerRoutePrefetcher((pathname) => {
      const match = /^\/tasks\/([^/]+)$/.exec(pathname);
      if (!match) return null;
      let id: string;
      try {
        id = decodeURIComponent(match[1]);
      } catch {
        return null;
      }
      // The caller already switched the conversation through the active-session
      // atom (sidebar, #53). Holding the URL now would only render the detail
      // page twice; useOpenSession prefetches before it sets the atom.
      if (activeSessionId?.() === id) return null;
      return prefetchSessionIfNeeded(qc, activeProfile(), id);
    }),

    registerRoutePrefetcher((pathname) => {
      const profile = activeProfile();
      if (pathname === "/models") {
        const work = [ensureQuery(qc, configQueryOptions(profile)), ensureQuery(qc, envQueryOptions(profile))].filter(Boolean);
        return work.length ? Promise.all(work) : null;
      }
      if (pathname === "/skills") return ensureQuery(qc, skillsQueryOptions(profile));
      if (pathname === "/common" || pathname === "/config") return ensureQuery(qc, configQueryOptions(profile));
      return null;
    }),
  ];
  return () => disposers.forEach((dispose) => dispose());
}
