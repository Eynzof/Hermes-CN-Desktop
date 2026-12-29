import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  categoryTranslations,
  resolveSkillCategory,
  skillTranslations,
  translateCategory,
  translateSkill,
} from "./skill-translations";

interface ManifestSkillEntry {
  name: string;
  category: string;
}

const here = dirname(fileURLToPath(import.meta.url));
const manifestPath = resolve(here, "../../../curated-skills/manifest.json");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
  skills: ManifestSkillEntry[];
};

describe("curated skill translations", () => {
  it("provides Chinese displayName, description, and exact manifest category fallback for all curated skills", () => {
    expect(manifest.skills.length).toBe(26);

    for (const skill of manifest.skills) {
      expect(skillTranslations[skill.name], `missing translation for ${skill.name}`).toBeDefined();
      const translated = translateSkill(skill.name, "fallback");
      expect(translated.displayName).not.toBe(skill.name);
      expect(/[\u4e00-\u9fff]/.test(translated.displayName)).toBe(true);
      expect(/[\u4e00-\u9fff]/.test(translated.description)).toBe(true);

      // When Core omits category (null or "other"), fallback must match manifest.json category verbatim
      expect(resolveSkillCategory(skill.name, null)).toBe(skill.category);
      expect(resolveSkillCategory(skill.name, "other")).toBe(skill.category);

      // When Core supplies an explicit category (e.g. isolated "curated" or semantic category), preserve it
      expect(resolveSkillCategory(skill.name, "curated")).toBe("curated");
      expect(resolveSkillCategory(skill.name, skill.category)).toBe(skill.category);

      expect(
        categoryTranslations[skill.category],
        `missing category translation for ${skill.category}`,
      ).toBeDefined();
      expect(translateCategory(skill.category)).toBe(categoryTranslations[skill.category]);
    }
  });

  it("translates curated and databases categories", () => {
    expect(translateCategory("curated")).toBe("精选技能");
    expect(translateCategory("databases")).toBe("数据库");
  });
});
