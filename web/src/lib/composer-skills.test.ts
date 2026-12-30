import { describe, expect, it } from "vitest";
import type { SkillInfo } from "@hermes/protocol";
import {
  buildSkillCommandText,
  extractBodyAfterLeadingSlashToken,
  filterComposerSkills,
  filterTopLevelSlashSkills,
  getLeadingSlashToken,
  getSkillNamespaceToken,
  isReservedSlashCommandToken,
  parseLeadingSlashCommand,
  replaceLeadingSlashToken,
  resolveComposerSkillCommand,
  slugifySkillName,
} from "./composer-skills";

function skill(overrides: Partial<SkillInfo>): SkillInfo {
  return {
    name: "demo",
    description: "Demo skill.",
    category: "other",
    enabled: true,
    ...overrides,
  };
}

describe("composer skill slash helpers", () => {
  it("detects only the leading slash token while the caret is inside it", () => {
    expect(getLeadingSlashToken("/", 1)).toMatchObject({ token: "/", query: "" });
    expect(getLeadingSlashToken("  /cod", 6)).toMatchObject({
      start: 2,
      end: 6,
      token: "/cod",
      query: "cod",
    });
    expect(getLeadingSlashToken("帮我 /cod", 7)).toBeNull();
    expect(getLeadingSlashToken("/cod 继续写任务", 6)).toBeNull();
  });

  it("replaces the current slash token and preserves the rest of the task", () => {
    const token = getLeadingSlashToken("/git 审查这个 PR", 4);
    expect(token).not.toBeNull();
    const result = replaceLeadingSlashToken(
      "/git 审查这个 PR",
      token!,
      "github-pr-workflow",
    );

    expect(result.text).toBe("/github-pr-workflow 审查这个 PR");
    expect(result.cursor).toBe("/github-pr-workflow ".length);
  });

  it("extracts the visible body after turning a slash command into a skill chip", () => {
    const token = getLeadingSlashToken("/cod 修复类型错误", 4);
    expect(token).not.toBeNull();

    expect(extractBodyAfterLeadingSlashToken("/cod 修复类型错误", token!)).toEqual({
      text: "修复类型错误",
      cursor: 0,
    });
    expect(buildSkillCommandText("codex", " 修复类型错误 ")).toBe("/skill codex 修复类型错误");
    expect(buildSkillCommandText("codex", "")).toBe("/skill codex");
  });

  it("detects the skill-name sub-token only inside the /skill <name> region", () => {
    // caret right after "/skill " → empty query, opens the full skill list
    expect(getSkillNamespaceToken("/skill ", 7)).toMatchObject({
      start: 0,
      end: 7,
      query: "",
    });
    // caret inside the name word → query is the name word so far
    expect(getSkillNamespaceToken("/skill cod", 10)).toMatchObject({
      start: 0,
      end: 10,
      token: "/skill cod",
      query: "cod",
    });
    // case-insensitive command word
    expect(getSkillNamespaceToken("/SKILL codex", 12)).toMatchObject({ query: "codex" });
    // caret moved into the body (past the name word) → no skill popover
    expect(getSkillNamespaceToken("/skill codex 修任务", 16)).toBeNull();
    // not the /skill namespace
    expect(getSkillNamespaceToken("/codex 修任务", 6)).toBeNull();
    // caret still inside the "/skill" command word → command mode, not skill mode
    expect(getSkillNamespaceToken("/skill", 4)).toBeNull();
  });

  it("filters enabled skills by command, translation and description", () => {
    const skills = [
      skill({
        name: "github-pr-workflow",
        description: "Pull request workflow.",
        category: "github",
      }),
      skill({
        name: "codex",
        description: "Delegate code changes.",
        category: "autonomous-ai-agents",
      }),
      skill({
        name: "disabled-skill",
        description: "Should not show.",
        enabled: false,
      }),
    ];

    expect(filterComposerSkills(skills, "github-pr").map((item) => item.skill.name)).toEqual([
      "github-pr-workflow",
    ]);
    expect(filterComposerSkills(skills, "代写").map((item) => item.skill.name)).toEqual([
      "codex",
    ]);
    expect(filterComposerSkills(skills, "").map((item) => item.skill.name)).toEqual([
      "github-pr-workflow",
      "codex",
    ]);
  });

  it("parses leading slash commands (still used by built-in /compress)", () => {
    expect(parseLeadingSlashCommand("/codex 修复类型错误")).toEqual({
      name: "codex",
      arg: "修复类型错误",
    });
    expect(parseLeadingSlashCommand("请用 /codex")).toBeNull();
  });

  it("resolves only known skills under the /skill namespace", () => {
    expect(resolveComposerSkillCommand("/skill CODEX 修复", ["codex"])).toEqual({
      name: "codex",
      arg: "修复",
    });
    expect(resolveComposerSkillCommand("/skill user/review 总结代码", ["user/review"])).toEqual({
      name: "user/review",
      arg: "总结代码",
    });
    expect(resolveComposerSkillCommand("/skill codex", ["codex"])).toEqual({
      name: "codex",
      arg: "",
    });
    expect(resolveComposerSkillCommand("/skill unknown 修复", ["codex"])).toBeNull();
    // bare /<name> is no longer a skill invocation
    expect(resolveComposerSkillCommand("/codex 修复", ["codex"])).toBeNull();
  });

  it("prioritizes user/hub skills on empty top-level `/` query and filters enabled skills on `/<query>` (#770)", () => {
    const skills = [
      skill({ name: "maps", provenance: "bundled", description: "Maps" }),
      skill({ name: "my-custom", provenance: "agent", description: "Custom skill" }),
      skill({ name: "hub-opt", provenance: "hub", description: "Official optional skill" }),
      skill({ name: "disabled-custom", provenance: "agent", enabled: false }),
    ];

    expect(filterTopLevelSlashSkills(skills, "").map((item) => item.skill.name)).toEqual([
      "my-custom",
      "hub-opt",
      "maps",
    ]);
    expect(filterTopLevelSlashSkills(skills, "custom").map((item) => item.skill.name)).toEqual([
      "my-custom",
    ]);
  });

  it("aligns slug normalization, built-in collision guards, and duplicate filtering with Core agent/skill_commands.py (P1-1)", () => {
    expect(slugifySkillName("dev_probe")).toBe("dev-probe");
    expect(slugifySkillName("review.me")).toBe("reviewme");
    expect(slugifySkillName("My Display")).toBe("my-display");
    expect(slugifySkillName("user/legacy")).toBe("userlegacy");
    expect(slugifySkillName("小说拆条")).toBe("小说拆条");

    expect(isReservedSlashCommandToken("queue")).toBe(true);
    expect(isReservedSlashCommandToken("q")).toBe(true);
    expect(isReservedSlashCommandToken("compress")).toBe(true);
    expect(isReservedSlashCommandToken("swarm")).toBe(true);
    expect(isReservedSlashCommandToken("sw")).toBe(true);
    expect(isReservedSlashCommandToken("zerg")).toBe(true);
    expect(isReservedSlashCommandToken("dev-probe")).toBe(false);

    // Offline fallback (no rawCatalog): normalizes slugs, excludes built-in collisions (queue),
    // excludes same-tier path duplicates (dup/one) and normalized slug collisions (foo_bar vs foo-bar).
    const offlineSkills = [
      skill({ name: "normal-cmd", provenance: "agent" }),
      skill({ name: "dev_probe", provenance: "agent" }),
      skill({ name: "review.me", provenance: "agent" }),
      skill({ name: "My Display", provenance: "agent" }),
      skill({ name: "queue", provenance: "agent" }),
      skill({ name: "dup/one", provenance: "agent", source_path: "/tmp/.hermes/skills/dup/one" }),
      skill({ name: "foo_bar", provenance: "agent" }),
      skill({ name: "foo-bar", provenance: "agent" }),
    ];

    const filtered = filterTopLevelSlashSkills(offlineSkills, "", 20);
    expect(filtered.map((c) => c.commandToken)).toEqual([
      "normal-cmd",
      "dev-probe",
      "reviewme",
      "my-display",
    ]);
    expect(filtered.map((c) => c.command)).toEqual([
      "/skill normal-cmd",
      "/skill dev-probe",
      "/skill reviewme",
      "/skill my-display",
    ]);

    // Never allow a Core built-in command token to slip through resolveComposerSkillCommand
    expect(resolveComposerSkillCommand("/skill queue run-check", ["queue", "normal-cmd"])).toBeNull();
    expect(resolveComposerSkillCommand("/skill My Display run-check", ["My Display"])).toBeNull();
    expect(resolveComposerSkillCommand("/skill my-display run-check", ["my-display"])).toEqual({
      name: "my-display",
      arg: "run-check",
    });
  });
});
