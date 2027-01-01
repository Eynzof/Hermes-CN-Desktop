// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider } from "jotai";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { assertCompatible, verifyBackendVersion } from "@/lib/version-check";
import { runtime } from "@/lib/runtime";
import * as uiStore from "@/lib/ui-store";
import { ConfigMigrationRoute } from "./config-migration";
import { activeProfileAtom, profileSwitchingAtom } from "@/stores/ui";
import { BackupRoute } from "./backup";
import { PeBackupView } from "@/components/pe-rescue/pe-backup-view";

vi.mock("@/lib/version-check", async (load) => ({
  ...await load<typeof import("@/lib/version-check")>(), verifyBackendVersion: vi.fn(), assertCompatible: vi.fn(),
}));
afterEach(() => { cleanup(); delete window.hermesDesktop; vi.restoreAllMocks(); });

function mountBackup(api: object, migration = false) {
  const store = createStore();
  Object.defineProperty(window, "hermesDesktop", { configurable: true, value: api });
  render(<Provider store={store}><QueryClientProvider client={new QueryClient()}>
    <MemoryRouter>{migration ? <ConfigMigrationRoute /> : <BackupRoute />}</MemoryRouter>
  </QueryClientProvider></Provider>);
  return store;
}

it.each([false, true])("Webapp shows desktop-only guidance without actions (migration=%s)", (migration) => {
  vi.spyOn(runtime, "isGatewayWebapp").mockReturnValue(true);
  mountBackup({}, migration);
  expect(screen.getByText(/仅.*桌面端/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: /导出当前档案备份|导入备份|开始迁移/ })).toBeNull();
});

it("awaits pending UI writes before exporting", async () => {
  let finish!: () => void;
  const flush = vi.spyOn(uiStore, "flushUiStore").mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  const save = vi.fn().mockResolvedValue({ canceled: true });
  mountBackup({ exportProfileBackup: save });
  fireEvent.click(screen.getByRole("button", { name: "导出当前档案备份" }));
  expect(flush).toHaveBeenCalledOnce();
  expect(save).not.toHaveBeenCalled();
  finish();
  await screen.findByText("已取消导出。");
  expect(save).toHaveBeenCalledOnce();
});

it.each([true, false])("keeps the file picker unmasked and covers reconnect only (cancel=%s)", async (canceled) => {
  let choose!: () => void;
  const restore = vi.fn(() => new Promise((resolve) => {
    choose = () => resolve({ ok: !canceled, canceled, targetProfileName: "saved", importedEntries: [], fileCount: 0, totalBytes: 0, warnings: [] });
  }));
  let fail!: (reason: Error) => void;
  vi.mocked(verifyBackendVersion).mockReset().mockImplementation(() => new Promise((_, reject) => { fail = reject; }));
  const store = mountBackup({ importProfileBackup: restore });
  fireEvent.click(screen.getByRole("button", { name: "导入备份" }));
  expect(restore).toHaveBeenCalledOnce();
  expect(store.get(profileSwitchingAtom).active).toBe(false);
  choose();
  if (canceled) {
    await screen.findByText("已取消导入。");
    expect(verifyBackendVersion).not.toHaveBeenCalled();
  } else {
    await waitFor(() => expect(store.get(profileSwitchingAtom).active).toBe(true));
    fail(new Error("offline"));
    await screen.findByText(/重新连接内核失败/);
  }
  expect(store.get(profileSwitchingAtom).active).toBe(false);
});

it.each(["success", "recovered", "failed", "mismatch"])("保留原生恢复结果并单独报告连接问题 %s", async (outcome) => {
  const ok = outcome === "success" || outcome === "mismatch";
  const store = createStore();
  store.set(activeProfileAtom, "previous");
  const nativeError = outcome === "failed" ? "原档案启动失败。" : "已退回原档案。";
  const restore = vi.fn().mockResolvedValue({
    ok, recoveredPreviousProfile: ok ? undefined : outcome === "recovered", error: ok ? undefined : nativeError,
    canceled: false, targetProfileName: "saved", importedEntries: [], fileCount: 0, totalBytes: 0, warnings: [],
  });
  vi.mocked(verifyBackendVersion).mockReset().mockRejectedValueOnce(new Error("连接中断"));
  let profileAtExit: string | undefined;
  if (outcome === "mismatch") {
    vi.mocked(verifyBackendVersion).mockReset().mockResolvedValueOnce({ kind: "mismatch", expectedVersion: "0.21", backendVersion: "0.23", seriesMismatch: false });
    vi.mocked(assertCompatible).mockImplementationOnce(() => {
      profileAtExit = store.get(activeProfileAtom);
      throw new Error("版本不匹配");
    });
  }
  Object.defineProperty(window, "hermesDesktop", { configurable: true, value: { importProfileBackup: restore } });
  render(<Provider store={store}><QueryClientProvider client={new QueryClient()}>
    <MemoryRouter><BackupRoute /></MemoryRouter>
  </QueryClientProvider></Provider>);
  fireEvent.click(screen.getByRole("button", { name: "导入备份" }));
  if (outcome === "failed") {
    await screen.findByText(nativeError);
    expect(verifyBackendVersion).not.toHaveBeenCalled();
    expect(store.get(activeProfileAtom)).toBe("previous");
    return;
  }
  if (outcome === "mismatch") {
    await screen.findByText("已恢复到新档案 saved。");
    expect(profileAtExit).toBe("saved");
    expect(screen.queryByText(/刷新内核连接失败/)).toBeNull();
    return;
  }
  await screen.findByText("重新连接内核失败：连接中断");
  expect(screen.getByText(ok ? "已恢复到新档案 saved。" : "备份已导入为档案 saved，但新档案没能启动，已切回原来的档案。")).toBeTruthy();
  if (!ok) expect(screen.getByText(nativeError)).toBeTruthy();
  expect(store.get(activeProfileAtom)).toBe(ok ? "saved" : "previous");
  expect(screen.queryByText("导入备份失败")).toBeNull();
  expect(restore).toHaveBeenCalledTimes(1);
});

it("defaults preserveCronEnabled=false, allows disaster-recovery opt-in, and reports paused cron jobs with /cron link (B01)", async () => {
  const restore = vi.fn().mockResolvedValue({
    ok: true,
    canceled: false,
    targetProfileName: "restored-main",
    importedEntries: ["config.yaml", "cron"],
    fileCount: 12,
    totalBytes: 4096,
    warnings: [],
    pausedCronJobs: 3,
    softSwitched: true,
  });
  vi.spyOn(uiStore, "reloadUiStore").mockResolvedValue();
  const store = mountBackup({ importProfileBackup: restore });
  store.set(activeProfileAtom, "default");

  const checkbox = screen.getByRole("checkbox", { name: /恢复后保持定时任务开启（换机迁移时勾选）/ }) as HTMLInputElement;
  expect(checkbox.checked).toBe(false);

  // Default restore sends preserveCronEnabled: false.
  fireEvent.click(screen.getByRole("button", { name: "导入备份" }));
  await screen.findByText(/已自动暂停 3 条定时任务/);
  expect(restore).toHaveBeenCalledWith({ preserveCronEnabled: false });
  const cronLink = screen.getByRole("link", { name: /前往定时任务/ });
  expect(cronLink.getAttribute("href")).toBe("/cron");

  // Opt-in disaster recovery sends preserveCronEnabled: true.
  restore.mockClear();
  restore.mockResolvedValueOnce({
    ok: true,
    canceled: false,
    targetProfileName: "restored-dr",
    importedEntries: ["config.yaml", "cron"],
    fileCount: 12,
    totalBytes: 4096,
    warnings: [],
    pausedCronJobs: 0,
    softSwitched: true,
  });
  fireEvent.click(checkbox);
  expect(checkbox.checked).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "导入备份" }));
  await waitFor(() => expect(restore).toHaveBeenCalledWith({ preserveCronEnabled: true }));
});

it("soft-switches on unified gateway without restarting or reconnecting WS, while syncing active profile and invalidating caches (T2-6)", async () => {
  const gatewayClient = await import("@/lib/gateway-client");
  const reconnectSpy = vi.spyOn(gatewayClient, "forceExistingGatewayReconnect");
  const reloadSpy = vi.spyOn(uiStore, "reloadUiStoreForProfile");
  vi.mocked(verifyBackendVersion).mockReset();

  const restore = vi.fn().mockResolvedValue({
    ok: true,
    canceled: false,
    targetProfileName: "restored-unified",
    apiBaseUrl: "http://127.0.0.1:49152",
    gatewayUrl: "ws://127.0.0.1:49152/api/ws",
    importedEntries: ["config.yaml"],
    fileCount: 4,
    totalBytes: 512,
    warnings: [],
    pausedCronJobs: 2,
    softSwitched: true,
  });

  const qc = new QueryClient();
  const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
  const store = createStore();
  store.set(activeProfileAtom, "default");
  Object.defineProperty(window, "hermesDesktop", { configurable: true, value: { importProfileBackup: restore } });
  render(
    <Provider store={store}>
      <QueryClientProvider client={qc}>
        <MemoryRouter><BackupRoute /></MemoryRouter>
      </QueryClientProvider>
    </Provider>,
  );

  fireEvent.click(screen.getByRole("button", { name: "导入备份" }));
  await screen.findByText(/已恢复到新档案 restored-unified/);
  await waitFor(() => expect(store.get(activeProfileAtom)).toBe("restored-unified"));

  // Soft-switch must NOT probe backend restart or force WS reconnect.
  expect(verifyBackendVersion).not.toHaveBeenCalled();
  expect(reconnectSpy).not.toHaveBeenCalled();
  expect(reloadSpy).toHaveBeenCalled();
  expect(screen.getByText("无感切换（未重启内核）")).toBeTruthy();

  // Must invalidate profiles + profile-aware queries (sessions/cron/memory/env/config).
  const invalidatedKeys = invalidateSpy.mock.calls.map((call) => JSON.stringify(call[0]?.queryKey ?? "ALL"));
  const hasFullInvalidate = invalidatedKeys.includes('"ALL"');
  if (!hasFullInvalidate) {
    for (const required of ["profiles", "profile-active", "sessions", "cron-jobs", "memory", "env"]) {
      expect(invalidatedKeys.some((k) => k.includes(required))).toBe(true);
    }
  }
});

it("drops late backup soft-switch state updates if user switched to another profile while reloadUiStore was pending (P0-3)", async () => {
  const { advanceProfileSwitchGeneration } = await import("@/lib/session-profile");
  let resolveReload!: (result: uiStore.UiStoreLoadResult) => void;
  vi.spyOn(uiStore, "reloadUiStoreForProfile").mockImplementationOnce(
    () => new Promise<uiStore.UiStoreLoadResult>((resolve) => { resolveReload = resolve; }),
  );
  const uiStoreSetKv = vi.fn().mockResolvedValue(true);
  const restore = vi.fn().mockResolvedValue({
    ok: true,
    canceled: false,
    targetProfileName: "restored",
    apiBaseUrl: "http://127.0.0.1:49152",
    gatewayUrl: "ws://127.0.0.1:49152/api/ws",
    importedEntries: ["config.yaml"],
    fileCount: 4,
    totalBytes: 512,
    warnings: [],
    pausedCronJobs: 0,
    softSwitched: true,
  });

  const store = createStore();
  store.set(activeProfileAtom, "default");
  Object.defineProperty(window, "hermesDesktop", {
    configurable: true,
    value: { importProfileBackup: restore, uiStoreSetKv },
  });
  render(
    <Provider store={store}>
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter><BackupRoute /></MemoryRouter>
      </QueryClientProvider>
    </Provider>,
  );

  fireEvent.click(screen.getByRole("button", { name: "导入备份" }));
  await waitFor(() => expect(resolveReload).toBeTypeOf("function"));

  // While backup's reloadUiStore is pending, user soft-switches to `beta`.
  advanceProfileSwitchGeneration();
  store.set(activeProfileAtom, "beta");
  if (window.__HERMES_RUNTIME__) {
    window.__HERMES_RUNTIME__.currentProfile = "beta";
  }

  // Late backup reload resolves: must NOT roll activeProfileAtom back to `restored` or write restored into beta!
  resolveReload({ ok: false, reason: "stale" });
  await new Promise((resolve) => setTimeout(resolve, 20));

  expect(store.get(activeProfileAtom)).toBe("beta");
  expect(uiStoreSetKv).not.toHaveBeenCalledWith(
    expect.objectContaining({ key: "hermes.active-profile", value: "restored" }),
  );
  // R3 P1-1: superseded soft-switched backup restore must NEVER leave profileSwitchingAtom stuck active!
  expect(store.get(profileSwitchingAtom).active).toBe(false);
});

it("clears its own reconnect overlay when superseded by a beta soft switch without clobbering a newer overlay owner (R3 P1-1)", async () => {
  const { advanceProfileSwitchGeneration } = await import("@/lib/session-profile");
  let resolveVerify!: (val: { kind: "ok" }) => void;
  vi.mocked(verifyBackendVersion).mockReset().mockImplementationOnce(
    () => new Promise((resolve) => { resolveVerify = resolve as typeof resolveVerify; }),
  );
  const restore = vi.fn().mockResolvedValue({
    ok: true,
    canceled: false,
    targetProfileName: "restored",
    apiBaseUrl: "http://127.0.0.1:49152",
    gatewayUrl: "ws://127.0.0.1:49152/api/ws",
    importedEntries: ["config.yaml"],
    fileCount: 4,
    totalBytes: 512,
    warnings: [],
    pausedCronJobs: 0,
    softSwitched: undefined,
  });

  const store = createStore();
  store.set(activeProfileAtom, "default");
  Object.defineProperty(window, "hermesDesktop", {
    configurable: true,
    value: { importProfileBackup: restore },
  });
  render(
    <Provider store={store}>
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter><BackupRoute /></MemoryRouter>
      </QueryClientProvider>
    </Provider>,
  );

  fireEvent.click(screen.getByRole("button", { name: "导入备份" }));
  await waitFor(() => expect(store.get(profileSwitchingAtom).active).toBe(true));

  // A soft switch to beta supersedes the restore without touching profileSwitchingAtom.
  advanceProfileSwitchGeneration();
  store.set(activeProfileAtom, "beta");

  resolveVerify({ kind: "ok" });
  await waitFor(() => expect(store.get(profileSwitchingAtom).active).toBe(false));
  expect(store.get(activeProfileAtom)).toBe("beta");
});

it("restart fallback loads target ui_store with restored profile override before committing activeProfileAtom, never writing to alpha or bouncing back to cloned work (R4 P0)", async () => {
  const { useAtomValue } = await import("jotai");
  const writes: Array<{ key: string; value: unknown; profile?: string }> = [];
  let snapshotProfile = "alpha";
  const uiStoreSnapshot = vi.fn(async () => ({
    // Cloned SQLite from source profile `work` still has hermes.active-profile = "work"!
    kv: { "hermes.active-profile": snapshotProfile === "alpha" ? "alpha" : "work" },
  }));
  const uiStoreSetKv = vi.fn(async (payload: { key: string; value: unknown; profile?: string }) => {
    writes.push(payload);
    return true;
  });
  const restore = vi.fn(async () => {
    snapshotProfile = "restored-work";
    return {
      ok: true,
      canceled: false,
      targetProfileName: "restored-work",
      apiBaseUrl: "http://127.0.0.1:49152",
      gatewayUrl: "ws://127.0.0.1:49152/api/ws",
      importedEntries: [".env", "config.yaml", "cron", "desktop-ui.sqlite"],
      fileCount: 4,
      totalBytes: 4096,
      warnings: [],
      pausedCronJobs: 1,
      softSwitched: undefined,
    };
  });
  vi.mocked(verifyBackendVersion).mockReset().mockResolvedValue({ kind: "ok", backendVersion: "1.0.8" });

  window.__HERMES_RUNTIME__ = {
    platform: "tauri",
    connectionMode: "managed",
    backendReady: true,
    currentProfile: "alpha",
  };
  Object.defineProperty(window, "hermesDesktop", {
    configurable: true,
    value: { importProfileBackup: restore, uiStoreSnapshot, uiStoreSetKv },
  });
  await uiStore.reloadUiStore({ expectedProfile: "alpha" });

  const store = createStore();
  let observedActive = "";
  function ActiveSubscriber() {
    observedActive = useAtomValue(activeProfileAtom);
    return null;
  }

  render(
    <Provider store={store}>
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <BackupRoute />
          <ActiveSubscriber />
        </MemoryRouter>
      </QueryClientProvider>
    </Provider>,
  );
  expect(observedActive).toBe("alpha");

  fireEvent.click(screen.getByRole("button", { name: "导入备份" }));
  await screen.findByText("已恢复到新档案 restored-work。");
  await waitFor(() => expect(store.get(profileSwitchingAtom).active).toBe(false));

  // Must NEVER write restored-work into alpha's ui_store!
  expect(writes).not.toContainEqual(
    expect.objectContaining({ key: "hermes.active-profile", value: "restored-work", profile: "alpha" }),
  );
  // Must persist restored-work under restored-work's own store and keep atom on restored-work (never cloned "work")!
  expect(writes).toContainEqual(
    expect.objectContaining({ key: "hermes.active-profile", value: "restored-work", profile: "restored-work" }),
  );
  expect(store.get(activeProfileAtom)).toBe("restored-work");
  expect(observedActive).toBe("restored-work");
  expect(uiStore.readUiValue("hermes.active-profile", "")).toBe("restored-work");

  delete window.__HERMES_RUNTIME__;
});

it("drops a delayed soft-switched restore result delivered after a newer beta switch completes without relabeling beta or touching beta ui_store (R5 P0)", async () => {
  const { advanceProfileSwitchGeneration } = await import("@/lib/session-profile");
  const { runtime } = await import("@/lib/runtime");
  const writes: Array<{ key: string; value: unknown; profile?: string }> = [];
  let activeSnapshot = {
    kv: { "hermes.active-profile": "alpha", owner: "alpha" } as Record<string, unknown>,
    profile: "alpha",
    profileGeneration: 8,
  };
  const uiStoreSnapshot = vi.fn(async () => ({
    ...activeSnapshot,
    kv: { ...activeSnapshot.kv },
  }));
  const uiStoreSetKv = vi.fn(async (payload: { key: string; value: unknown; profile?: string }) => {
    writes.push(payload);
    return true;
  });
  let resolveRestore!: (value: unknown) => void;
  const restore = vi.fn(
    () => new Promise((resolve) => { resolveRestore = resolve; }),
  );
  const fetchRuntimeConfig = vi.fn(async () => ({
    currentProfile: activeSnapshot.profile,
    profileGeneration: activeSnapshot.profileGeneration,
    backendReady: true,
    connectionMode: "managed" as const,
  }));

  window.__HERMES_RUNTIME__ = {
    platform: "tauri",
    connectionMode: "managed",
    backendReady: true,
    nativeGateway: true,
    currentProfile: "alpha",
    profileGeneration: 8,
  } as any;
  Object.defineProperty(window, "hermesDesktop", {
    configurable: true,
    value: {
      importProfileBackup: restore,
      uiStoreSnapshot,
      uiStoreSetKv,
      fetchRuntimeConfig,
    },
  });
  await uiStore.reloadUiStore({ expectedProfile: "alpha" });

  const store = createStore();
  render(
    <Provider store={store}>
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter><BackupRoute /></MemoryRouter>
      </QueryClientProvider>
    </Provider>,
  );

  fireEvent.click(screen.getByRole("button", { name: "导入备份" }));
  await waitFor(() => expect(restore).toHaveBeenCalledTimes(1));

  // Before the held soft restore result delivers to BackupRoute, beta switch commits natively and in UI.
  activeSnapshot = {
    kv: { "hermes.active-profile": "beta", owner: "beta" },
    profile: "beta",
    profileGeneration: 10,
  };
  runtime.applySwitchProfileResult({
    ok: true,
    profileName: "beta",
    softSwitched: true,
    profileGeneration: 10,
  } as any);
  advanceProfileSwitchGeneration();
  await uiStore.reloadUiStore({ expectedProfile: "beta" });
  store.set(activeProfileAtom, "beta");
  writes.length = 0;

  // Now release the stale soft restore result (profileGeneration 9 < 10).
  resolveRestore({
    ok: true,
    canceled: false,
    targetProfileName: "restored-work",
    apiBaseUrl: "http://127.0.0.1:49152",
    gatewayUrl: "ws://127.0.0.1:49152/api/ws",
    importedEntries: ["config.yaml", "desktop-ui.sqlite"],
    fileCount: 2,
    totalBytes: 2048,
    warnings: [],
    pausedCronJobs: 1,
    softSwitched: true,
    profileGeneration: 9,
  });

  await waitFor(() =>
    expect(screen.getByText(/已切换至其他档案|已保留当前档案/)).toBeTruthy(),
  );
  expect(store.get(activeProfileAtom)).toBe("beta");
  expect(window.__HERMES_RUNTIME__?.currentProfile).toBe("beta");
  expect((window.__HERMES_RUNTIME__ as any)?.profileGeneration).toBe(10);
  expect(uiStore.readUiValue("hermes.active-profile", "")).toBe("beta");
  expect(uiStore.readUiValue("owner", "")).toBe("beta");
  expect(writes).toEqual([]);
  expect(store.get(profileSwitchingAtom).active).toBe(false);

  delete window.__HERMES_RUNTIME__;
});

it("drops a delayed fallback restore result when authoritative native get_runtime_config is already on beta (R5 P0)", async () => {
  const writes: Array<{ key: string; value: unknown; profile?: string }> = [];
  const uiStoreSnapshot = vi.fn(async () => ({
    kv: { "hermes.active-profile": "beta", owner: "beta" },
    profile: "beta",
    profileGeneration: 10,
  }));
  const uiStoreSetKv = vi.fn(async (payload: { key: string; value: unknown; profile?: string }) => {
    writes.push(payload);
    return true;
  });
  const fetchRuntimeConfig = vi.fn(async () => ({
    currentProfile: "beta",
    profileGeneration: 10,
    backendReady: true,
    connectionMode: "managed" as const,
  }));
  const restore = vi.fn(async () => ({
    ok: true,
    canceled: false,
    targetProfileName: "restored-work",
    apiBaseUrl: "http://127.0.0.1:49152",
    gatewayUrl: "ws://127.0.0.1:49152/api/ws",
    importedEntries: ["config.yaml", "desktop-ui.sqlite"],
    fileCount: 2,
    totalBytes: 2048,
    warnings: [],
    pausedCronJobs: 1,
    softSwitched: undefined,
    profileGeneration: 9,
  }));

  window.__HERMES_RUNTIME__ = {
    platform: "tauri",
    connectionMode: "managed",
    backendReady: true,
    currentProfile: "beta",
    profileGeneration: 10,
  } as any;
  Object.defineProperty(window, "hermesDesktop", {
    configurable: true,
    value: {
      importProfileBackup: restore,
      uiStoreSnapshot,
      uiStoreSetKv,
      fetchRuntimeConfig,
    },
  });
  await uiStore.reloadUiStore({ expectedProfile: "beta" });

  const store = createStore();
  store.set(activeProfileAtom, "beta");
  writes.length = 0;

  render(
    <Provider store={store}>
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter><BackupRoute /></MemoryRouter>
      </QueryClientProvider>
    </Provider>,
  );

  fireEvent.click(screen.getByRole("button", { name: "导入备份" }));
  await waitFor(() =>
    expect(screen.getByText(/已切换至其他档案|已保留当前档案/)).toBeTruthy(),
  );

  expect(store.get(activeProfileAtom)).toBe("beta");
  expect(window.__HERMES_RUNTIME__?.currentProfile).toBe("beta");
  expect(uiStore.readUiValue("owner", "")).toBe("beta");
  expect(writes).toEqual([]);
  expect(store.get(profileSwitchingAtom).active).toBe(false);

  delete window.__HERMES_RUNTIME__;
});

it.each([
  { mode: "rejected", setup: (fn: ReturnType<typeof vi.fn>) => fn.mockRejectedValueOnce(new Error("sqlite corrupt")) },
  { mode: "malformed", setup: (fn: ReturnType<typeof vi.fn>) => fn.mockResolvedValueOnce({ kv: null }) },
])("gates active-profile writes and shows an error alert when ui_store snapshot is $mode (R5 P2)", async ({ setup }) => {
  const { useAtomValue } = await import("jotai");
  const writes: Array<{ key: string; value: unknown; profile?: string }> = [];
  const uiStoreSnapshot = vi.fn(async () => ({
    kv: { "hermes.active-profile": "alpha" },
    profile: "alpha",
    profileGeneration: 8,
  }));
  const uiStoreSetKv = vi.fn(async (payload: { key: string; value: unknown; profile?: string }) => {
    writes.push(payload);
    return true;
  });
  const restore = vi.fn(async () => {
    setup(uiStoreSnapshot);
    return {
      ok: true,
      canceled: false,
      targetProfileName: "restored-work",
      apiBaseUrl: "http://127.0.0.1:49152",
      gatewayUrl: "ws://127.0.0.1:49152/api/ws",
      importedEntries: ["config.yaml", "desktop-ui.sqlite"],
      fileCount: 2,
      totalBytes: 2048,
      warnings: [],
      pausedCronJobs: 1,
      softSwitched: undefined,
      profileGeneration: 9,
    };
  });
  vi.mocked(verifyBackendVersion).mockReset().mockResolvedValue({ kind: "ok", backendVersion: "1.0.8" });

  window.__HERMES_RUNTIME__ = {
    platform: "tauri",
    connectionMode: "managed",
    backendReady: true,
    currentProfile: "alpha",
    profileGeneration: 8,
  } as any;
  Object.defineProperty(window, "hermesDesktop", {
    configurable: true,
    value: { importProfileBackup: restore, uiStoreSnapshot, uiStoreSetKv },
  });
  await uiStore.reloadUiStore({ expectedProfile: "alpha" });

  const store = createStore();
  let observedActive = "";
  function ActiveSubscriber() {
    observedActive = useAtomValue(activeProfileAtom);
    return null;
  }

  render(
    <Provider store={store}>
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <BackupRoute />
          <ActiveSubscriber />
        </MemoryRouter>
      </QueryClientProvider>
    </Provider>,
  );

  fireEvent.click(screen.getByRole("button", { name: "导入备份" }));
  await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
  await waitFor(() => expect(store.get(profileSwitchingAtom).active).toBe(false));

  expect(uiStore.isUiStoreReady()).toBe(false);
  expect(writes).toEqual([]);
  expect(uiStore.readUiValue("hermes.active-profile", "")).toBe("");
  expect(observedActive).toBe("restored-work");
  expect(store.get(activeProfileAtom)).toBe("restored-work");

  delete window.__HERMES_RUNTIME__;
});

it("aborts delayed useSetActiveProfile completion when applySwitchProfileResult rejects stale generation without writing beta to restored-work SQLite (R6 P0-2)", async () => {
  const { useSetActiveProfile } = await import("@/hooks/use-profiles");
  const writes: Array<{ key: string; value: unknown; profile?: string }> = [];
  const uiStoreSnapshot = vi.fn(async () => ({
    kv: { "hermes.active-profile": "restored-work" },
    profile: "restored-work",
    profileGeneration: 10,
  }));
  const uiStoreSetKv = vi.fn(async (payload: { key: string; value: unknown; profile?: string }) => {
    writes.push(payload);
    return true;
  });
  let resolveSwitch!: (val: unknown) => void;
  const switchProfile = vi.fn(() => new Promise((resolve) => { resolveSwitch = resolve; }));

  window.__HERMES_RUNTIME__ = {
    platform: "tauri",
    connectionMode: "managed",
    backendReady: true,
    nativeGateway: true,
    currentProfile: "restored-work",
    profileGeneration: 10,
  } as any;
  Object.defineProperty(window, "hermesDesktop", {
    configurable: true,
    value: { switchProfile, uiStoreSnapshot, uiStoreSetKv },
  });
  await uiStore.reloadUiStoreForProfile({ expectedProfile: "restored-work", expectedNativeGeneration: 10 });

  const store = createStore();
  let triggerSwitch!: (name: string) => Promise<unknown>;
  function Harness() {
    const mutation = useSetActiveProfile();
    triggerSwitch = (name) => mutation.mutateAsync(name);
    return null;
  }

  render(
    <Provider store={store}>
      <QueryClientProvider client={new QueryClient()}>
        <Harness />
      </QueryClientProvider>
    </Provider>,
  );
  store.set(activeProfileAtom, "restored-work");
  writes.length = 0;

  const pending = triggerSwitch("beta");
  await waitFor(() => expect(resolveSwitch).toBeTypeOf("function"));

  // Delayed beta reply arrives with stale profileGeneration 9 < 10.
  resolveSwitch({
    ok: true,
    profileName: "beta",
    softSwitched: true,
    profileGeneration: 9,
  });
  await pending;

  expect(window.__HERMES_RUNTIME__?.currentProfile).toBe("restored-work");
  expect((window.__HERMES_RUNTIME__ as any)?.profileGeneration).toBe(10);
  expect(store.get(activeProfileAtom)).toBe("restored-work");
  expect(uiStore.readUiValue("hermes.active-profile", "")).toBe("restored-work");
  expect(writes).toEqual([]);

  delete window.__HERMES_RUNTIME__;
});

it("retries transient fetchRuntimeConfig failure and locks reconciliation when persistent failure occurs after committed restore (R6 P1)", async () => {
  const writes: Array<{ key: string; value: unknown; profile?: string }> = [];
  const uiStoreSnapshot = vi.fn(async () => ({
    kv: { "hermes.active-profile": "alpha" },
    profile: "alpha",
    profileGeneration: 8,
  }));
  const uiStoreSetKv = vi.fn(async (payload: { key: string; value: unknown; profile?: string }) => {
    writes.push(payload);
    return true;
  });

  // Case 1: Single transient rejection succeeds on retry and reconciles to restored-work.
  const fetchRuntimeConfig = vi.fn()
    .mockRejectedValueOnce(new Error("transient ipc glitch"))
    .mockResolvedValueOnce({
      currentProfile: "restored-work",
      profileGeneration: 9,
      backendReady: true,
      connectionMode: "managed",
    });
  const restore = vi.fn(async () => {
    uiStoreSnapshot.mockResolvedValueOnce({
      kv: { "hermes.active-profile": "work" },
      profile: "restored-work",
      profileGeneration: 9,
    });
    return {
      ok: true,
      canceled: false,
      targetProfileName: "restored-work",
      apiBaseUrl: "http://127.0.0.1:49152",
      gatewayUrl: "ws://127.0.0.1:49152/api/ws",
      importedEntries: ["config.yaml", "desktop-ui.sqlite"],
      fileCount: 2,
      totalBytes: 2048,
      warnings: [],
      pausedCronJobs: 1,
      softSwitched: true,
      profileGeneration: 9,
    };
  });

  window.__HERMES_RUNTIME__ = {
    platform: "tauri",
    connectionMode: "managed",
    backendReady: true,
    nativeGateway: true,
    currentProfile: "alpha",
    profileGeneration: 8,
  } as any;
  Object.defineProperty(window, "hermesDesktop", {
    configurable: true,
    value: { importProfileBackup: restore, uiStoreSnapshot, uiStoreSetKv, fetchRuntimeConfig },
  });
  await uiStore.reloadUiStoreForProfile({ expectedProfile: "alpha", expectedNativeGeneration: 8 });

  const store = createStore();
  const { unmount } = render(
    <Provider store={store}>
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter><BackupRoute /></MemoryRouter>
      </QueryClientProvider>
    </Provider>,
  );

  fireEvent.click(screen.getByRole("button", { name: "导入备份" }));
  await screen.findByText(/已恢复到新档案 restored-work/);
  expect(fetchRuntimeConfig).toHaveBeenCalledTimes(2);
  expect(store.get(activeProfileAtom)).toBe("restored-work");
  expect(uiStore.isUiStoreReady()).toBe(true);
  unmount();

  // Case 2: Persistent fetchRuntimeConfig failure must NOT leave old alpha store ready/editable.
  const alwaysFailFetch = vi.fn().mockRejectedValue(new Error("native config read failed"));
  const restore2 = vi.fn(async () => ({
    ok: true,
    canceled: false,
    targetProfileName: "restored-work-2",
    apiBaseUrl: "http://127.0.0.1:49152",
    gatewayUrl: "ws://127.0.0.1:49152/api/ws",
    importedEntries: ["config.yaml"],
    fileCount: 1,
    totalBytes: 512,
    warnings: [],
    pausedCronJobs: 0,
    softSwitched: true,
    profileGeneration: 10,
  }));
  window.__HERMES_RUNTIME__ = {
    platform: "tauri",
    connectionMode: "managed",
    backendReady: true,
    nativeGateway: true,
    currentProfile: "alpha",
    profileGeneration: 8,
  } as any;
  uiStoreSnapshot.mockResolvedValue({
    kv: { "hermes.active-profile": "alpha" },
    profile: "alpha",
    profileGeneration: 8,
  });
  Object.defineProperty(window, "hermesDesktop", {
    configurable: true,
    value: { importProfileBackup: restore2, uiStoreSnapshot, uiStoreSetKv, fetchRuntimeConfig: alwaysFailFetch },
  });
  await uiStore.reloadUiStoreForProfile({ expectedProfile: "alpha", expectedNativeGeneration: 8 });
  writes.length = 0;

  const store2 = createStore();
  render(
    <Provider store={store2}>
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter><BackupRoute /></MemoryRouter>
      </QueryClientProvider>
    </Provider>,
  );

  fireEvent.click(screen.getByRole("button", { name: "导入备份" }));
  await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
  expect(alwaysFailFetch.mock.calls.length).toBeGreaterThanOrEqual(2);
  expect(uiStore.isUiStoreReady()).toBe(false);
  expect((uiStore as any).isProfileAuthorityLocked?.()).toBe(true);
  expect(writes).toEqual([]);

  delete window.__HERMES_RUNTIME__;
});

it("accepts a newer native restore (gen 10) even when an earlier held beta switch reply (gen 9) delivered during file picking (R7 P0-2)", async () => {
  const { advanceProfileSwitchGeneration } = await import("@/lib/session-profile");
  const { runtime } = await import("@/lib/runtime");
  const writes: Array<{ key: string; value: unknown; profile?: string }> = [];
  let liveSnapshot = {
    kv: { "hermes.active-profile": "alpha" } as Record<string, unknown>,
    profile: "alpha",
    profileGeneration: 8,
  };
  const uiStoreSnapshot = vi.fn(async () => ({ ...liveSnapshot, kv: { ...liveSnapshot.kv } }));
  const uiStoreSetKv = vi.fn(async (payload: { key: string; value: unknown; profile?: string }) => {
    writes.push(payload);
    return true;
  });
  let resolveRestore!: (val: unknown) => void;
  const restore = vi.fn(() => new Promise((resolve) => { resolveRestore = resolve; }));
  const fetchRuntimeConfig = vi.fn(async () => ({
    currentProfile: "restored-work",
    profileGeneration: 10,
    backendReady: true,
    connectionMode: "managed" as const,
  }));

  window.__HERMES_RUNTIME__ = {
    platform: "tauri",
    connectionMode: "managed",
    backendReady: true,
    nativeGateway: true,
    currentProfile: "alpha",
    profileGeneration: 8,
  } as any;
  Object.defineProperty(window, "hermesDesktop", {
    configurable: true,
    value: { importProfileBackup: restore, uiStoreSnapshot, uiStoreSetKv, fetchRuntimeConfig },
  });
  await uiStore.reloadUiStoreForProfile({ expectedProfile: "alpha", expectedNativeGeneration: 8 });

  const store = createStore();
  render(
    <Provider store={store}>
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter><BackupRoute /></MemoryRouter>
      </QueryClientProvider>
    </Provider>,
  );

  fireEvent.click(screen.getByRole("button", { name: "导入备份" }));
  await waitFor(() => expect(restore).toHaveBeenCalledTimes(1));

  // While picker is open, earlier held beta reply (gen 9) delivers and advances local counter.
  liveSnapshot = { kv: { "hermes.active-profile": "beta" }, profile: "beta", profileGeneration: 9 };
  runtime.applySwitchProfileResult({ ok: true, profileName: "beta", softSwitched: true, profileGeneration: 9 });
  advanceProfileSwitchGeneration();
  await uiStore.reloadUiStoreForProfile({ expectedProfile: "beta", expectedNativeGeneration: 9 });
  store.set(activeProfileAtom, "beta");
  writes.length = 0;

  // Picker confirms; Rust commits restored-work at gen 10 (> beta gen 9).
  liveSnapshot = {
    kv: { "hermes.active-profile": "restored-work" },
    profile: "restored-work",
    profileGeneration: 10,
  };
  resolveRestore({
    ok: true,
    canceled: false,
    targetProfileName: "restored-work",
    apiBaseUrl: "http://127.0.0.1:49152",
    gatewayUrl: "ws://127.0.0.1:49152/api/ws",
    importedEntries: ["config.yaml", "desktop-ui.sqlite"],
    fileCount: 2,
    totalBytes: 2048,
    warnings: [],
    pausedCronJobs: 0,
    softSwitched: true,
    profileGeneration: 10,
  });

  await screen.findByText(/已恢复到新档案 restored-work/);
  expect(store.get(activeProfileAtom)).toBe("restored-work");
  expect(window.__HERMES_RUNTIME__?.currentProfile).toBe("restored-work");
  expect((window.__HERMES_RUNTIME__ as any)?.profileGeneration).toBe(10);
  expect(uiStore.isUiStoreReady()).toBe(true);
  expect(writes).toContainEqual(
    expect.objectContaining({ key: "hermes.active-profile", value: "restored-work", profile: "restored-work" }),
  );

  delete window.__HERMES_RUNTIME__;
});

it("engages reconciliation lock before the first fetchRuntimeConfig attempt so alpha cannot be edited during retry wait (R7 P1-1)", async () => {
  const writes: Array<{ key: string; value: unknown; profile?: string }> = [];
  const uiStoreSnapshot = vi.fn(async () => ({
    kv: { "hermes.active-profile": "alpha" },
    profile: "alpha",
    profileGeneration: 8,
  }));
  const uiStoreSetKv = vi.fn(async (payload: { key: string; value: unknown; profile?: string }) => {
    writes.push(payload);
    return true;
  });
  let releaseSecondFetch!: (val: unknown) => void;
  const fetchRuntimeConfig = vi.fn()
    .mockRejectedValueOnce(new Error("transient-1"))
    .mockImplementationOnce(() => new Promise((resolve) => { releaseSecondFetch = resolve; }));
  const restore = vi.fn(async () => {
    uiStoreSnapshot.mockResolvedValueOnce({
      kv: { "hermes.active-profile": "restored-work" },
      profile: "restored-work",
      profileGeneration: 9,
    });
    return {
      ok: true,
      canceled: false,
      targetProfileName: "restored-work",
      apiBaseUrl: "http://127.0.0.1:49152",
      gatewayUrl: "ws://127.0.0.1:49152/api/ws",
      importedEntries: ["config.yaml"],
      fileCount: 1,
      totalBytes: 512,
      warnings: [],
      pausedCronJobs: 0,
      softSwitched: true,
      profileGeneration: 9,
    };
  });

  window.__HERMES_RUNTIME__ = {
    platform: "tauri",
    connectionMode: "managed",
    backendReady: true,
    nativeGateway: true,
    currentProfile: "alpha",
    profileGeneration: 8,
  } as any;
  Object.defineProperty(window, "hermesDesktop", {
    configurable: true,
    value: { importProfileBackup: restore, uiStoreSnapshot, uiStoreSetKv, fetchRuntimeConfig },
  });
  await uiStore.reloadUiStoreForProfile({ expectedProfile: "alpha", expectedNativeGeneration: 8 });
  writes.length = 0;

  const store = createStore();
  render(
    <Provider store={store}>
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter><BackupRoute /></MemoryRouter>
      </QueryClientProvider>
    </Provider>,
  );

  fireEvent.click(screen.getByRole("button", { name: "导入备份" }));
  await waitFor(() => expect(releaseSecondFetch).toBeTypeOf("function"));

  // While 2nd fetchRuntimeConfig retry is pending, reconciliation lock MUST already be engaged!
  expect(uiStore.isProfileAuthorityLocked()).toBe(true);
  expect(uiStore.isUiStoreReady()).toBe(false);
  expect(uiStore.writeUiValue("probe.preference", 42)).toBe(false);
  expect(writes).toEqual([]);

  // Release 2nd fetch -> reconciles cleanly and unlocks on restored-work.
  releaseSecondFetch({
    currentProfile: "restored-work",
    profileGeneration: 9,
    backendReady: true,
    connectionMode: "managed",
  });
  await screen.findByText(/已恢复到新档案 restored-work/);
  expect(uiStore.isProfileAuthorityLocked()).toBe(false);
  expect(uiStore.isUiStoreReady()).toBe(true);
  expect(store.get(activeProfileAtom)).toBe("restored-work");

  delete window.__HERMES_RUNTIME__;
});

it("never clears or locks a newer beta store when a superseded restore retry fails or a stale manual resync delivers late (R7 P1-2)", async () => {
  const { advanceProfileSwitchGeneration } = await import("@/lib/session-profile");
  const { runtime } = await import("@/lib/runtime");
  const writes: Array<{ key: string; value: unknown; profile?: string }> = [];
  let liveSnap = {
    kv: { "hermes.active-profile": "alpha", owner: "alpha" } as Record<string, unknown>,
    profile: "alpha",
    profileGeneration: 8,
  };
  const uiStoreSnapshot = vi.fn(async () => ({ ...liveSnap, kv: { ...liveSnap.kv } }));
  const uiStoreSetKv = vi.fn(async (payload: { key: string; value: unknown; profile?: string }) => {
    writes.push(payload);
    return true;
  });

  // Case A: Hold 3rd failing fetchRuntimeConfig; complete beta (gen 10); release rejection.
  let rejectThird!: (err: Error) => void;
  const fetchRuntimeConfig = vi.fn()
    .mockRejectedValueOnce(new Error("fail-1"))
    .mockRejectedValueOnce(new Error("fail-2"))
    .mockImplementationOnce(() => new Promise((_res, rej) => { rejectThird = rej; }));
  const restore = vi.fn(async () => ({
    ok: true,
    canceled: false,
    targetProfileName: "restored-work",
    apiBaseUrl: "http://127.0.0.1:49152",
    gatewayUrl: "ws://127.0.0.1:49152/api/ws",
    importedEntries: ["config.yaml"],
    fileCount: 1,
    totalBytes: 512,
    warnings: [],
    pausedCronJobs: 0,
    softSwitched: true,
    profileGeneration: 9,
  }));

  window.__HERMES_RUNTIME__ = {
    platform: "tauri",
    connectionMode: "managed",
    backendReady: true,
    nativeGateway: true,
    currentProfile: "alpha",
    profileGeneration: 8,
  } as any;
  Object.defineProperty(window, "hermesDesktop", {
    configurable: true,
    value: { importProfileBackup: restore, uiStoreSnapshot, uiStoreSetKv, fetchRuntimeConfig },
  });
  await uiStore.reloadUiStoreForProfile({ expectedProfile: "alpha", expectedNativeGeneration: 8 });

  const store = createStore();
  const { unmount } = render(
    <Provider store={store}>
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter><BackupRoute /></MemoryRouter>
      </QueryClientProvider>
    </Provider>,
  );

  fireEvent.click(screen.getByRole("button", { name: "导入备份" }));
  await waitFor(() => expect(rejectThird).toBeTypeOf("function"));

  // Beta switch completes at gen 10 while 3rd attempt is still pending.
  liveSnap = { kv: { "hermes.active-profile": "beta", owner: "beta" }, profile: "beta", profileGeneration: 10 };
  runtime.applySwitchProfileResult({ ok: true, profileName: "beta", softSwitched: true, profileGeneration: 10 });
  advanceProfileSwitchGeneration();
  await uiStore.reloadUiStoreForProfile({ expectedProfile: "beta", expectedNativeGeneration: 10 });
  store.set(activeProfileAtom, "beta");

  // Release 3rd rejection: must NOT clear beta's cache or lock beta!
  rejectThird(new Error("read unavailable"));
  await new Promise((resolve) => setTimeout(resolve, 40));

  expect(uiStore.isUiStoreReady()).toBe(true);
  expect(uiStore.isProfileAuthorityLocked()).toBe(false);
  expect(uiStore.readUiValue("owner", "")).toBe("beta");
  expect(store.get(activeProfileAtom)).toBe("beta");
  unmount();

  // Case B: Exhaust 3 retries -> click manual resync -> hold gen 9 config -> beta switches at gen 10 -> release stale gen 9 config.
  let releaseManualFetch!: (val: unknown) => void;
  const fetch2 = vi.fn()
    .mockRejectedValueOnce(new Error("fail-1"))
    .mockRejectedValueOnce(new Error("fail-2"))
    .mockRejectedValueOnce(new Error("fail-3"))
    .mockImplementationOnce(() => new Promise((resolve) => { releaseManualFetch = resolve; }));
  liveSnap = { kv: { "hermes.active-profile": "alpha", owner: "alpha" }, profile: "alpha", profileGeneration: 8 };
  window.__HERMES_RUNTIME__ = {
    platform: "tauri",
    connectionMode: "managed",
    backendReady: true,
    nativeGateway: true,
    currentProfile: "alpha",
    profileGeneration: 8,
  } as any;
  Object.defineProperty(window, "hermesDesktop", {
    configurable: true,
    value: { importProfileBackup: restore, uiStoreSnapshot, uiStoreSetKv, fetchRuntimeConfig: fetch2 },
  });
  await uiStore.reloadUiStoreForProfile({ expectedProfile: "alpha", expectedNativeGeneration: 8 });

  const store2 = createStore();
  render(
    <Provider store={store2}>
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter><BackupRoute /></MemoryRouter>
      </QueryClientProvider>
    </Provider>,
  );

  fireEvent.click(screen.getByRole("button", { name: "导入备份" }));
  const resyncBtn = await screen.findByRole("button", { name: "重新同步档案状态" });
  fireEvent.click(resyncBtn);
  await waitFor(() => expect(releaseManualFetch).toBeTypeOf("function"));

  // Beta switch completes cleanly at gen 10 while manual resync fetch is pending.
  liveSnap = { kv: { "hermes.active-profile": "beta", owner: "beta" }, profile: "beta", profileGeneration: 10 };
  runtime.applySwitchProfileResult({ ok: true, profileName: "beta", softSwitched: true, profileGeneration: 10 });
  advanceProfileSwitchGeneration();
  await uiStore.reloadUiStoreForProfile({ expectedProfile: "beta", expectedNativeGeneration: 10 });
  store2.set(activeProfileAtom, "beta");

  // Release stale gen 9 manual resync response: must NOT reload or lock beta!
  releaseManualFetch({
    currentProfile: "restored-work",
    profileGeneration: 9,
    backendReady: true,
    connectionMode: "managed",
  });
  await new Promise((resolve) => setTimeout(resolve, 40));

  expect(uiStore.isUiStoreReady()).toBe(true);
  expect(uiStore.isProfileAuthorityLocked()).toBe(false);
  expect(uiStore.readUiValue("owner", "")).toBe("beta");
  expect(store2.get(activeProfileAtom)).toBe("beta");

  delete window.__HERMES_RUNTIME__;
});

it("keeps gen 10 lock intact and surfaces recovery alert when a pre-restore beta@9 snapshot lands during gen 10 verification (R8 P0)", async () => {
  const { advanceProfileSwitchGeneration } = await import("@/lib/session-profile");
  const { runtime } = await import("@/lib/runtime");
  const writes: Array<{ key: string; value: unknown; profile?: string }> = [];

  // Variant A: Transient retry failure; delayed beta@9 snapshot lands mid-retry; retry 2 succeeds -> restored-work@10.
  let resolveBeta9Snap!: (val: unknown) => void;
  const uiStoreSnapshot = vi.fn()
    .mockResolvedValueOnce({
      kv: { "hermes.active-profile": "alpha", owner: "alpha" },
      profile: "alpha",
      profileGeneration: 8,
    })
    .mockImplementationOnce(() => new Promise((resolve) => { resolveBeta9Snap = resolve; }))
    .mockResolvedValueOnce({
      kv: { "hermes.active-profile": "work", owner: "clone-10" },
      profile: "restored-work",
      profileGeneration: 10,
    });
  const uiStoreSetKv = vi.fn(async (payload: { key: string; value: unknown; profile?: string }) => {
    writes.push(payload);
    return true;
  });
  let resolveRestore!: (val: unknown) => void;
  const restore = vi.fn(() => new Promise((resolve) => { resolveRestore = resolve; }));
  let releaseRetry2!: (val: unknown) => void;
  const fetchRuntimeConfig = vi.fn()
    .mockRejectedValueOnce(new Error("transient-1"))
    .mockImplementationOnce(() => new Promise((resolve) => { releaseRetry2 = resolve; }));

  window.__HERMES_RUNTIME__ = {
    platform: "tauri",
    connectionMode: "managed",
    backendReady: true,
    nativeGateway: true,
    currentProfile: "alpha",
    profileGeneration: 8,
  } as any;
  Object.defineProperty(window, "hermesDesktop", {
    configurable: true,
    value: { importProfileBackup: restore, uiStoreSnapshot, uiStoreSetKv, fetchRuntimeConfig },
  });
  await uiStore.reloadUiStoreForProfile({ expectedProfile: "alpha", expectedNativeGeneration: 8 });

  const store = createStore();
  store.set(activeProfileAtom, "alpha");
  const { unmount } = render(
    <Provider store={store}>
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter><BackupRoute /></MemoryRouter>
      </QueryClientProvider>
    </Provider>,
  );

  fireEvent.click(screen.getByRole("button", { name: "导入备份" }));
  await waitFor(() => expect(restore).toHaveBeenCalledTimes(1));

  // Beta switch reply delivers during picker and starts beta@9 SQLite load (delayed).
  runtime.applySwitchProfileResult({ ok: true, profileName: "beta", softSwitched: true, profileGeneration: 9 });
  advanceProfileSwitchGeneration();
  const pendingBetaReload = uiStore.reloadUiStoreForProfile({
    expectedProfile: "beta",
    expectedNativeGeneration: 9,
  });
  await waitFor(() => expect(resolveBeta9Snap).toBeTypeOf("function"));

  // Restored clone commits at gen 10; fetch 1 fails, fetch 2 held.
  resolveRestore({
    ok: true,
    canceled: false,
    targetProfileName: "restored-work",
    apiBaseUrl: "http://127.0.0.1:49152",
    gatewayUrl: "ws://127.0.0.1:49152/api/ws",
    importedEntries: ["config.yaml", "desktop-ui.sqlite"],
    fileCount: 2,
    totalBytes: 2048,
    warnings: [],
    pausedCronJobs: 0,
    softSwitched: true,
    profileGeneration: 10,
  });
  await waitFor(() => expect(releaseRetry2).toBeTypeOf("function"));
  expect(uiStore.isProfileAuthorityLocked()).toBe(true);

  // Release delayed beta@9 snapshot while gen 10 retry is held: MUST NOT unlock or publish beta!
  resolveBeta9Snap({
    kv: { "hermes.active-profile": "beta", owner: "beta-9" },
    profile: "beta",
    profileGeneration: 9,
  });
  expect(await pendingBetaReload).toEqual({ ok: false, reason: "stale" });
  expect(uiStore.isProfileAuthorityLocked()).toBe(true);
  expect(uiStore.isUiStoreReady()).toBe(false);
  expect(uiStore.readUiValue("owner", "")).not.toBe("beta-9");

  // Retry 2 succeeds -> reconciles cleanly to restored-work@10.
  releaseRetry2({
    currentProfile: "restored-work",
    profileGeneration: 10,
    backendReady: true,
    connectionMode: "managed",
  });
  await screen.findByText(/已恢复到新档案 restored-work/);
  expect(store.get(activeProfileAtom)).toBe("restored-work");
  expect(uiStore.isProfileAuthorityLocked()).toBe(false);
  expect(uiStore.isUiStoreReady()).toBe(true);
  unmount();

  // Variant B: Same delayed beta@9 snapshot lands mid-retry, then ALL retries exhaust -> MUST stay locked & show recovery button!
  let resolveBeta9SnapB!: (val: unknown) => void;
  const uiStoreSnapshotB = vi.fn()
    .mockResolvedValueOnce({
      kv: { "hermes.active-profile": "alpha", owner: "alpha" },
      profile: "alpha",
      profileGeneration: 8,
    })
    .mockImplementationOnce(() => new Promise((resolve) => { resolveBeta9SnapB = resolve; }));
  let resolveRestoreB!: (val: unknown) => void;
  const restoreB = vi.fn(() => new Promise((resolve) => { resolveRestoreB = resolve; }));
  let rejectRetry2B!: (err: Error) => void;
  const fetchRuntimeConfigB = vi.fn()
    .mockRejectedValueOnce(new Error("fail-1"))
    .mockImplementationOnce(() => new Promise((_res, rej) => { rejectRetry2B = rej; }))
    .mockRejectedValueOnce(new Error("fail-3"));

  window.__HERMES_RUNTIME__ = {
    platform: "tauri",
    connectionMode: "managed",
    backendReady: true,
    nativeGateway: true,
    currentProfile: "alpha",
    profileGeneration: 8,
  } as any;
  Object.defineProperty(window, "hermesDesktop", {
    configurable: true,
    value: {
      importProfileBackup: restoreB,
      uiStoreSnapshot: uiStoreSnapshotB,
      uiStoreSetKv,
      fetchRuntimeConfig: fetchRuntimeConfigB,
    },
  });
  await uiStore.reloadUiStoreForProfile({ expectedProfile: "alpha", expectedNativeGeneration: 8 });

  const storeB = createStore();
  storeB.set(activeProfileAtom, "alpha");
  render(
    <Provider store={storeB}>
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter><BackupRoute /></MemoryRouter>
      </QueryClientProvider>
    </Provider>,
  );

  fireEvent.click(screen.getByRole("button", { name: "导入备份" }));
  await waitFor(() => expect(restoreB).toHaveBeenCalledTimes(1));

  runtime.applySwitchProfileResult({ ok: true, profileName: "beta", softSwitched: true, profileGeneration: 9 });
  advanceProfileSwitchGeneration();
  const pendingBetaReloadB = uiStore.reloadUiStoreForProfile({
    expectedProfile: "beta",
    expectedNativeGeneration: 9,
  });
  await waitFor(() => expect(resolveBeta9SnapB).toBeTypeOf("function"));

  resolveRestoreB({
    ok: true,
    canceled: false,
    targetProfileName: "restored-work",
    apiBaseUrl: "http://127.0.0.1:49152",
    gatewayUrl: "ws://127.0.0.1:49152/api/ws",
    importedEntries: ["config.yaml"],
    fileCount: 1,
    totalBytes: 512,
    warnings: [],
    pausedCronJobs: 0,
    softSwitched: true,
    profileGeneration: 10,
  });
  await waitFor(() => expect(rejectRetry2B).toBeTypeOf("function"));

  resolveBeta9SnapB({
    kv: { "hermes.active-profile": "beta", owner: "beta-9" },
    profile: "beta",
    profileGeneration: 9,
  });
  expect(await pendingBetaReloadB).toEqual({ ok: false, reason: "stale" });

  // Exhaust remaining retries: MUST show recovery button & keep locked (never "已保留当前档案")!
  rejectRetry2B(new Error("fail-2"));
  await screen.findByRole("button", { name: "重新同步档案状态" });
  expect(screen.queryByText(/已保留当前档案/)).toBeNull();
  expect(uiStore.isProfileAuthorityLocked()).toBe(true);
  expect(uiStore.isUiStoreReady()).toBe(false);

  uiStore.__resetUiStoreForTests();
  delete window.__HERMES_RUNTIME__;
});

it("carries the bridge-acquired lock through fallback refresh_gateway_url and get_runtime_config waits and keeps Memory approval disabled until restored-work hydrates (R8 P1)", async () => {
  uiStore.__resetUiStoreForTests();
  const { importProfileBackupWithTransition } = await import("@/lib/tauri-bridge-parts/transition-helpers");
  const { queryClient: appQueryClient } = await import("@/lib/query-client");
  const { MemoryRoute } = await import("./memory");
  appQueryClient.clear();
  appQueryClient.setQueryData(["memory", "alpha"], {
    memory: {
      content: "alpha-entry",
      exists: true,
      lastModified: 1700000000,
      entries: [{ index: 0, content: "alpha-entry" }],
      charCount: 11,
      charLimit: 2200,
    },
    user: {
      content: "alpha-user",
      exists: true,
      lastModified: 1700000000,
      charCount: 10,
      charLimit: 1375,
    },
    stats: { totalSessions: 1, totalMessages: 1 },
  });
  appQueryClient.setQueryData(["config", "alpha"], {
    memory: { memory_enabled: true, user_profile_enabled: true, write_approval: false },
  });

  let releaseRefresh!: (val: unknown) => void;
  let releaseBridgeConfig!: (val: unknown) => void;
  const apiRequests: Array<{ path: string; method?: string }> = [];
  const tauriInvoke = vi.fn((cmd: string) => {
    if (cmd === "backup_import_profile") {
      return Promise.resolve({
        ok: true,
        canceled: false,
        targetProfileName: "restored-work",
        apiBaseUrl: "http://127.0.0.1:49152",
        gatewayUrl: "ws://127.0.0.1:49152/api/ws",
        importedEntries: ["config.yaml"],
        fileCount: 1,
        totalBytes: 512,
        warnings: [],
        pausedCronJobs: 0,
        softSwitched: false,
        profileGeneration: 9,
      });
    }
    if (cmd === "refresh_gateway_url") {
      return new Promise((resolve) => { releaseRefresh = resolve; });
    }
    if (cmd === "get_runtime_config") {
      return new Promise((resolve) => { releaseBridgeConfig = resolve; });
    }
    return Promise.resolve({});
  });
  (window as any).__TAURI_INTERNALS__ = { invoke: tauriInvoke };

  const uiStoreSnapshot = vi.fn()
    .mockResolvedValueOnce({
      kv: { "hermes.active-profile": "alpha" },
      profile: "alpha",
      profileGeneration: 8,
    })
    .mockResolvedValueOnce({
      kv: { "hermes.active-profile": "work" },
      profile: "restored-work",
      profileGeneration: 9,
    });
  const uiStoreSetKv = vi.fn(async () => true);
  const fetchRuntimeConfig = vi.fn(async () => ({
    currentProfile: "restored-work",
    profileGeneration: 9,
    backendReady: true,
    connectionMode: "managed" as const,
  }));
  const readMemory = vi.fn(async () => ({
    memory: {
      content: "work-entry",
      exists: true,
      lastModified: 1700000000,
      entries: [{ index: 0, content: "work-entry" }],
      charCount: 10,
      charLimit: 2200,
    },
    user: {
      content: "work-user",
      exists: true,
      lastModified: 1700000000,
      charCount: 9,
      charLimit: 1375,
    },
    stats: { totalSessions: 1, totalMessages: 1 },
  }));
  const apiRequest = vi.fn(async (req: { path: string; method?: string }) => {
    apiRequests.push(req);
    return { ok: true, status: 200, statusText: "OK", headers: {}, body: JSON.stringify({ ok: true }) };
  });

  vi.mocked(verifyBackendVersion).mockReset().mockResolvedValue({ kind: "ok" } as any);
  window.__HERMES_RUNTIME__ = {
    platform: "tauri",
    connectionMode: "managed",
    backendReady: true,
    nativeGateway: false,
    currentProfile: "alpha",
    profileGeneration: 8,
  } as any;
  Object.defineProperty(window, "hermesDesktop", {
    configurable: true,
    value: {
      importProfileBackup: (input?: any) => importProfileBackupWithTransition(input),
      uiStoreSnapshot,
      uiStoreSetKv,
      fetchRuntimeConfig,
      readMemory,
      apiRequest,
    },
  });
  await uiStore.reloadUiStoreForProfile({ expectedProfile: "alpha", expectedNativeGeneration: 8 });

  const store = createStore();
  store.set(activeProfileAtom, "alpha");
  render(
    <Provider store={store}>
      <QueryClientProvider client={appQueryClient}>
        <MemoryRouter>
          <BackupRoute />
          <MemoryRoute />
        </MemoryRouter>
      </QueryClientProvider>
    </Provider>,
  );

  fireEvent.click(screen.getByRole("button", { name: "导入备份" }));
  await waitFor(() => expect(releaseRefresh).toBeTypeOf("function"));

  // Held on refresh_gateway_url: Memory MUST already be invalidated (refetching work-entry) and approval disabled!
  expect(uiStore.isProfileAuthorityLocked()).toBe(true);
  await screen.findByText("work-entry");
  expect(readMemory).toHaveBeenCalled();
  const approvalToggle = screen.getByRole("button", { name: "写入前需审批" }) as HTMLButtonElement;
  expect(approvalToggle.disabled).toBe(true);
  fireEvent.click(approvalToggle);
  expect(apiRequests.filter((r) => r.method === "PUT")).toEqual([]);

  // Release refresh_gateway_url, held on bridge get_runtime_config: MUST stay locked & disabled!
  releaseRefresh({ gatewayUrl: "ws://127.0.0.1:49152/api/ws" });
  await waitFor(() => expect(releaseBridgeConfig).toBeTypeOf("function"));
  expect(uiStore.isProfileAuthorityLocked()).toBe(true);
  expect(approvalToggle.disabled).toBe(true);
  fireEvent.click(approvalToggle);
  expect(apiRequests.filter((r) => r.method === "PUT")).toEqual([]);

  // Release bridge get_runtime_config -> BackupRoute carries lock through verification & hydration, then unlocks on restored-work.
  releaseBridgeConfig({
    apiBaseUrl: "http://127.0.0.1:49152",
    gatewayUrl: "ws://127.0.0.1:49152/api/ws",
    currentProfile: "restored-work",
    profileGeneration: 9,
    backendReady: true,
    connectionMode: "managed",
  });
  await screen.findByText(/已恢复到新档案 restored-work/);
  expect(store.get(activeProfileAtom)).toBe("restored-work");
  expect(uiStore.isProfileAuthorityLocked()).toBe(false);
  expect(uiStore.isUiStoreReady()).toBe(true);

  delete (window as any).__TAURI_INTERNALS__;
  delete window.__HERMES_RUNTIME__;
  appQueryClient.clear();
});

it("keeps writes locked and actively reconciles winning profile when runtime observes alpha@11 or beta@11 before switch_profile reply delivers or after switch reply rejects (R9 P0)", async () => {
  const { importProfileBackupWithTransition } = await import("@/lib/tauri-bridge-parts/transition-helpers");
  const { queryClient: appQueryClient } = await import("@/lib/query-client");
  const { useSetActiveProfile } = await import("@/hooks/use-profiles");
  const { EXPECTED_BACKEND_VERSION } = await import("@/lib/build-info");
  const { MemoryRoute } = await import("./memory");

  const makeMemory = (entry: string) => ({
    memory: {
      content: entry,
      exists: true,
      lastModified: 1700000000,
      entries: [{ index: 0, content: entry }],
      charCount: entry.length,
      charLimit: 2200,
    },
    user: {
      content: `${entry}-user`,
      exists: true,
      lastModified: 1700000000,
      charCount: entry.length + 5,
      charLimit: 1375,
    },
    stats: { totalSessions: 1, totalMessages: 1 },
  });

  const makeFetchStub = (putPaths: string[]) =>
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (init?.method === "PUT") putPaths.push(url);
      const bodyObj = url.includes("/api/version")
        ? { version: EXPECTED_BACKEND_VERSION, name: "hermes-agent" }
        : init?.method === "PUT"
          ? { ok: true }
          : { memory: { memory_enabled: true, user_profile_enabled: true, write_approval: false } };
      return {
        ok: true,
        status: 200,
        json: async () => bodyObj,
        text: async () => JSON.stringify(bodyObj),
      } as Response;
    });

  // --- Scenario A: beta@9 hydrated -> restore@10 -> alpha@11 switch reply held -> retry reads alpha@11 ---
  uiStore.__resetUiStoreForTests();
  appQueryClient.clear();
  appQueryClient.setQueryData(["config", "beta"], {
    memory: { memory_enabled: true, user_profile_enabled: true, write_approval: false },
  });
  appQueryClient.setQueryData(["config", "alpha"], {
    memory: { memory_enabled: true, user_profile_enabled: true, write_approval: false },
  });

  let releaseAlpha11Snap!: (val: unknown) => void;
  let releaseAlpha11Switch!: (val: unknown) => void;
  const putPathsA: string[] = [];
  const fetchSpyA = makeFetchStub(putPathsA);
  const uiStoreSnapshotA = vi.fn()
    .mockResolvedValueOnce({
      kv: { "hermes.active-profile": "beta", owner: "beta-9" },
      profile: "beta",
      profileGeneration: 9,
    })
    .mockImplementationOnce(() => new Promise((resolve) => { releaseAlpha11Snap = resolve; }))
    .mockResolvedValue({
      kv: { "hermes.active-profile": "alpha", owner: "alpha-11" },
      profile: "alpha",
      profileGeneration: 11,
    });
  const uiStoreSetKvA = vi.fn(async () => true);
  const fetchRuntimeConfigA = vi.fn()
    .mockRejectedValueOnce(new Error("transient-1"))
    .mockResolvedValueOnce({
      currentProfile: "alpha",
      profileGeneration: 11,
      backendReady: true,
      connectionMode: "managed" as const,
    });
  const restoreA = vi.fn(async () => ({
    ok: true,
    canceled: false,
    targetProfileName: "restored-work",
    apiBaseUrl: "http://127.0.0.1:49152",
    gatewayUrl: "ws://127.0.0.1:49152/api/ws",
    importedEntries: ["config.yaml"],
    fileCount: 1,
    totalBytes: 512,
    warnings: [],
    pausedCronJobs: 0,
    softSwitched: true,
    profileGeneration: 10,
  }));
  const switchProfileA = vi.fn(() => new Promise((resolve) => { releaseAlpha11Switch = resolve; }));
  const readMemoryA = vi.fn(async () => makeMemory("alpha-entry"));
  const apiRequestA = vi.fn(async (req: { path: string; method?: string }) => {
    if (req.method === "PUT") putPathsA.push(req.path);
    if (req.path.startsWith("/api/version")) {
      return {
        ok: true,
        status: 200,
        statusText: "OK",
        headers: {},
        body: JSON.stringify({ version: EXPECTED_BACKEND_VERSION, name: "hermes-agent" }),
      };
    }
    if (req.path.startsWith("/api/config")) {
      return {
        ok: true,
        status: 200,
        statusText: "OK",
        headers: {},
        body: JSON.stringify(
          req.method === "PUT"
            ? { ok: true }
            : { memory: { memory_enabled: true, user_profile_enabled: true, write_approval: false } },
        ),
      };
    }
    return { ok: true, status: 200, statusText: "OK", headers: {}, body: JSON.stringify({ ok: true }) };
  });

  vi.mocked(verifyBackendVersion).mockReset().mockResolvedValue({ kind: "ok", backendVersion: "1.0.8" } as any);
  window.__HERMES_RUNTIME__ = {
    platform: "tauri",
    connectionMode: "managed",
    backendReady: true,
    nativeGateway: true,
    apiBaseUrl: "http://127.0.0.1:49152",
    currentProfile: "beta",
    profileGeneration: 9,
  } as any;
  Object.defineProperty(window, "hermesDesktop", {
    configurable: true,
    value: {
      importProfileBackup: restoreA,
      switchProfile: switchProfileA,
      uiStoreSnapshot: uiStoreSnapshotA,
      uiStoreSetKv: uiStoreSetKvA,
      fetchRuntimeConfig: fetchRuntimeConfigA,
      readMemory: readMemoryA,
      request: apiRequestA,
    },
  });
  await uiStore.reloadUiStoreForProfile({ expectedProfile: "beta", expectedNativeGeneration: 9 });

  function SidebarSwitchTrigger({ target }: { target: string }) {
    const sw = useSetActiveProfile();
    return <button type="button" onClick={() => sw.mutate(target)}>侧栏切档-{target}</button>;
  }

  const storeA = createStore();
  storeA.set(activeProfileAtom, "beta");
  const viewA = render(
    <Provider store={storeA}>
      <QueryClientProvider client={appQueryClient}>
        <MemoryRouter>
          <BackupRoute />
          <SidebarSwitchTrigger target="alpha" />
          <MemoryRoute />
        </MemoryRouter>
      </QueryClientProvider>
    </Provider>,
  );

  // Trigger restore@10 AND concurrent sidebar switch to alpha@11 (switch reply held).
  fireEvent.click(screen.getByRole("button", { name: "导入备份" }));
  fireEvent.click(screen.getByRole("button", { name: "侧栏切档-alpha" }));

  // Wait until retry 2 observed alpha@11 and started reconciling alpha@11 snapshot.
  await waitFor(() => expect(window.__HERMES_RUNTIME__?.currentProfile).toBe("alpha"));
  await waitFor(() => expect(releaseAlpha11Snap).toBeTypeOf("function"));

  // BEFORE alpha@11 finishes hydrating: MUST stay locked; approval toggle MUST be disabled; 0 PUTs to beta!
  expect(uiStore.isProfileAuthorityLocked()).toBe(true);
  expect(uiStore.isUiStoreReady()).toBe(false);
  const toggleA = screen.getByRole("button", { name: "写入前需审批" }) as HTMLButtonElement;
  expect(toggleA.disabled).toBe(true);
  fireEvent.click(toggleA);
  expect(putPathsA).toEqual([]);

  // Finish hydrating alpha@11 -> unlocks cleanly on alpha@11; approval PUT goes ONLY to alpha!
  releaseAlpha11Snap({
    kv: { "hermes.active-profile": "alpha", owner: "alpha-11" },
    profile: "alpha",
    profileGeneration: 11,
  });
  await waitFor(() => expect(storeA.get(activeProfileAtom)).toBe("alpha"));
  await waitFor(() => expect(uiStore.isProfileAuthorityLocked()).toBe(false));
  await waitFor(() => expect((screen.getByRole("button", { name: "写入前需审批" }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "写入前需审批" }));
  await waitFor(() => expect(putPathsA.some((u) => u.includes("/api/config?profile=alpha"))).toBe(true));
  expect(putPathsA.some((u) => u.includes("profile=beta"))).toBe(false);

  // Deliver the delayed switch_profile(alpha@11) reply -> stays cleanly on alpha@11.
  releaseAlpha11Switch({ ok: true, profileName: "alpha", softSwitched: true, profileGeneration: 11 });
  await waitFor(() => expect(uiStore.isUiStoreReady()).toBe(true));
  expect(storeA.get(activeProfileAtom)).toBe("alpha");
  fetchSpyA.mockRestore();
  viewA.unmount();

  // --- Scenario B: Reverse + lost/rejected sidebar switch reply on fallback bridge (alpha@8 -> restore@9 -> beta@10 reply REJECTED -> bridge reads beta@10) ---
  uiStore.__resetUiStoreForTests();
  appQueryClient.clear();
  appQueryClient.setQueryData(["config", "alpha"], {
    memory: { memory_enabled: true, user_profile_enabled: true, write_approval: false },
  });
  appQueryClient.setQueryData(["config", "beta"], {
    memory: { memory_enabled: true, user_profile_enabled: true, write_approval: false },
  });

  let releaseRefreshB!: (val: unknown) => void;
  let releaseBeta10Snap!: (val: unknown) => void;
  const putPathsB: string[] = [];
  const fetchSpyB = makeFetchStub(putPathsB);
  const tauriInvokeB = vi.fn((cmd: string) => {
    if (cmd === "backup_import_profile") {
      return Promise.resolve({
        ok: true,
        canceled: false,
        targetProfileName: "restored-work",
        apiBaseUrl: "http://127.0.0.1:49152",
        gatewayUrl: "ws://127.0.0.1:49152/api/ws",
        importedEntries: ["config.yaml"],
        fileCount: 1,
        totalBytes: 512,
        warnings: [],
        pausedCronJobs: 0,
        softSwitched: false,
        profileGeneration: 9,
      });
    }
    if (cmd === "refresh_gateway_url") {
      return new Promise((resolve) => { releaseRefreshB = resolve; });
    }
    if (cmd === "get_runtime_config") {
      return Promise.resolve({
        apiBaseUrl: "http://127.0.0.1:49152",
        gatewayUrl: "ws://127.0.0.1:49152/api/ws",
        currentProfile: "beta",
        profileGeneration: 10,
        backendReady: true,
        connectionMode: "managed",
      });
    }
    return Promise.resolve({});
  });
  (window as any).__TAURI_INTERNALS__ = { invoke: tauriInvokeB };

  const uiStoreSnapshotB = vi.fn()
    .mockResolvedValueOnce({
      kv: { "hermes.active-profile": "alpha", owner: "alpha-8" },
      profile: "alpha",
      profileGeneration: 8,
    })
    .mockImplementationOnce(() => new Promise((resolve) => { releaseBeta10Snap = resolve; }));
  const switchProfileB = vi.fn(async () => {
    throw new Error("IPC switch_profile reply lost after native commit");
  });
  const readMemoryB = vi.fn(async () => makeMemory("beta-entry"));
  const apiRequestB = vi.fn(async (req: { path: string; method?: string }) => {
    if (req.method === "PUT") putPathsB.push(req.path);
    if (req.path.startsWith("/api/version")) {
      return {
        ok: true,
        status: 200,
        statusText: "OK",
        headers: {},
        body: JSON.stringify({ version: EXPECTED_BACKEND_VERSION, name: "hermes-agent" }),
      };
    }
    if (req.path.startsWith("/api/config")) {
      return {
        ok: true,
        status: 200,
        statusText: "OK",
        headers: {},
        body: JSON.stringify(
          req.method === "PUT"
            ? { ok: true }
            : { memory: { memory_enabled: true, user_profile_enabled: true, write_approval: false } },
        ),
      };
    }
    return { ok: true, status: 200, statusText: "OK", headers: {}, body: JSON.stringify({ ok: true }) };
  });

  vi.mocked(verifyBackendVersion).mockReset().mockResolvedValue({ kind: "ok", backendVersion: "1.0.8" } as any);
  window.__HERMES_RUNTIME__ = {
    platform: "tauri",
    connectionMode: "managed",
    backendReady: true,
    nativeGateway: false,
    apiBaseUrl: "http://127.0.0.1:49152",
    currentProfile: "alpha",
    profileGeneration: 8,
  } as any;
  Object.defineProperty(window, "hermesDesktop", {
    configurable: true,
    value: {
      importProfileBackup: (input?: any) => importProfileBackupWithTransition(input),
      switchProfile: switchProfileB,
      uiStoreSnapshot: uiStoreSnapshotB,
      uiStoreSetKv: uiStoreSetKvA,
      fetchRuntimeConfig: vi.fn(async () => ({
        currentProfile: "beta",
        profileGeneration: 10,
        backendReady: true,
        connectionMode: "managed" as const,
      })),
      readMemory: readMemoryB,
      request: apiRequestB,
    },
  });
  await uiStore.reloadUiStoreForProfile({ expectedProfile: "alpha", expectedNativeGeneration: 8 });

  const storeB = createStore();
  storeB.set(activeProfileAtom, "alpha");
  render(
    <Provider store={storeB}>
      <QueryClientProvider client={appQueryClient}>
        <MemoryRouter>
          <BackupRoute />
          <SidebarSwitchTrigger target="beta" />
          <MemoryRoute />
        </MemoryRouter>
      </QueryClientProvider>
    </Provider>,
  );

  fireEvent.click(screen.getByRole("button", { name: "导入备份" }));
  await waitFor(() => expect(releaseRefreshB).toBeTypeOf("function"));

  // Sidebar clicks beta -> Rust commits beta@10, but IPC reply rejects/loses.
  fireEvent.click(screen.getByRole("button", { name: "侧栏切档-beta" }));
  await waitFor(() => expect(switchProfileB).toHaveBeenCalledTimes(1));

  // Bridge refresh resolves and reads beta@10 -> BackupRoute actively reconciles beta@10 (stays locked until snapshot resolves).
  releaseRefreshB({ gatewayUrl: "ws://127.0.0.1:49152/api/ws" });
  await waitFor(() => expect(window.__HERMES_RUNTIME__?.currentProfile).toBe("beta"));
  await waitFor(() => expect(releaseBeta10Snap).toBeTypeOf("function"));

  expect(uiStore.isProfileAuthorityLocked()).toBe(true);
  expect(uiStore.isUiStoreReady()).toBe(false);
  const toggleB = screen.getByRole("button", { name: "写入前需审批" }) as HTMLButtonElement;
  expect(toggleB.disabled).toBe(true);
  fireEvent.click(toggleB);
  expect(putPathsB).toEqual([]);

  // Release beta@10 snapshot -> even though switch_profile reply was rejected, app reconciles cleanly to beta@10!
  releaseBeta10Snap({
    kv: { "hermes.active-profile": "beta", owner: "beta-10" },
    profile: "beta",
    profileGeneration: 10,
  });
  await waitFor(() => expect(storeB.get(activeProfileAtom)).toBe("beta"));
  await waitFor(() => expect(uiStore.isProfileAuthorityLocked()).toBe(false));
  await waitFor(() => expect((screen.getByRole("button", { name: "写入前需审批" }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "写入前需审批" }));
  await waitFor(() => expect(putPathsB.some((u) => u.includes("/api/config?profile=beta"))).toBe(true));
  expect(putPathsB.some((u) => u.includes("profile=alpha"))).toBe(false);

  fetchSpyB.mockRestore();
  delete (window as any).__TAURI_INTERNALS__;
  delete window.__HERMES_RUNTIME__;
  uiStore.__resetUiStoreForTests();
  appQueryClient.clear();
});

it.each([true, false])("warns about quarantined and skipped files (offline=%s)", async (offline) => {
  vi.spyOn(uiStore, "flushUiStore").mockRejectedValue(new Error("internal failure"));
  const api = {
    exportProfileBackup: vi.fn().mockResolvedValue({
      ok: true, canceled: false, fileCount: 5, totalBytes: 1024, backupPath: "/tmp/test.zip",
      completeness: offline ? "degraded" : undefined,
      omissions: [
        { path: "state.db", disposition: "salvaged", reason: "数据不完整" },
        { path: "file", disposition: "skipped", reason: "无法读取" },
      ],
      warnings: ["跨档案群聊由所有档案共用。"],
    }),
    openWorkspacePath: vi.fn().mockRejectedValue(new Error("internal failure")),
  };
  if (offline) {
    Object.defineProperty(window, "hermesDesktop", { configurable: true, value: api });
    render(<PeBackupView />);
  } else {
    mountBackup(api);
  }
  fireEvent.click(screen.getByRole("button", { name: "导出当前档案备份" }));
  const warning = await screen.findByRole("alert");
  expect(warning.textContent).toContain("备份不完整。已隔离 1 个文件，已跳过 1 个文件");
  expect(screen.getByText(/最新的界面设置未能保存/)).toBeTruthy();
  expect(screen.getByText("跨档案群聊由所有档案共用。")).toBeTruthy();
  expect(screen.getAllByText(/「state\.db」已隔离/)).toHaveLength(1);
  expect(screen.getAllByText(/无法读取「file」，已跳过/)).toHaveLength(1);
  expect(screen.queryByText(/已导出档案|离线备份已保存|internal failure/)).toBeNull();
  expect(screen.getByText("/tmp/test.zip")).toBeTruthy();
});

it("warns even when an older host supplies only a degraded flag", async () => {
  vi.spyOn(uiStore, "flushUiStore").mockResolvedValue();
  mountBackup({ exportProfileBackup: vi.fn().mockResolvedValue({
    ok: true, canceled: false, fileCount: 1, totalBytes: 42, warnings: [], completeness: "degraded",
  }) });
  fireEvent.click(screen.getByRole("button", { name: "导出当前档案备份" }));
  await screen.findByText(/备份不完整。请查看下方说明/);
  expect(screen.queryByText(/已导出档案/)).toBeNull();
});

it.each([true, false])("names an isolated orphaned journal exactly once (offline=%s)", async (offline) => {
  vi.spyOn(uiStore, "flushUiStore").mockResolvedValue();
  const api = {
    exportProfileBackup: vi.fn().mockResolvedValue({
      ok: true, canceled: false, fileCount: 2, totalBytes: 42, completeness: "degraded",
      omissions: [{ path: "state.db-journal", disposition: "salvaged", reason: "已单独保存" }],
      warnings: offline ? [] : ["无法确认「state.db-journal」的数据是否完整，已隔离，恢复时会跳过此文件。"],
    }),
  };
  if (offline) {
    Object.defineProperty(window, "hermesDesktop", { configurable: true, value: api });
    render(<PeBackupView />);
  } else {
    mountBackup(api);
  }
  fireEvent.click(screen.getByRole("button", { name: "导出当前档案备份" }));
  expect((await screen.findByRole("alert")).textContent).toContain("已隔离 1 个文件");
  expect(screen.getAllByText(/「state\.db-journal」/)).toHaveLength(1);
  expect(screen.getByText(/「state\.db-journal」/).textContent).toContain("隔离");
});
