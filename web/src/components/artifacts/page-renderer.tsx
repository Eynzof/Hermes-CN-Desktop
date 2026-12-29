import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { ChatCopyIcon, ImDesktopIcon, ImMobileIcon, NavExternalIcon } from "@hermes/icons";
import { useTheme } from "@hermes/shared-ui";
import { buildArtifactSandboxUrl, type ArtifactSandboxInfo } from "@hermes/protocol";
import {
  ArtifactOwnerProfileContext,
  getArtifactContent,
  openArtifactUrlInBrowser,
} from "@/hooks/use-artifacts";
import {
  DEFAULT_RICH_COPY_TIMEOUT_MS,
  copyRichContentToClipboard,
} from "@/lib/rich-copy";
import { runtime } from "@/lib/runtime";
import {
  injectInlineHtmlTheme,
  postArtifactThemeToIframe,
  resolveArtifactThemeMode,
} from "./artifact-theme";
import s from "./artifacts.module.css";
import ir from "./image-renderer.module.css";

/**
 * Mandatory iframe sandbox flags for interactive HTML artifacts.
 * STRICTLY FORBIDS `allow-same-origin`, `allow-top-navigation`, `allow-modals`,
 * and `allow-popups`.
 */
export const ARTIFACT_IFRAME_SANDBOX = "allow-scripts allow-forms";

export interface PageRendererProps {
  title: string;
  slug?: string | null;
  version?: number;
  entryFile: string;
  /** Raw HTML text (used for browser/inline fallback when Rust sandbox is absent). */
  htmlContent?: string | null;
  sandboxInfo?: ArtifactSandboxInfo | null;
  showOpenInBrowser?: boolean;
  onNotice?: (tone: "ok" | "error" | "info", message: string) => void;
}

export function PageRenderer({
  title,
  slug,
  version,
  entryFile,
  htmlContent,
  sandboxInfo,
  showOpenInBrowser = true,
  onNotice,
}: PageRendererProps) {
  const { config } = useTheme();
  const ownerProfile = useContext(ArtifactOwnerProfileContext);
  const activeTheme = config.theme;
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [viewport, setViewport] = useState<"desktop" | "mobile">("desktop");
  const [richCopyState, setRichCopyState] = useState<"idle" | "copying" | "copied" | "error">("idle");
  const copyTimerRef = useRef<number | null>(null);
  const copyMountedRef = useRef(true);
  const copySeqRef = useRef(0);
  const copyAbortRef = useRef<AbortController | null>(null);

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
  const identityKey = `${slug ?? "inline"}:${version ?? 0}:${entryFile}:${sandboxInfo?.baseUrl ?? ""}:${sandboxInfo?.nonce ?? ""}`;
  if (initialThemeRef.current.key !== identityKey) {
    initialThemeRef.current = { key: identityKey, theme: activeTheme };
  }

  const sandboxUrl = useMemo(() => {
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
  }, [entryFile, sandboxInfo, slug, version]);

  const fallbackSrcDoc = useMemo(() => {
    if (sandboxUrl || typeof htmlContent !== "string") return null;
    return injectInlineHtmlTheme(htmlContent, initialThemeRef.current.theme);
  }, [htmlContent, sandboxUrl]);

  const iframeLoadedRef = useRef(false);
  const useWebappPreviewShell = !sandboxUrl && runtime.isGatewayWebapp() && Boolean(fallbackSrcDoc);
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

  useEffect(() => {
    copySeqRef.current += 1;
    copyAbortRef.current?.abort();
    copyAbortRef.current = null;
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    setRichCopyState("idle");
  }, [htmlContent, identityKey, ownerProfile]);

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
          : (error instanceof Error ? error.message : "富文本复制失败"),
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

  const handleOpenInBrowser = async () => {
    if (!sandboxUrl) return;
    try {
      await openArtifactUrlInBrowser(sandboxUrl);
    } catch (error) {
      onNotice?.("error", error instanceof Error ? error.message : "无法在浏览器中打开页面");
    }
  };

  if (!sandboxUrl && !fallbackSrcDoc) {
    return <div className={s.emptyState}>正在准备沙箱预览…</div>;
  }

  return (
    <>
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
              data-active={viewport === "mobile" ? "true" : undefined}
              onClick={() => setViewport("mobile")}
            >
              <ImMobileIcon size={12} aria-hidden="true" />
              移动端 390px
            </button>
          </div>
          {sandboxInfo?.pureOffline ? (
            <span className={s.assetBadge}>纯离线沙箱</span>
          ) : null}
        </div>
        <div className={s.actionGroup}>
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
          {showOpenInBrowser && sandboxUrl ? (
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

      <div className={s.pageStage} data-viewport={viewport}>
        <iframe
          ref={iframeRef}
          className={s.pageIframe}
          data-testid="artifact-page-iframe"
          data-viewport={viewport}
          title={title}
          src={sandboxUrl ?? webappPreviewUrl ?? undefined}
          srcDoc={sandboxUrl || webappPreviewUrl ? undefined : (fallbackSrcDoc ?? undefined)}
          sandbox={ARTIFACT_IFRAME_SANDBOX}
          referrerPolicy="no-referrer"
          onLoad={handleIframeLoad}
        />
      </div>
    </>
  );
}
