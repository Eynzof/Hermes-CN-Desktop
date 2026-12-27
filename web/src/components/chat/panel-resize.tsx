// 右侧面板（子Agent 监视 / 预览）的左缘拖宽控件。
//
// 交互与视觉对齐预览面板内部的目录/内容竖直分割条（file-preview-tab 的
// splitter）：7px 条 + 圆角 grip、hover 变 accent；这里旋转 90° 做水平
// 拖宽。宽度是会话内状态（useState），与分割条的高度一样不做持久化。
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

import s from "./panel-resize.module.css";

/** 右侧面板拖宽：向左拖增宽（dx 取 startX - clientX），夹在 [min, max]，按 rAF 合帧避免 120Hz+ 指针事件触发全树回流。 */
export function usePanelWidth(defaultWidth: number, min: number, max: number) {
  const [width, setWidth] = useState(defaultWidth);
  const [resizing, setResizing] = useState(false);
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => () => {
    cleanupRef.current?.();
  }, []);

  const onResizeStart = useCallback(
    (event: ReactPointerEvent, startWidthOverride?: number) => {
      event.preventDefault();
      cleanupRef.current?.();
      const startX = event.clientX;
      const startWidth =
        typeof startWidthOverride === "number" && Number.isFinite(startWidthOverride)
          ? Math.max(min, Math.min(startWidthOverride, max))
          : width;
      let pendingWidth = startWidth;
      let rafId = 0;
      setResizing(true);
      if (startWidth !== width) {
        setWidth(startWidth);
      }

      const commit = () => {
        rafId = 0;
        setWidth((prev) => (prev === pendingWidth ? prev : pendingWidth));
      };

      const onMove = (move: globalThis.PointerEvent) => {
        pendingWidth = Math.max(min, Math.min(startWidth + (startX - move.clientX), max));
        if (typeof window.requestAnimationFrame !== "function") {
          commit();
          return;
        }
        if (!rafId) {
          rafId = window.requestAnimationFrame(commit);
        }
      };

      const finish = (flush: boolean, resetState = true) => {
        if (rafId) {
          window.cancelAnimationFrame(rafId);
          rafId = 0;
        }
        if (flush) commit();
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
        window.removeEventListener("blur", onCancel);
        cleanupRef.current = null;
        if (resetState) setResizing(false);
      };
      const onUp = () => finish(true);
      const onCancel = () => finish(false);

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
      window.addEventListener("blur", onCancel);
      cleanupRef.current = () => finish(false, false);
    },
    [max, min, width],
  );
  return { width, resizing, onResizeStart };
}

/** 面板左缘的隐形拖宽热区；宿主需 position: relative，热区居中跨左缘分隔线，仅在悬停或拖拽时轻柔高亮。 */
export function PanelResizeHandle({
  ariaLabel,
  resizing = false,
  onPointerDown,
}: {
  ariaLabel: string;
  resizing?: boolean;
  onPointerDown: (event: ReactPointerEvent) => void;
}) {
  return (
    <div
      className={s.handle}
      role="separator"
      aria-orientation="vertical"
      aria-label={ariaLabel}
      data-resizing={resizing ? "true" : undefined}
      onPointerDown={onPointerDown}
    />
  );
}
