// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import {
  __resetWorkbenchViewPrefsForTests,
  readWorkbenchDisplayMode,
  readWorkbenchSortMode,
  writeWorkbenchDisplayMode,
  writeWorkbenchSortMode,
} from "./workbench-view-prefs";

describe("workbench-view-prefs", () => {
  afterEach(() => {
    __resetWorkbenchViewPrefsForTests();
  });

  it("defaults to standard display mode and manual sort mode", () => {
    expect(readWorkbenchDisplayMode()).toBe("standard");
    expect(readWorkbenchSortMode()).toBe("manual");
  });

  it("persists compact display mode and recent sort mode to localStorage", () => {
    writeWorkbenchDisplayMode("compact");
    writeWorkbenchSortMode("recent");
    expect(readWorkbenchDisplayMode()).toBe("compact");
    expect(readWorkbenchSortMode()).toBe("recent");

    writeWorkbenchDisplayMode("standard");
    writeWorkbenchSortMode("manual");
    expect(readWorkbenchDisplayMode()).toBe("standard");
    expect(readWorkbenchSortMode()).toBe("manual");
  });
});
