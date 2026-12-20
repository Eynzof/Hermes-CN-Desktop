// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GroupRoomMember } from "@hermes/protocol";
import { AgentDialogsProvider } from "@/components/bots/agent-profile-card";
import type { GroupMemberLive } from "@/lib/group-chat/timeline";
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
vi.mock("@/hooks/use-agents", () => ({
  useAgents: () => ({ profiles: [alice], agents: [{ ...alice, meta: { title: "研究员" }, handle: "alice", label: "研究员", hidden: false }] }),
  useOpenAgentChat: () => ({ mutate: vi.fn(), isPending: false }),
  useAgentAvatar: () => ({ data: null }),
}));
vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
  useProfiles: () => ({ data: [{ name: "alice" }] }),
}));
vi.mock("@/components/profiles/profile-editors", () => ({
  ProfileSoulDialog: ({ profile }: { profile: { name: string } }) => <div role="dialog" aria-label="编辑人格">{profile.name}</div>,
  ProfileModelDialog: () => null,
}));
vi.mock("@/components/bots/agent-edit-dialog", () => ({
  AgentEditDialog: ({ agent }: { agent: { name: string } }) => <div role="dialog" aria-label="编辑智能体">编辑 {agent.name}</div>,
}));
vi.mock("@/components/chat/markdown-renderer", () => ({
  MarkdownText: ({ text }: { text: string }) => <div>{text}</div>,
}));

const members: GroupRoomMember[] = [{ member_id: "alice", profile: "alice", handle: "alice" }];

function view(live: Map<string, GroupMemberLive>) {
  return (
    <MemoryRouter>
      <MemberDirectoryProvider>
        <AgentDialogsProvider>
          <GroupTimeline
            items={[]}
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
});
