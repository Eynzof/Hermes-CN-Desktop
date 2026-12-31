import { useCallback, useEffect, useMemo, useState } from "react";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import type { ArtifactListResponse, ArtifactSource, ArtifactSummary } from "@hermes/protocol";
import {
  ARTIFACTS_LIBRARY_PAGE_SIZE,
  artifactKeys,
  isHttpNotFoundError,
  listArtifacts,
  reindexArtifacts,
  useArtifactWsSync,
  useInfiniteArtifactsList,
} from "@/hooks/use-artifacts";
import { runtime } from "@/lib/runtime";

export const ALL_PROFILES_FILTER = "__all__";
const MULTI_PROFILE_PAGE_SIZE = Math.min(ARTIFACTS_LIBRARY_PAGE_SIZE, 200);

export interface OwnedArtifactSummary {
  item: ArtifactSummary;
  /** Immutable owner profile bound to the API query (never derived from manifest JSON). */
  ownerProfile: string;
  /** Composite key `${ownerProfile}:${slug}` to keep same-slug cross-profile items distinct. */
  key: string;
}

export function profileDisplayLabel(profile: string): string {
  return profile === "default" ? "默认档案" : profile;
}

export function profileBadgeLabel(profile: string): string {
  return profile === "default" ? "默认" : profile;
}

function parseTimestampMs(item: ArtifactSummary): number {
  const primary = Date.parse(item.updated_at);
  if (Number.isFinite(primary)) return primary;
  const fallback = Date.parse(item.created_at);
  return Number.isFinite(fallback) ? fallback : 0;
}

export interface ArtifactsLibraryQueryParams {
  profileFilter: string;
  profileNames: readonly string[];
  activeProfile: string;
  q?: string;
  kind?: string;
  source?: "all" | ArtifactSource;
  project?: string;
  enabled: boolean;
}

export interface ArtifactsLibraryDataResult {
  isAllProfilesMode: boolean;
  items: OwnedArtifactSummary[];
  totalCount: number;
  projects: string[] | undefined;
  countsByKind: Record<string, number> | undefined;
  pageCount: number;
  isLoading: boolean;
  isFetching: boolean;
  isFetchingNextPage: boolean;
  isFetchNextPageError: boolean;
  isSuccess: boolean;
  isError: boolean;
  error: unknown;
  partialFailedProfiles: string[];
  partialError: unknown;
  hasNextPage: boolean;
  loadMore: () => void;
  refetch: () => Promise<void>;
}

interface PageSlot {
  profile: string;
  pageIndex: number;
  offset: number;
}

/**
 * Unified data loader for `/artifacts`:
 * - Single-profile mode delegates directly to `useInfiniteArtifactsList` with full
 *   `limit + offset` cursor pagination.
 * - Multi-profile `"__all__"` mode paginates each profile independently via fixed-size
 *   `offset` cursors (`limit <= 200`, matching Core's clamp), preserves already-loaded
 *   pages across Load More and next-page errors without unmounting the grid, binds
 *   immutable `ownerProfile` per response, and surfaces non-blocking partial-profile
 *   failures when other profiles succeed.
 */
export function useArtifactsLibraryData({
  profileFilter,
  profileNames,
  activeProfile,
  q,
  kind,
  source,
  project,
  enabled,
}: ArtifactsLibraryQueryParams): ArtifactsLibraryDataResult {
  const isAllProfilesMode = profileFilter === ALL_PROFILES_FILTER && profileNames.length > 1;
  const singleProfile = isAllProfilesMode ? activeProfile : profileFilter;

  const filterResetKey = `${profileFilter}|${profileNames.join(",")}|${q ?? ""}|${kind ?? ""}|${source ?? "all"}|${project ?? ""}`;
  const [pagesState, setPagesState] = useState<{
    key: string;
    counts: Record<string, number>;
  }>({
    key: filterResetKey,
    counts: {},
  });
  const pagesByProfile = useMemo(
    () => (pagesState.key === filterResetKey ? pagesState.counts : {}),
    [filterResetKey, pagesState],
  );

  useEffect(() => {
    setPagesState((prev) =>
      prev.key === filterResetKey ? prev : { key: filterResetKey, counts: {} },
    );
  }, [filterResetKey]);

  const singleQuery = useInfiniteArtifactsList(
    {
      q,
      kind,
      source,
      project,
      limit: ARTIFACTS_LIBRARY_PAGE_SIZE,
      profile: singleProfile,
    },
    { enabled: enabled && !isAllProfilesMode },
  );

  const pageSlots = useMemo<PageSlot[]>(() => {
    if (!isAllProfilesMode) return [];
    const slots: PageSlot[] = [];
    for (const profileName of profileNames) {
      const count = Math.max(1, pagesByProfile[profileName] ?? 1);
      for (let pageIndex = 0; pageIndex < count; pageIndex += 1) {
        slots.push({
          profile: profileName,
          pageIndex,
          offset: pageIndex * MULTI_PROFILE_PAGE_SIZE,
        });
      }
    }
    return slots;
  }, [isAllProfilesMode, pagesByProfile, profileNames]);

  useArtifactWsSync();
  const multiEnabled = enabled && isAllProfilesMode && runtime.isBackendReady();
  const baseFilter = useMemo(
    () => ({
      q: q?.trim() || undefined,
      kind: kind || undefined,
      source: source && source !== "all" ? source : undefined,
      project: project || undefined,
      limit: MULTI_PROFILE_PAGE_SIZE,
    }),
    [kind, project, q, source],
  );

  const multiQueries = useQueries({
    queries: pageSlots.map((slot) => {
      const queryFilter = { ...baseFilter, offset: slot.offset };
      return {
        queryKey: artifactKeys.list(slot.profile, queryFilter),
        queryFn: ({ signal }: { signal: AbortSignal }) =>
          listArtifacts({ ...queryFilter, profile: slot.profile }, signal),
        enabled: multiEnabled,
        staleTime: 15_000,
        refetchOnMount: "always" as const,
        retry: (count: number, error: unknown) => !isHttpNotFoundError(error) && count < 1,
      };
    }),
  });

  const singleResult = useMemo<ArtifactsLibraryDataResult>(() => {
    const pages = singleQuery.data?.pages;
    const items: OwnedArtifactSummary[] = [];
    if (pages && pages.length > 0) {
      const seen = new Set<string>();
      for (const page of pages) {
        for (const item of page.items) {
          if (seen.has(item.slug)) continue;
          seen.add(item.slug);
          items.push({
            item,
            ownerProfile: singleProfile,
            key: `${singleProfile}:${item.slug}`,
          });
        }
      }
    }
    const latestPage = pages && pages.length > 0 ? pages[pages.length - 1] : undefined;
    const firstPage = pages?.[0];
    const totalCount = Math.max(latestPage?.total ?? firstPage?.total ?? 0, items.length);
    return {
      isAllProfilesMode: false,
      items,
      totalCount,
      projects: latestPage?.projects ?? firstPage?.projects,
      countsByKind: latestPage?.counts_by_kind ?? firstPage?.counts_by_kind,
      pageCount: pages?.length ?? 0,
      isLoading: singleQuery.isLoading,
      isFetching: singleQuery.isFetching,
      isFetchingNextPage: singleQuery.isFetchingNextPage,
      isFetchNextPageError: singleQuery.isFetchNextPageError,
      isSuccess: singleQuery.isSuccess,
      isError: singleQuery.isError,
      error: singleQuery.error,
      partialFailedProfiles: [],
      partialError: null,
      hasNextPage: singleQuery.hasNextPage,
      loadMore: () => {
        if (singleQuery.isFetching) return;
        void singleQuery.fetchNextPage({ cancelRefetch: false });
      },
      refetch: async () => {
        await singleQuery.refetch();
      },
    };
  }, [singleProfile, singleQuery]);

  const multiAnalysis = useMemo(() => {
    const byProfile = new Map<
      string,
      Array<{ slot: PageSlot; query: (typeof multiQueries)[number] }>
    >();
    pageSlots.forEach((slot, idx) => {
      const query = multiQueries[idx];
      if (!query) return;
      const list = byProfile.get(slot.profile);
      if (list) list.push({ slot, query });
      else byProfile.set(slot.profile, [{ slot, query }]);
    });

    const merged: OwnedArtifactSummary[] = [];
    const projectSet = new Set<string>();
    const countsByKind: Record<string, number> = {};
    let hasCounts = false;
    let totalCount = 0;
    const profilesWithMore: string[] = [];
    let hasInFlightNextPage = false;
    const failedPage0: Array<{ profile: string; error: unknown }> = [];
    const failedExtraQueries: Array<(typeof multiQueries)[number]> = [];
    let succeededPage0Count = 0;
    let pendingPage0Count = 0;
    let loadingPage0Count = 0;
    let maxPages = 0;

    for (const profileName of profileNames) {
      const entries = byProfile.get(profileName) ?? [];
      if (entries.length === 0) continue;
      if (entries.length > maxPages) maxPages = entries.length;

      const page0 = entries[0]!;
      if (page0.query.isLoading) loadingPage0Count += 1;
      if (page0.query.isPending) pendingPage0Count += 1;
      if (page0.query.isSuccess) succeededPage0Count += 1;
      if (page0.query.isError) {
        failedPage0.push({ profile: profileName, error: page0.query.error });
      }

      const seenInProfile = new Set<string>();
      let latestPageData: ArtifactListResponse | undefined;
      let latestPageOffset = 0;
      for (const entry of entries) {
        if (entry.slot.pageIndex > 0 && entry.query.isError) {
          failedExtraQueries.push(entry.query);
        }
        const data = entry.query.data as ArtifactListResponse | undefined;
        if (!data) continue;
        latestPageData = data;
        latestPageOffset = entry.slot.offset;
        for (const item of data.items) {
          if (seenInProfile.has(item.slug)) continue;
          seenInProfile.add(item.slug);
          merged.push({
            item,
            ownerProfile: profileName,
            key: `${profileName}:${item.slug}`,
          });
        }
      }

      if (latestPageData) {
        totalCount += Math.max(latestPageData.total, seenInProfile.size);
        for (const proj of latestPageData.projects ?? []) {
          if (proj) projectSet.add(proj);
        }
        if (latestPageData.counts_by_kind) {
          hasCounts = true;
          for (const [k, v] of Object.entries(latestPageData.counts_by_kind)) {
            if (Number.isFinite(v)) {
              countsByKind[k] = (countsByKind[k] ?? 0) + v;
            }
          }
        }
      }

      const lastEntry = entries[entries.length - 1]!;
      const lastData = lastEntry.query.data as ArtifactListResponse | undefined;
      if (
        lastData &&
        lastData.items.length > 0 &&
        lastEntry.slot.offset + lastData.items.length < lastData.total
      ) {
        profilesWithMore.push(profileName);
      } else if (
        !lastData &&
        lastEntry.slot.pageIndex > 0 &&
        lastEntry.query.isFetching &&
        latestPageData &&
        latestPageData.items.length > 0 &&
        latestPageOffset + latestPageData.items.length < latestPageData.total
      ) {
        hasInFlightNextPage = true;
      }
    }

    merged.sort((a, b) => {
      const diff = parseTimestampMs(b.item) - parseTimestampMs(a.item);
      if (diff !== 0) return diff;
      const strDiff = (b.item.updated_at || "").localeCompare(a.item.updated_at || "");
      if (strDiff !== 0) return strDiff;
      return a.key.localeCompare(b.key);
    });

    const page0Total = profileNames.length;
    const isLoading = page0Total > 0 && succeededPage0Count === 0 && loadingPage0Count > 0;
    const isFetching = multiQueries.some((q) => q.isFetching);
    const isFetchingNextPage = pageSlots.some(
      (slot, idx) => slot.pageIndex > 0 && Boolean(multiQueries[idx]?.isFetching),
    );
    const isFetchNextPageError = failedExtraQueries.length > 0;
    const isError = page0Total > 0 && failedPage0.length === page0Total;
    const partialFailedProfiles = !isError ? failedPage0.map((entry) => entry.profile) : [];
    const partialError = partialFailedProfiles.length > 0 ? (failedPage0[0]?.error ?? null) : null;
    const isSuccess = page0Total > 0 && succeededPage0Count > 0 && pendingPage0Count === 0;
    const error = isFetchNextPageError
      ? (failedExtraQueries[0]?.error ?? null)
      : (failedPage0[0]?.error ?? null);

    return {
      merged,
      totalCount: Math.max(totalCount, merged.length),
      projects: projectSet.size > 0 ? [...projectSet].sort((a, b) => a.localeCompare(b)) : undefined,
      countsByKind: hasCounts ? countsByKind : undefined,
      pageCount: maxPages,
      isLoading,
      isFetching,
      isFetchingNextPage,
      isFetchNextPageError,
      isSuccess,
      isError,
      error,
      partialFailedProfiles,
      partialError,
      hasNextPage: profilesWithMore.length > 0 || hasInFlightNextPage,
      profilesWithMore,
      failedExtraQueries,
    };
  }, [multiQueries, pageSlots, profileNames]);

  const loadMoreMulti = useCallback(() => {
    if (multiAnalysis.isFetching) return;
    if (multiAnalysis.failedExtraQueries.length > 0) {
      void Promise.allSettled(multiAnalysis.failedExtraQueries.map((q) => q.refetch()));
      return;
    }
    if (multiAnalysis.profilesWithMore.length === 0) return;
    const targets = multiAnalysis.profilesWithMore;
    setPagesState((prev) => {
      const baseCounts = prev.key === filterResetKey ? prev.counts : {};
      const nextCounts: Record<string, number> = { ...baseCounts };
      for (const profileName of targets) {
        nextCounts[profileName] = Math.max(1, nextCounts[profileName] ?? 1) + 1;
      }
      return { key: filterResetKey, counts: nextCounts };
    });
  }, [filterResetKey, multiAnalysis.failedExtraQueries, multiAnalysis.isFetching, multiAnalysis.profilesWithMore]);

  const refetchMulti = useCallback(async () => {
    await Promise.allSettled(multiQueries.map((q) => q.refetch()));
  }, [multiQueries]);

  const multiResult = useMemo<ArtifactsLibraryDataResult>(
    () => ({
      isAllProfilesMode: true,
      items: multiAnalysis.merged,
      totalCount: multiAnalysis.totalCount,
      projects: multiAnalysis.projects,
      countsByKind: multiAnalysis.countsByKind,
      pageCount: multiAnalysis.pageCount,
      isLoading: multiAnalysis.isLoading,
      isFetching: multiAnalysis.isFetching,
      isFetchingNextPage: multiAnalysis.isFetchingNextPage,
      isFetchNextPageError: multiAnalysis.isFetchNextPageError,
      isSuccess: multiAnalysis.isSuccess,
      isError: multiAnalysis.isError,
      error: multiAnalysis.error,
      partialFailedProfiles: multiAnalysis.partialFailedProfiles,
      partialError: multiAnalysis.partialError,
      hasNextPage: multiAnalysis.hasNextPage,
      loadMore: loadMoreMulti,
      refetch: refetchMulti,
    }),
    [loadMoreMulti, multiAnalysis, refetchMulti],
  );

  return isAllProfilesMode ? multiResult : singleResult;
}

export function useReindexAllArtifacts() {
  const queryClient = useQueryClient();
  const [isPending, setIsPending] = useState(false);

  const reindexProfiles = useCallback(
    async (profiles: readonly string[]) => {
      setIsPending(true);
      try {
        const results = await Promise.allSettled(
          profiles.map((profile) => reindexArtifacts({ full: true }, profile)),
        );
        let scanned_sessions = 0;
        let indexed_artifacts = 0;
        let duration_ms = 0;
        let succeeded = 0;
        let firstErr: unknown = null;
        for (const r of results) {
          if (r.status === "fulfilled") {
            succeeded += 1;
            scanned_sessions += r.value.scanned_sessions;
            indexed_artifacts += r.value.indexed_artifacts;
            duration_ms += r.value.duration_ms;
          } else if (!firstErr) {
            firstErr = r.reason;
          }
        }
        await queryClient.invalidateQueries({ queryKey: artifactKeys.all });
        if (succeeded === 0 && firstErr) throw firstErr;
        return { scanned_sessions, indexed_artifacts, duration_ms };
      } finally {
        setIsPending(false);
      }
    },
    [queryClient],
  );

  return { isPending, reindexProfiles };
}
