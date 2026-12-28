// @vitest-environment jsdom
// 编排设置：改了默认负责人要提示重启网关（内核网关里的调度器只在启动时读这项）。
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __setKanbanRestForTests } from "@/lib/kanban/api";
import type { GatewayRestartPhase } from "@/lib/gateway-restart";

const restartState = vi.hoisted(() => ({
  phase: "idle" as GatewayRestartPhase,
  message: null as string | null,
  restart: vi.fn(async () => undefined),
  busy: false,
  locked: false,
}));
vi.mock("@/hooks/use-gateway-restart", () => ({ useGatewayRestartAction: () => restartState }));

import { OrchestrationPanel } from "./orchestration";

describe("编排设置", () => {
  let restore: () => void;
  let settings: Record<string, unknown>;
  let puts: unknown[];
  let failedEndpoint = "";

  beforeEach(() => {
    settings = {
      orchestrator_profile: "",
      default_assignee: "",
      auto_decompose: true,
      resolved_orchestrator_profile: "default",
      resolved_default_assignee: "default",
    };
    puts = [];
    restartState.phase = "idle";
    restartState.message = null;
    restartState.restart.mockClear();
    restore = __setKanbanRestForTests(async <T,>(path: string, opts?: { body?: unknown; method?: string }) => {
      if (path === failedEndpoint) throw new Error("请求超时");
      if (path === "/orchestration" && opts?.method === "PUT") {
        puts.push(opts.body);
        settings = { ...settings, ...(opts.body as object) };
        return settings as T;
      }
      if (path === "/orchestration") return settings as T;
      if (path === "/profiles")
        return {
          profiles: [
            { name: "default", is_default: true, description: "", description_auto: false },
            { name: "coder", is_default: false, description: "", description_auto: false },
          ],
        } as T;
      return {} as T;
    });
  });
  afterEach(() => {
    failedEndpoint = "";
    restore();
    cleanup();
    delete (window as { __HERMES_RUNTIME__?: unknown }).__HERMES_RUNTIME__;
  });

  function renderPanel() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={client}>
        <OrchestrationPanel />
      </QueryClientProvider>,
    );
  }

  it("在读取设置期间显示加载提示", () => {
    renderPanel();
    expect(screen.getByText(/正在加载编排设置/)).toBeTruthy();
  });

  it.each(["/orchestration", "/profiles"])("%s 失败可在原处重试", async (endpoint) => {
    failedEndpoint = endpoint;
    renderPanel();
    expect((await screen.findByRole("alert")).textContent).toContain("请求超时");
    failedEndpoint = "";
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByRole("combobox", { name: "默认负责人" })).toBeTruthy();
  });

  it("改了默认负责人：提示重启网关后生效，按钮走状态栏同一个重启动作", async () => {
    renderPanel();
    const picker = await screen.findByRole("combobox", { name: "默认负责人" });
    expect(screen.queryByText("默认负责人已保存，重启网关后生效")).toBeNull();

    fireEvent.change(picker, { target: { value: "coder" } });
    await waitFor(() => expect(puts).toEqual([{ default_assignee: "coder" }]));
    expect(await screen.findByText("默认负责人已保存，重启网关后生效")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "重启网关" }));
    expect(restartState.restart).toHaveBeenCalledTimes(1);
  });

  it("只改编排者档案或自动分解不提示", async () => {
    renderPanel();
    fireEvent.change(await screen.findByRole("combobox", { name: "编排者档案" }), { target: { value: "coder" } });
    await waitFor(() => expect(puts).toEqual([{ orchestrator_profile: "coder" }]));
    expect(screen.queryByText("默认负责人已保存，重启网关后生效")).toBeNull();
  });

  it("连的是外部 Hermes：只提示去那边重启，不给按钮", async () => {
    (window as { __HERMES_RUNTIME__?: unknown }).__HERMES_RUNTIME__ = { connectionMode: "remote" };
    renderPanel();
    fireEvent.change(await screen.findByRole("combobox", { name: "默认负责人" }), { target: { value: "coder" } });
    expect(await screen.findByText(/这个 Hermes 的网关由它自己管理/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "重启网关" })).toBeNull();
  });
});
