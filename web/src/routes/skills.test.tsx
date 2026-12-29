import ReactDOMServer from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import type { BundledSkillsStatus, SkillInfo } from "@hermes/protocol";
import { ConfirmProvider } from "@/lib/use-confirm";

const mockSkillsState: {
  skills: SkillInfo[];
  bundled: BundledSkillsStatus | null;
} = {
  skills: [],
  bundled: null,
};

const mockToggleMutate = vi.fn();
const mockSwitchBundledMutate = vi.fn();

vi.mock("@/hooks/use-skills", () => ({
  useSkills: () => ({
    data: mockSkillsState.skills,
    error: null,
    isError: false,
    isFetching: false,
    isLoading: false,
    refetch: vi.fn(),
  }),
  useToggleSkill: () => ({ mutate: mockToggleMutate, isPending: false }),
  useLockSkill: () => ({ mutateAsync: vi.fn(), isPending: false, reset: vi.fn() }),
  useUpdateSkillContent: () => ({ mutateAsync: vi.fn(), isPending: false, reset: vi.fn() }),
  useBundledSkills: () => ({ data: mockSkillsState.bundled }),
  useSwitchBundledSkills: () => ({ mutate: mockSwitchBundledMutate, isPending: false, error: null }),
  useCopyBuiltinSkill: () => ({
    error: null,
    isError: false,
    isPending: false,
    mutateAsync: vi.fn(),
    reset: vi.fn(),
  }),
  useDeleteSkill: () => ({ mutateAsync: vi.fn(), isPending: false }),
  fetchSkillsFresh: vi.fn(async () => mockSkillsState.skills),
  fetchSkillContentFresh: vi.fn(async () => ({ name: "", content: "", path: "" })),
  useOfficialOfflineSkills: () => ({
    data: { supported: true, skills: [] },
    isLoading: false,
    isFetching: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  }),
  useInstallOfficialSkill: () => ({ mutateAsync: vi.fn() }),
  useSkillMarkdown: () => ({ data: null, isLoading: false }),
}));

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
  useManagementProfile: () => null,
  useProfiles: () => ({ data: [] }),
  useSetManagementProfile: () => vi.fn(),
}));

import {
  CategorySwitch,
  childPath,
  resolveSkillsManagementScope,
  SkillsRoute,
  suggestedSkillCopyName,
} from "./skills";

describe("SkillsRoute tabs", () => {
  it("places statistics between Skill market and My Skills", () => {
    mockSkillsState.skills = [];
    mockSkillsState.bundled = null;
    const html = ReactDOMServer.renderToStaticMarkup(
      <MemoryRouter><ConfirmProvider><SkillsRoute /></ConfirmProvider></MemoryRouter>,
    );

    const official = html.indexOf("官方技能库");
    const market = html.indexOf("技能市场");
    const stats = html.indexOf(">统计<");
    const mine = html.indexOf("我的技能");
    expect(official).toBeGreaterThan(-1);
    expect(html).not.toContain("官方技能库（离线）");
    expect(market).toBeGreaterThan(official);
    expect(stats).toBeGreaterThan(market);
    expect(mine).toBeGreaterThan(stats);
    expect(html).toContain('role="tablist" aria-label="技能页面"');
    expect(html.match(/role="tab"/g)).toHaveLength(5);
    expect(html.match(/aria-selected="true"/g)).toHaveLength(1);
  });

  it("deep-links to ?tab=official|market|stats|user directly from URL", () => {
    mockSkillsState.skills = [];
    mockSkillsState.bundled = null;
    const officialHtml = ReactDOMServer.renderToStaticMarkup(
      <MemoryRouter initialEntries={["/skills?tab=official"]}>
        <ConfirmProvider><SkillsRoute /></ConfirmProvider>
      </MemoryRouter>,
    );
    expect(officialHtml).toContain('aria-label="官方技能库"');
    expect(officialHtml).not.toContain("Offline Official Skills");

    const marketHtml = ReactDOMServer.renderToStaticMarkup(
      <MemoryRouter initialEntries={["/skills?tab=market"]}>
        <ConfirmProvider><SkillsRoute /></ConfirmProvider>
      </MemoryRouter>,
    );
    expect(marketHtml).toContain("去哪找好用的技能？");
    expect(marketHtml).not.toContain("Skill Market");
  });

  it("locks the 3 required core skills, translates artifacts into productivity, and skips them on bulk disable", () => {
    // Simulate an older Core: no `required` field, `essential` only has `hermes-agent`,
    // `artifacts` has `category: null` and even stale `enabled: false`.
    mockSkillsState.skills = [
      { name: "artifacts", description: "Publish artifacts", category: null, enabled: false, provenance: "bundled" },
      { name: "maps", description: "Maps", category: "productivity", enabled: true, provenance: "bundled" },
      { name: "hermes-agent", description: "Self guide", category: "autonomous-ai-agents", enabled: true, provenance: "bundled" },
      { name: "codex", description: "Codex", category: "autonomous-ai-agents", enabled: true, provenance: "bundled" },
      { name: "hermes-agent-skill-authoring", description: "Skill authoring", category: "software-development", enabled: true, provenance: "bundled" },
    ];
    mockSkillsState.bundled = {
      off: false,
      total: 5,
      enabled: 5,
      restore_disabled: [],
      essential: ["hermes-agent"],
    };

    const html = ReactDOMServer.renderToStaticMarkup(
      <MemoryRouter><ConfirmProvider><SkillsRoute /></ConfirmProvider></MemoryRouter>,
    );

    expect(html).toContain("产物库发布规范");
    expect(html).toContain("效率工具");
    expect(html).not.toContain(">其他<");
    expect(html).toContain("系统必选");
    expect(html).toContain("影响产物库发布与版本管理");
    expect(html).toContain("影响 Agent 自身配置与问题诊断");
    expect(html).toContain("影响编写与维护新技能");
    expect(html).toContain('data-on="true" data-locked="true" disabled=""');
    expect(html).toContain("自动跳过 3 个系统必选");
    expect(html).toContain("关闭「效率工具」组内 1 个可停用技能（自动跳过 1 个系统必选）");
  });
});

describe("CategorySwitch", () => {
  it("renders skip notice in title/aria-label when category has locked required skills", () => {
    const onSwitch = vi.fn();
    const html = ReactDOMServer.renderToStaticMarkup(
      <CategorySwitch
        label="效率工具"
        skills={[{ name: "maps", description: "Maps", category: "productivity", enabled: true }]}
        lockedCount={1}
        pending={false}
        onSwitch={onSwitch}
      />,
    );
    expect(html).toContain("整组关闭");
    expect(html).toContain("自动跳过 1 个系统必选");
  });

  it("renders nothing when all skills in the category are required", () => {
    const html = ReactDOMServer.renderToStaticMarkup(
      <CategorySwitch
        label="软件开发"
        skills={[]}
        lockedCount={1}
        pending={false}
        onSwitch={vi.fn()}
      />,
    );
    expect(html).toBe("");
  });
});

describe("My Skills actions", () => {
  it("resolves the selected profile's real skills directory", () => {
    expect(childPath("C:\\Users\\mason\\.hermes\\profiles\\reviewer\\", "skills"))
      .toBe("C:\\Users\\mason\\.hermes\\profiles\\reviewer\\skills");
    expect(childPath("/home/mason/.hermes/", "skills"))
      .toBe("/home/mason/.hermes/skills");
  });

  it("suggests a valid unique copy name within the Core limit", () => {
    expect(suggestedSkillCopyName("github-auth", ["github-auth-custom"]))
      .toBe("github-auth-custom-2");
    expect(suggestedSkillCopyName("a".repeat(64), []))
      .toMatch(/^[a-z0-9][a-z0-9._-]{0,63}$/);
  });
});

describe("Skills management scope", () => {
  it("falls back after the managed Profile disappears from a loaded list", () => {
    expect(resolveSkillsManagementScope("deleted", "default", ["default"], true)).toBeNull();
  });

  it("keeps a valid scope and does not reject it while Profiles are loading", () => {
    expect(resolveSkillsManagementScope("reviewer", "default", ["default", "reviewer"], true))
      .toBe("reviewer");
    expect(resolveSkillsManagementScope("reviewer", "default", [], false)).toBe("reviewer");
  });
});
