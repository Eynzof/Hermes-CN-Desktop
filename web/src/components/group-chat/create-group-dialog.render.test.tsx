// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CreateGroupDialog } from "./create-group-dialog";

const h = vi.hoisted(() => ({
  gateway: { phase: "running", holdWrites: false, checking: false },
  mutate: vi.fn(),
}));

vi.mock("@/hooks/use-group-chat", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/use-group-chat")>();
  return {
    groupCreateHoldText: actual.groupCreateHoldText,
    useGroupCapabilities: () => ({ data: { seatable_profiles: ["default", "alice"], methods: ["groups.create"] } }),
    useCreateGroupRoom: () => ({ isPending: false, mutate: h.mutate, reset: () => undefined }),
    useGroupGatewayState: () => h.gateway,
  };
});
vi.mock("@/hooks/use-profiles", () => ({ useProfiles: () => ({ data: [], isLoading: false }) }));
vi.mock("@/components/bots/profile-avatar", () => ({ ProfileAvatar: () => null }));

const renderDialog = () =>
  render(<CreateGroupDialog open onOpenChange={() => undefined} onCreated={() => undefined} />);
const pickTwo = () => {
  for (const box of screen.getAllByRole("checkbox").slice(0, 2)) fireEvent.click(box);
};
const submitButton = () => screen.getByRole("button", { name: "建群" }) as HTMLButtonElement;

beforeEach(() => {
  h.gateway = { phase: "running", holdWrites: false, checking: false };
  h.mutate.mockReset();
});
afterEach(cleanup);

describe("建群对话框：网关起来之前不让建", () => {
  it("网关在跑：照常能建", () => {
    renderDialog();
    pickTwo();
    expect(submitButton().disabled).toBe(false);
    fireEvent.submit(submitButton().closest("form")!);
    expect(h.mutate).toHaveBeenCalledTimes(1);
  });

  it("对话框开着时网关重启（启动中）：按钮灰掉、说明原因，提交也不发", () => {
    const { rerender } = renderDialog();
    pickTwo();
    h.gateway = { phase: "starting", holdWrites: true, checking: false };
    rerender(<CreateGroupDialog open onOpenChange={() => undefined} onCreated={() => undefined} />);
    expect(submitButton().disabled).toBe(true);
    expect(screen.getByTestId("group-create-hold").textContent).toBe("群聊服务启动中，稍等一下再建群");
    fireEvent.submit(submitButton().closest("form")!);
    expect(h.mutate).not.toHaveBeenCalled();
  });

  it("第一次网关状态还没回来：说正在确认，不让建", () => {
    h.gateway = { phase: "off", holdWrites: true, checking: true };
    renderDialog();
    pickTwo();
    expect(submitButton().disabled).toBe(true);
    expect(screen.getByTestId("group-create-hold").textContent).toBe("正在确认群聊服务状态，稍等一下再建群");
    fireEvent.submit(submitButton().closest("form")!);
    expect(h.mutate).not.toHaveBeenCalled();
  });

  it("超过上限（只提示不拦）、已暂停：能建", () => {
    h.gateway = { phase: "paused", holdWrites: false, checking: false };
    renderDialog();
    pickTwo();
    expect(screen.queryByTestId("group-create-hold")).toBeNull();
    fireEvent.submit(submitButton().closest("form")!);
    expect(h.mutate).toHaveBeenCalledTimes(1);
  });
});
