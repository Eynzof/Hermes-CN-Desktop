// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PropsWithChildren } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useStartGroupGateway } from "./use-start-group-gateway";

const dashboard = vi.hoisted(() => ({
  state: {
    phase: "idle" as string,
    message: "",
    busy: false,
    locked: false,
    restart: vi.fn(async () => undefined),
  },
}));
vi.mock("@/hooks/use-gateway-restart", () => ({ useGatewayRestartAction: () => dashboard.state }));
vi.mock("@/hooks/use-group-chat", () => ({ groupGatewayPhaseKey: ["managed-gateway-phase"] }));

const setDesktop = (startManagedGateway?: () => Promise<{ handled: boolean }>) => {
  (window as unknown as { hermesDesktop?: unknown }).hermesDesktop = startManagedGateway
    ? { startManagedGateway: vi.fn(startManagedGateway) }
    : {};
};
const desktopStart = () =>
  (window as unknown as { hermesDesktop: { startManagedGateway: ReturnType<typeof vi.fn> } }).hermesDesktop
    .startManagedGateway;

const renderStart = () => {
  const client = new QueryClient();
  const wrapper = ({ children }: PropsWithChildren) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(() => useStartGroupGateway(), { wrapper });
};

beforeEach(() => {
  dashboard.state = { phase: "idle", message: "", busy: false, locked: false, restart: vi.fn(async () => undefined) };
});

afterEach(() => {
  cleanup();
  delete (window as unknown as { hermesDesktop?: unknown }).hermesDesktop;
});

describe("群聊页「启动群聊服务」", () => {
  it("非 default 档案：桌面端从根目录起网关，不走 dashboard 的重启（内核会拒绝）", async () => {
    setDesktop(async () => ({ handled: true }));
    const { result } = renderStart();
    await act(() => result.current.start());
    expect(desktopStart()).toHaveBeenCalledTimes(1);
    expect(dashboard.state.restart).not.toHaveBeenCalled();
    expect(result.current.error).toBeNull();
    expect(result.current.busy).toBe(false);
  });

  it("default 档案：桌面端不管，照旧走 dashboard 的重启", async () => {
    setDesktop(async () => ({ handled: false }));
    const { result } = renderStart();
    await act(() => result.current.start());
    expect(desktopStart()).toHaveBeenCalledTimes(1);
    expect(dashboard.state.restart).toHaveBeenCalledTimes(1);
  });

  it("浏览器里、旧桌面端没有这个命令：走 dashboard 的重启", async () => {
    setDesktop();
    const { result } = renderStart();
    await act(() => result.current.start());
    expect(dashboard.state.restart).toHaveBeenCalledTimes(1);
  });

  it("桌面端没能起来：原因给用户看，不再走 dashboard 的重启", async () => {
    setDesktop(async () => {
      throw new Error("Gateway 启动进程过早退出：exit status: 1");
    });
    const { result } = renderStart();
    await act(() => result.current.start());
    expect(result.current.error).toBe("Gateway 启动进程过早退出：exit status: 1");
    expect(dashboard.state.restart).not.toHaveBeenCalled();
    // 再点一次成功了，错误就清掉。
    desktopStart().mockImplementation(async () => ({ handled: true }));
    await act(() => result.current.start());
    expect(result.current.error).toBeNull();
  });

  it("dashboard 的重启失败：用它的消息", () => {
    setDesktop();
    dashboard.state = { ...dashboard.state, phase: "error", message: "网关重启失败：exit 1" };
    const { result } = renderStart();
    expect(result.current.error).toBe("网关重启失败：exit 1");
  });
});
