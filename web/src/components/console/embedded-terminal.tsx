import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { useAtomValue } from "jotai";
import { useTheme } from "@hermes/shared-ui";
import type { TerminalStartResult } from "@/lib/runtime";
import {
  attachTerminalStream,
  startTerminalGuarded,
  terminalBridge,
  type SequencedTerminalEventPayload,
  type TerminalAttachResult,
} from "@/lib/terminal-bridge";
import {
  terminalForceDarkInLightAtom,
  type TerminalPurpose,
  type TerminalStatus,
} from "@/stores/terminal";
import {
  createTerminalEngine,
  type TerminalEngineController,
  type TerminalSearchQuery,
} from "./terminal-engine";
import {
  TerminalContextMenu,
  type TerminalContextMenuState,
} from "./terminal-context-menu";
import { TerminalSearchBar } from "./terminal-search-bar";
import { buildXtermTheme, resolveTerminalAppearance } from "./terminal-theme";
import s from "./global-terminal-dock.module.css";

export type { TerminalPurpose, TerminalStatus };

export interface EmbeddedTerminalHandle {
  /** Write a command followed by Enter into the live terminal (no-op until ready). */
  runCommand: (command: string) => void;
  /** Insert text into the command line WITHOUT pressing Enter. */
  insertCommand: (command: string) => void;
  /** Clear visible terminal buffer and scrollback. */
  clear: () => void;
  /** Focus the xterm surface. */
  focus: () => void;
  /** Trigger an immediate fit and PTY resize if dimensions changed. */
  fit: () => void;
  /** Toggle or open the built-in search bar. */
  openSearch: () => void;
  /** Explicitly close the underlying backend PTY process. */
  close: () => void;
  /** Whether a backend terminal ID is currently attached. */
  hasTerminal: () => boolean;
  /** Serialize visible terminal buffer via `@xterm/addon-serialize`. */
  serialize: () => string;
}

export interface EmbeddedTerminalProps {
  purpose?: TerminalPurpose;
  /** Attach to an already-running backend PTY session instead of spawning a new one. */
  existingTerminalId?: string | null;
  /** Whether this tab is currently visible & active (triggers fit/focus on activation). */
  active?: boolean;
  /** Total open tab count (used for macOS ⌘W multi-tab close arbitration). */
  tabCount?: number;
  /** Applied to the outer terminal wrapper element. */
  className?: string;
  /** Write the short intro banner on fresh open (default true). */
  showBanner?: boolean;
  onStatusChange?: (status: TerminalStatus) => void;
  onSession?: (session: TerminalStartResult) => void;
  onExit?: (exitCode: number | null) => void;
  onTruncated?: (truncated: boolean) => void;
  onError?: (message: string | null) => void;
  onToggleDock?: () => void;
  onCloseTab?: () => void;
  onRestartTab?: () => void;
  onOpenExternal?: () => void;
}

export const EmbeddedTerminal = forwardRef<EmbeddedTerminalHandle, EmbeddedTerminalProps>(
  function EmbeddedTerminal(
    {
      purpose = "shell",
      existingTerminalId = null,
      active = true,
      tabCount = 1,
      className,
      showBanner = true,
      onStatusChange,
      onSession,
      onExit,
      onTruncated,
      onError,
      onToggleDock,
      onCloseTab,
      onRestartTab,
      onOpenExternal,
    },
    ref,
  ) {
    const viewportRef = useRef<HTMLDivElement | null>(null);
    const engineRef = useRef<TerminalEngineController | null>(null);
    const terminalIdRef = useRef<string | null>(existingTerminalId);
    const [status, setStatus] = useState<TerminalStatus>("starting");
    const [searchOpen, setSearchOpen] = useState(false);
    const [searchResults, setSearchResults] = useState({ resultIndex: -1, resultCount: 0 });
    const [contextMenu, setContextMenu] = useState<TerminalContextMenuState | null>(null);
    const [hasSelection, setHasSelection] = useState(false);

    const { config: themeConfig } = useTheme();
    const forceDarkInLight = useAtomValue(terminalForceDarkInLightAtom);
    const appearance = resolveTerminalAppearance(themeConfig.theme, forceDarkInLight);
    const palette = useMemo(() => buildXtermTheme(appearance), [appearance]);

    // Keep latest callbacks in refs so parent re-renders never recreate the PTY/xterm engine.
    const callbacksRef = useRef({
      tabCount,
      onStatusChange,
      onSession,
      onExit,
      onTruncated,
      onError,
      onToggleDock,
      onCloseTab,
      onRestartTab,
      onOpenExternal,
    });
    callbacksRef.current = {
      tabCount,
      onStatusChange,
      onSession,
      onExit,
      onTruncated,
      onError,
      onToggleDock,
      onCloseTab,
      onRestartTab,
      onOpenExternal,
    };

    useEffect(() => {
      callbacksRef.current.onStatusChange?.(status);
    }, [status]);

    // Hot-swap xterm theme whenever app theme or "keep dark in light mode" changes.
    useEffect(() => {
      engineRef.current?.setTheme(palette);
    }, [palette]);

    // Fit cleanly when a hidden drawer or inactive tab becomes visible.
    useEffect(() => {
      if (!active) return;
      const frame = window.requestAnimationFrame(() => {
        engineRef.current?.fitNow();
      });
      return () => window.cancelAnimationFrame(frame);
    }, [active]);

    const writeRaw = useCallback((data: string) => {
      const id = terminalIdRef.current;
      const engine = engineRef.current;
      if (!id || !engine) return;
      engine.focus();
      void terminalBridge.write({ terminalId: id, data }).catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        callbacksRef.current.onError?.(message);
        setStatus("error");
      });
    }, []);

    useImperativeHandle(
      ref,
      () => ({
        runCommand: (command: string) => {
          writeRaw(`${command}\r`);
        },
        insertCommand: (command: string) => {
          writeRaw(command);
        },
        clear: () => {
          engineRef.current?.clear();
          engineRef.current?.focus();
        },
        focus: () => {
          engineRef.current?.focus();
        },
        fit: () => {
          engineRef.current?.fitNow();
        },
        openSearch: () => {
          setSearchOpen(true);
        },
        close: () => {
          const id = terminalIdRef.current;
          terminalIdRef.current = null;
          if (id) {
            void terminalBridge.close({ terminalId: id }).catch(() => {});
          }
          setStatus("closed");
        },
        hasTerminal: () => terminalIdRef.current !== null,
        serialize: () => engineRef.current?.serialize() ?? "",
      }),
      [writeRaw],
    );

    useEffect(() => {
      const container = viewportRef.current;
      if (!container) return;

      if (!terminalBridge.isSupported()) {
        setStatus("unsupported");
        callbacksRef.current.onError?.("终端只能在桌面端使用。");
        return;
      }

      let disposed = false;
      let streamCleanup: (() => void) | null = null;
      let lastSeq = 0;

      const engine = createTerminalEngine(container, palette, {
        onData: (data) => {
          const id = terminalIdRef.current;
          if (!id) return;
          void terminalBridge.write({ terminalId: id, data }).catch((err) => {
            const message = err instanceof Error ? err.message : String(err);
            callbacksRef.current.onError?.(message);
            setStatus("error");
          });
        },
        onResize: (cols, rows) => {
          const id = terminalIdRef.current;
          if (!id) return;
          void terminalBridge.resize({ terminalId: id, cols, rows }).catch(() => {});
        },
        onOpenSearch: () => setSearchOpen(true),
        onToggleDock: () => callbacksRef.current.onToggleDock?.(),
        onCloseActiveTab: () => callbacksRef.current.onCloseTab?.(),
        getTabCount: () => callbacksRef.current.tabCount,
        onSearchResultsChange: (results) => setSearchResults(results),
      });
      engineRef.current = engine;

      const handleEvent = (event: SequencedTerminalEventPayload) => {
        if (disposed) return;
        if (typeof event.seq === "number") {
          if (event.seq <= lastSeq) return;
          lastSeq = event.seq;
        }
        if (event.kind === "data" && event.data) {
          engine.write(event.data);
        } else if (event.kind === "error") {
          const msg = event.message ?? "终端读取错误";
          engine.writeln(`\r\n\x1b[31m终端错误：${msg}\x1b[0m`);
          callbacksRef.current.onError?.(msg);
          setStatus("error");
        } else if (event.kind === "exit") {
          const code = typeof event.exitCode === "number" ? event.exitCode : null;
          const suffix = code !== null ? `，退出码 ${code}` : "";
          engine.writeln(`\r\n\x1b[90m进程已结束${suffix}。\x1b[0m`);
          callbacksRef.current.onExit?.(code);
          setStatus("closed");
        }
      };

      const applyAttachedSnapshot = (snapshot: TerminalAttachResult) => {
        if (disposed) return;
        if (snapshot.truncated) {
          callbacksRef.current.onTruncated?.(true);
        }
        if (!snapshot.alive) {
          callbacksRef.current.onExit?.(snapshot.exitCode);
          setStatus("closed");
        } else {
          setStatus("ready");
        }
      };

      if (existingTerminalId) {
        terminalIdRef.current = existingTerminalId;
        streamCleanup = attachTerminalStream({
          terminalId: existingTerminalId,
          afterSeq: 0,
          onAttached: applyAttachedSnapshot,
          onEvent: handleEvent,
          onError: (err) => {
            if (disposed) return;
            callbacksRef.current.onError?.(err.message);
            setStatus("error");
          },
        });
      } else {
        if (showBanner) {
          if (purpose === "gatewaySetup") {
            engine.writeln("正在启动消息平台接入向导…");
          } else if (purpose === "gatewayStatus") {
            engine.writeln("正在查看消息网关状态…");
          }
        }

        // Subscribe BEFORE calling terminal_start so early output frames are never dropped.
        const earlyBuffer: SequencedTerminalEventPayload[] = [];
        let startedId: string | null = null;
        const earlyUnsub = terminalBridge.subscribeOutput((event) => {
          if (disposed) return;
          if (!startedId) {
            earlyBuffer.push(event);
            return;
          }
          if (event.terminalId === startedId) {
            handleEvent(event);
          }
        });
        streamCleanup = earlyUnsub;

        const dims = engine.getDimensions();
        void startTerminalGuarded(
          { purpose, cols: dims.cols, rows: dims.rows },
          () => disposed,
        )
          .then((result) => {
            if (!result || disposed) return;
            startedId = result.terminalId;
            terminalIdRef.current = result.terminalId;
            callbacksRef.current.onSession?.(result);
            setStatus("ready");

            // Replay any early buffered frames in seq order, and also reconcile against
            // Rust ring buffer via terminal_attach (ignoring attach errors on legacy mocks).
            const bufferedForTab = earlyBuffer
              .splice(0)
              .filter((ev) => ev.terminalId === result.terminalId);

            void terminalBridge
              .attach({ terminalId: result.terminalId, afterSeq: 0 })
              .then((snapshot) => {
                if (disposed) return;
                if (snapshot.truncated) {
                  callbacksRef.current.onTruncated?.(true);
                }
                for (const chunk of snapshot.chunks) {
                  handleEvent(chunk);
                }
                if (typeof snapshot.lastSeq === "number" && snapshot.lastSeq > lastSeq) {
                  lastSeq = snapshot.lastSeq;
                }
                for (const ev of bufferedForTab) {
                  handleEvent(ev);
                }
                if (!snapshot.alive) {
                  callbacksRef.current.onExit?.(snapshot.exitCode);
                  setStatus("closed");
                }
              })
              .catch(() => {
                if (disposed) return;
                for (const ev of bufferedForTab) {
                  handleEvent(ev);
                }
              });

            window.requestAnimationFrame(() => {
              if (!disposed) {
                engine.fitNow();
                if (active) engine.focus();
              }
            });
          })
          .catch((err) => {
            if (disposed) return;
            const message = err instanceof Error ? err.message : String(err);
            engine.writeln(`\r\n\x1b[31m${message}\x1b[0m`);
            callbacksRef.current.onError?.(message);
            setStatus("error");
          });
      }

      return () => {
        disposed = true;
        streamCleanup?.();
        streamCleanup = null;
        // Never kill persistent PTY processes on React unmount; only explicit close()
        // or guarded late-start cancellation calls terminal_close.
        engine.dispose();
        engineRef.current = null;
      };
      // Palette changes are hot-swapped via setTheme(); callbacks live in callbacksRef.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [existingTerminalId, purpose, showBanner]);

    const handleContextMenu = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
      event.preventDefault();
      event.stopPropagation();
      setHasSelection(Boolean(engineRef.current?.hasSelection()));
      setContextMenu({ x: event.clientX, y: event.clientY });
    }, []);

    const handleSearchNext = useCallback((query: TerminalSearchQuery) => {
      engineRef.current?.findNext(query);
    }, []);

    const handleSearchPrev = useCallback((query: TerminalSearchQuery) => {
      engineRef.current?.findPrevious(query);
    }, []);

    const handleSearchClear = useCallback(() => {
      engineRef.current?.clearSearch();
      setSearchResults({ resultIndex: -1, resultCount: 0 });
    }, []);

    const handleSearchClose = useCallback(() => {
      setSearchOpen(false);
      engineRef.current?.focus();
    }, []);

    const wrapperStyle = palette.cssVars as CSSProperties;

    return (
      <div
        className={`${s.surfaceRoot}${className ? ` ${className}` : ""}`}
        style={wrapperStyle}
        data-terminal-surface="true"
        data-terminal-appearance={appearance}
        data-terminal-status={status}
        onContextMenu={handleContextMenu}
      >
        <div ref={viewportRef} className={s.xtermMount} />

        <TerminalSearchBar
          open={searchOpen}
          resultIndex={searchResults.resultIndex}
          resultCount={searchResults.resultCount}
          onSearchNext={handleSearchNext}
          onSearchPrevious={handleSearchPrev}
          onClear={handleSearchClear}
          onClose={handleSearchClose}
        />

        <TerminalContextMenu
          position={contextMenu}
          hasSelection={hasSelection}
          canOpenExternal={terminalBridge.isSupported()}
          onCopy={() => {
            void engineRef.current?.copySelection();
            engineRef.current?.focus();
          }}
          onPaste={() => {
            void engineRef.current?.pasteFromClipboard();
          }}
          onFind={() => setSearchOpen(true)}
          onClear={() => {
            engineRef.current?.clear();
            engineRef.current?.focus();
          }}
          onRestartTab={() => callbacksRef.current.onRestartTab?.()}
          onOpenExternal={() => callbacksRef.current.onOpenExternal?.()}
          onClose={() => setContextMenu(null)}
        />
      </div>
    );
  },
);
