import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type TransitionEvent as ReactTransitionEvent,
} from "react";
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
import {
  createInitialRailMotionState,
  prefersReducedMotion,
  RAIL_MOVE_FALLBACK_BUFFER_MS,
  reduceRailMotionState,
  settleRailMotionState,
} from "@/components/chat/preview-rail/preview-rail-motion";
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
  const { preferredWidth, resizing, onResizeStart } = usePanelWidth(
    DEFAULT_WIDTH,
    MIN_WIDTH,
    MAX_WIDTH,
    { storedMax: MAX_WIDTH },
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

  // Reuse PreviewRail's exact smooth open/close state machine.
  const panelKey = open ? "files" : null;
  const [motionState, setMotionState] = useState(() =>
    createInitialRailMotionState({
      sessionId: room.room_id,
      open,
      active: panelKey,
      targetWidth,
    }),
  );

  const nextMotionState = reduceRailMotionState(motionState, {
    sessionId: room.room_id,
    open,
    active: panelKey,
    targetWidth,
    reducedMotion: prefersReducedMotion(),
  });
  if (nextMotionState !== motionState) {
    setMotionState(nextMotionState);
  }
  const activeMotion = nextMotionState;
  const isMounted = activeMotion.phase !== "closed";

  useEffect(() => {
    if (activeMotion.phase !== "opening" && activeMotion.phase !== "closing") return;
    const timer = window.setTimeout(() => {
      setMotionState((current) => settleRailMotionState(current));
    }, activeMotion.durationMs + RAIL_MOVE_FALLBACK_BUFFER_MS);
    return () => window.clearTimeout(timer);
  }, [activeMotion.phase, activeMotion.durationMs, activeMotion.sessionId]);

  useEffect(() => {
    if (!activeMotion.snap) return;
    if (typeof window.requestAnimationFrame !== "function") {
      setMotionState((current) => (current.snap ? { ...current, snap: false } : current));
      return;
    }
    let innerRaf = 0;
    const outerRaf = window.requestAnimationFrame(() => {
      innerRaf = window.requestAnimationFrame(() => {
        setMotionState((current) => (current.snap ? { ...current, snap: false } : current));
      });
    });
    return () => {
      window.cancelAnimationFrame(outerRaf);
      if (innerRaf) window.cancelAnimationFrame(innerRaf);
    };
  }, [activeMotion.snap]);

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

  const handleShellTransitionEnd = useCallback(
    (event: ReactTransitionEvent<HTMLDivElement>) => {
      if (event.target !== shellRef.current || event.propertyName !== "width") return;
      setMotionState((current) => settleRailMotionState(current));
    },
    [],
  );

  const handleResizePointerDown = useCallback(
    (event: ReactPointerEvent) => {
      if (!layout.resizable) return;
      setMotionState((current) =>
        current.phase === "opening" ? settleRailMotionState(current) : current,
      );
      onResizeStart(event, targetWidth, layout.maxSplitWidth);
    },
    [layout.maxSplitWidth, layout.resizable, onResizeStart, targetWidth],
  );

  const innerWidth = activeMotion.lockedWidth ?? targetWidth;
  const shellWidth = activeMotion.open ? targetWidth : 0;
  const shellSnap = activeMotion.snap || layout.snap;
  const shellStyle = {
    width: shellWidth,
    flexBasis: layout.isOverlay ? 0 : shellWidth,
    "--h-rail-move-duration": `${activeMotion.durationMs}ms`,
  } as CSSProperties;

  const fileCount = attachments.length + deliverables.length;

  return (
    <div
      ref={shellRef}
      className={shellStyles.shell}
      data-testid="group-collab-rail-shell"
      data-state={activeMotion.phase}
      data-overlay={layout.isOverlay ? "true" : undefined}
      data-resizing={resizing ? "true" : undefined}
      data-snap={shellSnap ? "true" : undefined}
      aria-hidden={!activeMotion.open ? "true" : undefined}
      inert={!activeMotion.open || undefined}
      style={shellStyle}
      onTransitionEnd={handleShellTransitionEnd}
    >
      {isMounted ? (
        <aside
          className={`${s.panel} ${shellStyles.inner}`}
          aria-label="群协作面板"
          data-testid="group-collab-rail"
          data-overlay={layout.isOverlay ? "true" : undefined}
          style={{ width: innerWidth }}
        >
          {activeMotion.open && layout.resizable ? (
            <PanelResizeHandle
              ariaLabel="调整群协作面板宽度"
              resizing={resizing}
              onPointerDown={handleResizePointerDown}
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
