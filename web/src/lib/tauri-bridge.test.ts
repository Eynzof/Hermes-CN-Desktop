import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  arrayBufferToBase64,
  installTauriBridge,
  isTauriDevMode,
  normalizeTauriInvokeError,
  shouldWaitForManagedRuntimeConfig,
} from "./tauri-bridge";
import { EXPECTED_BACKEND_VERSION } from "./build-info";
import { __resetUiStoreForTests, writeUiValue } from "./ui-store";

// These cases pin the Desktop 0.9 rule (Core 0.21 / 0.23, official 0.21–0.23
// remotes), which 0.9.x shells still ship; Desktop 1.0 is covered in
// version-check-desktop-10.test.ts.
vi.mock("./build-info", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./build-info")>()),
  DESKTOP_VERSION: "0.9.7",
  EXPECTED_BACKEND_VERSION: "0.23.6",
}));

const gatewaySwitchMocks = vi.hoisted(() => ({ close: vi.fn(), reconnect: vi.fn() }));
vi.mock("./gateway-client", () => ({
  closeExistingGateway: gatewaySwitchMocks.close,
  forceExistingGatewayReconnect: gatewaySwitchMocks.reconnect,
}));

const mockInvoke = vi.fn();
const mockFileDropUnlisten = vi.fn();
let managedRuntimeChangedHandler: (() => void) | undefined;
let computerUseProgressHandler: ((event: { payload: unknown }) => void) | undefined;
const mockComputerUseUnlisten = vi.fn();
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (event: string, handler: any) => {
    if (event === "managed-runtime-changed") managedRuntimeChangedHandler = handler;
    if (event === "computer-use:install-progress") {
      computerUseProgressHandler = handler;
      return mockComputerUseUnlisten;
    }
    return () => {};
  }),
}));
let fileDropHandler: ((event: {
  payload: {
    type: "enter" | "over" | "drop" | "leave";
    paths?: string[];
    position?: { x: number; y: number };
  };
}) => void) | null = null;
const mockOnDragDropEvent = vi.fn((handler: NonNullable<typeof fileDropHandler>) => {
  fileDropHandler = handler;
  return Promise.resolve(mockFileDropUnlisten);
});

vi.mock("@tauri-apps/api/core", () => ({
  invoke: mockInvoke,
}));

vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: mockOnDragDropEvent,
  }),
}));

beforeEach(() => {
  gatewaySwitchMocks.close.mockReset();
  gatewaySwitchMocks.reconnect.mockReset();
  __resetUiStoreForTests();
  managedRuntimeChangedHandler = undefined;
  computerUseProgressHandler = undefined;
  mockComputerUseUnlisten.mockReset();
  mockInvoke.mockReset();
  mockFileDropUnlisten.mockReset();
  mockOnDragDropEvent.mockClear();
  fileDropHandler = null;
  mockInvoke.mockImplementation((command: string, args?: unknown) => {
    if (command === "get_runtime_config") {
      return Promise.resolve({
        apiBaseUrl: "http://127.0.0.1:9120",
        gatewayUrl: "ws://127.0.0.1:9120/api/ws",
        sessionToken: "token",
        currentProfile: "default",
      });
    }
    if (command === "api_request") {
      return Promise.resolve({
        ok: true,
        status: 200,
        statusText: "OK",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ version: EXPECTED_BACKEND_VERSION, name: "hermes-agent" }),
      });
    }
    return Promise.resolve({ command, args });
  });
  (globalThis as any).window = {};
});

afterEach(() => {
  delete (globalThis as any).window;
});

it("installs an OS-exclusive capture listener and prevents only handled DevTools shortcuts", async () => {
  const listen = vi.fn();
  window.addEventListener = listen;
  await installTauriBridge();
  const registrations = listen.mock.calls.filter(([name]) => name === "keydown");
  expect(registrations).toHaveLength(1);
  const [, keydown, options] = registrations[0]!;
  expect(options).toEqual({ capture: true });
  mockInvoke.mockClear();
  try {
    for (const platform of ["MacIntel", "Win32", "Linux"]) {
      vi.stubGlobal("navigator", { platform });
      const send = (key: string, modifiers: KeyboardEventInit = {}) => {
        const preventDefault = vi.fn();
        keydown({ ...modifiers, key, preventDefault });
        return preventDefault.mock.calls.length;
      };
      const mac = platform === "MacIntel";
      const mod = mac ? { metaKey: true } : { ctrlKey: true };
      expect(send("I", { ctrlKey: true, shiftKey: true })).toBe(mac ? 0 : 1);
      expect(send("i", { metaKey: true, altKey: true })).toBe(mac ? 1 : 0);
      expect(send("A", { ...mod, shiftKey: true })).toBe(0);
      expect(send("F12", { keyCode: 229 })).toBe(0);
      expect(send("F12", { isComposing: true })).toBe(0);
      expect(send("F12", { shiftKey: true })).toBe(0);
      expect(send("F12")).toBe(1);
    }
    await vi.waitFor(() => expect(mockInvoke.mock.calls.filter(([cmd]) => cmd === "toggle_devtools")).toHaveLength(6));
  } finally {
    vi.unstubAllGlobals();
  }
});

describe("isTauriDevMode", () => {
  it("flushes session state and closes the old gateway before changing the backend", async () => {
    await installTauriBridge();
    let persist!: () => void;
    const pendingWrite = new Promise<void>((resolve) => { persist = resolve; });
    mockInvoke.mockImplementation(async (command: string) => {
      if (command === "ui_store_set_kv") return pendingWrite;
      if (command === "apply_connection_config") {
        expect(gatewaySwitchMocks.close).toHaveBeenCalledTimes(1);
        return { ok: true, mode: "remote" };
      }
      return {};
    });
    writeUiValue("hermes.gateway-session-id", "old-session");
    const switching = window.hermesDesktop!.applyConnectionConfig!({ mode: "remote", remoteUrl: "https://gateway.test" });
    await Promise.resolve();
    expect(gatewaySwitchMocks.close).not.toHaveBeenCalled();
    persist();
    await expect(switching).resolves.toMatchObject({ ok: true });
    expect(gatewaySwitchMocks.reconnect).not.toHaveBeenCalled();
  });

  it.each([false, true])("restores the old connection after a rejected switch (throws=%s)", async (throws) => {
    await installTauriBridge();
    mockInvoke.mockImplementation(async () => {
      if (throws) throw new Error("unreachable");
      return { ok: false, error: "unreachable" };
    });
    const switching = window.hermesDesktop!.applyConnectionConfig!({ mode: "remote", remoteUrl: "https://gateway.test" });
    if (throws) await expect(switching).rejects.toThrow("unreachable");
    else await expect(switching).resolves.toMatchObject({ ok: false });
    expect(gatewaySwitchMocks.close).toHaveBeenCalledOnce();
    expect(gatewaySwitchMocks.reconnect).toHaveBeenCalledWith("connection-switch-failed");
  });

  it.each([
    { version: "0.21.6", ready: true },
    { version: "0.22.0", ready: true },
    { version: "0.23.6", ready: true },
    { version: "0.24.0", ready: false },
  ])("finishes bootstrap against official $version without a version route", async ({ version, ready }) => {
    (globalThis as any).window = { __TAURI_INTERNALS__: {} };
    mockInvoke.mockImplementation(async (command: string, args?: { input?: { path?: string } }) => {
      if (command === "get_runtime_config") return {
        apiBaseUrl: "http://gateway.test:9119", gatewayUrl: "ws://gateway.test:9119/api/ws",
        sessionToken: "remote-token", connectionMode: "remote", backendReady: true,
      };
      if (command === "api_request") {
        const found = args?.input?.path === "/api/status";
        return { ok: found, status: found ? 200 : 404, headers: {}, body: JSON.stringify(found ? { version } : { detail: "No such API endpoint" }) };
      }
      return {};
    });
    await expect(installTauriBridge()).resolves.toBeUndefined();
    expect(window.__HERMES_RUNTIME__).toMatchObject({ connectionMode: "remote", backendReady: ready });
    if (!ready) expect(window.__HERMES_RUNTIME__).toMatchObject({ backendRecoveryReason: "external-backend-incompatible", backendRecoveryDetail: expect.stringContaining(version) });
    expect(window.hermesDesktop?.softwareUpdateCheck).toBeTypeOf("function");
    expect(mockInvoke.mock.calls.some(([command]) => command === "fatal_error_and_exit")).toBe(false);
  });
  it("refreshes offline UI readiness and credentials after the supervisor adopts a new Core", async () => {
    await installTauriBridge();
    window.__HERMES_RUNTIME__!.backendReady = false;
    window.dispatchEvent = vi.fn();
    const recovered = { backendReady: true, sessionToken: "new-token", gatewayUrl: "ws://127.0.0.1:9120/new", apiBaseUrl: "http://127.0.0.1:9120" };
    mockInvoke.mockImplementation(async (command: string) => command === "get_runtime_config" ? recovered : { gatewayUrl: recovered.gatewayUrl, sessionToken: recovered.sessionToken });

    managedRuntimeChangedHandler!();

    await vi.waitFor(() => expect(window.__HERMES_RUNTIME__).toMatchObject(recovered));
    expect(window.dispatchEvent).toHaveBeenCalledWith(expect.objectContaining({ type: "hermes-runtime-changed" }));
  });
  it("uses Vite build mode instead of the window URL protocol", () => {
    expect(isTauriDevMode(true)).toBe(true);
    expect(isTauriDevMode(false)).toBe(false);
  });

  it("encodes large upload buffers in chunks", () => {
    const bytes = new Uint8Array(100_000);
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = i % 256;
    }

    const decoded = Uint8Array.from(atob(arrayBufferToBase64(bytes.buffer)), (char) => char.charCodeAt(0));

    expect(decoded).toEqual(bytes);
  });

  it("exposes config migration scan/import through Tauri IPC", async () => {
    await installTauriBridge();

    await window.hermesDesktop?.scanConfigMigration?.({ manualPath: "/Users/alice/.hermes" });
    await window.hermesDesktop?.importConfigMigration?.({
      sourcePath: "/Users/alice/.hermes",
      recommendedTargetProfile: "imported",
    });

    expect(mockInvoke).toHaveBeenCalledWith("config_migration_scan", {
      input: { manualPath: "/Users/alice/.hermes" },
    });
    expect(mockInvoke).toHaveBeenCalledWith("config_migration_import", {
      input: {
        sourcePath: "/Users/alice/.hermes",
        recommendedTargetProfile: "imported",
      },
    });
  });

  it("routes feedback to native IPC without going through api_request", async () => {
    await installTauriBridge();
    mockInvoke.mockClear();
    const bridge = window.hermesDesktop!;
    const auth = { ticketId: "FB-20261230-2ABC", ticketToken: "fbt_" + "a".repeat(64) };
    const input = {
      category: "startup_failure" as const, description: "第一次启动时遇到了问题。",
      reproducibility: null, previewId: "snap", selectedFiles: [], includeBundle: false,
    };
    await bridge.feedbackGetConfig!();
    await bridge.prepareFeedbackPreview!({ frontendDebug: [] });
    await bridge.submitFeedback!(input);
    await bridge.exportFeedbackFallback!(input);
    await bridge.feedbackGetStatus!(auth);
    await bridge.feedbackPostReply!({ ...auth, body: "已恢复" });
    expect(mockInvoke.mock.calls).toEqual([
      ["feedback_get_config", undefined],
      ["prepare_feedback_preview", { input: { frontendDebug: [] } }],
      ["submit_feedback", { input }],
      ["export_feedback_fallback", { input }],
      ["feedback_get_status", auth],
      ["feedback_post_reply", { ...auth, body: "已恢复" }],
    ]);
  });

  it("exposes debug bundle export through Tauri IPC", async () => {
    await installTauriBridge();

    await window.hermesDesktop?.exportDebugBundle?.({
      frontendDebug: [{ type: "console", summary: "hello" }],
      rendererDiagnostics: { route: "/debug" },
    });

    expect(mockInvoke).toHaveBeenCalledWith("export_debug_bundle", {
      input: {
        frontendDebug: [{ type: "console", summary: "hello" }],
        rendererDiagnostics: { route: "/debug" },
      },
    });
  });

  it("exposes log snapshot export through Tauri IPC", async () => {
    await installTauriBridge();

    await window.hermesDesktop?.exportLogSnapshot?.({
      fileName: "hermes-logs-agent.log",
      content: "hello\n",
      format: "log",
    });

    expect(mockInvoke).toHaveBeenCalledWith("export_log_snapshot", {
      input: {
        fileName: "hermes-logs-agent.log",
        content: "hello\n",
        format: "log",
      },
    });
  });

  it("exposes session JSON export through Tauri IPC", async () => {
    await installTauriBridge();

    await window.hermesDesktop?.exportSessionJson?.({
      fileName: "session-abc.json",
      content: "{\n  \"id\": \"abc\"\n}\n",
    });

    expect(mockInvoke).toHaveBeenCalledWith("export_session_json", {
      input: {
        fileName: "session-abc.json",
        content: "{\n  \"id\": \"abc\"\n}\n",
      },
    });
  });

  it("exposes external URL opening through Tauri IPC", async () => {
    await installTauriBridge();

    await window.hermesDesktop?.openExternalUrl?.({ url: "https://hermesagent.org.cn" });

    expect(mockInvoke).toHaveBeenCalledWith("open_external_url", {
      input: { url: "https://hermesagent.org.cn" },
    });
  });

  it("exposes desktop update checks through Tauri IPC", async () => {
    await installTauriBridge();

    await window.hermesDesktop?.checkDesktopUpdate?.();

    expect(mockInvoke).toHaveBeenCalledWith("desktop_check_update", undefined);
  });

  it("exposes external terminal opening through Tauri IPC", async () => {
    await installTauriBridge();

    await window.hermesDesktop?.terminalOpenExternal?.({ purpose: "gatewaySetup" });

    expect(mockInvoke).toHaveBeenCalledWith("terminal_open_external", {
      input: { purpose: "gatewaySetup" },
    });
  });

  it("exposes native Tauri file drop events through the desktop bridge", async () => {
    await installTauriBridge();

    const received: unknown[] = [];
    const unsubscribe = window.hermesDesktop?.onFileDrop?.((payload) => {
      received.push(payload);
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mockOnDragDropEvent).toHaveBeenCalledTimes(1);

    fileDropHandler?.({
      payload: { type: "enter", paths: ["/Users/alice/a.txt"], position: { x: 10, y: 20 } },
    });
    fileDropHandler?.({
      payload: { type: "over", position: { x: 11, y: 21 } },
    });
    fileDropHandler?.({
      payload: { type: "drop", paths: ["/Users/alice/a.txt"], position: { x: 12, y: 22 } },
    });
    fileDropHandler?.({
      payload: { type: "leave" },
    });

    expect(received).toEqual([
      { phase: "enter", paths: ["/Users/alice/a.txt"], position: { x: 10, y: 20 } },
      { phase: "over", paths: [], position: { x: 11, y: 21 } },
      { phase: "drop", paths: ["/Users/alice/a.txt"], position: { x: 12, y: 22 } },
      { phase: "leave", paths: [], position: undefined },
    ]);

    unsubscribe?.();
    expect(mockFileDropUnlisten).toHaveBeenCalledTimes(1);
  });

  it("normalizes structured Tauri IPC errors while preserving code and kind", () => {
    const error = normalizeTauriInvokeError({
      code: "not_ready",
      kind: "state",
      message: "Desktop runtime not ready",
      details: { phase: "starting-dashboard" },
    });

    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe("Desktop runtime not ready");
    expect((error as any).code).toBe("not_ready");
    expect((error as any).kind).toBe("state");
    expect((error as any).details).toEqual({ phase: "starting-dashboard" });
  });

  it("normalizes legacy string Tauri IPC errors", () => {
    const error = normalizeTauriInvokeError("Desktop runtime not ready");
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe("Desktop runtime not ready");
  });

  it("exposes profile backup export/import through Tauri IPC", async () => {
    await installTauriBridge();

    await window.hermesDesktop?.exportProfileBackup?.();
    await window.hermesDesktop?.importProfileBackup?.();

    expect(mockInvoke).toHaveBeenCalledWith("backup_export_profile");
    expect(mockInvoke).toHaveBeenCalledWith("backup_import_profile");
  });

  it.each([
    { ok: true, recoveredPreviousProfile: false, currentProfile: "restored-default" },
    { ok: false, recoveredPreviousProfile: true, currentProfile: "default" },
  ])("publishes final backend readiness after backup import ($currentProfile)", async ({ ok, recoveredPreviousProfile, currentProfile }) => {
    await installTauriBridge();
    window.dispatchEvent = vi.fn();
    window.__HERMES_RUNTIME__!.backendReady = false;
    const result = { ok, recoveredPreviousProfile, canceled: false };
    mockInvoke.mockImplementation(async (cmd) => {
      if (cmd === "backup_import_profile") return result;
      if (cmd === "get_runtime_config") return { backendReady: true, currentProfile };
      return {};
    });
    expect(await window.hermesDesktop!.importProfileBackup!()).toBe(result);
    expect(window.__HERMES_RUNTIME__).toMatchObject({ backendReady: true, currentProfile });
    expect(window.dispatchEvent).toHaveBeenCalledWith(expect.objectContaining({ type: "hermes-runtime-changed" }));
  });

  it("returns the completed import when refreshing the connection fails", async () => {
    await installTauriBridge();
    const result = { ok: true, targetProfileName: "restored-default" };
    mockInvoke.mockImplementation(async (command) => {
      if (command === "backup_import_profile") return result;
      if (command === "refresh_gateway_url") throw new Error("Gateway restarting");
      return {};
    });
    await expect(window.hermesDesktop!.importProfileBackup!()).resolves.toBe(result);
  });

  it("forwards preserveCronEnabled and skips gateway URL refresh on unified-gateway soft switch", async () => {
    await installTauriBridge();
    window.__HERMES_RUNTIME__!.nativeGateway = true;
    const result = {
      ok: true,
      canceled: false,
      targetProfileName: "restored-work",
      softSwitched: true,
      pausedCronJobs: 2,
    };
    mockInvoke.mockClear();
    mockInvoke.mockImplementation(async (command) => {
      if (command === "backup_import_profile") return result;
      return {};
    });

    const returned = await window.hermesDesktop!.importProfileBackup!({ preserveCronEnabled: true });
    expect(returned).toBe(result);
    expect(mockInvoke).toHaveBeenCalledWith("backup_import_profile", {
      input: { preserveCronEnabled: true },
    });
    expect(mockInvoke).not.toHaveBeenCalledWith("refresh_gateway_url");
    expect(mockInvoke).not.toHaveBeenCalledWith("refresh_gateway_url", undefined);
  });

  it("refuses stale get_runtime_config snapshot delivered after a newer beta switch during backup fallback refresh (R5 P0)", async () => {
    await installTauriBridge();
    window.dispatchEvent = vi.fn();
    window.__HERMES_RUNTIME__!.currentProfile = "alpha";
    (window.__HERMES_RUNTIME__ as any).profileGeneration = 8;

    let releaseStaleConfig!: (value: unknown) => void;
    const staleImportResult = {
      ok: true,
      canceled: false,
      targetProfileName: "restored-work",
      apiBaseUrl: "http://127.0.0.1:49152",
      gatewayUrl: "ws://127.0.0.1:49152/api/ws",
      importedEntries: ["config.yaml"],
      fileCount: 1,
      totalBytes: 64,
      warnings: [],
      profileGeneration: 9,
    };

    mockInvoke.mockImplementation((command: string) => {
      if (command === "backup_import_profile") return Promise.resolve(staleImportResult);
      if (command === "refresh_gateway_url") {
        return Promise.resolve({ gatewayUrl: "ws://127.0.0.1:49152/api/ws" });
      }
      if (command === "get_runtime_config") {
        return new Promise((resolve) => { releaseStaleConfig = resolve; });
      }
      return Promise.resolve({});
    });

    const pendingImport = window.hermesDesktop!.importProfileBackup!();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(releaseStaleConfig).toBeTypeOf("function");

    // Before the held get_runtime_config(restored-work, gen=9) delivers, beta switch commits at gen=10.
    window.__HERMES_RUNTIME__!.currentProfile = "beta";
    (window.__HERMES_RUNTIME__ as any).profileGeneration = 10;

    releaseStaleConfig({
      apiBaseUrl: "http://127.0.0.1:49152",
      gatewayUrl: "ws://127.0.0.1:49152/api/ws",
      currentProfile: "restored-work",
      profileGeneration: 9,
      backendReady: true,
      connectionMode: "managed",
    });

    await pendingImport;
    expect(window.__HERMES_RUNTIME__?.currentProfile).toBe("beta");
    expect((window.__HERMES_RUNTIME__ as any)?.profileGeneration).toBe(10);
    expect(window.dispatchEvent).not.toHaveBeenCalled();
  });

  it("keeps beta when refresh_gateway_url is held during fallback restore and releases after beta switch completes (R5 P0)", async () => {
    await installTauriBridge();
    window.dispatchEvent = vi.fn();
    window.__HERMES_RUNTIME__!.currentProfile = "alpha";
    (window.__HERMES_RUNTIME__ as any).profileGeneration = 8;

    let releaseRefresh!: (value: unknown) => void;
    let currentRuntime = {
      apiBaseUrl: "http://127.0.0.1:49152",
      gatewayUrl: "ws://127.0.0.1:49152/api/ws",
      currentProfile: "restored-work",
      profileGeneration: 9,
      backendReady: true,
      connectionMode: "managed",
    };

    mockInvoke.mockImplementation((command: string) => {
      if (command === "backup_import_profile") {
        return Promise.resolve({
          ok: true,
          canceled: false,
          targetProfileName: "restored-work",
          apiBaseUrl: "http://127.0.0.1:49152",
          gatewayUrl: "ws://127.0.0.1:49152/api/ws",
          importedEntries: ["config.yaml"],
          fileCount: 1,
          totalBytes: 64,
          warnings: [],
          profileGeneration: 9,
        });
      }
      if (command === "refresh_gateway_url") {
        return new Promise((resolve) => { releaseRefresh = resolve; });
      }
      if (command === "get_runtime_config") {
        return Promise.resolve({ ...currentRuntime });
      }
      return Promise.resolve({});
    });

    const pendingImport = window.hermesDesktop!.importProfileBackup!();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(releaseRefresh).toBeTypeOf("function");

    // Beta switch completes while refresh_gateway_url is held.
    currentRuntime = {
      ...currentRuntime,
      currentProfile: "beta",
      profileGeneration: 10,
    };
    window.__HERMES_RUNTIME__!.currentProfile = "beta";
    (window.__HERMES_RUNTIME__ as any).profileGeneration = 10;

    releaseRefresh({ gatewayUrl: "ws://127.0.0.1:49152/api/ws" });
    const returned = await pendingImport;
    expect(returned.profileGeneration).toBe(9);
    expect(window.__HERMES_RUNTIME__?.currentProfile).toBe("beta");
    expect((window.__HERMES_RUNTIME__ as any)?.profileGeneration).toBe(10);
  });

  it("engages reconciliation lock and invalidates memory cache before awaiting refresh_gateway_url and get_runtime_config on fallback restore (R8 P1)", async () => {
    const { isProfileAuthorityLocked, isUiStoreReady, reloadUiStoreForProfile } = await import("./ui-store");
    const { queryClient } = await import("./query-client");
    queryClient.clear();
    queryClient.setQueryData(["memory", "alpha"], { memory: { entries: ["alpha-entry"], charLimit: 2200 }, user: { content: "", charLimit: 1375 } });

    await installTauriBridge();
    window.dispatchEvent = vi.fn();
    window.__HERMES_RUNTIME__!.currentProfile = "alpha";
    (window.__HERMES_RUNTIME__ as any).profileGeneration = 8;
    window.__HERMES_RUNTIME__!.backendReady = true;

    let releaseRefresh!: (value: unknown) => void;
    let releaseConfig!: (value: unknown) => void;
    mockInvoke.mockImplementation((command: string) => {
      if (command === "backup_import_profile") {
        return Promise.resolve({
          ok: true,
          canceled: false,
          targetProfileName: "restored-work",
          apiBaseUrl: "http://127.0.0.1:49152",
          gatewayUrl: "ws://127.0.0.1:49152/api/ws",
          importedEntries: ["config.yaml"],
          fileCount: 1,
          totalBytes: 64,
          warnings: [],
          softSwitched: false,
          profileGeneration: 9,
        });
      }
      if (command === "refresh_gateway_url") {
        return new Promise((resolve) => { releaseRefresh = resolve; });
      }
      if (command === "get_runtime_config") {
        return new Promise((resolve) => { releaseConfig = resolve; });
      }
      if (command === "ui_store_snapshot") {
        return Promise.resolve({
          kv: { "hermes.active-profile": "restored-work" },
          profile: "restored-work",
          profileGeneration: 9,
        });
      }
      return Promise.resolve({});
    });

    const pendingImport = window.hermesDesktop!.importProfileBackup!();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(releaseRefresh).toBeTypeOf("function");

    // Held on refresh_gateway_url: store MUST already be locked and ["memory"] invalidated!
    expect(isProfileAuthorityLocked()).toBe(true);
    expect(isUiStoreReady()).toBe(false);
    expect(queryClient.getQueryState(["memory", "alpha"])?.isInvalidated).toBe(true);

    // Release refresh_gateway_url, still held on get_runtime_config: MUST remain locked!
    releaseRefresh({ gatewayUrl: "ws://127.0.0.1:49152/api/ws" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(releaseConfig).toBeTypeOf("function");
    expect(isProfileAuthorityLocked()).toBe(true);
    expect(isUiStoreReady()).toBe(false);

    // Release get_runtime_config: bridge resolves while lock carries over until hydration completes.
    releaseConfig({
      apiBaseUrl: "http://127.0.0.1:49152",
      gatewayUrl: "ws://127.0.0.1:49152/api/ws",
      currentProfile: "restored-work",
      profileGeneration: 9,
      backendReady: true,
      connectionMode: "managed",
    });
    const returned = await pendingImport;
    expect(returned.ok).toBe(true);
    expect(isProfileAuthorityLocked()).toBe(true);

    // Hydrating restored-work@9 cleanly unlocks the store.
    const loaded = await reloadUiStoreForProfile({
      expectedProfile: "restored-work",
      expectedNativeGeneration: 9,
    });
    expect(loaded).toMatchObject({ ok: true, profile: "restored-work", profileGeneration: 9 });
    expect(isProfileAuthorityLocked()).toBe(false);
    expect(isUiStoreReady()).toBe(true);
    queryClient.clear();
  });

  it("mounts the renderer without waiting when the managed runtime is intentionally offline", async () => {
    (globalThis as any).window.__TAURI_INTERNALS__ = {};
    mockInvoke.mockImplementation((command: string) => {
      if (command === "get_runtime_config") {
        return Promise.resolve({
          apiBaseUrl: "",
          gatewayUrl: "",
          currentProfile: "default",
          connectionMode: "managed",
          backendReady: false,
          guideState: "pending",
          managedRuntimeDesiredState: "stopped",
          managedRuntimeLifecycleState: "stopped",
        });
      }
      return Promise.resolve({});
    });

    await installTauriBridge();

    expect(window.__HERMES_RUNTIME__).toMatchObject({
      backendReady: false,
      backendRecoveryReason: "managed-runtime-offline",
      guideState: "pending",
      managedRuntimeDesiredState: "stopped",
      managedRuntimeLifecycleState: "stopped",
    });
    expect(mockInvoke).not.toHaveBeenCalledWith("runtime_info", undefined);
    expect(mockInvoke).not.toHaveBeenCalledWith("api_request", expect.anything());
  });

  it.each([
    { code: "dashboard_unreachable" },
    { code: "proxy_error", details: { timeout: true } },
  ])("keeps managed startup in recovery until the restarted Core responds ($code)", async (error) => {
    window.__TAURI_INTERNALS__ = {} as never;
    window.dispatchEvent = vi.fn();
    let reachable = false;
    const config = {
      apiBaseUrl: "http://127.0.0.1:9120", gatewayUrl: "ws://127.0.0.1:9120/api/ws",
      kernelVersion: EXPECTED_BACKEND_VERSION, currentProfile: "default",
      connectionMode: "managed", backendReady: true,
    };
    mockInvoke.mockImplementation(async (command: string) => {
      if (command === "get_runtime_config") return config;
      if (command === "api_request") {
        if (!reachable) throw { ...error, message: "transport failure" };
        return { ok: true, body: JSON.stringify({ version: EXPECTED_BACKEND_VERSION }) };
      }
      if (command === "managed_runtime_stop") return { ok: true, backendReady: false };
      if (command === "managed_runtime_start") {
        reachable = true;
        return { ok: true, backendReady: true };
      }
      return {};
    });

    await installTauriBridge();
    expect(window.__HERMES_RUNTIME__).toMatchObject({ backendReady: false, backendRecoveryReason: "managed-backend-unreachable" });
    await expect(window.hermesDesktop!.refreshGatewayUrl!()).rejects.toThrow();
    expect(window.__HERMES_RUNTIME__?.backendReady).toBe(false);
    await window.hermesDesktop!.startManagedRuntime!();
    const commands = mockInvoke.mock.calls.map(([command]) => command);
    expect(commands.indexOf("managed_runtime_stop")).toBeLessThan(commands.indexOf("managed_runtime_start"));
    expect(window.__HERMES_RUNTIME__?.backendReady).toBe(true);
    expect(window.__HERMES_RUNTIME__?.backendRecoveryReason).toBeUndefined();
  });

  it("mounts the offline repair shell when an attached backend is unreachable", async () => {
    (globalThis as any).window.__TAURI_INTERNALS__ = {};
    mockInvoke.mockImplementation((command: string) => {
      if (command === "get_runtime_config") {
        return Promise.resolve({
          apiBaseUrl: "http://127.0.0.1:9559",
          gatewayUrl: "ws://127.0.0.1:9559/api/ws",
          currentProfile: "default",
          connectionMode: "local",
          backendReady: true,
          guideState: "completed",
        });
      }
      if (command === "api_request") {
        return Promise.reject({
          code: "dashboard_unreachable",
          kind: "dashboard",
          message: "Dashboard not reachable at http://127.0.0.1:9559",
        });
      }
      return Promise.resolve({});
    });

    await installTauriBridge();

    expect(window.__HERMES_RUNTIME__).toMatchObject({
      connectionMode: "local",
      backendReady: false,
      backendRecoveryReason: "external-backend-unreachable",
      apiBaseUrl: "http://127.0.0.1:9559",
      dashboardApiBaseUrl: "http://127.0.0.1:9559",
    });
  });

  it("mounts the auth repair shell when an attached backend rejects credentials", async () => {
    (globalThis as any).window.__TAURI_INTERNALS__ = {};
    mockInvoke.mockImplementation((command: string) => {
      if (command === "get_runtime_config") {
        return Promise.resolve({
          apiBaseUrl: "https://remote.example.com",
          gatewayUrl: "wss://remote.example.com/api/ws",
          currentProfile: "default",
          connectionMode: "remote",
          backendReady: true,
          guideState: "completed",
        });
      }
      if (command === "api_request") {
        return Promise.resolve({
          ok: false,
          status: 401,
          statusText: "Unauthorized",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ error: "unauthenticated" }),
        });
      }
      return Promise.resolve({});
    });

    await installTauriBridge();

    expect(window.__HERMES_RUNTIME__).toMatchObject({
      connectionMode: "remote",
      backendReady: false,
      backendRecoveryReason: "external-backend-auth-required",
      dashboardApiBaseUrl: "https://remote.example.com",
    });
  });

  it("waits for apiBaseUrl when managed runtime is still starting", () => {
    expect(shouldWaitForManagedRuntimeConfig({
      apiBaseUrl: "",
      connectionMode: "managed",
      backendReady: false,
      managedRuntimeDesiredState: "running",
    })).toBe(true);
    expect(shouldWaitForManagedRuntimeConfig({
      apiBaseUrl: "",
      connectionMode: "managed",
      backendReady: false,
      managedRuntimeDesiredState: "stopped",
    })).toBe(false);
    expect(shouldWaitForManagedRuntimeConfig({
      apiBaseUrl: "http://127.0.0.1:9120",
      connectionMode: "managed",
      backendReady: true,
      managedRuntimeDesiredState: "running",
    })).toBe(false);
  });

  it("exposes persisted guide and managed runtime lifecycle commands", async () => {
    await installTauriBridge();

    await window.hermesDesktop?.setGuideState?.("deferred");
    await window.hermesDesktop?.installManagedRuntime?.();
    await window.hermesDesktop?.startManagedRuntime?.();
    await window.hermesDesktop?.stopManagedRuntime?.();
    await window.hermesDesktop?.uninstallManagedRuntime?.();
    await window.hermesDesktop?.reinstallManagedRuntime?.();

    expect(mockInvoke).toHaveBeenCalledWith("set_guide_state", { input: { guideState: "deferred" } });
    expect(mockInvoke).toHaveBeenCalledWith("managed_runtime_install", undefined);
    expect(mockInvoke).toHaveBeenCalledWith("managed_runtime_start", undefined);
    expect(mockInvoke).toHaveBeenCalledWith("managed_runtime_stop", undefined);
    expect(mockInvoke).toHaveBeenCalledWith("managed_runtime_uninstall", undefined);
    expect(mockInvoke).toHaveBeenCalledWith("managed_runtime_reinstall", undefined);
  });

  it("verifies backend version before mounting the runtime in Tauri mode", async () => {
    (globalThis as any).window.__TAURI_INTERNALS__ = {};
    const fetchSpy = vi.fn();
    (globalThis as any).fetch = fetchSpy;

    await installTauriBridge();

    expect(mockInvoke).toHaveBeenCalledWith("api_request", {
      input: { path: "/api/version", method: "GET" },
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(window.__HERMES_RUNTIME__).toMatchObject({
      platform: "tauri",
      // In dev mode with managed connection the runtime hides apiBaseUrl so
      // requests flow through the Vite proxy, but the real dashboard origin is
      // preserved on dashboardApiBaseUrl.
      dashboardApiBaseUrl: "http://127.0.0.1:9120",
    });
  });

  it("uses the managed runtime kernel version for the initial compatibility gate", async () => {
    (globalThis as any).window.__TAURI_INTERNALS__ = {};
    mockInvoke.mockImplementation((command: string) => {
      if (command === "get_runtime_config") {
        return Promise.resolve({
          apiBaseUrl: "http://127.0.0.1:9120",
          gatewayUrl: "ws://127.0.0.1:9120/api/ws",
          sessionToken: "token",
          kernelVersion: "0.21.1",
          currentProfile: "default",
          connectionMode: "managed",
        });
      }
      if (command === "api_request") {
        return Promise.resolve({
          ok: true,
          status: 200,
          statusText: "OK",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ version: "0.21.1", name: "hermes-agent" }),
        });
      }
      return Promise.resolve({});
    });
    const fetchSpy = vi.fn();
    (globalThis as any).fetch = fetchSpy;

    await installTauriBridge();

    expect(mockInvoke).toHaveBeenCalledWith("api_request", {
      input: { path: "/api/version", method: "GET" },
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(window.__HERMES_RUNTIME__).toMatchObject({
      kernelVersion: "0.21.1",
      dashboardApiBaseUrl: "http://127.0.0.1:9120",
    });
  });

  it("exposes computer-use driver info/install/uninstall commands and install-progress events through Tauri IPC", async () => {
    await installTauriBridge();
    mockInvoke.mockClear();

    await window.hermesDesktop?.computerUseDriverInfo?.();
    await window.hermesDesktop?.computerUseInstallDriver?.();
    await window.hermesDesktop?.computerUseInstallDriver?.({ force: true });
    await window.hermesDesktop?.computerUseUninstallDriver?.();

    expect(mockInvoke.mock.calls).toEqual([
      ["computer_use_driver_info", undefined],
      ["computer_use_install_driver", { force: false }],
      ["computer_use_install_driver", { force: true }],
      ["computer_use_uninstall_driver", undefined],
    ]);

    const events: unknown[] = [];
    const unlisten = window.hermesDesktop?.onComputerUseInstallProgress?.((payload) => {
      events.push(payload);
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    computerUseProgressHandler?.({
      payload: {
        stage: "downloading",
        source: "mirror",
        downloadedBytes: 1024,
        totalBytes: 4096,
        message: "downloading",
      },
    });
    expect(events).toEqual([
      {
        stage: "downloading",
        source: "mirror",
        downloadedBytes: 1024,
        totalBytes: 4096,
        message: "downloading",
      },
    ]);

    unlisten?.();
    expect(mockComputerUseUnlisten).toHaveBeenCalledTimes(1);
  });

  it("exposes H308 macOS computer-use permission/migration/reveal/reset commands with exact IPC payloads", async () => {
    await installTauriBridge();
    mockInvoke.mockClear();

    await window.hermesDesktop?.computerUsePrepareMacosApp?.();
    await window.hermesDesktop?.computerUseOpenPermissionSettings?.({ target: "accessibility" });
    await window.hermesDesktop?.computerUseOpenPermissionSettings?.({ target: "screen_recording" });
    await window.hermesDesktop?.computerUseRevealDriverApp?.();
    await window.hermesDesktop?.computerUseResetMacosPermissions?.();

    expect(mockInvoke.mock.calls).toEqual([
      ["computer_use_prepare_macos_app", undefined],
      ["computer_use_open_permission_settings", { target: "accessibility" }],
      ["computer_use_open_permission_settings", { target: "screen_recording" }],
      ["computer_use_reveal_driver_app", undefined],
      ["computer_use_reset_macos_permissions", undefined],
    ]);
  });
});
