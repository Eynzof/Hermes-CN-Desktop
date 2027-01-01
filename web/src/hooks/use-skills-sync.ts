import { useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import type { SkillInfo } from "@hermes/protocol";
import { invalidateCommandsCatalogForProfile } from "@/hooks/use-commands-catalog";
import { explicitProfile } from "@/lib/session-profile";
import {
  fetchSkillsWithMeta,
  formatBundledSkillsSyncError,
  formatBundledSkillsSyncFeedback,
  getRecordedOptOutBundledSkills,
  hasRecordedOptOutMeta,
  setProfileOptOutBundledSkills,
  skillsListMetaPath,
  subscribeSkillsOptOutMeta,
  syncProfileSkillsWithDesktop,
  type BundledSkillsSyncFeedback,
} from "@/lib/skills-sync-api";

export interface BundledSkillsSyncController {
  profile: string;
  optOutBundledSkills: boolean;
  syncing: boolean;
  restoring: boolean;
  busy: boolean;
  feedback: BundledSkillsSyncFeedback | null;
  sync: () => Promise<void>;
  restore: () => Promise<void>;
  clearFeedback: () => void;
}

/**
 * Reads `opt_out_bundled_skills` for `profile` from the metadata store populated
 * by `GET /api/skills?include_meta=true` and `POST /api/skills/sync`, falling
 * back to per-item flags (when prefetched via bare `/api/skills` or mocked).
 */
export function useProfileOptOutBundledSkills(
  profile: string,
  skills?: readonly SkillInfo[] | null,
): boolean {
  const qc = useContext(QueryClientContext);
  const targetProfile = explicitProfile(profile);
  const recorded = useSyncExternalStore(
    subscribeSkillsOptOutMeta,
    () => getRecordedOptOutBundledSkills(qc, targetProfile),
    () => getRecordedOptOutBundledSkills(qc, targetProfile),
  );
  if (recorded !== undefined) return recorded;
  return Boolean(skills?.some((item) => item.opt_out_bundled_skills === true));
}

export function useBundledSkillsSync({
  scope,
  activeProfile,
  skills,
  refetch,
}: {
  scope: string | null;
  activeProfile: string;
  skills?: readonly SkillInfo[] | null;
  refetch: () => Promise<unknown> | unknown;
}): BundledSkillsSyncController {
  const qc = useContext(QueryClientContext);
  const targetProfile = explicitProfile(scope || activeProfile);
  const optOutBundledSkills = useProfileOptOutBundledSkills(targetProfile, skills);
  const [pendingState, setPendingState] = useState<{
    profile: string;
    action: "sync" | "restore";
  } | null>(null);
  const [feedbackState, setFeedbackState] = useState<{
    profile: string;
    feedback: BundledSkillsSyncFeedback;
  } | null>(null);

  const pendingProfileRef = useRef<Set<string>>(new Set());
  const mountedRef = useRef(true);
  const currentProfileRef = useRef(targetProfile);
  currentProfileRef.current = targetProfile;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // If the skills cache was prefetched empty via bare `/api/skills` before mount,
  // backfill opt-out metadata once so an opted-out 0-skill profile still surfaces recovery.
  useEffect(() => {
    if (!qc || !skills || skills.length > 0) return;
    if (hasRecordedOptOutMeta(qc, targetProfile)) return;
    let cancelled = false;
    void fetchSkillsWithMeta(skillsListMetaPath(targetProfile, scope))
      .then(({ skills: fresh, optOutBundledSkills: optedOut }) => {
        if (cancelled) return;
        setProfileOptOutBundledSkills(qc, targetProfile, optedOut);
        if (fresh.length > 0) {
          qc.setQueryData(["skills", targetProfile], fresh);
        }
      })
      .catch(() => {
        // Best-effort metadata backfill; primary list query handles surfacing errors.
      });
    return () => {
      cancelled = true;
    };
  }, [qc, scope, skills, targetProfile]);

  const runAction = useCallback(
    async (action: "sync" | "restore") => {
      const owner = currentProfileRef.current;
      if (pendingProfileRef.current.has(owner)) return;
      pendingProfileRef.current.add(owner);
      setPendingState({ profile: owner, action });
      setFeedbackState((prev) => (prev?.profile === owner ? null : prev));

      const clearOptOut = action === "restore";
      try {
        const outcome = await syncProfileSkillsWithDesktop({
          profile: owner,
          clearOptOut,
        });
        if (outcome.optOutBundledSkills !== undefined) {
          setProfileOptOutBundledSkills(qc, owner, outcome.optOutBundledSkills);
        }
        invalidateCommandsCatalogForProfile(owner);

        const hasCachedListQuery = Boolean(qc?.getQueryState(["skills", owner]));
        if (qc) {
          await qc.invalidateQueries({ queryKey: ["skills", owner] });
        }
        if (!hasCachedListQuery && currentProfileRef.current === owner) {
          await refetch();
        }

        if (mountedRef.current) {
          setFeedbackState({
            profile: owner,
            feedback: formatBundledSkillsSyncFeedback(outcome),
          });
        }
      } catch (error) {
        if (mountedRef.current) {
          setFeedbackState({
            profile: owner,
            feedback: formatBundledSkillsSyncError(error, clearOptOut),
          });
        }
      } finally {
        pendingProfileRef.current.delete(owner);
        if (mountedRef.current) {
          setPendingState((prev) => (prev?.profile === owner ? null : prev));
        }
      }
    },
    [qc, refetch],
  );

  const sync = useCallback(() => runAction("sync"), [runAction]);
  const restore = useCallback(() => runAction("restore"), [runAction]);
  const clearFeedback = useCallback(() => {
    setFeedbackState((prev) => (prev?.profile === targetProfile ? null : prev));
  }, [targetProfile]);

  const activePending = pendingState?.profile === targetProfile ? pendingState.action : null;
  const feedback = feedbackState?.profile === targetProfile ? feedbackState.feedback : null;

  return {
    profile: targetProfile,
    optOutBundledSkills,
    syncing: activePending === "sync",
    restoring: activePending === "restore",
    busy: activePending !== null,
    feedback,
    sync,
    restore,
    clearFeedback,
  };
}
