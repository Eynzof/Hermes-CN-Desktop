// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GatewayRpcError } from "@/lib/gateway-client";
import { WorkbenchGroupsPane } from "@/components/app-shell/workbench-groups-pane";
import { GroupsRoute } from "./groups";

const h = vi.hoisted(() => ({
  capabilities: {} as Record<string, unknown>,
  rooms: [] as unknown[],
  gatewayPhase: "off",
  /** 不设就按 gatewayPhase === "starting"。 */
  gatewayHold: undefined as boolean | undefined,
  /** 第一次网关状态还没回来。 */
  gatewayChecking: false,
  start: { busy: false, locked: false, error: null as string | null, start: (() => undefined) as () => void },
}));

vi.mock("@/hooks/use-group-chat", () => ({
  useGroupsLiveSync: () => undefined,
  useGroupCapabilities: () => h.capabilities,
  useGroupRooms: () => ({ isLoading: false, isError: false, data: h.rooms }),
  useGroupGatewayState: () => ({
    phase: h.gatewayPhase,
    holdWrites: h.gatewayHold ?? (h.gatewayChecking || h.gatewayPhase === "starting"),
    checking: h.gatewayChecking,
  }),
  groupCreateHoldText: (state: { holdWrites: boolean; checking: boolean }) =>
    !state.holdWrites ? "" : state.checking ? "正在确认群聊服务状态，稍等一下再建群" : "群聊服务启动中，稍等一下再建群",
}));
vi.mock("@/hooks/use-start-group-gateway", () => ({ useStartGroupGateway: () => h.start }));
vi.mock("@/hooks/use-agents", () => ({
  useAgents: () => ({ profiles: [], agents: [] }),
  useAgentAvatar: () => ({ data: null }),
}));
vi.mock("@/components/group-chat/create-group-dialog", () => ({
  CreateGroupDialog: ({ open }: { open: boolean }) =>
    open ? <div role="dialog" aria-label="新建群聊">新建群聊弹窗</div> : null,
}));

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

const room = {
  room_id: "r1",
  name: "调研小组",
  members: [{ member_id: "m1", profile: "alice", display_name: "Alice" }],
  updated_at: 1_700_000_000,
};

describe("群聊列表：网关没在跑时", () => {
  afterEach(() => {
    cleanup();
    h.rooms = [];
    h.gatewayPhase = "off";
    h.gatewayHold = undefined;
    h.gatewayChecking = false;
    h.start = { busy: false, locked: false, error: null, start: () => undefined };
  });

  const ready = () => {
    h.capabilities = { isError: false, data: { methods: ["groups.create"], driver: true } };
  };

  it("网关启动中：提示稍后出现，不显示「还没有群聊」", () => {
    ready();
    h.gatewayPhase = "starting";
    renderList();
    expect(screen.getByText(/群聊服务启动中/)).toBeTruthy();
    expect(screen.queryByText("还没有群聊")).toBeNull();
    expect(screen.queryByRole("button", { name: "启动群聊服务" })).toBeNull();
    // 这时建的群由 Hermes 自己托管、马上又要移交给网关：等网关起来再建。
    const create = screen.getByRole("button", { name: /新建群聊/ }) as HTMLButtonElement;
    expect(create.disabled).toBe(true);
    expect(create.title).toContain("群聊服务启动中");
  });

  it("网关启动中、已有群：照常列出", () => {
    ready();
    h.gatewayPhase = "starting";
    h.rooms = [room];
    renderList();
    expect(screen.getByText(/群聊服务启动中/)).toBeTruthy();
    expect(screen.getByText("调研小组")).toBeTruthy();
  });

  it("网关被停了：说明看不到群，可以一键启动", () => {
    ready();
    h.gatewayPhase = "stopped";
    const start = vi.fn();
    h.start = { busy: false, locked: false, error: null, start };
    renderList();
    expect(screen.getByText(/群聊服务已停止/)).toBeTruthy();
    expect(screen.queryByText("还没有群聊")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "启动群聊服务" }));
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("一键启动没成功：把原因写出来，按钮还能再点", () => {
    ready();
    h.gatewayPhase = "paused";
    h.start = { busy: false, locked: false, error: "群聊服务启动进程过早退出", start: vi.fn() };
    renderList();
    expect(screen.getByRole("alert").textContent).toBe("没能启动：群聊服务启动进程过早退出");
    expect((screen.getByRole("button", { name: "启动群聊服务" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("启动中：按钮不能再点，不显示上次的错误", () => {
    ready();
    h.gatewayPhase = "stopped";
    h.start = { busy: true, locked: false, error: "上次的错误", start: vi.fn() };
    renderList();
    expect((screen.getByRole("button", { name: "启动中…" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("冷启动后第一次网关状态还没回来：「新建群聊」先灰着，说正在确认", () => {
    ready();
    h.gatewayChecking = true;
    renderList();
    // 空态下只保留唯一实心主按钮「新建群聊」，且保持禁用提示。
    const buttons = createButtons();
    expect(buttons).toHaveLength(1);
    expect(buttons[0].disabled).toBe(true);
    expect(buttons[0].title).toBe("正在确认群聊服务状态，稍等一下再建群");
  });

  it("启动太久（超过上限）：还提示启动中，但能新建群", () => {
    ready();
    h.gatewayPhase = "starting";
    h.gatewayHold = false;
    renderList();
    expect(screen.getByText(/群聊服务启动中/)).toBeTruthy();
    const create = screen.getByRole("button", { name: /新建群聊/ }) as HTMLButtonElement;
    expect(create.disabled).toBe(false);
    expect(create.title).toBe("");
  });

  it("已暂停、已停止：能新建群（这时的群由 Hermes 自己托管，照常能用）", () => {
    ready();
    for (const phase of ["paused", "stopped"]) {
      h.gatewayPhase = phase;
      renderList();
      expect((screen.getByRole("button", { name: /新建群聊/ }) as HTMLButtonElement).disabled).toBe(false);
      cleanup();
    }
  });

  it("网关多次没起来：说没能启动", () => {
    ready();
    h.gatewayPhase = "paused";
    renderList();
    expect(screen.getByText(/群聊服务没能启动/)).toBeTruthy();
  });

  it("没有 bot、没配消息平台（off）或网关在跑：和以前一样", () => {
    ready();
    for (const phase of ["off", "running"]) {
      h.gatewayPhase = phase;
      renderList();
      expect(screen.queryByRole("status")).toBeNull();
      expect(screen.getByText("还没有群聊")).toBeTruthy();
      cleanup();
    }
  });

  it("已在 /groups 页时点侧栏 Rail 2 的「新建群聊」能直接弹出新建群聊弹窗", async () => {
    ready();
    h.gatewayPhase = "running";
    render(
      <MemoryRouter initialEntries={["/groups"]}>
        <WorkbenchGroupsPane />
        <Routes>
          <Route path="/groups" element={<GroupsRoute />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.queryByRole("dialog", { name: "新建群聊" })).toBeNull();
    fireEvent.click(screen.getAllByRole("button", { name: "新建群聊" })[0]);
    await waitFor(() => {
      expect(screen.getByRole("dialog", { name: "新建群聊" })).toBeTruthy();
    });
  });
});
