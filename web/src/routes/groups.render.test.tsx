// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GatewayRpcError } from "@/lib/gateway-client";
import type { GroupCandidateRow } from "@/components/group-chat/create-group-dialog";
import { WorkbenchGroupsPane } from "@/components/app-shell/workbench-groups-pane";
import { GroupsRoute } from "./groups";

const h = vi.hoisted(() => ({
  capabilities: {} as Record<string, unknown>,
  rooms: [] as unknown[],
  candidates: [] as GroupCandidateRow[],
  gatewayPhase: "off",
  gatewayHold: undefined as boolean | undefined,
  gatewayChecking: false,
  start: {
    busy: false,
    locked: false,
    error: null as string | null,
    start: (() => undefined) as () => void,
  },
  createMutate: vi.fn(),
  renameMutate: vi.fn(),
  disbandMutateAsync: vi.fn(),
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
  useCreateGroupRoom: () => ({
    isPending: false,
    mutate: h.createMutate,
    reset: () => undefined,
  }),
  useGroupSidebarMutations: () => ({
    rename: { mutate: h.renameMutate, isPending: false },
    disband: { mutateAsync: h.disbandMutateAsync, isPending: false },
  }),
  groupCreateHoldText: (state: { holdWrites: boolean; checking: boolean }) =>
    !state.holdWrites
      ? ""
      : state.checking
        ? "正在确认群聊服务状态，稍等一下再建群"
        : "群聊服务启动中，稍等一下再建群",
}));
vi.mock("@/hooks/use-start-group-gateway", () => ({ useStartGroupGateway: () => h.start }));
vi.mock("@/lib/use-confirm", () => ({
  useOptionalConfirm: () => ({ confirm: vi.fn(async () => true) }),
}));
vi.mock("@/hooks/use-agents", () => ({
  useAgents: () => ({ profiles: [], agents: [] }),
  useAgentAvatar: () => ({ data: null }),
}));
vi.mock("@/components/bots/profile-avatar", () => ({
  ProfileAvatar: ({ profile }: { profile: string }) => <span data-testid={`avatar-${profile}`} />,
}));
vi.mock("@/components/group-chat/create-group-dialog", () => ({
  useGroupCandidates: () => ({ rows: h.candidates, loading: false }),
  CreateGroupDialog: ({ open }: { open: boolean }) =>
    open ? <div role="dialog" aria-label="新建群聊">新建群聊弹窗</div> : null,
}));

function defaultCandidates(): GroupCandidateRow[] {
  return [
    {
      profile: "chief",
      label: "幕僚长",
      displayName: "幕僚长",
      secondarySlug: "chief",
      model: "claude-opus-5-6",
      summary: "议题拆解、分派与终审拍板",
      meta: "claude-opus-5-6 · 议题拆解、分派与终审拍板",
    },
    {
      profile: "research",
      label: "调研专家",
      displayName: "调研专家",
      secondarySlug: "research",
      model: "gemini-4-neon",
      summary: "竞品锚点核验与行业证据",
      meta: "gemini-4-neon · 竞品锚点核验与行业证据",
    },
    {
      profile: "cfo",
      label: "财务官",
      displayName: "财务官",
      secondarySlug: "cfo",
      model: "gpt-6.3-astra",
      summary: "毛利测算与 token 配额建模",
      meta: "gpt-6.3-astra · 毛利测算与 token 配额建模",
    },
    {
      profile: "archivist",
      label: "档案官",
      displayName: "档案官",
      secondarySlug: "archivist",
      model: "deepseek-flash",
      summary: "一页评审纪要与归档清单",
      meta: "deepseek-flash · 一页评审纪要与归档清单",
    },
  ];
}

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="loc">{loc.pathname}</div>;
}

const renderLauncher = () =>
  render(
    <MemoryRouter initialEntries={["/groups"]}>
      <Routes>
        <Route path="/groups" element={<GroupsRoute />} />
        <Route path="/groups/:roomId" element={<LocationProbe />} />
      </Routes>
    </MemoryRouter>,
  );

describe("群聊启动与模板工作台（/groups）", () => {
  beforeEach(() => {
    h.capabilities = { isError: false, data: { methods: ["groups.create"], driver: true } };
    h.rooms = [];
    h.candidates = defaultCandidates();
    h.gatewayPhase = "running";
    h.gatewayHold = undefined;
    h.gatewayChecking = false;
    h.start = { busy: false, locked: false, error: null, start: () => undefined };
    h.createMutate.mockReset();
  });

  afterEach(cleanup);

  it("渲染 4 套内置模板并按本地智能体自动匹配成员，不再重复渲染群列表", () => {
    h.rooms = [
      {
        room_id: "r-existing",
        name: "已存在的群聊不应出现在启动页主区",
        members: [{ member_id: "chief", profile: "chief", handle: "chief" }],
        updated_at: 1_700_000_000,
      },
    ];
    renderLauncher();
    expect(screen.getByTestId("groups-launcher-page")).toBeTruthy();
    expect(screen.getByTestId("group-template-product-review")).toBeTruthy();
    expect(screen.getByTestId("group-template-code-review")).toBeTruthy();
    expect(screen.getByTestId("group-template-topic-research")).toBeTruthy();
    expect(screen.getByTestId("group-template-custom")).toBeTruthy();
    // 消灭重复群列表
    expect(screen.queryByText("已存在的群聊不应出现在启动页主区")).toBeNull();
    // 默认选中产品方案评审会，自动匹配 4/4 位成员
    expect(screen.getByTestId("launcher-member-count").textContent).toContain("已选 4 / 6");
    expect(screen.getByTestId("launcher-summary").textContent).toContain("组长统筹（幕僚长）");
  });

  it("填写首条开场议题后点击「创建群聊并发送」，携带 initialMessage 并跳转群房间", async () => {
    h.createMutate.mockImplementation(
      (
        _input: unknown,
        options: { onSuccess?: (room: { room_id: string }) => void },
      ) => {
        options.onSuccess?.({ room_id: "room-new-1" });
      },
    );
    renderLauncher();

    fireEvent.change(screen.getByLabelText("群聊名称"), {
      target: { value: "Q2 定价评审会" },
    });
    fireEvent.change(screen.getByLabelText("首条开场议题（可选）"), {
      target: { value: "请各位核验 99 元月付毛利红线。" },
    });

    const submitBtn = screen.getByRole("button", { name: /创建群聊并发送/ });
    fireEvent.click(submitBtn);

    expect(h.createMutate).toHaveBeenCalledTimes(1);
    const payload = h.createMutate.mock.calls[0]![0];
    expect(payload).toMatchObject({
      name: "Q2 定价评审会",
      routing: "lead",
      leadMemberId: "chief",
      initialMessage: "请各位核验 99 元月付毛利红线。",
    });
    expect(payload.members).toHaveLength(4);
    await waitFor(() => expect(screen.getByTestId("loc").textContent).toBe("/groups/room-new-1"));
  });

  it("切换至「自由组建」清空模板预设；本地智能体不足 2 位时显示创建引导", () => {
    h.candidates = [defaultCandidates()[0]!];
    renderLauncher();
    expect(screen.getByTestId("launcher-few-agents")).toBeTruthy();
    expect(screen.getByRole("button", { name: "前往智能体管理创建" })).toBeTruthy();

    cleanup();
    h.candidates = defaultCandidates();
    renderLauncher();
    fireEvent.click(screen.getByTestId("group-template-custom"));
    expect(screen.getByTestId("launcher-member-count").textContent).toContain("已选 0 / 6");
    expect((screen.getByRole("button", { name: "创建群聊" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("内核不支持或网关启动中时禁用建群主按钮并保留健康状态横幅", () => {
    h.capabilities = {
      isError: true,
      isFetching: false,
      error: new GatewayRpcError(-32601, "unknown method"),
      refetch: vi.fn(),
    };
    renderLauncher();
    expect(screen.getAllByText(/当前内核不支持群聊/).length).toBeGreaterThanOrEqual(1);
    expect((screen.getByRole("button", { name: "创建群聊" }) as HTMLButtonElement).disabled).toBe(true);
    cleanup();

    const refetch = vi.fn();
    h.capabilities = {
      isError: true,
      isFetching: false,
      error: new Error("connection closed"),
      refetch,
    };
    renderLauncher();
    expect(screen.getByText(/暂时连不上群聊服务/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(refetch).toHaveBeenCalledTimes(1);
    cleanup();

    h.capabilities = { isError: false, data: { methods: ["groups.create"], driver: true } };
    h.gatewayPhase = "stopped";
    const start = vi.fn();
    h.start = { busy: false, locked: false, error: null, start };
    renderLauncher();
    expect(screen.getByText(/群聊服务已停止/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "启动群聊服务" }));
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("在 /groups 页时侧栏「新建群聊」按钮处于激活态", () => {
    render(
      <MemoryRouter initialEntries={["/groups"]}>
        <WorkbenchGroupsPane />
        <Routes>
          <Route path="/groups" element={<GroupsRoute />} />
        </Routes>
      </MemoryRouter>,
    );
    const btn = screen.getByRole("button", { name: "新建群聊" });
    expect(btn.getAttribute("data-active")).toBe("true");
  });
});
