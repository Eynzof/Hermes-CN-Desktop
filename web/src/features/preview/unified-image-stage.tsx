import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChatCopyIcon,
  CtrlChevronLeftIcon,
  CtrlChevronRightIcon,
  CtrlCloseIcon,
  CtrlMinusIcon,
  CtrlPlusIcon,
  DocDownloadIcon,
  DocFolderOpenIcon,
  DocImageBrokenIcon,
  DocImageIcon,
  ImResetIcon,
} from "@hermes/icons";
import { Button, IconButton, LoadingIndicator } from "@hermes/shared-ui";
import { hasRevealInFileManagerBridge } from "@/hooks/use-artifacts";
import { isSafeLocalRevealPath } from "@/lib/markdown-local-path";
import { runtime } from "@/lib/runtime";
import { formatShortcut } from "@/lib/shortcut-keys";
import { resolvePreviewImageSrc, type PreviewItem } from "./model";
import {
  IMAGE_MAX_ZOOM,
  IMAGE_MIN_ZOOM,
  useImageStageController,
} from "./use-image-stage-controller";
import s from "./unified-preview.module.css";

export { IMAGE_MAX_ZOOM, IMAGE_MIN_ZOOM };

export interface UnifiedImageStageProps {
  items: readonly PreviewItem[];
  activeIndex: number;
  onIndexChange: (nextIndex: number) => void;
  onClose: () => void;
}

export function UnifiedImageStage({
  items,
  activeIndex,
  onIndexChange,
  onClose,
}: UnifiedImageStageProps) {
  const ctrl = useImageStageController({ items, activeIndex, onIndexChange });
  const { current, clampedIndex, hasMultiple, currentSrc, transform, imageCopy } = ctrl;

  const [revealState, setRevealState] = useState<"idle" | "error">("idle");
  const revealSeqRef = useRef(0);
  const revealTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      revealSeqRef.current += 1;
      if (revealTimerRef.current !== null) window.clearTimeout(revealTimerRef.current);
    };
  }, []);

  useEffect(() => {
    revealSeqRef.current += 1;
    if (revealTimerRef.current !== null) {
      window.clearTimeout(revealTimerRef.current);
      revealTimerRef.current = null;
    }
    setRevealState("idle");
  }, [current.id, current.onRevealPath]);

  const safeRevealPath =
    current.onRevealPath && isSafeLocalRevealPath(current.onRevealPath)
      ? current.onRevealPath
      : null;
  const canRevealInFileManager = Boolean(safeRevealPath && hasRevealInFileManagerBridge());

  const handleReveal = useCallback(async () => {
    if (!safeRevealPath || !hasRevealInFileManagerBridge()) return;
    const seq = (revealSeqRef.current += 1);
    if (revealTimerRef.current !== null) {
      window.clearTimeout(revealTimerRef.current);
      revealTimerRef.current = null;
    }
    setRevealState("idle");
    try {
      await window.hermesDesktop?.revealInFileManager?.(safeRevealPath);
    } catch {
      if (!mountedRef.current || revealSeqRef.current !== seq) return;
      setRevealState("error");
      revealTimerRef.current = window.setTimeout(() => {
        revealTimerRef.current = null;
        if (mountedRef.current && revealSeqRef.current === seq) setRevealState("idle");
      }, 2800);
    }
  }, [safeRevealPath]);

  const saveActionLabel = useMemo(() => {
    const hasNativeSave =
      typeof window !== "undefined" &&
      typeof window.hermesDesktop?.saveArtifactExport === "function";
    if (ctrl.saveState === "saving") return "保存中…";
    if (ctrl.saveState === "saved") return "已保存";
    if (ctrl.saveState === "error") return "保存失败";
    return hasNativeSave || runtime.platform === "tauri" ? "另存为" : "下载";
  }, [ctrl.saveState]);

  const zoomPercent = Math.round(transform.zoom * 100);
  const canPan = transform.zoom > 1;

  return (
    <>
      <header className={s.modalHeader} data-testid="unified-preview-header">
        <div className={s.headerMeta}>
          <h2 className={s.headerTitle} id="unified-preview-modal-title" title={current.title}>
            {current.title}
          </h2>
          {hasMultiple ? (
            <span className={s.headerCounter} data-testid="unified-preview-counter">
              {`${clampedIndex + 1} / ${items.length}`}
            </span>
          ) : null}
        </div>

        <div className={s.headerActions}>
          <IconButton
            size="sm"
            variant="outline"
            className={s.toolbarControl}
            onClick={ctrl.handleZoomOut}
            disabled={transform.zoom <= IMAGE_MIN_ZOOM}
            aria-label="缩小图片"
            title="缩小（-）"
          >
            <CtrlMinusIcon size={12} aria-hidden="true" />
          </IconButton>

          <span className={s.zoomValue} data-testid="unified-preview-zoom-label">
            {zoomPercent}%
          </span>

          <IconButton
            size="sm"
            variant="outline"
            className={s.toolbarControl}
            onClick={ctrl.handleZoomIn}
            disabled={transform.zoom >= IMAGE_MAX_ZOOM}
            aria-label="放大图片"
            title="放大（+）"
          >
            <CtrlPlusIcon size={12} aria-hidden="true" />
          </IconButton>

          <Button
            size="sm"
            variant="outline"
            className={s.toolbarControl}
            onClick={ctrl.handleResetZoom}
            title="复位到适应窗口（0）"
            leadingIcon={<ImResetIcon size={12} aria-hidden="true" />}
          >
            重置
          </Button>

          <span className={s.toolbarDivider} aria-hidden="true" />

          <Button
            size="sm"
            variant="outline"
            className={`${s.toolbarControl} ${s.copyControl}`}
            data-testid="unified-preview-copy-btn"
            data-copy-state={imageCopy.state}
            disabled={!currentSrc || imageCopy.state === "copying"}
            title={imageCopy.errorText ?? `复制原图（${formatShortcut("C")}）`}
            onClick={() => void imageCopy.copy()}
            leadingIcon={<ChatCopyIcon size={12} aria-hidden="true" />}
          >
            {imageCopy.label}
          </Button>

          <Button
            size="sm"
            variant="outline"
            className={`${s.toolbarControl} ${s.saveControl}`}
            data-testid="unified-preview-save-btn"
            data-save-state={ctrl.saveState}
            disabled={(!currentSrc && !current.onSaveAs) || ctrl.saveState === "saving"}
            title={ctrl.saveError ?? saveActionLabel}
            onClick={() => void ctrl.handleSaveAs()}
            leadingIcon={<DocDownloadIcon size={12} aria-hidden="true" />}
          >
            {saveActionLabel}
          </Button>

          {canRevealInFileManager ? (
            <Button
              size="sm"
              variant="outline"
              className={`${s.toolbarControl} ${s.revealControl}`}
              data-testid="unified-preview-reveal-btn"
              data-reveal-state={revealState}
              title={revealState === "error" ? "无法在文件管理器中打开该路径" : "在文件管理器中定位"}
              onClick={() => void handleReveal()}
              leadingIcon={<DocFolderOpenIcon size={12} aria-hidden="true" />}
            >
              {revealState === "error" ? "定位失败" : "定位文件"}
            </Button>
          ) : null}

          <span className={s.toolbarDivider} aria-hidden="true" />

          <Button
            size="sm"
            variant="outline"
            className={s.toolbarControl}
            data-testid="unified-preview-close-btn"
            aria-label="关闭全屏预览"
            title="关闭（Esc）"
            onClick={onClose}
            leadingIcon={<CtrlCloseIcon size={12} aria-hidden="true" />}
          >
            关闭
          </Button>
        </div>
      </header>

      <div className={s.stageBody}>
        <div
          className={s.stageViewport}
          data-testid="unified-preview-stage"
          data-pannable={canPan ? "true" : undefined}
          data-panning={ctrl.panning ? "true" : undefined}
          onWheel={ctrl.handleWheel}
          onPointerDown={ctrl.handlePointerDown}
          onPointerMove={ctrl.handlePointerMove}
          onPointerUp={ctrl.handlePointerUpOrCancel}
          onPointerCancel={ctrl.handlePointerUpOrCancel}
          onClick={(event) => ctrl.handleStageClick(event, onClose)}
        >
          {hasMultiple ? (
            <IconButton
              size="md"
              variant="outline"
              className={`${s.navControl} ${s.navPrev}`}
              aria-label="上一张图片"
              title="上一张（←）"
              onClick={(event) => {
                event.stopPropagation();
                onIndexChange((clampedIndex - 1 + items.length) % items.length);
              }}
            >
              <CtrlChevronLeftIcon size={20} aria-hidden="true" />
            </IconButton>
          ) : null}

          {ctrl.isResolvingAttachment ? (
            <div className={s.stageStateBox} role="status" data-testid="unified-preview-loading">
              <LoadingIndicator size="sm" />
              <span className={s.stageStateTitle}>正在读取图片预览…</span>
            </div>
          ) : ctrl.isBroken || !currentSrc ? (
            <div className={s.stageStateBox} role="alert" data-testid="unified-preview-error">
              <DocImageBrokenIcon size={20} aria-hidden="true" />
              <span className={s.stageStateTitle}>图片无法预览</span>
              <span className={s.stageStateDesc}>
                {ctrl.needsAttachmentResolve
                  ? "本地附件读取失败或授权已过期，可移除后重新选择该图片。"
                  : "图片资源暂不可用或加载失败。"}
              </span>
            </div>
          ) : (
            <div
              className={s.stageCanvas}
              style={{
                transform: `translate3d(${transform.panX}px, ${transform.panY}px, 0) scale(${transform.zoom})`,
              }}
            >
              <img
                ref={imageCopy.imgRef}
                src={currentSrc}
                alt={current.title}
                className={s.stageImage}
                data-testid="unified-preview-image"
                data-single={hasMultiple ? undefined : "true"}
                draggable={false}
                onDragStart={(event) => event.preventDefault()}
                onClick={(event) => event.stopPropagation()}
                onDoubleClick={(event) => {
                  event.stopPropagation();
                  ctrl.handleDoubleClickImage();
                }}
                onError={() => ctrl.setBrokenSrc(currentSrc)}
              />
            </div>
          )}

          {hasMultiple ? (
            <IconButton
              size="md"
              variant="outline"
              className={`${s.navControl} ${s.navNext}`}
              aria-label="下一张图片"
              title="下一张（→）"
              onClick={(event) => {
                event.stopPropagation();
                onIndexChange((clampedIndex + 1) % items.length);
              }}
            >
              <CtrlChevronRightIcon size={20} aria-hidden="true" />
            </IconButton>
          ) : null}
        </div>

        {hasMultiple ? (
          <div
            className={s.thumbStrip}
            role="tablist"
            aria-label="画廊缩略图列表"
            data-testid="unified-preview-thumb-strip"
          >
            {items.map((item, idx) => {
              const thumbSrc = resolvePreviewImageSrc(item) || ctrl.resolvedMap[item.id]?.src;
              const isActive = idx === clampedIndex;
              return (
                <Button
                  key={item.id}
                  ref={(node) => {
                    ctrl.thumbRefs.current[idx] = node;
                  }}
                  variant="plain"
                  role="tab"
                  aria-selected={isActive}
                  aria-label={`切换到第 ${idx + 1} 张：${item.title}`}
                  data-active={isActive ? "true" : undefined}
                  className={s.thumbItem}
                  onClick={() => onIndexChange(idx)}
                >
                  {thumbSrc ? (
                    <img
                      src={thumbSrc}
                      alt=""
                      aria-hidden="true"
                      className={s.thumbImg}
                      loading="lazy"
                      draggable={false}
                      onDragStart={(event) => event.preventDefault()}
                    />
                  ) : (
                    <span className={s.thumbPlaceholder} aria-hidden="true">
                      <DocImageIcon size={16} aria-hidden="true" />
                    </span>
                  )}
                </Button>
              );
            })}
          </div>
        ) : null}
      </div>
    </>
  );
}
