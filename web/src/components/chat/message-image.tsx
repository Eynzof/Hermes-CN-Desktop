import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { useSetAtom } from "jotai";
import { ChatCopyIcon, DocImageBrokenIcon } from "@hermes/icons";
import { openPreviewModalAtom, type PreviewItem } from "@/features/preview";
import { isSafeLocalRevealPath } from "@/lib/markdown-local-path";
import { isLikelyLocalFilePath, mediaImagePath, normalizeLocalFilePath, safeImageSrc } from "@/lib/message-images";
import { copyOriginalImageToClipboard } from "@/lib/rich-copy.image";
import { fetchMediaDataUrl } from "@/lib/transport";
import type { ChatImageItem } from "./chat-types";
import s from "./message-timeline.module.css";
import m from "./message-image.module.css";

export const MediaProfileContext = createContext<string | null | undefined>(undefined);
export const MessageImageLinkContext = createContext(false);

const MESSAGE_GALLERY_SCOPE_SELECTOR =
  '[data-part="message-row"], [data-part="message-bubble"], [data-message-image-gallery="true"]';
const MESSAGE_IMAGE_TRIGGER_SELECTOR = '[data-preview-message-image="true"]';

const messageImageRegistry = new WeakMap<HTMLElement, () => PreviewItem | null>();

interface MessageImageProps {
  image: ChatImageItem;
}

function imageLabel(image: ChatImageItem): string {
  return image.alt || image.name || image.title || "图片";
}

function visibleSource(value: string): string {
  if (value.length <= 96) return value;
  return `${value.slice(0, 48)}…${value.slice(-28)}`;
}

function isExternalOpenableImageUrl(value: string | undefined): value is string {
  return Boolean(value && /^https?:\/\//i.test(value));
}

function collectMessageImageGallery(
  triggerEl: HTMLElement | null,
  fallbackItem: PreviewItem,
): { items: PreviewItem[]; activeIndex: number; originKey: string } {
  const scope = triggerEl?.closest(MESSAGE_GALLERY_SCOPE_SELECTOR) ?? null;
  if (!triggerEl || !scope) {
    return {
      items: [fallbackItem],
      activeIndex: 0,
      originKey: `message-image:${fallbackItem.id}`,
    };
  }

  const messageId =
    scope.getAttribute("data-message-id") ||
    scope.closest("[data-message-id]")?.getAttribute("data-message-id") ||
    "inline";
  const nodes = Array.from(scope.querySelectorAll<HTMLElement>(MESSAGE_IMAGE_TRIGGER_SELECTOR));
  const items: PreviewItem[] = [];
  let activeIndex = 0;

  for (const node of nodes) {
    const getter = messageImageRegistry.get(node);
    const entry = getter?.();
    if (!entry) continue;
    if (node === triggerEl) {
      activeIndex = items.length;
    }
    items.push(entry);
  }

  if (items.length === 0) {
    return {
      items: [fallbackItem],
      activeIndex: 0,
      originKey: `message-image:${messageId}`,
    };
  }

  return {
    items,
    activeIndex,
    originKey: `message-image:${messageId}`,
  };
}

function ImagePlaceholder({
  image,
  reason,
  insideLink = false,
}: {
  image: ChatImageItem;
  reason: "loading" | "unsupported" | "failed";
  insideLink?: boolean;
}) {
  const label = imageLabel(image);
  const source = image.url?.trim();
  const safe = safeImageSrc(source);

  return (
    <span
      className={s.imageFallback}
      data-image-fallback="true"
      role={reason === "failed" ? "alert" : "status"}
    >
      <DocImageBrokenIcon size={20} strokeWidth={1.8} aria-hidden="true" />
      <span className={s.imageFallbackBody}>
        <span className={s.imageFallbackTitle}>
          {reason === "loading"
            ? "图片加载中…"
            : reason === "failed"
              ? "图片加载失败"
              : "这张图片无法直接预览"}
        </span>
        <span className={s.imageFallbackMeta}>{label}</span>
        {source ? (
          !insideLink && isExternalOpenableImageUrl(safe) ? (
            <a href={safe} target="_blank" rel="noreferrer" title={source}>
              打开原图
            </a>
          ) : /^data:/i.test(source) ? (
            <span className={s.imageFallbackMeta}>内联图片数据无法预览</span>
          ) : /^blob:/i.test(source) ? (
            <span className={s.imageFallbackMeta}>临时图片链接已失效</span>
          ) : (
            <code title={source}>{visibleSource(source)}</code>
          )
        ) : null}
      </span>
    </span>
  );
}

export function MessageImage({ image }: MessageImageProps) {
  const instanceId = useId();
  const profile = useContext(MediaProfileContext);
  const insideLink = useContext(MessageImageLinkContext);
  const openModal = useSetAtom(openPreviewModalAtom);
  const [failedSrc, setFailedSrc] = useState<string>();
  const [copyState, setCopyState] = useState<"idle" | "copying" | "copied" | "error">("idle");
  const [copyError, setCopyError] = useState<string | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const copySeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const [localImage, setLocalImage] = useState<{
    key: string;
    src?: string;
    failed?: boolean;
  }>();
  const directSrc = useMemo(() => safeImageSrc(image.url), [image.url]);
  const source = image.url?.trim() ?? "";
  const gatewayPath = mediaImagePath(source);
  const localPath = gatewayPath ?? (!directSrc && isLikelyLocalFilePath(source)
    ? normalizeLocalFilePath(source) : undefined);
  const key = localPath ? JSON.stringify([profile, source]) : undefined;
  const label = imageLabel(image);

  useEffect(() => {
    if (!localPath || !key) {
      setLocalImage(undefined);
      return;
    }

    let active = true;
    setLocalImage({ key });
    void fetchMediaDataUrl(localPath, profile, Boolean(gatewayPath)).then((dataUrl) => {
      if (!active) return;
      const src = safeImageSrc(dataUrl);
      setLocalImage(src ? { key, src } : { key, failed: true });
    }).catch(() => {
      if (active) setLocalImage({ key, failed: true });
    });
    return () => {
      active = false;
    };
  }, [gatewayPath, key, localPath, profile]);

  const resolvedLocal = localImage?.key === key ? localImage : undefined;
  const src = directSrc || resolvedLocal?.src;

  const previewItem = useMemo<PreviewItem | null>(() => {
    if (!src) return null;
    return {
      id: `msg-img:${instanceId}`,
      title: image.title || label,
      fileName: image.name || undefined,
      ownerProfile: profile?.trim() || "default",
      category: "image",
      source: {
        kind: "media",
        src,
        localPath: gatewayPath ? undefined : localPath,
        gatewayOnly: Boolean(gatewayPath),
        alt: label,
      },
      onRevealPath:
        !gatewayPath && localPath && isSafeLocalRevealPath(localPath) ? localPath : undefined,
    };
  }, [gatewayPath, image.name, image.title, instanceId, label, localPath, profile, src]);

  const previewItemRef = useRef<PreviewItem | null>(previewItem);
  previewItemRef.current = previewItem;

  const bindTriggerRef = useCallback((node: HTMLButtonElement | null) => {
    const prev = triggerRef.current;
    if (prev && prev !== node) {
      messageImageRegistry.delete(prev);
    }
    triggerRef.current = node;
    if (node) {
      messageImageRegistry.set(node, () => previewItemRef.current);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (triggerRef.current) {
        messageImageRegistry.delete(triggerRef.current);
      }
      copySeqRef.current += 1;
      abortRef.current?.abort();
      abortRef.current = null;
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    copySeqRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    setCopyState("idle");
    setCopyError(null);
  }, [key, localPath, src]);

  if (localPath && !resolvedLocal?.failed && !src) {
    return <ImagePlaceholder image={image} reason="loading" insideLink={insideLink} />;
  }
  if (!src) {
    return (
      <ImagePlaceholder
        image={image}
        reason={resolvedLocal?.failed ? "failed" : "unsupported"}
        insideLink={insideLink}
      />
    );
  }
  if (failedSrc === src) {
    return <ImagePlaceholder image={image} reason="failed" insideLink={insideLink} />;
  }

  if (insideLink) {
    return (
      <span className={m.imageWrap}>
        <span className={s.imageFrame}>
          <img
            ref={imgRef}
            src={src}
            alt={label}
            loading="lazy"
            decoding="async"
            draggable={false}
            onDragStart={(event) => event.preventDefault()}
            onError={() => setFailedSrc(src)}
          />
        </span>
      </span>
    );
  }

  const handleOpenPreview = () => {
    const item = previewItemRef.current;
    if (!item) return;
    const trigger = triggerRef.current;
    trigger?.focus({ preventScroll: true });
    const gallery = collectMessageImageGallery(trigger, item);
    openModal({
      items: gallery.items,
      activeIndex: gallery.activeIndex,
      originKey: gallery.originKey,
      returnFocusEl: trigger,
    });
  };

  const handleCopyOriginal = async () => {
    const seq = (copySeqRef.current += 1);
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setCopyState("copying");
    setCopyError(null);
    const result = await copyOriginalImageToClipboard(
      {
        src,
        localPath: gatewayPath ? undefined : localPath,
        imgElement: imgRef.current,
      },
      {
        signal: controller.signal,
        shouldCommit: () => mountedRef.current && copySeqRef.current === seq,
      },
    );
    if (!mountedRef.current || copySeqRef.current !== seq || result.aborted) return;
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    if (result.ok) {
      setCopyState("copied");
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        if (mountedRef.current && copySeqRef.current === seq) setCopyState("idle");
      }, 1800);
    } else {
      setCopyState("error");
      setCopyError(result.error ?? "复制原图失败");
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        if (mountedRef.current && copySeqRef.current === seq) {
          setCopyState("idle");
          setCopyError(null);
        }
      }, 2800);
    }
  };

  const copyLabel =
    copyState === "copying"
      ? "复制中…"
      : copyState === "copied"
        ? "已复制原图"
        : copyState === "error"
          ? "复制失败"
          : "复制原图";

  return (
    <span className={m.imageWrap}>
      <button
        ref={bindTriggerRef}
        type="button"
        className={`${s.imageFrame} ${m.imageTrigger}`}
        data-testid="message-image-trigger"
        data-preview-message-image="true"
        aria-label={`预览图片：${label}`}
        title={image.title || `点击查看大图：${label}`}
        draggable={false}
        onDragStart={(event) => event.preventDefault()}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          handleOpenPreview();
        }}
        onKeyDown={(event) => {
          if (
            (event.key === "Enter" || event.key === " ") &&
            !event.repeat &&
            !event.metaKey &&
            !event.ctrlKey &&
            !event.altKey &&
            !event.nativeEvent.isComposing &&
            event.nativeEvent.keyCode !== 229
          ) {
            event.preventDefault();
            event.stopPropagation();
            handleOpenPreview();
          }
        }}
      >
        <img
          ref={imgRef}
          src={src}
          alt={label}
          loading="lazy"
          decoding="async"
          draggable={false}
          onDragStart={(event) => event.preventDefault()}
          onError={() => setFailedSrc(src)}
        />
      </button>
      <button
        type="button"
        className={m.copyImageBtn}
        data-image-copy-control="true"
        data-testid="message-image-copy-btn"
        data-copy-state={copyState}
        disabled={copyState === "copying"}
        title={copyError ?? "复制完整原图"}
        aria-label="复制原图"
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          void handleCopyOriginal();
        }}
      >
        <ChatCopyIcon size={12} aria-hidden="true" />
        <span>{copyLabel}</span>
      </button>
    </span>
  );
}
