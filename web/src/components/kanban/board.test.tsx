// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConfirmProvider } from "@/lib/use-confirm";
import { $boardSlug, $introDismissed, __setKanbanRestForTests } from "@/lib/kanban/api";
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
    expect(screen.getByRole("button", { name: "展开 分诊" })).toBeTruthy();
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
      path: "/tasks/t_ready1",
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
      path: "/tasks/t_run1",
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
        { method: "PATCH", path: "/tasks/t_ready1", body: { result: "周报初稿已交付", status: "done" } },
        { method: "POST", path: "/tasks/bulk", body: { ids: ["t_run1"], result: "一起收尾", status: "done" } },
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
    const triage = screen.getByRole("button", { name: "展开 分诊" });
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
    expect(writes[0]).toEqual({ method: "PATCH", path: "/tasks/t_ready1", body: { status: "triage" } });
    expect(screen.queryByTestId("kanban-task-drawer")).toBeNull();
  });

  it("拖动中按 Esc 取消，不改状态", async () => {
    renderPage();
    const ready = await screen.findByRole("region", { name: "就绪（1）" });
    const card = within(ready).getByRole("button", { name: "整理周报" });
    const triage = screen.getByRole("button", { name: "展开 分诊" });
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
});

