import { useCallback, useMemo, useState, type ReactNode } from "react";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragCancelEvent,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { useLocation, useNavigate } from "react-router-dom";
import {
  ChatSearchIcon,
  CtrlChevronDownIcon,
  CtrlChevronRightIcon,
  CtrlCloseIcon,
  CtrlPlusIcon,
  DocFolderIcon,
  DocFolderOpenIcon,
  NavHistoryIcon,
  NavProjectIcon,
} from "@hermes/icons";
import type { SessionSummary } from "@hermes/protocol";
import { isSessionActiveStatus, type SessionVisualState } from "@/lib/session-activity";
import {
  hasCustomGroupOrder,
  reorderGroupSessionIds,
  type WorkbenchSessionOrderMap,
} from "@/lib/workbench-session-order";
import { resolveWorkbenchSemanticStatus } from "@/lib/workbench-session-summary";
import { workspaceProjectRoute, type WorkspaceProject } from "@/lib/workspaces";
import type {
  ProjectSessionGroup,
  WorkbenchStatusFilter,
} from "./workbench-chat-helpers";
import {
  DroppableProjectFolder,
  SessionDragOverlayCard,
  SortableSessionItem,
  resolveWorkbenchDragEnd,
  sessionDragId,
  workbenchCollisionDetection,
  type SessionDragData,
  type WorkbenchDragData,
} from "./workbench-dnd-wrappers";
import s from "./workbench-sidebar.module.css";
import d from "./workbench-dnd.module.css";

const STATUS_FILTERS: ReadonlyArray<{ id: WorkbenchStatusFilter; label: string }> = [
  { id: "all", label: "全部" },
  { id: "active", label: "进行中" },
  { id: "needs_human", label: "需确认" },
  { id: "archived", label: "已归档" },
];

export const PINNED_GROUP_KEY = "pinned";
export const RECENT_GROUP_KEY = "recent";
export function projectGroupOrderKey(projectKey: string): string {
  return `project:${projectKey}`;
}

export interface RenderRowOptions {
  allowQuickArchive?: boolean;
  menuDisabled?: boolean;
  groupedUnderProject?: boolean;
  allowMove?: boolean;
}

export interface WorkbenchChatsPaneProps {
  searchQuery: string;
  onSearchQueryChange: (value: string) => void;
  statusFilter: WorkbenchStatusFilter;
  onStatusFilterChange: (next: WorkbenchStatusFilter) => void;
  isFilteredView: boolean;
  filteredSessions: SessionSummary[];
  active: SessionSummary[];
  pinned: SessionSummary[];
  projectGroups: ProjectSessionGroup[];
  ungrouped: SessionSummary[];
  allProjects: WorkspaceProject[];
  pinnedProjects: WorkspaceProject[];
  collapsedProjects: ReadonlySet<string>;
  onToggleProjectCollapsed: (key: string) => void;
  onExpandProject: (key: string) => void;
  onToggleAllProjects: () => void;
  pinnedSessionIds: ReadonlySet<string>;
  visualStateOf: (sess: SessionSummary) => SessionVisualState;
  summaryOf: (sess: SessionSummary) => string;
  projectIdOf: (sess: SessionSummary) => string | null;
  orderMap: WorkbenchSessionOrderMap;
  onReorderGroup: (groupKey: string, nextIds: string[]) => void;
  onResetGroupOrder: (groupKey: string) => void;
  onDragStartSession?: () => void;
  onDropSessionToProject: (session: SessionSummary, projectId: string) => void;
  liveCounts: { running: number; needsHuman: number; total: number };
  totalSessionCount: number;
  renderRow: (sess: SessionSummary, opts?: RenderRowOptions) => ReactNode;
}

export function WorkbenchChatsPane({
  searchQuery,
  onSearchQueryChange,
  statusFilter,
  onStatusFilterChange,
  isFilteredView,
  filteredSessions,
  active,
  pinned,
  projectGroups,
  ungrouped,
  allProjects,
  pinnedProjects,
  collapsedProjects,
  onToggleProjectCollapsed,
  onExpandProject,
  onToggleAllProjects,
  pinnedSessionIds,
  visualStateOf,
  summaryOf,
  projectIdOf,
  orderMap,
  onReorderGroup,
  onResetGroupOrder,
  onDragStartSession,
  onDropSessionToProject,
  liveCounts,
  totalSessionCount,
  renderRow,
}: WorkbenchChatsPaneProps) {
  const navigate = useNavigate();
  const location = useLocation();

  const [activeDrag, setActiveDrag] = useState<SessionDragData | null>(null);
  const [overData, setOverData] = useState<WorkbenchDragData | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const projectById = useMemo(
    () => new Map(allProjects.map((project) => [project.id, project])),
    [allProjects],
  );

  const emptyProjects = useMemo(() => {
    const presentProjectIds = new Set(
      projectGroups.map((group) => group.projectId).filter((id): id is string => Boolean(id)),
    );
    return allProjects.filter((project) => !presentProjectIds.has(project.id));
  }, [allProjects, projectGroups]);

  const showProjectSection =
    projectGroups.length > 0 || (activeDrag !== null && emptyProjects.length > 0);

  const allProjectsCollapsed =
    projectGroups.length > 0 && projectGroups.every((group) => collapsedProjects.has(group.key));

  const groupSessionsByKey = useMemo(() => {
    const map = new Map<string, readonly SessionSummary[]>();
    map.set(PINNED_GROUP_KEY, pinned);
    map.set(RECENT_GROUP_KEY, ungrouped);
    for (const group of projectGroups) {
      map.set(projectGroupOrderKey(group.key), group.sessions);
    }
    return map;
  }, [pinned, projectGroups, ungrouped]);

  const handleDragStart = useCallback(
    (event: DragStartEvent) => {
      const data = event.active.data.current as SessionDragData | undefined;
      if (data?.type !== "session") return;
      onDragStartSession?.();
      setActiveDrag(data);
      setOverData(null);
    },
    [onDragStartSession],
  );

  const handleDragOver = useCallback((event: DragOverEvent) => {
    const data = event.over?.data.current as WorkbenchDragData | undefined;
    setOverData(data ?? null);
  }, []);

  const clearDragState = useCallback(() => {
    setActiveDrag(null);
    setOverData(null);
  }, []);

  const handleDragCancel = useCallback(
    (_event: DragCancelEvent) => {
      clearDragState();
    },
    [clearDragState],
  );

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const action = resolveWorkbenchDragEnd(event);
      clearDragState();

      if (action.type === "move_to_project") {
        onDropSessionToProject(action.session, action.targetProjectId);
        return;
      }

      if (action.type === "reorder") {
        const currentGroupSessions = groupSessionsByKey.get(action.groupKey);
        if (!currentGroupSessions) return;
        const visibleIds = currentGroupSessions.map((item) => item.id);
        const nextIds = reorderGroupSessionIds(
          visibleIds,
          action.activeSessionId,
          action.overSessionId,
        );
        if (nextIds) {
          onReorderGroup(action.groupKey, nextIds);
        }
      }
    },
    [clearDragState, groupSessionsByKey, onDropSessionToProject, onReorderGroup],
  );

  const dropIndicatorFor = (
    groupKey: string,
    sessionId: string,
    index: number,
    list: readonly SessionSummary[],
  ): "before" | "after" | null => {
    if (!activeDrag || overData?.type !== "session") return null;
    if (activeDrag.groupKey !== groupKey || overData.groupKey !== groupKey) return null;
    if (overData.sessionId !== sessionId || activeDrag.sessionId === sessionId) return null;
    const activeIndex = list.findIndex((item) => item.id === activeDrag.sessionId);
    if (activeIndex < 0) return null;
    return activeIndex < index ? "after" : "before";
  };

  const overlayTargetProjectName = useMemo(() => {
    if (!activeDrag || !overData) return null;
    if (overData.type === "project" && overData.project.id !== activeDrag.currentProjectId) {
      return overData.project.name;
    }
    if (
      overData.type === "session" &&
      overData.currentProjectId &&
      overData.currentProjectId !== activeDrag.currentProjectId
    ) {
      return projectById.get(overData.currentProjectId)?.name ?? null;
    }
    return null;
  }, [activeDrag, overData, projectById]);

  const handleLivePillClick = () => {
    if (statusFilter === "active" || statusFilter === "needs_human") {
      onStatusFilterChange("all");
      return;
    }
    onStatusFilterChange(liveCounts.running > 0 ? "active" : "needs_human");
  };

  const livePillText =
    liveCounts.running > 0 && liveCounts.needsHuman > 0
      ? `运行中 ${liveCounts.running} · 待确认 ${liveCounts.needsHuman}`
      : liveCounts.running > 0
        ? `${liveCounts.running} 个进行中`
        : `${liveCounts.needsHuman} 个待确认`;

  const pinnedHasCustomOrder = hasCustomGroupOrder(orderMap, PINNED_GROUP_KEY, pinned);
  const recentHasCustomOrder = hasCustomGroupOrder(orderMap, RECENT_GROUP_KEY, ungrouped);

  return (
    <div className={s.paneBody} data-testid="workbench-chats-pane">
      <div className={s.paneHeader}>
        <h2 className={s.paneTitle}>对话</h2>
        <div className={s.paneHeaderActions}>
          <button
            type="button"
            className={s.headerPrimaryBtn}
            aria-label="新建对话"
            onClick={() => navigate("/")}
          >
            <CtrlPlusIcon size={12} aria-hidden="true" />
            <span>新建对话</span>
          </button>
          <button
            type="button"
            className={s.headerIconBtn}
            data-active={location.pathname.startsWith("/history") ? "true" : undefined}
            aria-label="对话历史"
            title="全部历史"
            onClick={() => navigate("/history")}
          >
            <NavHistoryIcon size={16} aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className={s.controls}>
        <div className={s.searchBox}>
          <ChatSearchIcon size={12} className={s.searchIcon} aria-hidden="true" />
          <input
            type="search"
            className={s.searchInput}
            value={searchQuery}
            onChange={(event) => onSearchQueryChange(event.target.value)}
            placeholder="搜索对话、模型或 ID…"
            aria-label="筛选对话"
            data-testid="workbench-session-search"
          />
          {searchQuery ? (
            <button
              type="button"
              className={s.searchClear}
              aria-label="清空筛选"
              onClick={() => onSearchQueryChange("")}
            >
              <CtrlCloseIcon size={12} aria-hidden="true" />
            </button>
          ) : null}
        </div>

        <div className={s.filterBar} role="group" aria-label="按状态筛选对话">
          {STATUS_FILTERS.map((item) => (
            <button
              key={item.id}
              type="button"
              className={s.filterPill}
              data-filter={item.id}
              data-active={statusFilter === item.id ? "true" : undefined}
              aria-pressed={statusFilter === item.id}
              onClick={() => onStatusFilterChange(item.id)}
            >
              <span>{item.label}</span>
              {item.id === "active" && liveCounts.running > 0 ? (
                <span className={s.filterCount}>{liveCounts.running}</span>
              ) : null}
              {item.id === "needs_human" && liveCounts.needsHuman > 0 ? (
                <span className={s.filterCountWarn}>{liveCounts.needsHuman}</span>
              ) : null}
            </button>
          ))}
        </div>
      </div>

      <div className={s.scrollY}>
        {isFilteredView ? (
          <section className={s.section}>
            <div className={s.sectionHeaderRow}>
              <h2 className={s.workbenchHeading}>
                <span>筛选结果</span>
                <span className={s.labelNum}>{filteredSessions.length}</span>
              </h2>
              <button
                type="button"
                className={s.sectionAction}
                onClick={() => {
                  onSearchQueryChange("");
                  onStatusFilterChange("all");
                }}
              >
                重置
              </button>
            </div>
            {filteredSessions.length === 0 ? (
              <div className={s.empty}>
                {statusFilter === "archived" ? "还没有已归档对话" : "没有匹配的对话"}
              </div>
            ) : (
              filteredSessions.map((sess) => {
                const vs = visualStateOf(sess);
                const isActive = isSessionActiveStatus(vs.status);
                return renderRow(sess, {
                  allowQuickArchive: !isActive && !sess.archived,
                  menuDisabled: isActive,
                  allowMove: !isActive,
                });
              })
            )}
          </section>
        ) : (
          <DndContext
            sensors={sensors}
            collisionDetection={workbenchCollisionDetection}
            onDragStart={handleDragStart}
            onDragOver={handleDragOver}
            onDragEnd={handleDragEnd}
            onDragCancel={handleDragCancel}
          >
            {active.length > 0 ? (
              <section className={s.section}>
                <h2 className={s.workbenchHeading}>
                  <span>进行中</span>
                  <span className={s.labelNum}>{active.length}</span>
                </h2>
                {active.map((sess) => renderRow(sess, { menuDisabled: true }))}
              </section>
            ) : null}

            {pinned.length > 0 ? (
              <section className={s.section} data-group-key={PINNED_GROUP_KEY}>
                <div className={s.sectionHeaderRow}>
                  <h2 className={s.workbenchHeading}>
                    <span>已置顶</span>
                    <span className={s.labelNum}>{pinned.length}</span>
                  </h2>
                  {pinnedHasCustomOrder ? (
                    <button
                      type="button"
                      className={d.sortResetBtn}
                      onClick={() => onResetGroupOrder(PINNED_GROUP_KEY)}
                    >
                      按时间排序
                    </button>
                  ) : null}
                </div>
                <SortableContext
                  items={pinned.map((sess) => sessionDragId(sess.id))}
                  strategy={verticalListSortingStrategy}
                >
                  {pinned.map((sess, index) => {
                    const vs = visualStateOf(sess);
                    const isActive = isSessionActiveStatus(vs.status);
                    return (
                      <SortableSessionItem
                        key={`sort-pin:${sess.id}`}
                        session={sess}
                        groupKey={PINNED_GROUP_KEY}
                        currentProjectId={projectIdOf(sess)}
                        disabled={isActive}
                        dropIndicator={dropIndicatorFor(PINNED_GROUP_KEY, sess.id, index, pinned)}
                      >
                        {renderRow(sess, {
                          allowQuickArchive: !isActive && !sess.archived,
                          menuDisabled: isActive,
                          allowMove: !isActive,
                        })}
                      </SortableSessionItem>
                    );
                  })}
                </SortableContext>
              </section>
            ) : null}

            {showProjectSection ? (
              <section className={s.section} aria-label="按项目分组">
                <div className={s.sectionHeaderRow}>
                  <h2 className={s.workbenchHeading}>按项目分组</h2>
                  {projectGroups.length > 0 ? (
                    <button
                      type="button"
                      className={s.sectionAction}
                      onClick={onToggleAllProjects}
                    >
                      {allProjectsCollapsed ? "展开" : "折叠"}
                    </button>
                  ) : null}
                </div>
                {projectGroups.map((group) => {
                  const collapsed = collapsedProjects.has(group.key);
                  const orderKey = projectGroupOrderKey(group.key);
                  const groupHasCustomOrder = hasCustomGroupOrder(
                    orderMap,
                    orderKey,
                    group.sessions,
                  );
                  const project = group.projectId ? (projectById.get(group.projectId) ?? null) : null;
                  return (
                    <div key={group.key} className={s.projectGroup}>
                      <DroppableProjectFolder
                        project={project}
                        groupKey={group.key}
                        collapsed={collapsed}
                        activeDrag={activeDrag}
                        onAutoExpand={onExpandProject}
                      >
                        {({ isDropTarget }) => (
                          <>
                            <div className={d.projectHeaderWrap}>
                              <button
                                type="button"
                                className={s.projectGroupHeader}
                                aria-expanded={!collapsed}
                                onClick={() => onToggleProjectCollapsed(group.key)}
                                title={group.name}
                              >
                                <span className={s.projectGroupChevron} aria-hidden="true">
                                  {collapsed ? (
                                    <CtrlChevronRightIcon size={12} />
                                  ) : (
                                    <CtrlChevronDownIcon size={12} />
                                  )}
                                </span>
                                <span className={s.projectGroupFolder} aria-hidden="true">
                                  {collapsed ? (
                                    <DocFolderIcon size={12} />
                                  ) : (
                                    <DocFolderOpenIcon size={12} />
                                  )}
                                </span>
                                <span className={s.projectGroupName}>{group.name}</span>
                                {isDropTarget ? (
                                  <span
                                    className={d.projectMoveBadge}
                                    data-testid="project-drop-badge"
                                  >
                                    移入 {group.name}
                                  </span>
                                ) : (
                                  <span className={s.projectGroupCount}>
                                    {group.sessions.length}
                                  </span>
                                )}
                              </button>
                              {groupHasCustomOrder && !isDropTarget ? (
                                <button
                                  type="button"
                                  className={d.sortResetBtn}
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    onResetGroupOrder(orderKey);
                                  }}
                                >
                                  按时间排序
                                </button>
                              ) : null}
                            </div>
                            {!collapsed ? (
                              <div className={s.projectGroupRows}>
                                <SortableContext
                                  items={group.sessions.map((sess) => sessionDragId(sess.id))}
                                  strategy={verticalListSortingStrategy}
                                >
                                  {group.sessions.map((sess, index) => (
                                    <SortableSessionItem
                                      key={`sort-prj:${group.key}:${sess.id}`}
                                      session={sess}
                                      groupKey={orderKey}
                                      currentProjectId={group.projectId}
                                      dropIndicator={dropIndicatorFor(
                                        orderKey,
                                        sess.id,
                                        index,
                                        group.sessions,
                                      )}
                                    >
                                      {renderRow(sess, {
                                        allowQuickArchive: true,
                                        groupedUnderProject: true,
                                        allowMove: true,
                                      })}
                                    </SortableSessionItem>
                                  ))}
                                </SortableContext>
                              </div>
                            ) : null}
                          </>
                        )}
                      </DroppableProjectFolder>
                    </div>
                  );
                })}

                {activeDrag && emptyProjects.length > 0 ? (
                  <>
                    <div className={d.emptyProjectsHint}>拖入空项目</div>
                    {emptyProjects.map((project) => (
                      <div key={`empty-proj:${project.id}`} className={s.projectGroup}>
                        <DroppableProjectFolder
                          project={project}
                          groupKey={project.id}
                          collapsed={true}
                          emptySlot={true}
                          activeDrag={activeDrag}
                        >
                          {({ isDropTarget }) => (
                            <div
                              className={s.projectGroupHeader}
                              data-empty-project-slot={project.id}
                              title={project.name}
                            >
                              <span className={s.projectGroupFolder} aria-hidden="true">
                                <DocFolderIcon size={12} />
                              </span>
                              <span className={s.projectGroupName}>{project.name}</span>
                              {isDropTarget ? (
                                <span
                                  className={d.projectMoveBadge}
                                  data-testid="project-drop-badge"
                                >
                                  移入 {project.name}
                                </span>
                              ) : (
                                <span className={s.projectGroupCount}>0</span>
                              )}
                            </div>
                          )}
                        </DroppableProjectFolder>
                      </div>
                    ))}
                  </>
                ) : null}
              </section>
            ) : null}

            {pinnedProjects.length > 0 ? (
              <section className={s.section}>
                <h2 className={s.workbenchHeading}>置顶项目</h2>
                {pinnedProjects.map((proj) => {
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
                        <NavProjectIcon size={16} />
                      </span>
                      <span className={s.sideItemLabel}>{proj.name}</span>
                    </button>
                  );
                })}
              </section>
            ) : null}

            <section className={s.section} data-group-key={RECENT_GROUP_KEY}>
              <div className={s.sectionHeaderRow}>
                <h2 className={s.workbenchHeading}>最近对话</h2>
                <div className={d.groupHeaderActions}>
                  {recentHasCustomOrder ? (
                    <button
                      type="button"
                      className={d.sortResetBtn}
                      onClick={() => onResetGroupOrder(RECENT_GROUP_KEY)}
                    >
                      按时间排序
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className={s.sectionAction}
                    onClick={() => navigate("/history")}
                  >
                    全部历史 ›
                  </button>
                </div>
              </div>
              {ungrouped.length === 0 ? (
                projectGroups.length === 0 && active.length === 0 && pinned.length === 0 ? (
                  <div className={s.empty}>还没有对话</div>
                ) : null
              ) : (
                <SortableContext
                  items={ungrouped.map((sess) => sessionDragId(sess.id))}
                  strategy={verticalListSortingStrategy}
                >
                  {ungrouped.map((sess, index) => (
                    <SortableSessionItem
                      key={`sort-rec:${sess.id}`}
                      session={sess}
                      groupKey={RECENT_GROUP_KEY}
                      currentProjectId={null}
                      dropIndicator={dropIndicatorFor(RECENT_GROUP_KEY, sess.id, index, ungrouped)}
                    >
                      {renderRow(sess, {
                        allowQuickArchive: true,
                        allowMove: true,
                      })}
                    </SortableSessionItem>
                  ))}
                </SortableContext>
              )}
            </section>

            <DragOverlay dropAnimation={null}>
              {activeDrag ? (
                <SessionDragOverlayCard
                  session={activeDrag.session}
                  semanticStatus={resolveWorkbenchSemanticStatus(
                    activeDrag.session,
                    visualStateOf(activeDrag.session),
                    pinnedSessionIds.has(activeDrag.session.id),
                  )}
                  summary={summaryOf(activeDrag.session)}
                  targetProjectName={overlayTargetProjectName}
                />
              ) : null}
            </DragOverlay>
          </DndContext>
        )}
      </div>

      <div className={s.paneFooter} data-testid="workbench-pane-footer">
        {liveCounts.total > 0 ? (
          <button
            type="button"
            className={s.livePill}
            data-testid="workbench-live-pill"
            data-active={
              statusFilter === "active" || statusFilter === "needs_human"
                ? "true"
                : undefined
            }
            onClick={handleLivePillClick}
            title="点击筛选进行中的对话"
          >
            <span className={s.livePillDot} aria-hidden="true" />
            <span>{livePillText}</span>
          </button>
        ) : (
          <span className={s.paneFooterHint}>
            {totalSessionCount > 0 ? `共 ${totalSessionCount} 个对话` : "工作台就绪"}
          </span>
        )}
      </div>
    </div>
  );
}
