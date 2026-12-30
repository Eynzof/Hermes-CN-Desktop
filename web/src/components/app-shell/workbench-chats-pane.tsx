import { Fragment, useCallback, useMemo, useState, type ReactNode } from "react";
import { sessionRowKey } from "@/lib/session-profile";
import { scopedSessionKey } from "@/lib/session-key";
import { isSessionPinned } from "@/lib/session-ui-state";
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
import { useNavigate } from "react-router-dom";
import { ChatPinIcon } from "@hermes/icons";
import type { SessionSummary } from "@hermes/protocol";
import { Collapsible } from "@/components/ui/collapsible";
import { isSessionActiveStatus, type SessionVisualState } from "@/lib/session-activity";
import {
  folderGroupOrderKey,
  type SessionFolder,
} from "@/lib/session-folders";
import {
  hasCustomGroupOrder,
  reorderGroupSessionIds,
  type WorkbenchSessionOrderMap,
} from "@/lib/workbench-session-order";
import { resolveWorkbenchSemanticStatus } from "@/lib/workbench-session-summary";
import type {
  WorkbenchDisplayMode,
  WorkbenchSortMode,
} from "@/lib/workbench-view-prefs";
import type {
  WorkbenchChannelOption,
  WorkbenchOriginFilter,
  WorkbenchSessionTypeFilter,
  WorkbenchStatusFilter,
} from "./workbench-chat-helpers";
import {
  ACTIVE_GROUP_KEY,
  DroppableRecentSection,
  FolderDragOverlayCard,
  PINNED_TOP_GROUP_KEY,
  RECENT_GROUP_KEY,
  SessionDragOverlayCard,
  SortableSessionItem,
  folderTopDragId,
  resolveWorkbenchDragEnd,
  sessionDragId,
  workbenchCollisionDetection,
  type WorkbenchActiveDragData,
  type WorkbenchDragData,
} from "./workbench-dnd-wrappers";
import { WorkbenchFolderRow } from "./workbench-folder-row";
import { UncategorizedDivider } from "./uncategorized-divider";
import {
  WorkbenchArchivedBanner,
  WorkbenchChatsToolbar,
} from "./workbench-chats-toolbar";
import { computeRecentDayBreaks } from "./workbench-recent-time-buckets";
import r from "./workbench-session-row.module.css";
import s from "./workbench-sidebar.module.css";
import d from "./workbench-dnd.module.css";

export { PINNED_TOP_GROUP_KEY, RECENT_GROUP_KEY };

export type PinnedTopRenderItem =
  | { type: "pin"; topId: string; session: SessionSummary }
  | { type: "folder"; topId: string; folder: SessionFolder; sessions: SessionSummary[] };

export interface RenderRowOptions {
  allowQuickArchive?: boolean;
  groupedUnderFolder?: boolean;
}

export interface WorkbenchChatsPaneProps {
  searchQuery: string;
  onSearchQueryChange: (value: string) => void;
  statusFilter: WorkbenchStatusFilter;
  onStatusFilterChange: (next: WorkbenchStatusFilter) => void;
  sessionTypeFilter?: WorkbenchSessionTypeFilter;
  onSessionTypeFilterChange?: (next: WorkbenchSessionTypeFilter) => void;
  showOriginFilter?: boolean;
  originFilter?: WorkbenchOriginFilter;
  onOriginFilterChange?: (next: WorkbenchOriginFilter) => void;
  channelFilter?: string | null;
  onChannelFilterChange?: (next: string | null) => void;
  availableChannels?: readonly WorkbenchChannelOption[];
  onResetFilters?: () => void;
  displayMode: WorkbenchDisplayMode;
  onDisplayModeChange: (mode: WorkbenchDisplayMode) => void;
  sortMode: WorkbenchSortMode;
  onSortModeChange: (mode: WorkbenchSortMode) => void;
  isFilteredView: boolean;
  filteredSessions: SessionSummary[];
  active: SessionSummary[];
  pinnedTopItems: PinnedTopRenderItem[];
  recent: SessionSummary[];
  allFolders: SessionFolder[];
  collapsedFolderIds: ReadonlySet<string>;
  openFolderMenuId: string | null;
  onOpenCreateFolder: () => void;
  onToggleFolderCollapsed: (folderId: string) => void;
  onExpandFolder: (folderId: string) => void;
  onNewChatInFolder: (folder: SessionFolder) => void;
  onOpenFolderMenu: (folder: SessionFolder, x: number, y: number) => void;
  pinnedSessionIds: ReadonlySet<string>;
  pendingArchiveIds?: ReadonlySet<string>;
  now: Date;
  visualStateOf: (sess: SessionSummary) => SessionVisualState;
  summaryOf: (sess: SessionSummary) => string;
  folderIdOf: (sess: SessionSummary) => string | null;
  groupOrderMap: WorkbenchSessionOrderMap;
  onReorderPinnedTop: (nextTopIds: string[]) => void;
  onReorderGroup: (groupKey: string, nextIds: string[]) => void;
  onResetGroupOrder: (groupKey: string) => void;
  onDragStartItem?: () => void;
  onDropSessionToFolder: (session: SessionSummary, folderId: string) => void;
  onDropSessionToRecent: (session: SessionSummary) => void;
  liveCounts: { running: number; needsHuman: number; total: number };
  totalSessionCount: number;
  uncategorizedCollapsed: boolean;
  onToggleUncategorizedCollapsed: () => void;
  isOrganizing: boolean;
  onTriggerOrganize: () => void;
  onCancelOrganize: () => void;
  renderRow: (sess: SessionSummary, opts?: RenderRowOptions) => ReactNode;
}

export function WorkbenchChatsPane({
  searchQuery,
  onSearchQueryChange,
  statusFilter,
  onStatusFilterChange,
  sessionTypeFilter,
  onSessionTypeFilterChange,
  showOriginFilter,
  originFilter,
  onOriginFilterChange,
  channelFilter,
  onChannelFilterChange,
  availableChannels,
  onResetFilters,
  displayMode,
  onDisplayModeChange,
  sortMode,
  onSortModeChange,
  isFilteredView,
  filteredSessions,
  active,
  pinnedTopItems,
  recent,
  allFolders,
  collapsedFolderIds,
  openFolderMenuId,
  onOpenCreateFolder,
  onToggleFolderCollapsed,
  onExpandFolder,
  onNewChatInFolder,
  onOpenFolderMenu,
  pinnedSessionIds,
  pendingArchiveIds,
  now,
  visualStateOf,
  summaryOf,
  folderIdOf,
  groupOrderMap,
  onReorderPinnedTop,
  onReorderGroup,
  onResetGroupOrder,
  onDragStartItem,
  onDropSessionToFolder,
  onDropSessionToRecent,
  liveCounts,
  totalSessionCount,
  uncategorizedCollapsed,
  onToggleUncategorizedCollapsed,
  isOrganizing,
  onTriggerOrganize,
  onCancelOrganize,
  renderRow,
}: WorkbenchChatsPaneProps) {
  const navigate = useNavigate();

  const [activeDrag, setActiveDrag] = useState<WorkbenchActiveDragData | null>(null);
  const [overData, setOverData] = useState<WorkbenchDragData | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const folderById = useMemo(
    () => new Map(allFolders.map((folder) => [folder.id, folder])),
    [allFolders],
  );

  const groupSessionsByKey = useMemo(() => {
    const map = new Map<string, readonly SessionSummary[]>();
    map.set(RECENT_GROUP_KEY, recent);
    for (const item of pinnedTopItems) {
      if (item.type === "folder") {
        map.set(folderGroupOrderKey(item.folder.id), item.sessions);
      }
    }
    return map;
  }, [pinnedTopItems, recent]);

  const handleDragStart = useCallback(
    (event: DragStartEvent) => {
      const data = event.active.data.current as WorkbenchActiveDragData | undefined;
      if (!data || (data.type !== "session" && data.type !== "folder-top")) return;
      onDragStartItem?.();
      setActiveDrag(data);
      setOverData(null);
    },
    [onDragStartItem],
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

      if (action.type === "move_to_folder") {
        onDropSessionToFolder(action.session, action.targetFolderId);
        return;
      }

      if (action.type === "remove_from_folder") {
        onDropSessionToRecent(action.session);
        return;
      }

      if (action.type === "reorder_pinned_top") {
        const visibleTopIds = pinnedTopItems.map((item) => item.topId);
        const nextTopIds = reorderGroupSessionIds(
          visibleTopIds,
          action.activeTopId,
          action.overTopId,
        );
        if (nextTopIds) {
          onReorderPinnedTop(nextTopIds);
        }
        return;
      }

      if (action.type === "reorder_group") {
        const currentGroupSessions = groupSessionsByKey.get(action.groupKey);
        if (!currentGroupSessions) return;
        const visibleKeys = currentGroupSessions.map((item) =>
          scopedSessionKey({ id: item.id, profile: item.profile }),
        );
        const nextKeys = reorderGroupSessionIds(
          visibleKeys,
          action.activeSessionKey,
          action.overSessionKey,
        );
        if (nextKeys) {
          onReorderGroup(action.groupKey, nextKeys);
        }
      }
    },
    [
      clearDragState,
      groupSessionsByKey,
      onDropSessionToFolder,
      onDropSessionToRecent,
      onReorderGroup,
      onReorderPinnedTop,
      pinnedTopItems,
    ],
  );

  const sessionDropIndicatorFor = (
    groupKey: string,
    sessionKey: string,
    index: number,
    list: readonly SessionSummary[],
  ): "before" | "after" | null => {
    if (activeDrag?.type !== "session" || overData?.type !== "session") return null;
    if (activeDrag.groupKey !== groupKey || overData.groupKey !== groupKey) return null;
    const activeKey =
      activeDrag.sessionKey ??
      scopedSessionKey({ id: activeDrag.session.id, profile: activeDrag.session.profile });
    const overKey =
      overData.sessionKey ??
      scopedSessionKey({ id: overData.session.id, profile: overData.session.profile });
    if (overKey !== sessionKey || activeKey === sessionKey) return null;
    const activeIndex = list.findIndex(
      (item) => scopedSessionKey({ id: item.id, profile: item.profile }) === activeKey,
    );
    if (activeIndex < 0) return null;
    return activeIndex < index ? "after" : "before";
  };

  const pinnedTopDropIndicatorFor = (
    topId: string,
    index: number,
  ): "before" | "after" | null => {
    if (!activeDrag || !overData) return null;
    const activeTopId =
      activeDrag.type === "folder-top"
        ? activeDrag.topItemId
        : activeDrag.groupKey === PINNED_TOP_GROUP_KEY
          ? activeDrag.topItemId
          : null;
    const overTopId =
      overData.type === "folder-top"
        ? overData.topItemId
        : overData.type === "session" && overData.groupKey === PINNED_TOP_GROUP_KEY
          ? overData.topItemId
          : null;
    if (!activeTopId || !overTopId || overTopId !== topId || activeTopId === topId) {
      return null;
    }
    const activeIndex = pinnedTopItems.findIndex((item) => item.topId === activeTopId);
    if (activeIndex < 0) return null;
    return activeIndex < index ? "after" : "before";
  };

  const overlayTargetBadgeText = useMemo(() => {
    if (activeDrag?.type !== "session" || !overData) return null;
    // Folder drop zones and the Recent drop zone already render their own inline
    // "移入 …" / "移出文件夹" pill; only show the overlay pill when hovering a
    // session row inside another folder where the folder header may be scrolled away.
    if (
      overData.type === "session" &&
      overData.currentFolderId &&
      overData.currentFolderId !== activeDrag.currentFolderId
    ) {
      const target = folderById.get(overData.currentFolderId);
      return target ? `移入 ${target.name}` : null;
    }
    return null;
  }, [activeDrag, folderById, overData]);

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
        ? `运行中 ${liveCounts.running}`
        : `待确认 ${liveCounts.needsHuman}`;

  const showManualSortReset = sortMode === "manual";
  const recentHasCustomOrder =
    showManualSortReset && hasCustomGroupOrder(groupOrderMap, RECENT_GROUP_KEY, recent);

  const recentDayBreaks = useMemo(
    () => (recentHasCustomOrder ? new Map() : computeRecentDayBreaks(recent, now)),
    [now, recent, recentHasCustomOrder],
  );

  const uncategorizedAlerts = useMemo(() => {
    let count = 0;
    let hasError = false;
    for (const sess of recent) {
      const st = visualStateOf(sess).status;
      if (st === "needs_human" || st === "error") {
        count += 1;
        if (st === "error") hasError = true;
      }
    }
    return { count, hasError };
  }, [recent, visualStateOf]);

  const pinnedTopSortableIds = useMemo(
    () =>
      pinnedTopItems.map((item) =>
        item.type === "folder" ? folderTopDragId(item.folder.id) : sessionDragId(item.session),
      ),
    [pinnedTopItems],
  );

  return (
    <div
      className={s.paneBody}
      data-testid="workbench-chats-pane"
      data-display-mode={displayMode}
    >
      <WorkbenchChatsToolbar
        searchQuery={searchQuery}
        onSearchQueryChange={onSearchQueryChange}
        statusFilter={statusFilter}
        onStatusFilterChange={onStatusFilterChange}
        sessionTypeFilter={sessionTypeFilter}
        onSessionTypeFilterChange={onSessionTypeFilterChange}
        showOriginFilter={showOriginFilter}
        originFilter={originFilter}
        onOriginFilterChange={onOriginFilterChange}
        channelFilter={channelFilter}
        onChannelFilterChange={onChannelFilterChange}
        availableChannels={availableChannels}
        displayMode={displayMode}
        onDisplayModeChange={onDisplayModeChange}
        sortMode={sortMode}
        onSortModeChange={onSortModeChange}
        liveCounts={liveCounts}
      />

      <div className={s.scrollY}>
        {statusFilter === "archived" ? (
          <WorkbenchArchivedBanner
            count={filteredSessions.length}
            onBack={() => onStatusFilterChange("all")}
          />
        ) : null}

        {isFilteredView ? (
          <section className={s.section}>
            {statusFilter !== "archived" ? (
              <div className={s.sectionHeaderRow}>
                <h2 className={s.workbenchHeading}>
                  <span>
                    {statusFilter === "active"
                      ? "进行中"
                      : statusFilter === "needs_human"
                        ? "需确认"
                        : "筛选结果"}
                  </span>
                  <span className={s.labelNum}>{filteredSessions.length}</span>
                </h2>
                <button
                  type="button"
                  className={s.sectionAction}
                  onClick={() => {
                    if (onResetFilters) {
                      onResetFilters();
                    } else {
                      onSearchQueryChange("");
                      onStatusFilterChange("all");
                      onSessionTypeFilterChange?.("all");
                    }
                  }}
                >
                  重置
                </button>
              </div>
            ) : null}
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
              <section className={s.section} data-group-key={ACTIVE_GROUP_KEY}>
                <h2 className={s.workbenchHeading}>
                  <span>进行中</span>
                  <span className={s.labelNum}>{active.length}</span>
                </h2>
                <SortableContext
                  items={active.map((sess) => sessionDragId(sess))}
                  strategy={verticalListSortingStrategy}
                >
                  {active.map((sess) => (
                    <SortableSessionItem
                      key={`sort-active:${sessionRowKey(sess)}`}
                      session={sess}
                      groupKey={ACTIVE_GROUP_KEY}
                      currentFolderId={folderIdOf(sess)}
                      disabled={Boolean(pendingArchiveIds?.has(sessionRowKey(sess)))}
                    >
                      {renderRow(sess, { allowQuickArchive: false })}
                    </SortableSessionItem>
                  ))}
                </SortableContext>
              </section>
            ) : null}

            <section
              className={s.section}
              data-group-key={PINNED_TOP_GROUP_KEY}
              aria-label="已固定"
            >
              <div className={s.sectionHeaderRow}>
                <h2 className={`${s.workbenchHeading} ${s.workbenchHeadingPinned}`}>
                  <span>已固定</span>
                  <ChatPinIcon size={12} className={s.headingPinIcon} aria-hidden="true" />
                </h2>
                <button
                  type="button"
                  className={s.sectionTextBtn}
                  data-testid="workbench-new-folder-btn"
                  aria-label="新建文件夹"
                  onClick={onOpenCreateFolder}
                >
                  新建文件夹
                </button>
              </div>

              {pinnedTopItems.length > 0 ? (
                <SortableContext
                  items={pinnedTopSortableIds}
                  strategy={verticalListSortingStrategy}
                >
                  {pinnedTopItems.map((item, index) => {
                    if (item.type === "pin") {
                      const sess = item.session;
                      const vs = visualStateOf(sess);
                      const isActive = isSessionActiveStatus(vs.status);
                      return (
                        <SortableSessionItem
                          key={`sort-pin:${sessionRowKey(sess)}`}
                          session={sess}
                          groupKey={PINNED_TOP_GROUP_KEY}
                          currentFolderId={null}
                          topItemId={item.topId}
                          disabled={Boolean(pendingArchiveIds?.has(sessionRowKey(sess)))}
                          dropIndicator={pinnedTopDropIndicatorFor(item.topId, index)}
                        >
                          {renderRow(sess, {
                            allowQuickArchive: !isActive && !sess.archived,
                          })}
                        </SortableSessionItem>
                      );
                    }

                    const orderKey = folderGroupOrderKey(item.folder.id);
                    const folderHasCustomOrder =
                      showManualSortReset &&
                      hasCustomGroupOrder(groupOrderMap, orderKey, item.sessions);

                    return (
                      <WorkbenchFolderRow
                        key={item.folder.id}
                        folder={item.folder}
                        sessions={item.sessions}
                        collapsed={collapsedFolderIds.has(item.folder.id)}
                        menuOpen={openFolderMenuId === item.folder.id}
                        hasCustomOrder={folderHasCustomOrder}
                        activeDrag={activeDrag}
                        pendingArchiveIds={pendingArchiveIds}
                        topDropIndicator={pinnedTopDropIndicatorFor(item.topId, index)}
                        onToggleCollapsed={onToggleFolderCollapsed}
                        onAutoExpand={onExpandFolder}
                        onNewChatInFolder={onNewChatInFolder}
                        onOpenFolderMenu={onOpenFolderMenu}
                        onResetGroupOrder={onResetGroupOrder}
                        sessionDropIndicatorFor={sessionDropIndicatorFor}
                        renderSessionRow={(sess) =>
                          renderRow(sess, {
                            allowQuickArchive: true,
                            groupedUnderFolder: true,
                          })
                        }
                      />
                    );
                  })}
                </SortableContext>
              ) : null}
            </section>

            <DroppableRecentSection activeDrag={activeDrag}>
              {({ isDropTarget: isRecentDropTarget }) => (
                <section className={s.section} data-group-key={RECENT_GROUP_KEY}>
                  <UncategorizedDivider
                    collapsed={uncategorizedCollapsed}
                    count={recent.length}
                    alertCount={uncategorizedAlerts.count}
                    hasErrorAlert={uncategorizedAlerts.hasError}
                    isAnalyzing={isOrganizing}
                    canOrganize={recent.length > 0}
                    isDropTarget={isRecentDropTarget}
                    hasCustomOrder={recentHasCustomOrder}
                    onToggleCollapsed={onToggleUncategorizedCollapsed}
                    onTriggerOrganize={onTriggerOrganize}
                    onCancelOrganize={onCancelOrganize}
                    onNewChat={() => navigate("/")}
                    onResetOrder={() => onResetGroupOrder(RECENT_GROUP_KEY)}
                  />
                  <Collapsible open={!uncategorizedCollapsed} speed="fast">
                    {recent.length === 0 ? (
                      pinnedTopItems.length === 0 && active.length === 0 ? (
                        <div className={s.empty}>还没有对话</div>
                      ) : null
                    ) : (
                      <SortableContext
                        items={recent.map((sess) => sessionDragId(sess))}
                        strategy={verticalListSortingStrategy}
                      >
                        {recent.map((sess, index) => {
                          const dayBreak = recentDayBreaks.get(index);
                          return (
                            <Fragment key={`sort-rec:${sessionRowKey(sess)}`}>
                              {dayBreak ? (
                                <div
                                  className={r.recentDayHeading}
                                  data-recent-day-heading="true"
                                  data-day-label={dayBreak.label}
                                  data-first-heading={index === 0 ? "true" : undefined}
                                >
                                  <span className={r.recentDayHeadingText}>{dayBreak.label}</span>
                                </div>
                              ) : null}
                              <SortableSessionItem
                                session={sess}
                                groupKey={RECENT_GROUP_KEY}
                                currentFolderId={null}
                                disabled={uncategorizedCollapsed || Boolean(pendingArchiveIds?.has(sessionRowKey(sess)))}
                                dropIndicator={sessionDropIndicatorFor(
                                  RECENT_GROUP_KEY,
                                  scopedSessionKey({ id: sess.id, profile: sess.profile }),
                                  index,
                                  recent,
                                )}
                              >
                                {renderRow(sess, { allowQuickArchive: true })}
                              </SortableSessionItem>
                            </Fragment>
                          );
                        })}
                      </SortableContext>
                    )}
                  </Collapsible>
                </section>
              )}
            </DroppableRecentSection>

            <DragOverlay dropAnimation={null}>
              {activeDrag?.type === "session" ? (
                <SessionDragOverlayCard
                  session={activeDrag.session}
                  semanticStatus={resolveWorkbenchSemanticStatus(
                    activeDrag.session,
                    visualStateOf(activeDrag.session),
                    isSessionPinned(activeDrag.session.id, activeDrag.session.profile, pinnedSessionIds),
                  )}
                  summary={summaryOf(activeDrag.session)}
                  targetBadgeText={overlayTargetBadgeText}
                />
              ) : activeDrag?.type === "folder-top" ? (
                <FolderDragOverlayCard folder={activeDrag.folder} />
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
            <span
              className={s.livePillDot}
              data-tone={liveCounts.running > 0 ? "running" : "warning"}
              aria-hidden="true"
            />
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
