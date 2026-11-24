// @vitest-environment jsdom
import { useCallback, useState } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { getGatewayClient } from "@/lib/gateway-client";
import { useSessionModelConfirmation } from "./use-session-model-confirmation";

function useReading(id: string, detail: { model: string } | null, read: () => Promise<{ model: string }>) {
  const [usage, setUsage] = useState<{ id: string; model: string }>();
  const refresh = useCallback(async () => {
    try { const value = await read(); setUsage({ id, ...value }); } catch { /* unavailable */ }
  }, [id, read]);
  return useSessionModelConfirmation({ profile: "profile", sessionId: id, detail, usage: usage?.id === id ? usage : null, refresh });
}

afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

it("恢复应答缺模型时，用会话读数提前解除等待，切换对话清除原模型", async () => {
  let resolve!: (usage: { model: string }) => void;
  const usage = vi.fn(() => new Promise<{ model: string }>((done) => { resolve = done; }));
  const view = renderHook(({ id }) => useReading(id, null, usage),
    { initialProps: { id: "one" } });
  let send!: Promise<string>;
  await act(async () => { send = view.result.current.confirm(async () => "one"); });
  expect(view.result.current.status).toBe("confirming");
  await act(async () => resolve({ model: "original" }));
  await expect(send).resolves.toBe("one");
  expect(view.result.current.model).toEqual({ model: "original" });
  view.rerender({ id: "two" });
  expect(view.result.current.model).toBeNull();
});

it.each([true, false])("两秒后照常发送，只在同一会话开始时再读模型；读取成功 %s", async (success) => {
  let start!: (event: { type: string; session_id: string }) => void;
  vi.spyOn(getGatewayClient(), "on").mockImplementation((type, cb) => {
    if (type === "message.start") start = cb;
    return () => {};
  });
  const usage = vi.fn<() => Promise<{ model: string }>>()
    .mockRejectedValueOnce(new Error("busy"))
    .mockImplementation(async () => { if (!success) throw new Error("offline"); return { model: "original" }; });
  vi.useFakeTimers();
  const view = renderHook(() => useReading("one", null, usage));
  const submitted = vi.fn();
  await act(async () => { void view.result.current.confirm(async () => "one").then(submitted); });
  await act(async () => vi.advanceTimersByTimeAsync(1999));
  expect(submitted).not.toHaveBeenCalled();
  expect(view.result.current.status).toBe("confirming");
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(submitted).toHaveBeenCalledExactlyOnceWith("one");
  expect(view.result.current.status).toBe("unknown");
  await act(async () => start({ type: "message.start", session_id: "other" }));
  expect(usage).toHaveBeenCalledTimes(1);
  await act(async () => start({ type: "message.start", session_id: "one" }));
  expect(usage).toHaveBeenCalledTimes(2);
  if (success) expect(view.result.current.model?.model).toBe("original");
  else expect(view.result.current.status).toBe("unknown");
});

it("等待期间详情返回即可继续，原会话的迟到读数不覆盖新会话", async () => {
  let finishRead!: (usage: { model: string }) => void;
  const read = vi.fn(() => new Promise<{ model: string }>((done) => { finishRead = done; }));
  const view = renderHook(({ id, model }: { id: string; model?: string }) =>
    useReading(id, model ? { model } : null, read),
  { initialProps: { id: "old" } as { id: string; model?: string } });
  let send!: Promise<string>;
  await act(async () => { send = view.result.current.confirm(async () => "old"); });
  view.rerender({ id: "old", model: "archived" });
  await expect(send).resolves.toBe("old");
  view.rerender({ id: "new" });
  await act(async () => finishRead({ model: "old-route" }));
  expect(view.result.current.model).toBeNull();
});

it("历史列表、运行中用量、持久详情按可信度提升；较低来源和加载中的用量不能覆盖", () => {
  const refresh = async () => {};
  type Sources = Parameters<typeof useSessionModelConfirmation>[0];
  const props: Sources = { profile: "a", sessionId: "one", history: "history", refresh };
  const view = renderHook((state: Sources) => useSessionModelConfirmation(state), { initialProps: props });
  expect(view.result.current.model?.model).toBe("history");
  view.rerender({ ...props, usage: { model: "profile-default", lazy: true } });
  expect(view.result.current.model?.model).toBe("history");
  view.rerender({ ...props, usage: { model: "live" } });
  expect(view.result.current.model?.model).toBe("live");
  view.rerender(props);
  expect(view.result.current.model?.model).toBe("live");
  view.rerender({ ...props, detail: { model: "persisted", provider: "service-a" }, usage: { model: "live" } });
  view.rerender({ ...props, usage: { model: "different" } });
  expect(view.result.current.model).toEqual({ model: "persisted", provider: "service-a" });
  view.rerender({ ...props, profile: "b", history: undefined, usage: { model: "default-b", hydrating: true } });
  expect(view.result.current.model).toBeNull();
});
