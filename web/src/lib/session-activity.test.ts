import { getDefaultStore } from "jotai";
import { beforeEach, describe, expect, it } from "vitest";
import type { SessionSummary } from "@hermes/protocol";
import { chatRuntimeBySessionAtom, createEmptyChatRuntime } from "@/stores/chat";
import type { CliDelegationEntry } from "@/stores/cli-delegations";
import type { SubagentProgress } from "@/stores/subagents";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import { rememberSessionMapping } from "@/lib/session-map";
import {
  STALL_WATCHDOG_THRESHOLD_MS,
  chatSessionSummaryMapAtom,
  deriveSessionVisualState,
  deriveSessionVisualStatus,
  hasRunningTool,
  isRuntimeRunning,
  isSessionActiveStatus,
  isSessionRunning,
  mergeLiveRuntimeSessions,
  sessionIdMatches,
  streamSilenceMs,
} from "./session-activity";
import type { ChatSessionRuntime } from "@/stores/chat";

function session(overrides: Partial<SessionSummary>): SessionSummary {
  return {
    id: "s1",
    source: "tui",
    user_id: null,
    model: "test-model",
    title: null,
    started_at: 1,
    ended_at: null,
    message_count: 0,
    input_tokens: 0,
    output_tokens: 0,
    estimated_cost_usd: null,
    ...overrides,
  } as SessionSummary;
}

describe("session activity", () => {
  beforeEach(() => {
    __resetUiStoreForTests();
  });

  it("does not treat completed recent sessions as running", () => {
    expect(
      isSessionRunning(
        session({
          is_active: true,
          message_count: 2,
        }),
      ),
    ).toBe(false);
  });

  it("keeps empty active sessions in running state as a first-turn fallback", () => {
    expect(
      isSessionRunning(
        session({
          is_active: true,
          message_count: 0,
        }),
      ),
    ).toBe(true);
  });

  it("uses live runtime state over the API active heuristic", () => {
    const completeRuntime = {
      ...createEmptyChatRuntime(1),
      streamStatus: "complete" as const,
    };
    const streamingRuntime = {
      ...createEmptyChatRuntime(1),
      streamStatus: "streaming" as const,
    };
    const reconnectingRuntime = {
      ...createEmptyChatRuntime(1),
      streamStatus: "connecting" as const,
    };

    expect(
      isSessionRunning(
        session({ is_active: true, message_count: 0 }),
        { s1: completeRuntime },
      ),
    ).toBe(false);
    expect(isRuntimeRunning(streamingRuntime)).toBe(true);
    expect(isRuntimeRunning(reconnectingRuntime)).toBe(true);
    expect(
      isSessionRunning(
        session({ is_active: false, message_count: 2 }),
        { s1: streamingRuntime },
      ),
    ).toBe(true);
  });

  it("does not keep completed or errored runtimes running because of stale live parts", () => {
    const runtime = {
      ...createEmptyChatRuntime(1),
      streamStatus: "complete" as const,
      pendingApprovals: [{ requestId: "r1", sessionId: "s1", command: "approve" }],
      messages: [
        {
          id: "a1",
          sessionId: "s1",
          role: "assistant" as const,
          createdAt: 1,
          status: "complete" as const,
          parts: [
            {
              type: "tool" as const,
              toolCallId: "tool-1",
              name: "read_file",
              state: "running" as const,
            },
          ],
        },
      ],
    };

    expect(isRuntimeRunning(runtime)).toBe(false);
    expect(isRuntimeRunning({ ...runtime, streamStatus: "error" })).toBe(false);
  });

  it("adds a running gateway-only session while the REST list has not caught up", () => {
    const now = 1_700_000_000_000;
    const sessions = mergeLiveRuntimeSessions([], {
      "gw-1": {
        ...createEmptyChatRuntime(now),
        streamStatus: "streaming",
        turnStartedAt: now,
        messages: [
          {
            id: "u1",
            sessionId: "gw-1",
            role: "user",
            createdAt: now,
            status: "complete",
            parts: [{ type: "text", text: " 分析一下这个项目\n\n的架构 " }],
          },
          {
            id: "a1",
            sessionId: "gw-1",
            role: "assistant",
            createdAt: now,
            status: "streaming",
            parts: [{ type: "progress", text: "正在唤醒 Hermes…" }],
          },
        ],
      },
    });

    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.id).toBe("gw-1");
    expect(sessions[0]?.preview).toBe("分析一下这个项目 的架构");
    expect(sessions[0]?.started_at).toBe(1_700_000_000);
    expect(isSessionRunning(sessions[0]!, {
      "gw-1": {
        ...createEmptyChatRuntime(now),
        streamStatus: "streaming",
      },
    })).toBe(true);
  });

  it("does not duplicate a gateway runtime once it is mapped to a persistent session", () => {
    rememberSessionMapping("gw-1", "persist-1");
    const apiSession = session({
      id: "persist-1",
      is_active: false,
      message_count: 2,
    });
    const runtime = {
      ...createEmptyChatRuntime(1_700_000_000_000),
      streamStatus: "streaming" as const,
    };

    const sessions = mergeLiveRuntimeSessions([apiSession], { "gw-1": runtime });

    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.id).toBe("persist-1");
    expect(isSessionRunning(sessions[0]!, { "gw-1": runtime })).toBe(true);
    expect(sessionIdMatches("persist-1", "gw-1")).toBe(true);
  });
});

describe("streamSilenceMs (stall watchdog input)", () => {
  function runningRuntime(overrides: Partial<ChatSessionRuntime> = {}): ChatSessionRuntime {
    return {
      ...createEmptyChatRuntime(0),
      streamStatus: "streaming",
      ...overrides,
    };
  }

  it("returns null when the turn is not running", () => {
    const idle = createEmptyChatRuntime(0); // streamStatus "idle"
    expect(streamSilenceMs(idle, 10_000)).toBeNull();
    expect(streamSilenceMs(undefined, 10_000)).toBeNull();
  });

  it("measures elapsed since the last backend activity while running", () => {
    const runtime = runningRuntime({ lastActivityAt: 1_000, turnStartedAt: 500 });
    expect(streamSilenceMs(runtime, 4_000)).toBe(3_000);
  });

  it("pauses while waiting on a pending approval (not a stall)", () => {
    const runtime = runningRuntime({
      lastActivityAt: 1_000,
      pendingApprovals: [
        { requestId: "r1", sessionId: "s1", command: "ls" },
      ],
    });
    expect(streamSilenceMs(runtime, 999_000)).toBeNull();
  });

  it("falls back to turnStartedAt when no activity has been recorded yet", () => {
    const runtime = runningRuntime({ lastActivityAt: undefined, turnStartedAt: 2_000 });
    expect(streamSilenceMs(runtime, 5_000)).toBe(3_000);
  });

  it("never reports negative silence for clock skew", () => {
    const runtime = runningRuntime({ lastActivityAt: 10_000 });
    expect(streamSilenceMs(runtime, 1_000)).toBe(0);
  });

  it("pauses while a tool is still running (long terminal task is not a stall)", () => {
    const runtime = runningRuntime({
      lastActivityAt: 1_000,
      messages: [
        {
          id: "a1",
          sessionId: "s1",
          role: "assistant" as const,
          createdAt: 0,
          status: "streaming" as const,
          parts: [
            {
              type: "tool" as const,
              toolCallId: "tool-1",
              name: "terminal",
              state: "running" as const,
            },
          ],
        },
      ],
    });
    // Even far past the stall threshold the clock stays paused: the tool is
    // legitimately doing work while the backend is silent.
    expect(hasRunningTool(runtime)).toBe(true);
    expect(streamSilenceMs(runtime, 999_000)).toBeNull();
  });

  it("resumes measuring silence once the running tool completes", () => {
    const runtime = runningRuntime({
      lastActivityAt: 1_000,
      messages: [
        {
          id: "a1",
          sessionId: "s1",
          role: "assistant" as const,
          createdAt: 0,
          status: "streaming" as const,
          parts: [
            {
              type: "tool" as const,
              toolCallId: "tool-1",
              name: "terminal",
              state: "done" as const,
              completedAt: 1_000,
            },
          ],
        },
      ],
    });
    expect(hasRunningTool(runtime)).toBe(false);
    expect(streamSilenceMs(runtime, 4_000)).toBe(3_000);
  });

  it("hasRunningTool ignores finished and non-tool parts", () => {
    const runtime = runningRuntime({
      messages: [
        {
          id: "a1",
          sessionId: "s1",
          role: "assistant" as const,
          createdAt: 0,
          status: "streaming" as const,
          parts: [
            { type: "text" as const, text: "done" },
            { type: "tool" as const, toolCallId: "t1", name: "read_file", state: "done" as const },
            { type: "tool" as const, toolCallId: "t2", name: "write_file", state: "error" as const },
          ],
        },
      ],
    });
    expect(hasRunningTool(runtime)).toBe(false);
    expect(streamSilenceMs(runtime, 5_000)).toBe(5_000);
  });

  it("exposes a generous default threshold", () => {
    // A sanity bound: long enough to outlast normal pre-first-token thinking,
    // short enough to be useful. Keep it in the tens-of-seconds range.
    expect(STALL_WATCHDOG_THRESHOLD_MS).toBeGreaterThanOrEqual(30_000);
    expect(STALL_WATCHDOG_THRESHOLD_MS).toBeLessThanOrEqual(180_000);
  });
});

describe("deriveSessionVisualState / deriveSessionVisualStatus (5-state machine)", () => {
  function subagent(overrides: Partial<SubagentProgress> = {}): SubagentProgress {
    return {
      id: "sub-1",
      parentId: null,
      goal: "Inspect repository",
      status: "running",
      taskCount: 1,
      taskIndex: 0,
      startedAt: 1,
      updatedAt: 2,
      filesRead: [],
      filesWritten: [],
      stream: [],
      ...overrides,
    };
  }

  function cliDelegation(overrides: Partial<CliDelegationEntry> = {}): CliDelegationEntry {
    return {
      id: "cli-1",
      agent: "codex",
      origin: "events",
      execution: "background",
      status: "running",
      promptExcerpt: "Run checks",
      startedAt: 1,
      outputTail: "",
      timeline: [],
      ...overrides,
    };
  }

  function runtimeWithRunningTool(overrides: Partial<ChatSessionRuntime> = {}): ChatSessionRuntime {
    return {
      ...createEmptyChatRuntime(1),
      streamStatus: "streaming",
      messages: [
        {
          id: "a1",
          sessionId: "s1",
          role: "assistant",
          createdAt: 1,
          status: "streaming",
          parts: [
            {
              type: "tool",
              toolCallId: "tool-1",
              name: "terminal",
              state: "running",
            },
          ],
        },
      ],
      ...overrides,
    };
  }

  beforeEach(() => {
    __resetUiStoreForTests();
  });

  it("classifies normal historical sessions as completed (never error/warning)", () => {
    const done = session({ id: "s1", is_active: false, message_count: 6, end_reason: null });
    expect(deriveSessionVisualStatus(done)).toBe("completed");
    expect(isSessionActiveStatus("completed")).toBe(false);

    // Completed session whose REST row still carries is_active=true after messages exist
    const legacyActive = session({ id: "s2", is_active: true, message_count: 4, end_reason: "complete" });
    expect(deriveSessionVisualStatus(legacyActive)).toBe("completed");
  });

  it("classifies P1 needs_human for active approvals, clarifications, and secret prompts, ignoring expired rule proposals", () => {
    const s1 = session({ id: "s1", message_count: 2 });
    const withApproval = deriveSessionVisualState(s1, {
      runtimeBySession: {
        s1: {
          ...createEmptyChatRuntime(1),
          streamStatus: "streaming",
          pendingApprovals: [
            { requestId: "req-1", sessionId: "s1", command: "rm -rf dist" },
            { requestId: "req-2", sessionId: "s1", command: "chmod +x run.sh" },
          ],
        },
      },
    });
    expect(withApproval.status).toBe("needs_human");
    expect(withApproval.pendingApprovalCount).toBe(2);
    expect(withApproval.pendingHumanCount).toBe(2);
    expect(isSessionActiveStatus(withApproval.status)).toBe(true);

    // Expired rule-proposal approval card kept after turn end must NOT trigger needs_human
    const expiredOnly = deriveSessionVisualState(s1, {
      runtimeBySession: {
        s1: {
          ...createEmptyChatRuntime(1),
          streamStatus: "complete",
          pendingApprovals: [
            { requestId: "req-exp", sessionId: "s1", command: "git push", expired: true },
          ],
        },
      },
    });
    expect(expiredOnly.status).toBe("completed");

    // Clarification prompt triggers needs_human
    const clarify = deriveSessionVisualState(s1, {
      runtimeBySession: {
        s1: {
          ...createEmptyChatRuntime(1),
          streamStatus: "idle",
          pendingClarifications: [
            { requestId: "c1", sessionId: "s1", question: "Continue?", choices: ["Yes"], multiSelect: false },
          ],
        },
      },
    });
    expect(clarify.status).toBe("needs_human");
    expect(clarify.pendingApprovalCount).toBe(0);
    expect(clarify.pendingHumanCount).toBe(1);

    // Secret/sudo prompt triggers needs_human
    const secret = deriveSessionVisualState(s1, {
      runtimeBySession: {
        s1: {
          ...createEmptyChatRuntime(1),
          streamStatus: "streaming",
          pendingSecrets: [
            { requestId: "sec-1", sessionId: "s1", kind: "sudo", command: "apt update" },
          ],
        },
      },
    });
    expect(secret.status).toBe("needs_human");
  });

  it("classifies P2 running for connecting, streaming, running tools, and first-turn empty active sessions", () => {
    const s1 = session({ id: "s1", message_count: 2 });
    expect(
      deriveSessionVisualStatus(s1, {
        runtimeBySession: { s1: { ...createEmptyChatRuntime(1), streamStatus: "connecting" } },
      }),
    ).toBe("running");

    expect(
      deriveSessionVisualStatus(s1, {
        runtimeBySession: { s1: { ...createEmptyChatRuntime(1), streamStatus: "streaming" } },
      }),
    ).toBe("running");

    expect(
      deriveSessionVisualStatus(s1, {
        runtimeBySession: { s1: runtimeWithRunningTool({ streamStatus: "idle" }) },
      }),
    ).toBe("running");

    // First-turn REST fallback before gateway runtime arrives
    expect(deriveSessionVisualStatus(session({ id: "s2", is_active: true, message_count: 0 }))).toBe("running");

    // Stale running tool inside a completed runtime must NOT stick in running
    expect(
      deriveSessionVisualStatus(s1, {
        runtimeBySession: { s1: runtimeWithRunningTool({ streamStatus: "complete" }) },
      }),
    ).toBe("completed");
  });

  it("classifies P3 waiting for provider_wait, provider_retry, moa_aggregating, and active subagents/CLI delegations", () => {
    const s1 = session({ id: "s1", message_count: 2 });

    for (const kind of ["provider_wait", "provider_retry", "moa_aggregating"] as const) {
      const state = deriveSessionVisualState(s1, {
        runtimeBySession: {
          s1: {
            ...createEmptyChatRuntime(1),
            streamStatus: "streaming",
            statusKind: kind,
          },
        },
      });
      expect(state.status).toBe("waiting");
      expect(state.waitingKind).toBe(kind);
      expect(isSessionActiveStatus(state.status)).toBe(true);
    }

    // Active subagents (running + queued) and CLI delegations (running) matched via gateway alias
    rememberSessionMapping("gw-live-1", "s1");
    const withTasks = deriveSessionVisualState(s1, {
      runtimeBySession: { s1: { ...createEmptyChatRuntime(1), streamStatus: "complete" } },
      subagentsBySession: {
        "gw-live-1": [
          subagent({ id: "sub-run", status: "running" }),
          subagent({ id: "sub-queue", status: "queued" }),
          subagent({ id: "sub-done", status: "completed" }),
        ],
      },
      cliDelegationsBySession: {
        s1: [
          cliDelegation({ id: "cli-run", status: "running" }),
          cliDelegation({ id: "cli-detached", status: "detached" }),
        ],
      },
    });
    expect(withTasks.status).toBe("waiting");
    expect(withTasks.waitingTaskCount).toBe(3);

    // Finished subagents and CLI delegations alone do NOT keep the session in waiting
    expect(
      deriveSessionVisualStatus(s1, {
        subagentsBySession: {
          s1: [
            subagent({ id: "sub-done", status: "completed" }),
            subagent({ id: "sub-fail", status: "failed" }),
          ],
        },
        cliDelegationsBySession: {
          s1: [cliDelegation({ id: "cli-done", status: "completed" })],
        },
      }),
    ).toBe("completed");
  });

  it("transitions completed parent with active subagent through waiting -> needs_human -> waiting on subagent approval without sticking in running", () => {
    const s1 = session({ id: "s1", message_count: 4 });
    const subagentsBySession = { s1: [subagent({ id: "sub-bg", status: "running" })] };

    const before = deriveSessionVisualState(s1, {
      runtimeBySession: { s1: { ...createEmptyChatRuntime(1), streamStatus: "complete" } },
      subagentsBySession,
    });
    expect(before.status).toBe("waiting");

    const duringApproval = deriveSessionVisualState(s1, {
      runtimeBySession: {
        s1: {
          ...createEmptyChatRuntime(1),
          streamStatus: "complete",
          pendingApprovals: [{ requestId: "sub-ap-1", sessionId: "s1", command: "cargo test" }],
        },
      },
      subagentsBySession,
    });
    expect(duringApproval.status).toBe("needs_human");

    const afterApproval = deriveSessionVisualState(s1, {
      runtimeBySession: {
        s1: { ...createEmptyChatRuntime(2), streamStatus: "complete", pendingApprovals: [] },
      },
      subagentsBySession,
    });
    expect(afterApproval.status).toBe("waiting");
  });

  it("classifies P4 error for runtime error, runtime interrupted, and persisted error/interrupted end_reason", () => {
    const base = session({ id: "s1", message_count: 2 });

    const rtErr = deriveSessionVisualState(base, {
      runtimeBySession: { s1: { ...createEmptyChatRuntime(1), streamStatus: "error" } },
    });
    expect(rtErr.status).toBe("error");
    expect(rtErr.interrupted).toBe(false);

    const rtInterrupted = deriveSessionVisualState(base, {
      runtimeBySession: { s1: { ...createEmptyChatRuntime(1), streamStatus: "idle", interrupted: true } },
    });
    expect(rtInterrupted.status).toBe("error");
    expect(rtInterrupted.interrupted).toBe(true);

    const persistedErr = deriveSessionVisualState(session({ id: "s2", message_count: 2, end_reason: "error" }));
    expect(persistedErr.status).toBe("error");
    expect(persistedErr.interrupted).toBe(false);

    const persistedInt = deriveSessionVisualState(session({ id: "s3", message_count: 2, end_reason: "interrupted" }));
    expect(persistedInt.status).toBe("error");
    expect(persistedInt.interrupted).toBe(true);
    expect(isSessionActiveStatus("error")).toBe(false);
  });

  it("enforces strict priority arbitration: P1 needs_human > P2 running > P3 waiting > P4 error > P5 completed", () => {
    const erroredSession = session({ id: "s1", message_count: 2, end_reason: "error" });

    // P1 beats P2 + P3 + P4
    expect(
      deriveSessionVisualStatus(erroredSession, {
        runtimeBySession: {
          s1: {
            ...runtimeWithRunningTool(),
            statusKind: "provider_wait",
            pendingApprovals: [{ requestId: "a1", sessionId: "s1", command: "ls" }],
          },
        },
        subagentsBySession: { s1: [subagent({ status: "running" })] },
      }),
    ).toBe("needs_human");

    // P2 (active streaming) beats P3 (background subagents) and P4 (persisted end_reason=error)
    expect(
      deriveSessionVisualStatus(erroredSession, {
        runtimeBySession: { s1: { ...createEmptyChatRuntime(1), streamStatus: "streaming" } },
        subagentsBySession: { s1: [subagent({ status: "running" })] },
      }),
    ).toBe("running");

    // P2 (active tool) beats P3 (provider_wait)
    expect(
      deriveSessionVisualStatus(erroredSession, {
        runtimeBySession: {
          s1: runtimeWithRunningTool({ statusKind: "provider_wait" }),
        },
      }),
    ).toBe("running");

    // P3 (active subagent) beats P4 (persisted end_reason=error)
    expect(
      deriveSessionVisualStatus(erroredSession, {
        subagentsBySession: { s1: [subagent({ status: "queued" })] },
      }),
    ).toBe("waiting");

    // P4 (persisted error) beats P5 (completed)
    expect(deriveSessionVisualStatus(erroredSession)).toBe("error");
  });

  it("derives identical 5-state statuses from chatSessionSummaryMapAtom without re-rendering on text deltas", () => {
    const store = getDefaultStore();
    store.set(chatRuntimeBySessionAtom, {
      sHuman: {
        ...createEmptyChatRuntime(1),
        streamStatus: "streaming",
        pendingApprovals: [{ requestId: "r1", sessionId: "sHuman", command: "ls" }],
      },
      sRun: {
        ...createEmptyChatRuntime(1),
        streamStatus: "streaming",
        messages: [
          {
            id: "a1",
            sessionId: "sRun",
            role: "assistant",
            createdAt: 1,
            status: "streaming",
            parts: [{ type: "text", text: "hello" }],
          },
        ],
      },
      sWait: {
        ...createEmptyChatRuntime(1),
        streamStatus: "streaming",
        statusKind: "provider_wait",
      },
      sErr: {
        ...createEmptyChatRuntime(1),
        streamStatus: "idle",
        interrupted: true,
      },
      sDone: {
        ...createEmptyChatRuntime(1),
        streamStatus: "complete",
        pendingApprovals: [{ requestId: "r-exp", sessionId: "sDone", command: "git push", expired: true }],
      },
    });

    const summaryBefore = store.get(chatSessionSummaryMapAtom);
    expect(deriveSessionVisualState(session({ id: "sHuman", message_count: 2 }), { summaryBySession: summaryBefore }))
      .toMatchObject({ status: "needs_human", pendingApprovalCount: 1 });
    expect(deriveSessionVisualStatus(session({ id: "sRun", message_count: 2 }), { summaryBySession: summaryBefore }))
      .toBe("running");
    expect(deriveSessionVisualState(session({ id: "sWait", message_count: 2 }), { summaryBySession: summaryBefore }))
      .toMatchObject({ status: "waiting", waitingKind: "provider_wait" });
    expect(deriveSessionVisualState(session({ id: "sErr", message_count: 2 }), { summaryBySession: summaryBefore }))
      .toMatchObject({ status: "error", interrupted: true });
    expect(deriveSessionVisualStatus(session({ id: "sDone", message_count: 2 }), { summaryBySession: summaryBefore }))
      .toBe("completed");

    // Mutate only streamed text delta -> chatSessionSummaryMapAtom keeps exact object identity
    store.set(chatRuntimeBySessionAtom, (prev) => ({
      ...prev,
      sRun: {
        ...prev.sRun!,
        messages: [
          {
            ...prev.sRun!.messages[0]!,
            parts: [{ type: "text", text: "hello world delta" }],
          },
        ],
      },
    }));
    expect(store.get(chatSessionSummaryMapAtom)).toBe(summaryBefore);

    store.set(chatRuntimeBySessionAtom, {});
  });
});
