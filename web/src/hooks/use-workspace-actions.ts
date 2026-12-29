import { useCallback, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { FsListResponse, type SessionSummary } from "@hermes/protocol";
import { getGatewayClient } from "@/lib/gateway-client";
import { persistentSessionIdOf } from "@/lib/session-map";
import { explicitProfile, sessionProfileOf, wireProfile, withProfileQuery } from "@/lib/session-profile";
import { isLegacyBareKeyOwner } from "@/lib/session-ui-state";
import { isAmbiguousBareWorkspaceKey } from "@/lib/workspace-session-guard";
import {
  changeSessionWorkingDirectory,
  moveStoredSessionWorkspace,
  relocateSessionWorkspaces,
  SessionWorkspaceError,
  type GatewayRequest,
  type RelocateOutcome,
  type RelocateSessionTarget,
  type WorkspaceChangeResult,
} from "@/lib/session-workspace";
import { fetchJSON } from "@/lib/transport";
import {
  addWorkspaceProjectFolder,
  isWorkspaceAncestor,
  moveSessionWorkspaces,
  normalizeWorkspacePath,
  projectForWorkspace,
  readWorkspaceProjects,
  replaceWorkspaceProjectFolder,
  sessionRefsInWorkspace,
  type WorkspaceProject,
} from "@/lib/workspaces";
import { folderStatusFromListing } from "@/hooks/use-folder-status";

export interface ChangeCwdArgs {
  cwd: string;
  runtimeSessionId?: string | null;
  storedSessionId?: string | null;
  profile?: string | null;
  busy?: boolean;
  /** 刚停止回复时等内核收尾的时长，见 `ChangeSessionCwdInput.settleMs`。 */
  settleMs?: number;
  /** 这个对话在本地的所有 id（网关 id、存档 id），改完一起指到新文件夹。 */
  sessionIds?: Array<string | null | undefined>;
}

export interface MoveSessionArgs {
  sessionId: string;
  profile?: string | null;
  busy?: boolean;
}

export interface RelocateResult extends RelocateOutcome {
  /** 有对话没迁过去（正在回复或失败）：旧文件夹留在项目里，新文件夹只是追加。 */
  keptOldFolder: boolean;
}

// 内核的存档 id 形如 20261205_013420_b7a8b4。
const STORED_SESSION_ID = /^\d{8}_\d{6}_[0-9a-z]+$/i;

/**
 * 内核返回的 cwd 和本地项目里的写法不同（`~`、大小写、多余分隔符）时，把项目里的那个
 * 文件夹换成内核的写法，免得对话记到新路径后又自动建出一个重复项目。
 */
function adoptKernelSpelling(picked: string, kernelCwd: string): void {
  const from = normalizeWorkspacePath(picked);
  const to = normalizeWorkspacePath(kernelCwd);
  if (!from || !to || from === to) return;
  const projects = readWorkspaceProjects();
  const owner = projectForWorkspace(projects, from);
  if (owner && !projectForWorkspace(projects, to)) replaceWorkspaceProjectFolder(owner.id, from, to);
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

  const refresh = useCallback((
    paths: string[] = [],
    moved?: { ids: Array<string | null | undefined>; cwd: string; profile?: string | null },
  ) => {
    const movedOwner = moved?.profile?.trim() ? explicitProfile(moved.profile) : null;
    if (moved) {
      // 先把目标档案缓存里的 cwd 换掉，对话页、项目页马上看到新目录；随后再从内核重取。
      const ids = new Set(moved.ids.filter((id): id is string => Boolean(id?.trim())));
      const sessionFilter = movedOwner ? { queryKey: ["session", movedOwner] } : { queryKey: ["session"] };
      const listFilter = movedOwner ? { queryKey: ["sessions", movedOwner] } : { queryKey: ["sessions"] };
      const matchesOwner = (rowProfile?: string | null) =>
        !movedOwner || !rowProfile || explicitProfile(rowProfile) === movedOwner;
      queryClient.setQueriesData<{ id?: string; profile?: string | null; cwd?: string | null } | undefined>(
        sessionFilter,
        (data) => (data && data.id && ids.has(data.id) && matchesOwner(data.profile) ? { ...data, cwd: moved.cwd } : data),
      );
      queryClient.setQueriesData<{ sessions?: SessionSummary[] } | undefined>(
        listFilter,
        (data) => (data?.sessions?.some((row) => ids.has(row.id) && matchesOwner(row.profile))
          ? {
              ...data,
              sessions: data.sessions.map((row) =>
                ids.has(row.id) && matchesOwner(row.profile) ? { ...row, cwd: moved.cwd } : row,
              ),
            }
          : data),
      );
    }
    if (movedOwner) {
      void queryClient.invalidateQueries({ queryKey: ["session", movedOwner] });
      void queryClient.invalidateQueries({ queryKey: ["sessions", movedOwner] });
    } else {
      void queryClient.invalidateQueries({ queryKey: ["session"] });
      void queryClient.invalidateQueries({ queryKey: ["sessions"] });
    }
    for (const path of paths) {
      void queryClient.invalidateQueries({ queryKey: ["folder-status", normalizeWorkspacePath(path)] });
    }
  }, [queryClient]);

  /**
   * 选好的文件夹先确认存在（手输的路径可能打错），`~` 开头的换成内核展开后的绝对路径。
   * 查不了时放行，交给内核再校验。`profile` 是查哪个档案的机器（SSH 档案查的是远程）。
   */
  const verifyFolder = useCallback(async (path: string, profile?: string | null): Promise<string> => {
    const folder = normalizeWorkspacePath(path);
    if (!folder) throw new SessionWorkspaceError("failed", "请选择一个文件夹。");
    let listing: { error?: string | null } | null = null;
    try {
      listing = await fetchJSON(
        withProfileQuery(`/api/fs/list?path=${encodeURIComponent(folder)}`, profile),
        {},
        FsListResponse,
      );
    } catch {
      return folder;
    }
    if (folderStatusFromListing(listing) === "missing") {
      throw new SessionWorkspaceError("missing", `文件夹不存在：${folder}。请重新选择文件夹。`);
    }
    if (folder.startsWith("~")) {
      try {
        const wire = wireProfile(profile);
        const info = await request<{ cwd?: string }>("config.get", {
          key: "project",
          cwd: folder,
          ...(wire ? { profile: wire } : {}),
        });
        const expanded = normalizeWorkspacePath(info?.cwd);
        // 内核找不到目录时会退回启动目录，只认结尾对得上的结果。
        const rest = folder.slice(1);
        if (expanded && !expanded.startsWith("~") && (!rest || expanded.endsWith(rest))) return expanded;
      } catch {
        // 留着 ~ 写法，内核迁移时会返回展开后的路径。
      }
    }
    return folder;
  }, [request]);

  const changeSessionCwd = useCallback(async (args: ChangeCwdArgs): Promise<WorkspaceChangeResult> => {
    const owner = args.profile?.trim() || sessionProfileOf(args.storedSessionId ?? args.runtimeSessionId ?? undefined);
    const result = await changeSessionWorkingDirectory(request, {
      cwd: args.cwd,
      runtimeSessionId: args.runtimeSessionId,
      storedSessionId: args.storedSessionId,
      profile: wireProfile(owner),
      busy: args.busy,
      settleMs: args.settleMs,
    });
    adoptKernelSpelling(args.cwd, result.cwd);
    const ids = [...(args.sessionIds ?? []), args.runtimeSessionId, args.storedSessionId];
    moveSessionWorkspaces(ids, result.cwd, owner);
    refresh([result.cwd], { ids, cwd: result.cwd, profile: owner });
    return result;
  }, [refresh, request]);

  const moveSessionToProject = useCallback(async (
    args: MoveSessionArgs,
    project: WorkspaceProject,
  ): Promise<WorkspaceChangeResult> => {
    if (!project.path) {
      throw new SessionWorkspaceError("failed", `项目「${project.name}」还没有文件夹，先给它添加一个文件夹。`);
    }
    const owner = args.profile?.trim() || sessionProfileOf(args.sessionId);
    const result = await moveStoredSessionWorkspace(request, {
      sessionKey: args.sessionId,
      cwd: project.path,
      profile: wireProfile(owner),
      busy: args.busy,
    });
    adoptKernelSpelling(project.path, result.cwd);
    moveSessionWorkspaces([args.sessionId], result.cwd, owner);
    refresh([result.cwd], { ids: [args.sessionId], cwd: result.cwd, profile: owner });
    return result;
  }, [refresh, request]);

  /**
   * 项目的一个文件夹挪了位置（或想换一个）：记在旧文件夹下的对话迁到新路径。
   * 全部迁过去才把旧文件夹换掉；有正在回复或失败的，旧文件夹留着、新文件夹追加，
   * 用户处理完后可以再点一次。
   */
  const relocateProjectFolder = useCallback(async (
    project: WorkspaceProject,
    fromPath: string,
    toPath: string,
    knownSessions: readonly SessionSummary[] = [],
    profile?: string | null,
  ): Promise<RelocateResult> => {
    const from = normalizeWorkspacePath(fromPath);
    const to = await verifyFolder(toPath, profile);
    const rowsByScoped = new Map<string, SessionSummary>();
    const rowsByBare = new Map<string, SessionSummary | null>();
    for (const session of knownSessions) {
      const owner = explicitProfile(session.profile ?? profile);
      rowsByScoped.set(`${owner}\0${session.id}`, session);
      rowsByBare.set(session.id, rowsByBare.has(session.id) ? null : session);
    }
    const lookupRow = (id: string, owner?: string): SessionSummary | undefined => {
      // When owner is known, require an exact owner match so a visible row from
      // another profile (e.g. default/id at /manual) never masks an off-page sibling.
      if (owner) return rowsByScoped.get(`${explicitProfile(owner)}\0${id}`);
      return rowsByBare.get(id) ?? undefined;
    };

    // 本地记录过的对话（已解码复合键，网关 id 换成存档 id），加上会话列表里内核记的 cwd 就是旧文件夹的对话。
    const targets = new Map<string, { target: RelocateSessionTarget; owner?: string }>();
    for (const entry of sessionRefsInWorkspace(from)) {
      const stored = persistentSessionIdOf(entry.sessionId);
      if (!entry.scoped) {
        if (!isLegacyBareKeyOwner(profile) || rowsByBare.get(stored) === null) continue;
        if (isAmbiguousBareWorkspaceKey(entry.sessionId, explicitProfile(profile))) continue;
      }
      const row = lookupRow(stored, entry.profile);
      const kernelCwd = normalizeWorkspacePath(row?.cwd);
      // 内核里已经在别处（被别的客户端改过）的不动；被内核“修”成上级目录的照样迁。
      if (kernelCwd && kernelCwd !== from && !isWorkspaceAncestor(kernelCwd, from)) continue;
      const recordedOwner = sessionProfileOf(entry.sessionId) ?? sessionProfileOf(stored);
      const owner = entry.profile ?? row?.profile ?? recordedOwner ?? profile ?? undefined;
      const targetKey = `${explicitProfile(owner)}\0${stored}`;
      const known =
        Boolean(row) ||
        stored !== entry.sessionId ||
        STORED_SESSION_ID.test(stored) ||
        (entry.scoped && !/^gw[-_]/i.test(stored));
      const existing = targets.get(targetKey);
      if (existing && !existing.target.alias) continue;
      targets.set(targetKey, {
        owner,
        target: {
          sessionKey: stored,
          profile: wireProfile(owner),
          alias: !known,
        },
      });
    }
    for (const session of knownSessions) {
      if (normalizeWorkspacePath(session.cwd) !== from) continue;
      const owner = session.profile ?? profile ?? sessionProfileOf(session.id) ?? undefined;
      const targetKey = `${explicitProfile(owner)}\0${session.id}`;
      if (!targets.has(targetKey)) {
        targets.set(targetKey, {
          owner,
          target: {
            sessionKey: session.id,
            profile: wireProfile(owner),
          },
        });
      }
    }
    const targetEntries = Array.from(targets.values());
    const outcome = targetEntries.length > 0
      ? await relocateSessionWorkspaces(request, targetEntries.map((e) => e.target), to)
      : { moved: [], busy: [], notFound: [], failed: [], cwd: to };
    const keptOldFolder = outcome.busy.length > 0 || outcome.failed.length > 0;
    if (keptOldFolder) {
      addWorkspaceProjectFolder(project.id, outcome.cwd, { primary: project.path === from });
    } else {
      replaceWorkspaceProjectFolder(project.id, from, outcome.cwd);
    }
    const movedIdentitySet = new Set(
      (outcome.movedTargets ?? []).map((item) => `${explicitProfile(item.profile)}\0${item.sessionKey}`),
    );
    const movedByOwner = new Map<string, string[]>();
    for (const { target, owner } of targetEntries) {
      const wireIdentity = `${explicitProfile(target.profile)}\0${target.sessionKey}`;
      if (!movedIdentitySet.has(wireIdentity)) continue;
      const ownerKey = owner?.trim() ?? "";
      movedByOwner.set(ownerKey, [...(movedByOwner.get(ownerKey) ?? []), target.sessionKey]);
    }
    for (const [ownerKey, ownerIds] of movedByOwner) {
      moveSessionWorkspaces(ownerIds, outcome.cwd, ownerKey || undefined);
      refresh([from, outcome.cwd], { ids: ownerIds, cwd: outcome.cwd, profile: ownerKey || profile });
    }
    if (movedByOwner.size === 0) {
      refresh([from, outcome.cwd]);
    }
    return { ...outcome, keptOldFolder };
  }, [refresh, request, verifyFolder]);

  return useMemo(
    () => ({ verifyFolder, changeSessionCwd, moveSessionToProject, relocateProjectFolder, refreshFolders: refresh }),
    [changeSessionCwd, moveSessionToProject, refresh, relocateProjectFolder, verifyFolder],
  );
}

/** 迁移结果的一句话说明（项目页和对话页共用）。 */
export function describeRelocateResult(result: RelocateResult): { tone: "ok" | "error"; text: string } {
  const moved = result.moved.length;
  if (!result.keptOldFolder) {
    return {
      tone: "ok",
      text: moved > 0 ? `已换成 ${result.cwd}，${moved} 个对话已跟着迁移。` : `已换成 ${result.cwd}。`,
    };
  }
  const parts = [`已添加新文件夹 ${result.cwd}`];
  if (moved > 0) parts.push(`${moved} 个对话已迁过去`);
  if (result.busy.length > 0) parts.push(`${result.busy.length} 个对话正在回复，没有动`);
  if (result.failed.length > 0) {
    parts.push(`${result.failed.length} 个对话没能迁移（${result.failed[0]?.message ?? ""}）`);
  }
  return {
    tone: "error",
    text: `${parts.join("，")}。旧文件夹先保留，处理完后对它再换一次即可。`,
  };
}
