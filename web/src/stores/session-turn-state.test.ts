import { createStore } from "jotai";
import { describe, expect, it } from "vitest";
import { settleStoppingTurn, TURN_SETTLE_MS } from "@/lib/session-workspace";
import { chatRuntimeBySessionAtom, createEmptyChatRuntime } from "./chat";
import { readSessionTurnState } from "./session-turn-state";
import { beginStoppingTurnAtom } from "./stopping-turn";

describe("按会话 key 读回复状态（改工作目录用）", () => {
  it("选文件夹时切到了正在回复的对话 B：A 的改动仍按 A 自己的状态判断", async () => {
    const store = createStore();
    store.set(chatRuntimeBySessionAtom, {
      "gw-a": { ...createEmptyChatRuntime(), streamStatus: "complete" },
      "gw-b": { ...createEmptyChatRuntime(), streamStatus: "streaming" },
    });

    const a = readSessionTurnState(store, "gw-a");
    expect(a).toEqual({ busy: false, stop: undefined });
    await expect(settleStoppingTurn(a.stop, a.busy)).resolves.toEqual({ busy: false, settleMs: TURN_SETTLE_MS });

    const b = readSessionTurnState(store, "gw-b");
    expect(b.busy).toBe(true);
    await expect(settleStoppingTurn(b.stop, b.busy)).resolves.toEqual({ busy: true, settleMs: 0 });
  });

  it("B 刚点了停止：只有 B 要等收尾，A 不受影响", async () => {
    const store = createStore();
    store.set(chatRuntimeBySessionAtom, {
      "gw-a": { ...createEmptyChatRuntime(), streamStatus: "idle" },
      "gw-b": { ...createEmptyChatRuntime(), streamStatus: "streaming" },
    });
    const stop = store.set(beginStoppingTurnAtom, "gw-b");

    expect(readSessionTurnState(store, "gw-a").stop).toBeUndefined();
    const b = readSessionTurnState(store, "gw-b");
    expect(b.stop).toBe(stop);
    const settled = settleStoppingTurn(b.stop, b.busy);
    stop.finish("finished");
    await expect(settled).resolves.toEqual({ busy: false, settleMs: TURN_SETTLE_MS });
    expect(readSessionTurnState(store, "gw-b").stop).toBeUndefined();
  });

  it("没有 key、或 store 里没有这个对话：当作不在回复", () => {
    const store = createStore();
    expect(readSessionTurnState(store, "")).toEqual({ busy: false });
    expect(readSessionTurnState(store, "gw-none")).toEqual({ busy: false, stop: undefined });
  });
});
