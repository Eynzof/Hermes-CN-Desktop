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
  AiGitReviewIcon,
  AiTerminalIcon,
  ChatCollapseIcon,
  ChatExpandIcon,
  ChatSearchIcon,
  DocHtmlIcon,
  DocMarkdownIcon,
  DocTreeIcon,
  NavAgentIcon,
  NavArtifactsIcon,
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
import { sidebarCollapsedAtom } from "@/stores/sidebar-collapse";
import { useConfirm } from "@/lib/use-confirm";
import type { CliDelegationEntry } from "@/stores/cli-delegations";
import type { SubagentProgress } from "@/stores/subagents";
import { WebPreviewTab } from "./web-preview-tab";
import { FilePreviewTab } from "./file-preview-tab";
import { TraceTab } from "./trace-tab";
import type { PreviewRailTraceTabProps } from "./trace-context";
import { ArtifactsTab } from "./artifacts-tab";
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
  DEFAULT_MIN_PANEL_WIDTH,
  PanelResizeHandle,
  PREVIEW_RAIL_WIDTH_STORAGE_KEY,
  usePanelWidth,
} from "../panel-resize";
import { runtime } from "@/lib/runtime";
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
  active: PreviewPanel | null;
  onSelect: (panel: PreviewPanel) => void;
  /** @deprecated Panel closing is handled by the chat header toggle button. */
  onClose?: () => void;
  /** Embedded 轨迹 / 进程日志 tab data & handlers. */
  traceTab?: PreviewRailTraceTabProps;
  /** Embedded 子 Agent tab data & handlers. */
  subagentTab?: PreviewRailSubagentTabProps;
  /** Embedded 查找 tab state & handlers. */
  findTab?: FindTabProps;
}

const DEFAULT_RAIL_WIDTH = 480;
const WIDE_RAIL_TARGET = 920;
const MIN_CHAT_COLUMN_WIDTH = 360;
const MIN_EXPANDED_CHAT_COLUMN_WIDTH = 260;
const WIDE_EXPANDED_THRESHOLD = 1000;
const MIN_CLAMPED_RAIL_WIDTH = DEFAULT_MIN_PANEL_WIDTH;
export const NARROW_RAIL_AUTO_COLLAPSE_SIDEBAR_WIDTH = 1040;

export type RailClampMode = "default" | "expanded";

export function clampRailWidth(
  desiredWidth: number,
  hostWidth?: number,
  mode: RailClampMode = "default",
): number {
  if (typeof hostWidth !== "number" || !Number.isFinite(hostWidth) || hostWidth <= 0) {
    return desiredWidth;
  }
  const minChatWidth =
    mode === "expanded" && hostWidth < WIDE_EXPANDED_THRESHOLD
      ? MIN_EXPANDED_CHAT_COLUMN_WIDTH
      : MIN_CHAT_COLUMN_WIDTH;
  const maxAllowed = Math.max(MIN_CLAMPED_RAIL_WIDTH, hostWidth - minChatWidth);
  return Math.min(desiredWidth, maxAllowed);
}

export function safeWideRailWidth(hostWidth?: number): number {
  if (typeof hostWidth === "number" && Number.isFinite(hostWidth) && hostWidth > 0) {
    return clampRailWidth(WIDE_RAIL_TARGET, hostWidth, "expanded");
  }
  const containerWidth =
    typeof window !== "undefined" ? window.innerWidth : WIDE_RAIL_TARGET;
  const minChatWidth =
    containerWidth >= 1260
      ? MIN_CHAT_COLUMN_WIDTH
      : containerWidth >= WIDE_EXPANDED_THRESHOLD
        ? 300
        : MIN_EXPANDED_CHAT_COLUMN_WIDTH;
  const maxAllowed = Math.max(MIN_CLAMPED_RAIL_WIDTH, containerWidth - minChatWidth);
  return Math.min(WIDE_RAIL_TARGET, maxAllowed);
}

const TABS: Array<{
  key: PreviewPanel;
  label: string;
  icon: typeof DocHtmlIcon;
  iconOnly?: boolean;
  hidden?: boolean;
}> = [
  // 网页预览暂时隐藏（用处不大）。保留代码与 WebPreviewTab，方便后续按需重启用。
  { key: "web", label: "网页", icon: DocHtmlIcon, hidden: true },
  { key: "files", label: "文件", icon: DocMarkdownIcon },
  // 改动（Git Diff）与内嵌终端暂从右侧预览栏隐藏（终端统一走全局 /console）；源文件保留不动。
  { key: "review", label: "改动", icon: AiGitReviewIcon, hidden: true },
  { key: "terminal", label: "终端", icon: AiTerminalIcon, hidden: true },
  { key: "logs", label: "轨迹", icon: DocTreeIcon },
  { key: "artifacts", label: "产物", icon: NavArtifactsIcon },
  { key: "subagents", label: "子 Agent", icon: NavAgentIcon },
  { key: "find", label: "查找", icon: ChatSearchIcon, iconOnly: true },
];

export function PreviewRail({
  sessionId,
  workspaceRoot,
  open,
  active,
  onSelect,
  onClose,
  traceTab,
  subagentTab,
  findTab,
}: PreviewRailProps) {
  const normalizedActive = active ? normalizePreviewPanel(active) : null;
  const isOpen = open ?? Boolean(normalizedActive);
  const editorDirty = useAtomValue(previewEditorDirtyAtom);
  const remote = runtime.isRemote();
  const { confirm } = useConfirm();
  const tabsRef = useRef<HTMLDivElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLElement>(null);

  const setDismissedSessions = useSetAtom(previewRailDismissedSessionsAtom);
  const [sidebarCollapsed, setSidebarCollapsed] = useAtom(sidebarCollapsedAtom);
  const [isWide, setIsWide] = useState(false);
  const [hasUserDragged, setHasUserDragged] = useState(false);
  const [hostWidth, setHostWidth] = useState<number | undefined>(undefined);
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== "undefined" ? window.innerWidth : 0,
  );
  const [wideWidth, setWideWidth] = useState(() => safeWideRailWidth());
  const sidebarCollapsedRef = useRef(sidebarCollapsed);
  sidebarCollapsedRef.current = sidebarCollapsed;
  const prevSidebarCollapsedRef = useRef(sidebarCollapsed);
  const autoCollapsedSidebarRef = useRef(false);
  const prevNarrowGuardRef = useRef<{ open: boolean; narrow: boolean }>({
    open: false,
    narrow: false,
  });
  const maxDragWidth = clampRailWidth(840, hostWidth, "expanded");
  const { width: draggedWidth, resizing, hasPersistedWidth, onResizeStart } = usePanelWidth(
    DEFAULT_RAIL_WIDTH,
    MIN_CLAMPED_RAIL_WIDTH,
    maxDragWidth,
    { storageKey: PREVIEW_RAIL_WIDTH_STORAGE_KEY },
  );
  const clampMode: RailClampMode = isWide || hasUserDragged || hasPersistedWidth ? "expanded" : "default";
  const targetWidth = clampRailWidth(isWide ? wideWidth : draggedWidth, hostWidth, clampMode);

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
  const localOnlyPanel = displayPanel === "files";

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
    if (typeof window === "undefined") return;
    const sync = () => {
      setViewportWidth(window.innerWidth);
      const parentWidth = shellRef.current?.parentElement?.clientWidth;
      if (parentWidth && parentWidth > 0) {
        setHostWidth(parentWidth);
      }
      if (isWide) {
        setWideWidth(safeWideRailWidth(parentWidth));
      }
    };
    sync();
    window.addEventListener("resize", sync);
    const parent = shellRef.current?.parentElement;
    const ro =
      parent && typeof ResizeObserver !== "undefined" ? new ResizeObserver(sync) : null;
    if (parent && ro) ro.observe(parent);
    return () => {
      window.removeEventListener("resize", sync);
      ro?.disconnect();
    };
  }, [isWide]);

  // At <= 1040px viewport width, auto-collapse the left sidebar when opening PreviewRail
  // so the chat column stays >= 360px, and restore it when closed/widened unless overridden.
  useEffect(() => {
    const isNarrowViewport =
      viewportWidth > 0 && viewportWidth <= NARROW_RAIL_AUTO_COLLAPSE_SIDEBAR_WIDTH;
    const prev = prevNarrowGuardRef.current;
    const justEnteredNarrowOpen =
      isOpen && isNarrowViewport && (!prev.open || !prev.narrow);
    prevNarrowGuardRef.current = { open: isOpen, narrow: isNarrowViewport };

    if (justEnteredNarrowOpen) {
      if (!sidebarCollapsedRef.current) {
        autoCollapsedSidebarRef.current = true;
        setSidebarCollapsed(true);
      }
    } else if ((!isOpen || !isNarrowViewport) && autoCollapsedSidebarRef.current) {
      autoCollapsedSidebarRef.current = false;
      setSidebarCollapsed(false);
    }
  }, [isOpen, setSidebarCollapsed, viewportWidth]);

  useEffect(() => {
    if (prevSidebarCollapsedRef.current && !sidebarCollapsed && autoCollapsedSidebarRef.current) {
      autoCollapsedSidebarRef.current = false;
    }
    prevSidebarCollapsedRef.current = sidebarCollapsed;
  }, [sidebarCollapsed]);

  useEffect(
    () => () => {
      if (autoCollapsedSidebarRef.current) {
        autoCollapsedSidebarRef.current = false;
        setSidebarCollapsed(false);
      }
    },
    [setSidebarCollapsed],
  );

  useEffect(() => {
    if (!isOpen || !onClose) return;
    return registerGlobalShortcut({
      id: "preview-rail.escape",
      priority: 10,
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
  }, [isOpen, onClose]);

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
    const nextWide = !isWide;
    const currentHostWidth = shellRef.current?.parentElement?.clientWidth || hostWidth;
    const nextWideWidth = nextWide ? safeWideRailWidth(currentHostWidth) : wideWidth;
    const collapsedWidth = clampRailWidth(
      draggedWidth,
      currentHostWidth,
      hasUserDragged ? "expanded" : "default",
    );
    const nextWidth = nextWide ? nextWideWidth : collapsedWidth;
    const durationMs = railMoveDurationMs(Math.abs(nextWidth - targetWidth));
    if (nextWide) setWideWidth(nextWideWidth);
    setIsWide(nextWide);
    setMotionState((current) => ({ ...current, durationMs }));
  }, [draggedWidth, hasUserDragged, hostWidth, isWide, targetWidth, wideWidth]);

  const handleResizePointerDown = useCallback(
    (event: ReactPointerEvent) => {
      if (isWide) setIsWide(false);
      setHasUserDragged(true);
      setMotionState((current) =>
        current.phase === "opening" ? settleRailMotionState(current) : current,
      );
      onResizeStart(event, targetWidth);
    },
    [isWide, onResizeStart, targetWidth],
  );

  const innerWidth = activeMotion.lockedWidth ?? targetWidth;
  const shellWidth = activeMotion.open ? targetWidth : 0;
  const shellStyle = {
    width: shellWidth,
    flexBasis: shellWidth,
    "--h-rail-move-duration": `${activeMotion.durationMs}ms`,
  } as CSSProperties;
  const subagentActive = subagentTab?.activeCount ?? 0;

  return (
    <div
      ref={shellRef}
      className={shellStyles.shell}
      data-testid="preview-rail-shell"
      data-state={activeMotion.phase}
      data-resizing={resizing ? "true" : undefined}
      data-snap={activeMotion.snap ? "true" : undefined}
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
          data-wide={innerWidth >= 700 ? "true" : undefined}
          data-resizing={resizing ? "true" : undefined}
          style={{ width: innerWidth }}
        >
          {activeMotion.open ? (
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
                const isLocalDisabled = remote && key === "files";
                const tabTitle = isLocalDisabled
                  ? "连接远程 Hermes 时无法使用本机文件"
                  : key === "find"
                    ? "查找当前会话（⌘F）"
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
                    <Icon size={12} aria-hidden />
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
            <div className={s.headerActions}>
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
            </div>
          </header>

          <div className={s.body}>
            {remote && localOnlyPanel ? (
              <div className={s.notice}>
                连接远程 Hermes 时，不会读取或操作这台电脑上的本机文件。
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
