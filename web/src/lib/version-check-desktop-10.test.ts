import { afterEach, describe, expect, it, vi } from "vitest";
import {
  compatibilityRuleForDesktop,
  expectedCoreSeriesLabel,
  externalCoreSeriesForDesktop,
  isDesktopCoreCompatible,
} from "./version-compatibility";
import { resetVersionCheck, verifyBackendVersion } from "./version-check";

// Desktop 1.0 / 1.1 ship Core 1.0 (runtime-v1.0.3-cn.18 in v1.1.0) and accept only the 1.0
// series, for the managed runtime and for attached servers alike.
function stubTauriBackend(version: string) {
  vi.stubGlobal("window", {
    __TAURI_INTERNALS__: {},
    __HERMES_RUNTIME__: { platform: "tauri", apiBaseUrl: "http://127.0.0.1:9120" },
    location: { href: "http://localhost:9545/", protocol: "http:" },
    hermesDesktop: {
      windowType: "tauri",
      request: vi.fn(async () => ({
        ok: true,
        status: 200,
        statusText: "OK",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ version, name: "hermes-agent" }),
      })),
    },
  });
}

describe("Desktop 1.0 compatibility", () => {
  afterEach(() => {
    resetVersionCheck();
    vi.unstubAllGlobals();
  });

  it("accepts Core 1.0 only for Desktop 1.0 and 1.1", () => {
    expect(compatibilityRuleForDesktop("1.1.0")?.coreSeries).toEqual(["1.0"]);
    expect(isDesktopCoreCompatible("1.1.0", "1.0.3")).toBe(true);
    expect(isDesktopCoreCompatible("1.1.0-qa.1", "1.0.9")).toBe(true);
    expect(isDesktopCoreCompatible("1.1.0", "0.23.6")).toBe(false);
    expect(isDesktopCoreCompatible("1.1.0", "0.21.0")).toBe(false);
    expect(externalCoreSeriesForDesktop("1.1.0")).toEqual(["1.0"]);
    expect(expectedCoreSeriesLabel("1.1.0")).toBe("1.0.x");

    expect(compatibilityRuleForDesktop("1.0.0")?.coreSeries).toEqual(["1.0"]);
    expect(isDesktopCoreCompatible("1.0.0", "1.0.3")).toBe(true);
    expect(isDesktopCoreCompatible("1.0.0-qa.1", "1.0.9")).toBe(true);
    expect(isDesktopCoreCompatible("1.0.0", "0.23.6")).toBe(false);
    expect(isDesktopCoreCompatible("1.0.0", "0.21.0")).toBe(false);
    expect(externalCoreSeriesForDesktop("1.0.0")).toEqual(["1.0"]);
    expect(expectedCoreSeriesLabel("1.0.0")).toBe("1.0.x");
  });

  it("keeps the 0.9 rule for 0.9.x shells", () => {
    expect(isDesktopCoreCompatible("0.9.7", "0.21.0")).toBe(true);
    expect(isDesktopCoreCompatible("0.9.7", "0.23.6")).toBe(true);
    expect(isDesktopCoreCompatible("0.9.7", "1.0.3")).toBe(false);
  });

  it("passes the bundled 1.0 kernel and names 1.0.x when an old kernel answers", async () => {
    resetVersionCheck();
    stubTauriBackend("1.0.3");
    expect((await verifyBackendVersion(undefined, { connectionMode: "managed" })).kind).toBe("ok");

    resetVersionCheck();
    stubTauriBackend("0.23.6");
    expect(await verifyBackendVersion(undefined, { connectionMode: "managed" })).toMatchObject({
      kind: "mismatch",
      backendVersion: "0.23.6",
      seriesMismatch: true,
    });

    resetVersionCheck();
    stubTauriBackend("0.23.6");
    const external = await verifyBackendVersion(undefined, { connectionMode: "remote" });
    expect(external).toMatchObject({ kind: "deferred", reason: "external-backend-incompatible" });
    expect(JSON.stringify(external)).toContain("1.0.x");
  });
});
