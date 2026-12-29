// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ProfilesPersonaHubTabs } from "./config-hub-tabs";
import { EngineTabs } from "./advanced-hub-tabs";

describe("Hub tabs compatibility wrappers (cross-PR end action strip)", () => {
  afterEach(() => {
    cleanup();
  });

  it("wraps non-empty end actions in a right-aligned action strip instead of a bare fragment", () => {
    const { container } = render(
      <ProfilesPersonaHubTabs
        active="soul"
        end={<button type="button">刷新人格</button>}
      />,
    );

    const strip = screen.getByTestId("hub-end-action-strip");
    expect(strip).toBeTruthy();
    expect(strip.contains(screen.getByRole("button", { name: "刷新人格" }))).toBe(true);
    // Must not render the button as a direct child of the flex-column host.
    expect(container.firstElementChild).toBe(strip);
    expect(strip.firstElementChild?.contains(screen.getByRole("button", { name: "刷新人格" }))).toBe(true);
  });

  it("also wraps non-empty end actions in advanced-hub-tabs and renders nothing when end is absent", () => {
    const empty = render(<EngineTabs active="kernel" />);
    expect(empty.container.innerHTML).toBe("");
    cleanup();

    render(<EngineTabs active="kernel" end={<button type="button">刷新</button>} />);
    const strip = screen.getByTestId("hub-end-action-strip");
    expect(strip.contains(screen.getByRole("button", { name: "刷新" }))).toBe(true);
  });

  it("uses design tokens and 4px-grid alignment in hub-end-strip.module.css", () => {
    const cssPath = path.resolve(
      process.cwd(),
      "src/components/app-shell/hub-end-strip.module.css",
    );
    const css = fs.readFileSync(cssPath, "utf8");
    expect(css).toContain("border-bottom: 1px solid var(--h-line-soft)");
    expect(css).toContain("justify-content: flex-end");
    expect(css).toContain("var(--h-page-content-max-width)");
  });
});
