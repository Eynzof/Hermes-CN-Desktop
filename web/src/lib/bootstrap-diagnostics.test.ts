// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/dom";
import { installTauriBridge } from "./tauri-bridge";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

it("lets the user retry a failed diagnostic export before React starts", async () => {
  const failure = "loader: GLIBC_2.38 not found";
  let rejectExport!: (error: unknown) => void;
  const exportBundle = vi.fn()
    .mockImplementationOnce(() => new Promise((_, reject) => { rejectExport = reject; }))
    .mockResolvedValueOnce({ zipPath: "/Downloads/Hermes Debug Reports/example.zip" });
  invoke.mockImplementation((command: string) => {
    if (command === "get_runtime_config") return { apiBaseUrl: "", connectionMode: "managed" };
    if (command === "runtime_info") return { lastError: failure };
    if (command === "export_debug_bundle") return exportBundle();
    throw new Error(command);
  });
  await expect(installTauriBridge()).rejects.toThrow(failure);
  const button = screen.getByRole<HTMLButtonElement>("button", { name: "导出诊断信息" });
  const copy = screen.getByRole<HTMLButtonElement>("button", { name: "复制错误信息" });
  button.click();
  button.click();
  expect(button.disabled).toBe(true);
  expect(copy.disabled).toBe(false);
  await waitFor(() => expect(exportBundle).toHaveBeenCalledTimes(1));
  rejectExport({ message: "不能写入下载目录" });
  await screen.findByText(/可以重试。不能写入下载目录/);
  expect(button.disabled).toBe(false);
  expect(screen.getByText(failure)).toBeTruthy();
  button.click();
  await screen.findByText(/诊断包已保存到 .*example.zip/);
  expect(button.disabled).toBe(false);
  expect(exportBundle).toHaveBeenCalledTimes(2);
});
