import { useRailShortcuts } from "./use-rail-shortcuts";
import { registerEscapeHandler } from "@/lib/shortcut-registry";
import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
} from "react";
import { useAtomValue } from "jotai";
import { useLocation, useNavigate } from "react-router-dom";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragCancelEvent,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { useMemoryPendingSummary } from "@/hooks/use-memory-pending";
import { useGroupPrefetchHandlers } from "@/hooks/use-group-prefetch";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { useStatus } from "@/hooks/use-status";
import {
  RAIL_NAV_SYSTEM_IDS,
  RAIL_NAV_WORKBENCH_IDS,
  isDefaultRailNavOrder,
  isRailShortcutItemId,
  parseRailShortcutItemId,
  readRailNavConfig,
  reorderRailNavIds,
  resetRailNavOrder,
  subscribeRailNavConfigChanges,
  toRailShortcutItemId,
  unpinRailShortcut,
  writeRailNavOrder,
  type RailNavItemId,
  type RailShortcutItemId,
} from "@/lib/rail-nav-order";
import { preloadRoute } from "@/lib/route-preload";
import { chatSessionSummaryMapAtom } from "@/lib/session-activity";
import {
  readArchivedGroupIds,
  readMutedGroupIds,
  subscribeGroupUiStateChanges,
} from "@/lib/group-ui-state";
import {
  groupRoomsSnapshotAtom,
  groupRoomSummariesAtom,
} from "@/stores/group-chat-ui";
import {
  agentRailDestination,
  isAgentRailLocation,
  isAgentTaskLocation,
  parsePathToLocation,
  usePassiveAgents,
} from "./agent-route-memory";
import { isAgentChatActive } from "@/components/bots/agent-roster-section";
import {
  findMatchingPinnedShortcut,
  rememberShortcutPath,
  shortcutRailDestination,
} from "./rail-shortcuts";
import {
  TOP_TABS,
  getRememberedChatPath,
  groupRailDestination,
  isChatRoutePath,
  isGroupRoutePath,
  topTabDestination,
  useActiveTopTab,
  useRememberAgentRoute,
  useRememberChatRoute,
  useRememberGroupRoute,
} from "./use-active-top-tab";
import { RailBrandHeader } from "./shell-brand-header";
import { CommunityWikiRailFallback } from "./community-wiki-rail-fallback";
import {
  WorkbenchAccountSlots,
  WorkbenchKnowledgeRailSlot,
  useHasWorkbenchAccountSlots,
  useIsWorkbenchExtensionActive,
} from "./workbench-extension-slots";
import type { WorkbenchRailView } from "./workbench-chat-helpers";
import {
  FixedRailButton,
  RAIL_CORE_DEFS,
  RAIL_DND_AUTO_SCROLL,
  RailNavContextMenu,
  SortableRailButton,
  createRestrictRailDragToZoneModifier,
  resolveRailRenderDef,
  restrictRailDragToVerticalAxis,
  type RailRenderDef,
} from "./workbench-rail-nav-parts";
import s from "./workbench-rail-nav.module.css";

export { createRestrictRailDragToZoneModifier, restrictRailDragToVerticalAxis };

const CONFIG_TAB_DEF = TOP_TABS.find((t) => t.id === "skills")!;
const ADVANCED_TAB_DEF = TOP_TABS.find((t) => t.id === "advanced")!;

type RailContextMenuItemId = RailNavItemId | "knowledge";

export interface WorkbenchRailNavProps {
  activeRailView: WorkbenchRailView;
  liveCount?: number;
  showCompactBrand?: boolean;
  onSelectRailView: (view: WorkbenchRailView) => void;
}

export function WorkbenchRailNav({
  activeRailView,
  liveCount: liveCountProp,
  showCompactBrand = false,
  onSelectRailView,
}: WorkbenchRailNavProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const activeTab = useActiveTopTab();
  const extensionRouteActive = useIsWorkbenchExtensionActive();
  const hasAccountSlots = useHasWorkbenchAccountSlots();
  const activeProfile = useActiveProfileName();
  const groupPrefetch = useGroupPrefetchHandlers();
  const passiveAgents = usePassiveAgents();
  useRememberChatRoute(activeProfile);
  useRememberAgentRoute(activeProfile);
  useRememberGroupRoute(activeProfile);

  const { data: status, isError: statusError, isLoading: statusLoading } = useStatus();
  const pendingMemorySummary = useMemoryPendingSummary();
  const pendingMemoryCount = pendingMemorySummary.data?.pendingCount ?? 0;
  const summaryBySession = useAtomValue(chatSessionSummaryMapAtom);
  const knownGroupRooms = useAtomValue(groupRoomsSnapshotAtom);
  const groupSummaries = useAtomValue(groupRoomSummariesAtom);
  const [archivedGroupIds, setArchivedGroupIds] = useState(readArchivedGroupIds);
  const [mutedGroupIds, setMutedGroupIds] = useState(readMutedGroupIds);
  const [navConfig, setNavConfig] = useState(readRailNavConfig);
  const [draggingId, setDraggingId] = useState<RailNavItemId | null>(null);
  const shortcutZoneRef = useRef<HTMLDivElement | null>(null);
  const dndModifiers = useMemo(
    () => [
      createRestrictRailDragToZoneModifier(
        () => shortcutZoneRef.current?.getBoundingClientRect() ?? null,
      ),
    ],
    [],
  );
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    itemId: RailContextMenuItemId;
  } | null>(null);

  const { order, pinned: pinnedShortcuts } = navConfig;
  const shortcutItemIds = useMemo(
    () => order.filter((item): item is RailShortcutItemId => isRailShortcutItemId(item)),
    [order],
  );

  useEffect(
    () =>
      subscribeGroupUiStateChanges(() => {
        setArchivedGroupIds(readArchivedGroupIds());
        setMutedGroupIds(readMutedGroupIds());
      }),
    [],
  );

  useEffect(
    () =>
      subscribeRailNavConfigChanges(() => {
        setNavConfig(readRailNavConfig());
      }),
    [],
  );

  useEffect(() => {
    rememberShortcutPath(
      activeProfile,
      `${location.pathname}${location.search}`,
      pinnedShortcuts,
    );
  }, [activeProfile, location.pathname, location.search, pinnedShortcuts]);

  const groupDotTone = useMemo<"working" | "pending" | null>(() => {
    let hasWorking = false;
    const liveIds = knownGroupRooms && new Set(knownGroupRooms
      .filter((room) => room.disbanded_at == null).map((room) => room.room_id));
    for (const summary of Object.values(groupSummaries)) {
      if (liveIds && !liveIds.has(summary.roomId)) continue;
      if (archivedGroupIds.has(summary.roomId) || mutedGroupIds.has(summary.roomId)) continue;
      if (summary.pendingCount > 0) return "pending";
      if (summary.working) hasWorking = true;
    }
    return hasWorking ? "working" : null;
  }, [archivedGroupIds, groupSummaries, knownGroupRooms, mutedGroupIds]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const { derivedLiveCount, derivedAgentLiveCount } = useMemo(() => {
    let chatCount = 0;
    let agentCount = 0;
    for (const [sessionId, entry] of Object.entries(summaryBySession)) {
      if (entry.streamStatus !== "streaming" && entry.pendingApprovalCount <= 0) continue;
      if (passiveAgents.some((agent) => isAgentChatActive(agent, sessionId))) {
        agentCount += 1;
      } else {
        chatCount += 1;
      }
    }
    return {
      derivedLiveCount: typeof liveCountProp === "number" ? liveCountProp : chatCount,
      derivedAgentLiveCount: agentCount,
    };
  }, [liveCountProp, passiveAgents, summaryBySession]);

  useEffect(() => {
    if (!contextMenu) return;
    const onPointerDown = () => setContextMenu(null);
    const unbindEscape = registerEscapeHandler({
      id: "rail-nav-context-menu", priority: 90, capture: true, allowInEditable: true,
      overlay: '[data-testid="rail-nav-context-menu"]',
      handler: () => { setContextMenu(null); return true; },
    });
    window.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      unbindEscape();
    };
  }, [contextMenu]);

  const gatewayOffline = Boolean(statusError) || (!statusLoading && !status);
  const rawGatewayState = status?.gateway_state?.trim().toLowerCase() ?? "";
  const gatewayErrored =
    rawGatewayState === "error" ||
    rawGatewayState === "failed" ||
    rawGatewayState === "crashed";
  const advancedStatusDot: { tone: "offline" | "busy"; label: string } | null = gatewayOffline
    ? { tone: "offline", label: "内核离线或连接异常" }
    : gatewayErrored
      ? { tone: "busy", label: "消息网关状态异常" }
      : null;

  const isRailDragging = draggingId !== null;
  const activeShortcutId = useMemo(
    () => findMatchingPinnedShortcut(location.pathname, pinnedShortcuts),
    [location.pathname, pinnedShortcuts],
  );
  const memoryShortcutPinned = pinnedShortcuts.includes("memory");
  const isAgentTask = isAgentTaskLocation(location, passiveAgents, activeProfile);
  const isAgentRail = isAgentRailLocation(location, passiveAgents, activeProfile);

  // Strictly mutually exclusive single highlight:
  // 1. Pinned shortcut -> 2. Extension slot -> 3. Workbench core -> 4. System entry.
  const isPrimaryActive = useCallback(
    (item: RailRenderDef): boolean => {
      if (activeShortcutId) {
        return item.id === toRailShortcutItemId(activeShortcutId);
      }
      if (item.shortcutId) return false;
      const p = location.pathname;
      if (item.id === "config") return activeTab === "skills";
      if (item.id === "advanced") return activeTab === "advanced";
      if (activeTab !== "workbench" && activeTab !== null) return false;
      if (item.id === "kanban") return p.startsWith("/kanban");
      if (item.id === "artifacts") return p === "/artifacts" || p.startsWith("/artifacts/");
      if (item.id === "agents") return activeRailView === "agents" || isAgentRail;
      if (item.id === "groups") return activeRailView === "groups" || p.startsWith("/groups");
      return (
        activeRailView === "chats" &&
        !extensionRouteActive &&
        !isAgentRail &&
        !(p === "/knowledge" || p.startsWith("/knowledge/")) &&
        !p.startsWith("/kanban") &&
        !p.startsWith("/artifacts") &&
        !p.startsWith("/agents") &&
        !p.startsWith("/groups")
      );
    },
    [activeRailView, activeShortcutId, activeTab, extensionRouteActive, isAgentRail, location.pathname],
  );

  const destinationFor = useCallback(
    (item: RailRenderDef): string => {
      if (item.shortcutId) {
        return shortcutRailDestination(
          activeProfile,
          item.shortcutId,
          `${location.pathname}${location.search}`,
        );
      }
      if (item.id === "chats") {
        const safeRememberedChat = () => {
          const remembered = getRememberedChatPath(activeProfile);
          if (
            remembered &&
            !isAgentTaskLocation(parsePathToLocation(remembered), passiveAgents, activeProfile)
          ) {
            return remembered;
          }
          return "/";
        };
        if (isAgentTask) {
          return safeRememberedChat();
        }
        if (isChatRoutePath(location.pathname)) {
          return `${location.pathname}${location.search}`;
        }
        return safeRememberedChat();
      }
      if (item.id === "agents") {
        return agentRailDestination(activeProfile, location, passiveAgents);
      }
      if (item.id === "groups") {
        return groupRailDestination(
          activeProfile,
          `${location.pathname}${location.search}`,
          knownGroupRooms,
          archivedGroupIds,
        );
      }
      if (item.id === "config") {
        return topTabDestination(activeProfile, CONFIG_TAB_DEF, location.pathname);
      }
      if (item.id === "advanced") {
        return topTabDestination(activeProfile, ADVANCED_TAB_DEF, location.pathname);
      }
      return item.path;
    },
    [
      activeProfile,
      archivedGroupIds,
      isAgentTask,
      knownGroupRooms,
      location,
      passiveAgents,
    ],
  );

  const handlePrimaryClick = (item: RailRenderDef) => {
    if (item.shortcutId) {
      const dest = destinationFor(item);
      if (dest !== `${location.pathname}${location.search}`) {
        navigate(dest);
      }
      return;
    }
    if (item.id === "chats") {
      onSelectRailView("chats");
      if (!isChatRoutePath(location.pathname) || isAgentTask || activeRailView !== "chats") {
        navigate(destinationFor(item), { state: null });
      }
      return;
    }
    if (item.id === "agents") {
      onSelectRailView("agents");
      if (!isAgentRail || activeRailView !== "agents") {
        const dest = destinationFor(item);
        navigate(
          dest,
          dest.startsWith("/tasks/") ? { state: { railView: "agents" } } : undefined,
        );
      }
      return;
    }
    if (item.id === "groups") {
      onSelectRailView("groups");
      if (!isGroupRoutePath(location.pathname)) {
        navigate(destinationFor(item));
      }
      return;
    }

    if (item.railView) {
      onSelectRailView(item.railView);
    }
    if (!isPrimaryActive(item)) {
      navigate(destinationFor(item));
    }
  };

  useRailShortcuts((id) => handlePrimaryClick(RAIL_CORE_DEFS[id]));

  const handleDragStart = (event: DragStartEvent) => {
    const activeId = event.active.id as RailNavItemId;
    if (!isRailShortcutItemId(activeId)) return;
    setDraggingId(activeId);
    setContextMenu(null);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    setDraggingId(null);
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const next = reorderRailNavIds(
      order,
      active.id as RailNavItemId,
      over.id as RailNavItemId,
    );
    if (!next) return;
    writeRailNavOrder(next);
  };

  const handleDragCancel = (_event: DragCancelEvent) => {
    setDraggingId(null);
  };

  const handleOpenContextMenu = (
    itemId: RailContextMenuItemId,
    event: MouseEvent<HTMLButtonElement>,
  ) => {
    event.preventDefault();
    setContextMenu({ x: event.clientX, y: event.clientY, itemId });
  };

  const handleUnpinContextShortcut = () => {
    if (!contextMenu) return;
    const shortcutId = parseRailShortcutItemId(contextMenu.itemId);
    if (shortcutId) {
      unpinRailShortcut(shortcutId);
    }
    setContextMenu(null);
  };

  const handleResetOrder = () => {
    resetRailNavOrder();
    setContextMenu(null);
  };

  const buildButtonProps = (itemId: RailNavItemId) => {
    const item = resolveRailRenderDef(itemId);
    const showPendingMemoryBadge = memoryShortcutPinned
      ? item.shortcutId === "memory"
      : item.id === "config";
    return {
      item,
      active: isPrimaryActive(item),
      railDragging: isRailDragging,
      liveCount: derivedLiveCount,
      agentLiveCount: derivedAgentLiveCount,
      groupDotTone,
      showPendingMemoryBadge,
      pendingMemoryCount,
      advancedStatusDot,
      onClick: () => handlePrimaryClick(item),
      onContextMenu: (event: MouseEvent<HTMLButtonElement>) => handleOpenContextMenu(item.id, event),
      onPreload: () => {
        const dest = destinationFor(item);
        if (item.id === "groups") groupPrefetch.enterGroupsNav(dest);
        else preloadRoute(dest);
      },
      onCancelPreload: item.id === "groups" ? groupPrefetch.cancelGroupsNav : undefined,
    };
  };

  const contextShortcutId = contextMenu
    ? parseRailShortcutItemId(contextMenu.itemId)
    : null;

  return (
    <div
      className={s.rail}
      data-testid="workbench-rail-nav"
      data-dragging={isRailDragging ? "true" : undefined}
    >
      {showCompactBrand ? (
        <>
          <RailBrandHeader />
          <div
            className={s.railBrandDivider}
            data-testid="rail-brand-divider"
            aria-hidden="true"
          />
        </>
      ) : null}

      <nav className={s.railPrimary} aria-label="主导航" data-no-floating-scrollbar="">
        {RAIL_NAV_WORKBENCH_IDS.map((itemId) => (
          <Fragment key={itemId}>
            <FixedRailButton {...buildButtonProps(itemId)} />
            {itemId === "artifacts" ? (
              <WorkbenchKnowledgeRailSlot
                fallback={
                  <CommunityWikiRailFallback
                    onContextMenu={(event) => handleOpenContextMenu("knowledge", event)}
                  />
                }
              />
            ) : null}
          </Fragment>
        ))}

        <div
          className={s.railGroupDivider}
          data-testid="rail-group-divider"
          aria-hidden="true"
        />

        {shortcutItemIds.length > 0 ? (
          <>
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              modifiers={dndModifiers}
              autoScroll={RAIL_DND_AUTO_SCROLL}
              onDragStart={handleDragStart}
              onDragEnd={handleDragEnd}
              onDragCancel={handleDragCancel}
            >
              <SortableContext items={shortcutItemIds} strategy={verticalListSortingStrategy}>
                <div
                  ref={shortcutZoneRef}
                  className={s.railShortcutZone}
                  data-rail-zone="shortcuts"
                >
                  {shortcutItemIds.map((itemId) => (
                    <SortableRailButton key={itemId} {...buildButtonProps(itemId)} />
                  ))}
                </div>
              </SortableContext>
            </DndContext>
            <div
              className={s.railGroupDivider}
              data-testid="rail-group-divider"
              aria-hidden="true"
            />
          </>
        ) : null}

        {RAIL_NAV_SYSTEM_IDS.map((itemId) => (
          <FixedRailButton key={itemId} {...buildButtonProps(itemId)} />
        ))}
      </nav>

      {hasAccountSlots ? (
        <>
          <div className={s.railDivider} aria-hidden="true" />
          <div className={s.railUtilities} role="group" aria-label="工作台快捷操作" data-no-drag>
            <WorkbenchAccountSlots />
          </div>
        </>
      ) : null}

      {contextMenu ? (
        <RailNavContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          shortcutId={contextShortcutId}
          isDefaultOrder={isDefaultRailNavOrder(order)}
          onUnpin={handleUnpinContextShortcut}
          onReset={handleResetOrder}
        />
      ) : null}
    </div>
  );
}
