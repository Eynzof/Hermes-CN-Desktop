import { describe, expect, it } from "vitest";
import {
  categoryTranslations,
  resolveSkillCategory,
  skillTranslations,
  translateCategory,
  translateSkill,
} from "./skill-translations";

const CURATED_FIRST_PARTY_SKILLS = [
  "evidence-gate",
  "lesson-capture",
  "consolidate-memory",
  "explain-usage",
  "fewer-permission-prompts",
  "app-scripting",
  "code-map",
] as const;

const CURATED_EXTERNAL_SKILLS = [
  "vercel-react-best-practices",
  "shadcn",
  "playwright-best-practices",
  "webapp-testing",
  "supabase-postgres-best-practices",
  "mysql",
  "redis-core",
  "fastapi",
  "architecture",
  "system-design",
  "ci-cd-and-automation",
  "git-commit",
  "gh-fix-ci",
  "handoff",
  "writing-for-agents",
  "resolving-merge-conflicts",
  "domain-modeling",
  "codebase-design",
  "wizard",
] as const;

describe("curated skill translations", () => {
  it("provides Chinese displayName, description, and non-other category fallback for all 26 curated skills", () => {
    for (const name of [...CURATED_FIRST_PARTY_SKILLS, ...CURATED_EXTERNAL_SKILLS]) {
      expect(skillTranslations[name], `missing translation for ${name}`).toBeDefined();
      const translated = translateSkill(name, "fallback");
      expect(translated.displayName).not.toBe(name);
      expect(/[\u4e00-\u9fff]/.test(translated.displayName)).toBe(true);
      expect(/[\u4e00-\u9fff]/.test(translated.description)).toBe(true);

      const category = resolveSkillCategory(name, null);
      expect(category, `missing fallback category for ${name}`).not.toBe("other");
      expect(categoryTranslations[category], `missing category translation for ${category}`).toBeDefined();
      expect(translateCategory(category)).toBe(categoryTranslations[category]);
    }
  });

  it("translates curated and databases categories", () => {
    expect(translateCategory("curated")).toBe("精选技能");
    expect(translateCategory("databases")).toBe("数据库");
  });
});
