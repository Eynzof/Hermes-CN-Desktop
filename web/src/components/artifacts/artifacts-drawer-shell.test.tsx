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
  MIN_DRAWER_WIDTH,
} from "./artifacts-drawer-shell";

const LIBRARY_CSS_PATH = resolve(__dirname, "./artifacts-library.module.css");
const SHELL_CSS_PATH = resolve(__dirname, "./artifacts-drawer-shell.module.css");

beforeEach(() => {
  localStorage.removeItem(ARTIFACTS_DRAWER_WIDTH_STORAGE_KEY);
});

afterEach(() => {
  cleanup();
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

    // Smooth bidirectional animation + drag transition suppression + iframe pointer-event shield + reduced motion
    expect(shellCss).toContain("transition-property: width, flex-basis");
    expect(shellCss).toContain('[data-resizing="true"]');
    expect(shellCss).toContain("pointer-events: none");
    expect(shellCss).toContain("prefers-reduced-motion: reduce");
    expect(shellCss).toContain("cursor: col-resize");
  });

  it("animates open -> closing -> closed while preserving last content, and interrupts cleanly on re-open", () => {
    vi.useFakeTimers();
    const { rerender } = render(
      <ArtifactsDrawerShell
        activeKey="doc-a"
        workspaceWidth={1200}
        renderContent={(key) => <div data-testid="drawer-body-key">{key}</div>}
      />,
    );

    const shell = screen.getByTestId("artifacts-drawer-shell");
    expect(shell.getAttribute("data-state")).toBe("open");
    expect(screen.getByTestId("artifacts-preview-drawer")).toBeTruthy();
    expect(screen.getByTestId("drawer-body-key").textContent).toBe("doc-a");

    // Closing preserves previous content while animating out
    rerender(
      <ArtifactsDrawerShell
        activeKey={null}
        workspaceWidth={1200}
        renderContent={(key) => <div data-testid="drawer-body-key">{key}</div>}
      />,
    );
    expect(shell.getAttribute("data-state")).toBe("closing");
    expect(shell.getAttribute("aria-hidden")).toBe("true");
    expect(screen.getByTestId("drawer-body-key").textContent).toBe("doc-a");

    // Re-opening another card mid-close immediately interrupts closing without blank flash
    rerender(
      <ArtifactsDrawerShell
        activeKey="doc-b"
        workspaceWidth={1200}
        renderContent={(key) => <div data-testid="drawer-body-key">{key}</div>}
      />,
    );
    expect(shell.getAttribute("data-state")).toBe("opening");
    expect(screen.getByTestId("drawer-body-key").textContent).toBe("doc-b");

    // Close again and let fallback timer settle and unmount content
    rerender(
      <ArtifactsDrawerShell
        activeKey={null}
        workspaceWidth={1200}
        renderContent={(key) => <div data-testid="drawer-body-key">{key}</div>}
      />,
    );
    expect(shell.getAttribute("data-state")).toBe("closing");

    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(shell.getAttribute("data-state")).toBe("closed");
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
});
