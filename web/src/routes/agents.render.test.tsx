// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  update: { mutate: vi.fn(), isPending: false, variables: undefined, error: null },
  provisionChief: { mutate: vi.fn(), isPending: false, error: null as Error | null },
}));
vi.mock("@/hooks/use-agents", async () => {
  const roster = await import("@/lib/bots/roster");
  const profiles = roster.parseRoster({
    profiles: [
      { name: "default", is_default: true },
      { name: "alice", description: "查资料", ui_meta: { "hermes-bots": { title: "研究员" } } },
    ],
  });
  const agents = roster.toAgents(profiles);
  return {
    useAgents: () => ({
      profiles,
      agents,
      visible: agents,
      hidden: [],
      others: profiles.filter((p) => !roster.botMetaOf(p)),
      isLoading: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    }),
    useOpenAgentChat: () => ({ mutate: vi.fn(), error: null }),
    useUpdateAgent: () => h.update,
    useProvisionChiefOfStaff: () => h.provisionChief,
    useEditAgent: () => ({ mutate: vi.fn(), isPending: false }),
    useAgentAvatar: () => ({ data: undefined }),
  };
});
vi.mock("@/components/bots/agent-create-dialog", () => ({ AgentCreateDialog: () => null }));

import { AgentsRoute } from "./agents";

function Search() {
  return <output data-testid="search">{useLocation().search}</output>;
}

const renderAt = (url: string) =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path="/agents" element={<><AgentsRoute /><Search /></>} />
      </Routes>
    </MemoryRouter>,
  );

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe("智能体页的编辑入口", () => {
  it("点「编辑」打开编辑对话框，地址带上 ?edit=名字（侧栏菜单也用这个）", () => {
    renderAt("/agents");
    expect(screen.queryByText("编辑智能体")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    expect(screen.getByTestId("search").textContent).toBe("?edit=alice");
    expect(screen.getByText("编辑智能体")).toBeTruthy();
    expect(screen.getByDisplayValue("研究员")).toBeTruthy();
  });

  it("关掉对话框去掉参数；名字不是智能体就不打开", () => {
    renderAt("/agents?edit=alice");
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.getByTestId("search").textContent).toBe("");
    cleanup();
    renderAt("/agents?edit=default");
    expect(screen.queryByText("编辑智能体")).toBeNull();
  });

  it("未启用幕僚长时展示「一键启用默认幕僚长」入口并触发创建", () => {
    renderAt("/agents");
    const btn = screen.getByTestId("agents-enable-chief-of-staff-btn");
    fireEvent.click(btn);
    expect(h.provisionChief.mutate).toHaveBeenCalledTimes(1);
  });
});

