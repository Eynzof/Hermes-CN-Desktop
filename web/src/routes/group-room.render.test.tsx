// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GatewayRpcError } from "@/lib/gateway-client";
import { GroupRoomRoute } from "./group-room";

type SendOptions = { onSuccess?: () => void; onError?: (error: unknown) => void };

const h = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  log: {} as Record<string, unknown>,
  sendResults: [] as ("ok" | "fail")[],
  mutate: vi.fn(),
}));

const mutation = () => ({ isPending: false, mutateAsync: vi.fn() });

vi.mock("@/hooks/use-group-chat", () => ({
  useGroupsLiveSync: () => undefined,
  useGroupCapabilities: () => ({ data: { driver: true, methods: ["groups.create"] } }),
  useGroupRoom: () => ({
    state: h.state,
    log: h.log,
    driver: { running: true, working: false, member_activity: [], pending_actions: [] },
    busy: false,
  }),
  useSendGroupMessage: () => ({ isPending: false, mutate: h.mutate }),
  useGroupRoomActions: () => ({
    stop: mutation(),
    resume: mutation(),
    approve: mutation(),
    retry: mutation(),
    discard: mutation(),
  }),
}));
vi.mock("@/components/group-chat/group-timeline", () => ({ GroupTimeline: () => null }));
vi.mock("@/components/group-chat/group-settings-dialog", () => ({ GroupSettingsDialog: () => null }));

const room = {
  room_id: "room-1",
  name: "测试群",
  members: [
    { member_id: "alice", profile: "alice", handle: "alice" },
    { member_id: "bob", profile: "bob", handle: "bob" },
  ],
};

function okState() {
  return { isLoading: false, isError: false, isFetching: false, error: null, refetch: vi.fn(), data: { room, context: { routing: "everyone" } } };
}

function okLog() {
  return { isLoading: false, isError: false, isFetching: false, error: null, refetch: vi.fn(), data: { events: [], lastSeq: 0 } };
}

function renderRoom() {
  return render(
    <MemoryRouter initialEntries={["/groups/room-1"]}>
      <Routes>
        <Route path="/groups/:roomId" element={<GroupRoomRoute />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("群聊页面", () => {
  afterEach(cleanup);
  beforeEach(() => {
    h.state = okState();
    h.log = okLog();
    h.sendResults = [];
    h.mutate.mockReset();
    h.mutate.mockImplementation((_input: unknown, options: SendOptions) => {
      if (h.sendResults.shift() === "fail") options.onError?.(new Error("request timeout"));
      else options.onSuccess?.();
    });
  });

  it("聊天记录第一次没加载出来：显示错误和重试，不显示「群已建好」，先不让发言", () => {
    const refetch = vi.fn();
    h.log = { isLoading: false, isError: true, isFetching: false, error: new Error("connection closed"), refetch, data: undefined };
    renderRoom();
    expect(screen.getByText(/聊天记录没有加载出来/)).toBeTruthy();
    expect(screen.queryByText(/群已建好/)).toBeNull();
    expect((screen.getByLabelText("群聊消息") as HTMLTextAreaElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("记录加载好了但最新一次刷新失败：保留已有内容，在输入框上方提示并可重试", () => {
    const refetch = vi.fn();
    h.log = { ...okLog(), isError: true, error: new Error("request timeout"), refetch };
    renderRoom();
    expect(screen.getByText(/群已建好/)).toBeTruthy();
    expect(screen.getByText(/最新消息没有拉下来/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("群不存在（含已解散）：只给返回列表", () => {
    h.state = { ...okState(), isError: true, error: new GatewayRpcError(4114, "hosted room not found"), data: undefined };
    renderRoom();
    expect(screen.getByText("找不到这个群，可能已经解散了。")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
  });

  it("第一次就连不上：不说找不到群，给重试", () => {
    const refetch = vi.fn();
    h.state = { ...okState(), isError: true, error: new Error("connection closed"), data: undefined, refetch };
    renderRoom();
    expect(screen.queryByText(/找不到这个群/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("发送失败后重发同一份草稿沿用 event_id；发成功后、或草稿改过，换新的", () => {
    h.sendResults = ["fail", "ok", "fail", "ok"];
    renderRoom();
    const input = screen.getByLabelText("群聊消息");
    const send = () => fireEvent.click(screen.getByRole("button", { name: "发送" }));
    const eventIdOf = (call: number) => (h.mutate.mock.calls[call]![0] as { eventId: string }).eventId;

    fireEvent.change(input, { target: { value: "大家好" } });
    send(); // 失败
    send(); // 重发，成功
    expect(h.mutate).toHaveBeenCalledTimes(2);
    expect(eventIdOf(1)).toBe(eventIdOf(0));
    expect((input as HTMLTextAreaElement).value).toBe("");

    fireEvent.change(input, { target: { value: "大家好" } });
    send(); // 同样的文字，但上一条已经发出去了：新 id。失败
    expect(eventIdOf(2)).not.toBe(eventIdOf(1));

    fireEvent.change(input, { target: { value: "大家好！" } });
    send(); // 草稿改过：新 id
    expect(eventIdOf(3)).not.toBe(eventIdOf(2));
    expect(h.mutate.mock.calls.map((call) => (call[0] as { text: string }).text)).toEqual(["大家好", "大家好", "大家好", "大家好！"]);
  });
});
