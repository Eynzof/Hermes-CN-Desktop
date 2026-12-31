import { isImeComposingKeyboardEvent } from "@/lib/shortcut-keys";
// 看板里的拖动（卡片换列、固定看板标签排序）用指针事件，不用 HTML5 拖放。
//
// Windows 上 Tauri 用自己的拖放处理替换了 WebView2 的（主窗口没有关掉它，聊天和群聊
// 输入框靠它拿到拖入文件的本机路径）。它只认文件，页面内的 HTML5 拖动一律被判成
// “不允许放下”，卡片拖不动（tauri `disable_drag_drop_handler` 的文档写明了这一点）。
// 指针事件不经过系统拖放，三个平台、浏览器伴侣里都一样；文件拖入仍走 Tauri。
//
// 用法：元素上挂 onPointerDown 和 onClickCapture。按下后移动超过阈值才算拖动，
// 之前抬起照常当点击；拖动结束后紧跟的那次 click 会被吞掉，不会误开详情。
// 放到哪里由调用方用 targetAt() 按坐标找（带某个 data- 属性的最近祖先）。

import { useCallback, useEffect, useRef, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";

export interface DragPoint {
  x: number;
  y: number;
}

export interface PointerDragHandlers {
  /** 移动超过阈值，拖动开始。 */
  onStart(point: DragPoint): void;
  /** 拖动中指针移动。 */
  onMove(point: DragPoint): void;
  /** 在 point 处松开。 */
  onDrop(point: DragPoint): void;
  /** 取消（Esc、指针被系统收回、组件卸载）。 */
  onCancel(): void;
}

/** 移动多少像素才算拖动：再小就和点击分不开。 */
export const DRAG_THRESHOLD_PX = 4;

export interface CachedTargetRect {
  value: string;
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** 坐标处带 `attr` 属性的最近元素（拖动时的影子元素要设 pointer-events: none）。 */
export function targetAt(point: DragPoint, attr: string): HTMLElement | null {
  if (typeof document === "undefined" || typeof document.elementFromPoint !== "function") return null;
  const hit = document.elementFromPoint(point.x, point.y);
  return hit instanceof Element ? hit.closest<HTMLElement>(`[${attr}]`) : null;
}

/** 一次快照所有 `[attr]` 元素的矩形范围，拖动期间用纯坐标比较替代每帧 `elementFromPoint` 命中测试。 */
export function snapshotTargetRects(attr: string): CachedTargetRect[] {
  if (typeof document === "undefined") return [];
  const rects: CachedTargetRect[] = [];
  const nodes = document.querySelectorAll<HTMLElement>(`[${attr}]`);
  nodes.forEach((node) => {
    const value = node.getAttribute(attr);
    if (!value) return;
    const rect = node.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    rects.push({ value, left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom });
  });
  return rects;
}

export function hitCachedTarget(rects: readonly CachedTargetRect[], point: DragPoint): string | null {
  for (const rect of rects) {
    if (point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom) {
      return rect.value;
    }
  }
  return null;
}

export function usePointerDrag(handlers: PointerDragHandlers) {
  const latest = useRef(handlers);
  latest.current = handlers;
  const cleanup = useRef<(() => void) | null>(null);
  const suppressClick = useRef(false);

  useEffect(
    () => () => {
      cleanup.current?.();
    },
    [],
  );

  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    // 只认主键；Ctrl / ⌘ 点击是多选，右键是菜单。
    if (event.button !== 0 || !event.isPrimary || event.ctrlKey || event.metaKey) return;
    cleanup.current?.();
    const start = { x: event.clientX, y: event.clientY };
    const pointerId = event.pointerId;
    let dragging = false;
    let moveRaf = 0;
    let pendingPoint: DragPoint | null = null;

    const flushMove = () => {
      moveRaf = 0;
      if (!dragging || !pendingPoint) return;
      const p = pendingPoint;
      pendingPoint = null;
      latest.current.onMove(p);
    };

    const finish = () => {
      if (moveRaf && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(moveRaf);
      }
      moveRaf = 0;
      pendingPoint = null;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", key, true);
      document.body.removeAttribute("data-kanban-dragging");
      cleanup.current = null;
    };
    const point = (e: PointerEvent): DragPoint => ({ x: e.clientX, y: e.clientY });
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      const p = point(e);
      if (!dragging) {
        if (Math.hypot(p.x - start.x, p.y - start.y) < DRAG_THRESHOLD_PX) return;
        dragging = true;
        // 拖动时不选中文字。
        document.body.setAttribute("data-kanban-dragging", "");
        window.getSelection?.()?.removeAllRanges();
        latest.current.onStart(p);
      }
      e.preventDefault();
      if (typeof requestAnimationFrame !== "function") {
        latest.current.onMove(p);
        return;
      }
      pendingPoint = p;
      if (!moveRaf) {
        moveRaf = requestAnimationFrame(flushMove);
      }
    };
    const up = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      finish();
      if (dragging) {
        suppressClick.current = true;
        // 没有 click 跟上来（松开在别的元素上）时，下一轮事件循环清掉，别吞掉之后真正的点击。
        setTimeout(() => {
          suppressClick.current = false;
        }, 0);
        latest.current.onDrop(point(e));
      }
    };
    const cancel = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      finish();
      if (dragging) latest.current.onCancel();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !dragging || isImeComposingKeyboardEvent(e)) return;
      e.preventDefault();
      e.stopPropagation();
      finish();
      latest.current.onCancel();
    };

    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key, true);
    cleanup.current = () => {
      const wasDragging = dragging;
      finish();
      if (wasDragging) latest.current.onCancel();
    };
  }, []);

  const onClickCapture = useCallback((event: ReactMouseEvent<HTMLElement>) => {
    if (!suppressClick.current) return;
    suppressClick.current = false;
    event.preventDefault();
    event.stopPropagation();
  }, []);

  return { onClickCapture, onPointerDown };
}

/**
 * 拖到横向滚动容器左右边缘时自动滚动（HTML5 拖放由浏览器代劳，指针拖动要自己做）。
 * update() 记下最新指针位置；滚动了就回调 onScrolled，好按新位置重新找放下目标。
 */
export function edgeAutoScroll(
  container: () => HTMLElement | null,
  onScrolled: (point: DragPoint) => void,
  { edge = 48, step = 12 }: { edge?: number; step?: number } = {},
) {
  let point: DragPoint | null = null;
  let frame = 0;
  const raf = typeof requestAnimationFrame === "function" ? requestAnimationFrame : null;
  const tick = () => {
    const el = container();
    if (el && point) {
      const rect = el.getBoundingClientRect();
      const dx = point.x < rect.left + edge ? -step : point.x > rect.right - edge ? step : 0;
      if (dx) {
        const before = el.scrollLeft;
        el.scrollLeft = before + dx;
        if (el.scrollLeft !== before) onScrolled(point);
      }
    }
    frame = raf ? raf(tick) : 0;
  };
  return {
    update(next: DragPoint) {
      point = next;
      if (!frame && raf) frame = raf(tick);
    },
    stop() {
      point = null;
      if (frame && typeof cancelAnimationFrame === "function") cancelAnimationFrame(frame);
      frame = 0;
    },
  };
}
