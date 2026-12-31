import { afterEach, describe, expect, it, vi } from "vitest";
import { normalizeExternalUrl, openExternalUrl, setPreviewOrigin } from "./external-links";

afterEach(() => {
  delete (globalThis as any).window;
});

describe("external-links", () => {
  it("normalizes safe browser URLs", () => {
    expect(normalizeExternalUrl(" https://hermesagent.org.cn/docs?q=1 ")).toBe(
      "https://hermesagent.org.cn/docs?q=1",
    );
    expect(normalizeExternalUrl("http://example.com")).toBe("http://example.com/");
    expect(normalizeExternalUrl("mailto:hello@example.com")).toBe("mailto:hello@example.com");
    expect(normalizeExternalUrl("obsidian://open?vault=Hermes&file=Twitter%20%E6%97%B6%E9%97%B4%E7%BA%BF")).toBe(
      "obsidian://open?vault=Hermes&file=Twitter%20%E6%97%B6%E9%97%B4%E7%BA%BF",
    );
    expect(
      normalizeExternalUrl(
        "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_LocalNetwork",
      ),
    ).toBe(
      "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_LocalNetwork",
    );
  });

  it("rejects non-browser schemes", () => {
    expect(normalizeExternalUrl("file:///etc/passwd")).toBeNull();
    expect(normalizeExternalUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeExternalUrl("tauri://localhost")).toBeNull();
    expect(normalizeExternalUrl("obsidian:open")).toBeNull();
    expect(
      normalizeExternalUrl(
        "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_AllFiles",
      ),
    ).toBeNull();
    expect(normalizeExternalUrl("/about")).toBeNull();
  });

  it("uses the desktop opener before falling back to window.open", async () => {
    const desktopOpen = vi.fn().mockResolvedValue({ ok: true });
    const fallbackOpen = vi.fn();
    (globalThis as any).window = {
      hermesDesktop: { openExternalUrl: desktopOpen },
      open: fallbackOpen,
    };

    await expect(openExternalUrl("https://hermesagent.org.cn")).resolves.toBe(true);

    expect(desktopOpen).toHaveBeenCalledWith({ url: "https://hermesagent.org.cn/" });
    expect(fallbackOpen).not.toHaveBeenCalled();
  });
});

it("never hands a preview capability to the external browser", () => {
  for (const kind of ["p","w","m"]) {
    expect(normalizeExternalUrl(`http://127.0.0.1:43219/${kind}/abcd/item`)).toBeNull();
  }
  setPreviewOrigin("http://127.0.0.1:43219/w/test");
  expect(normalizeExternalUrl("http://127.0.0.1:43219/anything")).toBeNull();
  expect(normalizeExternalUrl("http://127.0.0.1:9120/dashboard")).toBe("http://127.0.0.1:9120/dashboard");
});

it("ignores malformed preview origins without losing a valid guard", () => {
  setPreviewOrigin("http://127.0.0.1:48125");
  expect(setPreviewOrigin("://bad origin")).toBeNull();
  expect(setPreviewOrigin("https://example.net")).toBeNull();
  expect(normalizeExternalUrl("http://127.0.0.1:48125/inline.html")).toBeNull();
});
