import { registerEscapeHandler, getShortcutHint } from "@/lib/shortcut-registry";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAtom, useAtomValue, useSetAtom, useStore } from "jotai";
import {
  ChatPreviewRailIcon,
  ChatSearchIcon,
  ImRefreshIcon,
  NavExternalIcon,
  UiMoonIcon,
  UiSunIcon,
} from "@hermes/icons";
import { useTheme } from "@hermes/shared-ui";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { formatOperationError } from "@/lib/error-normalizer";
import { type TerminalStartResult } from "@/lib/runtime";
import { recordFeatureUsed } from "@/lib/telemetry-features";
import { terminalBridge, type TerminalAttachResult } from "@/lib/terminal-bridge";
import {
  activeTerminalTabIdAtom,
  createTabFromPurpose,
  DEFAULT_TERMINAL_FONT_SIZE,
  formatTerminalTabTitle,
  MAX_TERMINAL_FONT_SIZE,
  MIN_TERMINAL_FONT_SIZE,
  pendingTerminalLaunchAtom,
  runColdTerminalDiscoveryOnce,
  setTerminalForceDarkInLightAtom,
  stepTerminalFontSizeAtom,
  terminalCliDrawerPrefAtom,
  terminalDiscoveryStateAtom,
  terminalFontSizeAtom,
  terminalForceDarkInLightAtom,
  terminalTabsAtom,
  type TerminalPurpose,
  type TerminalStatus,
  type TerminalTabState,
} from "@/stores/terminal";
import { CliCommandDrawer } from "./cli-command-drawer";
import { EmbeddedTerminal, type EmbeddedTerminalHandle } from "./embedded-terminal";
import { KernelPathPill } from "./kernel-path-pill";
import { TerminalTabStrip } from "./terminal-tab-strip";
import { resolveTerminalAppearance } from "./terminal-theme";
import s from "./terminal-workspace.module.css";

const WIDE_CMD_SIDEBAR_BREAKPOINT = 1040;

export interface TerminalWorkspaceProps {
  /** `"console"` = full `/console` page with font stepper & 1+7 command sidebar; `"rail"` = compact right preview rail tab. */
  variant: "console" | "rail";
  /** Optional fallback workspace/home path from `/api/status` or active chat workspace. */
  fallbackHomePath?: string | null;
  /** Optional explicit owner profile (e.g. session preview rail). Defaults to activeProfile. */
  profile?: string;
}

function readIsWideViewport(): boolean {
  if (typeof window === "undefined") return true;
  return window.innerWidth >= WIDE_CMD_SIDEBAR_BREAKPOINT;
}

export default function TerminalWorkspace({
  variant,
  fallbackHomePath = null,
  profile,
}: TerminalWorkspaceProps) {
  const store = useStore();
  const activeProfile = useActiveProfileName();
  const targetProfile = profile?.trim() || activeProfile;
  const { config: themeConfig } = useTheme();

  const discoveryState = useAtomValue(terminalDiscoveryStateAtom);
  const [tabs, setTabs] = useAtom(terminalTabsAtom);
  const [activeTabId, setActiveTabId] = useAtom(activeTerminalTabIdAtom);
  const [pendingLaunch, setPendingLaunch] = useAtom(pendingTerminalLaunchAtom);
  const [cliDrawerPref, setCliDrawerPref] = useAtom(terminalCliDrawerPrefAtom);
  const forceDarkInLight = useAtomValue(terminalForceDarkInLightAtom);
  const setForceDarkInLight = useSetAtom(setTerminalForceDarkInLightAtom);
  const fontSize = useAtomValue(terminalFontSizeAtom);
  const stepFontSize = useSetAtom(stepTerminalFontSizeAtom);

  const terminalRefs = useRef<Map<string, EmbeddedTerminalHandle>>(new Map());
  const actionMenuRef = useRef<HTMLDivElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const [isWideViewport, setIsWideViewport] = useState<boolean>(readIsWideViewport);
  const [actionMenuOpen, setActionMenuOpen] = useState(false);
  const [toastText, setToastText] = useState<string | null>(null);
  const [bannerNotice, setBannerNotice] = useState<{
    tone: "info" | "error" | "ok";
    text: string;
  } | null>(null);

  const isConsole = variant === "console";
  const isDarkApp = themeConfig.theme === "dark-modern";
  const appearance = resolveTerminalAppearance(themeConfig.theme, forceDarkInLight);
  const forceDarkActive = !isDarkApp && forceDarkInLight;

  // Responsive default for right command sidebar on `/console`:
  // wide (>= 1040px) opens by default, narrow (< 1040px) auto-collapses.
  useEffect(() => {
    if (!isConsole || typeof window === "undefined") return;
    const onResize = () => {
      const nextWide = window.innerWidth >= WIDE_CMD_SIDEBAR_BREAKPOINT;
      setIsWideViewport((prevWide) => {
        if (prevWide && !nextWide) {
          // Crossing below 1040px auto-collapses command sidebar so terminal keeps full width.
          setCliDrawerPref(false);
        } else if (!prevWide && nextWide && cliDrawerPref === false) {
          setCliDrawerPref(null);
        }
        return nextWide;
      });
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [cliDrawerPref, isConsole, setCliDrawerPref]);

  const showCmdSidebar = isConsole && (cliDrawerPref ?? isWideViewport);

  const activeTab = useMemo(
    () => tabs.find((tab) => tab.id === activeTabId) ?? tabs[0] ?? null,
    [activeTabId, tabs],
  );

  const showToast = useCallback((message: string) => {
    setToastText(message);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setToastText(null);
    }, 2400);
  }, []);

  useEffect(
    () => () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    },
    [],
  );

  // Clear any transient appearance toast when global app theme switches.
  useEffect(() => {
    setToastText(null);
  }, [themeConfig.theme]);

  // 1. One-time cold-start discovery of surviving Rust PTY sessions.
  useEffect(() => {
    runColdTerminalDiscoveryOnce(store);
  }, [store]);

  // 2. Ensure at least one default shell tab exists once discovery settles.
  useEffect(() => {
    if (discoveryState !== "done" || pendingLaunch || tabs.length > 0) return;
    const initial = createTabFromPurpose("shell", targetProfile);
    setTabs((prev) => (prev.length > 0 ? prev : [initial]));
    setActiveTabId((prev) => prev ?? initial.id);
  }, [discoveryState, pendingLaunch, setActiveTabId, setTabs, tabs.length, targetProfile]);

  // 3. Handle deep-link launch requests (e.g. `/console?run=gateway-setup`).
  useEffect(() => {
    if (!pendingLaunch) return;
    setPendingLaunch(null);
    const nextTab = createTabFromPurpose(pendingLaunch.purpose, targetProfile);
    setTabs((prev) => [...prev, nextTab]);
    setActiveTabId(nextTab.id);
  }, [pendingLaunch, setActiveTabId, setPendingLaunch, setTabs, targetProfile]);

  // Re-fit active terminal when command sidebar toggles or active tab switches.
  useEffect(() => {
    if (!activeTab) return;
    const frame = window.requestAnimationFrame(() => {
      terminalRefs.current.get(activeTab.id)?.fit();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [activeTab, showCmdSidebar]);

  // Close clear/reconnect popover on outside click or Escape.
  useEffect(() => {
    if (!actionMenuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (
        actionMenuRef.current &&
        event.target instanceof Node &&
        actionMenuRef.current.contains(event.target)
      ) {
        return;
      }
      setActionMenuOpen(false);
    };
    const unbindEscape = registerEscapeHandler({
      id: "terminal-clear-reconnect-menu", priority: 90, capture: true, allowInEditable: true,
      overlay: '[data-testid="terminal-clear-reconnect-menu"]',
      handler: () => { setActionMenuOpen(false); return true; },
    });
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      unbindEscape();
    };
  }, [actionMenuOpen]);

  const updateTab = useCallback(
    (tabId: string, updater: (prev: TerminalTabState) => TerminalTabState) => {
      setTabs((prev) => prev.map((tab) => (tab.id === tabId ? updater(tab) : tab)));
    },
    [setTabs],
  );

  const createNewTab = useCallback(
    (purpose: TerminalPurpose = "shell") => {
      const next = createTabFromPurpose(purpose, targetProfile);
      setTabs((prev) => [...prev, next]);
      setActiveTabId(next.id);
      setBannerNotice(null);
    },
    [setActiveTabId, setTabs, targetProfile],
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
        const fresh = createTabFromPurpose("shell", targetProfile);
        setTabs([fresh]);
        setActiveTabId(fresh.id);
        return;
      }

      setTabs(remaining);
      if (activeTabId === tabId) {
        const idx = tabs.findIndex((item) => item.id === tabId);
        const fallback = remaining[Math.max(0, idx - 1)] ?? remaining[0]!;
        setActiveTabId(fallback.id);
      }
    },
    [activeTabId, setActiveTabId, setTabs, tabs, targetProfile],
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
        hermesBin: null,
        hermesReady: null,
        status: "starting",
        exitCode: null,
        truncated: false,
        error: null,
        profile: targetProfile,
        generation: prev.generation + 1,
      }));
    },
    [tabs, targetProfile, updateTab],
  );

  const openExternal = useCallback(
    (tab?: TerminalTabState | null) => {
      if (!terminalBridge.isSupported()) return;
      setBannerNotice(null);
      const externalProfile = tab?.profile || targetProfile;
      void terminalBridge
        .openExternal({
          purpose: "shell",
          cwd: tab?.cwd ?? undefined,
          ...(externalProfile ? { profile: externalProfile } : {}),
        })
        .then((result) => {
          recordFeatureUsed("pe_console");
          showToast(`已在系统终端（${result.terminal}）打开`);
        })
        .catch((err) => {
          setBannerNotice({
            tone: "error",
            text: formatOperationError(err, "打开系统终端", "connection"),
          });
        });
    },
    [showToast, targetProfile],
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

  const handleToggleForceDark = useCallback(() => {
    if (isDarkApp) {
      showToast("深色主题下终端保持深色");
      return;
    }
    const next = !forceDarkInLight;
    setForceDarkInLight(next);
    showToast(next ? "已切换为深色终端" : "已恢复跟随浅色主题");
  }, [forceDarkInLight, isDarkApp, setForceDarkInLight, showToast]);

  const renameTab = useCallback(
    (tabId: string, customTitle: string | null) => {
      updateTab(tabId, (prev) => ({
        ...prev,
        customTitle,
      }));
    },
    [updateTab],
  );

  const showProfileMismatch =
    Boolean(activeTab?.profile) &&
    Boolean(targetProfile) &&
    activeTab?.profile !== targetProfile;
  const isActiveTabReady = activeTab?.status === "ready";
  const resolvedHomePath = activeTab?.hermesHome || fallbackHomePath || null;

  return (
    <section
      className={s.workspace}
      data-testid="terminal-workspace"
      data-variant={variant}
      data-terminal-appearance={appearance}
      aria-label={isConsole ? "命令行" : "终端"}
    >
      <div className={s.toolbar} data-testid="terminal-workspace-toolbar">
        <div className={s.toolbarLeft}>
          <TerminalTabStrip
            tabs={tabs}
            activeTabId={activeTab?.id ?? null}
            activeProfile={targetProfile}
            onSelectTab={setActiveTabId}
            onCloseTab={closeTab}
            onRenameTab={renameTab}
            onCreateTab={() => createNewTab("shell")}
          />

          <span className={s.sep} aria-hidden="true" />

          <KernelPathPill
            cwd={activeTab?.cwd}
            hermesHome={resolvedHomePath}
            hermesBin={activeTab?.hermesBin}
            hermesReady={activeTab?.hermesReady}
            status={activeTab?.status}
            runtimeVersion={activeTab?.runtimeVersion}
            compact={!isConsole}
            onNotify={showToast}
          />
        </div>

        <div className={s.toolbarRight}>
          <button
            type="button"
            className={s.iconBtn}
            data-testid="terminal-search-btn"
            onClick={handleOpenSearch}
            disabled={!activeTab}
            title={"查找终端输出（" + getShortcutHint("terminal.find") + "）"}
            aria-label="查找终端输出"
          >
            <ChatSearchIcon size={12} aria-hidden="true" />
          </button>

          {isConsole ? (
            <div
              className={s.fontStepper}
              data-testid="terminal-font-stepper"
              title={"终端字号 " + fontSize + "px（" + getShortcutHint("terminal.zoom") + "）"}
            >
              <button
                type="button"
                className={s.fontStepBtn}
                data-testid="terminal-font-dec"
                disabled={fontSize <= MIN_TERMINAL_FONT_SIZE}
                aria-label="缩小终端字号"
                onClick={() => {
                  stepFontSize("out");
                  showToast(`终端字号：${Math.max(MIN_TERMINAL_FONT_SIZE, fontSize - 1)}px`);
                }}
              >
                A-
              </button>
              <button
                type="button"
                className={s.fontStepBtn}
                data-testid="terminal-font-inc"
                disabled={fontSize >= MAX_TERMINAL_FONT_SIZE}
                aria-label="放大终端字号"
                onClick={() => {
                  stepFontSize("in");
                  showToast(`终端字号：${Math.min(MAX_TERMINAL_FONT_SIZE, fontSize + 1)}px`);
                }}
                onDoubleClick={() => {
                  stepFontSize("reset");
                  showToast(`终端字号已重置为 ${DEFAULT_TERMINAL_FONT_SIZE}px`);
                }}
              >
                A+
              </button>
            </div>
          ) : null}

          <button
            type="button"
            className={s.iconBtn}
            data-testid="terminal-force-dark-toggle"
            data-active={forceDarkActive ? "true" : undefined}
            aria-pressed={forceDarkActive}
            onClick={handleToggleForceDark}
            title={
              isDarkApp
                ? "深色主题下终端保持深色"
                : forceDarkActive
                  ? "恢复跟随浅色主题"
                  : "切换为深色终端"
            }
            aria-label={forceDarkActive ? "恢复跟随浅色主题" : "切换为深色终端"}
          >
            {appearance === "dark" ? (
              <UiSunIcon size={12} aria-hidden="true" />
            ) : (
              <UiMoonIcon size={12} aria-hidden="true" />
            )}
          </button>

          <button
            type="button"
            className={s.iconBtn}
            data-testid="terminal-external-btn"
            onClick={() => openExternal(activeTab)}
            disabled={!terminalBridge.isSupported()}
            title="在系统终端打开"
            aria-label="在系统终端打开"
          >
            <NavExternalIcon size={12} aria-hidden="true" />
          </button>

          <div className={s.menuWrap} ref={actionMenuRef}>
            <button
              type="button"
              className={s.iconBtn}
              data-testid="terminal-clear-reconnect-btn"
              data-active={actionMenuOpen ? "true" : undefined}
              aria-expanded={actionMenuOpen}
              aria-haspopup="menu"
              disabled={!activeTab}
              onClick={() => {
                if (!activeTab) return;
                if (activeTab.status === "closed" || activeTab.status === "error") {
                  restartTab(activeTab.id);
                  return;
                }
                setActionMenuOpen((prev) => !prev);
              }}
              title="清屏或重连终端"
              aria-label="清屏或重连终端"
            >
              <ImRefreshIcon size={12} aria-hidden="true" />
            </button>

            {actionMenuOpen && activeTab ? (
              <div
                className={s.popoverMenu}
                role="menu"
                data-testid="terminal-clear-reconnect-menu"
              >
                <button
                  type="button"
                  role="menuitem"
                  className={s.popoverItem}
                  data-testid="terminal-menu-clear"
                  onClick={() => {
                    setActionMenuOpen(false);
                    terminalRefs.current.get(activeTab.id)?.clear();
                    showToast("已清空当前终端屏幕");
                  }}
                >
                  <span>清空当前屏幕</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className={s.popoverItem}
                  data-testid="terminal-menu-restart"
                  onClick={() => {
                    setActionMenuOpen(false);
                    restartTab(activeTab.id);
                  }}
                >
                  <span>重连终端</span>
                </button>
              </div>
            ) : null}
          </div>

          {isConsole ? (
            <>
              <span className={s.sep} aria-hidden="true" />
              <button
                type="button"
                className={s.iconBtn}
                data-testid="terminal-cli-drawer-toggle"
                data-active={showCmdSidebar ? "true" : undefined}
                aria-pressed={showCmdSidebar}
                onClick={() => setCliDrawerPref(!showCmdSidebar)}
                title={showCmdSidebar ? "收起常用命令侧栏" : "展开常用命令侧栏"}
              >
                <ChatPreviewRailIcon size={12} aria-hidden="true" />
                <span className={s.actionLabel}>常用命令</span>
              </button>
            </>
          ) : null}
        </div>
      </div>

      {showProfileMismatch ? (
        <div
          className={s.noticeStrip}
          data-tone="warn"
          data-testid="terminal-profile-mismatch-banner"
        >
          <span>
            {profile?.trim()
              ? `当前标签运行在档案「${activeTab?.profile}」，此对话属于档案「${targetProfile}」。`
              : `当前标签运行在档案「${activeTab?.profile}」，当前应用已切换至「${targetProfile}」。`}
          </span>
          <button
            type="button"
            className={s.noticeAction}
            onClick={() => createNewTab("shell")}
          >
            {profile?.trim() ? "在该档案新建标签" : "在当前档案新建标签"}
          </button>
        </div>
      ) : null}

      {activeTab?.truncated ? (
        <div className={s.noticeStrip} data-tone="info" data-testid="terminal-truncated-banner">
          <span>较早输出超出缓冲上限已省略。</span>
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
        <div
          className={s.noticeStrip}
          data-tone={bannerNotice.tone}
          data-testid="terminal-status-banner"
        >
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
            重连终端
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
                  profile={tab.profile ?? targetProfile}
                  existingTerminalId={tab.terminalId ?? tab.attachTerminalId}
                  active={isTabActive}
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
                      hermesHome: session.hermesHome || prev.hermesHome,
                      hermesBin:
                        session.hermesBin !== undefined
                          ? session.hermesBin
                          : (session.managedRuntime?.executablePath ?? prev.hermesBin),
                      hermesReady:
                        typeof session.hermesReady === "boolean"
                          ? session.hermesReady
                          : session.hermesBin || session.managedRuntime?.executablePath
                            ? true
                            : prev.hermesReady,
                      runtimeVersion:
                        session.managedRuntime?.runtimeVersion || prev.runtimeVersion,
                      shell: session.shell,
                      profile: session.profile,
                      title: formatTerminalTabTitle(session.shell, session.cwd, prev.purpose),
                      status: "ready",
                      error: null,
                    }));
                  }}
                  onAttached={(snapshot: TerminalAttachResult) => {
                    updateTab(tab.id, (prev) => ({
                      ...prev,
                      hermesHome: snapshot.hermesHome || prev.hermesHome,
                      hermesBin:
                        snapshot.hermesBin !== undefined
                          ? snapshot.hermesBin
                          : prev.hermesBin,
                      hermesReady:
                        typeof snapshot.hermesReady === "boolean"
                          ? snapshot.hermesReady
                          : prev.hermesReady,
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
                    updateTab(tab.id, (prev) =>
                      prev.truncated ? prev : { ...prev, truncated: true },
                    );
                  }}
                  onError={(message) => {
                    updateTab(tab.id, (prev) => ({ ...prev, error: message }));
                  }}
                  onNotify={showToast}
                  onCloseTab={() => closeTab(tab.id)}
                  onRestartTab={() => restartTab(tab.id)}
                  onOpenExternal={() => openExternal(tab)}
                />
              </div>
            );
          })}

          {toastText ? (
            <div className={s.toast} role="status" data-testid="terminal-workspace-toast">
              {toastText}
            </div>
          ) : null}
        </div>

        {showCmdSidebar ? (
          <CliCommandDrawer
            disabled={!isActiveTabReady}
            onInsertCommand={handleInsertCommand}
            onRunCommand={handleRunCommand}
            onClose={() => setCliDrawerPref(false)}
          />
        ) : null}
      </div>
    </section>
  );
}
