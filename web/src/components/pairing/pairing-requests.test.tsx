// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { GatewayRpcError } from "@/lib/gateway-client";
import { fetchJSON, postJSON } from "@/lib/transport";
import { PairingRequests } from "./pairing-requests";

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/lib/gateway-client", () => ({
  getGatewayClient: () => ({ request }),
  GatewayRpcError: class extends Error { constructor(readonly code: number, message: string) { super(message); } },
}));
vi.mock("@/lib/transport", () => ({ fetchJSON: vi.fn(), postJSON: vi.fn() }));

const fetchMock = vi.mocked(fetchJSON);
const postMock = vi.mocked(postJSON);
const colleague = { platform: "dingtalk", request_id: "req-1", user_id: "staff-000123", user_name: "小王", age_minutes: 3 };
let list: { pending: unknown[]; approved: unknown[] };

beforeEach(() => {
  list = {
    pending: [colleague, { ...colleague, platform: "weixin", request_id: "req-2", user_name: "微信的人" }],
    approved: [{ platform: "weixin", user_id: "w", user_name: "另一个微信的人" }],
  };
  fetchMock.mockImplementation(async () => structuredClone(list) as never);
  request.mockResolvedValue({ updated: 0 });
  postMock.mockImplementation(async () => {
    list = { pending: [], approved: [{ platform: "dingtalk", user_id: "staff-000123", user_name: "小王" }] };
    return { ok: true } as never;
  });
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

function show() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><PairingRequests platform="dingtalk" platformLabel="钉钉" /></QueryClientProvider>);
}

it("只列出本平台的申请，点允许后移到已允许", async () => {
  show();
  await screen.findByText("小王");
  expect(screen.getByText("1 个人在等你允许")).toBeTruthy();
  expect(screen.queryByText(/微信的人/)).toBeNull();
  expect(screen.queryByText(/staff-000123/)).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "允许 小王" }));
  await screen.findByText(/已允许 小王/);
  expect(postMock.mock.calls[0]?.slice(0, 2)).toEqual([
    "/api/pairing/approve", { platform: "dingtalk", request_id: "req-1" },
  ]);
  // 先让内核重读 .env 再批准，否则旧名单会覆盖新名单。
  expect(request).toHaveBeenCalledWith("reload.env", {});
  expect(request.mock.invocationCallOrder[0]).toBeLessThan(postMock.mock.invocationCallOrder[0]!);
  await screen.findByText("已经允许：小王");
  expect(screen.queryByRole("button")).toBeNull();
});

it("申请过期时说明怎么办，并刷新列表", async () => {
  postMock.mockImplementation(async () => {
    list = { pending: [], approved: [] };
    throw new Error("HTTP 404: not found");
  });
  show();
  fireEvent.click(await screen.findByRole("button", { name: "允许 小王" }));
  expect((await screen.findByRole("alert")).textContent).toContain("已经过期");
  await screen.findByText(/现在没有人在等/);
});

it("内核没能重读配置时不批准", async () => {
  request.mockRejectedValue(new Error("closed"));
  show();
  fireEvent.click(await screen.findByRole("button", { name: "允许 小王" }));
  expect((await screen.findByRole("alert")).textContent).toContain("没能允许");
  expect(postMock).not.toHaveBeenCalled();
});

it("内核拒绝重读配置时说清原因和别的办法，不让用户白等", async () => {
  request.mockRejectedValue(new GatewayRpcError(4001, "session not found"));
  show();
  fireEvent.click(await screen.findByRole("button", { name: "允许 小王" }));
  const alert = (await screen.findByRole("alert")).textContent;
  expect(alert).toContain("不是由桌面端启动");
  expect(alert).toContain("hermes pairing approve dingtalk");
  expect(alert).not.toContain("session not found");
  expect(postMock).not.toHaveBeenCalled();
});

it("读不到申请时说明正在重试", async () => {
  fetchMock.mockRejectedValue(new Error("HTTP 500"));
  show();
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("自动重试"));
});

it("P1-1 远程模式下禁用允许按钮并拦截配对批准请求", async () => {
  const prevRuntime = window.__HERMES_RUNTIME__;
  window.__HERMES_RUNTIME__ = {
    platform: "tauri",
    apiBaseUrl: "https://remote.example.test",
    gatewayUrl: "wss://remote.example.test/api/ws",
    connectionMode: "remote",
    currentProfile: "default",
  };
  try {
    show();
    await screen.findByText("小王");
    const allowBtn = screen.getByRole("button", { name: "允许 小王" }) as HTMLButtonElement;
    expect(allowBtn.disabled).toBe(true);
    expect(screen.getByTestId("pairing-remote-readonly")).toBeTruthy();
    fireEvent.click(allowBtn);
    await new Promise((r) => setTimeout(r, 10));
    expect(request).not.toHaveBeenCalled();
    expect(postMock).not.toHaveBeenCalled();
  } finally {
    window.__HERMES_RUNTIME__ = prevRuntime;
  }
});
