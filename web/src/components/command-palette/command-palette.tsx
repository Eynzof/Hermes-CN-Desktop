import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useAtom, useSetAtom } from "jotai";
import { useQueries } from "@tanstack/react-query";
import { useLocation, useNavigate } from "react-router-dom";
import { Command } from "cmdk";
import { Dialog } from "@hermes/shared-ui";
import {
  AiBackupIcon, AiCodingAgentIcon, AiCronIcon, AiMcpIcon, AiMemoryExtIcon, AiMemoryIcon,
  AiMigrationIcon, AiModelIcon, AiProfilesIcon, AiSkillsIcon, AiSoulIcon, AiTerminalIcon,
  AiVoiceIcon, ChatPlayIcon, ChatSearchIcon, CtrlCloseIcon, DocFileConfigIcon, DocFolderIcon,
  DocMarkdownIcon, ImConnectIcon, ImDriveIcon, ImGatewayIcon, ImMobileIcon, ImResetIcon,
  NavAgentIcon, NavArtifactsIcon, NavDocsIcon, NavGroupsIcon, NavGuideIcon, NavHistoryIcon, NavKanbanIcon,
  NavMarketplaceIcon, NavNewChatIcon, NavProjectIcon, NavUserIcon, SysAnalyticsIcon, SysDebugIcon,
  SysEnvIcon, SysHealthIcon, SysInfoIcon, SysLogsIcon, SysShieldOkIcon, UiBellIcon,
  UiPaletteIcon, UiSettingsIcon, UiUpdateIcon, type HermesIconComponent,
} from "@hermes/icons";
import { FsListResponse, type SearchResult } from "@hermes/protocol";
import {
  enterDemoMode,
  exitDemoMode,
  normalizeDemoExitPath,
  useDemoModeSnapshot,
} from "@/demo/flag";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { useProfileDisplayResolver } from "@/hooks/use-profile-display";
import { useAllProfilesSessions, useSessionSearch } from "@/hooks/use-sessions";
import { useSkills } from "@/hooks/use-skills";
import { useArtifactCapabilities, useArtifactsList } from "@/hooks/use-artifacts";
import { useGatewayRestartAction } from "@/hooks/use-gateway-restart";
import { recordFeatureUsed } from "@/lib/telemetry-features";
import { trackDemoModeEntryClick } from "@/lib/telemetry-hooks";
import {
  buildCommandPaletteItems,
  filterCommandPaletteGroups,
  shouldLoadCommandPaletteFiles,
  type CommandPaletteFileCandidate,
  type CommandPaletteIconKey,
  type CommandPaletteItem,
} from "@/lib/command-palette";
import {
  COMMAND_PALETTE_TABS,
  buildFtsSessionItems,
  clearRecentPaletteQueries,
  countMatchesByTab,
  countNewFtsHits,
  filterGroupsByTab,
  mergeGroupsWithFtsHits,
  readRecentPaletteQueries,
  recordRecentPaletteQuery,
  tokenizeHighlightedSnippet,
  type CommandPaletteCategoryTab,
} from "@/lib/command-palette-fts";
import { isCommandPaletteShortcut } from "@/lib/command-palette-shortcut";
import { detectHostOS, runtime } from "@/lib/runtime";
import { isImeComposingEvent, registerGlobalShortcut } from "@/lib/shortcut-registry";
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
const FTS_DEBOUNCE_MS = 180;
const POINTER_UNLOCK_DISTANCE_PX = 3;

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
  demo: ChatPlayIcon,
  demoExit: CtrlCloseIcon,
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
  mobile: ImMobileIcon,
  models: AiModelIcon,
  new: NavNewChatIcon,
  notifications: UiBellIcon,
  palette: UiPaletteIcon,
  plugins: NavMarketplaceIcon,
  profiles: AiProfilesIcon,
  project: NavProjectIcon,
  restart: ImResetIcon,
  security: SysShieldOkIcon,
  settings: UiSettingsIcon,
  skill: AiSkillsIcon,
  soul: AiSoulIcon,
  subscriptions: NavUserIcon,
  updates: UiUpdateIcon,
  voice: AiVoiceIcon,
  wiki: NavDocsIcon,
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

function HighlightedSnippet({ snippet, query }: { snippet: string; query: string }) {
  const segments = useMemo(() => tokenizeHighlightedSnippet(snippet, query), [query, snippet]);
  return (
    <span className={s.ftsSnippet}>
      {segments.map((seg, idx) =>
        seg.hit ? (
          <mark key={idx} className={s.hitMark}>
            {seg.text}
          </mark>
        ) : (
          <span key={idx}>{seg.text}</span>
        ),
      )}
    </span>
  );
}

export function CommandPalette() {
  const [open, setOpen] = useAtom(commandPaletteOpenAtom);
  // Keep gateway restart hook mounted outside the dialog body so closing the
  // palette never cancels an in-flight restart action.
  const gatewayRestart = useGatewayRestartAction();
  const escapeHandlerRef = useRef<(() => boolean) | null>(null);

  useEffect(() => {
    return registerGlobalShortcut({
      id: "command-palette.toggle",
      priority: 100,
      handler: (event) => {
        if (isCommandPaletteShortcut(event, detectHostOS())) {
          event.preventDefault();
          setOpen((current) => !current);
          return true;
        }
        if (open && event.key === "Escape") {
          event.preventDefault();
          if (escapeHandlerRef.current?.()) {
            return true;
          }
          setOpen(false);
          return true;
        }
      },
    });
  }, [open, setOpen]);

  // Keep the query-bearing palette body unmounted while closed so cold start
  // never eagerly fetches 200 sessions, skills, and artifact capabilities.
  if (!open) return null;
  return (
    <CommandPaletteBody
      onOpenChange={setOpen}
      onRestartGateway={gatewayRestart.restart}
      canRestartGateway={!runtime.isAttached() && !gatewayRestart.locked}
      escapeHandlerRef={escapeHandlerRef}
    />
  );
}

interface CommandPaletteBodyProps {
  onOpenChange: (open: boolean) => void;
  onRestartGateway: () => Promise<void>;
  canRestartGateway: boolean;
  escapeHandlerRef: React.MutableRefObject<(() => boolean) | null>;
}

function CommandPaletteBody({
  onOpenChange,
  onRestartGateway,
  canRestartGateway,
  escapeHandlerRef,
}: CommandPaletteBodyProps) {
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [activeTab, setActiveTab] = useState<CommandPaletteCategoryTab>("all");
  const [recentQueries, setRecentQueries] = useState<string[]>(() => readRecentPaletteQueries());
  const [pointerLocked, setPointerLocked] = useState(false);
  const [appliedFts, setAppliedFts] = useState<{ query: string; results: SearchResult[] }>({
    query: "",
    results: [],
  });
  const [pendingLateFts, setPendingLateFts] = useState<{
    query: string;
    results: SearchResult[];
    newCount: number;
  } | null>(null);
  const [peakCountWidth, setPeakCountWidth] = useState(2);

  const inputRef = useRef<HTMLInputElement>(null);
  const pointerLockRef = useRef(false);
  const lastPointerPosRef = useRef<{ x: number; y: number } | null>(null);
  const userNavigatedRef = useRef(false);
  const lastSeenFtsSigRef = useRef("");

  const navigate = useNavigate();
  const location = useLocation();
  const demoSnapshot = useDemoModeSnapshot();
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

  // Debounce backend FTS5 full-text session search (Monoid 0.3).
  useEffect(() => {
    const trimmed = search.trim();
    if (trimmed.length < 2) {
      setDebouncedSearch("");
      setAppliedFts({ query: "", results: [] });
      setPendingLateFts(null);
      lastSeenFtsSigRef.current = "";
      return;
    }
    const timer = window.setTimeout(() => {
      setDebouncedSearch(trimmed);
    }, FTS_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [search]);

  const ftsEnabled =
    debouncedSearch.length >= 2 && (activeTab === "all" || activeTab === "sessions");
  const ftsQuery = useSessionSearch(ftsEnabled ? debouncedSearch : "");

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => inputRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, []);

  const items = useMemo(() => {
    const built = buildCommandPaletteItems({
      sessions: sessionsQuery.data?.sessions,
      activeProfile,
      resolveProfileLabel: (slug) => profileDisplay.resolve(slug).label,
      folders,
      projects,
      skills: skillsQuery.data,
      files,
      artifacts: artifactCapabilities.artifactsSupported ? artifactsQuery.data?.items : undefined,
      demoActive: demoSnapshot.active,
    });
    return canRestartGateway
      ? built
      : built.filter((item) => item.id !== "command-restart-gateway");
  }, [
    activeProfile,
    artifactCapabilities.artifactsSupported,
    artifactsQuery.data?.items,
    canRestartGateway,
    demoSnapshot.active,
    files,
    folders,
    profileDisplay,
    projects,
    sessionsQuery.data?.sessions,
    skillsQuery.data,
  ]);

  const localGroups = useMemo(
    () => filterCommandPaletteGroups(items, search, { maxPerGroup: GROUP_ITEM_LIMIT }),
    [items, search],
  );

  const activeFtsItems = useMemo(() => {
    const trimmed = search.trim();
    if (!trimmed || appliedFts.query !== trimmed || appliedFts.results.length === 0) {
      return [];
    }
    return buildFtsSessionItems({
      results: appliedFts.results,
      query: trimmed,
      localSessions: sessionsQuery.data?.sessions,
      activeProfile,
      resolveProfileLabel: (slug) => profileDisplay.resolve(slug).label,
    });
  }, [activeProfile, appliedFts, profileDisplay, search, sessionsQuery.data?.sessions]);

  const mergedGroups = useMemo(
    () => mergeGroupsWithFtsHits(localGroups, activeFtsItems, GROUP_ITEM_LIMIT),
    [activeFtsItems, localGroups],
  );

  // Stage late-arriving FTS5 results when the user is already browsing local hits
  // so rows never jump out from under the active selection (Monoid 0.3).
  useEffect(() => {
    const trimmed = search.trim();
    if (!ftsEnabled || debouncedSearch !== trimmed) return;
    const incoming = ftsQuery.data?.results;
    if (!incoming) return;
    const sig = `${trimmed}::${incoming.map((r) => `${r.session_id}:${r.snippet ?? ""}`).join("|")}`;
    if (sig === lastSeenFtsSigRef.current) return;
    lastSeenFtsSigRef.current = sig;

    if (incoming.length === 0) {
      setPendingLateFts(null);
      return;
    }

    const candidateItems = buildFtsSessionItems({
      results: incoming,
      query: trimmed,
      localSessions: sessionsQuery.data?.sessions,
      activeProfile,
      resolveProfileLabel: (slug) => profileDisplay.resolve(slug).label,
    });
    const newCount = countNewFtsHits(mergedGroups, candidateItems);

    if (userNavigatedRef.current && mergedGroups.length > 0 && newCount > 0) {
      setPendingLateFts({ query: trimmed, results: incoming, newCount });
      return;
    }

    setPendingLateFts(null);
    setAppliedFts({ query: trimmed, results: incoming });
  }, [
    activeProfile,
    debouncedSearch,
    ftsEnabled,
    ftsQuery.data?.results,
    mergedGroups,
    profileDisplay,
    search,
    sessionsQuery.data?.sessions,
  ]);

  const tabCounts = useMemo(() => countMatchesByTab(mergedGroups), [mergedGroups]);
  const visibleGroups = useMemo(
    () => filterGroupsByTab(mergedGroups, activeTab),
    [activeTab, mergedGroups],
  );
  const matchedCount = useMemo(
    () => visibleGroups.reduce((sum, group) => sum + group.items.length, 0),
    [visibleGroups],
  );

  // Stabilize tab count badge width by remembering peak digit count during the session.
  useEffect(() => {
    const maxCount = Math.max(...Object.values(tabCounts));
    const digits = String(maxCount).length;
    setPeakCountWidth((prev) => Math.max(prev, digits));
  }, [tabCounts]);

  const close = useCallback(() => onOpenChange(false), [onOpenChange]);

  // Three-step Esc (Monoid 0.3): clear query -> reset category tab -> close palette.
  const handleStepEscape = useCallback((): boolean => {
    if (search.trim().length > 0) {
      setSearch("");
      setPendingLateFts(null);
      userNavigatedRef.current = false;
      inputRef.current?.focus();
      return true;
    }
    if (activeTab !== "all") {
      setActiveTab("all");
      userNavigatedRef.current = false;
      inputRef.current?.focus();
      return true;
    }
    close();
    return true;
  }, [activeTab, close, search]);

  useEffect(() => {
    escapeHandlerRef.current = handleStepEscape;
    return () => {
      if (escapeHandlerRef.current === handleStepEscape) {
        escapeHandlerRef.current = null;
      }
    };
  }, [escapeHandlerRef, handleStepEscape]);

  const handleSearchChange = (next: string) => {
    setSearch(next);
    userNavigatedRef.current = false;
    setPendingLateFts(null);
  };

  const lockPointerHover = () => {
    userNavigatedRef.current = true;
    if (!pointerLockRef.current) {
      pointerLockRef.current = true;
      lastPointerPosRef.current = null;
      setPointerLocked(true);
    }
  };

  const handleListPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!pointerLockRef.current) return;
    const prev = lastPointerPosRef.current;
    if (!prev) {
      lastPointerPosRef.current = { x: event.clientX, y: event.clientY };
      return;
    }
    const dist = Math.hypot(event.clientX - prev.x, event.clientY - prev.y);
    if (dist > POINTER_UNLOCK_DISTANCE_PX) {
      pointerLockRef.current = false;
      lastPointerPosRef.current = null;
      setPointerLocked(false);
    }
  };

  const applyPendingLateFts = () => {
    if (!pendingLateFts) return;
    setAppliedFts({ query: pendingLateFts.query, results: pendingLateFts.results });
    setPendingLateFts(null);
    inputRef.current?.focus();
  };

  const runItem = async (item: CommandPaletteItem) => {
    const action = item.action;
    if (action.type === "action" && action.actionId === "enter-demo-mode" && demoSnapshot.entering) {
      return;
    }
    if (search.trim().length >= 2) {
      setRecentQueries(recordRecentPaletteQuery(search));
    }
    close();
    recordFeatureUsed("chat_cmd_k");
    if (action.type === "action") {
      if (action.actionId === "restart-gateway") {
        void onRestartGateway();
      } else if (action.actionId === "enter-demo-mode") {
        trackDemoModeEntryClick();
        void enterDemoMode({
          returnPath: normalizeDemoExitPath(
            `${location.pathname}${location.search}${location.hash}`,
          ),
          navigate,
        });
      } else if (action.actionId === "exit-demo-mode") {
        void exitDemoMode({ navigate });
      }
      return;
    }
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
    sessionsQuery.isFetching || (ftsEnabled && ftsQuery.isFetching) ? "对话" : "",
    skillsQuery.isFetching ? "技能" : "",
    filesFetching ? "文件" : "",
  ].filter(Boolean).join("、");

  const toggleShortcutLabel = detectHostOS() === "macos" ? "⌘K" : "Ctrl+K";

  return (
    <Dialog.Root open onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className={s.overlay} />
        <Dialog.Content
          className={s.content}
          aria-describedby={undefined}
          onEscapeKeyDown={(event) => {
            event.preventDefault();
            if (isImeComposingEvent(event)) return;
            event.stopPropagation();
            handleStepEscape();
          }}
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
              if (isImeComposingEvent(event.nativeEvent)) return;
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                lockPointerHover();
                return;
              }
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                handleStepEscape();
              }
            }}
          >
            <div className={s.searchRow}>
              <ChatSearchIcon size={16} />
              <Command.Input
                ref={inputRef}
                className={s.input}
                value={search}
                onValueChange={handleSearchChange}
                onKeyDown={(event) => {
                  if (isImeComposingEvent(event.nativeEvent)) return;
                  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                    lockPointerHover();
                    return;
                  }
                  if (event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
                    handleStepEscape();
                  }
                }}
                placeholder="搜索命令、对话、文件、技能或产物…"
                autoComplete="off"
                spellCheck={false}
              />
              <span className={s.kbd}>Esc</span>
            </div>

            <div className={s.tabBar} role="tablist" aria-label="搜索分类">
              {COMMAND_PALETTE_TABS.map((tab) => {
                const selected = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    className={s.tabBtn}
                    data-active={selected ? "true" : undefined}
                    onClick={() => {
                      setActiveTab(tab.id);
                      userNavigatedRef.current = false;
                      inputRef.current?.focus();
                    }}
                  >
                    <span>{tab.label}</span>
                    <span
                      className={s.tabCount}
                      style={{ minWidth: `${Math.max(2, peakCountWidth)}ch` }}
                    >
                      {tabCounts[tab.id]}
                    </span>
                  </button>
                );
              })}
            </div>

            {search.trim().length === 0 && recentQueries.length > 0 ? (
              <div className={s.recentRow} aria-label="最近搜索">
                <span className={s.recentLabel}>最近</span>
                <div className={s.recentChips}>
                  {recentQueries.map((entry) => (
                    <button
                      key={entry}
                      type="button"
                      className={s.recentChip}
                      onClick={() => {
                        handleSearchChange(entry);
                        inputRef.current?.focus();
                      }}
                    >
                      {entry}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className={s.recentClear}
                  onClick={() => {
                    clearRecentPaletteQueries();
                    setRecentQueries([]);
                  }}
                >
                  清空
                </button>
              </div>
            ) : null}

            {pendingLateFts && pendingLateFts.query === search.trim() ? (
              <div
                className={s.lateBanner}
                role="status"
                data-testid="command-palette-late-banner"
              >
                <span>发现 {pendingLateFts.newCount} 条更多结果</span>
                <button
                  type="button"
                  className={s.lateBannerBtn}
                  onClick={applyPendingLateFts}
                >
                  点击更新
                </button>
              </div>
            ) : null}

            <Command.List
              className={s.list}
              data-testid="command-palette-list"
              data-pointer-locked={pointerLocked ? "true" : undefined}
              onPointerMove={handleListPointerMove}
            >
              {visibleGroups.length === 0 ? (
                <Command.Empty className={s.empty}>
                  <div>
                    {shouldLoadCommandPaletteFiles(search) && filesFetching
                      ? "正在搜索项目文件…"
                      : "没有找到匹配的结果"}
                  </div>
                  {activeTab !== "all" && search.trim().length > 0 ? (
                    <button
                      type="button"
                      className={s.expandSearchBtn}
                      onClick={() => {
                        setActiveTab("all");
                        inputRef.current?.focus();
                      }}
                    >
                      在「全部」中搜索（共 {tabCounts.all} 条）
                    </button>
                  ) : null}
                </Command.Empty>
              ) : (
                visibleGroups.map((group) => (
                  <Command.Group key={group.id} heading={group.label} className={s.group}>
                    {group.items.map((item) => {
                      const Icon = ICONS[item.icon];
                      const itemDisabled =
                        item.action.type === "action" &&
                        item.action.actionId === "enter-demo-mode" &&
                        demoSnapshot.entering;
                      return (
                        <Command.Item
                          key={item.id}
                          value={item.id}
                          disabled={itemDisabled}
                          className={s.item}
                          data-testid={
                            item.ftsHitSessionId
                              ? `cmdk-fts-hit-${item.ftsHitSessionId}`
                              : undefined
                          }
                          onSelect={() => void runItem(item)}
                        >
                          <span className={s.iconBox} data-kind={item.group}>
                            <Icon size={16} />
                          </span>
                          <span className={s.itemMain}>
                            <span className={s.itemTitleRow}>
                              <span className={s.itemLabel}>{item.label}</span>
                              {item.moreInChat && item.moreInChat > 0 ? (
                                <span className={s.moreInChatBadge}>
                                  +{item.moreInChat} 处匹配
                                </span>
                              ) : null}
                            </span>
                            {item.ftsSnippet ? (
                              <HighlightedSnippet
                                snippet={item.ftsSnippet}
                                query={item.matchQuery ?? search}
                              />
                            ) : item.subtitle ? (
                              <span className={s.itemSub}>{item.subtitle}</span>
                            ) : null}
                          </span>
                        </Command.Item>
                      );
                    })}
                  </Command.Group>
                ))
              )}
            </Command.List>
            <div className={s.footer} data-testid="command-palette-footer">
              <span>↑↓ 选择 · Enter 打开 · {toggleShortcutLabel} 切换</span>
              <span data-testid="command-palette-count">
                {loadingLabel ? `正在加载${loadingLabel}…` : `${matchedCount} 个结果`}
              </span>
            </div>
          </Command>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
