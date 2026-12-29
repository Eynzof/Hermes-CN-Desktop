import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { DocImageBrokenIcon } from "@hermes/icons";
import { isLikelyLocalFilePath, mediaImagePath, normalizeLocalFilePath, safeImageSrc } from "@/lib/message-images";
import { fetchMediaDataUrl } from "@/lib/transport";
import type { ChatImageItem } from "./chat-types";
import s from "./message-timeline.module.css";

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
    <div className={s.imageFallback} role={reason === "failed" ? "alert" : "status"}>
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

  if (localPath && !resolvedLocal?.failed && !src) {
    return <ImagePlaceholder image={image} reason="loading" />;
  }
  if (!src) {
    return <ImagePlaceholder image={image} reason={resolvedLocal?.failed ? "failed" : "unsupported"} />;
  }
  if (failedSrc === src) return <ImagePlaceholder image={image} reason="failed" />;

  return (
    <a
      className={s.imageFrame}
      href={src}
      target="_blank"
      rel="noreferrer"
      title={image.title || label}
    >
      <img
        src={src}
        alt={label}
        loading="lazy"
        decoding="async"
        onError={() => setFailedSrc(src)}
      />
    </a>
  );
}
