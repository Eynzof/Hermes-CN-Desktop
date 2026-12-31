import { memo, useCallback, useEffect, useRef, useState, type CSSProperties, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { useStore } from "jotai";
import {
  ChatArchiveIcon,
  ChatMoreIcon,
  ChatUnarchiveIcon,
  DocTreeIcon,
  ModelBrandIcon,
  SysSuccessIcon,
  resolveModelBrand,
} from "@hermes/icons";
import type { SessionSummary } from "@hermes/protocol";
import { AgentAvatar, type AvatarAgent } from "@/components/bots/agent-avatar";
import type { BlobMotionState } from "@/components/bots/blob-avatar";
import type { Agent } from "@/lib/bots/roster";
import { formatMoaPresetLabel, isMoaSession } from "@/lib/moa-display";
import type { SessionVisualState } from "@/lib/session-activity";
import { sessionDisplayTitle } from "@/lib/session-title";
import { resolveWorkbenchSemanticStatus } from "@/lib/workbench-session-summary";
import type { WorkbenchDisplayMode } from "@/lib/workbench-view-prefs";
import { sidebarCollapsedAtom, sidebarPeekingAtom } from "@/stores/sidebar-collapse";
import type { PendingArchiveEntry } from "./use-pending-archive-queue";
import {
  SessionPlatformOriginIndicator,
  SessionUnreadDot,
} from "@/components/session-origin-badge";
import { compactModelBadge } from "./workbench-chat-helpers";
import { SessionRosterBadge } from "./session-roster-badge";
import type { SessionRosterBadge as SessionRosterBadgeData } from "@/stores/subagent-roster";
import { WorkbenchSessionStatusIcon } from "./workbench-session-status-icon";
import r from "./workbench-session-row.module.css";

export const TITLE_EXPAND_DWELL_MS = 180;

export interface WorkbenchSessionRowProps {
  session: SessionSummary;
  visualState: SessionVisualState;
  active: boolean;
  /** Second-line cleaned summary / live status text (never a timestamp). */
  summary: string;
  /** Standard (2-row) vs Compact (1-row dense) display mode. */
  displayMode?: WorkbenchDisplayMode;
  /** Optional virtual folder label shown on ungrouped/active rows (sr-only when nested inside folder). */
  folderName?: string;
  /** When true, the row sits under a collapsible folder header so folderName stays sr-only. */
  groupedUnderFolder?: boolean;
  /** Non-default profile tag: localized display label, underlying slug, and optional avatar. */
  profileLabel?: string;
  profileSlug?: string;
  profileAvatarAgent?: AvatarAgent;
  /** When this row represents a Bot canonical chat, display its avatar, label and「常驻」badge. */
  botAgent?: Agent;
  pinned: boolean;
  /** True when this session has unread external/IM activity (and is not currently open). */
  unread?: boolean;
  /** Enables the hover-revealed 1-click archive button on Row 1 right. */
  allowQuickArchive?: boolean;
  actionsDisabled?: boolean;
  /** True while this row's right-click context menu is open. */
  contextMenuOpen?: boolean;
  /** Non-null while this row is in the in-place delayed archive countdown / collapse state. */
  pendingArchive?: PendingArchiveEntry | null;
  /** Known MoA preset names so sessions storing bare preset names render `MoA · <preset>`. */
  moaPresetNames?: ReadonlySet<string>;
  /** Compact operational pill from subagent.roster / live store (never expands child rows). */
  subagentBadge?: SessionRosterBadgeData | null;
  onClick: (session: SessionSummary) => void;
  onHover?: (session: SessionSummary) => void;
  onHoverLeave?: () => void;
  onPrewarm?: (session: SessionSummary) => void;
  onContextMenu?: (session: SessionSummary, event: MouseEvent<HTMLDivElement>) => void;
  onOpenMenu?: (session: SessionSummary, x: number, y: number, anchorTop?: number) => void;
  onQuickArchive?: (session: SessionSummary) => void;
  onCancelArchive?: (session: SessionSummary) => void;
  onUnarchive?: (session: SessionSummary) => void;
}

function WorkbenchSessionRowInner({
  session,
  visualState,
  active,
  summary,
  displayMode = "standard",
  folderName,
  groupedUnderFolder = false,
  profileLabel,
  profileSlug,
  profileAvatarAgent,
  botAgent,
  pinned,
  unread = false,
  allowQuickArchive = false,
  actionsDisabled = false,
  contextMenuOpen = false,
  pendingArchive = null,
  moaPresetNames,
  subagentBadge = null,
  onClick,
  onHover,
  onHoverLeave,
  onPrewarm,
  onContextMenu,
  onOpenMenu,
  onQuickArchive,
  onCancelArchive,
  onUnarchive,
}: WorkbenchSessionRowProps) {
  const rowRef = useRef<HTMLDivElement | null>(null);
  const titleRef = useRef<HTMLSpanElement | null>(null);
  const titleExpandTimerRef = useRef<number | null>(null);
  const titleExpandScrollCleanupRef = useRef<(() => void) | null>(null);
  const store = useStore();
  const [expandedTitleRect, setExpandedTitleRect] = useState<{
    top: number;
    left: number;
    minWidth: number;
    maxWidth: number;
  } | null>(null);
  const title = botAgent ? botAgent.label : sessionDisplayTitle(session);
  const rawSemanticStatus = resolveWorkbenchSemanticStatus(session, visualState, pinned);
  const semanticStatus =
    botAgent && rawSemanticStatus.kind === "recommended_archive"
      ? { kind: "completed" as const, tooltip: "常驻对话" }
      : rawSemanticStatus;
  const isArchiving = pendingArchive !== null;
  // L1 轻量反馈：仅选中或运行/待确认/异常行启语义态，普通未选中行静息完全静止，hover 给 0.75x 轻回应。
  const botBlobState: BlobMotionState =
    visualState.status === "needs_human"
      ? "attention"
      : visualState.status === "error"
        ? "error"
        : visualState.status === "running" || visualState.status === "waiting"
          ? "thinking"
          : "idle";

  const hasVisibleFolder = Boolean(folderName && !groupedUnderFolder);
  const showProfileTag = Boolean(!botAgent && profileLabel);
  const hasRestTopMeta = Boolean(hasVisibleFolder || botAgent);
  const showQuickUnarchive = Boolean(session.archived && onUnarchive && !actionsDisabled);
  const showQuickArchive = Boolean(
    !session.archived && allowQuickArchive && onQuickArchive && !actionsDisabled,
  );
  const showMoreMenu = Boolean(onOpenMenu);
  const hasTopActions = showQuickUnarchive || showQuickArchive || showMoreMenu;

  const isMoa = isMoaSession(session, moaPresetNames);
  const modelBrand = !isMoa && session.model ? resolveModelBrand({ model: session.model }) : "unknown";
  const isBrandIconOnly = !isMoa && modelBrand !== "unknown";
  const modelFallbackLabel = session.model && (isMoa || modelBrand === "unknown")
    ? compactModelBadge(session.model, {
        sessionId: session.id,
        provider: isMoa ? "moa" : session.provider,
        modelConfig: session.model_config,
        moaPresetNames,
      })
    : "";
  const modelBadgeTitle = isMoa ? formatMoaPresetLabel(session.model) : session.model;

  const profileTitle = profileSlug
    ? profileLabel && profileLabel !== profileSlug
      ? `档案 ${profileLabel} (${profileSlug})`
      : `档案 ${profileSlug}`
    : undefined;

  const clearTitleExpandTimer = useCallback(() => {
    if (titleExpandTimerRef.current !== null) {
      window.clearTimeout(titleExpandTimerRef.current);
      titleExpandTimerRef.current = null;
    }
    if (titleExpandScrollCleanupRef.current) {
      titleExpandScrollCleanupRef.current();
      titleExpandScrollCleanupRef.current = null;
    }
  }, []);

  const hideExpandedTitle = useCallback(() => {
    clearTitleExpandTimer();
    setExpandedTitleRect((prev) => (prev === null ? prev : null));
  }, [clearTitleExpandTimer]);

  const revealExpandedTitleIfTruncated = useCallback(() => {
    const sidebarHidden = store.get(sidebarCollapsedAtom) && !store.get(sidebarPeekingAtom);
    if (isArchiving || contextMenuOpen || sidebarHidden) return;
    const el = titleRef.current;
    if (!el || el.scrollWidth <= el.clientWidth + 1) {
      setExpandedTitleRect(null);
      return;
    }
    const rect = el.getBoundingClientRect();
    const chipHeight = 30;
    const viewportWidth = typeof window !== "undefined" ? window.innerWidth : 1280;
    const viewportHeight = typeof window !== "undefined" ? window.innerHeight : 800;
    const maxLeft = Math.max(4, viewportWidth - 8);
    const left = Math.min(Math.max(4, Math.round(rect.left - 8)), maxLeft);
    const availableWidth = Math.max(0, viewportWidth - left - 8);
    const maxWidth = Math.min(480, availableWidth);
    const minWidth = Math.min(Math.round(rect.width + 16), maxWidth);
    // Anchor strictly above the title (flipping below near the top edge) so the
    // non-interactive chip never visually covers `.topActions` / quick-archive buttons.
    const aboveTop = Math.round(rect.top - chipHeight - 4);
    const rawTop = aboveTop >= 4 ? aboveTop : Math.round(rect.bottom + 4);
    const maxTop = Math.max(4, viewportHeight - chipHeight - 4);
    const top = Math.min(Math.max(4, rawTop), maxTop);
    setExpandedTitleRect({ top, left, minWidth, maxWidth });
  }, [contextMenuOpen, isArchiving, store]);

  useEffect(() => () => clearTitleExpandTimer(), [clearTitleExpandTimer]);

  useEffect(() => {
    if (isArchiving || contextMenuOpen) {
      clearTitleExpandTimer();
      setExpandedTitleRect(null);
    }
  }, [clearTitleExpandTimer, contextMenuOpen, isArchiving, title]);

  useEffect(() => {
    if (!expandedTitleRect) return;
    const dismiss = () => setExpandedTitleRect(null);
    const checkSidebarHidden = () => {
      if (store.get(sidebarCollapsedAtom) && !store.get(sidebarPeekingAtom)) {
        dismiss();
      }
    };
    const unsubCollapsed = store.sub(sidebarCollapsedAtom, checkSidebarHidden);
    const unsubPeeking = store.sub(sidebarPeekingAtom, checkSidebarHidden);
    window.addEventListener("scroll", dismiss, true);
    window.addEventListener("resize", dismiss);
    window.addEventListener("blur", dismiss);
    return () => {
      unsubCollapsed();
      unsubPeeking();
      window.removeEventListener("scroll", dismiss, true);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("blur", dismiss);
    };
  }, [expandedTitleRect, store]);

  const handleClick = () => {
    if (isArchiving) return;
    hideExpandedTitle();
    onClick(session);
  };
  const handleHover = () => {
    if (isArchiving) return;
    onHover?.(session);
  };
  const handleRowMouseLeave = () => {
    hideExpandedTitle();
    onHoverLeave?.();
  };
  const handleTitleMouseEnter = () => {
    if (isArchiving) return;
    clearTitleExpandTimer();
    if (typeof window !== "undefined") {
      const cancelOnScroll = () => clearTitleExpandTimer();
      window.addEventListener("scroll", cancelOnScroll, { capture: true, passive: true });
      titleExpandScrollCleanupRef.current = () => {
        window.removeEventListener("scroll", cancelOnScroll, { capture: true });
      };
    }
    titleExpandTimerRef.current = window.setTimeout(() => {
      titleExpandTimerRef.current = null;
      if (titleExpandScrollCleanupRef.current) {
        titleExpandScrollCleanupRef.current();
        titleExpandScrollCleanupRef.current = null;
      }
      revealExpandedTitleIfTruncated();
    }, TITLE_EXPAND_DWELL_MS);
  };
  const handlePointerDown = () => {
    // Drag-safe read-ahead: never stopPropagation or navigate on pointerDown so
    // @dnd-kit PointerSensor (distance: 6) keeps working untouched.
    hideExpandedTitle();
    if (isArchiving) return;
    if (onPrewarm) onPrewarm(session);
    else onHover?.(session);
  };
  const handleContextMenu = onContextMenu
    ? (event: MouseEvent<HTMLDivElement>) => {
        hideExpandedTitle();
        if (isArchiving) {
          event.preventDefault();
          return;
        }
        onContextMenu(session, event);
      }
    : undefined;

  const renderTopActions = () => (
    <div
      className={r.topActions}
      onMouseEnter={hideExpandedTitle}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      {showQuickUnarchive ? (
        <button
          type="button"
          className={r.actionBtn}
          data-unarchive-action="true"
          aria-label="取消归档"
          title="取消归档"
          disabled={actionsDisabled}
          onClick={(event) => {
            event.stopPropagation();
            onUnarchive?.(session);
          }}
        >
          <ChatUnarchiveIcon size={12} aria-hidden="true" />
        </button>
      ) : showQuickArchive ? (
        <button
          type="button"
          className={r.actionBtn}
          data-archive-action="true"
          aria-label="归档对话"
          title="归档"
          disabled={actionsDisabled}
          onClick={(event) => {
            event.stopPropagation();
            onQuickArchive?.(session);
          }}
        >
          <ChatArchiveIcon size={12} aria-hidden="true" />
        </button>
      ) : null}
      {showMoreMenu ? (
        <button
          type="button"
          className={r.actionBtn}
          data-more-action="true"
          data-state={contextMenuOpen ? "open" : undefined}
          aria-label="更多操作"
          aria-haspopup="menu"
          aria-expanded={contextMenuOpen}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            hideExpandedTitle();
            const rect = event.currentTarget.getBoundingClientRect();
            onOpenMenu?.(session, rect.left, rect.bottom + 4, rect.top);
          }}
        >
          <ChatMoreIcon size={12} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );

  const renderProfileTag = (hideOnHover: boolean) =>
    showProfileTag ? (
      <span
        className={r.profileTag}
        data-profile-badge="true"
        data-hide-on-hover={hideOnHover ? "true" : undefined}
        title={profileTitle}
      >
        {profileAvatarAgent ? (
          <span className={r.profileTagAvatar} data-profile-badge-avatar="true" aria-hidden="true">
            <AgentAvatar agent={profileAvatarAgent} size={12} tier="static" state="idle" />
          </span>
        ) : null}
        <span className={r.profileTagText}>{profileLabel}</span>
      </span>
    ) : null;

  const renderBrandSlot = (hideOnHover: boolean) =>
    session.model ? (
      <span
        className={r.brandSlot}
        data-model-badge="true"
        data-brand-kind={isBrandIconOnly ? "icon" : "badge"}
        data-moa-badge={isMoa ? "true" : undefined}
        data-hide-on-hover={hideOnHover ? "true" : undefined}
        title={modelBadgeTitle}
      >
        {isMoa ? (
          <span className={r.brandFallbackBadge} data-moa="true">
            <DocTreeIcon size={12} className={r.moaBadgeIcon} aria-hidden="true" />
            <span>{modelFallbackLabel}</span>
          </span>
        ) : modelBrand !== "unknown" ? (
          <ModelBrandIcon model={session.model} size={12} aria-hidden="true" />
        ) : (
          <span className={r.brandFallbackBadge}>{modelFallbackLabel}</span>
        )}
      </span>
    ) : null;

  const renderUndoTray = () => {
    if (!pendingArchive) return null;
    const isCollapsing = pendingArchive.phase === "collapsing";
    const trayStyle = {
      "--archive-countdown-ms": `${pendingArchive.durationMs}ms`,
    } as CSSProperties;

    return (
      <div
        className={r.undoTray}
        style={trayStyle}
        data-archive-undo-tray="true"
        data-archive-session-id={session.id}
        data-archive-phase={pendingArchive.phase}
        data-display-mode={displayMode}
        role="status"
        aria-live="polite"
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
      >
        <span
          className={r.undoProgressFill}
          data-paused={isCollapsing ? "true" : undefined}
          aria-hidden="true"
        />
        <span
          className={r.undoProgressBar}
          data-paused={isCollapsing ? "true" : undefined}
          aria-hidden="true"
        />
        <div className={r.undoContent}>
          <div className={r.undoLeft}>
            <SysSuccessIcon size={12} className={r.undoIcon} aria-hidden="true" />
            {displayMode === "compact" ? (
              <div className={r.undoStatusLine}>
                <span className={r.undoLabel}>即将归档</span>
                {!isCollapsing ? (
                  <>
                    <span className={r.undoSep} aria-hidden="true">
                      ·
                    </span>
                    <span className={r.undoCountdown} data-archive-countdown="true">
                      {pendingArchive.remainingSec}s
                    </span>
                  </>
                ) : null}
              </div>
            ) : (
              <div className={r.undoTextStack}>
                <div className={r.undoStatusLine}>
                  <span className={r.undoLabel}>即将归档</span>
                  {!isCollapsing ? (
                    <>
                      <span className={r.undoSep} aria-hidden="true">
                        ·
                      </span>
                      <span className={r.undoCountdown} data-archive-countdown="true">
                        {pendingArchive.remainingSec}s
                      </span>
                    </>
                  ) : null}
                </div>
                <span className={r.undoTitle} title={title}>
                  {title}
                </span>
              </div>
            )}
          </div>
          <button
            type="button"
            className={r.undoBtn}
            data-archive-undo-btn="true"
            aria-label={`撤销归档「${title}」`}
            disabled={isCollapsing}
            onClick={(event) => {
              event.stopPropagation();
              onCancelArchive?.(session);
            }}
          >
            <span className={r.undoBtnText}>撤销</span>
          </button>
        </div>
      </div>
    );
  };

  const rowNode =
    displayMode === "compact" ? (
      <div
        ref={rowRef}
        className={r.row}
        data-display-mode="compact"
        data-active={active ? "true" : undefined}
        data-visual-status={visualState.status}
        data-semantic-status={semanticStatus.kind}
        data-menu-open={contextMenuOpen ? "true" : undefined}
        data-session-id={session.id}
        data-bot-session={botAgent ? "true" : undefined}
        data-agent-name={botAgent?.name}
        role="button"
        tabIndex={isArchiving ? -1 : 0}
        aria-label={title}
        onClick={handleClick}
        onPointerDown={handlePointerDown}
        onContextMenu={handleContextMenu}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            handleClick();
          }
        }}
        onMouseEnter={handleHover}
        onMouseLeave={handleRowMouseLeave}
        onFocus={handleHover}
        onBlur={hideExpandedTitle}
      >
        <div className={r.compactLine}>
          <WorkbenchSessionStatusIcon
            kind={semanticStatus.kind}
            tooltip={semanticStatus.tooltip}
          />
          {botAgent ? (
            <span className={r.botAvatarSlotCompact} aria-hidden="true">
              <AgentAvatar
                agent={botAgent}
                size={16}
                tier="subtle"
                state={botBlobState}
                trackRef={rowRef}
              />
            </span>
          ) : (
            <SessionPlatformOriginIndicator session={session} showLocalIcon={false} />
          )}
          <span
            ref={titleRef}
            className={r.title}
            title={expandedTitleRect ? undefined : title}
            onMouseEnter={handleTitleMouseEnter}
            onMouseLeave={hideExpandedTitle}
          >
            {title}
          </span>
          {unread && !active ? <SessionUnreadDot /> : null}
          {folderName && groupedUnderFolder ? (
            <span className={r.srOnly}>{folderName}</span>
          ) : null}
          <div className={r.compactRight}>
            <SessionRosterBadge badge={subagentBadge} hideOnHover={hasTopActions} />
            {botAgent ? (
              <span
                className={r.botTag}
                data-bot-badge="true"
                data-hide-on-hover={hasTopActions ? "true" : undefined}
                title={`智能体常驻对话（@${botAgent.handle}）`}
              >
                <span className={r.botTagText}>常驻</span>
              </span>
            ) : (
              renderProfileTag(hasTopActions)
            )}
            {renderBrandSlot(hasTopActions)}
            {hasTopActions ? renderTopActions() : null}
          </div>
        </div>
      </div>
    ) : (
      <div
        ref={rowRef}
        className={r.row}
        data-display-mode="standard"
        data-active={active ? "true" : undefined}
        data-visual-status={visualState.status}
        data-semantic-status={semanticStatus.kind}
        data-menu-open={contextMenuOpen ? "true" : undefined}
        data-session-id={session.id}
        data-bot-session={botAgent ? "true" : undefined}
        data-agent-name={botAgent?.name}
        role="button"
        tabIndex={isArchiving ? -1 : 0}
        aria-label={title}
        onClick={handleClick}
        onPointerDown={handlePointerDown}
        onContextMenu={handleContextMenu}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            handleClick();
          }
        }}
        onMouseEnter={handleHover}
        onMouseLeave={handleRowMouseLeave}
        onFocus={handleHover}
        onBlur={hideExpandedTitle}
      >
        {/* Row 1: Left-aligned title + platform/mobile badge + unread dot / 1-click archive button (hover) */}
        <div className={r.topLine}>
          {botAgent ? (
            <span className={r.botAvatarSlot} aria-hidden="true">
              <AgentAvatar
                agent={botAgent}
                size={20}
                tier="subtle"
                state={botBlobState}
                trackRef={rowRef}
              />
            </span>
          ) : (
            <SessionPlatformOriginIndicator session={session} showLocalIcon />
          )}
          <span
            ref={titleRef}
            className={r.title}
            title={expandedTitleRect ? undefined : title}
            onMouseEnter={handleTitleMouseEnter}
            onMouseLeave={hideExpandedTitle}
          >
            {title}
          </span>
          {unread && !active ? <SessionUnreadDot /> : null}

          {hasRestTopMeta ? (
            <span
              className={r.topRestMeta}
              data-hide-on-hover={hasTopActions ? "true" : undefined}
            >
              {hasVisibleFolder ? (
                <span className={r.projectTag} title={folderName}>
                  {folderName}
                </span>
              ) : null}
              {botAgent ? (
                <span
                  className={r.botTag}
                  data-bot-badge="true"
                  title={`智能体常驻对话（@${botAgent.handle}）`}
                >
                  <span className={r.botTagText}>常驻</span>
                </span>
              ) : null}
            </span>
          ) : null}

          {folderName && groupedUnderFolder ? (
            <span className={r.srOnly}>{folderName}</span>
          ) : null}

          {hasTopActions ? renderTopActions() : null}
        </div>

        {/* Row 2: Non-clickable semantic status icon + summary + non-default profile badge + model icon */}
        <div className={r.bottomLine}>
          <div className={r.bottomLeft}>
            <WorkbenchSessionStatusIcon
              kind={semanticStatus.kind}
              tooltip={semanticStatus.tooltip}
            />
            <span
              className={r.summaryText}
              data-status-tone={visualState.status}
              data-row-summary="true"
            >
              {summary}
            </span>
          </div>

          <div className={r.bottomRight}>
            {renderProfileTag(false)}
            <SessionRosterBadge badge={subagentBadge} />
            {renderBrandSlot(false)}
          </div>
        </div>
      </div>
    );

  return (
    <div
      className={r.rowCollapseWrap}
      data-archive-phase={pendingArchive?.phase ?? undefined}
    >
      <div className={r.rowCollapseInner}>
        <div className={r.rowSlot}>
          <div
            className={r.rowSlide}
            data-archived-slide={isArchiving ? "true" : undefined}
            aria-hidden={isArchiving || undefined}
            inert={isArchiving ? true : undefined}
          >
            {rowNode}
          </div>
          {renderUndoTray()}
        </div>
      </div>
      {expandedTitleRect && typeof document !== "undefined"
        ? createPortal(
            <span
              className={r.titleExpandChip}
              data-testid="session-title-expand-chip"
              data-session-id={session.id}
              data-active={active ? "true" : undefined}
              aria-hidden="true"
              style={{
                top: `${expandedTitleRect.top}px`,
                left: `${expandedTitleRect.left}px`,
                minWidth: `${expandedTitleRect.minWidth}px`,
                maxWidth: `${expandedTitleRect.maxWidth}px`,
              }}
            >
              {title}
            </span>,
            document.body,
          )
        : null}
    </div>
  );
}

function areVisualStatesEqual(a: SessionVisualState, b: SessionVisualState): boolean {
  return (
    a === b ||
    (a.status === b.status &&
      a.pendingHumanCount === b.pendingHumanCount &&
      a.pendingApprovalCount === b.pendingApprovalCount &&
      a.waitingTaskCount === b.waitingTaskCount &&
      a.waitingKind === b.waitingKind &&
      a.interrupted === b.interrupted)
  );
}

function arePendingArchivesEqual(
  a: PendingArchiveEntry | null | undefined,
  b: PendingArchiveEntry | null | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.sessionId === b.sessionId &&
    a.startedAt === b.startedAt &&
    a.durationMs === b.durationMs &&
    a.phase === b.phase &&
    a.remainingSec === b.remainingSec
  );
}

function areRosterBadgesEqual(
  a: SessionRosterBadgeData | null | undefined,
  b: SessionRosterBadgeData | null | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.tone === b.tone && a.label === b.label && a.title === b.title;
}

function areWorkbenchSessionRowPropsEqual(
  prev: WorkbenchSessionRowProps,
  next: WorkbenchSessionRowProps,
): boolean {
  return (
    prev.session === next.session &&
    areVisualStatesEqual(prev.visualState, next.visualState) &&
    areRosterBadgesEqual(prev.subagentBadge, next.subagentBadge) &&
    prev.active === next.active &&
    prev.summary === next.summary &&
    prev.displayMode === next.displayMode &&
    prev.folderName === next.folderName &&
    prev.groupedUnderFolder === next.groupedUnderFolder &&
    prev.profileLabel === next.profileLabel &&
    prev.profileSlug === next.profileSlug &&
    prev.profileAvatarAgent?.name === next.profileAvatarAgent?.name &&
    prev.profileAvatarAgent?.label === next.profileAvatarAgent?.label &&
    prev.profileAvatarAgent?.hasAvatar === next.profileAvatarAgent?.hasAvatar &&
    prev.profileAvatarAgent?.blob === next.profileAvatarAgent?.blob &&
    prev.profileAvatarAgent?.avatarDataUrl === next.profileAvatarAgent?.avatarDataUrl &&
    prev.botAgent === next.botAgent &&
    prev.pinned === next.pinned &&
    prev.unread === next.unread &&
    prev.allowQuickArchive === next.allowQuickArchive &&
    prev.actionsDisabled === next.actionsDisabled &&
    prev.contextMenuOpen === next.contextMenuOpen &&
    arePendingArchivesEqual(prev.pendingArchive, next.pendingArchive) &&
    prev.moaPresetNames === next.moaPresetNames &&
    prev.onClick === next.onClick &&
    prev.onHover === next.onHover &&
    prev.onHoverLeave === next.onHoverLeave &&
    prev.onPrewarm === next.onPrewarm &&
    prev.onContextMenu === next.onContextMenu &&
    prev.onOpenMenu === next.onOpenMenu &&
    prev.onQuickArchive === next.onQuickArchive &&
    prev.onCancelArchive === next.onCancelArchive &&
    prev.onUnarchive === next.onUnarchive
  );
}

export const WorkbenchSessionRow = memo(
  WorkbenchSessionRowInner,
  areWorkbenchSessionRowPropsEqual,
);
WorkbenchSessionRow.displayName = "WorkbenchSessionRow";
