import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useAtom, useAtomValue, useSetAtom, useStore } from "jotai";
import { useLocation, useNavigate } from "react-router-dom";
import {
  AiTerminalIcon,
  ChatCollapseIcon,
  ChatExpandIcon,
  ChatMoreIcon,
  ChatSearchIcon,
  CtrlChevronDownIcon,
  CtrlCloseIcon,
  CtrlPlusIcon,
  DocListIcon,
  NavExternalIcon,
} from "@hermes/icons";
import { useActiveProfileName } from "@/hooks/use-profiles";
import type { TerminalStartResult } from "@/lib/runtime";
import { recordFeatureUsed } from "@/lib/telemetry-features";
import { terminalBridge } from "@/lib/terminal-bridge";
import {
  activeTerminalTabIdAtom,
  clampDrawerHeight,
  closeTerminalDockAtom,
  consoleHostTopAtom,
  consoleRouteActiveAtom,
  createTabFromPurpose,
  formatTerminalTabTitle,
  pendingTerminalLaunchAtom,
  resolveDefaultDrawerHeight,
  runColdTerminalDiscoveryOnce,
  setTerminalDrawerHeightAtom,
  setTerminalForceDarkInLightAtom,
  terminalCliDrawerOpenAtom,
  terminalDiscoveryStateAtom,
  terminalDockModeAtom,
  terminalDrawerHeightAtom,
  terminalForceDarkInLightAtom,
  terminalTabsAtom,
  toggleTerminalDockAtom,
  type TerminalPurpose,
  type TerminalStatus,
  type TerminalTabState,
} from "@/stores/terminal";
import { CliCommandDrawer } from "./cli-command-drawer";
import {
  EmbeddedTerminal,
  type EmbeddedTerminalHandle,
} from "./embedded-terminal";
import { isImeKeyEvent } from "./terminal-ime";
import s from "./global-terminal-dock.module.css";

export interface GlobalTerminalPaneProps {
  embeddedFallback?: boolean;
}

export default function GlobalTerminalPane({ embeddedFallback = false }: GlobalTerminalPaneProps) {
  const store = useStore();
  const navigate = useNavigate();
  const location = useLocation();
  const activeProfile = useActiveProfileName();
  const [dockMode, setDockMode] = useAtom(terminalDockModeAtom);
  const consoleRouteActive = useAtomValue(consoleRouteActiveAtom);
  const consoleHostTop = useAtomValue(consoleHostTopAtom);
  const discoveryState = useAtomValue(terminalDiscoveryStateAtom);
  const [tabs, setTabs] = useAtom(terminalTabsAtom);
  const [activeTabId, setActiveTabId] = useAtom(activeTerminalTabIdAtom);
  const [cliDrawerOpen, setCliDrawerOpen] = useAtom(terminalCliDrawerOpenAtom);
  const forceDarkInLight = useAtomValue(terminalForceDarkInLightAtom);
  const setForceDarkInLight = useSetAtom(setTerminalForceDarkInLightAtom);
  const savedDrawerHeight = useAtomValue(terminalDrawerHeightAtom);
  const setSavedDrawerHeight = useSetAtom(setTerminalDrawerHeightAtom);
  const toggleDock = useSetAtom(toggleTerminalDockAtom);
  const closeDock = useSetAtom(closeTerminalDockAtom);
  const [pendingLaunch, setPendingLaunch] = useAtom(pendingTerminalLaunchAtom);

  const terminalRefs = useRef<Map<string, EmbeddedTerminalHandle>>(new Map());
  const menuRef = useRef<HTMLDivElement | null>(null);

  const [menuOpen, setMenuOpen] = useState(false);
  const [renamingTabId, setRenamingTabId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [resizing, setResizing] = useState(false);
  const [liveHeight, setLiveHeight] = useState<number | null>(null);
  const [bannerNotice, setBannerNotice] = useState<{
    tone: "info" | "error" | "ok";
    text: string;
  } | null>(null);

  const visualMode: "closed" | "drawer" | "maximized" | "console" = embeddedFallback
    ? "maximized"
    : consoleRouteActive
      ? "console"
      : dockMode;

  const isVisible = visualMode !== "closed";

  const activeTab = useMemo(
    () => tabs.find((tab) => tab.id === activeTabId) ?? tabs[0] ?? null,
    [activeTabId, tabs],
  );

  // 1. One-time cold-start session recovery (shared with GlobalTerminalDock via store).
  useEffect(() => {
    if (!isVisible) return;
    runColdTerminalDiscoveryOnce(store);
  }, [isVisible, store]);

  // 2. Auto-spawn a fresh default shell tab whenever the pane is visible & empty after discovery.
  useEffect(() => {
    if (!isVisible || discoveryState !== "done" || pendingLaunch || tabs.length > 0) return;
    const initial = createTabFromPurpose("shell", activeProfile);
    setTabs((prev) => (prev.length > 0 ? prev : [initial]));
    setActiveTabId((prev) => prev ?? initial.id);
  }, [activeProfile, discoveryState, isVisible, pendingLaunch, setActiveTabId, setTabs, tabs.length]);

  // 3. Handle deep-link launch requests (e.g. /console?run=gateway-setup).
  useEffect(() => {
    if (!pendingLaunch) return;
    setPendingLaunch(null);
    const nextTab = createTabFromPurpose(pendingLaunch.purpose, activeProfile);
    setTabs((prev) => [...prev, nextTab]);
    setActiveTabId(nextTab.id);
  }, [activeProfile, pendingLaunch, setActiveTabId, setPendingLaunch, setTabs]);

  // Close overflow settings menu on outside click or Escape.
  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (menuRef.current && event.target instanceof Node && menuRef.current.contains(event.target)) {
        return;
      }
      setMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMenuOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [menuOpen]);

  // Re-fit active terminal when switching visual modes (drawer <-> maximized <-> /console).
  useEffect(() => {
    if (!isVisible || !activeTab) return;
    const frame = window.requestAnimationFrame(() => {
      terminalRefs.current.get(activeTab.id)?.fit();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [activeTab, cliDrawerOpen, isVisible, visualMode]);

  const updateTab = useCallback(
    (tabId: string, updater: (prev: TerminalTabState) => TerminalTabState) => {
      setTabs((prev) => prev.map((tab) => (tab.id === tabId ? updater(tab) : tab)));
    },
    [setTabs],
  );

  const createNewTab = useCallback(
    (purpose: TerminalPurpose = "shell") => {
      const next = createTabFromPurpose(purpose, activeProfile);
      setTabs((prev) => [...prev, next]);
      setActiveTabId(next.id);
      setBannerNotice(null);
    },
    [activeProfile, setActiveTabId, setTabs],
  );

  const closeTab = useCallback(
    (tabId: string) => {
      const target = tabs.find((item) => item.id === tabId);
      const handle = terminalRefs.current.get(tabId);
      if (handle) {
        handle.close();
        terminalRefs.current.delete(tabId);
      } else if (target?.terminalId) {
        void terminalBridge.close({ terminalId: target.terminalId }).catch(() => {});
      }

      const remaining = tabs.filter((item) => item.id !== tabId);
      if (remaining.length === 0) {
        if (consoleRouteActive || embeddedFallback) {
          const fresh = createTabFromPurpose("shell", activeProfile);
          setTabs([fresh]);
          setActiveTabId(fresh.id);
        } else {
          setTabs([]);
          setActiveTabId(null);
          closeDock();
        }
        return;
      }

      setTabs(remaining);
      if (activeTabId === tabId) {
        const idx = tabs.findIndex((item) => item.id === tabId);
        const fallback = remaining[Math.max(0, idx - 1)] ?? remaining[0]!;
        setActiveTabId(fallback.id);
      }
    },
    [activeProfile, activeTabId, closeDock, consoleRouteActive, embeddedFallback, setActiveTabId, setTabs, tabs],
  );

  const restartTab = useCallback(
    (tabId: string) => {
      const target = tabs.find((item) => item.id === tabId);
      if (!target) return;
      const handle = terminalRefs.current.get(tabId);
      if (handle) {
        handle.close();
      } else if (target.terminalId) {
        void terminalBridge.close({ terminalId: target.terminalId }).catch(() => {});
      }
      setBannerNotice(null);
      updateTab(tabId, (prev) => ({
        ...prev,
        terminalId: null,
        attachTerminalId: null,
        status: "starting",
        exitCode: null,
        truncated: false,
        error: null,
        profile: activeProfile,
        generation: prev.generation + 1,
      }));
    },
    [activeProfile, tabs, updateTab],
  );

  const openExternal = useCallback(
    (tab?: TerminalTabState | null) => {
      if (!terminalBridge.isSupported()) return;
      setBannerNotice(null);
      void terminalBridge
        .openExternal({ purpose: "shell", cwd: tab?.cwd ?? undefined })
        .then((result) => {
          recordFeatureUsed("pe_console");
          setBannerNotice({
            tone: "ok",
            text: `已在系统终端（${result.terminal}）打开：${result.cwd}`,
          });
        })
        .catch((err) => {
          setBannerNotice({
            tone: "error",
            text: err instanceof Error ? err.message : String(err),
          });
        });
    },
    [],
  );

  const handleInsertCommand = useCallback(
    (command: string) => {
      if (!activeTab) return;
      recordFeatureUsed("pe_console");
      terminalRefs.current.get(activeTab.id)?.insertCommand(command);
    },
    [activeTab],
  );

  const handleRunCommand = useCallback(
    (command: string) => {
      if (!activeTab) return;
      recordFeatureUsed("pe_console");
      terminalRefs.current.get(activeTab.id)?.runCommand(command);
    },
    [activeTab],
  );

  const handleOpenSearch = useCallback(() => {
    if (!activeTab) return;
    terminalRefs.current.get(activeTab.id)?.openSearch();
  }, [activeTab]);

  const handleToggleMaximize = useCallback(() => {
    if (consoleRouteActive) {
      setDockMode("drawer");
      navigate("/");
      return;
    }
    setDockMode((prev) => (prev === "maximized" ? "drawer" : "maximized"));
  }, [consoleRouteActive, navigate, setDockMode]);

  const handleCollapseDock = useCallback(() => {
    if (consoleRouteActive) {
      setDockMode("closed");
      if (location.key !== "default") {
        navigate(-1);
      } else {
        navigate("/");
      }
      return;
    }
    closeDock();
  }, [closeDock, consoleRouteActive, location.key, navigate, setDockMode]);

  const handleToggleDock = useCallback(() => {
    if (consoleRouteActive) {
      handleCollapseDock();
      return;
    }
    toggleDock();
  }, [consoleRouteActive, handleCollapseDock, toggleDock]);

  const drawerHeightPx = useMemo(() => {
    if (liveHeight !== null) return liveHeight;
    const viewport = typeof window !== "undefined" ? window.innerHeight : 900;
    return savedDrawerHeight !== null
      ? clampDrawerHeight(savedDrawerHeight, viewport)
      : resolveDefaultDrawerHeight(viewport);
  }, [liveHeight, savedDrawerHeight]);

  const handleResizePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (visualMode !== "drawer") return;
      event.preventDefault();
      const startY = event.clientY;
      const startHeight = drawerHeightPx;
      const viewport = window.innerHeight;
      setResizing(true);

      const onMove = (moveEvent: PointerEvent) => {
        const delta = startY - moveEvent.clientY;
        setLiveHeight(clampDrawerHeight(startHeight + delta, viewport));
      };

      const onUp = (upEvent: PointerEvent) => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        const finalHeight = clampDrawerHeight(startHeight + (startY - upEvent.clientY), viewport);
        setLiveHeight(null);
        setSavedDrawerHeight(finalHeight);
        setResizing(false);
        if (activeTab) {
          window.requestAnimationFrame(() => terminalRefs.current.get(activeTab.id)?.fit());
        }
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    },
    [activeTab, drawerHeightPx, setSavedDrawerHeight, visualMode],
  );

  const handleResizeReset = useCallback(() => {
    setSavedDrawerHeight(null);
    setLiveHeight(null);
  }, [setSavedDrawerHeight]);

  const commitRename = useCallback(
    (tabId: string) => {
      const trimmed = renameDraft.trim();
      updateTab(tabId, (prev) => ({
        ...prev,
        customTitle: trimmed || null,
      }));
      setRenamingTabId(null);
    },
    [renameDraft, updateTab],
  );

  const dockStyle: CSSProperties =
    visualMode === "drawer"
      ? { height: `${drawerHeightPx}px` }
      : visualMode === "console"
        ? ({ "--h-console-host-top": `${consoleHostTop}px` } as CSSProperties)
        : {};

  const showProfileMismatch =
    Boolean(activeTab?.profile) &&
    Boolean(activeProfile) &&
    activeTab?.profile !== activeProfile;

  const isActiveTabReady = activeTab?.status === "ready";

  return (
    <section
      className={s.dock}
      style={dockStyle}
      data-testid="global-terminal-dock"
      data-mode={visualMode}
      data-resizing={resizing ? "true" : undefined}
      aria-label="全局内置终端"
      aria-hidden={!isVisible || undefined}
    >
      {visualMode === "drawer" ? (
        <div
          className={s.resizeHandle}
          role="separator"
          aria-orientation="horizontal"
          aria-label="拖拽调整终端抽屉高度"
          title="拖拽调整终端高度，双击恢复默认"
          data-testid="terminal-drawer-resize-handle"
          onPointerDown={handleResizePointerDown}
          onDoubleClick={handleResizeReset}
        />
      ) : null}

      <header className={s.header} data-testid="terminal-dock-header">
        <div className={s.tabsTrack} role="tablist" aria-label="终端标签">
          {tabs.map((tab) => {
            const isSelected = activeTab?.id === tab.id;
            const displayTitle = tab.customTitle || tab.title;
            const mismatch = Boolean(tab.profile && activeProfile && tab.profile !== activeProfile);

            return (
              <div
                key={tab.id}
                className={s.tab}
                role="tab"
                aria-selected={isSelected}
                data-active={isSelected ? "true" : undefined}
                data-testid={`terminal-tab-${tab.id}`}
              >
                {renamingTabId === tab.id ? (
                  <input
                    type="text"
                    className={s.tabRenameInput}
                    value={renameDraft}
                    autoFocus
                    aria-label="重命名终端标签"
                    onChange={(e) => setRenameDraft(e.target.value)}
                    onBlur={() => commitRename(tab.id)}
                    onKeyDown={(e) => {
                      if (isImeKeyEvent(e.nativeEvent)) return;
                      if (e.key === "Enter") {
                        e.preventDefault();
                        commitRename(tab.id);
                      } else if (e.key === "Escape") {
                        e.preventDefault();
                        setRenamingTabId(null);
                      }
                    }}
                  />
                ) : (
                  <button
                    type="button"
                    className={s.tabSelect}
                    onClick={() => setActiveTabId(tab.id)}
                    onDoubleClick={() => {
                      setRenamingTabId(tab.id);
                      setRenameDraft(displayTitle);
                    }}
                    title={tab.cwd ? `${displayTitle} (${tab.cwd})` : displayTitle}
                  >
                    <span className={s.statusDot} data-status={tab.status} aria-hidden="true" />
                    <AiTerminalIcon size={12} aria-hidden="true" />
                    <span className={s.tabTitle}>{displayTitle}</span>
                    {tab.profile ? (
                      <span
                        className={s.profileBadge}
                        data-mismatch={mismatch ? "true" : undefined}
                        title={`运行档案：${tab.profile}`}
                      >
                        {tab.profile}
                      </span>
                    ) : null}
                    {tab.status === "closed" && tab.exitCode !== null ? (
                      <span
                        className={s.exitBadge}
                        data-failed={tab.exitCode !== 0 ? "true" : undefined}
                      >
                        退出 {tab.exitCode}
                      </span>
                    ) : null}
                  </button>
                )}

                <button
                  type="button"
                  className={s.tabCloseBtn}
                  data-testid={`terminal-tab-close-${tab.id}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    closeTab(tab.id);
                  }}
                  title="关闭标签并结束进程"
                  aria-label={`关闭标签 ${displayTitle}`}
                >
                  <CtrlCloseIcon size={12} aria-hidden="true" />
                </button>
              </div>
            );
          })}

          <button
            type="button"
            className={s.iconBtn}
            data-testid="terminal-new-tab-btn"
            onClick={() => createNewTab("shell")}
            title="新建终端标签"
            aria-label="新建终端标签"
          >
            <CtrlPlusIcon size={12} aria-hidden="true" />
          </button>
        </div>

        <div className={s.actions}>
          <button
            type="button"
            className={s.iconBtn}
            data-testid="terminal-search-btn"
            onClick={handleOpenSearch}
            disabled={!activeTab}
            title="在终端中查找 (⌘F / Ctrl+F)"
            aria-label="在终端中查找"
          >
            <ChatSearchIcon size={12} aria-hidden="true" />
          </button>

          <button
            type="button"
            className={s.iconBtn}
            data-testid="terminal-cli-drawer-toggle"
            data-active={cliDrawerOpen ? "true" : undefined}
            aria-pressed={cliDrawerOpen}
            onClick={() => setCliDrawerOpen((open) => !open)}
            title="打开 / 收起 CLI 常用命令抽屉"
          >
            <DocListIcon size={12} aria-hidden="true" />
            <span className={s.actionLabel}>常用命令</span>
          </button>

          <button
            type="button"
            className={s.iconBtn}
            data-testid="terminal-external-btn"
            onClick={() => openExternal(activeTab)}
            disabled={!terminalBridge.isSupported()}
            title="在系统默认终端打开（继承当前目录与档案环境）"
          >
            <NavExternalIcon size={12} aria-hidden="true" />
            <span className={s.actionLabel}>系统终端</span>
          </button>

          <div className={s.menuWrap} ref={menuRef}>
            <button
              type="button"
              className={s.iconBtn}
              data-testid="terminal-more-menu-btn"
              data-active={menuOpen ? "true" : undefined}
              aria-expanded={menuOpen}
              aria-haspopup="menu"
              onClick={() => setMenuOpen((open) => !open)}
              title="终端外观与会话选项"
              aria-label="终端外观与会话选项"
            >
              <ChatMoreIcon size={12} aria-hidden="true" />
            </button>

            {menuOpen ? (
              <div
                className={s.popoverMenu}
                role="menu"
                data-testid="terminal-options-menu"
              >
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={forceDarkInLight}
                  className={s.popoverItem}
                  data-testid="terminal-force-dark-toggle"
                  onClick={() => {
                    setForceDarkInLight(!forceDarkInLight);
                    setMenuOpen(false);
                  }}
                >
                  <span>浅色模式下终端保持深色</span>
                  <span className={s.popoverCheck}>{forceDarkInLight ? "已开启" : "跟随主题"}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className={s.popoverItem}
                  data-testid="terminal-menu-clear"
                  disabled={!activeTab}
                  onClick={() => {
                    setMenuOpen(false);
                    if (activeTab) terminalRefs.current.get(activeTab.id)?.clear();
                  }}
                >
                  <span>清空当前终端屏幕</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className={s.popoverItem}
                  data-testid="terminal-menu-restart"
                  disabled={!activeTab}
                  onClick={() => {
                    setMenuOpen(false);
                    if (activeTab) restartTab(activeTab.id);
                  }}
                >
                  <span>重建当前终端标签</span>
                </button>
              </div>
            ) : null}
          </div>

          <span className={s.sep} aria-hidden="true" />

          {!embeddedFallback ? (
            <button
              type="button"
              className={s.iconBtn}
              data-testid="terminal-maximize-btn"
              onClick={handleToggleMaximize}
              title={visualMode === "drawer" ? "铺满主区" : "还原为底部抽屉"}
              aria-label={visualMode === "drawer" ? "铺满主区" : "还原为底部抽屉"}
            >
              {visualMode === "drawer" ? (
                <ChatExpandIcon size={12} aria-hidden="true" />
              ) : (
                <ChatCollapseIcon size={12} aria-hidden="true" />
              )}
              <span className={s.actionLabel}>
                {visualMode === "drawer" ? "铺满主区" : "底部抽屉"}
              </span>
            </button>
          ) : null}

          {!embeddedFallback ? (
            <button
              type="button"
              className={s.iconBtn}
              data-testid="terminal-collapse-btn"
              onClick={handleCollapseDock}
              title="收起终端（保留后台进程，Ctrl+` 可随时唤回）"
              aria-label="收起终端"
            >
              <CtrlChevronDownIcon size={12} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </header>

      {showProfileMismatch ? (
        <div className={s.noticeStrip} data-tone="warn" data-testid="terminal-profile-mismatch-banner">
          <span>
            当前标签运行在档案「{activeTab?.profile}」，当前应用已切换至「{activeProfile}」。
          </span>
          <button
            type="button"
            className={s.noticeAction}
            onClick={() => createNewTab("shell")}
          >
            在当前档案新建标签
          </button>
        </div>
      ) : null}

      {activeTab?.truncated ? (
        <div className={s.noticeStrip} data-tone="info" data-testid="terminal-truncated-banner">
          <span>早期输出超出 512 KiB 内存缓冲已截断，后续实时输出完整保留。</span>
          <button
            type="button"
            className={s.noticeAction}
            onClick={() =>
              updateTab(activeTab.id, (prev) => ({ ...prev, truncated: false }))
            }
          >
            知道了
          </button>
        </div>
      ) : null}

      {bannerNotice ? (
        <div className={s.noticeStrip} data-tone={bannerNotice.tone} data-testid="terminal-status-banner">
          <span>{bannerNotice.text}</span>
          <button
            type="button"
            className={s.noticeAction}
            onClick={() => setBannerNotice(null)}
          >
            关闭
          </button>
        </div>
      ) : null}

      {activeTab?.error ? (
        <div className={s.noticeStrip} data-tone="error" data-testid="terminal-error-banner">
          <span>{activeTab.error}</span>
          <button
            type="button"
            className={s.noticeAction}
            onClick={() => restartTab(activeTab.id)}
          >
            重建标签
          </button>
        </div>
      ) : null}

      <div className={s.body}>
        <div className={s.terminalStage}>
          {tabs.map((tab) => {
            const isTabActive = activeTab?.id === tab.id;
            return (
              <div
                key={`${tab.id}:${tab.generation}`}
                className={s.tabPane}
                data-hidden={!isTabActive ? "true" : undefined}
              >
                <EmbeddedTerminal
                  ref={(instance) => {
                    if (instance) {
                      terminalRefs.current.set(tab.id, instance);
                    } else {
                      terminalRefs.current.delete(tab.id);
                    }
                  }}
                  purpose={tab.purpose}
                  existingTerminalId={tab.attachTerminalId}
                  active={isVisible && isTabActive}
                  tabCount={tabs.length}
                  showBanner={tab.purpose !== "shell"}
                  onStatusChange={(nextStatus: TerminalStatus) => {
                    updateTab(tab.id, (prev) =>
                      prev.status === nextStatus ? prev : { ...prev, status: nextStatus },
                    );
                  }}
                  onSession={(session: TerminalStartResult) => {
                    updateTab(tab.id, (prev) => ({
                      ...prev,
                      terminalId: session.terminalId,
                      cwd: session.cwd,
                      shell: session.shell,
                      profile: session.profile,
                      title: formatTerminalTabTitle(session.shell, session.cwd, prev.purpose),
                      status: "ready",
                      error: null,
                    }));
                  }}
                  onExit={(exitCode) => {
                    updateTab(tab.id, (prev) => ({
                      ...prev,
                      status: "closed",
                      exitCode,
                    }));
                  }}
                  onTruncated={(truncated) => {
                    if (!truncated) return;
                    updateTab(tab.id, (prev) => (prev.truncated ? prev : { ...prev, truncated: true }));
                  }}
                  onError={(message) => {
                    updateTab(tab.id, (prev) => ({ ...prev, error: message }));
                  }}
                  onToggleDock={handleToggleDock}
                  onCloseTab={() => closeTab(tab.id)}
                  onRestartTab={() => restartTab(tab.id)}
                  onOpenExternal={() => openExternal(tab)}
                />
              </div>
            );
          })}
        </div>

        {cliDrawerOpen ? (
          <CliCommandDrawer
            disabled={!isActiveTabReady}
            onInsertCommand={handleInsertCommand}
            onRunCommand={handleRunCommand}
            onClose={() => setCliDrawerOpen(false)}
          />
        ) : null}
      </div>
    </section>
  );
}
