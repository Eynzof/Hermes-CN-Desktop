import { lazy, Suspense, useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type WheelEvent } from "react";
import { useAtom, useAtomValue } from "jotai";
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
  UNSAVED_DISCARD_CONFIRM,
  type PreviewPanel,
} from "@/lib/preview-rail";
import {
  EMPTY_PREVIEW_RAIL_SELECTION,
  previewEditorDirtyAtom,
  previewRailSelectionMapAtom,
  type PreviewRailSelection,
} from "@/stores/preview-rail";
import { useConfirm } from "@/lib/use-confirm";
import type { CliDelegationEntry } from "@/stores/cli-delegations";
import type { SubagentProgress } from "@/stores/subagents";
import { WebPreviewTab } from "./web-preview-tab";
import { FilePreviewTab } from "./file-preview-tab";
import { ReviewTab } from "./review-tab";
import { TraceTab } from "./trace-tab";
import type { PreviewRailTraceTabProps } from "./trace-context";
import { ArtifactsTab } from "./artifacts-tab";
import { FindTab, type FindTabProps } from "./find-tab";
import { SubagentPanelContent } from "../subagent-panel";

const TerminalTab = lazy(() =>
  import("./terminal-tab").then((m) => ({ default: m.TerminalTab })),
);
import { PanelResizeHandle, usePanelWidth } from "../panel-resize";
import { runtime } from "@/lib/runtime";
import s from "./preview-rail.module.css";

export interface PreviewRailSubagentTabProps {
  gatewaySessionId?: string;
  subagents: SubagentProgress[];
  cliDelegations: CliDelegationEntry[];
  activeCount: number;
  onClearFinished?: () => void;
}

interface PreviewRailProps {
  /** Resolved session id; scopes the per-session selection. */
  sessionId: string;
  /** Session workspace root for file reads (may be empty). */
  workspaceRoot: string;
  active: PreviewPanel;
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

function safeWideRailWidth(hostWidth?: number): number {
  const containerWidth =
    hostWidth && hostWidth > 0
      ? hostWidth
      : typeof window !== "undefined"
        ? window.innerWidth
        : WIDE_RAIL_TARGET;
  const minChatWidth = containerWidth >= 1260 ? 360 : containerWidth >= 1000 ? 300 : 260;
  const maxAllowed = Math.max(DEFAULT_RAIL_WIDTH, containerWidth - minChatWidth);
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
  { key: "review", label: "改动", icon: AiGitReviewIcon },
  { key: "terminal", label: "终端", icon: AiTerminalIcon },
  { key: "logs", label: "轨迹", icon: DocTreeIcon },
  { key: "artifacts", label: "产物", icon: NavArtifactsIcon },
  { key: "subagents", label: "子 Agent", icon: NavAgentIcon },
  { key: "find", label: "查找", icon: ChatSearchIcon, iconOnly: true },
];

export function PreviewRail({
  sessionId,
  workspaceRoot,
  active,
  onSelect,
  traceTab,
  subagentTab,
  findTab,
}: PreviewRailProps) {
  const editorDirty = useAtomValue(previewEditorDirtyAtom);
  const remote = runtime.isRemote();
  const localOnlyPanel = active === "files" || active === "review" || active === "terminal";
  const { confirm } = useConfirm();
  const tabsRef = useRef<HTMLDivElement>(null);

  const setActive = async (panel: PreviewPanel) => {
    if (panel === active) return;
    // Leaving 文件 unmounts FilePreviewTab and drops any unsaved draft —
    // confirm first instead of losing it silently.
    if (active === "files" && editorDirty) {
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
    const activeTab = tabsRef.current?.querySelector<HTMLElement>('[data-active="true"]');
    if (activeTab && typeof activeTab.scrollIntoView === "function") {
      activeTab.scrollIntoView({ inline: "nearest", block: "nearest" });
    }
  }, [active]);

  const handleTabsWheel = (event: WheelEvent<HTMLDivElement>) => {
    const el = tabsRef.current;
    if (!el || el.scrollWidth <= el.clientWidth) return;
    if (Math.abs(event.deltaY) > Math.abs(event.deltaX) && event.deltaY !== 0) {
      el.scrollLeft += event.deltaY;
    }
  };

  const panelRef = useRef<HTMLElement>(null);
  const { width: draggedWidth, resizing, onResizeStart } = usePanelWidth(DEFAULT_RAIL_WIDTH, 360, 840);
  const [isWide, setIsWide] = useState(false);
  const [wideWidth, setWideWidth] = useState(() => safeWideRailWidth());

  useEffect(() => {
    if (!isWide || typeof window === "undefined") return;
    const sync = () => {
      const parentWidth = panelRef.current?.parentElement?.clientWidth;
      setWideWidth(safeWideRailWidth(parentWidth));
    };
    sync();
    window.addEventListener("resize", sync);
    const parent = panelRef.current?.parentElement;
    const ro =
      parent && typeof ResizeObserver !== "undefined" ? new ResizeObserver(sync) : null;
    if (parent && ro) ro.observe(parent);
    return () => {
      window.removeEventListener("resize", sync);
      ro?.disconnect();
    };
  }, [isWide]);

  const handleResizePointerDown = useCallback(
    (event: ReactPointerEvent) => {
      if (isWide) setIsWide(false);
      onResizeStart(event);
    },
    [isWide, onResizeStart],
  );

  const width = isWide ? wideWidth : draggedWidth;
  const subagentActive = subagentTab?.activeCount ?? 0;

  return (
    <aside
      ref={panelRef}
      className={s.panel}
      aria-label="预览面板"
      data-wide={width >= 700 ? "true" : undefined}
      data-resizing={resizing ? "true" : undefined}
      style={{ width, flexBasis: width }}
    >
      <PanelResizeHandle ariaLabel="调整预览面板宽度" resizing={resizing} onPointerDown={handleResizePointerDown} />
      <header className={s.header}>
        <div
          ref={tabsRef}
          className={s.tabs}
          role="tablist"
          onWheel={handleTabsWheel}
        >
          {TABS.filter((tab) => !tab.hidden).map(({ key, label, icon: Icon, iconOnly }) => {
            const isLocalDisabled = remote && (key === "files" || key === "review" || key === "terminal");
            const tabTitle = isLocalDisabled
              ? "连接远程 Hermes 时无法使用本机文件和终端"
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
                aria-selected={active === key}
                aria-label={iconOnly ? label : undefined}
                className={iconOnly ? s.tabIconOnly : s.tab}
                data-active={active === key ? "true" : undefined}
                data-icon-only={iconOnly ? "true" : undefined}
                disabled={isLocalDisabled}
                title={tabTitle}
                onClick={() => void setActive(key)}
              >
                <Icon size={12} aria-hidden />
                {iconOnly ? null : label}
                {key === "files" && editorDirty ? (
                  <span className={s.tabDirtyDot} aria-label="有未保存的修改" title="有未保存的修改" />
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
            onClick={() => setIsWide((current) => !current)}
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
        {remote && localOnlyPanel ? <div className={s.notice}>连接远程 Hermes 时，不会读取或操作这台电脑上的文件、Git 仓库和终端。</div> : null}
        {!localOnlyPanel && active === "web" ? (
          <WebPreviewTab url={selection.webUrl} onUrlChange={(url) => patchSelection({ webUrl: url })} />
        ) : null}
        {!remote && active === "files" ? (
          <FilePreviewTab
            workspaceRoot={workspaceRoot}
            filePath={selection.filePath}
            onSelectFile={(path) => patchSelection({ filePath: path })}
          />
        ) : null}
        {!remote && active === "review" ? (
          <ReviewTab workspaceRoot={workspaceRoot} active={active === "review"} />
        ) : null}
        {!remote && active === "terminal" ? (
          <Suspense fallback={<div className={s.empty}>正在加载终端…</div>}>
            <TerminalTab />
          </Suspense>
        ) : null}
        {active === "logs" ? (
          <TraceTab
            sessionId={sessionId}
            {...traceTab}
            isWide={width >= 700}
            onOpenSubagents={() => void setActive("subagents")}
          />
        ) : null}
        {active === "artifacts" ? <ArtifactsTab sessionId={sessionId} /> : null}
        {active === "subagents" ? (
          <SubagentPanelContent
            sessionId={subagentTab?.gatewaySessionId}
            subagents={subagentTab?.subagents ?? []}
            cliDelegations={subagentTab?.cliDelegations ?? []}
            onClearFinished={subagentTab?.onClearFinished}
          />
        ) : null}
        {active === "find" && findTab ? <FindTab {...findTab} /> : null}
      </div>
    </aside>
  );
}
