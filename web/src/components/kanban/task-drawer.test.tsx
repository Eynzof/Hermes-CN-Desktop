// @vitest-environment jsdom
import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/lib/use-confirm";
import { __setKanbanRestForTests, boardsKey, logKey, taskKey } from "@/lib/kanban/api";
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
    if (path === "/boards") return { boards: [{ slug: "default", name: "默认看板" }], current: "default" } as T;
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
    client.setQueryData(taskKey("local", "", id), detail(id, running));
    client.setQueryData(logKey("local", "", id), { exists: id === "one", content: id === "one" ? "log-1" : "" });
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
  fireEvent.click(screen.getByRole("tab", { name: "执行进程日志" }));
  expect(screen.getByText("log-1")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "关联任务" }));
  expect(screen.getByRole("textbox", { name: "添加评论…" })).toBeTruthy();
  expect(screen.queryByRole("textbox", { name: "描述" })).toBeNull();
});

it("falls back to comments if the current task loses its log", async () => {
  const client = mount();
  fireEvent.click(screen.getByRole("tab", { name: "执行进程日志" }));
  act(() => { client.setQueryData(logKey("local", "", "one"), { exists: false, content: "" }); });
  await waitFor(() => expect(screen.queryByRole("tablist", { name: "讨论区" })).toBeNull());
  expect(screen.getByRole("textbox", { name: "添加评论…" })).toBeTruthy();
});

it.each([false, true])("keeps a failed comment for retry (requeue=%s)", async (requeue) => {
  mount(requeue);
  const label = requeue ? "给运行中的执行进程发消息…" : "添加评论…";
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
  fireEvent.change(screen.getByRole("textbox", { name: "给运行中的执行进程发消息…" }), { target: { value: "请重跑" } });
  fireEvent.click(requeue());
  await waitFor(() => expect($kanbanToasts.get().at(-1)?.kind).toBe("error"));
  expect(screen.getByDisplayValue("请重跑")).toBeTruthy();
  expect(screen.getByText(/备注已发送/)).toBeTruthy();
  await waitFor(() => expect(requeue().disabled).toBe(false));
  fireEvent.click(requeue());
  await waitFor(() => expect(screen.queryByDisplayValue("请重跑")).toBeNull());
  expect(write.mock.calls.map(([path]) => path)).toEqual([
    "/tasks/one/comments", "/tasks/one/reclaim", "/tasks/one/reclaim",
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
  expect(write).toHaveBeenLastCalledWith("/tasks/one", { body: "新描述" });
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

it("disables drawer close button during pending delete and cancels delete if board changes while confirm dialog is open", async () => {
  const onClose = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  client.setQueryData(taskKey("local", "", "one"), detail("one", false));
  client.setQueryData(logKey("local", "", "one"), { exists: false, content: "" });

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

  // 1. Confirm open -> boardSlug prop switches to "copy" before confirming -> must cancel without DELETE.
  fireEvent.click(screen.getByRole("button", { name: "任务操作" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }));
  const dlg1 = screen.getAllByRole("dialog").find((el) => el.getAttribute("data-testid") !== "kanban-task-drawer")!;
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

  // 2. Confirm on "copy" -> DELETE carries ?board=copy AND top-right close button is disabled while pending.
  fireEvent.click(screen.getByRole("button", { name: "任务操作" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }));
  const dlg2 = screen.getAllByRole("dialog").find((el) => el.getAttribute("data-testid") !== "kanban-task-drawer")!;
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
