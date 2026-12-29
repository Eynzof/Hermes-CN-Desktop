import { useEffect, useMemo, useRef, useState } from "react";
import { useAtom, useSetAtom } from "jotai";
import { useQueries } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Command } from "cmdk";
import { Dialog } from "@hermes/shared-ui";
import {
  AiBackupIcon,
  AiCodingAgentIcon,
  AiCronIcon,
  AiDatabaseIcon,
  AiMcpIcon,
  AiMemoryExtIcon,
  AiMemoryIcon,
  AiMigrationIcon,
  AiModelIcon,
  AiProfilesIcon,
  AiSkillsIcon,
  AiSoulIcon,
  AiTerminalIcon,
  AiVoiceIcon,
  ChatSearchIcon,
  DocFileConfigIcon,
  DocFolderIcon,
  DocMarkdownIcon,
  ImConnectIcon,
  ImDriveIcon,
  ImGatewayIcon,
  NavAgentIcon,
  NavArtifactsIcon,
  NavGroupsIcon,
  NavGuideIcon,
  NavHistoryIcon,
  NavKanbanIcon,
  NavNewChatIcon,
  NavProjectIcon,
  NavUserIcon,
  SysAnalyticsIcon,
  SysDebugIcon,
  SysEnvIcon,
  SysHealthIcon,
  SysInfoIcon,
  SysLogsIcon,
  SysShieldOkIcon,
  UiBellIcon,
  UiPaletteIcon,
  UiSettingsIcon,
  UiUpdateIcon,
  type HermesIconComponent,
} from "@hermes/icons";
import { FsListResponse } from "@hermes/protocol";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { useProfileDisplayResolver } from "@/hooks/use-profile-display";
import { useAllProfilesSessions } from "@/hooks/use-sessions";
import { useSkills } from "@/hooks/use-skills";
import { useArtifactCapabilities, useArtifactsList } from "@/hooks/use-artifacts";
import {
  buildCommandPaletteItems,
  filterCommandPaletteGroups,
  shouldLoadCommandPaletteFiles,
  type CommandPaletteFileCandidate,
  type CommandPaletteIconKey,
  type CommandPaletteItem,
} from "@/lib/command-palette";
import { isCommandPaletteShortcut } from "@/lib/command-palette-shortcut";
import { registerGlobalShortcut } from "@/lib/shortcut-registry";
import { fetchJSON } from "@/lib/transport";
import {
  readSessionGroupingState,
  subscribeSessionFoldersChanges,
  type SessionFolder,
} from "@/lib/session-folders";
import {
  readWorkspaceProjects,
  subscribeWorkspaceChanges,
  type WorkspaceProject,
} from "@/lib/workspaces";
import { activeSessionIdAtom, commandPaletteOpenAtom } from "@/stores/ui";
import s from "./command-palette.module.css";

const FILE_PROJECT_LIMIT = 5;
const FILE_ENTRY_LIMIT = 60;
const GROUP_ITEM_LIMIT = 8;

const ICONS: Record<CommandPaletteIconKey, HermesIconComponent> = {
  about: SysInfoIcon,
  agents: NavAgentIcon,
  analytics: SysAnalyticsIcon,
  artifact: NavArtifactsIcon,
  background: ImGatewayIcon,
  backup: AiBackupIcon,
  codingAgents: AiCodingAgentIcon,
  config: DocFileConfigIcon,
  connection: ImConnectIcon,
  console: AiTerminalIcon,
  cron: AiCronIcon,
  debug: SysDebugIcon,
  env: SysEnvIcon,
  externalMemory: AiMemoryExtIcon,
  file: DocMarkdownIcon,
  folder: DocFolderIcon,
  group: NavGroupsIcon,
  guide: NavGuideIcon,
  health: SysHealthIcon,
  history: NavHistoryIcon,
  kanban: NavKanbanIcon,
  kernel: ImDriveIcon,
  logs: SysLogsIcon,
  mcp: AiMcpIcon,
  memory: AiMemoryIcon,
  migration: AiMigrationIcon,
  models: AiModelIcon,
  new: NavNewChatIcon,
  notifications: UiBellIcon,
  palette: UiPaletteIcon,
  profiles: AiProfilesIcon,
  project: NavProjectIcon,
  security: SysShieldOkIcon,
  settings: UiSettingsIcon,
  skill: AiSkillsIcon,
  soul: AiSoulIcon,
  subscriptions: NavUserIcon,
  updates: UiUpdateIcon,
  voice: AiVoiceIcon,
  wanderMemory: AiDatabaseIcon,
};

function sortProjectsForFileSearch(projects: readonly WorkspaceProject[]): WorkspaceProject[] {
  return projects
    .filter((project) => project.path)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, FILE_PROJECT_LIMIT);
}

function useWorkspaceProjects(): WorkspaceProject[] {
  const [projects, setProjects] = useState<WorkspaceProject[]>(readWorkspaceProjects);

  useEffect(
    () => subscribeWorkspaceChanges(() => setProjects(readWorkspaceProjects())),
    [],
  );

  return projects;
}

function useSessionFolders(): SessionFolder[] {
  const [folders, setFolders] = useState<SessionFolder[]>(
    () => readSessionGroupingState().folders,
  );

  useEffect(
    () =>
      subscribeSessionFoldersChanges(() => {
        setFolders(readSessionGroupingState().folders);
      }),
    [],
  );

  return folders;
}

function useCommandPaletteFileCandidates(
  open: boolean,
  query: string,
  projects: readonly WorkspaceProject[],
): { files: CommandPaletteFileCandidate[]; fetching: boolean } {
  const shouldLoadFiles = open && shouldLoadCommandPaletteFiles(query);
  const roots = useMemo(() => sortProjectsForFileSearch(projects), [projects]);
  const fileQueries = useQueries({
    queries: roots.map((project) => ({
      queryKey: ["command-palette", "files", project.path],
      queryFn: ({ signal }: { signal?: AbortSignal }) =>
        fetchJSON(`/api/fs/list?path=${encodeURIComponent(project.path)}`, { signal }, FsListResponse),
      enabled: shouldLoadFiles,
      staleTime: 30_000,
      gcTime: 90_000,
    })),
  });

  const files = useMemo<CommandPaletteFileCandidate[]>(() => {
    if (!shouldLoadFiles) return [];
    const q = query.trim().toLowerCase();
    const candidates: CommandPaletteFileCandidate[] = [];
    fileQueries.forEach((result, index) => {
      const project = roots[index];
      if (!project || !result.data?.entries) return;
      for (const entry of result.data.entries) {
        const haystack = `${entry.name} ${entry.path}`.toLowerCase();
        if (q && !haystack.includes(q)) continue;
        candidates.push({ entry, projectPath: project.path, projectName: project.name });
        if (candidates.length >= FILE_ENTRY_LIMIT) return;
      }
    });
    return candidates;
  }, [fileQueries, query, roots, shouldLoadFiles]);

  return {
    files,
    fetching: shouldLoadFiles && fileQueries.some((result) => result.isFetching),
  };
}

export function CommandPalette() {
  const [open, setOpen] = useAtom(commandPaletteOpenAtom);

  useEffect(() => {
    return registerGlobalShortcut({
      id: "command-palette.toggle",
      priority: 100,
      handler: (event) => {
        if (isCommandPaletteShortcut(event)) {
          event.preventDefault();
          setOpen((current) => !current);
          return true;
        }
        if (open && event.key === "Escape") {
          event.preventDefault();
          setOpen(false);
          return true;
        }
      },
    });
  }, [open, setOpen]);

  // Keep the query-bearing palette body unmounted while closed so cold start
  // never eagerly fetches 200 sessions, skills, and artifact capabilities.
  if (!open) return null;
  return <CommandPaletteBody onOpenChange={setOpen} />;
}

function CommandPaletteBody({ onOpenChange }: { onOpenChange: (open: boolean) => void }) {
  const [search, setSearch] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();
  const setActiveSessionId = useSetAtom(activeSessionIdAtom);
  const activeProfile = useActiveProfileName();
  const profileDisplay = useProfileDisplayResolver();
  const sessionsQuery = useAllProfilesSessions(200, { includeArchived: false });
  const skillsQuery = useSkills();
  const artifactCapabilities = useArtifactCapabilities();
  const artifactsQuery = useArtifactsList(
    { q: search.trim() || undefined, limit: 24 },
    { enabled: artifactCapabilities.artifactsSupported },
  );
  const folders = useSessionFolders();
  const projects = useWorkspaceProjects();
  const { files, fetching: filesFetching } = useCommandPaletteFileCandidates(true, search, projects);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => inputRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, []);

  const items = useMemo(
    () => buildCommandPaletteItems({
      sessions: sessionsQuery.data?.sessions,
      activeProfile,
      resolveProfileLabel: (slug) => profileDisplay.resolve(slug).label,
      folders,
      projects,
      skills: skillsQuery.data,
      files,
      artifacts: artifactCapabilities.artifactsSupported ? artifactsQuery.data?.items : undefined,
    }),
    [
      activeProfile,
      artifactCapabilities.artifactsSupported,
      artifactsQuery.data?.items,
      files,
      folders,
      profileDisplay,
      projects,
      sessionsQuery.data?.sessions,
      skillsQuery.data,
    ],
  );

  const groups = useMemo(
    () => filterCommandPaletteGroups(items, search, { maxPerGroup: GROUP_ITEM_LIMIT }),
    [items, search],
  );

  const close = () => onOpenChange(false);

  const runItem = async (item: CommandPaletteItem) => {
    close();
    const action = item.action;
    if (action.type === "navigate") {
      if (item.sessionId) setActiveSessionId(item.sessionId);
      navigate(action.to);
      return;
    }

    let opened = false;
    if (window.hermesDesktop?.openWorkspacePath) {
      try {
        const result = await window.hermesDesktop.openWorkspacePath({ path: action.path });
        opened = result.ok;
      } catch (error) {
        console.error("Failed to open command palette path:", error);
      }
    }
    if (!opened && action.fallbackTo) {
      navigate(action.fallbackTo);
    }
  };

  const loadingLabel = [
    sessionsQuery.isFetching ? "对话" : "",
    skillsQuery.isFetching ? "技能" : "",
    filesFetching ? "文件" : "",
  ].filter(Boolean).join("、");

  return (
    <Dialog.Root open onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className={s.overlay} />
        <Dialog.Content
          className={s.content}
          aria-describedby={undefined}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            inputRef.current?.focus();
          }}
        >
          <Dialog.Title asChild>
            <h2 className={s.srOnly}>全局命令面板</h2>
          </Dialog.Title>
          <Command
            className={s.command}
            shouldFilter={false}
            loop
            onKeyDown={(event) => {
              if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
              event.preventDefault();
              close();
            }}
          >
            <div className={s.searchRow}>
              <ChatSearchIcon size={16} />
              <Command.Input
                ref={inputRef}
                className={s.input}
                value={search}
                onValueChange={setSearch}
                onKeyDown={(event) => {
                  if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
                  event.preventDefault();
                  close();
                }}
                placeholder="搜索命令、产物、对话、文件夹、项目、文件或技能…"
                autoComplete="off"
                spellCheck={false}
              />
              <span className={s.kbd}>Esc</span>
            </div>
            <Command.List className={s.list}>
              {groups.length === 0 ? (
                <Command.Empty className={s.empty}>
                  {shouldLoadCommandPaletteFiles(search) && filesFetching
                    ? "正在搜索项目文件…"
                    : "没有找到匹配的结果"}
                </Command.Empty>
              ) : (
                groups.map((group) => (
                  <Command.Group key={group.id} heading={group.label} className={s.group}>
                    {group.items.map((item) => {
                      const Icon = ICONS[item.icon];
                      return (
                        <Command.Item
                          key={item.id}
                          value={item.id}
                          className={s.item}
                          onSelect={() => void runItem(item)}
                        >
                          <span className={s.iconBox} data-kind={item.group}>
                            <Icon size={16} />
                          </span>
                          <span className={s.itemMain}>
                            <span className={s.itemLabel}>{item.label}</span>
                            {item.subtitle ? <span className={s.itemSub}>{item.subtitle}</span> : null}
                          </span>
                        </Command.Item>
                      );
                    })}
                  </Command.Group>
                ))
              )}
            </Command.List>
            <div className={s.footer}>
              <span>↑↓ 选择 · Enter 打开 · ⌘K / Ctrl+K 切换</span>
              {loadingLabel ? <span>正在加载{loadingLabel}…</span> : <span>{items.length} 个结果</span>}
            </div>
          </Command>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
