import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Button, LoadingState, Popover } from "@hermes/shared-ui";
import {
  ChatDeleteIcon,
  ChatEditIcon,
  ChatMoreIcon,
  ChatPinIcon,
  ChatPinOffIcon,
  ChatSearchIcon,
  CtrlPlusIcon,
  DocFolderAddIcon,
  NavExternalIcon,
  SysWarnIcon,
} from "@hermes/icons";
import type { SessionSummary } from "@hermes/protocol";
import { useSessions } from "@/hooks/use-sessions";
import { formatTokens, relativeTime } from "@/lib/format";
import { shortenPath } from "@/lib/paths";
import {
  createWorkspaceProject,
  normalizeWorkspacePath,
  projectForWorkspace,
  readPinnedWorkspaceProjectPaths,
  readSessionWorkspaceMap,
  readWorkspaceProjects,
  rememberWorkspaceProject,
  removeWorkspaceProject,
  renameWorkspaceProject,
  resolveSessionWorkspaceForOwner,
  subscribeWorkspaceChanges,
  togglePinnedWorkspaceProject,
  workspaceProjectRoute,
  type WorkspaceProject,
} from "@/lib/workspaces";
import { useFolderStatuses } from "@/hooks/use-folder-status";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { useConfirm } from "@/lib/use-confirm";
import { runtime } from "@/lib/runtime";
import { TopBar } from "@/components/top-bar/top-bar";
import s from "./projects.module.css";

interface ProjectAggregate {
  project: WorkspaceProject;
  sessions: SessionSummary[];
  weekSessions: number;
  totalTokens: number;
  lastActivity: number; // unix sec
  topModel: string | null;
}

const WEEK_SECONDS = 7 * 24 * 60 * 60;

function lastActivitySec(session: SessionSummary): number {
  return session.last_active ?? session.ended_at ?? session.started_at;
}

function pickTopModel(sessions: SessionSummary[]): string | null {
  if (sessions.length === 0) return null;
  const counts = new Map<string, number>();
  for (const session of sessions) {
    const model = session.model?.trim();
    if (!model) continue;
    counts.set(model, (counts.get(model) ?? 0) + 1);
  }
  if (counts.size === 0) return null;
  let bestModel: string | null = null;
  let bestCount = 0;
  for (const [model, count] of counts) {
    if (count > bestCount) {
      bestModel = model;
      bestCount = count;
    }
  }
  return bestModel;
}

interface RowMenuProps {
  pinned: boolean;
  desktopAvailable: boolean;
  onTogglePin: () => void;
  onRename: () => void;
  onOpenInFinder: () => void;
  onDelete: () => void;
}

function RowMenu({ pinned, desktopAvailable, onTogglePin, onRename, onOpenInFinder, onDelete }: RowMenuProps) {
  return (
    <Popover.Portal>
      <Popover.Content
        className={s.rowMenu}
        align="end"
        side="bottom"
        sideOffset={4}
        role="menu"
        onClick={(event) => event.stopPropagation()}
      >
        <Popover.Close asChild>
          <button type="button" onClick={onTogglePin} role="menuitem">
            {pinned ? <ChatPinOffIcon size={12} /> : <ChatPinIcon size={12} />}
            {pinned ? "取消置顶" : "置顶项目"}
          </button>
        </Popover.Close>
        <Popover.Close asChild>
          <button type="button" onClick={onRename} role="menuitem">
            <ChatEditIcon size={12} /> 重命名
          </button>
        </Popover.Close>
        {desktopAvailable ? (
          <Popover.Close asChild>
            <button type="button" onClick={onOpenInFinder} role="menuitem">
              <NavExternalIcon size={12} /> 打开文件夹
            </button>
          </Popover.Close>
        ) : null}
        <Popover.Close asChild>
          <button type="button" onClick={onDelete} role="menuitem" data-tone="danger">
            <ChatDeleteIcon size={12} /> 删除项目
          </button>
        </Popover.Close>
      </Popover.Content>
    </Popover.Portal>
  );
}

export function ProjectsRoute() {
  const navigate = useNavigate();
  const { data, isLoading } = useSessions(200, 0);
  const [projects, setProjects] = useState<WorkspaceProject[]>(readWorkspaceProjects);
  const [sessionWorkspaceMap, setSessionWorkspaceMap] = useState(readSessionWorkspaceMap);
  const [pinnedProjectPaths, setPinnedProjectPaths] = useState(readPinnedWorkspaceProjectPaths);
  const [searchQuery, setSearchQuery] = useState("");
  const [openMenuPath, setOpenMenuPath] = useState<string | null>(null);
  const activeProfile = useActiveProfileName();
  const folderStatuses = useFolderStatuses(projects.map((project) => project.path), activeProfile);
  const { confirm, prompt } = useConfirm();

  useEffect(() => {
    return subscribeWorkspaceChanges(() => {
      setProjects(readWorkspaceProjects());
      setSessionWorkspaceMap(readSessionWorkspaceMap());
      setPinnedProjectPaths(readPinnedWorkspaceProjectPaths());
    });
  }, []);

  const desktopAvailable = typeof window !== "undefined" && !!window.hermesDesktop;

  const aggregates = useMemo<ProjectAggregate[]>(() => {
    const sessions = data?.sessions ?? [];
    const byProject = new Map<string, SessionSummary[]>();
    for (const project of projects) {
      byProject.set(project.id, []);
    }
    for (const session of sessions) {
      const sessionWorkspace = resolveSessionWorkspaceForOwner(
        sessionWorkspaceMap,
        session.id,
        session.cwd,
        session.profile ?? activeProfile,
      );
      const owner = projectForWorkspace(projects, sessionWorkspace);
      if (owner) byProject.get(owner.id)?.push(session);
    }
    const nowSec = Date.now() / 1000;
    return projects.map((project) => {
      const projectSessions = byProject.get(project.id) ?? [];
      let weekSessions = 0;
      let totalTokens = 0;
      let lastActivity = project.updatedAt / 1000;
      for (const session of projectSessions) {
        const activity = lastActivitySec(session);
        if (activity > lastActivity) lastActivity = activity;
        if (session.started_at >= nowSec - WEEK_SECONDS) weekSessions += 1;
        totalTokens += (session.input_tokens ?? 0) + (session.output_tokens ?? 0);
      }
      return {
        project,
        sessions: projectSessions,
        weekSessions,
        totalTokens,
        lastActivity,
        topModel: pickTopModel(projectSessions),
      };
    });
  }, [activeProfile, data?.sessions, projects, sessionWorkspaceMap]);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    let list = aggregates;
    if (q) {
      list = list.filter(
        (item) =>
          item.project.name.toLowerCase().includes(q) ||
          item.project.folders.some((folder) => folder.toLowerCase().includes(q)),
      );
    }
    return [...list].sort((a, b) => b.lastActivity - a.lastActivity);
  }, [aggregates, searchQuery]);

  const totalSessionCount = aggregates.reduce((sum, item) => sum + item.sessions.length, 0);

  const handleAddProject = useCallback(async () => {
    try {
      let nextPath = "";
      if (runtime.isRemote()) {
        nextPath = (await prompt({
          title: "添加远程项目",
          body: "输入项目在远程服务器上的完整路径",
          confirmLabel: "添加",
          input: { placeholder: "/path/to/project" },
        })) ?? "";
      } else if (desktopAvailable && window.hermesDesktop?.pickDirectory) {
        const result = await window.hermesDesktop.pickDirectory();
        if (!result.canceled) nextPath = result.paths[0] ?? "";
      } else {
        nextPath = (await prompt({
          title: "添加项目",
          body: "输入项目文件夹的完整路径",
          confirmLabel: "添加",
          input: { placeholder: "C:\\path\\to\\project" },
        })) ?? "";
      }
      const normalized = normalizeWorkspacePath(nextPath);
      if (!normalized) return;
      rememberWorkspaceProject(normalized);
      setProjects(readWorkspaceProjects());
    } catch (error) {
      console.error("Failed to add project:", error);
    }
  }, [desktopAvailable, prompt]);

  // 先只起个名字，文件夹以后在项目页里再加（参照官方：项目可以没有文件夹）。
  const handleCreateProject = useCallback(async () => {
    const name = await prompt({
      title: "新建项目",
      body: "先给项目起个名字，文件夹可以之后在项目页里添加。",
      confirmLabel: "创建",
      input: { label: "项目名称", placeholder: "例如 官网改版" },
    });
    if (!name?.trim()) return;
    const project = createWorkspaceProject(name);
    navigate(workspaceProjectRoute(project));
  }, [navigate, prompt]);

  const handleRename = useCallback(async (project: WorkspaceProject) => {
    setOpenMenuPath(null);
    const next = await prompt({
      title: "重命名项目",
      confirmLabel: "保存",
      input: { label: "项目名称", initialValue: project.name, placeholder: project.name },
    });
    if (next?.trim()) renameWorkspaceProject(project.id, next);
  }, [prompt]);

  const handleOpenInFinder = useCallback(async (project: WorkspaceProject) => {
    setOpenMenuPath(null);
    try {
      if (!runtime.isRemote() && window.hermesDesktop?.openWorkspacePath) {
        const result = await window.hermesDesktop.openWorkspacePath({ path: project.path });
        if (!result.ok) console.error("Failed to open project:", result.body);
      }
    } catch (error) {
      console.error("Failed to open project:", error);
    }
  }, []);

  const handleTogglePin = useCallback((project: WorkspaceProject) => {
    setOpenMenuPath(null);
    setPinnedProjectPaths(togglePinnedWorkspaceProject(project.id));
  }, []);

  const handleDelete = useCallback(async (project: WorkspaceProject) => {
    setOpenMenuPath(null);
    const confirmed = await confirm({
      title: "删除项目",
      body: `确定删除项目「${project.name}」吗？只会移除这个项目，其中的对话不会被删除。`,
      confirmLabel: "删除",
      danger: true,
    });
    if (!confirmed) return;
    removeWorkspaceProject(project.id);
    setProjects(readWorkspaceProjects());
    setPinnedProjectPaths(readPinnedWorkspaceProjectPaths());
  }, [confirm]);

  const goProject = useCallback(
    (project: WorkspaceProject) => {
      navigate(workspaceProjectRoute(project));
    },
    [navigate],
  );

  return (
    <main className={s.page}>
      <TopBar
        title="项目"
        sub={
          isLoading
            ? "加载中…"
            : `${projects.length} 个项目 · ${totalSessionCount} 个对话`
        }
      />

      <div className={s.filters}>
        <div className={s.searchBox}>
          <ChatSearchIcon size={12} />
          <input
            type="search"
            placeholder="按名称或路径搜索…"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
          />
        </div>
        <span className={s.sortHint}>排序 · 最近活动 ↓</span>
        <div className={s.filterActions}>
          <Button
            variant="outline"
            size="md"
            leadingIcon={<DocFolderAddIcon size={16} />}
            onClick={handleAddProject}
          >
            添加项目
          </Button>
          <Button
            variant="solid"
            tone="accent"
            size="md"
            leadingIcon={<CtrlPlusIcon size={16} />}
            onClick={() => void handleCreateProject()}
          >
            新建项目
          </Button>
        </div>
      </div>

      <div className={s.scroll}>
        {isLoading ? (
          <LoadingState variant="page" label="正在加载项目…" />
        ) : projects.length === 0 ? (
          <div className={s.emptyState}>
            <DocFolderAddIcon size={28} />
            <p>还没有项目</p>
            <p className={s.emptySub}>
              在<a onClick={() => navigate("/")}>新建对话</a>时选择工作区，或者点上方
              <strong> 添加项目 </strong>/<strong> 新建项目 </strong>开始。
            </p>
          </div>
        ) : filtered.length === 0 ? (
          <div className={s.emptyState}>没有匹配的项目</div>
        ) : (
          <div className={s.tableWrap}>
            <table className={s.table}>
              <colgroup>
                <col className={s.dotCol} />
                <col className={s.projectCol} />
                <col className={s.sessionsCol} />
                <col className={s.activityCol} />
                <col className={s.modelCol} />
                <col className={s.tokensCol} />
                <col className={s.actionsCol} />
              </colgroup>
              <thead>
                <tr>
                  <th aria-label="状态" />
                  <th>项目</th>
                  <th>对话</th>
                  <th>最近活动</th>
                  <th>常用模型</th>
                  <th>累计 Token</th>
                  <th aria-label="操作" />
                </tr>
              </thead>
              <tbody>
                {filtered.map((item) => {
                  const { project } = item;
                  const pinned = pinnedProjectPaths.has(project.id);
                  const missing = Boolean(project.path) && folderStatuses[project.path] === "missing";
                  return (
                    <tr
                      key={project.id}
                      onClick={() => goProject(project)}
                      data-active={openMenuPath === project.id ? "true" : undefined}
                      data-testid="project-row"
                      data-folder-status={project.path ? folderStatuses[project.path] ?? "unknown" : "none"}
                    >
                      <td>
                        <span className={s.colorDot} aria-hidden />
                      </td>
                      <td className={s.projectCell} title={`${project.name}\n${project.folders.join("\n")}`}>
                        <span className={s.nameLine}>
                          <span className={s.nameCell}>{project.name}</span>
                          {pinned ? <ChatPinIcon size={12} className={s.titlePin} aria-hidden /> : null}
                        </span>
                        <span className={s.pathCell}>
                          {project.path ? shortenPath(project.path) : "还没有文件夹"}
                          {project.folders.length > 1 ? ` 等 ${project.folders.length} 个文件夹` : ""}
                        </span>
                        {missing ? (
                          <span className={s.missingChip}>
                            <SysWarnIcon size={12} aria-hidden /> 文件夹不存在
                          </span>
                        ) : null}
                      </td>
                      <td className={s.metricCell}>{item.sessions.length}</td>
                      <td className={s.activityCell}>
                        {item.sessions.length === 0 ? "—" : relativeTime(item.lastActivity)}
                      </td>
                      <td className={s.mono}>{item.topModel ?? "—"}</td>
                      <td className={`${s.mono} ${s.metricCell}`}>
                        {formatTokens(item.totalTokens)}
                      </td>
                      <td className={s.menuCell} onClick={(event) => event.stopPropagation()}>
                        <Popover.Root
                          open={openMenuPath === project.id}
                          onOpenChange={(open) =>
                            setOpenMenuPath(open ? project.id : null)
                          }
                        >
                          <Popover.Trigger asChild>
                            <button
                              type="button"
                              className={s.menuTrigger}
                              aria-label="项目操作"
                            >
                              <ChatMoreIcon size={16} />
                            </button>
                          </Popover.Trigger>
                          <RowMenu
                            pinned={pinned}
                            desktopAvailable={desktopAvailable && Boolean(project.path)}
                            onTogglePin={() => handleTogglePin(project)}
                            onRename={() => void handleRename(project)}
                            onOpenInFinder={() => handleOpenInFinder(project)}
                            onDelete={() => handleDelete(project)}
                          />
                        </Popover.Root>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className={s.foot}>
        <span>
          {filtered.length} / {projects.length} 个项目 ·{" "}
          {formatTokens(aggregates.reduce((sum, item) => sum + item.totalTokens, 0))} tokens
        </span>
        <button type="button" className={s.footAction} onClick={handleAddProject}>
          <CtrlPlusIcon size={12} /> 添加项目
        </button>
      </div>
    </main>
  );
}
