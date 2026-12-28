import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChatCollapseIcon,
  ChatDescIcon,
  ChatExpandIcon,
  ChatPrintIcon,
  CtrlChevronLeftIcon,
  CtrlChevronRightIcon,
  DocDownloadIcon,
} from "@hermes/icons";
import { useTheme } from "@hermes/shared-ui";
import { MarkdownText } from "@/components/chat/markdown-renderer";
import { saveArtifactTextExport } from "@/hooks/use-artifacts";
import { sanitizeExportFilename } from "./artifact-meta";
import { buildArtifactThemeMessage } from "./artifact-theme";
import { buildStandaloneSlidesHtml, parseSlidesMarkdown } from "./slides-parser";
import s from "./artifacts.module.css";

export interface SlidesRendererProps {
  title: string;
  markdown: string;
  onNotice?: (tone: "ok" | "error" | "info", message: string) => void;
}

export function SlidesRenderer({ title, markdown, onNotice }: SlidesRendererProps) {
  const { config } = useTheme();
  const deck = useMemo(() => parseSlidesMarkdown(markdown), [markdown]);
  const [slideIndex, setSlideIndex] = useState(0);
  const [showNotes, setShowNotes] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const clampedIndex = Math.max(0, Math.min(slideIndex, deck.slides.length - 1));
  const current = deck.slides[clampedIndex] ?? deck.slides[0];

  useEffect(() => {
    setSlideIndex((prev) => Math.max(0, Math.min(prev, deck.slides.length - 1)));
  }, [deck.slides.length]);

  const goPrev = useCallback(() => {
    setSlideIndex((idx) => Math.max(0, idx - 1));
  }, []);

  const goNext = useCallback(() => {
    setSlideIndex((idx) => Math.min(deck.slides.length - 1, idx + 1));
  }, [deck.slides.length]);

  const enterFullscreen = useCallback(() => {
    setFullscreen(true);
    const el = rootRef.current;
    if (el && typeof el.requestFullscreen === "function") {
      void el.requestFullscreen().catch(() => {});
    }
  }, []);

  const exitFullscreen = useCallback(() => {
    setFullscreen(false);
    if (typeof document !== "undefined" && document.fullscreenElement && typeof document.exitFullscreen === "function") {
      void document.exitFullscreen().catch(() => {});
    }
  }, []);

  useEffect(() => {
    const onFsChange = () => {
      if (!document.fullscreenElement) {
        setFullscreen(false);
      }
    };
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) {
        return;
      }
      if (event.key === "Escape" && fullscreen) {
        if (event.isComposing || event.keyCode === 229) return;
        event.preventDefault();
        exitFullscreen();
        return;
      }
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        goPrev();
      } else if (event.key === "ArrowRight" || event.key === " ") {
        // Space advances slide when the slides stage or fullscreen presentation has focus.
        const focusedInside = fullscreen || rootRef.current?.contains(document.activeElement);
        if (event.key === "ArrowRight" || focusedInside) {
          event.preventDefault();
          goNext();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [exitFullscreen, fullscreen, goNext, goPrev]);

  const handleExportHtmlDeck = async () => {
    try {
      const themeMsg = buildArtifactThemeMessage(config.theme);
      const html = buildStandaloneSlidesHtml(title, deck, themeMsg);
      const filename = sanitizeExportFilename(title, "html");
      const saved = await saveArtifactTextExport(filename, html, "text/html;charset=utf-8");
      if (saved) {
        onNotice?.("ok", `已导出独立 HTML 演示包：${saved}`);
      }
    } catch (error) {
      onNotice?.("error", error instanceof Error ? error.message : "导出 HTML 演示包失败");
    }
  };

  const handlePrintPdf = () => {
    const themeMsg = buildArtifactThemeMessage(config.theme);
    const html = buildStandaloneSlidesHtml(title, deck, themeMsg);
    // Do NOT pass "noopener,noreferrer" to window.open: per HTML spec it always returns null,
    // which would prevent writing the standalone slides document. Sever opener explicitly instead.
    const popup = window.open("", "_blank");
    if (popup && popup.document) {
      try {
        popup.opener = null;
      } catch {
        // Some WebViews expose opener as non-writable; ignore safely.
      }
      popup.document.open();
      popup.document.write(html);
      popup.document.close();
      popup.focus?.();
      window.setTimeout(() => {
        try {
          popup.print();
        } catch {}
      }, 200);
      return;
    }

    // Fallback when popups are blocked (e.g. Tauri WKWebView/WebView2): print via a temporary hidden iframe
    // so only the slide deck is printed rather than the full desktop application shell.
    if (typeof document !== "undefined" && document.body) {
      const iframe = document.createElement("iframe");
      iframe.setAttribute("aria-hidden", "true");
      iframe.style.position = "fixed";
      iframe.style.width = "0";
      iframe.style.height = "0";
      iframe.style.border = "0";
      iframe.style.opacity = "0";
      iframe.style.pointerEvents = "none";
      let cleaned = false;
      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        iframe.remove();
      };
      document.body.appendChild(iframe);
      const frameWin = iframe.contentWindow;
      const frameDoc = iframe.contentDocument ?? frameWin?.document;
      if (frameWin && frameDoc) {
        frameDoc.open();
        frameDoc.write(html);
        frameDoc.close();
        frameWin.addEventListener?.("afterprint", cleanup, { once: true });
        window.setTimeout(() => {
          try {
            frameWin.focus?.();
            frameWin.print?.();
          } catch {
            cleanup();
          }
        }, 200);
        window.setTimeout(cleanup, 60_000);
        return;
      }
      cleanup();
    }

    if (typeof window.print === "function") {
      window.print();
    }
  };

  return (
    <div
      ref={rootRef}
      className={s.slidesRoot}
      data-testid="artifact-slides-renderer"
      data-fullscreen={fullscreen ? "true" : undefined}
      data-aspect={deck.aspect}
      tabIndex={0}
    >
      <div className={s.slidesToolbar}>
        <div className={s.slidesToolbarGroup}>
          <button
            type="button"
            className={s.slidesToolbarBtn}
            onClick={goPrev}
            disabled={clampedIndex <= 0}
            aria-label="上一页"
          >
            <CtrlChevronLeftIcon size={12} aria-hidden="true" />
            上一页
          </button>
          <span className={s.slidesCounter} data-testid="slides-page-counter">
            {clampedIndex + 1} / {deck.slides.length}
          </span>
          <button
            type="button"
            className={s.slidesToolbarBtn}
            onClick={goNext}
            disabled={clampedIndex >= deck.slides.length - 1}
            aria-label="下一页"
          >
            下一页
            <CtrlChevronRightIcon size={12} aria-hidden="true" />
          </button>
          <span className={s.assetBadge}>{deck.aspect}</span>
        </div>

        <div className={s.slidesToolbarGroup}>
          <button
            type="button"
            className={s.slidesToolbarBtn}
            data-active={showNotes ? "true" : undefined}
            aria-pressed={showNotes}
            onClick={() => setShowNotes((v) => !v)}
          >
            <ChatDescIcon size={12} aria-hidden="true" />
            演讲备注
          </button>
          <button
            type="button"
            className={s.slidesToolbarBtn}
            onClick={() => void handleExportHtmlDeck()}
          >
            <DocDownloadIcon size={12} aria-hidden="true" />
            导出 HTML
          </button>
          <button
            type="button"
            className={s.slidesToolbarBtn}
            onClick={handlePrintPdf}
          >
            <ChatPrintIcon size={12} aria-hidden="true" />
            打印 PDF
          </button>
          <button
            type="button"
            className={s.slidesToolbarBtn}
            onClick={fullscreen ? exitFullscreen : enterFullscreen}
            aria-pressed={fullscreen}
          >
            {fullscreen ? (
              <>
                <ChatCollapseIcon size={12} aria-hidden="true" />
                退出放映
              </>
            ) : (
              <>
                <ChatExpandIcon size={12} aria-hidden="true" />
                全屏放映
              </>
            )}
          </button>
        </div>
      </div>

      <div className={s.slidesStageWrap}>
        <article
          className={s.slideCanvas}
          data-testid="slides-current-canvas"
          data-aspect={deck.aspect}
          data-cover={current?.isCover ? "true" : undefined}
        >
          <div className={s.slideInner}>
            <MarkdownText text={current?.markdown ?? ""} />
          </div>
        </article>
      </div>

      {showNotes ? (
        <aside className={s.slideNotes} data-testid="slides-speaker-notes">
          <div className={s.slideNotesTitle}>第 {clampedIndex + 1} 页 · 演讲备注</div>
          <div>{current?.notes ?? "本页无演讲备注。"}</div>
        </aside>
      ) : null}

      <nav className={s.slideThumbStrip} aria-label="幻灯片缩略导航">
        {deck.slides.map((slide) => (
          <button
            key={slide.index}
            type="button"
            className={s.slideThumb}
            data-active={slide.index === clampedIndex ? "true" : undefined}
            onClick={() => setSlideIndex(slide.index)}
          >
            <span className={s.slideThumbNum}>
              {String(slide.index + 1).padStart(2, "0")}
              {slide.notes ? " · 备注" : ""}
            </span>
            <span className={s.slideThumbTitle}>{slide.title}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}
