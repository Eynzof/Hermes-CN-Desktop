// @vitest-environment jsdom
import type { MouseEvent } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const tauriMocks = vi.hoisted(() => ({
  platform: "tauri" as "tauri" | "web",
  startDragging: vi.fn().mockResolvedValue(undefined),
  toggleMaximize: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/runtime", () => ({
  runtime: {
    get platform() {
      return tauriMocks.platform;
    },
  },
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    startDragging: tauriMocks.startDragging,
    toggleMaximize: tauriMocks.toggleMaximize,
  }),
}));

import {
  SHELL_TOP_DRAG_STRIP_HEIGHT,
  onShellTopStripDragMouseDown,
  onWindowDragMouseDown,
} from "./window-drag";

function makeMouseEvent(overrides: {
  clientY?: number;
  detail?: number;
  button?: number;
  target?: HTMLElement;
  nativeEvent?: Event;
} = {}): MouseEvent<HTMLElement> {
  const nativeEvent = overrides.nativeEvent ?? new Event("mousedown");
  return {
    button: overrides.button ?? 0,
    clientY: overrides.clientY ?? 16,
    detail: overrides.detail ?? 1,
    defaultPrevented: false,
    target: overrides.target ?? document.createElement("div"),
    nativeEvent,
  } as unknown as MouseEvent<HTMLElement>;
}

async function flushPromises() {
  await Promise.resolve();
  await Promise.resolve();
}

describe("window-drag", () => {
  beforeEach(() => {
    tauriMocks.platform = "tauri";
    tauriMocks.startDragging.mockClear();
    tauriMocks.toggleMaximize.mockClear();
    document.body.innerHTML = "";
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("drags window on blank area within top 44px strip and maximizes on double click", async () => {
    onShellTopStripDragMouseDown(makeMouseEvent({ clientY: 20, detail: 1 }));
    await vi.waitFor(() => {
      expect(tauriMocks.startDragging).toHaveBeenCalledTimes(1);
    });
    expect(tauriMocks.toggleMaximize).not.toHaveBeenCalled();

    onShellTopStripDragMouseDown(makeMouseEvent({ clientY: SHELL_TOP_DRAG_STRIP_HEIGHT, detail: 2 }));
    await vi.waitFor(() => {
      expect(tauriMocks.toggleMaximize).toHaveBeenCalledTimes(1);
    });
  });

  it("ignores clicks below the 44px strip, on interactive controls, or while a dialog/menu is open", async () => {
    onShellTopStripDragMouseDown(makeMouseEvent({ clientY: SHELL_TOP_DRAG_STRIP_HEIGHT + 1 }));
    await flushPromises();
    expect(tauriMocks.startDragging).not.toHaveBeenCalled();

    const btn = document.createElement("button");
    onShellTopStripDragMouseDown(makeMouseEvent({ clientY: 12, target: btn }));
    await flushPromises();
    expect(tauriMocks.startDragging).not.toHaveBeenCalled();

    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    document.body.appendChild(dialog);
    onShellTopStripDragMouseDown(makeMouseEvent({ clientY: 12 }));
    await flushPromises();
    expect(tauriMocks.startDragging).not.toHaveBeenCalled();
  });

  it("deduplicates nested mousedown handlers sharing the same native event", async () => {
    const sharedNative = new Event("mousedown");
    onWindowDragMouseDown(makeMouseEvent({ clientY: 16, detail: 2, nativeEvent: sharedNative }));
    onShellTopStripDragMouseDown(makeMouseEvent({ clientY: 16, detail: 2, nativeEvent: sharedNative }));
    await vi.waitFor(() => {
      expect(tauriMocks.toggleMaximize).toHaveBeenCalledTimes(1);
    });
  });
});
