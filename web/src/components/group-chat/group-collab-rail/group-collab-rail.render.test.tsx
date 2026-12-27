// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GroupRoom } from "@hermes/protocol";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import { isGroupMuted } from "@/lib/group-ui-state";
import { MemberDirectoryProvider } from "@/components/group-chat/member-card";
import { GroupCollabRail } from "./group-collab-rail";

const h = vi.hoisted(() => ({
  rename: vi.fn(async () => ({})),
  context: vi.fn(async () => ({})),
  members: vi.fn(async () => ({})),
  disband: vi.fn(async () => ({})),
  openChat: vi.fn(),
  confirm: vi.fn(async () => true),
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
    ],
    agents: [
      { name: "chief", label: "幕僚长", handle: "chief", model: "claude-opus-5-6", description: "议题拆解与拍板" },
      { name: "cfo", label: "财务官", handle: "cfo", model: "gpt-6.3-astra", description: "毛利核算与风控" },
    ],
  }),
  useOpenAgentChat: () => ({ mutate: h.openChat, isPending: false }),
  useAgentAvatar: () => ({ data: null }),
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
});
