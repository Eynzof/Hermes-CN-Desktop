import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type TransitionEvent as ReactTransitionEvent,
  type WheelEvent,
} from "react";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import {
  ChatCollapseIcon,
  ChatExpandIcon,
  ChatPreviewRailIcon,
  ChatSearchIcon,
} from "@hermes/icons";
import {
  normalizePreviewPanel,
  UNSAVED_DISCARD_CONFIRM,
  type PreviewPanel,
} from "@/lib/preview-rail";
import {
  EMPTY_PREVIEW_RAIL_SELECTION,
  previewEditorDirtyAtom,
  previewRailDismissedSessionsAtom,
  previewRailSelectionMapAtom,
  type PreviewRailSelection,
} from "@/stores/preview-rail";
import { resolvePersistentSessionId } from "@/lib/session-map";
import { useConfirm } from "@/lib/use-confirm";
import type { CliDelegationEntry } from "@/stores/cli-delegations";
import type { SubagentProgress } from "@/stores/subagents";
import { WebPreviewTab } from "./web-preview-tab";
import { FilePreviewTab } from "./file-preview-tab";
import { ReviewTab } from "./review-tab";
import { TraceTab } from "./trace-tab";
import type { PreviewRailTraceTabProps } from "./trace-context";
import type { PreviewRailReviewTabProps } from "@/hooks/use-detail-review";
import { ArtifactsTab } from "./artifacts-tab";
import { TerminalTab } from "./terminal-tab";
import { FindTab, type FindTabProps } from "./find-tab";
import { SubagentPanelContent } from "../subagent-panel";
import type { SessionSwarmModeController } from "../use-session-swarm-mode";
import {
  createInitialRailMotionState,
  prefersReducedMotion,
  RAIL_MOVE_FALLBACK_BUFFER_MS,
  railMoveDurationMs,
  reduceRailMotionState,
  settleRailMotionState,
} from "./preview-rail-motion";
import {
  PanelResizeHandle,
  PREVIEW_RAIL_WIDTH_STORAGE_KEY,
  usePanelWidth,
} from "../panel-resize";
import {
  resolveRightPanelLayout,
  RIGHT_PANEL_MAX_WIDTH,
  RIGHT_PANEL_MIN_WIDTH,
  useRightPanelLayout,
  type RightPanelOverlayState,
} from "../use-right-panel-layout";
import { detectHostOS, runtime } from "@/lib/runtime";
import {
  hasBlockingOverlay,
  isEditableTarget,
  registerGlobalShortcut,
} from "@/lib/shortcut-registry";
import shellStyles from "./preview-rail-shell.module.css";
import s from "./preview-rail.module.css";

export interface PreviewRailSubagentTabProps {
  gatewaySessionId?: string;
  ownerProfile?: string | null;
  subagents: SubagentProgress[];
  cliDelegations: CliDelegationEntry[];
  activeCount: number;
  onClearFinished?: () => void;
  swarmMode?: SessionSwarmModeController;
  onOpenSubagentDetail?: (subagentId: string) => void;
}

interface PreviewRailProps {
  /** Resolved session id; scopes the per-session selection. */
  sessionId: string;
  /** Session workspace root for file reads (may be empty). */
  workspaceRoot: string;
  /** Whether the right rail is logically open. Defaults to `Boolean(active)`. */
  open?: boolean;
  /** Snap immediately to 0px closed when dismissed by a mutually exclusive right pane. */
  instantClose?: boolean;
  active: PreviewPanel | null;
  onSelect: (panel: PreviewPanel) => void;
  /** @deprecated Panel closing is handled by the chat header toggle button. */
  onClose?: () => void;
  /** Reports overlay layout state so header & drilldown coordinate with right overlay. */
  onOverlayStateChange?: (state: RightPanelOverlayState) => void;
  /** Embedded 改动（Git）tab data & handlers. */
  reviewTab?: PreviewRailReviewTabProps;
  /** Embedded 轨迹 / 进程日志 tab data & handlers. */
  traceTab?: PreviewRailTraceTabProps;
  /** Embedded 子 Agent tab data & handlers. */
  subagentTab?: PreviewRailSubagentTabProps;
  /** Embedded 查找 tab state & handlers. */
  findTab?: FindTabProps;
}

const DEFAULT_RAIL_WIDTH = 480;
const WIDE_RAIL_TARGET = RIGHT_PANEL_MAX_WIDTH;
const MIN_CLAMPED_RAIL_WIDTH = RIGHT_PANEL_MIN_WIDTH;

export function clampRailWidth(desiredWidth: number, hostWidth?: number): number {
  if (typeof hostWidth !== "number" || !Number.isFinite(hostWidth) || hostWidth <= 0) {
    return desiredWidth;
  }
  const layout = resolveRightPanelLayout({
    hostWidth,
    preferredWidth: desiredWidth,
    fallbackWidth: DEFAULT_RAIL_WIDTH,
    minPanelWidth: MIN_CLAMPED_RAIL_WIDTH,
    maxPanelWidth: WIDE_RAIL_TARGET,
  });
  return layout.renderedWidth;
}

export function safeWideRailWidth(hostWidth?: number): number {
  const effectiveHost =
    typeof hostWidth === "number" && Number.isFinite(hostWidth) && hostWidth > 0
      ? hostWidth
      : typeof window !== "undefined"
        ? window.innerWidth
        : WIDE_RAIL_TARGET;
  return resolveRightPanelLayout({
    hostWidth: effectiveHost,
    isWide: true,
    fallbackWidth: DEFAULT_RAIL_WIDTH,
    minPanelWidth: MIN_CLAMPED_RAIL_WIDTH,
    maxPanelWidth: WIDE_RAIL_TARGET,
    wideTargetWidth: WIDE_RAIL_TARGET,
  }).renderedWidth;
}

const TABS: Array<{
  key: PreviewPanel;
  label: string;
  icon?: typeof ChatSearchIcon;
  iconOnly?: boolean;
  hidden?: boolean;
}> = [
  // 网页预览暂时隐藏（用处不大）。保留代码与 WebPreviewTab，方便后续按需重启用。
  { key: "web", label: "网页", hidden: true },
  { key: "files", label: "文件" },
  { key: "review", label: "改动" },
  { key: "logs", label: "轨迹" },
  { key: "artifacts", label: "产物" },
  { key: "terminal", label: "终端" },
  { key: "subagents", label: "子 Agent" },
  { key: "find", label: "查找", icon: ChatSearchIcon, iconOnly: true },
];

export function PreviewRail({
  sessionId,
  workspaceRoot,
  open,
  instantClose = false,
  active,
  onSelect,
  onClose,
  onOverlayStateChange,
  reviewTab,
  traceTab,
  subagentTab,
  findTab,
}: PreviewRailProps) {
  const normalizedActive = active ? normalizePreviewPanel(active) : null;
  const isOpen = open ?? Boolean(normalizedActive);
  const editorDirty = useAtomValue(previewEditorDirtyAtom);
  const remote = runtime.isRemote();
  const isMac = detectHostOS() === "macos";
  const { confirm } = useConfirm();
  const tabsRef = useRef<HTMLDivElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLElement>(null);

  const setDismissedSessions = useSetAtom(previewRailDismissedSessionsAtom);
  const [isWide, setIsWide] = useState(false);
  const {
    preferredWidth,
    resizing,
    onResizeStart,
  } = usePanelWidth(
    DEFAULT_RAIL_WIDTH,
    MIN_CLAMPED_RAIL_WIDTH,
    WIDE_RAIL_TARGET,
    { storageKey: PREVIEW_RAIL_WIDTH_STORAGE_KEY, storedMax: WIDE_RAIL_TARGET },
  );

  // Measure host and resolve Split vs Overlay (721px Monoid threshold) with lossless preference.
  const layout = useRightPanelLayout({
    containerRef: shellRef,
    open: isOpen,
    variantResetKey: sessionId,
    onAutoDismiss: onClose,
    preferredWidth,
    isWide,
    variant: normalizedActive === "artifacts" ? "artifacts" : "default",
    fallbackWidth: DEFAULT_RAIL_WIDTH,
    minPanelWidth: MIN_CLAMPED_RAIL_WIDTH,
    maxPanelWidth: WIDE_RAIL_TARGET,
    wideTargetWidth: WIDE_RAIL_TARGET,
  });
  const targetWidth = layout.renderedWidth;

  useEffect(() => {
    onOverlayStateChange?.({
      open: isOpen,
      isOverlay: isOpen && layout.isOverlay,
      renderedWidth: layout.renderedWidth,
      hostWidth: layout.hostWidth,
    });
  }, [isOpen, layout.hostWidth, layout.isOverlay, layout.renderedWidth, onOverlayStateChange]);

  useEffect(
    () => () => {
      onOverlayStateChange?.({
        open: false,
        isOverlay: false,
        renderedWidth: 0,
        hostWidth: undefined,
      });
    },
    [onOverlayStateChange],
  );

  // Record per-session manual collapse (open: true -> false within the same session)
  // so artifact auto-open never steals focus again in this session.
  const prevOpenStateRef = useRef<{ sessionId: string; open: boolean }>({
    sessionId,
    open: isOpen,
  });
  useEffect(() => {
    const prev = prevOpenStateRef.current;
    if (prev.sessionId === sessionId && prev.open && !isOpen) {
      const persistentId = resolvePersistentSessionId(sessionId);
      setDismissedSessions((map) => {
        const next = { ...map, [sessionId]: true };
        if (persistentId) next[persistentId] = true;
        return next;
      });
    }
    prevOpenStateRef.current = { sessionId, open: isOpen };
  }, [isOpen, sessionId, setDismissedSessions]);

  const [motionState, setMotionState] = useState(() =>
    createInitialRailMotionState({
      sessionId,
      open: isOpen,
      active: normalizedActive,
      targetWidth,
    }),
  );

  const nextMotionState = reduceRailMotionState(motionState, {
    sessionId,
    open: isOpen,
    active: normalizedActive,
    targetWidth,
    reducedMotion: prefersReducedMotion(),
    instantClose,
  });
  if (nextMotionState !== motionState) {
    setMotionState(nextMotionState);
    if (motionState.sessionId !== sessionId && !isOpen && isWide) {
      setIsWide(false);
    }
  }
  const activeMotion = nextMotionState;
  const displayPanel = activeMotion.displayedPanel
    ? normalizePreviewPanel(activeMotion.displayedPanel)
    : null;
  const isMounted = activeMotion.phase !== "closed" && displayPanel !== null;
  const localOnlyPanel =
    displayPanel === "files" || displayPanel === "review" || displayPanel === "terminal";

  const setActive = async (panel: PreviewPanel) => {
    if (!activeMotion.open || !displayPanel || panel === displayPanel) return;
    // Leaving 文件 unmounts FilePreviewTab and drops any unsaved draft —
    // confirm first instead of losing it silently.
    if (displayPanel === "files" && editorDirty) {
      const confirmed = await confirm({
        title: "放弃未保存的修改",
        body: UNSAVED_DISCARD_CONFIRM,
        confirmLabel: "放弃修改",
        danger: true,
      });
      if (!confirmed) return;
    }
    onSelect(panel);
  };
  const [selectionMap, setSelectionMap] = useAtom(previewRailSelectionMapAtom);
  const selection = selectionMap[sessionId] ?? EMPTY_PREVIEW_RAIL_SELECTION;
  const patchSelection = (patch: Partial<PreviewRailSelection>) => {
    setSelectionMap((map) => ({
      ...map,
      [sessionId]: { ...(map[sessionId] ?? EMPTY_PREVIEW_RAIL_SELECTION), ...patch },
    }));
  };

  useEffect(() => {
    if (!isMounted) return;
    const activeTab = tabsRef.current?.querySelector<HTMLElement>('[data-active="true"]');
    if (activeTab && typeof activeTab.scrollIntoView === "function") {
      activeTab.scrollIntoView({ inline: "nearest", block: "nearest" });
    }
  }, [displayPanel, isMounted]);

  const handleTabsWheel = (event: WheelEvent<HTMLDivElement>) => {
    const el = tabsRef.current;
    if (!el || el.scrollWidth <= el.clientWidth) return;
    if (Math.abs(event.deltaY) > Math.abs(event.deltaX) && event.deltaY !== 0) {
      el.scrollLeft += event.deltaY;
    }
  };

  useEffect(() => {
    if (!isOpen || !onClose) return;
    return registerGlobalShortcut({
      id: "preview-rail.escape",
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
  }, [isOpen, layout.isOverlay, onClose]);

  // Safety fallback when transitionend is suppressed (background tab, jsdom, or zero-delta).
  useEffect(() => {
    if (activeMotion.phase !== "opening" && activeMotion.phase !== "closing") return;
    const timer = window.setTimeout(() => {
      setMotionState((current) => settleRailMotionState(current));
    }, activeMotion.durationMs + RAIL_MOVE_FALLBACK_BUFFER_MS);
    return () => window.clearTimeout(timer);
  }, [activeMotion.phase, activeMotion.durationMs, activeMotion.sessionId]);

  // Re-enable transitions after a cross-session snap has committed and painted.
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

  const handleShellTransitionEnd = useCallback(
    (event: ReactTransitionEvent<HTMLDivElement>) => {
      if (event.target !== shellRef.current || event.propertyName !== "width") return;
      setMotionState((current) => settleRailMotionState(current));
    },
    [],
  );

  const handleWideToggle = useCallback(() => {
    if (!layout.canToggleWide) return;
    const nextWide = !isWide;
    const nextLayout = resolveRightPanelLayout({
      hostWidth: layout.hostWidth,
      preferredWidth,
      isWide: nextWide,
      variant: layout.effectiveVariant,
      fallbackWidth: DEFAULT_RAIL_WIDTH,
      minPanelWidth: MIN_CLAMPED_RAIL_WIDTH,
      maxPanelWidth: WIDE_RAIL_TARGET,
      wideTargetWidth: WIDE_RAIL_TARGET,
    });
    const durationMs = railMoveDurationMs(Math.abs(nextLayout.renderedWidth - targetWidth));
    setIsWide(nextWide);
    setMotionState((current) => ({ ...current, durationMs }));
  }, [isWide, layout.canToggleWide, layout.effectiveVariant, layout.hostWidth, preferredWidth, targetWidth]);

  const handleResizePointerDown = useCallback(
    (event: ReactPointerEvent) => {
      if (!layout.resizable) return;
      if (isWide) setIsWide(false);
      setMotionState((current) =>
        current.phase === "opening" ? settleRailMotionState(current) : current,
      );
      onResizeStart(event, targetWidth, layout.maxSplitWidth);
    },
    [isWide, layout.maxSplitWidth, layout.resizable, onResizeStart, targetWidth],
  );

  const innerWidth = activeMotion.lockedWidth ?? targetWidth;
  const shellWidth = activeMotion.open ? targetWidth : 0;
  const shellSnap = activeMotion.snap || layout.snap;
  const shellStyle = {
    width: shellWidth,
    flexBasis: layout.isOverlay ? 0 : shellWidth,
    "--h-rail-move-duration": `${activeMotion.durationMs}ms`,
  } as CSSProperties;
  const subagentActive = subagentTab?.activeCount ?? 0;

  return (
    <div
      ref={shellRef}
      className={shellStyles.shell}
      data-testid="preview-rail-shell"
      data-state={activeMotion.phase}
      data-overlay={layout.isOverlay ? "true" : undefined}
      data-resizing={resizing ? "true" : undefined}
      data-snap={shellSnap ? "true" : undefined}
      aria-hidden={!activeMotion.open ? "true" : undefined}
      inert={!activeMotion.open || undefined}
      style={shellStyle}
      onTransitionEnd={handleShellTransitionEnd}
    >
      {isMounted && displayPanel ? (
        <aside
          ref={panelRef}
          className={`${s.panel} ${shellStyles.inner}`}
          aria-label="预览面板"
          data-wide={!layout.isOverlay && innerWidth >= 700 ? "true" : undefined}
          data-compact={innerWidth < 420 ? "true" : undefined}
          data-overlay={layout.isOverlay ? "true" : undefined}
          data-resizing={resizing ? "true" : undefined}
          style={{ width: innerWidth }}
        >
          {activeMotion.open && layout.resizable ? (
            <PanelResizeHandle
              ariaLabel="调整预览面板宽度"
              resizing={resizing}
              onPointerDown={handleResizePointerDown}
            />
          ) : null}
          <header className={s.header}>
            <div
              ref={tabsRef}
              className={s.tabs}
              role="tablist"
              data-no-floating-scrollbar=""
              onWheel={handleTabsWheel}
            >
              {TABS.filter((tab) => !tab.hidden).map(({ key, label, icon: Icon, iconOnly }) => {
                const isLocalDisabled =
                  remote && (key === "files" || key === "review" || key === "terminal");
                const tabTitle = isLocalDisabled
                  ? key === "terminal"
                    ? "连接远程 Hermes 时无法使用本机终端"
                    : key === "review"
                      ? "连接远程 Hermes 时无法使用本机改动"
                      : "连接远程 Hermes 时无法使用本机文件"
                  : key === "find"
                    ? isMac
                      ? "查找当前会话（⌘F）"
                      : "查找当前会话（Ctrl+F）"
                    : key === "subagents" && subagentActive > 0
                      ? `子 Agent（${subagentActive} 个运行中）`
                      : undefined;
                return (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={displayPanel === key}
                    aria-label={iconOnly ? label : undefined}
                    className={iconOnly ? s.tabIconOnly : s.tab}
                    data-active={displayPanel === key ? "true" : undefined}
                    data-icon-only={iconOnly ? "true" : undefined}
                    disabled={isLocalDisabled}
                    title={tabTitle}
                    onClick={() => void setActive(key)}
                  >
                    {iconOnly && Icon ? <Icon size={12} aria-hidden /> : null}
                    {iconOnly ? null : label}
                    {key === "files" && editorDirty ? (
                      <span
                        className={s.tabDirtyDot}
                        aria-label="有未保存的修改"
                        title="有未保存的修改"
                      />
                    ) : null}
                    {key === "subagents" && subagentActive > 0 ? (
                      <span
                        className={s.tabCountBadge}
                        aria-hidden="true"
                        data-testid="preview-rail-subagent-badge"
                      >
                        {subagentActive}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
            {layout.canToggleWide || (layout.isOverlay && onClose) ? (
              <div className={s.headerActions}>
                {layout.canToggleWide ? (
                  <button
                    className={isWide ? s.wideToggle : s.wideIconBtn}
                    type="button"
                    aria-label={isWide ? "收起宽屏" : "宽屏展开"}
                    aria-pressed={isWide}
                    title={isWide ? "收起宽屏" : "宽屏展开"}
                    data-testid="preview-rail-wide-toggle"
                    onClick={handleWideToggle}
                  >
                    {isWide ? (
                      <>
                        <ChatCollapseIcon size={12} aria-hidden />
                        <span>收起宽屏</span>
                      </>
                    ) : (
                      <ChatExpandIcon size={16} aria-hidden />
                    )}
                  </button>
                ) : null}
                {layout.isOverlay && onClose ? (
                  <button
                    className={shellStyles.overlayCloseBtn}
                    type="button"
                    aria-label="收起侧栏"
                    title="收起侧栏 (Esc)"
                    data-testid="preview-rail-overlay-close"
                    onClick={onClose}
                  >
                    <ChatPreviewRailIcon size={20} aria-hidden="true" />
                  </button>
                ) : null}
              </div>
            ) : null}
          </header>

          <div className={s.body}>
            {remote && localOnlyPanel ? (
              <div className={s.notice}>
                {displayPanel === "terminal"
                  ? "连接远程 Hermes 时，不会打开这台电脑上的本机终端。"
                  : displayPanel === "review"
                    ? "连接远程 Hermes 时，不会读取或操作这台电脑上的本机 Git 改动。"
                    : "连接远程 Hermes 时，不会读取或操作这台电脑上的本机文件。"}
              </div>
            ) : null}
            {!localOnlyPanel && displayPanel === "web" ? (
              <WebPreviewTab
                url={selection.webUrl}
                onUrlChange={(url) => patchSelection({ webUrl: url })}
              />
            ) : null}
            {!remote && displayPanel === "files" ? (
              <FilePreviewTab
                workspaceRoot={workspaceRoot}
                filePath={selection.filePath}
                onSelectFile={(path) => patchSelection({ filePath: path })}
              />
            ) : null}
            {!remote && displayPanel === "review" ? (
              <ReviewTab
                sessionId={sessionId}
                workspaceRoot={workspaceRoot}
                active={displayPanel === "review"}
                {...reviewTab}
              />
            ) : null}
            {!remote && displayPanel === "terminal" ? (
              <TerminalTab workspaceRoot={workspaceRoot} />
            ) : null}
            {displayPanel === "logs" ? (
              <TraceTab
                sessionId={sessionId}
                {...traceTab}
                isWide={innerWidth >= 700}
                onOpenSubagents={() => void setActive("subagents")}
              />
            ) : null}
            {displayPanel === "artifacts" ? <ArtifactsTab sessionId={sessionId} /> : null}
            {displayPanel === "subagents" ? (
              <SubagentPanelContent
                sessionId={subagentTab?.gatewaySessionId}
                ownerProfile={subagentTab?.ownerProfile}
                subagents={subagentTab?.subagents ?? []}
                cliDelegations={subagentTab?.cliDelegations ?? []}
                onClearFinished={subagentTab?.onClearFinished}
                swarmMode={subagentTab?.swarmMode}
                onOpenSubagentDetail={subagentTab?.onOpenSubagentDetail}
              />
            ) : null}
            {displayPanel === "find" && findTab ? <FindTab {...findTab} /> : null}
          </div>
        </aside>
      ) : null}
    </div>
  );
}
