import { useRef, type KeyboardEvent, type PointerEvent, type RefObject } from "react";
import { clampPanelWidth, type PanelWidthLimits } from "./shell-state";
import s from "./app-shell.module.css";

interface ResizeHandleProps {
  /** 壳层根元素：拖动过程中直接改它的 CSS 变量，松手才写回状态，拖动时不重渲染。 */
  shellRef: RefObject<HTMLElement | null>;
  /** 拖动条贴在哪条边：左侧栏贴右边，右侧面板贴左边（往左拖变宽）。 */
  edge: "left" | "right";
  /** 拖动时改的 CSS 变量，例如 --shell-sidebar-w。 */
  cssVar: string;
  limits: PanelWidthLimits;
  width: number;
  label: string;
  controls: string;
  onCommit: (width: number) => void;
}

/** 面板边缘的拖动条。双击恢复默认宽度；聚焦后可用方向键、Home、End 调整。 */
export function ResizeHandle({ shellRef, edge, cssVar, limits, width, label, controls, onCommit }: ResizeHandleProps) {
  const drag = useRef<{ startX: number; startWidth: number; current: number } | null>(null);
  // 贴右边（左侧栏）时往右拖变宽；贴左边（右侧面板）时往左拖变宽。
  const grow = edge === "right" ? 1 : -1;

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { startX: event.clientX, startWidth: width, current: width };
    shellRef.current?.setAttribute("data-resizing", "true");
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const state = drag.current;
    if (!state) return;
    const next = clampPanelWidth(state.startWidth + grow * (event.clientX - state.startX), limits);
    if (next === state.current) return;
    state.current = next;
    shellRef.current?.style.setProperty(cssVar, `${next}px`);
  };

  const finish = (event: PointerEvent<HTMLDivElement>) => {
    const state = drag.current;
    if (!state) return;
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    shellRef.current?.removeAttribute("data-resizing");
    onCommit(state.current);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // 方向键按「变宽 / 变窄」理解：朝面板外侧是变宽。
    const wider = edge === "right" ? "ArrowRight" : "ArrowLeft";
    const narrower = edge === "right" ? "ArrowLeft" : "ArrowRight";
    const next =
      event.key === wider
        ? width + limits.step
        : event.key === narrower
          ? width - limits.step
          : event.key === "Home"
            ? limits.min
            : event.key === "End"
              ? limits.max
              : null;
    if (next === null) return;
    event.preventDefault();
    onCommit(clampPanelWidth(next, limits));
  };

  return (
    <div
      className={s.resizeHandle}
      data-edge={edge}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-controls={controls}
      aria-valuemin={limits.min}
      aria-valuemax={limits.max}
      aria-valuenow={width}
      tabIndex={0}
      title="拖动调整宽度，双击恢复默认"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finish}
      onPointerCancel={finish}
      onDoubleClick={() => onCommit(limits.fallback)}
      onKeyDown={onKeyDown}
    />
  );
}
