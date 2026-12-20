// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConfirmProvider } from "@/lib/use-confirm";
import { $boardSlug, $introDismissed, __setKanbanRestForTests } from "@/lib/kanban/api";
import type { KanbanBoard } from "@/lib/kanban/types";
import { KanbanBoardPage, lanePhaseSignature, moveCard, prunedLaneOverrides, removeCard } from "./board";
import { eventText } from "./task-drawer";
import { $completionRequest, askCompletionNote, needsCompletionNote } from "./hooks";

const BOARD: KanbanBoard = {
  columns: [
    { name: "triage", tasks: [] },
    { name: "ready", tasks: [{ id: "t_ready1", title: "整理周报", status: "ready", assignee: "writer" }] },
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
  beforeEach(() => {
    $boardSlug.set("");
    $introDismissed.set(true);
    restore = __setKanbanRestForTests(async <T,>(path: string) => {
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
});
