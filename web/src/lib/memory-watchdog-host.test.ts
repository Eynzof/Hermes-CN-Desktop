// @vitest-environment jsdom
import { getDefaultStore } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chatRuntimeBySessionAtom, EMPTY_CHAT_RUNTIME } from "@/stores/chat";
import { previewEditorDirtyAtom } from "@/stores/preview-rail";
import { setNativeWindowHidden } from "./app-visibility";
import { registerDraftFlusher } from "./exit-flush-host";
import { writeWatchdogEnabled } from "./memory-watchdog";
import { installMemoryWatchdogHost } from "./memory-watchdog-host";
import type { WebMemory } from "./runtime";

const GiB = 1024 ** 3;
const minute = 60_000;
const over = { ram: 8 * GiB, footprint: 2 * GiB };
const measure = vi.fn<() => Promise<WebMemory | null>>();
const target = vi.fn<(low: boolean) => Promise<boolean>>();
const swap = vi.fn<() => Promise<boolean>>();
const background = vi.fn();
const idle = { activeTurns: 0, activities: [], sleepGuard: { activeWorkLeases: 0, externalActiveTasks: 0 } };
const history = () => JSON.parse(localStorage.getItem("hermes.memory-watchdog.release.v1") ?? "null");
const clock = (minutes = 0) => vi.advanceTimersByTimeAsync(minutes * minute);
const store = getDefaultStore();
let stop = () => {};

function start(os = "MacIntel") {
  vi.spyOn(navigator, "platform", "get").mockReturnValue(os);
  stop = installMemoryWatchdogHost();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-01T10:00:00Z"));
  // jsdom otherwise inherits the host OS ("darwin" contains "win").
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("WebView");
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  measure.mockReset().mockResolvedValue(over);
  target.mockReset().mockResolvedValue(true);
  swap.mockReset().mockResolvedValue(true);
  background.mockReset().mockResolvedValue(idle);
  window.__HERMES_RUNTIME__ = { platform: "tauri" };
  window.hermesDesktop = {
    webMemoryStatus: measure, setLowMemoryTarget: target, swapWebProcess: swap, backgroundStatus: background,
  } as unknown as Window["hermesDesktop"];
});

afterEach(() => {
  stop();
  stop = () => {};
  store.set(chatRuntimeBySessionAtom, {});
  store.set(previewEditorDirtyAtom, false);
  setNativeWindowHidden(false);
  delete window.hermesDesktop;
  delete window.__HERMES_RUNTIME__;
  vi.restoreAllMocks();
  vi.useRealTimers();
  localStorage.clear();
  document.body.replaceChildren();
});

describe("WebView memory host", () => {
  it("flushes and persists the cooldown before invoking WebKit, then waits for the replacement page's first valid sample", async () => {
    const releaseAt = Date.now() + 5 * minute;
    let recorded: unknown;
    const flush = vi.fn();
    const unregister = registerDraftFlusher(flush);
    swap.mockImplementation(async () => {
      recorded = history();
      return true;
    });
    start();
    setNativeWindowHidden(true);
    await clock(4);
    expect(swap).not.toHaveBeenCalled();
    await clock(1);
    unregister();
    expect(flush).toHaveBeenCalledBefore(swap);
    expect(recorded).toEqual({ lastReleaseAt: releaseAt, lastAfter: 0, awaitingAfter: true });
    await clock(2);
    expect(history().lastAfter).toBe(0);
    expect(swap).toHaveBeenCalledOnce();

    stop();
    measure.mockResolvedValueOnce(null).mockResolvedValueOnce({ ...over, footprint: GiB / 2 });
    start();
    await clock();
    expect(history().awaitingAfter).toBe(true);
    await clock(1);
    expect(history()).toEqual({ lastReleaseAt: releaseAt, lastAfter: GiB / 2, awaitingAfter: false });
    await clock(26);
    expect(swap).toHaveBeenCalledOnce();
    await clock(1);
    expect(swap).toHaveBeenCalledTimes(2);
  });

  it("rolls back a refused swap and does not release if storage cannot commit", async () => {
    swap.mockResolvedValueOnce(false);
    start();
    window.dispatchEvent(new Event("blur"));
    await clock(5);
    expect(swap).toHaveBeenCalledOnce();
    expect(history()).toBeNull();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
    await clock(2);
    expect(swap).toHaveBeenCalledOnce();
  });

  it("aborts a swap on a failed flush or a return to the foreground while flushing", async () => {
    const fail = registerDraftFlusher(async () => { throw new Error("disk"); });
    start();
    window.dispatchEvent(new Event("blur"));
    await clock(5);
    fail();
    expect(swap).not.toHaveBeenCalled();
    const back = registerDraftFlusher(() => { window.dispatchEvent(new Event("focus")); });
    await clock(1);
    back();
    expect(swap).not.toHaveBeenCalled();
    expect(history()).toBeNull();
  });

  it("checks unfocused sessions, background work, editors, dialogs and recording before swapping", async () => {
    start();
    setNativeWindowHidden(true);
    store.set(chatRuntimeBySessionAtom, { other: { ...EMPTY_CHAT_RUNTIME, streamStatus: "streaming" } });
    await clock(5);
    expect(swap).not.toHaveBeenCalled();
    store.set(previewEditorDirtyAtom, true);
    store.set(chatRuntimeBySessionAtom, {});
    await clock(1);
    document.body.innerHTML = '<div role="dialog"></div>';
    store.set(previewEditorDirtyAtom, false);
    await clock(1);
    document.body.innerHTML = '<div data-update-blocked="true"></div>';
    await clock(1);
    document.body.replaceChildren();
    background.mockResolvedValue({ ...idle, activeTurnsUnknown: true });
    await clock(1);
    background.mockResolvedValue({ ...idle, activeTurns: 1 });
    await clock(1);
    expect(swap).not.toHaveBeenCalled();
    background.mockResolvedValue(idle);
    await clock(1);
    expect(swap).toHaveBeenCalledOnce();
  });

  it("keeps Windows Low below budget until focus returns and observes the cooldown", async () => {
    start("Win32");
    window.dispatchEvent(new Event("blur"));
    await clock(5);
    expect(target.mock.calls).toEqual([[true]]);
    measure.mockResolvedValue({ ...over, footprint: GiB / 2 });
    await clock(2);
    expect(target.mock.calls).toEqual([[true]]);
    window.dispatchEvent(new Event("focus"));
    await clock();
    expect(target.mock.calls).toEqual([[true], [false]]);
    measure.mockResolvedValue(over);
    window.dispatchEvent(new Event("blur"));
    await clock(5);
    expect(target.mock.calls).toEqual([[true], [false]]);
    expect(swap).not.toHaveBeenCalled();
  });

  it("restores Normal immediately on streaming activity, including during a pending Low request", async () => {
    let resolve!: (value: boolean) => void;
    target.mockImplementationOnce(() => new Promise<boolean>((done) => { resolve = done; }));
    start("Win32");
    setNativeWindowHidden(true);
    await clock(5);
    store.set(chatRuntimeBySessionAtom, { other: { ...EMPTY_CHAT_RUNTIME, streamStatus: "connecting" } });
    expect(target.mock.calls).toEqual([[true], [false]]);
    resolve(true);
    await clock(1);
    window.dispatchEvent(new Event("focus"));
    await clock();
    expect(target.mock.calls).toEqual([[true], [false]]);
  });

  it("resets foreground idle time on input and restores Normal on the next key", async () => {
    start("Win32");
    await clock(19);
    window.dispatchEvent(new Event("wheel"));
    await clock(19);
    expect(target).not.toHaveBeenCalled();
    await clock(1);
    expect(target.mock.calls).toEqual([[true]]);
    window.dispatchEvent(new Event("keydown"));
    expect(target.mock.calls).toEqual([[true], [false]]);
  });

  it("respects the opt-out and does not install native polling on web or Linux", async () => {
    writeWatchdogEnabled(false);
    start();
    await clock(21);
    expect(swap).not.toHaveBeenCalled();
    expect(measure).not.toHaveBeenCalled();
    stop();
    writeWatchdogEnabled(true);
    start("Linux");
    window.__HERMES_RUNTIME__ = { platform: "web" };
    start("MacIntel");
    await clock(21);
    expect(measure).not.toHaveBeenCalled();
  });
});
