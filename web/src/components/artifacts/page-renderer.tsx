import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ImDesktopIcon, ImMobileIcon, NavExternalIcon } from "@hermes/icons";
import { useTheme } from "@hermes/shared-ui";
import { buildArtifactSandboxUrl, type ArtifactSandboxInfo } from "@hermes/protocol";
import { openArtifactUrlInBrowser } from "@/hooks/use-artifacts";
import {
  injectInlineHtmlTheme,
  postArtifactThemeToIframe,
  resolveArtifactThemeMode,
} from "./artifact-theme";
import s from "./artifacts.module.css";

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
  onNotice?: (tone: "ok" | "error" | "info", message: string) => void;
}

export function PageRenderer({
  title,
  slug,
  version,
  entryFile,
  htmlContent,
  sandboxInfo,
  onNotice,
}: PageRendererProps) {
  const { config } = useTheme();
  const activeTheme = config.theme;
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [viewport, setViewport] = useState<"desktop" | "mobile">("desktop");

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

  const syncTheme = useCallback(() => {
    postArtifactThemeToIframe(iframeRef.current, activeTheme);
  }, [activeTheme]);

  useEffect(() => {
    syncTheme();
  }, [syncTheme]);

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
        {sandboxUrl ? (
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

      <div className={s.pageStage} data-viewport={viewport}>
        <iframe
          ref={iframeRef}
          className={s.pageIframe}
          data-testid="artifact-page-iframe"
          data-viewport={viewport}
          title={title}
          src={sandboxUrl ?? undefined}
          srcDoc={sandboxUrl ? undefined : (fallbackSrcDoc ?? undefined)}
          sandbox={ARTIFACT_IFRAME_SANDBOX}
          referrerPolicy="no-referrer"
          onLoad={syncTheme}
        />
      </div>
    </>
  );
}
