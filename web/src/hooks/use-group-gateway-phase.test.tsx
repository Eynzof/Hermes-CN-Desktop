// @vitest-environment jsdom
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PropsWithChildren } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __resetGroupGatewayHoldForTests,
  fetchGroupGatewayPhase,
  GATEWAY_START_HOLD_MS,
  groupGatewayPhaseKey,
  groupQueryKeys,
  useGroupGatewayPhase,
  useGroupGatewayState,
  type GroupGatewayPhase,
} from "./use-group-chat";

const fetchJSON = vi.hoisted(() => vi.fn());
vi.mock("@/lib/transport", () => ({ fetchJSON }));

const desktop = (phase: GroupGatewayPhase) => {
  (window as unknown as { hermesDesktop: unknown }).hermesDesktop = {
    managedGatewayStatus: vi.fn(async () => ({ phase })),
  };
};

beforeEach(() => {
  fetchJSON.mockReset();
  __resetGroupGatewayHoldForTests();
});

afterEach(() => {
  cleanup();
  delete (window as unknown as { hermesDesktop?: unknown }).hermesDesktop;
});

describe("群聊网关状态", () => {
  it("浏览器里、外接内核时没有看门狗：一律是 off，不查 /api/status", async () => {
    await expect(fetchGroupGatewayPhase()).resolves.toBe("off");
    desktop("off");
    await expect(fetchGroupGatewayPhase()).resolves.toBe("off");
    expect(fetchJSON).not.toHaveBeenCalled();
  });

  it("看门狗说启动中，但网关已经在跑：算 running", async () => {
    desktop("starting");
    fetchJSON.mockResolvedValueOnce({ gateway_running: true });
    await expect(fetchGroupGatewayPhase()).resolves.toBe("running");
    fetchJSON.mockResolvedValueOnce({ gateway_running: false });
    await expect(fetchGroupGatewayPhase()).resolves.toBe("starting");
    fetchJSON.mockRejectedValueOnce(new Error("down"));
    await expect(fetchGroupGatewayPhase()).resolves.toBe("starting");
  });

  it("用户停了网关又手动启动：看门狗还没看到也算 running", async () => {
    desktop("stopped");
    fetchJSON.mockResolvedValueOnce({ gateway_running: true });
    await expect(fetchGroupGatewayPhase()).resolves.toBe("running");
  });

  it("网关起来后重新拉群列表，过一会儿再拉一次", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const invalidate = vi.spyOn(client, "invalidateQueries");
      const wrapper = ({ children }: PropsWithChildren) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      );
      desktop("starting");
      fetchJSON.mockResolvedValue({ gateway_running: false });
      const { result } = renderHook(() => useGroupGatewayPhase(), { wrapper });
      await waitFor(() => expect(result.current).toBe("starting"));
      expect(invalidate).not.toHaveBeenCalled();

      desktop("running");
      await client.refetchQueries({ queryKey: groupGatewayPhaseKey });
      await waitFor(() => expect(result.current).toBe("running"));
      const groupRefreshes = () =>
        invalidate.mock.calls.filter(([filters]) => filters?.queryKey === groupQueryKeys.all).length;
      expect(groupRefreshes()).toBe(1);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(groupRefreshes()).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("一打开就是 running：不额外刷新", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const wrapper = ({ children }: PropsWithChildren) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    desktop("running");
    const { result } = renderHook(() => useGroupGatewayPhase(), { wrapper });
    await waitFor(() => expect(result.current).toBe("running"));
    expect(invalidate).not.toHaveBeenCalled();
  });
});

describe("「启动中」拦着建群、发言：有上限，查不到不拦", () => {
  const setup = () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: PropsWithChildren) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    return { client, ...renderHook(() => useGroupGatewayState(), { wrapper }) };
  };

  it("启动中拦着；同一段启动超过上限就只提示、不拦", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      desktop("starting");
      fetchJSON.mockResolvedValue({ gateway_running: false });
      const { result } = setup();
      await waitFor(() => expect(result.current).toEqual({ phase: "starting", holdWrites: true, checking: false }));
      await vi.advanceTimersByTimeAsync(GATEWAY_START_HOLD_MS - 5_000);
      expect(result.current.holdWrites).toBe(true);
      await vi.advanceTimersByTimeAsync(10_000);
      await waitFor(() => expect(result.current).toEqual({ phase: "starting", holdWrites: false, checking: false }));
    } finally {
      vi.useRealTimers();
    }
  });

  it("起来过一次（running）后再进启动中：重新算时间", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      desktop("starting");
      fetchJSON.mockResolvedValue({ gateway_running: false });
      const { result, client } = setup();
      await waitFor(() => expect(result.current.holdWrites).toBe(true));
      await vi.advanceTimersByTimeAsync(GATEWAY_START_HOLD_MS + 1_000);
      await waitFor(() => expect(result.current.holdWrites).toBe(false));
      desktop("running");
      await client.refetchQueries({ queryKey: groupGatewayPhaseKey });
      await waitFor(() => expect(result.current.phase).toBe("running"));
      desktop("starting");
      await client.refetchQueries({ queryKey: groupGatewayPhaseKey });
      await waitFor(() => expect(result.current).toEqual({ phase: "starting", holdWrites: true, checking: false }));
    } finally {
      vi.useRealTimers();
    }
  });

  it("已暂停、已停止、没在管、在跑：不拦", async () => {
    for (const phase of ["paused", "stopped", "off", "running"] as const) {
      desktop(phase);
      fetchJSON.mockResolvedValue({ gateway_running: false });
      const { result } = setup();
      // 第一次状态回来之前（正在确认）会先拦一下，回来后就不拦了。
      await waitFor(() => expect(result.current).toEqual({ phase, holdWrites: false, checking: false }));
      cleanup();
    }
  });

  it("拿到过启动中，之后状态查询出错：不拦（不会一直锁着）", async () => {
    desktop("starting");
    fetchJSON.mockResolvedValue({ gateway_running: false });
    const { result, client } = setup();
    await waitFor(() => expect(result.current.holdWrites).toBe(true));
    (window as unknown as { hermesDesktop: unknown }).hermesDesktop = {
      managedGatewayStatus: vi.fn(async () => {
        throw new Error("state lock poisoned");
      }),
    };
    await client.refetchQueries({ queryKey: groupGatewayPhaseKey }).catch(() => undefined);
    await waitFor(() => expect(result.current.holdWrites).toBe(false));
    expect(result.current.phase).toBe("starting");
  });
});

describe("冷启动后第一次网关状态回来之前", () => {
  const setup = () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: PropsWithChildren) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    return { client, ...renderHook(() => useGroupGatewayState(), { wrapper }) };
  };
  /** 看门狗的状态查询一直不回，直到调用 answer。 */
  const pendingDesktop = () => {
    let answer: (phase: GroupGatewayPhase) => void = () => undefined;
    (window as unknown as { hermesDesktop: unknown }).hermesDesktop = {
      managedGatewayStatus: vi.fn(() => new Promise((resolve) => (answer = (phase) => resolve({ phase })))),
    };
    return (phase: GroupGatewayPhase) => answer(phase);
  };

  it("先拦着（正在确认）；状态回来后按状态：在跑就不拦", async () => {
    const answer = pendingDesktop();
    const { result } = setup();
    expect(result.current).toEqual({ phase: "off", holdWrites: true, checking: true });
    answer("running");
    await waitFor(() => expect(result.current).toEqual({ phase: "running", holdWrites: false, checking: false }));
  });

  it("状态回来是启动中：接着拦（不再说正在确认）", async () => {
    const answer = pendingDesktop();
    fetchJSON.mockResolvedValue({ gateway_running: false });
    const { result } = setup();
    expect(result.current.checking).toBe(true);
    answer("starting");
    await waitFor(() => expect(result.current).toEqual({ phase: "starting", holdWrites: true, checking: false }));
  });

  it("状态一直不回：最多拦 2 分钟", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      pendingDesktop();
      const { result } = setup();
      expect(result.current.holdWrites).toBe(true);
      await vi.advanceTimersByTimeAsync(GATEWAY_START_HOLD_MS - 5_000);
      expect(result.current.holdWrites).toBe(true);
      await vi.advanceTimersByTimeAsync(10_000);
      await waitFor(() => expect(result.current).toEqual({ phase: "off", holdWrites: false, checking: false }));
    } finally {
      vi.useRealTimers();
    }
  });

  it("状态查询出错：不拦（不会永久锁死）", async () => {
    (window as unknown as { hermesDesktop: unknown }).hermesDesktop = {
      managedGatewayStatus: vi.fn(async () => {
        throw new Error("ipc down");
      }),
    };
    const { result } = setup();
    await waitFor(() => expect(result.current.holdWrites).toBe(false));
  });

  it("浏览器里、外接内核（没有看门狗）：不拦", () => {
    const { result } = setup();
    expect(result.current).toEqual({ phase: "off", holdWrites: false, checking: false });
  });
});

