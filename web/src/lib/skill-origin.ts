import type { SkillInfo } from "@hermes/protocol";
import { isRequiredCoreSkill } from "@/lib/required-skills";

export type SkillOrigin = "builtin" | "user" | "external";

export interface SkillDeleteSnapshot {
  name: string;
  source_path?: string;
  skill_file?: string;
  provenance?: SkillInfo["provenance"];
  description: string;
  locked?: boolean;
  pinned?: boolean;
  required?: boolean;
}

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

export function normalizedSkillDirPath(path: string | null | undefined): string | null {
  if (!path) return null;
  const posix = path.replace(/\\/g, "/").replace(/\/+$/, "");
  if (!posix) return null;
  return posix.replace(/\/SKILL\.md$/i, "");
}

function sameSkillDir(a: string, b: string): boolean {
  const isWindows = /^[a-zA-Z]:\//.test(a) || /^[a-zA-Z]:\//.test(b);
  return isWindows ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/**
 * Verifies that the list item's path (`skill_file` / `source_path`), Core's
 * resolved `GET /api/skills/content` `path`, and (if editing) the path captured
 * when opening the editor all point to the exact same skill directory.
 *
 * Prevents Core `_find_skill(name)` directory-name-first lookup from mutating
 * or locking a shadowed external directory when a local skill declares that name.
 */
export function detectSkillPathConflict(
  skill: Pick<SkillInfo, "skill_file" | "source_path">,
  contentPath?: string | null,
  capturedPath?: string | null,
): string | null {
  const expectedDir = normalizedSkillDirPath(skill.skill_file || skill.source_path);
  const actualDir = normalizedSkillDirPath(contentPath);
  const capturedDir = normalizedSkillDirPath(capturedPath);

  if (expectedDir && actualDir && !sameSkillDir(expectedDir, actualDir)) {
    return `目标技能路径不一致：列表指向「${expectedDir}」，但内核实际解析到「${actualDir}」。为避免误改其他目录，已拦截操作并刷新列表。`;
  }
  if (capturedDir && actualDir && !sameSkillDir(capturedDir, actualDir)) {
    return `目标技能路径不一致：打开时指向「${capturedDir}」，当前内核解析到「${actualDir}」。为避免误改其他目录，已拦截操作并刷新列表。`;
  }
  if (capturedDir && expectedDir && !sameSkillDir(capturedDir, expectedDir)) {
    return `目标技能路径不一致：打开时指向「${capturedDir}」，最新列表指向「${expectedDir}」。为避免误改其他目录，已拦截操作并刷新列表。`;
  }
  return null;
}

// Union of JS String.prototype.trim() and Python str.strip() whitespace:
// Python additionally strips U+001C..U+001F (FS/GS/RS/US) and U+0085 (NEL),
// while JS also strips U+FEFF (BOM) and Unicode White_Space.
const BOUNDARY_WHITESPACE_RE =
  /^[\s\u001c-\u001f\u0085\ufeff\p{White_Space}]|[\s\u001c-\u001f\u0085\ufeff\p{White_Space}]$/u;

export function hasBoundaryWhitespace(name: string): boolean {
  return name.length === 0 || BOUNDARY_WHITESPACE_RE.test(name);
}

/**
 * Core `DELETE /api/skills` treats any name containing `/` as an exact relative
 * directory path under `<profile>/skills/`. Standalone YAML names that include `/`
 * (e.g. `name: user/legacy` inside `skills/custom/pretty/SKILL.md`) do not match
 * their directory path and would either 404 or target a different directory.
 */
export function slashSkillNameMatchesSourcePath(
  name: string,
  sourcePath?: string | null,
  skillFile?: string | null,
): boolean {
  if (!name.includes("/")) return true;
  const segments = name.split("/");
  if (segments.some((seg) => !seg || seg === "." || seg === "..")) return false;
  const dirPath = normalizedSkillDirPath(sourcePath || skillFile);
  if (!dirPath) return false;
  if (dirPath.includes("/skills/")) {
    return dirPath.endsWith(`/skills/${name}`);
  }
  return dirPath === name || dirPath.endsWith(`/${name}`);
}

/**
 * Returns a localized Chinese explanation when a skill must NOT be deleted from
 * the UI, or `null` when deletion is safe to offer.
 */
export function skillDeleteBlockReason(
  skill: SkillInfo,
  essential?: ReadonlySet<string>,
): string | null {
  if (isRequiredCoreSkill(skill, essential)) {
    return "系统必选技能，不能删除。";
  }
  if (skill.provenance === "bundled" || (!skill.provenance && resolveSkillOrigin(skill) === "builtin")) {
    return "内置只读技能，不能删除，仅支持启用或停用。";
  }
  if (skill.provenance === "external" || (!skill.provenance && resolveSkillOrigin(skill) === "external")) {
    return "来自外部目录的技能，不能在界面删除。";
  }
  if (skill.locked) {
    return "该技能已锁定，解锁后才可删除。";
  }
  if (skill.pinned) {
    return "该技能已固定，取消固定后才可删除。";
  }
  if (hasBoundaryWhitespace(skill.name)) {
    return "技能名称包含首尾空格，为避免误删同名技能，暂不支持在界面删除，请前往技能目录手动处理。";
  }
  if (skill.name.includes("/") && !slashSkillNameMatchesSourcePath(skill.name, skill.source_path, skill.skill_file)) {
    return `技能名称「${skill.name}」包含斜杠但与实际目录路径不一致，暂不支持在界面删除，请前往技能目录手动处理。`;
  }
  if (skill.provenance) {
    return skill.provenance === "agent" || skill.provenance === "hub"
      ? null
      : "当前技能来源不支持在界面删除。";
  }
  return resolveSkillOrigin(skill) === "user" ? null : "当前技能来源不支持在界面删除。";
}

/**
 * Core P-215 (`DELETE /api/skills`) allows deleting ONLY removable local user/agent
 * or hub-installed skills. Bundled, required, external-dir, locked, pinned,
 * whitespace-padded, and mismatched-slash-path skills must never expose a delete button.
 */
export function isSkillDeletable(
  skill: SkillInfo,
  essential?: ReadonlySet<string>,
): boolean {
  return skillDeleteBlockReason(skill, essential) === null;
}

/**
 * Returns a localized Chinese reason when a skill must NOT open the in-page
 * SKILL.md editor, or `null` when editing via `PUT /api/skills/content` is allowed.
 *
 * Aligns with Desktop read-only built-in policy and Core `_edit_skill` semantics:
 * - Built-in (`bundled`) and required core skills stay read-only (guide user to copy).
 * - User (`agent`), Hub (`hub`), and mounted external-dir (`external`) skills remain editable.
 * - `locked` ONLY blocks autonomous agent/curator edits; manual user edits stay allowed.
 */
export function skillEditBlockReason(
  skill: SkillInfo,
  essential?: ReadonlySet<string>,
): string | null {
  if (isRequiredCoreSkill(skill, essential)) {
    return "系统必选技能为只读，不能直接编辑；如需改写请复制一份到“我的技能”。";
  }
  if (resolveSkillOrigin(skill) === "builtin") {
    return "内置只读技能不支持直接编辑，请复制一份到“我的技能”后再修改。";
  }
  return null;
}

export function isSkillEditable(
  skill: SkillInfo,
  essential?: ReadonlySet<string>,
): boolean {
  return skillEditBlockReason(skill, essential) === null;
}

/**
 * Core `PUT /api/skills/lock` (`skill_usage.set_locked`) is not curation-gated:
 * hand-written, hub, external, and bundled skills with a non-empty name can all be locked
 * against autonomous agent edits.
 */
export function isSkillLockable(skill: SkillInfo): boolean {
  return skill.name.trim().length > 0;
}

export function createSkillDeleteSnapshot(skill: SkillInfo): SkillDeleteSnapshot {
  return {
    name: skill.name,
    source_path: skill.source_path,
    skill_file: skill.skill_file,
    provenance: skill.provenance,
    description: skill.description,
    locked: skill.locked,
    pinned: skill.pinned,
    required: skill.required,
  };
}

export function matchesSkillDeleteSnapshot(
  snapshot: SkillDeleteSnapshot,
  freshList: readonly SkillInfo[],
  essential?: ReadonlySet<string>,
): boolean {
  const matches = freshList.filter((entry) => entry.name === snapshot.name);
  if (matches.length !== 1) return false;
  const fresh = matches[0]!;
  if (!isSkillDeletable(fresh, essential)) return false;
  if (fresh.provenance !== snapshot.provenance) return false;
  if (fresh.description !== snapshot.description) return false;
  const snapDir = normalizedSkillDirPath(snapshot.source_path || snapshot.skill_file);
  const freshDir = normalizedSkillDirPath(fresh.source_path || fresh.skill_file);
  return snapDir === freshDir;
}

export function skillDirectory(path: string): string {
  const normalized = path.replace(/[\\/]+$/, "");
  const separator = Math.max(normalized.lastIndexOf("/"), normalized.lastIndexOf("\\"));
  return separator > 0 ? normalized.slice(0, separator) : normalized;
}
