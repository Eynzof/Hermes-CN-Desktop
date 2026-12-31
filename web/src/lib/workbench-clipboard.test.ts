// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { copyTextToClipboard } from "./workbench-clipboard";

const tauriWriteText = vi.hoisted(() => vi.fn(async (_text: string) => {}));

vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  writeText: (text: string) => tauriWriteText(text),
}));

afterEach(() => {
  tauriWriteText.mockReset().mockResolvedValue(undefined);
  delete window.__TAURI_INTERNALS__;
  delete window.__HERMES_RUNTIME__;
  vi.restoreAllMocks();
});

describe("workbench-clipboard copyTextToClipboard (P2-02)", () => {
  it("prefers @tauri-apps/plugin-clipboard-manager in Tauri runtime without invoking navigator.clipboard.writeText", async () => {
    window.__TAURI_INTERNALS__ = {};
    window.__HERMES_RUNTIME__ = { platform: "tauri" };
    const webWriteText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: webWriteText },
    });

    const ok = await copyTextToClipboard("native-clipboard-text");
    expect(ok).toBe(true);
    expect(tauriWriteText).toHaveBeenCalledTimes(1);
    expect(tauriWriteText).toHaveBeenCalledWith("native-clipboard-text");
    expect(webWriteText).not.toHaveBeenCalled();
  });

  it("falls back to navigator.clipboard.writeText when Tauri clipboard plugin fails", async () => {
    window.__HERMES_RUNTIME__ = { platform: "tauri" };
    tauriWriteText.mockRejectedValueOnce(new Error("plugin failed"));
    const webWriteText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: webWriteText },
    });

    const ok = await copyTextToClipboard("fallback-text");
    expect(ok).toBe(true);
    expect(tauriWriteText).toHaveBeenCalledTimes(1);
    expect(webWriteText).toHaveBeenCalledWith("fallback-text");
  });

  it("uses navigator.clipboard.writeText directly in non-Tauri browser mode", async () => {
    window.__HERMES_RUNTIME__ = { platform: "web" };
    const webWriteText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: webWriteText },
    });

    const ok = await copyTextToClipboard("browser-text");
    expect(ok).toBe(true);
    expect(tauriWriteText).not.toHaveBeenCalled();
    expect(webWriteText).toHaveBeenCalledWith("browser-text");
  });
});
