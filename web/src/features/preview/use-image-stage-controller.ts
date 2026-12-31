import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from "react";
import { useSetAtom, useStore } from "jotai";
import { isPrimaryPlatformMod } from "@/lib/shortcut-keys";
import { zoomKey } from "@/lib/keymap";
import { hasBlockingOverlay, registerGlobalShortcut } from "@/lib/shortcut-registry";
import { readAttachmentDataUrl } from "@/lib/transport";
import {
  buildCopySourceForPreviewItem,
  hasActiveTextSelection,
  isEditableEventTarget,
  useOriginalImageCopy,
  usePreviewImageSave,
} from "./image-actions";
import {
  clampGalleryIndex,
  isSafeRasterImageDataUrl,
  resolvePreviewImageSrc,
  type PreviewItem,
} from "./model";
import { getPreviewSnapshot, savePreviewSnapshotAtom } from "./stores/preview-snapshots";

export const IMAGE_MIN_ZOOM = 0.25;
export const IMAGE_MAX_ZOOM = 5;
const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4, 5] as const;
const SHORTCUT_COPY_DEDUPE_MS = 400;
const DRAG_CLICK_THRESHOLD_PX = 3;
const MODAL_OVERLAY_SELECTOR = '[data-testid="unified-preview-modal"]';

export interface ImageTransformState {
  zoom: number;
  panX: number;
  panY: number;
  fitMode: "fit" | "actual" | "custom";
}

interface BoundTransformState extends ImageTransformState {
  itemId: string;
}

const DEFAULT_TRANSFORM: ImageTransformState = { zoom: 1, panX: 0, panY: 0, fitMode: "fit" };

function clampZoom(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.max(IMAGE_MIN_ZOOM, Math.min(IMAGE_MAX_ZOOM, Math.round(value * 100) / 100));
}

function stepZoom(current: number, direction: 1 | -1): number {
  if (direction > 0) return ZOOM_STEPS.find((step) => step > current + 0.001) ?? IMAGE_MAX_ZOOM;
  for (let i = ZOOM_STEPS.length - 1; i >= 0; i -= 1) {
    if (ZOOM_STEPS[i]! < current - 0.001) return ZOOM_STEPS[i]!;
  }
  return IMAGE_MIN_ZOOM;
}

function applyZoomKeepingPan(prev: ImageTransformState, nextZoom: number): ImageTransformState {
  const clamped = clampZoom(nextZoom);
  return {
    zoom: clamped,
    panX: clamped <= 1 ? 0 : prev.panX,
    panY: clamped <= 1 ? 0 : prev.panY,
    fitMode: Math.abs(clamped - 1) < 0.01 ? "fit" : "custom",
  };
}

export function useImageStageController(input: {
  items: readonly PreviewItem[];
  activeIndex: number;
  onIndexChange: (nextIndex: number) => void;
}) {
  const { items, activeIndex, onIndexChange } = input;
  const store = useStore();
  const saveSnapshot = useSetAtom(savePreviewSnapshotAtom);
  const clampedIndex = clampGalleryIndex(activeIndex, items.length);
  const current = items[clampedIndex]!;
  const hasMultiple = items.length > 1;

  const [resolvedMap, setResolvedMap] = useState<Record<string, { src?: string; failed?: boolean }>>({});
  const [brokenSrc, setBrokenSrc] = useState<string | null>(null);
  const [panning, setPanning] = useState(false);

  const [boundTransform, setBoundTransform] = useState<BoundTransformState>(() => ({
    itemId: current.id,
    ...(getPreviewSnapshot(current.id, store)?.image ?? DEFAULT_TRANSFORM),
  }));

  // Derive current item's transform synchronously during render (zero 1-frame stale flash).
  const transform: ImageTransformState =
    boundTransform.itemId === current.id
      ? boundTransform
      : (getPreviewSnapshot(current.id, store)?.image ?? DEFAULT_TRANSFORM);
  const transformRef = useRef<ImageTransformState>(transform);
  transformRef.current = transform;

  const lastItemIdRef = useRef(current.id);
  const panOriginRef = useRef<{ pointerId: number; startX: number; startY: number; baseX: number; baseY: number } | null>(null);
  const didPanDragRef = useRef(false);
  const activePointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchStartRef = useRef<{ dist: number; zoom: number } | null>(null);
  const lastShortcutCopyRef = useRef<{ id: string; at: number }>({ id: "", at: 0 });
  const thumbRefs = useRef<Array<HTMLButtonElement | null>>([]);

  // Reset transient gestures cleanly when switching items without polluting snapshots.
  useEffect(() => {
    if (lastItemIdRef.current === current.id) return;
    lastItemIdRef.current = current.id;
    setBrokenSrc(null);
    setPanning(false);
    panOriginRef.current = null;
    didPanDragRef.current = false;
    activePointersRef.current.clear();
    pinchStartRef.current = null;
    setBoundTransform({
      itemId: current.id,
      ...(getPreviewSnapshot(current.id, store)?.image ?? DEFAULT_TRANSFORM),
    });
  }, [current.id, store]);

  const commitTransform = useCallback(
    (updater: (prev: ImageTransformState) => ImageTransformState) => {
      const targetId = current.id;
      const base =
        boundTransform.itemId === targetId
          ? transformRef.current
          : (getPreviewSnapshot(targetId, store)?.image ?? DEFAULT_TRANSFORM);
      const next = updater(base);
      transformRef.current = next;
      setBoundTransform({ itemId: targetId, ...next });
      saveSnapshot({ id: targetId, patch: { image: next } });
    },
    [boundTransform.itemId, current.id, saveSnapshot, store],
  );

  useEffect(() => {
    if (!hasMultiple) return;
    try {
      thumbRefs.current[clampedIndex]?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    } catch {
      // Ignore jsdom scrollIntoView limitations.
    }
  }, [clampedIndex, hasMultiple]);

  const directSrc = resolvePreviewImageSrc(current);
  const asyncEntry = resolvedMap[current.id];
  const currentSrc = directSrc || asyncEntry?.src;
  const needsAttachmentResolve =
    !directSrc && current.source.kind === "composer" && Boolean(current.source.path);
  const isResolvingAttachment = needsAttachmentResolve && !asyncEntry;
  const isBroken = Boolean(
    (needsAttachmentResolve && asyncEntry?.failed) ||
      (currentSrc && brokenSrc === currentSrc) ||
      (!needsAttachmentResolve && !currentSrc),
  );

  useEffect(() => {
    if (!needsAttachmentResolve || asyncEntry || current.source.kind !== "composer" || !current.source.path) {
      return;
    }
    let active = true;
    const targetId = current.id;
    void readAttachmentDataUrl(current.source.path)
      .then((dataUrl) => {
        if (!active) return;
        setResolvedMap((prev) => ({
          ...prev,
          [targetId]: isSafeRasterImageDataUrl(dataUrl) ? { src: dataUrl } : { failed: true },
        }));
      })
      .catch(() => {
        if (active) setResolvedMap((prev) => ({ ...prev, [targetId]: { failed: true } }));
      });
    return () => {
      active = false;
    };
  }, [asyncEntry, current.id, current.source, needsAttachmentResolve]);

  // Preload only adjacent ±1 gallery items
  useEffect(() => {
    if (!hasMultiple) return;
    const len = items.length;
    const neighborIndices = Array.from(
      new Set([(clampedIndex - 1 + len) % len, (clampedIndex + 1) % len]),
    ).filter((idx) => idx !== clampedIndex);

    let active = true;
    const preloadedImages: HTMLImageElement[] = [];
    for (const idx of neighborIndices) {
      const neighbor = items[idx];
      if (!neighbor) continue;
      const src = resolvePreviewImageSrc(neighbor) || resolvedMap[neighbor.id]?.src;
      if (src && typeof Image === "function") {
        const img = new Image();
        img.src = src;
        preloadedImages.push(img);
      } else if (!src && !resolvedMap[neighbor.id] && neighbor.source.kind === "composer" && neighbor.source.path) {
        const neighborId = neighbor.id;
        void readAttachmentDataUrl(neighbor.source.path)
          .then((dataUrl) => {
            if (!active || !isSafeRasterImageDataUrl(dataUrl)) return;
            setResolvedMap((prev) => (prev[neighborId] ? prev : { ...prev, [neighborId]: { src: dataUrl } }));
          })
          .catch(() => {});
      }
    }
    return () => {
      active = false;
      preloadedImages.length = 0;
    };
  }, [clampedIndex, hasMultiple, items, resolvedMap]);

  const buildCopySource = useCallback(
    (imgElement: HTMLImageElement | null) => buildCopySourceForPreviewItem(current, currentSrc, imgElement),
    [current, currentSrc],
  );
  const imageCopy = useOriginalImageCopy({ src: currentSrc, profile: current.ownerProfile, buildSource: buildCopySource });
  const { saveState, saveError, handleSaveAs } = usePreviewImageSave({ item: current, resolvedSrc: currentSrc, imgRef: imageCopy.imgRef });

  const handleZoomIn = useCallback(() => {
    commitTransform((prev) => ({ ...prev, zoom: stepZoom(prev.zoom, 1), fitMode: "custom" }));
  }, [commitTransform]);
  const handleZoomOut = useCallback(() => {
    commitTransform((prev) => applyZoomKeepingPan(prev, stepZoom(prev.zoom, -1)));
  }, [commitTransform]);
  const handleResetZoom = useCallback(() => commitTransform(() => DEFAULT_TRANSFORM), [commitTransform]);
  const handleDoubleClickImage = useCallback(() => {
    commitTransform((prev) => {
      const atDefault = Math.abs(prev.zoom - 1) < 0.01 && prev.panX === 0 && prev.panY === 0 && prev.fitMode === "fit";
      return atDefault ? { zoom: 2, panX: 0, panY: 0, fitMode: "actual" } : DEFAULT_TRANSFORM;
    });
  }, [commitTransform]);

  const handleWheel = useCallback((event: ReactWheelEvent<HTMLDivElement>) => {
    if (event.deltaY === 0) return;
    event.preventDefault();
    const factor = event.ctrlKey || event.metaKey
      ? Math.exp(-event.deltaY * 0.01)
      : event.deltaY < 0 ? 1.15 : 1 / 1.15;
    commitTransform((prev) => applyZoomKeepingPan(prev, prev.zoom * factor));
  }, [commitTransform]);

  const handlePointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.pointerType === "mouse") return;
    if (!Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return;
    const pointerId = Number.isFinite(event.pointerId) ? event.pointerId : 0;
    didPanDragRef.current = false;
    activePointersRef.current.set(pointerId, { x: event.clientX, y: event.clientY });

    const cur = transformRef.current;
    if (activePointersRef.current.size === 2) {
      const [p1, p2] = Array.from(activePointersRef.current.values());
      pinchStartRef.current = { dist: Math.hypot(p2!.x - p1!.x, p2!.y - p1!.y) || 1, zoom: cur.zoom };
      didPanDragRef.current = true;
      panOriginRef.current = null;
      setPanning(false);
      return;
    }

    if (cur.zoom <= 1) return;
    if (event.target instanceof Element && event.target.closest("button")) return;
    panOriginRef.current = {
      pointerId, startX: event.clientX, startY: event.clientY, baseX: cur.panX, baseY: cur.panY,
    };
    setPanning(true);
    try {
      event.currentTarget.setPointerCapture(pointerId);
    } catch {
      // Ignore unsupported pointer capture.
    }
  }, []);

  const handlePointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (!Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return;
    const pointerId = Number.isFinite(event.pointerId) ? event.pointerId : 0;
    if (activePointersRef.current.has(pointerId)) {
      activePointersRef.current.set(pointerId, { x: event.clientX, y: event.clientY });
    }
    if (activePointersRef.current.size === 2 && pinchStartRef.current) {
      const [p1, p2] = Array.from(activePointersRef.current.values());
      const nextDist = Math.hypot(p2!.x - p1!.x, p2!.y - p1!.y);
      didPanDragRef.current = true;
      commitTransform((prev) => applyZoomKeepingPan(prev, pinchStartRef.current!.zoom * (nextDist / pinchStartRef.current!.dist)));
      return;
    }
    const origin = panOriginRef.current;
    if (!origin || origin.pointerId !== pointerId) return;
    const dx = event.clientX - origin.startX;
    const dy = event.clientY - origin.startY;
    if (Math.hypot(dx, dy) > DRAG_CLICK_THRESHOLD_PX) didPanDragRef.current = true;
    commitTransform((prev) => ({ ...prev, panX: origin.baseX + dx, panY: origin.baseY + dy }));
  }, [commitTransform]);

  const handlePointerUpOrCancel = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const pointerId = Number.isFinite(event.pointerId) ? event.pointerId : 0;
    activePointersRef.current.delete(pointerId);
    if (activePointersRef.current.size < 2) pinchStartRef.current = null;
    if (panOriginRef.current?.pointerId === pointerId) {
      panOriginRef.current = null;
      setPanning(false);
    }
  }, []);

  const handleStageClick = useCallback((event: ReactMouseEvent<HTMLDivElement>, onClose: () => void) => {
    if (didPanDragRef.current) {
      didPanDragRef.current = false;
      return;
    }
    if (event.target === event.currentTarget && !panning) onClose();
  }, [panning]);

  const triggerShortcutCopy = useCallback((event: Event) => {
    if (!currentSrc || event.defaultPrevented || isEditableEventTarget(event.target) || hasActiveTextSelection()) {
      return;
    }
    event.preventDefault();
    const now = Date.now();
    const prev = lastShortcutCopyRef.current;
    if (prev.id === current.id && now - prev.at < SHORTCUT_COPY_DEDUPE_MS) return;
    lastShortcutCopyRef.current = { id: current.id, at: now };
    void imageCopy.copy();
  }, [current.id, currentSrc, imageCopy]);

  // Capture phase at priority 70 (> interface-scale 20, < menus 90) so Cmd/Ctrl +/-/0 zooms the preview image.
  useEffect(() => {
    const unbindKeys = registerGlobalShortcut({
      id: "preview.image.controls",
      priority: 70,
      capture: true,
      allowInEditable: false,
      handler: (event) => {
        if (hasBlockingOverlay(MODAL_OVERLAY_SELECTOR)) return false;
        const bare = !event.metaKey && !event.ctrlKey && !event.altKey;
        if (bare && !event.shiftKey && hasMultiple && event.key === "ArrowLeft") {
          event.preventDefault();
          onIndexChange((clampedIndex - 1 + items.length) % items.length);
          return true;
        }
        if (bare && !event.shiftKey && hasMultiple && event.key === "ArrowRight") {
          event.preventDefault();
          onIndexChange((clampedIndex + 1) % items.length);
          return true;
        }
        const zKey = zoomKey(event);
        const modOrBare = bare || (isPrimaryPlatformMod(event) && !event.altKey);
        if (modOrBare && (zKey === "+" || (zKey === "=" && !event.shiftKey))) {
          event.preventDefault();
          event.stopPropagation();
          handleZoomIn();
          return true;
        }
        if (modOrBare && zKey === "-") {
          event.preventDefault();
          event.stopPropagation();
          handleZoomOut();
          return true;
        }
        if (modOrBare && zKey === "0") {
          event.preventDefault();
          event.stopPropagation();
          handleResetZoom();
          return true;
        }
        if (isPrimaryPlatformMod(event) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "c") {
          triggerShortcutCopy(event);
          return event.defaultPrevented;
        }
        return false;
      },
    });
    const onCopy = (event: ClipboardEvent) => {
      if (!hasBlockingOverlay(MODAL_OVERLAY_SELECTOR)) triggerShortcutCopy(event);
    };
    window.addEventListener("copy", onCopy);
    return () => {
      unbindKeys();
      window.removeEventListener("copy", onCopy);
    };
  }, [clampedIndex, handleResetZoom, handleZoomIn, handleZoomOut, hasMultiple, items.length, onIndexChange, triggerShortcutCopy]);

  return {
    clampedIndex, current, hasMultiple, resolvedMap, currentSrc,
    needsAttachmentResolve, isResolvingAttachment, isBroken, setBrokenSrc,
    saveState, saveError, panning, transform, thumbRefs, imageCopy,
    handleZoomIn, handleZoomOut, handleResetZoom, handleDoubleClickImage,
    handleWheel, handlePointerDown, handlePointerMove, handlePointerUpOrCancel,
    handleStageClick, handleSaveAs,
  };
}
