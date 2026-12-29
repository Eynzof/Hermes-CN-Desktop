// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatToolItem } from "./chat-types";
import { isImportantToolCall } from "./tool-activity";
import { ToolActivity } from "./tool-trace";
import {
  STEADY_CANDIDATE_MS,
  STEADY_DWELL_MS,
  createSteadyActivityState,
  stepSteadyActivity,
  useSteadyActivity,
  type SteadyActivityInput,
} from "./use-steady-activity";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function SteadyHarness({
  input,
  active = true,
}: {
  input: SteadyActivityInput | null;
  active?: boolean;
}) {
  const shown = useSteadyActivity(input, active);
  return (
    <div data-testid="steady-out">
      <span data-testid="steady-label">{shown?.label ?? ""}</span>
      <span data-testid="steady-meta">{shown?.meta ?? ""}</span>
    </div>
  );
}

describe("stepSteadyActivity & useSteadyActivity", () => {
  it("coalesces rapid routine read/search flickers via dwell and candidate debounce", () => {
    let state = createSteadyActivityState(
      { key: "r1", label: "读取文件", meta: "a.ts", important: false },
      1_000,
    );

    // 100ms later: routine step r2 arrives -> blocked by dwell (1600) & candidate (1320).
    let res = stepSteadyActivity(
      state,
      { key: "r2", label: "搜索", meta: "foo", important: false },
      1_100,
    );
    state = res.state;
    expect(state.shown.key).toBe("r1");
    expect(res.nextCheckAt).toBe(1_000 + STEADY_DWELL_MS);

    // 180ms later: r2 vanishes and r3 arrives before r2 could take over -> r2 never flashed!
    res = stepSteadyActivity(
      state,
      { key: "r3", label: "读取文件", meta: "c.ts", important: false },
      1_280,
    );
    state = res.state;
    expect(state.shown.key).toBe("r1");

    // Once both dwell (1600) and r3 candidate (1280 + 220 = 1500) elapse, r3 commits cleanly.
    res = stepSteadyActivity(
      state,
      { key: "r3", label: "读取文件", meta: "c.ts", important: false },
      1_000 + STEADY_DWELL_MS,
    );
    state = res.state;
    expect(state.shown.key).toBe("r3");
    expect(res.nextCheckAt).toBeNull();
  });

  it("guarantees important calls (edits, subagent spawns, background jobs) always display for a full dwell beat", () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);

    const { rerender } = render(
      <SteadyHarness
        input={{ key: "r1", label: "正在运行第 1 个工具", meta: "read a.ts", important: false }}
      />,
    );
    expect(screen.getByTestId("steady-meta").textContent).toBe("read a.ts");

    // 50ms later an important file edit arrives, then 50ms later a routine read immediately supersedes it!
    act(() => {
      vi.advanceTimersByTime(50);
    });
    rerender(
      <SteadyHarness
        input={{ key: "edit-1", label: "正在运行第 2 个工具", meta: "patch app.ts", important: true }}
      />,
    );

    act(() => {
      vi.advanceTimersByTime(50);
    });
    rerender(
      <SteadyHarness
        input={{ key: "r2", label: "正在运行第 3 个工具", meta: "read b.ts", important: false }}
      />,
    );

    // After candidate window elapses from initial routine step, important edit-1 MUST take the stage!
    act(() => {
      vi.advanceTimersByTime(STEADY_CANDIDATE_MS);
    });
    expect(screen.getByTestId("steady-meta").textContent).toBe("patch app.ts");

    // Halfway through its dwell beat (300ms), edit-1 MUST still remain visible (never flashed away).
    act(() => {
      vi.advanceTimersByTime(STEADY_DWELL_MS / 2);
    });
    expect(screen.getByTestId("steady-meta").textContent).toBe("patch app.ts");

    // Only after the full dwell beat completes does r2 replace edit-1.
    act(() => {
      vi.advanceTimersByTime(STEADY_DWELL_MS / 2 + 20);
    });
    expect(screen.getByTestId("steady-meta").textContent).toBe("read b.ts");
  });

  it("classifies file edits, subagent spawns, and background jobs as important calls", () => {
    const base: Omit<ChatToolItem, "name"> = {
      tool_id: "t",
      status: "running",
      startedAt: 1_000,
    };
    expect(isImportantToolCall({ ...base, name: "patch" })).toBe(true);
    expect(isImportantToolCall({ ...base, name: "write_file" })).toBe(true);
    expect(isImportantToolCall({ ...base, name: "edit_file" })).toBe(true);
    expect(isImportantToolCall({ ...base, name: "delegate_task" })).toBe(true);
    expect(isImportantToolCall({ ...base, name: "spawn_agent" })).toBe(true);
    expect(isImportantToolCall({ ...base, name: "process" })).toBe(true);
    expect(isImportantToolCall({ ...base, name: "terminal", arguments: { background: true } })).toBe(true);
    expect(isImportantToolCall({ ...base, name: "read_file" })).toBe(false);
    expect(isImportantToolCall({ ...base, name: "search_files" })).toBe(false);
  });

  it("stabilizes live ToolActivity collapsed summary row when routine tools run rapidly", () => {
    vi.useFakeTimers();
    vi.setSystemTime(20_000);

    const t1: ChatToolItem = {
      tool_id: "t1",
      name: "read_file",
      context: "src/one.ts",
      status: "running",
      startedAt: 20_000,
    };
    const t2: ChatToolItem = {
      tool_id: "t2",
      name: "search_files",
      context: "needle",
      status: "running",
      startedAt: 20_050,
    };

    const { rerender } = render(<ToolActivity entries={[{ kind: "tool", tool: t1 }]} />);
    expect(screen.getByRole("button").textContent).toContain("src/one.ts");

    act(() => {
      vi.advanceTimersByTime(50);
    });
    rerender(
      <ToolActivity
        entries={[
          { kind: "tool", tool: { ...t1, status: "done", completedAt: 20_050 } },
          { kind: "tool", tool: t2 },
        ]}
      />,
    );
    // Still dwelling on t1 immediately after 50ms.
    expect(screen.getByRole("button").textContent).toContain("src/one.ts");

    act(() => {
      vi.advanceTimersByTime(STEADY_DWELL_MS + 20);
    });
    expect(screen.getByRole("button").textContent).toContain("needle");
  });
});
