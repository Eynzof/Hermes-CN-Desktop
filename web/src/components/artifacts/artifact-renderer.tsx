import { lazy, Suspense, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ChatCopyIcon,
  ChatDeleteIcon,
  CtrlCheckIcon,
  DocCodeIcon,
  DocDownloadIcon,
  DocFolderOpenIcon,
  ImChatBubbleIcon,
  NavExternalIcon,
  UiEyeIcon,
} from "@hermes/icons";
import { LoadingState, useTheme } from "@hermes/shared-ui";
import type {
  ArtifactDetail,
  ArtifactFileEntry,
  ArtifactKind,
  ArtifactVersionSummary,
} from "@hermes/protocol";
import {
  ArtifactOwnerProfileContext,
  encodeUtf8ToBase64,
  hasRevealInFileManagerBridge,
  isSafeBrowserArtifactUrl,
  openArtifactUrlInBrowser,
  revealArtifactInFileManager,
  saveArtifactExportFile,
  useArtifactContent,
  useArtifactSandboxInfo,
  type ArtifactViewMode,
  type InlineArtifactDraft,
} from "@/hooks/use-artifacts";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { formatOperationError } from "@/lib/error-normalizer";
import { runtime } from "@/lib/runtime";
import { sessionRoute } from "@/lib/session-profile";
import {
  ARTIFACT_KIND_LABELS,
  canToggleArtifactSourceView,
  resolveArtifactFileUrl,
  sanitizeExportFilename,
} from "./artifact-meta";
import { resolveArtifactThemeMode } from "./artifact-theme";
import s from "./artifacts.module.css";

// All heavy renderers are lazy-loaded so startup and chat routes stay lean.
const LazyPageRenderer = lazy(() =>
  import("./page-renderer").then((m) => ({ default: m.PageRenderer })),
);
const LazySlidesRenderer = lazy(() =>
  import("./slides-renderer").then((m) => ({ default: m.SlidesRenderer })),
);
const LazyMarkdownRendererView = lazy(() =>
  import("./markdown-renderer-view").then((m) => ({ default: m.MarkdownRendererView })),
);
const LazySvgRenderer = lazy(() =>
  import("./svg-renderer").then((m) => ({ default: m.SvgRenderer })),
);
const LazyCodeRenderer = lazy(() =>
  import("./code-renderer").then((m) => ({ default: m.CodeRenderer })),
);
const LazyImageRenderer = lazy(() =>
  import("./image-renderer").then((m) => ({ default: m.ImageRenderer })),
);
const LazyPdfRenderer = lazy(() =>
  import("./pdf-renderer").then((m) => ({ default: m.PdfRenderer })),
);
const LazyFilesRenderer = lazy(() =>
  import("./files-renderer").then((m) => ({ default: m.FilesRenderer })),
);
const LazyLinkRenderer = lazy(() =>
  import("./link-renderer").then((m) => ({ default: m.LinkRenderer })),
);

export interface ArtifactRendererProps {
  /** Persisted artifact detail from Core REST API. */
  artifact?: ArtifactDetail | null;
  /** Optional inline draft when previewing an unpersisted chat artifact card. */
  inlineDraft?: InlineArtifactDraft | null;
  /** Immutable owner profile of the artifact/session (guards sandbox mismatch & version reset). */
  profile?: string | null;
  /** Selected version override (defaults to `artifact.current_version`). */
  version?: number | null;
  onVersionChange?: (version: number) => void;
  /** Controlled or uncontrolled view mode (`preview | source`). */
  view?: ArtifactViewMode;
  onViewChange?: (view: ArtifactViewMode) => void;
  /** Show the 「回到原会话」 button when `session_id` is available. */
  showBackToSession?: boolean;
  /** Optional delete action (e.g. inside `/artifacts` detail drawer). */
  onDelete?: (artifact: ArtifactDetail) => void;
}

function isTextualContentKind(kind: ArtifactKind): boolean {
  return (
    kind === "page" ||
    kind === "slides" ||
    kind === "markdown" ||
    kind === "svg" ||
    kind === "code" ||
    kind === "files"
  );
}

function formatVersionOption(v: ArtifactVersionSummary): string {
  return v.label ? `v${v.version} · ${v.label}` : `v${v.version}`;
}

function extractVersionFiles(versionMeta: ArtifactVersionSummary | null): ArtifactFileEntry[] | null {
  if (!versionMeta) return null;
  const raw = (versionMeta as ArtifactVersionSummary & { files?: unknown }).files;
  if (!Array.isArray(raw)) return null;
  return raw.filter(
    (entry): entry is ArtifactFileEntry =>
      Boolean(entry) &&
      typeof entry === "object" &&
      typeof (entry as ArtifactFileEntry).path === "string",
  );
}

function resolveVersionFiles(
  artifact: ArtifactDetail | null | undefined,
  activeVersion: number,
  activeVersionMeta: ArtifactVersionSummary | null,
): ArtifactFileEntry[] {
  const versionFiles = extractVersionFiles(activeVersionMeta);
  if (versionFiles !== null) {
    return versionFiles;
  }
  if (artifact && activeVersion === artifact.current_version) {
    return artifact.current_files ?? [];
  }
  return [];
}

export function ArtifactRenderer({
  artifact,
  inlineDraft,
  profile: profileProp,
  version: controlledVersion,
  onVersionChange,
  view: controlledView,
  onViewChange,
  showBackToSession = true,
  onDelete,
}: ArtifactRendererProps) {
  const navigate = useNavigate();
  const { config } = useTheme();
  const activeProfile = useActiveProfileName();

  const slug = artifact?.slug ?? null;
  const ownerProfile =
    profileProp?.trim() ||
    artifact?.profile?.trim() ||
    inlineDraft?.profile?.trim() ||
    activeProfile;
  const artifactProfile = ownerProfile || undefined;
  const artifactIdentity = `${ownerProfile}:${slug ?? inlineDraft?.id ?? ""}`;
  const kind: ArtifactKind = artifact?.kind ?? inlineDraft?.kind ?? "code";
  const title = artifact?.title ?? inlineDraft?.title ?? "未命名产物";
  const versions = artifact?.versions ?? [];

  // Reset local view/version/file/notice synchronously during render whenever `(ownerProfile, slug)`
  // changes so switching `A v2 -> B(v3) -> A` never requests `B v2` and never resurrects stale `A v2`.
  const [prevIdentity, setPrevIdentity] = useState(artifactIdentity);
  const [internalView, setInternalView] = useState<ArtifactViewMode>("preview");
  const [internalVersion, setInternalVersion] = useState<number | null>(null);
  const [fileState, setFileState] = useState<{ version: number; path: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [notice, setNotice] = useState<{ tone: "ok" | "error" | "info"; message: string } | null>(null);

  const identityChanged = prevIdentity !== artifactIdentity;
  if (identityChanged) {
    setPrevIdentity(artifactIdentity);
    setInternalView("preview");
    setInternalVersion(null);
    setFileState(null);
    setNotice(null);
  }

  const effectiveInternalView: ArtifactViewMode = identityChanged ? "preview" : internalView;
  const view = controlledView ?? effectiveInternalView;
  const setView = (next: ArtifactViewMode) => {
    setInternalView(next);
    if (next === "preview" && kind === "files") {
      setFileState(null);
    }
    onViewChange?.(next);
  };

  const rawInternalVersion = identityChanged ? null : internalVersion;
  const candidateVersion = controlledVersion ?? rawInternalVersion;
  const activeVersion =
    candidateVersion != null &&
    (versions.length === 0 || versions.some((v) => v.version === candidateVersion))
      ? candidateVersion
      : (artifact?.current_version ?? 1);

  const activeVersionMeta = useMemo(
    () => versions.find((v) => v.version === activeVersion) ?? null,
    [versions, activeVersion],
  );
  const entryFile =
    activeVersionMeta?.entry_file ?? artifact?.entry_file ?? inlineDraft?.entryFile ?? "artifact.txt";
  const activeFiles = useMemo(
    () => resolveVersionFiles(artifact, activeVersion, activeVersionMeta),
    [artifact, activeVersion, activeVersionMeta],
  );
  const effectiveSelectedFile =
    !identityChanged &&
    fileState &&
    fileState.version === activeVersion &&
    activeFiles.some((file) => file.path === fileState.path)
      ? fileState.path
      : null;
  const activePath = effectiveSelectedFile ?? entryFile;
  const activeNotice = identityChanged ? null : notice;

  const isHistoricalVersion =
    Boolean(artifact) && activeVersion !== artifact!.current_version;
  const historicalFilesUnavailable = Boolean(
    isHistoricalVersion &&
      activeVersionMeta &&
      activeVersionMeta.file_count > 1 &&
      activeFiles.length === 0,
  );

  // Desktop Rust loopback preview sandbox is bound to `AppState.current_profile` (`activeProfile`).
  // Never serve a different profile's artifact through it; fall back to profile-scoped REST/content.
  const isSandboxCompatible = ownerProfile === activeProfile;
  const sandboxQuery = useArtifactSandboxInfo(
    isSandboxCompatible && Boolean(slug) && (kind === "page" || kind === "pdf" || kind === "image"),
  );
  const sandboxInfo = isSandboxCompatible ? (sandboxQuery.data ?? null) : null;

  const canToggleSource = canToggleArtifactSourceView(kind);
  const effectiveView: ArtifactViewMode =
    kind === "code" ? "source" : canToggleSource ? view : "preview";
  const pageEntryPath =
    kind === "page" && !/\.html?$/i.test(activePath) ? entryFile : activePath;
  const previewPath =
    kind === "page" && effectiveView === "preview" ? pageEntryPath : activePath;

  // Fetch textual/binary content when needed (for source view, text renderers, or export fallback).
  // In page preview mode (e.g. Gateway Webapp fallback without desktop sandbox), load the HTML entry
  // file rather than a non-HTML sibling such as style.css; source view & Save As still target activePath.
  const needsContent =
    Boolean(slug) &&
    (effectiveView === "source" ||
      isTextualContentKind(kind) ||
      (kind === "image" && !sandboxInfo));

  const contentQuery = useArtifactContent(slug, activeVersion, previewPath, {
    enabled: needsContent,
    profile: artifactProfile,
  });

  const textContent = useMemo(() => {
    if (contentQuery.data) {
      return contentQuery.data.encoding === "utf-8" ? contentQuery.data.content : null;
    }
    if (!slug && inlineDraft) {
      return inlineDraft.content;
    }
    return null;
  }, [contentQuery.data, inlineDraft, slug]);

  const streamUrl = useMemo(() => {
    if (!slug) return null;
    try {
      return resolveArtifactFileUrl(sandboxInfo, {
        slug,
        version: activeVersion,
        path: previewPath,
        mode: resolveArtifactThemeMode(config.theme),
        theme: config.theme,
        profile: artifactProfile,
      });
    } catch {
      return null;
    }
  }, [activeVersion, artifactProfile, config.theme, previewPath, sandboxInfo, slug]);

  const pdfCrossProfileTauri =
    kind === "pdf" && !isSandboxCompatible && runtime.platform === "tauri";
  const pdfStreamUrl = pdfCrossProfileTauri ? null : streamUrl;
  const pdfUnavailableMessage = pdfCrossProfileTauri
    ? `当前正在跨档案查看（所属档案：${ownerProfile}），桌面端本地预览沙箱绑定当前活跃档案，暂不支持直接内嵌 PDF；请点击「另存为」查看或切换至该档案。`
    : undefined;

  const imageSrc = useMemo(() => {
    if (kind !== "image") return "";
    if (sandboxInfo && streamUrl) return streamUrl;
    if (contentQuery.data?.encoding === "base64") {
      return `data:${contentQuery.data.mime_type || "image/png"};base64,${contentQuery.data.content}`;
    }
    return streamUrl ?? "";
  }, [contentQuery.data, kind, sandboxInfo, streamUrl]);

  const showFilePicker = activeFiles.length > 1 && (effectiveView === "source" || kind === "page");
  const canRevealLocal = Boolean(artifact?.file_path && hasRevealInFileManagerBridge());
  const browserUrl =
    kind === "link"
      ? artifact?.url?.trim() && isSafeBrowserArtifactUrl(artifact.url)
        ? artifact.url.trim()
        : null
      : kind === "page" || kind === "pdf"
        ? sandboxInfo && streamUrl && isSafeBrowserArtifactUrl(streamUrl)
          ? streamUrl
          : null
        : null;

  const pushNotice = (tone: "ok" | "error" | "info", message: string) => {
    setNotice({ tone, message });
  };

  const handleCopy = async () => {
    const copyPayload =
      kind === "link"
        ? artifact?.url ?? ""
        : textContent ?? "";
    if (!copyPayload) return;
    try {
      await navigator.clipboard.writeText(copyPayload);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      pushNotice("error", "复制失败，请手动选中复制");
    }
  };

  const handleSaveAs = async () => {
    try {
      const ext = activePath.includes(".")
        ? activePath.split(".").pop() || "txt"
        : kind === "page"
          ? "html"
          : kind === "slides" || kind === "markdown"
            ? "md"
            : kind === "svg"
              ? "svg"
              : kind === "pdf"
                ? "pdf"
                : "txt";
      const filename = activePath.includes(".")
        ? activePath.split("/").pop() || sanitizeExportFilename(title, ext)
        : sanitizeExportFilename(title, ext);

      if (contentQuery.data && previewPath === activePath) {
        const base64 =
          contentQuery.data.encoding === "base64"
            ? contentQuery.data.content
            : encodeUtf8ToBase64(contentQuery.data.content);
        const saved = await saveArtifactExportFile(filename, base64, contentQuery.data.mime_type);
        if (saved) pushNotice("ok", `已保存到：${saved}`);
        return;
      }

      if (textContent !== null && previewPath === activePath) {
        const saved = await saveArtifactExportFile(
          filename,
          encodeUtf8ToBase64(textContent),
          "text/plain;charset=utf-8",
        );
        if (saved) pushNotice("ok", `已保存到：${saved}`);
        return;
      }

      if (slug) {
        const { getArtifactContent } = await import("@/hooks/use-artifacts");
        const fetched = await getArtifactContent(slug, activeVersion, activePath, artifactProfile);
        const base64 =
          fetched.encoding === "base64"
            ? fetched.content
            : encodeUtf8ToBase64(fetched.content);
        const saved = await saveArtifactExportFile(filename, base64, fetched.mime_type);
        if (saved) pushNotice("ok", `已保存到：${saved}`);
      }
    } catch (error) {
      pushNotice("error", formatOperationError(error, "另存为"));
    }
  };

  const handleReveal = async () => {
    if (!artifact?.file_path) return;
    try {
      await revealArtifactInFileManager(artifact.file_path);
    } catch (error) {
      pushNotice("error", formatOperationError(error, "在文件管理器中显示"));
    }
  };

  const handleOpenBrowser = async () => {
    if (!browserUrl) return;
    try {
      await openArtifactUrlInBrowser(browserUrl);
    } catch (error) {
      pushNotice("error", formatOperationError(error, "在浏览器中打开"));
    }
  };

  const handleBackToSession = () => {
    if (!artifact?.session_id) return;
    navigate(sessionRoute(artifact.session_id, ownerProfile));
  };

  if (!artifact && !inlineDraft) {
    return <div className={s.emptyState}>选择一个产物以在此预览。</div>;
  }

  return (
    <div className={s.root} data-testid="artifact-renderer" data-artifact-kind={kind}>
      {/* Unified Action Bar */}
      <header className={s.actionBar}>
        <div className={s.actionGroup}>
          {canToggleSource ? (
            <div className={s.segmented} role="tablist" aria-label="产物视图切换">
              <button
                type="button"
                role="tab"
                aria-selected={effectiveView === "preview"}
                className={s.segBtn}
                data-active={effectiveView === "preview" ? "true" : undefined}
                onClick={() => setView("preview")}
              >
                <UiEyeIcon size={12} aria-hidden="true" />
                预览
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={effectiveView === "source"}
                className={s.segBtn}
                data-active={effectiveView === "source" ? "true" : undefined}
                onClick={() => setView("source")}
              >
                <DocCodeIcon size={12} aria-hidden="true" />
                源码
              </button>
            </div>
          ) : (
            <span className={s.assetBadge}>{ARTIFACT_KIND_LABELS[kind]}</span>
          )}

          {versions.length > 0 ? (
            <select
              className={s.select}
              aria-label="切换产物版本"
              value={activeVersion}
              onChange={(event) => {
                const next = Number(event.target.value);
                setFileState(null);
                setInternalVersion(next);
                onVersionChange?.(next);
              }}
            >
              {[...versions]
                .sort((a, b) => b.version - a.version)
                .map((ver) => (
                  <option key={ver.version} value={ver.version}>
                    {formatVersionOption(ver)}
                  </option>
                ))}
            </select>
          ) : null}
        </div>

        <div className={s.actionGroup}>
          {textContent !== null || (kind === "link" && artifact?.url) ? (
            <button type="button" className={s.actionBtn} onClick={() => void handleCopy()}>
              {copied ? <CtrlCheckIcon size={12} aria-hidden="true" /> : <ChatCopyIcon size={12} aria-hidden="true" />}
              {copied ? "已复制" : "复制"}
            </button>
          ) : null}

          {kind !== "link" ? (
            <button type="button" className={s.actionBtn} onClick={() => void handleSaveAs()}>
              <DocDownloadIcon size={12} aria-hidden="true" />
              另存为
            </button>
          ) : null}

          {canRevealLocal ? (
            <button
              type="button"
              className={s.actionBtn}
              onClick={() => void handleReveal()}
              title={artifact?.file_path ?? undefined}
            >
              <DocFolderOpenIcon size={12} aria-hidden="true" />
              打开所在文件夹
            </button>
          ) : null}

          {browserUrl ? (
            <button
              type="button"
              className={s.actionBtn}
              onClick={() => void handleOpenBrowser()}
            >
              <NavExternalIcon size={12} aria-hidden="true" />
              在浏览器打开
            </button>
          ) : null}

          {showBackToSession && artifact?.session_id ? (
            <button
              type="button"
              className={s.actionBtn}
              onClick={handleBackToSession}
              title={artifact.session_title ?? artifact.session_id}
            >
              <ImChatBubbleIcon size={12} aria-hidden="true" />
              回到原对话
            </button>
          ) : null}

          {artifact && onDelete ? (
            <button
              type="button"
              className={`${s.actionBtn} ${s.actionBtnDanger}`}
              onClick={() => onDelete(artifact)}
              aria-label="删除产物"
            >
              <ChatDeleteIcon size={12} aria-hidden="true" />
              删除
            </button>
          ) : null}
        </div>
      </header>

      {showFilePicker ? (
        <div className={s.fileStrip} role="navigation" aria-label="多文件选择">
          {activeFiles.map((file) => (
            <button
              key={file.path}
              type="button"
              className={s.fileChip}
              data-active={activePath === file.path ? "true" : undefined}
              onClick={() => {
                setFileState({ version: activeVersion, path: file.path });
                if (
                  kind === "page" &&
                  effectiveView === "preview" &&
                  !/\.html?$/i.test(file.path)
                ) {
                  setView("source");
                }
              }}
            >
              <DocCodeIcon size={12} aria-hidden="true" />
              {file.path}
            </button>
          ))}
        </div>
      ) : null}

      {historicalFilesUnavailable ? (
        <div
          className={s.feedbackBanner}
          data-tone="info"
          role="status"
          data-testid="artifact-historical-files-hint"
        >
          <span>
            历史版本 v{activeVersion} 包含 {activeVersionMeta?.file_count} 个文件，当前仅展示入口文件（{entryFile}），完整文件列表请切回当前版本 v{artifact?.current_version}。
          </span>
          <button
            type="button"
            className={s.actionBtn}
            onClick={() => {
              const latest = artifact?.current_version ?? 1;
              setFileState(null);
              setInternalVersion(latest);
              onVersionChange?.(latest);
            }}
          >
            切回当前版本
          </button>
        </div>
      ) : null}

      {activeNotice ? (
        <div className={s.feedbackBanner} data-tone={activeNotice.tone} role="status">
          <span>{activeNotice.message}</span>
          <button type="button" className={s.actionBtn} onClick={() => setNotice(null)}>
            关闭
          </button>
        </div>
      ) : null}

      <ArtifactOwnerProfileContext.Provider value={ownerProfile}>
      <div className={s.body}>
        <Suspense fallback={<LoadingState variant="block" label="正在加载产物渲染器…" />}>
          {contentQuery.isLoading && needsContent && textContent === null ? (
            <LoadingState variant="block" label="正在读取产物内容…" />
          ) : contentQuery.isError && needsContent && textContent === null ? (
            <div className={s.emptyState}>
              <div>读取产物内容失败：{contentQuery.error instanceof Error ? contentQuery.error.message : "未知错误"}</div>
            </div>
          ) : effectiveView === "source" ? (
            <LazyCodeRenderer
              value={textContent ?? ""}
              filePath={activePath}
              language={artifact?.language ?? inlineDraft?.language ?? undefined}
              ariaLabel={`${title} 源码预览`}
            />
          ) : kind === "page" ? (
            <LazyPageRenderer
              title={title}
              slug={slug}
              version={activeVersion}
              entryFile={pageEntryPath}
              htmlContent={textContent}
              sandboxInfo={sandboxInfo}
              showOpenInBrowser={!(browserUrl && previewPath === pageEntryPath)}
              onNotice={pushNotice}
            />
          ) : kind === "slides" ? (
            <LazySlidesRenderer
              title={title}
              markdown={textContent ?? ""}
              onNotice={pushNotice}
            />
          ) : kind === "markdown" ? (
            <LazyMarkdownRendererView
              title={title}
              markdown={textContent ?? ""}
              filePath={artifact?.file_path}
              sessionId={artifact?.session_id}
              onNotice={pushNotice}
            />
          ) : kind === "svg" ? (
            <LazySvgRenderer
              title={title}
              svgContent={textContent ?? ""}
              onNotice={pushNotice}
            />
          ) : kind === "image" ? (
            <LazyImageRenderer
              title={title}
              src={imageSrc}
            />
          ) : kind === "pdf" ? (
            <LazyPdfRenderer
              title={title}
              streamUrl={pdfStreamUrl}
              filePath={artifact?.file_path}
              sandboxInfo={sandboxInfo}
              showSubToolbar={false}
              unavailableMessage={pdfUnavailableMessage}
              onSaveAs={() => void handleSaveAs()}
              onNotice={pushNotice}
            />
          ) : kind === "files" && slug ? (
            <LazyFilesRenderer
              slug={slug}
              version={activeVersion}
              profile={ownerProfile}
              icon={artifact?.icon}
              filePath={artifact?.file_path}
              assetJsonContent={activePath === "asset.json" ? textContent : null}
              files={activeFiles}
              onInspectFile={(relPath) => {
                setFileState({ version: activeVersion, path: relPath });
                setView("source");
              }}
              onNotice={pushNotice}
            />
          ) : kind === "link" ? (
            <LazyLinkRenderer
              title={title}
              url={artifact?.url ?? null}
              summary={artifact?.summary}
              onNotice={pushNotice}
            />
          ) : (
            <LazyCodeRenderer
              value={textContent ?? ""}
              filePath={activePath}
              language={artifact?.language ?? inlineDraft?.language}
            />
          )}
        </Suspense>
      </div>
      </ArtifactOwnerProfileContext.Provider>
    </div>
  );
}
