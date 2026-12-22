import { beforeEach, describe, expect, it, vi } from "vitest";
import { approveGroupAction, discardGroupTask, GroupAttemptParamsError, retryGroupTask } from "./client";

const request = vi.hoisted(() => vi.fn());
vi.mock("@/lib/gateway-client", () => ({ getGatewayClient: () => ({ request }) }));

/**
 * 内核 cn.4 对 groups.retry / groups.discard 的检查（gateway/session_group_controls.py attempt_control），
 * 照抄过来：网关托管的群不满足就回 invalid_params。
 */
function coreAcceptsAttempt(params: Record<string, unknown>): boolean {
  const generation = params.execution_generation;
  return Number.isInteger(generation) && (generation as number) >= 1 && !!params.member_id && !!params.task_id;
}
/** 同一文件里 groups.approve 的检查。 */
function coreAcceptsApprove(params: Record<string, unknown>): boolean {
  const generation = params.execution_generation;
  return (
    Number.isInteger(generation) &&
    (generation as number) >= 1 &&
    (params.choice === "once" || params.choice === "deny") &&
    typeof params.request_id === "string" &&
    !!params.request_id
  );
}

/** 内核 groups.state 里卡住的群那一行（tui_gateway/hosted_room_prepare_stall.py retry_action）。 */
const prepareStallAction = { kind: "retry", member_id: "rdqa-g1", task_id: "prepare:room-1", execution_generation: 1 };
/** 结果不确定、被搁置的一轮（tui_gateway/hosted_room_service.py attempt_action）。 */
const taskAction = { kind: "retry", member_id: "alice", task_id: "dtask:abc", execution_generation: 2 };

const sent = (method: string) => {
  const call = request.mock.calls.find(([name]) => name === method);
  return call?.[1] as Record<string, unknown>;
};

beforeEach(() => {
  request.mockReset();
  request.mockResolvedValue({
    retried: true,
    discarded: true,
    approved: true,
    result: {},
    task: { room_id: "room-1", task_id: "t", thread_id: "t", turn_id: "t", status: "queued", execution_generation: 1, cancel_generation: 0 },
  });
});

describe("重试、丢弃、批准发出去的参数满足内核的要求", () => {
  for (const [name, action] of [
    ["准备失败（停止全部讨论之后、卡片上的重试）", prepareStallAction],
    ["结果不确定的一轮", taskAction],
  ] as const) {
    it(`${name}：groups.retry 带齐成员和执行代次`, async () => {
      await retryGroupTask({
        roomId: "room-1",
        taskId: action.task_id,
        memberId: action.member_id,
        executionGeneration: action.execution_generation,
      }).catch(() => undefined);
      const params = sent("groups.retry");
      expect(params).toEqual({
        room_id: "room-1",
        task_id: action.task_id,
        member_id: action.member_id,
        execution_generation: action.execution_generation,
      });
      expect(coreAcceptsAttempt(params)).toBe(true);
    });
  }

  it("groups.discard 带齐成员和执行代次", async () => {
    await discardGroupTask({ roomId: "room-1", taskId: "dtask:abc", memberId: "alice", executionGeneration: 2 }).catch(
      () => undefined,
    );
    expect(coreAcceptsAttempt(sent("groups.discard"))).toBe(true);
  });

  it("少了成员或执行代次：不发请求，说清楚原因（不会变成内核的 invalid_params）", async () => {
    for (const input of [
      { taskId: "prepare:room-1" },
      { taskId: "prepare:room-1", memberId: "alice" },
      { taskId: "prepare:room-1", executionGeneration: 1 },
      { taskId: "prepare:room-1", memberId: "alice", executionGeneration: 0 },
      { taskId: "prepare:room-1", memberId: "alice", executionGeneration: 1.5 },
    ]) {
      await expect(retryGroupTask({ roomId: "room-1", ...input })).rejects.toBeInstanceOf(GroupAttemptParamsError);
    }
    expect(request).not.toHaveBeenCalled();
  });

  it("groups.approve 满足内核的检查；执行代次不对就不发", async () => {
    await approveGroupAction({
      roomId: "room-1",
      memberId: "alice",
      taskId: "dtask:abc",
      executionGeneration: 1,
      requestId: "req-1",
      choice: "once",
    }).catch(() => undefined);
    expect(coreAcceptsApprove(sent("groups.approve"))).toBe(true);
    request.mockClear();
    await expect(
      approveGroupAction({
        roomId: "room-1",
        memberId: "alice",
        taskId: "dtask:abc",
        executionGeneration: 0,
        requestId: "req-1",
        choice: "once",
      }),
    ).rejects.toBeInstanceOf(GroupAttemptParamsError);
    expect(request).not.toHaveBeenCalled();
  });
});
