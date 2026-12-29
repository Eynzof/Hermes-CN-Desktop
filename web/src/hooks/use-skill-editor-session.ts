import { useCallback, useEffect, useRef, useState } from "react";
import type { SkillInfo } from "@hermes/protocol";
import {
  clearParkedSkillDraft,
  getLatestParkedDraftForProfile,
  getParkedSkillDraft,
} from "@/components/skills/skill-draft-store";
import { useConfirm } from "@/lib/use-confirm";

export interface EditingSkillTarget {
  profile: string;
  skill: SkillInfo;
  initialContent: string;
  capturedPath: string;
  initialDraft?: string;
  restoredFromPark?: boolean;
}

export interface UseSkillEditorSessionOptions {
  managedProfileName: string;
  onRestoredDraft?: (skillName: string) => void;
}

export function useSkillEditorSession({
  managedProfileName,
  onRestoredDraft,
}: UseSkillEditorSessionOptions) {
  const { confirm } = useConfirm();
  const [editingTarget, setEditingTarget] = useState<EditingSkillTarget | null>(null);
  const editorDirtyRef = useRef(false);
  const confirmInFlightRef = useRef(false);
  const mountedRef = useRef(true);
  const onRestoredDraftRef = useRef(onRestoredDraft);
  onRestoredDraftRef.current = onRestoredDraft;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // When profile changes externally, any dirty draft for the previous profile is
  // already parked in skill-draft-store; restore any parked draft for the target profile.
  const prevProfileRef = useRef(managedProfileName);
  useEffect(() => {
    if (prevProfileRef.current === managedProfileName) return;
    prevProfileRef.current = managedProfileName;
    const parked = getLatestParkedDraftForProfile(managedProfileName);
    if (parked) {
      editorDirtyRef.current = parked.draft !== parked.baseline;
      setEditingTarget({
        profile: parked.profile,
        skill: parked.skill,
        initialContent: parked.baseline,
        capturedPath: parked.capturedPath,
        initialDraft: parked.draft,
        restoredFromPark: true,
      });
      onRestoredDraftRef.current?.(parked.skill.name);
    } else {
      editorDirtyRef.current = false;
      setEditingTarget(null);
    }
  }, [managedProfileName]);

  const handleEditorDirtyChange = useCallback((dirty: boolean) => {
    editorDirtyRef.current = dirty;
  }, []);

  const startEditing = useCallback(
    (skill: SkillInfo, initialContent: string, capturedPath: string) => {
      const parked = getParkedSkillDraft(managedProfileName, skill.name);
      if (parked && parked.draft !== parked.baseline) {
        editorDirtyRef.current = true;
        setEditingTarget({
          profile: managedProfileName,
          skill,
          initialContent: parked.baseline,
          capturedPath: parked.capturedPath || capturedPath,
          initialDraft: parked.draft,
          restoredFromPark: true,
        });
        return;
      }
      editorDirtyRef.current = false;
      setEditingTarget({
        profile: managedProfileName,
        skill,
        initialContent,
        capturedPath,
      });
    },
    [managedProfileName],
  );

  const clearEditing = useCallback(
    (skillName?: string) => {
      setEditingTarget((current) => {
        if (!current) return null;
        if (skillName && current.skill.name !== skillName) return current;
        clearParkedSkillDraft(current.profile, current.skill.name);
        editorDirtyRef.current = false;
        return null;
      });
    },
    [],
  );

  const runAfterDiscardGuard = useCallback(
    (action: () => void, onCancel?: () => void) => {
      const current = editingTarget;
      if (!current || current.profile !== managedProfileName || !editorDirtyRef.current) {
        if (current && current.profile === managedProfileName) {
          clearParkedSkillDraft(current.profile, current.skill.name);
          setEditingTarget(null);
        }
        editorDirtyRef.current = false;
        action();
        return;
      }
      if (confirmInFlightRef.current) return;
      confirmInFlightRef.current = true;
      void confirm({
        title: "放弃未保存的 SKILL.md 修改？",
        body: "当前技能还有未保存的草稿，切换后这些修改将丢失。",
        confirmLabel: "放弃修改",
        cancelLabel: "继续编辑",
        danger: true,
      })
        .then((discard) => {
          confirmInFlightRef.current = false;
          if (!mountedRef.current) return;
          if (!discard) {
            onCancel?.();
            return;
          }
          clearParkedSkillDraft(current.profile, current.skill.name);
          editorDirtyRef.current = false;
          setEditingTarget(null);
          action();
        })
        .catch(() => {
          confirmInFlightRef.current = false;
        });
    },
    [confirm, editingTarget, managedProfileName],
  );

  return {
    editingTarget,
    editorDirtyRef,
    handleEditorDirtyChange,
    startEditing,
    clearEditing,
    runAfterDiscardGuard,
  };
}
