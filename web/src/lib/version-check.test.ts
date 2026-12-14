import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  assertCompatible,
  ensureBackendCompatible,
  deferBackendVersionCheckForOfflineRuntime,
  expectedBackendVersion,
  getVersionCheckState,
  recordRuntimeKernelVersion,
  resetVersionCheck,
  verifyBackendVersion,
} from "./version-check";
import { EXPECTED_BACKEND_VERSION } from "./build-info";

// These cases pin the Desktop 0.9 rule (Core 0.21 / 0.23, official 0.21–0.23
// remotes), which 0.9.x shells still ship; Desktop 1.0 is covered in
// version-check-desktop-10.test.ts.
vi.mock("./build-info", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./build-info")>()),
  DESKTOP_VERSION: "0.9.7",
  EXPECTED_BACKEND_VERSION: "0.23.6",
}));

function stubDesktopRequest(response: unknown, status = 200) {
  const request = vi.fn(async () => ({
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? "OK" : "Not Found",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(response),
  }));
  window.hermesDesktop = {
    ...window.hermesDesktop,
    windowType: "tauri",
    request,
  };
  return request;
}

function stubDesktopRequestError(error: Error & { code?: string; kind?: string }) {
  const request = vi.fn(async () => {
    throw error;
  });
  window.hermesDesktop = {
    ...window.hermesDesktop,
    windowType: "tauri",
    request,
  };
  return request;
}

describe("version-check", () => {
  beforeEach(() => {
    resetVersionCheck();
    globalThis.fetch = vi.fn(async () => new Response("{}")) as unknown as typeof globalThis.fetch;
    vi.stubGlobal("window", {
      location: { href: "http://localhost:9545/", protocol: "http:" },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe("web mode", () => {
    it("skips the gate and marks state as ok", async () => {
      const state = await verifyBackendVersion();
      expect(state.kind).toBe("ok");
      expect(state).toMatchObject({ backendVersion: "web" });
      expect(globalThis.fetch).not.toHaveBeenCalled();
    });

    it("assertCompatible does not throw in web mode", () => {
      expect(() => assertCompatible()).not.toThrow();
      expect(getVersionCheckState().kind).toBe("ok");
    });
  });

  describe("tauri mode", () => {
    beforeEach(() => {
      vi.stubGlobal("window", {
        __TAURI_INTERNALS__: {},
        __HERMES_RUNTIME__: { platform: "tauri", apiBaseUrl: "http://127.0.0.1:9120" },
        location: { href: "http://localhost:9545/", protocol: "http:" },
      });
    });

    it("returns ok when backend version matches", async () => {
      const request = stubDesktopRequest({ version: EXPECTED_BACKEND_VERSION, name: "hermes-agent" });

      const state = await verifyBackendVersion();

      expect(state.kind).toBe("ok");
      expect(state).toMatchObject({ backendVersion: EXPECTED_BACKEND_VERSION });
      expect(request).toHaveBeenCalledWith({ path: "/api/version", method: "GET" });
      expect(globalThis.fetch).not.toHaveBeenCalled();
    });

    it("defers to recovery when the external backend version is unsupported", async () => {
      stubDesktopRequest({ version: "0.18.0", name: "hermes-agent" });

      const state = await verifyBackendVersion(undefined, { connectionMode: "remote" });

      expect(state).toMatchObject({
        kind: "deferred",
        reason: "external-backend-incompatible",
        detail: expect.stringContaining("0.18.0"),
      });
    });

    it("accepts another patch version in the compatible Core series for an external backend", async () => {
      stubDesktopRequest({ version: "0.21.9", name: "hermes-agent" });

      const state = await verifyBackendVersion(undefined, { connectionMode: "remote" });

      expect(state).toEqual({ kind: "ok", backendVersion: "0.21.9" });
    });

    it.each(["local", "remote"] as const)("accepts a newer stable patch on an external %s backend", async (connectionMode) => {
      const [major, minor, patch] = EXPECTED_BACKEND_VERSION.split(".").map(Number);
      const version = `${major}.${minor}.${patch + 5}`;
      stubDesktopRequest({ version });
      recordRuntimeKernelVersion("0.19.0");

      expect(await verifyBackendVersion(undefined, { connectionMode })).toEqual({ kind: "ok", backendVersion: version });
      expect(() => assertCompatible()).not.toThrow();
    });

    it("keeps the recorded managed install version exact", async () => {
      recordRuntimeKernelVersion(EXPECTED_BACKEND_VERSION);
      const [major, minor, patch] = EXPECTED_BACKEND_VERSION.split(".").map(Number);
      stubDesktopRequest({ version: `${major}.${minor}.${patch + 5}` });
      expect((await verifyBackendVersion(undefined, { connectionMode: "managed" })).kind).toBe("mismatch");
    });

    it("accepts a compatible managed patch while the install record is being refreshed", async () => {
      // Profile switches reset the probe before runtime status reloads its record.
      stubDesktopRequest({ version: "0.21.9" });
      expect(await verifyBackendVersion(undefined, { connectionMode: "managed" }))
        .toEqual({ kind: "ok", backendVersion: "0.21.9" });
    });

    it("keeps an explicit external version expectation exact", async () => {
      stubDesktopRequest({ version: "0.21.5" });
      expect((await verifyBackendVersion(undefined, { connectionMode: "remote", expectedVersion: "0.21.0" })).kind).toBe("deferred");
    });

    it("returns unavailable when /api/version is missing or unreachable", async () => {
      stubDesktopRequest({ detail: "not found" }, 404);

      const state = await verifyBackendVersion();

      expect(state.kind).toBe("unavailable");
      expect(getVersionCheckState()).toMatchObject({ kind: "unavailable" });
    });

    it.each([401, 403])("opens external auth recovery on HTTP %s", async (status) => {
      stubDesktopRequest({ detail: "authentication required" }, status);

      const state = await verifyBackendVersion(undefined, { connectionMode: "remote" });

      expect(state).toEqual({
        kind: "deferred",
        reason: "external-backend-auth-required",
      });
      expect(() => assertCompatible()).not.toThrow();
    });

    it("opens external connection recovery for a machine-readable reachability failure", async () => {
      const error = Object.assign(new Error("Dashboard not reachable"), {
        code: "dashboard_unreachable",
        kind: "dashboard",
      });
      stubDesktopRequestError(error);

      const state = await verifyBackendVersion(undefined, { connectionMode: "local" });

      expect(state).toEqual({
        kind: "deferred",
        reason: "external-backend-unreachable",
      });
      expect(() => assertCompatible()).not.toThrow();
    });

    it("keeps the same reachability failure fatal for managed runtime", async () => {
      const error = Object.assign(new Error("Dashboard not reachable"), {
        code: "dashboard_unreachable",
        kind: "dashboard",
      });
      stubDesktopRequestError(error);

      const state = await verifyBackendVersion(undefined, { connectionMode: "managed" });

      expect(state).toMatchObject({
        kind: "unavailable",
        reason: "Dashboard not reachable",
      });
    });

    it("keeps recovery available when both external version endpoints are missing", async () => {
      stubDesktopRequest({ detail: "not found" }, 404);

      const state = await verifyBackendVersion(undefined, { connectionMode: "remote" });

      expect(state).toMatchObject({ kind: "deferred", reason: "external-backend-version-unavailable", detail: expect.stringContaining("HTTP 404") });
    });

    it("preserves external recovery semantics when an unchecked request triggers revalidation", async () => {
      const fatalErrorAndExit = vi.fn(() => new Promise<never>(() => {}));
      vi.stubGlobal("window", {
        __TAURI_INTERNALS__: {},
        __HERMES_RUNTIME__: {
          platform: "tauri",
          connectionMode: "remote",
          apiBaseUrl: "https://remote.example.com",
        },
        hermesDesktop: { windowType: "tauri", fatalErrorAndExit },
        location: { href: "hermesui://localhost/index.html", protocol: "hermesui:" },
      });
      stubDesktopRequest({ error: "unauthenticated" }, 401);

      await ensureBackendCompatible();
      await vi.waitFor(() => {
        expect(getVersionCheckState()).toEqual({
          kind: "deferred",
          reason: "external-backend-auth-required",
        });
      });
      expect(fatalErrorAndExit).not.toHaveBeenCalled();
    });

    it("assertCompatible throws on mismatch and invokes fatal dialog", async () => {
      const fatalErrorAndExit = vi.fn(() => new Promise<never>(() => {}));
      vi.stubGlobal("window", {
        __TAURI_INTERNALS__: {},
        __HERMES_RUNTIME__: { platform: "tauri", apiBaseUrl: "http://127.0.0.1:9120" },
        hermesDesktop: { windowType: "tauri", fatalErrorAndExit },
        location: { href: "http://localhost:9545/", protocol: "http:" },
      });

      stubDesktopRequest({ version: "0.18.0", name: "hermes-agent" });
      await verifyBackendVersion();

      expect(() => assertCompatible()).toThrow(/backend version mismatch/);
      expect(fatalErrorAndExit).toHaveBeenCalledWith({
        title: "版本不匹配",
        message: expect.stringContaining("当前桌面端兼容的内核版本"),
      });
    });

    it("assertCompatible throws when backend version is unavailable", async () => {
      const fatalErrorAndExit = vi.fn(() => new Promise<never>(() => {}));
      vi.stubGlobal("window", {
        __TAURI_INTERNALS__: {},
        __HERMES_RUNTIME__: { platform: "tauri", apiBaseUrl: "http://127.0.0.1:9120" },
        hermesDesktop: { windowType: "tauri", fatalErrorAndExit },
        location: { href: "http://localhost:9545/", protocol: "http:" },
      });

      stubDesktopRequest({ detail: "not found" }, 404);
      await verifyBackendVersion();

      expect(() => assertCompatible()).toThrow(/backend version unavailable/);
      expect(fatalErrorAndExit).not.toHaveBeenCalled();
    });

    it("resetVersionCheck resets state to unchecked", async () => {
      stubDesktopRequest({ version: EXPECTED_BACKEND_VERSION, name: "hermes-agent" });
      await verifyBackendVersion();
      expect(getVersionCheckState().kind).toBe("ok");

      resetVersionCheck();

      expect(getVersionCheckState()).toEqual({ kind: "unchecked" });
    });

    it("allows recovery UI calls while the managed runtime is intentionally offline", () => {
      deferBackendVersionCheckForOfflineRuntime();

      expect(getVersionCheckState()).toEqual({
        kind: "deferred",
        reason: "managed-runtime-offline",
      });
      expect(() => assertCompatible()).not.toThrow();
    });

    it("prefers the recorded runtime kernel version over the baked constant", async () => {
      recordRuntimeKernelVersion("0.21.1");
      expect(expectedBackendVersion()).toBe("0.21.1");
      stubDesktopRequest({ version: "0.21.1", name: "hermes-agent" });

      const state = await verifyBackendVersion();

      expect(state.kind).toBe("ok");
      expect(state).toMatchObject({ backendVersion: "0.21.1" });
    });

    it.each([
      ["0.24.0", "0.24.0", "当前桌面端兼容的内核版本：0.21.x / 0.23.x"],
      ["0.21.0", "0.21.1", "内核安装记录中的版本：0.21.0"],
      ["0.21.0", "0.24.0", "当前桌面端兼容的内核版本：0.21.x / 0.23.x"],
    ])("explains a managed mismatch for record %s and backend %s", async (record, actual, expectedLine) => {
      const fatalErrorAndExit = vi.fn(() => new Promise<never>(() => {}));
      stubDesktopRequest({ version: actual, name: "hermes-agent" });
      Object.assign(window.hermesDesktop!, { fatalErrorAndExit });
      recordRuntimeKernelVersion(record);
      await verifyBackendVersion(undefined, { connectionMode: "managed" });

      expect(() => assertCompatible()).toThrow(`backend version mismatch: expected ${record}, got ${actual}`);
      expect(fatalErrorAndExit).toHaveBeenCalledWith({
        title: "版本不匹配",
        message: expect.stringContaining(`${expectedLine}\n内核实际版本：${actual}\n`),
      });
    });

    it("keeps the managed runtime install record as an exact integrity check", async () => {
      recordRuntimeKernelVersion("0.21.0");
      stubDesktopRequest({ version: "0.21.1", name: "hermes-agent" });

      const state = await verifyBackendVersion(undefined, { connectionMode: "managed" });

      expect(state).toMatchObject({
        kind: "mismatch",
        backendVersion: "0.21.1",
        expectedVersion: "0.21.0",
      });
    });

    it("does not fall back to a CORS-bound browser fetch when the IPC bridge is missing", async () => {
      const state = await verifyBackendVersion();

      expect(state).toEqual({ kind: "unavailable", reason: "desktop IPC bridge unavailable" });
      expect(globalThis.fetch).not.toHaveBeenCalled();
    });

    it("falls back to the baked constant when no kernel version is recorded", () => {
      resetVersionCheck();
      expect(expectedBackendVersion()).toBe(EXPECTED_BACKEND_VERSION);
    });

    it("resetVersionCheck clears the recorded kernel version", () => {
      recordRuntimeKernelVersion("0.21.1");
      resetVersionCheck();
      expect(expectedBackendVersion()).toBe(EXPECTED_BACKEND_VERSION);
    });
  });
});
