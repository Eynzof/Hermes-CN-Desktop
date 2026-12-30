// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GroupRoomMember } from "@hermes/protocol";
import type { SpeechPlaybackControls } from "@/hooks/use-speech-playback";
import type { GroupTimelineItem } from "@/lib/group-chat/timeline";
import { GroupTimeline, replyQuote } from "./group-timeline";
import { MemberDirectoryProvider } from "./member-card";

const download = vi.hoisted(() => vi.fn());
vi.mock("@/lib/group-chat/client", () => ({ downloadGroupAttachment: download }));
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
  {
    type: "user",
    key: "u1",
    seq: 1,
    eventId: "e1",
    text: "@alice 你怎么看？",
    at: 1_800_000_000,
    threadId: "t-user",
    scheduled: false,
    attachments: [],
  },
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
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <MemberDirectoryProvider>
          <GroupTimeline {...props} />
        </MemberDirectoryProvider>
      </MemoryRouter>
    </QueryClientProvider>,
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

  it("点成员头像弹出资料卡，6 个操作均为同级 20px 图标按钮，「@ 此成员」交给输入框", () => {
    const props = renderTimeline();
    fireEvent.click(screen.getByRole("button", { name: "查看 Alice 的资料" }));
    const card = screen.getByRole("dialog", { name: "Alice 资料卡" });
    const buttons = within(card).getAllByRole("button");
    const expected = [
      { label: "@ 此成员", icon: "chat-mention" },
      { label: "发消息", icon: "im-chat-bubble" },
      { label: "编辑资料", icon: "chat-edit" },
      { label: "编辑人格", icon: "ai-soul" },
      { label: "模型设置", icon: "ai-model" },
      { label: "管理技能", icon: "ai-skills" },
    ];
    expect(buttons).toHaveLength(6);
    const parent = buttons[0]!.parentElement;
    const className = buttons[0]!.className;
    expected.forEach(({ label, icon }, index) => {
      const btn = buttons[index]!;
      expect(btn.textContent).toBe(label);
      expect(btn.parentElement).toBe(parent);
      expect(btn.className).toBe(className);
      const svg = btn.querySelector("svg");
      expect(svg).toBeTruthy();
      expect(svg!.getAttribute("data-hermes-icon")).toBe(icon);
      expect(svg!.getAttribute("width")).toBe("20");
      expect(svg!.getAttribute("height")).toBe("20");
    });
    fireEvent.click(within(card).getByRole("button", { name: "@ 此成员" }));
    expect(props.onMention).toHaveBeenCalledWith("alice");
  });

  it("引用只取第一行有字的，太长截断", () => {
    expect(replyQuote("\n\n  第一行  \n第二行")).toBe("第一行");
    expect(replyQuote("字".repeat(80))).toBe(`${"字".repeat(60)}…`);
  });
});

describe("群聊时间线里的附件和排队", () => {
  afterEach(cleanup);
  const userItem = (overrides: Partial<Extract<GroupTimelineItem, { type: "user" }>>): GroupTimelineItem => ({
    type: "user",
    key: "u9",
    seq: 9,
    eventId: "e9",
    text: "看看这个",
    at: 1_800_000_009,
    threadId: "e9",
    scheduled: false,
    attachments: [],
    ...overrides,
  });

  it("图片直接显示（按消息和附件去下载），文件显示名字和大小", async () => {
    download.mockResolvedValue({ attachment_id: "a1", kind: "image", name: "截图.png", size: 4, mime: "image/png", data_base64: "iVBORw==" });
    renderTimeline({
      roomId: "room-1",
      items: [
        userItem({
          attachments: [
            { attachmentId: "a1", kind: "image", name: "截图.png", size: 4, mime: "image/png" },
            { attachmentId: "a2", kind: "file", name: "说明.txt", size: 2048, mime: "text/plain" },
          ],
        }),
      ],
    });
    const image = await screen.findByRole("img", { name: "截图.png" });
    // 用 Blob URL 显示，不用 data URL。
    expect(image.getAttribute("src")).toMatch(/^blob:/);
    expect(download).toHaveBeenCalledWith({ roomId: "room-1", eventId: "e9", attachmentId: "a1" });
    const files = screen.getByTestId("group-message-attachments");
    expect(within(files).getByText("说明.txt")).toBeTruthy();
    expect(within(files).getByText("2 KB")).toBeTruthy();
    expect(within(files).getByRole("button", { name: "下载 说明.txt" })).toBeTruthy();
    expect(download).toHaveBeenCalledTimes(1);
  });

  it("只带附件没有文字的消息：不显示空气泡，也能「回复」（引用附件名）", () => {
    const props = renderTimeline({
      items: [userItem({ text: "", attachments: [{ attachmentId: "a2", kind: "file", name: "说明.txt", size: 10, mime: "text/plain" }] })],
    });
    const row = screen.getByTestId("group-user-message");
    expect(within(row).queryByRole("button", { name: "复制" })).toBeNull();
    fireEvent.click(within(row).getByRole("button", { name: /回复/ }));
    expect(props.onReply).toHaveBeenCalledWith({ name: null, quote: "说明.txt", threadId: "e9" });
  });

  it("排队中的消息有标记；讨论停了没人回答的可以放回输入框", () => {
    const props = renderTimeline({
      onRestore: vi.fn(),
      items: [
        userItem({ key: "u1", seq: 1, eventId: "e1", text: "第二个问题", status: "queued" }),
        userItem({ key: "u2", seq: 2, eventId: "e2", text: "第三个问题", status: "unanswered" }),
      ],
    });
    expect(screen.getByTestId("group-queued").textContent).toContain("排队中");
    const dropped = screen.getByTestId("group-unanswered");
    expect(dropped.textContent).toContain("讨论停止了，这条没人回答");
    fireEvent.click(within(dropped).getByRole("button", { name: "放回输入框" }));
    expect(props.onRestore).toHaveBeenCalledWith({ text: "第三个问题", threadId: "e9", attachments: [] });
  });

  it("只带附件的消息也能放回输入框（带上附件名，提示重新添加）", () => {
    const props = renderTimeline({
      onRestore: vi.fn(),
      items: [
        userItem({
          text: "",
          status: "unanswered",
          attachments: [{ attachmentId: "a1", kind: "image", name: "图.png", size: 4, mime: "image/png" }],
        }),
      ],
    });
    fireEvent.click(within(screen.getByTestId("group-unanswered")).getByRole("button", { name: "放回输入框" }));
    expect(props.onRestore).toHaveBeenCalledWith({ text: "", threadId: "e9", attachments: ["图.png"] });
  });

  it("点文件的下载：桌面端走原生保存，内容是下载到的附件", async () => {
    download.mockResolvedValue({ attachment_id: "a2", kind: "file", name: "说明.txt", size: 3, mime: "text/plain", data_base64: "YWJj" });
    const save = vi.fn(async () => ({ ok: true, canceled: false, bytes: 3 }));
    Object.assign(window, { hermesDesktop: { saveDownloadFile: save } });
    try {
      renderTimeline({
        roomId: "room-1",
        items: [userItem({ attachments: [{ attachmentId: "a2", kind: "file", name: "说明.txt", size: 3, mime: "text/plain" }] })],
      });
      fireEvent.click(screen.getByRole("button", { name: "下载 说明.txt" }));
      await waitFor(() => expect(save).toHaveBeenCalledWith({ fileName: "说明.txt", contentBase64: "YWJj" }));
      expect(download).toHaveBeenCalledWith({ roomId: "room-1", eventId: "e9", attachmentId: "a2" });
    } finally {
      delete (window as { hermesDesktop?: unknown }).hermesDesktop;
    }
  });
});

describe("群聊时间线的工具调用卡片（对齐主对话 ToolActivity）", () => {
  afterEach(cleanup);

  it("精简历史工具记录（patch / Web Search）渲染为可折叠中文工具链，不再出现原始灰胶囊", () => {
    renderTimeline({
      items: [
        {
          type: "member",
          key: "m-tools-compact",
          seq: 10,
          memberId: "alice",
          name: "档案官",
          handle: "archivist",
          text: "已整理完评审纪要。",
          at: 1_800_000_010,
          threadId: "t-tools",
          tools: [
            { name: "patch", status: "ok" },
            { name: "Web Search", status: "ok" },
          ],
        },
      ],
    });

    // 不再渲染旧版原始 AiToolsIcon 灰胶囊
    expect(document.querySelector('[data-hermes-icon="ai-tools"]')).toBeNull();

    const summaryBtn = screen.getByRole("button", { name: /运行了 2 个工具/ });
    expect(summaryBtn.getAttribute("aria-expanded")).toBe("false");
    expect(summaryBtn.textContent).toContain("1 次文件修改");
    expect(summaryBtn.textContent).toContain("1 次搜索");

    fireEvent.click(summaryBtn);
    expect(summaryBtn.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("修改文件")).toBeTruthy();
    expect(screen.getByText("网页搜索")).toBeTruthy();

    fireEvent.click(summaryBtn);
    expect(summaryBtn.getAttribute("aria-expanded")).toBe("false");
  });

  it("携带详细参数/结果/耗时的工具记录支持二级展开查看详情与错误提示", () => {
    renderTimeline({
      items: [
        {
          type: "member",
          key: "m-tools-rich",
          seq: 11,
          memberId: "alice",
          name: "档案官",
          handle: "archivist",
          text: "已归档文档，但检索步骤报错。",
          at: 1_800_000_011,
          threadId: "t-tools",
          tools: [
            {
              id: "tool-1",
              name: "patch",
              status: "ok",
              arguments: { path: "docs/review.md", old_string: "旧结论", new_string: "99 元/月定稿" },
              summary: JSON.stringify({ success: true, bytes_written: 128 }),
              durationMs: 620,
            },
            {
              id: "tool-2",
              name: "web_search",
              status: "error",
              arguments: { query: "竞品定价" },
              error: "上游搜索超时",
              durationMs: 1200,
            },
          ],
        },
      ],
    });

    // 折叠态即暴露失败摘要和总耗时
    const summaryBtn = screen.getByRole("button", { name: /运行了 2 个工具，1 个失败/ });
    expect(summaryBtn.textContent).toContain("1.8s");
    expect(screen.getByRole("alert").textContent).toContain("上游搜索超时");

    // 展开工具链并查看 patch 详情
    fireEvent.click(summaryBtn);
    const patchRow = screen.getByRole("button", { name: /修改文件/ });
    expect(patchRow.textContent).toContain("docs/review.md");
    expect(patchRow.textContent).toContain("0.6s");
    fireEvent.click(patchRow);
    expect(screen.getByText("路径")).toBeTruthy();
    expect(screen.getAllByText("docs/review.md").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("128 字节")).toBeTruthy();
    expect(screen.getByText(/- 旧结论/)).toBeTruthy();
    expect(screen.getByText(/\+ 99 元\/月定稿/)).toBeTruthy();
  });

  it("成员正在执行工具时，聚合接力进度卡显示中文化语义动作、排队接力顺序、轮次与停止本轮按钮", () => {
    const onStop = vi.fn();
    renderTimeline({
      items: [],
      members: [
        { member_id: "alice", profile: "alice", handle: "alice", display_name: "调研专家" },
        { member_id: "bob", profile: "bob", handle: "bob", display_name: "财务官" },
      ],
      live: new Map([
        ["alice", { phase: "working", tool: "Web Search", roundIndex: 2 }],
        ["bob", { phase: "queued", roundIndex: 2 }],
      ]),
      maxRounds: 3,
      onStop,
    });
    const card = screen.getByTestId("group-relay-card");
    expect(card.textContent).toContain("正在网页搜索…");
    expect(card.textContent).toContain("第 2/3 轮");
    expect(card.textContent).toContain("随后接力：财务官");
    fireEvent.click(within(card).getByRole("button", { name: "停止本轮" }));
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it("支持渲染引用回复头点击定位、toolsOmitted 提示、passed 灰行与产物快捷卡", () => {
    const onJumpToMessage = vi.fn();
    const onOpenDeliverables = vi.fn();
    renderTimeline({
      onJumpToMessage,
      onOpenDeliverables,
      items: [
        {
          type: "member",
          key: "m-20",
          seq: 20,
          memberId: "alice",
          name: "档案官",
          handle: "archivist",
          roundIndex: 2,
          replyTo: { seq: 10, author: "你", quote: "请出评审纪要" },
          text: "评审纪要（一页版）| ARCH-2026-0002\n结论成立。",
          at: 1_800_000_020,
          threadId: "t-20",
          tools: [{ name: "web_search", status: "ok", durationMs: 1200 }],
          toolsOmitted: 2,
        },
        {
          type: "passed",
          key: "ps-21",
          seq: 21,
          memberId: "bob",
          name: "财务官",
          text: "财务官 本轮无新增补充",
          at: 1_800_000_021,
        },
      ],
    });

    fireEvent.click(screen.getByTestId("group-quote-ref"));
    expect(onJumpToMessage).toHaveBeenCalledWith(10);

    expect(screen.getByTestId("group-tools-omitted").textContent).toContain("另有 2 项工具调用已省略");
    expect(screen.getByTestId("group-passed-notice").textContent).toBe("财务官 本轮无新增补充");

    const deliv = screen.getByTestId("group-deliverable-card");
    expect(deliv.textContent).toContain("ARCH-2026-0002");
    fireEvent.click(within(deliv).getByRole("button", { name: /在右侧查看/ }));
    expect(onOpenDeliverables).toHaveBeenCalledTimes(1);
  });
});
