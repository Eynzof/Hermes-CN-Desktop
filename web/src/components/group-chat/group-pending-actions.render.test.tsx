// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GroupRoomMember } from "@hermes/protocol";
import { GroupPendingActions } from "./group-pending-actions";

const members: GroupRoomMember[] = [
  { member_id: "alice", profile: "alice", handle: "alice" },
  { member_id: "bob", profile: "bob", handle: "bob" },
];
const stall = { kind: "retry", member_id: "alice, bob", task_id: "prepare:room-1", execution_generation: 1 };

function renderActions(stallError: string) {
  const props = { onApprove: vi.fn(), onRetry: vi.fn(), onDiscard: vi.fn(), onClearStall: vi.fn() };
  render(<GroupPendingActions actions={[stall] as never} members={members} busy={false} stallError={stallError} {...props} />);
  return props;
}

afterEach(cleanup);

describe("群卡在「成员没能加入讨论」", () => {
  it("接不上接管前的话题：不给没用的「重试」，「停止全部讨论」清掉它", () => {
    const props = renderActions("Members could not be woken: message.member authority epoch does not match the room");
    expect(screen.getByText(/群聊服务接管这个群之前的话题/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "停止全部讨论" }));
    // 原样带上卡片里内核给的成员和执行代次：groups.retry 少了这两项会回 invalid_params。
    expect(props.onClearStall).toHaveBeenCalledWith({
      taskId: "prepare:room-1",
      memberId: "alice, bob",
      executionGeneration: 1,
    });
  });

  it("别的原因：先重试，也可以停止全部讨论", () => {
    const props = renderActions("Members could not be woken: database is locked");
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(props.onRetry).toHaveBeenCalledWith({ taskId: "prepare:room-1", memberId: "alice, bob", executionGeneration: 1 });
    expect(screen.getByRole("button", { name: "停止全部讨论" })).toBeTruthy();
  });

  it("回复结果不确定（不是准备失败）：只有重试", () => {
    const props = { onApprove: vi.fn(), onRetry: vi.fn(), onDiscard: vi.fn(), onClearStall: vi.fn() };
    render(
      <GroupPendingActions
        actions={[{ kind: "retry", member_id: "alice", task_id: "dtask:1", execution_generation: 2 }] as never}
        members={members}
        busy={false}
        {...props}
      />,
    );
    expect(screen.getByRole("button", { name: "重试" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "停止全部讨论" })).toBeNull();
    // 上一次可能已经执行过工具：重试前提醒用户先确认。
    expect(screen.getByText(/上一次可能已经做了一部分操作/)).toBeTruthy();
  });
});
