// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { fetchJSON } from "@/lib/transport";
import { MemoryRoute } from "./memory";

vi.mock("@/lib/transport", async (original) => ({
  ...await original<typeof import("@/lib/transport")>(), fetchJSON: vi.fn(),
}));
vi.mock("@/hooks/use-profiles", () => ({ useActiveProfileName: () => "default" }));
vi.mock("./section-shell", () => ({
  SectionShell: ({ children, right }: { children: ReactNode; right: ReactNode }) => <main>{right}{children}</main>,
}));

const fetchSummary = vi.mocked(fetchJSON);
function openRemote() {
  vi.stubGlobal("__HERMES_RUNTIME__", { connectionMode: "remote", dashboardApiBaseUrl: "https://remote.example" });
  const readMemory = vi.fn();
  vi.stubGlobal("hermesDesktop", { readMemory });
  render(<QueryClientProvider client={new QueryClient()}><MemoryRoute /></QueryClientProvider>);
  expect(readMemory).not.toHaveBeenCalled();
  expect(screen.queryByRole("textbox")).toBeNull();
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.resetAllMocks(); });

it("等待远端响应并显示提供方和精确的文件大小", async () => {
  let finish!: (value: unknown) => void;
  fetchSummary.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  openRemote();
  expect(screen.getByText("正在读取远程记忆…")).toBeTruthy();
  finish({ active: "hindsight", builtin_files: { memory: 38, user: 27 } });
  for (const label of ["hindsight", "38 字节", "27 字节"]) expect(await screen.findByText(label)).toBeTruthy();
  expect(fetchSummary).toHaveBeenCalledWith("/api/memory", { signal: expect.anything() }, expect.anything());
  expect(screen.queryByRole("button", { name: "添加记忆" })).toBeNull();
});

it("显示零字节并区分未报告的文件", async () => {
  fetchSummary.mockResolvedValue({ active: "", builtin_files: { memory: 0 } });
  openRemote();
  expect(await screen.findByText("0 字节")).toBeTruthy();
  expect(screen.getByText("未知")).toBeTruthy();
  expect(screen.getByText("内置记忆")).toBeTruthy();
});

it("区分缺少接口的旧内核与普通连接错误", async () => {
  fetchSummary.mockRejectedValue(new Error("HTTP 404: Not Found"));
  openRemote();
  expect(await screen.findByText("这个远程 Hermes 不支持查看记忆摘要。")).toBeTruthy();
  expect(fetchSummary).toHaveBeenCalledTimes(1);
});

it("连接错误后允许重试并读取同一远端", async () => {
  fetchSummary.mockRejectedValueOnce(new Error("HTTP 401: Unauthorized"))
    .mockResolvedValueOnce({ active: "openviking", builtin_files: {} });
  openRemote();
  expect(await screen.findByRole("alert")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(await screen.findByText("openviking")).toBeTruthy();
  expect(fetchSummary).toHaveBeenCalledTimes(2);
});
