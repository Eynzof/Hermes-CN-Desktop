import type { SkillInfo } from "@hermes/protocol";
import { currentCoreConnectionKey } from "@/lib/skill-save-guard";

export interface ParkedSkillDraft {
  profile: string;
  skill: SkillInfo;
  baseline: string;
  draft: string;
  capturedPath: string;
  updatedAt: number;
}

const parkedDrafts = new Map<string, ParkedSkillDraft>();

function draftKey(profile: string, skillName: string): string {
  return `${currentCoreConnectionKey()}::${profile}::${skillName}`;
}

export function getParkedSkillDraft(
  profile: string,
  skillName: string,
): ParkedSkillDraft | null {
  return parkedDrafts.get(draftKey(profile, skillName)) ?? null;
}

export function getLatestParkedDraftForProfile(profile: string): ParkedSkillDraft | null {
  const prefix = `${currentCoreConnectionKey()}::${profile}::`;
  let latest: ParkedSkillDraft | null = null;
  for (const [key, entry] of parkedDrafts.entries()) {
    if (!key.startsWith(prefix)) continue;
    if (!latest || entry.updatedAt > latest.updatedAt) {
      latest = entry;
    }
  }
  return latest;
}

export function setParkedSkillDraft(entry: Omit<ParkedSkillDraft, "updatedAt">): void {
  parkedDrafts.set(draftKey(entry.profile, entry.skill.name), {
    ...entry,
    updatedAt: Date.now(),
  });
}

export function clearParkedSkillDraft(profile: string, skillName: string): void {
  parkedDrafts.delete(draftKey(profile, skillName));
}

export function __resetParkedSkillDraftsForTests(): void {
  parkedDrafts.clear();
}
