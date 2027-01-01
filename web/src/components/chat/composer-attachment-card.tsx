import { useCallback } from "react";
import { ChatDescIcon, ChatEditIcon, CtrlCloseIcon, DocImageIcon, ImRefreshIcon } from "@hermes/icons";
import { Button, LoadingIndicator } from "@hermes/shared-ui";
import { inferPreviewCategoryFromName, type PreviewItem } from "@/features/preview";
import {
  isExecutableLocalPath,
  isHomeRelativePath,
  isSafeLocalOpenDefaultPath,
  isSafeLocalRevealPath,
} from "@/lib/markdown-local-path";
import { runtime } from "@/lib/runtime";
import { truncateMiddle } from "@/lib/truncate-middle";
import {
  renderAttachmentSemanticIcon,
  resolveAttachmentVisualMeta,
} from "./attachment-visuals";
import type { ComposerAttachment } from "./composer-types";
import c from "./composer-attachment-card.module.css";

const MAX_INLINE_TEXT_PREVIEW_BYTES = 512 * 1024;
const INLINE_PREVIEW_CATEGORIES = new Set(["text", "code", "markdown", "html"]);
const PLAIN_TABLE_EXT_RE = /\.(?:csv|tsv)$/i;
const PLAIN_TABLE_MIMES = new Set(["text/csv", "text/tab-separated-values"]);

export interface ComposerPastedCardData {
  id: string;
  text: string;
  preview: string;
  lineCount: number;
  charCount: number;
}

function splitComposerCardSubtitle(
  attachment: ComposerAttachment,
  fallbackDetail: string,
): { badge?: string; detail: string } {
  if (
    attachment.error ||
    attachment.status === "uploading" ||
    attachment.status === "processing" ||
    attachment.status === "done" ||
    attachment.kind === "directory"
  ) {
    return { detail: fallbackDetail };
  }
  const { extBadge } = resolveAttachmentVisualMeta(attachment.kind, attachment.name);
  if (
    extBadge &&
    extBadge !== "文件" &&
    fallbackDetail &&
    fallbackDetail !== "文件" &&
    fallbackDetail !== "图片"
  ) {
    return { badge: extBadge, detail: fallbackDetail };
  }
  return { detail: extBadge || fallbackDetail };
}

function canPreviewBrowserTextFile(attachment: ComposerAttachment): boolean {
  if (attachment.kind !== "file" || attachment.source !== "browser" || !attachment.file) {
    return false;
  }
  if (attachment.file.size > MAX_INLINE_TEXT_PREVIEW_BYTES) return false;
  const mime = (attachment.mimeType || attachment.file.type || "").split(";")[0]?.trim().toLowerCase() ?? "";
  const cat = inferPreviewCategoryFromName(attachment.name, mime);
  if (INLINE_PREVIEW_CATEGORIES.has(cat)) return true;
  if (cat === "table") {
    return PLAIN_TABLE_EXT_RE.test(attachment.name.trim()) || PLAIN_TABLE_MIMES.has(mime);
  }
  return false;
}

export function ComposerImageTile({
  attachment,
  thumbUrl,
  thumbFailed,
  canOpenPreview,
  busy,
  indeterminate,
  detailText,
  onThumbError,
  onOpenPreview,
  onRetry,
  onRemove,
}: {
  attachment: ComposerAttachment;
  thumbUrl?: string;
  thumbFailed: boolean;
  canOpenPreview: boolean;
  busy: boolean;
  indeterminate: boolean;
  detailText: string;
  onThumbError: () => void;
  onOpenPreview: (triggerEl: HTMLElement) => void;
  onRetry?: () => void;
  onRemove: () => void;
}) {
  const showThumb = Boolean(thumbUrl && !thumbFailed);
  const pct = Math.max(0, Math.min(100, attachment.progress ?? 0));

  const mediaContent = showThumb ? (
    <img
      className={c.imageThumb}
      src={thumbUrl}
      alt={attachment.name}
      onError={onThumbError}
    />
  ) : (
    <span className={c.imageFallback} aria-hidden="true">
      <DocImageIcon size={20} aria-hidden="true" />
    </span>
  );

  return (
    <span
      className={c.imageTile}
      data-part="composer-attachment-card"
      data-kind={attachment.kind}
      data-status={attachment.status}
      title={attachment.error || attachment.path || attachment.name}
    >
      <span className={c.imageFrame}>
        {canOpenPreview ? (
          <Button
            type="button"
            variant="plain"
            className={c.imageTrigger}
            onClick={(event) => onOpenPreview(event.currentTarget)}
            aria-label={`预览图片 ${attachment.name}`}
            title={`点击放大预览 ${attachment.name}`}
          >
            {mediaContent}
          </Button>
        ) : (
          mediaContent
        )}

        {busy ? (
          <span className={c.imageVeil}>
            <LoadingIndicator size="xs" />
            <span className={c.srOnly}>{detailText}</span>
            {attachment.status === "uploading" ? (
              indeterminate ? (
                <span className={c.tileProgressTrack} aria-hidden="true" data-indeterminate="true">
                  <span className={c.indeterminateBar}>
                    <span />
                  </span>
                </span>
              ) : (
                <span className={c.tileProgressTrack} aria-hidden="true">
                  <span
                    className={c.tileProgressFill}
                    style={{ transform: `scaleX(${pct / 100})` }}
                  />
                </span>
              )
            ) : null}
          </span>
        ) : null}

        {attachment.status === "error" && onRetry ? (
          <span className={`${c.imageVeil} ${c.imageVeilInteractive}`}>
            <Button
              type="button"
              variant="plain"
              className={c.tileRetryButton}
              onClick={onRetry}
              aria-label={`重试 ${attachment.name}`}
              title={`重试上传 ${attachment.name}`}
            >
              <ImRefreshIcon size={16} aria-hidden="true" />
            </Button>
          </span>
        ) : null}
      </span>

      <Button
        type="button"
        variant="plain"
        className={c.cornerRemove}
        onClick={onRemove}
        disabled={busy}
        aria-label={`移除 ${attachment.name}`}
        title={`移除 ${attachment.name}`}
      >
        <CtrlCloseIcon size={12} aria-hidden="true" />
      </Button>
      <span className={c.srOnly}>{attachment.name}</span>
    </span>
  );
}

export function ComposerFileAttachmentCard({
  attachment,
  busy,
  indeterminate,
  detailText,
  ownerProfile,
  onOpenInlinePreview,
  onRetry,
  onRemove,
}: {
  attachment: ComposerAttachment;
  busy: boolean;
  indeterminate: boolean;
  detailText: string;
  ownerProfile: string;
  onOpenInlinePreview: (item: PreviewItem, triggerEl: HTMLElement) => void;
  onRetry?: () => void;
  onRemove: () => void;
}) {
  const { tone } = resolveAttachmentVisualMeta(attachment.kind, attachment.name);
  const displayName = truncateMiddle(attachment.name, 26);
  const subtitleParts = splitComposerCardSubtitle(attachment, detailText);
  const subtitle = subtitleParts.badge
    ? `${subtitleParts.badge} · ${subtitleParts.detail}`
    : subtitleParts.detail;
  const isError = attachment.status === "error" || Boolean(attachment.error);
  const path = attachment.path?.trim();

  const canRevealLocal =
    Boolean(path) &&
    !runtime.isRemote() &&
    !runtime.isGatewayWebapp() &&
    isSafeLocalRevealPath(path!) &&
    typeof window !== "undefined" &&
    typeof window.hermesDesktop?.revealInFileManager === "function";

  const canOpenLocalFile =
    attachment.kind === "file" &&
    Boolean(path) &&
    !runtime.isRemote() &&
    !runtime.isGatewayWebapp() &&
    !isHomeRelativePath(path!) &&
    !isExecutableLocalPath(path!) &&
    isSafeLocalOpenDefaultPath(path!) &&
    typeof window !== "undefined" &&
    typeof window.hermesDesktop?.openWorkspacePath === "function";

  const canPreviewText = !busy && canPreviewBrowserTextFile(attachment);
  const interactive = !busy && (canPreviewText || (attachment.kind === "directory" ? canRevealLocal : canOpenLocalFile));

  const handleOpenCard = useCallback(
    async (triggerEl: HTMLElement) => {
      if (canPreviewText && attachment.file) {
        try {
          const text = await attachment.file.text();
          const cat = inferPreviewCategoryFromName(attachment.name, attachment.mimeType || attachment.file.type);
          onOpenInlinePreview(
            {
              id: `composer-file:${attachment.id}`,
              title: attachment.name,
              subtitle,
              fileName: attachment.name,
              mimeType: attachment.mimeType || attachment.file.type || "text/plain",
              ownerProfile,
              category: cat === "image" ? "text" : cat,
              source: {
                kind: "inline-text",
                text,
                mimeType: attachment.mimeType || attachment.file.type || "text/plain",
              },
            },
            triggerEl,
          );
        } catch {
          // Ignore unreadable browser file handles.
        }
        return;
      }
      if (attachment.kind === "directory" && path && canRevealLocal) {
        try {
          await window.hermesDesktop?.revealInFileManager?.(path);
        } catch {
          // Ignore desktop reveal failures.
        }
        return;
      }
      if (attachment.kind === "file" && path && canOpenLocalFile) {
        try {
          await window.hermesDesktop?.openWorkspacePath?.({ path });
        } catch {
          // Ignore desktop open failures.
        }
      }
    },
    [
      attachment,
      canOpenLocalFile,
      canPreviewText,
      canRevealLocal,
      onOpenInlinePreview,
      ownerProfile,
      path,
      subtitle,
    ],
  );

  const pct = Math.max(0, Math.min(100, attachment.progress ?? 0));
  const bodyContent = (
    <>
      <span
        className={c.iconWell}
        data-tone={tone}
        data-error={isError ? "true" : undefined}
        aria-hidden="true"
      >
        {busy ? (
          <LoadingIndicator size="xs" />
        ) : (
          renderAttachmentSemanticIcon(attachment.kind, attachment.name, 16)
        )}
      </span>
      <span className={c.meta}>
        <span className={c.name}>{displayName}</span>
        <span className={c.subtitle} data-error={isError ? "true" : undefined}>
          {subtitleParts.badge ? (
            <>
              <span>{subtitleParts.badge}</span>
              <span aria-hidden="true"> · </span>
              <span>{subtitleParts.detail}</span>
            </>
          ) : (
            subtitleParts.detail
          )}
        </span>
        {attachment.status === "uploading" ? (
          indeterminate ? (
            <span className={c.indeterminateBar} aria-hidden="true" data-indeterminate="true">
              <span />
            </span>
          ) : (
            <span className={c.progressTrack} aria-hidden="true">
              <span className={c.progressFill} style={{ transform: `scaleX(${pct / 100})` }} />
            </span>
          )
        ) : null}
      </span>
    </>
  );

  return (
    <span
      className={c.card}
      data-part="composer-attachment-card"
      data-kind={attachment.kind}
      data-status={attachment.status}
      data-interactive={interactive ? "true" : undefined}
      title={attachment.error || attachment.path || attachment.name}
    >
      {interactive ? (
        <Button
          type="button"
          variant="plain"
          className={c.cardBodyButton}
          onClick={(event) => void handleOpenCard(event.currentTarget)}
          aria-label={
            attachment.kind === "directory"
              ? `打开文件夹 ${attachment.name}`
              : `预览文件 ${attachment.name}`
          }
        >
          {bodyContent}
        </Button>
      ) : (
        <span className={c.cardBodyStatic}>{bodyContent}</span>
      )}

      {attachment.status === "error" && onRetry ? (
        <Button
          type="button"
          variant="plain"
          className={`${c.inlineAction} ${c.inlineActionError}`}
          onClick={onRetry}
          aria-label={`重试 ${attachment.name}`}
        >
          <ImRefreshIcon size={12} aria-hidden="true" />
          <span>重试</span>
        </Button>
      ) : null}

      <Button
        type="button"
        variant="plain"
        className={c.cornerRemove}
        onClick={onRemove}
        disabled={busy}
        aria-label={`移除 ${attachment.name}`}
        title={`移除 ${attachment.name}`}
      >
        <CtrlCloseIcon size={12} aria-hidden="true" />
      </Button>
    </span>
  );
}

export function ComposerPastedTextCard({
  card,
  ownerProfile,
  onOpenInlinePreview,
  onExpand,
  onRemove,
}: {
  card: ComposerPastedCardData;
  ownerProfile: string;
  onOpenInlinePreview: (item: PreviewItem, triggerEl: HTMLElement) => void;
  onExpand?: () => void;
  onRemove?: () => void;
}) {
  const statsLabel = `${card.lineCount} 行 · ${card.charCount} 字`;

  return (
    <span
      className={c.card}
      data-part="composer-attachment-card"
      data-kind="pasted-text"
      data-testid="pasted-text-card"
      data-interactive="true"
      title={`${card.preview}（点击查看完整粘贴内容）`}
    >
      <Button
        type="button"
        variant="plain"
        className={c.cardBodyButton}
        aria-label={`预览粘贴文本：${card.preview}`}
        onClick={(event) =>
          onOpenInlinePreview(
            {
              id: `composer-paste:${card.id}`,
              title: "粘贴的长文本",
              subtitle: statsLabel,
              ownerProfile,
              category: "text",
              source: {
                kind: "inline-text",
                text: card.text,
                mimeType: "text/plain",
              },
            },
            event.currentTarget,
          )
        }
      >
        <span className={c.iconWell} data-tone="paste" aria-hidden="true">
          <ChatDescIcon size={16} aria-hidden="true" />
        </span>
        <span className={c.meta}>
          <span className={c.name}>{card.preview}</span>
          <span className={c.subtitle}>{statsLabel}</span>
        </span>
      </Button>

      {onExpand ? (
        <Button
          type="button"
          variant="plain"
          className={c.inlineAction}
          onClick={onExpand}
          aria-label="展开为正文"
          title="展开回输入框正文"
        >
          <ChatEditIcon size={12} aria-hidden="true" />
          <span>展开</span>
        </Button>
      ) : null}

      {onRemove ? (
        <Button
          type="button"
          variant="plain"
          className={c.cornerRemove}
          onClick={onRemove}
          aria-label="移除粘贴文本"
          title="移除粘贴文本"
        >
          <CtrlCloseIcon size={12} aria-hidden="true" />
        </Button>
      ) : null}
    </span>
  );
}
