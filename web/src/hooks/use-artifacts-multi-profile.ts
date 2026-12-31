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
  hasNextPage: boolean;
  loadMore: () => void;
  refetch: () => Promise<void>;
}

/**
 * Unified data loader for `/artifacts`:
 * - Single-profile mode delegates directly to `useInfiniteArtifactsList` with full
 *   `limit + offset` cursor pagination.
 * - Multi-profile `"__all__"` mode aggregates across every profile via parallel
 *   `useQueries`, binds immutable `ownerProfile` per response, and merges results
 *   sorted by `updated_at` descending.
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
  const [limitState, setLimitState] = useState<{ key: string; limit: number }>({
    key: filterResetKey,
    limit: ARTIFACTS_LIBRARY_PAGE_SIZE,
  });
  const perProfileLimit =
    limitState.key === filterResetKey ? limitState.limit : ARTIFACTS_LIBRARY_PAGE_SIZE;

  useEffect(() => {
    setLimitState((prev) =>
      prev.key === filterResetKey
        ? prev
        : { key: filterResetKey, limit: ARTIFACTS_LIBRARY_PAGE_SIZE },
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

  useArtifactWsSync();
  const multiEnabled = enabled && isAllProfilesMode && runtime.isBackendReady();
  const multiQueries = useQueries({
    queries: isAllProfilesMode
      ? profileNames.map((profileName) => {
          const queryFilter = {
            q: q?.trim() || undefined,
            kind: kind || undefined,
            source: source && source !== "all" ? source : undefined,
            project: project || undefined,
            limit: perProfileLimit,
          };
          return {
            queryKey: artifactKeys.list(profileName, queryFilter),
            queryFn: ({ signal }: { signal: AbortSignal }) =>
              listArtifacts({ ...queryFilter, offset: 0, profile: profileName }, signal),
            enabled: multiEnabled,
            staleTime: 15_000,
            refetchOnMount: "always" as const,
            retry: (count: number, error: unknown) => !isHttpNotFoundError(error) && count < 1,
          };
        })
      : [],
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

  const loadMoreMulti = useCallback(() => {
    if (multiQueries.some((q) => q.isFetching)) return;
    setLimitState((prev) => ({
      key: filterResetKey,
      limit:
        (prev.key === filterResetKey ? prev.limit : ARTIFACTS_LIBRARY_PAGE_SIZE) +
        ARTIFACTS_LIBRARY_PAGE_SIZE,
    }));
  }, [filterResetKey, multiQueries]);

  const refetchMulti = useCallback(async () => {
    await Promise.allSettled(multiQueries.map((q) => q.refetch()));
  }, [multiQueries]);

  const multiResult = useMemo<ArtifactsLibraryDataResult>(() => {
    const merged: OwnedArtifactSummary[] = [];
    const projectSet = new Set<string>();
    const countsByKind: Record<string, number> = {};
    let hasCounts = false;
    let totalCount = 0;
    let hasNextPage = false;

    multiQueries.forEach((query, idx) => {
      const ownerProfile = profileNames[idx];
      const data = query.data as ArtifactListResponse | undefined;
      if (!ownerProfile || !data) return;

      const seenInProfile = new Set<string>();
      for (const item of data.items) {
        if (seenInProfile.has(item.slug)) continue;
        seenInProfile.add(item.slug);
        merged.push({
          item,
          ownerProfile,
          key: `${ownerProfile}:${item.slug}`,
        });
      }
      totalCount += Math.max(data.total, seenInProfile.size);
      if (data.items.length < data.total && data.items.length >= perProfileLimit) {
        hasNextPage = true;
      }
      for (const proj of data.projects ?? []) {
        if (proj) projectSet.add(proj);
      }
      if (data.counts_by_kind) {
        hasCounts = true;
        for (const [k, v] of Object.entries(data.counts_by_kind)) {
          if (Number.isFinite(v)) {
            countsByKind[k] = (countsByKind[k] ?? 0) + v;
          }
        }
      }
    });

    merged.sort((a, b) => {
      const diff = parseTimestampMs(b.item) - parseTimestampMs(a.item);
      if (diff !== 0) return diff;
      const strDiff = (b.item.updated_at || "").localeCompare(a.item.updated_at || "");
      if (strDiff !== 0) return strDiff;
      return a.key.localeCompare(b.key);
    });

    const isLoading = multiQueries.length > 0 && multiQueries.every((q) => q.isLoading);
    const isFetching = multiQueries.some((q) => q.isFetching);
    const isError = multiQueries.length > 0 && multiQueries.every((q) => q.isError);
    const isSuccess =
      multiQueries.length > 0 &&
      multiQueries.some((q) => q.isSuccess) &&
      !multiQueries.some((q) => q.isPending);
    const firstError = multiQueries.find((q) => q.error)?.error ?? null;

    return {
      isAllProfilesMode: true,
      items: merged,
      totalCount: Math.max(totalCount, merged.length),
      projects: projectSet.size > 0 ? [...projectSet].sort((a, b) => a.localeCompare(b)) : undefined,
      countsByKind: hasCounts ? countsByKind : undefined,
      pageCount: Math.max(1, Math.round(perProfileLimit / ARTIFACTS_LIBRARY_PAGE_SIZE)),
      isLoading,
      isFetching,
      isFetchingNextPage: isFetching && perProfileLimit > ARTIFACTS_LIBRARY_PAGE_SIZE,
      isFetchNextPageError: false,
      isSuccess,
      isError,
      error: firstError,
      hasNextPage,
      loadMore: loadMoreMulti,
      refetch: refetchMulti,
    };
  }, [loadMoreMulti, multiQueries, perProfileLimit, profileNames, refetchMulti]);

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
