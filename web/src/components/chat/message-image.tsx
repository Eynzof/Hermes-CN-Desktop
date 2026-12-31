import {
  Suspense,
  createContext,
  lazy,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ChatCopyIcon, DocImageBrokenIcon } from "@hermes/icons";
import { isLikelyLocalFilePath, mediaImagePath, normalizeLocalFilePath, safeImageSrc } from "@/lib/message-images";
import { copyOriginalImageToClipboard } from "@/lib/rich-copy.image";
import { fetchMediaDataUrl } from "@/lib/transport";
import type { ChatImageItem } from "./chat-types";
import s from "./message-timeline.module.css";
import m from "./message-image.module.css";

export const MediaProfileContext = createContext<string | null | undefined>(undefined);
export const MessageImageLinkContext = createContext(false);

const LazyImageLightbox = lazy(() =>
  import("@/components/artifacts/image-renderer").then((mod) => ({
    default: mod.ImageLightbox,
  })),
);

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
  const profile = useContext(MediaProfileContext);
  const insideLink = useContext(MessageImageLinkContext);
  const [failedSrc, setFailedSrc] = useState<string>();
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [copyState, setCopyState] = useState<"idle" | "copying" | "copied" | "error">("idle");
  const [copyError, setCopyError] = useState<string | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const wasLightboxOpenRef = useRef(false);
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
  const lightboxItems = useMemo(
    () => (src ? [{ title: image.title || label, src }] : []),
    [image.title, label, src],
  );

  const handleCloseLightbox = useCallback(() => {
    setLightboxOpen(false);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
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
    wasLightboxOpenRef.current = false;
    setLightboxOpen(false);
    setCopyState("idle");
    setCopyError(null);
  }, [key, localPath, src]);

  useEffect(() => {
    if (lightboxOpen) {
      wasLightboxOpenRef.current = true;
      return;
    }
    if (!wasLightboxOpenRef.current) return;
    wasLightboxOpenRef.current = false;
    const trigger = triggerRef.current;
    if (trigger?.isConnected) {
      trigger.focus({ preventScroll: true });
    }
  }, [lightboxOpen]);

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

  const handleOpenLightbox = () => {
    triggerRef.current?.focus({ preventScroll: true });
    wasLightboxOpenRef.current = true;
    setLightboxOpen(true);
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
        ref={triggerRef}
        type="button"
        className={`${s.imageFrame} ${m.imageTrigger}`}
        data-testid="message-image-trigger"
        aria-label={`预览图片：${label}`}
        title={image.title || `点击查看大图：${label}`}
        draggable={false}
        onDragStart={(event) => event.preventDefault()}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          handleOpenLightbox();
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
            handleOpenLightbox();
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
      {lightboxOpen ? (
        <Suspense fallback={null}>
          <LazyImageLightbox
            items={lightboxItems}
            index={0}
            onClose={handleCloseLightbox}
            returnFocusRef={triggerRef}
          />
        </Suspense>
      ) : null}
    </span>
  );
}
