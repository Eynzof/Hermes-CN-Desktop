import { afterEach, describe, expect, it, vi } from "vitest";
import { submitRecoverablePrompt, type PromptNotice } from "./prompt-delivery";
import type { GatewayDispatchObserver } from "./gateway-client";

type Send = (dispatch: GatewayDispatchObserver, retry: boolean) => Promise<void>;
function run(send: Send, delivered = vi.fn(async () => false)) {
  let notice: PromptNotice | null = null;
  const recovered = vi.fn();
  const failed = vi.fn();
  const confirmDelivery = submitRecoverablePrompt({ send, wasDelivered: delivered, recovered, failed, show: (next) => { notice = next; } });
  return { current: () => notice, recovered, failed, confirmDelivery };
}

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
