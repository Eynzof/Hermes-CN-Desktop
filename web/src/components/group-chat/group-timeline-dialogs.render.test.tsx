// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GroupRoomMember } from "@hermes/protocol";
import { AgentDialogsProvider } from "@/components/bots/agent-profile-card";
import type { GroupMemberLive, GroupTimelineItem } from "@/lib/group-chat/timeline";
import { GroupTimeline } from "./group-timeline";
import { MemberDirectoryProvider } from "./member-card";

const alice = {
  name: "alice",
  isDefault: false,
  displayName: "",
  description: "",
  model: "m",
  provider: "",
  hasAvatar: false,
  uiMeta: null,
  revisions: {},
  canonical: null,
};
const archivist = {
  name: "archivist",
  isDefault: false,
  displayName: "",
  description: "",
  model: "qwen3.8-flash-next",
  provider: "custom",
  hasAvatar: false,
  uiMeta: null,
  revisions: {},
  canonical: null,
};
const cfo = {
  name: "cfo",
  isDefault: false,
  displayName: "",
  description: "",
  model: "gpt-6.3-astra",
  provider: "openai",
  hasAvatar: false,
  uiMeta: null,
  revisions: {},
  canonical: null,
};
vi.mock("@/hooks/use-agents", () => ({
  useAgents: () => ({
    profiles: [alice, archivist, cfo],
    agents: [
      { ...alice, meta: { title: "研究员" }, handle: "alice", label: "研究员", hidden: false },
      { ...archivist, meta: { title: "档案官" }, handle: "archivist", label: "档案官", hidden: false },
      { ...cfo, meta: { title: "财务官" }, handle: "cfo", label: "财务官", hidden: false },
    ],
  }),
  useOpenAgentChat: () => ({ mutate: vi.fn(), isPending: false }),
  useAgentAvatar: () => ({ data: null }),
}));
vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
  useProfiles: () => ({ data: [{ name: "alice" }, { name: "archivist" }, { name: "cfo" }] }),
}));
vi.mock("@/components/profiles/profile-editors", () => ({
  ProfileSoulDialog: ({ profile }: { profile: { name: string } }) => <div role="dialog" aria-label="编辑人格">{profile.name}</div>,
  ProfileModelDialog: ({ profile, onClose }: { profile: { name: string }; onClose: () => void }) => (
    <div role="dialog" aria-label="模型设置" data-testid="profile-model-dialog">
      <span>模型配置：{profile.name}</span>
      <button type="button" onClick={onClose}>关闭</button>
    </div>
  ),
}));
vi.mock("@/components/bots/agent-edit-dialog", () => ({
  AgentEditDialog: ({ agent }: { agent: { name: string } }) => <div role="dialog" aria-label="编辑智能体">编辑 {agent.name}</div>,
}));
vi.mock("@/components/chat/markdown-renderer", () => ({
  MarkdownText: ({ text }: { text: string }) => <div>{text}</div>,
}));

const members: GroupRoomMember[] = [
  { member_id: "alice", profile: "alice", handle: "alice" },
  { member_id: "archivist", profile: "archivist", handle: "archivist", display_name: "档案官" },
  { member_id: "cfo", profile: "cfo", handle: "cfo", display_name: "财务官" },
];

function view(live: Map<string, GroupMemberLive>, items: readonly GroupTimelineItem[] = []) {
  return (
    <MemoryRouter>
      <MemberDirectoryProvider>
        <AgentDialogsProvider>
          <GroupTimeline
            items={items}
            members={members}
            live={live}
            onContinue={vi.fn()}
            onStop={vi.fn()}
            onReply={vi.fn()}
            onMention={vi.fn()}
          />
        </AgentDialogsProvider>
      </MemberDirectoryProvider>
    </MemoryRouter>
  );
}

describe("「正在回复」那一行的资料卡", () => {
  afterEach(cleanup);

  it("从那一行打开的编辑框，成员答完、那一行没了也还在", () => {
    const working = new Map<string, GroupMemberLive>([["alice", { phase: "working" } as GroupMemberLive]]);
    const { rerender } = render(view(working));
    expect(screen.getByText("正在回复…")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "查看 研究员 的资料" }));
    fireEvent.click(screen.getByRole("button", { name: "编辑资料" }));
    expect(screen.getByRole("dialog", { name: "编辑智能体" })).toBeTruthy();

    rerender(view(new Map()));
    expect(screen.queryByText("正在回复…")).toBeNull();
    expect(screen.getByRole("dialog", { name: "编辑智能体" }).textContent).toContain("编辑 alice");
  });

  it("H222：双成员同时模型报错时，每条胶囊各自精准绑定对应 profile 的 ProfileModelDialog，非模型报错不显示按钮", () => {
    const noticeItems: GroupTimelineItem[] = [
      {
        type: "notice",
        key: "n1",
        seq: 1,
        tone: "error",
        text: "档案官 没能回复：模型 'qwen3.8-flash-next' 不可用：HTTP 404: The model 'qwen3.8-flash-next' is not loaded",
        at: 1_800_000_001,
        memberId: "archivist",
        profile: "archivist",
        memberName: "档案官",
        reasonCode: "unknown",
        errorText: "HTTP 404: The model 'qwen3.8-flash-next' is not loaded",
      },
      {
        type: "notice",
        key: "n2",
        seq: 2,
        tone: "error",
        text: "财务官 没能回复：模型服务鉴权失败，请检查 API Key",
        at: 1_800_000_002,
        memberId: "cfo",
        profile: "cfo",
        memberName: "财务官",
        reasonCode: "provider_auth_or_access",
        errorText: "HTTP 401 Unauthorized",
      },
      {
        type: "notice",
        key: "n3",
        seq: 3,
        tone: "error",
        text: "研究员 没能回复：讨论轮数到上限",
        at: 1_800_000_003,
        memberId: "alice",
        profile: "alice",
        memberName: "研究员",
        reasonCode: "max_rounds",
        errorText: "讨论轮数到上限",
      },
    ];

    render(view(new Map(), noticeItems));

    const switchButtons = screen.getAllByTestId("group-notice-switch-model");
    expect(switchButtons).toHaveLength(2);

    const archivistBtn = screen.getByRole("button", { name: "为 档案官 切换模型" });
    const cfoBtn = screen.getByRole("button", { name: "为 财务官 切换模型" });
    expect(screen.queryByRole("button", { name: "为 研究员 切换模型" })).toBeNull();

    // Clicking 档案官 opens archivist's ProfileModelDialog
    fireEvent.click(archivistBtn);
    expect(screen.getByTestId("profile-model-dialog").textContent).toContain("模型配置：archivist");

    // Closing and clicking 财务官 opens cfo's ProfileModelDialog without cross-talk
    fireEvent.click(screen.getByRole("button", { name: "关闭" }));
    expect(screen.queryByTestId("profile-model-dialog")).toBeNull();

    fireEvent.click(cfoBtn);
    expect(screen.getByTestId("profile-model-dialog").textContent).toContain("模型配置：cfo");
  });
});
