import { useEffect, useRef, useState } from "react";
import { Dialog } from "@hermes/shared-ui";
import {
  ChatImageAddIcon,
  CtrlCloseIcon,
  DocHtmlIcon,
  DocLinkIcon,
} from "@hermes/icons";
import {
  fetchLinkMetadata,
  isLikelyImageUrl,
  type LinkMetadata,
} from "@/lib/composer-url";
import { isImeComposingEvent } from "@/lib/shortcut-registry";
import { formatOperationError } from "@/lib/error-normalizer";
import { downloadExternalImageFile } from "@/lib/transport";
import s from "./url-dialog.module.css";

interface UrlDialogProps {
  open: boolean;
  url: string;
  /** Insert the URL as an `@url:<url>` reference (backend fetches content on send). */
  onInsertReference: () => void;
  /** Insert the raw URL as plain text. */
  onInsertPlain: () => void;
  /** Download the URL or rich preview image and add it as a composer attachment. */
  onAttachImage?: (url: string) => void | Promise<void>;
  onCancel: () => void;
}

/**
 * Shown when a bare URL is pasted into the composer. Previews the page <title>
 * (best-effort) and lets the user attach it as an `@url:` reference or drop it
 * in as plain text.
 */
export function UrlDialog({
  open,
  url,
  onInsertReference,
  onInsertPlain,
  onAttachImage,
  onCancel,
}: UrlDialogProps) {
  const [metadata, setMetadata] = useState<LinkMetadata | null>(null);
  const [loadingMetadata, setLoadingMetadata] = useState(false);
  const [previewObjectUrl, setPreviewObjectUrl] = useState("");
  const [attachError, setAttachError] = useState("");
  const [attachingImage, setAttachingImage] = useState(false);
  const insertRef = useRef<HTMLButtonElement>(null);
  const previewSource = metadata?.imageUrl || (isLikelyImageUrl(url) ? url : metadata?.faviconUrl);

  useEffect(() => {
    if (!open || !url) return;
    let cancelled = false;
    setMetadata(null);
    setAttachError("");
    setLoadingMetadata(true);
    void fetchLinkMetadata(url).then((value) => {
      if (cancelled) return;
      setMetadata(value);
    }).finally(() => {
      if (cancelled) return;
      setLoadingMetadata(false);
    });
    return () => {
      cancelled = true;
    };
  }, [open, url]);

  useEffect(() => {
    if (!open || !previewSource || typeof URL === "undefined") {
      setPreviewObjectUrl("");
      return;
    }

    let cancelled = false;
    let objectUrl = "";
    setPreviewObjectUrl("");
    void downloadExternalImageFile(previewSource)
      .then((file) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(file);
        setPreviewObjectUrl(objectUrl);
      })
      .catch(() => {
        if (!cancelled) setPreviewObjectUrl("");
      });

    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [open, previewSource]);

  if (!open) return null;

  const imageCandidate = isLikelyImageUrl(url) ? url : metadata?.imageUrl;
  const displayTitle = metadata?.title || (loadingMetadata ? "正在读取链接信息…" : "没能读取页面标题");
  const displayHost = metadata?.siteName || (() => {
    try {
      return new URL(metadata?.canonicalUrl || url).host;
    } catch {
      return "";
    }
  })();

  const attachImage = async () => {
    if (!imageCandidate || !onAttachImage) return;
    setAttachingImage(true);
    setAttachError("");
    try {
      await onAttachImage(imageCandidate);
    } catch (error) {
      setAttachError(formatOperationError(error, "添加图片"));
    } finally {
      setAttachingImage(false);
    }
  };

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) onCancel();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay />
        <Dialog.Content
          className={s.modal}
          aria-describedby={undefined}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            insertRef.current?.focus();
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !isImeComposingEvent(event.nativeEvent)) {
              const target = event.target as HTMLElement | null;
              if (target?.tagName !== "BUTTON") {
                event.preventDefault();
                onInsertReference();
              }
            }
          }}
        >
          <div className={s.titleBar}>
            <Dialog.Title asChild>
              <h2>
                <DocHtmlIcon aria-hidden="true" />
                添加链接引用
              </h2>
            </Dialog.Title>
            <Dialog.Close asChild>
              <button type="button" className={s.close} aria-label="关闭">
                <CtrlCloseIcon aria-hidden="true" />
              </button>
            </Dialog.Close>
          </div>
          <div className={s.body}>
            <div className={s.urlText}>{url}</div>
            <div className={s.previewCard}>
              {previewObjectUrl ? (
                <div className={s.previewImage} aria-hidden="true">
                  <img src={previewObjectUrl} alt="" />
                </div>
              ) : (
                <div className={s.previewIcon} aria-hidden="true">
                  <DocHtmlIcon />
                </div>
              )}
              <div className={s.previewMeta}>
                {displayHost ? <div className={s.previewSite}>{displayHost}</div> : null}
                <div className={s.titlePreview} data-muted={!metadata?.title || undefined}>
                  {displayTitle}
                </div>
                {metadata?.description ? (
                  <div className={s.previewDescription}>{metadata.description}</div>
                ) : null}
              </div>
            </div>
            {attachError ? <div className={s.errorText}>{attachError}</div> : null}
            <p className={s.hint}>
              插入为 <code>@url:</code> 引用后，发送时会自动抓取网页内容给 Hermes 参考。
            </p>
          </div>
          <div className={s.actions}>
            <button type="button" className={s.secondary} onClick={onInsertPlain}>
              作为纯文本
            </button>
            {imageCandidate && onAttachImage ? (
              <button
                type="button"
                className={s.secondary}
                onClick={() => void attachImage()}
                disabled={attachingImage}
              >
                <ChatImageAddIcon aria-hidden="true" />
                {attachingImage ? "添加中…" : isLikelyImageUrl(url) ? "添加图片" : "添加预览图"}
              </button>
            ) : null}
            <button ref={insertRef} type="button" className={s.primary} onClick={onInsertReference}>
              <DocLinkIcon aria-hidden="true" />
              插入引用
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
