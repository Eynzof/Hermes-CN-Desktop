import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type AnimationEvent,
  type FocusEvent,
  type MouseEvent,
  type PointerEvent,
} from "react";
import { createPortal } from "react-dom";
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
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  ImChatBubbleIcon,
  ImResetIcon,
  NavAgentIcon,
  NavArtifactsIcon,
  NavDocsIcon,
  NavGroupsIcon,
  NavKanbanIcon,
  UiSettingsIcon,
  UiSlidersIcon,
  type HermesIconComponent,
} from "@hermes/icons";
import { useGatewayRestartAction } from "@/hooks/use-gateway-restart";
import { useMemoryPendingSummary } from "@/hooks/use-memory-pending";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { useStatus } from "@/hooks/use-status";
import { gatewayRestartTitle } from "@/lib/gateway-restart";
import {
  isDefaultRailNavOrder,
  readRailNavOrder,
  reorderRailNavIds,
  resetRailNavOrder,
  shouldShowRailGroupDividerBefore,
  writeRailNavOrder,
  type RailNavItemId,
} from "@/lib/rail-nav-order";
import { preloadRoute } from "@/lib/route-preload";
import { runtime } from "@/lib/runtime";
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
  TOP_TABS,
  chatRailDestination,
  groupRailDestination,
  isChatRoutePath,
  isGroupRoutePath,
  topTabDestination,
  useActiveTopTab,
  useRememberChatRoute,
  useRememberGroupRoute,
} from "./use-active-top-tab";
import { RailBrandHeader } from "./shell-brand-header";
import { WorkbenchAccountSlots, WorkbenchKnowledgeRailSlot, useIsWorkbenchExtensionActive } from "./workbench-extension-slots";
import type { WorkbenchRailView } from "./workbench-chat-helpers";
import s from "./workbench-rail-nav.module.css";

interface RailPrimaryDef {
  id: RailNavItemId;
  label: string;
  icon: HermesIconComponent;
  path: string;
  railView?: WorkbenchRailView;
  topTab?: "skills" | "advanced";
}

const RAIL_PRIMARY_DEFS: Record<RailNavItemId, RailPrimaryDef> = {
  chats: { id: "chats", label: "对话", icon: ImChatBubbleIcon, path: "/", railView: "chats" },
  agents: { id: "agents", label: "智能体", icon: NavAgentIcon, path: "/agents", railView: "agents" },
  groups: { id: "groups", label: "群聊", icon: NavGroupsIcon, path: "/groups", railView: "groups" },
  kanban: { id: "kanban", label: "看板", icon: NavKanbanIcon, path: "/kanban" },
  artifacts: { id: "artifacts", label: "产物库", icon: NavArtifactsIcon, path: "/artifacts" },
  config: { id: "config", label: "配置", icon: UiSlidersIcon, path: "/models", topTab: "skills" },
  advanced: { id: "advanced", label: "高级", icon: UiSettingsIcon, path: "/common", topTab: "advanced" },
};

const CONFIG_TAB_DEF = TOP_TABS.find((t) => t.id === "skills")!;
const ADVANCED_TAB_DEF = TOP_TABS.find((t) => t.id === "advanced")!;
const RAIL_ICON_MOTION_FALLBACK_MS = 520;
const KNOWLEDGE_PLACEHOLDER_LABEL = "知识库";
const KNOWLEDGE_PLACEHOLDER_HINT = "研发中";
const KNOWLEDGE_PLACEHOLDER_ARIA_LABEL = "知识库（研发中）";
const KNOWLEDGE_PLACEHOLDER_TITLE = "知识库 · 研发中";
const RAIL_TOOLTIP_OFFSET_PX = 8;
const RAIL_TOOLTIP_VIEWPORT_MARGIN_PX = 8;
const RAIL_TOOLTIP_FALLBACK_HEIGHT_PX = 24;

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

export interface WorkbenchRailNavProps {
  activeRailView: WorkbenchRailView;
  liveCount?: number;
  showCompactBrand?: boolean;
  onSelectRailView: (view: WorkbenchRailView) => void;
}

interface SortableRailButtonProps {
  item: RailPrimaryDef;
  active: boolean;
  railDragging: boolean;
  liveCount: number;
  groupDotTone: "working" | "pending" | null;
  pendingMemoryCount: number;
  onClick: () => void;
  onContextMenu: (event: MouseEvent<HTMLButtonElement>) => void;
  onPreload?: () => void;
}

function SortableRailButton({
  item,
  active,
  railDragging,
  liveCount,
  groupDotTone,
  pendingMemoryCount,
  onClick,
  onContextMenu,
  onPreload,
}: SortableRailButtonProps) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: item.id });

  const style = {
    transform: CSS.Transform.toString(transform),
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
  const { role: _role, tabIndex: _tabIndex, ...dragAria } = attributes;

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
        data-active={active ? "true" : undefined}
        aria-label={item.label}
        aria-current={active ? "page" : undefined}
        title={item.label}
        onClick={onClick}
        onContextMenu={onContextMenu}
        onPointerEnter={handlePointerEnter}
        onMouseEnter={onPreload}
        onFocus={handleFocus}
        data-no-drag
      >
        <span
          className={s.railBtnIcon}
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
          <span
            className={s.railLiveDot}
            data-testid="rail-chats-live-dot"
            aria-hidden="true"
          />
        ) : null}
        {item.id === "groups" && groupDotTone ? (
          <span
            className={s.railLiveDot}
            data-tone={groupDotTone}
            data-testid="rail-groups-live-dot"
            aria-hidden="true"
          />
        ) : null}
        {item.id === "config" && pendingMemoryCount > 0 ? (
          <span
            className={s.railBadge}
            data-testid="nav-memory-pending-badge"
            aria-label={`${pendingMemoryCount} 条待审记忆`}
            title={`有 ${pendingMemoryCount} 条待审记忆变更`}
          >
            {pendingMemoryCount > 99 ? "99+" : pendingMemoryCount}
          </span>
        ) : null}
      </button>
    </div>
  );
}

interface ComingSoonRailButtonProps {
  railDragging: boolean;
}

function ComingSoonRailButton({ railDragging }: ComingSoonRailButtonProps) {
  const tooltipId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const tooltipRef = useRef<HTMLSpanElement>(null);
  const [tooltipOpen, setTooltipOpen] = useState(false);
  const [tooltipPos, setTooltipPos] = useState<{ left: number; top: number } | null>(null);

  const handleHide = useCallback(() => {
    setTooltipOpen(false);
    setTooltipPos(null);
  }, []);

  const handleShow = useCallback(() => {
    if (railDragging) return;
    setTooltipOpen(true);
  }, [railDragging]);

  useEffect(() => {
    if (railDragging) {
      handleHide();
    }
  }, [railDragging, handleHide]);

  useLayoutEffect(() => {
    if (!tooltipOpen) {
      setTooltipPos(null);
      return;
    }
    const triggerEl = triggerRef.current;
    const tooltipEl = tooltipRef.current;
    if (!triggerEl || !tooltipEl) return;

    const triggerRect = triggerEl.getBoundingClientRect();
    const tooltipRect = tooltipEl.getBoundingClientRect();
    const tooltipWidth = tooltipRect.width || tooltipEl.offsetWidth || 0;
    const tooltipHeight =
      tooltipRect.height || tooltipEl.offsetHeight || RAIL_TOOLTIP_FALLBACK_HEIGHT_PX;
    const viewportW = window.innerWidth;
    const viewportH = window.innerHeight;

    const maxLeft = Math.max(
      RAIL_TOOLTIP_VIEWPORT_MARGIN_PX,
      viewportW - tooltipWidth - RAIL_TOOLTIP_VIEWPORT_MARGIN_PX,
    );
    const left = Math.min(
      Math.max(RAIL_TOOLTIP_VIEWPORT_MARGIN_PX, triggerRect.right + RAIL_TOOLTIP_OFFSET_PX),
      maxLeft,
    );

    const centeredTop = triggerRect.top + (triggerRect.height - tooltipHeight) / 2;
    const maxTop = Math.max(
      RAIL_TOOLTIP_VIEWPORT_MARGIN_PX,
      viewportH - tooltipHeight - RAIL_TOOLTIP_VIEWPORT_MARGIN_PX,
    );
    const top = Math.min(Math.max(RAIL_TOOLTIP_VIEWPORT_MARGIN_PX, centeredTop), maxTop);

    setTooltipPos({ left: Math.round(left), top: Math.round(top) });
  }, [tooltipOpen]);

  useEffect(() => {
    if (!tooltipOpen) return;
    const onScroll = () => handleHide();
    const onResize = () => handleHide();
    const onBlur = () => handleHide();
    const onPointerDown = (event: Event) => {
      if (
        triggerRef.current &&
        event.target instanceof Node &&
        triggerRef.current.contains(event.target)
      ) {
        return;
      }
      handleHide();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        handleHide();
      }
    };

    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    window.addEventListener("blur", onBlur);
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [tooltipOpen, handleHide]);

  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    handleShow();
  };

  const portalTooltip =
    tooltipOpen && typeof document !== "undefined"
      ? createPortal(
          <span
            ref={tooltipRef}
            id={tooltipId}
            className={s.railTooltip}
            role="tooltip"
            data-testid="rail-knowledge-tooltip"
            style={
              tooltipPos
                ? { left: `${tooltipPos.left}px`, top: `${tooltipPos.top}px` }
                : { left: 0, top: 0, visibility: "hidden" }
            }
          >
            {KNOWLEDGE_PLACEHOLDER_HINT}
          </span>,
          document.body,
        )
      : null;

  return (
    <div className={s.railSlot} data-rail-placeholder-slot="knowledge">
      <button
        ref={triggerRef}
        type="button"
        className={s.railBtn}
        data-rail-placeholder="knowledge"
        data-coming-soon="true"
        aria-disabled="true"
        aria-label={KNOWLEDGE_PLACEHOLDER_ARIA_LABEL}
        aria-describedby={tooltipOpen ? tooltipId : undefined}
        title={KNOWLEDGE_PLACEHOLDER_TITLE}
        onClick={handleClick}
        onMouseEnter={handleShow}
        onMouseLeave={handleHide}
        onFocus={handleShow}
        onBlur={handleHide}
        data-no-drag
      >
        <span className={s.railBtnIcon} aria-hidden="true">
          <NavDocsIcon size={20} aria-hidden="true" />
        </span>
        <span className={s.railBtnLabel} aria-hidden="true">
          {KNOWLEDGE_PLACEHOLDER_LABEL}
        </span>
      </button>
      {portalTooltip}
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
  const activeProfile = useActiveProfileName();
  useRememberChatRoute(activeProfile);
  useRememberGroupRoute(activeProfile);
  const gatewayRestart = useGatewayRestartAction();
  const { data: status, isError: statusError } = useStatus();
  const pendingMemorySummary = useMemoryPendingSummary();
  const pendingMemoryCount = pendingMemorySummary.data?.pendingCount ?? 0;
  const summaryBySession = useAtomValue(chatSessionSummaryMapAtom);
  const knownGroupRooms = useAtomValue(groupRoomsSnapshotAtom);
  const groupSummaries = useAtomValue(groupRoomSummariesAtom);
  const [archivedGroupIds, setArchivedGroupIds] = useState(readArchivedGroupIds);
  const [mutedGroupIds, setMutedGroupIds] = useState(readMutedGroupIds);

  useEffect(
    () =>
      subscribeGroupUiStateChanges(() => {
        setArchivedGroupIds(readArchivedGroupIds());
        setMutedGroupIds(readMutedGroupIds());
      }),
    [],
  );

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

  const [order, setOrder] = useState<RailNavItemId[]>(readRailNavOrder);
  const [draggingId, setDraggingId] = useState<RailNavItemId | null>(null);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const derivedLiveCount = useMemo(() => {
    if (typeof liveCountProp === "number") return liveCountProp;
    let count = 0;
    for (const entry of Object.values(summaryBySession)) {
      if (entry.streamStatus === "streaming" || entry.pendingApprovalCount > 0) {
        count += 1;
      }
    }
    return count;
  }, [liveCountProp, summaryBySession]);

  useEffect(() => {
    if (!contextMenu) return;
    const onPointerDown = () => setContextMenu(null);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setContextMenu(null);
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [contextMenu]);

  const gatewayOnline = Boolean(status) && !statusError;
  const kernelTone: "online" | "busy" | "offline" =
    gatewayRestart.busy
      ? "busy"
      : gatewayRestart.phase === "error" || !gatewayOnline
        ? "offline"
        : "online";
  const kernelStatusText =
    kernelTone === "busy"
      ? "内核重启中"
      : kernelTone === "online"
        ? "内核在线"
        : "内核离线";

  const restartDisabled = gatewayRestart.locked || runtime.isAttached();
  const isRailDragging = draggingId !== null;
  const restartIconMotion = useRailIconMotion(
    restartDisabled || gatewayRestart.busy,
    false,
    isRailDragging,
  );
  const restartTitle = runtime.isAttached()
    ? `${kernelStatusText} · 外部 Hermes 的网关由它自己管理`
    : `${kernelStatusText} · ${gatewayRestartTitle(gatewayRestart.phase, gatewayRestart.message)}`;

  const isPrimaryActive = useCallback(
    (item: RailPrimaryDef): boolean => {
      const p = location.pathname;
      if (item.id === "config") return activeTab === "skills";
      if (item.id === "advanced") return activeTab === "advanced";
      if (activeTab !== "workbench" && activeTab !== null) return false;
      if (item.id === "kanban") return p.startsWith("/kanban");
      if (item.id === "artifacts") return p === "/artifacts" || p.startsWith("/artifacts/");
      if (item.id === "agents") return activeRailView === "agents" || p.startsWith("/agents");
      if (item.id === "groups") return activeRailView === "groups" || p.startsWith("/groups");
      return (
        activeRailView === "chats" &&
        !extensionRouteActive &&
        !p.startsWith("/kanban") &&
        !p.startsWith("/artifacts") &&
        !p.startsWith("/agents") &&
        !p.startsWith("/groups")
      );
    },
    [activeRailView, activeTab, extensionRouteActive, location.pathname],
  );

  const destinationFor = useCallback(
    (item: RailPrimaryDef): string => {
      if (item.id === "chats") {
        return chatRailDestination(activeProfile, `${location.pathname}${location.search}`);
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
    [activeProfile, archivedGroupIds, knownGroupRooms, location.pathname, location.search],
  );

  const handlePrimaryClick = (item: RailPrimaryDef) => {
    if (item.id === "chats") {
      onSelectRailView("chats");
      if (!isChatRoutePath(location.pathname)) {
        navigate(destinationFor(item));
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

  const handleDragStart = (event: DragStartEvent) => {
    setDraggingId(event.active.id as RailNavItemId);
    setContextMenu(null);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    setDraggingId(null);
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    setOrder((prev) => {
      const next = reorderRailNavIds(
        prev,
        active.id as RailNavItemId,
        over.id as RailNavItemId,
      );
      if (!next) return prev;
      return writeRailNavOrder(next);
    });
  };

  const handleDragCancel = (_event: DragCancelEvent) => {
    setDraggingId(null);
  };

  const handleOpenContextMenu = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    setContextMenu({ x: event.clientX, y: event.clientY });
  };

  const handleResetOrder = () => {
    setOrder(resetRailNavOrder());
    setContextMenu(null);
  };

  const dividerIndex = order.findIndex((_, index) =>
    shouldShowRailGroupDividerBefore(order, index),
  );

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
        onDragStart={handleDragStart}
        onDragEnd={handleDragEnd}
        onDragCancel={handleDragCancel}
      >
        <SortableContext items={order} strategy={verticalListSortingStrategy}>
          <nav className={s.railPrimary} aria-label="主导航" data-no-floating-scrollbar="">
            {order.map((itemId, index) => {
              const item = RAIL_PRIMARY_DEFS[itemId];
              const active = isPrimaryActive(item);
              const showGroupDivider = index === dividerIndex;
              return (
                <Fragment key={item.id}>
                  {showGroupDivider ? (
                    <WorkbenchKnowledgeRailSlot fallback={<ComingSoonRailButton railDragging={isRailDragging} />} />
                  ) : null}
                  <div className={s.railSlot}>
                    {showGroupDivider ? (
                      <div className={s.railGroupDivider} aria-hidden="true" />
                    ) : null}
                    <SortableRailButton
                      item={item}
                      active={active}
                      railDragging={isRailDragging}
                      liveCount={derivedLiveCount}
                      groupDotTone={groupDotTone}
                      pendingMemoryCount={pendingMemoryCount}
                      onClick={() => handlePrimaryClick(item)}
                      onContextMenu={handleOpenContextMenu}
                      onPreload={() => preloadRoute(destinationFor(item))}
                    />
                  </div>
                </Fragment>
              );
            })}
            {dividerIndex < 0 ? <WorkbenchKnowledgeRailSlot fallback={<ComingSoonRailButton railDragging={isRailDragging} />} /> : null}
          </nav>
        </SortableContext>
      </DndContext>

      <div className={s.railDivider} aria-hidden="true" />

      <div className={s.railUtilities} role="group" aria-label="工作台快捷操作" data-no-drag>
        <WorkbenchAccountSlots />
        <button
          type="button"
          className={s.railBtn}
          data-rail-action="restart-gateway"
          data-state={gatewayRestart.phase}
          data-kernel-tone={kernelTone}
          aria-label="重启网关"
          aria-busy={gatewayRestart.busy || undefined}
          title={restartTitle}
          disabled={restartDisabled}
          onPointerEnter={(event) => {
            if (event.pointerType === "touch") return;
            restartIconMotion.trigger();
          }}
          onFocus={(event) => {
            if (isFocusVisibleTarget(event.currentTarget)) {
              restartIconMotion.trigger();
            }
          }}
          onClick={() => void gatewayRestart.restart()}
        >
          <span
            className={
              gatewayRestart.busy ? `${s.railBtnIcon} ${s.spinIcon}` : s.railBtnIcon
            }
            data-icon-anim="restart-gateway"
            data-icon-animating={restartIconMotion.animating ? "true" : undefined}
            onAnimationEnd={restartIconMotion.onAnimationEnd}
            aria-hidden="true"
          >
            <ImResetIcon size={20} />
          </span>
          <span className={s.railBtnLabel} aria-hidden="true">
            重启
          </span>
          <span
            className={s.kernelStatusDot}
            data-testid="rail-kernel-status-dot"
            data-tone={kernelTone}
            aria-hidden="true"
          />
        </button>
      </div>

      {contextMenu ? (
        <div
          className={s.contextMenu}
          data-testid="rail-nav-context-menu"
          role="menu"
          style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <button
            type="button"
            role="menuitem"
            className={s.contextMenuItem}
            disabled={isDefaultRailNavOrder(order)}
            onClick={handleResetOrder}
          >
            恢复默认顺序
          </button>
        </div>
      ) : null}
    </div>
  );
}
