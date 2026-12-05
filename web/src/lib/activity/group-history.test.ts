import { describe, expect, it } from "vitest";
import { codingSession, failedTurn, largeHistory, T0 } from "./__fixtures__/sessions";
import { formatClock } from "./format";
import { filterHistory, groupHistory } from "./group-history";
import type { ActivityEvent, HistoryGroup, HistoryItem } from "./types";

const shape = (items: HistoryItem[]) =>
  items.map((item) => (item.type === "group" ? `group:${item.summary}` : item.type === "divider" ? `divider:${item.label}` : `${item.type}:${item.id}`));

const groups = (items: HistoryItem[]) => items.filter((i): i is HistoryGroup => i.type === "group");

describe("groupHistory", () => {
  it("分界是收到/发出的消息、状态和叙述；中间的调用和思考折成一组", () => {
    const items = groupHistory(codingSession);
    expect(shape(items)).toEqual([
      "received:u1",
      "group:运行 1 条命令、搜索 1 次、读取 3 个文件（index.ts、colors.legacy.ts 等） · 共 7 项",
      "narration:a1",
      "group:编辑 2 个文件（index.ts、README.md）、运行 2 条命令、更新 1 次待办 · 共 6 项",
      "sent:a2",
      "state:s1",
      `divider:${formatClock(T0 + 1562_000)}`,
      "received:u2",
      "group:搜索 1 次、访问 1 个网页、派出 1 个子 agent · 共 4 项",
      "narration:a3",
      "group:向你提问 要不要现在就升级到 Vite 6？",
      "state:s2",
      "sent:a4",
      "state:s3",
    ]);
  });

  it("三个文件：括号里列前两个加「等」", () => {
    const [first] = groups(groupHistory(codingSession));
    expect(first.summary).toContain("读取 3 个文件（index.ts、colors.legacy.ts 等）");
  });

  it("子 agent 内部的调用挂在派出它的那一步下面，不单独计数", () => {
    const agentGroup = groups(groupHistory(codingSession))[2];
    const delegate = agentGroup.rows.find((r) => r.type === "step" && r.event.name === "delegate_task");
    expect(delegate?.type === "step" && delegate.children.map((c) => c.id)).toEqual(["t12a", "t12b"]);
    expect(agentGroup.rows).toHaveLength(4);
    // 组的结束时间算上子 agent 的调用
    expect(agentGroup.endAt).toBe(T0 + 1571_000 + 41_000);
  });

  it("组的状态：有失败记 error，有进行中记 running", () => {
    const [first, second] = groups(groupHistory(codingSession));
    expect(first.status).toBe("error");
    expect(first.failures).toBe(1);
    expect(second.status).toBe("ok");

    const live: ActivityEvent[] = [
      { kind: "user", id: "u", at: 0, text: "x" },
      { kind: "tool", id: "a", at: 1, name: "terminal", args: { command: "a" }, status: "error" },
      { kind: "tool", id: "b", at: 2, name: "terminal", args: { command: "b" }, status: "running" },
    ];
    const [group] = groups(groupHistory(live));
    expect(group.status).toBe("running");
    expect(group.running).toBe(1);
    expect(group.failures).toBe(1);
  });

  it("组的 id 取第一行事件的 id，流式追加时保持不变", () => {
    const partial = groupHistory(codingSession.slice(0, 4));
    const full = groupHistory(codingSession);
    expect(groups(partial)[0].id).toBe("g:r1");
    expect(groups(full)[0].id).toBe("g:r1");
  });

  it("空白的叙述和思考丢掉，不打断分组", () => {
    const events: ActivityEvent[] = [
      { kind: "tool", id: "a", at: 1, name: "read_file", args: { path: "a.ts" }, status: "ok" },
      { kind: "assistant_text", id: "blank", at: 2, text: "  \n", final: false },
      { kind: "reasoning", id: "r", at: 3, text: "" },
      { kind: "tool", id: "b", at: 4, name: "read_file", args: { path: "b.ts" }, status: "ok" },
    ];
    expect(shape(groupHistory(events))).toEqual(["group:读取 2 个文件（a.ts、b.ts） · 共 2 项"]);
  });

  it("时间分隔：间隔超过阈值才插；阈值 0 不插", () => {
    const events: ActivityEvent[] = [
      { kind: "user", id: "u1", at: 0, text: "a" },
      { kind: "user", id: "u2", at: 5 * 60_000, text: "b" },
      { kind: "user", id: "u3", at: 20 * 60_000, text: "c" },
    ];
    expect(shape(groupHistory(events)).filter((s) => s.startsWith("divider"))).toHaveLength(1);
    expect(shape(groupHistory(events, { dividerGapMs: 60_000 })).filter((s) => s.startsWith("divider"))).toHaveLength(2);
    expect(shape(groupHistory(events, { dividerGapMs: 0 })).filter((s) => s.startsWith("divider"))).toHaveLength(0);
  });

  it("间隔从上一组的结束时间算起（长命令跑完后紧接着的消息不插分隔）", () => {
    const events: ActivityEvent[] = [
      { kind: "tool", id: "a", at: 0, name: "terminal", args: { command: "sleep" }, status: "ok", durationMs: 30 * 60_000 },
      { kind: "assistant_text", id: "f", at: 30 * 60_000 + 1000, text: "好了", final: true },
    ];
    expect(shape(groupHistory(events))).toEqual(["group:运行 sleep", "sent:f"]);
  });

  it("500+ 事件：线性完成，一个回合一组", () => {
    const events = largeHistory(3, 600);
    const started = performance.now();
    const items = groupHistory(events);
    const elapsed = performance.now() - started;
    expect(groups(items)).toHaveLength(3);
    expect(groups(items)[0].rows).toHaveLength(600);
    expect(groups(items)[0].summary).toBe("读取 6 个文件（a.ts、b.ts 等）、搜索 200 次、运行 200 条命令 · 共 600 项");
    expect(elapsed).toBeLessThan(500);
  });
});

describe("time dividers", () => {
  it("adds a divider when the day changes even if the gap is short", () => {
    const late = new Date(2026, 11, 4, 23, 55).getTime();
    const early = new Date(2026, 11, 5, 0, 2).getTime();
    const items = groupHistory([
      { kind: "user", id: "a", at: late, text: "睡前再跑一次" },
      { kind: "user", id: "b", at: early, text: "跑完了吗" },
    ]);
    expect(items.map((item) => item.type)).toEqual(["received", "divider", "received"]);
    expect(items[1]).toMatchObject({ type: "divider", label: formatClock(early) });
  });

  it("does not add one within the same day under the gap", () => {
    const a = new Date(2026, 11, 4, 13, 0).getTime();
    const items = groupHistory([
      { kind: "user", id: "a", at: a, text: "1" },
      { kind: "user", id: "b", at: a + 5 * 60_000, text: "2" },
    ]);
    expect(items.some((item) => item.type === "divider")).toBe(false);
  });
});

describe("filterHistory", () => {
  const items = groupHistory(codingSession);

  it("只看收发：只留收到、发出和状态，去掉工具组和叙述", () => {
    expect(shape(filterHistory(items, "io"))).toEqual([
      "received:u1",
      "sent:a2",
      "state:s1",
      `divider:${formatClock(T0 + 1562_000)}`,
      "received:u2",
      "state:s2",
      "sent:a4",
      "state:s3",
    ]);
  });

  it("只看改动：只留改文件的步骤，摘要按留下的重算", () => {
    expect(shape(filterHistory(items, "edits"))).toEqual(["group:编辑 2 个文件（index.ts、README.md） · 共 2 项"]);
  });

  it("只看出错：失败步骤和出错状态", () => {
    expect(shape(filterHistory(items, "errors"))).toEqual(["group:运行 pnpm build 2>&1 | tail -20"]);
    const failed = groupHistory(failedTurn);
    expect(shape(filterHistory(failed, "errors"))).toEqual(["group:运行 pnpm deploy:staging", "state:fs1"]);
  });

  it("全部：原样返回（新数组）", () => {
    const all = filterHistory(items, "all");
    expect(all).toEqual(items);
    expect(all).not.toBe(items);
  });

  it("没有内容跟着的时间分隔被去掉", () => {
    const events: ActivityEvent[] = [
      { kind: "user", id: "u1", at: 0, text: "a" },
      { kind: "tool", id: "t", at: 60 * 60_000, name: "read_file", args: { path: "a" }, status: "ok" },
    ];
    expect(shape(filterHistory(groupHistory(events), "io"))).toEqual(["received:u1"]);
  });
});
