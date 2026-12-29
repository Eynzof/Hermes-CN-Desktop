// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  resetExperimentalFeatureOverrides,
  setExperimentalFeatureOverride,
} from "@/lib/features";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import { useExperimentalFeatures, useFeatureEnabled } from "./use-feature-enabled";

beforeEach(() => {
  __resetUiStoreForTests();
});

afterEach(() => {
  __resetUiStoreForTests();
});

describe("useFeatureEnabled & useExperimentalFeatures", () => {
  it("reflects defaultOn state and updates synchronously on toggle and reset", () => {
    const { result } = renderHook(() => ({
      hoverFreeze: useFeatureEnabled("sidebarHoverFreeze"),
      edgePeek: useFeatureEnabled("sidebarEdgePeek"),
      exp: useExperimentalFeatures({ testChannel: false }),
    }));

    expect(result.current.hoverFreeze).toBe(true);
    expect(result.current.edgePeek).toBe(true);
    expect(result.current.exp.hasOverrides).toBe(false);
    expect(result.current.exp.items.map((item) => item.id)).toEqual([
      "sidebarHoverFreeze",
      "sidebarEdgePeek",
    ]);

    act(() => {
      setExperimentalFeatureOverride("sidebarHoverFreeze", false);
    });
    expect(result.current.hoverFreeze).toBe(false);
    expect(result.current.edgePeek).toBe(true);
    expect(result.current.exp.hasOverrides).toBe(true);

    act(() => {
      result.current.exp.setEnabled("sidebarEdgePeek", false);
    });
    expect(result.current.edgePeek).toBe(false);

    act(() => {
      resetExperimentalFeatureOverrides();
    });
    expect(result.current.hoverFreeze).toBe(true);
    expect(result.current.edgePeek).toBe(true);
    expect(result.current.exp.hasOverrides).toBe(false);
  });
});
