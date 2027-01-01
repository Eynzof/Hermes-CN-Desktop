// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import ReactDOMServer from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CodingAgentStatus, SkillInfo } from "@hermes/protocol";
import { DEMO_CODING_AGENTS } from "@/demo/fixtures/coding-agents";
import { skillTranslations } from "@/lib/skill-translations";
import { CodingAgentsRoute } from "./coding-agents";
import {
  CodingAgentToolbar,
  DelegationSkillControl,
  formatCompactVersion,
  sortCodingAgents,
} from "./settings-coding-agents";

const api = vi.hoisted(() => ({
  fetchJSON: vi.fn(),
  postJSON: vi.fn(),
  putJSON: vi.fn(),
}));
vi.mock("@/lib/transport", () => api);
vi.mock("@/hooks/use-profiles", () => ({ useActiveProfileName: () => activeProfile }));
vi.mock("@/hooks/use-coding-agents", () => ({
  hasCodingAgentsBridge: () => true,
  useCodingAgentsCheck: () => ({ data: { agents: detectedAgents }, isFetching: false, isLoading: false, isError: false, refetch: vi.fn() }),
}));
vi.mock("@/components/top-bar/top-bar", () => ({
  TopBar: ({ sub }: { sub: string }) => <p>{sub}</p>,
}));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  activeProfile = "work";
  detectedAgents = baseAgents;
});

const codexAgent: CodingAgentStatus = {
  id: "codex",
  label: "Codex",
  brandId: "openai",
  description: "OpenAI 出品的命令行编程 Agent",
  category: "featured",
  docsUrl: "https://github.com/openai/codex",
  installed: true,
  version: "codex-cli 0.145.0",
  path: "/Users/example/.local/bin/codex",
  loginState: "logged_in",
  loginDetail: "已通过 ChatGPT 账号登录",
  configDir: "/Users/example/.codex",
  skillName: "codex",
  installHint: "npm install -g @openai/codex",
  loginHint: "运行 codex login 完成登录",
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
  it("将已启用、已停用、可安装与缺失渲染为紧凑内联控件", () => {
    const enabledHtml = ReactDOMServer.renderToStaticMarkup(
      <DelegationSkillControl
        agent={codexAgent}
        skill={skill()}
        onToggle={() => undefined}
        pending={false}
      />,
    );
    expect(enabledHtml).toContain('data-delegation-skill="true"');
    expect(enabledHtml).toContain('data-state="enabled"');
    expect(enabledHtml).toContain('aria-label="Codex 委派技能"');
    expect(enabledHtml).toContain("已启用");

    const disabledHtml = ReactDOMServer.renderToStaticMarkup(
      <DelegationSkillControl
        agent={codexAgent}
        skill={skill({ enabled: false })}
        onToggle={() => undefined}
        pending={false}
      />,
    );
    expect(disabledHtml).toContain('data-state="disabled"');
    expect(disabledHtml).toContain("启用技能");

    const installableHtml = ReactDOMServer.renderToStaticMarkup(
      <DelegationSkillControl
        agent={codexAgent}
        skill={undefined}
        onToggle={() => undefined}
        onInstall={() => undefined}
        pending={false}
      />,
    );
    expect(installableHtml).toContain('data-state="installable"');
    expect(installableHtml).toContain("安装并启用");

    const missingHtml = ReactDOMServer.renderToStaticMarkup(
      <DelegationSkillControl
        agent={codexAgent}
        skill={undefined}
        onToggle={() => undefined}
        pending={false}
      />,
    );
    expect(missingHtml).toContain('data-state="missing"');
    expect(missingHtml).toContain('role="status"');
    expect(missingHtml).toContain("技能缺失");
    expect(missingHtml).not.toContain("<button");
  });
});

describe("CodingAgentToolbar", () => {
  it("渲染刷新检测与复制诊断信息两个等规格顶部操作按钮", () => {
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

describe("formatCompactVersion 与 sortCodingAgents", () => {
  it("从常见 CLI 版本行提取短版本号并忽略中文错误文本", () => {
    expect(formatCompactVersion("codex-cli 0.145.0")).toBe("v0.145.0");
    expect(formatCompactVersion("2.1.48 (Claude Code)")).toBe("v2.1.48");
    expect(formatCompactVersion("2026.05.01-8ab1234")).toBe("2026.05.01-8ab1234");
    expect(formatCompactVersion("版本命令退出码 exit status: 1")).toBeNull();
  });

  it("按已安装已登录 -> 已安装未知 -> 已安装未登录/过期 -> 未安装排序并保留桶内原序", () => {
    const sorted = sortCodingAgents(DEMO_CODING_AGENTS);
    expect(sorted).toHaveLength(15);
    expect(sorted.map((a) => a.id)).toEqual([
      // Installed & logged_in (5, registry order)
      "dsh",
      "codex",
      "antigravity",
      "claude-code",
      "pi",
      // Installed & unknown (1)
      "opencode",
      // Installed & not_logged_in / expired (2, registry order)
      "gemini-cli",
      "cursor-agent",
      // Uninstalled (7, registry order)
      "zcode",
      "qwen-code",
      "kimi-code",
      "qoder",
      "codebuddy",
      "traecli",
      "mcode",
    ]);
  });
});

describe("15 款内置编程 Agent 委派技能中文译名", () => {
  it("在 skillTranslations 中为全部 15 款委派技能提供中文展示名与描述", () => {
    for (const item of DEMO_CODING_AGENTS) {
      const tr = skillTranslations[item.skillName];
      expect(tr, `missing skillTranslations[${item.skillName}]`).toBeDefined();
      expect(/[\u4e00-\u9fff]/.test(tr.displayName)).toBe(true);
      expect(/[\u4e00-\u9fff]/.test(tr.description)).toBe(true);
    }
  });
});

const baseAgents: CodingAgentStatus[] = [
  { ...codexAgent, id: "dsh", label: "DeepSeek Harness (DSH)", brandId: "deepseek", skillName: "dsh" },
  codexAgent,
  {
    ...codexAgent,
    id: "antigravity",
    label: "Antigravity CLI (AGY)",
    brandId: "antigravity",
    description: "Google Antigravity 命令行编程 Agent",
    skillName: "antigravity-cli",
  },
  { ...codexAgent, id: "claude-code", label: "Claude Code", brandId: "claude", skillName: "claude-code" },
];
let activeProfile = "work";
let detectedAgents: CodingAgentStatus[] = baseAgents;
const agyIdentifier = "official/autonomous-ai-agents/antigravity-cli";

function renderAgents() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = () => (
    <QueryClientProvider client={client}>
      <CodingAgentsRoute />
    </QueryClientProvider>
  );
  const result = render(view());
  return { ...result, refresh: () => result.rerender(view()) };
}

describe("CodingAgentsRoute", () => {
  it("检测结果为空时不显示全部就绪或 0/0", async () => {
    detectedAgents = [];
    api.fetchJSON.mockResolvedValue([]);
    const { container } = renderAgents();
    expect(await screen.findByText("未检测到编程 Agent")).toBeTruthy();
    expect(container.textContent).not.toMatch(/0\/0|全部编程 Agent 已就绪/);
  });

  it("支持全量 15 款卡片、品牌透明矢量图标、分段筛选与可折叠详情抽屉", async () => {
    detectedAgents = [...DEMO_CODING_AGENTS];
    api.fetchJSON.mockImplementation(async (url: string) =>
      url.includes("/official")
        ? { skills: DEMO_CODING_AGENTS.map((a) => ({ name: a.skillName, identifier: `official/autonomous-ai-agents/${a.skillName}`, offline_available: true })) }
        : DEMO_CODING_AGENTS.slice(0, 5).map((a) => skill({ name: a.skillName })),
    );

    const { container } = renderAgents();
    expect(container.querySelectorAll("[data-coding-agent-card]")).toHaveLength(15);
    expect(container.querySelectorAll("[data-coding-agent-brand]")).toHaveLength(15);
    expect(container.textContent).not.toContain("DSH、Codex、Antigravity CLI (AGY)、Claude Code");

    // 默认所有详情抽屉均收起
    expect(container.querySelectorAll("[data-coding-agent-drawer]")).toHaveLength(0);

    // 展开第一张卡（DSH）的详情抽屉
    fireEvent.click(screen.getByRole("button", { name: "展开 DeepSeek Harness (DSH) 详情" }));
    expect(container.querySelectorAll("[data-coding-agent-drawer]")).toHaveLength(1);
    expect(screen.getByText("/Users/demo/.local/bin/dsh")).toBeTruthy();
    expect(screen.getByText("/Users/demo/.dsh")).toBeTruthy();

    // 分段筛选：已安装 (8) / 未安装 (7) / 全部 (15)
    fireEvent.click(screen.getByRole("radio", { name: /已安装/ }));
    expect(container.querySelectorAll("[data-coding-agent-card]")).toHaveLength(8);
    fireEvent.click(screen.getByRole("radio", { name: /未安装/ }));
    expect(container.querySelectorAll("[data-coding-agent-card]")).toHaveLength(7);
    // Z Code 显示官网链接提示，不误标为社区 npm 包
    expect(container.textContent).toContain("https://zcode.z.ai（官网下载）");
    expect(container.textContent).not.toContain("zcode-app-cli");
    fireEvent.click(screen.getByRole("radio", { name: /全部/ }));
    expect(container.querySelectorAll("[data-coding-agent-card]")).toHaveLength(15);
  });

  it("切换档案清除官方技能启用错误，切回时不再显示旧错误", async () => {
    api.fetchJSON.mockImplementation(async (url: string) =>
      url.includes("/official")
        ? { skills: [{ name: "antigravity-cli", identifier: agyIdentifier, offline_available: true }] }
        : baseAgents.filter((item) => item.id !== "antigravity").map((item) => skill({ name: item.skillName })),
    );
    api.postJSON.mockRejectedValueOnce(new Error("HTTP 409: conflict"));
    const { refresh } = renderAgents();
    fireEvent.click(await screen.findByRole("button", { name: "安装并启用" }));
    expect((await screen.findByRole("alert")).textContent).toContain("冲突");
    for (const profile of ["personal", "work"]) {
      activeProfile = profile;
      refresh();
      expect(await screen.findByRole("button", { name: "安装并启用" })).toBeTruthy();
      expect(screen.queryByRole("alert")).toBeNull();
    }
  });

  it.each([
    ["antigravity-cli", "official/agy"],
    ["AGY", agyIdentifier],
  ])("按技能名或 identifier 识别 %s，一键安装并启用后刷新当前档案", async (name, identifier) => {
    let installed = false;
    api.fetchJSON.mockImplementation(async (url: string) => {
      if (url.includes("/official")) {
        return { skills: [{ name, identifier, offline_available: true, installed }] };
      }
      return baseAgents
        .filter((item) => installed || item.id !== "antigravity")
        .map((item) => skill({ name: item.skillName }));
    });
    api.postJSON.mockImplementation(async () => {
      installed = true;
      return { ok: true, name: "antigravity-cli", identifier };
    });
    renderAgents();
    expect(await screen.findByText("3/4 已就绪")).toBeTruthy();
    const agy = within(await screen.findByRole("group", { name: "Antigravity CLI (AGY) 委派技能" }));
    fireEvent.click(agy.getByRole("button", { name: "安装并启用" }));
    expect(await agy.findByRole("button", { name: "已启用" })).toBeTruthy();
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
      baseAgents.map((item) =>
        skill({ name: item.skillName, enabled: item.id !== "antigravity" || enabled }),
      ),
    );
    api.putJSON.mockImplementation(async () => {
      enabled = true;
      return { ok: true };
    });
    renderAgents();
    const agy = within(await screen.findByRole("group", { name: "Antigravity CLI (AGY) 委派技能" }));
    fireEvent.click(agy.getByRole("button", { name: "启用技能" }));
    expect(await agy.findByRole("button", { name: "已启用" })).toBeTruthy();
    expect(api.putJSON).toHaveBeenCalledTimes(1);
    expect(api.postJSON).not.toHaveBeenCalled();
  });

  it("官方技能启用失败后显示错误并允许重试", async () => {
    let installed = false;
    api.fetchJSON.mockImplementation(async (url: string) => {
      if (url.includes("/official")) {
        return { skills: [{ name: "antigravity-cli", identifier: agyIdentifier, offline_available: true }] };
      }
      return baseAgents
        .filter((item) => installed || item.id !== "antigravity")
        .map((item) => skill({ name: item.skillName }));
    });
    api.postJSON
      .mockRejectedValueOnce(new Error("HTTP 409: conflict"))
      .mockImplementationOnce(async () => {
        installed = true;
        return { ok: true, name: "antigravity-cli", identifier: agyIdentifier };
      });
    renderAgents();
    const agy = within(await screen.findByRole("group", { name: "Antigravity CLI (AGY) 委派技能" }));
    fireEvent.click(agy.getByRole("button", { name: "安装并启用" }));
    expect((await screen.findByRole("alert")).textContent).toContain("冲突");
    fireEvent.click(agy.getByRole("button", { name: "安装并启用" }));
    expect(await agy.findByRole("button", { name: "已启用" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(api.postJSON).toHaveBeenCalledTimes(2);
  });
});
