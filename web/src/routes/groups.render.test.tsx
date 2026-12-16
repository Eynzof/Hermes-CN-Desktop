// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GatewayRpcError } from "@/lib/gateway-client";
import { GroupsRoute } from "./groups";

const h = vi.hoisted(() => ({ capabilities: {} as Record<string, unknown> }));

vi.mock("@/hooks/use-group-chat", () => ({
  useGroupsLiveSync: () => undefined,
  useGroupCapabilities: () => h.capabilities,
  useGroupRooms: () => ({ isLoading: false, isError: false, data: [] }),
}));
vi.mock("@/components/group-chat/create-group-dialog", () => ({ CreateGroupDialog: () => null }));

const renderList = () =>
  render(
    <MemoryRouter>
      <GroupsRoute />
    </MemoryRouter>,
  );
const createButtons = () => screen.getAllByRole("button", { name: /新建群聊/ }) as HTMLButtonElement[];

describe("群聊列表：读不到群聊能力时", () => {
  afterEach(cleanup);

  it("内核不认识 groups.*：提示升级内核，不能新建", () => {
    h.capabilities = { isError: true, isFetching: false, error: new GatewayRpcError(-32601, "unknown method"), refetch: vi.fn() };
    renderList();
    expect(screen.getByText(/当前内核不支持群聊/)).toBeTruthy();
    expect(createButtons().every((button) => button.disabled)).toBe(true);
  });

  it("连不上内核：说连不上，可以重试，不当成不支持", () => {
    const refetch = vi.fn();
    h.capabilities = { isError: true, isFetching: false, error: new Error("connection closed"), refetch };
    renderList();
    expect(screen.queryByText(/当前内核不支持群聊/)).toBeNull();
    expect(screen.getByText(/暂时连不上群聊服务/)).toBeTruthy();
    expect(createButtons().some((button) => button.disabled)).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });
});
