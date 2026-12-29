// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __resetCompletionNotifyForTests,
  bindCompletionNotify,
  onKanbanEventsFrame,
  seedCompletionBaseline,
} from "./completion-notify";
import { $kanbanToasts } from "./toast";

vi.mock("@/stores/ui", () => ({
  readNotificationSettings: () => ({ system: true, sound: false, onComplete: true, onApproval: true, onCron: true, onlyBackground: true }),
}));

describe("看板完成通知", () => {
  const desktopNotify = vi.fn(async () => ({ delivered: true, focused: false, attention_requested: true }));

  beforeEach(() => {
    __resetCompletionNotifyForTests();
    $kanbanToasts.set([]);
    desktopNotify.mockClear();
    (window as unknown as { hermesDesktop: unknown }).hermesDesktop = { desktopNotify };
    bindCompletionNotify(async <T,>() => ({ latest_event_id: 10 }) as T);
  });

  afterEach(() => {
    delete (window as unknown as { hermesDesktop?: unknown }).hermesDesktop;
  });

  it("基线之前的事件（重放）不提醒，之后的终态事件提醒", async () => {
    expect(await onKanbanEventsFrame("default", [{ id: 9, kind: "completed", task_id: "t_old" }])).toBe(false);
    expect(
      await onKanbanEventsFrame("default", [
        { id: 11, kind: "status", task_id: "t_1" },
        { id: 12, kind: "completed", task_id: "t_1", payload: { summary: "写好了", artifacts: ["/tmp/out/report.md"] } },
      ]),
    ).toBe(true);
    const toasts = $kanbanToasts.get();
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toMatchObject({ kind: "success", title: "任务已完成", message: "写好了", detail: "t_1 · report.md" });
    expect(toasts[0].action).toEqual({ label: "打开看板", to: "/kanban" });
    expect(desktopNotify).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "kanban",
        title: "任务已完成",
        respectFocus: true,
        showSystemNotification: true,
        // 托盘兜底去重键，与 Rust kanban_notify::event_key 一致。
        kanbanEvent: "default#12",
      }),
    );
    // 同一个事件再来一遍（重连重放）不会重复提醒。
    expect(await onKanbanEventsFrame("default", [{ id: 12, kind: "completed", task_id: "t_1" }])).toBe(false);
  });

  it("受阻、放弃、崩溃、超时各有自己的标题，放弃的原文放在 detail", async () => {
    await onKanbanEventsFrame("default", [
      { id: 11, kind: "blocked", task_id: "t_1", payload: { reason: "需要 API key" } },
      { id: 12, kind: "gave_up", task_id: "t_2", payload: { error: "Traceback ..." } },
      { id: 13, kind: "crashed", task_id: "t_3" },
      { id: 14, kind: "timed_out", task_id: "t_4" },
      { id: 15, kind: "heartbeat", task_id: "t_5" },
    ]);
    const toasts = $kanbanToasts.get();
    expect(toasts.map((t) => t.title)).toEqual([
      "任务受阻 — 需要你的输入",
      "任务已停止",
      "任务遇到问题 — Hermes 将自动重试",
      "任务耗时过长 — Hermes 将自动重试",
    ]);
    expect(toasts[0].message).toBe("需要 API key");
    expect(toasts[1].detail).toBe("t_2 · Traceback ...");
    // 没有原因的崩溃：正文就是任务 id，detail 不重复。
    expect(toasts[2]).toMatchObject({ message: "t_3" });
    expect(toasts[2].detail).toBeUndefined();
  });

  it("握手时的游标当基线：第一帧里的终态事件也提醒（不再被基线吞掉）", async () => {
    // 快照游标 4；内核第一帧就带着“建卡 + 受阻”，而此时再取的基线（10）已经包含它们。
    seedCompletionBaseline("default", 4);
    seedCompletionBaseline("default", 8); // 已有基线不动
    expect(
      await onKanbanEventsFrame("default", [
        { id: 5, kind: "created", task_id: "t_1" },
        { id: 6, kind: "blocked", task_id: "t_1" },
      ]),
    ).toBe(true);
    expect($kanbanToasts.get().map((t) => t.title)).toEqual(["任务受阻 — 需要你的输入"]);
  });

  it("基线拿不到时一律不提醒；空 slug 不处理", async () => {
    bindCompletionNotify(async () => {
      throw new Error("offline");
    });
    expect(await onKanbanEventsFrame("team", [{ id: 99, kind: "completed", task_id: "t_1" }])).toBe(false);
    expect(await onKanbanEventsFrame("", [{ id: 99, kind: "completed", task_id: "t_1" }])).toBe(false);
    expect($kanbanToasts.get()).toHaveLength(0);
  });

  it("免打扰拦截看板系统弹窗，投屏脱敏模式隐藏任务摘要与原因 (P0-2)", async () => {
    const dnd = await import("@/lib/notification-dnd");
    dnd.__resetNotificationControlsForTests();
    dnd.setNotificationDndPreset("30m");

    await onKanbanEventsFrame("default", [
      { id: 11, kind: "blocked", task_id: "secret-task", payload: { reason: "生产密钥失效" } },
    ]);
    expect(desktopNotify).not.toHaveBeenCalled();

    dnd.clearNotificationDnd();
    dnd.setNotificationPrivacyMode(true);
    await onKanbanEventsFrame("default", [
      { id: 12, kind: "blocked", task_id: "secret-task", payload: { reason: "生产密钥失效" } },
    ]);
    expect(desktopNotify).toHaveBeenCalledTimes(1);
    const payload = (desktopNotify.mock.calls[0] as unknown[] | undefined)?.[0] as {
      title: string;
      body: string;
    };
    expect(payload.title).toBe("有待处理操作");
    expect(payload.body).not.toContain("生产密钥失效");
    expect(payload.body).not.toContain("secret-task");

    const lastToast = $kanbanToasts.get().at(-1);
    expect(lastToast?.title).toBe("有待处理操作");
    expect(lastToast?.message).not.toContain("生产密钥失效");

    dnd.setNotificationPrivacyMode(false);
  });
});
