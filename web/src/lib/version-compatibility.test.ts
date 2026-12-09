import { describe, expect, it } from "vitest";
import {
  DESKTOP_CORE_COMPATIBILITY_MATRIX,
  expectedCoreSeriesLabel,
  externalCoreSeriesForDesktop,
  isDesktopCoreCompatible,
  versionSeries,
} from "./version-compatibility";

describe("desktop-core compatibility matrix", () => {
  it("declares CLI 0.22 only for external connections, keeping managed 0.21 / 0.23", () => {
    expect(externalCoreSeriesForDesktop("0.9.0")).toEqual(["0.21", "0.22", "0.23"]);
    expect(expectedCoreSeriesLabel("0.9.0")).toBe("0.21.x / 0.23.x");
    expect(isDesktopCoreCompatible("0.9.0", "0.22.0")).toBe(false);
  });

  it("accepts the v0.23.6-based kernel alongside cn.27 (0.21) for Desktop 0.9", () => {
    expect(isDesktopCoreCompatible("0.9.8", "0.23.6")).toBe(true);
    expect(isDesktopCoreCompatible("0.9.8", "0.21.0")).toBe(true);
    expect(isDesktopCoreCompatible("0.9.8", "0.24.0")).toBe(false);
  });
  it("contains the current Desktop 0.8 to Core 0.20 contract", () => {
    expect(DESKTOP_CORE_COMPATIBILITY_MATRIX.schemaVersion).toBe(1);
    expect(expectedCoreSeriesLabel("0.8.1-hotupdate.1")).toBe("0.20.x");
    expect(isDesktopCoreCompatible("0.8.0-rc7", "0.20.9")).toBe(true);
  });

  it("rejects another Core series", () => {
    expect(isDesktopCoreCompatible("0.8.0", "0.19.9")).toBe(false);
  });

  it("normalizes v prefixes and prerelease versions", () => {
    expect(versionSeries("v0.8.0-rc7")).toBe("0.8");
    expect(versionSeries("0.20.0-cn.9")).toBe("0.20");
    expect(versionSeries("garbage")).toBeNull();
  });
});
