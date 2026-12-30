// @vitest-environment jsdom
import { createElement, StrictMode, useRef } from "react";
import { createStore, Provider as JotaiProvider } from "jotai";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { terminalDockModeAtom } from "@/stores/terminal";
import {
  computeOverlayHeaderRightInset,
  computeSplitDefaultWidth,
  MIN_CHAT_COLUMN_WIDTH,
  OVERLAY_HEADER_EXPOSED_MIN_WIDTH,
  resolveRightPanelLayout,
  RIGHT_PANEL_MAX_WIDTH,
  RIGHT_PANEL_MIN_WIDTH,
  RIGHT_PANEL_OVERLAY_MAX_WIDTH,
  RIGHT_PANEL_SPLIT_THRESHOLD,
  useMergedRightOverlay,
  useRightPanelLayout,
} from "./use-right-panel-layout";

let resizeObservers: Array<{ cb: ResizeObserverCallback; targets: Set<Element> }> = [];

class MockResizeObserver {
  private entry: { cb: ResizeObserverCallback; targets: Set<Element> };
  constructor(cb: ResizeObserverCallback) {
    this.entry = { cb, targets: new Set() };
    resizeObservers.push(this.entry);
  }
  observe(target: Element) {
    this.entry.targets.add(target);
  }
  unobserve(target: Element) {
    this.entry.targets.delete(target);
  }
  disconnect() {
    this.entry.targets.clear();
  }
}

function triggerResizeObservers() {
  for (const entry of resizeObservers) {
    if (entry.targets.size > 0) {
      entry.cb([], {} as ResizeObserver);
    }
  }
}

beforeEach(() => {
  resizeObservers = [];
  window.localStorage.clear();
  vi.stubGlobal("ResizeObserver", MockResizeObserver);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("resolveRightPanelLayout (Monoid 721px Split/Overlay alignment)", () => {
  it("exports exact Monoid constants", () => {
    expect(MIN_CHAT_COLUMN_WIDTH).toBe(360);
    expect(RIGHT_PANEL_SPLIT_THRESHOLD).toBe(721);
    expect(RIGHT_PANEL_OVERLAY_MAX_WIDTH).toBe(460);
    expect(RIGHT_PANEL_MIN_WIDTH).toBe(320);
    expect(RIGHT_PANEL_MAX_WIDTH).toBe(920);
    expect(OVERLAY_HEADER_EXPOSED_MIN_WIDTH).toBe(220);
  });

  it("computes Monoid dynamic Split default widths (38% normal / 48% artifacts) while strictly preserving >= 360px chat floor", () => {
    // 1120x760 with 392px sidebar => hostWidth = 728 >= 721 (Split)
    expect(computeSplitDefaultWidth(728, { variant: "default" })).toBe(360);
    expect(computeSplitDefaultWidth(728, { variant: "artifacts" })).toBe(368);

    // 1280x800 with 392px sidebar => hostWidth = 888
    expect(computeSplitDefaultWidth(888, { variant: "default" })).toBe(360);
    expect(computeSplitDefaultWidth(888, { variant: "artifacts" })).toBe(480);

    // 1440x900 with 392px sidebar => hostWidth = 1048
    expect(computeSplitDefaultWidth(1048, { variant: "default" })).toBe(398);
    expect(computeSplitDefaultWidth(1048, { variant: "artifacts" })).toBe(503);

    // Collapsed sidebar at 1280x800 => hostWidth = 1280
    expect(computeSplitDefaultWidth(1280, { variant: "default" })).toBe(486);
    expect(computeSplitDefaultWidth(1280, { variant: "artifacts" })).toBe(614);

    // Collapsed sidebar at 960x680 => hostWidth = 960
    expect(computeSplitDefaultWidth(960, { variant: "default" })).toBe(364);
    expect(computeSplitDefaultWidth(960, { variant: "artifacts" })).toBe(480);
  });

  it("switches cleanly between Overlay (< 721px) and Split (>= 721px) and never violates 360px chat floor", () => {
    // 960x680 with 392px sidebar => hostWidth = 568 < 721 => Overlay 460px
    const narrow960 = resolveRightPanelLayout({ hostWidth: 568 });
    expect(narrow960).toMatchObject({
      mode: "overlay",
      isOverlay: true,
      renderedWidth: 460,
      resizable: false,
      canToggleWide: false,
      mainColumnWidth: 568,
      exposedMainWidth: 108,
    });

    // Ultra-narrow host < 460px clamps overlay width to hostWidth
    const ultraNarrow = resolveRightPanelLayout({ hostWidth: 420 });
    expect(ultraNarrow).toMatchObject({
      mode: "overlay",
      isOverlay: true,
      renderedWidth: 420,
      exposedMainWidth: 0,
    });

    // Exact boundary: 720 => Overlay, 721 => Split
    expect(resolveRightPanelLayout({ hostWidth: 720 }).isOverlay).toBe(true);
    expect(resolveRightPanelLayout({ hostWidth: 720 }).renderedWidth).toBe(460);

    const atThreshold = resolveRightPanelLayout({ hostWidth: 721 });
    expect(atThreshold).toMatchObject({
      mode: "split",
      isOverlay: false,
      renderedWidth: 360,
      maxSplitWidth: 361,
      resizable: true,
      canToggleWide: true,
      mainColumnWidth: 361,
    });

    // Wide mode in Split still strictly honors hostWidth - 360 (never drops to 260!)
    const splitWide1120 = resolveRightPanelLayout({ hostWidth: 728, isWide: true });
    expect(splitWide1120.isOverlay).toBe(false);
    expect(splitWide1120.renderedWidth).toBe(368);
    expect(splitWide1120.mainColumnWidth).toBe(360);

    const splitWide1440 = resolveRightPanelLayout({ hostWidth: 1048, isWide: true });
    expect(splitWide1440.renderedWidth).toBe(688);
    expect(splitWide1440.mainColumnWidth).toBe(360);

    // Persisted drag width clamps in Split without dropping chat below 360 and restores when widened
    const draggedNarrowSplit = resolveRightPanelLayout({ hostWidth: 728, preferredWidth: 600 });
    expect(draggedNarrowSplit.renderedWidth).toBe(368);
    expect(draggedNarrowSplit.mainColumnWidth).toBe(360);

    const draggedWideSplit = resolveRightPanelLayout({ hostWidth: 1048, preferredWidth: 600 });
    expect(draggedWideSplit.renderedWidth).toBe(600);
    expect(draggedWideSplit.mainColumnWidth).toBe(448);
  });

  it("computes overlay header right inset only when >= 220px exposed left area exists", () => {
    expect(computeOverlayHeaderRightInset(568, 460)).toBe(16); // exposed 108 < 220
    expect(computeOverlayHeaderRightInset(679, 460)).toBe(16); // exposed 219 < 220
    expect(computeOverlayHeaderRightInset(680, 460)).toBe(476); // exposed 220 >= 220 -> 460 + 16
    expect(computeOverlayHeaderRightInset(708, 460)).toBe(476); // exposed 248 >= 220 -> 460 + 16
    expect(computeOverlayHeaderRightInset(undefined, 460)).toBe(16);
  });
});

describe("useRightPanelLayout hook (breakpoint snap, StrictMode safety, lossless preference)", () => {
  it("triggers double-rAF snap across 721px under React StrictMode and preserves persisted drag width without overwriting localStorage", () => {
    const STORAGE_KEY = "test:right-panel-layout:width";
    window.localStorage.setItem(STORAGE_KEY, "580");

    const rafQueue: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

    let currentHostWidth = 1048;

    function LayoutProbe({ open }: { open: boolean }) {
      const shellRef = useRef<HTMLDivElement>(null);
      const layout = useRightPanelLayout({
        containerRef: shellRef,
        open,
        preferredWidth: Number(window.localStorage.getItem(STORAGE_KEY)),
      });
      return createElement(
        "div",
        {
          "data-testid": "host",
          ref: (node: HTMLDivElement | null) => {
            if (node) {
              Object.defineProperty(node, "clientWidth", {
                configurable: true,
                get: () => currentHostWidth,
              });
            }
          },
        },
        createElement("div", {
          ref: shellRef,
          "data-testid": "probe",
          "data-mode": layout.mode,
          "data-overlay": layout.isOverlay ? "true" : "false",
          "data-width": String(layout.renderedWidth),
          "data-snap": layout.snap ? "true" : "false",
          "data-resizable": layout.resizable ? "true" : "false",
          "data-wide-toggle": layout.canToggleWide ? "true" : "false",
        }),
      );
    }

    render(createElement(StrictMode, null, createElement(LayoutProbe, { open: true })));
    const probe = screen.getByTestId("probe");
    expect(probe.getAttribute("data-mode")).toBe("split");
    expect(probe.getAttribute("data-width")).toBe("580");
    expect(probe.getAttribute("data-resizable")).toBe("true");
    expect(probe.getAttribute("data-wide-toggle")).toBe("true");

    // Flush any initial rAF callbacks
    while (rafQueue.length > 0) {
      const cb = rafQueue.shift()!;
      act(() => cb(16));
    }
    expect(probe.getAttribute("data-snap")).toBe("false");

    // Shrink host across 721px threshold -> Overlay 460px + snap="true" + localStorage untouched
    currentHostWidth = 680;
    act(() => {
      triggerResizeObservers();
    });
    expect(probe.getAttribute("data-mode")).toBe("overlay");
    expect(probe.getAttribute("data-overlay")).toBe("true");
    expect(probe.getAttribute("data-width")).toBe("460");
    expect(probe.getAttribute("data-resizable")).toBe("false");
    expect(probe.getAttribute("data-wide-toggle")).toBe("false");
    expect(probe.getAttribute("data-snap")).toBe("true");
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe("580");

    // After 2 rAF frames, snap clears back to false
    expect(rafQueue.length).toBeGreaterThan(0);
    const outer = rafQueue.shift()!;
    act(() => outer(16));
    expect(probe.getAttribute("data-snap")).toBe("true");
    const inner = rafQueue.shift()!;
    act(() => inner(32));
    expect(probe.getAttribute("data-snap")).toBe("false");

    // Widen host back >= 721px -> Split + snap="true" + original 580px restored losslessly!
    currentHostWidth = 1048;
    act(() => {
      triggerResizeObservers();
    });
    expect(probe.getAttribute("data-mode")).toBe("split");
    expect(probe.getAttribute("data-overlay")).toBe("false");
    expect(probe.getAttribute("data-width")).toBe("580");
    expect(probe.getAttribute("data-resizable")).toBe("true");
    expect(probe.getAttribute("data-snap")).toBe("true");
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe("580");

    while (rafQueue.length > 0) {
      const cb = rafQueue.shift()!;
      act(() => cb(48));
    }
    expect(probe.getAttribute("data-snap")).toBe("false");
  });

  it("P1-1: never leaves data-snap stuck true when innerRaf clear and next ResizeObserver drag tick land in the same render batch under StrictMode", () => {
    const rafMap = new Map<number, FrameRequestCallback>();
    let nextRafId = 1;
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      const id = nextRafId++;
      rafMap.set(id, cb);
      return id;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
      rafMap.delete(id);
    });

    let currentHostWidth = 900;

    function ContinuousDragProbe({ open }: { open: boolean }) {
      const shellRef = useRef<HTMLDivElement>(null);
      const layout = useRightPanelLayout({
        containerRef: shellRef,
        open,
      });
      return createElement(
        "div",
        {
          ref: (node: HTMLDivElement | null) => {
            if (node) {
              Object.defineProperty(node, "clientWidth", {
                configurable: true,
                get: () => currentHostWidth,
              });
            }
          },
        },
        createElement("div", {
          ref: shellRef,
          "data-testid": "drag-probe",
          "data-width": String(layout.renderedWidth),
          "data-snap": layout.snap ? "true" : "false",
        }),
      );
    }

    const { rerender } = render(
      createElement(StrictMode, null, createElement(ContinuousDragProbe, { open: true })),
    );
    const probe = screen.getByTestId("drag-probe");

    const flushAllPendingRafs = () => {
      const entries = [...rafMap.entries()];
      rafMap.clear();
      for (const [, cb] of entries) cb(16);
    };

    // Settle initial mount if any
    act(() => flushAllPendingRafs());
    act(() => flushAllPendingRafs());
    expect(probe.getAttribute("data-snap")).toBe("false");

    // Drag tick 1 -> snapping=true, outerRaf scheduled
    currentHostWidth = 860;
    act(() => triggerResizeObservers());
    expect(probe.getAttribute("data-snap")).toBe("true");

    // Flush outerRaf -> schedules innerRaf
    act(() => flushAllPendingRafs());
    expect(probe.getAttribute("data-snap")).toBe("true");
    expect(rafMap.size).toBeGreaterThan(0);

    // CRITICAL RACE (P1-1): innerRaf (snapping -> false) and ResizeObserver drag tick 2
    // land in the EXACT same React batch! Render sets snapping back to true.
    currentHostWidth = 820;
    act(() => {
      flushAllPendingRafs();
      triggerResizeObservers();
    });
    expect(probe.getAttribute("data-snap")).toBe("true");
    // A fresh outerRaf MUST be scheduled even though snapping stayed true across commit!
    expect(rafMap.size).toBeGreaterThan(0);

    // Flushing the new double-rAF MUST cleanly release data-snap back to false!
    act(() => flushAllPendingRafs());
    expect(probe.getAttribute("data-snap")).toBe("true");
    act(() => flushAllPendingRafs());
    expect(probe.getAttribute("data-snap")).toBe("false");

    // Closing panel while snapping is active immediately resets snap to false
    currentHostWidth = 780;
    act(() => triggerResizeObservers());
    expect(probe.getAttribute("data-snap")).toBe("true");
    rerender(createElement(StrictMode, null, createElement(ContinuousDragProbe, { open: false })));
    expect(probe.getAttribute("data-snap")).toBe("false");
  });

  it("coordinates PreviewRail and CheckpointDrawer mutual exclusion and overlay reporting without clobbering", () => {
    const closeCheckpoints = vi.fn();
    let reportPreviewRef: ((s: { open: boolean; isOverlay: boolean; renderedWidth: number; hostWidth: number | undefined }) => void) | null = null;
    let reportCheckpointRef: ((s: { open: boolean; isOverlay: boolean; renderedWidth: number; hostWidth: number | undefined }) => void) | null = null;

    function CoordProbe({ previewPanel, checkpointsOpen }: { previewPanel: string | null; checkpointsOpen: boolean }) {
      const merged = useMergedRightOverlay(previewPanel, checkpointsOpen, closeCheckpoints);
      reportPreviewRef = merged.reportPreview;
      reportCheckpointRef = merged.reportCheckpoint;
      return createElement("div", {
        "data-testid": "coord",
        "data-overlay": merged.isOverlayActive ? "true" : "false",
        "data-inset": merged.headerRightInset !== undefined ? String(merged.headerRightInset) : "none",
      });
    }

    const { rerender } = render(
      createElement(StrictMode, null, createElement(CoordProbe, { previewPanel: "files", checkpointsOpen: false })),
    );

    act(() => {
      reportPreviewRef?.({ open: true, isOverlay: true, renderedWidth: 460, hostWidth: 680 });
      reportCheckpointRef?.({ open: false, isOverlay: false, renderedWidth: 0, hostWidth: undefined });
    });
    expect(screen.getByTestId("coord").getAttribute("data-overlay")).toBe("true");
    expect(screen.getByTestId("coord").getAttribute("data-inset")).toBe("476");

    // Checkpoints opening while preview URL is still clearing for 1 tick must NOT spuriously close checkpoints
    rerender(
      createElement(StrictMode, null, createElement(CoordProbe, { previewPanel: "files", checkpointsOpen: true })),
    );
    expect(closeCheckpoints).not.toHaveBeenCalled();

    // Preview closes -> checkpoints stays open
    rerender(
      createElement(StrictMode, null, createElement(CoordProbe, { previewPanel: null, checkpointsOpen: true })),
    );
    expect(closeCheckpoints).not.toHaveBeenCalled();

    // Newly opening preview ("artifacts") while checkpoints is open MUST immediately close checkpoints!
    rerender(
      createElement(StrictMode, null, createElement(CoordProbe, { previewPanel: "artifacts", checkpointsOpen: true })),
    );
    expect(closeCheckpoints).toHaveBeenCalledTimes(1);
  });

  it("H282b: auto-dismisses narrow right overlay (z=32) when GlobalTerminalDock opens or maximizes, without dismissing Split rails or blocking overlay re-open over terminal", () => {
    const store = createStore();
    const onAutoDismiss = vi.fn();

    function TerminalAwareProbe({ hostWidth, open }: { hostWidth: number; open: boolean }) {
      const ref = useRef<HTMLDivElement>(null);
      const layout = useRightPanelLayout({
        containerRef: ref,
        hostWidthOverride: hostWidth,
        open,
        onAutoDismiss,
      });
      return createElement("div", {
        ref,
        "data-testid": "term-probe",
        "data-overlay": layout.isOverlay ? "true" : "false",
      });
    }

    const { rerender } = render(
      createElement(
        JotaiProvider,
        { store },
        createElement(TerminalAwareProbe, { hostWidth: 568, open: true }),
      ),
    );
    expect(screen.getByTestId("term-probe").getAttribute("data-overlay")).toBe("true");
    expect(onAutoDismiss).not.toHaveBeenCalled();

    // 1. Opening terminal drawer while narrow overlay is open -> auto-dismisses right overlay (zero occlusion/deadlock)
    act(() => store.set(terminalDockModeAtom, "drawer"));
    expect(onAutoDismiss).toHaveBeenCalledTimes(1);

    // 2. User explicitly re-opens overlay while terminal is already open/maximized -> stays open (no spontaneous dismiss)
    act(() => store.set(terminalDockModeAtom, "maximized"));
    onAutoDismiss.mockClear();
    rerender(
      createElement(
        JotaiProvider,
        { store },
        createElement(TerminalAwareProbe, { hostWidth: 568, open: false }),
      ),
    );
    rerender(
      createElement(
        JotaiProvider,
        { store },
        createElement(TerminalAwareProbe, { hostWidth: 568, open: true }),
      ),
    );
    expect(onAutoDismiss).not.toHaveBeenCalled();

    // 3. In Split mode (>= 721px), opening/maximizing terminal NEVER dismisses the docked Split rail
    act(() => store.set(terminalDockModeAtom, "closed"));
    rerender(
      createElement(
        JotaiProvider,
        { store },
        createElement(TerminalAwareProbe, { hostWidth: 1000, open: true }),
      ),
    );
    expect(screen.getByTestId("term-probe").getAttribute("data-overlay")).toBe("false");
    act(() => store.set(terminalDockModeAtom, "drawer"));
    act(() => store.set(terminalDockModeAtom, "maximized"));
    expect(onAutoDismiss).not.toHaveBeenCalled();
  });

  it("RC1-P1-03: locks default width variant while open so switching to/from artifacts causes 0px width jump, while opening closed->artifacts still uses artifacts default", () => {
    function VariantProbe({
      hostWidth,
      open,
      variant,
      variantResetKey,
    }: {
      hostWidth: number;
      open: boolean;
      variant: "default" | "artifacts";
      variantResetKey?: string;
    }) {
      const ref = useRef<HTMLDivElement>(null);
      const layout = useRightPanelLayout({
        containerRef: ref,
        hostWidthOverride: hostWidth,
        open,
        variant,
        variantResetKey,
      });
      return createElement("div", {
        ref,
        "data-testid": "variant-probe",
        "data-width": String(layout.renderedWidth),
        "data-effective-variant": layout.effectiveVariant,
      });
    }

    // 1. Open on "default" at 1048px (398px) -> switching to "artifacts" while open MUST stay 398px (0px delta)
    const { rerender } = render(
      createElement(StrictMode, null, createElement(VariantProbe, { hostWidth: 1048, open: true, variant: "default", variantResetKey: "s1" })),
    );
    const probe = screen.getByTestId("variant-probe");
    expect(probe.getAttribute("data-width")).toBe("398");
    expect(probe.getAttribute("data-effective-variant")).toBe("default");

    rerender(
      createElement(StrictMode, null, createElement(VariantProbe, { hostWidth: 1048, open: true, variant: "artifacts", variantResetKey: "s1" })),
    );
    expect(probe.getAttribute("data-width")).toBe("398");
    expect(probe.getAttribute("data-effective-variant")).toBe("default");

    // 2. Close -> reopen directly into "artifacts" -> adopts 48% artifacts width (503px)
    rerender(
      createElement(StrictMode, null, createElement(VariantProbe, { hostWidth: 1048, open: false, variant: "default", variantResetKey: "s1" })),
    );
    rerender(
      createElement(StrictMode, null, createElement(VariantProbe, { hostWidth: 1048, open: true, variant: "artifacts", variantResetKey: "s1" })),
    );
    expect(probe.getAttribute("data-width")).toBe("503");
    expect(probe.getAttribute("data-effective-variant")).toBe("artifacts");

    // 3. While open on "artifacts" (503px), switching back to "default" keeps 503px (0px delta)
    rerender(
      createElement(StrictMode, null, createElement(VariantProbe, { hostWidth: 1048, open: true, variant: "default", variantResetKey: "s1" })),
    );
    expect(probe.getAttribute("data-width")).toBe("503");
    expect(probe.getAttribute("data-effective-variant")).toBe("artifacts");

    // 4. Closing keeps lockedVariant ("artifacts" / 503px) so close slide never squishes,
    //    then reopening to "default" adopts 398px cleanly.
    rerender(
      createElement(StrictMode, null, createElement(VariantProbe, { hostWidth: 1048, open: false, variant: "default", variantResetKey: "s1" })),
    );
    expect(probe.getAttribute("data-width")).toBe("503");
    rerender(
      createElement(StrictMode, null, createElement(VariantProbe, { hostWidth: 1048, open: true, variant: "default", variantResetKey: "s1" })),
    );
    expect(probe.getAttribute("data-width")).toBe("398");

    // 5. Same stability at 1120x760 hostWidth=728 (360px locked across variant switches)
    rerender(
      createElement(StrictMode, null, createElement(VariantProbe, { hostWidth: 728, open: true, variant: "default", variantResetKey: "s1" })),
    );
    expect(probe.getAttribute("data-width")).toBe("360");
    rerender(
      createElement(StrictMode, null, createElement(VariantProbe, { hostWidth: 728, open: true, variant: "artifacts", variantResetKey: "s1" })),
    );
    expect(probe.getAttribute("data-width")).toBe("360");
  });
});
