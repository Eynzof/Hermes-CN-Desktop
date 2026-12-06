import { afterEach, describe, expect, it, vi } from "vitest";
import { capturePermissionError, SAVED_MICROPHONE_BLOCK } from "./microphone-permission";

function desktop(platform: string, query: () => Promise<boolean>) {
  vi.stubGlobal("navigator", { platform, userAgent: "" });
  vi.stubGlobal("window", { __TAURI_INTERNALS__: {}, hermesDesktop: { getMicrophoneBlocked: query } });
}

afterEach(() => vi.unstubAllGlobals());

describe("microphone permission guidance", () => {
  it("distinguishes a saved WebView2 block from Windows privacy settings", async () => {
    const query = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    desktop("Win32", query);
    const denied = new DOMException("Permission denied", "NotAllowedError");
    expect((await capturePermissionError(denied))?.message).toBe(SAVED_MICROPHONE_BLOCK);
    expect((await capturePermissionError(denied))?.message).toMatch(/Windows 设置.*麦克风访问.*让桌面应用访问你的麦克风/);
  });

  it("reports when an old shell cannot read the saved permission", async () => {
    desktop("Win32", async () => { throw new Error("unknown command"); });
    expect((await capturePermissionError(new DOMException("", "SecurityError")))?.message).toContain("未能读取");
  });

  it("leaves device errors and other platforms to their existing handlers", async () => {
    const query = vi.fn().mockResolvedValue(true);
    desktop("Win32", query);
    for (const name of ["NotFoundError", "NotReadableError"]) {
      expect(await capturePermissionError(new DOMException("", name))).toBeUndefined();
    }
    desktop("MacIntel", query);
    expect(await capturePermissionError(new DOMException("", "NotAllowedError"))).toBeUndefined();
    expect(query).not.toHaveBeenCalled();
  });
});
