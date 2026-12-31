import { useRailShortcuts } from "./use-rail-shortcuts";
import { registerEscapeHandler } from "@/lib/shortcut-registry";
import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type AnimationEvent,
  type FocusEvent,
  type MouseEvent,
  type PointerEvent,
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
  type AutoScrollOptions,
  type DragCancelEvent,
  type DragEndEvent,
  type DragStartEvent,
  type Modifier,
  type Modifiers,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  ImChatBubbleIcon,
  NavAgentIcon,
  NavArtifactsIcon,
  NavGroupsIcon,
  NavKanbanIcon,
  UiSettingsIcon,
  UiSlidersIcon,
  type HermesIconComponent,
} from "@hermes/icons";
import { useMemoryPendingSummary } from "@/hooks/use-memory-pending";
import { useGroupPrefetchHandlers } from "@/hooks/use-group-prefetch";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { useStatus } from "@/hooks/use-status";
import {
  isDefaultRailNavOrder,
  parseRailShortcutItemId,
  readRailNavConfig,
  reorderRailNavIds,
  resetRailNavOrder,
  shouldShowRailGroupDividerBefore,
  subscribeRailNavConfigChanges,
  toRailShortcutItemId,
  unpinRailShortcut,
  writeRailNavOrder,
  type RailCoreItemId,
  type RailNavItemId,
  type RailShortcutId,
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
  RAIL_SHORTCUT_DEFS,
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
import smAdvanced from "./rail-shortcut-motion-advanced.module.css";
import smConfig from "./rail-shortcut-motion-config.module.css";
import s from "./workbench-rail-nav.module.css";

interface RailRenderDef {
  id: RailNavItemId;
  label: string;
  title: string;
  icon: HermesIconComponent;
  path: string;
  railView?: WorkbenchRailView;
  topTab?: "skills" | "advanced";
  shortcutId?: RailShortcutId;
  shortcutSection?: "config" | "advanced";
}

const RAIL_CORE_DEFS: Record<RailCoreItemId, RailRenderDef> = {
  chats: { id: "chats", label: "对话", title: "对话", icon: ImChatBubbleIcon, path: "/", railView: "chats" },
  agents: { id: "agents", label: "智能体", title: "智能体", icon: NavAgentIcon, path: "/agents", railView: "agents" },
  groups: { id: "groups", label: "群聊", title: "群聊", icon: NavGroupsIcon, path: "/groups", railView: "groups" },
  artifacts: { id: "artifacts", label: "产物库", title: "产物库", icon: NavArtifactsIcon, path: "/artifacts" },
  kanban: { id: "kanban", label: "看板", title: "看板", icon: NavKanbanIcon, path: "/kanban" },
  config: { id: "config", label: "配置", title: "配置", icon: UiSlidersIcon, path: "/capabilities", topTab: "skills" },
  advanced: { id: "advanced", label: "高级", title: "高级", icon: UiSettingsIcon, path: "/common", topTab: "advanced" },
};

function resolveRailRenderDef(itemId: RailNavItemId): RailRenderDef {
  const shortcutId = parseRailShortcutItemId(itemId);
  if (shortcutId) {
    const def = RAIL_SHORTCUT_DEFS[shortcutId];
    return {
      id: itemId,
      label: def.label,
      title: def.fullLabel,
      icon: def.icon,
      path: def.path,
      shortcutId,
      shortcutSection: def.section,
    };
  }
  return RAIL_CORE_DEFS[itemId as RailCoreItemId];
}

const CONFIG_TAB_DEF = TOP_TABS.find((t) => t.id === "skills")!;
const ADVANCED_TAB_DEF = TOP_TABS.find((t) => t.id === "advanced")!;
const RAIL_ICON_MOTION_FALLBACK_MS = 520;

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function isFocusVisibleTarget(el: HTMLElement): boolean {
  try {
    return el.matches(":focus-visible");
  } catch {
    return false;
  }
}

function useRailIconMotion(
  disabledOrBusy: boolean,
  active: boolean,
  railDragging: boolean,
) {
  const [animating, setAnimating] = useState(false);

  useEffect(() => {
    if (active || disabledOrBusy || railDragging) {
      setAnimating(false);
    }
  }, [active, disabledOrBusy, railDragging]);

  useEffect(() => {
    if (!animating) return;
    const timer = window.setTimeout(() => {
      setAnimating(false);
    }, RAIL_ICON_MOTION_FALLBACK_MS);
    return () => window.clearTimeout(timer);
  }, [animating]);

  const trigger = useCallback(() => {
    if (active || disabledOrBusy || railDragging || prefersReducedMotion()) {
      return;
    }
    setAnimating((prev) => (prev ? prev : true));
  }, [active, disabledOrBusy, railDragging]);

  const onAnimationEnd = useCallback((event: AnimationEvent<HTMLSpanElement>) => {
    if (event.target !== event.currentTarget) return;
    setAnimating(false);
  }, []);

  return { animating, trigger, onAnimationEnd };
}

export const restrictRailDragToVerticalAxis: Modifier = ({
  transform,
  draggingNodeRect,
  scrollableAncestorRects,
  containerNodeRect,
}) => {
  const bounds = scrollableAncestorRects[0] ?? containerNodeRect;
  let y = transform.y;
  if (draggingNodeRect && bounds) {
    const minY = bounds.top - draggingNodeRect.top;
    const maxY = bounds.bottom - draggingNodeRect.bottom;
    if (minY <= maxY) y = Math.min(Math.max(y, minY), maxY);
  }
  return { ...transform, x: 0, y };
};

const RAIL_DND_MODIFIERS: Modifiers = [restrictRailDragToVerticalAxis];
const RAIL_DND_AUTO_SCROLL: AutoScrollOptions = {
  threshold: { x: 0, y: 0.2 },
  layoutShiftCompensation: { x: false, y: true },
  canScroll: (element) => element.tagName === "NAV",
};

export interface WorkbenchRailNavProps {
  activeRailView: WorkbenchRailView;
  liveCount?: number;
  showCompactBrand?: boolean;
  onSelectRailView: (view: WorkbenchRailView) => void;
}

interface SortableRailButtonProps {
  item: RailRenderDef;
  active: boolean;
  railDragging: boolean;
  liveCount: number;
  agentLiveCount: number;
  groupDotTone: "working" | "pending" | null;
  showPendingMemoryBadge: boolean;
  pendingMemoryCount: number;
  advancedStatusDot: { tone: "offline" | "busy"; label: string } | null;
  onClick: () => void;
  onContextMenu: (event: MouseEvent<HTMLButtonElement>) => void;
  onPreload?: () => void;
  onCancelPreload?: () => void;
}

function SortableRailButton({
  item,
  active,
  railDragging,
  liveCount,
  agentLiveCount,
  groupDotTone,
  showPendingMemoryBadge,
  pendingMemoryCount,
  advancedStatusDot,
  onClick,
  onContextMenu,
  onPreload,
  onCancelPreload,
}: SortableRailButtonProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: item.id });
  const style = {
    transform: CSS.Transform.toString(transform ? { ...transform, x: 0 } : null),
    transition,
  };

  const iconMotion = useRailIconMotion(false, active, railDragging || isDragging);

  const handlePointerEnter = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.pointerType === "touch") return;
    iconMotion.trigger();
  };

  const handleFocus = (event: FocusEvent<HTMLButtonElement>) => {
    onPreload?.();
    if (isFocusVisibleTarget(event.currentTarget)) {
      iconMotion.trigger();
    }
  };

  const Icon = item.icon;
  const iconClassName =
    item.shortcutSection === "config"
      ? `${s.railBtnIcon} ${smConfig.shortcutIcon}`
      : item.shortcutSection === "advanced"
        ? `${s.railBtnIcon} ${smAdvanced.shortcutIcon}`
        : s.railBtnIcon;
  const { role: _role, tabIndex: _tabIndex, ...dragAria } = attributes;
  const buttonTitle =
    item.id === "advanced" && advancedStatusDot
      ? `${item.title} · ${advancedStatusDot.label}`
      : item.title;

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={s.railItemWrap}
      data-dragging={isDragging ? "true" : undefined}
      {...dragAria}
      {...listeners}
    >
      <button
        type="button"
        className={s.railBtn}
        data-rail-item={item.id}
        data-rail-shortcut={item.shortcutId ?? undefined}
        data-active={active ? "true" : undefined}
        aria-label={item.label}
        aria-current={active ? "page" : undefined}
        title={buttonTitle}
        onClick={onClick}
        onContextMenu={onContextMenu}
        onPointerEnter={handlePointerEnter}
        onMouseEnter={onPreload}
        onMouseLeave={onCancelPreload}
        onFocus={handleFocus}
        onBlur={onCancelPreload}
        data-no-drag
      >
        <span
          className={iconClassName}
          data-icon-anim={item.id}
          data-icon-animating={iconMotion.animating ? "true" : undefined}
          onAnimationEnd={iconMotion.onAnimationEnd}
          aria-hidden="true"
        >
          <Icon size={20} aria-hidden="true" />
        </span>
        <span className={s.railBtnLabel} aria-hidden="true">
          {item.label}
        </span>
        {item.id === "chats" && liveCount > 0 ? (
          <span className={s.railLiveDot} data-testid="rail-chats-live-dot" aria-hidden="true" />
        ) : null}
        {item.id === "agents" && agentLiveCount > 0 ? (
          <span className={s.railLiveDot} data-testid="rail-agents-live-dot" aria-hidden="true" />
        ) : null}
        {item.id === "groups" && groupDotTone ? (
          <span className={s.railLiveDot} data-tone={groupDotTone} data-testid="rail-groups-live-dot" aria-hidden="true" />
        ) : null}
        {showPendingMemoryBadge && pendingMemoryCount > 0 ? (
          <span
            className={s.railBadge}
            data-testid="nav-memory-pending-badge"
            aria-label={`${pendingMemoryCount} 条待审记忆`}
            title={`有 ${pendingMemoryCount} 条待审记忆变更`}
          >
            {pendingMemoryCount > 99 ? "99+" : pendingMemoryCount}
          </span>
        ) : null}
        {item.id === "advanced" && advancedStatusDot ? (
          <span className={s.kernelStatusDot} data-testid="rail-advanced-status-dot" data-tone={advancedStatusDot.tone} aria-hidden="true" />
        ) : null}
      </button>
    </div>
  );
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
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    itemId: RailNavItemId;
  } | null>(null);

  const { order, pinned: pinnedShortcuts } = navConfig;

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
    setDraggingId(event.active.id as RailNavItemId);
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
    itemId: RailNavItemId,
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

  const firstDividerIndex = order.findIndex((_, index) =>
    shouldShowRailGroupDividerBefore(order, index),
  );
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
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        modifiers={RAIL_DND_MODIFIERS}
        autoScroll={RAIL_DND_AUTO_SCROLL}
        onDragStart={handleDragStart}
        onDragEnd={handleDragEnd}
        onDragCancel={handleDragCancel}
      >
        <SortableContext items={order} strategy={verticalListSortingStrategy}>
          <nav className={s.railPrimary} aria-label="主导航" data-no-floating-scrollbar="">
            {order.map((itemId, index) => {
              const item = resolveRailRenderDef(itemId);
              const active = isPrimaryActive(item);
              const showGroupDivider = shouldShowRailGroupDividerBefore(order, index);
              const showKnowledgeSlotHere = index === firstDividerIndex;
              const showPendingMemoryBadge = memoryShortcutPinned
                ? item.shortcutId === "memory"
                : item.id === "config";
              return (
                <Fragment key={item.id}>
                  {showKnowledgeSlotHere ? <WorkbenchKnowledgeRailSlot fallback={<CommunityWikiRailFallback />} /> : null}
                  <div className={s.railSlot}>
                    {showGroupDivider ? (
                      <div className={s.railGroupDivider} aria-hidden="true" />
                    ) : null}
                    <SortableRailButton
                      item={item}
                      active={active}
                      railDragging={isRailDragging}
                      liveCount={derivedLiveCount}
                      agentLiveCount={derivedAgentLiveCount}
                      groupDotTone={groupDotTone}
                      showPendingMemoryBadge={showPendingMemoryBadge}
                      pendingMemoryCount={pendingMemoryCount}
                      advancedStatusDot={advancedStatusDot}
                      onClick={() => handlePrimaryClick(item)}
                      onContextMenu={(event) => handleOpenContextMenu(item.id, event)}
                      onPreload={() => {
                        const dest = destinationFor(item);
                        if (item.id === "groups") groupPrefetch.enterGroupsNav(dest);
                        else preloadRoute(dest);
                      }}
                      onCancelPreload={item.id === "groups" ? groupPrefetch.cancelGroupsNav : undefined}
                    />
                  </div>
                </Fragment>
              );
            })}
            {firstDividerIndex < 0 ? <WorkbenchKnowledgeRailSlot fallback={<CommunityWikiRailFallback />} /> : null}
          </nav>
        </SortableContext>
      </DndContext>

      {hasAccountSlots ? (
        <>
          <div className={s.railDivider} aria-hidden="true" />
          <div className={s.railUtilities} role="group" aria-label="工作台快捷操作" data-no-drag>
            <WorkbenchAccountSlots />
          </div>
        </>
      ) : null}

      {contextMenu ? (
        <div
          className={s.contextMenu}
          data-testid="rail-nav-context-menu"
          role="menu"
          style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
          onPointerDown={(event) => event.stopPropagation()}
        >
          {contextShortcutId ? (
            <>
              <button
                type="button"
                role="menuitem"
                className={s.contextMenuItem}
                onClick={handleUnpinContextShortcut}
              >
                从主栏取消固定
              </button>
              <div className={s.contextMenuSep} role="separator" />
            </>
          ) : null}
          <button
            type="button"
            role="menuitem"
            className={s.contextMenuItem}
            disabled={isDefaultRailNavOrder(order)}
            onClick={handleResetOrder}
          >
            恢复默认导航
          </button>
        </div>
      ) : null}
    </div>
  );
}
