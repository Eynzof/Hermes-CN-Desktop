import { memo, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  DocBundleIcon,
  DocHtmlIcon,
  DocLinkIcon,
  DocPdfIcon,
} from "@hermes/icons";
import { useTheme } from "@hermes/shared-ui";
import {
  buildArtifactSandboxUrl,
  type ArtifactContentResponse,
  type ArtifactDetail,
  type ArtifactSandboxInfo,
  type ArtifactSummary,
} from "@hermes/protocol";
import {
  ArtifactOwnerProfileContext,
  artifactKeys,
  getArtifactContent,
  getArtifactDetail,
} from "@/hooks/use-artifacts";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { formatBytes } from "@/lib/preview-rail";
import { runtime } from "@/lib/runtime";
import { resolveArtifactFileUrl } from "./artifact-meta";
import {
  injectInlineHtmlTheme,
  postArtifactThemeToIframe,
  resolveArtifactThemeMode,
} from "./artifact-theme";
import { sanitizeSvgMarkup } from "./svg-renderer";
import {
  extractLinkPreviewMeta,
  extractSlideCoverPreview,
  fileExtensionBadge,
  findBundleVisualFile,
  parseMarkdownPreviewBlocks,
  resolveCodeLanguageLabel,
  runWithThumbnailConcurrency,
  tokenizeCodeLine,
} from "./artifact-thumbnail-utils";
import s from "./artifacts-library.module.css";

const PAGE_VIRTUAL_WIDTH = 960;
const PAGE_VIRTUAL_HEIGHT = 600;
const THUMB_PAGE_SANDBOX = "allow-scripts";

function useInViewOnce(ref: React.RefObject<HTMLElement | null>): boolean {
  const [inView, setInView] = useState(() => typeof IntersectionObserver === "undefined");

  useEffect(() => {
    if (inView) return;
    const node = ref.current;
    if (!node || typeof IntersectionObserver === "undefined") {
      setInView(true);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting || entry.intersectionRatio > 0)) {
          setInView(true);
          observer.disconnect();
        }
      },
      { rootMargin: "200px" },
    );

    observer.observe(node);
    return () => observer.disconnect();
  }, [inView, ref]);

  return inView;
}

function useContainerWidth(
  ref: React.RefObject<HTMLElement | null>,
  enabled: boolean,
): number {
  const [width, setWidth] = useState(320);

  useEffect(() => {
    if (!enabled) return;
    const node = ref.current;
    if (!node) return;

    const measure = () => {
      const next = node.getBoundingClientRect().width;
      if (next > 0) setWidth(next);
    };

    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [enabled, ref]);

  return width;
}

function useLazyThumbnailContent(
  slug: string,
  version: number,
  path: string | null | undefined,
  enabled: boolean,
  profile: string,
) {
  const targetPath = path ?? "";
  return useQuery<ArtifactContentResponse>({
    queryKey: artifactKeys.content(profile, slug, version, targetPath),
    enabled: enabled && Boolean(slug) && version >= 1 && Boolean(targetPath) && runtime.isBackendReady(),
    staleTime: 60_000,
    retry: false,
    queryFn: ({ signal }) =>
      runWithThumbnailConcurrency(
        () => getArtifactContent(slug, version, targetPath, profile, signal),
        signal,
      ),
  });
}

function useLazyThumbnailDetail(slug: string, enabled: boolean, profile: string) {
  return useQuery<ArtifactDetail>({
    queryKey: artifactKeys.detail(profile, slug),
    enabled: enabled && Boolean(slug) && runtime.isBackendReady(),
    staleTime: 60_000,
    retry: false,
    queryFn: ({ signal }) =>
      runWithThumbnailConcurrency(() => getArtifactDetail(slug, profile, signal), signal),
  });
}

// ── Individual Format Thumbnail Renderers ─────────────────────────────

function PageThumbnail({
  item,
  profile,
  sandboxInfo,
  inView,
  stageWidth,
}: {
  item: ArtifactSummary;
  profile: string;
  sandboxInfo?: ArtifactSandboxInfo | null;
  inView: boolean;
  stageWidth: number;
}) {
  const { config } = useTheme();
  const activeTheme = config.theme;
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  const initialThemeRef = useRef({ key: "", theme: activeTheme });
  const identityKey = `${profile}:${item.slug}:${item.current_version}:${item.entry_file}:${sandboxInfo?.baseUrl ?? ""}:${sandboxInfo?.nonce ?? ""}`;
  if (initialThemeRef.current.key !== identityKey) {
    initialThemeRef.current = { key: identityKey, theme: activeTheme };
  }

  const sandboxUrl = useMemo(() => {
    if (!sandboxInfo) return null;
    try {
      const initialTheme = initialThemeRef.current.theme;
      return buildArtifactSandboxUrl(sandboxInfo, {
        slug: item.slug,
        version: item.current_version,
        path: item.entry_file,
        mode: resolveArtifactThemeMode(initialTheme),
        theme: initialTheme,
      });
    } catch {
      return null;
    }
  }, [item.current_version, item.entry_file, item.slug, sandboxInfo]);

  const contentQuery = useLazyThumbnailContent(
    item.slug,
    item.current_version,
    item.entry_file,
    inView && !sandboxUrl,
    profile,
  );

  const fallbackSrcDoc = useMemo(() => {
    if (sandboxUrl) return null;
    const html =
      contentQuery.data?.encoding === "utf-8" ? contentQuery.data.content : null;
    if (!html) return null;
    return injectInlineHtmlTheme(html, initialThemeRef.current.theme);
  }, [contentQuery.data, sandboxUrl]);

  const syncTheme = useCallback(() => {
    postArtifactThemeToIframe(iframeRef.current, activeTheme);
  }, [activeTheme]);

  useEffect(() => {
    syncTheme();
  }, [syncTheme]);

  if (!inView || (!sandboxUrl && contentQuery.isLoading)) {
    return (
      <div className={s.thumbSkeleton} data-testid="artifact-thumb-skeleton">
        <div className={s.thumbSkeletonHeader} />
        <div className={s.thumbSkeletonCards}>
          <span />
          <span />
          <span />
        </div>
        <div className={s.thumbSkeletonChart} />
      </div>
    );
  }

  if (!sandboxUrl && !fallbackSrcDoc) {
    return (
      <div className={s.thumbFallback} data-testid="artifact-thumb-page-fallback">
        <DocHtmlIcon size={24} aria-hidden="true" />
        <span className={s.thumbFallbackTitle}>{item.title}</span>
        <span className={s.thumbFallbackSub}>{item.entry_file}</span>
      </div>
    );
  }

  const scale = Math.max(0.18, (stageWidth + 2) / PAGE_VIRTUAL_WIDTH);

  return (
    <div className={s.thumbPageViewport} data-testid="artifact-thumb-page">
      <iframe
        ref={iframeRef}
        className={s.thumbPageIframe}
        data-testid="artifact-thumb-page-iframe"
        title={`${item.title} 缩略预览`}
        src={sandboxUrl ?? undefined}
        srcDoc={sandboxUrl ? undefined : (fallbackSrcDoc ?? undefined)}
        width={PAGE_VIRTUAL_WIDTH}
        height={PAGE_VIRTUAL_HEIGHT}
        style={{ transform: `scale(${scale})` }}
        sandbox={THUMB_PAGE_SANDBOX}
        referrerPolicy="no-referrer"
        tabIndex={-1}
        aria-hidden="true"
        onLoad={syncTheme}
      />
    </div>
  );
}

function SlidesThumbnail({ item, profile, inView }: { item: ArtifactSummary; profile: string; inView: boolean }) {
  const contentQuery = useLazyThumbnailContent(
    item.slug,
    item.current_version,
    item.entry_file,
    inView,
    profile,
  );

  const markdown = contentQuery.data?.encoding === "utf-8" ? contentQuery.data.content : "";
  const cover = useMemo(
    () => extractSlideCoverPreview(markdown, item.title),
    [item.title, markdown],
  );

  if (!inView || (contentQuery.isLoading && !markdown)) {
    return (
      <div className={s.thumbSlidesStage} data-testid="artifact-thumb-skeleton">
        <div className={s.thumbSlideSheet} data-cover="true">
          <div className={s.thumbSlideTitle}>{item.title}</div>
          {item.summary ? <div className={s.thumbSlideSubtitle}>{item.summary}</div> : null}
        </div>
      </div>
    );
  }

  return (
    <div className={s.thumbSlidesStage} data-testid="artifact-thumb-slides">
      <div className={s.thumbSlideSheet} data-cover={cover.isCover ? "true" : undefined}>
        <div className={s.thumbSlideAccentBar} aria-hidden="true" />
        <div className={s.thumbSlideTitle}>{cover.title}</div>
        {cover.subtitle ? <div className={s.thumbSlideSubtitle}>{cover.subtitle}</div> : null}
        {cover.bullets.length > 0 ? (
          <ul className={s.thumbSlideBullets}>
            {cover.bullets.map((line, idx) => (
              <li key={idx}>{line}</li>
            ))}
          </ul>
        ) : null}
      </div>
      <span className={s.thumbCornerBadge} data-testid="artifact-thumb-slides-count">
        {cover.slideCount} 页
      </span>
    </div>
  );
}

function MarkdownThumbnail({ item, profile, inView }: { item: ArtifactSummary; profile: string; inView: boolean }) {
  const contentQuery = useLazyThumbnailContent(
    item.slug,
    item.current_version,
    item.entry_file,
    inView,
    profile,
  );

  const markdown = contentQuery.data?.encoding === "utf-8" ? contentQuery.data.content : "";
  const blocks = useMemo(() => parseMarkdownPreviewBlocks(markdown, 9), [markdown]);

  return (
    <div className={s.thumbDocStage} data-testid="artifact-thumb-markdown">
      <div className={s.thumbPaperSheet}>
        {blocks.length > 0 ? (
          blocks.map((block, idx) => {
            if (block.kind === "h1") {
              return (
                <div key={idx} className={s.thumbPaperH1}>
                  {block.text}
                </div>
              );
            }
            if (block.kind === "h2" || block.kind === "h3") {
              return (
                <div key={idx} className={s.thumbPaperH2}>
                  {block.text}
                </div>
              );
            }
            if (block.kind === "bullet") {
              return (
                <div key={idx} className={s.thumbPaperBullet}>
                  <span className={s.thumbPaperDot} aria-hidden="true" />
                  <span>{block.text}</span>
                </div>
              );
            }
            if (block.kind === "quote") {
              return (
                <div key={idx} className={s.thumbPaperQuote}>
                  {block.text}
                </div>
              );
            }
            if (block.kind === "code") {
              return (
                <div key={idx} className={s.thumbPaperCode}>
                  {block.text}
                </div>
              );
            }
            return (
              <div key={idx} className={s.thumbPaperP}>
                {block.text}
              </div>
            );
          })
        ) : (
          <>
            <div className={s.thumbPaperH1}>{item.title}</div>
            {item.summary ? (
              <div className={s.thumbPaperP}>{item.summary}</div>
            ) : (
              <div className={s.thumbPaperLines} aria-hidden="true">
                <span />
                <span />
                <span />
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function SvgThumbnail({ item, profile, inView }: { item: ArtifactSummary; profile: string; inView: boolean }) {
  const contentQuery = useLazyThumbnailContent(
    item.slug,
    item.current_version,
    item.entry_file,
    inView,
    profile,
  );

  const sanitized = useMemo(() => {
    if (contentQuery.data?.encoding !== "utf-8" || !contentQuery.data.content) return null;
    return sanitizeSvgMarkup(contentQuery.data.content);
  }, [contentQuery.data]);

  if (!inView || (contentQuery.isLoading && !sanitized)) {
    return (
      <div className={s.thumbSkeleton} data-testid="artifact-thumb-skeleton">
        <div className={s.thumbSkeletonChart} />
      </div>
    );
  }

  if (!sanitized) {
    return (
      <div className={s.thumbFallback} data-testid="artifact-thumb-svg-fallback">
        <span className={s.thumbFallbackTitle}>{item.title}</span>
        <span className={s.thumbFallbackSub}>{item.entry_file}</span>
      </div>
    );
  }

  return (
    <div
      className={s.thumbSvgStage}
      data-testid="artifact-thumb-svg"
      dangerouslySetInnerHTML={{ __html: sanitized }}
    />
  );
}

function ImageThumbnail({
  item,
  profile,
  sandboxInfo,
  inView,
}: {
  item: ArtifactSummary;
  profile: string;
  sandboxInfo?: ArtifactSandboxInfo | null;
  inView: boolean;
}) {
  const imgKey = `${profile}:${item.slug}:${item.current_version}:${item.entry_file}`;
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const imgFailed = failedKey === imgKey;

  const directUrl = useMemo(() => {
    try {
      return resolveArtifactFileUrl(sandboxInfo, {
        slug: item.slug,
        version: item.current_version,
        path: item.entry_file,
        profile,
      });
    } catch {
      return "";
    }
  }, [item.current_version, item.entry_file, item.slug, profile, sandboxInfo]);

  const fallbackQuery = useLazyThumbnailContent(
    item.slug,
    item.current_version,
    item.entry_file,
    inView && (imgFailed || !directUrl),
    profile,
  );

  const src = useMemo(() => {
    if (!imgFailed && directUrl) return directUrl;
    if (fallbackQuery.data?.encoding === "base64") {
      return `data:${fallbackQuery.data.mime_type || "image/png"};base64,${fallbackQuery.data.content}`;
    }
    return "";
  }, [directUrl, fallbackQuery.data, imgFailed]);

  if (!src) {
    return (
      <div className={s.thumbFallback} data-testid="artifact-thumb-image-fallback">
        <span className={s.thumbFallbackTitle}>{item.title}</span>
        <span className={s.thumbFallbackSub}>{item.entry_file}</span>
      </div>
    );
  }

  return (
    <div className={s.thumbImageStage} data-testid="artifact-thumb-image">
      <img
        className={s.thumbImageEl}
        src={src}
        alt={item.title}
        loading="lazy"
        onError={() => {
          if (!imgFailed) setFailedKey(imgKey);
        }}
      />
    </div>
  );
}

function CodeThumbnail({ item, profile, inView }: { item: ArtifactSummary; profile: string; inView: boolean }) {
  const contentQuery = useLazyThumbnailContent(
    item.slug,
    item.current_version,
    item.entry_file,
    inView,
    profile,
  );

  const langLabel = useMemo(
    () => resolveCodeLanguageLabel(item.language, item.entry_file),
    [item.entry_file, item.language],
  );

  const lines = useMemo(() => {
    if (contentQuery.data?.encoding !== "utf-8" || !contentQuery.data.content) return [];
    return contentQuery.data.content.replace(/\r\n?/g, "\n").split("\n").slice(0, 12);
  }, [contentQuery.data]);

  return (
    <div className={s.thumbCodeStage} data-testid="artifact-thumb-code">
      <span className={s.thumbCodeLang} data-testid="artifact-thumb-code-lang">
        {langLabel}
      </span>
      {lines.length > 0 ? (
        <div className={s.thumbCodeLines} aria-hidden="true">
          {lines.map((line, idx) => (
            <div key={idx} className={s.thumbCodeRow}>
              <span className={s.thumbCodeGutter}>{idx + 1}</span>
              <span className={s.thumbCodeText}>
                {tokenizeCodeLine(line).map((tok, tokIdx) => (
                  <span key={tokIdx} data-tok={tok.kind}>
                    {tok.text}
                  </span>
                ))}
              </span>
            </div>
          ))}
        </div>
      ) : (
        <div className={s.thumbCodePlaceholder}>
          <div className={s.thumbCodeFile}>{item.entry_file}</div>
          <div className={s.thumbPaperLines} aria-hidden="true">
            <span />
            <span />
            <span />
          </div>
        </div>
      )}
    </div>
  );
}

function FilesThumbnail({
  item,
  profile,
  sandboxInfo,
  inView,
}: {
  item: ArtifactSummary;
  profile: string;
  sandboxInfo?: ArtifactSandboxInfo | null;
  inView: boolean;
}) {
  const detailQuery = useLazyThumbnailDetail(item.slug, inView, profile);
  const files = detailQuery.data?.current_files ?? [];
  const visualCandidate = useMemo(() => findBundleVisualFile(files), [files]);

  const svgQuery = useLazyThumbnailContent(
    item.slug,
    item.current_version,
    visualCandidate?.kind === "svg" ? visualCandidate.file.path : null,
    inView && visualCandidate?.kind === "svg",
    profile,
  );

  const sanitizedSvg = useMemo(() => {
    if (svgQuery.data?.encoding !== "utf-8" || !svgQuery.data.content) return null;
    return sanitizeSvgMarkup(svgQuery.data.content);
  }, [svgQuery.data]);

  const imageUrl = useMemo(() => {
    if (visualCandidate?.kind !== "image") return null;
    try {
      return resolveArtifactFileUrl(sandboxInfo, {
        slug: item.slug,
        version: item.current_version,
        path: visualCandidate.file.path,
        profile,
      });
    } catch {
      return null;
    }
  }, [item.current_version, item.slug, profile, sandboxInfo, visualCandidate]);

  const totalFiles = Math.max(item.file_count, files.length);

  if (imageUrl) {
    return (
      <div className={s.thumbImageStage} data-testid="artifact-thumb-files-image">
        <img
          className={s.thumbImageEl}
          src={imageUrl}
          alt={item.title}
          loading="lazy"
        />
        <span className={s.thumbCornerBadge}>{totalFiles} 个文件</span>
      </div>
    );
  }

  if (sanitizedSvg) {
    return (
      <div className={s.thumbSvgStage} data-testid="artifact-thumb-files-svg">
        <div
          className={s.thumbSvgInner}
          dangerouslySetInnerHTML={{ __html: sanitizedSvg }}
        />
        <span className={s.thumbCornerBadge}>{totalFiles} 个文件</span>
      </div>
    );
  }

  const visibleFiles = files.slice(0, 4);

  return (
    <div className={s.thumbFilesStage} data-testid="artifact-thumb-files">
      <div className={s.thumbFilesSheet}>
        <div className={s.thumbFilesHead}>
          <DocBundleIcon size={12} aria-hidden="true" />
          <span>文件清单</span>
        </div>
        {visibleFiles.length > 0 ? (
          <ul className={s.thumbFilesList}>
            {visibleFiles.map((file) => (
              <li key={file.path} className={s.thumbFilesRow}>
                <span className={s.thumbFilesExt}>{fileExtensionBadge(file.path)}</span>
                <span className={s.thumbFilesName}>{file.path}</span>
                <span className={s.thumbFilesSize}>{formatBytes(file.size_bytes)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <div className={s.thumbFilesFallback}>
            <div className={s.thumbFilesRow}>
              <span className={s.thumbFilesExt}>{fileExtensionBadge(item.entry_file)}</span>
              <span className={s.thumbFilesName}>{item.entry_file}</span>
              <span className={s.thumbFilesSize}>{formatBytes(item.size_bytes)}</span>
            </div>
            {item.summary ? <div className={s.thumbFilesSummary}>{item.summary}</div> : null}
          </div>
        )}
      </div>
      <span className={s.thumbCornerBadge}>{totalFiles} 个文件</span>
    </div>
  );
}

function PdfThumbnail({ item }: { item: ArtifactSummary }) {
  return (
    <div className={s.thumbDocStage} data-testid="artifact-thumb-pdf">
      <div className={s.thumbPdfSheet}>
        <div className={s.thumbPdfTop}>
          <span className={s.thumbPdfBadge}>PDF</span>
          <span className={s.thumbPdfSize}>{formatBytes(item.size_bytes)}</span>
        </div>
        <div className={s.thumbPdfBody}>
          <DocPdfIcon size={20} className={s.thumbPdfIcon} aria-hidden="true" />
          <div className={s.thumbPdfTitle}>{item.title}</div>
          <div className={s.thumbPdfFile}>{item.entry_file}</div>
        </div>
        <div className={s.thumbPdfBars} aria-hidden="true">
          <span />
          <span />
        </div>
      </div>
    </div>
  );
}

function LinkThumbnail({ item }: { item: ArtifactSummary }) {
  const meta = useMemo(
    () => extractLinkPreviewMeta(item.url, item.title),
    [item.title, item.url],
  );

  return (
    <div className={s.thumbLinkStage} data-testid="artifact-thumb-link">
      <div className={s.thumbLinkCard}>
        <div className={s.thumbLinkChrome}>
          <span className={s.thumbLinkMonogram} aria-hidden="true">
            {meta.initial}
          </span>
          <span className={s.thumbLinkHost}>{meta.host}</span>
          <DocLinkIcon size={12} className={s.thumbLinkIcon} aria-hidden="true" />
        </div>
        <div className={s.thumbLinkPath}>{meta.path}</div>
        {item.summary ? (
          <div className={s.thumbLinkSummary}>{item.summary}</div>
        ) : (
          <div className={s.thumbLinkTitle}>{item.title}</div>
        )}
      </div>
    </div>
  );
}

// ── Public Unified Thumbnail Stage ────────────────────────────────────

export interface ArtifactThumbnailProps {
  item: ArtifactSummary;
  /** Immutable queried owner profile (never infer from cloned manifest `item.profile`). */
  profile?: string | null;
  sandboxInfo?: ArtifactSandboxInfo | null;
}

export const ArtifactThumbnail = memo(function ArtifactThumbnail({ item, profile, sandboxInfo }: ArtifactThumbnailProps) {
  const activeProfile = useActiveProfileName();
  const ctxProfile = useContext(ArtifactOwnerProfileContext);
  const ownerProfile = profile?.trim() || ctxProfile?.trim() || activeProfile;
  // Desktop loopback sandbox proxies only `activeProfile`; mask it whenever previewing another profile.
  const effectiveSandboxInfo = ownerProfile === activeProfile ? sandboxInfo : null;
  const stageRef = useRef<HTMLDivElement | null>(null);
  const inView = useInViewOnce(stageRef);
  const stageWidth = useContainerWidth(stageRef, item.kind === "page");

  return (
    <div
      ref={stageRef}
      className={s.thumbStage}
      data-testid="artifact-thumbnail-stage"
      data-artifact-kind={item.kind}
      data-in-view={inView ? "true" : "false"}
    >
      {item.kind === "page" ? (
        <PageThumbnail
          item={item}
          profile={ownerProfile}
          sandboxInfo={effectiveSandboxInfo}
          inView={inView}
          stageWidth={stageWidth}
        />
      ) : item.kind === "slides" ? (
        <SlidesThumbnail item={item} profile={ownerProfile} inView={inView} />
      ) : item.kind === "markdown" ? (
        <MarkdownThumbnail item={item} profile={ownerProfile} inView={inView} />
      ) : item.kind === "svg" ? (
        <SvgThumbnail item={item} profile={ownerProfile} inView={inView} />
      ) : item.kind === "image" ? (
        <ImageThumbnail
          item={item}
          profile={ownerProfile}
          sandboxInfo={effectiveSandboxInfo}
          inView={inView}
        />
      ) : item.kind === "code" ? (
        <CodeThumbnail item={item} profile={ownerProfile} inView={inView} />
      ) : item.kind === "files" ? (
        <FilesThumbnail
          item={item}
          profile={ownerProfile}
          sandboxInfo={effectiveSandboxInfo}
          inView={inView}
        />
      ) : item.kind === "pdf" ? (
        <PdfThumbnail item={item} />
      ) : (
        <LinkThumbnail item={item} />
      )}
    </div>
  );
});
