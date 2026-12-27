// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseRoster, toAgents, type Agent } from "@/lib/bots/roster";

const h = vi.hoisted(() => ({
  visible: [] as Agent[],
  hidden: [] as Agent[],
  open: { mutate: vi.fn(), isPending: false, variables: undefined as string | undefined, error: null as Error | null },
  update: { mutate: vi.fn() },
}));
vi.mock("@/hooks/use-agents", () => ({
  useAgents: () => ({ agents: [...h.visible, ...h.hidden], visible: h.visible, hidden: h.hidden }),
  useOpenAgentChat: () => h.open,
  useUpdateAgent: () => h.update,
  useAgentAvatar: () => ({ data: undefined }),
}));

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
  useProfiles: () => ({ data: [{ name: "alice", model: "m", provider: "p" }] }),
}));
vi.mock("@/components/profiles/profile-editors", () => ({
  ProfileSoulDialog: ({ profile }: { profile: { name: string } }) => <div role="dialog" aria-label="编辑 SOUL.md">{profile.name}</div>,
  ProfileModelDialog: ({ profile }: { profile: { name: string } }) => <div role="dialog" aria-label="改模型">{profile.name}</div>,
}));

import { AgentRosterSection } from "./agent-roster-section";
import { TeammateCard } from "./teammate-card";
import { BotChatNote } from "./bot-chat-note";

const agents = toAgents(parseRoster({
  profiles: [
    { name: "alice", ui_meta: { "hermes-bots": { title: "研究员" } }, canonical_session: { id: "s1", resolved_id: "s2", preview: "资料找好了", last_active: 200 } },
    { name: "bob", ui_meta: { "hermes-bots": { title: "审稿人" } } },
    { name: "carol", ui_meta: { "hermes-bots": { hidden: true } } },
  ],
}));

beforeEach(() => {
  vi.clearAllMocks();
  h.visible = agents.filter((a) => !a.hidden);
  h.hidden = agents.filter((a) => a.hidden);
  h.open.error = null;
});
afterEach(cleanup);

const renderRoster = (activeSessionId: string | null = null) =>
  render(
    <MemoryRouter>
      <AgentRosterSection activeSessionId={activeSessionId} />
    </MemoryRouter>,
  );

describe("侧栏的智能体名册", () => {
  it("没有智能体时整段不显示", () => {
    h.visible = [];
    h.hidden = [];
    const { container } = renderRoster();
    expect(container.innerHTML).toBe("");
  });

  it("一个智能体一行：显示名、常驻对话预览；隐藏的只给个数", () => {
    renderRoster();
    expect(screen.getByRole("heading", { name: "智能体" })).toBeTruthy();
    expect(screen.getByText("研究员")).toBeTruthy();
    expect(screen.getByText("资料找好了")).toBeTruthy();
    expect(screen.getByText("审稿人")).toBeTruthy();
    expect(screen.getByText("还没聊过")).toBeTruthy();
    expect(screen.queryByText("carol")).toBeNull();
    expect(screen.getByText("已隐藏 1 个")).toBeTruthy();
  });

  it("摘要里的 Markdown 符号（含后端截断的未闭合星号）会被清洗干净", () => {
    h.visible = toAgents(parseRoster({
      profiles: [
        { name: "fin", ui_meta: { "hermes-bots": { title: "财务官" } }, canonical_session: { id: "s1", preview: "**研发组月度订阅审...", last_active: 200 } },
        { name: "res", ui_meta: { "hermes-bots": { title: "调研专家" } }, canonical_session: { id: "s2", preview: "**核心判断：6 人试...", last_active: 200 } },
      ],
    }));
    renderRoster();
    expect(screen.getByText("研发组月度订阅审...")).toBeTruthy();
    expect(screen.getByText("核心判断：6 人试...")).toBeTruthy();
    expect(screen.queryByText(/\*\*/)).toBeNull();
  });

  it("点一行打开它的常驻对话；正在看的那个高亮", () => {
    renderRoster("s2");
    const row = screen.getByTitle("和 研究员 的常驻对话");
    expect(row.getAttribute("data-active")).toBe("true");
    expect(screen.getByTitle("和 审稿人 的常驻对话").getAttribute("data-active")).toBeNull();
    fireEvent.click(row);
    expect(h.open.mutate).toHaveBeenCalledWith("alice");
  });

  it("打不开时在名册下面说原因", () => {
    h.open.error = new Error("找不到这个智能体");
    renderRoster();
    expect(screen.getByRole("alert").textContent).toContain("找不到这个智能体");
  });
});

describe("互发消息的署名卡片", () => {
  it("收到的消息写明是谁发来的", () => {
    render(<TeammateCard message={{ kind: "incoming", name: "Alice", handle: "alice", body: "帮我看看", notifyOnly: true }} />);
    expect(screen.getByText("Alice")).toBeTruthy();
    expect(screen.getByText("@alice")).toBeTruthy();
    expect(screen.getByText("帮我看看")).toBeTruthy();
    expect(screen.getByText(/不用回复/)).toBeTruthy();
  });

  it("对方的回复按名册显示名字", () => {
    render(<TeammateCard message={{ kind: "reply", handle: "bob", reply: "改好了", failed: false, outcome: "@bob answered." }} />);
    expect(screen.getByText("审稿人")).toBeTruthy();
    expect(screen.getByText(/回复了/)).toBeTruthy();
    expect(screen.getByText("改好了")).toBeTruthy();
  });

  it("一次发给几个智能体：每人一张卡片，回了的显示回复，没回完的说原因", () => {
    render(
      <TeammateCard
        message={{
          kind: "replies",
          replies: [
            { kind: "reply", handle: "bob", reply: "改好了", failed: false, outcome: "answered." },
            { kind: "reply", handle: "alice", reply: "", failed: true, outcome: "never answered within the wait." },
          ],
        }}
      />,
    );
    expect(screen.getByText("审稿人")).toBeTruthy();
    expect(screen.getByText("改好了")).toBeTruthy();
    expect(screen.getByText("研究员")).toBeTruthy();
    expect(screen.getByText(/对方还没回完/)).toBeTruthy();
  });

  it("支持完整 Markdown 渲染：加粗、标题、表格不再裸露符号", () => {
    const markdownReply = [
      "**核心判断：6 人试点期不建议专门采购 GPU。**",
      "",
      "## 六维对比",
      "",
      "| 维度 | 本地开源 | 云端闭源 |",
      "|---|---|---|",
      "| 成本 | 前期重投入 | 按量计费 |",
    ].join("\n");

    const { container } = render(
      <TeammateCard
        message={{ kind: "reply", handle: "bob", reply: markdownReply, failed: false, outcome: "@bob answered." }}
      />,
    );

    expect(container.querySelector("strong")?.textContent).toBe("核心判断：6 人试点期不建议专门采购 GPU。");
    expect(container.querySelector("h2")?.textContent).toBe("六维对比");
    expect(container.querySelector("table")).toBeTruthy();
    expect(Array.from(container.querySelectorAll("th")).map((th) => th.textContent)).toEqual([
      "维度",
      "本地开源",
      "云端闭源",
    ]);
    expect(container.textContent).not.toContain("**");
    expect(container.textContent).not.toContain("## ");

    cleanup();
    const incoming = render(
      <TeammateCard
        message={{ kind: "incoming", name: "Alice", handle: "alice", body: "## 需求\n请看 **重点**", notifyOnly: false }}
      />,
    );
    expect(incoming.container.querySelector("h2")?.textContent).toBe("需求");
    expect(incoming.container.querySelector("strong")?.textContent).toBe("重点");
  });

  it("没送到的说原因", () => {
    render(<TeammateCard message={{ kind: "reply", handle: "bob", reply: "", failed: true, outcome: "@bob never answered: profile authority is not ready — NOT sent." }} />);
    expect(screen.getByText(/没有回复/)).toBeTruthy();
    expect(screen.getByText(/内核网关没在运行/)).toBeTruthy();
  });
});

describe("常驻对话顶部的说明", () => {
  it("说明 /new 的变化和后台审批会自动拒绝，点「知道了」后不再出现", () => {
    const { container } = render(<BotChatNote label="研究员" />);
    expect(container.textContent).toContain("和 研究员 的常驻对话");
    expect(container.textContent).toContain("/new 会压缩上下文");
    expect(container.textContent).toContain("5 分钟后会自动拒绝");
    fireEvent.click(screen.getByRole("button", { name: "知道了" }));
    expect(container.innerHTML).toBe("");
    cleanup();
    const again = render(<BotChatNote label="研究员" />);
    expect(again.container.innerHTML).toBe("");
  });
});

describe("侧栏智能体行的菜单", () => {
  it("「编辑人格」「模型设置」打开这个智能体档案自己的编辑框", () => {
    render(
      <MemoryRouter>
        <AgentRosterSection activeSessionId={null} />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("button", { name: "研究员 的操作" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /编辑人格/ }));
    expect(screen.getByRole("dialog", { name: "编辑 SOUL.md" }).textContent).toBe("alice");
    fireEvent.click(screen.getByRole("button", { name: "研究员 的操作" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /模型设置/ }));
    expect(screen.getByRole("dialog", { name: "改模型" }).textContent).toBe("alice");
  });
});
