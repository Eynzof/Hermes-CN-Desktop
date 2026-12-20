import { useCallback, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { getGatewayClient } from "@/lib/gateway-client";
import { sessionProfileOf, wireProfile } from "@/lib/session-profile";
import {
  changeSessionWorkingDirectory,
  moveStoredSessionWorkspace,
  relocateSessionWorkspaces,
  SessionWorkspaceError,
  type GatewayRequest,
  type RelocateOutcome,
  type WorkspaceChangeResult,
} from "@/lib/session-workspace";
import {
  moveSessionWorkspaces,
  normalizeWorkspacePath,
  replaceWorkspaceProjectFolder,
  sessionIdsInWorkspace,
  type WorkspaceProject,
} from "@/lib/workspaces";
import { FsListResponse, type SessionSummary } from "@hermes/protocol";
import { fetchJSON } from "@/lib/transport";
import { folderStatusFromListing, folderStatusQueryKey } from "@/hooks/use-folder-status";

export interface ChangeCwdArgs {
  cwd: string;
  runtimeSessionId?: string | null;
  storedSessionId?: string | null;
  profile?: string | null;
  busy?: boolean;
  /** 这个对话在本地的所有 id（网关 id、存档 id），改完一起指到新文件夹。 */
  sessionIds?: Array<string | null | undefined>;
}

export interface MoveSessionArgs {
  sessionId: string;
  profile?: string | null;
  busy?: boolean;
}

/**
 * 对话 / 项目文件夹的改动：先经内核改对话的 cwd，成功后再改本地记录，最后刷新
 * 会话查询，让对话页和项目页读到新目录。
 */
export function useWorkspaceActions() {
  const queryClient = useQueryClient();
  const request = useCallback<GatewayRequest>(
    (method, params) => getGatewayClient().request(method, params),
    [],
  );

  const refresh = useCallback((paths: string[] = [], moved?: { ids: Array<string | null | undefined>; cwd: string }) => {
    if (moved) {
      // 先把缓存里的 cwd 换掉，对话页、项目页马上看到新目录；随后再从内核重取。
      const ids = new Set(moved.ids.filter((id): id is string => Boolean(id?.trim())));
      queryClient.setQueriesData<{ id?: string; cwd?: string | null } | undefined>(
        { queryKey: ["session"] },
        (data) => (data && data.id && ids.has(data.id) ? { ...data, cwd: moved.cwd } : data),
      );
      queryClient.setQueriesData<{ sessions?: SessionSummary[] } | undefined>(
        { queryKey: ["sessions"] },
        (data) => (data?.sessions?.some((row) => ids.has(row.id))
          ? { ...data, sessions: data.sessions.map((row) => (ids.has(row.id) ? { ...row, cwd: moved.cwd } : row)) }
          : data),
      );
    }
    void queryClient.invalidateQueries({ queryKey: ["session"] });
    void queryClient.invalidateQueries({ queryKey: ["sessions"] });
    for (const path of paths) void queryClient.invalidateQueries({ queryKey: folderStatusQueryKey(path) });
  }, [queryClient]);

  /** 选好的文件夹先确认存在（手输的路径可能打错）；查不了时放行，交给内核再校验。 */
  const verifyFolder = useCallback(async (path: string): Promise<string> => {
    const folder = normalizeWorkspacePath(path);
    if (!folder) throw new SessionWorkspaceError("failed", "请选择一个文件夹。");
    let listing: { error?: string | null } | null = null;
    try {
      listing = await fetchJSON(`/api/fs/list?path=${encodeURIComponent(folder)}`, {}, FsListResponse);
    } catch {
      return folder;
    }
    if (folderStatusFromListing(listing) === "missing") {
      throw new SessionWorkspaceError("missing", `文件夹不存在：${folder}。请重新选择文件夹。`);
    }
    return folder;
  }, []);

  const changeSessionCwd = useCallback(async (args: ChangeCwdArgs): Promise<WorkspaceChangeResult> => {
    const result = await changeSessionWorkingDirectory(request, {
      cwd: args.cwd,
      runtimeSessionId: args.runtimeSessionId,
      storedSessionId: args.storedSessionId,
      profile: wireProfile(args.profile),
      busy: args.busy,
    });
    const ids = [...(args.sessionIds ?? []), args.runtimeSessionId, args.storedSessionId];
    moveSessionWorkspaces(ids, result.cwd);
    refresh([result.cwd], { ids, cwd: result.cwd });
    return result;
  }, [refresh, request]);

  const moveSessionToProject = useCallback(async (
    args: MoveSessionArgs,
    project: WorkspaceProject,
  ): Promise<WorkspaceChangeResult> => {
    if (!project.path) {
      throw new SessionWorkspaceError("failed", `项目「${project.name}」还没有文件夹，先给它添加一个文件夹。`);
    }
    const result = await moveStoredSessionWorkspace(request, {
      sessionKey: args.sessionId,
      cwd: project.path,
      profile: wireProfile(args.profile ?? sessionProfileOf(args.sessionId)),
      busy: args.busy,
    });
    moveSessionWorkspaces([args.sessionId], result.cwd);
    refresh([result.cwd], { ids: [args.sessionId], cwd: result.cwd });
    return result;
  }, [refresh, request]);

  /** 项目的一个文件夹挪了位置：换成新路径，原来记在旧路径下的对话一起迁过去。 */
  const relocateProjectFolder = useCallback(async (
    project: WorkspaceProject,
    fromPath: string,
    toPath: string,
    knownSessions: readonly SessionSummary[] = [],
  ): Promise<RelocateOutcome> => {
    const from = normalizeWorkspacePath(fromPath);
    await verifyFolder(toPath);
    // 本地记录过的对话，加上会话列表里内核记的 cwd 就是旧文件夹的对话。
    const rows = new Map(knownSessions.map((session) => [session.id, session]));
    const keys = new Set(sessionIdsInWorkspace(from));
    for (const session of knownSessions) {
      if (normalizeWorkspacePath(session.cwd) === from) keys.add(session.id);
    }
    const targets = Array.from(keys, (sessionKey) => ({
      sessionKey,
      profile: wireProfile(rows.get(sessionKey)?.profile ?? sessionProfileOf(sessionKey)),
    }));
    const outcome = targets.length > 0
      ? await relocateSessionWorkspaces(request, targets, toPath)
      : { moved: [], skipped: [], failed: [], cwd: toPath.trim() };
    replaceWorkspaceProjectFolder(project.id, fromPath, outcome.cwd);
    moveSessionWorkspaces([...outcome.moved, ...outcome.skipped], outcome.cwd);
    refresh([fromPath, outcome.cwd], { ids: outcome.moved, cwd: outcome.cwd });
    return outcome;
  }, [refresh, request, verifyFolder]);

  return useMemo(
    () => ({ verifyFolder, changeSessionCwd, moveSessionToProject, relocateProjectFolder, refreshFolders: refresh }),
    [changeSessionCwd, moveSessionToProject, refresh, relocateProjectFolder, verifyFolder],
  );
}
