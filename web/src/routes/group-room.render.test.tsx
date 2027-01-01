// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GatewayRpcError } from "@/lib/gateway-client";
import { forgetComposerDraft, readComposerDraft } from "@/lib/composer-drafts";
import { GroupRoomRoute } from "./group-room";

type SendOptions = { onSuccess?: () => void; onError?: (error: unknown) => void };

const h = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  log: {} as Record<string, unknown>,
  sendResults: [] as ("ok" | "fail")[],
  mutate: vi.fn(),
  openChat: vi.fn(),
  timeline: null as null | Record<string, (...args: never[]) => unknown>,
  profiles: [] as Record<string, unknown>[],
  agents: [] as Record<string, unknown>[],
  methods: ["groups.create"] as string[],
  upload: vi.fn(),
  gatewayPhase: "off" as string,
  /** 不设就按 gatewayPhase === "starting"。 */
  gatewayHold: undefined as boolean | undefined,
  /** 第一次网关状态还没回来。 */
  gatewayChecking: false,
  driver: null as null | Record<string, unknown>,
  actions: null as null | Record<string, { isPending: boolean; mutateAsync: ReturnType<typeof vi.fn> }>,
}));
vi.mock("@/lib/group-chat/client", () => ({ uploadGroupAttachment: h.upload }));

const mutation = () => ({ isPending: false, mutateAsync: vi.fn() });

vi.mock("@/hooks/use-group-chat", () => ({
  useGroupsLiveSync: () => undefined,
  useGroupCapabilities: () => ({ data: { driver: true, methods: h.methods } }),
  useGroupRoom: () => ({
    state: h.state,
    log: h.log,
    driver: h.driver ?? { running: true, working: false, member_activity: [], pending_actions: [] },
    busy: false,
  }),
  useGroupGatewayState: () => ({
    phase: h.gatewayPhase,
    holdWrites: h.gatewayHold ?? (h.gatewayChecking || h.gatewayPhase === "starting"),
    checking: h.gatewayChecking,
  }),
  useSendGroupMessage: () => ({ isPending: false, mutate: h.mutate }),
  useGroupRoomActions: () =>
    (h.actions ??= {
      stop: mutation(),
      resume: mutation(),
      approve: mutation(),
      retry: mutation(),
      discard: mutation(),
      rename: mutation(),
      context: mutation(),
      members: mutation(),
      disband: mutation(),
    }),
}));
vi.mock("@/components/group-chat/group-timeline", () => ({
  replyQuote: (text: string) => text.split("\n")[0] ?? "",
  GroupTimeline: (props: Record<string, (...args: never[]) => unknown>) => {
    h.timeline = props;
    return null;
  },
}));
vi.mock("@/hooks/use-agents", () => ({
  useAgents: () => ({ profiles: h.profiles, agents: h.agents }),
  useOpenAgentChat: () => ({ mutate: h.openChat, isPending: false }),
  useAgentAvatar: () => ({ data: null }),
}));
vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
  useProfiles: () => ({ data: [] }),
}));
vi.mock("@/components/profiles/profile-editors", () => ({
  ProfileSoulDialog: () => null,
  ProfileModelDialog: () => null,
}));
vi.mock("@/components/bots/agent-edit-dialog", () => ({
  AgentEditDialog: ({ agent, note }: { agent: { name: string }; note?: string }) => (
    <div role="dialog" aria-label="编辑智能体">
      编辑 {agent.name}
      {note ? <p>{note}</p> : null}
    </div>
  ),
}));
vi.mock("@/components/group-chat/group-collab-rail", () => ({
  GroupCollabRail: ({ open, activeTab }: { open: boolean; activeTab: string }) =>
    open ? <aside data-testid="mock-collab-rail" data-tab={activeTab} /> : null,
}));

const room = {
  room_id: "room-1",
  name: "测试群",
  members: [
    { member_id: "alice", profile: "alice", handle: "alice" },
    { member_id: "bob", profile: "bob", handle: "bob" },
  ],
};

function profile(name: string, description: string) {
  return {
    name,
    isDefault: false,
    displayName: "",
    description,
    model: "test-model",
    provider: "",
    hasAvatar: false,
    uiMeta: null,
    revisions: {},
    canonical: null,
  };
}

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
    h.timeline = null;
    h.gatewayPhase = "off";
    h.gatewayHold = undefined;
    h.gatewayChecking = false;
    h.driver = null;
    h.actions = null;
    h.openChat.mockReset();
    h.profiles = [
      profile("alice", "Alice 的描述"),
      profile("bob", ""),
    ];
    h.agents = [{ ...h.profiles[0], meta: { title: "研究员" }, handle: "alice", label: "研究员", hidden: false }];
    h.mutate.mockReset();
    h.methods = ["groups.create"];
    h.upload.mockReset();
    forgetComposerDraft({ kind: "group", roomId: "room-1" });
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

  it("点成员栏的成员弹出资料卡，不再直接往输入框塞 @；名字跟着智能体的头衔走", () => {
    renderRoom();
    const input = screen.getByLabelText("群聊消息") as HTMLTextAreaElement;
    fireEvent.click(screen.getByRole("button", { name: /研究员/ }));
    expect(input.value).toBe("");
    const card = screen.getByRole("dialog", { name: "研究员 资料卡" });
    expect(card.textContent).toContain("@alice");
    expect(card.textContent).toContain("Alice 的描述");
    expect(card.textContent).toContain("test-model");
    fireEvent.click(screen.getByRole("button", { name: "@ 此成员" }));
    expect(input.value).toBe("@alice ");
  });

  it("资料卡里的「发消息」打开和智能体的单独对话", () => {
    renderRoom();
    fireEvent.click(screen.getByRole("button", { name: /研究员/ }));
    fireEvent.click(screen.getByRole("button", { name: "发消息" }));
    expect(h.openChat).toHaveBeenCalledWith("alice", expect.anything());
  });

  it("资料卡里的「编辑资料」打开编辑智能体；还不是智能体的档案给出说明", () => {
    renderRoom();
    fireEvent.click(screen.getByRole("button", { name: /研究员/ }));
    fireEvent.click(screen.getByRole("button", { name: "编辑资料" }));
    expect(screen.getByRole("dialog", { name: "编辑智能体" }).textContent).toContain("编辑 alice");
    cleanup();

    renderRoom();
    fireEvent.click(screen.getByRole("button", { name: /bob/ }));
    fireEvent.click(screen.getByRole("button", { name: "编辑资料" }));
    expect(screen.getByRole("dialog", { name: "编辑智能体" }).textContent).toContain("还不是智能体");
  });

  it("档案已经删掉的成员：资料卡只能 @，其余 5 个同级图标按钮不可用", () => {
    h.profiles = [profile("bob", "")];
    h.agents = [];
    renderRoom();
    fireEvent.click(screen.getByRole("button", { name: /alice/ }));
    const card = screen.getByRole("dialog", { name: "alice 资料卡" });
    expect((within(card).getByRole("button", { name: "@ 此成员" }) as HTMLButtonElement).disabled).toBe(false);
    for (const label of ["发消息", "编辑资料", "编辑人格", "模型设置", "管理技能"]) {
      const btn = within(card).getByRole("button", { name: label }) as HTMLButtonElement;
      expect(btn.disabled).toBe(true);
      expect(btn.querySelector("svg")?.getAttribute("width")).toBe("20");
    }
    expect(screen.getByText(/这个档案已经不在了/)).toBeTruthy();
  });

  it("主档案还不是智能体：资料卡不给「编辑资料」（会把主档案变成智能体），其余 5 个同级图标按钮照常；已经是智能体就给", () => {
    const withHermes = { ...room, members: [...room.members, { member_id: "hermes", profile: "default", handle: "hermes" }] };
    h.state = { ...okState(), data: { room: withHermes, context: { routing: "everyone" } } };
    const main = { ...profile("default", "主档案"), isDefault: true };
    h.profiles = [...h.profiles, main];
    renderRoom();
    fireEvent.click(screen.getByRole("button", { name: "Hermes" }));
    const card = screen.getByRole("dialog", { name: "Hermes 资料卡" });
    expect(within(card).queryByRole("button", { name: "编辑资料" })).toBeNull();
    const buttons = within(card).getAllByRole("button");
    expect(buttons).toHaveLength(5);
    const parent = buttons[0]!.parentElement;
    for (const label of ["@ 此成员", "发消息", "编辑人格", "模型设置", "管理技能"]) {
      const btn = within(card).getByRole("button", { name: label });
      expect(btn.parentElement).toBe(parent);
      expect(btn.querySelector("svg")?.getAttribute("width")).toBe("20");
      expect(btn.querySelector("svg")?.getAttribute("height")).toBe("20");
    }
    expect(card.textContent).toContain("default");
    cleanup();

    h.agents = [...h.agents, { ...main, meta: { title: "总管" }, handle: "hermes", label: "总管", hidden: false }];
    renderRoom();
    fireEvent.click(screen.getByRole("button", { name: /总管/ }));
    fireEvent.click(screen.getByRole("button", { name: "编辑资料" }));
    expect(screen.getByRole("dialog", { name: "编辑智能体" }).textContent).toContain("编辑 default");
  });

  it("换一条回复时去掉上一次回复加的 @，取消回复也去掉；自己打的字留着", () => {
    renderRoom();
    const input = screen.getByLabelText("群聊消息") as HTMLTextAreaElement;
    act(() => {
      h.timeline!.onReply({ name: "研究员", handle: "alice", quote: "A 说的", threadId: "thread-a" } as never);
    });
    fireEvent.change(input, { target: { value: "@alice 我觉得" } });
    act(() => {
      h.timeline!.onReply({ name: "bob", handle: "bob", quote: "B 说的", threadId: "thread-b" } as never);
    });
    expect(input.value).toBe("@bob 我觉得");
    fireEvent.click(screen.getByRole("button", { name: "取消回复" }));
    expect(input.value).toBe("我觉得");
  });

  it("回复成员的消息：输入框上方挂引用、@ TA，发出去沿用那条消息的话题；发完引用消失", () => {
    h.sendResults = ["ok"];
    renderRoom();
    const input = screen.getByLabelText("群聊消息") as HTMLTextAreaElement;
    act(() => {
      h.timeline!.onReply({ name: "研究员", handle: "alice", quote: "第一行", threadId: "thread-a" } as never);
    });
    const chip = screen.getByTestId("group-reply-chip");
    expect(chip.textContent).toContain("回复 研究员");
    expect(chip.textContent).toContain("第一行");
    expect(input.value).toBe("@alice ");

    fireEvent.change(input, { target: { value: "@alice 同意" } });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    expect(h.mutate.mock.calls[0]![0]).toMatchObject({ text: "@alice 同意", threadId: "thread-a" });
    expect(screen.queryByTestId("group-reply-chip")).toBeNull();
  });

  it("回复可以取消；不回复时发言开新话题（不带 threadId）", () => {
    h.sendResults = ["ok"];
    renderRoom();
    act(() => {
      h.timeline!.onReply({ name: null, quote: "我说的", threadId: "thread-b" } as never);
    });
    expect(screen.getByTestId("group-reply-chip").textContent).toContain("接着这条说");
    fireEvent.click(screen.getByRole("button", { name: "取消回复" }));
    expect(screen.queryByTestId("group-reply-chip")).toBeNull();

    fireEvent.change(screen.getByLabelText("群聊消息"), { target: { value: "新话题" } });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    expect((h.mutate.mock.calls[0]![0] as { threadId?: string }).threadId).toBeUndefined();
  });
});

describe("群聊输入框：附件、草稿、放回输入框", () => {
  afterEach(cleanup);
  beforeEach(() => {
    h.state = okState();
    h.log = okLog();
    h.timeline = null;
    h.profiles = [];
    h.agents = [];
    h.methods = ["groups.create", "groups.attachment.upload"];
    h.upload.mockReset();
    h.mutate.mockReset();
    h.mutate.mockImplementation((_input: unknown, options: SendOptions) => options.onSuccess?.());
    forgetComposerDraft({ kind: "group", roomId: "room-1" });
    Object.assign(URL, { createObjectURL: vi.fn(() => "blob:preview"), revokeObjectURL: vi.fn() });
  });

  it("带附件发言：先把附件存进群，发言里引用存好的附件；发完清空附件条", async () => {
    h.upload.mockResolvedValue({ attachment_id: "att-saved", kind: "file", name: "说明.txt", size: 5, mime: "text/plain" });
    renderRoom();
    fireEvent.change(screen.getByLabelText("选择附件"), {
      target: { files: [new File([new Uint8Array(5).fill(65)], "说明.txt", { type: "text/plain" })] },
    });
    expect(screen.getByTestId("group-attachment-tray").textContent).toContain("说明.txt");
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    await waitFor(() => expect(h.mutate).toHaveBeenCalledTimes(1));
    expect(h.upload.mock.calls[0]![0]).toMatchObject({ roomId: "room-1", kind: "file", name: "说明.txt", mime: "text/plain" });
    expect(h.mutate.mock.calls[0]![0]).toMatchObject({
      text: "",
      attachments: [{ attachment_id: "att-saved", kind: "file", name: "说明.txt", size: 5, mime: "text/plain" }],
    });
    await waitFor(() => expect(screen.queryByTestId("group-attachment-tray")).toBeNull());
  });

  it("附件没存进去：不发言，提示原因，附件留在输入框里", async () => {
    h.upload.mockRejectedValue(new Error("网关没回应"));
    renderRoom();
    fireEvent.change(screen.getByLabelText("选择附件"), {
      target: { files: [new File([new Uint8Array(5).fill(65)], "说明.txt", { type: "text/plain" })] },
    });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("说明.txt");
    expect(h.mutate).not.toHaveBeenCalled();
    expect(screen.getByTestId("group-attachment-tray").textContent).toContain("说明.txt");
  });

  it("内核不支持附件：不显示附件按钮", () => {
    h.methods = ["groups.create"];
    renderRoom();
    expect(screen.queryByRole("button", { name: "添加附件" })).toBeNull();
  });

  it("草稿按群保存，重新打开还在；发出去就清掉", () => {
    renderRoom();
    fireEvent.change(screen.getByLabelText("群聊消息"), { target: { value: "还没想好" } });
    expect(readComposerDraft({ kind: "group", roomId: "room-1" })).toBe("还没想好");
    cleanup();
    renderRoom();
    expect((screen.getByLabelText("群聊消息") as HTMLTextAreaElement).value).toBe("还没想好");
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    expect(readComposerDraft({ kind: "group", roomId: "room-1" })).toBe("");
  });

  it("讨论停了没人回答的消息「放回输入框」：原话进输入框、接着原来的话题，提示附件要重新加", () => {
    renderRoom();
    act(() => {
      (h.timeline!.onRestore as (message: unknown) => void)({ text: "刚才那个问题", threadId: "thread-x", attachments: ["图.png"] });
    });
    expect((screen.getByLabelText("群聊消息") as HTMLTextAreaElement).value).toBe("刚才那个问题");
    expect(screen.getByTestId("group-reply-chip").textContent).toContain("刚才那个问题");
    expect(screen.getByTestId("group-restore-note").textContent).toContain("附件要重新添加：图.png");
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    expect(h.mutate.mock.calls[0]![0]).toMatchObject({ text: "刚才那个问题", threadId: "thread-x" });
    expect(screen.queryByTestId("group-restore-note")).toBeNull();
  });

  /** 一个上传请求先挂着，测试里再放行。 */
  function pendingUpload() {
    let release: () => void = () => undefined;
    h.upload.mockImplementation(
      (input: { uploadId: string; name: string; mime: string; kind: string }) =>
        new Promise((resolve) => {
          release = () => resolve({ attachment_id: `saved-${input.uploadId}`, kind: input.kind, name: input.name, size: 5, mime: input.mime });
        }),
    );
    return () => release();
  }
  const addFile = (name = "说明.txt") =>
    fireEvent.change(screen.getByLabelText("选择附件"), {
      target: { files: [new File([new Uint8Array(5).fill(65)], name, { type: "text/plain" })] },
    });

  it("上传途中打的字留着，只清掉发出去的那句", async () => {
    const release = pendingUpload();
    renderRoom();
    fireEvent.change(screen.getByLabelText("群聊消息"), { target: { value: "看附件" } });
    addFile();
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    await waitFor(() => expect(h.upload).toHaveBeenCalled());
    fireEvent.change(screen.getByLabelText("群聊消息"), { target: { value: "还有一句" } });
    await act(async () => release());
    await waitFor(() => expect(h.mutate).toHaveBeenCalledTimes(1));
    expect(h.mutate.mock.calls[0]![0]).toMatchObject({ text: "看附件" });
    expect((screen.getByLabelText("群聊消息") as HTMLTextAreaElement).value).toBe("还有一句");
  });

  it("上传途中附件条禁用、不能移除；发出去的就是点发送时那几个", async () => {
    const release = pendingUpload();
    renderRoom();
    addFile();
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    await waitFor(() => expect(h.upload).toHaveBeenCalled());
    const tray = screen.getByTestId("group-attachment-tray") as HTMLFieldSetElement;
    expect(tray.disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /移除/ }));
    await act(async () => release());
    await waitFor(() => expect(h.mutate).toHaveBeenCalledTimes(1));
    expect((h.mutate.mock.calls[0]![0] as { attachments: unknown[] }).attachments).toHaveLength(1);
  });

  it("上传途中离开群：不再发言，草稿还在", async () => {
    const release = pendingUpload();
    renderRoom();
    fireEvent.change(screen.getByLabelText("群聊消息"), { target: { value: "离开前写的" } });
    addFile();
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    await waitFor(() => expect(h.upload).toHaveBeenCalled());
    cleanup();
    await act(async () => release());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(h.mutate).not.toHaveBeenCalled();
    expect(readComposerDraft({ kind: "group", roomId: "room-1" })).toBe("离开前写的");
  });

  it("发送时先清掉存着的草稿（途中离开回来不会重发）；失败放回去", () => {
    let fail: (error: unknown) => void = () => undefined;
    h.mutate.mockImplementation((_input: unknown, options: SendOptions) => {
      fail = (error) => options.onError?.(error);
    });
    renderRoom();
    fireEvent.change(screen.getByLabelText("群聊消息"), { target: { value: "发出去的话" } });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    expect(readComposerDraft({ kind: "group", roomId: "room-1" })).toBe("");
    act(() => fail(new Error("request timeout")));
    expect(readComposerDraft({ kind: "group", roomId: "room-1" })).toBe("发出去的话");
  });

  it("引用的附件过期了：提示后再发会重新上传，换新的 upload_id 和 event_id", async () => {
    h.upload.mockImplementation(async (input: { uploadId: string; name: string; mime: string; kind: string }) => ({
      attachment_id: `saved-${input.uploadId}`, kind: input.kind, name: input.name, size: 5, mime: input.mime,
    }));
    let call = 0;
    h.mutate.mockImplementation((_input: unknown, options: SendOptions) => {
      call += 1;
      if (call === 1) options.onError?.(new Error("attachment not found or expired"));
      else options.onSuccess?.();
    });
    renderRoom();
    addFile();
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    expect(await screen.findByText(/附件在群里过期了/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    await waitFor(() => expect(h.mutate).toHaveBeenCalledTimes(2));
    const ids = h.upload.mock.calls.map((args) => (args[0] as { uploadId: string }).uploadId);
    expect(ids).toHaveLength(2);
    expect(ids[1]).toBe(`${ids[0]}.r1`);
    const [first, second] = h.mutate.mock.calls.map((args) => args[0] as { eventId: string; attachments: { attachment_id: string }[] });
    expect(second!.eventId).not.toBe(first!.eventId);
    expect(second!.attachments[0]!.attachment_id).toBe(`saved-${ids[1]}`);
  });

  it("附件冲突（可能已经发出）：提示先看看群里", async () => {
    h.upload.mockResolvedValue({ attachment_id: "saved", kind: "file", name: "说明.txt", size: 5, mime: "text/plain" });
    h.mutate.mockImplementation((_input: unknown, options: SendOptions) =>
      options.onError?.(new Error("attachment conflict: already committed to another event")));
    renderRoom();
    addFile();
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    expect(await screen.findByText(/可能已经发出去了/)).toBeTruthy();
  });
});

/** 群先由 Hermes 自己托管、成员答过一句（epoch 1），网关接管后（epoch 3）又有新话题。 */
function handedOffLog() {
  const event = (seq: number, kind: string, epoch: number, payload: Record<string, unknown>) => ({
    room_id: "room-1",
    seq,
    event_id: `e${seq}`,
    kind,
    actor: { kind: kind === "message.user" ? "user" : "member", id: "alice" },
    authority_epoch: epoch,
    payload,
    created_at: 1_800_000_000 + seq,
  });
  const events = [
    event(1, "message.user", 1, { text: "@alice 只回一行", thread_id: "t-old" }),
    event(2, "message.member", 1, { text: "好的", member_id: "alice", thread_id: "t-old" }),
    event(3, "authority.claimed", 3, { authority_epoch: 3 }),
    event(4, "message.user", 3, { text: "@alice 新话题", thread_id: "t-new" }),
  ];
  return { ...okLog(), data: { events, lastSeq: 4 } };
}

describe("群聊服务接管之前的话题（内核 cn.4 接不上，接上去整个群会卡住）", () => {
  afterEach(cleanup);
  beforeEach(() => {
    h.state = okState();
    h.log = okLog();
    h.sendResults = [];
    h.timeline = null;
    h.gatewayPhase = "off";
    h.gatewayHold = undefined;
    h.gatewayChecking = false;
    h.driver = null;
    h.actions = null;
    h.profiles = [profile("alice", "Alice 的描述"), profile("bob", "")];
    h.agents = [{ ...h.profiles[0], meta: { title: "研究员" }, handle: "alice", label: "研究员", hidden: false }];
    h.mutate.mockReset();
    h.mutate.mockImplementation((_input: unknown, options: SendOptions) => {
      if (h.sendResults.shift() === "fail") options.onError?.(new Error("request timeout"));
      else options.onSuccess?.();
    });
    forgetComposerDraft({ kind: "group", roomId: "room-1" });
  });

  it("回复接管前的消息：引用条照常、照常 @ TA，但另起话题；接管后的消息照常沿用话题", () => {
    h.log = handedOffLog();
    h.sendResults = ["ok", "ok"];
    renderRoom();
    act(() => {
      h.timeline!.onReply({ name: "研究员", handle: "alice", quote: "好的", threadId: "t-old" } as never);
    });
    expect(screen.getByTestId("group-reply-chip").textContent).toContain("好的");
    const input = screen.getByLabelText("群聊消息") as HTMLTextAreaElement;
    expect(input.value).toBe("@alice ");
    fireEvent.change(input, { target: { value: "@alice 接着说" } });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    const first = h.mutate.mock.calls[0]![0] as { threadId?: string };
    expect(first.threadId).toBeUndefined();

    act(() => {
      h.timeline!.onReply({ name: "研究员", handle: "alice", quote: "新话题", threadId: "t-new" } as never);
    });
    fireEvent.change(input, { target: { value: "@alice 再说" } });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    expect(h.mutate.mock.calls[1]![0]).toMatchObject({ threadId: "t-new" });
  });

  it("放回输入框：接管前的话题不再挂引用（另起话题）", () => {
    h.log = handedOffLog();
    renderRoom();
    act(() => {
      (h.timeline!.onRestore as (message: unknown) => void)({ text: "@alice 只回一行", threadId: "t-old", attachments: [] });
    });
    expect((screen.getByLabelText("群聊消息") as HTMLTextAreaElement).value).toBe("@alice 只回一行");
    expect(screen.queryByTestId("group-reply-chip")).toBeNull();
  });

  it("网关正在起来：先不让发（发的话会横跨移交），说明原因", () => {
    h.gatewayPhase = "starting";
    renderRoom();
    const input = screen.getByLabelText("群聊消息") as HTMLTextAreaElement;
    expect(input.disabled).toBe(true);
    expect(input.placeholder).toBe("群聊服务启动中，稍等一下再发");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(h.mutate).not.toHaveBeenCalled();
  });

  it("被搁置的一轮（接管时丢了）只给「重试」，不挡后面的消息：按钮还是「发送」；群被挡着时才是「排队发送」", () => {
    h.driver = {
      running: true,
      working: false,
      blocked: false,
      member_activity: [],
      pending_actions: [{ kind: "retry", member_id: "alice", task_id: "dtask:lost", execution_generation: 1 }],
    };
    const { unmount } = renderRoom();
    expect(screen.getByText(/回复结果不确定/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "重试" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "发送" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "排队发送" })).toBeNull();
    unmount();

    h.driver = { ...h.driver, blocked: true };
    renderRoom();
    expect(screen.getByRole("button", { name: "排队发送" })).toBeTruthy();
  });

  it("冷启动后第一次网关状态还没回来：输入框先禁用，说正在确认", () => {
    h.gatewayChecking = true;
    renderRoom();
    const input = screen.getByLabelText("群聊消息") as HTMLTextAreaElement;
    expect(input.disabled).toBe(true);
    expect(input.placeholder).toBe("正在确认群聊服务状态，稍等一下再发");
  });

  it("网关启动太久（超过上限）、已暂停、已停止：照常能发", () => {
    for (const [phase, hold] of [["starting", false], ["paused", undefined], ["stopped", undefined]] as const) {
      h.gatewayPhase = phase;
      h.gatewayHold = hold;
      renderRoom();
      const input = screen.getByLabelText("群聊消息") as HTMLTextAreaElement;
      expect(input.disabled).toBe(false);
      cleanup();
    }
  });

  it("群卡住了：「停止全部讨论」先停止，再让群重新准备一次", async () => {
    const log = handedOffLog();
    log.data.events.push({
      room_id: "room-1",
      seq: 5,
      event_id: "prepare-stalled:4",
      kind: "member.unavailable",
      actor: { kind: "gateway", id: "install:x" },
      authority_epoch: 3,
      payload: {
        error: "Members could not be woken: message.member authority epoch does not match the room",
        reason_code: "prepare_failed",
      },
      created_at: 1_800_000_005,
    } as never);
    h.log = log;
    h.driver = {
      running: true,
      working: false,
      member_activity: [],
      pending_actions: [{ kind: "retry", member_id: "alice", task_id: "prepare:room-1", execution_generation: 1 }],
    };
    renderRoom();
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "停止全部讨论" }));
    await waitFor(() =>
      expect(h.actions!.retry!.mutateAsync).toHaveBeenCalledWith({
        taskId: "prepare:room-1",
        memberId: "alice",
        executionGeneration: 1,
      }),
    );
    expect(h.actions!.stop!.mutateAsync).toHaveBeenCalledTimes(1);
    expect(h.actions!.stop!.mutateAsync.mock.invocationCallOrder[0]!).toBeLessThan(
      h.actions!.retry!.mutateAsync.mock.invocationCallOrder[0]!,
    );
  });

  /** 卡住的群：日志里记着 logError，群状态里现在的原因是 lastError。 */
  function stalledRoom(logError: string, lastError?: string) {
    const log = handedOffLog();
    log.data.events.push({
      room_id: "room-1",
      seq: 5,
      event_id: "prepare-stalled:4",
      kind: "member.unavailable",
      actor: { kind: "gateway", id: "install:x" },
      authority_epoch: 3,
      payload: { error: logError, reason_code: "prepare_failed" },
      created_at: 1_800_000_005,
    } as never);
    h.log = log;
    h.driver = {
      running: true,
      working: false,
      member_activity: [],
      last_error: lastError,
      pending_actions: [{ kind: "retry", member_id: "alice", task_id: "prepare:room-1", execution_generation: 1 }],
    };
  }
  const HANDOFF = "Members could not be woken: message.member authority epoch does not match the room";

  it("现在的原因以群状态（last_error）为准，日志里那条可能已经过时", () => {
    stalledRoom("Members could not be woken: unknown Discussion member 'bob'", HANDOFF);
    const { unmount } = renderRoom();
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
    expect(screen.getByRole("button", { name: "停止全部讨论" })).toBeTruthy();
    unmount();

    stalledRoom(HANDOFF, "Members could not be woken: database is locked");
    renderRoom();
    expect(screen.getByRole("button", { name: "重试" })).toBeTruthy();
  });

  it("停止失败：显示错误，不再去准备", async () => {
    stalledRoom(HANDOFF, HANDOFF);
    h.actions = {
      stop: { isPending: false, mutateAsync: vi.fn().mockRejectedValue(new Error("request timeout")) },
      resume: mutation(),
      approve: mutation(),
      retry: mutation(),
      discard: mutation(),
    };
    renderRoom();
    fireEvent.click(screen.getByRole("button", { name: "停止全部讨论" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(h.actions.retry!.mutateAsync).not.toHaveBeenCalled();
  });

  it("停止后再准备还是失败：显示错误；内核说已经不卡了不算错", async () => {
    stalledRoom(HANDOFF, HANDOFF);
    h.actions = {
      stop: mutation(),
      resume: mutation(),
      approve: mutation(),
      retry: { isPending: false, mutateAsync: vi.fn().mockRejectedValue(new Error("database is locked")) },
      discard: mutation(),
    };
    const { unmount } = renderRoom();
    fireEvent.click(screen.getByRole("button", { name: "停止全部讨论" }));
    expect((await screen.findByRole("alert")).textContent).toContain("对话存储正忙");
    unmount();

    h.actions.retry = {
      isPending: false,
      mutateAsync: vi.fn().mockRejectedValue(new Error("no retryable room task matches task_id")),
    };
    renderRoom();
    fireEvent.click(screen.getByRole("button", { name: "停止全部讨论" }));
    await waitFor(() => expect(h.actions!.retry!.mutateAsync).toHaveBeenCalled());
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("停止还没返回：按钮禁用，不会重复停止", () => {
    stalledRoom(HANDOFF, HANDOFF);
    h.actions = {
      stop: { isPending: true, mutateAsync: vi.fn() },
      resume: mutation(),
      approve: mutation(),
      retry: mutation(),
      discard: mutation(),
    };
    renderRoom();
    const button = screen.getByRole("button", { name: "停止全部讨论" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(h.actions.stop!.mutateAsync).not.toHaveBeenCalled();
  });

  it("连点两下「停止全部讨论」（按钮还没来得及禁用）：只停一次、只重试一次", async () => {
    stalledRoom(HANDOFF, HANDOFF);
    let finishStop: () => void = () => undefined;
    h.actions = {
      // isPending 一直是 false：模拟按钮重绘禁用之前的那一瞬间。
      stop: { isPending: false, mutateAsync: vi.fn(() => new Promise<void>((resolve) => (finishStop = resolve))) },
      resume: mutation(),
      approve: mutation(),
      retry: mutation(),
      discard: mutation(),
    };
    renderRoom();
    const button = screen.getByRole("button", { name: "停止全部讨论" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(h.actions.stop!.mutateAsync).toHaveBeenCalledTimes(1);
    finishStop();
    await waitFor(() => expect(h.actions!.retry!.mutateAsync).toHaveBeenCalledTimes(1));
    // 上一次做完了，可以再点。
    fireEvent.click(button);
    await waitFor(() => expect(h.actions!.stop!.mutateAsync).toHaveBeenCalledTimes(2));
  });

  it("顶栏移除孤立返回键，提供调度模式快捷切换胶囊（局部更新不覆盖群目标与笔记）、快捷 @ 与右侧协作面板开关", async () => {
    h.state = {
      ...okState(),
      data: {
        room,
        context: { routing: "everyone", purpose: "保留的群目标", notes: "保留的共享笔记" },
      },
    };
    const { container } = renderRoom();
    const header = screen.getByTestId("group-frosted-header");
    expect(header.textContent).toContain("测试群");
    expect(screen.queryByRole("button", { name: "返回群聊列表" })).toBeNull();

    // 快捷 @ 按钮直接往输入框插入 @handle，不弹资料卡
    const input = screen.getByLabelText("群聊消息") as HTMLTextAreaElement;
    fireEvent.click(screen.getByTestId("quick-mention-alice"));
    expect(input.value).toBe("@alice ");
    expect(screen.queryByRole("dialog", { name: "研究员 资料卡" })).toBeNull();

    // 顶栏调度模式胶囊点击可切换为智能分配，保留原群目标和共享笔记
    fireEvent.click(screen.getByTestId("group-routing-pill"));
    fireEvent.click(screen.getByRole("radio", { name: /智能分配/ }));
    await waitFor(() =>
      expect(h.actions!.context!.mutateAsync).toHaveBeenCalledWith({
        purpose: "保留的群目标",
        notes: "保留的共享笔记",
        routing: "auto",
        leadMemberId: undefined,
      }),
    );

    // 协作面板开关按钮可展开右侧三 Tab 面板（P2-8: 对齐主对话 36×36 纯图标规范）
    const toggleBtn = screen.getByTestId("group-collab-toggle");
    expect(toggleBtn.closest('[aria-label="群成员"]')).toBeNull();
    expect(toggleBtn.textContent?.trim()).toBe("");
    fireEvent.click(toggleBtn);
    expect(screen.getByTestId("mock-collab-rail")).toBeTruthy();

    // P0-2: 成员胶囊触发器不再挂原生 title 避免与资料卡 Popover 叠压
    const memberTrigger = screen.getByRole("button", { name: /研究员/ });
    expect(memberTrigger.getAttribute("title")).toBeNull();

    // 根容器挂载动态顶栏高度变量，确保滚动留白与毛玻璃顶栏同步
    const main = container.querySelector("main") as HTMLElement;
    expect(main.style.getPropertyValue("--h-group-header-h")).toMatch(/^\d+px$/);
  });

  it("组长统筹模式下在成员胶囊中显示「组长」徽标，且点击成员胶囊仍弹资料卡", async () => {
    h.state = {
      ...okState(),
      data: { room, context: { routing: "lead", lead_member_id: "alice" } },
    };
    renderRoom();
    const leadBtn = screen.getByRole("button", { name: /研究员.*组长/ });
    expect(leadBtn).toBeTruthy();
    fireEvent.click(leadBtn);
    expect(screen.getByRole("dialog", { name: "研究员 资料卡" })).toBeTruthy();
    // Radix restores focus in a timer on unmount. Let it dispatch in this
    // window before jsdom tears down the originating Event constructor.
    cleanup();
    await new Promise<void>(resolve => setTimeout(resolve, 0));
  });
});
