import { afterEach, describe, expect, it, vi } from "vitest";
import { hasPromptReceipt, submitRecoverablePrompt, type PromptNotice } from "./prompt-delivery";
import type { GatewayDispatchObserver } from "./gateway-client";

type Send = (dispatch: GatewayDispatchObserver, retry: boolean) => Promise<void>;
function run(send: Send, delivered = vi.fn(async () => false)) {
  let notice: PromptNotice | null = null;
  const recovered = vi.fn();
  const failed = vi.fn();
  const confirmDelivery = submitRecoverablePrompt({ send, wasDelivered: delivered, recovered, failed, show: (next) => { notice = next; } });
  return { current: () => notice, recovered, failed, confirmDelivery };
}

describe("首轮历史记录", () => {
  const prompt = new Set(["原始内容"]);
  const user = { id: 1, session_id: "s1", role: "user", content: "原始内容" };
  it("匹配新会话首个原始用户回合，忽略模型切换提示", () => {
    expect(hasPromptReceipt([{ ...user, display_kind: "model_switch", content: "模型已切换" }, user], "s1", null, prompt)).toBe(true);
  });
  it("排除其他会话、后续相同文字和经过改写的文本", () => {
    expect(hasPromptReceipt([user], "different", null, prompt)).toBe(false);
    expect(hasPromptReceipt([{ ...user, content: "另一条" }, user], "s1", null, prompt)).toBe(false);
    expect(hasPromptReceipt([user], "s1", 2, prompt)).toBe(false);
    expect(hasPromptReceipt([{ ...user, content: "已扩展：原始内容" }], "s1", null, prompt)).toBe(false);
  });
  it("已有会话只认已知边界之后的第一个用户回合", () => {
    const boundary = { ...user, id: 2, role: "assistant", content: "旧回复" };
    const next = { ...user, id: 4 };
    const old = [user, boundary];
    expect(hasPromptReceipt(old, "s1", 2, prompt)).toBe(false);
    expect(hasPromptReceipt([...old, next], "s1", undefined, prompt)).toBe(false);
    expect(hasPromptReceipt([next], "s1", 2, prompt)).toBe(false);
    expect(hasPromptReceipt([...old, { ...user, id: 3, display_kind: "model_switch" }, next], "s1", 2, prompt)).toBe(true);
    expect(hasPromptReceipt([...old, { ...next, content: "另一轮" }, next], "s1", 2, prompt)).toBe(false);
  });
});

describe("消息送达状态", () => {
  afterEach(() => vi.useRealTimers());
  it("发送前失败可手动重新发送，连续点击只送一次", async () => {
    const writes = vi.fn();
    const send = vi.fn<Send>(async (dispatch, retry) => {
      if (!retry) throw Error("未连接");
      dispatch.beforeSend(); writes(); dispatch.onDispatched();
    });
    const flow = run(send);
    await vi.waitFor(() => expect(flow.current()?.status).toBe("unsent"));
    const action = flow.current()!.resend;
    await Promise.all([action(), action()]);
    expect(send).toHaveBeenCalledTimes(2);
    expect(writes).toHaveBeenCalledTimes(1);
    expect(flow.current()).toBe(null);
  });

  it("发送后失去回执，已落盘的消息恢复且无需再次发送", async () => {
    const send = vi.fn<Send>(async (d) => { d.onDispatched(); throw Error("timeout"); });
    const flow = run(send, vi.fn(async () => true));
    await vi.waitFor(() => expect(flow.recovered).toHaveBeenCalledOnce());
    expect(send).toHaveBeenCalledOnce();
    expect(flow.current()).toBe(null);
  });

  it("空历史保留不确定状态，重新发送前再次发现送达后停止", async () => {
    const delivered = vi.fn(async () => false);
    const send = vi.fn<Send>(async (d) => { d.onDispatched(); throw Error("closed"); });
    const flow = run(send, delivered);
    await vi.waitFor(() => expect(flow.current()?.status).toBe("uncertain"));
    await flow.current()!.check();
    expect(flow.current()?.status).toBe("uncertain");
    delivered.mockResolvedValue(true);
    await flow.current()!.resend();
    expect(send).toHaveBeenCalledOnce();
    expect(flow.recovered).toHaveBeenCalledOnce();
  });

  it("确认前一直没有结果，用户手动重发才开始第二次尝试", async () => {
    const send = vi.fn<Send>(async (d, retry) => {
      d.beforeSend(); d.onDispatched(); if (!retry) throw Error("timeout");
    });
    const flow = run(send);
    await vi.waitFor(() => expect(flow.current()?.status).toBe("uncertain"));
    const retry = flow.current()!.resend;
    await Promise.all([retry(), retry()]);
    expect(send).toHaveBeenCalledTimes(2);
    expect(flow.current()).toBe(null);
  });

  it.each(["check", "resend"] as const)("核对期间收到迟到的送达记录，%s 不再恢复错误或发第二次", async (action) => {
    const send = vi.fn<Send>(async (d) => { d.onDispatched(); throw Error("timeout"); });
    const delivered = vi.fn(async () => false);
    const flow = run(send, delivered);
    await vi.waitFor(() => expect(flow.current()?.status).toBe("uncertain"));
    let finish!: (result: boolean) => void;
    delivered.mockImplementationOnce(() => new Promise<boolean>((resolve) => { finish = resolve; }));
    const pending = flow.current()![action]();
    flow.confirmDelivery();
    finish(false);
    await pending;
    expect(flow.current()).toBe(null);
    expect(send).toHaveBeenCalledOnce();
    expect(flow.recovered).toHaveBeenCalledOnce();
  });

  it("准备超时后，原任务即使随后恢复也不能再写入连接", async () => {
    vi.useFakeTimers();
    let finish!: () => void;
    const writes = vi.fn();
    const flow = run(async (d, retry) => {
      if (!retry) await new Promise<void>((resolve) => { finish = resolve; });
      d.beforeSend(); writes(); d.onDispatched();
    });
    await vi.advanceTimersByTimeAsync(60_001);
    expect(flow.current()?.status).toBe("unsent");
    await flow.current()!.resend();
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(writes).toHaveBeenCalledTimes(1);
    expect(flow.current()).toBe(null);
  });
});
