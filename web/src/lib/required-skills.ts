import type { SkillInfo } from "@hermes/protocol";

/**
 * 系统核心必选技能前端兜底集合。
 * 即使连接的内核尚未升级（未返回 `required: true` 或 `essential` 仅含 `hermes-agent`），
 * 桌面端仍会强制锁定这 3 个底座技能，防止误关。
 */
export const REQUIRED_CORE_SKILLS: ReadonlySet<string> = new Set([
  "artifacts",
  "hermes-agent",
  "hermes-agent-skill-authoring",
]);

const REQUIRED_SKILL_REASONS: Readonly<Record<string, string>> = {
  artifacts: "系统必选：影响产物库发布与版本管理，不可关闭。",
  "hermes-agent": "系统必选：影响 Agent 自身配置与问题诊断，不可关闭。",
  "hermes-agent-skill-authoring": "系统必选：影响编写与维护新技能，不可关闭。",
};

const DEFAULT_REQUIRED_REASON = "系统必选：Hermes 核心底座运行依赖，不可关闭。";

export function isRequiredCoreSkill(
  skill: Pick<SkillInfo, "name" | "required">,
  essential?: ReadonlySet<string> | readonly string[] | null,
): boolean {
  if (skill.required) return true;
  if (REQUIRED_CORE_SKILLS.has(skill.name)) return true;
  if (!essential) return false;
  return "has" in essential
    ? essential.has(skill.name)
    : essential.includes(skill.name);
}

export function requiredSkillLockReason(name: string): string {
  return REQUIRED_SKILL_REASONS[name] ?? DEFAULT_REQUIRED_REASON;
}
