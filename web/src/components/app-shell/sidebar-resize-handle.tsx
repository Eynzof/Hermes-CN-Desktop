import { useRef, type KeyboardEvent, type PointerEvent, type RefObject } from "react";
import {
  SIDEBAR_WIDTH_DEFAULT,
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_MIN,
  SIDEBAR_WIDTH_STEP,
  clampSidebarWidth,
} from "./shell-state";
import s from "./app-shell.module.css";

interface SidebarResizeHandleProps {
  /** 壳层根元素：拖动过程中直接改它的 --shell-sidebar-w，松手才写回状态。 */
  shellRef: RefObject<HTMLElement | null>;
  width: number;
  onCommit: (width: number) => void;
}

/** 侧栏右边缘的拖动条。双击恢复默认宽度；聚焦后可用方向键、Home、End 调整。 */
export function SidebarResizeHandle({ shellRef, width, onCommit }: SidebarResizeHandleProps) {
  const drag = useRef<{ startX: number; startWidth: number; current: number } | null>(null);

  const preview = (next: number) => {
    const shell = shellRef.current;
    if (shell) shell.style.setProperty("--shell-sidebar-w", `${next}px`);
  };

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
    const next = clampSidebarWidth(state.startWidth + event.clientX - state.startX);
    if (next === state.current) return;
    state.current = next;
    preview(next);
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
    const next =
      event.key === "ArrowLeft"
        ? width - SIDEBAR_WIDTH_STEP
        : event.key === "ArrowRight"
          ? width + SIDEBAR_WIDTH_STEP
          : event.key === "Home"
            ? SIDEBAR_WIDTH_MIN
            : event.key === "End"
              ? SIDEBAR_WIDTH_MAX
              : null;
    if (next === null) return;
    event.preventDefault();
    onCommit(clampSidebarWidth(next));
  };

  return (
    <div
      className={s.resizeHandle}
      role="separator"
      aria-orientation="vertical"
      aria-label="调整侧栏宽度"
      aria-controls="app-sidebar"
      aria-valuemin={SIDEBAR_WIDTH_MIN}
      aria-valuemax={SIDEBAR_WIDTH_MAX}
      aria-valuenow={width}
      tabIndex={0}
      title="拖动调整宽度，双击恢复默认"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finish}
      onPointerCancel={finish}
      onDoubleClick={() => onCommit(SIDEBAR_WIDTH_DEFAULT)}
      onKeyDown={onKeyDown}
    />
  );
}
