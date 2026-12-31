import { beforeEach, describe, expect, it, vi } from "vitest";
import { GatewayRpcError } from "@/lib/gateway-client";

const mockRequest = vi.fn();
const mockEnsureGatewayRuntime = vi.fn();

vi.mock("@/lib/gateway-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/gateway-client")>();
  return {
    ...actual,
    getGatewayClient: () => ({
      request: mockRequest,
    }),
  };
});

vi.mock("@/lib/gateway-runtime", () => ({
  ensureGatewayRuntime: () => mockEnsureGatewayRuntime(),
}));

import {
  buildLoopCadenceArg,
  isControlMethodUnsupportedError,
  isSessionControlEmpty,
  normalizeSessionControlSnapshot,
  requestSessionControlAction,
  requestSessionControlRead,
  requestSetLoopCadence,
  SESSION_CONTROL_ACTIONS,
  type SessionControlSnapshot,
} from "./session-control-rpc";

const SAMPLE_SNAPSHOT: SessionControlSnapshot = {
  goal: {
    title: "重构重连状态机并补齐回归测试",
    status: "active",
    turns_used: 3,
    max_turns: 20,
    contract: {
      outcome: "全部重连用例通过",
      verification: "pnpm test:unit",
      stop_when: "遇到外部权限阻塞时暂停",
    },
    subgoals: ["补齐弱网抖动回归用例", "核对休眠唤醒后的心跳恢复"],
    gates: [
      {
        command: "pnpm test:unit",
        timeout_seconds: 300,
        max_retries: 3,
        attempts: 1,
        last_exit_code: 0,
      },
    ],
    created_at: 1735600000,
    updated_at: 1735600600,
    paused_reason: null,
    last_verdict: "continue",
    last_reason: null,
    wait_barrier: null,
  },
  loop: {
    prompt: "检查后台测试状态",
    status: "active",
    mode: "interval",
    interval_seconds: 300,
    current_delay: 300,
    times: 0,
    until: "测试全部通过",
    max_ticks: 24,
    ticks_fired: 4,
    created_at: 1735600000,
    last_fired_at: 1735600900,
    next_due_at: 1735601200,
    awaiting_response: false,
    deferred_by_goal: false,
  },
  heartbeat: null,
  revision: "rev-abc-123",
  updated_at: 1735600900,
};

beforeEach(() => {
  mockRequest.mockReset();
  mockEnsureGatewayRuntime.mockReset();
});

describe("session-control-rpc", () => {
  it("exposes only the exact 13 allowlisted Core session.control actions", () => {
    expect(SESSION_CONTROL_ACTIONS).toEqual([
      "goal.pause",
      "goal.resume",
      "goal.clear",
      "goal.unwait",
      "subgoal.add",
      "subgoal.remove",
      "subgoal.clear",
      "loop.pause",
      "loop.resume",
      "loop.stop",
      "heartbeat.pause",
      "heartbeat.resume",
      "heartbeat.clear",
    ]);
  });

  it("calls session.control.read with session_id and optional profile and normalizes the snapshot", async () => {
    mockRequest.mockResolvedValueOnce({ control: SAMPLE_SNAPSHOT });

    const snapshot = await requestSessionControlRead("sess-1", "work");

    expect(mockEnsureGatewayRuntime).toHaveBeenCalledTimes(1);
    expect(mockRequest).toHaveBeenCalledWith(
      "session.control.read",
      { session_id: "sess-1", profile: "work" },
      { timeoutMs: 10_000 },
    );
    expect(snapshot).toEqual(SAMPLE_SNAPSHOT);
    expect(isSessionControlEmpty(snapshot)).toBe(false);
    expect(
      isSessionControlEmpty({
        goal: null,
        loop: null,
        heartbeat: null,
        revision: "",
        updated_at: 0,
      }),
    ).toBe(true);
  });

  it("sends allowlisted actions with validated subgoal.add text and 1-based subgoal.remove index", async () => {
    mockRequest.mockResolvedValueOnce({
      control: SAMPLE_SNAPSHOT,
      dispatch: { type: "exec", output: "✓ Added subgoal 3", notice: null, message: null, display: null },
    });

    const added = await requestSessionControlAction("sess-1", "subgoal.add", { text: "  补齐端到端验证  " });
    expect(mockRequest).toHaveBeenCalledWith(
      "session.control",
      { session_id: "sess-1", action: "subgoal.add", args: { text: "补齐端到端验证" } },
      { timeoutMs: 15_000 },
    );
    expect(added.control.revision).toBe("rev-abc-123");

    mockRequest.mockResolvedValueOnce({
      control: SAMPLE_SNAPSHOT,
      dispatch: { type: "exec", output: "✓ Removed subgoal 2", notice: null, message: null, display: null },
    });
    await requestSessionControlAction("sess-1", "subgoal.remove", { index: 2 }, "work");
    expect(mockRequest).toHaveBeenLastCalledWith(
      "session.control",
      { session_id: "sess-1", action: "subgoal.remove", args: { index: 2 }, profile: "work" },
      { timeoutMs: 15_000 },
    );

    await expect(
      requestSessionControlAction("sess-1", "subgoal.add", { text: "   " }),
    ).rejects.toThrow(/子目标/);
    await expect(
      requestSessionControlAction("sess-1", "subgoal.remove", { index: 0 }),
    ).rejects.toThrow(/序号/);
    await expect(
      // @ts-expect-error runtime guard against forged actions
      requestSessionControlAction("sess-1", "goal.gate.add"),
    ).rejects.toThrow(/不支持/);
  });

  it("builds truthful /loop cadence arguments for fixed intervals and self_paced mode", () => {
    expect(
      buildLoopCadenceArg("300", {
        prompt: "检查构建日志",
        until: "全部构建通过",
        times: 12,
        quietHeartbeat: false,
      }),
    ).toBe("5m 检查构建日志 --times 12 --until 全部构建通过");

    expect(
      buildLoopCadenceArg("self_paced", {
        prompt: "巡检后台打包进度",
        until: "",
        times: 0,
        quietHeartbeat: true,
      }),
    ).toBe("巡检后台打包进度 --later --forever");

    expect(
      buildLoopCadenceArg("900", {
        prompt: "检查目标状态",
        until: "",
        times: 0,
        quietHeartbeat: true,
      }),
    ).toBe("15m 检查目标状态 --later --forever");
  });

  it("routes cadence off through session.control loop.stop/heartbeat.clear and interval updates through command.dispatch + session.control.read", async () => {
    mockRequest.mockResolvedValueOnce({
      control: { ...SAMPLE_SNAPSHOT, loop: null, revision: "rev-stopped" },
      dispatch: { type: "exec", output: "Stopped loop", notice: null, message: null, display: null },
    });

    const offResult = await requestSetLoopCadence("sess-1", "off", SAMPLE_SNAPSHOT);
    expect(mockRequest).toHaveBeenCalledWith(
      "session.control",
      { session_id: "sess-1", action: "loop.stop" },
      { timeoutMs: 15_000 },
    );
    expect(offResult.control.loop).toBeNull();

    mockRequest.mockReset();
    mockRequest
      .mockResolvedValueOnce({ type: "exec", output: "Loop set to every 15m" })
      .mockResolvedValueOnce({
        control: {
          ...SAMPLE_SNAPSHOT,
          loop: { ...SAMPLE_SNAPSHOT.loop!, interval_seconds: 900, current_delay: 900 },
          revision: "rev-15m",
        },
      });

    const updated = await requestSetLoopCadence("sess-1", "900", SAMPLE_SNAPSHOT, "work");
    expect(mockRequest).toHaveBeenNthCalledWith(1, "command.dispatch", {
      session_id: "sess-1",
      name: "loop",
      arg: "15m 检查后台测试状态 --until 测试全部通过",
      profile: "work",
    });
    expect(mockRequest).toHaveBeenNthCalledWith(
      2,
      "session.control.read",
      { session_id: "sess-1", profile: "work" },
      { timeoutMs: 10_000 },
    );
    expect(updated.control.loop?.interval_seconds).toBe(900);
  });

  it("normalizes partial/future payloads safely and detects -32601 unsupported errors", () => {
    expect(normalizeSessionControlSnapshot(null)).toBeNull();
    expect(normalizeSessionControlSnapshot({})).toBeNull();
    expect(
      normalizeSessionControlSnapshot({
        goal: {
          title: "目标 A",
          status: "active",
          turns_used: 1,
          max_turns: 10,
          subgoals: ["子项 1"],
          gates: [],
        },
        loop: null,
        heartbeat: null,
        revision: "r1",
        updated_at: 123,
      }),
    ).toMatchObject({
      goal: {
        title: "目标 A",
        contract: {},
        subgoals: ["子项 1"],
      },
      revision: "r1",
    });

    expect(isControlMethodUnsupportedError(new GatewayRpcError(-32601, "Method not found"))).toBe(true);
    expect(isControlMethodUnsupportedError(new Error("unknown method: session.control.read"))).toBe(true);
    expect(isControlMethodUnsupportedError(new GatewayRpcError(4004, "bad args"))).toBe(false);
  });

  it("P1-3: preserves --later --forever when updating a goal quiet heartbeat interval a second time", async () => {
    const goalWithQuietLoop: SessionControlSnapshot = {
      ...SAMPLE_SNAPSHOT,
      loop: {
        ...SAMPLE_SNAPSHOT.loop!,
        interval_seconds: 300,
        current_delay: 300,
        times: 0,
        max_ticks: 0,
      },
    };
    mockRequest
      .mockResolvedValueOnce({ type: "exec", output: "Loop updated to 15m" })
      .mockResolvedValueOnce({
        control: {
          ...goalWithQuietLoop,
          loop: { ...goalWithQuietLoop.loop!, interval_seconds: 900, current_delay: 900 },
          revision: "rev-15m-quiet",
        },
      });

    const res = await requestSetLoopCadence("sess-1", "900", goalWithQuietLoop);
    expect(mockRequest).toHaveBeenNthCalledWith(1, "command.dispatch", {
      session_id: "sess-1",
      name: "loop",
      arg: "15m 检查后台测试状态 --later --forever --until 测试全部通过",
    });
    expect(res.control.loop?.interval_seconds).toBe(900);
  });

  it("P1-3: rejects when /loop dispatch fails or control.loop does not update, without clearing legacy heartbeat", async () => {
    const withLegacyHeartbeat: SessionControlSnapshot = {
      goal: SAMPLE_SNAPSHOT.goal,
      loop: null,
      heartbeat: {
        prompt: "旧心跳巡检",
        status: "active",
        interval_seconds: 300,
        created_at: 1735600000,
        last_fired_at: 1735600300,
        fire_count: 2,
      },
      revision: "rev-hb-1",
      updated_at: 1735600300,
    };

    mockRequest.mockResolvedValueOnce({
      type: "exec",
      output: "/loop: interval too small (min 60s)",
    });

    await expect(
      requestSetLoopCadence("sess-1", "60", withLegacyHeartbeat),
    ).rejects.toThrow(/\/loop:/);
    // Must NOT call heartbeat.clear or report success!
    expect(mockRequest).toHaveBeenCalledTimes(1);

    // Also reject when command.dispatch returns empty output but session.control.read shows unchanged interval
    mockRequest.mockReset();
    mockRequest
      .mockResolvedValueOnce({ type: "exec", output: "" })
      .mockResolvedValueOnce({ control: withLegacyHeartbeat });

    await expect(
      requestSetLoopCadence("sess-1", "900", withLegacyHeartbeat),
    ).rejects.toThrow(/未生效|未能更新/);
    expect(mockRequest).toHaveBeenCalledTimes(2);
  });

  it("P1-3: mode=off stops BOTH loop and legacy heartbeat when both coexist", async () => {
    const bothPresent: SessionControlSnapshot = {
      ...SAMPLE_SNAPSHOT,
      heartbeat: {
        prompt: "旧心跳",
        status: "active",
        interval_seconds: 300,
        created_at: 1735600000,
        last_fired_at: 1735600300,
        fire_count: 1,
      },
    };

    mockRequest
      .mockResolvedValueOnce({
        control: { ...bothPresent, loop: null, revision: "rev-no-loop" },
        dispatch: { type: "exec", output: "Stopped loop", notice: null, message: null, display: null },
      })
      .mockResolvedValueOnce({
        control: { ...bothPresent, loop: null, heartbeat: null, revision: "rev-no-both" },
        dispatch: { type: "exec", output: "Cleared heartbeat", notice: null, message: null, display: null },
      });

    const result = await requestSetLoopCadence("sess-1", "off", bothPresent);
    expect(mockRequest).toHaveBeenNthCalledWith(
      1,
      "session.control",
      { session_id: "sess-1", action: "loop.stop" },
      { timeoutMs: 15_000 },
    );
    expect(mockRequest).toHaveBeenNthCalledWith(
      2,
      "session.control",
      { session_id: "sess-1", action: "heartbeat.clear" },
      { timeoutMs: 15_000 },
    );
    expect(result.control.loop).toBeNull();
    expect(result.control.heartbeat).toBeNull();
  });
});
