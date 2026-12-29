import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { ChatSaveIcon } from "@hermes/icons";
import type { SkillInfo } from "@hermes/protocol";
import { Alert, Button } from "@hermes/shared-ui";
import { fetchSkillContentFresh, useUpdateSkillContent } from "@/hooks/use-skills";
import { getProfileSwitchGeneration } from "@/lib/session-profile";
import { detectSkillPathConflict } from "@/lib/skill-origin";
import {
  acquireSkillSaveSlot,
  attachSkillSaveToken,
  releaseSkillSaveSlot,
  useIsSkillSaveInFlight,
} from "@/lib/skill-save-guard";
import { useOptionalConfirm } from "@/lib/use-confirm";
import {
  clearParkedSkillDraft,
  getParkedSkillDraft,
  setParkedSkillDraft,
} from "./skill-draft-store";
import { formatSkillContentSaveError } from "./skill-errors";
import { countUnicodeCodePoints, validateSkillMarkdownDraft } from "./skill-editor-validation";
import s from "./skill-editor-panel.module.css";

export interface SkillEditorPanelProps {
  skill: SkillInfo;
  displayName: string;
  initialContent: string;
  initialDraft?: string;
  capturedPath: string;
  latestContentPath?: string | null;
  profileName: string;
  profileOverride?: string | null;
  targetMissing?: boolean;
  restoredFromPark?: boolean;
  onDirtyChange: (dirty: boolean) => void;
  onSaved: (message: string) => void;
  onCancel: () => void;
  onRefetchSkills?: () => void;
}

export function SkillEditorPanel({
  skill,
  displayName,
  initialContent,
  initialDraft,
  capturedPath,
  latestContentPath,
  profileName,
  profileOverride,
  targetMissing = false,
  restoredFromPark = false,
  onDirtyChange,
  onSaved,
  onCancel,
  onRefetchSkills,
}: SkillEditorPanelProps) {
  const confirmApi = useOptionalConfirm();
  const updateContent = useUpdateSkillContent(profileOverride);
  const inFlightSave = useIsSkillSaveInFlight(profileName, skill.name);

  const [baseline, setBaseline] = useState(initialContent);
  const [draft, setDraft] = useState(initialDraft ?? initialContent);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const savingRef = useRef(false);
  const mountedRef = useRef(true);
  const verifyControllerRef = useRef<AbortController | null>(null);
  const identityRef = useRef(`${profileName}::${skill.name}`);
  identityRef.current = `${profileName}::${skill.name}`;

  const isDirty = draft !== baseline;
  const effectiveSaving = saving || inFlightSave;
  const externallyModified = initialContent !== baseline;
  const staticPathConflict = useMemo(
    () => detectSkillPathConflict(skill, latestContentPath, capturedPath),
    [capturedPath, latestContentPath, skill],
  );

  // If disk content refreshes while clean, sync both baseline and draft smoothly.
  useEffect(() => {
    if (initialContent !== baseline && draft === baseline) {
      setBaseline(initialContent);
      setDraft(initialContent);
    }
  }, [baseline, draft, initialContent]);

  // Continuously park unsaved drafts in memory so external profile switches never silently lose edits.
  useEffect(() => {
    if (isDirty) {
      setParkedSkillDraft({
        profile: profileName,
        skill,
        baseline,
        draft,
        capturedPath,
      });
    } else {
      clearParkedSkillDraft(profileName, skill.name);
    }
  }, [baseline, capturedPath, draft, isDirty, profileName, skill]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      verifyControllerRef.current?.abort();
      verifyControllerRef.current = null;
    };
  }, []);

  useEffect(() => {
    onDirtyChange(isDirty);
  }, [isDirty, onDirtyChange]);

  const validation = useMemo(
    () => validateSkillMarkdownDraft(draft, baseline),
    [baseline, draft],
  );
  const lineCount = useMemo(() => (draft.length === 0 ? 0 : draft.split(/\r?\n/).length), [draft]);
  const charCount = useMemo(() => countUnicodeCodePoints(draft), [draft]);

  const saveBlockedByState = effectiveSaving || !isDirty || targetMissing || Boolean(staticPathConflict);

  const handleSave = async () => {
    if (savingRef.current || inFlightSave || targetMissing) return;
    if (staticPathConflict) {
      setSaveError(staticPathConflict);
      onRefetchSkills?.();
      return;
    }
    if (validation.blockingError) {
      setSaveError(null);
      return;
    }
    if (!isDirty) return;

    const targetProfile = profileName;
    const targetSkill = skill.name;
    const startIdentity = `${targetProfile}::${targetSkill}`;
    const startSoftGen = getProfileSwitchGeneration();

    const slot = acquireSkillSaveSlot(targetProfile, targetSkill);
    if (!slot) {
      setSaveError("该技能上一次保存尚未完成，请等待完成后再保存。");
      return;
    }

    savingRef.current = true;
    setSaving(true);
    setSaveError(null);

    const controller = new AbortController();
    verifyControllerRef.current = controller;

    try {
      // P0 live pre-save path verification against Core _find_skill resolution.
      if (
        (skill.skill_file || skill.source_path || capturedPath) &&
        typeof fetchSkillContentFresh === "function"
      ) {
        const fresh = await fetchSkillContentFresh(targetSkill, targetProfile, controller.signal);
        if (controller.signal.aborted) return;
        const liveConflict = detectSkillPathConflict(skill, fresh.path, capturedPath);
        if (liveConflict) {
          if (
            mountedRef.current &&
            identityRef.current === startIdentity &&
            getProfileSwitchGeneration() === startSoftGen
          ) {
            setSaveError(liveConflict);
            onRefetchSkills?.();
          }
          return;
        }
      }

      await updateContent.mutateAsync(
        attachSkillSaveToken(
          {
            name: targetSkill,
            content: draft,
            profile: targetProfile,
          },
          slot.token,
        ),
      );

      const parked = getParkedSkillDraft(targetProfile, targetSkill);
      if (!parked || parked.draft === draft) {
        clearParkedSkillDraft(targetProfile, targetSkill);
      }
      if (
        mountedRef.current &&
        identityRef.current === startIdentity &&
        getProfileSwitchGeneration() === startSoftGen
      ) {
        onDirtyChange(false);
        onSaved(`已保存「${displayName}」的 SKILL.md。`);
      }
    } catch (err) {
      if (
        controller.signal.aborted ||
        !mountedRef.current ||
        identityRef.current !== startIdentity ||
        getProfileSwitchGeneration() !== startSoftGen
      ) {
        return;
      }
      const formatted = formatSkillContentSaveError(targetSkill, err);
      setSaveError(formatted.message);
      if (formatted.shouldRefetch) {
        onRefetchSkills?.();
      }
    } finally {
      if (verifyControllerRef.current === controller) {
        verifyControllerRef.current = null;
      }
      releaseSkillSaveSlot(slot.key, slot.token);
      savingRef.current = false;
      if (mountedRef.current && identityRef.current === startIdentity) {
        setSaving(false);
      }
    }
  };

  const handleCancel = async () => {
    if (savingRef.current || inFlightSave) return;
    if (isDirty && confirmApi) {
      const discard = await confirmApi.confirm({
        title: "放弃未保存的 SKILL.md 修改？",
        body: "当前技能还有未保存的草稿，取消后这些修改将丢失。",
        confirmLabel: "放弃修改",
        cancelLabel: "继续编辑",
        danger: true,
      });
      if (!discard || !mountedRef.current) return;
    }
    clearParkedSkillDraft(profileName, skill.name);
    onDirtyChange(false);
    onCancel();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      if (savingRef.current || inFlightSave) return;
      event.preventDefault();
      void handleCancel();
      return;
    }
    if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "s") {
      event.preventDefault();
      void handleSave();
    }
  };

  return (
    <div className={s.editorPanel} onKeyDown={handleKeyDown}>
      <div className={s.toolbar}>
        <div className={s.toolbarMeta}>
          {isDirty ? (
            <span className={s.dirtyBadge}>
              {restoredFromPark ? "已恢复未保存修改" : "未保存修改"}
            </span>
          ) : (
            <span className={s.cleanBadge}>已与磁盘一致</span>
          )}
          <span className={s.shortcutHint}>⌘S / Ctrl+S 保存 · Esc 取消</span>
        </div>
        <div className={s.toolbarActions}>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={effectiveSaving}
            onClick={() => void handleCancel()}
          >
            取消编辑
          </Button>
          <Button
            type="button"
            variant="solid"
            tone="accent"
            size="sm"
            loading={effectiveSaving}
            disabled={saveBlockedByState}
            leadingIcon={effectiveSaving ? undefined : <ChatSaveIcon size={12} />}
            onClick={() => void handleSave()}
          >
            {effectiveSaving ? "保存中…" : "保存修改"}
          </Button>
        </div>
      </div>

      {targetMissing ? (
        <Alert
          tone="error"
          size="sm"
          role="alert"
          actions={
            onRefetchSkills ? (
              <Button type="button" variant="outline" size="xs" onClick={onRefetchSkills}>
                刷新列表
              </Button>
            ) : undefined
          }
        >
          该技能已不在当前档案列表中，已保留你的草稿以便复制保存；保存已禁用，刷新确认技能存在后方可保存。
        </Alert>
      ) : null}

      {staticPathConflict ? (
        <Alert
          tone="error"
          size="sm"
          role="alert"
          actions={
            onRefetchSkills ? (
              <Button type="button" variant="outline" size="xs" onClick={onRefetchSkills}>
                刷新列表
              </Button>
            ) : undefined
          }
        >
          {staticPathConflict}
        </Alert>
      ) : null}

      {inFlightSave && !saving ? (
        <Alert tone="warning" size="sm">
          该技能上一次保存仍在进行中，请等待完成后再继续保存。
        </Alert>
      ) : null}

      {validation.blockingError ? (
        <Alert tone="warning" size="sm" data-testid="skill-editor-validation">
          {validation.blockingError}
        </Alert>
      ) : validation.warnings.length > 0 ? (
        <Alert tone="warning" size="sm" data-testid="skill-editor-validation">
          {validation.warnings.length === 1 ? (
            validation.warnings[0]
          ) : (
            <ul className={s.warningList}>
              {validation.warnings.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          )}
        </Alert>
      ) : null}

      {externallyModified && isDirty ? (
        <Alert tone="warning" size="sm">
          磁盘上的 SKILL.md 在编辑期间已更新，继续保存将覆盖最新内容。
        </Alert>
      ) : null}

      {saveError ? (
        <Alert tone="error" size="sm" role="alert">
          {saveError}
        </Alert>
      ) : null}

      <textarea
        className={s.textarea}
        aria-label="编辑 SKILL.md 内容"
        value={draft}
        disabled={effectiveSaving}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        onChange={(event) => {
          setDraft(event.target.value);
          if (saveError) setSaveError(null);
        }}
      />

      <div className={s.footer}>
        <span className={s.stats}>
          {lineCount} 行 · {charCount} 字符
        </span>
        {skill.locked ? (
          <span className={s.lockNote}>
            已开启防改写锁定：禁止助手自动改写，你的手动保存仍正常生效。
          </span>
        ) : null}
      </div>
    </div>
  );
}
