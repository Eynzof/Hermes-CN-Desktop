import { useInlinePreview } from "./use-inline-preview";
import { registerEscapeHandler } from "@/lib/shortcut-registry";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  ChatCollapseIcon,
  ChatCopyIcon,
  ChatExpandIcon,
  CtrlChevronDownIcon,
  CtrlChevronUpIcon,
  DocDownloadIcon,
  DocImageIcon,
  ImDesktopIcon,
  ImMobileIcon,
  NavExternalIcon,
  SysWarnIcon,
  UiSlidersIcon,
} from "@hermes/icons";
import { useTheme } from "@hermes/shared-ui";
import { buildArtifactSandboxUrl, type ArtifactSandboxInfo } from "@hermes/protocol";
import {
  ArtifactOwnerProfileContext,
  getArtifactContent,
  openArtifactUrlInBrowser,
} from "@/hooks/use-artifacts";
import {
  copyPngBase64ToClipboard,
  desktopPreviewBridge,
  downloadPngBase64,
  type PreviewSnapshotResult,
} from "@/lib/desktop-preview-bridge";
import { buildSandboxConsoleBridgeScript } from "@/lib/jsx-sandbox-compiler";
import { formatOperationError } from "@/lib/error-normalizer";
import {
  DEFAULT_RICH_COPY_TIMEOUT_MS,
  copyRichContentToClipboard,
} from "@/lib/rich-copy";
import { runtime } from "@/lib/runtime";
import { sanitizeExportFilename } from "./artifact-meta";
import {
  injectInlineHtmlTheme,
  postArtifactThemeToIframe,
  resolveArtifactThemeMode,
} from "./artifact-theme";
import s from "./artifacts.module.css";
import ir from "./image-renderer.module.css";
import ps from "./page-renderer.module.css";

/**
 * Mandatory iframe sandbox flags for interactive HTML artifacts.
 * STRICTLY FORBIDS `allow-same-origin`, `allow-top-navigation`, `allow-modals`,
 * and `allow-popups`.
 */
export const ARTIFACT_IFRAME_SANDBOX = "allow-scripts allow-forms";

export type PageViewport = "desktop" | "tablet" | "mobile";

export const PAGE_VIEWPORT_STORAGE_KEY = "hermes:page-renderer:viewport";

const MAX_CONSOLE_ERRORS = 50;

export interface SandboxConsoleErrorEntry {
  id: number;
  source: "console.error" | "onerror" | "unhandledrejection";
  message: string;
  stack?: string;
  timestamp: number;
}

export interface PageRendererProps {
  title: string;
  slug?: string | null;
  version?: number;
  entryFile: string;
  /** Raw HTML or JSX/TSX text (used for browser/inline fallback or JSX compilation). */
  htmlContent?: string | null;
  /** Optional loopback workspace preview URL (`/w/<ws-nonce>/...`) for local HTML files. */
  workspacePreviewUrl?: string | null;
  sandboxInfo?: ArtifactSandboxInfo | null;
  showOpenInBrowser?: boolean;
  onNotice?: (tone: "ok" | "error" | "info", message: string) => void;
}

function readPersistedViewport(): PageViewport {
  if (typeof window === "undefined") return "desktop";
  try {
    const raw = window.localStorage?.getItem(PAGE_VIEWPORT_STORAGE_KEY);
    if (raw === "desktop" || raw === "tablet" || raw === "mobile") {
      return raw;
    }
  } catch {
    // Storage unavailable in restricted context.
  }
  return "desktop";
}

function writePersistedViewport(viewport: PageViewport): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage?.setItem(PAGE_VIEWPORT_STORAGE_KEY, viewport);
  } catch {
    // Ignore quota / privacy mode errors.
  }
}

export function isJsxEntryFile(entryFile: string): boolean {
  return /\.(?:jsx|tsx)$/i.test(entryFile.trim());
}

function injectConsoleBridgeIntoHtml(html: string): string {
  if (html.includes("data-hermes-console-bridge")) return html;
  const script = buildSandboxConsoleBridgeScript();
  const headMatch = html.match(/<head(?:\s[^>]*)?>/i);
  if (headMatch && typeof headMatch.index === "number") {
    const pos = headMatch.index + headMatch[0].length;
    return `${html.slice(0, pos)}${script}${html.slice(pos)}`;
  }
  const doctypeMatch = html.match(/^\s*<!doctype[^>]*>/i);
  if (doctypeMatch && typeof doctypeMatch.index === "number") {
    const pos = doctypeMatch.index + doctypeMatch[0].length;
    return `${html.slice(0, pos)}${script}${html.slice(pos)}`;
  }
  return `${script}${html}`;
}

function parseConsoleSource(raw: unknown): SandboxConsoleErrorEntry["source"] {
  if (raw === "console.error" || raw === "onerror" || raw === "unhandledrejection") {
    return raw;
  }
  return "console.error";
}

export function PageRenderer({
  title,
  slug,
  version,
  entryFile,
  htmlContent,
  workspacePreviewUrl,
  sandboxInfo,
  showOpenInBrowser = true,
  onNotice,
}: PageRendererProps) {
  const { config } = useTheme();
  const ownerProfile = useContext(ArtifactOwnerProfileContext);
  const activeTheme = config.theme;
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  const [viewport, setViewportState] = useState<PageViewport>(() => readPersistedViewport());
  const [fullscreen, setFullscreen] = useState(false);
  const [consoleErrors, setConsoleErrors] = useState<SandboxConsoleErrorEntry[]>([]);
  const [consoleExpanded, setConsoleExpanded] = useState(false);
  const [capturingSnapshot, setCapturingSnapshot] = useState(false);
  const [lastSnapshot, setLastSnapshot] = useState<PreviewSnapshotResult | null>(null);
  const [richCopyState, setRichCopyState] = useState<"idle" | "copying" | "copied" | "error">("idle");
  const [jsxCompileState, setJsxCompileState] = useState<{
    key: string;
    html: string | null;
    error: string | null;
    loading: boolean;
  }>({ key: "", html: null, error: null, loading: false });

  const copyTimerRef = useRef<number | null>(null);
  const copyMountedRef = useRef(true);
  const copySeqRef = useRef(0);
  const copyAbortRef = useRef<AbortController | null>(null);
  const consoleSeqRef = useRef(0);

  const isJsx = useMemo(() => isJsxEntryFile(entryFile), [entryFile]);

  const setViewport = useCallback((next: PageViewport) => {
    setViewportState(next);
    writePersistedViewport(next);
  }, []);

  useEffect(() => {
    copyMountedRef.current = true;
    return () => {
      copyMountedRef.current = false;
      copySeqRef.current += 1;
      copyAbortRef.current?.abort();
      copyAbortRef.current = null;
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  // Capture initial theme query params per artifact version so switching themes
  // pushes `postMessage` hot-updates instead of reloading the iframe.
  const initialThemeRef = useRef({ key: "", theme: activeTheme });
  const identityKey = `${slug ?? "inline"}:${version ?? 0}:${entryFile}:${workspacePreviewUrl ?? ""}:${sandboxInfo?.baseUrl ?? ""}:${sandboxInfo?.nonce ?? ""}`;
  if (initialThemeRef.current.key !== identityKey) {
    initialThemeRef.current = { key: identityKey, theme: activeTheme };
  }

  // Compile JSX/TSX lazily via sucrase when entryFile is `.jsx` / `.tsx`.
  const jsxSourceKey = isJsx ? `${identityKey}:${htmlContent ?? ""}` : "";
  useEffect(() => {
    if (!isJsx) return;
    let cancelled = false;
    setJsxCompileState({ key: jsxSourceKey, html: null, error: null, loading: true });

    void (async () => {
      try {
        let source = typeof htmlContent === "string" ? htmlContent : "";
        if (!source && slug && version) {
          const fetched = await getArtifactContent(slug, version, entryFile, ownerProfile ?? undefined);
          if (cancelled) return;
          source = fetched.encoding === "utf-8" ? fetched.content : "";
        }
        if (!source.trim()) {
          if (!cancelled) {
            setJsxCompileState({
              key: jsxSourceKey,
              html: null,
              error: "组件源码为空，暂无法编译预览。",
              loading: false,
            });
          }
          return;
        }
        const { compileJsxToSandboxHtml } = await import("@/lib/jsx-sandbox-compiler");
        const compiled = await compileJsxToSandboxHtml(source, {
          title,
          isTypeScript: /\.tsx$/i.test(entryFile),
          theme: initialThemeRef.current.theme,
        });
        if (cancelled) return;
        setJsxCompileState({
          key: jsxSourceKey,
          html: compiled.html,
          error: compiled.ok ? null : (compiled.error ?? "JSX 编译失败"),
          loading: false,
        });
      } catch (err) {
        if (cancelled) return;
        setJsxCompileState({
          key: jsxSourceKey,
          html: null,
          error: formatOperationError(err, "编译 JSX 组件"),
          loading: false,
        });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [entryFile, htmlContent, isJsx, jsxSourceKey, ownerProfile, slug, title, version]);

  const sandboxUrl = useMemo(() => {
    if (isJsx) return null;
    if (workspacePreviewUrl) return workspacePreviewUrl;
    if (!sandboxInfo || !slug || !version) return null;
    try {
      const initialTheme = initialThemeRef.current.theme;
      return buildArtifactSandboxUrl(sandboxInfo, {
        slug,
        version,
        path: entryFile,
        mode: resolveArtifactThemeMode(initialTheme),
        theme: initialTheme,
      });
    } catch {
      return null;
    }
  }, [entryFile, isJsx, sandboxInfo, slug, version, workspacePreviewUrl]);

  const fallbackSrcDoc = useMemo(() => {
    if (isJsx) {
      return jsxCompileState.key === jsxSourceKey ? jsxCompileState.html : null;
    }
    if (sandboxUrl || typeof htmlContent !== "string") return null;
    const themed = injectInlineHtmlTheme(htmlContent, initialThemeRef.current.theme);
    return injectConsoleBridgeIntoHtml(themed);
  }, [htmlContent, isJsx, jsxCompileState.html, jsxCompileState.key, jsxSourceKey, sandboxUrl]);

  const inline = useInlinePreview(iframeRef, fallbackSrcDoc, sandboxInfo?.baseUrl, Boolean(slug) && !isJsx);
  // Never run desktop JSX under the main document's inherited script policy while the shell loads.
  const needsJsxShell = isJsx && typeof window !== "undefined" && Boolean(window.hermesDesktop?.artifactSandboxInfo);
  const iframeLoadedRef = useRef(false);
  const useWebappPreviewShell = !sandboxUrl && !isJsx && runtime.isGatewayWebapp() && Boolean(fallbackSrcDoc);
  const webappPreviewUrl = useWebappPreviewShell
    ? `${runtime.getBasePath()}/assets/webapp-preview.html`
    : null;

  useEffect(() => {
    iframeLoadedRef.current = false;
  }, [webappPreviewUrl]);

  const syncTheme = useCallback(() => {
    postArtifactThemeToIframe(iframeRef.current, activeTheme);
  }, [activeTheme]);

  const postPreviewDocument = useCallback(() => {
    if (useWebappPreviewShell && fallbackSrcDoc && iframeRef.current?.contentWindow) {
      iframeRef.current.contentWindow.postMessage(
        { type: "hermes-preview-document", html: fallbackSrcDoc, scripts: true },
        "*",
      );
    }
  }, [fallbackSrcDoc, useWebappPreviewShell]);

  const handleIframeLoad = useCallback(() => {
    iframeLoadedRef.current = true;
    postPreviewDocument();
    syncTheme();
  }, [postPreviewDocument, syncTheme]);

  useEffect(() => {
    if (iframeLoadedRef.current) {
      postPreviewDocument();
    }
  }, [postPreviewDocument]);

  useEffect(() => {
    syncTheme();
  }, [syncTheme]);

  // Reset rich-copy state, console error log, and snapshot banner on document change.
  useEffect(() => {
    copySeqRef.current += 1;
    copyAbortRef.current?.abort();
    copyAbortRef.current = null;
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    setRichCopyState("idle");
    setConsoleErrors([]);
    setConsoleExpanded(false);
    setLastSnapshot(null);
  }, [htmlContent, identityKey, ownerProfile]);

  // Strict message listener for sandbox console errors & Escape forwarding.
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const iframeWindow = iframeRef.current?.contentWindow;
      if (!iframeWindow || event.source !== iframeWindow) return;
      const payload = event.data as Record<string, unknown> | null | undefined;
      if (!payload || typeof payload !== "object") return;

      if (payload.type === "hermes:sandbox-escape") {
        setFullscreen(false);
        return;
      }

      if (payload.type === "hermes:sandbox-console" && payload.level === "error") {
        const message = typeof payload.message === "string" ? payload.message : "";
        if (!message) return;
        const entry: SandboxConsoleErrorEntry = {
          id: (consoleSeqRef.current += 1),
          source: parseConsoleSource(payload.source),
          message,
          stack: typeof payload.stack === "string" ? payload.stack : undefined,
          timestamp: typeof payload.timestamp === "number" ? payload.timestamp : Date.now(),
        };
        setConsoleErrors((prev) => [...prev.slice(-(MAX_CONSOLE_ERRORS - 1)), entry]);
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  // Escape exits fullscreen mode before bubbling to outer rail shortcuts.
  useEffect(() => {
    if (!fullscreen) return;
    return registerEscapeHandler({
      id: "page-renderer-root.fullscreen", priority: 85, capture: true, allowInEditable: true,
      overlay: '[data-testid="page-renderer-root"][data-fullscreen="true"]',
      handler: (event) => {
        event.stopImmediatePropagation();
        setFullscreen(false);
        return true;
      },
    });
  }, [fullscreen]);

  const resolvePageRelativeAsset = useCallback(
    async (rawSrc: string, signal?: AbortSignal): Promise<string | null> => {
      if (!slug || !version) return null;
      const cleaned = rawSrc.split(/[?#]/)[0]?.trim() ?? "";
      if (!cleaned || cleaned.startsWith("/") || cleaned.includes("..")) return null;
      const baseDir = entryFile.includes("/") ? entryFile.slice(0, entryFile.lastIndexOf("/") + 1) : "";
      const targetPath = `${baseDir}${cleaned.replace(/^\.\//, "")}`;
      const res = await getArtifactContent(slug, version, targetPath, ownerProfile ?? undefined, signal);
      if (res.encoding === "base64" && res.content && res.mime_type?.startsWith("image/") && res.mime_type !== "image/svg+xml") {
        return `data:${res.mime_type};base64,${res.content}`;
      }
      return null;
    },
    [entryFile, ownerProfile, slug, version],
  );

  const handleCopyRichText = async () => {
    if (richCopyState === "copying") return;
    const seq = (copySeqRef.current += 1);
    copyAbortRef.current?.abort();
    const controller = new AbortController();
    copyAbortRef.current = controller;
    setRichCopyState("copying");

    // 单一 15s 截止时钟从点击起贯穿首读 HTML、相对图片拉取与剪贴板写入全过程。
    let timedOut = false;
    const deadlineAt = Date.now() + DEFAULT_RICH_COPY_TIMEOUT_MS;
    const deadlineTimer = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, DEFAULT_RICH_COPY_TIMEOUT_MS);

    try {
      let sourceHtml = typeof htmlContent === "string" && htmlContent.trim() ? htmlContent : "";
      if (!sourceHtml && slug && version) {
        const fetched = await new Promise<Awaited<ReturnType<typeof getArtifactContent>>>(
          (resolve, reject) => {
            const onAbort = () => reject(new Error(timedOut ? "__PAGE_COPY_TIMEOUT__" : "__PAGE_COPY_ABORTED__"));
            if (controller.signal.aborted) {
              onAbort();
              return;
            }
            controller.signal.addEventListener("abort", onAbort, { once: true });
            getArtifactContent(
              slug,
              version,
              entryFile,
              ownerProfile ?? undefined,
              controller.signal,
            ).then(
              (val) => {
                controller.signal.removeEventListener("abort", onAbort);
                resolve(val);
              },
              (err) => {
                controller.signal.removeEventListener("abort", onAbort);
                reject(err);
              },
            );
          },
        );
        if (!copyMountedRef.current || copySeqRef.current !== seq) return;
        sourceHtml = fetched.encoding === "utf-8" ? fetched.content : "";
      }

      if (!sourceHtml.trim()) {
        setRichCopyState("error");
        onNotice?.("error", "页面 HTML 内容尚未加载，暂无法复制富文本");
        if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = window.setTimeout(() => {
          if (copyMountedRef.current && copySeqRef.current === seq) setRichCopyState("idle");
        }, 3200);
        return;
      }

      const remainingMs = Math.max(1, deadlineAt - Date.now());
      const result = await copyRichContentToClipboard({
        html: sourceHtml,
        allowStyleTags: true,
        extractArticle: true,
        allowLocalFilePaths: false,
        allowExternalHttpImages: false,
        timeoutMs: remainingMs,
        signal: controller.signal,
        shouldCommit: () => copyMountedRef.current && copySeqRef.current === seq && !timedOut,
        resolveRelativeAsset: slug && version ? resolvePageRelativeAsset : undefined,
      });
      if (!copyMountedRef.current || copySeqRef.current !== seq) return;
      if (result.aborted && !timedOut) return;

      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      if (result.ok && !timedOut) {
        setRichCopyState("copied");
        const missing = result.missingImages ?? 0;
        onNotice?.(
          "ok",
          missing > 0
            ? `已复制富文本（${missing} 张图片未能内联），可直接粘贴到公众号或小红书`
            : "已复制富文本，可直接粘贴到公众号或小红书",
        );
        copyTimerRef.current = window.setTimeout(() => {
          copyTimerRef.current = null;
          if (copyMountedRef.current && copySeqRef.current === seq) setRichCopyState("idle");
        }, 1800);
      } else {
        setRichCopyState("error");
        onNotice?.("error", timedOut ? "富文本复制超时，请重试" : (result.error ?? "富文本复制失败"));
        copyTimerRef.current = window.setTimeout(() => {
          copyTimerRef.current = null;
          if (copyMountedRef.current && copySeqRef.current === seq) setRichCopyState("idle");
        }, 2800);
      }
    } catch (error) {
      if (!copyMountedRef.current || copySeqRef.current !== seq) return;
      if (!timedOut && error instanceof Error && error.message === "__PAGE_COPY_ABORTED__") return;
      setRichCopyState("error");
      onNotice?.(
        "error",
        timedOut
          ? "富文本复制超时，请重试"
          : formatOperationError(error, "富文本复制"),
      );
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        if (copyMountedRef.current && copySeqRef.current === seq) setRichCopyState("idle");
      }, 2800);
    } finally {
      window.clearTimeout(deadlineTimer);
    }
  };

  const handleCaptureSnapshot = async () => {
    const iframe = iframeRef.current;
    if (!iframe || capturingSnapshot) return;
    setCapturingSnapshot(true);
    try {
      const rect = iframe.getBoundingClientRect();
      const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
      const result = await desktopPreviewBridge.capturePreviewSnapshot({
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height,
        devicePixelRatio: dpr,
      });
      if (!result) {
        onNotice?.("info", "当前环境暂不支持原生预览截图（需桌面端本地支持）");
        return;
      }
      setLastSnapshot(result);
      const copied = await copyPngBase64ToClipboard(result.pngBase64);
      onNotice?.(
        "ok",
        copied
          ? `已截取预览区（${result.width}×${result.height}）并复制到剪贴板`
          : `已截取预览区（${result.width}×${result.height}），可点击「另存为 PNG」保存`,
      );
    } catch (error) {
      onNotice?.("error", formatOperationError(error, "预览区截图"));
    } finally {
      setCapturingSnapshot(false);
    }
  };

  const handleCopySnapshotAgain = async () => {
    if (!lastSnapshot) return;
    const ok = await copyPngBase64ToClipboard(lastSnapshot.pngBase64);
    onNotice?.(ok ? "ok" : "error", ok ? "已复制截图到剪贴板" : "复制截图失败，请尝试另存为 PNG");
  };

  const handleDownloadSnapshot = async () => {
    if (!lastSnapshot) return;
    try {
      const filename = sanitizeExportFilename(title, "png");
      const saved = await downloadPngBase64(filename, lastSnapshot.pngBase64);
      if (saved) onNotice?.("ok", `已保存截图：${saved}`);
    } catch (error) {
      onNotice?.("error", formatOperationError(error, "保存截图"));
    }
  };

  const handleOpenInBrowser = async () => {
    if (!sandboxUrl) return;
    try {
      await openArtifactUrlInBrowser(sandboxUrl);
    } catch (error) {
      onNotice?.("error", formatOperationError(error, "在浏览器中打开页面"));
    }
  };

  if (isJsx && jsxCompileState.loading) {
    return <div className={s.emptyState}>正在离线编译 JSX 组件…</div>;
  }

  if (!sandboxUrl && !fallbackSrcDoc) {
    return (
      <div className={s.emptyState}>
        {isJsx && jsxCompileState.error ? jsxCompileState.error : "正在准备沙箱预览…"}
      </div>
    );
  }

  return (
    <div
      className={ps.pageRoot}
      data-testid="page-renderer-root"
      data-fullscreen={fullscreen ? "true" : undefined}
    >
      <div className={s.subToolbar}>
        <div className={s.actionGroup}>
          <div className={s.segmented} role="group" aria-label="视口宽度切换">
            <button
              type="button"
              className={s.segBtn}
              data-active={viewport === "desktop" ? "true" : undefined}
              onClick={() => setViewport("desktop")}
            >
              <ImDesktopIcon size={12} aria-hidden="true" />
              桌面
            </button>
            <button
              type="button"
              className={s.segBtn}
              data-active={viewport === "tablet" ? "true" : undefined}
              onClick={() => setViewport("tablet")}
            >
              <UiSlidersIcon size={12} aria-hidden="true" />
              平板 768px
            </button>
            <button
              type="button"
              className={s.segBtn}
              data-active={viewport === "mobile" ? "true" : undefined}
              onClick={() => setViewport("mobile")}
            >
              <ImMobileIcon size={12} aria-hidden="true" />
              移动端 390px
            </button>
          </div>
          {isJsx ? <span className={s.assetBadge}>JSX 离线沙箱</span> : null}
          {!isJsx && sandboxInfo?.pureOffline ? (
            <span className={s.assetBadge}>纯离线沙箱</span>
          ) : null}
        </div>
        <div className={s.actionGroup}>
          <button
            type="button"
            className={s.actionBtn}
            data-testid="page-snapshot-btn"
            disabled={capturingSnapshot}
            title="截取当前预览区并复制或保存 PNG"
            onClick={() => void handleCaptureSnapshot()}
          >
            <DocImageIcon size={12} aria-hidden="true" />
            {capturingSnapshot ? "截图中…" : "截图"}
          </button>
          <button
            type="button"
            className={s.actionBtn}
            data-testid="page-fullscreen-btn"
            data-active={fullscreen ? "true" : undefined}
            aria-pressed={fullscreen}
            title={fullscreen ? "退出全屏（Esc）" : "全屏查看"}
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
          {!isJsx ? (
            <button
              type="button"
              className={`${s.actionBtn} ${ir.copyActionBtn}`}
              data-testid="page-rich-copy-btn"
              data-copy-state={richCopyState}
              disabled={richCopyState === "copying"}
              title="复制富文本（适配公众号 / 小红书）"
              aria-label="复制富文本（公众号/小红书）"
              onClick={() => void handleCopyRichText()}
            >
              <ChatCopyIcon size={12} aria-hidden="true" />
              {richCopyState === "copying"
                ? "复制中…"
                : richCopyState === "copied"
                  ? "已复制富文本"
                  : richCopyState === "error"
                    ? "复制失败"
                    : "复制富文本"}
            </button>
          ) : null}
          {showOpenInBrowser && sandboxUrl?.startsWith("https://") && !workspacePreviewUrl ? (
            <button
              type="button"
              className={s.actionBtn}
              onClick={() => void handleOpenInBrowser()}
            >
              <NavExternalIcon size={12} aria-hidden="true" />
              在浏览器中打开
            </button>
          ) : null}
        </div>
      </div>

      {isJsx && jsxCompileState.error ? (
        <div className={ps.jsxNotice} role="status" data-testid="page-jsx-error-banner">
          <span>{jsxCompileState.error}</span>
        </div>
      ) : null}

      {lastSnapshot ? (
        <div className={ps.snapshotBar} role="status" data-testid="page-snapshot-bar">
          <span>
            已截取预览区（{lastSnapshot.width}×{lastSnapshot.height}）
          </span>
          <div className={ps.snapshotActions}>
            <button
              type="button"
              className={s.actionBtn}
              data-testid="page-snapshot-copy-btn"
              onClick={() => void handleCopySnapshotAgain()}
            >
              <ChatCopyIcon size={12} aria-hidden="true" />
              复制图片
            </button>
            <button
              type="button"
              className={s.actionBtn}
              data-testid="page-snapshot-save-btn"
              onClick={() => void handleDownloadSnapshot()}
            >
              <DocDownloadIcon size={12} aria-hidden="true" />
              另存为 PNG
            </button>
            <button
              type="button"
              className={s.actionBtn}
              onClick={() => setLastSnapshot(null)}
            >
              关闭
            </button>
          </div>
        </div>
      ) : null}

      <div className={ps.stage} data-viewport={viewport}>
        <div className={ps.viewportFrame} data-viewport={viewport}>
          <iframe
            key={inline?.key}
            ref={iframeRef}
            className={ps.iframe}
            style={{ border: 0 }}
            data-testid="artifact-page-iframe"
            data-viewport={viewport}
            title={title}
            src={sandboxUrl ?? inline?.url ?? webappPreviewUrl ?? undefined}
            srcDoc={sandboxUrl || inline || needsJsxShell || webappPreviewUrl ? undefined : (fallbackSrcDoc ?? undefined)}
            sandbox={ARTIFACT_IFRAME_SANDBOX}
            referrerPolicy="no-referrer"
            onLoad={handleIframeLoad}
          />
        </div>
      </div>

      {consoleErrors.length > 0 ? (
        <div className={ps.consoleBar} data-testid="page-console-bar">
          <div className={ps.consoleHeader}>
            <button
              type="button"
              className={ps.consoleToggle}
              data-testid="page-console-toggle"
              aria-expanded={consoleExpanded}
              onClick={() => setConsoleExpanded((prev) => !prev)}
            >
              <SysWarnIcon size={12} aria-hidden="true" />
              <span>控制台报错</span>
              <span className={ps.consoleCount}>{consoleErrors.length}</span>
              {consoleExpanded ? (
                <CtrlChevronDownIcon size={12} aria-hidden="true" />
              ) : (
                <CtrlChevronUpIcon size={12} aria-hidden="true" />
              )}
            </button>
            <button
              type="button"
              className={ps.consoleClearBtn}
              onClick={() => {
                setConsoleErrors([]);
                setConsoleExpanded(false);
              }}
            >
              清空
            </button>
          </div>
          {consoleExpanded ? (
            <div className={ps.consoleList} role="log" aria-label="沙箱控制台报错日志">
              {consoleErrors.map((entry) => (
                <div key={entry.id} className={ps.consoleItem}>
                  <div className={ps.consoleItemHead}>
                    <span className={ps.consoleSourceBadge}>{entry.source}</span>
                    <span className={ps.consoleMessage}>{entry.message}</span>
                  </div>
                  {entry.stack ? <pre className={ps.consoleStack}>{entry.stack}</pre> : null}
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
