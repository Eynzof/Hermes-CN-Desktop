import { useCallback, useEffect, useMemo, useState, type MouseEvent } from "react";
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
  NavGroupsIcon,
  NavKanbanIcon,
  NavProjectIcon,
  SysGaugeIcon,
  UiSettingsIcon,
  UiSlidersIcon,
  type HermesIconComponent,
} from "@hermes/icons";
import { HermesLogoMark } from "@/components/brand/hermes-logo-mark";
import { useGatewayRestartAction } from "@/hooks/use-gateway-restart";
import { useMemoryPendingSummary } from "@/hooks/use-memory-pending";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { useSoftwareUpdate } from "@/hooks/use-software-update";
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
import { showsUpdateIndicator } from "@/lib/software-update";
import { onWindowDragMouseDown } from "@/lib/window-drag";
import {
  useFloatingSidebar,
  useFloatingSidebarLock,
} from "./floating-sidebar-context";
import { TOP_TABS, topTabDestination, useActiveTopTab } from "./use-active-top-tab";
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
  projects: { id: "projects", label: "项目", icon: NavProjectIcon, path: "/projects" },
  kanban: { id: "kanban", label: "看板", icon: NavKanbanIcon, path: "/kanban" },
  artifacts: { id: "artifacts", label: "产物库", icon: NavArtifactsIcon, path: "/artifacts" },
  config: { id: "config", label: "配置", icon: UiSlidersIcon, path: "/models", topTab: "skills" },
  advanced: { id: "advanced", label: "高级", icon: SysGaugeIcon, path: "/health", topTab: "advanced" },
};

const CONFIG_TAB_DEF = TOP_TABS.find((t) => t.id === "skills")!;
const ADVANCED_TAB_DEF = TOP_TABS.find((t) => t.id === "advanced")!;

export interface WorkbenchRailNavProps {
  activeRailView: WorkbenchRailView;
  liveCount?: number;
  onSelectRailView: (view: WorkbenchRailView) => void;
}

interface SortableRailButtonProps {
  item: RailPrimaryDef;
  active: boolean;
  liveCount: number;
  pendingMemoryCount: number;
  onClick: () => void;
  onContextMenu: (event: MouseEvent<HTMLButtonElement>) => void;
  onPreload?: () => void;
}

function SortableRailButton({
  item,
  active,
  liveCount,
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
        title={active ? `${item.label}（再次点击切换悬浮/固定）` : item.label}
        onClick={onClick}
        onContextMenu={onContextMenu}
        onMouseEnter={onPreload}
        onFocus={onPreload}
        data-no-drag
      >
        <Icon size={16} aria-hidden="true" />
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

export function WorkbenchRailNav({
  activeRailView,
  liveCount: liveCountProp,
  onSelectRailView,
}: WorkbenchRailNavProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const activeTab = useActiveTopTab();
  const activeProfile = useActiveProfileName();
  const gatewayRestart = useGatewayRestartAction();
  const { data: status, isError: statusError } = useStatus();
  const { state: updateState, supported: updateSupported } = useSoftwareUpdate();
  const pendingMemorySummary = useMemoryPendingSummary();
  const pendingMemoryCount = pendingMemorySummary.data?.pendingCount ?? 0;
  const summaryBySession = useAtomValue(chatSessionSummaryMapAtom);
  const { pinned, floatingOpen, togglePinned, openFloating } = useFloatingSidebar();

  const [order, setOrder] = useState<RailNavItemId[]>(readRailNavOrder);
  const [draggingId, setDraggingId] = useState<RailNavItemId | null>(null);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null);

  useFloatingSidebarLock("rail-nav-dnd", draggingId !== null);
  useFloatingSidebarLock("rail-nav-context-menu", contextMenu !== null);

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
  const restartTitle = runtime.isAttached()
    ? `${kernelStatusText} · 外部 Hermes 的网关由它自己管理`
    : `${kernelStatusText} · ${gatewayRestartTitle(gatewayRestart.phase, gatewayRestart.message)}`;

  const hasUpdateBadge = updateSupported && showsUpdateIndicator(updateState);

  const isPrimaryActive = useCallback(
    (item: RailPrimaryDef): boolean => {
      const p = location.pathname;
      if (item.id === "config") return activeTab === "skills";
      if (item.id === "advanced") return activeTab === "advanced";
      if (activeTab !== "workbench" && activeTab !== null) return false;
      if (item.id === "projects") return p.startsWith("/projects");
      if (item.id === "kanban") return p.startsWith("/kanban");
      if (item.id === "artifacts") return p === "/artifacts" || p.startsWith("/artifacts/");
      if (item.id === "agents") return activeRailView === "agents" || p.startsWith("/agents");
      if (item.id === "groups") return activeRailView === "groups" || p.startsWith("/groups");
      return (
        activeRailView === "chats" &&
        !p.startsWith("/projects") &&
        !p.startsWith("/kanban") &&
        !p.startsWith("/artifacts") &&
        !p.startsWith("/agents") &&
        !p.startsWith("/groups")
      );
    },
    [activeRailView, activeTab, location.pathname],
  );

  const destinationFor = useCallback(
    (item: RailPrimaryDef): string => {
      if (item.id === "config") {
        return topTabDestination(activeProfile, CONFIG_TAB_DEF, location.pathname);
      }
      if (item.id === "advanced") {
        return topTabDestination(activeProfile, ADVANCED_TAB_DEF, location.pathname);
      }
      return item.path;
    },
    [activeProfile, location.pathname],
  );

  const handlePrimaryClick = (item: RailPrimaryDef) => {
    const active = isPrimaryActive(item);
    if (active) {
      // Re-clicking the currently active Rail 1 icon toggles Fixed Docked <-> Floating Card.
      togglePinned({ keepOpenOnUnpin: true });
      return;
    }

    if (!pinned) {
      openFloating();
    }

    if (item.id === "chats") {
      onSelectRailView("chats");
      if (location.pathname !== "/" && !location.pathname.startsWith("/tasks/")) {
        navigate("/");
      }
      return;
    }

    if (item.railView) {
      onSelectRailView(item.railView);
    }
    navigate(destinationFor(item));
  };

  const handleDragStart = (event: DragStartEvent) => {
    setContextMenu(null);
    setDraggingId(event.active.id as RailNavItemId);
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

  const showCollapsedBrand = !pinned && !floatingOpen;

  return (
    <div
      className={s.rail}
      data-testid="workbench-rail-nav"
      data-window-drag
      onMouseDown={onWindowDragMouseDown}
    >
      {showCollapsedBrand ? (
        <button
          type="button"
          className={s.collapsedLogoBtn}
          data-testid="rail-collapsed-logo"
          aria-label="Hermes Agent"
          title={hasUpdateBadge ? "Hermes Agent · 有可用更新" : "Hermes Agent"}
          onClick={() => openFloating()}
          data-no-drag
        >
          <HermesLogoMark size={24} />
          {hasUpdateBadge ? <span className={s.railUpdateDot} aria-hidden="true" /> : null}
        </button>
      ) : null}

      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragStart={handleDragStart}
        onDragEnd={handleDragEnd}
        onDragCancel={handleDragCancel}
      >
        <SortableContext items={order} strategy={verticalListSortingStrategy}>
          <nav className={s.railPrimary} aria-label="主导航">
            {order.map((itemId, index) => {
              const item = RAIL_PRIMARY_DEFS[itemId];
              const active = isPrimaryActive(item);
              const showGroupDivider = shouldShowRailGroupDividerBefore(order, index);
              return (
                <div key={item.id} className={s.railSlot}>
                  {showGroupDivider ? (
                    <div className={s.railGroupDivider} aria-hidden="true" />
                  ) : null}
                  <SortableRailButton
                    item={item}
                    active={active}
                    liveCount={derivedLiveCount}
                    pendingMemoryCount={pendingMemoryCount}
                    onClick={() => handlePrimaryClick(item)}
                    onContextMenu={handleOpenContextMenu}
                    onPreload={() => preloadRoute(destinationFor(item))}
                  />
                </div>
              );
            })}
          </nav>
        </SortableContext>
      </DndContext>

      <div className={s.railDivider} aria-hidden="true" />

      <div className={s.railUtilities} role="group" aria-label="工作台快捷操作" data-no-drag>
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
          onClick={() => void gatewayRestart.restart()}
        >
          <span
            className={
              gatewayRestart.busy ? `${s.railBtnIcon} ${s.spinIcon}` : s.railBtnIcon
            }
            aria-hidden="true"
          >
            <ImResetIcon size={16} />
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

        <button
          type="button"
          className={s.railBtn}
          data-rail-action="settings"
          data-active={
            location.pathname.startsWith("/common") || location.pathname.startsWith("/settings")
              ? "true"
              : undefined
          }
          aria-label="设置"
          title="偏好设置"
          onClick={() => navigate("/settings")}
        >
          <UiSettingsIcon size={16} aria-hidden="true" />
          <span className={s.railBtnLabel} aria-hidden="true">
            设置
          </span>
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
