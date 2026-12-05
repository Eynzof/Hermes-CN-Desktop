import { describe, expect, it } from "vitest";
import { codingSession, failedTurn, liveTurn, T0 } from "./__fixtures__/sessions";
import { activitySteps, steady, turnStartedAt, type SteadyState, type SteadyStep } from "./steady";
import type { ActivityEvent } from "./types";

const step = (key: string, startedAt: number, endedAt?: number, important = false): SteadyStep => ({
  key,
  text: key,
  important,
  startedAt,
  ...(endedAt !== undefined ? { endedAt } : {}),
});

/** 按 50ms 一拍推进时间，每拍用当时的候选步骤调用 steady，记下显示内容的每次变化。 */
function simulate(stepsAt: (t: number) => SteadyStep[], until: number, options = {}) {
  let state: SteadyState | null = null;
  const changes: [number, string | null][] = [];
  for (let t = 0; t <= until; t += 50) {
    const result = steady(state, stepsAt(t), t, options);
    state = result.state;
    const text = result.shown?.text ?? null;
    if (changes.length === 0 || changes[changes.length - 1][1] !== text) changes.push([t, text]);
  }
  return changes;
}

describe("steady", () => {
  it("没有步骤时不显示", () => {
    expect(steady(null, [], 0)).toEqual({ state: { current: null, seen: [] }, shown: null, nextCheckInMs: null });
  });

  it("每一步至少显示 700ms", () => {
    const changes = simulate((t) => (t < 100 ? [step("A", 0)] : [step("A", 0, 100), step("B", 100)]), 2000);
    expect(changes).toEqual([
      [0, "A"],
      [700, "B"],
    ]);
  });

  it("显示期间一闪而过的常规步骤合并掉，直接跳到最新的", () => {
    const changes = simulate((t) => {
      const steps = [step("A", 0, t >= 100 ? 100 : undefined)];
      if (t >= 100) steps.push(step("read-1", 100, t >= 200 ? 200 : undefined));
      if (t >= 200) steps.push(step("read-2", 200, t >= 300 ? 300 : undefined));
      if (t >= 300) steps.push(step("cmd", 300));
      return steps;
    }, 2000);
    expect(changes).toEqual([
      [0, "A"],
      [700, "cmd"],
    ]);
  });

  it("重要步骤即使已经结束，也保证轮到它显示一次", () => {
    const changes = simulate((t) => {
      const steps = [step("A", 0, t >= 100 ? 100 : undefined)];
      if (t >= 100) steps.push(step("edit", 100, t >= 150 ? 150 : undefined, true));
      if (t >= 150) steps.push(step("cmd", 150));
      return steps;
    }, 3000);
    expect(changes).toEqual([
      [0, "A"],
      [700, "edit"],
      [1400, "cmd"],
    ]);
  });

  it("排队太久的重要步骤不再补显示（maxLagMs）", () => {
    const changes = simulate(
      (t) => {
        const steps = [step("A", 0, t >= 100 ? 100 : undefined)];
        if (t >= 100) steps.push(step("edit", 100, t >= 110 ? 110 : undefined, true));
        if (t >= 110) steps.push(step("cmd", 110));
        return steps;
      },
      3000,
      { maxLagMs: 300 },
    );
    expect(changes).toEqual([
      [0, "A"],
      [700, "cmd"],
    ]);
  });

  it("第一次算时，已经结束的重要步骤不补放", () => {
    const result = steady(null, [step("edit", 0, 10, true), step("cmd", 20)], 50);
    expect(result.shown?.key).toBe("cmd");
    expect(result.state.seen).toEqual(["edit", "cmd"]);
  });

  it("显示期内返回剩余时间；换步后有候选时 700ms 后再看", () => {
    const first = steady(null, [step("A", 0)], 0);
    expect(first.nextCheckInMs).toBeNull();
    const held = steady(first.state, [step("A", 0, 100), step("B", 100)], 300);
    expect(held.shown?.key).toBe("A");
    expect(held.nextCheckInMs).toBe(400);
    const switched = steady(held.state, [step("A", 0, 100), step("B", 100, 800, true), step("C", 800)], 700);
    expect(switched.shown?.key).toBe("B");
    expect(switched.nextCheckInMs).toBe(700);
  });

  it("同一步的文字随事件刷新，不重置显示时间", () => {
    const first = steady(null, [step("A", 0)], 0);
    const renamed = steady(first.state, [{ ...step("A", 0), text: "A2" }], 300);
    expect(renamed.shown?.text).toBe("A2");
    expect(renamed.state.current?.shownAt).toBe(0);
  });

  it("全都结束了：显示最后一步", () => {
    const result = steady(null, [step("A", 0, 10), step("B", 10, 20)], 100);
    expect(result.shown?.key).toBe("B");
  });
});

/** 回放：只看 t 时刻已经发生的事件；工具在 at+durationMs 之前视为进行中。 */
function eventsAt(events: readonly ActivityEvent[], t: number): ActivityEvent[] {
  return events
    .filter((e) => e.at <= t)
    .map((e) => {
      if (e.kind !== "tool" || e.status === "running") return e;
      const end = e.at + (e.durationMs ?? 0);
      if (t >= end) return e;
      const { result: _result, ...rest } = e;
      return { ...rest, status: "running" as const };
    });
}

describe("activitySteps", () => {
  it("进行中的回合：思考、读文件、正在跑的命令", () => {
    expect(activitySteps(liveTurn)).toEqual([
      { key: "lr1", text: "正在思考", important: false, stage: "thinking", startedAt: T0 + 1000, endedAt: T0 + 2000 },
      { key: "lt1", text: "正在读取 package.json", important: false, tool: true, stage: "tool", startedAt: T0 + 2000, endedAt: T0 + 2090 },
      { key: "lt2", text: "正在运行 pnpm check", important: false, tool: true, stage: "tool", startedAt: T0 + 3000 },
    ]);
  });

  it("回合结束（完成/出错/中断）后没有步骤", () => {
    expect(activitySteps(codingSession)).toEqual([]);
    expect(activitySteps(failedTurn)).toEqual([]);
    expect(activitySteps([...liveTurn, { kind: "state", id: "x", at: T0 + 9000, state: "interrupted" }])).toEqual([]);
  });

  it("刚发出消息：已发送请求，等待模型响应", () => {
    expect(activitySteps([{ kind: "user", id: "u", at: 5, text: "hi" }])).toEqual([
      { key: "request:u", text: "已发送请求，等待模型响应", important: false, stage: "request", startedAt: 5 },
    ]);
  });

  it("最后一步也结束了、回合没结束：正在思考（计时从上一步结束起）", () => {
    const steps = activitySteps([
      { kind: "user", id: "u", at: 0, text: "x" },
      { kind: "tool", id: "t", at: 10, name: "read_file", args: { path: "a.ts" }, status: "ok", durationMs: 5 },
    ]);
    expect(steps[steps.length - 1]).toEqual({ key: "after:t", text: "正在思考", important: false, stage: "thinking", startedAt: 15 });
  });

  it("steer 补充消息不开新回合；子 agent 内部调用不单列", () => {
    const steps = activitySteps([
      { kind: "user", id: "u", at: 0, text: "x" },
      { kind: "tool", id: "d", at: 1, name: "delegate_task", args: { goal: "查配置" }, status: "running" },
      { kind: "tool", id: "c", at: 2, name: "terminal", args: { command: "ls" }, status: "running", parentId: "d" },
      { kind: "user", id: "s", at: 3, text: "顺便…", steer: true },
    ]);
    expect(steps.map((s) => [s.key, s.text, s.important])).toEqual([["d", "正在派出子 agent 查配置", true]]);
  });

  it("等待用户：重要；自带说明的调用原样用；未知工具说「调用」", () => {
    const steps = activitySteps([
      { kind: "user", id: "u", at: 0, text: "x" },
      { kind: "tool", id: "a", at: 1, name: "terminal", args: { command: "docker logs", description: "Check deko logs" }, status: "ok" },
      { kind: "tool", id: "b", at: 2, name: "image_generate", args: {}, status: "ok" },
      { kind: "state", id: "w", at: 3, state: "waiting_user", detail: "要升级吗？" },
    ]);
    expect(steps.map((s) => s.text)).toEqual(["Check deko logs", "正在调用 image generate", "等待你的决定：要升级吗？"]);
    expect(steps[2].important).toBe(true);
  });

  it("回放真实节奏的一个回合：每步至少 700ms，改文件和写文件都轮到显示", () => {
    const turn = codingSession.slice(0, codingSession.findIndex((e) => e.id === "a2"));
    const shown: [number, string][] = [];
    let state: SteadyState | null = null;
    for (let t = T0; t <= T0 + 60_000; t += 50) {
      const result = steady(state, activitySteps(eventsAt(turn, t)), t);
      state = result.state;
      const text = result.shown?.text;
      if (text && (shown.length === 0 || shown[shown.length - 1][1] !== text)) shown.push([t, text]);
    }
    const texts = shown.map(([, text]) => text);
    expect(texts).toContain("正在编辑 index.ts");
    expect(texts).toContain("正在写入 README.md");
    expect(texts).toContain("正在运行 pnpm check");
    for (let i = 1; i < shown.length; i += 1) {
      expect(shown[i][0] - shown[i - 1][0]).toBeGreaterThanOrEqual(700);
    }
  });
});

describe("waiting 与回合起点", () => {
  it("等待用户的那一步带 waiting 标记", () => {
    const events: ActivityEvent[] = [
      { kind: "user", id: "u", at: 1000, text: "升级依赖" },
      { kind: "state", id: "w", at: 2000, state: "waiting_user", detail: "现在升级吗？" },
    ];
    const steps = activitySteps(events);
    expect(steps.at(-1)).toMatchObject({ key: "w", waiting: true, important: true });
  });

  it("turnStartedAt 取最后一条非 steer 用户消息", () => {
    const events: ActivityEvent[] = [
      { kind: "user", id: "u1", at: 1000, text: "第一轮" },
      { kind: "user", id: "u2", at: 5000, text: "第二轮" },
      { kind: "user", id: "u3", at: 7000, text: "补充", steer: true },
    ];
    expect(turnStartedAt(events)).toBe(5000);
    expect(turnStartedAt([])).toBeNull();
  });
});
