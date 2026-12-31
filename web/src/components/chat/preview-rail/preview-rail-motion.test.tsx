// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/lib/use-confirm";
import type { PreviewPanel } from "@/lib/preview-rail";
import { PreviewRail } from "./preview-rail";
import {
  createInitialRailMotionState,
  RAIL_MOVE_EASE_CSS,
  RAIL_MOVE_FALLBACK_BUFFER_MS,
  RAIL_MOVE_K,
  railMoveDurationMs,
  railMoveEase,
  reduceRailMotionState,
  settleRailMotionState,
} from "./preview-rail-motion";

const originalAnimate = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "animate");

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  if (originalAnimate) Object.defineProperty(HTMLElement.prototype, "animate", originalAnimate);
  else Reflect.deleteProperty(HTMLElement.prototype, "animate");
  document.documentElement.removeAttribute("data-reduced-motion");
});

function mockSlides() {
  const runs: Array<{
    panel: HTMLElement;
    frames: Keyframe[];
    options: KeyframeAnimationOptions;
    onfinish: (() => void) | null;
    cancel: ReturnType<typeof vi.fn>;
  }> = [];
  Object.defineProperty(HTMLElement.prototype, "animate", {
    configurable: true,
    value(this: HTMLElement, frames: Keyframe[], options: KeyframeAnimationOptions) {
      const run = { panel: this, frames, options, onfinish: null, cancel: vi.fn() };
      runs.push(run);
      return run;
    },
  });
  return runs;
}

function StatefulRailHarness({
  initialSessionId = "sess-a",
  initialOpen = false,
  initialPanel = null,
}: {
  initialSessionId?: string;
  initialOpen?: boolean;
  initialPanel?: PreviewPanel | null;
}) {
  const [sessionId, setSessionId] = useState(initialSessionId);
  const [panel, setPanel] = useState<PreviewPanel | null>(initialOpen ? (initialPanel ?? "subagents") : null);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

  return (
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <ConfirmProvider>
          <button
            type="button"
            data-testid="toggle-rail"
            onClick={() => setPanel((current) => (current ? null : "subagents"))}
          >
            toggle
          </button>
          <button
            type="button"
            data-testid="switch-session-closed"
            onClick={() => {
              setSessionId("sess-b");
              setPanel(null);
            }}
          >
            switch-closed
          </button>
          <PreviewRail
            sessionId={sessionId}
            workspaceRoot=""
            open={Boolean(panel)}
            active={panel}
            onSelect={setPanel}
            subagentTab={{
              gatewaySessionId: "gw-1",
              subagents: [
                {
                  id: "sub-anim-1",
                  parentId: null,
                  goal: "验证动画收起期间内容不被提前卸载",
                  status: "running",
                  startedAt: 1,
                  updatedAt: 2,
                  taskCount: 1,
                  taskIndex: 0,
                  filesRead: [],
                  filesWritten: [],
                  stream: [],
                },
              ],
              cliDelegations: [],
              activeCount: 1,
            }}
          />
        </ConfirmProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe("PreviewRail Monoid Move spring math", () => {
  it("computes exact distance-scaled Move durations snapped to 50ms in [200, 500]", () => {
    expect(railMoveDurationMs(0)).toBe(200);
    expect(railMoveDurationMs(64)).toBe(250);
    expect(railMoveDurationMs(240)).toBe(300);
    expect(railMoveDurationMs(360)).toBe(350);
    expect(railMoveDurationMs(480)).toBe(350);
    expect(railMoveDurationMs(720)).toBe(400);
    expect(railMoveDurationMs(840)).toBe(400);
    expect(railMoveDurationMs(920)).toBe(450);
    expect(railMoveDurationMs(10_000)).toBe(500);
  });

  it("evaluates the critically damped Move spring (k = 7.4) with zero overshoot and gentle frame-0 start", () => {
    expect(RAIL_MOVE_K).toBe(7.4);
    expect(railMoveEase(0)).toBe(0);
    expect(railMoveEase(1)).toBe(1);
    // Gentle launch on first 1/30 step (vs cubic-bezier(0.22,1,0.36,1) jumping >50% immediately).
    expect(railMoveEase(1 / 30)).toBeCloseTo(0.026, 4);
    // Reaches ~88.8% at halfway.
    expect(railMoveEase(0.5)).toBeCloseTo(0.8884, 4);

    let prev = -1;
    for (let i = 0; i <= 30; i += 1) {
      const value = railMoveEase(i / 30);
      expect(value).toBeGreaterThanOrEqual(prev);
      expect(value).toBeLessThanOrEqual(1);
      prev = value;
    }

    // CSS token in packages/shared-ui/src/tokens/motion.css must match RAIL_MOVE_EASE_CSS verbatim.
    const motionCssPath = path.resolve(
      process.cwd(),
      "../packages/shared-ui/src/tokens/motion.css",
    );
    const motionCss = fs.readFileSync(motionCssPath, "utf8");
    expect(motionCss).toContain(`--h-ease-move: ${RAIL_MOVE_EASE_CSS};`);
  });

  it("keeps open and close state transitions strictly symmetric and preserves content while closing", () => {
    const initial = createInitialRailMotionState({
      sessionId: "sess-1",
      open: false,
      active: null,
      targetWidth: 480,
    });
    expect(initial.phase).toBe("closed");

    const opening = reduceRailMotionState(initial, {
      sessionId: "sess-1",
      open: true,
      active: "logs",
      targetWidth: 480,
      reducedMotion: false,
    });
    expect(opening.phase).toBe("opening");
    expect(opening.durationMs).toBe(350);
    expect(opening.displayedPanel).toBe("logs");

    const opened = settleRailMotionState(opening);
    expect(opened.phase).toBe("open");

    const closing = reduceRailMotionState(opened, {
      sessionId: "sess-1",
      open: false,
      active: null,
      targetWidth: 480,
      reducedMotion: false,
    });
    expect(closing.phase).toBe("closing");
    expect(closing.durationMs).toBe(opening.durationMs);
    expect(closing.displayedPanel).toBe("logs");
    expect(closing.lockedWidth).toBe(480);

    const closed = settleRailMotionState(closing);
    expect(closed.phase).toBe("closed");
    expect(closed.displayedPanel).toBeNull();
    expect(closed.lockedWidth).toBeNull();
  });
});

describe("PreviewRail symmetric open/close lifecycle", () => {
  it("commits layout once, slides only the opaque panel and keeps content mounted to the last frame", () => {
    vi.useFakeTimers();
    const runs = mockSlides();
    render(<StatefulRailHarness />);
    const shell = screen.getByTestId("preview-rail-shell");
    const toggle = screen.getByTestId("toggle-rail");
    expect(shell.style.width).toBe("0px");
    fireEvent.click(toggle);
    const panel = screen.getByRole("complementary", { name: "预览面板" });
    const opening = runs[0];
    expect(shell.dataset.state).toBe("opening");
    expect(shell.style.width).toBe("480px");
    expect(shell.style.flexBasis).toBe("480px");
    expect(panel.style.width).toBe("480px");
    expect(opening.panel).toBe(panel);
    expect(opening.options).toMatchObject({ duration: 350, easing: "linear", fill: "both" });
    expect(opening.frames).toHaveLength(29);
    act(() => opening.onfinish?.());
    expect(shell.dataset.state).toBe("open");

    fireEvent.click(toggle);
    const closing = runs[1];
    expect(shell.dataset.state).toBe("closing");
    expect(shell.style.width).toBe("480px");
    expect(shell.style.flexBasis).toBe("0px");
    expect(closing.panel).toBe(panel);
    expect(closing.options).toEqual(opening.options);
    expect(closing.frames).toHaveLength(opening.frames.length);
    for (let i = 0; i < opening.frames.length; i++) {
      const distance = 480 * railMoveEase(i / 28);
      expect(opening.frames[i]).toEqual({ transform: `translate3d(${480 - distance}px, 0, 0)` });
      expect(closing.frames[i]).toEqual({ transform: `translate3d(${distance}px, 0, 0)` });
    }
    expect(screen.getByText("验证动画收起期间内容不被提前卸载")).toBeTruthy();
    act(() => vi.advanceTimersByTime(175));
    expect(shell.dataset.state).toBe("closing");
    expect(panel.isConnected).toBe(true);
    expect(panel.style.width).toBe("480px");
    expect(screen.queryByRole("separator", { name: "调整预览面板宽度" })).toBeNull();
    act(() => closing.onfinish?.());
    expect(shell.dataset.state).toBe("closed");
    expect(shell.style.width).toBe("0px");
    expect(panel.isConnected).toBe(false);
  });

  it("samples a live reversal, ignores stale completion and falls back if WAAPI never finishes", () => {
    vi.useFakeTimers();
    const runs = mockSlides();
    vi.stubGlobal("DOMMatrix", class {
      m41: number;
      constructor(transform: string) {
        expect(transform).toBe("matrix(1, 0, 0, 1, 120, 0)");
        this.m41 = 120;
      }
    });
    render(<StatefulRailHarness initialOpen />);
    const toggle = screen.getByTestId("toggle-rail");
    const shell = screen.getByTestId("preview-rail-shell");
    fireEvent.click(toggle);
    const panel = runs[0].panel;
    const staleFinish = runs[0].onfinish!;
    panel.style.transform = "matrix(1, 0, 0, 1, 120, 0)";
    fireEvent.click(toggle);
    expect(runs[0].cancel).toHaveBeenCalledOnce();
    expect(runs[1].frames[0].transform).toBe("translate3d(120px, 0, 0)");
    expect(runs[1].options.duration).toBe(350 / 4);
    expect(runs[1].panel).toBe(panel);
    act(staleFinish);
    expect(shell.dataset.state).toBe("opening");
    fireEvent.click(toggle);
    expect(runs[2].frames[0].transform).toBe("translate3d(120px, 0, 0)");
    expect(runs[2].options.duration).toBe(350 * 3 / 4);
    act(staleFinish);
    expect(shell.dataset.state).toBe("closing");
    act(() => vi.advanceTimersByTime(350 * 3 / 4 + RAIL_MOVE_FALLBACK_BUFFER_MS + 1));
    expect(shell.dataset.state).toBe("closed");
    expect(panel.isConnected).toBe(false);
    expect(runs[2].cancel).toHaveBeenCalledOnce();
  });

  it("settles immediately when Web Animations are unavailable", () => {
    Object.defineProperty(HTMLElement.prototype, "animate", { configurable: true, value: undefined });
    render(<StatefulRailHarness />);
    const shell = screen.getByTestId("preview-rail-shell");
    fireEvent.click(screen.getByTestId("toggle-rail"));
    expect(shell.dataset.state).toBe("open");
    fireEvent.click(screen.getByTestId("toggle-rail"));
    expect(shell.dataset.state).toBe("closed");
    expect(shell.querySelector("aside")).toBeNull();
  });

  it("snaps without cross-session close animation on session switch and respects reduced motion", () => {
    const runs = mockSlides();
    render(<StatefulRailHarness initialOpen initialPanel="subagents" />);
    const shell = screen.getByTestId("preview-rail-shell");
    expect(shell.getAttribute("data-state")).toBe("open");

    // Switching to a session whose rail is closed must snap immediately without closing animation.
    fireEvent.click(screen.getByTestId("switch-session-closed"));
    expect(shell.getAttribute("data-state")).toBe("closed");
    expect(shell.getAttribute("data-snap")).toBe("true");
    expect(screen.queryByText("验证动画收起期间内容不被提前卸载")).toBeNull();

    // Under reduced motion, open and close skip opening/closing states immediately.
    document.documentElement.setAttribute("data-reduced-motion", "");
    fireEvent.click(screen.getByTestId("toggle-rail"));
    expect(shell.getAttribute("data-state")).toBe("open");
    fireEvent.click(screen.getByTestId("toggle-rail"));
    expect(shell.getAttribute("data-state")).toBe("closed");
    expect(screen.queryByText("验证动画收起期间内容不被提前卸载")).toBeNull();
    expect(runs).toHaveLength(0);
  });

  it("commits wide mode once and restores it when a preview drag is cancelled", () => {
    vi.useFakeTimers();
    const runs = mockSlides();
    render(<StatefulRailHarness initialOpen initialPanel="subagents" />);
    const shell = screen.getByTestId("preview-rail-shell");
    const wideToggle = screen.getByTestId("preview-rail-wide-toggle");

    fireEvent.click(wideToggle);
    expect(wideToggle.getAttribute("aria-pressed")).toBe("true");
    const panel = screen.getByRole("complementary", { name: "预览面板" });
    const wideWidth = Number.parseFloat(panel.style.width);
    expect(wideWidth).toBeGreaterThanOrEqual(480);

    // Dragging the resize handle immediately sets data-resizing="true" on shell and inner panel.
    const handle = screen.getByRole("separator", { name: "调整预览面板宽度" });
    fireEvent(handle, new MouseEvent("pointerdown", { bubbles: true, clientX: 600 }));
    expect(shell.getAttribute("data-resizing")).toBe("true");
    expect(panel.getAttribute("data-resizing")).toBe("true");
    fireEvent(window, new MouseEvent("pointermove", { clientX: 1120 }));
    act(() => vi.advanceTimersByTime(20));
    expect(shell.style.width).toBe("400px");
    expect(shell.style.flexBasis).toBe("400px");
    expect(panel.style.width).toBe("400px");
    expect(panel.dataset.wide).toBeUndefined();
    expect(panel.dataset.compact).toBe("true");
    fireEvent(window, new Event("blur"));
    expect(shell.style.width).toBe(`${wideWidth}px`);
    expect(panel.dataset.wide).toBe("true");
    expect(panel.dataset.compact).toBeUndefined();
    expect(wideToggle.getAttribute("aria-pressed")).toBe("true");
    expect(runs).toHaveLength(0);
    expect(shell.getAttribute("data-resizing")).toBeNull();
    expect(panel.getAttribute("data-resizing")).toBeNull();
  });

  it("cancels an unfinished drag before locking the closing panel", () => {
    vi.useFakeTimers();
    const runs = mockSlides();
    render(<StatefulRailHarness initialOpen />);
    const shell = screen.getByTestId("preview-rail-shell");
    const handle = screen.getByRole("separator", { name: "调整预览面板宽度" });
    fireEvent(handle, new MouseEvent("pointerdown", { bubbles: true, clientX: 600 }));
    fireEvent(window, new MouseEvent("pointermove", { clientX: 300 }));
    act(() => vi.advanceTimersByTime(20));
    expect(shell.style.width).toBe("780px");
    fireEvent.click(screen.getByTestId("toggle-rail"));
    fireEvent(window, new MouseEvent("pointerup", { clientX: 300 }));
    expect(shell.dataset.state).toBe("closing");
    expect(shell.dataset.resizing).toBeUndefined();
    expect(shell.style.flexBasis).toBe("0px");
    expect(shell.style.width).toBe("480px");
    expect(runs[0].panel.style.width).toBe("480px");
    expect(runs[0].panel.dataset.wide).toBeUndefined();
    expect(window.localStorage.getItem("hermes:preview-rail:width")).toBeNull();
  });

  it("P1-2: snaps immediately to closed (0px width/flexBasis) when instantClose is true so mutually exclusive CheckpointDrawer never squeezes chat", () => {
    // Pure reducer: open -> closed with instantClose skips closing animation
    const opened = createInitialRailMotionState({
      sessionId: "sess-1",
      open: true,
      active: "files",
      targetWidth: 480,
    });
    const snappedClosed = reduceRailMotionState(opened, {
      sessionId: "sess-1",
      open: false,
      active: null,
      targetWidth: 480,
      reducedMotion: false,
      instantClose: true,
    });
    expect(snappedClosed.phase).toBe("closed");
    expect(snappedClosed.open).toBe(false);
    expect(snappedClosed.displayedPanel).toBeNull();
    expect(snappedClosed.snap).toBe(true);

    // Pure reducer: already-closing -> instantClose immediately settles to closed
    const midClosing = reduceRailMotionState(opened, {
      sessionId: "sess-1",
      open: false,
      active: null,
      targetWidth: 480,
      reducedMotion: false,
    });
    expect(midClosing.phase).toBe("closing");
    const forceClosed = reduceRailMotionState(midClosing, {
      sessionId: "sess-1",
      open: false,
      active: null,
      targetWidth: 480,
      reducedMotion: false,
      instantClose: true,
    });
    expect(forceClosed.phase).toBe("closed");
    expect(forceClosed.snap).toBe(true);

    // Component integration: switching to CheckpointDrawer snaps PreviewRail to 0px on frame 0
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <ConfirmProvider>
            <PreviewRail
              sessionId="sess-handoff"
              workspaceRoot=""
              open
              active="files"
              onSelect={vi.fn()}
            />
          </ConfirmProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const shell = screen.getByTestId("preview-rail-shell");
    expect(shell.getAttribute("data-state")).toBe("open");

    rerender(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <ConfirmProvider>
            <PreviewRail
              sessionId="sess-handoff"
              workspaceRoot=""
              open={false}
              instantClose
              active={null}
              onSelect={vi.fn()}
            />
          </ConfirmProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(shell.getAttribute("data-state")).toBe("closed");
    expect(shell.getAttribute("data-snap")).toBe("true");
    expect(shell.style.width).toBe("0px");
    expect(shell.style.flexBasis).toBe("0px");
    expect(screen.queryByRole("complementary", { name: "预览面板" })).toBeNull();
  });
});
