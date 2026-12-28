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
