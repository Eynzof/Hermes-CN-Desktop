import {
  useCallback,
  useEffect,
  useState,
  type AnimationEvent,
  type FocusEvent,
  type MouseEvent,
  type PointerEvent,
} from "react";
import type { AutoScrollOptions, ClientRect, Modifier, Modifiers } from "@dnd-kit/core";
import { useSortable } from "@dnd-kit/sortable";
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
import {
  parseRailShortcutItemId,
  type RailCoreItemId,
  type RailNavItemId,
  type RailShortcutId,
} from "@/lib/rail-nav-order";
import { RAIL_SHORTCUT_DEFS } from "./rail-shortcuts";
import type { WorkbenchRailView } from "./workbench-chat-helpers";
import smAdvanced from "./rail-shortcut-motion-advanced.module.css";
import smConfig from "./rail-shortcut-motion-config.module.css";
import s from "./workbench-rail-nav.module.css";

export interface RailRenderDef {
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

export const RAIL_CORE_DEFS: Record<RailCoreItemId, RailRenderDef> = {
  chats: { id: "chats", label: "对话", title: "对话", icon: ImChatBubbleIcon, path: "/", railView: "chats" },
  agents: { id: "agents", label: "智能体", title: "智能体", icon: NavAgentIcon, path: "/agents", railView: "agents" },
  groups: { id: "groups", label: "群聊", title: "群聊", icon: NavGroupsIcon, path: "/groups", railView: "groups" },
  artifacts: { id: "artifacts", label: "产物库", title: "产物库", icon: NavArtifactsIcon, path: "/artifacts" },
  kanban: { id: "kanban", label: "看板", title: "看板", icon: NavKanbanIcon, path: "/kanban" },
  config: { id: "config", label: "配置", title: "配置", icon: UiSlidersIcon, path: "/capabilities", topTab: "skills" },
  advanced: { id: "advanced", label: "高级", title: "高级", icon: UiSettingsIcon, path: "/common", topTab: "advanced" },
};

export function resolveRailRenderDef(itemId: RailNavItemId): RailRenderDef {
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

export function createRestrictRailDragToZoneModifier(
  getZoneRect: () => ClientRect | null,
): Modifier {
  return ({
    transform,
    draggingNodeRect,
    scrollableAncestorRects,
    containerNodeRect,
  }) => {
    const scrollBounds = scrollableAncestorRects[0] ?? containerNodeRect;
    const zoneRect = getZoneRect();
    let bounds = scrollBounds;
    if (zoneRect && scrollBounds) {
      const top = Math.max(zoneRect.top, scrollBounds.top);
      const bottom = Math.min(zoneRect.bottom, scrollBounds.bottom);
      bounds = {
        ...zoneRect,
        top,
        bottom,
        height: Math.max(0, bottom - top),
      };
    } else if (zoneRect) {
      bounds = zoneRect;
    }
    let y = transform.y;
    if (draggingNodeRect && bounds) {
      const minY = bounds.top - draggingNodeRect.top;
      const maxY = bounds.bottom - draggingNodeRect.bottom;
      if (minY <= maxY) {
        y = Math.min(Math.max(y, minY), maxY);
      } else if (zoneRect) {
        const zoneMinY = zoneRect.top - draggingNodeRect.top;
        const zoneMaxY = zoneRect.bottom - draggingNodeRect.bottom;
        y = zoneMinY <= zoneMaxY ? Math.min(Math.max(y, zoneMinY), zoneMaxY) : zoneMinY;
      } else {
        y = minY;
      }
    }
    return { ...transform, x: 0, y };
  };
}

export const restrictRailDragToVerticalAxis: Modifier =
  createRestrictRailDragToZoneModifier(() => null);

export const RAIL_DND_MODIFIERS: Modifiers = [restrictRailDragToVerticalAxis];
export const RAIL_DND_AUTO_SCROLL: AutoScrollOptions = {
  threshold: { x: 0, y: 0.2 },
  layoutShiftCompensation: { x: false, y: true },
  canScroll: (element) => element.tagName === "NAV",
};

export interface RailButtonCommonProps {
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

function RailNavButton({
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
}: RailButtonCommonProps) {
  const iconMotion = useRailIconMotion(false, active, railDragging);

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
  const buttonTitle =
    item.id === "advanced" && advancedStatusDot
      ? `${item.title} · ${advancedStatusDot.label}`
      : item.title;

  return (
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
  );
}

/** Non-draggable fixed rail item for locked Zone 0 (workbench) and Zone 2 (system). */
export function FixedRailButton(props: RailButtonCommonProps) {
  return (
    <div className={s.railSlot}>
      <div className={s.railItemWrap}>
        <RailNavButton {...props} />
      </div>
    </div>
  );
}

/** Vertically draggable rail item strictly scoped to Zone 1 (user pinned shortcuts). */
export function SortableRailButton(props: RailButtonCommonProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: props.item.id,
  });
  const style = {
    transform: CSS.Transform.toString(transform ? { ...transform, x: 0 } : null),
    transition,
  };
  const { role: _role, tabIndex: _tabIndex, ...dragAria } = attributes;

  return (
    <div className={s.railSlot}>
      <div
        ref={setNodeRef}
        style={style}
        className={s.railItemWrap}
        data-dragging={isDragging ? "true" : undefined}
        {...dragAria}
        {...listeners}
      >
        <RailNavButton {...props} railDragging={props.railDragging || isDragging} />
      </div>
    </div>
  );
}

export interface RailNavContextMenuProps {
  x: number;
  y: number;
  shortcutId: RailShortcutId | null;
  isDefaultOrder: boolean;
  onUnpin: () => void;
  onReset: () => void;
}

export function RailNavContextMenu({
  x,
  y,
  shortcutId,
  isDefaultOrder,
  onUnpin,
  onReset,
}: RailNavContextMenuProps) {
  return (
    <div
      className={s.contextMenu}
      data-testid="rail-nav-context-menu"
      role="menu"
      style={{ left: `${x}px`, top: `${y}px` }}
      onPointerDown={(event) => event.stopPropagation()}
    >
      {shortcutId ? (
        <>
          <button
            type="button"
            role="menuitem"
            className={s.contextMenuItem}
            onClick={onUnpin}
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
        disabled={isDefaultOrder}
        onClick={onReset}
      >
        恢复默认导航
      </button>
    </div>
  );
}
