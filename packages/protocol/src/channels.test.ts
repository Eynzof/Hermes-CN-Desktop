import { describe, expect, it } from "vitest";
import type {
  ActiveSoftwareUpdateComponent,
  ActiveSoftwareUpdateTargetKind,
  SoftwareUpdateComponent,
  SoftwareUpdateState,
} from "./channels";

describe("H318 software update protocol types", () => {
  it("exposes UI hotfix layer fields on SoftwareUpdateState while remaining backward compatible", () => {
    const state: SoftwareUpdateState = {
      phase: "idle",
      currentVersion: "1.1.1",
      uiVersion: "1.1.1-ui.2",
      uiHotfixActive: true,
      uiHotfixInstalledAt: "2026-12-31T06:20:00Z",
      channel: "stable",
      customSource: false,
      development: false,
      checkedAt: 1798709674000,
      targets: [],
      progress: null,
      downloadedBytes: 0,
      totalBytes: null,
      currentComponent: null,
      error: null,
      warnings: [],
      activities: [],
      activityError: null,
      downloadSource: "主下载站",
      reloadRequired: false,
      completedAt: null,
    };

    expect(state.uiVersion).toBe("1.1.1-ui.2");
    expect(state.uiHotfixActive).toBe(true);
    expect(state.uiHotfixInstalledAt).toBe("2026-12-31T06:20:00Z");
  });

  it("narrows active update components to all/app/ui while keeping legacy union compatible", () => {
    const activeComponents: ActiveSoftwareUpdateComponent[] = ["all", "app", "ui"];
    const activeTargets: ActiveSoftwareUpdateTargetKind[] = ["app", "ui"];
    const legacyComponent: SoftwareUpdateComponent = activeComponents[0]!;

    expect(activeComponents).toEqual(["all", "app", "ui"]);
    expect(activeTargets).toEqual(["app", "ui"]);
    expect(legacyComponent).toBe("all");
  });
});
