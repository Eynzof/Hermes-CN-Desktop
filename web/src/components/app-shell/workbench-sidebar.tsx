import { useCallback, useEffect, useMemo, useState } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate, useLocation } from "react-router-dom";
import { Popover, StatusDot, type StatusDotTone } from "@hermes/shared-ui";
import { Bot, Folder, MessageSquare, MoreHorizontal, Package, Plus, Users } from "lucide-react";
import { chatRuntimeBySessionAtom } from "@/stores/chat";
import { activeSessionIdAtom } from "@/stores/ui";
import { useActiveProfileName } from "@/hooks/use-profiles";
import {
  prefetchSessionMessages,
  useAllProfilesSessions,
  useArchiveSession,
  useDeleteSessions,
} from "@/hooks/use-sessions";
import { sessionProfileOf, sessionRoute } from "@/lib/session-profile";
import { useGateway } from "@/hooks/use-gateway";
import { useSessionBranch } from "@/hooks/use-session-branch";
import {
  isSessionRunning,
  mergeLiveRuntimeSessions,
  sessionIdMatches,
} from "@/lib/session-activity";
import { sessionDisplayTitle } from "@/lib/session-title";
import {
  readPinnedSessionIds,
  readSessionTitleOverrides,
  subscribeSessionUiStateChanges,
  unpinSessions,
} from "@/lib/session-ui-state";
import { deriveSidebarSessionLists, lastActivitySec } from "@/lib/sidebar-session-lists";
import {
  SessionDeleteModal,
  SessionBranchErrorModal,
  SessionExportErrorModal,
  SessionRenameModal,
  SessionRowMenu,
  useSessionRowActions,
  type UseSessionRowActions,
} from "@/components/session-actions";
import type { SessionMoveTarget } from "@/components/session-actions/session-row-menu";
import {
  projectForWorkspace,
  readPinnedWorkspaceProjectPaths,
  readSessionWorkspaceMap,
  readWorkspaceProjects,
  subscribeWorkspaceChanges,
  unpinWorkspaceProjects,
  workspaceNameFromPath,
  workspaceProjectRoute,
  type WorkspaceProject,
} from "@/lib/workspaces";
import { useWorkspaceActions } from "@/hooks/use-workspace-actions";
import type { SessionSummary } from "@hermes/protocol";
import { AgentRosterSection } from "@/components/bots/agent-roster-section";
import { useAgents } from "@/hooks/use-agents";
import { BOT_CHAT_TITLE } from "@/lib/bots/roster";
import s from "./workbench-sidebar.module.css";

function relTime(unixSec: number, now: Date) {
  const d = new Date(unixSec * 1000);
  if (d.toDateString() === now.toDateString()) {
    return `${d.getHours().toString().padStart(2, "0")}:${d.getMinutes().toString().padStart(2, "0")}`;
  }
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function elapsed(unixSec: number, now: Date) {
  const ms = now.getTime() - unixSec * 1000;
  if (ms < 60_000) return `${Math.floor(ms / 1000)}s`;
  if (ms < 3_600_000) {
    const m = Math.floor(ms / 60_000);
    const s = Math.floor((ms % 60_000) / 1000);
    return `${m}m ${s.toString().padStart(2, "0")}s`;
  }
  return `${Math.floor(ms / 3_600_000)}h`;
}

function modelShort(model: string | null | undefined) {
  if (!model) return "—";
  return model.replace(/^claude-/, "").replace(/-\d{8}$/, "");
}

function KanbanQuickIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="2.2" y="2.4" width="11.6" height="11.2" rx="1.5" stroke="currentColor" strokeWidth="1.3" />
      <path d="M6 4.8v6.4M10 4.8v6.4" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" />
      <rect x="3.8" y="4.5" width="2.2" height="3" rx="0.5" fill="currentColor" opacity="0.8" />
      <rect x="6.9" y="4.5" width="2.2" height="4.8" rx="0.5" fill="currentColor" opacity="0.58" />
      <rect x="10" y="4.5" width="2.2" height="2.6" rx="0.5" fill="currentColor" opacity="0.72" />
    </svg>
  );
}

interface SessionRowProps {
  session: SessionSummary;
  state: "live" | "ok" | "err" | "idle";
  active: boolean;
  meta: string;
  projectName?: string;
  /** 别的档案的对话标上档案名；当前档案的不标。 */
  profileName?: string;
  pinned: boolean;
  menuDisabled?: boolean;
  actions: UseSessionRowActions;
  onClick: () => void;
  onHover?: () => void;
  onBranch: () => void;
  branching?: boolean;
  moveTargets?: SessionMoveTarget[];
  currentProjectId?: string | null;
  onMoveToProject?: (projectId: string) => void;
}

function SessionRow({
  session,
  state,
  active,
  meta,
  projectName,
  profileName,
  pinned,
  menuDisabled = false,
  actions,
  onClick,
  onHover,
  onBranch,
  branching = false,
  moveTargets,
  currentProjectId,
  onMoveToProject,
}: SessionRowProps) {
  const title = sessionDisplayTitle(session);
  const dotState = state === "idle" ? undefined : state;
  const dotTone: StatusDotTone | null = dotState === "live"
    ? "success"
    : dotState === "ok"
      ? "warning"
      : dotState === "err"
        ? "danger"
        : null;
  const actionMenuDisabled = menuDisabled || actions.isDeleting || branching;
  return (
    // role=button (not a real <button>) so the "⋯" trigger can nest inside it.
    <div
      className={s.sessionRow}
      data-active={active ? "true" : undefined}
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onClick();
        }
      }}
      onMouseEnter={onHover}
      onFocus={onHover}
      title={title}
    >
      <div className={s.rowMain}>
        <div className={s.ttl}>
          {dotTone ? <StatusDot tone={dotTone} size="xs" /> : <span className={s.dotPlaceholder} />}
          <span className={s.ttlText}>{title}</span>
        </div>
        <div className={s.meta}>
          <span className={s.metaText}>{meta}</span>
          {projectName ? (
            <span className={s.metaProject} title={projectName}>
              {projectName}
            </span>
          ) : null}
          {profileName ? (
            <span className={s.metaProfile} title={`档案 ${profileName}`}>
              {profileName}
            </span>
          ) : null}
        </div>
      </div>
      <Popover.Root
        open={!actionMenuDisabled && actions.openMenuId === session.id}
        onOpenChange={(open) => {
          actions.setOpenMenuId(open && !actionMenuDisabled ? session.id : null);
        }}
      >
        <Popover.Trigger asChild>
          <button
            type="button"
            className={s.rowMore}
            aria-label="对话操作"
            title={menuDisabled ? "对话进行中，暂时无法操作" : "对话操作"}
            disabled={actionMenuDisabled}
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => event.stopPropagation()}
          >
            <MoreHorizontal size={16} />
          </button>
        </Popover.Trigger>
        <SessionRowMenu
          pinned={pinned}
          disabled={actionMenuDisabled}
          onTogglePin={() => actions.togglePin(session.id)}
          onRename={() => actions.startRename(session)}
          onBranch={onBranch}
          onExport={() => void actions.handleExport(session)}
          onArchive={() => actions.handleArchive(session)}
          onDelete={() => actions.openDeleteDialog([session])}
          moveTargets={moveTargets}
          currentProjectId={currentProjectId}
          onMoveToProject={onMoveToProject}
        />
      </Popover.Root>
    </div>
  );
}

export function WorkbenchSidebar() {
  const navigate = useNavigate();
  const location = useLocation();
  const setActiveId = useSetAtom(activeSessionIdAtom);
  const runtimeBySession = useAtomValue(chatRuntimeBySessionAtom);
  const queryClient = useQueryClient();
  const profile = useActiveProfileName();
  // 最近对话包括所有档案的对话；别的档案的对话点开就在那个档案里续聊，不用切换档案。
  const { data, complete: allProfilesLoaded } = useAllProfilesSessions();
  const archiveSession = useArchiveSession();
  const deleteSessions = useDeleteSessions();
  const { setSessionTitle, resumeSession } = useGateway();
  const sessionBranch = useSessionBranch();
  const [titleOverrides, setTitleOverrides] = useState(readSessionTitleOverrides);
  const [pinnedSessionIds, setPinnedSessionIds] = useState(readPinnedSessionIds);
  const [projects, setProjects] = useState<WorkspaceProject[]>(readWorkspaceProjects);
  const [pinnedProjectPaths, setPinnedProjectPaths] = useState(readPinnedWorkspaceProjectPaths);
  const [sessionWorkspaceMap, setSessionWorkspaceMap] = useState(readSessionWorkspaceMap);
  const { agents } = useAgents();

  useEffect(
    () =>
      subscribeSessionUiStateChanges(() => {
        setTitleOverrides(readSessionTitleOverrides());
        setPinnedSessionIds(readPinnedSessionIds());
      }),
    [],
  );
  useEffect(
    () =>
      subscribeWorkspaceChanges(() => {
        setProjects(readWorkspaceProjects());
        setPinnedProjectPaths(readPinnedWorkspaceProjectPaths());
        setSessionWorkspaceMap(readSessionWorkspaceMap());
      }),
    [],
  );

  const sessions = useMemo(
    () => {
      // 智能体的常驻对话从「智能体」一段进，不在对话列表里重复出现。
      const agentNames = new Set(agents.map((agent) => agent.name));
      const isAgentChat = (sess: SessionSummary) =>
        sess.title === BOT_CHAT_TITLE && agentNames.has(sess.profile ?? sessionProfileOf(sess.id) ?? profile);
      return mergeLiveRuntimeSessions(
        (data?.sessions ?? []).map((sess) => {
          const override = titleOverrides[sess.id];
          return override ? { ...sess, title: override } : sess;
        }),
        runtimeBySession,
      ).filter((sess) => !isAgentChat(sess));
    },
    [agents, data?.sessions, profile, runtimeBySession, titleOverrides],
  );

  useEffect(() => {
    if (!data || !allProfilesLoaded || data.total > sessions.length || pinnedSessionIds.size === 0) return;
    const liveIds = new Set(sessions.map((session) => session.id));
    const staleIds = Array.from(pinnedSessionIds).filter((id) => !liveIds.has(id));
    if (staleIds.length > 0) setPinnedSessionIds(unpinSessions(staleIds));
  }, [allProfilesLoaded, data, pinnedSessionIds, sessions]);

  const now = new Date();

  const { active, pinned, recent } = useMemo(
    () =>
      deriveSidebarSessionLists(
        sessions,
        pinnedSessionIds,
        (session) => isSessionRunning(session, runtimeBySession),
      ),
    [pinnedSessionIds, runtimeBySession, sessions],
  );

  // 置顶按项目 id 记；老数据的 id 就是原路径。
  const pinnedProjects = useMemo(
    () => {
      const projectById = new Map(projects.map((project) => [project.id, project]));
      return Array.from(pinnedProjectPaths).flatMap((id) => {
        const project = projectById.get(id);
        return project ? [project] : [];
      });
    },
    [pinnedProjectPaths, projects],
  );

  const projectBySessionId = useMemo(() => new Map(
    Object.entries(sessionWorkspaceMap).flatMap(([sessionId, workspacePath]) => {
      const project = projectForWorkspace(projects, workspacePath);
      const name = project?.name ?? workspaceNameFromPath(workspacePath);
      return name ? [[sessionId, { id: project?.id ?? null, name }] as const] : [];
    }),
  ), [projects, sessionWorkspaceMap]);
  const projectNameBySessionId = useMemo(
    () => new Map(Array.from(projectBySessionId, ([id, project]) => [id, project.name])),
    [projectBySessionId],
  );

  useEffect(() => {
    if (pinnedProjectPaths.size === 0) return;
    const liveIds = new Set(projects.map((project) => project.id));
    const staleIds = Array.from(pinnedProjectPaths).filter((id) => !liveIds.has(id));
    if (staleIds.length > 0) setPinnedProjectPaths(unpinWorkspaceProjects(staleIds));
  }, [pinnedProjectPaths, projects]);

  // 「移到项目」：经内核 session.workspace.move 改对话的工作目录，失败弹窗说明原因。
  const { moveSessionToProject } = useWorkspaceActions();
  const [moveError, setMoveError] = useState("");
  const moveTargets = useMemo<SessionMoveTarget[]>(
    () => projects.map((project) => ({ id: project.id, name: project.name, path: project.path })),
    [projects],
  );
  const moveProps = (sess: SessionSummary) => ({
    moveTargets,
    currentProjectId: projectBySessionId.get(sess.id)?.id ?? null,
    onMoveToProject: (projectId: string) => {
      const project = projects.find((item) => item.id === projectId);
      if (!project) return;
      setMoveError("");
      moveSessionToProject({
        sessionId: sess.id,
        profile: ownerOf(sess),
        busy: isSessionRunning(sess, runtimeBySession),
      }, project).catch((error: unknown) => {
        setMoveError(error instanceof Error ? error.message : String(error));
      });
    },
  });

  const ownerOf = (sess: SessionSummary) => sess.profile ?? sessionProfileOf(sess.id) ?? profile;
  const profileTag = (sess: SessionSummary) => {
    const owner = ownerOf(sess);
    return owner !== profile ? owner : undefined;
  };

  const goSession = (sess: SessionSummary) => {
    setActiveId(sess.id);
    navigate(sessionRoute(sess.id, ownerOf(sess)));
  };

  const hoverSession = (sess: SessionSummary) => {
    prefetchSessionMessages(queryClient, ownerOf(sess), sess.id);
  };

  const activeSessionId = location.pathname.startsWith("/tasks/")
    ? decodeURIComponent(location.pathname.slice("/tasks/".length))
    : null;

  const onSessionsDeleted = useCallback(
    (succeededIds: string[]) => {
      // If the session being viewed was deleted, leave its detail route so we
      // don't fall back to loading a now-missing session id.
      // 路由里是运行时 id，删除结果是持久 id，按别名比对。
      if (succeededIds.some((id) => sessionIdMatches(activeSessionId, id))) {
        setActiveId(null);
        navigate("/");
      }
    },
    [activeSessionId, navigate, setActiveId],
  );
  const rowActions = useSessionRowActions({
    deleteSessions: (ids) => deleteSessions.mutateAsync(ids),
    isDeleting: deleteSessions.isPending,
    setSessionTitle,
    resumeSession,
    archive: archiveSession.mutate,
    profile,
    onDeleted: onSessionsDeleted,
  });

  const showPinned = pinned.length > 0;

  return (
    <aside className={s.sidebar}>
      <button type="button" className={s.newTask} onClick={() => navigate("/")}>
        <span className={s.newTaskLead}>
          <span className={s.entryIcon}>
            <Plus size={16} strokeWidth={2.2} />
          </span>
          <span className={s.entryLabel}>新建对话</span>
        </span>
      </button>

      <div className={s.quickNav}>
        <button
          type="button"
          className={s.quickNavButton}
          data-active={location.pathname.startsWith("/history") ? "true" : undefined}
          onClick={() => navigate("/history")}
        >
          <span className={s.entryIcon}>
            <MessageSquare size={16} />
          </span>
          <span className={s.entryLabel}>对话历史</span>
          <span className={s.entryCommand}>/history</span>
        </button>
        <button
          type="button"
          className={s.quickNavButton}
          data-active={location.pathname.startsWith("/projects") ? "true" : undefined}
          onClick={() => navigate("/projects")}
        >
          <span className={s.entryIcon}>
            <Folder size={16} />
          </span>
          <span className={s.entryLabel}>项目</span>
          <span className={s.entryCommand}>/projects</span>
        </button>
        <button
          type="button"
          className={s.quickNavButton}
          data-active={location.pathname.startsWith("/groups") ? "true" : undefined}
          onClick={() => navigate("/groups")}
        >
          <span className={s.entryIcon}>
            <Users size={16} />
          </span>
          <span className={s.entryLabel}>群聊</span>
          <span className={s.entryCommand}>/groups</span>
        </button>
        <button
          type="button"
          className={s.quickNavButton}
          data-active={location.pathname.startsWith("/agents") ? "true" : undefined}
          onClick={() => navigate("/agents")}
        >
          <span className={s.entryIcon}>
            <Bot size={16} />
          </span>
          <span className={s.entryLabel}>智能体</span>
          <span className={s.entryCommand}>/agents</span>
        </button>
        <button
          type="button"
          className={s.quickNavButton}
          data-active={location.pathname.startsWith("/kanban") ? "true" : undefined}
          onClick={() => navigate("/kanban")}
        >
          <span className={s.entryIcon}>
            <KanbanQuickIcon />
          </span>
          <span className={s.entryLabel}>看板</span>
          <span className={s.entryCommand}>/kanban</span>
        </button>
        <button
          type="button"
          className={s.quickNavButton}
          data-active={location.pathname === "/artifacts" || location.pathname.startsWith("/artifacts/") ? "true" : undefined}
          onClick={() => navigate("/artifacts")}
        >
          <span className={s.entryIcon}>
            <Package size={16} />
          </span>
          <span className={s.entryLabel}>产物库</span>
          <span className={s.entryCommand}>/artifacts</span>
        </button>
      </div>

      <div className={s.scrollY}>
        <section className={s.section}>
          <h2 className={s.workbenchHeading}>进行中</h2>
          {active.length === 0 ? (
            <div className={s.empty}>没有进行中的对话</div>
          ) : (
            active.map((sess) => (
              <SessionRow
                key={sess.id}
                session={sess}
                state="live"
                active={sessionIdMatches(sess.id, activeSessionId)}
                meta={`${modelShort(sess.model)} · ${elapsed(sess.started_at, now)}`}
                projectName={projectNameBySessionId.get(sess.id)}
                profileName={profileTag(sess)}
                pinned={pinnedSessionIds.has(sess.id)}
                menuDisabled
                actions={rowActions}
                onClick={() => goSession(sess)}
                onHover={() => hoverSession(sess)}
                onBranch={() => void sessionBranch.branchSession(sess)}
                branching={sessionBranch.branchingSessionId === sess.id}
              />
            ))
          )}
        </section>

        <AgentRosterSection activeSessionId={activeSessionId} />

        {showPinned ? (
          <section className={s.section}>
            <h2 className={s.workbenchHeading}>置顶对话</h2>
            {pinned.map((sess) => {
              const running = isSessionRunning(sess, runtimeBySession);
              const state: "live" | "ok" | "err" =
                running
                  ? "live"
                  : sess.end_reason === "error" || sess.end_reason === "interrupted"
                    ? "err"
                    : "ok";
              const ts = lastActivitySec(sess);
              return (
                <SessionRow
                  key={sess.id}
                  session={sess}
                  state={state}
                  active={sessionIdMatches(sess.id, activeSessionId)}
                  meta={running ? `${modelShort(sess.model)} · ${elapsed(sess.started_at, now)}` : relTime(ts, now)}
                  projectName={projectNameBySessionId.get(sess.id)}
                  {...moveProps(sess)}
                  profileName={profileTag(sess)}
                  pinned={pinnedSessionIds.has(sess.id)}
                  menuDisabled={running}
                  actions={rowActions}
                  onClick={() => goSession(sess)}
                  onHover={() => hoverSession(sess)}
                  onBranch={() => void sessionBranch.branchSession(sess)}
                  branching={sessionBranch.branchingSessionId === sess.id}
                />
              );
            })}
          </section>
        ) : null}

        <section className={s.section}>
          <h2 className={s.workbenchHeading}>置顶项目</h2>
          {pinnedProjects.length === 0 ? (
            <button
              type="button"
              className={s.sideItem}
              onClick={() => navigate("/projects")}
            >
              <span className={s.sideItemIcon}>
                <Folder size={16} />
              </span>
              <span className={s.sideItemLabel}>还没有置顶的项目</span>
            </button>
          ) : (
            pinnedProjects.map((proj) => {
              const target = workspaceProjectRoute(proj);
              return (
                <button
                  type="button"
                  key={proj.id}
                  className={s.sideItem}
                  data-active={location.pathname === target ? "true" : undefined}
                  onClick={() => navigate(target)}
                  title={proj.path || proj.name}
                >
                  <span className={s.sideItemIcon}>
                    <Folder size={16} />
                  </span>
                  <span className={s.sideItemLabel}>{proj.name}</span>
                </button>
              );
            })
          )}
        </section>

        <section className={s.section}>
          <h2 className={s.workbenchHeading}>最近对话</h2>
          {recent.length === 0 ? (
            <div className={s.empty}>还没有对话</div>
          ) : (
            recent.map((sess) => {
              const state: "ok" | "err" =
                sess.end_reason === "error" || sess.end_reason === "interrupted" ? "err" : "ok";
              const meta = relTime(lastActivitySec(sess), now);
              return (
                <SessionRow
                  key={sess.id}
                  session={sess}
                  state={state}
                  active={sessionIdMatches(sess.id, activeSessionId)}
                  meta={meta}
                  projectName={projectNameBySessionId.get(sess.id)}
                  {...moveProps(sess)}
                  profileName={profileTag(sess)}
                  pinned={pinnedSessionIds.has(sess.id)}
                  actions={rowActions}
                  onClick={() => goSession(sess)}
                  onHover={() => hoverSession(sess)}
                  onBranch={() => void sessionBranch.branchSession(sess)}
                  branching={sessionBranch.branchingSessionId === sess.id}
                />
              );
            })
          )}
        </section>
      </div>

      {rowActions.renamingSession ? (
        <SessionRenameModal
          value={rowActions.renameValue}
          saving={rowActions.renameSaving}
          error={rowActions.renameError}
          onChange={rowActions.setRenameValue}
          onClose={rowActions.closeRename}
          onSubmit={rowActions.submitRename}
        />
      ) : null}

      {rowActions.deleteTargets ? (
        <SessionDeleteModal
          sessions={rowActions.deleteTargets}
          deleting={rowActions.isDeleting}
          error={rowActions.deleteError}
          onClose={rowActions.closeDeleteDialog}
          onConfirm={rowActions.confirmDelete}
        />
      ) : null}

      {rowActions.exportError ? (
        <SessionExportErrorModal
          error={rowActions.exportError}
          onClose={rowActions.clearExportError}
        />
      ) : null}

      {moveError ? (
        <SessionBranchErrorModal
          title="无法移动对话"
          error={moveError}
          onClose={() => setMoveError("")}
        />
      ) : null}

      {sessionBranch.error ? (
        <SessionBranchErrorModal
          error={sessionBranch.error}
          onClose={sessionBranch.clearError}
        />
      ) : null}
    </aside>
  );
}
