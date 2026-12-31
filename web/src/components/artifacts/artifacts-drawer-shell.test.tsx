// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ARTIFACTS_DRAWER_WIDTH_STORAGE_KEY,
  ArtifactsDrawerShell,
  computeDefaultDrawerWidth,
  computeMaxDrawerWidth,
  DRAWER_FALLBACK_BUFFER_MS,
  MIN_DRAWER_WIDTH,
} from "./artifacts-drawer-shell";
import { moveAt, moveMs } from "@/lib/monoid-move-motion";

interface RecordedSlide {
  panel: HTMLElement;
  frames: Keyframe[];
  options: KeyframeAnimationOptions;
  onfinish: (() => void) | null;
  oncancel: (() => void) | null;
  cancel: ReturnType<typeof vi.fn>;
}

const originalAnimateDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "animate");

function mockDrawerSlides(): RecordedSlide[] {
  const runs: RecordedSlide[] = [];
  Object.defineProperty(HTMLElement.prototype, "animate", {
    configurable: true,
    writable: true,
    value(
      this: HTMLElement,
      frames: Keyframe[] | PropertyIndexedKeyframes | null,
      options?: number | KeyframeAnimationOptions,
    ) {
      const run: RecordedSlide = {
        panel: this,
        frames: Array.isArray(frames) ? frames : [],
        options: typeof options === "object" && options ? options : {},
        onfinish: null,
        oncancel: null,
        cancel: vi.fn(),
      };
      runs.push(run);
      return {
        get onfinish() { return run.onfinish; },
        set onfinish(fn: (() => void) | null) { run.onfinish = fn; },
        get oncancel() { return run.oncancel; },
        set oncancel(fn: (() => void) | null) { run.oncancel = fn; },
        cancel: run.cancel,
      } as unknown as Animation;
    },
  });
  return runs;
}

const LIBRARY_CSS_PATH = resolve(__dirname, "./artifacts-library.module.css");
const SHELL_CSS_PATH = resolve(__dirname, "./artifacts-drawer-shell.module.css");

beforeEach(() => {
  localStorage.removeItem(ARTIFACTS_DRAWER_WIDTH_STORAGE_KEY);
});

afterEach(() => {
  cleanup();
  if (originalAnimateDescriptor) {
    Object.defineProperty(HTMLElement.prototype, "animate", originalAnimateDescriptor);
  } else {
    delete (HTMLElement.prototype as { animate?: unknown }).animate;
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  localStorage.removeItem(ARTIFACTS_DRAWER_WIDTH_STORAGE_KEY);
});

describe("ArtifactsLibrary responsive grid & ArtifactsDrawerShell (H265)", () => {
  it("defines 5-6 col closed gallery density and responsive 3/2/1 split column breakpoints in CSS", () => {
    const libraryCss = readFileSync(LIBRARY_CSS_PATH, "utf8");
    const shellCss = readFileSync(SHELL_CSS_PATH, "utf8");

    // Closed gallery scales smoothly up to 5-6 compact columns on wide viewports
    expect(libraryCss).toMatch(/@container\s*\(min-width:\s*1220px\)[\s\S]*?repeat\(6,\s*minmax\(0,\s*1fr\)\)/);
    expect(libraryCss).toMatch(/@container\s*\(min-width:\s*960px\)[\s\S]*?repeat\(5,\s*minmax\(0,\s*1fr\)\)/);
    expect(libraryCss).toMatch(/@container\s*\(min-width:\s*760px\)[\s\S]*?repeat\(4,\s*minmax\(0,\s*1fr\)\)/);
    expect(libraryCss).toMatch(/@container\s*\(min-width:\s*540px\)[\s\S]*?repeat\(3,\s*minmax\(0,\s*1fr\)\)/);
    expect(libraryCss).toMatch(/@container\s*\(min-width:\s*360px\)[\s\S]*?repeat\(2,\s*minmax\(0,\s*1fr\)\)/);

    // Split mode adapts dynamically by container inline-size (1 -> 2 -> 3 cols) instead of hardcoding 2 cols only
    expect(libraryCss).toMatch(/@container\s*\(min-width:\s*440px\)[\s\S]*?\[data-split="true"\][\s\S]*?repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
    expect(libraryCss).toMatch(/@container\s*\(min-width:\s*780px\)[\s\S]*?\[data-split="true"\][\s\S]*?repeat\(3,\s*minmax\(0,\s*1fr\)\)/);

    // Single-layout GPU slide contract: no CSS width/flex-basis/padding transitions that cause grid column twitching
    expect(shellCss).not.toMatch(/transition-property:\s*[^;]*\b(?:width|flex-basis)\b/);
    expect(shellCss).toContain("will-change: transform");
    expect(libraryCss).not.toMatch(/\.listPane\s*\{[^}]*transition:\s*padding/s);
    expect(shellCss).toContain('[data-resizing="true"]');
    expect(shellCss).toContain("pointer-events: none");
    expect(shellCss).toContain("prefers-reduced-motion: reduce");
    expect(shellCss).toContain("cursor: col-resize");
  });

  it("animates open -> closing -> closed via 29-keyframe GPU WAAPI slide, interrupts mid-flight, and settles on fallback", () => {
    vi.useFakeTimers();
    const runs = mockDrawerSlides();
    vi.stubGlobal("DOMMatrix", class {
      m41: number;
      constructor(transform: string) {
        const match = transform.match(/matrix\([^,]+,[^,]+,[^,]+,[^,]+,\s*([-\d.]+)/);
        this.m41 = match ? Number(match[1]) : 0;
      }
    });

    const { rerender } = render(
      <ArtifactsDrawerShell
        activeKey="doc-a"
        workspaceWidth={1200}
        renderContent={(key) => <div data-testid="drawer-body-key">{key}</div>}
      />,
    );

    const shell = screen.getByTestId("artifacts-drawer-shell");
    const expectedWidth = computeDefaultDrawerWidth(1200);
    const expectedDuration = moveMs(expectedWidth);
    expect(shell.getAttribute("data-state")).toBe("open");
    expect(shell.style.width).toBe(`${expectedWidth}px`);
    expect(shell.style.flexBasis).toBe(`${expectedWidth}px`);
    expect(screen.getByTestId("artifacts-preview-drawer")).toBeTruthy();
    expect(screen.getByTestId("drawer-body-key").textContent).toBe("doc-a");

    // Closing releases flex space immediately (flexBasis=0px) and slides opaque drawer out on GPU while preserving doc-a
    rerender(
      <ArtifactsDrawerShell
        activeKey={null}
        workspaceWidth={1200}
        renderContent={(key) => <div data-testid="drawer-body-key">{key}</div>}
      />,
    );
    expect(shell.getAttribute("data-state")).toBe("closing");
    expect(shell.getAttribute("aria-hidden")).toBe("true");
    expect(shell.style.width).toBe(`${expectedWidth}px`);
    expect(shell.style.flexBasis).toBe("0px");
    expect(screen.getByTestId("drawer-body-key").textContent).toBe("doc-a");
    expect(runs).toHaveLength(1);
    expect(runs[0]!.frames).toHaveLength(29);
    expect(runs[0]!.frames[0]).toEqual({ transform: "translate3d(0px, 0, 0)" });
    expect(runs[0]!.frames[28]).toEqual({ transform: `translate3d(${expectedWidth * moveAt(1)}px, 0, 0)` });
    expect(runs[0]!.options).toMatchObject({ duration: expectedDuration, easing: "linear", fill: "both" });

    // Re-opening another card mid-close samples live transform, cancels old run, and reverses smoothly without blank flash
    const staleCloseFinish = runs[0]!.onfinish!;
    runs[0]!.panel.style.transform = "matrix(1, 0, 0, 1, 150, 0)";
    rerender(
      <ArtifactsDrawerShell
        activeKey="doc-b"
        workspaceWidth={1200}
        renderContent={(key) => <div data-testid="drawer-body-key">{key}</div>}
      />,
    );
    expect(runs[0]!.cancel).toHaveBeenCalledOnce();
    expect(shell.getAttribute("data-state")).toBe("opening");
    expect(shell.style.width).toBe(`${expectedWidth}px`);
    expect(shell.style.flexBasis).toBe(`${expectedWidth}px`);
    expect(screen.getByTestId("drawer-body-key").textContent).toBe("doc-b");
    expect(runs).toHaveLength(2);
    expect(runs[1]!.frames[0]).toEqual({ transform: "translate3d(150px, 0, 0)" });
    expect(runs[1]!.frames[28]).toEqual({ transform: "translate3d(0px, 0, 0)" });
    expect(runs[1]!.options.duration).toBeCloseTo(expectedDuration * (150 / expectedWidth), 3);

    // Stale close callback is ignored
    act(staleCloseFinish);
    expect(shell.getAttribute("data-state")).toBe("opening");
    act(() => runs[1]!.onfinish?.());
    expect(shell.getAttribute("data-state")).toBe("open");

    // Close again and let fallback timer settle and unmount content even if WAAPI never fires onfinish
    rerender(
      <ArtifactsDrawerShell
        activeKey={null}
        workspaceWidth={1200}
        renderContent={(key) => <div data-testid="drawer-body-key">{key}</div>}
      />,
    );
    expect(shell.getAttribute("data-state")).toBe("closing");

    act(() => {
      vi.advanceTimersByTime(expectedDuration + DRAWER_FALLBACK_BUFFER_MS + 10);
    });
    expect(shell.getAttribute("data-state")).toBe("closed");
    expect(shell.style.width).toBe("0px");
    expect(screen.queryByTestId("artifacts-preview-drawer")).toBeNull();
  });

  it("supports left-edge drag resize with clamping, disables transitions while dragging, persists width, and double-clicks to reset", () => {
    const workspaceWidth = 1200;
    const expectedDefault = computeDefaultDrawerWidth(workspaceWidth);
    const expectedMax = computeMaxDrawerWidth(workspaceWidth);
    expect(expectedMax).toBe(Math.min(Math.floor(workspaceWidth * 0.75), workspaceWidth - 280));

    const onResizingChange = vi.fn();
    render(
      <ArtifactsDrawerShell
        activeKey="doc-a"
        workspaceWidth={workspaceWidth}
        onResizingChange={onResizingChange}
        renderContent={(key) => <div>{key}</div>}
      />,
    );

    const shell = screen.getByTestId("artifacts-drawer-shell");
    const handle = screen.getByRole("separator", { name: "调整产物预览抽屉宽度" });
    expect(handle.getAttribute("aria-orientation")).toBe("vertical");
    expect(shell.style.width).toBe(`${expectedDefault}px`);
    expect(shell.getAttribute("data-resizing")).toBeNull();

    // Drag left by 120px -> widens drawer by 120px and sets data-resizing="true"
    fireEvent(handle, new MouseEvent("pointerdown", { bubbles: true, cancelable: true, clientX: 600 }));
    expect(shell.getAttribute("data-resizing")).toBe("true");
    expect(onResizingChange).toHaveBeenCalledWith(true);

    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 480 }));
    expect(shell.style.width).toBe(`${Math.min(expectedDefault + 120, expectedMax)}px`);

    // Drag far left -> clamps to maxDrawerWidth
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: -1000 }));
    expect(shell.style.width).toBe(`${expectedMax}px`);

    // Drag far right -> clamps to MIN_DRAWER_WIDTH (360px)
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 2000 }));
    expect(shell.style.width).toBe(`${MIN_DRAWER_WIDTH}px`);

    // Release -> restores transitions and persists clamped width
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 520 }));
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 520 }));
    expect(shell.getAttribute("data-resizing")).toBeNull();
    expect(onResizingChange).toHaveBeenLastCalledWith(false);
    const persisted = Number(localStorage.getItem(ARTIFACTS_DRAWER_WIDTH_STORAGE_KEY));
    expect(persisted).toBe(expectedDefault + 80);

    // Keyboard ArrowLeft / ArrowRight nudges width smoothly
    fireEvent.keyDown(handle, { key: "ArrowLeft" });
    expect(shell.style.width).toBe(`${expectedDefault + 104}px`);
    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(shell.style.width).toBe(`${expectedDefault + 80}px`);

    // Double-click resets back to default width and clears persisted override
    fireEvent.doubleClick(handle);
    expect(shell.style.width).toBe(`${expectedDefault}px`);
    expect(localStorage.getItem(ARTIFACTS_DRAWER_WIDTH_STORAGE_KEY)).toBeNull();
  });

  it("H282b: switches ArtifactsDrawerShell to non-modal overlay below 640px to protect 280px list floor without overwriting persisted width", () => {
    localStorage.setItem(ARTIFACTS_DRAWER_WIDTH_STORAGE_KEY, "620");

    const { rerender } = render(
      <ArtifactsDrawerShell
        activeKey="doc-a"
        workspaceWidth={1200}
        renderContent={(key) => <div>{key}</div>}
      />,
    );

    const shell = screen.getByTestId("artifacts-drawer-shell");
    expect(shell.getAttribute("data-overlay")).toBeNull();
    expect(shell.style.width).toBe("620px");
    expect(screen.getByRole("separator", { name: "调整产物预览抽屉宽度" })).toBeTruthy();

    // Shrink workspace below 640px (e.g. 568px at 960x680) -> Overlay 460px, flexBasis 0px, handle hidden, persisted 620 preserved!
    rerender(
      <ArtifactsDrawerShell
        activeKey="doc-a"
        workspaceWidth={568}
        renderContent={(key) => <div>{key}</div>}
      />,
    );
    expect(shell.getAttribute("data-overlay")).toBe("true");
    expect(shell.getAttribute("data-snap")).toBe("true");
    expect(shell.style.width).toBe("460px");
    expect(shell.style.flexBasis).toBe("0px");
    expect(screen.queryByRole("separator", { name: "调整产物预览抽屉宽度" })).toBeNull();
    expect(localStorage.getItem(ARTIFACTS_DRAWER_WIDTH_STORAGE_KEY)).toBe("620");

    // Widen back to 1200px -> restores Split with persisted 620px!
    rerender(
      <ArtifactsDrawerShell
        activeKey="doc-a"
        workspaceWidth={1200}
        renderContent={(key) => <div>{key}</div>}
      />,
    );
    expect(shell.getAttribute("data-overlay")).toBeNull();
    expect(shell.style.width).toBe("620px");
    expect(screen.getByRole("separator", { name: "调整产物预览抽屉宽度" })).toBeTruthy();
  });

  it("H282b Monoid overlay: positions /artifacts overlay against .page (top: 0 over floating toolbar) rather than trapped inside .workspace", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const dir = path.dirname(fileURLToPath(import.meta.url));
    const libCss = fs.readFileSync(path.resolve(dir, "artifacts-library.module.css"), "utf8");
    const shellCss = fs.readFileSync(path.resolve(dir, "artifacts-drawer-shell.module.css"), "utf8");

    expect(libCss).toMatch(/\.page\s*\{[^}]*position:\s*relative;/s);
    expect(libCss).not.toMatch(/\.workspace\s*\{[^}]*position:\s*relative;/s);
    expect(shellCss).toMatch(/\.shell\[data-overlay="true"\]\s*\{[^}]*top:\s*0;[^}]*z-index:\s*var\(--h-z-right-overlay,\s*32\)/s);
  });

  it("keeps split-mode closing aligned with workspace offsetTop and avoids React re-renders during drag resize", () => {
    const runs = mockDrawerSlides();
    const renderContent = vi.fn((key: string) => <div>{key}</div>);

    const workspace = document.createElement("div");
    Object.defineProperty(workspace, "offsetTop", { configurable: true, value: 105 });
    document.body.appendChild(workspace);

    const { rerender } = render(
      <ArtifactsDrawerShell
        activeKey="doc-a"
        workspaceWidth={1200}
        renderContent={renderContent}
      />,
      { container: workspace },
    );

    const shell = screen.getByTestId("artifacts-drawer-shell");
    const handle = screen.getByRole("separator", { name: "调整产物预览抽屉宽度" });
    const rendersBeforeDrag = renderContent.mock.calls.length;

    // Multiple pointermove steps update DOM width/ARIA directly without re-rendering drawer content.
    fireEvent(handle, new MouseEvent("pointerdown", { bubbles: true, cancelable: true, clientX: 600 }));
    const rendersAtDragStart = renderContent.mock.calls.length;
    expect(rendersAtDragStart).toBe(rendersBeforeDrag + 1);
    for (let i = 1; i <= 5; i += 1) {
      fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 600 - i * 20 }));
    }
    expect(renderContent.mock.calls.length).toBe(rendersAtDragStart);
    expect(shell.style.width).toBe(`${computeDefaultDrawerWidth(1200) + 100}px`);
    expect(handle.getAttribute("aria-valuenow")).toBe(String(computeDefaultDrawerWidth(1200) + 100));

    // Cancel restores initial width cleanly without persisting.
    fireEvent(window, new MouseEvent("pointercancel", { bubbles: true }));
    expect(shell.style.width).toBe(`${computeDefaultDrawerWidth(1200)}px`);
    expect(localStorage.getItem(ARTIFACTS_DRAWER_WIDTH_STORAGE_KEY)).toBeNull();

    // Closing in split mode pins top to workspace.offsetTop (105px) so it never jumps over TopBar.
    rerender(
      <ArtifactsDrawerShell
        activeKey={null}
        workspaceWidth={1200}
        renderContent={renderContent}
      />,
    );
    expect(shell.getAttribute("data-state")).toBe("closing");
    expect(shell.style.top).toBe("105px");
    expect(runs).toHaveLength(1);
    workspace.remove();
  });
});
