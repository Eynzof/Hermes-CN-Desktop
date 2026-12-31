// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SESSION_STATUS_LABELS, SessionStatusIcon } from "./session-status-icon";

const semanticCss = readFileSync(
  resolve(__dirname, "../../../../packages/shared-ui/src/tokens/semantic.css"),
  "utf8",
);
const iconCss = readFileSync(
  resolve(__dirname, "./session-status-icon.module.css"),
  "utf8",
);

afterEach(() => {
  cleanup();
});

describe("SessionStatusIcon", () => {
  it("renders all 5 semantic states and pinnedCompleted with 20x20 viewBox and no data-status collision", () => {
    const cases = [
      { status: "needs_human" as const, pinnedCompleted: false, expected: "needs_human" as const },
      { status: "running" as const, pinnedCompleted: false, expected: "running" as const },
      { status: "waiting" as const, pinnedCompleted: false, expected: "waiting" as const },
      { status: "error" as const, pinnedCompleted: false, expected: "error" as const },
      { status: "completed" as const, pinnedCompleted: false, expected: "completed" as const },
      { status: "completed" as const, pinnedCompleted: true, expected: "pinned_completed" as const },
    ];

    for (const item of cases) {
      const { container, unmount } = render(
        <SessionStatusIcon status={item.status} pinnedCompleted={item.pinnedCompleted} />,
      );
      const slot = container.firstElementChild as HTMLElement;
      expect(slot.tagName).toBe("SPAN");
      expect(slot.getAttribute("data-session-status")).toBe(item.expected);
      expect(slot.getAttribute("data-status")).toBeNull();
      expect(slot.getAttribute("role")).toBe("img");
      expect(slot.getAttribute("aria-label")).toBe(SESSION_STATUS_LABELS[item.expected]);

      const svg = slot.querySelector("svg");
      expect(svg).not.toBeNull();
      expect(svg?.getAttribute("viewBox")).toBe("0 0 20 20");
      expect(svg?.getAttribute("width")).toBe("16");
      expect(svg?.getAttribute("height")).toBe("16");
      unmount();
    }
  });

  it("supports 1-click archive micro-button for completed and error states with stopPropagation", () => {
    const onRowClick = vi.fn();
    const onArchive = vi.fn();

    const { rerender } = render(
      <div onClick={onRowClick}>
        <SessionStatusIcon status="completed" onArchive={onArchive} />
      </div>,
    );

    const btn = screen.getByRole("button", { name: "归档对话" });
    expect(btn.getAttribute("title")).toBe("点击直接归档");
    expect(btn.getAttribute("data-session-status")).toBe("completed");
    expect(btn.getAttribute("data-archive-action")).toBe("true");
    expect(btn.getAttribute("data-status")).toBeNull();
    // Completed state renders both green checkmark glyph and hover-archive glyph layers
    expect(btn.querySelectorAll("svg")).toHaveLength(2);
    expect(btn.querySelector('path[d="M6.8 10.2L9.05 12.45L13.35 7.85"]')).not.toBeNull();

    fireEvent.click(btn);
    expect(onArchive).toHaveBeenCalledTimes(1);
    expect(onRowClick).not.toHaveBeenCalled();

    // Error state renders both error glyph and hover-archive glyph layers
    onArchive.mockReset();
    rerender(
      <div onClick={onRowClick}>
        <SessionStatusIcon status="error" onArchive={onArchive} />
      </div>,
    );
    const errBtn = screen.getByRole("button", { name: "归档对话" });
    expect(errBtn.getAttribute("data-session-status")).toBe("error");
    expect(errBtn.querySelectorAll("svg")).toHaveLength(2);
    fireEvent.click(errBtn);
    expect(onArchive).toHaveBeenCalledTimes(1);
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it("never renders a 1-click archive button for active states or pinnedCompleted", () => {
    const onArchive = vi.fn();
    for (const props of [
      { status: "needs_human" as const },
      { status: "running" as const },
      { status: "waiting" as const },
      { status: "completed" as const, pinnedCompleted: true },
    ]) {
      const { unmount } = render(<SessionStatusIcon {...props} onArchive={onArchive} />);
      expect(screen.queryByRole("button")).toBeNull();
      unmount();
    }
  });

  it("defines light/dark semantic tokens and honors prefers-reduced-motion for the running spinner", () => {
    // Light theme tokens
    expect(semanticCss).toContain("--h-session-status-needs-human: #f59e0b;");
    expect(semanticCss).toContain("--h-session-status-running: #2563eb;");
    expect(semanticCss).toContain("--h-session-status-waiting: #71717a;");
    expect(semanticCss).toContain("--h-session-status-error: #ef4444;");
    expect(semanticCss).toContain("--h-session-status-completed: #9ca3af;");

    // Dark theme tokens
    expect(semanticCss).toContain("--h-session-status-needs-human: #fbbf24;");
    expect(semanticCss).toContain("--h-session-status-running: #60a5fa;");
    expect(semanticCss).toContain("--h-session-status-waiting: #a1a1aa;");
    expect(semanticCss).toContain("--h-session-status-error: #f87171;");
    expect(semanticCss).toContain("--h-session-status-completed: #71717a;");

    // Running spin animation + reduced-motion guard
    expect(iconCss).toContain("animation: sessionStatusSpin 3.2s linear infinite;");
    expect(iconCss).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)/);
    expect(iconCss).toContain("animation: none;");

    // Completed glyph uses existing green success semantic tokens without changing shared sidebar tokens
    expect(iconCss).toMatch(
      /\.completed\s*\{[^}]*color:\s*var\(--h-status-success\);[^}]*--status-tint:\s*var\(--h-color-success-bg\);/s,
    );
    expect(iconCss).toContain(".swappable:hover:not(:disabled) .primaryGlyphLayer");
  });

  it("renders green checkmark circle glyph for non-interactive completed status", () => {
    const { container } = render(<SessionStatusIcon status="completed" />);
    const svg = container.querySelector("svg");
    expect(svg).not.toBeNull();
    expect(svg?.querySelector("circle")).not.toBeNull();
    expect(svg?.querySelector('path[d="M6.8 10.2L9.05 12.45L13.35 7.85"]')).not.toBeNull();
  });

  it("UI-11: disables spin animation by default when decorative=true while keeping live running icons animated", () => {
    const { container, rerender } = render(<SessionStatusIcon status="running" decorative />);
    const decorativeSlot = container.firstElementChild as HTMLElement;
    const decorativeSvg = decorativeSlot.querySelector("svg")!;
    expect(decorativeSlot.getAttribute("data-animated")).toBe("false");
    expect(decorativeSvg.getAttribute("class") ?? "").not.toContain("runningGlyph");

    rerender(<SessionStatusIcon status="running" />);
    const liveSlot = container.firstElementChild as HTMLElement;
    const liveSvg = liveSlot.querySelector("svg")!;
    expect(liveSlot.getAttribute("data-animated")).toBe("true");
    expect(liveSvg.getAttribute("class") ?? "").toContain("runningGlyph");

    rerender(<SessionStatusIcon status="running" decorative animated />);
    const forcedSlot = container.firstElementChild as HTMLElement;
    expect(forcedSlot.getAttribute("data-animated")).toBe("true");
    expect(forcedSlot.querySelector("svg")?.getAttribute("class") ?? "").toContain("runningGlyph");
  });

  it("H266: renders Plan A orbital gap spinner for running status without legacy half-circle fill", () => {
    const { container } = render(<SessionStatusIcon status="running" />);
    const svg = container.querySelector("svg");
    expect(svg).not.toBeNull();

    const track = svg?.querySelector("circle");
    expect(track?.getAttribute("cx")).toBe("10");
    expect(track?.getAttribute("cy")).toBe("10");
    expect(track?.getAttribute("r")).toBe("7");
    expect(track?.getAttribute("stroke")).toBe("currentColor");
    expect(track?.getAttribute("stroke-opacity")).toBe("0.22");
    expect(track?.getAttribute("stroke-width")).toBe("2.1");

    const arc = svg?.querySelector("path");
    expect(arc?.getAttribute("d")).toBe("M10 3A7 7 0 1 1 3.94 13.5");
    expect(arc?.getAttribute("stroke")).toBe("currentColor");
    expect(arc?.getAttribute("stroke-width")).toBe("2.1");
    expect(arc?.getAttribute("stroke-linecap")).toBe("round");
    expect(arc?.getAttribute("fill")).toBeNull();
    expect(svg?.innerHTML).not.toContain("M10 4.5A5.5 5.5 0 0 1 10 15.5Z");
  });
});
