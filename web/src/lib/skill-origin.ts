import type { SkillInfo } from "@hermes/protocol";
import { isRequiredCoreSkill } from "@/lib/required-skills";

export type SkillOrigin = "builtin" | "user" | "external";

/**
 * Current Core reports provenance; origin is kept only for compatibility with
 * older runtimes. Prefer the canonical field so skills are classified by the
 * Core the desktop is actually connected to.
 */
export function resolveSkillOrigin(skill: SkillInfo): SkillOrigin {
  if (skill.provenance === "bundled") return "builtin";
  if (skill.provenance === "agent") return "user";
  if (skill.provenance === "hub" || skill.provenance === "external") return "external";
  return skill.origin ?? (skill.name.startsWith("user/") ? "user" : "builtin");
}

export function isUserSkill(skill: SkillInfo): boolean {
  return resolveSkillOrigin(skill) !== "builtin";
}

/**
 * Core P-215 (`DELETE /api/skills`) allows deleting ONLY removable local user/agent
 * or hub-installed skills. Bundled, required, external-dir, locked, and pinned skills
 * are refused by Core and must never expose a delete button in the UI.
 */
export function isSkillDeletable(
  skill: SkillInfo,
  essential?: ReadonlySet<string>,
): boolean {
  if (isRequiredCoreSkill(skill, essential)) return false;
  if (skill.locked || skill.pinned) return false;
  if (skill.provenance) {
    return skill.provenance === "agent" || skill.provenance === "hub";
  }
  return resolveSkillOrigin(skill) === "user";
}

export function skillDirectory(path: string): string {
  const normalized = path.replace(/[\\/]+$/, "");
  const separator = Math.max(normalized.lastIndexOf("/"), normalized.lastIndexOf("\\"));
  return separator > 0 ? normalized.slice(0, separator) : normalized;
}
