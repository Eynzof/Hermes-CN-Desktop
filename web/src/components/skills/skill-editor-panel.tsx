import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { ChatSaveIcon } from "@hermes/icons";
import { Alert, Button } from "@hermes/shared-ui";
import { useUpdateSkillContent } from "@/hooks/use-skills";
import { getProfileSwitchGeneration } from "@/lib/session-profile";
import { useOptionalConfirm } from "@/lib/use-confirm";
import { formatSkillContentSaveError } from "./skill-errors";
import { validateSkillMarkdownDraft } from "./skill-editor-validation";
import s from "./skill-editor-panel.module.css";

export interface SkillEditorPanelProps {
  skillName: string;
  displayName: string;
  initialContent: string;
  profileName: string;
  profileOverride?: string | null;
  locked?: boolean;
  onDirtyChange: (dirty: boolean) => void;
  onSaved: (message: string) => void;
  onCancel: () => void;
  onRefetchSkills?: () => void;
}

export function SkillEditorPanel({
  skillName,
  displayName,
  initialContent,
  profileName,
  profileOverride,
  locked = false,
  onDirtyChange,
  onSaved,
  onCancel,
  onRefetchSkills,
}: SkillEditorPanelProps) {
  const confirmApi = useOptionalConfirm();
  const updateContent = useUpdateSkillContent(profileOverride);

  const [baseline, setBaseline] = useState(initialContent);
  const [draft, setDraft] = useState(initialContent);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const savingRef = useRef(false);
  const mountedRef = useRef(true);
  const identityRef = useRef(`${profileName}::${skillName}`);
  identityRef.current = `${profileName}::${skillName}`;

  const isDirty = draft !== baseline;
  const externallyModified = initialContent !== baseline;

  // If the file refreshes in the background while the user has made no edits,
  // sync both baseline and draft smoothly so it never falsely flips dirty.
  useEffect(() => {
    if (initialContent !== baseline && draft === baseline) {
      setBaseline(initialContent);
      setDraft(initialContent);
    }
  }, [baseline, draft, initialContent]);

  const validation = useMemo(() => validateSkillMarkdownDraft(draft), [draft]);
  const lineCount = useMemo(() => (draft.length === 0 ? 0 : draft.split(/\r?\n/).length), [draft]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      onDirtyChange(false);
    };
  }, [onDirtyChange]);

  useEffect(() => {
    onDirtyChange(isDirty);
  }, [isDirty, onDirtyChange]);

  const handleSave = async () => {
    if (savingRef.current) return;
    if (validation.blockingError) {
      setSaveError(validation.blockingError);
      return;
    }
    if (!isDirty) return;

    const targetProfile = profileName;
    const targetSkill = skillName;
    const startIdentity = `${targetProfile}::${targetSkill}`;
    const startSoftGen = getProfileSwitchGeneration();

    savingRef.current = true;
    setSaving(true);
    setSaveError(null);

    try {
      await updateContent.mutateAsync({
        name: targetSkill,
        content: draft,
        profile: targetProfile,
      });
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
      savingRef.current = false;
      if (mountedRef.current && identityRef.current === startIdentity) {
        setSaving(false);
      }
    }
  };

  const handleCancel = async () => {
    if (savingRef.current) return;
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
    onDirtyChange(false);
    onCancel();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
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
            <span className={s.dirtyBadge}>未保存修改</span>
          ) : (
            <span className={s.cleanBadge}>已与磁盘一致</span>
          )}
          <span className={s.shortcutHint}>⌘S / Ctrl+S 保存</span>
        </div>
        <div className={s.toolbarActions}>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={saving}
            onClick={() => void handleCancel()}
          >
            取消编辑
          </Button>
          <Button
            type="button"
            variant="solid"
            tone="accent"
            size="sm"
            loading={saving}
            disabled={saving || !isDirty}
            leadingIcon={saving ? undefined : <ChatSaveIcon size={12} />}
            onClick={() => void handleSave()}
          >
            {saving ? "保存中…" : "保存修改"}
          </Button>
        </div>
      </div>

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
        disabled={saving}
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
          {lineCount} 行 · {draft.length} 字符
        </span>
        {locked ? (
          <span className={s.lockNote}>
            已开启防改写锁定：禁止助手自动改写，你的手动保存仍正常生效。
          </span>
        ) : null}
      </div>
    </div>
  );
}
