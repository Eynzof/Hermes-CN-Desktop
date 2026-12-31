import { useCallback, useContext, useEffect, useId, useMemo, useState } from "react";
import { useSetAtom } from "jotai";
import {
  ChatCopyIcon,
  ChatExpandIcon,
  CtrlMinusIcon,
  CtrlPlusIcon,
  DocDownloadIcon,
  ImResetIcon,
} from "@hermes/icons";
import {
  closePreviewModalAtom,
  openPreviewModalAtom,
  syncPreviewModalItemsAtom,
  useOriginalImageCopy,
  type PreviewItem,
} from "@/features/preview";
import { ArtifactOwnerProfileContext } from "@/hooks/use-artifacts";
import s from "./artifacts.module.css";
import ir from "./image-renderer.module.css";

const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4, 5] as const;
const DEFAULT_ZOOM_INDEX = 3;

export interface ImageRendererProps {
  title: string;
  src: string;
  onSaveAs?: () => void;
}

export function ImageRenderer({ title, src, onSaveAs }: ImageRendererProps) {
  const instanceId = useId();
  const originKey = `artifact-image:${instanceId}`;
  const ownerProfile = useContext(ArtifactOwnerProfileContext);
  const openModal = useSetAtom(openPreviewModalAtom);
  const syncModalItems = useSetAtom(syncPreviewModalItemsAtom);
  const closeModal = useSetAtom(closePreviewModalAtom);
  const [zoomIdx, setZoomIdx] = useState(DEFAULT_ZOOM_INDEX);
  const zoom = ZOOM_STEPS[zoomIdx] ?? 1;
  const imageCopy = useOriginalImageCopy({ src, profile: ownerProfile });

  const previewItem = useMemo<PreviewItem | null>(() => {
    if (!src) return null;
    const profile = ownerProfile?.trim() || "default";
    return {
      id: originKey,
      title,
      ownerProfile: profile,
      category: "image",
      source: { kind: "artifact", src },
      onSaveAs,
    };
  }, [onSaveAs, originKey, ownerProfile, src, title]);

  // Keep any open fullscreen preview in sync when src/title/profile updates (or src clears).
  useEffect(() => {
    syncModalItems({
      originKey,
      items: previewItem ? [previewItem] : [],
      closeIfActiveMissing: true,
    });
  }, [originKey, previewItem, syncModalItems]);

  // Close owned modal cleanly if this ImageRenderer unmounts.
  useEffect(() => () => {
    closeModal(originKey);
  }, [closeModal, originKey]);

  const handleOpenFullscreen = useCallback(
    (triggerEl?: HTMLElement | null) => {
      if (!previewItem) return;
      openModal({
        items: [previewItem],
        activeIndex: 0,
        originKey,
        returnFocusEl: triggerEl ?? null,
      });
    },
    [openModal, originKey, previewItem],
  );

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
          <button
            type="button"
            className={s.actionBtn}
            onClick={() => setZoomIdx(DEFAULT_ZOOM_INDEX)}
          >
            <ImResetIcon size={12} aria-hidden="true" />
            100%
          </button>
        </div>

        <div className={s.actionGroup}>
          <button
            type="button"
            className={`${s.actionBtn} ${ir.copyActionBtn}`}
            data-testid="artifact-image-copy-btn"
            data-copy-state={imageCopy.state}
            disabled={imageCopy.state === "copying"}
            title={imageCopy.errorText ?? "复制完整原图"}
            onClick={() => void imageCopy.copy()}
          >
            <ChatCopyIcon size={12} aria-hidden="true" />
            {imageCopy.label}
          </button>
          <button
            type="button"
            className={s.actionBtn}
            onClick={(event) => handleOpenFullscreen(event.currentTarget)}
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
          ref={imageCopy.imgRef}
          src={src}
          alt={title}
          className={s.imageEl}
          style={{ transform: `scale(${zoom})` }}
          onClick={() => handleOpenFullscreen(null)}
        />
      </div>
    </>
  );
}
