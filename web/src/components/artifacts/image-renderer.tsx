import { isImeComposingKeyboardEvent, isPrimaryPlatformMod, formatShortcut } from "@/lib/shortcut-keys";
import { useCallback, useContext, useEffect, useRef, useState, type RefObject } from "react";
import {
  ChatCopyIcon,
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
import { ArtifactOwnerProfileContext } from "@/hooks/use-artifacts";
import { copyOriginalImageToClipboard } from "@/lib/rich-copy.image";
import s from "./artifacts.module.css";
import ir from "./image-renderer.module.css";

const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3] as const;
const SHORTCUT_COPY_DEDUPE_MS = 400;

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    (target as HTMLElement).isContentEditable
  );
}

function hasActiveTextSelection(): boolean {
  const sel = window.getSelection?.();
  if (!sel) return false;
  // 不可用 .trim()：仅选中全角空格（如 `　　`）同样属于非空选区，不能被图片快捷键劫持。
  if (typeof sel.isCollapsed === "boolean") {
    return !sel.isCollapsed || sel.toString().length > 0;
  }
  return sel.toString().length > 0;
}

function useOriginalImageCopy(src: string | undefined) {
  const ownerProfile = useContext(ArtifactOwnerProfileContext);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const requestSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const [state, setState] = useState<"idle" | "copying" | "copied" | "error">("idle");
  const [errorText, setErrorText] = useState<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestSeqRef.current += 1;
      abortRef.current?.abort();
      abortRef.current = null;
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  useEffect(() => {
    requestSeqRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setState("idle");
    setErrorText(null);
  }, [ownerProfile, src]);

  const copy = useCallback(async () => {
    if (!src) return;
    const seq = (requestSeqRef.current += 1);
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setState("copying");
    setErrorText(null);

    const result = await copyOriginalImageToClipboard(
      {
        src,
        profile: ownerProfile,
        imgElement: imgRef.current,
      },
      {
        signal: controller.signal,
        shouldCommit: () => mountedRef.current && requestSeqRef.current === seq,
      },
    );
    if (!mountedRef.current || requestSeqRef.current !== seq || result.aborted) return;

    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    if (result.ok) {
      setState("copied");
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        if (mountedRef.current && requestSeqRef.current === seq) setState("idle");
      }, 1800);
    } else {
      setState("error");
      setErrorText(result.error ?? "复制原图失败");
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        if (mountedRef.current && requestSeqRef.current === seq) {
          setState("idle");
          setErrorText(null);
        }
      }, 2800);
    }
  }, [ownerProfile, src]);

  const label =
    state === "copying"
      ? "复制中…"
      : state === "copied"
        ? "已复制原图"
        : state === "error"
          ? "复制失败"
          : "复制原图";

  return { imgRef, state, errorText, label, copy };
}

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
  returnFocusRef?: RefObject<HTMLElement | null>;
}

export function ImageLightbox({ items, index, onIndexChange, onClose, returnFocusRef }: ImageLightboxProps) {
  const [zoomIdx, setZoomIdx] = useState(2);
  const lastShortcutCopyRef = useRef<{ src: string; at: number }>({ src: "", at: 0 });
  const clamped = Math.max(0, Math.min(index, items.length - 1));
  const current = items[clamped];
  const zoom = ZOOM_STEPS[zoomIdx] ?? 1;
  const hasMultiple = items.length > 1 && Boolean(onIndexChange);
  const imageCopy = useOriginalImageCopy(current?.src);

  const triggerShortcutCopy = useCallback(
    (event: Event) => {
      if (!current?.src || event.defaultPrevented) return;
      if (isEditableTarget(event.target)) return;
      if (hasActiveTextSelection()) return;
      event.preventDefault();
      const now = Date.now();
      const prev = lastShortcutCopyRef.current;
      // 仅对同一张图的成对 keydown + copy 事件去重，切图后 400ms 内仍可立即复制新图。
      if (prev.src === current.src && now - prev.at < SHORTCUT_COPY_DEDUPE_MS) return;
      lastShortcutCopyRef.current = { src: current.src, at: now };
      void imageCopy.copy();
    },
    [current?.src, imageCopy],
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isImeComposingKeyboardEvent(event)) return;
      const bare = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
      if (bare && event.key === "Escape") {
        event.preventDefault();
        onClose();
      } else if (bare && hasMultiple && event.key === "ArrowLeft") {
        event.preventDefault();
        onIndexChange?.((clamped - 1 + items.length) % items.length);
      } else if (bare && hasMultiple && event.key === "ArrowRight") {
        event.preventDefault();
        onIndexChange?.((clamped + 1) % items.length);
      } else if (
        isPrimaryPlatformMod(event) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "c"
      ) {
        triggerShortcutCopy(event);
      }
    };
    const onCopy = (event: ClipboardEvent) => {
      triggerShortcutCopy(event);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("copy", onCopy);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("copy", onCopy);
    };
  }, [clamped, hasMultiple, items.length, onClose, onIndexChange, triggerShortcutCopy]);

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
            if (isImeComposingKeyboardEvent(event)) event.preventDefault();
          }}
          onCloseAutoFocus={(event) => {
            const target = returnFocusRef?.current;
            if (target?.isConnected) {
              event.preventDefault();
              target.focus({ preventScroll: true });
            }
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
          <button
            type="button"
            className={`${s.actionBtn} ${ir.copyActionBtn}`}
            data-testid="lightbox-image-copy-btn"
            data-copy-state={imageCopy.state}
            disabled={imageCopy.state === "copying"}
            title={imageCopy.errorText ?? ("复制原图（" + formatShortcut("C") + "）")}
            onClick={() => void imageCopy.copy()}
          >
            <ChatCopyIcon size={12} aria-hidden="true" />
            {imageCopy.label}
          </button>
          <button type="button" className={s.actionBtn} onClick={onClose} aria-label="关闭全屏预览">
            <CtrlCloseIcon size={16} aria-hidden="true" />
            关闭
          </button>
        </div>
      </div>

      <div
        className={s.lightboxStage}
        data-testid="lightbox-stage-backdrop"
        onClick={(event) => {
          if (event.target === event.currentTarget) onClose();
        }}
      >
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
          ref={imageCopy.imgRef}
          src={current.src}
          alt={current.title}
          draggable={false}
          onDragStart={(event) => event.preventDefault()}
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
  const imageCopy = useOriginalImageCopy(src);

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
          ref={imageCopy.imgRef}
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
