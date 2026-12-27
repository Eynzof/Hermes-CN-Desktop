import { createStore } from "jotai";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_THEME_CONFIG,
  PRIMARY_THEMES,
  SCALE_FACTORS,
  applyThemeToDOM,
  hydrateThemeAtom,
  normalizeThemeConfig,
  normalizeThemeVariant,
  themeAtom,
} from "@hermes/shared-ui";

describe("theme defaults and legacy migration", () => {
  it("defaults to community light when no skin is stored", () => {
    expect(PRIMARY_THEMES).toEqual(["light-modern", "dark-modern"]);
    expect(DEFAULT_THEME_CONFIG).toEqual({ theme: "light-modern", density: "comfortable", scale: "md" });
    expect(normalizeThemeConfig(undefined)).toEqual(DEFAULT_THEME_CONFIG);
  });

  it("keeps the two canonical community themes", () => {
    expect(normalizeThemeConfig({ theme: "light-modern", density: "compact" })).toEqual({
      theme: "light-modern",
      density: "compact",
      scale: "md",
    });
    expect(normalizeThemeConfig({ theme: "dark-modern" })).toEqual({
      theme: "dark-modern",
      density: "comfortable",
      scale: "md",
    });
  });

  it("migrates legacy light and dark theme IDs cleanly onto the two community themes", () => {
    expect(normalizeThemeVariant("light")).toBe("light-modern");
    expect(normalizeThemeVariant("dark")).toBe("dark-modern");
    expect(normalizeThemeVariant("dracula")).toBe("dark-modern");
    expect(normalizeThemeVariant("catppuccin-mocha")).toBe("dark-modern");
    expect(normalizeThemeVariant("catppuccin")).toBe("dark-modern");
    expect(normalizeThemeVariant(" Dracula ")).toBe("dark-modern");

    expect(normalizeThemeConfig({ theme: "light" as never, density: "compact" })).toEqual({
      theme: "light-modern",
      density: "compact",
      scale: "md",
    });
    expect(normalizeThemeConfig({ theme: "dark" as never, density: "compact" })).toEqual({
      theme: "dark-modern",
      density: "compact",
      scale: "md",
    });
    expect(normalizeThemeConfig({ theme: "dracula" as never })).toEqual({
      theme: "dark-modern",
      density: "comfortable",
      scale: "md",
    });
    expect(normalizeThemeConfig({ theme: "catppuccin-mocha" as never })).toEqual({
      theme: "dark-modern",
      density: "comfortable",
      scale: "md",
    });
  });

  it("falls back to community light for unsupported stored skins", () => {
    expect(normalizeThemeConfig({ theme: "legacy" as never, density: "tiny" as never })).toEqual(DEFAULT_THEME_CONFIG);
    expect(normalizeThemeVariant(null)).toBe("light-modern");
    expect(normalizeThemeVariant(123)).toBe("light-modern");
  });

  it("persists normalized theme back to UI store when hydrating a legacy theme ID", () => {
    const attrs = new Map<string, string>();
    const style = new Map<string, string>();
    (globalThis as { document?: unknown }).document = {
      documentElement: {
        setAttribute: (k: string, v: string) => attrs.set(k, v),
        style: {
          setProperty: (k: string, v: string) => style.set(k, v),
          removeProperty: (k: string) => style.delete(k),
        },
      },
    };
    const written: Array<[string, unknown]> = [];
    (globalThis as any).__HERMES_UI_STORE__ = {
      set: (k: string, v: unknown) => written.push([k, v]),
    };

    try {
      const store = createStore();
      store.set(hydrateThemeAtom, { theme: "dracula" as never, density: "compact", scale: "lg" });
      expect(store.get(themeAtom)).toEqual({ theme: "dark-modern", density: "compact", scale: "lg" });
      expect(attrs.get("data-theme")).toBe("dark-modern");
      expect(written).toEqual([["hermes-theme", { theme: "dark-modern", density: "compact", scale: "lg" }]]);
    } finally {
      delete (globalThis as { document?: unknown }).document;
      delete (globalThis as any).__HERMES_UI_STORE__;
    }
  });

  it("keeps a supported interface scale and falls back for unknown values", () => {
    expect(normalizeThemeConfig({ scale: "xl" }).scale).toBe("xl");
    expect(normalizeThemeConfig({ scale: "huge" as never }).scale).toBe("md");
  });
});

describe("applyThemeToDOM interface scaling", () => {
  const style = new Map<string, string>();
  const attrs = new Map<string, string>();
  const root = {
    setAttribute: (key: string, value: string) => attrs.set(key, value),
    style: {
      setProperty: (key: string, value: string) => style.set(key, value),
      removeProperty: (key: string) => style.delete(key),
    },
  };

  beforeEach(() => {
    style.clear();
    attrs.clear();
    (globalThis as { document?: unknown }).document = { documentElement: root };
  });

  afterEach(() => {
    delete (globalThis as { document?: unknown }).document;
    delete (globalThis as { hermesDesktop?: unknown }).hermesDesktop;
  });

  it("drives the native webview page zoom (not CSS zoom) when the desktop bridge is present", () => {
    const zooms: number[] = [];
    (globalThis as { hermesDesktop?: unknown }).hermesDesktop = {
      setUiZoom: (factor: number) => zooms.push(factor),
    };

    applyThemeToDOM({ theme: "light-modern", density: "comfortable", scale: "2xl" });

    // Native page zoom reflows the viewport, so the bug-prone CSS `zoom` must NOT
    // be set — otherwise the two would compound and the shell would still overflow.
    expect(zooms).toEqual([SCALE_FACTORS["2xl"]]); // 1.5
    expect(style.has("zoom")).toBe(false);
    expect(attrs.get("data-scale")).toBe("2xl");
  });

  it("falls back to CSS zoom only in a plain browser (no desktop bridge)", () => {
    applyThemeToDOM({ theme: "light-modern", density: "comfortable", scale: "2xl" });
    expect(style.get("zoom")).toBe(String(SCALE_FACTORS["2xl"]));
  });

  it("removes the CSS zoom override at 100%", () => {
    style.set("zoom", "1.5");
    applyThemeToDOM({ theme: "light-modern", density: "comfortable", scale: "md" });
    expect(style.has("zoom")).toBe(false);
  });
});
