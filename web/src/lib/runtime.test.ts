import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runtime } from "./runtime";
import {
  deferBackendVersionCheckForOfflineRuntime,
  getVersionCheckState,
  resetVersionCheck,
} from "./version-check";

beforeEach(() => {
  resetVersionCheck();
  (globalThis as any).window = {
    dispatchEvent: () => true,
    __HERMES_RUNTIME__: {
      platform: "tauri",
      apiBaseUrl: "http://old",
      gatewayUrl: "ws://old/api/ws",
      sessionToken: "old-token",
      currentProfile: "default",
    },
  };
});

afterEach(() => {
  delete (globalThis as any).window;
});

describe("runtime.applyConfigMigrationResult", () => {
  it("updates runtime URLs, token and active profile after migration", () => {
    runtime.applyConfigMigrationResult({
      ok: true,
      targetProfileName: "imported",
      apiBaseUrl: "http://new",
      gatewayUrl: "ws://new/api/ws",
      sessionToken: "new-token",
      importedEntries: ["config.yaml"],
      warnings: [],
    });

    expect(window.__HERMES_RUNTIME__).toMatchObject({
      apiBaseUrl: "http://new",
      dashboardApiBaseUrl: "http://new",
      gatewayUrl: "ws://new/api/ws",
      sessionToken: "new-token",
      currentProfile: "imported",
    });
  });

  it("keeps dev relative API mode while remembering the dashboard origin", () => {
    delete window.__HERMES_RUNTIME__?.apiBaseUrl;

    runtime.applyConfigMigrationResult({
      ok: true,
      targetProfileName: "imported",
      apiBaseUrl: "http://new",
      gatewayUrl: "ws://new/api/ws",
      sessionToken: "new-token",
      importedEntries: ["config.yaml"],
      warnings: [],
    });

    expect(window.__HERMES_RUNTIME__).toMatchObject({
      dashboardApiBaseUrl: "http://new",
      gatewayUrl: "ws://new/api/ws",
      sessionToken: "new-token",
      currentProfile: "imported",
    });
    expect(window.__HERMES_RUNTIME__?.apiBaseUrl).toBeUndefined();
  });

  it("ignores failed migration results", () => {
    runtime.applyConfigMigrationResult({
      ok: false,
      targetProfileName: "imported",
      importedEntries: [],
      warnings: [],
      error: "failed",
    });

    expect(window.__HERMES_RUNTIME__?.currentProfile).toBe("default");
  });
});

describe("runtime.applyBackupImportResult", () => {
  it("updates runtime URLs, token and active profile after backup import", () => {
    runtime.applyBackupImportResult({
      ok: true,
      canceled: false,
      targetProfileName: "restored-default",
      apiBaseUrl: "http://new",
      gatewayUrl: "ws://new/api/ws",
      sessionToken: "new-token",
      importedEntries: ["config.yaml", "sessions"],
      fileCount: 2,
      totalBytes: 128,
      warnings: [],
    });

    expect(window.__HERMES_RUNTIME__).toMatchObject({
      apiBaseUrl: "http://new",
      dashboardApiBaseUrl: "http://new",
      gatewayUrl: "ws://new/api/ws",
      sessionToken: "new-token",
      currentProfile: "restored-default",
    });
  });

  it("ignores failed backup imports", () => {
    runtime.applyBackupImportResult({
      ok: false,
      canceled: false,
      targetProfileName: "restored-default",
      importedEntries: [],
      fileCount: 0,
      totalBytes: 0,
      warnings: [],
      error: "failed",
    });

    expect(window.__HERMES_RUNTIME__?.currentProfile).toBe("default");
  });

  it("refreshes connection but keeps profile after recovered backup import failures", () => {
    runtime.applyBackupImportResult({
      ok: false,
      canceled: false,
      targetProfileName: "restored-default",
      apiBaseUrl: "http://recovered",
      gatewayUrl: "ws://recovered/api/ws",
      sessionToken: "recovered-token",
      importedEntries: ["config.yaml"],
      fileCount: 1,
      totalBytes: 64,
      warnings: [],
      error: "target failed",
      recoveredPreviousProfile: true,
    });

    expect(window.__HERMES_RUNTIME__).toMatchObject({
      apiBaseUrl: "http://recovered",
      dashboardApiBaseUrl: "http://recovered",
      gatewayUrl: "ws://recovered/api/ws",
      sessionToken: "recovered-token",
      currentProfile: "default",
    });
  });

  it("updates only active profile on soft-switched backup import without replacing gateway URLs or token", () => {
    window.__HERMES_RUNTIME__ = {
      platform: "tauri",
      apiBaseUrl: "http://127.0.0.1:49152",
      dashboardApiBaseUrl: "http://127.0.0.1:49152",
      gatewayUrl: "ws://127.0.0.1:49152/api/ws",
      sessionToken: "keep-existing",
      currentProfile: "default",
      nativeGateway: true,
    };

    runtime.applyBackupImportResult({
      ok: true,
      canceled: false,
      targetProfileName: "restored-work",
      apiBaseUrl: "http://other",
      gatewayUrl: "ws://other/api/ws",
      importedEntries: ["config.yaml"],
      fileCount: 1,
      totalBytes: 64,
      warnings: [],
      softSwitched: true,
      pausedCronJobs: 1,
    });

    expect(window.__HERMES_RUNTIME__).toMatchObject({
      apiBaseUrl: "http://127.0.0.1:49152",
      gatewayUrl: "ws://127.0.0.1:49152/api/ws",
      sessionToken: "keep-existing",
      currentProfile: "restored-work",
    });
  });

  it("rejects stale profileGeneration in applyBackupImportResult and applySwitchProfileResult without regressing beta (R5 P0)", () => {
    window.__HERMES_RUNTIME__ = {
      platform: "tauri",
      apiBaseUrl: "http://127.0.0.1:49152",
      dashboardApiBaseUrl: "http://127.0.0.1:49152",
      gatewayUrl: "ws://127.0.0.1:49152/api/ws",
      sessionToken: "beta-token",
      currentProfile: "beta",
      profileGeneration: 10,
      nativeGateway: true,
    };

    const appliedRestore = runtime.applyBackupImportResult({
      ok: true,
      canceled: false,
      targetProfileName: "restored-work",
      apiBaseUrl: "http://stale",
      gatewayUrl: "ws://stale/api/ws",
      sessionToken: "stale-token",
      importedEntries: ["config.yaml"],
      fileCount: 1,
      totalBytes: 64,
      warnings: [],
      softSwitched: false,
      profileGeneration: 9,
    });
    const appliedSwitch = runtime.applySwitchProfileResult({
      ok: true,
      profileName: "alpha",
      softSwitched: true,
      profileGeneration: 8,
    });

    expect(appliedRestore).toBe(false);
    expect(appliedSwitch).toBe(false);
    expect(window.__HERMES_RUNTIME__).toMatchObject({
      currentProfile: "beta",
      profileGeneration: 10,
      apiBaseUrl: "http://127.0.0.1:49152",
      sessionToken: "beta-token",
    });
  });
});

describe("managed runtime control state", () => {
  it("adopts guide and lifecycle changes without inventing a backend URL", () => {
    runtime.applyRuntimeControlResult({
      ok: true,
      guideState: "deferred",
      desiredState: "uninstalled",
      lifecycleState: "uninstalled",
      installed: false,
      running: false,
      backendReady: false,
    });

    expect(window.__HERMES_RUNTIME__).toMatchObject({
      backendReady: false,
      backendRecoveryReason: "managed-runtime-offline",
      guideState: "deferred",
      managedRuntimeDesiredState: "uninstalled",
      managedRuntimeLifecycleState: "uninstalled",
    });
    expect(getVersionCheckState()).toEqual({
      kind: "deferred",
      reason: "managed-runtime-offline",
    });
    expect(window.__HERMES_RUNTIME__?.apiBaseUrl).toBe("http://old");
  });

  it("does not overwrite an attached backend recovery gate with managed control state", () => {
    window.__HERMES_RUNTIME__ = {
      platform: "tauri",
      connectionMode: "remote",
      apiBaseUrl: "https://remote.example.com",
      backendReady: false,
      backendRecoveryReason: "external-backend-auth-required",
    };
    deferBackendVersionCheckForOfflineRuntime();

    runtime.applyRuntimeControlResult({
      ok: true,
      guideState: "completed",
      desiredState: "running",
      lifecycleState: "stopped",
      installed: true,
      running: false,
      backendReady: true,
    });

    expect(window.__HERMES_RUNTIME__).toMatchObject({
      connectionMode: "remote",
      backendReady: false,
      backendRecoveryReason: "external-backend-auth-required",
      managedRuntimeDesiredState: "running",
      managedRuntimeLifecycleState: "stopped",
    });
    expect(getVersionCheckState()).toEqual({
      kind: "deferred",
      reason: "managed-runtime-offline",
    });
  });
});
