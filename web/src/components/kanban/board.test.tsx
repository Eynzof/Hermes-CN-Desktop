// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConfirmProvider } from "@/lib/use-confirm";
import { $boardSlug, $introDismissed, __setKanbanRestForTests, boardKey, boardsKey, logKey, taskKey } from "@/lib/kanban/api";
import { $kanbanToasts } from "@/lib/kanban/toast";
import type { KanbanBoard } from "@/lib/kanban/types";
import { KanbanBoardPage, lanePhaseSignature, moveCard, prunedLaneOverrides, removeCard } from "./board";
import { eventText } from "./task-drawer";
import { $completionRequest, askCompletionNote, keptResult, needsCompletionNote, planBulkCompletion } from "./hooks";
import { isInsideKanbanToasts } from "./primitives";

// jsdom 没有 PointerEvent 时补一个：拖动用的是指针事件（见 pointer-drag.ts）。
if (typeof window.PointerEvent === "undefined") {
  class PointerEventPolyfill extends MouseEvent {
    readonly pointerId: number;
    readonly isPrimary: boolean;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 1;
      this.isPrimary = init.isPrimary ?? true;
    }
  }
  window.PointerEvent = PointerEventPolyfill as unknown as typeof PointerEvent;
}

const BOARD: KanbanBoard = {
  columns: [
    { name: "triage", tasks: [] },
    {
      name: "ready",
      tasks: [{ id: "t_ready1", title: "整理周报", status: "ready", assignee: "writer", result: "周报初稿已交付" }],
    },
    {
      name: "running",
      tasks: [{ id: "t_run1", title: "翻译文档", status: "running", assignee: "coder", last_heartbeat_at: Date.now() / 1000 }],
    },
    { name: "done", tasks: [{ id: "t_done1", title: "上线公告", status: "done", latest_summary: "已发出" }] },
  ],
  tenants: [],
  assignees: ["coder", "writer"],
  latest_event_id: 3,
  now: 0,
};

describe("看板纯函数", () => {
  it("手动完成：没有结果的要问完成说明，审查通过和已有结果的不问", () => {
    expect(needsCompletionNote({ status: "blocked" })).toBe(true);
    expect(needsCompletionNote({ status: "ready", result: "  " })).toBe(true);
    expect(needsCompletionNote({ status: "ready", result: "已交付" })).toBe(false);
    expect(needsCompletionNote({ status: "review" })).toBe(false);
  });

  it("标完成带回原结果：内核 SET result = ?，不带就清空", () => {
    expect(keptResult({ result: "已交付" })).toBe("已交付");
    expect(keptResult({ result: "  " })).toBeUndefined();
    expect(keptResult({ result: null })).toBeUndefined();
    expect(keptResult({})).toBeUndefined();
  });

  it("批量完成：有结果的保留原结果，审查通过的直接改，缺结果的才问", () => {
    const tasks = new Map([
      ["a", { status: "ready", result: "A 的结果" }],
      ["b", { status: "blocked" }],
      ["c", { status: "review" }],
      ["d", { status: "todo", result: " " }],
    ]);
    expect(planBulkCompletion(["a", "b", "c", "d", "gone"], tasks)).toEqual({
      keep: [{ id: "a", result: "A 的结果" }],
      plain: ["c"],
      missing: ["b", "d", "gone"],
    });
    expect(planBulkCompletion(["a"], tasks).missing).toEqual([]);
  });

  it("提醒区里的点击不算点到抽屉外面", () => {
    const region = document.createElement("div");
    region.setAttribute("data-kanban-toasts", "");
    const button = document.createElement("button");
    region.appendChild(button);
    document.body.appendChild(region);
    expect(isInsideKanbanToasts(button)).toBe(true);
    expect(isInsideKanbanToasts(document.body)).toBe(false);
    expect(isInsideKanbanToasts(null)).toBe(false);
    region.remove();
  });

  it("完成说明请求：新请求把旧的当作取消", async () => {
    const first = askCompletionNote();
    const second = askCompletionNote(3);
    await expect(first).resolves.toBeNull();
    expect($completionRequest.get()?.count).toBe(3);
    $completionRequest.get()!.resolve("好了");
    $completionRequest.set(null);
    await expect(second).resolves.toBe("好了");
  });

  it("乐观移动、删除", () => {
    const moved = moveCard(BOARD, "t_ready1", "done");
    expect(moved.columns.find((c) => c.name === "ready")!.tasks).toHaveLength(0);
    expect(moved.columns.find((c) => c.name === "done")!.tasks[0]).toMatchObject({ id: "t_ready1", status: "done" });
    expect(moveCard(BOARD, "missing", "done")).toBe(BOARD);
    expect(removeCard(BOARD, "t_run1").columns.find((c) => c.name === "running")!.tasks).toHaveLength(0);
  });

  it("列的空 / 非空阶段一变，旧的折叠覆盖作废", () => {
    const before = lanePhaseSignature(BOARD.columns);
    const after = lanePhaseSignature(moveCard(BOARD, "t_ready1", "done").columns);
    expect(prunedLaneOverrides(before, after, { ready: false, done: true })).toEqual({ done: true });
    expect(prunedLaneOverrides(before, before, { ready: false })).toBeNull();
  });

  it("活动记录写成人话", () => {
    expect(eventText({ id: 1, kind: "status", payload: { status: "done" }, created_at: 0 }).label).toBe("移动到 完成");
    expect(eventText({ id: 2, kind: "assigned", payload: '{"assignee":"coder"}', created_at: 0 }).label).toBe("分配给 coder");
    expect(eventText({ id: 3, kind: "brand_new", payload: { a: 1 }, created_at: 0 })).toEqual({ label: "brand new", detail: "a=1" });
  });
});

describe("看板页", () => {
  let restore: () => void;
  let writes: Array<{ body: unknown; method: string; path: string }>;
  beforeEach(() => {
    $boardSlug.set("");
    $introDismissed.set(true);
    writes = [];
    restore = __setKanbanRestForTests(async <T,>(path: string, opts?: { body?: unknown; method?: string }) => {
      // 写操作之后 400 毫秒的调度器推动（/dispatch）不算在内。
      if (opts?.method && opts.method !== "GET" && !path.startsWith("/dispatch")) {
        writes.push({ body: opts.body, method: opts.method, path });
        if (path.startsWith("/tasks/bulk")) {
          const ids = (opts.body as { ids: string[] }).ids;
          return { results: ids.map((id) => ({ id, ok: true })) } as T;
        }
        return {} as T;
      }
      if (path === "/boards") return { boards: [{ slug: "default", name: "默认看板", total: 3 }], current: "default" } as T;
      if (path.startsWith("/board")) return BOARD as T;
      if (path === "/orchestration")
        return { orchestrator_profile: "", default_assignee: "", auto_decompose: false, resolved_orchestrator_profile: "default", resolved_default_assignee: "default" } as T;
      if (path.startsWith("/tasks/t_done1/log")) return { exists: false, size_bytes: 0, content: "", truncated: false } as T;
      if (path.startsWith("/tasks/t_done1"))
        return {
          task: { ...BOARD.columns[3].tasks[0], body: "**正文**", result: "完成了" },
          comments: [{ id: 1, author: "enzo", body: "看一下", created_at: 1 }],
          events: [],
          links: { parents: [], children: [] },
          runs: [],
          attachments: [],
        } as T;
      if (path === "/profiles") return { profiles: [{ name: "default", is_default: true, description: "", description_auto: false }] } as T;
      return {} as T;
    });
  });
  afterEach(() => {
    restore();
    cleanup();
  });

  function renderPage() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <ConfirmProvider>
            <KanbanBoardPage />
          </ConfirmProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  }

  it("按列显示卡片，空列收成竖条，点卡片打开详情", async () => {
    renderPage();
    const ready = await screen.findByRole("region", { name: "就绪（1）" });
    expect(within(ready).getByRole("button", { name: "整理周报" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "展开 待整理" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "看板：默认看板" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "上线公告" }));
    const drawer = await screen.findByTestId("kanban-task-drawer");
    await waitFor(() => expect(within(drawer).getByText("完成了")).toBeTruthy());
    expect(within(drawer).getByText("看一下")).toBeTruthy();
  });

  it("搜索没命中时显示空态", async () => {
    renderPage();
    await screen.findByRole("region", { name: "就绪（1）" });
    fireEvent.change(screen.getByRole("textbox", { name: "筛选卡片…" }), { target: { value: "不存在的卡片" } });
    expect(await screen.findByText("没有符合筛选条件的任务")).toBeTruthy();
  });

  it("已有结果的卡移到完成：不弹说明框，PATCH 带上原结果", async () => {
    renderPage();
    const ready = await screen.findByRole("region", { name: "就绪（1）" });
    fireEvent.contextMenu(within(ready).getByRole("button", { name: "整理周报" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "移动到 完成" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect($completionRequest.get()).toBeNull();
    expect(writes[0]).toEqual({
      method: "PATCH",
      path: "/tasks/t_ready1?board=default",
      body: { result: "周报初稿已交付", status: "done" },
    });
  });

  it("没有结果的卡移到完成：先问一句，用这句当结果", async () => {
    renderPage();
    const running = await screen.findByRole("region", { name: "运行中（1）" });
    fireEvent.contextMenu(within(running).getByRole("button", { name: "翻译文档" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "移动到 完成" }));
    const note = await screen.findByRole("textbox", { name: "完成说明" });
    fireEvent.change(note, { target: { value: "译稿已提交" } });
    fireEvent.click(screen.getByRole("button", { name: "标记完成" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toEqual({
      method: "PATCH",
      path: "/tasks/t_run1?board=default",
      body: { result: "译稿已提交", status: "done" },
    });
  });

  it("批量完成：有结果的保留原结果，只为缺结果的问一句", async () => {
    renderPage();
    const ready = await screen.findByRole("region", { name: "就绪（1）" });
    const running = screen.getByRole("region", { name: "运行中（1）" });
    for (const card of [within(ready).getByRole("button", { name: "整理周报" }), within(running).getByRole("button", { name: "翻译文档" })]) {
      fireEvent.contextMenu(card);
      fireEvent.click(await screen.findByRole("menuitem", { name: /^选择/ }));
    }
    const bar = await screen.findByRole("toolbar", { name: "批量操作" });
    expect(within(bar).getByText("已选择 2 个")).toBeTruthy();
    fireEvent.click(within(bar).getByRole("button", { name: "移动到" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "完成" }));
    // 只有 1 张缺结果：标题按单张问。
    await waitFor(() => expect($completionRequest.get()?.count).toBe(1));
    fireEvent.change(await screen.findByRole("textbox", { name: "完成说明" }), { target: { value: "一起收尾" } });
    fireEvent.click(screen.getByRole("button", { name: "标记完成" }));
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes).toEqual(
      expect.arrayContaining([
        { method: "PATCH", path: "/tasks/t_ready1?board=default", body: { result: "周报初稿已交付", status: "done" } },
        { method: "POST", path: "/tasks/bulk?board=default", body: { ids: ["t_run1"], result: "一起收尾", status: "done" } },
      ]),
    );
  });

  it("新建任务里的下拉框都是共享 Select：和输入框同一套方框，值照旧", async () => {
    renderPage();
    await screen.findByRole("region", { name: "就绪（1）" });
    fireEvent.click(screen.getByRole("button", { name: "新建任务" }));
    const dialog = await screen.findByRole("dialog");
    const title = within(dialog).getAllByRole("textbox")[0];
    const boxClass = title.className.split(/\s+/)[0];
    expect(boxClass).toBeTruthy();
    const selects = within(dialog).getAllByRole("combobox");
    // 工作区、负责人、思考深度（没有可选父任务时不显示“父任务”）。
    expect(selects.length).toBeGreaterThanOrEqual(3);
    for (const select of selects) {
      expect(select.tagName).toBe("SELECT");
      expect(select.classList.contains(boxClass)).toBe(true);
      expect(select.parentElement?.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    }
    const effort = within(dialog).getByRole("combobox", { name: "思考深度" });
    fireEvent.change(effort, { target: { value: "high" } });
    expect((effort as HTMLSelectElement).value).toBe("high");
  });

  it("指针拖动卡片换列：不用 HTML5 拖放，松开后 PATCH 新状态，紧跟的点击不开详情", async () => {
    renderPage();
    const ready = await screen.findByRole("region", { name: "就绪（1）" });
    const card = within(ready).getByRole("button", { name: "整理周报" });
    // Windows 上 Tauri 的拖放处理会吞掉页面内的 HTML5 拖动，卡片不能再靠 draggable。
    expect(card.getAttribute("draggable")).toBeNull();
    const triage = screen.getByRole("button", { name: "展开 待整理" });
    const original = document.elementFromPoint;
    document.elementFromPoint = () => triage;
    try {
      fireEvent.pointerDown(card, { button: 0, isPrimary: true, pointerId: 7, clientX: 10, clientY: 10 });
      // 没过阈值不算拖动。
      fireEvent.pointerMove(window, { pointerId: 7, clientX: 12, clientY: 10 });
      expect(card.getAttribute("data-dragging")).toBeNull();
      fireEvent.pointerMove(window, { pointerId: 7, clientX: 60, clientY: 10 });
      expect(card.getAttribute("data-dragging")).toBe("true");
      expect(triage.getAttribute("data-over")).toBe("true");
      fireEvent.pointerUp(window, { pointerId: 7, clientX: 60, clientY: 10 });
      expect(card.getAttribute("data-dragging")).toBeNull();
      expect(triage.getAttribute("data-over")).toBeNull();
      fireEvent.click(card);
    } finally {
      document.elementFromPoint = original;
    }
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toEqual({ method: "PATCH", path: "/tasks/t_ready1?board=default", body: { status: "triage" } });
    expect(screen.queryByTestId("kanban-task-drawer")).toBeNull();
  });

  it("拖动中按 Esc 取消，不改状态", async () => {
    renderPage();
    const ready = await screen.findByRole("region", { name: "就绪（1）" });
    const card = within(ready).getByRole("button", { name: "整理周报" });
    const triage = screen.getByRole("button", { name: "展开 待整理" });
    const original = document.elementFromPoint;
    document.elementFromPoint = () => triage;
    try {
      fireEvent.pointerDown(card, { button: 0, isPrimary: true, pointerId: 8, clientX: 10, clientY: 10 });
      fireEvent.pointerMove(window, { pointerId: 8, clientX: 60, clientY: 10 });
      fireEvent.keyDown(window, { key: "Escape" });
      fireEvent.pointerUp(window, { pointerId: 8, clientX: 60, clientY: 10 });
    } finally {
      document.elementFromPoint = original;
    }
    expect(card.getAttribute("data-dragging")).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(writes).toHaveLength(0);
  });

  it.each([
    ["cn.4 回 500", "HTTP 500: Internal Server Error", 3],
    [
      "cn.5 回 409",
      `HTTP 409: {"detail":"board 'team' was not removed and nothing was lost: its folder could not be moved (Access is denied)."}`,
      1,
    ],
  ])("删看板：有任务在跑先提醒；%s 时用中文说清楚看板和任务都还在，选择不变", async (_kernel, failure, attempts) => {
    restore();
    let deletes = 0;
    restore = __setKanbanRestForTests(async <T,>(path: string, opts?: { method?: string }) => {
      if (path === "/boards/team" && opts?.method === "DELETE") {
        deletes += 1;
        throw new Error(failure);
      }
      if (path === "/boards")
        return {
          boards: [
            { slug: "default", name: "默认看板", total: 3 },
            { slug: "team", name: "团队", total: 3 },
          ],
          current: "default",
        } as T;
      if (path.startsWith("/board")) return BOARD as T;
      if (path === "/orchestration")
        return { orchestrator_profile: "", default_assignee: "", auto_decompose: false, resolved_orchestrator_profile: "default", resolved_default_assignee: "default" } as T;
      return {} as T;
    });
    $kanbanToasts.set([]);
    $boardSlug.set("team");
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "看板：团队" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/还有 1 个任务在运行/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "删除" }));
    await waitFor(() => expect($kanbanToasts.get().some((toast) => toast.kind === "error")).toBe(true), { timeout: 4_000 });
    const error = $kanbanToasts.get().find((toast) => toast.kind === "error");
    expect(error?.message).toContain("看板没有删除");
    expect(error?.message).toContain("看板和其中的任务都还在");
    expect(error?.message).not.toMatch(/[A-Za-z]/); // 不露出内核的英文原文
    expect(deletes).toBe(attempts);
    expect($boardSlug.get()).toBe("team");
  }, 10_000);

  it("单条删除任务：走 useConfirm 二次确认，取消不发请求，确认中防连点，失败提示且保留选中态", async () => {
    restore();
    let deleteCalls = 0;
    let rejectDelete!: (err: Error) => void;
    let failNext = true;
    restore = __setKanbanRestForTests(async <T,>(path: string, opts?: { body?: unknown; method?: string }) => {
      if (opts?.method === "DELETE" && path === "/tasks/t_ready1?board=default") {
        deleteCalls += 1;
        if (failNext) {
          return new Promise<T>((_resolve, reject) => {
            rejectDelete = reject;
          });
        }
        return {} as T;
      }
      if (path === "/boards") return { boards: [{ slug: "default", name: "默认看板", total: 3 }], current: "default" } as T;
      if (path.startsWith("/board")) return BOARD as T;
      if (path === "/orchestration")
        return { orchestrator_profile: "", default_assignee: "", auto_decompose: false, resolved_orchestrator_profile: "default", resolved_default_assignee: "default" } as T;
      if (path === "/profiles") return { profiles: [{ name: "default", is_default: true, description: "", description_auto: false }] } as T;
      return {} as T;
    });
    $kanbanToasts.set([]);

    renderPage();
    const ready = await screen.findByRole("region", { name: "就绪（1）" });
    const card = within(ready).getByRole("button", { name: "整理周报" });

    // 先选中该卡片，验证删除取消和失败都不丢选中态。
    fireEvent.contextMenu(card);
    fireEvent.click(await screen.findByRole("menuitem", { name: /^选择/ }));
    expect(await screen.findByRole("toolbar", { name: "批量操作" })).toBeTruthy();

    // 1. 右键删除 -> 弹确认框（含任务标题与不可撤销提示）-> 点取消不发 DELETE。
    fireEvent.contextMenu(card);
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }));
    const dialog1 = await screen.findByRole("dialog");
    expect(dialog1.textContent).toContain("整理周报");
    expect(dialog1.textContent).toContain("不可撤销");
    fireEvent.click(within(dialog1).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(deleteCalls).toBe(0);
    expect(card.getAttribute("data-selected")).toBe("true");

    // 2. 再次删除 -> 点确认 -> pending 期间右键菜单删除项禁用（防连点）-> 失败后报红并保留选中态。
    fireEvent.contextMenu(card);
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }));
    const dialog2 = await screen.findByRole("dialog");
    fireEvent.click(within(dialog2).getByRole("button", { name: /确认删除|删除/ }));
    await waitFor(() => expect(deleteCalls).toBe(1));

    fireEvent.contextMenu(card);
    const pendingItem = await screen.findByRole("menuitem", { name: /删除/ });
    expect((pendingItem as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(pendingItem);
    expect(deleteCalls).toBe(1);

    rejectDelete(new Error("HTTP 500: 删除任务失败"));
    await waitFor(() => expect($kanbanToasts.get().some((t) => t.kind === "error")).toBe(true));
    expect(card.getAttribute("data-selected")).toBe("true");
    expect(screen.getByRole("toolbar", { name: "批量操作" })).toBeTruthy();
  });

  it("多选批量删除任务：走 useConfirm 二次确认，取消不发请求，失败保留未删选中态", async () => {
    restore();
    const deletedPaths: string[] = [];
    let resolveFirst!: () => void;
    let rejectSecond!: (err: Error) => void;
    restore = __setKanbanRestForTests(async <T,>(path: string, opts?: { body?: unknown; method?: string }) => {
      if (opts?.method === "DELETE" && path.startsWith("/tasks/")) {
        deletedPaths.push(path);
        if (path === "/tasks/t_ready1?board=default") {
          return new Promise<T>((resolve) => {
            resolveFirst = () => resolve({} as T);
          });
        }
        return new Promise<T>((_resolve, reject) => {
          rejectSecond = reject;
        });
      }
      if (path === "/boards") return { boards: [{ slug: "default", name: "默认看板", total: 3 }], current: "default" } as T;
      if (path.startsWith("/board")) return BOARD as T;
      if (path === "/orchestration")
        return { orchestrator_profile: "", default_assignee: "", auto_decompose: false, resolved_orchestrator_profile: "default", resolved_default_assignee: "default" } as T;
      if (path === "/profiles") return { profiles: [{ name: "default", is_default: true, description: "", description_auto: false }] } as T;
      return {} as T;
    });
    $kanbanToasts.set([]);

    renderPage();
    const ready = await screen.findByRole("region", { name: "就绪（1）" });
    const running = screen.getByRole("region", { name: "运行中（1）" });
    for (const card of [
      within(ready).getByRole("button", { name: "整理周报" }),
      within(running).getByRole("button", { name: "翻译文档" }),
    ]) {
      fireEvent.contextMenu(card);
      fireEvent.click(await screen.findByRole("menuitem", { name: /^选择/ }));
    }

    const bar = await screen.findByRole("toolbar", { name: "批量操作" });
    const bulkDeleteBtn = within(bar).getByRole("button", { name: "删除" });

    // 1. 点删除 -> 弹确认框（含选中数量与不可撤销提示）-> 点取消不发请求、选中不变。
    fireEvent.click(bulkDeleteBtn);
    const dialog1 = await screen.findByRole("dialog");
    expect(dialog1.textContent).toContain("2");
    expect(dialog1.textContent).toContain("不可撤销");
    fireEvent.click(within(dialog1).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(deletedPaths).toHaveLength(0);
    expect(within(bar).getByText("已选择 2 个")).toBeTruthy();

    // 2. 点删除 -> 确认 -> pending 期间按钮禁用 -> 部分失败后提示且保留失败项选中态。
    fireEvent.click(within(bar).getByRole("button", { name: "删除" }));
    const dialog2 = await screen.findByRole("dialog");
    fireEvent.click(within(dialog2).getByRole("button", { name: /确认删除|删除/ }));
    await waitFor(() => expect(deletedPaths).toHaveLength(2));
    const pendingBtn = within(bar).getByRole("button", { name: /删除/ }) as HTMLButtonElement;
    expect(pendingBtn.disabled).toBe(true);

    resolveFirst();
    rejectSecond(new Error("任务运行中无法删除"));
    await waitFor(() =>
      expect($kanbanToasts.get().some((t) => t.message.includes("2 个中有 1 个失败"))).toBe(true),
    );
    await waitFor(() => expect(within(bar).getByText("已选择 1 个")).toBeTruthy());
  });

  it("P0/P2：隐式默认板删除显式携带 ?board=default，切板取消删除，Esc 关弹窗不清空选中，单删挂起锁住批量删且不误称删除附件", async () => {
    restore();
    const deletedPaths: string[] = [];
    let resolveSingle!: () => void;
    restore = __setKanbanRestForTests(async <T,>(path: string, opts?: { body?: unknown; method?: string }) => {
      if (opts?.method === "DELETE" && path.startsWith("/tasks/")) {
        deletedPaths.push(path);
        return new Promise<T>((resolve) => {
          resolveSingle = () => resolve({} as T);
        });
      }
      if (path === "/boards")
        return {
          boards: [
            { slug: "default", name: "默认看板", total: 3 },
            { slug: "copy", name: "副本看板", total: 3 },
          ],
          current: "default",
        } as T;
      if (path.startsWith("/board")) return BOARD as T;
      if (path === "/orchestration")
        return { orchestrator_profile: "", default_assignee: "", auto_decompose: false, resolved_orchestrator_profile: "default", resolved_default_assignee: "default" } as T;
      if (path === "/profiles") return { profiles: [{ name: "default", is_default: true, description: "", description_auto: false }] } as T;
      return {} as T;
    });
    $kanbanToasts.set([]);
    $boardSlug.set("");

    renderPage();
    const ready = await screen.findByRole("region", { name: "就绪（1）" });
    const card = within(ready).getByRole("button", { name: "整理周报" });

    // 选中卡片，确认批量删除弹窗按 Esc 只关弹窗不清空选中，且不误称删除附件。
    fireEvent.contextMenu(card);
    fireEvent.click(await screen.findByRole("menuitem", { name: /^选择/ }));
    const bar = await screen.findByRole("toolbar", { name: "批量操作" });
    fireEvent.click(within(bar).getByRole("button", { name: "删除" }));
    const bulkDialog = await screen.findByRole("dialog");
    expect(bulkDialog.textContent).not.toContain("附件");
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.click(within(bulkDialog).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("toolbar", { name: "批量操作" })).toBeTruthy();

    // 确认框打开期间本地切到 copy 看板 -> 点确认后必须取消，不发任何 DELETE。
    fireEvent.contextMenu(card);
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }));
    const switchDialog = await screen.findByRole("dialog");
    expect(switchDialog.textContent).not.toContain("附件");
    $boardSlug.set("copy");
    fireEvent.click(within(switchDialog).getByRole("button", { name: /确认删除/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(deletedPaths).toHaveLength(0);

    // 回到隐式默认板（$boardSlug = ""）-> 重新选中后，单条删除必须显式带 ?board=default，且挂起期间批量删除按钮同步锁定。
    $boardSlug.set("");
    const cardAgain = within(await screen.findByRole("region", { name: "就绪（1）" })).getByRole("button", { name: "整理周报" });
    fireEvent.contextMenu(cardAgain);
    fireEvent.click(await screen.findByRole("menuitem", { name: /^选择/ }));
    await screen.findByRole("toolbar", { name: "批量操作" });
    fireEvent.contextMenu(cardAgain);
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }));
    const explicitDialog = await screen.findByRole("dialog");
    fireEvent.click(within(explicitDialog).getByRole("button", { name: /确认删除/ }));
    await waitFor(() => expect(deletedPaths).toEqual(["/tasks/t_ready1?board=default"]));

    // 同一 (default, t_ready1) 仍在删除中，批量操作条删除按钮应被同步锁禁用，不能重复发起 DELETE。
    const bulkDeleteBtn = within(screen.getByRole("toolbar", { name: "批量操作" })).getByRole("button", { name: /删除/ }) as HTMLButtonElement;
    expect(bulkDeleteBtn.disabled).toBe(true);
    fireEvent.click(bulkDeleteBtn);
    expect(deletedPaths).toEqual(["/tasks/t_ready1?board=default"]);

    resolveSingle();
  });

  it("P0-2：显式选中看板被删后又以同 slug 重导入，旧单条/批量确认框失效不误删；路由卸载时旧确认也不发 DELETE", async () => {
    restore();
    const deletedPaths: string[] = [];
    restore = __setKanbanRestForTests(async <T,>(path: string, opts?: { body?: unknown; method?: string }) => {
      if (opts?.method === "DELETE" && path.startsWith("/tasks/")) {
        deletedPaths.push(path);
        return {} as T;
      }
      if (path === "/boards")
        return {
          boards: [
            { slug: "default", name: "默认看板", total: 3 },
            { slug: "team", name: "团队看板", total: 3 },
          ],
          current: "default",
        } as T;
      if (path.startsWith("/board")) return BOARD as T;
      if (path === "/orchestration")
        return { orchestrator_profile: "", default_assignee: "", auto_decompose: false, resolved_orchestrator_profile: "default", resolved_default_assignee: "default" } as T;
      if (path === "/profiles") return { profiles: [{ name: "default", is_default: true, description: "", description_auto: false }] } as T;
      return {} as T;
    });
    $kanbanToasts.set([]);
    $boardSlug.set("team");

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const renderWithShell = (showBoard: boolean) => (
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <ConfirmProvider>
            {showBoard ? <KanbanBoardPage /> : <div data-testid="other-route">其他页面</div>}
          </ConfirmProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );

    const { rerender } = render(renderWithShell(true));
    const card = within(await screen.findByRole("region", { name: "就绪（1）" })).getByRole("button", { name: "整理周报" });

    // 1. 打开单条删除确认框 -> team 从 /boards 消失后又被同 slug 重导入 -> 点确认必须中止！
    fireEvent.contextMenu(card);
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }));
    const dlg1 = await screen.findByRole("dialog");

    await act(async () => {
      client.setQueryData(boardsKey("local"), { boards: [{ slug: "default", name: "默认看板", total: 3 }], current: "default" });
    });
    await act(async () => {
      client.setQueryData(boardsKey("local"), {
        boards: [
          { slug: "default", name: "默认看板", total: 3 },
          { slug: "team", name: "重导入团队看板", total: 3 },
        ],
        current: "default",
      });
    });

    fireEvent.click(within(dlg1).getByRole("button", { name: /确认删除/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(deletedPaths).toHaveLength(0);

    // 2. 打开批量删除确认框 -> team 从 /boards 消失又重导入 -> 点确认必须中止！
    const card2 = within(await screen.findByRole("region", { name: "就绪（1）" })).getByRole("button", { name: "整理周报" });
    fireEvent.contextMenu(card2);
    fireEvent.click(await screen.findByRole("menuitem", { name: /^选择/ }));
    const bar = await screen.findByRole("toolbar", { name: "批量操作" });
    fireEvent.click(within(bar).getByRole("button", { name: "删除" }));
    const dlg2 = await screen.findByRole("dialog");

    await act(async () => {
      client.setQueryData(boardsKey("local"), { boards: [{ slug: "default", name: "默认看板", total: 3 }], current: "default" });
    });
    await act(async () => {
      client.setQueryData(boardsKey("local"), {
        boards: [
          { slug: "default", name: "默认看板", total: 3 },
          { slug: "team", name: "再次重导入", total: 3 },
        ],
        current: "default",
      });
    });

    fireEvent.click(within(dlg2).getByRole("button", { name: /确认删除/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(deletedPaths).toHaveLength(0);

    // 3. 打开卡片删除确认框 -> 路由切走卸载 KanbanBoardPage -> 点确认绝不发 DELETE！
    const card3 = within(await screen.findByRole("region", { name: "就绪（1）" })).getByRole("button", { name: "整理周报" });
    fireEvent.contextMenu(card3);
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }));
    const dlg3 = await screen.findByRole("dialog");
    rerender(renderWithShell(false));
    expect(screen.getByTestId("other-route")).toBeTruthy();

    fireEvent.click(within(dlg3).getByRole("button", { name: /确认删除/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(deletedPaths).toHaveLength(0);
  });

  it("R4 P0 / P1-2：看板移除后同 slug 重导入会驱逐旧 board/task/log 缓存、等待新快照才允许新确认，并抑制旧看板挂起写操作触发的延迟 /dispatch", async () => {
    restore();
    let generation: "B" | "C" = "B";
    let holdReplacementBoard = false;
    let resolveReplacementBoard: (() => void) | null = null;
    let resolveDelayedPatch!: () => void;
    const deletedPaths: string[] = [];
    const dispatchPaths: string[] = [];
    const taskReads: string[] = [];

    const makeBoard = (title: string): KanbanBoard => ({
      columns: [
        { name: "triage", tasks: [] },
        { name: "ready", tasks: [{ id: "t_same", title, status: "ready", assignee: "writer" }] },
        { name: "running", tasks: [] },
        { name: "done", tasks: [] },
      ],
      tenants: [],
      assignees: ["writer"],
      latest_event_id: generation === "B" ? 10 : 1,
      now: 0,
    });

    restore = __setKanbanRestForTests(async <T,>(path: string, opts?: { body?: unknown; method?: string }) => {
      if (opts?.method === "DELETE" && path.startsWith("/tasks/")) {
        deletedPaths.push(path);
        return {} as T;
      }
      if (opts?.method === "POST" && path.startsWith("/dispatch")) {
        dispatchPaths.push(path);
        return {} as T;
      }
      if (opts?.method === "PATCH" && path.startsWith("/tasks/")) {
        return new Promise<T>((resolve) => {
          resolveDelayedPatch = () => resolve({} as T);
        });
      }
      if (path === "/boards") {
        return {
          boards: [
            { slug: "default", name: "默认看板", total: 1 },
            { slug: "copy", name: generation === "B" ? "副本 B" : "重导入 C", total: 1 },
          ],
          current: "default",
        } as T;
      }
      if (path.startsWith("/board")) {
        if (generation === "C" && holdReplacementBoard) {
          await new Promise<void>((resolve) => {
            resolveReplacementBoard = resolve;
          });
        }
        return makeBoard(generation === "B" ? "Copy B" : "Replacement C") as T;
      }
      if (path.startsWith("/tasks/t_same/log")) return { exists: false, size_bytes: 0, content: "", truncated: false } as T;
      if (path.startsWith("/tasks/t_same")) {
        taskReads.push(`${generation}:${path}`);
        return {
          task: {
            id: "t_same",
            title: generation === "B" ? "Copy B" : "Replacement C",
            body: generation === "B" ? "旧正文 B" : "新正文 C",
            status: "ready",
            assignee: "writer",
          },
          comments: [],
          events: [],
          runs: [],
          links: { parents: [], children: [] },
          link_tasks: [],
        } as T;
      }
      if (path === "/orchestration")
        return { orchestrator_profile: "", default_assignee: "", auto_decompose: false, resolved_orchestrator_profile: "default", resolved_default_assignee: "default" } as T;
      if (path === "/profiles") return { profiles: [{ name: "default", is_default: true, description: "", description_auto: false }] } as T;
      return {} as T;
    });

    $kanbanToasts.set([]);
    $boardSlug.set("copy");

    // 模拟真实 30s 缓存窗口，验证不会命中前代残留缓存。
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <ConfirmProvider>
            <KanbanBoardPage />
          </ConfirmProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    // 1. 先加载 Copy B，打开再关掉抽屉以预热 board/task/log 缓存，并发起一笔挂起的描述 PATCH。
    const cardB = within(await screen.findByRole("region", { name: "就绪（1）" })).getByRole("button", { name: "Copy B" });
    fireEvent.click(cardB);
    expect(await screen.findByRole("heading", { name: "Copy B" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "编辑描述" }));
    fireEvent.change(screen.getByRole("textbox", { name: "描述" }), { target: { value: "挂起修改 B" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(resolveDelayedPatch).toBeTypeOf("function"));
    fireEvent.click(screen.getByRole("button", { name: "关闭" }));
    await waitFor(() => expect(screen.queryByTestId("kanban-task-drawer")).toBeNull());

    expect(client.getQueryData(boardKey("local", "copy", false))).toBeTruthy();
    expect(client.getQueryData(taskKey("local", "copy", "t_same"))).toBeTruthy();
    expect(client.getQueryData(logKey("local", "copy", "t_same"))).toBeTruthy();

    // 2. 第二客户端硬删 copy -> /boards 观察到仅剩 default -> 同 slug 重导入为 Replacement C（先挂起新板读取）。
    generation = "C";
    holdReplacementBoard = true;
    await act(async () => {
      client.setQueryData(boardsKey("local"), { boards: [{ slug: "default", name: "默认看板", total: 1 }], current: "default" });
    });

    // 看板消失时，旧 board/task/log 缓存必须立即被驱逐。
    expect(client.getQueryData(boardKey("local", "copy", false))).toBeUndefined();
    expect(client.getQueryData(taskKey("local", "copy", "t_same"))).toBeUndefined();
    expect(client.getQueryData(logKey("local", "copy", "t_same"))).toBeUndefined();

    await act(async () => {
      client.setQueryData(boardsKey("local"), {
        boards: [
          { slug: "default", name: "默认看板", total: 1 },
          { slug: "copy", name: "重导入 C", total: 1 },
        ],
        current: "default",
      });
    });

    // 新快照仍在加载中：绝不能展示残留 Copy B 卡片让用户发起新的删除确认！
    expect(screen.queryByRole("button", { name: "Copy B" })).toBeNull();

    // P1-2：释放旧看板 B 的挂起 PATCH 响应并等待超过 400ms，绝不能向重导入的 copy（或无 ?board= 兜底）发送延迟 /dispatch！
    await act(async () => {
      resolveDelayedPatch();
      await new Promise((r) => setTimeout(r, 480));
    });
    expect(dispatchPaths.filter((p) => p === "/dispatch" || p.includes("board=copy"))).toEqual([]);

    // 3. 放行 Replacement C 的新板快照：界面必须展示 Replacement C，打开抽屉也必须重拉 C 而非旧缓存 B。
    await waitFor(() => expect(resolveReplacementBoard).toBeTypeOf("function"));
    await act(async () => {
      resolveReplacementBoard!();
    });
    const cardC = within(await screen.findByRole("region", { name: "就绪（1）" })).getByRole("button", { name: "Replacement C" });
    expect(screen.queryByRole("button", { name: "Copy B" })).toBeNull();

    fireEvent.click(cardC);
    expect(await screen.findByRole("heading", { name: "Replacement C" })).toBeTruthy();
    expect(taskReads).toContain("C:/tasks/t_same?board=copy");

    // 新的删除确认框必须明确标明 Replacement C（而非 Copy B）。
    fireEvent.click(screen.getByRole("button", { name: "任务操作" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }));
    const freshDlg = screen.getAllByRole("dialog").find((el) => el.getAttribute("data-testid") !== "kanban-task-drawer")!;
    expect(freshDlg.textContent).toContain("Replacement C");
    expect(freshDlg.textContent).not.toContain("Copy B");
    fireEvent.click(within(freshDlg).getByRole("button", { name: "取消" }));
    expect(deletedPaths).toEqual([]);
  });

  it("R4 显式 ?board=：隐式默认板上卡片 Move 与批量 Archive 均显式携带 ?board=default", async () => {
    renderPage();
    const ready = await screen.findByRole("region", { name: "就绪（1）" });
    const card = within(ready).getByRole("button", { name: "整理周报" });

    // 卡片右键移到分诊：显式携带 ?board=default
    fireEvent.contextMenu(card);
    fireEvent.click(await screen.findByRole("menuitem", { name: "移动到 待整理" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toEqual({ method: "PATCH", path: "/tasks/t_ready1?board=default", body: { status: "triage" } });

    // 选中卡片后批量归档：显式携带 ?board=default
    const movedCard = await screen.findByRole("button", { name: "整理周报" });
    fireEvent.contextMenu(movedCard);
    fireEvent.click(await screen.findByRole("menuitem", { name: /^选择/ }));
    const bar = await screen.findByRole("toolbar", { name: "批量操作" });
    fireEvent.click(within(bar).getByRole("button", { name: "归档" }));
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1]).toEqual({ method: "POST", path: "/tasks/bulk?board=default", body: { ids: ["t_ready1"], archive: true } });
  });

  it("R5 P0 / P2：延迟失败的 Move 绝不把旧板 Copy B 写回重导入的 Replacement C；延迟成功的旧 DELETE 不隐藏 C；确认期间任务标题变化则中止删除", async () => {
    restore();
    let generation: "B" | "C" = "B";
    let holdFollowupBoard = false;
    let rejectOldMove!: (err: Error) => void;
    let resolveOldDelete!: () => void;
    const deletedPaths: string[] = [];

    const makeBoard = (title: string): KanbanBoard => ({
      columns: [
        { name: "triage", tasks: [] },
        { name: "ready", tasks: [{ id: "t_same", title, status: "ready", assignee: "writer" }] },
        { name: "running", tasks: [] },
        { name: "done", tasks: [] },
      ],
      tenants: [],
      assignees: ["writer"],
      latest_event_id: generation === "B" ? 10 : 1,
      now: 0,
    });

    restore = __setKanbanRestForTests(async <T,>(path: string, opts?: { body?: unknown; method?: string }) => {
      if (opts?.method === "PATCH" && path.startsWith("/tasks/t_same")) {
        return new Promise<T>((_resolve, reject) => {
          rejectOldMove = reject;
        });
      }
      if (opts?.method === "DELETE" && path.startsWith("/tasks/t_same")) {
        deletedPaths.push(path);
        if (generation === "B") {
          return new Promise<T>((resolve) => {
            resolveOldDelete = () => resolve({} as T);
          });
        }
        return {} as T;
      }
      if (path === "/boards") {
        return {
          boards: [
            { slug: "default", name: "默认看板", total: 1 },
            { slug: "copy", name: generation === "B" ? "副本 B" : "重导入 C", total: 1 },
          ],
          current: "default",
        } as T;
      }
      if (path.startsWith("/board")) {
        if (holdFollowupBoard) return new Promise<T>(() => undefined);
        return makeBoard(generation === "B" ? "Copy B" : "Replacement C") as T;
      }
      if (path === "/orchestration")
        return { orchestrator_profile: "", default_assignee: "", auto_decompose: false, resolved_orchestrator_profile: "default", resolved_default_assignee: "default" } as T;
      if (path === "/profiles") return { profiles: [{ name: "default", is_default: true, description: "", description_auto: false }] } as T;
      return {} as T;
    });

    $kanbanToasts.set([]);
    $boardSlug.set("copy");
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <ConfirmProvider>
            <KanbanBoardPage />
          </ConfirmProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    // 1. 在 Copy B 上发起 Move（挂起 404 失败）与一笔确认后的 DELETE（挂起 200 成功）。
    const cardB = within(await screen.findByRole("region", { name: "就绪（1）" })).getByRole("button", { name: "Copy B" });
    fireEvent.contextMenu(cardB);
    fireEvent.click(await screen.findByRole("menuitem", { name: "移动到 待整理" }));
    await waitFor(() => expect(rejectOldMove).toBeTypeOf("function"));

    const movedCardB = await screen.findByRole("button", { name: "Copy B" });
    fireEvent.contextMenu(movedCardB);
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }));
    const delDlgB = await screen.findByRole("dialog");
    fireEvent.click(within(delDlgB).getByRole("button", { name: /确认删除/ }));
    await waitFor(() => expect(resolveOldDelete).toBeTypeOf("function"));
    expect(deletedPaths).toEqual(["/tasks/t_same?board=copy"]);

    // 2. 移除 copy -> 同 slug 重导入为 Replacement C -> 等待 C 显示在看板上。
    generation = "C";
    await act(async () => {
      client.setQueryData(boardsKey("local"), { boards: [{ slug: "default", name: "默认看板", total: 1 }], current: "default" });
    });
    await act(async () => {
      client.setQueryData(boardsKey("local"), {
        boards: [
          { slug: "default", name: "默认看板", total: 1 },
          { slug: "copy", name: "重导入 C", total: 1 },
        ],
        current: "default",
      });
    });
    expect(await screen.findByRole("button", { name: "Replacement C" })).toBeTruthy();

    // 挂起后续后台重拉，确保真正测到 onError 回滚 / onSuccess 剔除是否污染了 Replacement C 缓存。
    holdFollowupBoard = true;

    // 3. P0：放行旧板 Move 的 404 失败，绝不能把 Copy B 写回 Replacement C 缓存！
    await act(async () => {
      rejectOldMove(new Error("HTTP 404: board 'copy' does not exist"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByRole("button", { name: "Replacement C" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Copy B" })).toBeNull();

    // 4. P2：放行旧板 DELETE 的 200 成功，绝不能把 Replacement C 从前端缓存隐藏！
    await act(async () => {
      resolveOldDelete();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByRole("button", { name: "Replacement C" })).toBeTruthy();
    holdFollowupBoard = false;

    // 5. 二次身份核对：打开确认框显示 Replacement C，期间缓存内该任务标题变为 Replacement C2，点确认必须中止删除。
    fireEvent.contextMenu(screen.getByRole("button", { name: "Replacement C" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }));
    const delDlgC = await screen.findByRole("dialog");
    expect(delDlgC.textContent).toContain("Replacement C");
    await act(async () => {
      client.setQueryData(boardKey("local", "copy", false), makeBoard("Replacement C2"));
    });
    fireEvent.click(within(delDlgC).getByRole("button", { name: /确认删除/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(deletedPaths).toEqual(["/tasks/t_same?board=copy"]);
  });

  it("R5 P1：NewTaskDialog 打开时绑定看板归属，切板或移除重导入时自动关闭并清空草稿，不向新板建任务", async () => {
    restore();
    const created: Array<{ path: string; body?: unknown }> = [];
    restore = __setKanbanRestForTests(async <T,>(path: string, opts?: { body?: unknown; method?: string }) => {
      if (opts?.method === "POST" && path.startsWith("/tasks")) {
        created.push({ path, body: opts.body });
        return { task: { id: "t_new", title: "new", status: "triage" } } as T;
      }
      if (path === "/boards") {
        return {
          boards: [
            { slug: "default", name: "默认看板", total: 1 },
            { slug: "copy", name: "副本看板", total: 1 },
          ],
          current: "default",
        } as T;
      }
      if (path.startsWith("/board")) return BOARD as T;
      if (path === "/orchestration")
        return { orchestrator_profile: "", default_assignee: "", auto_decompose: false, resolved_orchestrator_profile: "default", resolved_default_assignee: "default" } as T;
      if (path === "/profiles") return { profiles: [{ name: "default", is_default: true, description: "", description_auto: false }] } as T;
      return {} as T;
    });

    $kanbanToasts.set([]);
    $boardSlug.set("");
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <ConfirmProvider>
            <KanbanBoardPage />
          </ConfirmProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await screen.findByRole("region", { name: "就绪（1）" });
    fireEvent.click(screen.getByRole("button", { name: "新建任务" }));
    const titleInput = (await screen.findByRole("textbox", { name: "标题" })) as HTMLInputElement;
    fireEvent.change(titleInput, { target: { value: "默认板草稿" } });
    expect(titleInput.value).toBe("默认板草稿");

    // 内核切换默认活跃看板到 copy -> 新建任务弹窗必须关闭，草稿不得发往 copy。
    await act(async () => {
      client.setQueryData(boardsKey("local"), {
        boards: [
          { slug: "default", name: "默认看板", total: 1 },
          { slug: "copy", name: "副本看板", total: 1 },
        ],
        current: "copy",
      });
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(created).toEqual([]);

    // 显式选择 copy 后打开新建弹窗 -> copy 消失又重导入 -> 弹窗同样自动关闭且草稿清空。
    $boardSlug.set("copy");
    await screen.findByRole("region", { name: "就绪（1）" });
    fireEvent.click(screen.getByRole("button", { name: "新建任务" }));
    const titleInput2 = (await screen.findByRole("textbox", { name: "标题" })) as HTMLInputElement;
    expect(titleInput2.value).toBe("");
    fireEvent.change(titleInput2, { target: { value: "旧 copy 草稿" } });

    await act(async () => {
      client.setQueryData(boardsKey("local"), { boards: [{ slug: "default", name: "默认看板", total: 1 }], current: "default" });
    });
    await act(async () => {
      client.setQueryData(boardsKey("local"), {
        boards: [
          { slug: "default", name: "默认看板", total: 1 },
          { slug: "copy", name: "重导入副本", total: 1 },
        ],
        current: "default",
      });
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(created).toEqual([]);
  });

  it("R6 P0：无 /boards 中间缺失帧的原地重导入（同 slug/ID/created_at）时，单条与批量删除前即时校验权威看板，冲突即中止 DELETE 并刷新为 C", async () => {
    restore();
    let serverTitle = "Copy B";
    const deletedPaths: string[] = [];

    const makeBoard = (title: string): KanbanBoard => ({
      columns: [
        { name: "triage", tasks: [] },
        { name: "ready", tasks: [{ id: "t_same", title, status: "ready", assignee: "writer", created_at: 1_700_000_000 }] },
        { name: "running", tasks: [] },
        { name: "done", tasks: [] },
      ],
      tenants: [],
      assignees: ["writer"],
      latest_event_id: 1,
      now: 0,
    });

    restore = __setKanbanRestForTests(async <T,>(path: string, opts?: { body?: unknown; method?: string }) => {
      if (opts?.method === "DELETE" && path.startsWith("/tasks/")) {
        deletedPaths.push(path);
        return {} as T;
      }
      if (path === "/boards") {
        return {
          boards: [
            { slug: "default", name: "默认看板", total: 1 },
            { slug: "copy", name: "副本看板", total: 1 },
          ],
          current: "default",
        } as T;
      }
      if (path.startsWith("/board")) return makeBoard(serverTitle) as T;
      if (path === "/orchestration")
        return { orchestrator_profile: "", default_assignee: "", auto_decompose: false, resolved_orchestrator_profile: "default", resolved_default_assignee: "default" } as T;
      if (path === "/profiles") return { profiles: [{ name: "default", is_default: true, description: "", description_auto: false }] } as T;
      return {} as T;
    });

    $kanbanToasts.set([]);
    $boardSlug.set("copy");
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <ConfirmProvider>
            <KanbanBoardPage />
          </ConfirmProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const cardB = within(await screen.findByRole("region", { name: "就绪（1）" })).getByRole("button", { name: "Copy B" });

    // 第二客户端原地替换 copy 为 Replacement C（同 slug、同 ID、同 created_at），前端 /boards 未见过缺失帧！
    serverTitle = "Replacement C";

    // 1. 卡片右键删除：弹窗读到旧缓存 Copy B -> 点确认后即时拉取权威 /board 发现已变为 Replacement C -> 必须中止 DELETE 并刷新 UI 为 C！
    fireEvent.contextMenu(cardB);
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }));
    const dlg1 = await screen.findByRole("dialog");
    expect(dlg1.textContent).toContain("Copy B");
    fireEvent.click(within(dlg1).getByRole("button", { name: /确认删除/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await screen.findByRole("button", { name: "Replacement C" });
    expect(deletedPaths).toEqual([]);

    // 2. 批量删除：选中 Replacement C，确认期间服务端原地替换为 Replacement D -> 点确认后即时校验必须中止 DELETE 并刷新 UI 为 D！
    fireEvent.contextMenu(screen.getByRole("button", { name: "Replacement C" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /^选择/ }));
    const bar = await screen.findByRole("toolbar", { name: "批量操作" });
    fireEvent.click(within(bar).getByRole("button", { name: "删除" }));
    const dlg2 = await screen.findByRole("dialog");
    serverTitle = "Replacement D";
    fireEvent.click(within(dlg2).getByRole("button", { name: /确认删除/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await screen.findByRole("button", { name: "Replacement D" });
    expect(deletedPaths).toEqual([]);
  });

  it("R6 P1：旧板新建任务后挂起的 invalidateQueries 刷新结束时，绝不关闭或清空新切看板上已打开的新建草稿", async () => {
    restore();
    let holdDefaultRefresh = false;
    let resolveDefaultRefresh: (() => void) | null = null;
    restore = __setKanbanRestForTests(async <T,>(path: string, opts?: { body?: unknown; method?: string }) => {
      if (opts?.method === "POST" && path.startsWith("/tasks")) {
        return { task: { id: "t_a", title: "Default A", status: "triage" } } as T;
      }
      if (path === "/boards") {
        return {
          boards: [
            { slug: "default", name: "默认看板", total: 1 },
            { slug: "copy", name: "副本看板", total: 1 },
          ],
          current: "default",
        } as T;
      }
      if (path.startsWith("/board")) {
        if (holdDefaultRefresh && path.includes("board=default")) {
          await new Promise<void>((resolve) => {
            resolveDefaultRefresh = resolve;
          });
        }
        return BOARD as T;
      }
      if (path === "/orchestration")
        return { orchestrator_profile: "", default_assignee: "", auto_decompose: false, resolved_orchestrator_profile: "default", resolved_default_assignee: "default" } as T;
      if (path === "/profiles") return { profiles: [{ name: "default", is_default: true, description: "", description_auto: false }] } as T;
      return {} as T;
    });

    $kanbanToasts.set([]);
    $boardSlug.set("");
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <ConfirmProvider>
            <KanbanBoardPage />
          </ConfirmProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await screen.findByRole("region", { name: "就绪（1）" });
    fireEvent.click(screen.getByRole("button", { name: "新建任务" }));
    fireEvent.change(await screen.findByRole("textbox", { name: "标题" }), { target: { value: "Default A" } });
    holdDefaultRefresh = true;
    fireEvent.click(screen.getByRole("button", { name: "创建任务" }));
    await waitFor(() => expect(resolveDefaultRefresh).toBeTypeOf("function"));

    // 切到 copy -> 旧弹窗重置关闭 -> 在 copy 打开新弹窗并输入草稿 B。
    await act(async () => {
      client.setQueryData(boardsKey("local"), {
        boards: [
          { slug: "default", name: "默认看板", total: 1 },
          { slug: "copy", name: "副本看板", total: 1 },
        ],
        current: "copy",
      });
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await screen.findByRole("region", { name: "就绪（1）" });
    fireEvent.click(screen.getByRole("button", { name: "新建任务" }));
    const copyInput = (await screen.findByRole("textbox", { name: "标题" })) as HTMLInputElement;
    fireEvent.change(copyInput, { target: { value: "Copy Draft B" } });

    // 放行旧板的挂起 board GET：绝不能关闭 copy 的新建弹窗或清空 Copy Draft B！
    await act(async () => {
      resolveDefaultRefresh!();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect((screen.getByRole("textbox", { name: "标题" }) as HTMLInputElement).value).toBe("Copy Draft B");
  });

  it("R6 P2：Core 409 拒绝 Move 时，即使后续重拉 GET 挂起，卡片也必须立即乐观回滚到原列", async () => {
    restore();
    let holdFollowupBoard = false;
    restore = __setKanbanRestForTests(async <T,>(path: string, opts?: { body?: unknown; method?: string }) => {
      if (opts?.method === "PATCH" && path.startsWith("/tasks/t_ready1")) {
        throw new Error("HTTP 409: parent task not done");
      }
      if (path === "/boards") {
        return { boards: [{ slug: "default", name: "默认看板", total: 3 }], current: "default" } as T;
      }
      if (path.startsWith("/board")) {
        if (holdFollowupBoard) return new Promise<T>(() => undefined);
        return BOARD as T;
      }
      if (path === "/orchestration")
        return { orchestrator_profile: "", default_assignee: "", auto_decompose: false, resolved_orchestrator_profile: "default", resolved_default_assignee: "default" } as T;
      if (path === "/profiles") return { profiles: [{ name: "default", is_default: true, description: "", description_auto: false }] } as T;
      return {} as T;
    });

    $kanbanToasts.set([]);
    $boardSlug.set("");
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <ConfirmProvider>
            <KanbanBoardPage />
          </ConfirmProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const readyRegion = await screen.findByRole("region", { name: "就绪（1）" });
    const card = within(readyRegion).getByRole("button", { name: "整理周报" });
    holdFollowupBoard = true;

    fireEvent.contextMenu(card);
    fireEvent.click(await screen.findByRole("menuitem", { name: "移动到 待整理" }));

    await waitFor(() => expect($kanbanToasts.get().at(-1)?.kind).toBe("error"));
    const restoredReady = screen.getByRole("region", { name: "就绪（1）" });
    expect(within(restoredReady).getByRole("button", { name: "整理周报" })).toBeTruthy();
  });

  it("R7 P0：挂起删除前校验 GET 期间若事件或兄弟 Move 将缓存更新为 C/改名，旧校验返回 B 必须中止单条与整批 DELETE 且不覆写新缓存", async () => {
    restore();
    let serverTitle = "Copy B";
    let holdVerifyRead = false;
    let releaseVerifyRead: (() => void) | null = null;
    const deletedPaths: string[] = [];

    const makeBoard = (title: string, sibStatus = "ready"): KanbanBoard => ({
      columns: [
        { name: "triage", tasks: sibStatus === "triage" ? [{ id: "t_sib", title: "Sibling", status: "triage", assignee: "writer", created_at: 1_700_000_001 }] : [] },
        {
          name: "ready",
          tasks: [
            { id: "t_same", title, status: "ready", assignee: "writer", created_at: 1_700_000_000 },
            ...(sibStatus === "ready" ? [{ id: "t_sib", title: "Sibling", status: "ready", assignee: "writer", created_at: 1_700_000_001 }] : []),
          ],
        },
        { name: "running", tasks: [] },
        { name: "done", tasks: [] },
      ],
      tenants: [],
      assignees: ["writer"],
      latest_event_id: 1,
      now: 0,
    });

    let sibStatus = "ready";
    restore = __setKanbanRestForTests(async <T,>(path: string, opts?: { body?: unknown; method?: string }) => {
      if (opts?.method === "DELETE" && path.startsWith("/tasks/")) {
        deletedPaths.push(path);
        return {} as T;
      }
      if (opts?.method === "PATCH" && path.startsWith("/tasks/t_sib")) {
        sibStatus = "triage";
        return {} as T;
      }
      if (opts?.method && opts.method !== "GET") return {} as T;
      if (path === "/boards") {
        return {
          boards: [
            { slug: "default", name: "默认看板", total: 2 },
            { slug: "copy", name: "副本看板", total: 2 },
          ],
          current: "default",
        } as T;
      }
      if (path.startsWith("/board")) {
        if (holdVerifyRead) {
          // 模拟 Core 在校验请求进入时已读出旧快照，但响应延迟返回。
          const staleSnapshot = makeBoard(serverTitle, sibStatus);
          holdVerifyRead = false;
          await new Promise<void>((resolve) => {
            releaseVerifyRead = resolve;
          });
          return staleSnapshot as T;
        }
        return makeBoard(serverTitle, sibStatus) as T;
      }
      if (path === "/orchestration")
        return { orchestrator_profile: "", default_assignee: "", auto_decompose: false, resolved_orchestrator_profile: "default", resolved_default_assignee: "default" } as T;
      if (path === "/profiles") return { profiles: [{ name: "default", is_default: true, description: "", description_auto: false }] } as T;
      return {} as T;
    });

    $kanbanToasts.set([]);
    $boardSlug.set("copy");
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <ConfirmProvider>
            <KanbanBoardPage />
          </ConfirmProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const cardB = within(await screen.findByRole("region", { name: "就绪（2）" })).getByRole("button", { name: "Copy B" });

    // 1. 卡片单条删除确认 -> 挂起校验 GET（已捕获 Copy B）-> 期间服务端原地替换为 Replacement C 且兄弟卡片 Move 刷新缓存为 C。
    fireEvent.contextMenu(cardB);
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }));
    const dlg1 = await screen.findByRole("dialog");
    holdVerifyRead = true;
    fireEvent.click(within(dlg1).getByRole("button", { name: /确认删除/ }));
    await waitFor(() => expect(releaseVerifyRead).toBeTypeOf("function"));

    serverTitle = "Replacement C";
    // 兄弟 Move 触发正常 board 刷新，缓存与界面立即显示 Replacement C。
    fireEvent.contextMenu(screen.getByRole("button", { name: "Sibling" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "移动到 待整理" }));
    expect(await screen.findByRole("button", { name: "Replacement C" })).toBeTruthy();

    // 放行旧校验 GET（返回 Copy B）：绝不发出 DELETE，且绝不用旧 B 覆盖缓存中的 Replacement C！
    await act(async () => {
      releaseVerifyRead!();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(deletedPaths).toEqual([]);
    expect(screen.getByRole("button", { name: "Replacement C" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Copy B" })).toBeNull();

    // 2. 批量删除 [Replacement C, Sibling] -> 挂起校验 GET（已捕获 C + Sibling）-> 期间缓存刷新为 Renamed D -> 整批中止（含 Sibling 也零 DELETE）且保留 Renamed D！
    releaseVerifyRead = null;
    fireEvent.contextMenu(screen.getByRole("button", { name: "Replacement C" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /^选择/ }));
    fireEvent.contextMenu(screen.getByRole("button", { name: "Sibling" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /^选择/ }));
    const bar = await screen.findByRole("toolbar", { name: "批量操作" });
    fireEvent.click(within(bar).getByRole("button", { name: "删除" }));
    const dlg2 = await screen.findByRole("dialog");
    holdVerifyRead = true;
    fireEvent.click(within(dlg2).getByRole("button", { name: /确认删除/ }));
    await waitFor(() => expect(releaseVerifyRead).toBeTypeOf("function"));

    serverTitle = "Renamed D";
    await act(async () => {
      await client.invalidateQueries({ queryKey: boardKey("local", "copy", false) });
    });
    expect(await screen.findByRole("button", { name: "Renamed D" })).toBeTruthy();

    await act(async () => {
      releaseVerifyRead!();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(deletedPaths).toEqual([]);
    expect(screen.getByRole("button", { name: "Renamed D" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Replacement C" })).toBeNull();
  });

  it("R8 P0：验证期间切开「显示已归档」并观测到目标从 include_archived=true 超集消失时，单条与无重导入批量均中止整批（不删兄弟），而已归档任务自身在超集视图可正常删除", async () => {
    restore();
    let hasB = true;
    let holdNormalVerify = false;
    let releaseNormalVerify: (() => void) | null = null;
    const deletedPaths: string[] = [];

    const makeBoard = (includeArchived: boolean, bPresent: boolean): KanbanBoard => ({
      columns: [
        { name: "triage", tasks: [] },
        {
          name: "ready",
          tasks: [
            ...(bPresent ? [{ id: "t_same", title: "Copy B", status: "ready", assignee: "writer", created_at: 1_700_000_000 }] : []),
            { id: "t_sib", title: "Sibling", status: "ready", assignee: "writer", created_at: 1_700_000_001 },
          ],
        },
        { name: "running", tasks: [] },
        { name: "done", tasks: [] },
        ...(includeArchived
          ? [{ name: "archived", tasks: [{ id: "t_arch", title: "已归档任务", status: "archived", assignee: "writer", created_at: 1_700_000_002 }] }]
          : []),
      ],
      tenants: [],
      assignees: ["writer"],
      latest_event_id: 1,
      now: 0,
    });

    restore = __setKanbanRestForTests(async <T,>(path: string, opts?: { body?: unknown; method?: string }) => {
      if (opts?.method === "DELETE" && path.startsWith("/tasks/")) {
        deletedPaths.push(path);
        return {} as T;
      }
      if (opts?.method && opts.method !== "GET") return {} as T;
      if (path === "/boards") {
        return {
          boards: [
            { slug: "default", name: "默认看板", total: 2 },
            { slug: "copy", name: "副本看板", total: 2 },
          ],
          current: "default",
        } as T;
      }
      if (path.startsWith("/board")) {
        const includeArchived = path.includes("include_archived=true");
        if (!includeArchived && holdNormalVerify) {
          const staleSnapshot = makeBoard(false, hasB);
          holdNormalVerify = false;
          await new Promise<void>((resolve) => {
            releaseNormalVerify = resolve;
          });
          return staleSnapshot as T;
        }
        return makeBoard(includeArchived, hasB) as T;
      }
      if (path === "/orchestration")
        return { orchestrator_profile: "", default_assignee: "", auto_decompose: false, resolved_orchestrator_profile: "default", resolved_default_assignee: "default" } as T;
      if (path === "/profiles") return { profiles: [{ name: "default", is_default: true, description: "", description_auto: false }] } as T;
      return {} as T;
    });

    $kanbanToasts.set([]);
    $boardSlug.set("copy");
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <ConfirmProvider>
            <KanbanBoardPage />
          </ConfirmProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const cardB = within(await screen.findByRole("region", { name: "就绪（2）" })).getByRole("button", { name: "Copy B" });

    // 1. 单条删除确认 -> 挂起普通视图校验 GET（捕获 Copy B）-> 期间服务端删掉 B 且用户切开「显示已归档」-> 超集刷新后 B 消失 -> 放行旧 GET 绝不发 DELETE！
    fireEvent.contextMenu(cardB);
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }));
    const dlg1 = await screen.findByRole("dialog");
    holdNormalVerify = true;
    fireEvent.click(within(dlg1).getByRole("button", { name: /确认删除/ }));
    await waitFor(() => expect(releaseNormalVerify).toBeTypeOf("function"));

    hasB = false;
    fireEvent.click(await screen.findByRole("button", { name: "筛选" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "显示已归档" }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Sibling" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Copy B" })).toBeNull();
    });

    await act(async () => {
      releaseNormalVerify!();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(deletedPaths).toEqual([]);

    // 切回普通视图并恢复 B，测试批量删除（无重导入场景：验证期间切开显示已归档且 B 消失 -> 整批中止，Sibling 也不得被删！）
    hasB = true;
    fireEvent.click(await screen.findByRole("button", { name: "筛选" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /^显示已归档/ }));
    await act(async () => {
      await client.invalidateQueries({ queryKey: boardKey("local", "copy", true) });
      await client.invalidateQueries({ queryKey: boardKey("local", "copy", false) });
    });
    const cardB2 = await screen.findByRole("button", { name: "Copy B" });
    releaseNormalVerify = null;

    fireEvent.contextMenu(cardB2);
    fireEvent.click(await screen.findByRole("menuitem", { name: /^选择/ }));
    fireEvent.contextMenu(screen.getByRole("button", { name: "Sibling" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /^选择/ }));
    const bar = await screen.findByRole("toolbar", { name: "批量操作" });
    fireEvent.click(within(bar).getByRole("button", { name: "删除" }));
    const dlg2 = await screen.findByRole("dialog");
    holdNormalVerify = true;
    fireEvent.click(within(dlg2).getByRole("button", { name: /确认删除/ }));
    await waitFor(() => expect(releaseNormalVerify).toBeTypeOf("function"));

    hasB = false;
    fireEvent.click(await screen.findByRole("button", { name: "筛选" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /^显示已归档/ }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Sibling" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Copy B" })).toBeNull();
    });

    await act(async () => {
      releaseNormalVerify!();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(deletedPaths).toEqual([]);

    // 3. 正向对照：当前已开启「显示已归档」，普通视图缓存不含 t_arch，删除已归档任务 t_arch 仍应正常放行。
    const archCard = await screen.findByRole("button", { name: "已归档任务" });
    fireEvent.contextMenu(archCard);
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }));
    const dlgArch = await screen.findByRole("dialog");
    fireEvent.click(within(dlgArch).getByRole("button", { name: /确认删除/ }));
    await waitFor(() => expect(deletedPaths).toEqual(["/tasks/t_arch?board=copy"]));
  });

  it("R8 P0：不切视图时仅 include_archived=true 超集缓存丢目标也会中止单条与整批删除，且确认/校验期间反复切视图（false->true->false）也会取消删除", async () => {
    restore();
    let holdNormalVerify = false;
    let releaseNormalVerify: (() => void) | null = null;
    const deletedPaths: string[] = [];

    const makeBoard = (includeArchived: boolean, bPresent: boolean): KanbanBoard => ({
      columns: [
        { name: "triage", tasks: [] },
        {
          name: "ready",
          tasks: [
            ...(bPresent ? [{ id: "t_same", title: "Copy B", status: "ready", assignee: "writer", created_at: 1_700_000_000 }] : []),
            { id: "t_sib", title: "Sibling", status: "ready", assignee: "writer", created_at: 1_700_000_001 },
          ],
        },
        { name: "running", tasks: [] },
        { name: "done", tasks: [] },
        ...(includeArchived
          ? [{ name: "archived", tasks: [{ id: "t_arch", title: "已归档任务", status: "archived", assignee: "writer", created_at: 1_700_000_002 }] }]
          : []),
      ],
      tenants: [],
      assignees: ["writer"],
      latest_event_id: 1,
      now: 0,
    });

    restore = __setKanbanRestForTests(async <T,>(path: string, opts?: { body?: unknown; method?: string }) => {
      if (opts?.method === "DELETE" && path.startsWith("/tasks/")) {
        deletedPaths.push(path);
        return {} as T;
      }
      if (opts?.method && opts.method !== "GET") return {} as T;
      if (path === "/boards") {
        return {
          boards: [
            { slug: "default", name: "默认看板", total: 2 },
            { slug: "copy", name: "副本看板", total: 2 },
          ],
          current: "default",
        } as T;
      }
      if (path.startsWith("/board")) {
        const includeArchived = path.includes("include_archived=true");
        if (!includeArchived && holdNormalVerify) {
          holdNormalVerify = false;
          await new Promise<void>((resolve) => {
            releaseNormalVerify = resolve;
          });
        }
        return makeBoard(includeArchived, true) as T;
      }
      if (path === "/orchestration")
        return { orchestrator_profile: "", default_assignee: "", auto_decompose: false, resolved_orchestrator_profile: "default", resolved_default_assignee: "default" } as T;
      if (path === "/profiles") return { profiles: [{ name: "default", is_default: true, description: "", description_auto: false }] } as T;
      return {} as T;
    });

    $kanbanToasts.set([]);
    $boardSlug.set("copy");
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <ConfirmProvider>
            <KanbanBoardPage />
          </ConfirmProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const cardB = within(await screen.findByRole("region", { name: "就绪（2）" })).getByRole("button", { name: "Copy B" });

    // 1. 保持普通视图不变（不切换 showArchived）：批量删除 [Copy B, Sibling] 挂起校验 GET 期间，
    //    仅超集缓存 boardKey("local", "copy", true) 刷新并缺失 Copy B -> 必须中止整批，Sibling 也不被删！
    fireEvent.contextMenu(cardB);
    fireEvent.click(await screen.findByRole("menuitem", { name: /^选择/ }));
    fireEvent.contextMenu(screen.getByRole("button", { name: "Sibling" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /^选择/ }));
    const bar = await screen.findByRole("toolbar", { name: "批量操作" });
    fireEvent.click(within(bar).getByRole("button", { name: "删除" }));
    const dlgBulk = await screen.findByRole("dialog");
    holdNormalVerify = true;
    fireEvent.click(within(dlgBulk).getByRole("button", { name: /确认删除/ }));
    await waitFor(() => expect(releaseNormalVerify).toBeTypeOf("function"));

    await act(async () => {
      client.setQueryData(boardKey("local", "copy", true), makeBoard(true, false));
    });
    await act(async () => {
      releaseNormalVerify!();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(deletedPaths).toEqual([]);

    // 恢复超集缓存一致后，验证单调视图代次守卫：挂起校验期间切换 显示已归档 false -> true -> false（服务端 B 仍在）也必须中止删除！
    await act(async () => {
      client.setQueryData(boardKey("local", "copy", true), makeBoard(true, true));
    });
    releaseNormalVerify = null;
    fireEvent.contextMenu(await screen.findByRole("button", { name: "Copy B" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }));
    const dlgToggle = await screen.findByRole("dialog");
    holdNormalVerify = true;
    fireEvent.click(within(dlgToggle).getByRole("button", { name: /确认删除/ }));
    await waitFor(() => expect(releaseNormalVerify).toBeTypeOf("function"));

    fireEvent.click(screen.getByRole("button", { name: "筛选" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /^显示已归档/ }));
    fireEvent.click(screen.getByRole("button", { name: "筛选" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /^显示已归档/ }));

    await act(async () => {
      releaseNormalVerify!();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(deletedPaths).toEqual([]);
  });
});

