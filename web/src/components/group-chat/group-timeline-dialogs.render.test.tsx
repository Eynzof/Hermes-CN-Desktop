// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GroupRoomMember } from "@hermes/protocol";
import { AgentDialogsProvider, useOpenAgentDialog } from "@/components/bots/agent-profile-card";
import type { GroupMemberLive, GroupTimelineItem } from "@/lib/group-chat/timeline";
import { GroupTimeline } from "./group-timeline";
import { GroupMemberCard, MemberDirectoryProvider, identityOf } from "./member-card";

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
const reviewer = {
  name: "reviewer",
  isDefault: false,
  displayName: "",
  description: "",
  model: "local-reviewer-model",
  provider: "openai",
  hasAvatar: false,
  uiMeta: null,
  revisions: {},
  canonical: null,
};
const profileState = vi.hoisted(() => ({
  summaries: [{ name: "alice" }, { name: "archivist" }, { name: "cfo" }, { name: "reviewer" }],
  modelWriteSpy: vi.fn(),
}));
vi.mock("@/hooks/use-agents", () => ({
  useAgents: () => ({
    profiles: [alice, archivist, cfo, reviewer],
    agents: [
      { ...alice, meta: { title: "研究员" }, handle: "alice", label: "研究员", hidden: false },
      { ...archivist, meta: { title: "档案官" }, handle: "archivist", label: "档案官", hidden: false },
      { ...cfo, meta: { title: "财务官" }, handle: "cfo", label: "财务官", hidden: false },
      { ...reviewer, meta: { title: "本机评审员" }, handle: "reviewer", label: "本机评审员", hidden: false },
    ],
  }),
  useOpenAgentChat: () => ({ mutate: vi.fn(), isPending: false }),
  useAgentAvatar: () => ({ data: null }),
}));
vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
  useProfiles: () => ({ data: profileState.summaries, isPending: false }),
}));
vi.mock("@/components/profiles/profile-editors", () => ({
  ProfileSoulDialog: ({ profile }: { profile: { name: string } }) => <div role="dialog" aria-label="编辑人格">{profile.name}</div>,
  ProfileModelDialog: ({ profile, onClose }: { profile: { name: string }; onClose: () => void }) => {
    profileState.modelWriteSpy(profile.name);
    return (
      <div role="dialog" aria-label="模型设置" data-testid="profile-model-dialog">
        <span>模型配置：{profile.name}</span>
        <button type="button" onClick={onClose}>关闭</button>
      </div>
    );
  },
}));
vi.mock("@/components/bots/agent-edit-dialog", () => ({
  AgentEditDialog: ({ agent }: { agent: { name: string } }) => <div role="dialog" aria-label="编辑智能体">编辑 {agent.name}</div>,
}));
vi.mock("@/components/chat/markdown-renderer", () => ({
  MarkdownText: ({ text }: { text: string }) => <div>{text}</div>,
}));

const members: GroupRoomMember[] = [
  { member_id: "alice", profile: "alice", handle: "alice", target: { kind: "local", profile: "alice" } },
  { member_id: "archivist", profile: "archivist", handle: "archivist", display_name: "档案官", target: { kind: "local", profile: "archivist" } },
  { member_id: "cfo", profile: "cfo", handle: "cfo", display_name: "财务官", target: { kind: "local", profile: "cfo" } },
  {
    member_id: "member-reviewer",
    profile: "reviewer",
    handle: "reviewer",
    display_name: "远端评审员",
    target: { kind: "peer", peer_id: "peer-1", installation_id: "inst-remote", profile: "reviewer" },
  },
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

  it("H222-R2 (P1 + P2-1)：远端 peer 同名碰撞、已移出成员与缺失 summary 均不展示切换模型入口，且缺失 summary 打开请求不会滞留到后续 refetch 意外弹出", () => {
    profileState.modelWriteSpy.mockClear();
    profileState.summaries = [{ name: "alice" }, { name: "archivist" }, { name: "reviewer" }];

    const noticeItems: GroupTimelineItem[] = [
      // P1: remote peer colliding with local "reviewer" profile
      {
        type: "notice",
        key: "n-peer",
        seq: 10,
        tone: "error",
        text: "远端评审员 没能回复：Model 'qwen3.8' isn't available",
        at: 1_800_000_010,
        memberId: "member-reviewer",
        profile: "reviewer",
        memberName: "远端评审员",
        reasonCode: "model_unavailable",
        errorText: "Model 'qwen3.8' isn't available",
      },
      // P2-1: departed member (not in current active members)
      {
        type: "notice",
        key: "n-departed",
        seq: 11,
        tone: "error",
        text: "已离群成员 没能回复：模型不可用",
        at: 1_800_000_011,
        memberId: "departed",
        profile: "alice",
        memberName: "已离群成员",
        reasonCode: "model_unavailable",
        errorText: "Model 'qwen3.8' isn't available",
      },
      // P2-1: active local member whose summary is missing from useProfiles() (cfo omitted above)
      {
        type: "notice",
        key: "n-missing-summary",
        seq: 12,
        tone: "error",
        text: "财务官 没能回复：模型不可用",
        at: 1_800_000_012,
        memberId: "cfo",
        profile: "cfo",
        memberName: "财务官",
        reasonCode: "model_unavailable",
        errorText: "Model 'qwen3.8' isn't available",
      },
    ];

    render(view(new Map(), noticeItems));
    expect(screen.queryAllByTestId("group-notice-switch-model")).toHaveLength(0);
    expect(profileState.modelWriteSpy).not.toHaveBeenCalled();

    // Verify AgentDialogHost clears stale request when summary is missing so later refetch won't pop up
    cleanup();
    function TriggerMissing() {
      const open = useOpenAgentDialog();
      return (
        <button type="button" onClick={() => open?.("model", "cfo")}>
          打开缺失档案
        </button>
      );
    }
    const { rerender } = render(
      <MemoryRouter>
        <AgentDialogsProvider>
          <TriggerMissing />
        </AgentDialogsProvider>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("button", { name: "打开缺失档案" }));
    expect(screen.queryByTestId("profile-model-dialog")).toBeNull();

    // Simulate subsequent useProfiles() refetch returning "cfo"
    profileState.summaries = [{ name: "alice" }, { name: "archivist" }, { name: "cfo" }, { name: "reviewer" }];
    rerender(
      <MemoryRouter>
        <AgentDialogsProvider>
          <TriggerMissing />
        </AgentDialogsProvider>
      </MemoryRouter>,
    );
    expect(screen.queryByTestId("profile-model-dialog")).toBeNull();
    expect(profileState.modelWriteSpy).not.toHaveBeenCalled();
  });

  it("H222-R3：远端 peer 触发 GroupMemberCard 与 identityOf 时不匹配本机同名档案，仅保留 @ 此成员，不展示模型设置或编辑入口", () => {
    profileState.modelWriteSpy.mockClear();
    const peerMember = members.find((m) => m.member_id === "member-reviewer")!;
    const localMember = members.find((m) => m.member_id === "cfo")!;

    // 1. identityOf must NOT resolve local profile/agent for a remote peer with colliding profile name
    const directory = {
      profiles: [alice, archivist, cfo, reviewer],
      agents: [
        { ...reviewer, meta: { title: "本机评审员" }, handle: "reviewer", label: "本机评审员", hidden: false },
        { ...cfo, meta: { title: "财务官" }, handle: "cfo", label: "财务官", hidden: false },
      ],
    };
    const peerIdentity = identityOf(directory, peerMember);
    expect(peerIdentity.profile).toBeUndefined();
    expect(peerIdentity.agent).toBeUndefined();
    expect(peerIdentity.name).toBe("远端评审员");

    const localIdentity = identityOf(directory, localMember);
    expect(localIdentity.profile?.name).toBe("cfo");
    expect(localIdentity.name).toBe("财务官");

    // 2. GroupMemberCard for remote peer only exposes @ 此成员 and hides all local profile editing/model entries
    const onMention = vi.fn();
    render(
      <MemoryRouter>
        <MemberDirectoryProvider>
          <AgentDialogsProvider>
            <GroupMemberCard
              member={peerMember}
              onMention={onMention}
              trigger={<button type="button">打开远端资料卡</button>}
            />
          </AgentDialogsProvider>
        </MemberDirectoryProvider>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("button", { name: "打开远端资料卡" }));
    const dialog = screen.getByRole("dialog", { name: "远端评审员 资料卡" });

    // Must not leak local colliding model or offer edit/model/soul/chat/skills buttons
    expect(dialog.textContent).not.toContain("local-reviewer-model");
    expect(dialog.textContent).not.toContain("这个档案已经不在了");
    expect(within(dialog).queryByRole("button", { name: "模型设置" })).toBeNull();
    expect(within(dialog).queryByRole("button", { name: "编辑资料" })).toBeNull();
    expect(within(dialog).queryByRole("button", { name: "编辑人格" })).toBeNull();
    expect(within(dialog).queryByRole("button", { name: "发消息" })).toBeNull();
    expect(within(dialog).queryByRole("button", { name: "管理技能" })).toBeNull();

    // Safe @ mention action remains clickable
    fireEvent.click(within(dialog).getByRole("button", { name: "@ 此成员" }));
    expect(onMention).toHaveBeenCalledWith("reviewer");
    expect(profileState.modelWriteSpy).not.toHaveBeenCalled();
  });
});
