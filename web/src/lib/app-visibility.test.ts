// @vitest-environment jsdom
import { focusManager } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  __resetAppVisibilityForTests,
  installAppVisibility,
  isAppVisible,
  setNativeWindowHidden,
  subscribeAppVisibility,
} from "./app-visibility";

function setDocumentVisibility(state: DocumentVisibilityState) {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);
  document.dispatchEvent(new Event("visibilitychange"));
}

afterEach(() => {
  vi.restoreAllMocks();
  __resetAppVisibilityForTests();
  focusManager.setFocused(undefined);
});

describe("app visibility", () => {
  it("is hidden when the document is hidden or the native window is minimized", () => {
    const seen: boolean[] = [];
    subscribeAppVisibility((visible) => seen.push(visible));
    expect(isAppVisible()).toBe(true);

    setDocumentVisibility("hidden");
    setDocumentVisibility("visible");
    setNativeWindowHidden(true);
    expect(isAppVisible()).toBe(false);
    setNativeWindowHidden(false);

    expect(seen).toEqual([false, true, false, true]);
  });

  it("only notifies on real changes", () => {
    const listener = vi.fn();
    subscribeAppVisibility(listener);
    setNativeWindowHidden(false);
    setDocumentVisibility("visible");
    expect(listener).not.toHaveBeenCalled();
  });

  it("drives TanStack's focusManager so refetchInterval queries pause while hidden", () => {
    installAppVisibility();
    expect(focusManager.isFocused()).toBe(true);
    setNativeWindowHidden(true);
    expect(focusManager.isFocused()).toBe(false);
    setNativeWindowHidden(false);
    expect(focusManager.isFocused()).toBe(true);
  });
});
