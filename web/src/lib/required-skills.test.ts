import { describe, expect, it } from "vitest";
import { SkillInfo } from "@hermes/protocol";
import {
  REQUIRED_CORE_SKILLS,
  isRequiredCoreSkill,
  requiredSkillLockReason,
} from "./required-skills";
import { resolveSkillCategory, translateCategory, translateSkill } from "./skill-translations";

describe("required core skills", () => {
  it("locks all three system core skills via frontend fallback even on older Core", () => {
    expect([...REQUIRED_CORE_SKILLS].sort()).toEqual([
      "artifacts",
      "hermes-agent",
      "hermes-agent-skill-authoring",
    ]);

    for (const name of REQUIRED_CORE_SKILLS) {
      expect(isRequiredCoreSkill({ name })).toBe(true);
      expect(isRequiredCoreSkill({ name, required: false }, [])).toBe(true);
    }
    expect(isRequiredCoreSkill({ name: "maps" })).toBe(false);
    expect(isRequiredCoreSkill({ name: "custom-required", required: true })).toBe(true);
    expect(isRequiredCoreSkill({ name: "backend-essential" }, ["backend-essential"])).toBe(true);
  });

  it("provides specific Chinese lock reasons for each required core skill", () => {
    expect(requiredSkillLockReason("artifacts")).toContain("产物库");
    expect(requiredSkillLockReason("hermes-agent")).toContain("自身配置");
    expect(requiredSkillLockReason("hermes-agent-skill-authoring")).toContain("新技能");
  });

  it("parses optional required field in SkillInfo schema", () => {
    const withRequired = SkillInfo.parse({
      name: "artifacts",
      description: "Publish artifacts",
      category: null,
      enabled: true,
      required: true,
    });
    expect(withRequired.required).toBe(true);

    const legacy = SkillInfo.parse({
      name: "maps",
      description: "Maps",
      category: "productivity",
      enabled: false,
    });
    expect(legacy.required).toBeUndefined();
  });

  it("translates artifacts and assigns it to productivity instead of other", () => {
    const tr = translateSkill("artifacts", "Publish and version HTML pages");
    expect(tr.displayName).toBe("产物库发布规范");
    expect(tr.description).toContain("产物库");

    expect(resolveSkillCategory("artifacts", null)).toBe("productivity");
    expect(resolveSkillCategory("artifacts", "other")).toBe("productivity");
    expect(translateCategory(resolveSkillCategory("artifacts", null))).toBe("效率工具");
    expect(resolveSkillCategory("maps", "productivity")).toBe("productivity");
    expect(resolveSkillCategory("unknown-skill", null)).toBe("other");
  });
});
