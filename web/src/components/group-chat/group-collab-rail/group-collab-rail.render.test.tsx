// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GroupRoom } from "@hermes/protocol";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import { isGroupMuted } from "@/lib/group-ui-state";
import { MemberDirectoryProvider } from "@/components/group-chat/member-card";
import { AgentDialogsProvider } from "@/components/bots/agent-profile-card";
import { GroupCollabRail } from "./group-collab-rail";

const h = vi.hoisted(() => ({
  rename: vi.fn(async () => ({})),
  context: vi.fn(async () => ({})),
  members: vi.fn(async () => ({})),
  disband: vi.fn(async () => ({})),
  openChat: vi.fn(),
  confirm: vi.fn(async (_opts?: { body?: string }) => true),
  profileSummaries: [{ name: "chief" }, { name: "cfo" }, { name: "archivist" }, { name: "reviewer" }],
  openModelDialogSpy: vi.fn(),
}));

vi.mock("@/hooks/use-group-chat", () => ({
  useGroupRoomActions: () => ({
    rename: { mutateAsync: h.rename, isPending: false },
    context: { mutateAsync: h.context, isPending: false },
    members: { mutateAsync: h.members, isPending: false },
    disband: { mutateAsync: h.disband, isPending: false },
  }),
}));
vi.mock("@/hooks/use-agents", () => ({
  useAgents: () => ({
    profiles: [
      { name: "chief", model: "claude-opus-5-6", description: "议题拆解与拍板" },
      { name: "cfo", model: "gpt-6.3-astra", description: "毛利核算与风控" },
      { name: "archivist", model: "", description: "纪要整理与归档" },
      { name: "reviewer", model: "local-reviewer-model", description: "本机代码评审" },
    ],
    agents: [
      { name: "chief", label: "幕僚长", handle: "chief", model: "claude-opus-5-6", description: "议题拆解与拍板" },
      { name: "cfo", label: "财务官", handle: "cfo", model: "gpt-6.3-astra", description: "毛利核算与风控" },
      { name: "archivist", label: "档案官", handle: "archivist", model: "", description: "纪要整理与归档" },
      { name: "reviewer", label: "本机评审员", handle: "reviewer", model: "local-reviewer-model", description: "本机代码评审" },
    ],
  }),
  useOpenAgentChat: () => ({ mutate: h.openChat, isPending: false }),
  useAgentAvatar: () => ({ data: null }),
}));
vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
  useProfiles: () => ({
    data: h.profileSummaries,
    isPending: false,
  }),
}));
vi.mock("@/components/profiles/profile-editors", () => ({
  ProfileSoulDialog: () => null,
  ProfileModelDialog: ({ profile, onClose }: { profile: { name: string }; onClose: () => void }) => {
    h.openModelDialogSpy(profile.name);
    return (
      <div role="dialog" aria-label="模型设置" data-testid="collab-profile-model-dialog">
        <span>切换模型：{profile.name}</span>
        <button type="button" onClick={onClose}>关闭</button>
      </div>
    );
  },
}));
vi.mock("@/components/group-chat/create-group-dialog", () => ({
  useGroupCandidates: () => ({
    rows: [
      { profile: "chief", label: "幕僚长", meta: "claude-opus-5-6" },
      { profile: "cfo", label: "财务官", meta: "gpt-6.3-astra" },
      { profile: "archivist", label: "档案官", meta: "deepseek-flash" },
    ],
    loading: false,
  }),
}));
vi.mock("@/components/bots/profile-avatar", () => ({
  ProfileAvatar: ({ profile }: { profile: string }) => <span data-testid={`av-${profile}`} />,
}));
vi.mock("@/components/bots/agent-avatar", () => ({
  AgentAvatar: ({ agent }: { agent: { name: string } }) => <span data-testid={`agent-av-${agent.name}`} />,
}));
vi.mock("@/lib/use-confirm", () => ({
  useConfirm: () => ({ confirm: h.confirm }),
}));

const room: GroupRoom = {
  room_id: "room-1",
  name: "Q1 发布评审会",
  members: [
    { member_id: "chief", profile: "chief", handle: "chief", display_name: "幕僚长" },
    { member_id: "cfo", profile: "cfo", handle: "cfo", display_name: "财务官" },
  ],
  revision: 3,
  created_at: 1_800_000_000,
  updated_at: 1_800_000_100,
};

describe("GroupCollabRail 三 Tab 协作面板", () => {
  beforeEach(() => {
    __resetUiStoreForTests();
    h.rename.mockClear();
    h.context.mockClear();
    h.members.mockClear();
    h.disband.mockClear();
    h.openChat.mockClear();
    h.confirm.mockClear().mockResolvedValue(true);
    h.profileSummaries = [{ name: "chief" }, { name: "cfo" }, { name: "archivist" }, { name: "reviewer" }];
    h.openModelDialogSpy.mockClear();
  });

  afterEach(cleanup);

  it("Tab 1 支持内联编辑群目标与共享笔记、@点名、设为组长与调整成员", async () => {
    const onMention = vi.fn();
    render(
      <MemoryRouter>
        <MemberDirectoryProvider>
          <GroupCollabRail
            room={room}
            context={{ purpose: "原目标", notes: "原笔记", routing: "lead", lead_member_id: "chief" }}
            driver={{ running: true, working: false, blocked: false, counts: {}, pending_actions: [], member_activity: [], max_rounds: 3, max_continues: 5 }}
            live={new Map()}
            busy={false}
            open
            activeTab="members"
            onSelectTab={vi.fn()}
            attachments={[]}
            deliverables={[]}
            onMention={onMention}
            onJumpToMessage={vi.fn()}
            onArchived={vi.fn()}
            onDisbanded={vi.fn()}
          />
        </MemberDirectoryProvider>
      </MemoryRouter>,
    );

    // 内联编辑群目标与共享笔记
    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    fireEvent.change(screen.getByLabelText("群目标"), { target: { value: "新群目标" } });
    fireEvent.change(screen.getByLabelText("共享笔记（全体成员可见）"), { target: { value: "毛利红线 >= 50%" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(h.context).toHaveBeenCalledWith({
        purpose: "新群目标",
        notes: "毛利红线 >= 50%",
        routing: "lead",
        leadMemberId: "chief",
      }),
    );

    // 点名与设为组长
    fireEvent.click(screen.getByRole("button", { name: "@ 财务官" }));
    expect(onMention).toHaveBeenCalledWith("cfo");

    fireEvent.click(screen.getByRole("button", { name: "设为组长" }));
    await waitFor(() =>
      expect(h.context).toHaveBeenLastCalledWith({
        purpose: "原目标",
        notes: "原笔记",
        routing: "lead",
        leadMemberId: "cfo",
      }),
    );

    // 展开调整成员并勾选档案官
    fireEvent.click(screen.getByRole("button", { name: "调整成员" }));
    fireEvent.click(screen.getByRole("checkbox", { name: /档案官/ }));
    fireEvent.click(screen.getByRole("button", { name: /保存成员/ }));
    await waitFor(() => expect(h.members).toHaveBeenCalledTimes(1));
  });

  it("Tab 2 聚合群内附件与成员产物，支持按类别筛选和定位原消息", () => {
    const onJump = vi.fn();
    render(
      <MemoryRouter>
        <MemberDirectoryProvider>
          <GroupCollabRail
            room={room}
            context={{ purpose: "", notes: "", routing: "everyone", lead_member_id: "" }}
            driver={null}
            live={new Map()}
            busy={false}
            open
            activeTab="files"
            onSelectTab={vi.fn()}
            attachments={[
              {
                key: "a1",
                seq: 5,
                eventId: "e5",
                attachment: { attachmentId: "att1", kind: "file", name: "Q1-定价模型.xlsx", size: 184_000, mime: "application/octet-stream" },
                senderName: "你",
                createdAt: 1_800_000_050,
              },
            ]}
            deliverables={[
              {
                key: "d1",
                seq: 8,
                memberId: "archivist",
                authorName: "档案官",
                title: "评审纪要",
                code: "ARCH-2026-0002",
                kindLabel: "归档产物",
                createdAt: 1_800_000_080,
              },
            ]}
            onMention={vi.fn()}
            onJumpToMessage={onJump}
            onArchived={vi.fn()}
            onDisbanded={vi.fn()}
          />
        </MemberDirectoryProvider>
      </MemoryRouter>,
    );

    expect(screen.getByText("Q1-定价模型.xlsx")).toBeTruthy();
    expect(screen.getByText("评审纪要 · ARCH-2026-0002")).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: /成员产物/ }));
    expect(screen.queryByText("Q1-定价模型.xlsx")).toBeNull();
    expect(screen.getByText("评审纪要 · ARCH-2026-0002")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "定位到消息 评审纪要" }));
    expect(onJump).toHaveBeenCalledWith(8);
  });

  it("Tab 3 支持群名保存、防失控预算展示、静音开关、归档与解散群聊", async () => {
    const onArchived = vi.fn();
    const onDisbanded = vi.fn();
    render(
      <MemoryRouter>
        <MemberDirectoryProvider>
          <GroupCollabRail
            room={room}
            context={{ purpose: "p", notes: "n", routing: "everyone", lead_member_id: "" }}
            driver={{ running: true, working: false, blocked: false, counts: {}, pending_actions: [], member_activity: [], max_rounds: 4, max_continues: 5 }}
            live={new Map()}
            busy={false}
            open
            activeTab="settings"
            onSelectTab={vi.fn()}
            attachments={[]}
            deliverables={[]}
            onMention={vi.fn()}
            onJumpToMessage={vi.fn()}
            onArchived={onArchived}
            onDisbanded={onDisbanded}
          />
        </MemberDirectoryProvider>
      </MemoryRouter>,
    );

    expect(screen.getByTestId("collab-budget-card").textContent).toContain("4 轮");
    expect(screen.getByTestId("collab-budget-card").textContent).toContain("5 次");

    fireEvent.change(screen.getByLabelText("群聊名称"), { target: { value: "Q2 评审委员会" } });
    fireEvent.click(screen.getByRole("button", { name: "保存群名" }));
    await waitFor(() => expect(h.rename).toHaveBeenCalledWith("Q2 评审委员会"));

    fireEvent.click(screen.getByRole("button", { name: "开启静音" }));
    expect(isGroupMuted("room-1")).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "归档群聊" }));
    expect(onArchived).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "解散群聊" }));
    await waitFor(() => expect(h.disband).toHaveBeenCalledTimes(1));
    expect(onDisbanded).toHaveBeenCalledTimes(1);
  });

  it("P0-4: 点击成员私聊不重复拼接 /tasks 路由，点击产物链接跳到 /artifacts?slug= 路由", () => {
    function LocProbe() {
      const loc = useLocation();
      return <div data-testid="loc-probe">{`${loc.pathname}${loc.search}`}</div>;
    }

    // Simulate useOpenAgentChat returning the full route and invoking onSuccess.
    h.openChat.mockImplementation((_profile: string, opts?: { onSuccess?: (val: string) => void }) => {
      opts?.onSuccess?.("/tasks/sess-chief-1?profile=chief");
    });

    const { rerender } = render(
      <MemoryRouter initialEntries={["/groups/room-1"]}>
        <MemberDirectoryProvider>
          <GroupCollabRail
            room={room}
            context={{ purpose: "", notes: "", routing: "everyone", lead_member_id: "" }}
            driver={null}
            live={new Map()}
            busy={false}
            open
            activeTab="members"
            onSelectTab={vi.fn()}
            attachments={[]}
            deliverables={[]}
            onMention={vi.fn()}
            onJumpToMessage={vi.fn()}
            onArchived={vi.fn()}
            onDisbanded={vi.fn()}
          />
        </MemberDirectoryProvider>
        <Routes>
          <Route path="*" element={<LocProbe />} />
        </Routes>
      </MemoryRouter>,
    );

    const privateChatButtons = screen.getAllByRole("button", { name: "私聊" });
    fireEvent.click(privateChatButtons[0]!);
    expect(h.openChat).toHaveBeenCalledTimes(1);
    // CollabMembersTab must NOT double-wrap the returned route into /tasks/%2Ftasks%2F...
    expect(screen.getByTestId("loc-probe").textContent).not.toContain("%2Ftasks%2F");

    // Tab 2: clicking deliverable link normalizes legacy /artifacts/<slug> to /artifacts?slug=<slug>
    rerender(
      <MemoryRouter initialEntries={["/groups/room-1"]}>
        <MemberDirectoryProvider>
          <GroupCollabRail
            room={room}
            context={{ purpose: "", notes: "", routing: "everyone", lead_member_id: "" }}
            driver={null}
            live={new Map()}
            busy={false}
            open
            activeTab="files"
            onSelectTab={vi.fn()}
            attachments={[]}
            deliverables={[
              {
                key: "art-1",
                seq: 9,
                memberId: "cfo",
                authorName: "财务官",
                title: "q1-pricing-brief",
                href: "/artifacts/q1-pricing-brief",
                kindLabel: "产物库",
                createdAt: 1_800_000_090,
              },
            ]}
            onMention={vi.fn()}
            onJumpToMessage={vi.fn()}
            onArchived={vi.fn()}
            onDisbanded={vi.fn()}
          />
        </MemberDirectoryProvider>
        <Routes>
          <Route path="*" element={<LocProbe />} />
        </Routes>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("button", { name: "打开产物 q1-pricing-brief" }));
    expect(screen.getByTestId("loc-probe").textContent).toBe("/artifacts?slug=q1-pricing-brief");
  });

  it("P0-13: 解散群聊文案如实说明停止协作与最长 90 天保留清理，不再误称永久删除", async () => {
    render(
      <MemoryRouter>
        <MemberDirectoryProvider>
          <GroupCollabRail
            room={room}
            context={{ purpose: "", notes: "", routing: "everyone", lead_member_id: "" }}
            driver={null}
            live={new Map()}
            busy={false}
            open
            activeTab="settings"
            onSelectTab={vi.fn()}
            attachments={[]}
            deliverables={[]}
            onMention={vi.fn()}
            onJumpToMessage={vi.fn()}
            onArchived={vi.fn()}
            onDisbanded={vi.fn()}
          />
        </MemberDirectoryProvider>
      </MemoryRouter>,
    );

    const railText = screen.getByTestId("group-collab-rail").textContent ?? "";
    expect(railText).not.toContain("永久删除");
    expect(railText).toContain("90 天");

    fireEvent.click(screen.getByRole("button", { name: "解散群聊" }));
    await waitFor(() => expect(h.confirm).toHaveBeenCalledTimes(1));
    const confirmArg = h.confirm.mock.calls[0]?.[0] as { body?: string } | undefined;
    expect(confirmArg?.body ?? "").not.toContain("永久删除");
    expect(confirmArg?.body ?? "").toContain("90 天");
    expect(confirmArg?.body ?? "").toContain("不能恢复");
  });

  it("H222：协作栏成员卡点击模型名与「换模型」按钮直开对应成员的 ProfileModelDialog（含未配模型成员）", () => {
    const roomWithUnconfigured: GroupRoom = {
      ...room,
      members: [
        ...room.members,
        { member_id: "archivist", profile: "archivist", handle: "archivist", display_name: "档案官" },
      ],
    };

    render(
      <MemoryRouter>
        <MemberDirectoryProvider>
          <AgentDialogsProvider>
            <GroupCollabRail
              room={roomWithUnconfigured}
              context={{ purpose: "", notes: "", routing: "everyone", lead_member_id: "" }}
              driver={null}
              live={new Map()}
              busy={false}
              open
              activeTab="members"
              onSelectTab={vi.fn()}
              attachments={[]}
              deliverables={[]}
              onMention={vi.fn()}
              onJumpToMessage={vi.fn()}
              onArchived={vi.fn()}
              onDisbanded={vi.fn()}
            />
          </AgentDialogsProvider>
        </MemberDirectoryProvider>
      </MemoryRouter>,
    );

    // 1. Click model name button on chief card -> opens chief ProfileModelDialog
    const modelBtn = screen.getByRole("button", { name: /claude-opus-5-6/ });
    expect(modelBtn.getAttribute("title")).toBe("切换模型");
    fireEvent.click(modelBtn);
    expect(screen.getByTestId("collab-profile-model-dialog").textContent).toContain("切换模型：chief");
    fireEvent.click(screen.getByRole("button", { name: "关闭" }));

    // 2. Click 「换模型」 button on cfo card -> opens cfo ProfileModelDialog
    const cfoSwitchBtn = screen.getByTestId("collab-member-model-cfo");
    expect(cfoSwitchBtn.textContent).toContain("换模型");
    fireEvent.click(cfoSwitchBtn);
    expect(screen.getByTestId("collab-profile-model-dialog").textContent).toContain("切换模型：cfo");
    fireEvent.click(screen.getByRole("button", { name: "关闭" }));

    // 3. Member without model still exposes clickable 「换模型」 button
    const archivistSwitchBtn = screen.getByTestId("collab-member-model-archivist");
    expect(archivistSwitchBtn.textContent).toContain("换模型");
    fireEvent.click(archivistSwitchBtn);
    expect(screen.getByTestId("collab-profile-model-dialog").textContent).toContain("切换模型：archivist");
  });

  it("H222-R2 (P1 + P2-1 + P2-3)：远端 peer 同名碰撞与缺失 summary 不展示可点击换模型入口，且长模型 ID 单行省略不挤出操作按钮", () => {
    h.profileSummaries = [{ name: "chief" }, { name: "reviewer" }];
    const roomWithPeer: GroupRoom = {
      ...room,
      members: [
        { member_id: "chief", profile: "chief", handle: "chief", display_name: "幕僚长", target: { kind: "local", profile: "chief" } },
        // Missing summary (cfo omitted from profileSummaries)
        { member_id: "cfo", profile: "cfo", handle: "cfo", display_name: "财务官", target: { kind: "local", profile: "cfo" } },
        // Remote peer colliding with local profile "reviewer"
        {
          member_id: "member-reviewer",
          profile: "reviewer",
          handle: "reviewer",
          display_name: "远端评审员",
          target: { kind: "peer", peer_id: "peer-1", installation_id: "inst-remote", profile: "reviewer" },
        },
      ],
    };

    render(
      <MemoryRouter>
        <MemberDirectoryProvider>
          <AgentDialogsProvider>
            <GroupCollabRail
              room={roomWithPeer}
              context={{ purpose: "", notes: "", routing: "lead", lead_member_id: "chief" }}
              driver={null}
              live={new Map()}
              busy={false}
              open
              activeTab="members"
              onSelectTab={vi.fn()}
              attachments={[]}
              deliverables={[]}
              onMention={vi.fn()}
              onJumpToMessage={vi.fn()}
              onArchived={vi.fn()}
              onDisbanded={vi.fn()}
            />
          </AgentDialogsProvider>
        </MemberDirectoryProvider>
      </MemoryRouter>,
    );

    // Remote peer card must NOT expose model button or 「换模型」 button (zero local write risk)
    const peerCard = screen.getByTestId("collab-member-member-reviewer");
    expect(within(peerCard).queryByTestId("collab-member-model-member-reviewer")).toBeNull();
    expect(within(peerCard).queryByRole("button", { name: /切换模型|换模型|local-reviewer-model/ })).toBeNull();

    // Local member with missing profile summary must NOT expose clickable model switch buttons
    const cfoCard = screen.getByTestId("collab-member-cfo");
    expect(within(cfoCard).queryByTestId("collab-member-model-cfo")).toBeNull();
    expect(within(cfoCard).queryByRole("button", { name: /gpt-6\.3-astra/ })).toBeNull();
    expect(h.openModelDialogSpy).not.toHaveBeenCalled();

    // Active local member with valid summary still works
    expect(screen.getByTestId("collab-member-model-chief")).toBeTruthy();

    // P2-3 CSS contract: narrow 320px rail clamps long underscore model IDs without pushing 设为组长 off right edge
    const cssPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "group-collab-rail.module.css");
    const css = fs.readFileSync(cssPath, "utf8");
    const memberInfoRule = css.match(/\.memberInfo\s*\{[^}]*\}/)?.[0] ?? "";
    const memberMetaRowRule = css.match(/\.memberMetaRow\s*\{[^}]*\}/)?.[0] ?? "";
    const memberModelRule = css.match(/\.memberModel\s*\{[^}]*\}/)?.[0] ?? "";
    const memberModelBtnRule = css.match(/\.memberModelBtn\s*\{[^}]*\}/)?.[0] ?? "";
    const memberActionsRule = css.match(/\.memberActions\s*\{[^}]*\}/)?.[0] ?? "";

    expect(memberInfoRule).toContain("min-width: 0");
    expect(memberInfoRule).toContain("grid-template-columns: minmax(0, 1fr)");
    expect(memberMetaRowRule).toContain("min-width: 0");
    expect(memberModelRule).toContain("text-overflow: ellipsis");
    expect(memberModelRule).toContain("overflow: hidden");
    expect(memberModelRule).toContain("white-space: nowrap");
    expect(memberModelBtnRule).toContain("text-overflow: ellipsis");
    expect(memberModelBtnRule).toContain("overflow: hidden");
    expect(memberModelBtnRule).toContain("white-space: nowrap");
    expect(memberActionsRule).toContain("flex-wrap: wrap");
  });

  it("P0-1: closes GroupCollabRail on Escape while skipping IME composition, editable inputs, and open dialogs", () => {
    const onClose = vi.fn();
    render(
      <MemoryRouter>
        <MemberDirectoryProvider>
          <input aria-label="群聊输入框" />
          <GroupCollabRail
            room={room}
            context={{ purpose: "", notes: "", routing: "everyone", lead_member_id: "" }}
            driver={null}
            live={new Map()}
            busy={false}
            open
            onClose={onClose}
            activeTab="members"
            onSelectTab={vi.fn()}
            attachments={[]}
            deliverables={[]}
            onMention={vi.fn()}
            onJumpToMessage={vi.fn()}
            onArchived={vi.fn()}
            onDisbanded={vi.fn()}
          />
        </MemberDirectoryProvider>
      </MemoryRouter>,
    );

    // 1. IME composition Escape ignored
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, isComposing: true }),
    );
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", keyCode: 229, bubbles: true, cancelable: true }),
    );
    expect(onClose).not.toHaveBeenCalled();

    // 2. Editable input focus ignored
    const input = screen.getByLabelText("群聊输入框");
    input.focus();
    fireEvent.keyDown(input, { key: "Escape" });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    input.blur();

    // 3. Open modal dialog, [role="menu"], [aria-modal="true"], or dialog[open] ignored
    for (const makeOverlay of [
      () => {
        const el = document.createElement("div");
        el.setAttribute("role", "dialog");
        return el;
      },
      () => {
        const el = document.createElement("div");
        el.setAttribute("role", "menu");
        return el;
      },
      () => {
        const el = document.createElement("div");
        el.setAttribute("aria-modal", "true");
        return el;
      },
      () => {
        const el = document.createElement("dialog");
        el.setAttribute("open", "");
        return el;
      },
    ]) {
      const overlay = makeOverlay();
      document.body.appendChild(overlay);
      fireEvent.keyDown(document.body, { key: "Escape" });
      expect(onClose).not.toHaveBeenCalled();
      overlay.remove();
    }

    // 4. Plain Escape closes GroupCollabRail
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("拖动群协作栏仅在松手时保存，关闭时保留原宽度直到滑动完成", () => {
    vi.useFakeTimers();
    const storageKey = "hermes:group-collab-rail:width";
    const draw = (open: boolean) => (
      <MemoryRouter>
        <MemberDirectoryProvider>
          <GroupCollabRail
            room={room}
            context={null}
            driver={null}
            live={new Map()}
            busy={false}
            open={open}
            activeTab="files"
            onSelectTab={vi.fn()}
            attachments={[]}
            deliverables={[]}
            onMention={vi.fn()}
            onJumpToMessage={vi.fn()}
            onArchived={vi.fn()}
            onDisbanded={vi.fn()}
          />
        </MemberDirectoryProvider>
      </MemoryRouter>
    );
    try {
      const { rerender } = render(draw(true));
      const shell = screen.getByTestId("group-collab-rail-shell");
      const panel = screen.getByTestId("group-collab-rail");
      const handle = screen.getByRole("separator", { name: "调整群协作面板宽度" });
      fireEvent(handle, new MouseEvent("pointerdown", { bubbles: true, clientX: 500 }));
      fireEvent(window, new MouseEvent("pointermove", { clientX: 400 }));
      act(() => vi.advanceTimersByTime(20));
      expect(shell.style.flexBasis).toBe("480px");
      expect(panel.style.width).toBe("480px");
      expect(window.localStorage.getItem(storageKey)).toBeNull();
      fireEvent(window, new MouseEvent("pointerup", { clientX: 400 }));
      expect(window.localStorage.getItem(storageKey)).toBe("480");

      const run = { cancel: vi.fn(), onfinish: null as (() => void) | null };
      const animate = vi.fn(() => run as unknown as Animation);
      panel.animate = animate;
      rerender(draw(false));
      expect(animate).toHaveBeenCalledWith(
        expect.arrayContaining([{ transform: "translate3d(480px, 0, 0)" }]),
        expect.objectContaining({ duration: 350, easing: "linear" }),
      );
      expect(shell.dataset.state).toBe("closing");
      expect(shell.style.flexBasis).toBe("0px");
      expect(panel.style.width).toBe("480px");
      expect(panel.isConnected).toBe(true);
      act(() => run.onfinish?.());
      expect(panel.isConnected).toBe(false);
      expect(shell.dataset.state).toBe("closed");
    } finally {
      window.localStorage.removeItem(storageKey);
      vi.useRealTimers();
    }
  });

  it("H282b: switches GroupCollabRail to 460px non-modal overlay below 721px with top-right 「收起侧栏」 close button and enforces >= 360px group chat floor in split", () => {
    let hostW = 568;
    const onClose = vi.fn();
    const renderRail = () => (
      <MemoryRouter>
        <MemberDirectoryProvider>
          <div
            ref={(node) => {
              if (node) {
                Object.defineProperty(node, "clientWidth", {
                  configurable: true,
                  get: () => hostW,
                });
              }
            }}
          >
            <GroupCollabRail
              room={room}
              context={{ purpose: "", notes: "", routing: "everyone", lead_member_id: "" }}
              driver={null}
              live={new Map()}
              busy={false}
              open
              onClose={onClose}
              activeTab="members"
              onSelectTab={vi.fn()}
              attachments={[]}
              deliverables={[]}
              onMention={vi.fn()}
              onJumpToMessage={vi.fn()}
              onArchived={vi.fn()}
              onDisbanded={vi.fn()}
            />
          </div>
        </MemberDirectoryProvider>
      </MemoryRouter>
    );

    const { rerender } = render(renderRail());
    const shell = screen.getByTestId("group-collab-rail-shell");
    expect(shell.getAttribute("data-overlay")).toBe("true");
    expect(shell.style.width).toBe("460px");
    expect(shell.style.flexBasis).toBe("0px");
    expect(screen.queryByRole("separator", { name: "调整群协作面板宽度" })).toBeNull();
    const overlayCloseBtn = screen.getByTestId("group-collab-overlay-close");
    expect(overlayCloseBtn.getAttribute("aria-label")).toBe("收起侧栏");
    fireEvent.click(overlayCloseBtn);
    expect(onClose).toHaveBeenCalledTimes(1);

    // Widen past 721px (e.g. 728px) -> returns to Split with resize handle, hides overlay close button
    hostW = 728;
    fireEvent(window, new Event("resize"));
    rerender(renderRail());
    expect(shell.getAttribute("data-overlay")).toBeNull();
    expect(shell.style.width).toBe("360px");
    expect(screen.getByRole("separator", { name: "调整群协作面板宽度" })).toBeTruthy();
    expect(screen.queryByTestId("group-collab-overlay-close")).toBeNull();
  });
});
