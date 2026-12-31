import { isImeComposingKeyboardEvent, isPrimaryPlatformMod } from "@/lib/shortcut-keys";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching, indentOnInput } from "@codemirror/language";
import {
  highlightSelectionMatches,
  openSearchPanel,
  search,
  searchKeymap,
} from "@codemirror/search";
import { Compartment, EditorState } from "@codemirror/state";
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { useTheme } from "@hermes/shared-ui";
import {
  type ClipboardEvent as ReactClipboardEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
  useEffect,
  useRef,
} from "react";
import { handleEditorCopyEvent } from "./copy-selection";
import { loadEditorLanguage } from "./languages";
import { keepLineEndings } from "./line-endings";
import { createEditorTheme } from "./theme";
import s from "./code-editor.module.css";

const ZH_SEARCH_PHRASES: Record<string, string> = {
  Find: "查找",
  Replace: "替换",
  next: "下一个",
  previous: "上一个",
  all: "全部",
  "match case": "区分大小写",
  "by word": "全词匹配",
  regexp: "正则",
  replace: "替换",
  "replace all": "全部替换",
  close: "关闭",
  "Go to line": "跳转到行",
  go: "跳转",
};

export interface CodeEditorApi {
  focus: () => void;
  openSearch: () => void;
  getScrollTop: () => number;
  setScrollTop: (top: number) => void;
}

export interface CodeEditorProps {
  /** Current text content. In `readOnly` mode, prop updates sync smoothly into
   *  the document; in editable mode, read once at mount (remount via `key` to
   *  load another file or discard a draft). */
  value: string;
  /** File path used for lazy language grammar resolution. */
  filePath: string;
  /** Read-only syntax-highlighted preview when true; spot editor when false. */
  readOnly?: boolean;
  /** Soft-wrap long lines when true; horizontal scroll when false. */
  wrap?: boolean;
  /** Disable edits temporarily (e.g. while save is in flight) without unmounting. */
  disabled?: boolean;
  /** Skip syntax grammar parsing/highlighting (used by large-file protection). */
  disableSyntaxHighlighting?: boolean;
  /** Focus editor on mount (typically true when entering edit mode). */
  autoFocus?: boolean;
  /** Optional scroll position to restore on mount. */
  initialScrollTop?: number;
  /** Accessible label for the editor content area. */
  ariaLabel?: string;
  className?: string;
  apiRef?: RefObject<CodeEditorApi | null>;
  onChange?: (value: string) => void;
  onSave?: () => void;
  onCancel?: () => void;
}

/**
 * CodeMirror 6 code viewer & spot editor for the right-rail file previewer.
 *
 * - Lazy-loads language grammars per file path so startup stays fast.
 * - Adapts seamlessly to all 6 host themes via CSS tokens + reactive compartment.
 * - Pins an opaque line-number gutter so horizontally scrolled code never
 *   bleeds through line numbers.
 * - Guarantees clipboard copy (plain + HTML) never includes line numbers.
 * - Preserves original CRLF/LF/CR line endings across edits and undo/redo.
 */
export function CodeEditor({
  value,
  filePath,
  readOnly = false,
  wrap = false,
  disabled = false,
  disableSyntaxHighlighting = false,
  autoFocus = false,
  initialScrollTop,
  ariaLabel,
  className,
  apiRef,
  onChange,
  onSave,
  onCancel,
}: CodeEditorProps) {
  const { config } = useTheme();
  const activeTheme = config.theme;

  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);

  const languageConf = useRef(new Compartment());
  const themeConf = useRef(new Compartment());
  const wrapConf = useRef(new Compartment());
  const editableConf = useRef(new Compartment());
  const readOnlyStateConf = useRef(new Compartment());

  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  const onCancelRef = useRef(onCancel);
  const readOnlyRef = useRef(readOnly);
  onChangeRef.current = onChange;
  onSaveRef.current = onSave;
  onCancelRef.current = onCancel;
  readOnlyRef.current = readOnly;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const lineEndings = keepLineEndings(value);
    const effectiveReadOnly = readOnly || disabled;

    const state = EditorState.create({
      doc: value,
      extensions: [
        lineNumbers(),
        drawSelection(),
        EditorState.phrases.of(ZH_SEARCH_PHRASES),
        search({ top: true }),
        highlightSelectionMatches(),
        ...(readOnly
          ? []
          : [
              history(),
              lineEndings.extension,
              indentOnInput(),
              bracketMatching(),
              highlightActiveLine(),
              highlightActiveLineGutter(),
            ]),
        keymap.of([
          ...searchKeymap,
          ...(readOnly
            ? []
            : [
                ...defaultKeymap,
                ...historyKeymap,
                indentWithTab,
                {
                  key: "Mod-s",
                  preventDefault: true,
                  run: () => {
                    onSaveRef.current?.();
                    return true;
                  },
                },
                {
                  key: "Escape",
                  run: () => {
                    if (!onCancelRef.current) return false;
                    onCancelRef.current();
                    return true;
                  },
                },
              ]),
        ]),
        languageConf.current.of([]),
        themeConf.current.of(createEditorTheme(activeTheme, disableSyntaxHighlighting)),
        wrapConf.current.of(wrap ? EditorView.lineWrapping : []),
        readOnlyStateConf.current.of(EditorState.readOnly.of(effectiveReadOnly)),
        editableConf.current.of(EditorView.editable.of(!readOnly)),
        EditorView.contentAttributes.of(
          readOnly
            ? {
                tabindex: "0",
                "aria-label": ariaLabel ?? "文件内容预览",
                "aria-readonly": "true",
              }
            : {
                "aria-label": ariaLabel ?? "文件内容编辑器",
              },
        ),
        EditorView.domEventHandlers({
          copy: (event, view) => handleEditorCopyEvent(event, view, readOnlyRef.current),
        }),
        EditorView.updateListener.of((update) => {
          if (!readOnlyRef.current && update.docChanged) {
            onChangeRef.current?.(lineEndings.read(update.state));
          }
        }),
      ],
    });

    const view = new EditorView({ parent: host, state });
    view.dom.querySelector(".cm-gutters")?.setAttribute("aria-hidden", "true");
    viewRef.current = view;

    if (typeof initialScrollTop === "number" && initialScrollTop > 0) {
      view.scrollDOM.scrollTop = initialScrollTop;
    }

    if (apiRef) {
      apiRef.current = {
        focus: () => viewRef.current?.focus(),
        openSearch: () => {
          if (viewRef.current) openSearchPanel(viewRef.current);
        },
        getScrollTop: () => viewRef.current?.scrollDOM.scrollTop ?? 0,
        setScrollTop: (top: number) => {
          if (viewRef.current) viewRef.current.scrollDOM.scrollTop = top;
        },
      };
    }

    if (autoFocus && !readOnly) {
      view.focus();
    }

    return () => {
      view.destroy();
      viewRef.current = null;
      if (apiRef) apiRef.current = null;
    };
    // Mount once per editor session; parent changes `key` when switching files or
    // entering/leaving edit mode. Dynamic options reconfigure via compartments.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Lazy-load and attach language grammar (skipped in large-file plain mode).
  useEffect(() => {
    let cancelled = false;
    const view = viewRef.current;
    if (!view) return;

    if (disableSyntaxHighlighting) {
      view.dispatch({ effects: languageConf.current.reconfigure([]) });
      return;
    }

    void loadEditorLanguage(filePath)
      .then((extension) => {
        if (!cancelled && viewRef.current) {
          viewRef.current.dispatch({
            effects: languageConf.current.reconfigure(extension),
          });
        }
      })
      .catch(() => {
        if (!cancelled && viewRef.current) {
          viewRef.current.dispatch({
            effects: languageConf.current.reconfigure([]),
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [filePath, disableSyntaxHighlighting]);

  // Live theme switch across all 6 themes without losing cursor or draft.
  useEffect(() => {
    viewRef.current?.dispatch({
      effects: themeConf.current.reconfigure(
        createEditorTheme(activeTheme, disableSyntaxHighlighting),
      ),
    });
  }, [activeTheme, disableSyntaxHighlighting]);

  // Live soft-wrap toggle without losing cursor or draft.
  useEffect(() => {
    viewRef.current?.dispatch({
      effects: wrapConf.current.reconfigure(wrap ? EditorView.lineWrapping : []),
    });
  }, [wrap]);

  // Live read-only / saving disabled toggle.
  useEffect(() => {
    const effectiveReadOnly = readOnly || disabled;
    viewRef.current?.dispatch({
      effects: [
        readOnlyStateConf.current.reconfigure(EditorState.readOnly.of(effectiveReadOnly)),
        editableConf.current.reconfigure(EditorView.editable.of(!readOnly)),
      ],
    });
  }, [readOnly, disabled]);

  // In read-only preview mode, reflect live disk reloads smoothly in place.
  useEffect(() => {
    if (!readOnly) return;
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    const normalized = value.replace(/\r\n?/g, "\n");
    if (current === normalized) return;
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: value },
    });
  }, [readOnly, value]);

  // In read-only mode (contenteditable=false), handle Mod-f to open CodeMirror's
  // search bar and Mod-a to select only the code content (excluding gutters and
  // surrounding chrome).
  const handleHostKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!readOnly) return;
    const view = viewRef.current;
    if (!view) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest(".cm-panel")) return;

    if (isImeComposingKeyboardEvent(event) || !isPrimaryPlatformMod(event) || event.altKey || event.shiftKey) return;

    const key = event.key.toLowerCase();
    if (key === "f") {
      event.preventDefault();
      openSearchPanel(view);
      return;
    }

    if (key === "a") {
      event.preventDefault();
      const selection = view.dom.ownerDocument.defaultView?.getSelection();
      if (!selection) return;
      const range = view.dom.ownerDocument.createRange();
      range.selectNodeContents(view.contentDOM);
      selection.removeAllRanges();
      selection.addRange(range);
    }
  };

  // Host-level fallback copy guard: if a drag started in `.cm-gutters` or
  // `.cm-scroller` (outside `.cm-content`), the copy event bubbles here instead
  // of hitting `view.contentDOM`. Still exclude panel inputs (search box).
  const handleHostCopy = (event: ReactClipboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented) return;
    const view = viewRef.current;
    if (!view) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest(".cm-panel")) return;
    handleEditorCopyEvent(event.nativeEvent, view, readOnlyRef.current);
  };

  return (
    <div
      ref={hostRef}
      className={className ? `${s.host} ${className}` : s.host}
      data-testid="codemirror-editor"
      data-editor-mode={readOnly ? "readonly" : "edit"}
      data-editor-wrap={wrap ? "true" : "false"}
      data-editor-theme={activeTheme}
      onCopy={handleHostCopy}
      onKeyDown={handleHostKeyDown}
    />
  );
}
