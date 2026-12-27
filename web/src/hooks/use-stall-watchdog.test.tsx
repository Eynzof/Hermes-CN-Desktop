// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createEmptyChatRuntime, type ChatSessionRuntime } from "@/stores/chat";
import { cliDelegationsBySessionAtom } from "@/stores/cli-delegations";
import { subagentsBySessionAtom, type SubagentProgress } from "@/stores/subagents";
import { activeSessionIdAtom } from "@/stores/ui";
import { rememberSessionMapping } from "@/lib/session-map";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import { useStallWatchdog } from "./use-stall-watchdog";

function makeSubagent(overrides: Partial<SubagentProgress> = {}): SubagentProgress {
  return {
    id: overrides.id ?? "sa-1",
    parentId: null,
    goal: overrides.goal ?? "Audit Rust core",
    status: overrides.status ?? "running",
    taskCount: 1,
    taskIndex: 0,
    startedAt: 1_000,
    updatedAt: 1_000,
    filesRead: [],
    filesWritten: [],
    stream: [],
    ...overrides,
  };
}

function makeStreamingRuntime(startedAt: number): ChatSessionRuntime {
  return {
    ...createEmptyChatRuntime(startedAt),
    streamStatus: "streaming",
    turnStartedAt: startedAt,
    lastActivityAt: startedAt,
    updatedAt: startedAt,
  };
}

describe("useStallWatchdog", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-27T12:00:00.000Z"));
    __resetUiStoreForTests();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    __resetUiStoreForTests();
  });

  it("reports stalled when main model stays silent beyond threshold with no active subagents", () => {
    const store = createStore();
    store.set(activeSessionIdAtom, "sess-1");
    const startedAt = Date.now();
    const runtime = makeStreamingRuntime(startedAt);
    const wrapper = ({ children }: { children: ReactNode }) => (
      <Provider store={store}>{children}</Provider>
    );

    const { result } = renderHook(() => useStallWatchdog(runtime, 10_000), { wrapper });
    expect(result.current.isStalled).toBe(false);

    act(() => {
      vi.advanceTimersByTime(12_000);
    });
    expect(result.current.isStalled).toBe(true);
    expect(result.current.silenceMs).toBeGreaterThanOrEqual(10_000);
  });

  it("suppresses false stall alerts while subagents are running, then alerts if main model stays silent after all finish", () => {
    const store = createStore();
    store.set(activeSessionIdAtom, "sess-main");
    rememberSessionMapping("gw_sess_main", "sess-main");
    store.set(subagentsBySessionAtom, {
      gw_sess_main: [makeSubagent({ id: "sa-0", status: "running" })],
    });

    const startedAt = Date.now();
    const runtime = makeStreamingRuntime(startedAt);
    const wrapper = ({ children }: { children: ReactNode }) => (
      <Provider store={store}>{children}</Provider>
    );

    const { result } = renderHook(() => useStallWatchdog(runtime, 10_000), { wrapper });

    // Exceed stall threshold by 10x while subagent is still running -> never reports stalled.
    act(() => {
      vi.advanceTimersByTime(120_000);
    });
    expect(result.current).toEqual({ isStalled: false, silenceMs: 0 });

    // All subagents finish -> gives main model a fresh grace window instead of flashing red immediately.
    act(() => {
      store.set(subagentsBySessionAtom, {
        gw_sess_main: [makeSubagent({ id: "sa-0", status: "completed" })],
      });
    });
    act(() => {
      vi.advanceTimersByTime(4_000);
    });
    expect(result.current.isStalled).toBe(false);

    // Main model stays silent past threshold after subagents finish -> reports stalled normally.
    act(() => {
      vi.advanceTimersByTime(8_000);
    });
    expect(result.current.isStalled).toBe(true);
    expect(result.current.silenceMs).toBeGreaterThanOrEqual(10_000);
  });

  it("also suppresses stall alerts while a CLI delegation is running", () => {
    const store = createStore();
    store.set(activeSessionIdAtom, "sess-cli");
    store.set(cliDelegationsBySessionAtom, {
      "sess-cli": [
        {
          id: "del-1",
          agent: "codex",
          origin: "events",
          execution: "foreground",
          status: "running",
          promptExcerpt: "run full review",
          startedAt: Date.now(),
          outputTail: "",
          timeline: [],
        },
      ],
    });

    const runtime = makeStreamingRuntime(Date.now());
    const wrapper = ({ children }: { children: ReactNode }) => (
      <Provider store={store}>{children}</Provider>
    );

    const { result } = renderHook(() => useStallWatchdog(runtime, 10_000), { wrapper });

    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(result.current).toEqual({ isStalled: false, silenceMs: 0 });
  });
});
