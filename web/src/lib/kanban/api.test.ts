// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queryClient } from "@/lib/query-client";
import { __resetUiStoreForTests, readUiValue } from "@/lib/ui-store";
import {
  $boardSlug,
  $pinnedBoards,
  __setKanbanRestForTests,
  archiveBoard,
  BoardArchiveError,
  bindKanban,
  boardKey,
  boardsKey,
  bulkTasks,
  deleteTask,
  eventsSince,
  invalidateBoardLifetime,
  movePinnedBoard,
  onEventsFrame,
  patchTask,
  runningTaskCount,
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

  it("deleteTask 显式绑定 boardSlug，后续切板仍按原板发 DELETE 与 /dispatch", async () => {
    vi.useFakeTimers();
    try {
      $boardSlug.set("");
      const pending = (deleteTask as (id: string, board?: string) => Promise<unknown>)("t_1", "default");
      $boardSlug.set("copy");
      await pending;
      expect(calls[0]).toEqual({ path: "/tasks/t_1?board=default", method: "DELETE", body: undefined });
      await vi.advanceTimersByTimeAsync(400);
      expect(calls.find((c) => c.path.startsWith("/dispatch"))).toEqual({
        path: "/dispatch?board=default",
        method: "POST",
        body: {},
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("R4 P1-2：看板移除/重导入递增 boardEpoch 后，既抑制在途 PATCH 晚到触发的 /dispatch，也取消已排队的定时器，且新板写操作独立推动", async () => {
    vi.useFakeTimers();
    try {
      let resolveInFlight!: () => void;
      restore();
      restore = __setKanbanRestForTests(async <T,>(path: string, opts?: { method?: string; body?: unknown }) => {
        calls.push({ path, method: opts?.method, body: opts?.body });
        if (path === "/tasks/t_old?board=copy" && opts?.method === "PATCH") {
          return new Promise<T>((resolve) => {
            resolveInFlight = () => resolve({} as T);
          });
        }
        return {} as T;
      });

      // 1. 挂起中的 PATCH 在 boardEpoch 递增后才返回 -> 绝不发送延迟 /dispatch?board=copy
      const inFlight = patchTask("t_old", { body: "B" }, "copy");
      invalidateBoardLifetime("copy");
      resolveInFlight();
      await inFlight;
      await vi.advanceTimersByTimeAsync(500);
      expect(calls.filter((c) => c.path.startsWith("/dispatch"))).toHaveLength(0);

      // 2. 已返回并排队 400ms 的 /dispatch 定时器在触发前遇到看板移除 -> 立即取消不发送
      await bulkTasks(["t_1"], { archive: true }, "copy");
      expect(calls.find((c) => c.path === "/tasks/bulk?board=copy")).toBeTruthy();
      await vi.advanceTimersByTimeAsync(200);
      invalidateBoardLifetime("copy");
      await vi.advanceTimersByTimeAsync(400);
      expect(calls.filter((c) => c.path.startsWith("/dispatch"))).toHaveLength(0);

      // 3. Replacement C 新生命周期的写操作正常触发 /dispatch?board=copy
      await patchTask("t_new", { body: "C" }, "copy");
      await vi.advanceTimersByTimeAsync(400);
      expect(calls.filter((c) => c.path === "/dispatch?board=copy")).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  describe("归档看板", () => {
    const noWait = async () => undefined;

    /** 模拟内核：DELETE 前 `failures` 次回 500（Windows 上看板文件夹被占用），之后成功。 */
    function kernel(failures: number, opts: { status?: number; goneAfter?: number; onDelete?: () => void } = {}) {
      let deletes = 0;
      const live = new Set(["default", "team"]);
      restore();
      restore = __setKanbanRestForTests(async <T,>(path: string, o?: { method?: string; body?: unknown }) => {
        calls.push({ path, method: o?.method, body: o?.body });
        if (path === "/boards/team" && o?.method === "DELETE") {
          deletes += 1;
          opts.onDelete?.();
          if (opts.goneAfter !== undefined && deletes > opts.goneAfter) live.delete("team");
          if (deletes <= failures) throw new Error(`HTTP ${opts.status ?? 500}: Internal Server Error`);
          live.delete("team");
          return { result: { action: "archived", new_path: "/h/kanban/boards/_archived/team-1" }, current: "default" } as T;
        }
        if (path === "/boards") return { boards: [...live].map((slug) => ({ slug })), current: "default" } as T;
        if (path.startsWith("/board")) return { columns: [], tenants: [], assignees: [], latest_event_id: 40, now: 0 } as T;
        return {} as T;
      });
    }

    const last = <T,>(items: T[]) => items[items.length - 1];

    it("先关事件流再删：内核那头连着这个看板的数据库，Windows 上文件夹改不了名", async () => {
      const { opener, opened } = fakeOpener();
      let streamOpenAtDelete: boolean | null = null;
      kernel(0, { onDelete: () => (streamOpenAtDelete = opened.some((entry) => !entry.closed)) });
      const unbind = bindKanban(opener);
      await flush();
      await flush();
      $boardSlug.set("team");
      await flush();
      await flush();
      expect(last(opened).query().board).toBe("team");
      await expect(archiveBoard("team", noWait)).resolves.toEqual({ new_path: "/h/kanban/boards/_archived/team-1" });
      expect(streamOpenAtDelete).toBe(false);
      unbind();
    });

    it("500 隔一会儿再试；一直失败就报 BoardArchiveError，事件流照旧开回这个看板", async () => {
      kernel(5);
      const { opener, opened } = fakeOpener();
      const unbind = bindKanban(opener);
      await flush();
      await flush();
      $boardSlug.set("team");
      await flush();
      await flush();
      const before = opened.length;
      const failed = await archiveBoard("team", noWait).catch((err: unknown) => err);
      expect(failed).toBeInstanceOf(BoardArchiveError);
      expect(String((failed as BoardArchiveError).failure)).toContain("HTTP 500");
      expect(calls.filter((c) => c.method === "DELETE")).toHaveLength(3);
      await flush();
      await flush();
      expect(opened.length).toBeGreaterThan(before);
      expect(last(opened).closed).toBe(false);
      expect(last(opened).query().board).toBe("team");
      unbind();
    });

    it("第二次成功就算成功", async () => {
      kernel(1);
      await expect(archiveBoard("team", noWait)).resolves.toEqual({ new_path: "/h/kanban/boards/_archived/team-1" });
      expect(calls.filter((c) => c.method === "DELETE")).toHaveLength(2);
    });

    it("再试前看板已经不在列表里：当作已归档，不再删", async () => {
      kernel(5, { goneAfter: 0 });
      await expect(archiveBoard("team", noWait)).resolves.toEqual({ new_path: "" });
      expect(calls.filter((c) => c.method === "DELETE")).toHaveLength(1);
    });

    it("cn.5 回 409：内核已经等过了，不重试，报 BoardArchiveError", async () => {
      kernel(5, { status: 409 });
      const failed = await archiveBoard("team", noWait).catch((err: unknown) => err);
      expect(failed).toBeInstanceOf(BoardArchiveError);
      expect(calls.filter((c) => c.method === "DELETE")).toHaveLength(1);
    });

    it("其他 4xx 不重试，原样抛出", async () => {
      kernel(5, { status: 400 });
      const failed = await archiveBoard("team", noWait).catch((err: unknown) => err);
      expect(failed).not.toBeInstanceOf(BoardArchiveError);
      expect(String(failed)).toContain("HTTP 400");
      expect(calls.filter((c) => c.method === "DELETE")).toHaveLength(1);
    });

    it("运行中的任务数从看板快照里数", async () => {
      restore();
      restore = __setKanbanRestForTests(async <T,>(path: string) => {
        if (path === "/board?board=team")
          return {
            columns: [
              { name: "ready", tasks: [{ id: "a" }] },
              { name: "running", tasks: [{ id: "b" }, { id: "c" }] },
            ],
          } as T;
        throw new Error("HTTP 404: no");
      });
      await expect(runningTaskCount("team")).resolves.toBe(2);
      await expect(runningTaskCount("gone")).resolves.toBeNull();
    });
  });
});

