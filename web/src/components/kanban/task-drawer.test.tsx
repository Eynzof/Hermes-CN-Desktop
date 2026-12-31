// @vitest-environment jsdom
import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/lib/use-confirm";
import { __setKanbanRestForTests, boardKey, boardsKey, logKey, taskKey } from "@/lib/kanban/api";
import { $kanbanToasts } from "@/lib/kanban/toast";
import { TaskDrawer } from "./task-drawer";

const write = vi.fn();
let runningTask = false;
let restore: () => void;

function detail(id: string, running = false) {
  return {
    task: { id, title: id, body: "原文", status: running ? "running" : "done" },
    comments: [], events: [], runs: [],
    links: { parents: [], children: id === "one" ? ["two"] : [] },
    link_tasks: [{ id: "two", title: "关联任务", status: "done" }],
  };
}

beforeEach(() => {
  write.mockReset().mockResolvedValue({});
  restore = __setKanbanRestForTests(async <T,>(path: string, opts?: { method?: string; body?: unknown }) => {
    // 写操作后 400ms 触发的 /dispatch 调度器推动不计入任务写断言，避免跨用例抖动。
    if (opts?.method && opts.method !== "GET") {
      if (path.startsWith("/dispatch")) return {} as T;
      return write(path, opts.body);
    }
    if (path === "/boards")
      return {
        boards: [
          { slug: "default", name: "默认看板" },
          { slug: "copy", name: "副本看板" },
          { slug: "team", name: "团队看板" },
        ],
        current: "default",
      } as T;
    if (path === "/orchestration") return { default_assignee: "" } as T;
    if (path === "/profiles") return { profiles: [] } as T;
    return detail(path.split("/")[2].split("?")[0], runningTask) as T;
  });
});

afterEach(() => {
  cleanup();
  restore();
  $kanbanToasts.set([]);
});

function Drawer({ onClose = () => {} }: { onClose?: () => void }) {
  const [id, setId] = useState("one");
  return <TaskDrawer columns={["running", "done"]} id={id} onOpen={setId} onClose={onClose} />;
}

function mount(running = false, onClose?: () => void) {
  runningTask = running;
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  client.setQueryData(boardsKey("local"), { boards: [{ slug: "default", name: "默认看板" }], current: "default" });
  for (const id of ["one", "two"]) {
    client.setQueryData(taskKey("local", "default", id), detail(id, running));
    client.setQueryData(logKey("local", "default", id), { exists: id === "one", content: id === "one" ? "log-1" : "" });
  }
  render(
    <QueryClientProvider client={client}>
      <ConfirmProvider>
        <Drawer onClose={onClose} />
      </ConfirmProvider>
    </QueryClientProvider>,
  );
  return client;
}

it("switching from a log to a cached related task returns to comments and resets the description editor", () => {
  mount();
  fireEvent.click(screen.getByRole("button", { name: "编辑描述" }));
  fireEvent.click(screen.getByRole("tab", { name: "工作日志" }));
  expect(screen.getByText("log-1")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "关联任务" }));
  expect(screen.getByRole("textbox", { name: "添加评论…" })).toBeTruthy();
  expect(screen.queryByRole("textbox", { name: "描述" })).toBeNull();
});

it("falls back to comments if the current task loses its log", async () => {
  const client = mount();
  fireEvent.click(screen.getByRole("tab", { name: "工作日志" }));
  act(() => { client.setQueryData(logKey("local", "default", "one"), { exists: false, content: "" }); });
  await waitFor(() => expect(screen.queryByRole("tablist", { name: "讨论区" })).toBeNull());
  expect(screen.getByRole("textbox", { name: "添加评论…" })).toBeTruthy();
});

it.each([false, true])("keeps a failed comment for retry (requeue=%s)", async (requeue) => {
  mount(requeue);
  const label = requeue ? "给运行中的工作智能体发消息…" : "添加评论…";
  const field = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: label });
  const submit = () => screen.getByRole("button", { name: requeue ? "附带备注重新入队" : "评论" });
  write.mockRejectedValueOnce(new Error("写入失败"));
  fireEvent.change(field(), { target: { value: "保留评论" } });
  fireEvent.click(submit());
  await waitFor(() => expect($kanbanToasts.get().at(-1)?.kind).toBe("error"));
  expect(field().value).toBe("保留评论");
  await waitFor(() => expect(submit().hasAttribute("disabled")).toBe(false));
  fireEvent.click(submit());
  await waitFor(() => expect(write).toHaveBeenCalledTimes(requeue ? 3 : 2));
  await waitFor(() => expect(screen.queryByDisplayValue("保留评论")).toBeNull());
});

it("retries a failed reclaim without posting the same note twice", async () => {
  mount(true);
  write.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error("重新入队失败"));
  const requeue = () => screen.getByRole<HTMLButtonElement>("button", { name: "附带备注重新入队" });
  fireEvent.change(screen.getByRole("textbox", { name: "给运行中的工作智能体发消息…" }), { target: { value: "请重跑" } });
  fireEvent.click(requeue());
  await waitFor(() => expect($kanbanToasts.get().at(-1)?.kind).toBe("error"));
  expect(screen.getByDisplayValue("请重跑")).toBeTruthy();
  expect(screen.getByText(/备注已发送/)).toBeTruthy();
  await waitFor(() => expect(requeue().disabled).toBe(false));
  fireEvent.click(requeue());
  await waitFor(() => expect(screen.queryByDisplayValue("请重跑")).toBeNull());
  expect(write.mock.calls.map(([path]) => path)).toEqual([
    "/tasks/one/comments?board=default",
    "/tasks/one/reclaim?board=default",
    "/tasks/one/reclaim?board=default",
  ]);
});

it("does not erase a newer comment typed while a successful post was in flight", async () => {
  mount();
  let finish!: () => void;
  write.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve; }));
  const field = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "添加评论…" });
  fireEvent.change(field, { target: { value: "第一条" } });
  fireEvent.keyDown(field, { key: "Enter" });
  await waitFor(() => expect(write).toHaveBeenCalledOnce());
  expect(field.value).toBe("第一条");
  fireEvent.change(field, { target: { value: "第二条" } });
  await act(async () => finish());
  await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "评论" }).disabled).toBe(false));
  expect(field.value).toBe("第二条");
});

it("keeps an edited description on PATCH failure and leaves edit mode after retry succeeds", async () => {
  mount();
  write.mockRejectedValueOnce(new Error("写入失败"));
  fireEvent.click(screen.getByRole("button", { name: "编辑描述" }));
  fireEvent.change(screen.getByRole("textbox", { name: "描述" }), { target: { value: "新描述" } });
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect($kanbanToasts.get().at(-1)?.kind).toBe("error"));
  await waitFor(() => expect(screen.getByDisplayValue<HTMLTextAreaElement>("新描述").disabled).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(screen.queryByRole("textbox", { name: "描述" })).toBeNull());
  expect(write).toHaveBeenLastCalledWith("/tasks/one?board=default", { body: "新描述" });
});

it("requires useConfirm before deleting inside TaskDrawer, preserves draft context on cancel/error, and guards pending double clicks", async () => {
  const onClose = vi.fn();
  mount(false, onClose);

  // Dirty description edit state to verify cancel and failure never lose drawer context.
  fireEvent.click(screen.getByRole("button", { name: "编辑描述" }));
  fireEvent.change(screen.getByRole("textbox", { name: "描述" }), { target: { value: "未保存的上下文" } });

  // 1. Open actions menu -> delete -> cancel -> no DELETE request, drawer & draft stay open.
  fireEvent.click(screen.getByRole("button", { name: "任务操作" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }));
  const confirmDialog1 = screen
    .getAllByRole("dialog")
    .find((el) => el.getAttribute("data-testid") !== "kanban-task-drawer");
  expect(confirmDialog1).toBeTruthy();
  expect(confirmDialog1!.textContent).toContain("one");
  expect(confirmDialog1!.textContent).toContain("不可撤销");
  fireEvent.click(within(confirmDialog1!).getByRole("button", { name: "取消" }));
  await waitFor(() => expect(screen.getAllByRole("dialog")).toHaveLength(1));
  expect(write).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
  expect(screen.getByDisplayValue("未保存的上下文")).toBeTruthy();

  // 2. Confirm -> pending prevents duplicate delete -> error shows toast and keeps drawer + draft intact.
  let rejectDelete!: (err: Error) => void;
  write.mockImplementationOnce(
    () =>
      new Promise<void>((_resolve, reject) => {
        rejectDelete = reject;
      }),
  );
  fireEvent.click(screen.getByRole("button", { name: "任务操作" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }));
  const confirmDialog2 = screen
    .getAllByRole("dialog")
    .find((el) => el.getAttribute("data-testid") !== "kanban-task-drawer")!;
  fireEvent.click(within(confirmDialog2).getByRole("button", { name: /确认删除|删除/ }));
  await waitFor(() => expect(write).toHaveBeenCalledTimes(1));

  fireEvent.click(screen.getByRole("button", { name: "任务操作" }));
  const pendingMenuItem = (await screen.findByRole("menuitem", { name: /删除/ })) as HTMLButtonElement;
  expect(pendingMenuItem.disabled).toBe(true);
  fireEvent.click(pendingMenuItem);
  expect(write).toHaveBeenCalledTimes(1);

  await act(async () => {
    rejectDelete(new Error("权限不足"));
  });
  await waitFor(() => expect($kanbanToasts.get().at(-1)?.kind).toBe("error"));
  expect(onClose).not.toHaveBeenCalled();
  expect(screen.getByDisplayValue("未保存的上下文")).toBeTruthy();

  // 3. Menu item re-enables after failure; retry delete and succeed -> closes drawer.
  write.mockResolvedValueOnce({});
  const retryDeleteItem = (await screen.findByRole("menuitem", { name: "删除" })) as HTMLButtonElement;
  await waitFor(() => expect(retryDeleteItem.disabled).toBe(false));
  fireEvent.click(retryDeleteItem);
  const confirmDialog3 = screen
    .getAllByRole("dialog")
    .find((el) => el.getAttribute("data-testid") !== "kanban-task-drawer")!;
  fireEvent.click(within(confirmDialog3).getByRole("button", { name: /确认删除|删除/ }));
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(write).toHaveBeenCalledTimes(2);
  expect(write.mock.calls.every(([path]) => path === "/tasks/one?board=default")).toBe(true);
});

it("disables drawer close button during pending delete, isolates cache/draft by boardSlug, and cancels delete if board changes or is re-imported", async () => {
  const onClose = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: false } } });
  client.setQueryData(boardsKey("local"), {
    boards: [
      { slug: "default", name: "默认看板" },
      { slug: "copy", name: "副本看板" },
      { slug: "team", name: "团队看板" },
    ],
    current: "default",
  });
  const detailA = { ...detail("one", false), task: { ...detail("one", false).task, title: "Original A", body: "A 正文" } };
  const detailB = { ...detail("one", false), task: { ...detail("one", false).task, title: "Copy B", body: "B 正文" } };
  const detailTeam = { ...detail("one", false), task: { ...detail("one", false).task, title: "Team Old", body: "T 正文" } };
  restore();
  restore = __setKanbanRestForTests(async <T,>(path: string, opts?: { method?: string; body?: unknown }) => {
    if (opts?.method && opts.method !== "GET") {
      if (path.startsWith("/dispatch")) return {} as T;
      return write(path, opts.body);
    }
    if (path === "/boards") {
      return {
        boards: [
          { slug: "default", name: "默认看板" },
          { slug: "copy", name: "副本看板" },
          { slug: "team", name: "团队看板" },
        ],
        current: "default",
      } as T;
    }
    if (path === "/orchestration") return { default_assignee: "" } as T;
    if (path === "/profiles") return { profiles: [] } as T;
    if (path.includes("/log")) return { exists: false, content: "" } as T;
    if (path.includes("board=copy")) return detailB as T;
    if (path.includes("board=team")) return detailTeam as T;
    return detailA as T;
  });
  client.setQueryData(taskKey("local", "default", "one"), detailA);
  client.setQueryData(taskKey("local", "copy", "one"), detailB);
  client.setQueryData(taskKey("local", "team", "one"), detailTeam);
  client.setQueryData(logKey("local", "default", "one"), { exists: false, content: "" });
  client.setQueryData(logKey("local", "copy", "one"), { exists: false, content: "" });
  client.setQueryData(logKey("local", "team", "one"), { exists: false, content: "" });

  let resolveDelete!: () => void;
  write.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        resolveDelete = resolve;
      }),
  );

  const { rerender } = render(
    <QueryClientProvider client={client}>
      <ConfirmProvider>
        <TaskDrawer columns={["running", "done"]} id="one" boardSlug="default" onOpen={() => {}} onClose={onClose} />
      </ConfirmProvider>
    </QueryClientProvider>,
  );

  // P0-1: Drawer shows Original A on "default"; dirty its description draft then switch to "copy".
  expect(screen.getByRole("heading", { name: "Original A" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "编辑描述" }));
  fireEvent.change(screen.getByRole("textbox", { name: "描述" }), { target: { value: "A 未保存草稿" } });

  // 1. Confirm open on "default" -> boardSlug prop switches to "copy" before confirming -> cancels without DELETE,
  //    AND drawer immediately displays Copy B (not stale Original A) with clean description editor!
  fireEvent.click(screen.getByRole("button", { name: "任务操作" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }));
  const dlg1 = screen.getAllByRole("dialog").find((el) => el.getAttribute("data-testid") !== "kanban-task-drawer")!;
  expect(dlg1.textContent).toContain("Original A");
  rerender(
    <QueryClientProvider client={client}>
      <ConfirmProvider>
        <TaskDrawer columns={["running", "done"]} id="one" boardSlug="copy" onOpen={() => {}} onClose={onClose} />
      </ConfirmProvider>
    </QueryClientProvider>,
  );
  fireEvent.click(within(dlg1).getByRole("button", { name: /确认删除/ }));
  await waitFor(() => expect(screen.getAllByRole("dialog")).toHaveLength(1));
  expect(write).not.toHaveBeenCalled();
  expect(screen.getByRole("heading", { name: "Copy B" })).toBeTruthy();
  expect(screen.queryByDisplayValue("A 未保存草稿")).toBeNull();

  // P0-2: On "team", board disappears from /boards then is re-imported with same slug "team" while confirm is open -> MUST cancel!
  rerender(
    <QueryClientProvider client={client}>
      <ConfirmProvider>
        <TaskDrawer columns={["running", "done"]} id="one" boardSlug="team" onOpen={() => {}} onClose={onClose} />
      </ConfirmProvider>
    </QueryClientProvider>,
  );
  expect(screen.getByRole("heading", { name: "Team Old" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "任务操作" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }));
  const dlgTeam = screen.getAllByRole("dialog").find((el) => el.getAttribute("data-testid") !== "kanban-task-drawer")!;
  await act(async () => {
    client.setQueryData(boardsKey("local"), {
      boards: [
        { slug: "default", name: "默认看板" },
        { slug: "copy", name: "副本看板" },
      ],
      current: "default",
    });
  });
  expect(client.getQueryData(taskKey("local", "team", "one"))).toBeUndefined();
  await act(async () => {
    client.setQueryData(boardsKey("local"), {
      boards: [
        { slug: "default", name: "默认看板" },
        { slug: "copy", name: "副本看板" },
        { slug: "team", name: "团队看板（重导入）" },
      ],
      current: "default",
    });
  });
  fireEvent.click(within(dlgTeam).getByRole("button", { name: /确认删除/ }));
  await waitFor(() => expect(screen.getAllByRole("dialog")).toHaveLength(1));
  expect(write).not.toHaveBeenCalled();

  // 2. Switch to "copy", confirm delete -> dialog says Copy B, DELETE carries ?board=copy AND close button disabled while pending.
  rerender(
    <QueryClientProvider client={client}>
      <ConfirmProvider>
        <TaskDrawer columns={["running", "done"]} id="one" boardSlug="copy" onOpen={() => {}} onClose={onClose} />
      </ConfirmProvider>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "任务操作" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }));
  const dlg2 = screen.getAllByRole("dialog").find((el) => el.getAttribute("data-testid") !== "kanban-task-drawer")!;
  expect(dlg2.textContent).toContain("Copy B");
  fireEvent.click(within(dlg2).getByRole("button", { name: /确认删除/ }));
  await waitFor(() => expect(write).toHaveBeenCalledWith("/tasks/one?board=copy", undefined));

  const closeBtn = screen.getByRole("button", { name: "关闭" }) as HTMLButtonElement;
  expect(closeBtn.disabled).toBe(true);
  fireEvent.click(closeBtn);
  expect(onClose).not.toHaveBeenCalled();

  await act(async () => {
    resolveDelete();
  });
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
});

it("P1: pairs GET and PATCH/write requests under the same explicit ?board=default even on implicit active board", async () => {
  const reads: string[] = [];
  restore();
  restore = __setKanbanRestForTests(async <T,>(path: string, opts?: { method?: string; body?: unknown }) => {
    if (opts?.method && opts.method !== "GET") {
      if (path.startsWith("/dispatch")) return {} as T;
      return write(path, opts.body);
    }
    reads.push(path);
    if (path === "/boards")
      return {
        boards: [
          { slug: "default", name: "默认看板" },
          { slug: "copy", name: "副本看板" },
        ],
        current: "default",
      } as T;
    if (path === "/orchestration") return { default_assignee: "" } as T;
    if (path === "/profiles") return { profiles: [] } as T;
    if (path.startsWith("/tasks/one/log")) return { exists: false, size_bytes: 0, content: "", truncated: false } as T;
    return {
      ...detail("one", false),
      task: { ...detail("one", false).task, title: "Default Task", body: "旧描述" },
    } as T;
  });

  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ConfirmProvider>
        <TaskDrawer columns={["running", "done"]} id="one" onOpen={() => {}} onClose={() => {}} />
      </ConfirmProvider>
    </QueryClientProvider>,
  );

  expect(await screen.findByRole("heading", { name: "Default Task" })).toBeTruthy();
  expect(reads).toContain("/tasks/one?board=default");
  expect(reads.some((p) => p === "/tasks/one")).toBe(false);

  fireEvent.click(screen.getByRole("button", { name: "编辑描述" }));
  fireEvent.change(screen.getByRole("textbox", { name: "描述" }), { target: { value: "更新后的默认板描述" } });
  fireEvent.click(screen.getByRole("button", { name: "保存" }));

  await waitFor(() =>
    expect(write).toHaveBeenCalledWith("/tasks/one?board=default", { body: "更新后的默认板描述" }),
  );
});

it("R4 P1-1: aborts delayed requeue reclaim if board changes while comment request is in flight", async () => {
  let resolveComment!: () => void;
  const writes: Array<{ path: string; body?: unknown }> = [];
  restore();
  restore = __setKanbanRestForTests(async <T,>(path: string, opts?: { method?: string; body?: unknown }) => {
    if (opts?.method && opts.method !== "GET") {
      if (path.startsWith("/dispatch")) return {} as T;
      writes.push({ path, body: opts.body });
      if (path.includes("/comments")) {
        return new Promise<T>((resolve) => {
          resolveComment = () => resolve({} as T);
        });
      }
      return {} as T;
    }
    if (path === "/boards") {
      return {
        boards: [
          { slug: "default", name: "默认看板" },
          { slug: "copy", name: "副本看板" },
        ],
        current: "default",
      } as T;
    }
    if (path === "/orchestration") return { default_assignee: "" } as T;
    if (path === "/profiles") return { profiles: [] } as T;
    if (path.includes("/log")) return { exists: false, content: "" } as T;
    return {
      ...detail("one", true),
      task: {
        ...detail("one", true).task,
        title: path.includes("board=copy") ? "Copy B" : "Original A",
        status: "running",
      },
    } as T;
  });

  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ConfirmProvider>
        <TaskDrawer columns={["running", "done"]} id="one" onOpen={() => {}} onClose={() => {}} />
      </ConfirmProvider>
    </QueryClientProvider>,
  );

  expect(await screen.findByRole("heading", { name: "Original A" })).toBeTruthy();
  const field = screen.getByRole("textbox", { name: "给运行中的工作智能体发消息…" });
  fireEvent.change(field, { target: { value: "切板前备注" } });
  fireEvent.click(screen.getByRole("button", { name: "附带备注重新入队" }));
  await waitFor(() => expect(resolveComment).toBeTypeOf("function"));
  expect(writes).toEqual([{ path: "/tasks/one/comments?board=default", body: { body: "切板前备注" } }]);

  // 评论响应挂起期间，内核把默认活跃板切到了 copy。
  await act(async () => {
    client.setQueryData(boardsKey("local"), {
      boards: [
        { slug: "default", name: "默认看板" },
        { slug: "copy", name: "副本看板" },
      ],
      current: "copy",
    });
  });
  expect(await screen.findByRole("heading", { name: "Copy B" })).toBeTruthy();

  // 放行旧评论响应：必须中止 /reclaim，绝不能向 copy（或任何板）发 reclaim！
  await act(async () => {
    resolveComment();
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(writes).toEqual([{ path: "/tasks/one/comments?board=default", body: { body: "切板前备注" } }]);
});

it("R5 P0: delayed failed Move in TaskDrawer never rolls Copy B back over Replacement C, and delete confirm aborts if task title changes while open", async () => {
  let generation: "B" | "C" = "B";
  let holdFollowupDetail = false;
  let rejectOldMove!: (err: Error) => void;
  const deletedPaths: string[] = [];
  restore();
  restore = __setKanbanRestForTests(async <T,>(path: string, opts?: { method?: string; body?: unknown }) => {
    if (opts?.method === "PATCH" && path.startsWith("/tasks/one")) {
      return new Promise<T>((_resolve, reject) => {
        rejectOldMove = reject;
      });
    }
    if (opts?.method === "DELETE" && path.startsWith("/tasks/one")) {
      deletedPaths.push(path);
      return {} as T;
    }
    if (opts?.method && opts.method !== "GET") return {} as T;
    if (path === "/boards") {
      return {
        boards: [
          { slug: "default", name: "默认看板" },
          { slug: "copy", name: generation === "B" ? "副本 B" : "重导入 C" },
        ],
        current: "default",
      } as T;
    }
    if (path === "/orchestration") return { default_assignee: "" } as T;
    if (path === "/profiles") return { profiles: [] } as T;
    if (path.includes("/log")) return { exists: false, content: "" } as T;
    if (holdFollowupDetail) return new Promise<T>(() => undefined);
    return {
      ...detail("one", false),
      task: {
        ...detail("one", false).task,
        title: generation === "B" ? "Copy B" : "Replacement C",
        status: "ready",
      },
    } as T;
  });

  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ConfirmProvider>
        <TaskDrawer columns={["triage", "ready", "done"]} id="one" boardSlug="copy" onOpen={() => {}} onClose={() => {}} />
      </ConfirmProvider>
    </QueryClientProvider>,
  );

  expect(await screen.findByRole("heading", { name: "Copy B" })).toBeTruthy();

  // 1. 发起状态 Move（挂起 404 失败）。
  fireEvent.click(screen.getByRole("button", { name: /状态：/ }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "待整理" }));
  await waitFor(() => expect(rejectOldMove).toBeTypeOf("function"));

  // 2. 移除 copy -> 同 slug 重导入为 Replacement C -> 等待抽屉加载出 Replacement C。
  generation = "C";
  await act(async () => {
    client.setQueryData(boardsKey("local"), { boards: [{ slug: "default", name: "默认看板" }], current: "default" });
  });
  await act(async () => {
    client.setQueryData(boardsKey("local"), {
      boards: [
        { slug: "default", name: "默认看板" },
        { slug: "copy", name: "重导入 C" },
      ],
      current: "default",
    });
  });
  expect(await screen.findByRole("heading", { name: "Replacement C" })).toBeTruthy();
  holdFollowupDetail = true;

  // 3. 放行旧 Move 的 404 失败：抽屉仍必须显示 Replacement C，绝不回滚写回 Copy B！
  await act(async () => {
    rejectOldMove(new Error("HTTP 404: board 'copy' does not exist"));
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(screen.getByRole("heading", { name: "Replacement C" })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Copy B" })).toBeNull();
  holdFollowupDetail = false;

  // 4. 二次身份核对：打开删除确认框显示 Replacement C，期间缓存任务标题变化为 Replacement C2，点确认必须中止 DELETE。
  fireEvent.click(screen.getByRole("button", { name: "任务操作" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }));
  const delDlg = screen.getAllByRole("dialog").find((el) => el.getAttribute("data-testid") !== "kanban-task-drawer")!;
  expect(delDlg.textContent).toContain("Replacement C");
  await act(async () => {
    client.setQueryData(taskKey("local", "copy", "one"), {
      ...detail("one", false),
      task: { ...detail("one", false).task, title: "Replacement C2", status: "ready" },
    });
  });
  fireEvent.click(within(delDlg).getByRole("button", { name: /确认删除/ }));
  await waitFor(() => expect(screen.getAllByRole("dialog")).toHaveLength(1));
  expect(deletedPaths).toEqual([]);
});

it("R6 P0 / P2: drawer pre-delete authoritative read aborts on silent replacement and reconciles board cache; 409 rejected Move immediately rolls back status while GET is held", async () => {
  let serverTitle = "Copy B";
  let holdFollowupDetail = false;
  let rejectMove = false;
  const deletedPaths: string[] = [];
  restore();
  restore = __setKanbanRestForTests(async <T,>(path: string, opts?: { method?: string; body?: unknown }) => {
    if (opts?.method === "PATCH" && path.startsWith("/tasks/one")) {
      if (rejectMove) throw new Error("HTTP 409: parent task not done");
      return {} as T;
    }
    if (opts?.method === "DELETE" && path.startsWith("/tasks/one")) {
      deletedPaths.push(path);
      return {} as T;
    }
    if (opts?.method && opts.method !== "GET") return {} as T;
    if (path === "/boards") {
      return {
        boards: [
          { slug: "default", name: "默认看板" },
          { slug: "copy", name: "副本看板" },
        ],
        current: "default",
      } as T;
    }
    if (path === "/orchestration") return { default_assignee: "" } as T;
    if (path === "/profiles") return { profiles: [] } as T;
    if (path.includes("/log")) return { exists: false, content: "" } as T;
    if (holdFollowupDetail) return new Promise<T>(() => undefined);
    return {
      ...detail("one", false),
      task: {
        ...detail("one", false).task,
        title: serverTitle,
        status: "ready",
        created_at: 1_700_000_000,
      },
    } as T;
  });

  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: false } } });
  // 预置旧 board 缓存为 Copy B，验证 detail 拉到 C 后能反哺 board 缓存。
  client.setQueryData(boardKey("local", "copy", false), {
    columns: [{ name: "ready", tasks: [{ id: "one", title: "Copy B", status: "ready", created_at: 1_700_000_000 }] }],
    tenants: [],
    assignees: [],
    latest_event_id: 1,
    now: 0,
  });

  render(
    <QueryClientProvider client={client}>
      <ConfirmProvider>
        <TaskDrawer columns={["triage", "ready", "done"]} id="one" boardSlug="copy" onOpen={() => {}} onClose={() => {}} />
      </ConfirmProvider>
    </QueryClientProvider>,
  );

  expect(await screen.findByRole("heading", { name: "Copy B" })).toBeTruthy();

  // P2：Core 409 拒绝 Move 且挂起后续重拉 GET，抽屉状态按钮必须立即回滚为「就绪」（不停在「分诊」）。
  rejectMove = true;
  holdFollowupDetail = true;
  fireEvent.click(screen.getByRole("button", { name: "状态：就绪" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "待整理" }));
  await waitFor(() => expect($kanbanToasts.get().at(-1)?.kind).toBe("error"));
  expect(screen.getByRole("button", { name: "状态：就绪" })).toBeTruthy();
  rejectMove = false;
  holdFollowupDetail = false;

  // P0：无 /boards 缺失帧，服务端原地替换 copy 为 Replacement C（同 ID、同 created_at）->
  // 用户点开确认框看到 Copy B 并点确认 -> 发出 DELETE 前即时拉取权威 /tasks/one?board=copy 发现是 C -> 必须中止 DELETE 并同步刷新抽屉与 board 缓存为 C！
  serverTitle = "Replacement C";
  fireEvent.click(screen.getByRole("button", { name: "任务操作" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }));
  const delDlg = screen.getAllByRole("dialog").find((el) => el.getAttribute("data-testid") !== "kanban-task-drawer")!;
  expect(delDlg.textContent).toContain("Copy B");
  fireEvent.click(within(delDlg).getByRole("button", { name: /确认删除/ }));
  await waitFor(() => expect(screen.getAllByRole("dialog")).toHaveLength(1));
  expect(deletedPaths).toEqual([]);
  expect(await screen.findByRole("heading", { name: "Replacement C" })).toBeTruthy();
  const updatedBoard = client.getQueryData<{ columns: Array<{ tasks: Array<{ id: string; title: string }> }> }>(
    boardKey("local", "copy", false),
  );
  expect(updatedBoard?.columns[0].tasks[0].title).toBe("Replacement C");
});

it("R7 P0: held drawer pre-delete verification returning old B aborts DELETE and preserves newer C cache when event refreshes caches during await", async () => {
  let serverTitle = "Copy B";
  let holdVerifyRead = false;
  let releaseVerifyRead: (() => void) | null = null;
  const deletedPaths: string[] = [];
  restore();
  restore = __setKanbanRestForTests(async <T,>(path: string, opts?: { method?: string; body?: unknown }) => {
    if (opts?.method === "DELETE" && path.startsWith("/tasks/one")) {
      deletedPaths.push(path);
      return {} as T;
    }
    if (opts?.method && opts.method !== "GET") return {} as T;
    if (path === "/boards") {
      return {
        boards: [
          { slug: "default", name: "默认看板" },
          { slug: "copy", name: "副本看板" },
        ],
        current: "default",
      } as T;
    }
    if (path === "/orchestration") return { default_assignee: "" } as T;
    if (path === "/profiles") return { profiles: [] } as T;
    if (path.includes("/log")) return { exists: false, content: "" } as T;
    const makeDetail = (title: string) => ({
      ...detail("one", false),
      task: {
        ...detail("one", false).task,
        title,
        status: "ready",
        created_at: 1_700_000_000,
      },
    });
    if (holdVerifyRead) {
      const staleDetail = makeDetail(serverTitle);
      holdVerifyRead = false;
      await new Promise<void>((resolve) => {
        releaseVerifyRead = resolve;
      });
      return staleDetail as T;
    }
    return makeDetail(serverTitle) as T;
  });

  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: false } } });
  client.setQueryData(boardKey("local", "copy", false), {
    columns: [{ name: "ready", tasks: [{ id: "one", title: "Copy B", status: "ready", created_at: 1_700_000_000 }] }],
    tenants: [],
    assignees: [],
    latest_event_id: 1,
    now: 0,
  });

  render(
    <QueryClientProvider client={client}>
      <ConfirmProvider>
        <TaskDrawer columns={["triage", "ready", "done"]} id="one" boardSlug="copy" onOpen={() => {}} onClose={() => {}} />
      </ConfirmProvider>
    </QueryClientProvider>,
  );

  expect(await screen.findByRole("heading", { name: "Copy B" })).toBeTruthy();

  // 确认删除 Copy B -> 挂起校验 GET（已捕获 Copy B）。
  fireEvent.click(screen.getByRole("button", { name: "任务操作" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }));
  const delDlg = screen.getAllByRole("dialog").find((el) => el.getAttribute("data-testid") !== "kanban-task-drawer")!;
  holdVerifyRead = true;
  fireEvent.click(within(delDlg).getByRole("button", { name: /确认删除/ }));
  await waitFor(() => expect(releaseVerifyRead).toBeTypeOf("function"));

  // 挂起期间服务端变为 Replacement C 且正常刷新已把 detail 与 board 缓存都更新为 C。
  serverTitle = "Replacement C";
  await act(async () => {
    await client.invalidateQueries({ queryKey: taskKey("local", "copy", "one") });
  });
  expect(await screen.findByRole("heading", { name: "Replacement C" })).toBeTruthy();

  // 放行旧校验 GET（返回 Copy B）：必须中止 DELETE，且抽屉与 board 缓存仍保持 Replacement C！
  await act(async () => {
    releaseVerifyRead!();
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(deletedPaths).toEqual([]);
  expect(screen.getByRole("heading", { name: "Replacement C" })).toBeTruthy();
  const cachedBoard = client.getQueryData<{ columns: Array<{ tasks: Array<{ id: string; title: string }> }> }>(
    boardKey("local", "copy", false),
  );
  expect(cachedBoard?.columns[0].tasks[0].title).toBe("Replacement C");
});

it("R8 P0: drawer verification aborts when include_archived=true superset loses target or view toggles, while archived task delete still succeeds when normal view omits it", async () => {
  let holdVerifyRead = false;
  let releaseVerifyRead: (() => void) | null = null;
  const deletedPaths: string[] = [];
  restore();
  restore = __setKanbanRestForTests(async <T,>(path: string, opts?: { method?: string; body?: unknown }) => {
    if (opts?.method === "DELETE" && path.startsWith("/tasks/")) {
      deletedPaths.push(path);
      return {} as T;
    }
    if (opts?.method && opts.method !== "GET") return {} as T;
    if (path === "/boards") {
      return {
        boards: [
          { slug: "default", name: "默认看板" },
          { slug: "copy", name: "副本看板" },
        ],
        current: "default",
      } as T;
    }
    if (path === "/orchestration") return { default_assignee: "" } as T;
    if (path === "/profiles") return { profiles: [] } as T;
    if (path.includes("/log")) return { exists: false, content: "" } as T;
    const isArch = path.includes("/tasks/arch");
    const payload = {
      ...detail(isArch ? "arch" : "one", false),
      task: {
        ...detail(isArch ? "arch" : "one", false).task,
        title: isArch ? "已归档任务" : "Copy B",
        status: isArch ? "archived" : "ready",
        created_at: isArch ? 1_700_000_002 : 1_700_000_000,
      },
    };
    if (holdVerifyRead) {
      holdVerifyRead = false;
      await new Promise<void>((resolve) => {
        releaseVerifyRead = resolve;
      });
    }
    return payload as T;
  });

  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: false } } });
  // 普通视图缓存仍保留 Copy B，超集视图（include_archived=true）一开始也包含 Copy B。
  client.setQueryData(boardKey("local", "copy", false), {
    columns: [{ name: "ready", tasks: [{ id: "one", title: "Copy B", status: "ready", created_at: 1_700_000_000 }] }],
    tenants: [],
    assignees: [],
    latest_event_id: 1,
    now: 0,
  });
  client.setQueryData(boardKey("local", "copy", true), {
    columns: [
      { name: "ready", tasks: [{ id: "one", title: "Copy B", status: "ready", created_at: 1_700_000_000 }] },
      { name: "archived", tasks: [{ id: "arch", title: "已归档任务", status: "archived", created_at: 1_700_000_002 }] },
    ],
    tenants: [],
    assignees: [],
    latest_event_id: 1,
    now: 0,
  });

  const { rerender } = render(
    <QueryClientProvider client={client}>
      <ConfirmProvider>
        <TaskDrawer archived columns={["triage", "ready", "done"]} id="one" boardSlug="copy" onOpen={() => {}} onClose={() => {}} />
      </ConfirmProvider>
    </QueryClientProvider>,
  );

  expect(await screen.findByRole("heading", { name: "Copy B" })).toBeTruthy();

  // 1. 开启显示已归档时在抽屉点删 Copy B -> 挂起校验 GET -> 期间超集 include_archived=true 刷新后 B 消失（普通视图缓存仍残留 B）-> 放行旧 GET 必须中止 DELETE！
  fireEvent.click(screen.getByRole("button", { name: "任务操作" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }));
  const delDlg = screen.getAllByRole("dialog").find((el) => el.getAttribute("data-testid") !== "kanban-task-drawer")!;
  holdVerifyRead = true;
  fireEvent.click(within(delDlg).getByRole("button", { name: /确认删除/ }));
  await waitFor(() => expect(releaseVerifyRead).toBeTypeOf("function"));

  await act(async () => {
    client.setQueryData(boardKey("local", "copy", true), {
      columns: [
        { name: "ready", tasks: [] },
        { name: "archived", tasks: [{ id: "arch", title: "已归档任务", status: "archived", created_at: 1_700_000_002 }] },
      ],
      tenants: [],
      assignees: [],
      latest_event_id: 2,
      now: 0,
    });
  });

  await act(async () => {
    releaseVerifyRead!();
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(deletedPaths).toEqual([]);

  // 2. 正向对照：已归档任务 arch 不在普通视图 boardKey(..., false) 中，但在超集 boardKey(..., true) 中存在 -> 正常删除成功。
  rerender(
    <QueryClientProvider client={client}>
      <ConfirmProvider>
        <TaskDrawer archived columns={["triage", "ready", "done"]} id="arch" boardSlug="copy" onOpen={() => {}} onClose={() => {}} />
      </ConfirmProvider>
    </QueryClientProvider>,
  );
  expect(await screen.findByRole("heading", { name: "已归档任务" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "任务操作" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }));
  const delDlgArch = screen.getAllByRole("dialog").find((el) => el.getAttribute("data-testid") !== "kanban-task-drawer")!;
  fireEvent.click(within(delDlgArch).getByRole("button", { name: /确认删除/ }));
  await waitFor(() => expect(deletedPaths).toEqual(["/tasks/arch?board=copy"]));
});

it("R8 P0: drawer aborts on archived-prop toggle, superset absence while archived=false, and detail 404 during verify", async () => {
  let holdVerifyRead = false;
  let releaseVerifyRead: (() => void) | null = null;
  let failDetail404 = false;
  const deletedPaths: string[] = [];
  restore();
  restore = __setKanbanRestForTests(async <T,>(path: string, opts?: { method?: string; body?: unknown }) => {
    if (opts?.method === "DELETE" && path.startsWith("/tasks/")) {
      deletedPaths.push(path);
      return {} as T;
    }
    if (opts?.method && opts.method !== "GET") return {} as T;
    if (path === "/boards") {
      return {
        boards: [
          { slug: "default", name: "默认看板" },
          { slug: "copy", name: "副本看板" },
        ],
        current: "default",
      } as T;
    }
    if (path === "/orchestration") return { default_assignee: "" } as T;
    if (path === "/profiles") return { profiles: [] } as T;
    if (path.includes("/log")) return { exists: false, content: "" } as T;
    if (failDetail404 && !holdVerifyRead) {
      throw new Error("HTTP 404: task not found");
    }
    const payload = {
      ...detail("one", false),
      task: {
        ...detail("one", false).task,
        title: "Copy B",
        status: "ready",
        created_at: 1_700_000_000,
      },
    };
    if (holdVerifyRead) {
      holdVerifyRead = false;
      await new Promise<void>((resolve) => {
        releaseVerifyRead = resolve;
      });
    }
    return payload as T;
  });

  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: false } } });
  const boardWithOne = {
    columns: [{ name: "ready", tasks: [{ id: "one", title: "Copy B", status: "ready", created_at: 1_700_000_000 }] }],
    tenants: [],
    assignees: [],
    latest_event_id: 1,
    now: 0,
  };
  client.setQueryData(boardKey("local", "copy", false), boardWithOne);
  client.setQueryData(boardKey("local", "copy", true), boardWithOne);

  const { rerender } = render(
    <QueryClientProvider client={client}>
      <ConfirmProvider>
        <TaskDrawer archived={false} columns={["triage", "ready", "done"]} id="one" boardSlug="copy" onOpen={() => {}} onClose={() => {}} />
      </ConfirmProvider>
    </QueryClientProvider>,
  );

  expect(await screen.findByRole("heading", { name: "Copy B" })).toBeTruthy();

  // 1. archived=false 抽屉挂起校验期间，超集 include_archived=true 缓存缺失 one -> 中止 DELETE
  fireEvent.click(screen.getByRole("button", { name: "任务操作" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }));
  const dlg1 = screen.getAllByRole("dialog").find((el) => el.getAttribute("data-testid") !== "kanban-task-drawer")!;
  holdVerifyRead = true;
  fireEvent.click(within(dlg1).getByRole("button", { name: /确认删除/ }));
  await waitFor(() => expect(releaseVerifyRead).toBeTypeOf("function"));

  await act(async () => {
    client.setQueryData(boardKey("local", "copy", true), { ...boardWithOne, columns: [{ name: "ready", tasks: [] }] });
  });
  await act(async () => {
    releaseVerifyRead!();
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(deletedPaths).toEqual([]);

  // 2. 恢复超集后，在确认框打开期间切换 archived prop（false -> true）-> 确认后直接取消，不发 DELETE
  await act(async () => {
    client.setQueryData(boardKey("local", "copy", true), boardWithOne);
  });
  fireEvent.click(screen.getByRole("button", { name: "任务操作" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }));
  const dlg2 = screen.getAllByRole("dialog").find((el) => el.getAttribute("data-testid") !== "kanban-task-drawer")!;
  rerender(
    <QueryClientProvider client={client}>
      <ConfirmProvider>
        <TaskDrawer archived columns={["triage", "ready", "done"]} id="one" boardSlug="copy" onOpen={() => {}} onClose={() => {}} />
      </ConfirmProvider>
    </QueryClientProvider>,
  );
  fireEvent.click(within(dlg2).getByRole("button", { name: /确认删除/ }));
  await waitFor(() => expect(screen.getAllByRole("dialog")).toHaveLength(1));
  expect(deletedPaths).toEqual([]);

  // 3. 挂起校验 GET 期间，detail 缓存刷新收到 404 错误 -> 旧校验返回 B 也必须中止 DELETE
  releaseVerifyRead = null;
  fireEvent.click(screen.getByRole("button", { name: "任务操作" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }));
  const dlg3 = screen.getAllByRole("dialog").find((el) => el.getAttribute("data-testid") !== "kanban-task-drawer")!;
  holdVerifyRead = true;
  fireEvent.click(within(dlg3).getByRole("button", { name: /确认删除/ }));
  await waitFor(() => expect(releaseVerifyRead).toBeTypeOf("function"));

  failDetail404 = true;
  await act(async () => {
    await client.refetchQueries({ queryKey: taskKey("local", "copy", "one") });
  });
  await act(async () => {
    releaseVerifyRead!();
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(deletedPaths).toEqual([]);
});
