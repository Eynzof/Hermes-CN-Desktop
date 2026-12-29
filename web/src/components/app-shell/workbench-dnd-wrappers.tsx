import { useEffect, type ReactNode } from "react";
import {
  closestCenter,
  pointerWithin,
  useDroppable,
  type CollisionDetection,
  type DragEndEvent,
} from "@dnd-kit/core";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { SessionSummary } from "@hermes/protocol";
import {
  folderTopItemId,
  type SessionFolder,
} from "@/lib/session-folders";
import { scopedSessionKey } from "@/lib/session-key";
import type { WorkbenchSemanticStatusInfo } from "@/lib/workbench-session-summary";
import { sessionDisplayTitle } from "@/lib/session-title";
import { WorkbenchSessionStatusIcon } from "./workbench-session-status-icon";
import { folderColorVar, resolveFolderIconComponent } from "./folder-visuals";
import d from "./workbench-dnd.module.css";

export const SESSION_DRAG_PREFIX = "session:";
export const FOLDER_TOP_DRAG_PREFIX = "folder-top:";
export const FOLDER_DROP_PREFIX = "folder-drop:";
export const RECENT_DROP_ID = "recent-drop";
export const PINNED_TOP_GROUP_KEY = "pinned-top";
export const ACTIVE_GROUP_KEY = "active";
export const RECENT_GROUP_KEY = "recent";
export const FOLDER_AUTO_EXPAND_MS = 500;

export function sessionDragId(
  sessionOrId: string | Pick<SessionSummary, "id" | "profile">,
): string {
  if (typeof sessionOrId === "string") return `${SESSION_DRAG_PREFIX}${sessionOrId}`;
  return `${SESSION_DRAG_PREFIX}${scopedSessionKey({ id: sessionOrId.id, profile: sessionOrId.profile })}`;
}

export function folderTopDragId(folderId: string): string {
  return `${FOLDER_TOP_DRAG_PREFIX}${folderId}`;
}

export function folderDropId(folderId: string): string {
  return `${FOLDER_DROP_PREFIX}${folderId}`;
}

export interface SessionDragData {
  type: "session";
  sessionId: string;
  sessionKey?: string;
  groupKey: string;
  currentFolderId: string | null;
  topItemId?: string;
  session: SessionSummary;
}

export interface FolderTopDragData {
  type: "folder-top";
  folderId: string;
  topItemId: string;
  folder: SessionFolder;
}

export interface FolderDropData {
  type: "folder-drop";
  folder: SessionFolder;
}

export interface RecentDropData {
  type: "recent-drop";
}

export type WorkbenchActiveDragData = SessionDragData | FolderTopDragData;
export type WorkbenchDragData =
  | SessionDragData
  | FolderTopDragData
  | FolderDropData
  | RecentDropData;

export type WorkbenchDropAction =
  | { type: "move_to_folder"; session: SessionSummary; targetFolderId: string }
  | { type: "remove_from_folder"; session: SessionSummary }
  | { type: "reorder_pinned_top"; activeTopId: string; overTopId: string }
  | {
      type: "reorder_group";
      groupKey: string;
      activeSessionId: string;
      overSessionId: string;
      activeSessionKey: string;
      overSessionKey: string;
    }
  | { type: "noop" };

/**
 * Collision strategy for the unified "已固定 + 虚拟文件夹 + 最近对话" sidebar:
 * 1. Dragging a folder header only collides with top-level "已固定" sortable items.
 * 2. Dragging a session prioritizes cross-folder drop targets (so collapsed,
 *    expanded, and empty folders catch dragged sessions immediately — including
 *    active running sessions), then "最近对话" when dragging out of a folder,
 *    and falls back to `closestCenter` over sortable rows for smooth reordering.
 */
export const workbenchCollisionDetection: CollisionDetection = (args) => {
  const activeData = args.active.data.current as WorkbenchActiveDragData | undefined;

  if (activeData?.type === "folder-top") {
    const pinnedTopContainers = args.droppableContainers.filter((container) => {
      const data = container.data.current as WorkbenchDragData | undefined;
      return (
        data?.type === "folder-top" ||
        (data?.type === "session" && data.groupKey === PINNED_TOP_GROUP_KEY)
      );
    });
    return closestCenter({ ...args, droppableContainers: pinnedTopContainers });
  }

  const pointerHits = pointerWithin(args);

  if (activeData?.type === "session") {
    const crossFolderHit = pointerHits.find((collision) => {
      const data = collision.data?.droppableContainer?.data?.current as
        | WorkbenchDragData
        | undefined;
      return data?.type === "folder-drop" && data.folder.id !== activeData.currentFolderId;
    });
    if (crossFolderHit) return [crossFolderHit];

    if (activeData.currentFolderId !== null) {
      const recentHit = pointerHits.find((collision) => {
        const data = collision.data?.droppableContainer?.data?.current as
          | WorkbenchDragData
          | undefined;
        return data?.type === "recent-drop";
      });
      if (recentHit) return [recentHit];
    }
  }

  const sortableContainers = args.droppableContainers.filter((container) => {
    const data = container.data.current as WorkbenchDragData | undefined;
    return data?.type === "session";
  });
  if (sortableContainers.length === 0) return pointerHits;
  return closestCenter({ ...args, droppableContainers: sortableContainers });
};

/** Pure resolution of a `@dnd-kit` drag-end event into a semantic workbench action. */
export function resolveWorkbenchDragEnd(
  event: Pick<DragEndEvent, "active" | "over">,
): WorkbenchDropAction {
  const { active, over } = event;
  if (!over) return { type: "noop" };

  const activeData = active.data.current as WorkbenchActiveDragData | undefined;
  const overData = over.data.current as WorkbenchDragData | undefined;
  if (!activeData || !overData) return { type: "noop" };

  if (activeData.type === "folder-top") {
    if (overData.type === "folder-top" && overData.folderId !== activeData.folderId) {
      return {
        type: "reorder_pinned_top",
        activeTopId: activeData.topItemId,
        overTopId: overData.topItemId,
      };
    }
    if (
      overData.type === "session" &&
      overData.groupKey === PINNED_TOP_GROUP_KEY &&
      overData.topItemId
    ) {
      return {
        type: "reorder_pinned_top",
        activeTopId: activeData.topItemId,
        overTopId: overData.topItemId,
      };
    }
    return { type: "noop" };
  }

  if (overData.type === "folder-drop") {
    if (overData.folder.id === activeData.currentFolderId) {
      return { type: "noop" };
    }
    return {
      type: "move_to_folder",
      session: activeData.session,
      targetFolderId: overData.folder.id,
    };
  }

  if (overData.type === "recent-drop") {
    if (activeData.currentFolderId === null) return { type: "noop" };
    return {
      type: "remove_from_folder",
      session: activeData.session,
    };
  }

  if (overData.type === "folder-top") {
    if (overData.folderId !== activeData.currentFolderId) {
      return {
        type: "move_to_folder",
        session: activeData.session,
        targetFolderId: overData.folderId,
      };
    }
    return { type: "noop" };
  }

  // Dropping onto a session in another folder moves into that folder.
  if (
    overData.type === "session" &&
    overData.currentFolderId &&
    overData.currentFolderId !== activeData.currentFolderId
  ) {
    return {
      type: "move_to_folder",
      session: activeData.session,
      targetFolderId: overData.currentFolderId,
    };
  }

  // Dropping a folder session onto a session in "最近对话" removes it from its folder.
  if (
    overData.type === "session" &&
    overData.groupKey === RECENT_GROUP_KEY &&
    activeData.currentFolderId !== null
  ) {
    return {
      type: "remove_from_folder",
      session: activeData.session,
    };
  }

  // Reordering within the same group.
  const activeKey =
    activeData.sessionKey ??
    scopedSessionKey({ id: activeData.sessionId, profile: activeData.session.profile });
  const overKey =
    overData.type === "session"
      ? (overData.sessionKey ??
        scopedSessionKey({ id: overData.sessionId, profile: overData.session.profile }))
      : undefined;
  if (
    overData.type === "session" &&
    overData.groupKey === activeData.groupKey &&
    overKey &&
    overKey !== activeKey
  ) {
    if (
      activeData.groupKey === PINNED_TOP_GROUP_KEY &&
      activeData.topItemId &&
      overData.topItemId
    ) {
      return {
        type: "reorder_pinned_top",
        activeTopId: activeData.topItemId,
        overTopId: overData.topItemId,
      };
    }
    return {
      type: "reorder_group",
      groupKey: activeData.groupKey,
      activeSessionId: activeData.sessionId,
      overSessionId: overData.sessionId,
      activeSessionKey: activeKey,
      overSessionKey: overKey,
    };
  }

  return { type: "noop" };
}

export interface SortableSessionItemProps {
  session: SessionSummary;
  groupKey: string;
  currentFolderId: string | null;
  topItemId?: string;
  disabled?: boolean;
  dropIndicator?: "before" | "after" | null;
  children: ReactNode;
}

export function SortableSessionItem({
  session,
  groupKey,
  currentFolderId,
  topItemId,
  disabled = false,
  dropIndicator = null,
  children,
}: SortableSessionItemProps) {
  const dragData: SessionDragData = {
    type: "session",
    sessionId: session.id,
    sessionKey: scopedSessionKey({ id: session.id, profile: session.profile }),
    groupKey,
    currentFolderId,
    topItemId,
    session,
  };

  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: sessionDragId(session),
    data: dragData,
    disabled,
  });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  const {
    role: _dndRole,
    tabIndex: _dndTabIndex,
    "aria-disabled": _dndAriaDisabled,
    ...dragAria
  } = attributes;

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={d.sortableItem}
      data-dragging={isDragging ? "true" : undefined}
      data-drop-position={dropIndicator ?? undefined}
      {...dragAria}
      {...listeners}
    >
      {children}
    </div>
  );
}

export interface SortableFolderTopItemProps {
  folder: SessionFolder;
  dropIndicator?: "before" | "after" | null;
  children: (handle: {
    dragAttributes: Record<string, unknown>;
    dragListeners: Record<string, unknown> | undefined;
    isDragging: boolean;
  }) => ReactNode;
}

export function SortableFolderTopItem({
  folder,
  dropIndicator = null,
  children,
}: SortableFolderTopItemProps) {
  const dragData: FolderTopDragData = {
    type: "folder-top",
    folderId: folder.id,
    topItemId: folderTopItemId(folder.id),
    folder,
  };

  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: folderTopDragId(folder.id),
    data: dragData,
  });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  const { role: _role, tabIndex: _tabIndex, ...dragAttributes } = attributes;

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={d.sortableItem}
      data-dragging={isDragging ? "true" : undefined}
      data-drop-position={dropIndicator ?? undefined}
    >
      {children({
        dragAttributes: dragAttributes as Record<string, unknown>,
        dragListeners: listeners as Record<string, unknown> | undefined,
        isDragging,
      })}
    </div>
  );
}

export interface DroppableSessionFolderProps {
  folder: SessionFolder;
  collapsed: boolean;
  activeDrag: WorkbenchActiveDragData | null;
  onAutoExpand?: (folderId: string) => void;
  children: (state: { isDropTarget: boolean }) => ReactNode;
}

export function DroppableSessionFolder({
  folder,
  collapsed,
  activeDrag,
  onAutoExpand,
  children,
}: DroppableSessionFolderProps) {
  const dropData: FolderDropData = { type: "folder-drop", folder };

  const { setNodeRef, isOver } = useDroppable({
    id: folderDropId(folder.id),
    data: dropData,
    disabled: activeDrag?.type === "folder-top",
  });

  const isDropTarget = Boolean(
    isOver &&
      activeDrag?.type === "session" &&
      activeDrag.currentFolderId !== folder.id,
  );

  // Auto-expand a collapsed virtual folder after hovering with a dragged session for 500ms.
  useEffect(() => {
    if (!isDropTarget || !collapsed || !onAutoExpand) return;
    const timer = window.setTimeout(() => {
      onAutoExpand(folder.id);
    }, FOLDER_AUTO_EXPAND_MS);
    return () => window.clearTimeout(timer);
  }, [collapsed, folder.id, isDropTarget, onAutoExpand]);

  return (
    <div
      ref={setNodeRef}
      className={d.projectDropZone}
      data-folder-drop-id={folder.id}
      data-drop-over={isDropTarget ? "true" : undefined}
    >
      {children({ isDropTarget })}
    </div>
  );
}

export interface DroppableRecentSectionProps {
  activeDrag: WorkbenchActiveDragData | null;
  children: (state: { isDropTarget: boolean }) => ReactNode;
}

export function DroppableRecentSection({
  activeDrag,
  children,
}: DroppableRecentSectionProps) {
  const dropData: RecentDropData = { type: "recent-drop" };
  const canDropToRecent =
    activeDrag?.type === "session" && activeDrag.currentFolderId !== null;

  const { setNodeRef, isOver } = useDroppable({
    id: RECENT_DROP_ID,
    data: dropData,
    disabled: !canDropToRecent,
  });

  const isDropTarget = Boolean(isOver && canDropToRecent);

  return (
    <div
      ref={setNodeRef}
      className={d.recentDropZone}
      data-recent-drop="true"
      data-drop-over={isDropTarget ? "true" : undefined}
    >
      {children({ isDropTarget })}
    </div>
  );
}

export interface SessionDragOverlayCardProps {
  session: SessionSummary;
  semanticStatus: WorkbenchSemanticStatusInfo;
  summary: string;
  targetBadgeText?: string | null;
}

export function SessionDragOverlayCard({
  session,
  semanticStatus,
  summary,
  targetBadgeText,
}: SessionDragOverlayCardProps) {
  const title = sessionDisplayTitle(session);
  return (
    <div className={d.dragOverlayCard} data-testid="workbench-drag-overlay">
      <div className={d.dragOverlayTop}>
        <span className={d.dragOverlayTitle}>{title}</span>
        {targetBadgeText ? (
          <span className={d.projectMoveBadge}>{targetBadgeText}</span>
        ) : null}
      </div>
      <div className={d.dragOverlaySub}>
        <WorkbenchSessionStatusIcon
          kind={semanticStatus.kind}
          tooltip={semanticStatus.tooltip}
        />
        <span className={d.dragOverlaySummary}>{summary}</span>
      </div>
    </div>
  );
}

export function FolderDragOverlayCard({ folder }: { folder: SessionFolder }) {
  const FolderIcon = resolveFolderIconComponent(folder.icon, false);
  return (
    <div className={d.dragOverlayCard} data-testid="workbench-folder-drag-overlay">
      <div className={d.dragOverlayTop}>
        <span
          className={d.folderOverlayIcon}
          style={folder.color !== "neutral" ? { color: folderColorVar(folder.color) } : undefined}
          aria-hidden="true"
        >
          <FolderIcon size={16} />
        </span>
        <span className={d.dragOverlayTitle}>{folder.name}</span>
      </div>
    </div>
  );
}
