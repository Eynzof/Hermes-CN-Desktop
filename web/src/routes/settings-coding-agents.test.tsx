// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import ReactDOMServer from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CodingAgentStatus, SkillInfo } from "@hermes/protocol";
import { skillTranslations } from "@/lib/skill-translations";
import { CodingAgentsRoute } from "./coding-agents";
import { CodingAgentToolbar, DelegationSkillControl } from "./settings-coding-agents";

const api = vi.hoisted(() => ({
  fetchJSON: vi.fn(),
  postJSON: vi.fn(),
  putJSON: vi.fn(),
}));
vi.mock("@/lib/transport", () => api);
vi.mock("@/hooks/use-profiles", () => ({ useActiveProfileName: () => activeProfile }));
vi.mock("@/hooks/use-coding-agents", () => ({
  useCodingAgentsCheck: () => ({ data: { agents: detectedAgents } }),
}));
vi.mock("@/components/top-bar/top-bar", () => ({
  TopBar: ({ sub }: { sub: string }) => <p>{sub}</p>,
}));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  activeProfile = "work";
  detectedAgents = agents;
});

const agent: CodingAgentStatus = {
  id: "codex",
  label: "Codex",
  installed: true,
  version: "codex-cli 0.145.0",
  path: "/Users/example/.local/bin/codex",
  loginState: "logged_in",
  loginDetail: "已通过 ChatGPT 账号登录",
  configDir: "/Users/example/.codex",
  skillName: "codex",
  installHint: "npm install -g @openai/codex",
  loginHint: "codex login",
};

function skill(overrides: Partial<SkillInfo> = {}): SkillInfo {
  return {
    name: "codex",
    description: "Delegate coding tasks to Codex",
    category: "coding",
    enabled: true,
    ...overrides,
  };
}

describe("DelegationSkillControl", () => {
  it("将技能名称、状态、说明和操作渲染为独立的委派设置区", () => {
    const html = ReactDOMServer.renderToStaticMarkup(
      <DelegationSkillControl
        agent={agent}
        skill={skill()}
        onToggle={() => undefined}
        pending={false}
      />,
    );

    expect(html).toContain('data-delegation-skill="true"');
    expect(html).toContain('data-state="enabled"');
    expect(html).toContain('aria-label="Codex 委派技能"');
    expect(html).toContain("委派技能");
    expect(html).toContain("codex");
    expect(html).toContain("已启用");
    expect(html).toContain("停用技能");
    expect(html).toContain("Hermes 会通过这个技能把编程任务交给 Codex");
    expect(html).not.toContain("hermes 委派技能「");
  });

  it("技能缺失时使用完整的告警区域而不是裸提示文字", () => {
    const html = ReactDOMServer.renderToStaticMarkup(
      <DelegationSkillControl
        agent={agent}
        skill={undefined}
        onToggle={() => undefined}
        pending={false}
      />,
    );

    expect(html).toContain('data-state="missing"');
    expect(html).toContain('role="status"');
    expect(html).toContain("未找到");
    expect(html).toContain("请更新内核或重新同步内置技能后再试");
    expect(html).not.toContain("<button");
  });
});

describe("CodingAgentToolbar", () => {
  it("为两个顶部操作使用同一按钮规格", () => {
    const html = ReactDOMServer.renderToStaticMarkup(
      <CodingAgentToolbar
        isFetching={false}
        hasBridge
        onRefresh={() => undefined}
        diagnostics={() => "{}"}
      />,
    );

    expect(html).toContain('role="toolbar"');
    expect(html.match(/data-coding-agent-action="true"/g)).toHaveLength(2);
    expect(html).toContain("刷新检测");
    expect(html).toContain("复制诊断信息");
  });
});

describe("dsh 与 antigravity-cli 委派技能映射", () => {
  it("在 skillTranslations 中为 dsh 和 antigravity-cli 提供中文展示名与描述", () => {
    expect(skillTranslations.dsh?.displayName).toContain("DeepSeek Harness");
    expect(skillTranslations.dsh?.description).toContain("dsh");
    expect(skillTranslations["antigravity-cli"]?.displayName).toContain("Antigravity CLI");
    expect(skillTranslations["antigravity-cli"]?.description).toContain("Antigravity CLI");
  });

  it.each([
    { id: "dsh", label: "DeepSeek Harness (DSH)", skillName: "dsh" },
    { id: "antigravity", label: "Antigravity CLI (AGY)", skillName: "antigravity-cli" },
  ])("内核已内置 $skillName 时展示为已启用委派技能", ({ id, label, skillName }) => {
    const html = ReactDOMServer.renderToStaticMarkup(
      <DelegationSkillControl
        agent={{ ...agent, id, label, skillName }}
        skill={skill({ name: skillName, enabled: true })}
        onToggle={() => undefined}
        pending={false}
      />,
    );

    expect(html).toContain('data-state="enabled"');
    expect(html).toContain(`aria-label="${label} 委派技能"`);
    expect(html).toContain(skillName);
    expect(html).toContain("已启用");
    expect(html).toContain("停用技能");
  });
});

const agents = [
  { ...agent, id: "dsh", label: "DeepSeek Harness (DSH)", skillName: "dsh" },
  agent,
  { ...agent, id: "antigravity", label: "Antigravity CLI (AGY)", skillName: "antigravity-cli" },
  { ...agent, id: "claude-code", label: "Claude Code", skillName: "claude-code" },
];
let activeProfile = "work";
let detectedAgents: CodingAgentStatus[] = agents;
const agyIdentifier = "official/autonomous-ai-agents/antigravity-cli";

function renderAgents() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = () => <QueryClientProvider client={client}><CodingAgentsRoute /></QueryClientProvider>;
  const result = render(view());
  return { ...result, refresh: () => result.rerender(view()) };
}

describe("CodingAgentsRoute", () => {
  it("检测结果为空时不显示全部就绪或 0/0", async () => {
    detectedAgents = [];
    api.fetchJSON.mockResolvedValue([]);
    const { container } = renderAgents();
    expect(await screen.findByText("未检测到编程 Agent")).toBeTruthy();
    expect(container.textContent).not.toMatch(/0\/0|编程 Agent 已就绪/);
  });

  it("切换档案清除官方技能启用错误，切回时不再显示旧错误", async () => {
    api.fetchJSON.mockImplementation(async (url: string) =>
      url.includes("/official")
        ? { skills: [{ name: "antigravity-cli", identifier: agyIdentifier, offline_available: true }] }
        : agents.filter((item) => item.id !== "antigravity").map((item) => skill({ name: item.skillName })),
    );
    api.postJSON.mockRejectedValueOnce(new Error("HTTP 409: conflict"));
    const { refresh } = renderAgents();
    fireEvent.click(await screen.findByRole("button", { name: "启用技能" }));
    expect((await screen.findByRole("alert")).textContent).toContain("冲突");
    for (const profile of ["personal", "work"]) {
      activeProfile = profile;
      refresh();
      expect(await screen.findByText("未启用")).toBeTruthy();
      expect(screen.queryByRole("alert")).toBeNull();
    }
  });

  it("按 DSH、Codex、AGY、Claude Code 的顺序展示卡片和两处简介", () => {
    api.fetchJSON.mockImplementation(async (url: string) => url.includes("/official") ? { skills: [] } : []);
    const { container } = renderAgents();
    const headings = container.querySelectorAll("[data-coding-agent-card] h3");
    expect(Array.from(headings, (heading) => heading.textContent)).toEqual([
      "DeepSeek Harness (DSH)", "Codex", "Antigravity CLI (AGY)", "Claude Code",
    ]);
    expect(screen.getAllByText("DSH、Codex、Antigravity CLI (AGY)、Claude Code", { exact: false })).toHaveLength(2);
    expect(screen.getByText("Google Antigravity 命令行编程 Agent")).toBeTruthy();
    expect(container.textContent).not.toMatch(/Gemini CLI|cc-switch|Magpie|只做检测和指引/);
    expect(screen.queryByText("未找到")).toBeNull();
  });

  it.each([
    ["antigravity-cli", "official/agy"],
    ["AGY", agyIdentifier],
  ])("按技能名或 identifier 识别 %s，一键启用后刷新当前档案", async (name, identifier) => {
    let installed = false;
    api.fetchJSON.mockImplementation(async (url: string) => {
      if (url.includes("/official")) {
        return { skills: [{ name, identifier, offline_available: true, installed }] };
      }
      return agents
        .filter((item) => installed || item.id !== "antigravity")
        .map((item) => skill({ name: item.skillName }));
    });
    api.postJSON.mockImplementation(async () => {
      installed = true;
      return { ok: true, name: "antigravity-cli", identifier };
    });
    const { container } = renderAgents();
    expect(await screen.findByText("未启用")).toBeTruthy();
    expect(container.textContent).not.toMatch(/未找到|当前内核没有这个技能/);
    expect(screen.getByText("3/4 已就绪")).toBeTruthy();
    const agy = within(screen.getByRole("group", { name: "Antigravity CLI (AGY) 委派技能" }));
    fireEvent.click(agy.getByRole("button", { name: "启用技能" }));
    expect(await agy.findByText("已启用")).toBeTruthy();
    expect(agy.getByRole("button", { name: "停用技能" })).toBeTruthy();
    expect(screen.getByText("4/4 已就绪")).toBeTruthy();
    expect(api.postJSON).toHaveBeenCalledTimes(1);
    expect(api.postJSON).toHaveBeenCalledWith(
      "/api/skills/hub/official/install?profile=work",
      { identifier, profile: "work" },
      expect.anything(),
    );
    expect(api.putJSON).not.toHaveBeenCalled();
  });

  it("已安装但停用的技能只调用原有开关", async () => {
    let enabled = false;
    api.fetchJSON.mockImplementation(async () =>
      agents.map((item) => skill({ name: item.skillName, enabled: item.id !== "antigravity" || enabled })),
    );
    api.putJSON.mockImplementation(async () => {
      enabled = true;
      return { ok: true };
    });
    renderAgents();
    const agy = within(await screen.findByRole("group", { name: "Antigravity CLI (AGY) 委派技能" }));
    expect(agy.getByText("已停用")).toBeTruthy();
    fireEvent.click(agy.getByRole("button", { name: "启用技能" }));
    expect(await agy.findByText("已启用")).toBeTruthy();
    expect(api.putJSON).toHaveBeenCalledTimes(1);
    expect(api.postJSON).not.toHaveBeenCalled();
  });

  it("官方技能启用失败后显示错误并允许重试", async () => {
    let installed = false;
    api.fetchJSON.mockImplementation(async (url: string) => {
      if (url.includes("/official")) {
        return { skills: [{ name: "antigravity-cli", identifier: agyIdentifier, offline_available: true }] };
      }
      return agents.filter((item) => installed || item.id !== "antigravity").map((item) => skill({ name: item.skillName }));
    });
    api.postJSON.mockRejectedValueOnce(new Error("HTTP 409: conflict")).mockImplementationOnce(async () => {
      installed = true;
      return { ok: true, name: "antigravity-cli", identifier: agyIdentifier };
    });
    renderAgents();
    const agy = within(await screen.findByRole("group", { name: "Antigravity CLI (AGY) 委派技能" }));
    fireEvent.click(agy.getByRole("button", { name: "启用技能" }));
    expect((await agy.findByRole("alert")).textContent).toContain("冲突");
    fireEvent.click(agy.getByRole("button", { name: "启用技能" }));
    expect(await agy.findByText("已启用")).toBeTruthy();
    expect(agy.queryByRole("alert")).toBeNull();
    expect(api.postJSON).toHaveBeenCalledTimes(2);
  });
});
