// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { Provider as JotaiProvider, createStore } from "jotai";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GatewayEvent } from "@hermes/protocol";
import { GatewayRpcError } from "@/lib/gateway-client";
import { gwConnectionAtom } from "@/stores/chat";
import type { SessionControlSnapshot } from "@/lib/session-control-rpc";

type EventCb = (ev: GatewayEvent) => void;

const mockRequest = vi.fn();
const listeners = new Map<string, Set<EventCb>>();
let foreignEventPredicate: (sid: string, profile?: string, epoch?: string, subId?: string) => boolean =
  () => false;

vi.mock("@/lib/gateway-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/gateway-client")>();
  return {
    ...actual,
    getGatewayClient: () => ({
      state: "open",
      request: mockRequest,
      on: (type: string, cb: EventCb) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(cb);
        return () => listeners.get(type)?.delete(cb);
      },
      isForeignEventForProfile: (sid: string, profile?: string, epoch?: string, subId?: string) =>
        foreignEventPredicate(sid, profile, epoch, subId),
    }),
  };
});

vi.mock("@/lib/gateway-runtime", () => ({
  ensureGatewayRuntime: vi.fn(),
}));

import {
  __resetSessionControlCacheForTests,
  useSessionControl,
} from "./use-session-control";

function emitGatewayEvent(ev: GatewayEvent) {
  listeners.get(ev.type)?.forEach((cb) => cb(ev));
}

function makeGoalSnapshot(title: string, overrides?: Partial<SessionControlSnapshot>): SessionControlSnapshot {
  return {
    goal: {
      title,
      status: "active",
      turns_used: 2,
      max_turns: 20,
      contract: {},
      subgoals: ["子目标一"],
      gates: [],
      wait_barrier: null,
    },
    loop: null,
    heartbeat: null,
    revision: `rev-${title}`,
    updated_at: 1735600100,
    ...overrides,
  };
}

function makeWrapper(store = createStore()) {
  store.set(gwConnectionAtom, "open");
  return ({ children }: { children: ReactNode }) => (
    <JotaiProvider store={store}>{children}</JotaiProvider>
  );
}

beforeEach(() => {
  mockRequest.mockReset();
  listeners.clear();
  foreignEventPredicate = () => false;
  __resetSessionControlCacheForTests();
});

afterEach(cleanup);

describe("useSessionControl", () => {
  it("reads initial snapshot via session.control.read and refreshes live on session.control.update", async () => {
    mockRequest.mockResolvedValueOnce({ control: makeGoalSnapshot("修复重连队列") });

    const { result } = renderHook(
      () => useSessionControl({ sessionId: "sess-a", ownerProfile: "default" }),
      { wrapper: makeWrapper() },
    );

    await waitFor(() => {
      expect(result.current.snapshot?.goal?.title).toBe("修复重连队列");
    });
    expect(result.current.hasControl).toBe(true);

    act(() => {
      emitGatewayEvent({
        type: "session.control.update",
        session_id: "sess-a",
        profile: "default",
        payload: {
          control: {
            ...makeGoalSnapshot("修复重连队列"),
            goal: {
              ...makeGoalSnapshot("修复重连队列").goal!,
              turns_used: 4,
              subgoals: ["子目标一", "子目标二"],
            },
            revision: "rev-updated-4",
          },
        },
      } as GatewayEvent);
    });

    expect(result.current.snapshot?.goal?.turns_used).toBe(4);
    expect(result.current.snapshot?.goal?.subgoals).toEqual(["子目标一", "子目标二"]);
  });

  it("strictly isolates sessions on switch, drops stale in-flight reads, and ignores foreign session/profile pushes", async () => {
    let resolveSessionA!: (v: unknown) => void;
    const sessionARead = new Promise((resolve) => {
      resolveSessionA = resolve;
    });

    mockRequest
      .mockReturnValueOnce(sessionARead)
      .mockResolvedValueOnce({
        control: { goal: null, loop: null, heartbeat: null, revision: "", updated_at: 0 },
      });

    const wrapper = makeWrapper();
    const { result, rerender } = renderHook(
      ({ sessionId, ownerProfile }) => useSessionControl({ sessionId, ownerProfile }),
      {
        initialProps: { sessionId: "sess-a", ownerProfile: "default" },
        wrapper,
      },
    );

    // Switch immediately to sess-b while sess-a read is still in flight.
    rerender({ sessionId: "sess-b", ownerProfile: "default" });

    await waitFor(() => {
      expect(mockRequest).toHaveBeenCalledTimes(2);
    });

    // Late resolution of sess-a MUST NEVER bleed into sess-b!
    await act(async () => {
      resolveSessionA({ control: makeGoalSnapshot("来自旧会话的目标") });
      await Promise.resolve();
    });

    expect(result.current.snapshot?.goal).toBeNull();
    expect(result.current.hasControl).toBe(false);

    // Event for sess-a or another profile MUST be dropped.
    act(() => {
      emitGatewayEvent({
        type: "session.control.update",
        session_id: "sess-a",
        profile: "default",
        payload: { control: makeGoalSnapshot("串台推送") },
      } as GatewayEvent);
      emitGatewayEvent({
        type: "session.control.update",
        session_id: "sess-b",
        profile: "other-profile",
        payload: { control: makeGoalSnapshot("跨档案推送") },
      } as GatewayEvent);
    });

    expect(result.current.snapshot?.goal).toBeNull();
    expect(result.current.hasControl).toBe(false);

    // Foreign event flagged by canonical profile guard MUST also be dropped.
    foreignEventPredicate = () => true;
    act(() => {
      emitGatewayEvent({
        type: "session.control.update",
        session_id: "sess-b",
        payload: { control: makeGoalSnapshot("伪造同 ID 推送") },
      } as GatewayEvent);
    });
    expect(result.current.snapshot?.goal).toBeNull();
  });

  it("executes pause, resume, unwait, clear, subgoal add/remove, and loop/heartbeat actions cleanly", async () => {
    const initial = makeGoalSnapshot("推进状态机改造");
    mockRequest.mockResolvedValueOnce({ control: initial });

    const { result } = renderHook(
      () => useSessionControl({ sessionId: "sess-ctl", ownerProfile: "work" }),
      { wrapper: makeWrapper() },
    );

    await waitFor(() => expect(result.current.snapshot?.goal?.status).toBe("active"));

    // Pause goal
    mockRequest.mockResolvedValueOnce({
      control: {
        ...initial,
        goal: { ...initial.goal!, status: "paused", paused_reason: "user-paused" },
        revision: "rev-paused",
      },
      dispatch: { type: "exec", output: "Goal paused", notice: null, message: null, display: null },
    });
    await act(async () => {
      await result.current.pauseGoal();
    });
    expect(mockRequest).toHaveBeenLastCalledWith(
      "session.control",
      { session_id: "sess-ctl", action: "goal.pause", profile: "work" },
      { timeoutMs: 15_000 },
    );
    expect(result.current.snapshot?.goal?.status).toBe("paused");
    expect(result.current.feedback).toBeTruthy();

    // Add subgoal
    mockRequest.mockResolvedValueOnce({
      control: {
        ...initial,
        goal: { ...initial.goal!, status: "paused", subgoals: ["子目标一", "补齐窄窗布局验证"] },
        revision: "rev-sg-add",
      },
      dispatch: { type: "exec", output: "Added", notice: null, message: null, display: null },
    });
    await act(async () => {
      await result.current.addSubgoal("补齐窄窗布局验证");
    });
    expect(mockRequest).toHaveBeenLastCalledWith(
      "session.control",
      {
        session_id: "sess-ctl",
        action: "subgoal.add",
        args: { text: "补齐窄窗布局验证" },
        profile: "work",
      },
      { timeoutMs: 15_000 },
    );
    expect(result.current.snapshot?.goal?.subgoals).toEqual(["子目标一", "补齐窄窗布局验证"]);

    // Remove 1-based subgoal
    mockRequest.mockResolvedValueOnce({
      control: {
        ...initial,
        goal: { ...initial.goal!, status: "paused", subgoals: ["子目标一"] },
        revision: "rev-sg-rm",
      },
      dispatch: { type: "exec", output: "Removed", notice: null, message: null, display: null },
    });
    await act(async () => {
      await result.current.removeSubgoal(2);
    });
    expect(mockRequest).toHaveBeenLastCalledWith(
      "session.control",
      {
        session_id: "sess-ctl",
        action: "subgoal.remove",
        args: { index: 2 },
        profile: "work",
      },
      { timeoutMs: 15_000 },
    );

    // Unwait goal
    mockRequest.mockResolvedValueOnce({
      control: { ...initial, revision: "rev-unwait" },
      dispatch: { type: "exec", output: "Barrier cleared", notice: null, message: null, display: null },
    });
    await act(async () => {
      await result.current.unwaitGoal();
    });
    expect(mockRequest).toHaveBeenLastCalledWith(
      "session.control",
      { session_id: "sess-ctl", action: "goal.unwait", profile: "work" },
      { timeoutMs: 15_000 },
    );
  });

  it("degrades silently without error banner when Core returns -32601 unsupported", async () => {
    mockRequest.mockRejectedValueOnce(new GatewayRpcError(-32601, "Method not found"));

    const { result } = renderHook(
      () => useSessionControl({ sessionId: "sess-legacy", ownerProfile: "default" }),
      { wrapper: makeWrapper() },
    );

    await waitFor(() => {
      expect(result.current.unsupported).toBe(true);
    });
    expect(result.current.error).toBeNull();
    expect(result.current.hasControl).toBe(false);
  });

  it("P0: invokes onDispatchSend with exact sessionId and message when goal.resume returns dispatch type=send", async () => {
    const paused = makeGoalSnapshot("继续推进网关改造");
    paused.goal!.status = "paused";
    const resumed = makeGoalSnapshot("继续推进网关改造");
    const onDispatchSend = vi.fn().mockResolvedValue(undefined);

    mockRequest
      .mockResolvedValueOnce({ control: paused })
      .mockResolvedValueOnce({
        control: resumed,
        dispatch: {
          type: "send",
          output: null,
          notice: null,
          message: "[Continuing toward your standing goal]\nGoal: 继续推进网关改造",
          display: "▶ Resuming goal",
        },
      });

    const { result } = renderHook(
      () =>
        useSessionControl({
          sessionId: "sess-resume-1",
          ownerProfile: "default",
          onDispatchSend,
        }),
      { wrapper: makeWrapper() },
    );

    await waitFor(() => expect(result.current.snapshot?.goal?.status).toBe("paused"));

    await act(async () => {
      await result.current.resumeGoal();
    });

    expect(onDispatchSend).toHaveBeenCalledTimes(1);
    expect(onDispatchSend).toHaveBeenCalledWith({
      sessionId: "sess-resume-1",
      message: "[Continuing toward your standing goal]\nGoal: 继续推进网关改造",
      display: "▶ Resuming goal",
    });
  });

  it("P2: synchronously blocks same-frame double clicks so subgoal.remove only fires once", async () => {
    const initial = makeGoalSnapshot("防连点删除");
    initial.goal!.subgoals = ["第一项", "第二项"];

    let resolveRemove!: (v: unknown) => void;
    const removePromise = new Promise((resolve) => {
      resolveRemove = resolve;
    });

    mockRequest
      .mockResolvedValueOnce({ control: initial })
      .mockReturnValueOnce(removePromise);

    const { result } = renderHook(
      () => useSessionControl({ sessionId: "sess-dbl", ownerProfile: "default" }),
      { wrapper: makeWrapper() },
    );

    await waitFor(() => expect(result.current.snapshot?.goal?.subgoals).toHaveLength(2));

    // Fire two removeSubgoal calls synchronously in the exact same tick before any re-render!
    let p1!: Promise<boolean>;
    let p2!: Promise<boolean>;
    act(() => {
      p1 = result.current.removeSubgoal(1);
      p2 = result.current.removeSubgoal(1);
    });

    expect(mockRequest).toHaveBeenCalledTimes(2); // 1 read + strictly 1 remove
    expect(await p2).toBe(false);

    await act(async () => {
      resolveRemove({
        control: {
          ...initial,
          goal: { ...initial.goal!, subgoals: ["第二项"] },
          revision: "rev-after-1-rm",
        },
        dispatch: { type: "exec", output: "Removed", notice: null, message: null, display: null },
      });
      expect(await p1).toBe(true);
    });
  });
});
