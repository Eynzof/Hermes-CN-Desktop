import { useEffect, useState } from "react";
import DOMPurify from "dompurify";
import { NavExternalIcon, SysWarnIcon } from "@hermes/icons";
import { LoadingState } from "@hermes/shared-ui";
import { formatOperationError } from "@/lib/error-normalizer";
import s from "./docx-preview.module.css";

export interface DocxPreviewProps {
  filePath: string;
  loadBytes: () => Promise<ArrayBuffer | null>;
  onOpenExternal?: (path: string) => void;
}

export function sanitizeDocxHtml(rawHtml: string): string {
  const clean = DOMPurify.sanitize(rawHtml, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ["script", "iframe", "object", "embed", "form", "input", "button", "style"],
    FORBID_ATTR: [
      "onerror",
      "onload",
      "onclick",
      "onmouseover",
      "onfocus",
      "onblur",
      "style",
    ],
    ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|tel:|data:image\/(?:png|jpeg|jpg|gif|webp);base64,|#)/i,
  });

  if (typeof DOMParser === "undefined") return clean;
  const doc = new DOMParser().parseFromString(clean, "text/html");
  for (const img of Array.from(doc.querySelectorAll("img"))) {
    const src = (img.getAttribute("src") ?? "").trim();
    if (/^data:image\/svg/i.test(src)) {
      img.remove();
    }
  }
  for (const anchor of Array.from(doc.querySelectorAll("a[href]"))) {
    const href = (anchor.getAttribute("href") ?? "").trim();
    if (/^https?:\/\//i.test(href)) {
      anchor.setAttribute("target", "_blank");
      anchor.setAttribute("rel", "noopener noreferrer");
    }
  }
  return doc.body.innerHTML;
}

export function DocxPreview({
  filePath,
  loadBytes,
  onOpenExternal,
}: DocxPreviewProps) {
  const [html, setHtml] = useState<string | null>(null);
  const [warningCount, setWarningCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setHtml(null);
    setWarningCount(0);

    void (async () => {
      try {
        const buffer = await loadBytes();
        if (cancelled) return;
        if (!buffer) {
          setError("无法读取 Word 文档内容（可能超过 16 MB 限制或当前不在桌面端）。");
          return;
        }
        const mod = await import("mammoth");
        const mammothApi =
          (mod as unknown as { default?: typeof mod }).default ?? mod;
        const result = await mammothApi.convertToHtml({ arrayBuffer: buffer });
        if (cancelled) return;
        const clean = sanitizeDocxHtml(result.value ?? "");
        setHtml(clean);
        setWarningCount(
          Array.isArray(result.messages)
            ? result.messages.filter((m) => m.type === "warning").length
            : 0,
        );
      } catch (err) {
        if (cancelled) return;
        setError(formatOperationError(err, "解析 Word 文档"));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [filePath, loadBytes]);

  if (loading) {
    return (
      <div className={s.root} data-testid="docx-preview">
        <LoadingState variant="block" label="正在解析 Word 文档…" />
      </div>
    );
  }

  if (error || html === null) {
    return (
      <div className={s.root} data-testid="docx-preview">
        <div className={s.empty} role="status">
          <SysWarnIcon size={24} aria-hidden="true" />
          <div>{error ?? "无法渲染 Word 文档。"}</div>
          {onOpenExternal ? (
            <button
              type="button"
              className={s.actionBtn}
              onClick={() => onOpenExternal(filePath)}
            >
              <NavExternalIcon size={12} aria-hidden="true" />
              用系统默认应用打开
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className={s.root} data-testid="docx-preview">
      <div className={s.toolbar}>
        <div className={s.metaGroup}>
          <span className={s.badge}>DOCX</span>
          {warningCount > 0 ? (
            <span className={s.badge}>已忽略 {warningCount} 处排版样式提示</span>
          ) : null}
        </div>
        {onOpenExternal ? (
          <button
            type="button"
            className={s.actionBtn}
            onClick={() => onOpenExternal(filePath)}
          >
            <NavExternalIcon size={12} aria-hidden="true" />
            用系统默认应用打开
          </button>
        ) : null}
      </div>

      {html.trim() ? (
        <div className={s.scrollArea}>
          <article
            className={s.document}
            data-testid="docx-preview-content"
            dangerouslySetInnerHTML={{ __html: html }}
          />
        </div>
      ) : (
        <div className={s.empty}>文档正文为空。</div>
      )}
    </div>
  );
}
