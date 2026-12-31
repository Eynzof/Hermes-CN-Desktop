import { useEffect, useState } from "react";
import { FsListResponse } from "@hermes/protocol";
import { withProfileQuery } from "@/lib/session-profile";
import { fetchJSON } from "@/lib/transport";
import type { WorkspaceFsEntry } from "@/lib/composer-mentions";

const GIT_STATUS_TTL_MS = 30_000;
const gitStatusCache = new Map<string, { value: boolean; fetchedAt: number }>();

/** Reuse Core/Desktop's existing `/api/fs/list` endpoint for workspace mention fallback search. */
export async function listWorkspaceFsEntries(
  dirPath: string,
  profile?: string,
): Promise<WorkspaceFsEntry[]> {
  const clean = dirPath.trim();
  if (!clean) return [];
  const data = await fetchJSON(
    withProfileQuery(`/api/fs/list?path=${encodeURIComponent(clean)}`, profile),
    undefined,
    FsListResponse,
  );
  return (data.entries ?? []).map((entry) => ({
    name: entry.name,
    path: entry.path,
    isDir: entry.is_dir,
  }));
}

/**
 * Lightweight cached probe for whether `workspacePath` is inside a Git repository,
 * reusing Core's existing `GET /api/git/review/rev-parse` endpoint (no new API).
 * Uses a module-level TTL cache so isolated / SSR renders work without a QueryClient.
 */
export function useWorkspaceGitStatus(
  workspacePath?: string | null,
  profile?: string,
): boolean | undefined {
  const clean = workspacePath?.trim() || "";
  const owner = profile?.trim() || undefined;
  const cacheKey = owner ? `${owner}:${clean}` : clean;
  const [isGitRepo, setIsGitRepo] = useState<boolean | undefined>(() => {
    if (!clean) return false;
    const cached = gitStatusCache.get(cacheKey);
    return cached && Date.now() - cached.fetchedAt < GIT_STATUS_TTL_MS ? cached.value : undefined;
  });

  useEffect(() => {
    if (!clean) {
      setIsGitRepo(false);
      return;
    }
    const cached = gitStatusCache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < GIT_STATUS_TTL_MS) {
      setIsGitRepo(cached.value);
      return;
    }
    const controller = new AbortController();
    let cancelled = false;
    const runProbe = () => {
      if (cancelled) return;
      void fetchJSON<{ sha?: string; ok?: boolean }>(
        withProfileQuery(`/api/git/review/rev-parse?path=${encodeURIComponent(clean)}`, owner),
        { signal: controller.signal },
      )
        .then((res) => {
          if (cancelled) return;
          const next = Boolean(res && (res.sha || res.ok !== false));
          gitStatusCache.set(cacheKey, { value: next, fetchedAt: Date.now() });
          setIsGitRepo(next);
        })
        .catch(() => {
          if (cancelled) return;
          gitStatusCache.set(cacheKey, { value: false, fetchedAt: Date.now() });
          setIsGitRepo(false);
        });
    };
    if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
      const rafId = window.requestAnimationFrame(runProbe);
      return () => {
        cancelled = true;
        window.cancelAnimationFrame(rafId);
        controller.abort();
      };
    }
    runProbe();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [cacheKey, clean, owner]);

  return isGitRepo;
}
