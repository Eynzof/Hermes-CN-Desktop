import { Terminal, type IDisposable } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon, type ISearchOptions, type ISearchResultChangeEvent } from "@xterm/addon-search";
import { SerializeAddon } from "@xterm/addon-serialize";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebLinksAddon } from "@xterm/addon-web-links";
import type { WebglAddon } from "@xterm/addon-webgl";
import "@xterm/xterm/css/xterm.css";
import { openExternalUrl } from "@/lib/external-links";
import { detectHostOS } from "@/lib/runtime";
import { readTerminalClipboardText, writeTerminalClipboardText } from "@/lib/terminal-bridge";
import { clampTerminalFontSize, DEFAULT_TERMINAL_FONT_SIZE } from "@/stores/terminal";
import { attachTerminalImeGuard } from "./terminal-ime";
import { attachWebkitTextInput } from "./terminal-webkit-input";
import {
  createTerminalKeyEventHandler,
  mirrorTerminalSelection,
  type TerminalZoomAction,
} from "./terminal-shortcuts";
import { formatOscColorReply, type TerminalThemePalette } from "./terminal-theme";
import { isAppleWebKitEngine, probeWebglSupport, releaseWebglContexts } from "./terminal-webgl-gate";

export const RESIZE_DEBOUNCE_MS = 80;
export const TERMINAL_FONT_SIZE = DEFAULT_TERMINAL_FONT_SIZE;
export const TERMINAL_LINE_HEIGHT = 1.4;
export const TERMINAL_SCROLLBACK = 10_000;

export interface TerminalEngineCallbacks {
  initialFontSize?: number;
  /** Whether OSC 10/11 color queries emit replies immediately (defaults to true; set false during attach replay). */
  oscColorReplyEnabled?: boolean;
  onData: (data: string) => void;
  onResize: (cols: number, rows: number) => void;
  onOpenSearch: () => void;
  onCloseActiveTab: () => void;
  getTabCount: () => number;
  onZoom?: (action: TerminalZoomAction) => void;
  onSelectionChange?: (selection: string) => void;
  onFocusChange?: (focused: boolean) => void;
  onSearchResultsChange?: (results: ISearchResultChangeEvent) => void;
}

export interface TerminalSearchQuery {
  term: string;
  caseSensitive?: boolean;
  regex?: boolean;
}

export interface TerminalEngineController {
  readonly terminal: Terminal;
  write: (data: string, callback?: () => void) => void;
  writeln: (data: string) => void;
  paste: (text: string) => void;
  clear: () => void;
  focus: () => void;
  fitNow: () => { cols: number; rows: number };
  setTheme: (palette: TerminalThemePalette) => void;
  setFontSize: (fontSize: number) => void;
  setOscColorReplyEnabled: (enabled: boolean) => void;
  getSelection: () => string;
  hasSelection: () => boolean;
  copySelection: () => Promise<boolean>;
  pasteFromClipboard: () => Promise<boolean>;
  selectAll: () => void;
  findNext: (query: TerminalSearchQuery) => boolean;
  findPrevious: (query: TerminalSearchQuery) => boolean;
  clearSearch: () => void;
  serialize: () => string;
  getDimensions: () => { cols: number; rows: number };
  getRendererKind: () => "webgl" | "dom";
  dispose: () => void;
}

function resolveMonoFontFamily(container: HTMLElement): string {
  const fromToken = getComputedStyle(container).getPropertyValue("--h-font-mono").trim();
  return (
    fromToken ||
    'ui-monospace, "SF Mono", "Symbols Nerd Font Mono", "JetBrains Mono", Menlo, Monaco, Consolas, monospace'
  );
}

/**
 * Mount a full xterm.js v6 terminal engine with Unicode11, Search, Serialize,
 * WebLinks, OSC 10/11 dynamic color query responses, appearance-aware contrast
 * protection (4.5 light / 3.0 dark), font-size scaling, platform-gated WebGL2,
 * font prewarm, rAF initial fit, and 80ms debounced ResizeObserver.
 */
export function createTerminalEngine(
  container: HTMLElement,
  initialPalette: TerminalThemePalette,
  callbacks: TerminalEngineCallbacks,
): TerminalEngineController {
  let disposed = false;
  let currentPalette = initialPalette;
  let currentFontSize = clampTerminalFontSize(callbacks.initialFontSize ?? TERMINAL_FONT_SIZE);
  let oscColorReplyEnabled = callbacks.oscColorReplyEnabled ?? true;
  let rendererKind: "webgl" | "dom" = "dom";
  let webglAddon: WebglAddon | null = null;
  let lastReportedCols = 0;
  let lastReportedRows = 0;
  let resizeTimer: number | null = null;
  let initialFitFrame: number | null = null;
  const disposables: IDisposable[] = [];

  const term = new Terminal({
    allowProposedApi: true,
    cursorBlink: true,
    cursorStyle: "bar",
    cursorInactiveStyle: "outline",
    fontFamily: resolveMonoFontFamily(container),
    fontSize: currentFontSize,
    lineHeight: TERMINAL_LINE_HEIGHT,
    letterSpacing: 0,
    minimumContrastRatio: currentPalette.minimumContrastRatio,
    scrollback: TERMINAL_SCROLLBACK,
    convertEol: false,
    theme: currentPalette.xterm,
  });

  const fitAddon = new FitAddon();
  const unicode11Addon = new Unicode11Addon();
  const searchAddon = new SearchAddon();
  const serializeAddon = new SerializeAddon();
  const webLinksAddon = new WebLinksAddon((_event, uri) => {
    void openExternalUrl(uri);
  });

  term.loadAddon(fitAddon);
  term.loadAddon(unicode11Addon);
  term.unicode.activeVersion = "11";
  term.loadAddon(searchAddon);
  term.loadAddon(serializeAddon);
  term.loadAddon(webLinksAddon);

  // Answer OSC 10 (foreground) and OSC 11 (background) color queries only for live
  // sessions (suppressed during terminal_attach history replay and after PTY exit).
  disposables.push(
    term.parser.registerOscHandler(10, (data) => {
      if (data.trim() !== "?") return false;
      if (!disposed && oscColorReplyEnabled) {
        const fg = currentPalette.xterm.foreground ?? "#18181b";
        callbacks.onData(`\x1b]10;${formatOscColorReply(fg)}\x1b\\`);
      }
      return true;
    }),
  );
  disposables.push(
    term.parser.registerOscHandler(11, (data) => {
      if (data.trim() !== "?") return false;
      if (!disposed && oscColorReplyEnabled) {
        const bg = currentPalette.xterm.background ?? "#ffffff";
        callbacks.onData(`\x1b]11;${formatOscColorReply(bg)}\x1b\\`);
      }
      return true;
    }),
  );

  term.open(container);

  const onFocusIn = () => {
    if (!disposed) callbacks.onFocusChange?.(true);
  };
  const onFocusOut = (event: FocusEvent) => {
    if (disposed) return;
    if (event.relatedTarget instanceof Node && container.contains(event.relatedTarget)) {
      return;
    }
    callbacks.onFocusChange?.(false);
  };
  container.addEventListener("focusin", onFocusIn);
  container.addEventListener("focusout", onFocusOut);

  const imeGuard = attachTerminalImeGuard(
    container,
    () => {
      if (!disposed) term.focus();
    },
    {
      onClearSelection: () => {
        if (!disposed) term.clearSelection();
      },
    },
  );

  const copySelection = async (): Promise<boolean> => {
    const selected = term.getSelection();
    if (!selected) return false;
    const ok = await writeTerminalClipboardText(selected);
    term.clearSelection();
    return ok;
  };

  const pasteFromClipboard = async (): Promise<boolean> => {
    const text = await readTerminalClipboardText();
    if (!text || disposed) return false;
    term.paste(text);
    term.focus();
    return true;
  };

  const clearTerminal = () => {
    if (disposed) return;
    term.clearSelection();
    term.clear();
  };

  const hostOS = detectHostOS();
  const handleShortcut = createTerminalKeyEventHandler({
    hostOS,
    isComposing: imeGuard.isComposing,
    hasSelection: () => term.hasSelection(),
    getTabCount: callbacks.getTabCount,
    onClear: clearTerminal,
    onCopySelection: () => {
      void copySelection();
    },
    onPaste: () => {
      void pasteFromClipboard();
    },
    onSelectAll: () => term.selectAll(),
    onOpenSearch: callbacks.onOpenSearch,
    onCloseActiveTab: callbacks.onCloseActiveTab,
    onZoom: callbacks.onZoom,
  });
  const onData = (data: string) => {
    if (!disposed) callbacks.onData(data);
  };
  if (hostOS === "macos" && term.textarea && isAppleWebKitEngine(navigator.userAgent)) {
    disposables.push(attachWebkitTextInput(container, term, imeGuard.isComposing, handleShortcut, onData));
  } else {
    term.attachCustomKeyEventHandler(handleShortcut);
    disposables.push(term.onData(onData));
  }

  disposables.push(
    term.onSelectionChange(() => {
      const selected = term.getSelection();
      mirrorTerminalSelection(container, selected, imeGuard.isComposing());
      if (!disposed) callbacks.onSelectionChange?.(selected);
    }),
  );

  if (callbacks.onSearchResultsChange) {
    disposables.push(
      searchAddon.onDidChangeResults((results) => {
        if (!disposed) callbacks.onSearchResultsChange?.(results);
      }),
    );
  }

  const performFit = (notifyBackend: boolean): { cols: number; rows: number } => {
    if (disposed) return { cols: term.cols, rows: term.rows };
    const rect = container.getBoundingClientRect();
    if (rect.width < 16 || rect.height < 16) {
      return { cols: term.cols, rows: term.rows };
    }
    try {
      fitAddon.fit();
    } catch {
      // Container may be transitioning visibility; next observer tick recovers.
    }
    const cols = term.cols;
    const rows = term.rows;
    if (notifyBackend && (cols !== lastReportedCols || rows !== lastReportedRows)) {
      lastReportedCols = cols;
      lastReportedRows = rows;
      callbacks.onResize(cols, rows);
    }
    return { cols, rows };
  };

  const scheduleDebouncedFit = () => {
    if (disposed) return;
    if (resizeTimer !== null) {
      window.clearTimeout(resizeTimer);
    }
    resizeTimer = window.setTimeout(() => {
      resizeTimer = null;
      performFit(true);
    }, RESIZE_DEBOUNCE_MS);
  };

  const resizeObserver =
    typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(() => {
          scheduleDebouncedFit();
        })
      : null;
  resizeObserver?.observe(container);

  // First-frame rAF measurement (no 250ms blind delay) + font readiness re-measure.
  initialFitFrame = window.requestAnimationFrame(() => {
    initialFitFrame = null;
    performFit(true);
  });

  const fonts = typeof document !== "undefined" ? document.fonts : undefined;
  if (fonts) {
    const primaryFont = resolveMonoFontFamily(container).split(",")[0]?.trim();
    const warmup = primaryFont
      ? Promise.allSettled([
          fonts.load(`${currentFontSize}px ${primaryFont}`),
          fonts.ready,
        ])
      : fonts.ready;
    void Promise.resolve(warmup).then(() => {
      if (disposed) return;
      term.options.fontFamily = resolveMonoFontFamily(container);
      performFit(true);
    });
  }

  // Platform-gated WebGL2 acceleration: Windows WebView2 / Linux hardware GPU only.
  const webglProbe = probeWebglSupport();
  if (webglProbe.supported) {
    void import("@xterm/addon-webgl")
      .then(({ WebglAddon: WebglAddonCtor }) => {
        if (disposed) return;
        const addon = new WebglAddonCtor();
        const lossDisposable = addon.onContextLoss(() => {
          try {
            addon.dispose();
          } catch {
            // Ignore disposal error after context loss.
          }
          if (webglAddon === addon) {
            webglAddon = null;
            rendererKind = "dom";
          }
        });
        disposables.push(lossDisposable);
        term.loadAddon(addon);
        webglAddon = addon;
        rendererKind = "webgl";
      })
      .catch(() => {
        rendererKind = "dom";
      });
  }

  const buildSearchOptions = (query: TerminalSearchQuery): ISearchOptions => ({
    caseSensitive: Boolean(query.caseSensitive),
    regex: Boolean(query.regex),
    decorations: currentPalette.searchDecorations,
  });

  return {
    terminal: term,
    write: (data: string, callback?: () => void) => {
      if (disposed) return;
      if (callback) {
        term.write(data, callback);
      } else {
        term.write(data);
      }
    },
    writeln: (data: string) => {
      if (!disposed) term.writeln(data);
    },
    paste: (text: string) => {
      if (!disposed) term.paste(text);
    },
    clear: clearTerminal,
    focus: () => {
      if (!disposed) term.focus();
    },
    fitNow: () => performFit(true),
    setTheme: (palette: TerminalThemePalette) => {
      currentPalette = palette;
      if (!disposed) {
        term.options.theme = palette.xterm;
        term.options.minimumContrastRatio = palette.minimumContrastRatio;
      }
    },
    setFontSize: (fontSize: number) => {
      const clamped = clampTerminalFontSize(fontSize);
      if (clamped === currentFontSize) return;
      currentFontSize = clamped;
      if (!disposed) {
        term.options.fontSize = clamped;
        performFit(true);
      }
    },
    setOscColorReplyEnabled: (enabled: boolean) => {
      oscColorReplyEnabled = enabled;
    },
    getSelection: () => (disposed ? "" : term.getSelection()),
    hasSelection: () => (disposed ? false : term.hasSelection()),
    copySelection,
    pasteFromClipboard,
    selectAll: () => {
      if (!disposed) term.selectAll();
    },
    findNext: (query: TerminalSearchQuery) => {
      if (disposed || !query.term) {
        searchAddon.clearDecorations();
        return false;
      }
      try {
        return searchAddon.findNext(query.term, buildSearchOptions(query));
      } catch {
        return false;
      }
    },
    findPrevious: (query: TerminalSearchQuery) => {
      if (disposed || !query.term) {
        searchAddon.clearDecorations();
        return false;
      }
      try {
        return searchAddon.findPrevious(query.term, buildSearchOptions(query));
      } catch {
        return false;
      }
    },
    clearSearch: () => {
      if (!disposed) searchAddon.clearDecorations();
    },
    serialize: () => (disposed ? "" : serializeAddon.serialize()),
    getDimensions: () => ({ cols: term.cols, rows: term.rows }),
    getRendererKind: () => rendererKind,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      container.removeEventListener("focusin", onFocusIn);
      container.removeEventListener("focusout", onFocusOut);
      if (resizeTimer !== null) {
        window.clearTimeout(resizeTimer);
        resizeTimer = null;
      }
      if (initialFitFrame !== null) {
        window.cancelAnimationFrame(initialFitFrame);
        initialFitFrame = null;
      }
      resizeObserver?.disconnect();
      imeGuard.dispose();
      for (const item of disposables) {
        try {
          item.dispose();
        } catch {
          // Ignore disposable cleanup failures.
        }
      }
      disposables.length = 0;
      if (webglAddon) {
        releaseWebglContexts(container);
        try {
          webglAddon.dispose();
        } catch {
          // Ignore WebGL addon teardown failures.
        }
        webglAddon = null;
      }
      term.dispose();
    },
  };
}
