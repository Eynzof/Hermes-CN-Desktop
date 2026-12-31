import { useCallback, useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { useAtomValue, useSetAtom } from "jotai";
import { CtrlCloseIcon } from "@hermes/icons";
import { Button } from "@hermes/shared-ui";
import { registerEscapeHandler } from "@/lib/shortcut-registry";
import { clampGalleryIndex } from "./model";
import {
  closePreviewModalAtom,
  previewModalSlotAtom,
  setPreviewModalIndexAtom,
} from "./stores/preview-slots";
import { UnifiedImageStage } from "./unified-image-stage";
import s from "./unified-preview.module.css";

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export const UNIFIED_PREVIEW_ESC_PRIORITY = 70;

export function UnifiedPreviewModal() {
  const slot = useAtomValue(previewModalSlotAtom);
  const closeModal = useSetAtom(closePreviewModalAtom);
  const setModalIndex = useSetAtom(setPreviewModalIndexAtom);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const wasOpenRef = useRef(false);
  const returnFocusElRef = useRef<HTMLElement | null>(null);

  const isOpen = Boolean(slot && slot.items.length > 0);
  if (isOpen && slot?.returnFocusEl) {
    returnFocusElRef.current = slot.returnFocusEl;
  }

  const handleClose = useCallback(() => {
    closeModal();
  }, [closeModal]);

  // Unified shortcut-registry Escape stack (priority 70, IME-safe automatically)
  useEffect(() => {
    if (!isOpen) return;
    return registerEscapeHandler({
      id: "preview.modal.dismiss",
      priority: UNIFIED_PREVIEW_ESC_PRIORITY,
      allowInEditable: true,
      overlay: '[data-testid="unified-preview-modal"]',
      handler: () => {
        handleClose();
        return true;
      },
    });
  }, [handleClose, isOpen]);

  // Focus dialog on open; restore focus to trigger on close
  useEffect(() => {
    if (isOpen) {
      if (!wasOpenRef.current) {
        wasOpenRef.current = true;
        const active = typeof document !== "undefined" ? document.activeElement : null;
        if (!returnFocusElRef.current && active instanceof HTMLElement && active !== document.body) {
          returnFocusElRef.current = active;
        }
        dialogRef.current?.focus({ preventScroll: true });
      }
      return;
    }

    if (!wasOpenRef.current) return;
    wasOpenRef.current = false;
    const target = returnFocusElRef.current;
    returnFocusElRef.current = null;
    if (target?.isConnected) {
      target.focus({ preventScroll: true });
    }
  }, [isOpen]);

  useEffect(() => () => {
    if (!wasOpenRef.current) return;
    wasOpenRef.current = false;
    const target = returnFocusElRef.current;
    returnFocusElRef.current = null;
    if (target?.isConnected) {
      target.focus({ preventScroll: true });
    }
  }, []);

  const handleDialogKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Tab" || !dialogRef.current) return;
    const focusables = Array.from(
      dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
    ).filter((el) => el.offsetParent !== null || el === document.activeElement);
    if (focusables.length === 0) {
      event.preventDefault();
      dialogRef.current.focus({ preventScroll: true });
      return;
    }
    const first = focusables[0]!;
    const last = focusables[focusables.length - 1]!;
    if (event.shiftKey && (document.activeElement === first || document.activeElement === dialogRef.current)) {
      event.preventDefault();
      last.focus({ preventScroll: true });
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus({ preventScroll: true });
    }
  }, []);

  if (!isOpen || !slot || typeof document === "undefined") {
    return null;
  }

  const clampedIndex = clampGalleryIndex(slot.activeIndex, slot.items.length);
  const current = slot.items[clampedIndex]!;

  return createPortal(
    <div
      ref={dialogRef}
      className={s.modalShell}
      role="dialog"
      aria-modal="true"
      aria-labelledby="unified-preview-modal-title"
      data-state="open"
      data-testid="unified-preview-modal"
      tabIndex={-1}
      onKeyDown={handleDialogKeyDown}
    >
      {current.category === "image" ? (
        <UnifiedImageStage
          items={slot.items}
          activeIndex={clampedIndex}
          onIndexChange={setModalIndex}
          onClose={handleClose}
        />
      ) : (
        <>
          <header className={s.modalHeader} data-testid="unified-preview-header">
            <div className={s.headerMeta}>
              <h2 className={s.headerTitle} id="unified-preview-modal-title">
                {current.title}
              </h2>
            </div>
            <div className={s.headerActions}>
              <Button
                size="sm"
                variant="outline"
                className={s.toolbarControl}
                data-testid="unified-preview-close-btn"
                aria-label="关闭全屏预览"
                onClick={handleClose}
                leadingIcon={<CtrlCloseIcon size={12} aria-hidden="true" />}
              >
                关闭
              </Button>
            </div>
          </header>
          <div className={s.stageBody}>
            <div
              className={s.stageViewport}
              onClick={(event) => {
                if (event.target === event.currentTarget) handleClose();
              }}
            >
              <div className={s.stageStateBox} role="status">
                <span className={s.stageStateTitle}>暂不支持全屏预览此类型</span>
                <span className={s.stageStateDesc}>{current.title}</span>
              </div>
            </div>
          </div>
        </>
      )}
    </div>,
    document.body,
  );
}
