import { useQueries } from "@tanstack/react-query";
import { FsListResponse } from "@hermes/protocol";
import { wireProfile, withProfileQuery } from "@/lib/session-profile";
import { fetchJSON } from "@/lib/transport";
import { normalizeWorkspacePath } from "@/lib/workspaces";

/** ok：文件夹在；missing：被移走、删掉或不是文件夹；unknown：还没查完或查不了。 */
export type FolderStatus = "ok" | "missing" | "unknown";

const MISSING_CODES = new Set(["ENOENT", "ENOTDIR"]);

/** `/api/fs/list` 的结果 → 文件夹状态。内核找不到目录时回 HTTP 200 + `error: ENOENT`。 */
export function folderStatusFromListing(listing: { error?: string | null } | null | undefined): FolderStatus {
  if (!listing) return "unknown";
  return listing.error && MISSING_CODES.has(listing.error) ? "missing" : "ok";
}

export function folderStatusQueryKey(path: string, profile?: string | null) {
  return ["folder-status", normalizeWorkspacePath(path), wireProfile(profile) ?? ""] as const;
}

/**
 * 查一组文件夹还在不在。走内核的 `/api/fs/list`，并带上档案：SSH 档案查的是远程机器，
 * 连远程 Hermes 时查的是远程机器上的路径。窗口重新获得焦点时重查（用户可能刚在访达里
 * 把文件夹挪回来）。
 */
export function useFolderStatuses(
  paths: readonly string[],
  profile?: string | null,
): Record<string, FolderStatus> {
  const unique = Array.from(new Set(paths.map(normalizeWorkspacePath).filter(Boolean)));
  const results = useQueries({
    queries: unique.map((path) => ({
      queryKey: folderStatusQueryKey(path, profile),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        fetchJSON(
          withProfileQuery(`/api/fs/list?path=${encodeURIComponent(path)}`, profile),
          { signal },
          FsListResponse,
        ),
      staleTime: 15_000,
      gcTime: 60_000,
      retry: false,
      refetchOnWindowFocus: true,
    })),
  });
  const statuses: Record<string, FolderStatus> = {};
  unique.forEach((path, index) => {
    const result = results[index];
    statuses[path] = result?.isError ? "unknown" : folderStatusFromListing(result?.data);
  });
  return statuses;
}

export function useFolderStatus(path: string | null | undefined, profile?: string | null): FolderStatus {
  const normalized = normalizeWorkspacePath(path);
  const statuses = useFolderStatuses(normalized ? [normalized] : [], profile);
  return normalized ? statuses[normalized] ?? "unknown" : "unknown";
}
