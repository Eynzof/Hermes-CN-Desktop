import { formatShortcut } from "@/lib/shortcut-keys";
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent as ReactDragEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { AiSkillsIcon, DocUploadIcon } from "@hermes/icons";
import { useTheme } from "@hermes/shared-ui";
import { formatOperationError } from "@/lib/error-normalizer";
import {
  detectHostOS,
  type TerminalStartInput,
  type TerminalStartResult,
} from "@/lib/runtime";
import {
  attachTerminalStream,
  startAndAttachTerminalStream,
  terminalBridge,
  writeTerminalClipboardText,
  type SequencedTerminalEventPayload,
  type TerminalAttachResult,
  type TerminalEventMeta,
} from "@/lib/terminal-bridge";
import {
  stepTerminalFontSizeAtom,
  terminalFontSizeAtom,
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
import {
  extractDroppedPathsFromDataTransfer,
  formatDroppedPathsForTerminal,
} from "./terminal-path-utils";
import { TerminalSearchBar } from "./terminal-search-bar";
import {
  buildXtermTheme,
  resolveTerminalAppearance,
} from "./terminal-theme";
import s from "./terminal-workspace.module.css";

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
  /** Optional explicit owner profile (passed to Rust `terminal_start`). */
  profile?: string;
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
  onAttached?: (snapshot: TerminalAttachResult) => void;
  onExit?: (exitCode: number | null) => void;
  onTruncated?: (truncated: boolean) => void;
  onError?: (message: string | null) => void;
  onNotify?: (message: string) => void;
  onCloseTab?: () => void;
  onRestartTab?: () => void;
  onOpenExternal?: () => void;
}

export const EmbeddedTerminal = forwardRef<EmbeddedTerminalHandle, EmbeddedTerminalProps>(
  function EmbeddedTerminal(
    {
      purpose = "shell",
      profile,
      existingTerminalId = null,
      active = true,
      tabCount = 1,
      className,
      showBanner = true,
      onStatusChange,
      onSession,
      onAttached,
      onExit,
      onTruncated,
      onError,
      onNotify,
      onCloseTab,
      onRestartTab,
      onOpenExternal,
    },
    ref,
  ) {
    const surfaceRef = useRef<HTMLDivElement | null>(null);
    const viewportRef = useRef<HTMLDivElement | null>(null);
    const engineRef = useRef<TerminalEngineController | null>(null);
    // Freeze the initial attach ID for this mount instance so receiving a new `terminalId`
    // from `onSession` does not tear down and re-attach an already-live fresh session,
    // while remounting the tab across `/console` <-> right rail attaches cleanly.
    const [mountAttachId] = useState<string | null>(() => existingTerminalId);
    const terminalIdRef = useRef<string | null>(mountAttachId);
    const dragDepthRef = useRef(0);

    const [status, setStatus] = useState<TerminalStatus>("starting");
    const [focused, setFocused] = useState(false);
    const [searchOpen, setSearchOpen] = useState(false);
    const [searchResults, setSearchResults] = useState({ resultIndex: -1, resultCount: 0 });
    const [contextMenu, setContextMenu] = useState<TerminalContextMenuState | null>(null);
    const [selectedText, setSelectedText] = useState("");
    const [dragPreviewPaths, setDragPreviewPaths] = useState<string[] | null>(null);

    const { config: themeConfig } = useTheme();
    const forceDarkInLight = useAtomValue(terminalForceDarkInLightAtom);
    const fontSize = useAtomValue(terminalFontSizeAtom);
    const stepFontSize = useSetAtom(stepTerminalFontSizeAtom);
    const appearance = resolveTerminalAppearance(themeConfig.theme, forceDarkInLight);
    const palette = useMemo(() => buildXtermTheme(appearance), [appearance]);
    const hostOS = detectHostOS();

    // Keep latest callbacks & active flag in refs so parent re-renders never recreate the PTY/xterm engine.
    const callbacksRef = useRef({
      active,
      tabCount,
      appearance,
      fontSize,
      onStatusChange,
      onSession,
      onAttached,
      onExit,
      onTruncated,
      onError,
      onNotify,
      onCloseTab,
      onRestartTab,
      onOpenExternal,
      stepFontSize,
    });
    callbacksRef.current = {
      active,
      tabCount,
      appearance,
      fontSize,
      onStatusChange,
      onSession,
      onAttached,
      onExit,
      onTruncated,
      onError,
      onNotify,
      onCloseTab,
      onRestartTab,
      onOpenExternal,
      stepFontSize,
    };

    useEffect(() => {
      callbacksRef.current.onStatusChange?.(status);
    }, [status]);

    // Hot-swap xterm theme + dynamic minimumContrastRatio (4.5 light / 3.0 dark).
    useEffect(() => {
      engineRef.current?.setTheme(palette);
    }, [palette]);

    // Hot-update xterm font size whenever persisted zoom changes.
    useEffect(() => {
      engineRef.current?.setFontSize(fontSize);
    }, [fontSize]);

    // Fit cleanly when an inactive tab becomes visible.
    useEffect(() => {
      if (!active) return;
      const frame = window.requestAnimationFrame(() => {
        engineRef.current?.fitNow();
      });
      return () => window.cancelAnimationFrame(frame);
    }, [active]);

    const sendInput = useCallback((data: string) => {
      const id = terminalIdRef.current;
      const engine = engineRef.current;
      if (!id || !engine) return;
      void terminalBridge.write({ terminalId: id, data }).catch((err) => {
        // Closing a PTY cancels queued writes. Do not mark a replacement tab as failed.
        if (engineRef.current !== engine || terminalIdRef.current !== id) return;
        const message = formatOperationError(err, "写入终端", "connection");
        callbacksRef.current.onError?.(message);
        setStatus("error");
      });
    }, []);

    const writeRaw = useCallback((data: string) => {
      if (!terminalIdRef.current) return;
      engineRef.current?.focus();
      sendInput(data);
    }, [sendInput]);

    const insertDroppedPaths = useCallback(
      (paths: readonly string[]) => {
        const formatted = formatDroppedPathsForTerminal(paths, hostOS);
        if (!formatted) return;
        writeRaw(formatted);
        callbacksRef.current.onNotify?.(
          paths.length === 1 ? "已填入转义路径" : `已填入 ${paths.length} 个转义路径`,
        );
      },
      [hostOS, writeRaw],
    );

    const handleCopyAskAssistant = useCallback(async () => {
      const text = (engineRef.current?.getSelection() || selectedText).trim();
      if (!text) return;
      const ok = await writeTerminalClipboardText(text);
      engineRef.current?.terminal.clearSelection();
      setSelectedText("");
      const copyShortcut = formatShortcut("C", { os: hostOS });
      callbacksRef.current.onNotify?.(
        ok ? "已复制选中内容，可粘贴到对话提问" : `复制失败，请按 ${copyShortcut} 重试`,
      );
    }, [hostOS, selectedText]);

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

    // Native Tauri OS file-drop support (active tab hit-tested against this terminal surface).
    useEffect(() => {
      if (!active) {
        setDragPreviewPaths(null);
        return;
      }
      const onFileDrop = window.hermesDesktop?.onFileDrop;
      if (!onFileDrop) return;

      const isPointInsideSurface = (position?: { x: number; y: number }): boolean => {
        const el = surfaceRef.current;
        if (!el) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        if (!position) return true;
        return (
          position.x >= rect.left &&
          position.x <= rect.right &&
          position.y >= rect.top &&
          position.y <= rect.bottom
        );
      };

      return onFileDrop((payload) => {
        if (payload.phase === "leave") {
          setDragPreviewPaths(null);
          return;
        }
        if (!isPointInsideSurface(payload.position)) {
          setDragPreviewPaths(null);
          return;
        }
        if (payload.phase === "enter" || payload.phase === "over") {
          setDragPreviewPaths(payload.paths);
          return;
        }
        if (payload.phase === "drop") {
          setDragPreviewPaths(null);
          if (payload.paths.length > 0) {
            insertDroppedPaths(payload.paths);
          }
        }
      });
    }, [active, insertDroppedPaths]);

    useEffect(() => {
      const container = viewportRef.current;
      if (!container) return;

      if (!terminalBridge.isSupported()) {
        setStatus("unsupported");
        return;
      }

      let disposed = false;
      let streamCleanup: (() => void) | null = null;
      let lastSeq = 0;
      let sessionAlive = !mountAttachId;
      let awaitingReplayDrain = true;
      const pendingLiveEvents: SequencedTerminalEventPayload[] = [];

      const engine = createTerminalEngine(container, palette, {
        initialFontSize: callbacksRef.current.fontSize,
        // Keep OSC 10/11 replies disabled until attach replay chunks drain through xterm.
        oscColorReplyEnabled: false,
        onData: (data) => {
          if (sessionAlive) sendInput(data);
        },
        onResize: (cols, rows) => {
          const id = terminalIdRef.current;
          if (!id) return;
          void terminalBridge.resize({ terminalId: id, cols, rows }).catch(() => {});
        },
        onOpenSearch: () => setSearchOpen(true),
        onCloseActiveTab: () => callbacksRef.current.onCloseTab?.(),
        getTabCount: () => callbacksRef.current.tabCount,
        onZoom: (action) => callbacksRef.current.stepFontSize(action),
        onSelectionChange: (text) => setSelectedText(text),
        onFocusChange: (nextFocused) => setFocused(nextFocused),
        onSearchResultsChange: (results) => setSearchResults(results),
      });
      engineRef.current = engine;

      const applyEventToEngine = (event: SequencedTerminalEventPayload) => {
        if (disposed) return;
        if (event.kind === "data" && event.data) {
          engine.write(event.data);
        } else if (event.kind === "error") {
          const msg = event.message ?? "终端读取错误";
          engine.writeln(`\r\n\x1b[31m终端错误：${msg}\x1b[0m`);
          callbacksRef.current.onError?.(msg);
          setStatus("error");
        } else if (event.kind === "exit") {
          sessionAlive = false;
          engine.setOscColorReplyEnabled(false);
          const code = typeof event.exitCode === "number" ? event.exitCode : null;
          const suffix = code !== null ? `，退出码 ${code}` : "";
          engine.writeln(`\r\n\x1b[90m进程已结束${suffix}。\x1b[0m`);
          callbacksRef.current.onExit?.(code);
          setStatus("closed");
        }
      };

      const handleEvent = (
        event: SequencedTerminalEventPayload,
        meta?: TerminalEventMeta,
      ) => {
        if (disposed) return;
        if (typeof event.seq === "number") {
          if (event.seq <= lastSeq) return;
          lastSeq = event.seq;
        }
        if (awaitingReplayDrain && !meta?.isReplay) {
          pendingLiveEvents.push(event);
          return;
        }
        applyEventToEngine(event);
      };

      const applyAttachedSnapshot = (snapshot: TerminalAttachResult) => {
        if (disposed) return;
        sessionAlive = snapshot.alive;
        if (!snapshot.alive) {
          engine.setOscColorReplyEnabled(false);
        }
        callbacksRef.current.onAttached?.(snapshot);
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

      const handleReplayEnd = () => {
        if (disposed) return;
        // Barrier on xterm's async WriteBuffer so all historical chunks finish parsing
        // with OSC color replies suppressed before live events unlock OSC 10/11 replies.
        engine.write("", () => {
          if (disposed) return;
          awaitingReplayDrain = false;
          engine.setOscColorReplyEnabled(sessionAlive);
          for (const queued of pendingLiveEvents.splice(0)) {
            applyEventToEngine(queued);
          }
        });
      };

      if (mountAttachId) {
        terminalIdRef.current = mountAttachId;
        streamCleanup = attachTerminalStream({
          terminalId: mountAttachId,
          afterSeq: 0,
          onAttached: applyAttachedSnapshot,
          onReplayEnd: handleReplayEnd,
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

        const dims = engine.getDimensions();
        const startInput: TerminalStartInput = {
          purpose,
          cols: dims.cols,
          rows: dims.rows,
          appearance: callbacksRef.current.appearance,
          ...(profile?.trim() ? { profile: profile.trim() } : {}),
        };
        streamCleanup = startAndAttachTerminalStream({
          input: startInput,
          onStarted: (result) => {
            if (disposed) return;
            sessionAlive = true;
            terminalIdRef.current = result.terminalId;
            callbacksRef.current.onSession?.(result);
            setStatus("ready");
            window.requestAnimationFrame(() => {
              if (!disposed) {
                engine.fitNow();
                if (callbacksRef.current.active) engine.focus();
              }
            });
          },
          onAttached: applyAttachedSnapshot,
          onReplayEnd: handleReplayEnd,
          onEvent: handleEvent,
          onError: (err) => {
            if (disposed) return;
            sessionAlive = false;
            engine.setOscColorReplyEnabled(false);
            const message = err.message;
            engine.writeln(`\r\n\x1b[31m${message}\x1b[0m`);
            callbacksRef.current.onError?.(message);
            setStatus("error");
          },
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
      // Palette & fontSize hot-swap via setters; callbacks live in callbacksRef.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [mountAttachId, profile, purpose, showBanner, sendInput]);

    const handleDragEnter = useCallback((event: ReactDragEvent<HTMLDivElement>) => {
      const types = Array.from(event.dataTransfer?.types ?? []);
      if (!types.includes("Files") && !types.includes("text/uri-list")) return;
      event.preventDefault();
      event.stopPropagation();
      dragDepthRef.current += 1;
      setDragPreviewPaths(extractDroppedPathsFromDataTransfer(event.dataTransfer));
    }, []);

    const handleDragOver = useCallback((event: ReactDragEvent<HTMLDivElement>) => {
      const types = Array.from(event.dataTransfer?.types ?? []);
      if (!types.includes("Files") && !types.includes("text/uri-list")) return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = "copy";
    }, []);

    const handleDragLeave = useCallback((event: ReactDragEvent<HTMLDivElement>) => {
      event.preventDefault();
      event.stopPropagation();
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) {
        setDragPreviewPaths(null);
      }
    }, []);

    const handleDrop = useCallback(
      (event: ReactDragEvent<HTMLDivElement>) => {
        event.preventDefault();
        event.stopPropagation();
        dragDepthRef.current = 0;
        setDragPreviewPaths(null);
        const paths = extractDroppedPathsFromDataTransfer(event.dataTransfer);
        if (paths.length > 0) {
          insertDroppedPaths(paths);
        }
      },
      [insertDroppedPaths],
    );

    const handleContextMenu = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
      event.preventDefault();
      event.stopPropagation();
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

    const hasSelection = selectedText.trim().length > 0;
    const wrapperStyle = palette.cssVars as CSSProperties;
    const dragSample =
      dragPreviewPaths && dragPreviewPaths.length > 0
        ? formatDroppedPathsForTerminal(dragPreviewPaths.slice(0, 2), hostOS).trim()
        : null;

    return (
      <div
        ref={surfaceRef}
        className={`${s.surfaceRoot}${className ? ` ${className}` : ""}`}
        style={wrapperStyle}
        data-terminal-surface="true"
        data-terminal-appearance={appearance}
        data-terminal-status={status}
        data-focused={focused ? "true" : undefined}
        onContextMenu={handleContextMenu}
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        <div ref={viewportRef} className={s.xtermMount} />

        {status === "unsupported" ? (
          <div className={s.unsupportedNotice} data-testid="terminal-unsupported-notice">
            <span>本地终端仅在桌面端应用中可用。</span>
          </div>
        ) : null}

        {hasSelection && !searchOpen ? (
          <button
            type="button"
            className={s.askAssistantPill}
            data-testid="terminal-ask-assistant-pill"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => void handleCopyAskAssistant()}
            title="复制选中内容，粘贴到对话询问助手"
          >
            <AiSkillsIcon size={12} aria-hidden="true" />
            <span>复制去问助手</span>
          </button>
        ) : null}

        <TerminalSearchBar
          open={searchOpen}
          resultIndex={searchResults.resultIndex}
          resultCount={searchResults.resultCount}
          onSearchNext={handleSearchNext}
          onSearchPrevious={handleSearchPrev}
          onClear={handleSearchClear}
          onClose={handleSearchClose}
        />

        {dragPreviewPaths !== null ? (
          <div className={s.dragOverlay} data-testid="terminal-drag-overlay" aria-hidden="true">
            <div className={s.dragCard}>
              <div className={s.dragIconRing}>
                <DocUploadIcon size={16} aria-hidden="true" />
              </div>
              <div className={s.dragTitle}>松开填入路径</div>
              {dragSample ? <div className={s.dragPath}>{dragSample}</div> : null}
              <div className={s.dragHint}>支持文件或文件夹，自动转义空格</div>
            </div>
          </div>
        ) : null}

        <TerminalContextMenu
          position={contextMenu}
          hasSelection={hasSelection}
          canOpenExternal={terminalBridge.isSupported()}
          onCopy={() => {
            void engineRef.current?.copySelection();
            engineRef.current?.focus();
          }}
          onCopyAskAssistant={() => {
            void handleCopyAskAssistant();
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
