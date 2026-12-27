import { useEffect, useState } from "react";
import {
  ChatExpandIcon,
  CtrlChevronLeftIcon,
  CtrlChevronRightIcon,
  CtrlCloseIcon,
  CtrlMinusIcon,
  CtrlPlusIcon,
  DocDownloadIcon,
  ImResetIcon,
} from "@hermes/icons";
import { Dialog } from "@hermes/shared-ui";
import s from "./artifacts.module.css";

const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3] as const;

export interface ImageLightboxItem {
  title: string;
  src: string;
  subtitle?: string;
}

export interface ImageLightboxProps {
  items: readonly ImageLightboxItem[];
  index: number;
  onIndexChange?: (index: number) => void;
  onClose: () => void;
}

export function ImageLightbox({ items, index, onIndexChange, onClose }: ImageLightboxProps) {
  const [zoomIdx, setZoomIdx] = useState(2);
  const clamped = Math.max(0, Math.min(index, items.length - 1));
  const current = items[clamped];
  const zoom = ZOOM_STEPS[zoomIdx] ?? 1;
  const hasMultiple = items.length > 1 && Boolean(onIndexChange);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (event.isComposing || event.keyCode === 229) return;
        if (event.defaultPrevented) return;
        event.preventDefault();
        onClose();
      } else if (hasMultiple && event.key === "ArrowLeft") {
        event.preventDefault();
        onIndexChange?.((clamped - 1 + items.length) % items.length);
      } else if (hasMultiple && event.key === "ArrowRight") {
        event.preventDefault();
        onIndexChange?.((clamped + 1) % items.length);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [clamped, hasMultiple, items.length, onClose, onIndexChange]);

  if (!current) return null;

  return (
    <Dialog.Root open onOpenChange={(next) => { if (!next) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Content
          className={s.lightboxBackdrop}
          aria-label={current.title}
          aria-describedby={undefined}
          data-testid="artifact-image-lightbox"
          onEscapeKeyDown={(event) => {
            if (event.isComposing || event.keyCode === 229) event.preventDefault();
          }}
        >
          <div className={s.lightboxBar}>
            <Dialog.Title className={s.lightboxTitle}>
              {current.title}
              {items.length > 1 ? ` (${clamped + 1} / ${items.length})` : ""}
            </Dialog.Title>
        <div className={s.actionGroup}>
          <button
            type="button"
            className={s.actionBtn}
            onClick={() => setZoomIdx((i) => Math.max(0, i - 1))}
            disabled={zoomIdx <= 0}
            aria-label="缩小图片"
          >
            <CtrlMinusIcon size={12} aria-hidden="true" />
          </button>
          <span className={s.zoomLabel}>{Math.round(zoom * 100)}%</span>
          <button
            type="button"
            className={s.actionBtn}
            onClick={() => setZoomIdx((i) => Math.min(ZOOM_STEPS.length - 1, i + 1))}
            disabled={zoomIdx >= ZOOM_STEPS.length - 1}
            aria-label="放大图片"
          >
            <CtrlPlusIcon size={12} aria-hidden="true" />
          </button>
          <button type="button" className={s.actionBtn} onClick={() => setZoomIdx(2)}>
            <ImResetIcon size={12} aria-hidden="true" />
            重置
          </button>
          <button type="button" className={s.actionBtn} onClick={onClose} aria-label="关闭全屏预览">
            <CtrlCloseIcon size={16} aria-hidden="true" />
            关闭
          </button>
        </div>
      </div>

      <div className={s.lightboxStage}>
        {hasMultiple ? (
          <button
            type="button"
            className={`${s.lightboxNavBtn} ${s.lightboxNavPrev}`}
            aria-label="上一张图片"
            onClick={() => onIndexChange?.((clamped - 1 + items.length) % items.length)}
          >
            <CtrlChevronLeftIcon size={20} aria-hidden="true" />
          </button>
        ) : null}

        <img
          src={current.src}
          alt={current.title}
          style={{ transform: `scale(${zoom})`, maxWidth: "100%", maxHeight: "100%", objectFit: "contain" }}
        />

        {hasMultiple ? (
          <button
            type="button"
            className={`${s.lightboxNavBtn} ${s.lightboxNavNext}`}
            aria-label="下一张图片"
            onClick={() => onIndexChange?.((clamped + 1) % items.length)}
          >
            <CtrlChevronRightIcon size={20} aria-hidden="true" />
          </button>
        ) : null}
      </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export interface ImageRendererProps {
  title: string;
  src: string;
  onSaveAs?: () => void;
}

export function ImageRenderer({ title, src, onSaveAs }: ImageRendererProps) {
  const [zoomIdx, setZoomIdx] = useState(2);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const zoom = ZOOM_STEPS[zoomIdx] ?? 1;

  return (
    <>
      <div className={s.subToolbar}>
        <div className={s.actionGroup}>
          <button
            type="button"
            className={s.actionBtn}
            onClick={() => setZoomIdx((i) => Math.max(0, i - 1))}
            disabled={zoomIdx <= 0}
            aria-label="缩小"
          >
            <CtrlMinusIcon size={12} aria-hidden="true" />
          </button>
          <span className={s.zoomLabel}>{Math.round(zoom * 100)}%</span>
          <button
            type="button"
            className={s.actionBtn}
            onClick={() => setZoomIdx((i) => Math.min(ZOOM_STEPS.length - 1, i + 1))}
            disabled={zoomIdx >= ZOOM_STEPS.length - 1}
            aria-label="放大"
          >
            <CtrlPlusIcon size={12} aria-hidden="true" />
          </button>
          <button type="button" className={s.actionBtn} onClick={() => setZoomIdx(2)}>
            <ImResetIcon size={12} aria-hidden="true" />
            100%
          </button>
        </div>

        <div className={s.actionGroup}>
          <button
            type="button"
            className={s.actionBtn}
            onClick={() => setLightboxOpen(true)}
          >
            <ChatExpandIcon size={12} aria-hidden="true" />
            全屏查看
          </button>
          {onSaveAs ? (
            <button type="button" className={s.actionBtn} onClick={onSaveAs}>
              <DocDownloadIcon size={12} aria-hidden="true" />
              另存为
            </button>
          ) : null}
        </div>
      </div>

      <div className={s.canvasStage}>
        <img
          src={src}
          alt={title}
          className={s.imageEl}
          style={{ transform: `scale(${zoom})` }}
          onClick={() => setLightboxOpen(true)}
        />
      </div>

      {lightboxOpen ? (
        <ImageLightbox
          items={[{ title, src }]}
          index={0}
          onClose={() => setLightboxOpen(false)}
        />
      ) : null}
    </>
  );
}
