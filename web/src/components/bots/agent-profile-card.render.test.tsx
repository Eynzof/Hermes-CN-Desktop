// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AssistantIdentityContext } from "@/components/chat/assistant-identity";
import type { ChatMessage } from "@/components/chat/chat-types";
import { MessageTimeline } from "@/components/chat/message-timeline";

const director = {
  name: "dir",
  isDefault: false,
  displayName: "",
  description: "负责推进剧情。",
  model: "dir-model",
  provider: "custom",
  hasAvatar: false,
  uiMeta: null,
  revisions: {},
  canonical: null,
  meta: { title: "director" },
  handle: "dir",
  label: "director",
  hidden: false,
  color: "#8a5a3c",
};

vi.mock("@/hooks/use-agents", () => ({
  useAgents: () => ({ profiles: [director], agents: [director] }),
  useOpenAgentChat: () => ({ mutate: vi.fn(), isPending: false }),
  useAgentAvatar: () => ({ data: null }),
}));
vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
  useProfiles: () => ({ data: [{ name: "dir", model: "dir-model", provider: "custom" }] }),
}));
vi.mock("@/components/profiles/profile-editors", () => ({
  ProfileSoulDialog: ({ profile }: { profile: { name: string } }) => <div role="dialog" aria-label="编辑 SOUL.md">{profile.name}</div>,
  ProfileModelDialog: ({ profile }: { profile: { name: string } }) => <div role="dialog" aria-label="改模型">{profile.name}</div>,
}));
vi.mock("@/components/bots/agent-edit-dialog", () => ({
  AgentEditDialog: ({ agent }: { agent: { name: string } }) => <div role="dialog" aria-label="编辑智能体">{agent.name}</div>,
}));

const reply: ChatMessage = { id: "a1", role: "assistant", text: "你好，我是导演。", status: "complete", createdAt: 1_800_000_000_000 };

function Where() {
  const location = useLocation();
  return <div data-testid="where">{location.pathname + location.search}</div>;
}

function renderChat(identity: { name: string; avatarUrl?: string; profile?: string; handle?: string } | null) {
  render(
    <MemoryRouter initialEntries={["/tasks/s1"]}>
      <Routes>
        <Route
          path="*"
          element={
            <>
              <AssistantIdentityContext.Provider value={identity}>
                <MessageTimeline messages={[reply]} />
              </AssistantIdentityContext.Provider>
              <Where />
            </>
          }
        />
      </Routes>
    </MemoryRouter>,
  );
}

describe("智能体常驻对话里点头像", () => {
  afterEach(cleanup);

  it("弹出的是这个智能体自己的资料卡，不是主档案的", () => {
    renderChat({ name: "director", avatarUrl: "data:image/svg+xml,x", profile: "dir", handle: "dir" });
    fireEvent.click(screen.getByRole("button", { name: "查看 director 资料" }));
    const card = screen.getByRole("dialog", { name: "director 资料卡" });
    expect(card.textContent).toContain("@dir");
    expect(card.textContent).toContain("负责推进剧情。");
    expect(card.textContent).toContain("dir-model");
    for (const label of ["编辑资料", "编辑人格", "模型设置", "管理技能", "档案设置"]) {
      expect(within(card).getByRole("button", { name: label })).toBeTruthy();
    }
    // 主档案资料卡的按钮不在这里。
    expect(within(card).queryByRole("button", { name: "更换头像" })).toBeNull();
  });

  it("「编辑人格」「模型设置」「编辑资料」都打开这个智能体档案的编辑框", () => {
    renderChat({ name: "director", profile: "dir", handle: "dir" });
    const open = (label: string) => {
      fireEvent.click(screen.getByRole("button", { name: "查看 director 资料" }));
      fireEvent.click(within(screen.getByRole("dialog", { name: "director 资料卡" })).getByRole("button", { name: label }));
    };
    open("编辑人格");
    expect(screen.getByRole("dialog", { name: "编辑 SOUL.md" }).textContent).toBe("dir");
    cleanup();
    renderChat({ name: "director", profile: "dir", handle: "dir" });
    open("模型设置");
    expect(screen.getByRole("dialog", { name: "改模型" }).textContent).toBe("dir");
    cleanup();
    renderChat({ name: "director", profile: "dir", handle: "dir" });
    open("编辑资料");
    expect(screen.getByRole("dialog", { name: "编辑智能体" }).textContent).toBe("dir");
  });

  it("「管理技能」去技能页并把管理范围切到这个档案", () => {
    renderChat({ name: "director", profile: "dir", handle: "dir" });
    fireEvent.click(screen.getByRole("button", { name: "查看 director 资料" }));
    fireEvent.click(screen.getByRole("button", { name: "管理技能" }));
    expect(screen.getByTestId("where").textContent).toBe("/skills?profile=dir");
  });

  it("普通对话（没有智能体身份）还是主档案的资料卡", () => {
    renderChat(null);
    fireEvent.click(screen.getByRole("button", { name: /^查看 .+ 资料$/ }));
    const card = screen.getByRole("dialog", { name: /资料卡$/ });
    expect(within(card).getByRole("button", { name: "更换头像" })).toBeTruthy();
    expect(within(card).queryByRole("button", { name: "模型设置" })).toBeNull();
  });
});
