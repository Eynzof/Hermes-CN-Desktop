// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider } from "jotai";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { verifyBackendVersion } from "@/lib/version-check";
import { activeProfileAtom } from "@/stores/ui";
import { BackupRoute } from "./backup";

vi.mock("@/lib/version-check", async (load) => ({
  ...await load<typeof import("@/lib/version-check")>(), verifyBackendVersion: vi.fn(),
}));
afterEach(() => { cleanup(); delete window.hermesDesktop; });

it.each(["success", "recovered", "failed"])("保留原生恢复结果并单独报告连接问题 %s", async (outcome) => {
  const ok = outcome === "success";
  const store = createStore();
  store.set(activeProfileAtom, "previous");
  const nativeError = outcome === "failed" ? "原档案启动失败。" : "已退回原档案。";
  const restore = vi.fn().mockResolvedValue({
    ok, recoveredPreviousProfile: ok ? undefined : outcome === "recovered", error: ok ? undefined : nativeError,
    canceled: false, targetProfileName: "saved", importedEntries: [], fileCount: 0, totalBytes: 0, warnings: [],
  });
  vi.mocked(verifyBackendVersion).mockReset().mockRejectedValueOnce(new Error("连接中断"));
  Object.defineProperty(window, "hermesDesktop", { configurable: true, value: { importProfileBackup: restore } });
  render(<Provider store={store}><QueryClientProvider client={new QueryClient()}>
    <MemoryRouter><BackupRoute /></MemoryRouter>
  </QueryClientProvider></Provider>);
  fireEvent.click(screen.getByRole("button", { name: "导入备份压缩包" }));
  if (outcome === "failed") {
    await screen.findByText(nativeError);
    expect(verifyBackendVersion).not.toHaveBeenCalled();
    expect(store.get(activeProfileAtom)).toBe("previous");
    return;
  }
  await screen.findByText("刷新内核连接失败：连接中断");
  expect(screen.getByText("已恢复到新档案 saved。")).toBeTruthy();
  if (!ok) expect(screen.getByText(nativeError)).toBeTruthy();
  expect(store.get(activeProfileAtom)).toBe(ok ? "saved" : "previous");
  expect(screen.queryByText("导入备份失败")).toBeNull();
  expect(restore).toHaveBeenCalledTimes(1);
});
