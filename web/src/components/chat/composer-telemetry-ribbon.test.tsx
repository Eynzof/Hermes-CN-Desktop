// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ContextInventoryResult } from "@hermes/protocol";
import { writeUiValue } from "@/lib/ui-store";
import {
  COMPOSER_TELEMETRY_COLLAPSED_KEY,
  ComposerTelemetryRibbon,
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
  writeUiValue(COMPOSER_TELEMETRY_COLLAPSED_KEY, false);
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
  writeUiValue(COMPOSER_TELEMETRY_COLLAPSED_KEY, false);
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
});

describe("ComposerTelemetryRibbon", () => {
  it("stays completely hidden for a blank new conversation (0 turns and idle)", () => {
    renderNode(
      <ComposerTelemetryRibbon
        standalone
        telemetry={makeTelemetry({ running: false, turns: 0, steps: 0 })}
      />,
    );
    expect(host.querySelector('[data-testid="composer-telemetry-ribbon"]')).toBeNull();
    expect(host.querySelector('[data-testid="composer-telemetry-ear"]')).toBeNull();
  });

  it("renders running telemetry with status dot, turns/steps, stopwatch, bold tok/s, cache hit, and context capsule", () => {
    renderNode(<ComposerTelemetryRibbon standalone telemetry={makeTelemetry()} />);

    const ribbon = host.querySelector('[data-testid="composer-telemetry-ribbon"]');
    expect(ribbon?.getAttribute("data-state")).toBe("running");
    expect(ribbon?.textContent).toContain("运行中");
    expect(ribbon?.textContent).toContain("2 轮 6 步");
    expect(ribbon?.textContent).toContain("12.4s");
    expect(ribbon?.textContent).toContain("315 tok/s");
    expect(ribbon?.textContent).toContain("71.6K tok");
    expect(ribbon?.textContent).toContain("缓存 84%");

    const capsule = host.querySelector('[data-testid="telemetry-context-capsule"]');
    expect(capsule?.getAttribute("data-tier")).toBe("normal");
    expect(capsule?.textContent).toContain("18%");
  });

  it("de-emphasizes cleanly in idle state without hiding the ribbon or showing running indicator/stopwatch", () => {
    renderNode(
      <ComposerTelemetryRibbon
        standalone
        telemetry={makeTelemetry({ running: false, turns: 2, steps: 6 })}
      />,
    );

    const ribbon = host.querySelector('[data-testid="composer-telemetry-ribbon"]');
    expect(ribbon?.getAttribute("data-state")).toBe("idle");
    expect(ribbon?.textContent).not.toContain("运行中");
    expect(host.querySelector('[data-testid="telemetry-stopwatch"]')).toBeNull();
    expect(ribbon?.textContent).toContain("2 轮 6 步");
    expect(ribbon?.textContent).toContain("315 tok/s");
    expect(ribbon?.textContent).toContain("71.6K tok");
    expect(ribbon?.textContent).toContain("缓存 84%");
  });

  it("applies warning (80%-94%) and danger (>=95%) tiers to the context ring capsule", () => {
    renderNode(
      <ComposerTelemetryRibbon
        standalone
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
      <ComposerTelemetryRibbon
        standalone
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

  it("omits cache hit readout when the model has no cache hits", () => {
    renderNode(
      <ComposerTelemetryRibbon
        standalone
        telemetry={makeTelemetry({
          sessionUsage: {
            input: 12_000,
            output: 3_200,
            total: 15_200,
            cache_read: 0,
            avg_tps: 142,
          },
          sessionTotals: null,
        })}
      />,
    );

    expect(host.querySelector('[data-testid="telemetry-cache"]')).toBeNull();
    expect(host.textContent).not.toContain("缓存");
    expect(host.textContent).toContain("15.2K tok");
  });

  it("collapses manually to a compact top-right ear tab and expands back on click", () => {
    renderNode(<ComposerTelemetryRibbon standalone telemetry={makeTelemetry({ running: false })} />);

    const collapseBtn = host.querySelector<HTMLButtonElement>('[data-testid="telemetry-collapse-btn"]');
    expect(collapseBtn).not.toBeNull();

    act(() => {
      collapseBtn!.click();
    });

    expect(host.querySelector('[data-testid="composer-telemetry-ribbon"]')).toBeNull();
    const ear = host.querySelector('[data-testid="composer-telemetry-ear"]');
    expect(ear).not.toBeNull();
    expect(ear?.textContent).toContain("71.6K");
    expect(ear?.textContent).toContain("18%");

    const expandBtn = ear!.querySelector<HTMLButtonElement>('button[aria-label="展开状态条"]');
    expect(expandBtn).not.toBeNull();
    act(() => {
      expandBtn!.click();
    });

    expect(host.querySelector('[data-testid="composer-telemetry-ribbon"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="composer-telemetry-ear"]')).toBeNull();
  });

  it("opens context popover directly from the collapsed ear tab", async () => {
    renderNode(
      <ComposerTelemetryRibbon
        standalone
        telemetry={makeTelemetry({
          running: false,
          collapsed: true,
          contextUsage: { used: 47_100, max: 262_000, percent: 18, model: "huihui-qwen4-35b-a3b" },
        })}
      />,
    );

    const earContextBtn = host.querySelector<HTMLButtonElement>('[data-testid="telemetry-ear-context"]');
    expect(earContextBtn).not.toBeNull();
    await act(async () => {
      earContextBtn!.click();
    });

    const popover = document.body.querySelector('[role="dialog"][aria-label="上下文窗口"]');
    expect(popover).not.toBeNull();
    expect(popover?.textContent).toContain("上下文窗口占用");
    expect(popover?.textContent).toContain("18%");
  });

  it("opens context breakdown popover with one-click /compress when clicking the context capsule", async () => {
    const onCompress = vi.fn(async () => {});
    renderNode(
      <ComposerTelemetryRibbon
        standalone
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
    expect(popover?.textContent).toContain("平均速率");

    const compressBtn = [...(popover?.querySelectorAll("button") ?? [])].find((btn) =>
      btn.textContent?.includes("立即压缩"),
    );
    expect(compressBtn).toBeDefined();
    await act(async () => {
      compressBtn!.click();
    });
    expect(onCompress).toHaveBeenCalledTimes(1);
  });

  it("integrates into GooseComposer as a unified top ribbon without a bottom-toolbar context ring", () => {
    const telemetry = makeTelemetry({ running: false });
    renderNode(
      <GooseComposer
        telemetry={telemetry}
        contextUsage={telemetry.contextUsage}
      />,
    );

    expect(host.querySelector('[data-has-ribbon="true"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="composer-telemetry-ribbon"]')).not.toBeNull();
    // Only the ribbon's context capsule should carry aria-label="上下文窗口" (legacy bottom ring removed).
    expect(host.querySelectorAll('button[aria-label="上下文窗口"]')).toHaveLength(1);
  });

  it("renders GooseComposer cleanly with zero ribbon and zero ear tab on a blank conversation", () => {
    renderNode(
      <GooseComposer
        telemetry={makeTelemetry({ running: false, turns: 0, steps: 0 })}
        contextUsage={{ used: 0, max: 262_000, percent: 0 }}
      />,
    );

    expect(host.querySelector('[data-has-ribbon="true"]')).toBeNull();
    expect(host.querySelector('[data-testid="composer-telemetry-ribbon"]')).toBeNull();
    expect(host.querySelector('[data-testid="composer-telemetry-ear"]')).toBeNull();
    expect(host.querySelectorAll('button[aria-label="上下文窗口"]')).toHaveLength(0);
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
          { tool_id: "t3", name: "read_file", status: "done", startedAt: 3 },
          { tool_id: "t4", name: "read_file", status: "done", startedAt: 4 },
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
        tools: [
          { tool_id: "t1", name: "read_file", status: "done", startedAt: 1 },
          { tool_id: "t2", name: "grep", status: "done", startedAt: 2 },
        ],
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

  it("does not mislead users with historical cumulative steps while a new Bot Chat turn is waiting for first response", () => {
    renderNode(
      <ComposerTelemetryRibbon
        standalone
        telemetry={makeTelemetry({
          running: true,
          turns: 2,
          steps: 4,
          currentTurnSteps: 0,
          awaitingFirstOutput: true,
          elapsedMsOverride: 9_500,
        })}
      />,
    );

    const ribbon = host.querySelector('[data-testid="composer-telemetry-ribbon"]');
    expect(ribbon?.getAttribute("data-phase")).toBe("waiting");
    expect(ribbon?.textContent).toContain("等待响应");
    expect(ribbon?.textContent).toContain("第 2 轮");
    expect(ribbon?.textContent).not.toContain("2 轮 4 步");
    expect(ribbon?.textContent).not.toContain("4 步");

    // Once the current turn executes 2 tool steps, show current-turn step count (not historical cumulative 6).
    renderNode(
      <ComposerTelemetryRibbon
        standalone
        telemetry={makeTelemetry({
          running: true,
          turns: 2,
          steps: 6,
          currentTurnSteps: 2,
          awaitingFirstOutput: false,
          elapsedMsOverride: 18_000,
        })}
      />,
    );
    expect(ribbon?.getAttribute("data-phase")).toBe("running");
    expect(ribbon?.textContent).toContain("运行中");
    expect(ribbon?.textContent).toContain("本轮 2 步");
    expect(ribbon?.textContent).not.toContain("6 步");

    // Once finished (idle), cumulative session totals remain visible.
    renderNode(
      <ComposerTelemetryRibbon
        standalone
        telemetry={makeTelemetry({
          running: false,
          turns: 2,
          steps: 6,
          currentTurnSteps: 2,
          awaitingFirstOutput: false,
        })}
      />,
    );
    expect(ribbon?.textContent).toContain("2 轮 6 步");
  });
});
