// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  EXPERIMENTAL_FEATURES_UI_KEY,
  FEATURES,
  experimentalItemsOf,
  featureEnabled,
  featuresOf,
  isExperimentalFeature,
  isTestChannel,
  normalizeExperimentalOverrides,
  readExperimentalFeatureOverrides,
  resetExperimentalFeatureOverrides,
  resolveReleaseChannel,
  setExperimentalFeatureOverride,
  type FeatureSpec,
} from "./features";
import { acceptSoftwareUpdateState, INITIAL_UPDATE_STATE } from "./software-update";
import { __resetUiStoreForTests, readUiValue } from "./ui-store";

const TEST_REGISTRY: Record<string, FeatureSpec> = {
  stableDefaultOn: {
    stage: "experimental",
    defaultOn: true,
    title: "默认开启项",
    description: "默认开启的实验项",
    revertNote: "关闭后立即恢复原有行为",
  },
  stableDefaultOff: {
    stage: "experimental",
    title: "默认关闭项",
    description: "默认关闭的实验项",
    revertNote: "关闭后立即恢复原有行为",
  },
  canarySwitch: {
    stage: "experimental",
    betaOnly: true,
    title: "仅测试渠道开关",
    description: "只在 canary/beta/dev 渠道暴露",
    revertNote: "关闭后立即恢复原有行为",
  },
  betaAutoOnly: {
    stage: "beta",
    title: "自动测试特性",
    description: "测试渠道自动开启、无开关",
    revertNote: "测试渠道特性",
  },
};

beforeEach(() => {
  __resetUiStoreForTests();
  acceptSoftwareUpdateState(INITIAL_UPDATE_STATE);
});

afterEach(() => {
  __resetUiStoreForTests();
  acceptSoftwareUpdateState(INITIAL_UPDATE_STATE);
});

describe("features registry (1.16)", () => {
  it("resolves release channels accurately across stable, canary, beta, and dev", () => {
    expect(resolveReleaseChannel({ version: "1.0.9" })).toBe("stable");
    expect(isTestChannel(resolveReleaseChannel({ version: "1.0.9" }))).toBe(false);

    expect(resolveReleaseChannel({ version: "1.0.9-canary.3" })).toBe("canary");
    expect(isTestChannel(resolveReleaseChannel({ version: "1.0.9-canary.3" }))).toBe(true);

    expect(resolveReleaseChannel({ version: "1.0.9-beta.1" })).toBe("beta");
    expect(resolveReleaseChannel({ version: "1.0.9-rc.2" })).toBe("beta");
    expect(resolveReleaseChannel({ version: "1.0.9-prototype.1" })).toBe("prototype");
    expect(isTestChannel(resolveReleaseChannel({ version: "1.0.9-prototype.1" }))).toBe(true);
    expect(resolveReleaseChannel({ version: "1.0.9", updateChannel: "prototype" })).toBe("prototype");
    expect(resolveReleaseChannel({ version: "1.0.9", updateChannel: "canary" })).toBe("canary");
    expect(resolveReleaseChannel({ version: "—" })).toBe("dev");
    expect(resolveReleaseChannel({ version: "1.0.9-dev.1" })).toBe("dev");
    expect(resolveReleaseChannel({ version: "1.0.9", development: true })).toBe("dev");

    // P1-3: live software-update development flag / prototype channel resolves as test channel
    acceptSoftwareUpdateState({ ...INITIAL_UPDATE_STATE, development: true, channel: "stable" });
    expect(resolveReleaseChannel()).toBe("dev");
    expect(isTestChannel(resolveReleaseChannel())).toBe(true);

    acceptSoftwareUpdateState({ ...INITIAL_UPDATE_STATE, development: false, channel: "prototype" as any });
    expect(resolveReleaseChannel({ development: false })).toBe("prototype");
  });

  it("evaluates beta, betaOnly, and defaultOn semantics on stable vs test channels", () => {
    const stableFlags = featuresOf({ overrides: {}, testChannel: false, registry: TEST_REGISTRY });
    expect(stableFlags).toEqual({
      stableDefaultOn: true,
      stableDefaultOff: false,
      canarySwitch: false,
      betaAutoOnly: false,
    });

    const testFlags = featuresOf({ overrides: {}, testChannel: true, registry: TEST_REGISTRY });
    expect(testFlags).toEqual({
      stableDefaultOn: true,
      stableDefaultOff: false,
      canarySwitch: false,
      betaAutoOnly: true,
    });

    // betaOnly switch cannot be turned on in stable even if a stored override exists
    expect(
      featureEnabled("canarySwitch" as keyof typeof FEATURES, {
        overrides: { canarySwitch: true },
        testChannel: false,
        registry: TEST_REGISTRY,
      }),
    ).toBe(false);
    expect(
      featureEnabled("canarySwitch" as keyof typeof FEATURES, {
        overrides: { canarySwitch: true },
        testChannel: true,
        registry: TEST_REGISTRY,
      }),
    ).toBe(true);

    // defaultOn feature can be opted out via explicit false override
    expect(
      featureEnabled("stableDefaultOn" as keyof typeof FEATURES, {
        overrides: { stableDefaultOn: false },
        testChannel: false,
        registry: TEST_REGISTRY,
      }),
    ).toBe(false);
  });

  it("normalizes overrides by stripping unknown, beta, and redundant default entries", () => {
    expect(
      normalizeExperimentalOverrides(
        {
          stableDefaultOn: true, // matches defaultOn -> dropped
          stableDefaultOff: true, // differs from default -> kept
          canarySwitch: false, // matches default -> dropped
          betaAutoOnly: true, // beta stage, not experimental -> dropped
          graduatedOldFlag: true, // unknown -> dropped
        },
        TEST_REGISTRY,
      ),
    ).toEqual({ stableDefaultOff: true });
  });

  it("filters experimentalItemsOf by channel and returns empty array when none visible", () => {
    const stableItems = experimentalItemsOf({
      overrides: {},
      testChannel: false,
      registry: TEST_REGISTRY,
    });
    expect(stableItems.map((i) => i.id)).toEqual(["stableDefaultOn", "stableDefaultOff"]);

    const testItems = experimentalItemsOf({
      overrides: { canarySwitch: true },
      testChannel: true,
      registry: TEST_REGISTRY,
    });
    expect(testItems.map((i) => [i.id, i.enabled, i.isOverridden])).toEqual([
      ["stableDefaultOn", true, false],
      ["stableDefaultOff", false, false],
      ["canarySwitch", true, true],
    ]);

    const onlyBetaRegistry: Record<string, FeatureSpec> = {
      canaryOnly: TEST_REGISTRY.canarySwitch!,
    };
    expect(
      experimentalItemsOf({ overrides: {}, testChannel: false, registry: onlyBetaRegistry }),
    ).toEqual([]);
  });

  it("persists overrides to ui-store and removes storage key once back at defaults", () => {
    expect(isExperimentalFeature("sidebarHoverFreeze")).toBe(true);
    expect(isExperimentalFeature("sidebarEdgePeek")).toBe(true);
    expect(isExperimentalFeature("nonexistent")).toBe(false);

    expect(featureEnabled("sidebarHoverFreeze", { testChannel: false })).toBe(true);
    expect(setExperimentalFeatureOverride("sidebarHoverFreeze", false)).toBe(true);
    expect(readExperimentalFeatureOverrides()).toEqual({ sidebarHoverFreeze: false });
    expect(featureEnabled("sidebarHoverFreeze", { testChannel: false })).toBe(false);

    // Turning back to defaultOn removes redundant override cleanly
    expect(setExperimentalFeatureOverride("sidebarHoverFreeze", true)).toBe(true);
    expect(readUiValue(EXPERIMENTAL_FEATURES_UI_KEY, undefined)).toBeUndefined();

    // Reset clears all overrides
    setExperimentalFeatureOverride("sidebarEdgePeek", false);
    expect(featureEnabled("sidebarEdgePeek", { testChannel: false })).toBe(false);
    resetExperimentalFeatureOverrides();
    expect(featureEnabled("sidebarEdgePeek", { testChannel: false })).toBe(true);
  });
});
