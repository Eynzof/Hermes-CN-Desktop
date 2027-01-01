import { createStore } from "jotai";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_REASONING_EFFORT,
  REASONING_EFFORTS,
  REASONING_EFFORT_DEFAULT_LABEL,
  REASONING_EFFORT_LABELS,
  REASONING_EFFORT_SHORT_LABELS,
  clearNewChatReasoningEffort,
  isReasoningEffort,
  normalizeReasoningEffort,
  normalizeReasoningEffortDisplay,
  pickedEffortsAtom,
  readNewChatReasoningEffort,
  readPickedEffort,
  reasoningEffortFromConfig,
  reasoningEffortFromSession,
  reasoningEffortFullLabel,
  reasoningEffortShortLabel,
  rememberNewChatReasoningEffort,
} from "./reasoning-effort";

describe("reasoning-effort", () => {
  it("exposes the backend's effort set (none + VALID_REASONING_EFFORTS)", () => {
    expect(REASONING_EFFORTS).toEqual([
      "none",
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
  });

  it("has a label for every effort", () => {
    for (const effort of REASONING_EFFORTS) {
      expect(REASONING_EFFORT_LABELS[effort]).toBeTruthy();
      expect(REASONING_EFFORT_SHORT_LABELS[effort]).toBeTruthy();
    }
  });

  it("defaults to the backend fallback effort", () => {
    expect(DEFAULT_REASONING_EFFORT).toBe("medium");
    expect(isReasoningEffort(DEFAULT_REASONING_EFFORT)).toBe(true);
  });

  it("renders a neutral default label when effort is unset without assuming medium", () => {
    expect(REASONING_EFFORT_DEFAULT_LABEL).toBe("默认");
    expect(reasoningEffortShortLabel(null)).toBe("默认");
    expect(reasoningEffortShortLabel(undefined)).toBe("默认");
    expect(reasoningEffortFullLabel(null)).toBe("默认");
    expect(reasoningEffortFullLabel(undefined)).toBe("默认");
    expect(reasoningEffortShortLabel("none")).toBe("关闭");
    expect(reasoningEffortFullLabel("none")).toBe("关闭思考");
    expect(reasoningEffortShortLabel("medium")).toBe("中");
    expect(reasoningEffortFullLabel("medium")).toBe("中");
    expect(reasoningEffortShortLabel("ultra")).toBe("极限");
    expect(reasoningEffortFullLabel("ultra")).toBe("极限");
  });

  describe("isReasoningEffort", () => {
    it("accepts valid values and rejects everything else", () => {
      expect(isReasoningEffort("high")).toBe(true);
      expect(isReasoningEffort("none")).toBe(true);
      expect(isReasoningEffort("HIGH")).toBe(false); // exact match only
      expect(isReasoningEffort("ultra")).toBe(false);
      expect(isReasoningEffort(2)).toBe(false);
      expect(isReasoningEffort(null)).toBe(false);
    });
  });

  describe("normalizeReasoningEffort", () => {
    it("trims and lowercases known values and maps false/disabled to none", () => {
      expect(normalizeReasoningEffort("  High ")).toBe("high");
      expect(normalizeReasoningEffort("XHIGH")).toBe("xhigh");
      expect(normalizeReasoningEffort("MAX")).toBe("max");
      expect(normalizeReasoningEffort("  Max ")).toBe("max");
      expect(normalizeReasoningEffort("none")).toBe("none");
      expect(normalizeReasoningEffort(false)).toBe("none");
      expect(normalizeReasoningEffort("false")).toBe("none");
      expect(normalizeReasoningEffort("DISABLED")).toBe("none");
      expect(normalizeReasoningEffort("ultra")).toBeNull();
      expect(normalizeReasoningEffortDisplay("ultra")).toBe("ultra");
      expect(normalizeReasoningEffortDisplay("disabled")).toBe("none");
      expect(normalizeReasoningEffortDisplay(false)).toBe("none");
    });

    it("returns null for empty / unknown / non-string", () => {
      expect(normalizeReasoningEffort("")).toBeNull();
      expect(normalizeReasoningEffort("   ")).toBeNull();
      expect(normalizeReasoningEffort("default")).toBeNull();
      expect(normalizeReasoningEffort("off")).toBeNull();
      expect(normalizeReasoningEffort("turbo")).toBeNull();
      expect(normalizeReasoningEffort(true)).toBeNull();
      expect(normalizeReasoningEffort(undefined)).toBeNull();
      expect(normalizeReasoningEffort(123)).toBeNull();
    });
  });

  describe("reasoningEffortFromConfig", () => {
    it("reads agent.reasoning_effort and per-model agent.reasoning_overrides", () => {
      expect(reasoningEffortFromConfig({ agent: { reasoning_effort: "low" } })).toBe("low");
      expect(reasoningEffortFromConfig({ agent: { reasoning_effort: "MEDIUM" } })).toBe("medium");
      expect(reasoningEffortFromConfig({ agent: { reasoning_effort: false } })).toBe("none");
      expect(reasoningEffortFromConfig({ agent: { reasoning_effort: "disabled" } })).toBe("none");
      expect(reasoningEffortFromConfig({ agent: { reasoning_effort: "ultra" } })).toBe("ultra");
      const withOverrides = {
        agent: {
          reasoning_effort: "low",
          reasoning_overrides: { "deepseek-v4.1-flash": "high", "gpt-pro": "ultra" },
        },
      };
      expect(reasoningEffortFromConfig(withOverrides, "deepseek-v4.1-flash")).toBe("high");
      expect(reasoningEffortFromConfig(withOverrides, "DeepSeek-V4.1-Flash")).toBe("high");
      expect(reasoningEffortFromConfig(withOverrides, "gpt-pro")).toBe("ultra");
      expect(reasoningEffortFromConfig(withOverrides, "other-model")).toBe("low");
    });

    it("returns null when the field is missing, empty, or malformed", () => {
      expect(reasoningEffortFromConfig(undefined)).toBeNull();
      expect(reasoningEffortFromConfig(null)).toBeNull();
      expect(reasoningEffortFromConfig({})).toBeNull();
      expect(reasoningEffortFromConfig({ agent: {} })).toBeNull();
      expect(reasoningEffortFromConfig({ agent: { reasoning_effort: "" } })).toBeNull();
      expect(reasoningEffortFromConfig({ agent: "nope" })).toBeNull();
    });
  });
});

describe("对话自己的思考强度", () => {
  it("读 model_config 里的档位，字符串和对象都认", () => {
    const config = { model: "m", reasoning_config: { enabled: true, effort: "high" } };
    expect(reasoningEffortFromSession({ model_config: JSON.stringify(config) })).toBe("high");
    expect(reasoningEffortFromSession({ model_config: config })).toBe("high");
  });

  it("关闭思考和没设置要分开，并保留 Core 下发的 ultra 与 disabled", () => {
    expect(reasoningEffortFromSession({ model_config: { reasoning_config: { enabled: false } } })).toBe("none");
    expect(reasoningEffortFromSession({ model_config: { reasoning_config: { effort: "disabled" } } })).toBe("none");
    expect(reasoningEffortFromSession({ model_config: { reasoning_config: { enabled: true, effort: "ultra" } } })).toBe("ultra");
    expect(reasoningEffortFromSession({ model_config: { model: "m" } })).toBeNull();
    expect(reasoningEffortFromSession({ model_config: "{坏的" })).toBeNull();
    expect(reasoningEffortFromSession({ model_config: null })).toBeNull();
    expect(reasoningEffortFromSession(undefined)).toBeNull();
  });

  it("记住并清除新对话里选的档位，并区分会话未改动与显式恢复跟随默认", () => {
    expect(readNewChatReasoningEffort()).toBeNull();
    rememberNewChatReasoningEffort("none");
    expect(readNewChatReasoningEffort()).toBe("none");
    clearNewChatReasoningEffort();
    expect(readNewChatReasoningEffort()).toBeNull();

    const store = createStore();
    expect(readPickedEffort(store.get(pickedEffortsAtom), ["s1"])).toEqual({ found: false, effort: null });
    store.set(pickedEffortsAtom, ["s1"], "high");
    expect(readPickedEffort(store.get(pickedEffortsAtom), ["s1"])).toEqual({ found: true, effort: "high" });
    store.set(pickedEffortsAtom, ["s1"], null);
    expect(readPickedEffort(store.get(pickedEffortsAtom), ["s1"])).toEqual({ found: true, effort: null });
    store.set(pickedEffortsAtom, ["s1"], undefined);
    expect(readPickedEffort(store.get(pickedEffortsAtom), ["s1"])).toEqual({ found: false, effort: null });
  });
});
