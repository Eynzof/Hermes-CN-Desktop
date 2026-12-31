// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionControlController } from "@/hooks/use-session-control";
import type { SessionControlSnapshot } from "@/lib/session-control-rpc";
import { SessionControlBar } from "./session-control-bar";

afterEach(cleanup);

function makeController(
  snapshot: SessionControlSnapshot | null,
  overrides: Partial<SessionControlController> = {},
): SessionControlController {
  return {
    scopeKey: "default\0sess-default",
    snapshot,
    hasControl: Boolean(snapshot && (snapshot.goal || snapshot.loop || snapshot.heartbeat)),
    loading: false,
    busyAction: null,
    error: null,
    feedback: null,
    unsupported: false,
    pauseGoal: vi.fn().mockResolvedValue(true),
    resumeGoal: vi.fn().mockResolvedValue(true),
    clearGoal: vi.fn().mockResolvedValue(true),
    unwaitGoal: vi.fn().mockResolvedValue(true),
    addSubgoal: vi.fn().mockResolvedValue(true),
    removeSubgoal: vi.fn().mockResolvedValue(true),
    clearSubgoals: vi.fn().mockResolvedValue(true),
    pauseLoop: vi.fn().mockResolvedValue(true),
    resumeLoop: vi.fn().mockResolvedValue(true),
    stopLoop: vi.fn().mockResolvedValue(true),
    pauseHeartbeat: vi.fn().mockResolvedValue(true),
    resumeHeartbeat: vi.fn().mockResolvedValue(true),
    clearHeartbeat: vi.fn().mockResolvedValue(true),
    setCadence: vi.fn().mockResolvedValue(true),
    refresh: vi.fn().mockResolvedValue(undefined),
    dismissFeedback: vi.fn(),
    clearError: vi.fn(),
    ...overrides,
  };
}

const RUNNING_GOAL_SNAPSHOT: SessionControlSnapshot = {
  goal: {
    title: "重构重连状态机并补齐回归测试",
    status: "active",
    turns_used: 6,
    max_turns: 20,
    contract: {
      verification: "pnpm test:unit",
      stop_when: "回归测试全部通过",
    },
    subgoals: [
      "统一断线退避与取消令牌",
      "补齐弱网抖动回归用例",
    ],
    gates: [
      {
        command: "pnpm test:unit",
        timeout_seconds: 300,
        max_retries: 3,
        attempts: 1,
        last_exit_code: 0,
      },
    ],
    wait_barrier: null,
  },
  loop: {
    prompt: "检查后台测试与连接心跳状态",
    status: "active",
    mode: "interval",
    interval_seconds: 300,
    current_delay: 300,
    times: 0,
    until: "回归测试全部通过",
    max_ticks: 24,
    ticks_fired: 4,
    created_at: Math.floor(Date.now() / 1000) - 600,
    last_fired_at: Math.floor(Date.now() / 1000) - 78,
    next_due_at: Math.floor(Date.now() / 1000) + 222,
    awaiting_response: false,
    deferred_by_goal: false,
  },
  heartbeat: null,
  revision: "rev-run-1",
  updated_at: Math.floor(Date.now() / 1000),
};

describe("SessionControlBar", () => {
  it("renders nothing when session has no goal, loop, or heartbeat (zero visual clutter)", () => {
    const { container } = render(
      <SessionControlBar
        controller={makeController({
          goal: null,
          loop: null,
          heartbeat: null,
          revision: "",
          updated_at: 0,
        })}
      />,
    );
    expect(container.innerHTML).toBe("");
  });

  it("renders collapsed 40px running bar with status, subgoal count, turns, pause, two-step stop, and expand", async () => {
    const ctrl = makeController(RUNNING_GOAL_SNAPSHOT);
    render(<SessionControlBar controller={ctrl} />);

    const bar = screen.getByTestId("goal-collapsed-bar");
    expect(bar.textContent).toContain("推进中");
    expect(bar.textContent).toContain("重构重连状态机并补齐回归测试");
    expect(bar.textContent).toContain("2 项");
    expect(bar.textContent).toContain("第 6/20 轮");

    fireEvent.click(screen.getByRole("button", { name: "暂停" }));
    expect(ctrl.pauseGoal).toHaveBeenCalledTimes(1);

    // Two-step stop confirmation prevents accidental clear
    fireEvent.click(screen.getByRole("button", { name: "停止" }));
    expect(ctrl.clearGoal).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "确认停止" }));
    expect(ctrl.clearGoal).toHaveBeenCalledTimes(1);
  });

  it("expands to manage plain string[] subgoals (add and 1-based delete), quality gates, and cadence", async () => {
    const ctrl = makeController(RUNNING_GOAL_SNAPSHOT);
    render(<SessionControlBar controller={ctrl} />);

    fireEvent.click(screen.getByRole("button", { name: "展开" }));

    const drawer = screen.getByTestId("goal-expanded-drawer");
    expect(drawer.textContent).toContain("子目标清单");
    expect(drawer.textContent).toContain("统一断线退避与取消令牌");
    expect(drawer.textContent).toContain("补齐弱网抖动回归用例");
    expect(drawer.textContent).toContain("pnpm test:unit");
    expect(drawer.textContent).toContain("已通过");
    expect(drawer.textContent).toContain("回归测试全部通过");

    // Add subgoal inline
    const input = screen.getByPlaceholderText("新增子目标，按回车添加…");
    fireEvent.change(input, { target: { value: "验证窄窗无横向溢出" } });
    fireEvent.submit(input.closest("form")!);
    await waitFor(() => {
      expect(ctrl.addSubgoal).toHaveBeenCalledWith("验证窄窗无横向溢出");
    });

    // Remove 2nd subgoal (1-based index = 2)
    fireEvent.click(screen.getByRole("button", { name: "删除第 2 项子目标" }));
    expect(ctrl.removeSubgoal).toHaveBeenCalledWith(2);

    // Switch cadence to 15 分钟 ("900")
    fireEvent.click(screen.getByRole("button", { name: "15 分钟" }));
    expect(ctrl.setCadence).toHaveBeenCalledWith("900");
  });

  it("surfaces wait barrier with real unwait action and paused reason banner", () => {
    const waitingCtrl = makeController({
      ...RUNNING_GOAL_SNAPSHOT,
      goal: {
        ...RUNNING_GOAL_SNAPSHOT.goal!,
        wait_barrier: { type: "pid", target: 4219, reason: "等待后台构建进程退出" },
      },
      loop: null,
    });
    const { rerender } = render(<SessionControlBar controller={waitingCtrl} />);
    expect(screen.getByTestId("goal-collapsed-bar").textContent).toContain("等待中");
    fireEvent.click(screen.getByRole("button", { name: "解除等待" }));
    expect(waitingCtrl.unwaitGoal).toHaveBeenCalledTimes(1);

    const pausedCtrl = makeController({
      ...RUNNING_GOAL_SNAPSHOT,
      goal: {
        ...RUNNING_GOAL_SNAPSHOT.goal!,
        status: "paused",
        paused_reason: "等待确认历史表保留周期",
      },
    });
    rerender(<SessionControlBar controller={pausedCtrl} />);
    fireEvent.click(screen.getByRole("button", { name: "展开" }));
    expect(screen.getByTestId("goal-expanded-drawer").textContent).toContain("已暂停");
    expect(screen.getByTestId("goal-expanded-drawer").textContent).toContain("等待确认历史表保留周期");
    fireEvent.click(screen.getByRole("button", { name: "继续推进" }));
    expect(pausedCtrl.resumeGoal).toHaveBeenCalledTimes(1);
  });

  it("renders loop-only bar and done summary card cleanly", () => {
    const loopCtrl = makeController({
      goal: null,
      loop: RUNNING_GOAL_SNAPSHOT.loop,
      heartbeat: null,
      revision: "rev-loop",
      updated_at: Math.floor(Date.now() / 1000),
    });
    const { rerender } = render(<SessionControlBar controller={loopCtrl} />);
    const loopBar = screen.getByTestId("loop-collapsed-bar");
    expect(loopBar.textContent).toContain("循环中");
    expect(loopBar.textContent).toContain("已执行 4/24 次");
    fireEvent.click(screen.getByRole("button", { name: "暂停" }));
    expect(loopCtrl.pauseLoop).toHaveBeenCalledTimes(1);

    const doneCtrl = makeController({
      goal: {
        ...RUNNING_GOAL_SNAPSHOT.goal!,
        status: "done",
        last_reason: "4 项回归全部通过",
      },
      loop: null,
      heartbeat: null,
      revision: "rev-done",
      updated_at: Math.floor(Date.now() / 1000),
    });
    rerender(<SessionControlBar controller={doneCtrl} />);
    const doneCard = screen.getByTestId("goal-done-card");
    expect(doneCard.textContent).toContain("已完成");
    expect(doneCard.textContent).toContain("4 项回归全部通过");
    fireEvent.click(screen.getByRole("button", { name: "重新激活" }));
    expect(doneCtrl.resumeGoal).toHaveBeenCalledTimes(1);
  });

  it("P1-1: resets armed confirmStop, subgoal draft, and expanded state when switching non-empty session A to non-empty session B", () => {
    const ctrlA = makeController(RUNNING_GOAL_SNAPSHOT, { scopeKey: "default\0sess-a" } as Partial<SessionControlController>);
    const ctrlB = makeController(
      {
        ...RUNNING_GOAL_SNAPSHOT,
        goal: { ...RUNNING_GOAL_SNAPSHOT.goal!, title: "会话 B 的目标" },
        revision: "rev-b",
      },
      { scopeKey: "default\0sess-b" } as Partial<SessionControlController>,
    );

    const { rerender } = render(<SessionControlBar controller={ctrlA} />);
    fireEvent.click(screen.getByRole("button", { name: "展开" }));
    const inputA = screen.getByPlaceholderText("新增子目标，按回车添加…") as HTMLInputElement;
    fireEvent.change(inputA, { target: { value: "只属于 A 的草稿" } });
    fireEvent.click(screen.getByRole("button", { name: "停止" }));
    expect(screen.getByRole("button", { name: "确认停止目标" })).toBeTruthy();

    // Switch directly to non-empty session B
    rerender(<SessionControlBar controller={ctrlB} />);
    expect(screen.getByTestId("goal-collapsed-bar").textContent).toContain("会话 B 的目标");
    expect(screen.queryByRole("button", { name: "确认停止目标" })).toBeNull();
    expect(screen.queryByRole("button", { name: "确认停止" })).toBeNull();

    // Expanding B must have an empty subgoal draft input
    fireEvent.click(screen.getByRole("button", { name: "展开" }));
    const inputB = screen.getByPlaceholderText("新增子目标，按回车添加…") as HTMLInputElement;
    expect(inputB.value).toBe("");
  });

  it("P1-3 & P2: leaves all preset cadence pills unpressed for custom intervals and uses two-step stop confirmation in expanded HeartbeatOnlyControlUnit", () => {
    const customLoopCtrl = makeController({
      goal: null,
      loop: {
        ...RUNNING_GOAL_SNAPSHOT.loop!,
        interval_seconds: 600,
        current_delay: 600,
      },
      heartbeat: null,
      revision: "rev-10m",
      updated_at: Math.floor(Date.now() / 1000),
    });

    const { rerender } = render(<SessionControlBar controller={customLoopCtrl} defaultExpanded />);
    const pressedBtns = screen
      .getAllByRole("button")
      .filter((btn) => btn.getAttribute("aria-pressed") === "true");
    expect(pressedBtns).toHaveLength(0);

    const hbCtrl = makeController({
      goal: null,
      loop: null,
      heartbeat: {
        prompt: "每 10 分钟检查一次任务健康",
        status: "active",
        interval_seconds: 600,
        created_at: Math.floor(Date.now() / 1000) - 120,
        last_fired_at: Math.floor(Date.now() / 1000) - 60,
        fire_count: 3,
      },
      revision: "rev-hb-10m",
      updated_at: Math.floor(Date.now() / 1000),
    });
    rerender(<SessionControlBar controller={hbCtrl} defaultExpanded />);
    expect(screen.getByTestId("heartbeat-expanded-drawer")).toBeTruthy();
    const hbPressed = screen
      .getAllByRole("button")
      .filter((btn) => btn.getAttribute("aria-pressed") === "true");
    expect(hbPressed).toHaveLength(0);

    // Two-step stop confirmation in expanded Heartbeat drawer
    fireEvent.click(screen.getByRole("button", { name: "停止" }));
    expect(hbCtrl.clearHeartbeat).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "确认停止心跳" }));
    expect(hbCtrl.clearHeartbeat).toHaveBeenCalledTimes(1);
  });
});
