import { beforeEach, describe, expect, it, vi } from "vitest";
import { createStore } from "jotai";
import type { GatewayEvent } from "@hermes/protocol";
import { recordUiTurnStats, getUiTurnStats, type UiTurnStats } from "@/lib/ui-store";
import { buildTokenUsageTelemetryPayload } from "@/lib/telemetry";
import { deriveAssistantStats } from "@/components/chat/message-adapter";
import { __resetTurnUsageBaselinesForTests, applyGatewayEventAtom, chatRuntimeBySessionAtom } from "./chat";

vi.mock("@/lib/ui-store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/ui-store")>();
  return {
    ...actual,
    recordUiTurnStats: vi.fn(),
    getUiTurnStats: vi.fn(),
  };
});

const mockedRecord = vi.mocked(recordUiTurnStats);
const mockedGetTurnStats = vi.mocked(getUiTurnStats);

const ev = (sessionId: string, type: string, payload: Record<string, unknown> = {}) =>
  ({ type, session_id: sessionId, payload }) as GatewayEvent;

/** 旧内核 message.complete 的 usage：会话累计值。 */
function cumulative(total: number, calls: number) {
  return { model: "gpt-5", input: Math.round(total * 0.8), output: total - Math.round(total * 0.8), total, calls };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function recorded(): UiTurnStats[] {
  // 同一行可能被 upsert 多次：取每个 id 最后一次写入。
  const byId = new Map<string, UiTurnStats>();
  for (const [row] of mockedRecord.mock.calls) byId.set(row.id, row);
  return [...byId.values()];
}

async function runTurn(
  store: ReturnType<typeof createStore>,
  sessionId: string,
  text: string,
  payload: Record<string, unknown>,
): Promise<void> {
  // 助手消息 id 是 live-assistant-<毫秒>。CI 机器快，同一会话两轮可能落在同一毫秒，
  // id 相同，后一轮的统计行就覆盖了前一轮。每轮开始前等时钟走过一毫秒。
  const startedAt = Date.now();
  while (Date.now() === startedAt) await new Promise((resolve) => setTimeout(resolve, 1));
  store.set(applyGatewayEventAtom, ev(sessionId, "message.start"));
  store.set(applyGatewayEventAtom, ev(sessionId, "message.delta", { text }));
  store.set(applyGatewayEventAtom, ev(sessionId, "message.complete", { text, status: "complete", ...payload }));
  await flush();
}

beforeEach(() => {
  __resetTurnUsageBaselinesForTests();
  mockedRecord.mockReset();
  mockedRecord.mockResolvedValue(undefined);
  mockedGetTurnStats.mockReset();
  mockedGetTurnStats.mockResolvedValue([]);
});

describe("turn_stats 存单轮用量（不再把会话累计值重复相加）", () => {
  it("旧内核只给累计值时按差值存，三轮会话合计等于最后一次的累计值", async () => {
    const store = createStore();
    await runTurn(store, "s-delta", "一", { usage: cumulative(100, 1) });
    await runTurn(store, "s-delta", "二", { usage: cumulative(250, 3) });
    await runTurn(store, "s-delta", "三", { usage: cumulative(450, 4) });

    const rows = recorded();
    expect(rows.map((row) => row.tokensTotal)).toEqual([100, 150, 200]);
    expect(rows.map((row) => row.apiCalls)).toEqual([1, 2, 1]);

    // 复现原来的错误：旧逻辑把每轮的累计值直接相加 → 100+250+450 = 800。
    const payload = buildTokenUsageTelemetryPayload(rows, { deviceId: "d", periodStartMs: 0, periodEndMs: 1 });
    expect(payload?.totals.total_tokens).toBe(450);
    expect(payload?.totals.turns).toBe(3);
  });

  it("计数归零（换了 agent）时取当前值", async () => {
    const store = createStore();
    await runTurn(store, "s-reset", "一", { usage: cumulative(300, 2) });
    await runTurn(store, "s-reset", "二", { usage: cumulative(40, 1) });
    expect(recorded().map((row) => row.tokensTotal)).toEqual([300, 40]);
  });

  it("新内核带 turn_usage 时直接用，并记下内核给的服务商", async () => {
    const store = createStore();
    await runTurn(store, "s-core", "一", {
      usage: cumulative(900, 5),
      turn_usage: { input: 70, output: 30, total: 100, reasoning: 1200, calls: 2, provider: "deepseek" },
    });
    const [row] = recorded();
    expect(row).toMatchObject({ tokensTotal: 100, tokensInput: 70, tokensOutput: 30, reasoningTokens: 1200, apiCalls: 2, provider: "deepseek" });
    expect((row!.metadata as Record<string, any>).turnUsage.scope).toBe("core");

    const liveMsg = store.get(chatRuntimeBySessionAtom)["s-core"]?.messages.find((m) => m.role === "assistant");
    expect(liveMsg?.metadata?.usage?.reasoningTokens).toBe(1200);
    const liveStats = liveMsg ? deriveAssistantStats(liveMsg) : undefined;
    expect(liveStats?.reasoningTokens).toBe(1200);
    expect(liveStats?.tokensOutput).toBe(180); // usage.output preserved without adding reasoningTokens
  });

  it("升级前的老会话找不到上一轮累计值时不写 token 列，埋点也不计", async () => {
    mockedGetTurnStats.mockResolvedValue([
      { id: "old", sessionId: "s-old", tokensTotal: 5_000, metadata: {} },
    ]);
    const store = createStore();
    await runTurn(store, "s-old", "一", { usage: cumulative(9_000, 9) });
    const [row] = recorded();
    expect(row!.tokensTotal).toBeUndefined();
    expect(buildTokenUsageTelemetryPayload([row!], { deviceId: "d", periodStartMs: 0, periodEndMs: 1 })).toBeNull();
  });

  it("重载后用本地上一轮记下的累计值做基线", async () => {
    mockedGetTurnStats.mockResolvedValue([
      {
        id: "prev",
        sessionId: "s-reload",
        completedAt: 10,
        metadata: { sessionUsage: { input: 800, output: 200, total: 1_000, cacheRead: 0, cacheWrite: 0, reasoning: 0, calls: 4 } },
      },
    ]);
    const store = createStore();
    await runTurn(store, "s-reload", "一", { usage: cumulative(1_300, 6) });
    expect(recorded()[0]).toMatchObject({ tokensTotal: 300, apiCalls: 2 });
  });
});

describe("completed assistant accounting", () => {
  it("uses the core model first, then the executed route ahead of stale session usage", async () => {
    const store = createStore();
    const executed_route = { provider: "openrouter", model: "gpt-4o" };
    await runTurn(store, "routing", "one", {
      usage: cumulative(100, 1), executed_route,
      turn_usage: { total: 100, provider: " deepseek ", model: " deepseek-v4 " },
    });
    await runTurn(store, "routing", "two", { usage: cumulative(140, 2), executed_route });
    expect(recorded()[0]).toMatchObject({
      provider: "deepseek", model: "deepseek-v4", metadata: { turnUsage: { model: "deepseek-v4" } },
    });
    expect(recorded()[1]).toMatchObject({ provider: "openrouter", model: "gpt-4o", tokensTotal: 40 });
    await runTurn(store, "routing", "three", { usage: cumulative(160, 3), executed_route: { provider: "openai" } });
    expect(recorded()[2]).toMatchObject({ provider: "openai", model: "gpt-5", tokensTotal: 20 });
  });

  it("ignores an empty completion, a completion without counters, and a replay of a settled turn", async () => {
    const store = createStore();
    const id = "empty";
    await runTurn(store, id, "one", { usage: cumulative(100, 1), turn_id: "settled" });
    expect(mockedRecord).toHaveBeenCalledTimes(1);
    store.set(applyGatewayEventAtom, ev(id, "message.complete", {
      turn_id: "settled", turn_usage: { total: 900 }, status: "complete",
    }));
    await flush();
    expect(mockedRecord).toHaveBeenCalledTimes(1);
    await runTurn(store, id, "", { turn_usage: { total: 800 }, status: "error" });
    await runTurn(store, id, "no usage", { usage: {}, turn_usage: null });
    expect(mockedRecord).toHaveBeenCalledTimes(1);
    expect(recorded()[0]?.tokensTotal).toBe(100);
  });
});
