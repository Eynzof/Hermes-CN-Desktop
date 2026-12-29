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

  const checkbox = screen.getByRole("checkbox", { name: /容灾迁移：保留定时任务启用状态/ }) as HTMLInputElement;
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
  const reloadSpy = vi.spyOn(uiStore, "reloadUiStore").mockResolvedValue();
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
  expect(screen.getByText("统一网关软切换（未重启内核）")).toBeTruthy();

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
  let resolveReload!: () => void;
  vi.spyOn(uiStore, "reloadUiStore").mockImplementationOnce(
    () => new Promise<void>((resolve) => { resolveReload = resolve; }),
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
  resolveReload();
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
