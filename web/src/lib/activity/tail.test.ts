import { describe, expect, it } from "vitest";
import { activitySteps } from "./steady";
import { tailView, withoutDelay } from "./tail";
import type { ActivityEvent } from "./types";

const last = (events: ActivityEvent[]) => {
  const steps = activitySteps(events);
  return steps[steps.length - 1] ?? null;
};
const user: ActivityEvent = { kind: "user", id: "u", at: 100, text: "跑一下检查" };

describe("tailView (§2.2)", () => {
  it("says the request is sent before anything happens", () => {
    expect(tailView(last([user]), null)).toEqual({ text: "已发送请求，等待模型响应", since: 100, tone: "running" });
    expect(tailView(null, null, 50)).toEqual({ text: "已发送请求，等待模型响应", since: 50, tone: "running" });
  });

  it("names the stage instead of the raw command", () => {
    const thinking = last([user, { kind: "reasoning", id: "r", at: 110, text: "先看脚本" }]);
    expect(tailView(thinking, null)).toMatchObject({ text: "正在思考…", since: 110 });
    const output = last([user, { kind: "assistant_text", id: "a", at: 120, text: "好的", final: true }]);
    expect(tailView(output, null)).toMatchObject({ text: "正在输出…", since: 120 });
    const command = last([user, { kind: "tool", id: "t", at: 130, name: "terminal", args: { command: "pnpm check" }, status: "running" }]);
    expect(tailView(command, null)).toMatchObject({ text: "正在执行工具", since: 130 });
    const described = last([
      user,
      { kind: "tool", id: "t", at: 130, name: "terminal", args: { command: "docker logs deko" }, description: "Check deko logs", status: "running" },
    ]);
    expect(tailView(described, null)).toMatchObject({ text: "Check deko logs" });
    const afterTool = last([
      user,
      { kind: "tool", id: "t", at: 130, name: "read_file", args: { path: "a.ts" }, status: "ok", durationMs: 20 },
    ]);
    expect(tailView(afterTool, null)).toMatchObject({ text: "正在思考…", since: 150 });
  });

  it("follows turn.phase before the first token and while retrying", () => {
    const thinking = last([user, { kind: "reasoning", id: "r", at: 110, text: "x" }]);
    expect(tailView(thinking, { phase: "waiting_first_token", text: "等待首个 token", since: 500 })).toEqual({
      text: "已发送请求，等待模型响应",
      since: 500,
      tone: "running",
    });
    expect(tailView(thinking, { phase: "rate_limited", text: "被限流，5 秒后重试", since: 500, retryInS: 5 })).toEqual({
      text: "被限流",
      since: 500,
      countdownTo: 5500,
      tone: "retrying",
    });
    expect(tailView(thinking, { phase: "compacting", text: "上下文压缩中", since: 500 })).toMatchObject({ text: "正在压缩上下文…" });
    expect(tailView(thinking, { phase: "streaming", text: "正在生成", since: 500 })).toMatchObject({ text: "正在思考…" });
  });

  it("drops the seconds from Core's retry text only while counting down", () => {
    expect(withoutDelay("被限流，12 秒后重试")).toBe("被限流");
    expect(withoutDelay("重试第 2 次（超时），5 秒后")).toBe("重试第 2 次（超时）");
    expect(withoutDelay("重试第 2 次, 1.5 秒后")).toBe("重试第 2 次");
    expect(withoutDelay("12 秒后重试")).toBe("12 秒后重试");
    expect(withoutDelay("连接模型中")).toBe("连接模型中");
    const thinking = last([user, { kind: "reasoning", id: "r", at: 110, text: "x" }]);
    // 没有倒计时就保留原话。
    expect(tailView(thinking, { phase: "retrying", text: "重试第 2 次（超时），5 秒后", since: 500 })).toMatchObject({
      text: "重试第 2 次（超时），5 秒后",
    });
  });

  it("keeps the running tool and the user wait over the phase", () => {
    const command = last([user, { kind: "tool", id: "t", at: 130, name: "terminal", args: { command: "x" }, status: "running" }]);
    expect(tailView(command, { phase: "connecting", text: "连接模型中", since: 500 })).toMatchObject({ text: "正在执行工具" });
    const waiting = last([user, { kind: "state", id: "w", at: 140, state: "waiting_user", detail: "要升级吗？" }]);
    expect(tailView(waiting, { phase: "connecting", text: "连接模型中", since: 500 })).toEqual({
      text: "等待你的决定：要升级吗？",
      tone: "waiting",
    });
  });
});
