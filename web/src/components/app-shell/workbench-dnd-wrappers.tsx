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
import type { WorkbenchSemanticStatusInfo } from "@/lib/workbench-session-summary";
import { sessionDisplayTitle } from "@/lib/session-title";
import type { WorkspaceProject } from "@/lib/workspaces";
import { WorkbenchSessionStatusIcon } from "./workbench-session-status-icon";
import d from "./workbench-dnd.module.css";

export const SESSION_DRAG_PREFIX = "session:";
export const PROJECT_DROP_PREFIX = "project-drop:";
export const PROJECT_AUTO_EXPAND_MS = 500;

export function sessionDragId(sessionId: string): string {
  return `${SESSION_DRAG_PREFIX}${sessionId}`;
}

export function projectDropId(projectId: string): string {
  return `${PROJECT_DROP_PREFIX}${projectId}`;
}

export interface SessionDragData {
  type: "session";
  sessionId: string;
  groupKey: string;
  currentProjectId: string | null;
  session: SessionSummary;
}

export interface ProjectDropData {
  type: "project";
  project: WorkspaceProject;
  groupKey: string;
}

export type WorkbenchDragData = SessionDragData | ProjectDropData;

export type WorkbenchDropAction =
  | { type: "move_to_project"; session: SessionSummary; targetProjectId: string }
  | { type: "reorder"; groupKey: string; activeSessionId: string; overSessionId: string }
  | { type: "noop" };

/**
 * Prioritize cross-project folder drop zones under the pointer (so collapsed
 * and expanded project folders catch dragged sessions reliably), and fall back
 * to `closestCenter` over sortable session rows for smooth in-group reordering.
 */
export const workbenchCollisionDetection: CollisionDetection = (args) => {
  const activeData = args.active.data.current as SessionDragData | undefined;
  const pointerHits = pointerWithin(args);

  const crossProjectHit = pointerHits.find((collision) => {
    const data = collision.data?.droppableContainer?.data?.current as WorkbenchDragData | undefined;
    return (
      data?.type === "project" &&
      data.project.id !== activeData?.currentProjectId
    );
  });
  if (crossProjectHit) {
    return [crossProjectHit];
  }

  // Filter out project-drop containers when sorting inside the same group so
  // vertical sortable displacement stays responsive.
  const sortableContainers = args.droppableContainers.filter((container) => {
    const data = container.data.current as WorkbenchDragData | undefined;
    return data?.type !== "project";
  });
  if (sortableContainers.length === 0) return pointerHits;
  return closestCenter({ ...args, droppableContainers: sortableContainers });
};

/** Pure resolution of a `@dnd-kit` drag-end event into a semantic workbench action. */
export function resolveWorkbenchDragEnd(event: Pick<DragEndEvent, "active" | "over">): WorkbenchDropAction {
  const { active, over } = event;
  if (!over) return { type: "noop" };

  const activeData = active.data.current as SessionDragData | undefined;
  const overData = over.data.current as WorkbenchDragData | undefined;
  if (!activeData || activeData.type !== "session" || !overData) {
    return { type: "noop" };
  }

  if (overData.type === "project") {
    if (overData.project.id === activeData.currentProjectId) {
      return { type: "noop" };
    }
    return {
      type: "move_to_project",
      session: activeData.session,
      targetProjectId: overData.project.id,
    };
  }

  // Dropping onto a session inside a different project folder moves to that project.
  if (
    overData.type === "session" &&
    overData.currentProjectId &&
    overData.currentProjectId !== activeData.currentProjectId
  ) {
    return {
      type: "move_to_project",
      session: activeData.session,
      targetProjectId: overData.currentProjectId,
    };
  }

  if (
    overData.type === "session" &&
    overData.groupKey === activeData.groupKey &&
    overData.sessionId !== activeData.sessionId
  ) {
    return {
      type: "reorder",
      groupKey: activeData.groupKey,
      activeSessionId: activeData.sessionId,
      overSessionId: overData.sessionId,
    };
  }

  return { type: "noop" };
}

export interface SortableSessionItemProps {
  session: SessionSummary;
  groupKey: string;
  currentProjectId: string | null;
  disabled?: boolean;
  dropIndicator?: "before" | "after" | null;
  children: ReactNode;
}

export function SortableSessionItem({
  session,
  groupKey,
  currentProjectId,
  disabled = false,
  dropIndicator = null,
  children,
}: SortableSessionItemProps) {
  const dragData: SessionDragData = {
    type: "session",
    sessionId: session.id,
    groupKey,
    currentProjectId,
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
    id: sessionDragId(session.id),
    data: dragData,
    disabled,
  });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  // Omit dnd-kit's default `role="button"` and `tabIndex` from the outer
  // wrapper so the inner `WorkbenchSessionRow` stays the single semantic
  // row button (avoiding nested `role="button"` strict-mode collisions).
  const { role: _dndRole, tabIndex: _dndTabIndex, ...dragAria } = attributes;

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

export interface DroppableProjectFolderProps {
  project: WorkspaceProject | null;
  groupKey: string;
  collapsed: boolean;
  emptySlot?: boolean;
  activeDrag: SessionDragData | null;
  onAutoExpand?: (groupKey: string) => void;
  children: (state: { isDropTarget: boolean }) => ReactNode;
}

export function DroppableProjectFolder({
  project,
  groupKey,
  collapsed,
  emptySlot = false,
  activeDrag,
  onAutoExpand,
  children,
}: DroppableProjectFolderProps) {
  const dropData: ProjectDropData | undefined = project
    ? { type: "project", project, groupKey }
    : undefined;

  const { setNodeRef, isOver } = useDroppable({
    id: project ? projectDropId(project.id) : `${PROJECT_DROP_PREFIX}unmapped:${groupKey}`,
    data: dropData,
    disabled: !project,
  });

  const isDropTarget = Boolean(
    isOver &&
      project &&
      activeDrag &&
      activeDrag.currentProjectId !== project.id,
  );

  // Auto-expand a collapsed project folder after hovering with a dragged session for 500ms.
  useEffect(() => {
    if (!isDropTarget || !collapsed || emptySlot || !onAutoExpand) return;
    const timer = window.setTimeout(() => {
      onAutoExpand(groupKey);
    }, PROJECT_AUTO_EXPAND_MS);
    return () => window.clearTimeout(timer);
  }, [collapsed, emptySlot, groupKey, isDropTarget, onAutoExpand]);

  return (
    <div
      ref={setNodeRef}
      className={d.projectDropZone}
      data-project-drop-id={project?.id ?? undefined}
      data-drop-over={isDropTarget ? "true" : undefined}
      data-empty-slot={emptySlot ? "true" : undefined}
    >
      {children({ isDropTarget })}
    </div>
  );
}

export interface SessionDragOverlayCardProps {
  session: SessionSummary;
  semanticStatus: WorkbenchSemanticStatusInfo;
  summary: string;
  targetProjectName?: string | null;
}

export function SessionDragOverlayCard({
  session,
  semanticStatus,
  summary,
  targetProjectName,
}: SessionDragOverlayCardProps) {
  const title = sessionDisplayTitle(session);
  return (
    <div className={d.dragOverlayCard} data-testid="workbench-drag-overlay">
      <div className={d.dragOverlayTop}>
        <span className={d.dragOverlayTitle}>{title}</span>
        {targetProjectName ? (
          <span className={d.projectMoveBadge}>移入 {targetProjectName}</span>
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
