// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseRoster, toAgents, type Agent } from "@/lib/bots/roster";

const mockProfiles = parseRoster({
  profiles: [
    { name: "default", is_default: true },
    {
      name: "memo",
      description: "记录日程、待办与会议要点",
      model: "claude-sonnet-4-6",
      ui_meta: { "hermes-bots": { title: "备忘官", blob: "blob-02" } },
      canonical_session: {
        id: "bot-memo-1",
        resolved_id: "bot-memo-2",
        preview: "备忘，你在吗",
        last_active: 1_700_000_200,
      },
    },
  ],
});

const mockAgents = toAgents(mockProfiles);
const memoAgent: Agent = mockAgents[0];

vi.mock("@/hooks/use-agents", () => ({
  useAgents: () => ({
    profiles: mockProfiles,
    agents: mockAgents,
    visible: mockAgents,
    hidden: [],
    others: [mockProfiles[0]],
    isLoading: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  }),
  useOpenAgentChat: () => ({ mutate: vi.fn(), isPending: false, error: null }),
  useEditAgent: () => ({ mutate: vi.fn(), isPending: false }),
  useAgentAvatar: () => ({ data: undefined }),
}));

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
  useProfiles: () => ({
    data: [{ name: "memo", model: "claude-sonnet-4-6", provider: "anthropic" }],
  }),
}));

vi.mock("@/components/profiles/profile-editors", () => ({
  ProfileSoulDialog: ({ profile }: { profile: { name: string } }) => (
    <div role="dialog" aria-label="编辑 SOUL.md">
      {profile.name}
    </div>
  ),
  ProfileModelDialog: ({ profile }: { profile: { name: string } }) => (
    <div role="dialog" aria-label="改模型">
      {profile.name}
    </div>
  ),
}));

import { BotChatIdentityBar } from "./bot-chat-identity-bar";

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{`${location.pathname}${location.search}`}</div>;
}

function renderBar(initialPath = "/tasks/bot-memo-2?profile=memo") {
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <BotChatIdentityBar agent={memoAgent} />
      <Routes>
        <Route path="*" element={<LocationProbe />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe("BotChatIdentityBar", () => {
  it("renders Bot avatar, display name, @handle · 常驻对话, profile pill, edit button, and /agents shortcut", () => {
    renderBar();

    const bar = screen.getByTestId("bot-chat-identity-bar");
    expect(bar.getAttribute("data-agent-name")).toBe("memo");
    expect(bar.textContent).toContain("备忘官");
    expect(bar.textContent).toContain("@memo");
    expect(bar.textContent).toContain("常驻对话");
    expect(screen.getByTestId("bot-chat-profile-pill").textContent).toBe("档案 memo");
    expect(screen.getByTestId("bot-chat-edit-btn").textContent).toContain("编辑智能体");
    expect(screen.getByTestId("bot-chat-manage-agents-link").textContent).toContain("管理智能体");
  });

  it("opens AgentProfileCard popover on identity click and AgentEditDialog in-place on edit click", () => {
    renderBar();

    fireEvent.click(screen.getByTestId("bot-chat-identity-trigger"));
    const card = screen.getByRole("dialog", { name: "备忘官 资料卡" });
    expect(card.textContent).toContain("记录日程、待办与会议要点");
    expect(card.textContent).toContain("claude-sonnet-4-6");

    // In-place quick edit keeps the user on /tasks/bot-memo-2?profile=memo
    fireEvent.click(screen.getByTestId("bot-chat-edit-btn"));
    expect(screen.getByDisplayValue("备忘官")).toBeTruthy();
    expect(screen.getByTestId("location").textContent).toBe("/tasks/bot-memo-2?profile=memo");
  });

  it("dismisses AgentProfileCard on Escape without bouncing focus back onto the avatar trigger button", () => {
    renderBar();

    const trigger = screen.getByTestId("bot-chat-identity-trigger");
    fireEvent.click(trigger);
    const card = screen.getByRole("dialog", { name: "备忘官 资料卡" });

    fireEvent.keyDown(card, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "备忘官 资料卡" })).toBeNull();
    expect(document.activeElement).not.toBe(trigger);
  });

  it("navigates cleanly to /agents when clicking the 管理智能体 shortcut", () => {
    renderBar();

    fireEvent.click(screen.getByTestId("bot-chat-manage-agents-link"));
    expect(screen.getByTestId("location").textContent).toBe("/agents");
  });

  it("uses token-driven CSS with zero hardcoded hex/rgb colors and zero lucide-react imports", () => {
    const cssPath = path.resolve(
      process.cwd(),
      "src/components/bots/bot-chat-identity-bar.module.css",
    );
    const tsxPath = path.resolve(
      process.cwd(),
      "src/components/bots/bot-chat-identity-bar.tsx",
    );
    const css = fs.readFileSync(cssPath, "utf8");
    const tsx = fs.readFileSync(tsxPath, "utf8");

    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toMatch(/\brgba?\s*\(/);
    expect(tsx).not.toContain("lucide-react");
  });
});
