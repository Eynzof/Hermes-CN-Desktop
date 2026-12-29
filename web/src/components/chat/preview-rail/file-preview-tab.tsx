import {
  Fragment,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useAtomValue, useSetAtom } from "jotai";
import {
  ChatCopyIcon,
  ChatEditIcon,
  ChatWrapIcon,
  CtrlCheckIcon,
  CtrlChevronUpIcon,
  CtrlMinusIcon,
  CtrlPlusIcon,
  DocCodeIcon,
  DocFileIcon,
  DocFolderIcon,
  DocFolderOpenIcon,
  ImRefreshIcon,
  NavExternalIcon,
  SysShieldAlertIcon,
  SysWarnIcon,
  UiEyeIcon,
} from "@hermes/icons";
import { LoadingIndicator, LoadingState } from "@hermes/shared-ui";
import { useFsList } from "@/hooks/use-fs-list";
import type { FilePreview } from "@/lib/runtime";
import {
  buildBreadcrumbs,
  formatBytes,
  fsListErrorText,
  isStaleOnDisk,
  parentDir,
  UNSAVED_DISCARD_CONFIRM,
} from "@/lib/preview-rail";
import { useConfirm } from "@/lib/use-confirm";
import { MarkdownText } from "@/components/chat/markdown-renderer";
import {
  canEditClassification,
  classifyFilePreview,
  LARGE_FILE_READONLY_BYTES,
  type FilePreviewClassification,
} from "@/components/chat/code-editor/file-guard";
import { editorLanguageLabel } from "@/components/chat/code-editor/language-meta";
import { readWrapPreference, writeWrapPreference } from "@/components/chat/code-editor/wrap-preference";
import type { CodeEditorApi } from "@/components/chat/code-editor/code-editor";
import { previewEditorDirtyAtom } from "@/stores/preview-rail";
import {
  FileBrowserEntryRow,
  FileBrowserFeedbackBar,
  FileEntryContextMenu,
  useFileEntryActions,
} from "./file-entry-menu";
import s from "./preview-rail.module.css";

// Lazy-load the CodeMirror 6 editor chunk so opening chat detail without the
// file previewer never downloads or parses CodeMirror core.
const LazyCodeEditor = lazy(() =>
  import("@/components/chat/code-editor/code-editor").then((mod) => ({
    default: mod.CodeEditor,
  })),
);

interface FilePreviewTabProps {
  workspaceRoot: string;
  filePath: string | null;
  onSelectFile: (path: string | null) => void;
}

type MarkdownViewMode = "preview" | "source";

const IMAGE_ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3] as const;

function basename(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

// Debounced read so a burst of native file-change events (the upstream uses a
// 200ms FILE_RELOAD_DEBOUNCE_MS) collapses into one re-read.
const RELOAD_DEBOUNCE_MS = 200;

// Draggable split between the directory browser and the file content.
const BROWSER_DEFAULT_HEIGHT = 200;
const BROWSER_MIN_HEIGHT = 72;
const BROWSER_MIN_BOTTOM = 120;
const SPLITTER_HEIGHT = 8;

export function FilePreviewTab({ workspaceRoot, filePath, onSelectFile }: FilePreviewTabProps) {
  const [dir, setDir] = useState(workspaceRoot);
  // Switching to another file resets the editor and would silently drop an
  // unsaved draft — confirm first (the atom is written by the editor below).
  const editorDirty = useAtomValue(previewEditorDirtyAtom);
  const { confirm } = useConfirm();

  // 统一替代 window.confirm 的草稿丢弃确认（Tauri webview 下原生脚本对话框不可靠）。
  const confirmDiscardDraft = useCallback(async () => {
    return confirm({
      title: "放弃未保存的修改",
      body: UNSAVED_DISCARD_CONFIRM,
      confirmLabel: "放弃修改",
      danger: true,
    });
  }, [confirm]);

  // Reset the browser to the workspace root whenever the session's workspace changes.
  useEffect(() => {
    setDir(workspaceRoot);
  }, [workspaceRoot]);

  const list = useFsList(dir, { enabled: Boolean(dir) });
  const entryActions = useFileEntryActions({
    workspaceRoot,
    filePath,
    onSelectFile,
    onRefreshList: list.refetch,
  });
  const entries = useMemo(() => {
    const items = list.data?.entries ?? [];
    return [...items].sort((a, b) => {
      if (a.is_dir !== b.is_dir) return a.is_dir ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
  }, [list.data?.entries]);
  // Derive the parent client-side: `/api/fs/list` no longer returns `parent`.
  const parent = useMemo(() => parentDir(dir), [dir]);
  const canGoUp = Boolean(dir && workspaceRoot && dir !== workspaceRoot && parent);
  const crumbs = useMemo(() => buildBreadcrumbs(dir), [dir]);

  // Draggable split between the directory browser (top) and the content (below).
  const layoutRef = useRef<HTMLDivElement>(null);
  const splitterCleanupRef = useRef<(() => void) | null>(null);
  const [browserHeight, setBrowserHeight] = useState(BROWSER_DEFAULT_HEIGHT);
  useEffect(() => () => { splitterCleanupRef.current?.(); }, []);
  const onSplitterDown = useCallback(
    (event: ReactPointerEvent) => {
      event.preventDefault();
      splitterCleanupRef.current?.();
      const layout = layoutRef.current;
      if (!layout) return;
      const maxTop = layout.getBoundingClientRect().height - BROWSER_MIN_BOTTOM - SPLITTER_HEIGHT;
      const startY = event.clientY;
      const startHeight = browserHeight;
      let pending = startHeight;
      let rafId = 0;
      const commit = () => {
        rafId = 0;
        setBrowserHeight((prev) => (prev === pending ? prev : pending));
      };
      const onMove = (move: PointerEvent) => {
        pending = Math.max(BROWSER_MIN_HEIGHT, Math.min(startHeight + (move.clientY - startY), maxTop));
        if (typeof window.requestAnimationFrame !== "function") {
          commit();
          return;
        }
        if (!rafId) rafId = window.requestAnimationFrame(commit);
      };
      const finish = (flush: boolean) => {
        if (rafId) {
          window.cancelAnimationFrame(rafId);
          rafId = 0;
        }
        if (flush) commit();
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
        splitterCleanupRef.current = null;
      };
      const onUp = () => finish(true);
      const onCancel = () => finish(false);
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
      splitterCleanupRef.current = () => finish(false);
    },
    [browserHeight],
  );

  const [preview, setPreview] = useState<FilePreview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  // Bumped after a save / discard so the read effect re-runs immediately,
  // without waiting for the (debounced) native file watcher.
  const [reloadTick, setReloadTick] = useState(0);
  const lastLoadedPathRef = useRef<string | null>(null);

  useEffect(() => {
    if (!filePath || !workspaceRoot) {
      lastLoadedPathRef.current = null;
      setPreview(null);
      setLoadError(null);
      return;
    }

    if (lastLoadedPathRef.current !== filePath) {
      lastLoadedPathRef.current = filePath;
      setPreview(null);
      setLoadError(null);
    }

    let cancelled = false;
    let watchId: string | null = null;
    let debounce: number | null = null;

    const read = () => {
      const bridge = window.hermesDesktop;
      if (!bridge?.readWorkspaceFile) {
        setLoadError("文件预览需要在桌面端中使用。");
        return;
      }
      setLoading(true);
      bridge
        .readWorkspaceFile({ path: filePath, root: workspaceRoot })
        .then((res) => {
          if (cancelled) return;
          setPreview(res);
          setLoadError(null);
        })
        .catch((err) => {
          if (cancelled) return;
          setPreview(null);
          setLoadError(err instanceof Error ? err.message : String(err));
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    };

    read();

    // Live watch: re-read (debounced) on every change to the selected file.
    void window.hermesDesktop?.watchPreviewFile?.({ path: filePath })
      .then((res) => {
        if (cancelled) {
          void window.hermesDesktop?.stopPreviewFileWatch?.({ watchId: res.watchId });
          return;
        }
        watchId = res.watchId;
      })
      .catch(() => {});

    const unsubscribe = window.hermesDesktop?.onPreviewFileChanged?.((payload) => {
      if (payload.path !== filePath && payload.watchId !== watchId) return;
      if (debounce !== null) window.clearTimeout(debounce);
      debounce = window.setTimeout(read, RELOAD_DEBOUNCE_MS);
    });

    return () => {
      cancelled = true;
      if (debounce !== null) window.clearTimeout(debounce);
      unsubscribe?.();
      if (watchId) void window.hermesDesktop?.stopPreviewFileWatch?.({ watchId });
    };
  }, [filePath, workspaceRoot, reloadTick]);

  if (!workspaceRoot) {
    return (
      <div className={s.empty}>
        <DocFolderIcon size={24} aria-hidden />
        <p>本会话还没有关联工作区，无法浏览文件。</p>
      </div>
    );
  }

  return (
    <div className={s.fileLayout} ref={layoutRef}>
      <div className={s.fileBrowser} style={{ height: browserHeight }}>
        <nav className={s.breadcrumb} aria-label="目录路径">
          {crumbs.map((crumb, index) => {
            const isLast = index === crumbs.length - 1;
            const showSep = index > 0 && crumbs[index - 1]?.path !== "/";
            return (
              <Fragment key={crumb.path}>
                {showSep ? <span className={s.crumbSep}>/</span> : null}
                {isLast ? (
                  <span className={s.crumbCurrent}>{crumb.label}</span>
                ) : (
                  <button
                    type="button"
                    className={s.crumbItem}
                    onClick={() => setDir(crumb.path)}
                    title={crumb.path}
                  >
                    {crumb.label}
                  </button>
                )}
              </Fragment>
            );
          })}
        </nav>
        {canGoUp ? (
          <button
            type="button"
            className={s.fileEntry}
            onClick={() => parent && setDir(parent)}
          >
            <CtrlChevronUpIcon size={16} className={s.fileEntryIcon} aria-hidden />
            ..
          </button>
        ) : null}
        <FileBrowserFeedbackBar feedback={entryActions.feedback} />
        {list.isLoading ? <LoadingState variant="inline" label="正在加载目录…" /> : null}
        {entries.map((entry) => (
          <FileBrowserEntryRow
            key={entry.path}
            entry={entry}
            active={entry.path === filePath}
            menuOpen={entryActions.menu?.entry.path === entry.path}
            disabled={entryActions.deletingPath === entry.path}
            onOpenMenu={entryActions.openMenuAt}
            onClick={() => {
              if (entry.is_dir) {
                setDir(entry.path);
                return;
              }
              if (entry.path === filePath) return;
              if (editorDirty) {
                void (async () => {
                  if (await confirmDiscardDraft()) onSelectFile(entry.path);
                })();
                return;
              }
              onSelectFile(entry.path);
            }}
          />
        ))}
        <FileEntryContextMenu
          menu={entryActions.menu}
          canOpenDefault={entryActions.canOpenDefault}
          canReveal={entryActions.canReveal}
          canDelete={entryActions.menu ? entryActions.canDeleteEntry(entryActions.menu.entry) : false}
          onClose={entryActions.closeMenu}
          onOpenDefault={(entry) => void entryActions.handleOpenDefault(entry)}
          onReveal={(entry) => void entryActions.handleReveal(entry)}
          onCopyPath={(entry) => void entryActions.handleCopyPath(entry)}
          onDelete={(entry) => void entryActions.handleDelete(entry)}
        />
        {list.isError || list.data?.error ? (
          <div className={s.crumb}>{fsListErrorText(list.data?.error)}</div>
        ) : !list.isLoading && entries.length === 0 ? (
          <div className={s.crumb}>空目录</div>
        ) : null}
      </div>

      <div
        className={s.splitter}
        role="separator"
        aria-orientation="horizontal"
        aria-label="调整目录与内容的高度"
        onPointerDown={onSplitterDown}
      >
        <div className={s.splitterGrip} />
      </div>

      <div className={s.fileLower}>
        {filePath ? (
          <FileViewer
            path={filePath}
            workspaceRoot={workspaceRoot}
            preview={preview}
            error={loadError}
            loading={loading}
            onReload={() => setReloadTick((tick) => tick + 1)}
          />
        ) : (
          <div className={s.empty}>
            <DocFileIcon size={24} aria-hidden />
            <p>从上方选择一个文件预览。修改磁盘上的文件后，这里会自动刷新。</p>
          </div>
        )}
      </div>
    </div>
  );
}

function isTypableElement(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return (el as HTMLElement).isContentEditable === true;
}

function ProtectedFileCard({
  kind,
  path,
  byteSize,
  onAllowLossyView,
}: {
  kind: "binary" | "non-utf8";
  path: string;
  byteSize: number;
  onAllowLossyView?: () => void;
}) {
  const [copiedPath, setCopiedPath] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  const canOpenExternally = typeof window.hermesDesktop?.openWorkspacePath === "function";
  const folderPath = useMemo(() => parentDir(path), [path]);

  const handleOpenExternal = useCallback(async (targetPath: string) => {
    setOpenError(null);
    try {
      await window.hermesDesktop?.openWorkspacePath?.({ path: targetPath });
    } catch (err) {
      setOpenError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const handleCopyPath = useCallback(async () => {
    try {
      await navigator.clipboard?.writeText(path);
      setCopiedPath(true);
      window.setTimeout(() => setCopiedPath(false), 1500);
    } catch {
      // Clipboard unavailable in restricted context
    }
  }, [path]);

  const isBinary = kind === "binary";

  return (
    <div className={s.protectedCard} role="status" data-protected-kind={kind}>
      {isBinary ? (
        <SysWarnIcon size={24} className={s.protectedIcon} aria-hidden />
      ) : (
        <SysShieldAlertIcon size={24} className={s.protectedIcon} aria-hidden />
      )}
      <div className={s.protectedTitle}>
        {isBinary ? "二进制文件（只读保护）" : "非 UTF-8 编码文件（只读保护）"}
      </div>
      <p className={s.protectedBody}>
        {isBinary
          ? `检测到二进制内容（${formatBytes(byteSize)}）。为避免乱码和误写破坏原文件，内置代码编辑器不支持直接预览或编辑。`
          : `检测到文件包含非法 UTF-8 字节（可能为 GBK、GB18030、UTF-16 等编码，大小 ${formatBytes(byteSize)}）。为避免乱码以及保存时破坏原编码，已锁定为只读保护模式。`}
      </p>
      <code className={s.protectedPath} title={path}>
        {path}
      </code>
      <div className={s.protectedActions}>
        {canOpenExternally ? (
          <button
            type="button"
            className={s.protectedBtn}
            data-variant="primary"
            onClick={() => void handleOpenExternal(path)}
          >
            <NavExternalIcon size={12} aria-hidden />
            使用外部程序打开
          </button>
        ) : null}
        {canOpenExternally && folderPath ? (
          <button
            type="button"
            className={s.protectedBtn}
            onClick={() => void handleOpenExternal(folderPath)}
          >
            <DocFolderOpenIcon size={12} aria-hidden />
            打开所在目录
          </button>
        ) : null}
        <button
          type="button"
          className={s.protectedBtn}
          onClick={() => void handleCopyPath()}
        >
          {copiedPath ? <CtrlCheckIcon size={12} aria-hidden /> : <ChatCopyIcon size={12} aria-hidden />}
          {copiedPath ? "已复制路径" : "复制文件路径"}
        </button>
        {!isBinary && onAllowLossyView ? (
          <button
            type="button"
            className={s.protectedLinkBtn}
            onClick={onAllowLossyView}
          >
            仍以有损只读模式查看
          </button>
        ) : null}
      </div>
      {openError ? <div className={s.protectedError}>外部打开失败：{openError}</div> : null}
    </div>
  );
}

// Read + in-place CodeMirror 6 spot editor for the selected file.
// The live draft and the snapshot the user started from live in refs so typing
// never re-renders this component — `dirty` flips only when crossing
// clean↔dirty. Saving re-reads the disk first to detect stale-on-disk conflicts
// before clobbering, and `keepLineEndings` preserves exact CRLF/LF line breaks.
function FileViewer({
  path,
  workspaceRoot,
  preview,
  error,
  loading,
  onReload,
}: {
  path: string;
  workspaceRoot: string;
  preview: FilePreview | null;
  error: string | null;
  loading: boolean;
  onReload: () => void;
}) {
  const setEditorDirty = useSetAtom(previewEditorDirtyAtom);
  const { confirm } = useConfirm();

  const confirmDiscardDraft = useCallback(async () => {
    return confirm({
      title: "放弃未保存的修改",
      body: UNSAVED_DISCARD_CONFIRM,
      confirmLabel: "放弃修改",
      danger: true,
    });
  }, [confirm]);

  const [editing, setEditing] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [editorKey, setEditorKey] = useState(0);
  const [markdownMode, setMarkdownMode] = useState<MarkdownViewMode>("preview");
  const [wrap, setWrap] = useState<boolean>(() => readWrapPreference(path));
  const [allowLossyPreview, setAllowLossyPreview] = useState(false);
  const [imageZoom, setImageZoom] = useState<number | null>(null);
  const [pendingScrollTop, setPendingScrollTop] = useState<number | undefined>(undefined);

  const draftRef = useRef("");
  const baselineRef = useRef("");
  const readViewRef = useRef<HTMLDivElement>(null);
  const editorApiRef = useRef<CodeEditorApi | null>(null);
  const hoverRef = useRef(false);

  // Reset per-file viewer & editor state whenever the previewed file changes.
  useEffect(() => {
    setEditing(false);
    setDirty(false);
    setSaving(false);
    setSaveError(null);
    setConflict(false);
    setMarkdownMode("preview");
    setAllowLossyPreview(false);
    setImageZoom(null);
    setPendingScrollTop(undefined);
    setWrap(readWrapPreference(path));
    draftRef.current = "";
    baselineRef.current = "";
  }, [path]);

  const classification: FilePreviewClassification | null = useMemo(
    () => classifyFilePreview(preview, path),
    [preview, path],
  );

  const hasWriteBridge = typeof window.hermesDesktop?.writeWorkspaceFile === "function";
  const canOpenExternally = typeof window.hermesDesktop?.openWorkspacePath === "function";
  const canEdit = canEditClassification(classification, hasWriteBridge);
  const languageLabel = useMemo(() => editorLanguageLabel(path), [path]);

  const isMarkdownText = classification?.kind === "text" && classification.isMarkdown;

  // Determine whether the CodeMirror 6 surface is currently active so the wrap
  // button only appears when a code/text editor view is on screen.
  const showsCodeSurface =
    editing ||
    classification?.kind === "large-readonly" ||
    classification?.kind === "truncated-readonly" ||
    (classification?.kind === "non-utf8" && allowLossyPreview) ||
    (classification?.kind === "text" && (!classification.isMarkdown || markdownMode === "source"));

  const handleToggleWrap = useCallback(() => {
    setWrap((prev) => {
      const next = !prev;
      writeWrapPreference(path, next);
      return next;
    });
  }, [path]);

  // Per-keystroke: update the draft ref (no re-render) and flip `dirty` only on
  // clean↔dirty transitions. CodeMirror's `keepLineEndings` preserves exact
  // CRLF/LF line breaks, so comparing directly against `baselineRef.current` is
  // exact and reverts cleanly on undo.
  const handleChange = useCallback((value: string) => {
    draftRef.current = value;
    const next = value !== baselineRef.current;
    setDirty((prev) => (prev === next ? prev : next));
  }, []);

  // Publish the unsaved state to the rail so the 文件 tab shows a modified dot.
  useEffect(() => {
    setEditorDirty(editing && dirty);
    return () => setEditorDirty(false);
  }, [editing, dirty, setEditorDirty]);

  const beginEdit = useCallback(() => {
    const text = preview?.text ?? "";
    const scrollTop = editorApiRef.current?.getScrollTop();
    baselineRef.current = text;
    draftRef.current = text;
    setPendingScrollTop(scrollTop && scrollTop > 0 ? scrollTop : undefined);
    setDirty(false);
    setEditorKey((key) => key + 1);
    setSaving(false);
    setSaveError(null);
    setConflict(false);
    setEditing(true);
  }, [preview?.text]);

  const beginEditRef = useRef(beginEdit);
  beginEditRef.current = beginEdit;

  // Bare `e` enters edit mode when the file pane is hovered or focused and no
  // typable field (including the search bar input) has focus.
  useEffect(() => {
    if (!canEdit || editing) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "e" || event.metaKey || event.ctrlKey || event.altKey) return;
      if (isTypableElement(document.activeElement)) return;
      const root = readViewRef.current;
      const focusWithin = Boolean(
        root && document.activeElement && root.contains(document.activeElement),
      );
      if (!hoverRef.current && !focusWithin) return;
      event.preventDefault();
      beginEditRef.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [canEdit, editing]);

  const cancelEdit = useCallback(async () => {
    if (dirty && !(await confirmDiscardDraft())) return;
    setEditing(false);
    setSaveError(null);
    setConflict(false);
  }, [confirmDiscardDraft, dirty]);

  const discardAndReload = useCallback(() => {
    setEditing(false);
    setConflict(false);
    setSaveError(null);
    onReload();
  }, [onReload]);

  const saveEdit = useCallback(
    async (force = false) => {
      const bridge = window.hermesDesktop;
      if (saving || !bridge?.writeWorkspaceFile) return;
      setSaving(true);
      setSaveError(null);
      try {
        if (!force && bridge.readWorkspaceFile) {
          try {
            const current = await bridge.readWorkspaceFile({ path, root: workspaceRoot });
            if (isStaleOnDisk(current, baselineRef.current)) {
              setConflict(true);
              setSaving(false);
              return;
            }
          } catch {
            // Couldn't re-read for the check — fall through and attempt the write.
          }
        }
        // `keepLineEndings` inside CodeMirror already preserves exact CRLF/LF/CR
        // line breaks in `draftRef.current`.
        const content = draftRef.current;
        await bridge.writeWorkspaceFile({
          path,
          root: workspaceRoot,
          content,
        });
        baselineRef.current = content;
        setDirty(false);
        setConflict(false);
        onReload();
      } catch (err) {
        setSaveError(err instanceof Error ? err.message : String(err));
      } finally {
        setSaving(false);
      }
    },
    [saving, path, workspaceRoot, onReload],
  );

  const openPathExternal = useCallback((target: string) => {
    void window.hermesDesktop?.openWorkspacePath?.({ path: target }).catch(() => {});
  }, []);

  const stepImageZoom = useCallback((direction: -1 | 1) => {
    setImageZoom((current) => {
      const effective = current ?? 1;
      if (direction > 0) {
        return IMAGE_ZOOM_STEPS.find((step) => step > effective) ?? IMAGE_ZOOM_STEPS[IMAGE_ZOOM_STEPS.length - 1];
      }
      const lower = [...IMAGE_ZOOM_STEPS].reverse().find((step) => step < effective);
      return lower ?? IMAGE_ZOOM_STEPS[0];
    });
  }, []);

  const renderReadBody = () => {
    if (error) return <div className={s.notice}>读取失败：{error}</div>;
    if (!classification) {
      return loading ? (
        <LoadingState variant="block" label="正在读取文件…" />
      ) : (
        <div className={s.notice}>暂无内容</div>
      );
    }

    switch (classification.kind) {
      case "image":
        return (
          <div className={s.imageViewport}>
            <img
              className={s.fileImage}
              src={classification.dataUrl}
              alt={basename(path)}
              data-zoomed={imageZoom !== null ? "true" : undefined}
              style={
                imageZoom !== null
                  ? { width: `${Math.round(imageZoom * 100)}%`, maxWidth: "none" }
                  : undefined
              }
              onClick={() => setImageZoom((prev) => (prev === null ? 1 : null))}
              title={imageZoom === null ? "点击查看原始比例" : "点击恢复适应宽度"}
            />
          </div>
        );

      case "binary":
        return (
          <ProtectedFileCard
            kind="binary"
            path={path}
            byteSize={classification.byteSize}
          />
        );

      case "non-utf8":
        if (!allowLossyPreview) {
          return (
            <ProtectedFileCard
              kind="non-utf8"
              path={path}
              byteSize={classification.byteSize}
              onAllowLossyView={() => setAllowLossyPreview(true)}
            />
          );
        }
        return (
          <div className={s.codePane}>
            <div className={s.protectionBanner} role="status">
              <span className={s.protectionBannerText}>
                非 UTF-8 有损只读预览：无法按 UTF-8 解码的字节显示为 {"\uFFFD"}，编辑与保存已禁用以避免破坏原文件。
              </span>
              <div className={s.protectionBannerActions}>
                <button
                  type="button"
                  className={s.protectionBannerBtn}
                  onClick={() => setAllowLossyPreview(false)}
                >
                  返回保护提示
                </button>
                {canOpenExternally ? (
                  <button
                    type="button"
                    className={s.protectionBannerBtn}
                    onClick={() => openPathExternal(path)}
                  >
                    外部打开
                  </button>
                ) : null}
              </div>
            </div>
            <div className={s.codeSurface}>
              <Suspense fallback={<LoadingState variant="block" label="正在加载代码编辑器…" />}>
                <LazyCodeEditor
                  key={`${path}:lossy-read`}
                  apiRef={editorApiRef}
                  value={classification.lossyText}
                  filePath={path}
                  readOnly
                  wrap={wrap}
                  disableSyntaxHighlighting={classification.byteSize > LARGE_FILE_READONLY_BYTES}
                  ariaLabel="非 UTF-8 只读预览"
                />
              </Suspense>
            </div>
          </div>
        );

      case "large-readonly": {
        const folderPath = parentDir(path);
        return (
          <div className={s.codePane}>
            <div className={s.protectionBanner} role="status" data-guard="large-file">
              <span className={s.protectionBannerText}>
                大文件只读保护（{formatBytes(classification.byteSize)}）：超过 2 MB，已自动关闭语法高亮与就地编辑
                {classification.truncated ? "，仅加载前段内容" : ""}以防界面卡顿。
              </span>
              {canOpenExternally ? (
                <div className={s.protectionBannerActions}>
                  <button
                    type="button"
                    className={s.protectionBannerBtn}
                    onClick={() => openPathExternal(path)}
                  >
                    外部打开
                  </button>
                  {folderPath ? (
                    <button
                      type="button"
                      className={s.protectionBannerBtn}
                      onClick={() => openPathExternal(folderPath)}
                    >
                      所在目录
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
            <div className={s.codeSurface}>
              <Suspense fallback={<LoadingState variant="block" label="正在加载代码编辑器…" />}>
                <LazyCodeEditor
                  key={`${path}:large-read`}
                  apiRef={editorApiRef}
                  value={classification.text}
                  filePath={path}
                  readOnly
                  wrap={wrap}
                  disableSyntaxHighlighting
                  ariaLabel="大文件只读预览"
                />
              </Suspense>
            </div>
          </div>
        );
      }

      case "truncated-readonly":
        return (
          <div className={s.codePane}>
            <div className={s.protectionBanner} role="status" data-guard="truncated-file">
              <span className={s.protectionBannerText}>
                已截断预览（文件大小 {formatBytes(classification.byteSize)}，仅展示前段内容）：为避免保存丢失尾部数据，已锁定只读。
              </span>
              {canOpenExternally ? (
                <div className={s.protectionBannerActions}>
                  <button
                    type="button"
                    className={s.protectionBannerBtn}
                    onClick={() => openPathExternal(path)}
                  >
                    外部打开
                  </button>
                </div>
              ) : null}
            </div>
            <div className={s.codeSurface}>
              <Suspense fallback={<LoadingState variant="block" label="正在加载代码编辑器…" />}>
                <LazyCodeEditor
                  key={`${path}:truncated-read`}
                  apiRef={editorApiRef}
                  value={classification.text}
                  filePath={path}
                  readOnly
                  wrap={wrap}
                  ariaLabel="截断文件只读预览"
                />
              </Suspense>
            </div>
          </div>
        );

      case "empty":
        return <div className={s.notice}>空文件。</div>;

      case "text":
        if (classification.isMarkdown && markdownMode === "preview") {
          return (
            <div className={s.markdownScroll}>
              <div className={s.markdownView}>
                <MarkdownText text={classification.text} />
              </div>
            </div>
          );
        }
        return (
          <div className={s.codeSurface}>
            <Suspense fallback={<LoadingState variant="block" label="正在加载代码编辑器…" />}>
              <LazyCodeEditor
                key={`${path}:read`}
                apiRef={editorApiRef}
                value={classification.text}
                filePath={path}
                readOnly
                wrap={wrap}
                ariaLabel={classification.isMarkdown ? "Markdown 源码预览" : "文件内容预览"}
              />
            </Suspense>
          </div>
        );
    }
  };

  return (
    <>
      <div className={s.fileMeta}>
        <span className={s.fileMetaName} title={path}>
          {basename(path)}
        </span>
        {languageLabel && classification?.kind !== "image" && classification?.kind !== "binary" ? (
          <span className={s.langBadge}>{languageLabel}</span>
        ) : null}
        {preview ? <span className={s.fileMetaSize}>{formatBytes(preview.byteSize)}</span> : null}
        {editing && dirty ? <span className={s.dirtyBadge}>● 未保存</span> : null}
        {loading && !editing ? <ImRefreshIcon size={12} aria-hidden /> : null}

        <span className={s.fileMetaActions}>
          {classification?.kind === "image" ? (
            <span className={s.segmented} role="group" aria-label="图片缩放">
              <button
                type="button"
                className={s.metaIconBtn}
                onClick={() => stepImageZoom(-1)}
                title="缩小图片"
                aria-label="缩小图片"
              >
                <CtrlMinusIcon size={12} aria-hidden />
              </button>
              <button
                type="button"
                className={s.metaToggleBtn}
                onClick={() => setImageZoom(null)}
                title="重置为适应宽度"
              >
                {imageZoom === null ? "适应" : `${Math.round(imageZoom * 100)}%`}
              </button>
              <button
                type="button"
                className={s.metaIconBtn}
                onClick={() => stepImageZoom(1)}
                title="放大图片"
                aria-label="放大图片"
              >
                <CtrlPlusIcon size={12} aria-hidden />
              </button>
            </span>
          ) : null}

          {!editing && isMarkdownText ? (
            <span className={s.segmented} role="group" aria-label="Markdown 视图模式">
              <button
                type="button"
                className={s.metaSegmentBtn}
                data-active={markdownMode === "preview" ? "true" : undefined}
                aria-pressed={markdownMode === "preview"}
                onClick={() => setMarkdownMode("preview")}
              >
                <UiEyeIcon size={12} aria-hidden />
                预览
              </button>
              <button
                type="button"
                className={s.metaSegmentBtn}
                data-active={markdownMode === "source" ? "true" : undefined}
                aria-pressed={markdownMode === "source"}
                onClick={() => setMarkdownMode("source")}
              >
                <DocCodeIcon size={12} aria-hidden />
                源码
              </button>
            </span>
          ) : null}

          {showsCodeSurface ? (
            <button
              type="button"
              className={s.metaToggleBtn}
              data-active={wrap ? "true" : undefined}
              aria-pressed={wrap}
              onClick={handleToggleWrap}
              title={wrap ? "当前：自动换行（点击切换为横向滚动）" : "当前：横向滚动（点击切换为自动换行）"}
            >
              <ChatWrapIcon size={12} aria-hidden />
              {wrap ? "自动换行" : "横向滚动"}
            </button>
          ) : null}

          {editing ? (
            <span className={s.editControls}>
              <button
                type="button"
                className={s.editAction}
                data-variant="primary"
                onClick={() => void saveEdit()}
                disabled={!dirty || saving}
                title="保存 (⌘S / Ctrl+S)"
              >
                {saving ? <LoadingIndicator size="xs" /> : null}
                保存
              </button>
              <button
                type="button"
                className={s.editAction}
                onClick={() => void cancelEdit()}
                disabled={saving}
                title="取消 (Esc)"
              >
                取消
              </button>
            </span>
          ) : canEdit ? (
            <button type="button" className={s.editButton} onClick={beginEdit} title="编辑 (e)">
              <ChatEditIcon size={12} aria-hidden />
              编辑
            </button>
          ) : null}
        </span>
      </div>

      {conflict ? (
        <div className={s.conflictBanner}>
          <div className={s.conflictTitle}>文件已在磁盘上发生变化</div>
          <div className={s.conflictBody}>
            自你开始编辑后，这个文件被改动过（可能是 agent 或外部程序写入）。覆盖保存会丢弃磁盘上的改动。
          </div>
          <div className={s.conflictActions}>
            <button
              type="button"
              className={s.conflictAction}
              onClick={() => void saveEdit(true)}
            >
              覆盖保存
            </button>
            <button type="button" className={s.conflictAction} onClick={discardAndReload}>
              放弃并重新加载
            </button>
          </div>
        </div>
      ) : null}

      {saveError ? <div className={s.saveError}>保存失败：{saveError}</div> : null}

      {editing ? (
        <div className={s.editorWrap}>
          <Suspense fallback={<LoadingState variant="block" label="正在加载代码编辑器…" />}>
            <LazyCodeEditor
              key={`${path}:edit-${editorKey}`}
              apiRef={editorApiRef}
              value={baselineRef.current}
              filePath={path}
              readOnly={false}
              disabled={saving}
              wrap={wrap}
              autoFocus
              initialScrollTop={pendingScrollTop}
              ariaLabel="文件内容编辑器"
              onChange={handleChange}
              onSave={() => void saveEdit()}
              onCancel={() => void cancelEdit()}
            />
          </Suspense>
        </div>
      ) : (
        <div
          className={s.fileViewport}
          ref={readViewRef}
          onMouseEnter={() => {
            hoverRef.current = true;
          }}
          onMouseLeave={() => {
            hoverRef.current = false;
          }}
        >
          {renderReadBody()}
        </div>
      )}
    </>
  );
}
