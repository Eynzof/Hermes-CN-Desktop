import { useCallback, useEffect, useMemo, useState } from "react";
import { useSetAtom } from "jotai";
import { newChatProfileAtom } from "@/lib/session-profile";
import { useNavigate, useParams } from "react-router-dom";
import { Button, IconButton, LoadingState, Popover } from "@hermes/shared-ui";
import {
  ChatDeleteIcon,
  ChatEditIcon,
  ChatMoreIcon,
  NavExternalIcon,
  NavNewChatIcon,
  NavProjectIcon,
} from "@hermes/icons";
import type { SessionSummary } from "@hermes/protocol";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { useSessions } from "@/hooks/use-sessions";
import { sessionDisplayTitle } from "@/lib/session-title";
import { formatTokens, relativeTime } from "@/lib/format";
import { shortenPath } from "@/lib/paths";
import { getSourceMeta } from "@/lib/source-meta";
import {
  findWorkspaceProject,
  readSessionWorkspaceMap,
  readWorkspaceProjects,
  removeWorkspaceProject,
  renameWorkspaceProject,
  resolveSessionWorkspaceForOwner,
  subscribeWorkspaceChanges,
  type WorkspaceProject,
} from "@/lib/workspaces";
import { ProjectFolders } from "@/components/projects/project-folders";
import { TopBar } from "@/components/top-bar/top-bar";
import { WorktreePanel } from "@/components/projects/worktree-panel";
import { useConfirm } from "@/lib/use-confirm";
import { runtime } from "@/lib/runtime";
import s from "./project-detail.module.css";

const WEEK_SECONDS = 7 * 24 * 60 * 60;

function lastActivitySec(session: SessionSummary): number {
  return session.last_active ?? session.ended_at ?? session.started_at;
}

function shortId(id: string): string {
  return id.slice(-6);
}

function formatTimestampDate(unixSec: number): string {
  const d = new Date(unixSec * 1000);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

interface MenuProps {
  desktopAvailable: boolean;
  onRename: () => void;
  onOpenInFinder: () => void;
  onDelete: () => void;
}

function ProjectMenu({ desktopAvailable, onRename, onOpenInFinder, onDelete }: MenuProps) {
  return (
    <Popover.Portal>
      <Popover.Content
        className={s.menu}
        align="end"
        side="bottom"
        sideOffset={4}
        role="menu"
        onClick={(event) => event.stopPropagation()}
      >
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

export function ProjectDetailRoute() {
  const navigate = useNavigate();
  // 地址里是项目 id；老链接是文件夹路径，也能找到。react-router 给的参数已经解码过，
  // 不能再 decodeURIComponent（路径里有 % 时会抛 URIError，页面崩溃）。
  const params = useParams<{ workspacePath: string }>();
  const projectKey = (params.workspacePath ?? "").trim();
  const activeProfile = useActiveProfileName();
  const { data, isLoading } = useSessions(200, 0);
  const [projects, setProjects] = useState<WorkspaceProject[]>(readWorkspaceProjects);
  const [sessionWorkspaceMap, setSessionWorkspaceMap] = useState(readSessionWorkspaceMap);
  const [menuOpen, setMenuOpen] = useState(false);
  const { confirm, prompt } = useConfirm();

  useEffect(() => {
    return subscribeWorkspaceChanges(() => {
      setProjects(readWorkspaceProjects());
      setSessionWorkspaceMap(readSessionWorkspaceMap());
    });
  }, []);

  const project = useMemo(
    () => findWorkspaceProject(projects, projectKey),
    [projects, projectKey],
  );
  const workspacePath = project?.path ?? "";

  const projectSessions = useMemo<SessionSummary[]>(() => {
    if (!project || project.folders.length === 0) return [];
    const folders = new Set(project.folders);
    const all = data?.sessions ?? [];
    const matched: SessionSummary[] = [];
    for (const session of all) {
      const sessionWorkspace = resolveSessionWorkspaceForOwner(
        sessionWorkspaceMap,
        session.id,
        session.cwd,
        session.profile ?? activeProfile,
      );
      if (sessionWorkspace && folders.has(sessionWorkspace)) {
        matched.push(session);
      }
    }
    return matched.sort((a, b) => lastActivitySec(b) - lastActivitySec(a));
  }, [activeProfile, data?.sessions, project, sessionWorkspaceMap]);

  const stats = useMemo(() => {
    const nowSec = Date.now() / 1000;
    let weekSessions = 0;
    let weekTokens = 0;
    let totalTokens = 0;
    for (const session of projectSessions) {
      const sessionTokens = (session.input_tokens ?? 0) + (session.output_tokens ?? 0);
      totalTokens += sessionTokens;
      if (session.started_at >= nowSec - WEEK_SECONDS) {
        weekSessions += 1;
        weekTokens += sessionTokens;
      }
    }
    return {
      totalSessions: projectSessions.length,
      weekSessions,
      weekTokens,
      totalTokens,
    };
  }, [projectSessions]);

  const desktopAvailable = typeof window !== "undefined" && !!window.hermesDesktop && !runtime.isRemote();

  const setRecipient = useSetAtom(newChatProfileAtom);
  const goNewTask = useCallback((path: string) => {
    if (!path) return;
    // A previous Home conversation may have targeted another profile.
    setRecipient(null);
    navigate(`/?workspace=${encodeURIComponent(path)}`);
  }, [navigate, setRecipient]);

  const handleOpenInFinder = useCallback(async () => {
    setMenuOpen(false);
    if (!project) return;
    try {
      if (window.hermesDesktop?.openWorkspacePath) {
        const result = await window.hermesDesktop.openWorkspacePath({ path: project.path });
        if (!result.ok) console.error("Failed to open project:", result.body);
      }
    } catch (error) {
      console.error("Failed to open project:", error);
    }
  }, [project]);

  const handleRename = useCallback(async () => {
    setMenuOpen(false);
    if (!project) return;
    const next = await prompt({
      title: "重命名项目",
      confirmLabel: "保存",
      input: { label: "项目名称", initialValue: project.name, placeholder: project.name },
    });
    if (next?.trim()) renameWorkspaceProject(project.id, next);
  }, [project, prompt]);

  const handleDelete = useCallback(async () => {
    setMenuOpen(false);
    if (!project) return;
    const confirmed = await confirm({
      title: "删除项目",
      body: `确定删除项目「${project.name}」吗？只会移除这个项目，其中的对话不会被删除。`,
      confirmLabel: "删除",
      danger: true,
    });
    if (!confirmed) return;
    removeWorkspaceProject(project.id);
    navigate("/projects");
  }, [confirm, navigate, project]);

  if (!projectKey) {
    return (
      <main className={s.page}>
        <TopBar title="项目详情" sub="缺少项目路径" />
        <div className={s.errorState}>
          <p>链接里缺少项目路径。</p>
          <button type="button" className={s.linkBack} onClick={() => navigate("/projects")}>
            返回项目列表
          </button>
        </div>
      </main>
    );
  }

  if (!project) {
    return (
      <main className={s.page}>
        <TopBar title="项目详情" sub={shortenPath(projectKey)} />
        <div className={s.errorState}>
          <p>找不到这个项目，它可能已被删除或还没添加。</p>
          <button type="button" className={s.linkBack} onClick={() => navigate("/projects")}>
            返回项目列表
          </button>
        </div>
      </main>
    );
  }

  return (
    <main className={s.page}>
      <TopBar
        title={
          <span className={s.crumb}>
            <button
              type="button"
              className={s.crumbLink}
              onClick={() => navigate("/projects")}
            >
              项目
            </button>
            <span className={s.crumbSep}>/</span>
            <span className={s.crumbCurrent}>{project.name}</span>
          </span>
        }
        sub={project.path ? shortenPath(project.path) : "还没有文件夹"}
      />

      <div className={s.scroll}>
        <section className={s.hero}>
          <div className={s.heroLeft}>
            <span className={s.iconBox} aria-hidden>
              <NavProjectIcon size={24} />
            </span>
            <div className={s.heroMeta}>
              <h2>{project.name}</h2>
              <div className={s.heroPath}>{project.path || "还没有文件夹"}</div>
              <div className={s.heroDates}>
                创建于 {formatTimestampDate(project.createdAt / 1000)} · 更新于{" "}
                {formatTimestampDate(project.updatedAt / 1000)}
              </div>
            </div>
          </div>
          <div className={s.heroActions}>
            <Button
              variant="solid"
              tone="accent"
              size="md"
              leadingIcon={<NavNewChatIcon size={16} />}
              onClick={() => goNewTask(workspacePath)}
              disabled={!project.path}
              title={project.path ? undefined : "先给项目添加一个文件夹"}
            >
              新对话
            </Button>
            <Popover.Root open={menuOpen} onOpenChange={setMenuOpen}>
              <Popover.Trigger asChild>
                <IconButton variant="outline" size="md" aria-label="项目操作">
                  <ChatMoreIcon size={16} />
                </IconButton>
              </Popover.Trigger>
              <ProjectMenu
                desktopAvailable={desktopAvailable && Boolean(project.path)}
                onRename={() => void handleRename()}
                onOpenInFinder={handleOpenInFinder}
                onDelete={handleDelete}
              />
            </Popover.Root>
          </div>
        </section>

        <section className={s.statGrid}>
          <div className={s.statCard}>
            <div className={s.statLabel}>对话总数</div>
            <div className={s.statValue}>{stats.totalSessions}</div>
            <div className={s.statSub}>本周 {stats.weekSessions}</div>
          </div>
          <div className={s.statCard}>
            <div className={s.statLabel}>本周 Token</div>
            <div className={s.statValue}>{formatTokens(stats.weekTokens)}</div>
            <div className={s.statSub}>累计 {formatTokens(stats.totalTokens)}</div>
          </div>
          <div className={s.statCard}>
            <div className={s.statLabel}>累计 Token</div>
            <div className={s.statValue}>{formatTokens(stats.totalTokens)}</div>
            <div className={s.statSub}>
              {stats.totalSessions > 0
                ? `平均 ${formatTokens(stats.totalTokens / stats.totalSessions)} / 对话`
                : "—"}
            </div>
          </div>
          <div className={s.statCard}>
            <div className={s.statLabel}>最近活动</div>
            <div className={s.statValue}>
              {projectSessions.length > 0
                ? relativeTime(lastActivitySec(projectSessions[0]))
                : "—"}
            </div>
            <div className={s.statSub}>
              {projectSessions.length > 0
                ? sessionDisplayTitle(projectSessions[0])
                : "还没有对话"}
            </div>
          </div>
        </section>

        <ProjectFolders project={project} sessions={data?.sessions} />

        {project.path ? (
          <section className={s.sec}>
            {runtime.isRemote() ? (
              <div className={s.emptyHint}>连接远程 Hermes 时无法使用 Worktree 面板，因为它依赖本机的 Git 和文件系统。</div>
            ) : (
              <WorktreePanel key={project.path} repoPath={project.path} onNewChat={goNewTask} />
            )}
          </section>
        ) : null}

        <section className={s.sec}>
          <div className={s.secHead}>
            <h2>最近对话</h2>
            {projectSessions.length > 0 ? (
              <span className={s.secMeta}>{projectSessions.length} 个</span>
            ) : null}
          </div>
          {isLoading ? (
            <LoadingState variant="block" label="正在加载对话…" />
          ) : projectSessions.length === 0 ? (
            <div className={s.emptyHint}>
              {project.path
                ? "这个项目下还没有对话，点上方“新对话”开始吧。"
                : "先添加一个文件夹，再在这个项目里开始对话。"}
            </div>
          ) : (
            <div className={s.tableWrap}>
              <table className={s.table}>
                <thead>
                  <tr>
                    <th style={{ width: 64 }}>ID</th>
                    <th>标题</th>
                    <th style={{ width: 80 }}>来源</th>
                    <th style={{ width: 140 }}>模型</th>
                    <th style={{ width: 112 }}>更新</th>
                    <th style={{ width: 92 }} className={s.numeric}>Tokens</th>
                  </tr>
                </thead>
                <tbody>
                  {projectSessions.slice(0, 50).map((session) => {
                    const meta = getSourceMeta(session.source);
                    return (
                      <tr
                        key={session.id}
                        onClick={() => navigate(`/tasks/${session.id}`)}
                      >
                        <td className={s.cellId}>{shortId(session.id)}</td>
                        <td className={s.titleCell}>{sessionDisplayTitle(session)}</td>
                        <td>
                          <span className={s.sourceChip} data-tone={meta.tone}>
                            {meta.label}
                          </span>
                        </td>
                        <td className={s.mono}>{session.model || "—"}</td>
                        <td className={s.cellTimestamp}>
                          {relativeTime(lastActivitySec(session))}
                        </td>
                        <td className={`${s.mono} ${s.numeric}`}>
                          {formatTokens((session.input_tokens ?? 0) + (session.output_tokens ?? 0))}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {projectSessions.length > 50 ? (
                <div className={s.tableFoot}>
                  只显示前 50 条，共 {projectSessions.length} 条 ·{" "}
                  <button
                    type="button"
                    className={s.linkBtn}
                    onClick={() =>
                      navigate(`/history?workspace=${encodeURIComponent(project.path)}`)
                    }
                  >
                    在对话历史中查看 →
                  </button>
                </div>
              ) : null}
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
