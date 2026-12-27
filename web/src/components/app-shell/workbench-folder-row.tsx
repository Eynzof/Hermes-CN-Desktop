import type { MouseEvent, ReactNode } from "react";
import {
  SortableContext,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import {
  ChatMoreIcon,
  CtrlPlusIcon,
} from "@hermes/icons";
import type { SessionSummary } from "@hermes/protocol";
import {
  folderGroupOrderKey,
  type SessionFolder,
} from "@/lib/session-folders";
import {
  abbreviateFolderCwd,
  folderColorVar,
  resolveFolderIconComponent,
} from "./folder-visuals";
import {
  DroppableSessionFolder,
  SortableFolderTopItem,
  SortableSessionItem,
  sessionDragId,
  type WorkbenchActiveDragData,
} from "./workbench-dnd-wrappers";
import s from "./workbench-sidebar.module.css";
import d from "./workbench-dnd.module.css";

export interface WorkbenchFolderRowProps {
  folder: SessionFolder;
  sessions: SessionSummary[];
  collapsed: boolean;
  menuOpen: boolean;
  hasCustomOrder: boolean;
  activeDrag: WorkbenchActiveDragData | null;
  pendingArchiveIds?: ReadonlySet<string>;
  topDropIndicator: "before" | "after" | null;
  onToggleCollapsed: (folderId: string) => void;
  onAutoExpand: (folderId: string) => void;
  onNewChatInFolder: (folder: SessionFolder) => void;
  onOpenFolderMenu: (folder: SessionFolder, x: number, y: number) => void;
  onResetGroupOrder: (orderKey: string) => void;
  sessionDropIndicatorFor: (
    orderKey: string,
    sessionId: string,
    index: number,
    list: readonly SessionSummary[],
  ) => "before" | "after" | null;
  renderSessionRow: (sess: SessionSummary) => ReactNode;
}

export function WorkbenchFolderRow({
  folder,
  sessions,
  collapsed,
  menuOpen,
  hasCustomOrder,
  activeDrag,
  pendingArchiveIds,
  topDropIndicator,
  onToggleCollapsed,
  onAutoExpand,
  onNewChatInFolder,
  onOpenFolderMenu,
  onResetGroupOrder,
  sessionDropIndicatorFor,
  renderSessionRow,
}: WorkbenchFolderRowProps) {
  const orderKey = folderGroupOrderKey(folder.id);
  const cwdLabel = abbreviateFolderCwd(folder.defaultCwd);
  const colorVar = folderColorVar(folder.color);
  const FolderIcon = resolveFolderIconComponent(folder.icon, !collapsed);
  const hasCustomColor = folder.color !== "neutral";

  const handleRowContextMenu = (event: MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    onOpenFolderMenu(folder, event.clientX, event.clientY);
  };

  return (
    <SortableFolderTopItem folder={folder} dropIndicator={topDropIndicator}>
      {({ dragAttributes, dragListeners }) => (
        <div
          className={s.projectGroup}
          data-folder-id={folder.id}
          data-menu-open={menuOpen ? "true" : undefined}
        >
          <DroppableSessionFolder
            folder={folder}
            collapsed={collapsed}
            activeDrag={activeDrag}
            onAutoExpand={onAutoExpand}
          >
            {({ isDropTarget }) => (
              <>
                <div
                  className={s.folderHeaderRow}
                  data-menu-open={menuOpen ? "true" : undefined}
                  data-drop-over={isDropTarget ? "true" : undefined}
                  onContextMenu={handleRowContextMenu}
                  {...dragAttributes}
                  {...dragListeners}
                >
                  <button
                    type="button"
                    className={s.projectGroupHeader}
                    aria-expanded={!collapsed}
                    onClick={() => onToggleCollapsed(folder.id)}
                    title={folder.defaultCwd ? `${folder.name} (${folder.defaultCwd})` : folder.name}
                  >
                    <span
                      className={s.folderIconWrap}
                      style={hasCustomColor ? { color: colorVar } : undefined}
                      data-expanded={!collapsed ? "true" : "false"}
                      aria-hidden="true"
                    >
                      <FolderIcon size={16} />
                    </span>
                    <span className={s.projectGroupName}>{folder.name}</span>
                  </button>

                  {isDropTarget ? (
                    <span className={d.projectMoveBadge} data-testid="folder-drop-badge">
                      移入 {folder.name}
                    </span>
                  ) : (
                    <>
                      <span className={s.folderRestMeta}>
                        {cwdLabel ? (
                          <span className={s.folderCwdTag} title={folder.defaultCwd ?? undefined}>
                            {cwdLabel}
                          </span>
                        ) : null}
                        <span className={s.projectGroupCount}>{sessions.length}</span>
                      </span>

                      <span
                        className={s.folderHoverActions}
                        onPointerDown={(event) => event.stopPropagation()}
                        onClick={(event) => event.stopPropagation()}
                      >
                        {hasCustomOrder ? (
                          <button
                            type="button"
                            className={d.sortResetBtn}
                            onClick={() => onResetGroupOrder(orderKey)}
                          >
                            按时间排序
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className={s.folderActionBtn}
                          aria-label={`在「${folder.name}」新建对话`}
                          title="在此文件夹新建对话"
                          data-testid={`folder-new-chat-${folder.id}`}
                          onClick={() => onNewChatInFolder(folder)}
                        >
                          <CtrlPlusIcon size={12} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className={s.folderActionBtn}
                          aria-label={`文件夹「${folder.name}」更多操作`}
                          title="文件夹操作"
                          data-testid={`folder-more-${folder.id}`}
                          onClick={(event) => {
                            const rect = event.currentTarget.getBoundingClientRect();
                            onOpenFolderMenu(folder, rect.left, rect.bottom + 4);
                          }}
                        >
                          <ChatMoreIcon size={12} aria-hidden="true" />
                        </button>
                      </span>
                    </>
                  )}
                </div>

                <div
                  className={s.folderRowsCollapse}
                  data-expanded={!collapsed ? "true" : "false"}
                  aria-hidden={collapsed || undefined}
                  inert={collapsed ? true : undefined}
                >
                  <div className={s.folderRowsInner}>
                    <div className={s.projectGroupRows}>
                      {sessions.length === 0 ? (
                        <div className={s.folderEmptyHint} data-testid={`folder-empty-${folder.id}`}>
                          拖入对话，或点 + 新建
                        </div>
                      ) : (
                        <SortableContext
                          items={sessions.map((sess) => sessionDragId(sess.id))}
                          strategy={verticalListSortingStrategy}
                        >
                          {sessions.map((sess, index) => (
                            <SortableSessionItem
                              key={`sort-fld:${folder.id}:${sess.id}`}
                              session={sess}
                              groupKey={orderKey}
                              currentFolderId={folder.id}
                              disabled={collapsed || Boolean(pendingArchiveIds?.has(sess.id))}
                              dropIndicator={sessionDropIndicatorFor(
                                orderKey,
                                sess.id,
                                index,
                                sessions,
                              )}
                            >
                              {renderSessionRow(sess)}
                            </SortableSessionItem>
                          ))}
                        </SortableContext>
                      )}
                    </div>
                  </div>
                </div>
              </>
            )}
          </DroppableSessionFolder>
        </div>
      )}
    </SortableFolderTopItem>
  );
}
