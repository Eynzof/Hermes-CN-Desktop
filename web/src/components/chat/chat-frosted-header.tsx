import { useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  ChatMoreIcon,
  ChatPreviewRailIcon,
  DocCodeIcon,
  DocMarkdownIcon,
  SysClockIcon,
} from "@hermes/icons";
import { Popover } from "@hermes/shared-ui";
import type { ConversationWidthMode } from "@/stores/ui";
import { useShellToolbarSlot } from "@/components/app-shell/shell-toolbar-slot-context";
import { SessionYoloToggle } from "@/components/chat/approval";
import { ConversationWidthControl } from "@/components/chat/conversation-width-control";
import { onWindowDragMouseDown } from "@/lib/window-drag";
import s from "./chat-frosted-header.module.css";

export interface ChatFrostedHeaderProps {
  title: string;
  sub?: string;
  /** Optional lightweight Bot identity strip rendered in place of the plain title/sub. */
  botIdentity?: ReactNode;
  /** Optional lightweight MoA preset identity pill rendered next to the conversation title. */
  moaIdentity?: ReactNode;
  /** Optional session origin badge (e.g. H220 「手机端」) rendered beside the title. */
  sourceIdentity?: ReactNode;
  /** Optional IM Home channel status badge / one-click setter rendered in the topbar action strip. */
  homeChannelAction?: ReactNode;
  /** Optional single-session export action (GitHub #475: Markdown / JSON). */
  sessionExport?: {
    busyFormat: "markdown" | "json" | null;
    onExport: (format: "markdown" | "json") => void;
  };
  /** When true, PreviewRail occupies the right edge so the floating global toolbar sits above it. */
  previewOpen: boolean;
  /** When true, the open right pane floats as a non-modal overlay over the chat column. */
  previewOverlay?: boolean;
  /** Right padding inset (px) when an overlay leaves enough exposed chat area on the left. */
  rightOverlayInset?: number;
  previewToggleTitle: string;
  subagentActive: number;
  onTogglePreview: () => void;
  sessionYolo: {
    sessionYolo: boolean;
    globalYolo: boolean;
    busy: boolean;
    unsupported: boolean;
    disabled?: boolean;
    onToggle: (next: boolean) => void;
    onOpenGlobalSettings: () => void;
  };
  conversationWidthMode: ConversationWidthMode;
  onConversationWidthChange: (mode: ConversationWidthMode) => void;
  checkpointsOpen: boolean;
  onToggleCheckpoints: () => void;
}

export function ChatFrostedHeader({
  title,
  sub,
  botIdentity,
  moaIdentity,
  sourceIdentity,
  homeChannelAction,
  sessionExport,
  previewOpen,
  previewOverlay = false,
  rightOverlayInset,
  previewToggleTitle,
  subagentActive,
  onTogglePreview,
  sessionYolo,
  conversationWidthMode,
  onConversationWidthChange,
  checkpointsOpen,
  onToggleCheckpoints,
}: ChatFrostedHeaderProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const toolbarSlot = useShellToolbarSlot();

  const trailingActions = (
    <>
      <Popover.Root open={menuOpen} onOpenChange={setMenuOpen}>
        <Popover.Trigger asChild>
          <button
            type="button"
            className={s.trailingActionBtn}
            data-testid="chat-options-menu-trigger"
            data-active={menuOpen || checkpointsOpen ? "true" : undefined}
            aria-label="会话选项"
            data-no-drag
          >
            <ChatMoreIcon size={20} aria-hidden="true" />
          </button>
        </Popover.Trigger>

        <Popover.Portal>
          <Popover.Content
            className={s.optionsPopover}
            data-testid="chat-options-popover"
            side="bottom"
            align="end"
            sideOffset={8}
          >
            <div className={s.optionRow}>
              <span className={s.optionLabel}>审批模式</span>
              <SessionYoloToggle
                sessionYolo={sessionYolo.sessionYolo}
                globalYolo={sessionYolo.globalYolo}
                busy={sessionYolo.busy}
                unsupported={sessionYolo.unsupported}
                disabled={sessionYolo.disabled}
                onToggle={sessionYolo.onToggle}
                onOpenGlobalSettings={() => {
                  setMenuOpen(false);
                  sessionYolo.onOpenGlobalSettings();
                }}
              />
            </div>

            <div className={s.optionRow}>
              <span className={s.optionLabel}>阅读宽度</span>
              <ConversationWidthControl
                value={conversationWidthMode}
                onChange={onConversationWidthChange}
              />
            </div>

            <div className={s.divider} role="separator" />

            <button
              type="button"
              className={s.menuActionBtn}
              data-testid="topbar-checkpoints-btn"
              data-active={checkpointsOpen ? "true" : undefined}
              aria-pressed={checkpointsOpen}
              onClick={() => {
                setMenuOpen(false);
                onToggleCheckpoints();
              }}
            >
              <SysClockIcon size={16} aria-hidden="true" />
              <span>文件检查点</span>
            </button>

            {sessionExport ? (
              <>
                <div className={s.divider} role="separator" />
                <button
                  type="button"
                  className={s.menuActionBtn}
                  data-testid="topbar-export-markdown-btn"
                  disabled={sessionExport.busyFormat !== null}
                  onClick={() => {
                    setMenuOpen(false);
                    sessionExport.onExport("markdown");
                  }}
                >
                  <DocMarkdownIcon size={16} aria-hidden="true" />
                  <span>
                    {sessionExport.busyFormat === "markdown" ? "正在导出 Markdown…" : "导出对话 (Markdown)"}
                  </span>
                </button>
                <button
                  type="button"
                  className={s.menuActionBtn}
                  data-testid="topbar-export-json-btn"
                  disabled={sessionExport.busyFormat !== null}
                  onClick={() => {
                    setMenuOpen(false);
                    sessionExport.onExport("json");
                  }}
                >
                  <DocCodeIcon size={16} aria-hidden="true" />
                  <span>
                    {sessionExport.busyFormat === "json" ? "正在导出 JSON…" : "导出对话 (JSON)"}
                  </span>
                </button>
              </>
            ) : null}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>

      <button
        type="button"
        className={s.trailingActionBtn}
        data-testid="topbar-preview-rail-btn"
        data-active={previewOpen ? "true" : undefined}
        data-has-badge={subagentActive > 0 ? "true" : undefined}
        aria-label="预览面板"
        aria-pressed={previewOpen}
        title={previewToggleTitle}
        onClick={onTogglePreview}
        data-no-drag
      >
        <ChatPreviewRailIcon size={20} aria-hidden="true" />
        {subagentActive > 0 ? (
          <span className={s.subagentBadge} data-active="true" aria-hidden="true">
            {subagentActive}
          </span>
        ) : null}
      </button>
    </>
  );

  const headerStyle =
    previewOverlay && typeof rightOverlayInset === "number"
      ? ({ "--h-header-overlay-right-inset": `${rightOverlayInset}px` } as CSSProperties)
      : undefined;

  return (
    <header
      className={s.header}
      style={headerStyle}
      data-preview-open={previewOpen ? "true" : "false"}
      data-right-pane-open={previewOpen || checkpointsOpen ? "true" : "false"}
      data-preview-overlay={previewOverlay ? "true" : undefined}
      data-testid="chat-frosted-header"
      data-window-drag
      onMouseDown={onWindowDragMouseDown}
    >
      <div className={s.backdrop} aria-hidden="true" />
      <div className={s.inner}>
        <div
          className={s.titleGroup}
          data-bot-identity={botIdentity ? "true" : undefined}
        >
          {botIdentity ?? (
            <>
              <h1 className={s.title} title={title}>
                {title}
              </h1>
              {sourceIdentity}
              {moaIdentity}
              {sub ? (
                <span className={s.sub} title={sub}>
                  {sub}
                </span>
              ) : null}
            </>
          )}
        </div>

        <div className={s.actions} data-no-drag>
          {homeChannelAction}

          {toolbarSlot?.trailingSlot
            ? createPortal(trailingActions, toolbarSlot.trailingSlot)
            : trailingActions}
        </div>
      </div>
    </header>
  );
}
