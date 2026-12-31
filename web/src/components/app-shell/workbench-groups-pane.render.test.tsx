// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createStore, Provider as JotaiProvider } from "jotai";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GroupRoom } from "@hermes/protocol";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import { resetAllGroupNavMemoryForTests } from "@/lib/group-route-memory";
import {
  groupCollabRailOpenAtom,
  groupCollabRailTabAtom,
  groupRoomSummariesAtom,
} from "@/stores/group-chat-ui";
import { WorkbenchGroupsPane } from "./workbench-groups-pane";

const h = vi.hoisted(() => ({
  rooms: [] as GroupRoom[],
  listError: null as Error | null,
  refetch: vi.fn(),
  renameMutate: vi.fn(),
  disbandMutateAsync: vi.fn(),
  confirm: vi.fn(async (_opts?: { body?: string }) => true),
}));

vi.mock("@/hooks/use-group-chat", () => ({
  useGroupsLiveSync: () => undefined,
  useGroupCapabilities: () => ({ data: { methods: ["groups.create"], driver: true }, isError: false }),
  useGroupGatewayState: () => ({ phase: "running", holdWrites: false, checking: false }),
  useGroupRooms: () => ({
    isLoading: false, isError: !!h.listError, error: h.listError, data: h.rooms, refetch: h.refetch,
  }),
  useGroupSidebarMutations: () => ({
    rename: { mutate: h.renameMutate, isPending: false },
    disband: { mutateAsync: h.disbandMutateAsync, isPending: false },
  }),
  groupCreateHoldText: () => "",
}));
vi.mock("@/lib/use-confirm", () => ({
  useOptionalConfirm: () => ({ confirm: h.confirm }),
}));
vi.mock("@/components/bots/profile-avatar", () => ({
  ProfileAvatar: ({ profile }: { profile: string }) => <span data-testid={`av-${profile}`} />,
}));

function makeRoom(id: string, name: string, updatedAt: number): GroupRoom {
  return {
    room_id: id,
    name,
    members: [
      { member_id: "chief", profile: "chief", handle: "chief", display_name: "幕僚长" },
      { member_id: "cfo", profile: "cfo", handle: "cfo", display_name: "财务官" },
    ],
    revision: 1,
    created_at: updatedAt - 10,
    updated_at: updatedAt,
  };
}

function Loc() {
  const location = useLocation();
  return <div data-testid="loc">{location.pathname}</div>;
}

function renderPane(initialPath = "/groups/r1", store = createStore()) {
  const view = render(
    <JotaiProvider store={store}>
      <MemoryRouter initialEntries={[initialPath]}>
        <WorkbenchGroupsPane />
        <Routes>
          <Route path="*" element={<Loc />} />
        </Routes>
      </MemoryRouter>
    </JotaiProvider>,
  );
  return { ...view, store };
}

describe("WorkbenchGroupsPane", () => {
  beforeEach(() => {
    __resetUiStoreForTests();
    resetAllGroupNavMemoryForTests();
    h.listError = null;
    h.refetch.mockReset();
    h.renameMutate.mockReset();
    h.disbandMutateAsync.mockReset().mockResolvedValue({});
    h.confirm.mockReset().mockResolvedValue(true);
    h.rooms = [
      makeRoom("r1", "Q1 新产品发布评审会", 1_800_000_300),
      makeRoom("r2", "架构与选型圆桌讨论", 1_800_000_200),
      makeRoom("r3", "周报与运营复盘小组", 1_800_000_100),
    ];
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  it("群列表错误可重试，不显示空态", () => {
    h.listError = new Error("连接超时");
    h.rooms = [];
    renderPane();
    expect(screen.queryByText("还没有群聊")).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("群聊列表加载失败");
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(h.refetch).toHaveBeenCalledOnce();
  });

  it("重命名和解散失败提示原因，保留当前群", async () => {
    h.renameMutate.mockImplementationOnce((_, callbacks) => callbacks?.onError(new Error("名称重复")));
    h.disbandMutateAsync.mockRejectedValueOnce(new Error("权限不足"));
    renderPane();
    const menu = () => fireEvent.contextMenu(screen.getByText("Q1 新产品发布评审会").closest('[data-testid="workbench-group-row"]')!);
    menu();
    fireEvent.click(screen.getByRole("menuitem", { name: "重命名" }));
    const input = screen.getByLabelText("重命名群聊");
    fireEvent.change(input, { target: { value: "新名称" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByRole("alert").textContent).toContain("名称重复");
    menu();
    fireEvent.click(screen.getByRole("menuitem", { name: "解散群聊" }));
    expect((await screen.findByText(/解散群聊失败/)).textContent).toContain("权限不足");
    expect(screen.getByTestId("loc").textContent).toBe("/groups/r1");
  });

  it("按进行中 / 已置顶 / 最近群聊分区展示，并支持搜索群名或成员名与状态筛选", () => {
    const store = createStore();
    store.set(groupRoomSummariesAtom, {
      r1: {
        roomId: "r1",
        working: true,
        blocked: false,
        pendingCount: 0,
        activeMemberName: "调研专家",
        activeTool: "web_search",
        roundIndex: 2,
        routing: "lead",
        updatedAt: 1_800_000_300,
      },
      r2: {
        roomId: "r2",
        working: false,
        blocked: true,
        pendingCount: 1,
        pendingMemberName: "财务官",
        routing: "auto",
        updatedAt: 1_800_000_200,
      },
    });
    renderPane("/groups/r1", store);

    const runningSection = screen.getByRole("region", { name: "进行中" });
    expect(within(runningSection).getByText("Q1 新产品发布评审会")).toBeTruthy();
    expect(within(runningSection).getByText(/调研专家 网页搜索中 · 第 2 轮/)).toBeTruthy();
    expect(within(runningSection).getByText("需你确认 · 财务官")).toBeTruthy();

    // 筛选「待处理」只显示 r2
    fireEvent.click(screen.getByTestId("groups-filter-toggle"));
    fireEvent.click(screen.getByRole("menuitemradio", { name: /待处理/ }));
    expect(screen.getByText("架构与选型圆桌讨论")).toBeTruthy();
    expect(screen.queryByText("周报与运营复盘小组")).toBeNull();

    // 切回「全部」后搜索成员名或群名
    fireEvent.click(screen.getByTestId("groups-filter-toggle"));
    fireEvent.click(screen.getByRole("menuitemradio", { name: /全部/ }));
    fireEvent.click(screen.getByTestId("groups-search-toggle"));
    fireEvent.change(screen.getByTestId("groups-search-input"), { target: { value: "运营复盘" } });
    expect(screen.getByText("周报与运营复盘小组")).toBeTruthy();
    expect(screen.queryByText("Q1 新产品发布评审会")).toBeNull();
  });

  it("右键菜单支持置顶、静音、行内重命名、打开设置面板、4 秒撤销软归档与解散自动回退", async () => {
    vi.useFakeTimers();
    const store = createStore();
    renderPane("/groups/r1", store);

    const row2 = screen.getByText("架构与选型圆桌讨论").closest('[data-testid="workbench-group-row"]')!;

    // 置顶 r2
    fireEvent.contextMenu(row2);
    fireEvent.click(screen.getByRole("menuitem", { name: "置顶群聊" }));
    expect(within(screen.getByRole("region", { name: "已置顶" })).getByText("架构与选型圆桌讨论")).toBeTruthy();

    // 静音 r2
    fireEvent.contextMenu(screen.getByText("架构与选型圆桌讨论").closest('[data-testid="workbench-group-row"]')!);
    fireEvent.click(screen.getByRole("menuitem", { name: "消息静音" }));
    expect(screen.getByLabelText("已静音")).toBeTruthy();

    // 行内重命名 r2
    fireEvent.contextMenu(screen.getByText("架构与选型圆桌讨论").closest('[data-testid="workbench-group-row"]')!);
    fireEvent.click(screen.getByRole("menuitem", { name: "重命名" }));
    const renameInput = screen.getByLabelText("重命名群聊") as HTMLInputElement;
    fireEvent.change(renameInput, { target: { value: "后端架构评审会" } });
    fireEvent.keyDown(renameInput, { key: "Enter" });
    expect(h.renameMutate.mock.calls[0][0]).toEqual({ roomId: "r2", name: "后端架构评审会" });

    // 打开设置面板并跳转
    fireEvent.contextMenu(screen.getByText("架构与选型圆桌讨论").closest('[data-testid="workbench-group-row"]')!);
    fireEvent.click(screen.getByRole("menuitem", { name: "群成员与设置" }));
    expect(store.get(groupCollabRailOpenAtom)).toBe(true);
    expect(store.get(groupCollabRailTabAtom)).toBe("settings");
    expect(screen.getByTestId("loc").textContent).toBe("/groups/r2");

    // 软归档 r3，4s 内可撤销（左）或立即归档（右）；点击立即归档跳过倒计时并在收起后落盘
    fireEvent.contextMenu(screen.getByText("周报与运营复盘小组").closest('[data-testid="workbench-group-row"]')!);
    fireEvent.click(screen.getByRole("menuitem", { name: "归档群聊" }));
    const pendingTray = screen.getByTestId("group-pending-archive-r3");
    expect(pendingTray.textContent).toContain("即将归档");
    const undoBtn = screen.getByRole("button", { name: "撤销归档「周报与运营复盘小组」" }) as HTMLButtonElement;
    const commitNowBtn = screen.getByRole("button", { name: "立即归档「周报与运营复盘小组」" }) as HTMLButtonElement;
    expect(undoBtn.textContent?.trim()).toBe("撤销");
    expect(commitNowBtn.textContent?.trim()).toBe("立即归档");
    expect(commitNowBtn.getAttribute("data-archive-commit-now-btn")).toBe("true");
    expect(undoBtn.compareDocumentPosition(commitNowBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    fireEvent.click(undoBtn);
    expect(screen.queryByTestId("group-pending-archive-r3")).toBeNull();
    expect(screen.getByText("周报与运营复盘小组")).toBeTruthy();

    fireEvent.contextMenu(screen.getByText("周报与运营复盘小组").closest('[data-testid="workbench-group-row"]')!);
    fireEvent.click(screen.getByRole("menuitem", { name: "归档群聊" }));
    const fastCommitBtn = screen.getByRole("button", { name: "立即归档「周报与运营复盘小组」" }) as HTMLButtonElement;
    const fastUndoBtn = screen.getByRole("button", { name: "撤销归档「周报与运营复盘小组」" }) as HTMLButtonElement;
    fireEvent.click(fastCommitBtn);
    expect(screen.getByTestId("group-pending-archive-r3").getAttribute("data-archive-phase")).toBe("collapsing");
    expect(fastCommitBtn.disabled).toBe(true);
    expect(fastUndoBtn.disabled).toBe(true);
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(screen.queryByText("周报与运营复盘小组")).toBeNull();
    expect(screen.getByTestId("groups-pane-footer").textContent).toContain("已归档 1");

    // 切到已归档视图并恢复 r3
    fireEvent.click(screen.getByRole("button", { name: "已归档 1" }));
    expect(screen.getByTestId("groups-archived-banner")).toBeTruthy();
    expect(screen.getByText("周报与运营复盘小组")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "恢复群聊 周报与运营复盘小组" }));
    fireEvent.click(screen.getByRole("button", { name: "返回全部" }));
    expect(screen.getByText("周报与运营复盘小组")).toBeTruthy();

    // 解散当前停留群 r2 -> 二次确认后自动切到下一个活跃群 r1
    vi.useRealTimers();
    fireEvent.contextMenu(screen.getByText("架构与选型圆桌讨论").closest('[data-testid="workbench-group-row"]')!);
    fireEvent.click(screen.getByRole("menuitem", { name: "解散群聊" }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(h.confirm).toHaveBeenCalledTimes(1);
    const confirmBody = (h.confirm.mock.calls[0]?.[0] as { body?: string } | undefined)?.body ?? "";
    expect(confirmBody).not.toContain("永久删除");
    expect(confirmBody).toContain("90 天");
    expect(h.disbandMutateAsync).toHaveBeenCalledWith("r2");
    expect(screen.getByTestId("loc").textContent).toBe("/groups/r1");
  });
});
