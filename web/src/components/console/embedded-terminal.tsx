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
  type TerminalAppearance,
} from "./terminal-theme";
import s from "./terminal-workspace.module.css";

export type { TerminalPurpose, TerminalStatus };

/** Forward-compatible input shape carrying optional `appearance` for H285a Rust backend. */
type TerminalStartInputWithAppearance = TerminalStartInput & {
  appearance?: TerminalAppearance;
};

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
  onNotify?: (message: string) => void;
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
      callbacksRef.current.onNotify?.(
        ok ? "已复制选中输出，可直接粘贴到对话询问助手" : "复制失败，请手动使用 ⌘C 复制",
      );
    }, [selectedText]);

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

      const engine = createTerminalEngine(container, palette, {
        initialFontSize: callbacksRef.current.fontSize,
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
        onCloseActiveTab: () => callbacksRef.current.onCloseTab?.(),
        getTabCount: () => callbacksRef.current.tabCount,
        onZoom: (action) => callbacksRef.current.stepFontSize(action),
        onSelectionChange: (text) => setSelectedText(text),
        onFocusChange: (nextFocused) => setFocused(nextFocused),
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

      if (mountAttachId) {
        terminalIdRef.current = mountAttachId;
        streamCleanup = attachTerminalStream({
          terminalId: mountAttachId,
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

        const dims = engine.getDimensions();
        const startInput: TerminalStartInputWithAppearance = {
          purpose,
          cols: dims.cols,
          rows: dims.rows,
          appearance: callbacksRef.current.appearance,
        };
        streamCleanup = startAndAttachTerminalStream({
          input: startInput,
          onStarted: (result) => {
            if (disposed) return;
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
          onEvent: handleEvent,
          onError: (err) => {
            if (disposed) return;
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
    }, [mountAttachId, purpose, showBanner]);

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
            <span>本地内置终端仅在桌面端应用中可用。</span>
            <span className={s.unsupportedSub}>
              社区版桌面端会自动挂载内置 hermes 内核环境与运行目录。
            </span>
          </div>
        ) : null}

        {hasSelection && !searchOpen ? (
          <button
            type="button"
            className={s.askAssistantPill}
            data-testid="terminal-ask-assistant-pill"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => void handleCopyAskAssistant()}
            title="复制选中输出并粘贴到对话让助手排查"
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
              <div className={s.dragTitle}>松开以自动填入转义路径</div>
              {dragSample ? <div className={s.dragPath}>{dragSample}</div> : null}
              <div className={s.dragHint}>拖入文件或文件夹，自动转义空格与中文路径</div>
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
