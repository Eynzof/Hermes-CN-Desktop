import { afterEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
const listeners = new Map<string, (event: { payload: unknown }) => void>();
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, handler: (event: { payload: unknown }) => void) => {
    listeners.set(name, handler);
    return () => listeners.delete(name);
  }),
}));

import {
  kanbanEventsUrl,
  openKanbanEvents,
  relayChannel,
  type ChannelFactory,
  type KanbanEventsQuery,
} from "./socket";

describe("看板事件流地址", () => {
  it("从网关地址换路径，保留令牌和远程前缀", () => {
    expect(kanbanEventsUrl("ws://127.0.0.1:9120/api/ws?token=abc", { board: "team", since: 7 })).toBe(
      "ws://127.0.0.1:9120/api/plugins/kanban/events?token=abc&board=team&since=7",
    );
    expect(kanbanEventsUrl("wss://remote.example/hermes/api/ws?ticket=t", { board: "", since: undefined })).toBe(
      "wss://remote.example/hermes/api/plugins/kanban/events?ticket=t",
    );
  });
});

describe("看板事件流重连", () => {
  afterEach(() => vi.useRealTimers());

  function fakeFactory() {
    const opened: Array<{ query: KanbanEventsQuery; close: (code?: number) => void; send: (d: unknown) => void }> = [];
    const factory: ChannelFactory = (query, handlers) => {
      const entry = {
        query,
        close: (code?: number) => handlers.onClose(code),
        send: (data: unknown) => handlers.onMessage(data),
      };
      opened.push(entry);
      queueMicrotask(() => handlers.onOpen());
      return { close: vi.fn() };
    };
    return { factory, opened };
  }

  it("断线后退避重连，每次重新取游标", async () => {
    vi.useFakeTimers();
    const { factory, opened } = fakeFactory();
    let since = 5;
    const frames: unknown[] = [];
    const stop = openKanbanEvents(() => ({ board: "team", since }), (data) => frames.push(data), factory);
    expect(opened).toHaveLength(1);
    expect(opened[0].query).toEqual({ board: "team", since: 5 });
    opened[0].send({ cursor: 9 });
    expect(frames).toEqual([{ cursor: 9 }]);
    since = 9;
    opened[0].close(1006);
    vi.advanceTimersByTime(999);
    expect(opened).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(opened).toHaveLength(2);
    expect(opened[1].query.since).toBe(9);
    stop();
    opened[1].close(1006);
    vi.advanceTimersByTime(30_000);
    expect(opened).toHaveLength(2);
  });

  it("内核明确拒绝（1008 / 1001）就不再连", () => {
    vi.useFakeTimers();
    const { factory, opened } = fakeFactory();
    openKanbanEvents(() => ({ board: "gone", since: undefined }), () => undefined, factory);
    opened[0].close(1008);
    vi.advanceTimersByTime(60_000);
    expect(opened).toHaveLength(1);
  });

  it("握手阶段被拒（4401 / 4403 / 4404）也不再连", () => {
    vi.useFakeTimers();
    for (const code of [4401, 4403, 4404]) {
      const { factory, opened } = fakeFactory();
      openKanbanEvents(() => ({ board: "team", since: undefined }), () => undefined, factory);
      opened[0].close(code);
      vi.advanceTimersByTime(60_000);
      expect(opened).toHaveLength(1);
    }
  });
});

describe("看板事件流 Rust 中继通道", () => {
  afterEach(() => {
    invoke.mockReset();
    listeners.clear();
  });

  async function settle() {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  it("Rust 报告握手被拒时，用 4000 + 状态码关闭，不算连上", async () => {
    invoke.mockResolvedValueOnce({ rejected: 403 });
    const onClose = vi.fn();
    const onOpen = vi.fn();
    relayChannel({ board: "team", since: 3 }, { onClose, onMessage: vi.fn(), onOpen });
    await settle();
    expect(invoke).toHaveBeenCalledWith("kanban_events_open", {
      input: expect.objectContaining({ board: "team", since: 3 }),
    });
    expect(onOpen).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledWith(4403);
    expect(listeners.size).toBe(0);
  });

  it("被拒之后整条重连循环停住", async () => {
    invoke.mockResolvedValue({ rejected: 404 });
    const closes: Array<number | undefined> = [];
    const factory: ChannelFactory = (query, handlers) =>
      relayChannel(query, {
        ...handlers,
        onClose: (code) => {
          closes.push(code);
          handlers.onClose(code);
        },
      });
    const timers = vi.spyOn(globalThis, "setTimeout");
    const stop = openKanbanEvents(() => ({ board: "", since: undefined }), () => undefined, factory);
    await vi.waitFor(() => expect(closes).toEqual([4404]));
    // 重连用的是 1 秒起步的退避计时器；被拒之后不应排上。
    expect(timers.mock.calls.some(([, ms]) => ms === 1_000)).toBe(false);
    expect(invoke.mock.calls.filter(([name]) => name === "kanban_events_open")).toHaveLength(1);
    timers.mockRestore();
    stop();
  });

  it("网络类失败（invoke 抛错）照常退避重连", async () => {
    invoke.mockRejectedValueOnce({ code: "gateway_ws", message: "connection refused" });
    const onClose = vi.fn();
    relayChannel({ board: "", since: undefined }, { onClose, onMessage: vi.fn(), onOpen: vi.fn() });
    await settle();
    expect(onClose).toHaveBeenCalledWith(undefined);
  });

  it("握手成功后转发帧，Rust 断开时带上关闭码", async () => {
    invoke.mockResolvedValueOnce({ rejected: null });
    const onMessage = vi.fn();
    const onClose = vi.fn();
    const onOpen = vi.fn();
    relayChannel({ board: "", since: undefined }, { onClose, onMessage, onOpen });
    await settle();
    expect(onOpen).toHaveBeenCalled();
    const connectionId = (invoke.mock.calls[0][1] as { input: { connectionId: string } }).input.connectionId;
    listeners.get("kanban-events-message")?.({ payload: { connectionId: "other", data: "{}" } });
    listeners.get("kanban-events-message")?.({ payload: { connectionId, data: '{"cursor":2}' } });
    expect(onMessage).toHaveBeenCalledTimes(1);
    expect(onMessage).toHaveBeenCalledWith({ cursor: 2 });
    listeners.get("kanban-events-closed")?.({ payload: { connectionId, message: "archived", code: 1001 } });
    expect(onClose).toHaveBeenCalledWith(1001);
  });
});
