// @vitest-environment jsdom
import { useRef } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_WORKBENCH_PANE_WIDTH,
  DEFAULT_WORKBENCH_SIDEBAR_WIDTH,
  MAX_WORKBENCH_PANE_WIDTH,
  MIN_MAIN_CANVAS_WIDTH,
  MIN_WORKBENCH_PANE_WIDTH,
  WORKBENCH_RAIL_WIDTH,
  WORKBENCH_SIDEBAR_PANE_WIDTH_KEY,
  clampWorkbenchPaneWidth,
  getMaxWorkbenchPaneWidth,
  readStoredWorkbenchPaneWidth,
  resetStoredWorkbenchPaneWidth,
  useSidebarWidth,
} from "./use-sidebar-width";

function SidebarWidthHarness() {
  const {
    paneWidth,
    sidebarWidth,
    maxSidebarWidth,
    resizing,
    onResizeStart,
    onResizeReset,
  } = useSidebarWidth();

  return (
    <div
      data-testid="harness-shell"
      data-pane-width={paneWidth}
      data-sidebar-width={sidebarWidth}
      data-resizing={resizing ? "true" : "false"}
      style={
        {
          "--h-workbench-pane-w": `${paneWidth}px`,
          "--h-workbench-sidebar-w": `${sidebarWidth}px`,
        } as React.CSSProperties
      }
    >
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="调整侧边栏宽度"
        aria-valuemin={MIN_WORKBENCH_PANE_WIDTH + WORKBENCH_RAIL_WIDTH}
        aria-valuemax={maxSidebarWidth}
        aria-valuenow={sidebarWidth}
        data-testid="sidebar-resize-handle"
        onPointerDown={onResizeStart}
        onDoubleClick={onResizeReset}
      />
    </div>
  );
}

function setViewportWidth(width: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: width,
  });
}

function dispatchPointerDown(target: HTMLElement, clientX: number, button = 0) {
  fireEvent(
    target,
    new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button, clientX }),
  );
}

function dispatchPointerEvent(
  type: "pointermove" | "pointerup" | "pointercancel",
  clientX = 0,
) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX });
  window.dispatchEvent(event);
}

function RefDrivenSidebarWidthHarness({ onRender }: { onRender?: () => void }) {
  onRender?.();
  const shellRef = useRef<HTMLDivElement | null>(null);
  const handleRef = useRef<HTMLDivElement | null>(null);
  const {
    paneWidth,
    sidebarWidth,
    maxSidebarWidth,
    resizing,
    onResizeStart,
    onResizeReset,
  } = useSidebarWidth({ shellRef, handleRef });

  return (
    <div
      ref={shellRef}
      data-testid="ref-harness-shell"
      data-pane-width={paneWidth}
      data-sidebar-width={sidebarWidth}
      data-resizing={resizing ? "true" : "false"}
      style={
        {
          "--h-workbench-pane-w": `${paneWidth}px`,
          "--h-workbench-sidebar-w": `${sidebarWidth}px`,
        } as React.CSSProperties
      }
    >
      <div
        ref={handleRef}
        role="separator"
        aria-orientation="vertical"
        aria-label="调整侧边栏宽度"
        aria-valuemin={MIN_WORKBENCH_PANE_WIDTH + WORKBENCH_RAIL_WIDTH}
        aria-valuemax={maxSidebarWidth}
        aria-valuenow={sidebarWidth}
        data-testid="ref-sidebar-resize-handle"
        onPointerDown={onResizeStart}
        onDoubleClick={onResizeReset}
      />
    </div>
  );
}

describe("useSidebarWidth", () => {
  beforeEach(() => {
    window.localStorage.clear();
    setViewportWidth(1440);
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      cb(0);
      return 1;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
  });

  afterEach(() => {
    cleanup();
    resetStoredWorkbenchPaneWidth();
    document.body.style.userSelect = "";
    document.body.style.cursor = "";
    vi.restoreAllMocks();
  });

  it("defaults to 320px pane and 392px total sidebar width", () => {
    expect(DEFAULT_WORKBENCH_PANE_WIDTH).toBe(320);
    expect(DEFAULT_WORKBENCH_SIDEBAR_WIDTH).toBe(392);
    expect(readStoredWorkbenchPaneWidth()).toBe(320);

    render(<SidebarWidthHarness />);

    const shell = screen.getByTestId("harness-shell");
    expect(shell.getAttribute("data-pane-width")).toBe("320");
    expect(shell.getAttribute("data-sidebar-width")).toBe("392");
    expect(document.documentElement.style.getPropertyValue("--h-workbench-pane-w")).toBe("320px");
    expect(document.documentElement.style.getPropertyValue("--h-workbench-sidebar-w")).toBe("392px");
  });

  it("drags to resize, prevents text selection while dragging, and persists on pointerup", () => {
    render(<SidebarWidthHarness />);
    const handle = screen.getByTestId("sidebar-resize-handle");
    const shell = screen.getByTestId("harness-shell");

    dispatchPointerDown(handle, 392);
    expect(shell.getAttribute("data-resizing")).toBe("true");
    expect(document.body.style.userSelect).toBe("none");
    expect(document.body.style.cursor).toBe("col-resize");

    act(() => {
      dispatchPointerEvent("pointermove", 472);
    });
    expect(shell.getAttribute("data-pane-width")).toBe("400");
    expect(shell.getAttribute("data-sidebar-width")).toBe("472");
    expect(document.documentElement.style.getPropertyValue("--h-workbench-pane-w")).toBe("400px");
    expect(document.documentElement.style.getPropertyValue("--h-workbench-sidebar-w")).toBe("472px");

    act(() => {
      dispatchPointerEvent("pointerup", 472);
    });
    expect(shell.getAttribute("data-resizing")).toBe("false");
    expect(document.body.style.userSelect).toBe("");
    expect(document.body.style.cursor).toBe("");
    expect(window.localStorage.getItem(WORKBENCH_SIDEBAR_PANE_WIDTH_KEY)).toBe("400");

    // Persisted value survives remount
    cleanup();
    render(<SidebarWidthHarness />);
    expect(screen.getByTestId("harness-shell").getAttribute("data-sidebar-width")).toBe("472");
  });

  it("clamps pane width within [240px, 460px] and protects 480px main canvas on narrow windows", () => {
    expect(clampWorkbenchPaneWidth(120, 1440)).toBe(MIN_WORKBENCH_PANE_WIDTH);
    expect(clampWorkbenchPaneWidth(620, 1440)).toBe(MAX_WORKBENCH_PANE_WIDTH);
    // 860px viewport => max pane = 860 - 480 - 72 = 308px (total 380px, main 480px)
    expect(getMaxWorkbenchPaneWidth(860)).toBe(860 - MIN_MAIN_CANVAS_WIDTH - WORKBENCH_RAIL_WIDTH);
    expect(clampWorkbenchPaneWidth(420, 860)).toBe(308);

    render(<SidebarWidthHarness />);
    const handle = screen.getByTestId("sidebar-resize-handle");
    const shell = screen.getByTestId("harness-shell");

    // Drag far left -> clamps to 240px pane / 312px total
    dispatchPointerDown(handle, 412);
    act(() => {
      dispatchPointerEvent("pointermove", 100);
      dispatchPointerEvent("pointerup", 100);
    });
    expect(shell.getAttribute("data-pane-width")).toBe("240");
    expect(shell.getAttribute("data-sidebar-width")).toBe("312");
    expect(window.localStorage.getItem(WORKBENCH_SIDEBAR_PANE_WIDTH_KEY)).toBe("240");

    // Drag far right -> clamps to 460px pane / 532px total
    dispatchPointerDown(handle, 312);
    act(() => {
      dispatchPointerEvent("pointermove", 900);
      dispatchPointerEvent("pointerup", 900);
    });
    expect(shell.getAttribute("data-pane-width")).toBe("460");
    expect(shell.getAttribute("data-sidebar-width")).toBe("532");

    // Shrink window to 860px -> automatically clamps displayed width to 308px pane / 380px total
    act(() => {
      setViewportWidth(860);
      window.dispatchEvent(new Event("resize"));
    });
    expect(shell.getAttribute("data-pane-width")).toBe("308");
    expect(shell.getAttribute("data-sidebar-width")).toBe("380");

    // Widen window back to 1440px -> preferred 460px width restores cleanly
    act(() => {
      setViewportWidth(1440);
      window.dispatchEvent(new Event("resize"));
    });
    expect(shell.getAttribute("data-pane-width")).toBe("460");
    expect(shell.getAttribute("data-sidebar-width")).toBe("532");
  });

  it("resets back to default 320px / 392px on double-click and clears localStorage", () => {
    window.localStorage.setItem(WORKBENCH_SIDEBAR_PANE_WIDTH_KEY, "436");
    render(<SidebarWidthHarness />);

    const shell = screen.getByTestId("harness-shell");
    const handle = screen.getByTestId("sidebar-resize-handle");
    expect(shell.getAttribute("data-sidebar-width")).toBe("508");

    fireEvent.doubleClick(handle);

    expect(shell.getAttribute("data-pane-width")).toBe("320");
    expect(shell.getAttribute("data-sidebar-width")).toBe("392");
    expect(window.localStorage.getItem(WORKBENCH_SIDEBAR_PANE_WIDTH_KEY)).toBeNull();
    expect(document.documentElement.style.getPropertyValue("--h-workbench-pane-w")).toBe("320px");
    expect(document.documentElement.style.getPropertyValue("--h-workbench-sidebar-w")).toBe("392px");
  });

  it("ignores corrupted localStorage values and falls back to 320px", () => {
    window.localStorage.setItem(WORKBENCH_SIDEBAR_PANE_WIDTH_KEY, "not-a-number");
    expect(readStoredWorkbenchPaneWidth()).toBe(320);
  });

  it("updates shellRef style and aria-valuenow directly with 0 mid-drag React renders and 0 :root writes/removals", () => {
    const onRender = vi.fn();
    const { unmount } = render(<RefDrivenSidebarWidthHarness onRender={onRender} />);
    const shell = screen.getByTestId("ref-harness-shell");
    const handle = screen.getByTestId("ref-sidebar-resize-handle");

    const rootSetSpy = vi.spyOn(document.documentElement.style, "setProperty");
    const rootRemoveSpy = vi.spyOn(document.documentElement.style, "removeProperty");

    dispatchPointerDown(handle, 392);
    expect(shell.getAttribute("data-resizing")).toBe("true");
    // Reset counters after initial resizing=true render
    onRender.mockClear();
    rootSetSpy.mockClear();
    rootRemoveSpy.mockClear();

    act(() => {
      dispatchPointerEvent("pointermove", 432);
      dispatchPointerEvent("pointermove", 472);
      dispatchPointerEvent("pointermove", 512);
    });

    expect(onRender).toHaveBeenCalledTimes(0);
    expect(rootSetSpy).toHaveBeenCalledTimes(0);
    expect(rootRemoveSpy).toHaveBeenCalledTimes(0);
    expect(shell.style.getPropertyValue("--h-workbench-pane-w")).toBe("440px");
    expect(shell.style.getPropertyValue("--h-workbench-sidebar-w")).toBe("512px");
    expect(handle.getAttribute("aria-valuenow")).toBe("512");
    expect(shell.getAttribute("data-pane-width")).toBe("320");

    // Commits once on pointerup without removing :root vars
    act(() => {
      dispatchPointerEvent("pointerup", 512);
    });
    expect(shell.getAttribute("data-resizing")).toBe("false");
    expect(shell.getAttribute("data-pane-width")).toBe("440");
    expect(shell.getAttribute("data-sidebar-width")).toBe("512");
    expect(window.localStorage.getItem(WORKBENCH_SIDEBAR_PANE_WIDTH_KEY)).toBe("440");
    expect(rootRemoveSpy).toHaveBeenCalledTimes(0);
    expect(document.documentElement.style.getPropertyValue("--h-workbench-pane-w")).toBe("440px");
    expect(document.documentElement.style.getPropertyValue("--h-workbench-sidebar-w")).toBe("512px");

    // Only unmount removes :root CSS variables
    unmount();
    expect(rootRemoveSpy).toHaveBeenCalledWith("--h-workbench-pane-w");
    expect(rootRemoveSpy).toHaveBeenCalledWith("--h-workbench-sidebar-w");
  });

  it("restores shellRef style and aria-valuenow without persisting on pointercancel or window blur", () => {
    render(<RefDrivenSidebarWidthHarness />);
    const shell = screen.getByTestId("ref-harness-shell");
    const handle = screen.getByTestId("ref-sidebar-resize-handle");

    dispatchPointerDown(handle, 392);
    act(() => {
      dispatchPointerEvent("pointermove", 472);
    });
    expect(shell.style.getPropertyValue("--h-workbench-pane-w")).toBe("400px");
    expect(handle.getAttribute("aria-valuenow")).toBe("472");

    act(() => {
      dispatchPointerEvent("pointercancel", 472);
    });
    expect(shell.getAttribute("data-resizing")).toBe("false");
    expect(shell.style.getPropertyValue("--h-workbench-pane-w")).toBe("320px");
    expect(shell.style.getPropertyValue("--h-workbench-sidebar-w")).toBe("392px");
    expect(handle.getAttribute("aria-valuenow")).toBe("392");
    expect(window.localStorage.getItem(WORKBENCH_SIDEBAR_PANE_WIDTH_KEY)).toBeNull();

    // Window blur cancels drag similarly
    dispatchPointerDown(handle, 392);
    act(() => {
      dispatchPointerEvent("pointermove", 452);
    });
    expect(shell.style.getPropertyValue("--h-workbench-pane-w")).toBe("380px");
    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    expect(shell.getAttribute("data-resizing")).toBe("false");
    expect(shell.style.getPropertyValue("--h-workbench-pane-w")).toBe("320px");
    expect(handle.getAttribute("aria-valuenow")).toBe("392");
    expect(window.localStorage.getItem(WORKBENCH_SIDEBAR_PANE_WIDTH_KEY)).toBeNull();
  });
});
