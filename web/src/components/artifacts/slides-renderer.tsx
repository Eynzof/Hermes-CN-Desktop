import { hasBlockingOverlay, isEditableTarget, registerEscapeHandler, registerGlobalShortcut } from "@/lib/shortcut-registry";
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
import { classifyOperationError } from "@/lib/error-normalizer";
import { runtime } from "@/lib/runtime";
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
    const overlay = '[data-testid="artifact-slides-renderer"][data-fullscreen="true"]';
    const dismiss = fullscreen && registerEscapeHandler({
      id: "slides.fullscreen", priority: 85, overlay,
      handler: () => { exitFullscreen(); return true; },
    });
    const navigate = registerGlobalShortcut({
      id: "slides.navigate", allowInEditable: false,
      handler: (event) => {
        if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || isEditableTarget(event.target)) return;
        if (hasBlockingOverlay(fullscreen ? overlay : undefined)) return;
        if (event.key === "ArrowLeft") goPrev();
        else if (event.key === "ArrowRight" || (event.key === " " &&
          (fullscreen || rootRef.current?.contains(document.activeElement)) &&
          !document.activeElement?.closest("button, [role=button]"))) goNext();
        else return;
        event.preventDefault();
        return true;
      },
    });
    return () => { if (dismiss) dismiss(); navigate(); };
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
      onNotice?.(
        "error",
        classifyOperationError(error, { domain: "operation", action: "导出 HTML 演示包" }).title,
      );
    }
  };

  const handlePrintPdf = async () => {
    const themeMsg = buildArtifactThemeMessage(config.theme);
    const html = buildStandaloneSlidesHtml(title, deck, themeMsg);

    // Native Tauri WebViews (WKWebView / Wry 0.55.1) lack print delegate support so
    // popup/iframe print() silently no-ops. Export a print-ready standalone HTML deck
    // instead and guide the user to print / save PDF in the system browser.
    if (runtime.platform === "tauri") {
      try {
        const filename = sanitizeExportFilename(title, "html");
        const saved = await saveArtifactTextExport(filename, html, "text/html;charset=utf-8");
        if (saved) {
          onNotice?.(
            "ok",
            `已导出可打印幻灯片 HTML：${saved}。桌面端内嵌视图不支持直接拉起打印面板，请在系统浏览器中打开该文件后打印或另存为 PDF。`,
          );
        } else {
          onNotice?.("info", "已取消导出可打印幻灯片 HTML。");
        }
      } catch (error) {
        onNotice?.(
          "error",
          classifyOperationError(error, {
            domain: "operation",
            action: "导出可打印幻灯片 HTML",
          }).title,
        );
      }
      return;
    }

    // Browser / Webapp: open blank popup WITHOUT "noopener,noreferrer" (which per HTML spec
    // always returns null), then fail-closed if `popup.opener = null` cannot be guaranteed.
    let popup: Window | null = null;
    try {
      popup = window.open("", "_blank");
    } catch {
      popup = null;
    }
    if (popup) {
      let popupClosed = false;
      const closePopup = () => {
        if (popupClosed) return;
        popupClosed = true;
        try {
          popup?.close?.();
        } catch {}
      };

      let popupDoc: Document | null = null;
      try {
        popupDoc = popup.document ?? null;
      } catch {
        popupDoc = null;
      }

      if (popupDoc) {
        let openerCleared = false;
        try {
          popup.opener = null;
          openerCleared = popup.opener === null;
        } catch {
          openerCleared = false;
        }
        if (!openerCleared) {
          closePopup();
          onNotice?.("error", "无法安全隔离幻灯片打印窗口，请点击「导出 HTML」后在浏览器打印 PDF。");
          return;
        }

        try {
          popupDoc.open();
          popupDoc.write(html);
          popupDoc.close();
          popup.addEventListener?.("afterprint", closePopup, { once: true });
          popup.focus?.();
          window.setTimeout(() => {
            try {
              popup?.print();
            } catch {
              closePopup();
              onNotice?.("error", "幻灯片打印失败，请点击「导出 HTML」后在浏览器打印 PDF。");
            }
          }, 200);
        } catch {
          closePopup();
          onNotice?.("error", "无法写入幻灯片打印文档，请点击「导出 HTML」后在浏览器打印 PDF。");
        }
        return;
      }
      closePopup();
    }

    // Popup blocked in browser: print via a temporary hidden iframe so only slides are printed
    // (never fall back to `window.print()`, which prints the entire app shell).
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
      let fallbackTimer: number | null = null;
      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        if (fallbackTimer !== null) {
          window.clearTimeout(fallbackTimer);
          fallbackTimer = null;
        }
        iframe.remove();
      };
      document.body.appendChild(iframe);
      let frameWin: Window | null = null;
      let frameDoc: Document | null = null;
      try {
        frameWin = iframe.contentWindow;
        frameDoc = iframe.contentDocument ?? frameWin?.document ?? null;
      } catch {
        frameWin = null;
        frameDoc = null;
      }
      if (frameWin && frameDoc && typeof frameWin.print === "function") {
        try {
          frameDoc.open();
          frameDoc.write(html);
          frameDoc.close();
          frameWin.addEventListener?.("afterprint", cleanup, { once: true });
          fallbackTimer = window.setTimeout(cleanup, 60_000);
          window.setTimeout(() => {
            try {
              frameWin.focus?.();
              frameWin.print();
            } catch {
              cleanup();
              onNotice?.("error", "幻灯片打印失败，请点击「导出 HTML」后在浏览器打印 PDF。");
            }
          }, 200);
          return;
        } catch {
          cleanup();
        }
      } else {
        cleanup();
      }
    }

    onNotice?.("error", "当前浏览器无法直接打印幻灯片，请点击「导出 HTML」后在系统浏览器中打开并打印 PDF。");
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
            onClick={() => void handlePrintPdf()}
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
