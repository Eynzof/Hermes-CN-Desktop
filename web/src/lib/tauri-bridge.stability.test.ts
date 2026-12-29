// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installTauriBridge } from "./tauri-bridge";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

beforeEach(async () => {
  invoke.mockResolvedValueOnce({
    connectionMode: "managed", currentProfile: "default", backendReady: false, managedRuntimeDesiredState: "stopped",
  });
  await installTauriBridge();
  invoke.mockClear();
});

afterEach(() => {
  delete window.hermesDesktop;
  delete window.__HERMES_RUNTIME__;
  vi.restoreAllMocks();
});

describe("desktop stability IPC", () => {
  it("uses the native payloads, acknowledges exit and requests swaps on macOS only", async () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    const bridge = window.hermesDesktop!;
    await bridge.readClipboardFiles!();
    await bridge.webMemoryStatus!();
    await bridge.exitFlushAck!(false);
    await bridge.exitFlushAck!(true);
    await bridge.swapWebProcess!();
    expect(await bridge.setLowMemoryTarget!(true)).toBe(false);
    expect(invoke.mock.calls.map(([command, args]) => [command, args])).toEqual([
      ["read_clipboard_files", undefined], ["web_memory_status", undefined],
      ["exit_flush_ack", { done: false }], ["exit_flush_ack", { done: true }], ["swap_web_process", undefined],
    ]);
  });

  it("passes both WebView2 target levels and skips AppKit commands on Windows", async () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
    const bridge = window.hermesDesktop!;
    await bridge.setLowMemoryTarget!(true);
    await bridge.setLowMemoryTarget!(false);
    await bridge.exitFlushAck!(true);
    expect(await bridge.swapWebProcess!()).toBe(false);
    expect(invoke.mock.calls).toEqual([
      ["set_low_memory_target", { low: true }], ["set_low_memory_target", { low: false }],
    ]);
  });

  it("refuses remote file IPC and degrades safely if the runtime becomes web-only", async () => {
    const bridge = window.hermesDesktop!;
    window.__HERMES_RUNTIME__!.connectionMode = "remote";
    expect(await bridge.readClipboardFiles!()).toEqual([]);
    window.__HERMES_RUNTIME__ = { platform: "web" };
    expect(await bridge.webMemoryStatus!()).toBeNull();
    expect(await bridge.readClipboardFiles!()).toEqual([]);
    expect(await bridge.setLowMemoryTarget!(true)).toBe(false);
    expect(await bridge.swapWebProcess!()).toBe(false);
    await bridge.exitFlushAck!(true);
    expect(invoke).not.toHaveBeenCalled();
  });
});
