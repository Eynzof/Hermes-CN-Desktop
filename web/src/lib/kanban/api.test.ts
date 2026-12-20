// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queryClient } from "@/lib/query-client";
import { __resetUiStoreForTests, readUiValue } from "@/lib/ui-store";
import {
  $boardSlug,
  $pinnedBoards,
  __setKanbanRestForTests,
  bindKanban,
  boardKey,
  boardsKey,
  eventsSince,
  movePinnedBoard,
  onEventsFrame,
  patchTask,
  setBoardPinned,
  taskKey,
} from "./api";
import { __resetCompletionNotifyForTests } from "./completion-notify";
import type { KanbanEventsQuery } from "./socket";

type Opened = { query: () => KanbanEventsQuery; onMessage: (data: unknown) => void; closed: boolean };

function fakeOpener() {
  const opened: Opened[] = [];
  const opener = (query: () => KanbanEventsQuery, onMessage: (data: unknown) => void) => {
    const entry: Opened = { query, onMessage, closed: false };
    opened.push(entry);
    return () => {
      entry.closed = true;
    };
  };
  return { opener, opened };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("看板数据层", () => {
  let calls: Array<{ path: string; method?: string; body?: unknown }>;
  let restore: () => void;

  beforeEach(() => {
    __resetUiStoreForTests();
    __resetCompletionNotifyForTests();
    queryClient.clear();
    $boardSlug.set("");
    $pinnedBoards.set([]);
    calls = [];
    restore = __setKanbanRestForTests(async <T,>(path: string, opts?: { method?: string; body?: unknown }) => {
      calls.push({ path, method: opts?.method, body: opts?.body });
      if (path === "/boards") return { boards: [{ slug: "default" }, { slug: "team" }], current: "default" } as T;
      if (path.startsWith("/board")) return { columns: [], tenants: [], assignees: [], latest_event_id: 40, now: 0 } as T;
      return {} as T;
    });
  });

  afterEach(() => restore());

  it("写操作都带上选中的看板", async () => {
    $boardSlug.set("team");
    await patchTask("t_1", { status: "done" });
    expect(calls[0]).toEqual({ path: "/tasks/t_1?board=team", method: "PATCH", body: { status: "done" } });
  });

  it("固定看板：加、去重、排序", () => {
    setBoardPinned("a", true);
    setBoardPinned("b", true);
    setBoardPinned("a", true);
    expect($pinnedBoards.get()).toEqual(["a", "b"]);
    movePinnedBoard("b", "a");
    expect($pinnedBoards.get()).toEqual(["b", "a"]);
    setBoardPinned("b", false);
    expect($pinnedBoards.get()).toEqual(["a"]);
  });

  it("没有快照时先拉快照，从 latest_event_id 开流；当前看板先解析成具体 slug", async () => {
    const { opener, opened } = fakeOpener();
    const unbind = bindKanban(opener);
    await flush();
    await flush();
    expect(calls.map((c) => c.path)).toEqual(["/boards", "/board?board=default"]);
    expect(opened).toHaveLength(1);
    expect(opened[0].query()).toEqual({ board: "default", since: 40 });
    unbind();
    expect(opened[0].closed).toBe(true);
  });

  it("换看板关掉旧流再开新流，选择记进界面存储", async () => {
    const { opener, opened } = fakeOpener();
    const unbind = bindKanban(opener);
    await flush();
    await flush();
    $boardSlug.set("team");
    await flush();
    await flush();
    expect(opened[0].closed).toBe(true);
    expect(opened[1].query().board).toBe("team");
    expect(readUiValue("kanban.boardSlug", "")).toBe("team");
    unbind();
  });

  it("重连从最后一帧的游标续上", async () => {
    const { opener, opened } = fakeOpener();
    const unbind = bindKanban(opener);
    await flush();
    await flush();
    const first = opened[0];
    expect(first.query().since).toBe(40);
    first.onMessage({ cursor: 57, events: [{ id: 57, kind: "heartbeat", task_id: "t_1" }] });
    // 第二次调用 query() = 断线重连。
    expect(first.query().since).toBe(57);
    expect(eventsSince("local", "default")).toBe(57);
    unbind();
  });

  it("心跳只推进游标，不失效缓存；其他事件失效看板和对应任务", () => {
    queryClient.setQueryData(boardKey("local", "default", false), { latest_event_id: 1 });
    queryClient.setQueryData(boardsKey("local"), { boards: [] });
    queryClient.setQueryData(taskKey("local", "default", "t_1"), { task: {} });
    onEventsFrame("local", "default", { cursor: 2, events: [{ id: 2, kind: "heartbeat", task_id: "t_1" }] });
    expect(queryClient.getQueryState(boardKey("local", "default", false))?.isInvalidated).toBe(false);
    expect(queryClient.getQueryState(taskKey("local", "default", "t_1"))?.isInvalidated).toBe(false);
    onEventsFrame("local", "default", { cursor: 3, events: [{ id: 3, kind: "completed", task_id: "t_1" }] });
    expect(queryClient.getQueryState(boardKey("local", "default", false))?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(boardsKey("local"))?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(taskKey("local", "default", "t_1"))?.isInvalidated).toBe(true);
    expect(eventsSince("local", "default")).toBe(3);
  });

  it("写完会推一下调度器（防抖）", async () => {
    vi.useFakeTimers();
    try {
      await patchTask("t_1", { status: "ready" });
      await patchTask("t_2", { status: "ready" });
      expect(calls.filter((c) => c.path === "/dispatch")).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(400);
      expect(calls.filter((c) => c.path === "/dispatch")).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
