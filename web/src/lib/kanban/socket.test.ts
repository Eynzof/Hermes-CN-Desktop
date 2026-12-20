import { afterEach, describe, expect, it, vi } from "vitest";
import { kanbanEventsUrl, openKanbanEvents, type ChannelFactory, type KanbanEventsQuery } from "./socket";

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
});
