// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { scaleForShortcut } from "./interface-scale";

describe("global interface zoom shortcuts", () => {
  it.each([false, true])("uses the settings steps and respects both limits (mac=%s)", (mac) => {
    const key = (key: string, shiftKey = false) => new KeyboardEvent("keydown", { key, metaKey: mac, ctrlKey: !mac, shiftKey });
    expect(scaleForShortcut(key("="), "md", mac)).toBe("lg");
    expect(scaleForShortcut(key("+", true), "lg", mac)).toBe("xl");
    expect(scaleForShortcut(key("="), "xl", mac)).toBe("2xl");
    expect(scaleForShortcut(key("="), "2xl", mac)).toBe("2xl");
    expect(scaleForShortcut(key("-"), "lg", mac)).toBe("md");
    expect(scaleForShortcut(key("-"), "md", mac)).toBe("sm");
    expect(scaleForShortcut(key("-"), "sm", mac)).toBe("sm");
    expect(scaleForShortcut(key("0"), "2xl", mac)).toBe("md");
  });

  it("leaves typing, composition and unrelated shortcuts alone", () => {
    for (const keys of [{}, { ctrlKey: true, altKey: true }, { metaKey: true }, { ctrlKey: true, isComposing: true }, { ctrlKey: true, shiftKey: true }]) {
      expect(scaleForShortcut(new KeyboardEvent("keydown", { key: "=", ...keys }), "md", false)).toBeUndefined();
    }
  });
});
