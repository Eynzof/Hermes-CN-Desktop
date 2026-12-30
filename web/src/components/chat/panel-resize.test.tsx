// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_MIN_PANEL_WIDTH,
  PanelResizeHandle,
  PREVIEW_RAIL_WIDTH_STORAGE_KEY,
  usePanelWidth,
} from "./panel-resize";

afterEach(() => {
  cleanup();
  window.localStorage.removeItem(PREVIEW_RAIL_WIDTH_STORAGE_KEY);
  window.localStorage.removeItem("test:panel:width");
});

function ResizeHarness({
  defaultWidth = 480,
  min = DEFAULT_MIN_PANEL_WIDTH,
  max = 840,
  storageKey = PREVIEW_RAIL_WIDTH_STORAGE_KEY,
}: {
  defaultWidth?: number;
  min?: number;
  max?: number;
  storageKey?: string;
}) {
  const { width, preferredWidth, resizing, onResizeStart } = usePanelWidth(defaultWidth, min, max, {
    storageKey,
  });
  return (
    <div
      data-testid="panel-box"
      data-width={width}
      data-preferred-width={preferredWidth === null ? "null" : String(preferredWidth)}
      data-resizing={resizing ? "true" : undefined}
    >
      <PanelResizeHandle
        ariaLabel="调整面板宽度"
        resizing={resizing}
        onPointerDown={onResizeStart}
      />
    </div>
  );
}

function dispatchPointer(target: Element | Window, type: string, clientX: number) {
  fireEvent(target, new MouseEvent(type, { bubbles: true, cancelable: true, clientX }));
}

describe("usePanelWidth 320px floor & localStorage persistence", () => {
  it("enforces 320px minimum width floor and persists dragged width to localStorage", () => {
    expect(DEFAULT_MIN_PANEL_WIDTH).toBe(320);

    const first = render(<ResizeHarness />);
    const box = screen.getByTestId("panel-box");
    const handle = screen.getByRole("separator", { name: "调整面板宽度" });
    expect(box.getAttribute("data-width")).toBe("480");

    // Drag right by 300px (narrower by 300px -> would be 180px) -> clamps at 320px floor
    dispatchPointer(handle, "pointerdown", 500);
    dispatchPointer(window, "pointermove", 800);
    dispatchPointer(window, "pointerup", 800);
    expect(box.getAttribute("data-width")).toBe("320");
    expect(window.localStorage.getItem(PREVIEW_RAIL_WIDTH_STORAGE_KEY)).toBe("320");

    // Drag left by 200px (wider -> 520px) -> persisted
    dispatchPointer(handle, "pointerdown", 600);
    dispatchPointer(window, "pointermove", 400);
    dispatchPointer(window, "pointerup", 400);
    expect(box.getAttribute("data-width")).toBe("520");
    expect(window.localStorage.getItem(PREVIEW_RAIL_WIDTH_STORAGE_KEY)).toBe("520");
    first.unmount();

    // Remounting restores persisted width
    render(<ResizeHarness />);
    expect(screen.getByTestId("panel-box").getAttribute("data-width")).toBe("520");
  });

  it("clamps stale out-of-range localStorage values into [min, max]", () => {
    window.localStorage.setItem("test:panel:width", "120");
    render(<ResizeHarness storageKey="test:panel:width" />);
    expect(screen.getByTestId("panel-box").getAttribute("data-width")).toBe("320");
  });

  it("P2-2: accidental click without dragging does NOT persist width or lock dynamic default", () => {
    render(<ResizeHarness storageKey="test:panel:width" />);
    const box = screen.getByTestId("panel-box");
    const handle = screen.getByRole("separator", { name: "调整面板宽度" });

    expect(box.getAttribute("data-preferred-width")).toBe("null");
    expect(window.localStorage.getItem("test:panel:width")).toBeNull();

    // Pointerdown followed immediately by pointerup with zero pointermove
    dispatchPointer(handle, "pointerdown", 500);
    dispatchPointer(window, "pointerup", 500);

    expect(box.getAttribute("data-preferred-width")).toBe("null");
    expect(window.localStorage.getItem("test:panel:width")).toBeNull();

    // Pointerdown + zero-delta pointermove jitter + pointerup still must NOT lock width
    dispatchPointer(handle, "pointerdown", 500);
    dispatchPointer(window, "pointermove", 500);
    dispatchPointer(window, "pointerup", 500);

    expect(box.getAttribute("data-preferred-width")).toBe("null");
    expect(window.localStorage.getItem("test:panel:width")).toBeNull();
  });
});
