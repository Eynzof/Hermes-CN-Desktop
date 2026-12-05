import { describe, expect, it } from "vitest";
import {
  RIGHT_PANEL_WIDTH,
  SIDEBAR_WIDTH_DEFAULT,
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_MIN,
  clampPanelWidth,
  clampSidebarWidth,
} from "./shell-state";

describe("clampSidebarWidth", () => {
  it("keeps widths inside the allowed range", () => {
    expect(clampSidebarWidth(80)).toBe(SIDEBAR_WIDTH_MIN);
    expect(clampSidebarWidth(9000)).toBe(SIDEBAR_WIDTH_MAX);
    expect(clampSidebarWidth(300)).toBe(300);
  });

  it("snaps to the 4px grid", () => {
    expect(clampSidebarWidth(301)).toBe(300);
    expect(clampSidebarWidth(302)).toBe(304);
    expect(clampSidebarWidth(257.9)).toBe(256);
  });

  it("falls back to the default for anything that is not a number", () => {
    expect(clampSidebarWidth(undefined)).toBe(SIDEBAR_WIDTH_DEFAULT);
    expect(clampSidebarWidth("320")).toBe(SIDEBAR_WIDTH_DEFAULT);
    expect(clampSidebarWidth(Number.NaN)).toBe(SIDEBAR_WIDTH_DEFAULT);
  });
});

describe("right panel width", () => {
  it("allows 320–560 and resets to 360", () => {
    expect(clampPanelWidth(100, RIGHT_PANEL_WIDTH)).toBe(320);
    expect(clampPanelWidth(900, RIGHT_PANEL_WIDTH)).toBe(560);
    expect(clampPanelWidth(441, RIGHT_PANEL_WIDTH)).toBe(440);
    expect(clampPanelWidth(null, RIGHT_PANEL_WIDTH)).toBe(360);
  });
});
