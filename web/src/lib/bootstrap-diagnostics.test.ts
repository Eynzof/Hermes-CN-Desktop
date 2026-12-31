// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/dom";
import { showBootstrapOverlay } from "./tauri-bridge";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

afterEach(() => {
  invoke.mockReset();
  document.body.innerHTML = "";
});

it("lets the user retry a failed diagnostic export before React starts", async () => {
  const failure = "loader: GLIBC_2.38 not found";
  let rejectExport!: (error: unknown) => void;
  const exportBundle = vi.fn()
    .mockImplementationOnce(() => new Promise((_, reject) => { rejectExport = reject; }))
    .mockResolvedValueOnce({ zipPath: "/Downloads/Hermes Debug Reports/example.zip" });
  invoke.mockImplementation((command: string) => {
    if (command === "export_debug_bundle") return exportBundle();
    if (command === "feedback_get_config") return { enabled: false, baseUrl: "" };
    throw new Error(command);
  });

  const overlay = showBootstrapOverlay("starting");
  try {
    overlay.update("error", failure);
    const button = screen.getByRole<HTMLButtonElement>("button", { name: "导出诊断文件" });
    const copyAi = screen.getByRole<HTMLButtonElement>("button", { name: "复制排查说明给 AI" });
    button.click();
    button.click();
    expect(button.disabled).toBe(true);
    expect(copyAi.disabled).toBe(false);
    await waitFor(() => expect(exportBundle).toHaveBeenCalledTimes(1));
    rejectExport({ message: "不能写入下载目录" });
    await screen.findByText(/可以重试。不能写入下载目录/);
    expect(button.disabled).toBe(false);

    // Expanding error details reveals the raw startup failure and copy button.
    screen.getByRole("button", { name: /查看错误详情/ }).click();
    expect(screen.getByText(failure)).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "复制错误详情" }).disabled).toBe(false);

    button.click();
    await screen.findByText(/诊断文件已保存到 .*example.zip/);
    expect(button.disabled).toBe(false);
    expect(exportBundle).toHaveBeenCalledTimes(2);
  } finally {
    overlay.dismiss();
  }
});
