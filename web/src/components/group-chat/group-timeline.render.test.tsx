// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GroupRoomMember } from "@hermes/protocol";
import type { SpeechPlaybackControls } from "@/hooks/use-speech-playback";
import type { GroupTimelineItem } from "@/lib/group-chat/timeline";
import { GroupTimeline, replyQuote } from "./group-timeline";
import { MemberDirectoryProvider } from "./member-card";

vi.mock("@/hooks/use-agents", () => ({
  useAgents: () => ({ profiles: [], agents: [] }),
  useOpenAgentChat: () => ({ mutate: vi.fn(), isPending: false }),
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
vi.mock("@/components/chat/markdown-renderer", () => ({
  MarkdownText: ({ text }: { text: string }) => <div>{text}</div>,
}));

const members: GroupRoomMember[] = [
  { member_id: "alice", profile: "alice", handle: "alice", display_name: "Alice" },
];

const items: GroupTimelineItem[] = [
  { type: "user", key: "u1", seq: 1, text: "@alice 你怎么看？", at: 1_800_000_000, threadId: "t-user", scheduled: false },
  {
    type: "member",
    key: "m2",
    seq: 2,
    memberId: "alice",
    name: "Alice",
    handle: "alice",
    text: "第一行结论\n\n第二段展开",
    at: 1_800_000_001,
    threadId: "t-user",
    tools: [],
  },
];

function speechControls(): SpeechPlaybackControls {
  return { error: null, onSpeak: vi.fn(), onStop: vi.fn(), state: { messageId: null, status: "idle" } };
}

function renderTimeline(overrides: Partial<Parameters<typeof GroupTimeline>[0]> = {}) {
  const props = {
    items,
    members,
    live: new Map(),
    onContinue: vi.fn(),
    onStop: vi.fn(),
    onReply: vi.fn(),
    onMention: vi.fn(),
    speech: speechControls(),
    ...overrides,
  };
  render(
    <MemoryRouter>
      <MemberDirectoryProvider>
        <GroupTimeline {...props} />
      </MemberDirectoryProvider>
    </MemoryRouter>,
  );
  return props;
}

describe("群聊时间线的消息操作", () => {
  const writeText = vi.fn(async () => undefined);
  beforeEach(() => {
    writeText.mockClear();
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  });
  afterEach(cleanup);

  it("成员和自己的消息下面都有「复制」，复制的是原文", async () => {
    renderTimeline();
    const member = screen.getByTestId("group-member-message");
    fireEvent.click(within(member).getByRole("button", { name: "复制" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("第一行结论\n\n第二段展开"));

    const mine = screen.getByTestId("group-user-message");
    fireEvent.click(within(mine).getByRole("button", { name: "复制" }));
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith("@alice 你怎么看？"));
  });

  it("「回复」成员：带上名字、@、引用第一行和那条消息的话题", () => {
    const props = renderTimeline();
    fireEvent.click(within(screen.getByTestId("group-member-message")).getByRole("button", { name: /回复/ }));
    expect(props.onReply).toHaveBeenCalledWith({ name: "Alice", handle: "alice", quote: "第一行结论", threadId: "t-user" });
  });

  it("「回复」自己的消息：接着那个话题，不 @ 谁", () => {
    const props = renderTimeline();
    fireEvent.click(within(screen.getByTestId("group-user-message")).getByRole("button", { name: /回复/ }));
    expect(props.onReply).toHaveBeenCalledWith({ name: null, quote: "@alice 你怎么看？", threadId: "t-user" });
  });

  it("成员的消息可以朗读，朗读中再点是停止", () => {
    const speech = speechControls();
    renderTimeline({ speech });
    fireEvent.click(screen.getByRole("button", { name: /朗读/ }));
    expect(speech.onSpeak).toHaveBeenCalledWith("m2", "第一行结论\n\n第二段展开");
    cleanup();

    const speaking = { ...speechControls(), state: { messageId: "m2", status: "speaking" as const } };
    renderTimeline({ speech: speaking });
    fireEvent.click(screen.getByRole("button", { name: /停止/ }));
    expect(speaking.onStop).toHaveBeenCalled();
  });

  it("点成员头像弹出资料卡，「@ 此成员」交给输入框", () => {
    const props = renderTimeline();
    fireEvent.click(screen.getByRole("button", { name: "查看 Alice 的资料" }));
    const card = screen.getByRole("dialog", { name: "Alice 资料卡" });
    fireEvent.click(within(card).getByRole("button", { name: "@ 此成员" }));
    expect(props.onMention).toHaveBeenCalledWith("alice");
  });

  it("引用只取第一行有字的，太长截断", () => {
    expect(replyQuote("\n\n  第一行  \n第二行")).toBe("第一行");
    expect(replyQuote("字".repeat(80))).toBe(`${"字".repeat(60)}…`);
  });
});
