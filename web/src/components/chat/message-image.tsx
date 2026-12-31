import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { ChatCopyIcon, DocImageBrokenIcon } from "@hermes/icons";
import { isLikelyLocalFilePath, mediaImagePath, normalizeLocalFilePath, safeImageSrc } from "@/lib/message-images";
import { copyOriginalImageToClipboard } from "@/lib/rich-copy.image";
import { fetchMediaDataUrl } from "@/lib/transport";
import type { ChatImageItem } from "./chat-types";
import s from "./message-timeline.module.css";
import m from "./message-image.module.css";

export const MediaProfileContext = createContext<string | null | undefined>(undefined);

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

function ImagePlaceholder({
  image,
  reason,
}: {
  image: ChatImageItem;
  reason: "loading" | "unsupported" | "failed";
}) {
  const label = imageLabel(image);
  const source = image.url?.trim();
  const safe = safeImageSrc(source);

  return (
    <div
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
          safe ? (
            <a href={safe} target="_blank" rel="noreferrer" title={source}>
              打开原图
            </a>
          ) : (
            <code title={source}>{visibleSource(source)}</code>
          )
        ) : null}
      </span>
    </div>
  );
}

export function MessageImage({ image }: MessageImageProps) {
  const profile = useContext(MediaProfileContext);
  const [failedSrc, setFailedSrc] = useState<string>();
  const [copyState, setCopyState] = useState<"idle" | "copying" | "copied" | "error">("idle");
  const [copyError, setCopyError] = useState<string | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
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
    setCopyState("idle");
    setCopyError(null);
  }, [key, localPath, src]);

  if (localPath && !resolvedLocal?.failed && !src) {
    return <ImagePlaceholder image={image} reason="loading" />;
  }
  if (!src) {
    return <ImagePlaceholder image={image} reason={resolvedLocal?.failed ? "failed" : "unsupported"} />;
  }
  if (failedSrc === src) return <ImagePlaceholder image={image} reason="failed" />;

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
    <div className={m.imageWrap}>
      <a
        className={s.imageFrame}
        href={src}
        target="_blank"
        rel="noreferrer"
        title={image.title || label}
        draggable={false}
        onDragStart={(event) => event.preventDefault()}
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
      </a>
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
    </div>
  );
}
