// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PageTabs } from "./page-tabs";

const CSS_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "page-tabs.module.css",
);

afterEach(cleanup);

describe("PageTabs (H241 segmented pill & container-aware responsive layout)", () => {
  it("renders segmented pill tabs by default with keyboard navigation and end slot", () => {
    const onChange = vi.fn();
    render(
      <PageTabs
        aria-label="技能页面"
        items={[
          { value: "builtin", label: "内置技能", count: 42 },
          { value: "official", label: "官方技能库（离线）" },
          { value: "market", label: "技能市场" },
          { value: "stats", label: "统计" },
          { value: "user", label: "我的技能", count: 3 },
        ]}
        value="builtin"
        onValueChange={onChange}
        end={<button type="button">同步内置技能</button>}
      />,
    );

    const tablist = screen.getByRole("tablist", { name: "技能页面" });
    expect(tablist.getAttribute("data-variant")).toBe("segmented");

    const builtinTab = screen.getByRole("tab", { name: /内置技能/ });
    const mySkillsTab = screen.getByRole("tab", { name: /我的技能/ });
    expect(builtinTab.getAttribute("aria-selected")).toBe("true");
    expect(builtinTab.getAttribute("data-active")).toBe("true");
    expect(mySkillsTab.getAttribute("aria-selected")).toBe("false");
    expect(screen.getByRole("button", { name: "同步内置技能" })).toBeTruthy();

    fireEvent.keyDown(builtinTab, { key: "ArrowRight" });
    expect(onChange).toHaveBeenCalledWith("official");

    fireEvent.keyDown(builtinTab, { key: "End" });
    expect(onChange).toHaveBeenCalledWith("user");
  });

  it("enforces constant font-weight: 500 (zero text jitter), container queries, and wrapping instead of hiding .end", () => {
    const css = fs.readFileSync(CSS_PATH, "utf8");
    expect(css).toContain("container-type: inline-size;");
    expect(css).toContain("container-name: page-tabs;");
    expect(css).toContain("flex-wrap: wrap;");
    expect(css).toContain("@container page-tabs");
    expect(css).toContain("font-weight: 500;");
    expect(css).not.toContain("font-weight: 600");
    expect(css).not.toContain("-webkit-text-stroke");
    // Must not hide the end actions slot with display: none on medium/narrow viewports
    expect(css).not.toMatch(/\.end\s*\{[^}]*display:\s*none/);
  });
});
