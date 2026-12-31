import { registerEscapeHandler } from "@/lib/shortcut-registry";
import { lazy, Suspense, useCallback, useEffect, useId, useMemo, useState } from "react";
import {
  ChatCollapseIcon,
  ChatCopyIcon,
  ChatExpandIcon,
  CtrlCheckIcon,
  CtrlMinusIcon,
  CtrlPlusIcon,
  DocDownloadIcon,
  DocFileIcon,
  DocFolderOpenIcon,
  ImResetIcon,
  NavExternalIcon,
  SysShieldAlertIcon,
  SysWarnIcon,
} from "@hermes/icons";
import { LoadingState, useTheme } from "@hermes/shared-ui";
import { saveArtifactTextExport } from "@/hooks/use-artifacts";
import {
  buildWorkspacePreviewUrlFromRoot,
  dataUrlToUtf8Text,
  desktopPreviewBridge,
  toWorkspaceRelativePath,
  type WorkspacePreviewRoot,
} from "@/lib/desktop-preview-bridge";
import { fileExtension, formatBytes, parentDir } from "@/lib/preview-rail";
import { classifyOperationError, formatOperationError } from "@/lib/error-normalizer";
import type { FilePreview } from "@/lib/runtime";
import { sanitizeExportFilename } from "@/components/artifacts/artifact-meta";
import railStyles from "./preview-rail.module.css";
import s from "./file-preview-tab-rich.module.css";

const LazyPageRenderer = lazy(() =>
  import("@/components/artifacts/page-renderer").then((m) => ({ default: m.PageRenderer })),
);
const LazyPdfRenderer = lazy(() =>
  import("@/components/artifacts/pdf-renderer").then((m) => ({ default: m.PdfRenderer })),
);
const LazySvgRenderer = lazy(() =>
  import("@/components/artifacts/svg-renderer").then((m) => ({ default: m.SvgRenderer })),
);
const LazySpreadsheetPreview = lazy(() =>
  import("@/components/preview/spreadsheet-preview").then((m) => ({
    default: m.SpreadsheetPreview,
  })),
);
const LazyTabularPreview = lazy(() =>
  import("@/components/preview/tabular-preview").then((m) => ({
    default: m.TabularPreview,
  })),
);
const LazyDocxPreview = lazy(() =>
  import("@/components/preview/docx-preview").then((m) => ({
    default: m.DocxPreview,
  })),
);
const LazyMediaPreview = lazy(() =>
  import("@/components/preview/media-preview").then((m) => ({
    default: m.MediaPreview,
  })),
);

export type RichWorkspaceFileKind =
  | "html"
  | "pdf"
  | "svg"
  | "mermaid"
  | "video"
  | "audio"
  | "xlsx"
  | "docx"
  | "tabular"
  | "office-external"
  | null;

const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3] as const;

export function detectRichWorkspaceFileKind(filePath: string): RichWorkspaceFileKind {
  const ext = fileExtension(filePath);
  switch (ext) {
    case "html":
    case "htm":
      return "html";
    case "pdf":
      return "pdf";
    case "svg":
      return "svg";
    case "mmd":
    case "mermaid":
      return "mermaid";
    case "mp4":
    case "webm":
      return "video";
    case "mp3":
    case "wav":
      return "audio";
    case "xlsx":
    case "xlsm":
      return "xlsx";
    case "docx":
      return "docx";
    case "csv":
    case "tsv":
      return "tabular";
    case "pptx":
    case "doc":
    case "xls":
      return "office-external";
    default:
      return null;
  }
}

export function supportsRichModeToggle(kind: RichWorkspaceFileKind): boolean {
  return kind === "html" || kind === "svg" || kind === "mermaid" || kind === "tabular";
}

export function richModePreviewLabel(kind: RichWorkspaceFileKind): string {
  return kind === "tabular" ? "表格" : "预览";
}

export function decodeSvgPreviewText(preview: FilePreview | null): string {
  if (!preview) return "";
  if (typeof preview.text === "string" && preview.text.length > 0) {
    return preview.text;
  }
  if (typeof preview.dataUrl === "string" && preview.dataUrl.startsWith("data:")) {
    try {
      return dataUrlToUtf8Text(preview.dataUrl);
    } catch {
      return "";
    }
  }
  return "";
}

async function sanitizeMermaidSvg(rawSvg: string): Promise<string> {
  const { default: DOMPurify } = await import("dompurify");
  return DOMPurify.sanitize(rawSvg, {
    USE_PROFILES: { svg: true, svgFilters: true, html: true },
    ADD_TAGS: ["foreignObject"],
    FORBID_TAGS: ["script", "iframe", "object", "embed", "form"],
    FORBID_ATTR: ["onload", "onerror", "onclick", "onmouseover", "onfocus", "xlink:href"],
  });
}

export interface MermaidCanvasViewProps {
  title: string;
  source: string;
  compact?: boolean;
}

export function MermaidCanvasView({ title, source, compact = false }: MermaidCanvasViewProps) {
  const { config } = useTheme();
  const rawId = useId();
  const renderId = useMemo(
    () => `hermes-mmd-${rawId.replace(/[^a-zA-Z0-9_-]/g, "")}`,
    [rawId],
  );
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [zoomIdx, setZoomIdx] = useState(2);
  const [fullscreen, setFullscreen] = useState(false);

  const isDark = config.theme === "dark-modern";
  const zoom = ZOOM_STEPS[zoomIdx] ?? 1;

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    void (async () => {
      try {
        const { createMermaidPlugin } = await import("@streamdown/mermaid");
        const fontFamily =
          typeof document !== "undefined" && typeof getComputedStyle === "function"
            ? getComputedStyle(document.documentElement).getPropertyValue("--h-font-ui").trim()
            : "";
        const plugin = createMermaidPlugin({
          config: {
            theme: isDark ? "dark" : "default",
            ...(fontFamily ? { fontFamily } : {}),
          },
        });
        const instance = plugin.getMermaid({
          theme: isDark ? "dark" : "default",
          securityLevel: "strict",
          ...(fontFamily ? { fontFamily } : {}),
        });
        const rendered = await instance.render(renderId, source);
        const cleanSvg = await sanitizeMermaidSvg(rendered.svg);
        if (cancelled) return;
        setSvg(cleanSvg);
      } catch (err) {
        if (cancelled) return;
        setSvg(null);
        setError(
          classifyOperationError(err, {
            domain: "operation",
            fallbackTitle: "图表语法有误或渲染失败，请检查内容后重试",
          }).title,
        );
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [isDark, renderId, source]);

  useEffect(() => {
    if (!fullscreen) return;
    return registerEscapeHandler({
      id: "mermaid-preview-canvas.fullscreen", priority: 85, capture: true, allowInEditable: true,
      overlay: '[data-testid="mermaid-preview-canvas"][data-fullscreen="true"]',
      handler: (event) => {
        event.stopImmediatePropagation();
        setFullscreen(false);
        return true;
      },
    });
  }, [fullscreen]);

  const handleExportSvg = async () => {
    if (!svg) return;
    const filename = sanitizeExportFilename(title, "svg");
    await saveArtifactTextExport(filename, svg, "image/svg+xml;charset=utf-8");
  };

  return (
    <div
      className={s.root}
      data-testid="mermaid-preview-canvas"
      data-fullscreen={fullscreen ? "true" : undefined}
    >
      {!compact ? (
        <div className={s.toolbar}>
          <div className={s.group}>
            <button
              type="button"
              className={s.actionBtn}
              disabled={zoomIdx <= 0}
              aria-label="缩小图表"
              onClick={() => setZoomIdx((idx) => Math.max(0, idx - 1))}
            >
              <CtrlMinusIcon size={12} aria-hidden="true" />
            </button>
            <span className={s.zoomLabel}>{Math.round(zoom * 100)}%</span>
            <button
              type="button"
              className={s.actionBtn}
              disabled={zoomIdx >= ZOOM_STEPS.length - 1}
              aria-label="放大图表"
              onClick={() => setZoomIdx((idx) => Math.min(ZOOM_STEPS.length - 1, idx + 1))}
            >
              <CtrlPlusIcon size={12} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={s.actionBtn}
              onClick={() => setZoomIdx(2)}
            >
              <ImResetIcon size={12} aria-hidden="true" />
              重置
            </button>
          </div>
          <div className={s.group}>
            {svg ? (
              <button
                type="button"
                className={s.actionBtn}
                onClick={() => void handleExportSvg()}
              >
                <DocDownloadIcon size={12} aria-hidden="true" />
                导出 .svg
              </button>
            ) : null}
            <button
              type="button"
              className={s.actionBtn}
              aria-pressed={fullscreen}
              onClick={() => setFullscreen((prev) => !prev)}
            >
              {fullscreen ? (
                <>
                  <ChatCollapseIcon size={12} aria-hidden="true" />
                  退出全屏
                </>
              ) : (
                <>
                  <ChatExpandIcon size={12} aria-hidden="true" />
                  全屏
                </>
              )}
            </button>
          </div>
        </div>
      ) : null}

      <div className={s.canvasStage}>
        {loading ? (
          <LoadingState variant="block" label="正在渲染 Mermaid 图表…" />
        ) : error ? (
          <div className={s.errorBox} role="alert">
            <SysWarnIcon size={16} aria-hidden="true" /> Mermaid 语法解析失败：{error}
          </div>
        ) : svg ? (
          <div
            className={s.mermaidSurface}
            style={{ transform: `scale(${zoom})` }}
            dangerouslySetInnerHTML={{ __html: svg }}
          />
        ) : null}
      </div>
    </div>
  );
}

export function ProtectedFileCard({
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
      setOpenError(formatOperationError(err, "打开文件"));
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
    <div className={railStyles.protectedCard} role="status" data-protected-kind={kind}>
      {isBinary ? (
        <SysWarnIcon size={24} className={railStyles.protectedIcon} aria-hidden />
      ) : (
        <SysShieldAlertIcon size={24} className={railStyles.protectedIcon} aria-hidden />
      )}
      <div className={railStyles.protectedTitle}>
        {isBinary ? "二进制文件（只读保护）" : "非 UTF-8 编码文件（只读保护）"}
      </div>
      <p className={railStyles.protectedBody}>
        {isBinary
          ? `检测到二进制内容（${formatBytes(byteSize)}）。为避免乱码和误写破坏原文件，内置代码编辑器不支持直接预览或编辑。`
          : `检测到文件包含非法 UTF-8 字节（可能为 GBK、GB18030、UTF-16 等编码，大小 ${formatBytes(byteSize)}）。为避免乱码以及保存时破坏原编码，已锁定为只读保护模式。`}
      </p>
      <code className={railStyles.protectedPath} title={path}>
        {path}
      </code>
      <div className={railStyles.protectedActions}>
        {canOpenExternally ? (
          <button
            type="button"
            className={railStyles.protectedBtn}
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
            className={railStyles.protectedBtn}
            onClick={() => void handleOpenExternal(folderPath)}
          >
            <DocFolderOpenIcon size={12} aria-hidden />
            打开所在目录
          </button>
        ) : null}
        <button
          type="button"
          className={railStyles.protectedBtn}
          onClick={() => void handleCopyPath()}
        >
          {copiedPath ? <CtrlCheckIcon size={12} aria-hidden /> : <ChatCopyIcon size={12} aria-hidden />}
          {copiedPath ? "已复制路径" : "复制文件路径"}
        </button>
        {!isBinary && onAllowLossyView ? (
          <button
            type="button"
            className={railStyles.protectedLinkBtn}
            onClick={onAllowLossyView}
          >
            仍以有损只读模式查看
          </button>
        ) : null}
      </div>
      {openError ? <div className={railStyles.protectedError}>外部打开失败：{openError}</div> : null}
    </div>
  );
}

function OfficeExternalCard({
  filePath,
  byteSize,
  onOpenExternal,
}: {
  filePath: string;
  byteSize: number;
  onOpenExternal?: (target: string) => void;
}) {
  const ext = fileExtension(filePath).toUpperCase();
  const folderPath = useMemo(() => parentDir(filePath), [filePath]);
  return (
    <div className={s.officeCard} role="status" data-testid="office-external-card">
      <DocFileIcon size={24} aria-hidden="true" />
      <div className={s.officeTitle}>{ext} 文档暂不支持内嵌渲染</div>
      <p className={s.officeBody}>
        为保持桌面端轻量且不强制捆绑 LibreOffice，{ext} 文档（{formatBytes(byteSize)}）请直接使用系统默认应用打开查看。
      </p>
      <code className={s.officePath} title={filePath}>
        {filePath}
      </code>
      <div className={s.officeActions}>
        {onOpenExternal ? (
          <button
            type="button"
            className={s.actionBtn}
            data-variant="primary"
            onClick={() => onOpenExternal(filePath)}
          >
            <NavExternalIcon size={12} aria-hidden="true" />
            用系统默认应用打开
          </button>
        ) : null}
        {onOpenExternal && folderPath ? (
          <button
            type="button"
            className={s.actionBtn}
            onClick={() => onOpenExternal(folderPath)}
          >
            <DocFolderOpenIcon size={12} aria-hidden="true" />
            打开所在目录
          </button>
        ) : null}
      </div>
    </div>
  );
}

function basename(filePath: string): string {
  return filePath.split(/[\\/]/).pop() ?? filePath;
}

export interface FilePreviewRichBodyProps {
  kind: Exclude<RichWorkspaceFileKind, null>;
  path: string;
  workspaceRoot: string;
  preview: FilePreview | null;
  reloadTick: number;
  onOpenExternal?: (target: string) => void;
}

export function FilePreviewRichBody({
  kind,
  path,
  workspaceRoot,
  preview,
  reloadTick,
  onOpenExternal,
}: FilePreviewRichBodyProps) {
  const needsLoopbackUrl =
    kind === "html" || kind === "pdf" || kind === "video" || kind === "audio";
  const [rootInfo, setRootInfo] = useState<WorkspacePreviewRoot | null>(null);
  const [rootResolved, setRootResolved] = useState(!needsLoopbackUrl);

  useEffect(() => {
    if (!needsLoopbackUrl || !workspaceRoot) {
      setRootInfo(null);
      setRootResolved(true);
      return;
    }
    let cancelled = false;
    setRootResolved(false);
    void desktopPreviewBridge
      .registerWorkspacePreviewRoot(workspaceRoot)
      .then((res) => {
        if (!cancelled) {
          setRootInfo(res);
          setRootResolved(true);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setRootInfo(null);
          setRootResolved(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [needsLoopbackUrl, workspaceRoot]);

  const workspaceUrl = useMemo(() => {
    if (!rootInfo || !workspaceRoot) return null;
    const rel = toWorkspaceRelativePath(workspaceRoot, path);
    if (!rel) return null;
    try {
      return buildWorkspacePreviewUrlFromRoot(rootInfo, rel, {
        ...(kind === "html" && reloadTick > 0 ? { t: String(reloadTick) } : {}),
      });
    } catch {
      return null;
    }
  }, [kind, path, reloadTick, rootInfo, workspaceRoot]);

  const loadBytes = useCallback(() => {
    void reloadTick;
    return desktopPreviewBridge.readWorkspaceFileBytes(path, preview?.dataUrl ?? null);
  }, [path, preview?.dataUrl, reloadTick]);

  const fileName = basename(path);

  if (needsLoopbackUrl && !rootResolved) {
    return <LoadingState variant="block" label="正在准备本地预览地址…" />;
  }

  return (
    <Suspense fallback={<LoadingState variant="block" label="正在加载富文件预览…" />}>
      {kind === "html" ? (
        <LazyPageRenderer
          title={fileName}
          entryFile={fileName}
          workspacePreviewUrl={workspaceUrl}
          htmlContent={preview?.text ?? null}
          showOpenInBrowser={false}
        />
      ) : kind === "pdf" ? (
        <LazyPdfRenderer
          title={fileName}
          streamUrl={workspaceUrl}
          filePath={path}
          showSubToolbar={false}
          unavailableMessage="当前环境未启用本地 PDF 流式预览，请点击外部打开查看。"
        />
      ) : kind === "svg" ? (
        <LazySvgRenderer
          title={fileName}
          svgContent={decodeSvgPreviewText(preview)}
        />
      ) : kind === "mermaid" ? (
        <MermaidCanvasView
          title={fileName}
          source={preview?.text ?? ""}
        />
      ) : kind === "video" || kind === "audio" ? (
        <LazyMediaPreview
          filePath={path}
          kind={kind}
          streamUrl={workspaceUrl}
          onOpenExternal={onOpenExternal}
        />
      ) : kind === "xlsx" ? (
        <LazySpreadsheetPreview
          filePath={path}
          loadBytes={loadBytes}
          onOpenExternal={onOpenExternal}
        />
      ) : kind === "docx" ? (
        <LazyDocxPreview
          filePath={path}
          loadBytes={loadBytes}
          onOpenExternal={onOpenExternal}
        />
      ) : kind === "tabular" ? (
        <LazyTabularPreview
          filePath={path}
          workspaceRoot={workspaceRoot}
          fallbackText={preview && !preview.lossyUtf8 ? preview.text : undefined}
          reloadTick={reloadTick}
          onOpenExternal={onOpenExternal}
        />
      ) : (
        <OfficeExternalCard
          filePath={path}
          byteSize={preview?.byteSize ?? 0}
          onOpenExternal={onOpenExternal}
        />
      )}
    </Suspense>
  );
}
