import { useEffect, useRef } from "react";
import { ChatPreviewRailIcon } from "@hermes/icons";
import type {
  GroupDriverStatus,
  GroupRoom,
  GroupRoomContext,
} from "@hermes/protocol";
import { PanelResizeHandle, usePanelWidth } from "@/components/chat/panel-resize";
import { useRightPanelLayout } from "@/components/chat/use-right-panel-layout";
import {
  hasBlockingOverlay,
  isEditableTarget,
  registerGlobalShortcut,
} from "@/lib/shortcut-registry";
import { previewRailWidth, useRailMotion } from "@/components/chat/preview-rail/preview-rail-motion";
import shellStyles from "@/components/chat/preview-rail/preview-rail-shell.module.css";
import type {
  GroupAggregatedAttachment,
  GroupDeliverableRef,
} from "@/lib/group-chat/artifacts-extract";
import type { GroupMemberLive } from "@/lib/group-chat/timeline";
import type { GroupCollabTab } from "@/stores/group-chat-ui";
import { CollabFilesTab } from "./collab-files-tab";
import { CollabMembersTab } from "./collab-members-tab";
import { CollabSettingsTab } from "./collab-settings-tab";
import s from "./group-collab-rail.module.css";

const DEFAULT_WIDTH = 380;
const MIN_WIDTH = 320;
const MAX_WIDTH = 560;

export interface GroupCollabRailProps {
  room: GroupRoom;
  context: GroupRoomContext | null | undefined;
  driver: GroupDriverStatus | null | undefined;
  live: ReadonlyMap<string, GroupMemberLive>;
  busy: boolean;
  open: boolean;
  onClose?: () => void;
  activeTab: GroupCollabTab;
  onSelectTab: (tab: GroupCollabTab) => void;
  attachments: readonly GroupAggregatedAttachment[];
  deliverables: readonly GroupDeliverableRef[];
  onMention: (handle: string) => void;
  onJumpToMessage: (seq: number) => void;
  onArchived: () => void;
  onDisbanded: () => void;
}

export function GroupCollabRail({
  room,
  context,
  driver,
  live,
  busy,
  open,
  onClose,
  activeTab,
  onSelectTab,
  attachments,
  deliverables,
  onMention,
  onJumpToMessage,
  onArchived,
  onDisbanded,
}: GroupCollabRailProps) {
  const shellRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const { preferredWidth, cancelResize, onResizeStart } = usePanelWidth(
    DEFAULT_WIDTH,
    MIN_WIDTH,
    MAX_WIDTH,
    {
      storageKey: "hermes:group-collab-rail:width",
      storedMax: MAX_WIDTH,
      onPreviewWidth: (width, phase) => previewRailWidth(shellRef.current, panelRef.current, width, phase),
    },
  );
  const layout = useRightPanelLayout({
    containerRef: shellRef,
    open,
    onAutoDismiss: onClose,
    preferredWidth,
    fallbackWidth: DEFAULT_WIDTH,
    minPanelWidth: MIN_WIDTH,
    maxPanelWidth: MAX_WIDTH,
  });
  const targetWidth = layout.renderedWidth;

  const { motion: activeMotion, innerWidth, shellStyle, snap } = useRailMotion({
    sessionId: room.room_id,
    open,
    active: open ? "files" : null,
    targetWidth,
    panelRef,
    cancelResize,
    isOverlay: layout.isOverlay,
    snap: layout.snap,
  });
  const isMounted = activeMotion.phase !== "closed";

  useEffect(() => {
    if (!open || !onClose) return;
    return registerGlobalShortcut({
      id: "group-collab-rail.escape",
      priority: layout.isOverlay ? 28 : 10,
      allowInEditable: false,
      handler: (event) => {
        if (event.key !== "Escape") return;
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        if (event.defaultPrevented) return;
        if (isEditableTarget(document.activeElement)) return;
        if (hasBlockingOverlay()) return;
        event.preventDefault();
        onClose();
        return true;
      },
    });
  }, [layout.isOverlay, open, onClose]);

  const fileCount = attachments.length + deliverables.length;

  return (
    <div
      ref={shellRef}
      className={shellStyles.shell}
      data-testid="group-collab-rail-shell"
      data-state={activeMotion.phase}
      data-overlay={layout.isOverlay ? "true" : undefined}
      data-snap={snap ? "true" : undefined}
      aria-hidden={!activeMotion.open ? "true" : undefined}
      inert={!activeMotion.open || undefined}
      style={shellStyle}
    >
      {isMounted ? (
        <aside
          ref={panelRef}
          data-compact={innerWidth < 420 ? "true" : undefined}
          className={`${s.panel} ${shellStyles.inner}`}
          aria-label="群协作面板"
          data-testid="group-collab-rail"
          data-overlay={layout.isOverlay ? "true" : undefined}
          style={{ width: innerWidth }}
        >
          {activeMotion.phase === "open" && layout.resizable ? (
            <PanelResizeHandle
              ariaLabel="调整群协作面板宽度"
              onPointerDown={(event) => onResizeStart(event, targetWidth, layout.maxSplitWidth)}
            />
          ) : null}

          <header className={s.header}>
            <div className={s.tabs} role="tablist" aria-label="群协作标签">
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "members"}
                className={s.tab}
                data-active={activeTab === "members" ? "true" : undefined}
                onClick={() => onSelectTab("members")}
              >
                <span>成员与分工</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "files"}
                className={s.tab}
                data-active={activeTab === "files" ? "true" : undefined}
                onClick={() => onSelectTab("files")}
              >
                <span>文件与产物</span>
                {fileCount > 0 ? <span className={s.tabCount}>{fileCount}</span> : null}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "settings"}
                className={s.tab}
                data-active={activeTab === "settings" ? "true" : undefined}
                onClick={() => onSelectTab("settings")}
              >
                <span>设置与规则</span>
              </button>
            </div>
            {layout.isOverlay && onClose ? (
              <button
                type="button"
                className={shellStyles.overlayCloseBtn}
                aria-label="收起侧栏"
                title="收起侧栏 (Esc)"
                data-testid="group-collab-overlay-close"
                onClick={onClose}
              >
                <ChatPreviewRailIcon size={20} aria-hidden="true" />
              </button>
            ) : null}
          </header>

          <div className={s.body}>
            {activeTab === "members" ? (
              <CollabMembersTab
                room={room}
                context={context}
                live={live}
                busy={busy}
                attachments={attachments}
                deliverables={deliverables}
                onMention={onMention}
                onOpenFilesTab={() => onSelectTab("files")}
                onJumpToMessage={onJumpToMessage}
              />
            ) : activeTab === "files" ? (
              <CollabFilesTab
                roomId={room.room_id}
                attachments={attachments}
                deliverables={deliverables}
                onJumpToMessage={onJumpToMessage}
              />
            ) : (
              <CollabSettingsTab
                room={room}
                context={context}
                driver={driver}
                onArchived={onArchived}
                onDisbanded={onDisbanded}
              />
            )}
          </div>
        </aside>
      ) : null}
    </div>
  );
}
