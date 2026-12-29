// @vitest-environment jsdom
import { createStore } from "jotai";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { __resetUiStoreForTests, readUiValue } from "@/lib/ui-store";
import {
  CLASSIC_MODE_KEY,
  DEFAULT_CLASSIC_MODE,
  classicModeAtom,
  classicModeEnabledCount,
  hydratePersistedUiAtoms,
  isClassicModeAllOn,
} from "./ui";

beforeEach(() => {
  __resetUiStoreForTests({});
  document.documentElement.removeAttribute("data-classic-no-motion");
});

afterEach(() => {
  document.documentElement.removeAttribute("data-classic-no-motion");
});

describe("classicModeAtom persistence & DOM motion attribute sync", () => {
  it("persists classicMode flags to ui-store and toggles data-classic-no-motion on documentElement", () => {
    const store = createStore();
    expect(store.get(classicModeAtom)).toEqual(DEFAULT_CLASSIC_MODE);
    expect(document.documentElement.getAttribute("data-classic-no-motion")).toBeNull();

    store.set(classicModeAtom, { disableMessageMotion: true, escStopsGeneration: true });
    expect(store.get(classicModeAtom)).toEqual({
      ...DEFAULT_CLASSIC_MODE,
      disableMessageMotion: true,
      escStopsGeneration: true,
    });
    expect(classicModeEnabledCount(store.get(classicModeAtom))).toBe(2);
    expect(isClassicModeAllOn(store.get(classicModeAtom))).toBe(false);
    expect(document.documentElement.getAttribute("data-classic-no-motion")).toBe("true");
    expect(readUiValue(CLASSIC_MODE_KEY, null)).toEqual({
      ...DEFAULT_CLASSIC_MODE,
      disableMessageMotion: true,
      escStopsGeneration: true,
    });

    store.set(classicModeAtom, { disableMessageMotion: false });
    expect(document.documentElement.getAttribute("data-classic-no-motion")).toBeNull();
  });

  it("hydrates persisted classicMode flags and applies data-classic-no-motion via hydratePersistedUiAtoms", () => {
    __resetUiStoreForTests({
      [CLASSIC_MODE_KEY]: {
        escStopsGeneration: true,
        alwaysShowStopButton: true,
        keepMultilineOnBlur: true,
        disableMessageMotion: true,
        instantModelPicker: true,
      },
    });
    const store = createStore();
    hydratePersistedUiAtoms(store);

    expect(isClassicModeAllOn(store.get(classicModeAtom))).toBe(true);
    expect(document.documentElement.getAttribute("data-classic-no-motion")).toBe("true");
  });

  it("synchronizes data-classic-no-motion on profile switch / ui-store reload even when Settings is never mounted (P0-3)", () => {
    expect(document.documentElement.getAttribute("data-classic-no-motion")).toBeNull();

    // Switching to a profile whose ui-store has disableMessageMotion=true fires ui-store notify()
    __resetUiStoreForTests({
      [CLASSIC_MODE_KEY]: { disableMessageMotion: true },
    });
    expect(document.documentElement.getAttribute("data-classic-no-motion")).toBe("true");

    // Switching back to a profile with default classicMode clears data-classic-no-motion immediately
    __resetUiStoreForTests({});
    expect(document.documentElement.getAttribute("data-classic-no-motion")).toBeNull();
  });
});
