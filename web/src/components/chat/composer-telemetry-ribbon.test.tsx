// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ContextInventoryResult } from "@hermes/protocol";
import {
  ComposerContextCapsule,
  contextCapsuleTier,
  formatCompactTokens,
  formatStopwatch,
  resolveCacheHitPct,
  summarizeConversationTelemetry,
  summarizeCurrentTurnTelemetry,
} from "./composer-telemetry-ribbon";
import type { ComposerTelemetryProps } from "./composer-types";
import { GooseComposer } from "./goose-composer";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  inventoryState: undefined as unknown,
  refetch: vi.fn(),
  saveThreshold: vi.fn(),
}));

vi.mock("@/hooks/use-context-inventory", () => ({
  useContextInventory: () => ({
    state: mocks.inventoryState,
    isError: false,
    refetch: mocks.refetch,
  }),
  useContextItemText: () => ({ data: { text: "", masked: false }, isError: false }),
  useSaveCompressionThreshold: () => ({ mutate: mocks.saveThreshold, isPending: false, isError: false }),
}));

vi.mock("@/hooks/use-context-toggles", () => ({
  useContextToggles: () => ({
    toggleFor: () => null,
    closedToolsets: [],
    error: "",
  }),
}));

vi.mock("@/hooks/use-config", () => ({
  useConfig: () => ({ data: { compression: { threshold: 0.8 } } }),
}));

let root: Root;
let host: HTMLElement;

function renderNode(node: React.ReactElement) {
  act(() => {
    root.render(<MemoryRouter>{node}</MemoryRouter>);
  });
}

function makeTelemetry(overrides: Partial<ComposerTelemetryProps> = {}): ComposerTelemetryProps {
  return {
    running: true,
    turns: 2,
    steps: 6,
    elapsedMsOverride: 12_400,
    sessionUsage: {
      model: "huihui-qwen4-35b-a3b",
      input: 64_200,
      output: 7_400,
      prompt: 64_200,
      completion: 7_400,
      total: 71_600,
      cache_read: 53_928,
      cache_hit_pct: 84,
      avg_tps: 315.2,
      avg_latency_s: 1.4,
      context_used: 47_100,
      context_max: 262_000,
      context_percent: 18,
    },
    contextUsage: {
      used: 47_100,
      max: 262_000,
      percent: 18,
      model: "huihui-qwen4-35b-a3b",
    },
    showCompressCommand: true,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.inventoryState = {
    status: "ready",
    detailed: true,
    sessionId: "sess-1",
    data: ContextInventoryResult.parse({
      status: "ready",
      model: "huihui-qwen4-35b-a3b",
      context_max: 262_000,
      context_used: 225_300,
      groups: [
        { id: "system_prompt", tokens: 31_400, items: [] },
        { id: "conversation", tokens: 125_800, items: [] },
        { id: "tools", tokens: 68_100, items: [] },
      ],
      compression: {
        enabled: true,
        threshold_tokens: 210_000,
        min_threshold_percent: 75,
        count: 0,
        last_at: null,
      },
    }),
  };
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("composer-telemetry-ribbon helpers", () => {
  it("formats compact tokens, stopwatches, cache hit ratios, and 3-tier thresholds", () => {
    expect(formatCompactTokens(71_600)).toBe("71.6K");
    expect(formatCompactTokens(225_300)).toBe("225K");
    expect(formatCompactTokens(1_250_000)).toBe("1.3M");
    expect(formatCompactTokens(850)).toBe("850");
    expect(formatStopwatch(12_400)).toBe("12.4s");
    expect(formatStopwatch(75_000)).toBe("1m15s");

    expect(contextCapsuleTier(18)).toBe("normal");
    expect(contextCapsuleTier(79.9)).toBe("normal");
    expect(contextCapsuleTier(80)).toBe("warning");
    expect(contextCapsuleTier(94.9)).toBe("warning");
    expect(contextCapsuleTier(95)).toBe("danger");
    expect(contextCapsuleTier(100)).toBe("danger");

    expect(resolveCacheHitPct({ cache_hit_pct: 84 })).toBe(84);
    expect(resolveCacheHitPct({ prompt: 10_000, cache_read: 6_500 })).toBe(65);
    expect(resolveCacheHitPct({ prompt: 10_000, cache_read: 0 })).toBeUndefined();
    expect(resolveCacheHitPct(null, null)).toBeUndefined();
  });

  it("summarizes conversation turns, tool steps, and fallback tok/s", () => {
    const summary = summarizeConversationTelemetry(
      [
        { id: "u1", role: "user", createdAt: 1, text: "hi" },
        {
          id: "a1",
          role: "assistant",
          createdAt: 2,
          tools: [
            { tool_id: "t1", name: "read_file", status: "done", startedAt: 1 },
            { tool_id: "t2", name: "grep", status: "done", startedAt: 2 },
          ],
          stats: { tokPerSec: 288.4 },
        },
        { id: "u2", role: "user", createdAt: 3, text: "next" },
      ],
      { tool_call_count: 5 },
    );
    expect(summary).toEqual({ turns: 2, steps: 5, fallbackAvgTps: 288.4 });
  });

  it("summarizes current-turn steps separately from historical turns and distinguishes awaiting-response state", () => {
    const awaitingTurn = summarizeCurrentTurnTelemetry([
      { id: "u1", role: "user", createdAt: 1, text: "历史提问" },
      {
        id: "a1",
        role: "assistant",
        createdAt: 2,
        status: "complete",
        text: "历史回答",
        tools: [
          { tool_id: "t1", name: "read_file", status: "done", startedAt: 1 },
          { tool_id: "t2", name: "grep", status: "done", startedAt: 2 },
        ],
      },
      { id: "u2", role: "user", createdAt: 100, text: "在吗" },
      {
        id: "a2",
        role: "assistant",
        createdAt: 100,
        status: "streaming",
        blocks: [{ type: "progress", text: "正在唤醒 Hermes…" }],
      },
    ]);
    expect(awaitingTurn).toEqual({ steps: 0, awaitingFirstOutput: true });

    const activeToolsTurn = summarizeCurrentTurnTelemetry([
      { id: "u1", role: "user", createdAt: 1, text: "历史提问" },
      {
        id: "a1",
        role: "assistant",
        createdAt: 2,
        status: "complete",
        text: "历史回答",
        tools: [{ tool_id: "t1", name: "read_file", status: "done", startedAt: 1 }],
      },
      { id: "u2", role: "user", createdAt: 100, text: "帮我查一下" },
      {
        id: "a2",
        role: "assistant",
        createdAt: 100,
        status: "streaming",
        tools: [{ tool_id: "t3", name: "search", status: "running", startedAt: 105 }],
      },
    ]);
    expect(activeToolsTurn).toEqual({ steps: 1, awaitingFirstOutput: false });
  });
});

describe("ComposerContextCapsule (retired full-width ribbon -> v3 micro-capsule)", () => {
  it("stays completely hidden for a blank new conversation (0 turns and idle)", () => {
    renderNode(
      <ComposerContextCapsule
        telemetry={makeTelemetry({ running: false, turns: 0, steps: 0 })}
      />,
    );
    expect(host.querySelector('[data-testid="telemetry-context-capsule"]')).toBeNull();
    expect(host.querySelector('[data-testid="composer-telemetry-ribbon"]')).toBeNull();
  });

  it("renders compact context micro-capsule with ring + 上下文 + percent and zero outer token/chevron clutter", () => {
    renderNode(<ComposerContextCapsule telemetry={makeTelemetry()} />);

    expect(host.querySelector('[data-testid="composer-telemetry-ribbon"]')).toBeNull();
    expect(host.querySelector('[data-testid="telemetry-collapse-btn"]')).toBeNull();

    const capsule = host.querySelector('[data-testid="telemetry-context-capsule"]');
    expect(capsule).not.toBeNull();
    expect(capsule?.getAttribute("data-tier")).toBe("normal");
    expect(capsule?.textContent).toContain("上下文");
    expect(capsule?.textContent).toContain("18%");
    expect(capsule?.textContent).not.toContain("71.6K");
    expect(capsule?.textContent).not.toContain("tok/s");
    expect(capsule?.textContent).not.toContain("运行中");
  });

  it("applies warning (80%-94%) and danger (>=95%) tiers to the context micro-capsule", () => {
    renderNode(
      <ComposerContextCapsule
        telemetry={makeTelemetry({
          running: false,
          contextUsage: { used: 225_300, max: 262_000, percent: 86 },
        })}
      />,
    );
    const warnCapsule = host.querySelector('[data-testid="telemetry-context-capsule"]');
    expect(warnCapsule?.getAttribute("data-tier")).toBe("warning");
    expect(warnCapsule?.textContent).toContain("86%");

    renderNode(
      <ComposerContextCapsule
        telemetry={makeTelemetry({
          running: false,
          contextUsage: { used: 251_500, max: 262_000, percent: 96 },
        })}
      />,
    );
    const dangerCapsule = host.querySelector('[data-testid="telemetry-context-capsule"]');
    expect(dangerCapsule?.getAttribute("data-tier")).toBe("danger");
    expect(dangerCapsule?.textContent).toContain("96%");
  });

  it("opens rich context breakdown popover with telemetry grid and one-click /compress", async () => {
    const onCompress = vi.fn(async () => {});
    renderNode(
      <ComposerContextCapsule
        telemetry={makeTelemetry({
          running: false,
          contextUsage: { used: 225_300, max: 262_000, percent: 86, model: "huihui-qwen4-35b-a3b" },
          contextInspector: {
            key: "sess-1",
            resolveSession: async () => "sess-1",
            onCompress,
          },
        })}
      />,
    );

    const capsule = host.querySelector<HTMLButtonElement>('[data-testid="telemetry-context-capsule"]');
    expect(capsule).not.toBeNull();

    await act(async () => {
      capsule!.click();
    });

    const popover = document.body.querySelector('[role="dialog"][aria-label="上下文窗口"]');
    expect(popover).not.toBeNull();
    expect(popover?.textContent).toContain("上下文窗口");
    expect(popover?.textContent).toContain("累计输入");
    expect(popover?.textContent).toContain("累计输出");
    expect(popover?.textContent).toContain("缓存命中");
    expect(popover?.textContent).toContain("平均速率");
    expect(popover?.textContent).toContain("会话轮次");

    const compressBtn = [...(popover?.querySelectorAll("button") ?? [])].find((btn) =>
      btn.textContent?.includes("立即压缩"),
    );
    expect(compressBtn).toBeDefined();
    await act(async () => {
      compressBtn!.click();
    });
    expect(onCompress).toHaveBeenCalledTimes(1);
  });

  it("integrates into GooseComposer as a top-right floating peer capsule without the retired ribbon", () => {
    const telemetry = makeTelemetry({ running: false });
    renderNode(
      <GooseComposer
        telemetry={telemetry}
        contextUsage={telemetry.contextUsage}
      />,
    );

    expect(host.querySelector('[data-has-ribbon="true"]')).toBeNull();
    expect(host.querySelector('[data-testid="composer-telemetry-ribbon"]')).toBeNull();
    expect(host.querySelector('[data-testid="composer-peer-capsules"]')).not.toBeNull();
    expect(host.querySelectorAll('button[aria-label="上下文窗口"]')).toHaveLength(1);
  });

  it("renders GooseComposer cleanly with zero capsules on a blank conversation", () => {
    renderNode(
      <GooseComposer
        telemetry={makeTelemetry({ running: false, turns: 0, steps: 0 })}
        contextUsage={{ used: 0, max: 262_000, percent: 0 }}
      />,
    );

    expect(host.querySelector('[data-testid="composer-peer-capsules"]')).toBeNull();
    expect(host.querySelectorAll('button[aria-label="上下文窗口"]')).toHaveLength(0);
  });
});
