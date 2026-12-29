import type { QueryClient } from "@tanstack/react-query";
import type { BundledSkillsStatus, SkillContentResponse, SkillInfo } from "@hermes/protocol";
import { REQUIRED_CORE_SKILLS, isRequiredCoreSkill } from "@/lib/required-skills";
import {
  detectSkillPathConflict,
  isSkillEditable,
  isSkillLockable,
} from "@/lib/skill-origin";
import {
  currentCoreCapabilityKey,
  currentCoreConnectionKey,
  currentCoreDispatchIdentity,
  getSkillSaveUnverified404Record,
} from "@/lib/skill-save-guard";
import { getParkedSkillDraft } from "@/components/skills/skill-draft-store";

export type SkillTargetVerifyFailureReason =
  | "connection_changed"
  | "list_fetching"
  | "content_fetching"
  | "list_error"
  | "missing"
  | "read_only"
  | "unverified_404"
  | "path_conflict";

export type SkillTargetVerifyResult =
  | { ok: true; liveSkill: SkillInfo }
  | {
      ok: false;
      reason: SkillTargetVerifyFailureReason;
      message: string;
      shouldRefetch: boolean;
    };

export interface VerifySkillTargetSyncOptions {
  mode: "save" | "lock";
  queryClient: QueryClient | undefined;
  targetProfile: string;
  skillName: string;
  initialSkill: SkillInfo;
  fallbackLiveSkill?: SkillInfo | null;
  fallbackListError?: boolean;
  fallbackListFetching?: boolean;
  fallbackTargetMissing?: boolean;
  fallbackTargetReadOnly?: boolean;
  capturedPath?: string | null;
  loadedContentPath?: string | null;
  freshPath?: string | null;
  startConnectionKey: string;
  startCapabilityKey?: string;
  startDispatchIdentity?: string;
  wasInitiallyEditable: boolean;
  essential?: ReadonlySet<string>;
}

export type SkillMutationVerifyContext = Omit<VerifySkillTargetSyncOptions, "queryClient">;

export class SkillTargetConflictError extends Error {
  readonly reason: SkillTargetVerifyFailureReason;
  readonly shouldRefetch: boolean;

  constructor(
    reason: SkillTargetVerifyFailureReason,
    message: string,
    shouldRefetch: boolean,
  ) {
    super(message);
    this.name = "SkillTargetConflictError";
    this.reason = reason;
    this.shouldRefetch = shouldRefetch;
  }
}

const verifyContextByInput = new WeakMap<object, SkillMutationVerifyContext>();

export function attachSkillVerifyContext<T extends object>(
  input: T,
  ctx: SkillMutationVerifyContext,
): T {
  verifyContextByInput.set(input, ctx);
  return input;
}

export function consumeSkillVerifyContext(
  input: object,
): SkillMutationVerifyContext | undefined {
  const ctx = verifyContextByInput.get(input);
  if (ctx) verifyContextByInput.delete(input);
  return ctx;
}

function buildEffectiveEssential(
  queryClient: QueryClient | undefined,
  targetProfile: string,
  liveSkill: SkillInfo,
  essential?: ReadonlySet<string>,
): Set<string> {
  const set = new Set<string>(REQUIRED_CORE_SKILLS);
  if (essential) {
    for (const name of essential) set.add(name);
  }
  const bundled = queryClient?.getQueryData<BundledSkillsStatus | null>([
    "skills",
    targetProfile,
    "bundled",
  ]);
  for (const name of bundled?.essential ?? []) {
    set.add(name);
  }
  if (liveSkill.required) {
    set.add(liveSkill.name);
  }
  return set;
}

export function isSkillEditableFromCache(
  queryClient: QueryClient | undefined,
  targetProfile: string,
  skill: SkillInfo,
  essential?: ReadonlySet<string>,
): boolean {
  const effectiveEssential = buildEffectiveEssential(queryClient, targetProfile, skill, essential);
  return !isRequiredCoreSkill(skill, effectiveEssential) && isSkillEditable(skill);
}

export function hasSkillPathHints(
  queryClient: QueryClient | undefined,
  targetProfile: string,
  skill: SkillInfo,
  loadedContentPath?: string | null,
  capturedPath?: string | null,
): boolean {
  if (skill.skill_file || skill.source_path || loadedContentPath || capturedPath) {
    return true;
  }
  if (getParkedSkillDraft(targetProfile, skill.name)?.capturedPath) {
    return true;
  }
  const cachedMd = queryClient?.getQueryData<SkillContentResponse>([
    "skill-markdown",
    targetProfile,
    skill.name,
  ]);
  if (cachedMd && cachedMd.name === skill.name && cachedMd.path) {
    return true;
  }
  const skillsData = queryClient?.getQueryState<SkillInfo[]>(["skills", targetProfile])?.data;
  const live = Array.isArray(skillsData)
    ? skillsData.find((entry) => entry.name === skill.name)
    : undefined;
  return Boolean(live?.skill_file || live?.source_path);
}

/**
 * Pure synchronous pre-mutation verification directly against `QueryClient`
 * caches and `window.__HERMES_RUNTIME__` — zero reliance on React render-cycle
 * refs, closing the race window across `qc.refetchQueries`, `setQueryData`,
 * in-flight fetches (`fetchStatus === "fetching"`), and runtime switches.
 */
export function verifySkillMutationTargetSync(
  opts: VerifySkillTargetSyncOptions,
): SkillTargetVerifyResult {
  const {
    mode,
    queryClient,
    targetProfile,
    skillName,
    initialSkill,
    fallbackLiveSkill,
    fallbackListError = false,
    fallbackListFetching = false,
    fallbackTargetMissing = false,
    fallbackTargetReadOnly = false,
    capturedPath,
    loadedContentPath,
    freshPath,
    startConnectionKey,
    startCapabilityKey,
    startDispatchIdentity,
    wasInitiallyEditable,
    essential,
  } = opts;

  // 1. Synchronous runtime backend connection & dispatch identity check (no React re-render or event required).
  const connChanged =
    currentCoreConnectionKey() !== startConnectionKey ||
    (startCapabilityKey !== undefined && currentCoreCapabilityKey() !== startCapabilityKey) ||
    (startDispatchIdentity !== undefined &&
      currentCoreDispatchIdentity() !== startDispatchIdentity);
  if (connChanged) {
    return {
      ok: false,
      reason: "connection_changed",
      message:
        mode === "save"
          ? "校验期间后端连接已切换，已中止保存，请确认当前连接后重试。"
          : "校验期间后端连接已切换，已中止锁定操作，请确认当前连接后重试。",
      shouldRefetch: false,
    };
  }

  // 2. Synchronous QueryClient `["skills", targetProfile]` and `["skill-markdown", ...]` state check.
  //    Never allow a mutation while either list or markdown is actively fetching (R5 P0).
  const skillsState = queryClient?.getQueryState<SkillInfo[]>(["skills", targetProfile]);
  if (skillsState?.fetchStatus === "fetching" || (!skillsState && fallbackListFetching)) {
    return {
      ok: false,
      reason: "list_fetching",
      message:
        mode === "save"
          ? "技能列表正在刷新中，已暂缓保存，请等待刷新完成后重试。"
          : "技能列表正在刷新中，已暂缓锁定操作，请等待刷新完成后重试。",
      shouldRefetch: false,
    };
  }

  const markdownState = queryClient?.getQueryState<SkillContentResponse>([
    "skill-markdown",
    targetProfile,
    skillName,
  ]);
  if (markdownState?.fetchStatus === "fetching") {
    return {
      ok: false,
      reason: "content_fetching",
      message:
        mode === "save"
          ? "技能内容正在刷新中，已暂缓保存，请等待刷新完成后重试。"
          : "技能内容正在刷新中，已暂缓锁定操作，请等待刷新完成后重试。",
      shouldRefetch: false,
    };
  }

  const listErrored = skillsState ? skillsState.status === "error" : fallbackListError;
  if (listErrored) {
    return {
      ok: false,
      reason: "list_error",
      message:
        mode === "save"
          ? "校验期间技能列表刷新失败，已中止保存，请刷新确认后再保存。"
          : "校验期间技能列表刷新失败，已中止锁定操作，请刷新列表后重试。",
      shouldRefetch: false,
    };
  }

  let liveSkill: SkillInfo | null;
  if (skillsState && Array.isArray(skillsState.data)) {
    liveSkill = skillsState.data.find((entry) => entry.name === skillName) ?? null;
  } else {
    liveSkill = fallbackTargetMissing ? null : (fallbackLiveSkill ?? initialSkill);
  }

  if (!liveSkill) {
    return {
      ok: false,
      reason: "missing",
      message:
        mode === "save"
          ? `校验期间技能「${skillName}」已不在当前档案列表中，已中止保存，请刷新确认后再保存。`
          : `校验期间技能「${skillName}」已不在当前档案列表中，已中止锁定操作。`,
      shouldRefetch: true,
    };
  }

  // 3. Editability / lockability verification against live skill + bundled essential set.
  const liveEditable = isSkillEditableFromCache(queryClient, targetProfile, liveSkill, essential);
  if (mode === "save") {
    if (!liveEditable || (!skillsState && fallbackTargetReadOnly)) {
      return {
        ok: false,
        reason: "read_only",
        message: "校验期间该技能已变为只读或系统必选状态，已中止保存，已保留你的草稿。",
        shouldRefetch: false,
      };
    }

    // Synchronous 404 unverified guard check (unlocked only after a post-404 refresh completes cleanly).
    const unverified404 = getSkillSaveUnverified404Record(targetProfile, skillName);
    if (unverified404 !== null) {
      const verifiedByQc = Boolean(
        skillsState &&
          skillsState.status === "success" &&
          Array.isArray(skillsState.data) &&
          (skillsState.dataUpdatedAt > unverified404.dataUpdatedAt ||
            (unverified404.dataUpdateCount !== null &&
              skillsState.dataUpdateCount > unverified404.dataUpdateCount)),
      );
      if (!verifiedByQc) {
        return {
          ok: false,
          reason: "unverified_404",
          message: "技能列表尚未确认最新状态，已中止保存，请刷新确认后再保存。",
          shouldRefetch: false,
        };
      }
    }
  } else {
    if (!isSkillLockable(liveSkill)) {
      return {
        ok: false,
        reason: "read_only",
        message: `技能「${skillName}」当前不支持锁定操作，已中止请求。`,
        shouldRefetch: false,
      };
    }
    if (wasInitiallyEditable && !liveEditable) {
      return {
        ok: false,
        reason: "read_only",
        message: "校验期间该技能状态已变为内置或系统必选，已中止锁定操作，请刷新列表后重试。",
        shouldRefetch: true,
      };
    }
  }

  // 4. Cross-path verification across live list, initial row, captured/parked path,
  //    QueryClient cached `["skill-markdown", targetProfile, skillName]`, loaded path, and fresh GET path.
  const effectiveCapturedPath =
    capturedPath ?? getParkedSkillDraft(targetProfile, skillName)?.capturedPath ?? null;
  const cachedMarkdown = markdownState?.data;
  const cachedMarkdownPath =
    cachedMarkdown && cachedMarkdown.name === skillName ? (cachedMarkdown.path || null) : null;
  const effectiveMarkdownPath = cachedMarkdownPath ?? loadedContentPath ?? null;

  const initialPath = initialSkill.skill_file || initialSkill.source_path || null;
  const conflict =
    detectSkillPathConflict(liveSkill, freshPath, effectiveCapturedPath) ??
    detectSkillPathConflict(initialSkill, freshPath, effectiveCapturedPath) ??
    detectSkillPathConflict(liveSkill, initialPath, effectiveCapturedPath) ??
    (effectiveMarkdownPath
      ? detectSkillPathConflict(liveSkill, effectiveMarkdownPath, effectiveCapturedPath) ??
        detectSkillPathConflict(initialSkill, effectiveMarkdownPath, effectiveCapturedPath) ??
        detectSkillPathConflict(
          { skill_file: effectiveMarkdownPath },
          freshPath,
          effectiveCapturedPath,
        )
      : null);

  if (conflict) {
    return {
      ok: false,
      reason: "path_conflict",
      message: conflict,
      shouldRefetch: true,
    };
  }

  return { ok: true, liveSkill };
}

export function assertLiveSkillTargetConsistent(
  opts: VerifySkillTargetSyncOptions,
): SkillInfo {
  const result = verifySkillMutationTargetSync(opts);
  if (!result.ok) {
    throw new SkillTargetConflictError(result.reason, result.message, result.shouldRefetch);
  }
  return result.liveSkill;
}
