import type { QueryClient } from "@tanstack/react-query";
import {
  SkillSyncResponse,
  SkillsWithMetaResponse,
  type SeedProfileCuratedSkillsResult,
  type SkillInfo,
} from "@hermes/protocol";
import { formatOperationError } from "@/lib/error-normalizer";
import { httpErrorDetailOf, isHttpStatus } from "@/lib/http-error";
import { explicitProfile, withProfileQuery } from "@/lib/session-profile";
import { seedProfileCuratedSkills } from "@/lib/tauri-bridge";
import { fetchJSON, postJSON } from "@/lib/transport";

export interface SkillsWithMetaResult {
  skills: SkillInfo[];
  optOutBundledSkills: boolean;
}

export interface BundledSkillsSyncOutcome {
  profile: string;
  clearOptOut: boolean;
  coreUnsupported: boolean;
  coreCopied: number;
  coreUpdated: number;
  curatedSeeded: number;
  curatedUpdated: number;
  curatedSkipped: boolean;
  optOutBundledSkills?: boolean;
}

export interface BundledSkillsSyncFeedback {
  tone: "success" | "info" | "error";
  text: string;
}

// Per-QueryClient opt-out metadata store populated by GET /api/skills?include_meta=true
// and POST /api/skills/sync. Using a WeakMap keeps QueryClient test instances isolated.
const optOutByClient = new WeakMap<QueryClient, Map<string, boolean>>();
const fallbackOptOutByProfile = new Map<string, boolean>();
const metaListeners = new Set<() => void>();

function emitMetaChange(): void {
  for (const listener of metaListeners) listener();
}

function getClientMetaMap(qc: QueryClient): Map<string, boolean> {
  let map = optOutByClient.get(qc);
  if (!map) {
    map = new Map();
    optOutByClient.set(qc, map);
  }
  return map;
}

export function subscribeSkillsOptOutMeta(listener: () => void): () => void {
  metaListeners.add(listener);
  return () => {
    metaListeners.delete(listener);
  };
}

export function setProfileOptOutBundledSkills(
  qc: QueryClient | null | undefined,
  profile: string,
  optOut: boolean,
): void {
  const key = explicitProfile(profile);
  const map = qc ? getClientMetaMap(qc) : fallbackOptOutByProfile;
  if (map.get(key) === optOut) return;
  map.set(key, optOut);
  emitMetaChange();
}

export function getRecordedOptOutBundledSkills(
  qc: QueryClient | null | undefined,
  profile: string,
): boolean | undefined {
  const key = explicitProfile(profile);
  const map = qc ? optOutByClient.get(qc) : fallbackOptOutByProfile;
  return map?.get(key);
}

export function hasRecordedOptOutMeta(
  qc: QueryClient | null | undefined,
  profile: string,
): boolean {
  return getRecordedOptOutBundledSkills(qc, profile) !== undefined;
}

export function __resetSkillsOptOutMetaForTests(): void {
  fallbackOptOutByProfile.clear();
  emitMetaChange();
}

export function skillsListMetaPath(
  effectiveProfile: string,
  override?: string | null,
): string {
  const base = withProfileQuery("/api/skills", override || effectiveProfile);
  return `${base}${base.includes("?") ? "&" : "?"}include_meta=true`;
}

export function skillsSyncPath(profile: string): string {
  const clean = explicitProfile(profile);
  return `/api/skills/sync?profile=${encodeURIComponent(clean)}`;
}

export function parseSkillsWithMetaPayload(
  raw: SkillsWithMetaResponse,
): SkillsWithMetaResult {
  if (Array.isArray(raw)) {
    return {
      skills: raw,
      optOutBundledSkills: raw.some((item) => item.opt_out_bundled_skills === true),
    };
  }
  return {
    skills: raw.skills,
    optOutBundledSkills:
      raw.opt_out_bundled_skills ??
      raw.skills.some((item) => item.opt_out_bundled_skills === true),
  };
}

export async function fetchSkillsWithMeta(
  path: string,
  signal?: AbortSignal,
): Promise<SkillsWithMetaResult> {
  const raw = await fetchJSON(path, { signal }, SkillsWithMetaResponse);
  return parseSkillsWithMetaPayload(raw);
}

export function countSyncEntries(value: readonly string[] | number | undefined): number {
  if (Array.isArray(value)) return value.length;
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
  return 0;
}

/**
 * Distinguishes older Core builds lacking `POST /api/skills/sync` (405/501 or
 * generic 404 "Not Found") from a live 404 returned for a missing/retired profile.
 */
export function isSkillsSyncEndpointUnsupportedError(error: unknown): boolean {
  if (isHttpStatus(error, 405, 501)) return true;
  if (!isHttpStatus(error, 404)) return false;
  const detail = (httpErrorDetailOf(error) ?? "").toLowerCase();
  if (detail.includes("profile")) return false;
  return true;
}

async function seedCuratedSkillsBestEffort(
  profile: string,
): Promise<SeedProfileCuratedSkillsResult | null> {
  try {
    return await seedProfileCuratedSkills(profile);
  } catch (error) {
    // Older desktop shells during Track B UI hot-update or non-desktop targets
    // may not implement `seed_profile_curated_skills`; never abort Core sync.
    console.warn("seed_profile_curated_skills skipped:", error);
    return null;
  }
}

export async function syncProfileSkillsWithDesktop(input: {
  profile: string;
  clearOptOut: boolean;
}): Promise<BundledSkillsSyncOutcome> {
  const targetProfile = explicitProfile(input.profile);
  let coreUnsupported = false;
  let coreCopied = 0;
  let coreUpdated = 0;
  let optOutBundledSkills: boolean | undefined;

  try {
    const res = await postJSON(
      skillsSyncPath(targetProfile),
      { clear_opt_out: input.clearOptOut },
      SkillSyncResponse,
    );
    coreCopied = countSyncEntries(res.copied);
    coreUpdated = countSyncEntries(res.updated);
    optOutBundledSkills = res.opt_out_bundled_skills;
  } catch (error) {
    if (isSkillsSyncEndpointUnsupportedError(error)) {
      coreUnsupported = true;
    } else {
      throw error;
    }
  }

  const curated = await seedCuratedSkillsBestEffort(targetProfile);
  const curatedSkipped = !curated || curated.skipped;
  const curatedSeeded = curatedSkipped ? 0 : curated.seeded;
  const curatedUpdated = curatedSkipped ? 0 : (curated.updated ?? 0);

  return {
    profile: targetProfile,
    clearOptOut: input.clearOptOut,
    coreUnsupported,
    coreCopied,
    coreUpdated,
    curatedSeeded,
    curatedUpdated,
    curatedSkipped,
    optOutBundledSkills,
  };
}

export function formatBundledSkillsSyncFeedback(
  outcome: BundledSkillsSyncOutcome,
): BundledSkillsSyncFeedback {
  const added = outcome.coreCopied + outcome.curatedSeeded;
  const updated = outcome.coreUpdated + outcome.curatedUpdated;

  if (outcome.clearOptOut) {
    if (outcome.coreUnsupported && added === 0 && updated === 0) {
      return {
        tone: "info",
        text: "当前内核版本暂不支持在线恢复内置技能，已刷新技能列表，升级内核后即可一键恢复。",
      };
    }
    if (added > 0 && updated > 0) {
      return {
        tone: "success",
        text: `已恢复内置与精选技能（新增 ${added} 项、更新 ${updated} 项）。`,
      };
    }
    if (added > 0) {
      return {
        tone: "success",
        text: `已恢复内置与精选技能（新增 ${added} 项）。`,
      };
    }
    if (updated > 0) {
      return {
        tone: "success",
        text: `已恢复内置与精选技能（更新 ${updated} 项）。`,
      };
    }
    return {
      tone: "success",
      text: "已开启内置与精选技能，当前列表已是最新。",
    };
  }

  if (added > 0 && updated > 0) {
    return {
      tone: "success",
      text: `已同步内置技能（新增 ${added} 项、更新 ${updated} 项）。`,
    };
  }
  if (added > 0) {
    return {
      tone: "success",
      text: `已同步内置技能（新增 ${added} 项）。`,
    };
  }
  if (updated > 0) {
    return {
      tone: "success",
      text: `已同步内置技能（更新 ${updated} 项）。`,
    };
  }
  if (outcome.coreUnsupported) {
    return {
      tone: "info",
      text: "已刷新内置技能列表。",
    };
  }
  return {
    tone: "success",
    text: "内置技能已是最新。",
  };
}

export function formatBundledSkillsSyncError(
  error: unknown,
  clearOptOut: boolean,
): BundledSkillsSyncFeedback {
  if (isHttpStatus(error, 409)) {
    return {
      tone: "error",
      text: "当前档案正在安装其他技能，请稍后再试。",
    };
  }
  if (isHttpStatus(error, 404)) {
    return {
      tone: "error",
      text: "找不到当前档案，请刷新档案列表后重试。",
    };
  }
  return {
    tone: "error",
    text: formatOperationError(error, clearOptOut ? "恢复内置与精选技能" : "同步内置技能"),
  };
}
