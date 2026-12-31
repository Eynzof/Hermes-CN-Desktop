import { matchesAction } from "@/lib/keymap";
import { getShortcutHint } from "@/lib/shortcut-registry";
import { isImeComposingKeyboardEvent } from "@/lib/shortcut-keys";
import { type KeyboardEvent, useContext, useEffect, useMemo, useRef, useState } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { ChatSaveIcon } from "@hermes/icons";
import type { SkillInfo } from "@hermes/protocol";
import { Alert, Button } from "@hermes/shared-ui";
import { fetchSkillContentFresh, useUpdateSkillContent } from "@/hooks/use-skills";
import { getProfileSwitchGeneration } from "@/lib/session-profile";
import { formatOperationError } from "@/lib/error-normalizer";
import { detectSkillPathConflict } from "@/lib/skill-origin";
import {
  acquireSkillSaveSlot,
  attachSkillSaveToken,
  clearSkillSaveUnverified404,
  currentCoreConnectionKey,
  currentCoreDispatchIdentity,
  isLatestSkillSaveSeq,
  markSkillSaveUnverified404ByKey,
  releaseSkillSaveSlot,
  useIsSkillSaveInFlight,
  useSkillSaveUnverified404Record,
} from "@/lib/skill-save-guard";
import {
  attachSkillVerifyContext,
  hasSkillPathHints,
  SkillTargetConflictError,
  verifySkillMutationTargetSync,
  type SkillMutationVerifyContext,
} from "@/lib/skill-target-verify";
import { useOptionalConfirm } from "@/lib/use-confirm";
import {
  clearParkedSkillDraft,
  getParkedSkillDraft,
  setParkedSkillDraft,
} from "./skill-draft-store";
import { formatSkillContentSaveError, parseSkillHttpError } from "./skill-errors";
import { countUnicodeCodePoints, validateSkillMarkdownDraft } from "./skill-editor-validation";
import s from "./skill-editor-panel.module.css";

export interface SkillEditorPanelProps {
  skill: SkillInfo;
  displayName: string;
  /** Original SKILL.md baseline captured when editing began (preserved across draft park/restore). */
  baselineContent: string;
  /** Latest SKILL.md text observed on disk from `GET /api/skills/content`, if loaded. */
  latestDiskContent?: string | null;
  initialDraft?: string;
  capturedPath: string;
  latestContentPath?: string | null;
  profileName: string;
  profileOverride?: string | null;
  targetMissing?: boolean;
  targetReadOnly?: boolean;
  listStaleOrFailed?: boolean;
  listFetching?: boolean;
  listDataUpdatedAt?: number;
  restoredFromPark?: boolean;
  onDirtyChange: (dirty: boolean) => void;
  onSaved: (message: string) => void;
  onCancel: () => void;
  onRefetchSkills?: () => void;
}

export function SkillEditorPanel({
  skill,
  displayName,
  baselineContent,
  latestDiskContent,
  initialDraft,
  capturedPath,
  latestContentPath,
  profileName,
  profileOverride,
  targetMissing = false,
  targetReadOnly = false,
  listStaleOrFailed = false,
  listFetching = false,
  listDataUpdatedAt = 0,
  restoredFromPark = false,
  onDirtyChange,
  onSaved,
  onCancel,
  onRefetchSkills,
}: SkillEditorPanelProps) {
  const queryClient = useContext(QueryClientContext);
  const confirmApi = useOptionalConfirm();
  const updateContent = useUpdateSkillContent(profileOverride);
  const inFlightSave = useIsSkillSaveInFlight(profileName, skill.name);
  const unverified404Record = useSkillSaveUnverified404Record(profileName, skill.name);

  // Preserve parked draft/baseline even across an unexpected remount.
  const [baseline, setBaseline] = useState(
    () => getParkedSkillDraft(profileName, skill.name)?.baseline ?? baselineContent,
  );
  const [draft, setDraft] = useState(
    () => initialDraft ?? getParkedSkillDraft(profileName, skill.name)?.draft ?? baselineContent,
  );
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [liveDiskChangedContent, setLiveDiskChangedContent] = useState<string | null>(null);

  const savingRef = useRef(false);
  const mountedRef = useRef(true);
  const verifyControllerRef = useRef<AbortController | null>(null);
  const identityRef = useRef(`${profileName}::${skill.name}`);
  identityRef.current = `${profileName}::${skill.name}`;

  const isDirty = draft !== baseline;
  const effectiveSaving = saving || inFlightSave;
  const externallyModified =
    (latestDiskContent != null && latestDiskContent !== baseline) ||
    (liveDiskChangedContent != null && liveDiskChangedContent !== baseline);

  // Live snapshot ref so post-await checks always verify the latest list/path/editability state (R3 P0).
  const latestStateRef = useRef({
    skill,
    latestContentPath,
    capturedPath,
    listStaleOrFailed,
    targetMissing,
    targetReadOnly,
    listFetching,
    listDataUpdatedAt,
    profileName,
    externallyModified,
    baseline,
  });
  latestStateRef.current = {
    skill,
    latestContentPath,
    capturedPath,
    listStaleOrFailed,
    targetMissing,
    targetReadOnly,
    listFetching,
    listDataUpdatedAt,
    profileName,
    externallyModified,
    baseline,
  };

  const staticPathConflict = useMemo(
    () => detectSkillPathConflict(skill, latestContentPath, capturedPath),
    [capturedPath, latestContentPath, skill],
  );

  const skillsQueryState = queryClient?.getQueryState<SkillInfo[]>(["skills", profileName]);
  const qsStatus = skillsQueryState?.status;
  const qsFetchStatus = skillsQueryState?.fetchStatus;
  const qsDataUpdatedAt = skillsQueryState?.dataUpdatedAt ?? listDataUpdatedAt;
  const qsDataUpdateCount = skillsQueryState ? skillsQueryState.dataUpdateCount : null;

  // Clear persisted 404 unverified lock ONLY after a post-404 refresh completes cleanly and confirms target exists (R3/R4 P1-1).
  useEffect(() => {
    if (unverified404Record === null) return;
    if (listFetching || listStaleOrFailed || targetMissing) return;
    if (skillsQueryState && (qsStatus !== "success" || qsFetchStatus === "fetching")) return;
    const refreshedAfter404 =
      qsDataUpdatedAt > unverified404Record.dataUpdatedAt ||
      (unverified404Record.dataUpdateCount !== null &&
        qsDataUpdateCount !== null &&
        qsDataUpdateCount > unverified404Record.dataUpdateCount);
    if (refreshedAfter404) {
      clearSkillSaveUnverified404(profileName, skill.name);
    }
  }, [
    listFetching,
    listStaleOrFailed,
    profileName,
    qsDataUpdateCount,
    qsDataUpdatedAt,
    qsFetchStatus,
    qsStatus,
    skill.name,
    skillsQueryState,
    targetMissing,
    unverified404Record,
  ]);

  // If disk content refreshes while clean, sync both baseline and draft smoothly.
  useEffect(() => {
    if (latestDiskContent != null && latestDiskContent !== baseline && draft === baseline) {
      setBaseline(latestDiskContent);
      setDraft(latestDiskContent);
      setLiveDiskChangedContent(null);
    }
  }, [baseline, draft, latestDiskContent]);

  // Continuously park unsaved drafts in memory so external profile switches / flickers never lose edits.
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

  const targetUnverified =
    targetMissing || targetReadOnly || listStaleOrFailed || unverified404Record !== null;
  const saveBlockedByState =
    effectiveSaving || !isDirty || targetUnverified || Boolean(staticPathConflict);

  const handleSave = async () => {
    if (savingRef.current || inFlightSave || targetUnverified) return;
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
    const startConnKey = currentCoreConnectionKey();
    const startDispatchIdentity = currentCoreDispatchIdentity();

    // Fast synchronous pre-check before issuing network preflight (catches active fetching/drift immediately).
    const preCheck = verifySkillMutationTargetSync({
      mode: "save",
      queryClient,
      targetProfile,
      skillName: targetSkill,
      initialSkill: skill,
      fallbackLiveSkill: skill,
      fallbackListError: listStaleOrFailed,
      fallbackListFetching: listFetching,
      fallbackTargetMissing: targetMissing,
      fallbackTargetReadOnly: targetReadOnly,
      capturedPath,
      loadedContentPath: latestContentPath,
      freshPath: null,
      startConnectionKey: startConnKey,
      startDispatchIdentity,
      wasInitiallyEditable: !targetReadOnly,
    });
    if (!preCheck.ok) {
      const { message: preCheckMessage } = preCheck;
      setSaveError(preCheckMessage);
      if (preCheck.shouldRefetch) {
        onRefetchSkills?.();
      }
      return;
    }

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

    let putStarted = false;
    try {
      // P0 live pre-save path verification + synchronous QueryClient/runtime check right before PUT (R4 P0).
      let freshPath: string | null = null;
      let freshContent: string | null = null;
      if (
        hasSkillPathHints(queryClient, targetProfile, skill, latestContentPath, capturedPath) &&
        typeof fetchSkillContentFresh === "function"
      ) {
        const fresh = await fetchSkillContentFresh(targetSkill, targetProfile, controller.signal);
        if (verifyControllerRef.current === controller) {
          verifyControllerRef.current = null;
        }
        freshPath = fresh.path ?? null;
        freshContent = fresh.content;
      }

      const latest = latestStateRef.current;
      if (
        controller.signal.aborted ||
        !mountedRef.current ||
        latest.profileName !== targetProfile ||
        latest.skill.name !== targetSkill ||
        getProfileSwitchGeneration() !== startSoftGen
      ) {
        return;
      }

      const verifyContext: SkillMutationVerifyContext = {
        mode: "save",
        targetProfile,
        skillName: targetSkill,
        initialSkill: skill,
        fallbackLiveSkill: latest.skill,
        fallbackListError: latest.listStaleOrFailed,
        fallbackListFetching: latest.listFetching,
        fallbackTargetMissing: latest.targetMissing,
        fallbackTargetReadOnly: latest.targetReadOnly,
        capturedPath: latest.capturedPath,
        loadedContentPath: latest.latestContentPath,
        freshPath,
        startConnectionKey: startConnKey,
        startDispatchIdentity,
        wasInitiallyEditable: !targetReadOnly,
      };
      const verification = verifySkillMutationTargetSync({
        ...verifyContext,
        queryClient,
      });
      if (!verification.ok) {
        const { message: verifyMessage } = verification;
        setSaveError(verifyMessage);
        if (verification.shouldRefetch) {
          onRefetchSkills?.();
        }
        return;
      }
      if (
        freshContent !== null &&
        freshContent !== latest.baseline &&
        !latest.externallyModified
      ) {
        setLiveDiskChangedContent(freshContent);
        setSaveError("检测到磁盘上的 SKILL.md 在编辑期间已被更新，请确认内容后再次点击「保存修改」以覆盖。");
        return;
      }

      putStarted = true;
      await updateContent.mutateAsync(
        attachSkillVerifyContext(
          attachSkillSaveToken(
            {
              name: targetSkill,
              content: draft,
              profile: targetProfile,
            },
            slot.token,
          ),
          verifyContext,
        ),
      );

      if (
        isLatestSkillSaveSeq(slot.key, slot.seq) &&
        currentCoreConnectionKey() === startConnKey
      ) {
        const parked = getParkedSkillDraft(targetProfile, targetSkill);
        if (!parked || parked.draft === draft) {
          clearParkedSkillDraft(targetProfile, targetSkill);
        }
      }
      if (
        mountedRef.current &&
        identityRef.current === startIdentity &&
        getProfileSwitchGeneration() === startSoftGen &&
        currentCoreConnectionKey() === startConnKey
      ) {
        onDirtyChange(false);
        onSaved(`已保存「${displayName}」的 SKILL.md。`);
      }
    } catch (err) {
      if (err instanceof SkillTargetConflictError) {
        if (mountedRef.current && identityRef.current === startIdentity) {
          setSaveError(formatOperationError(err, "保存技能"));
          if (err.shouldRefetch) {
            onRefetchSkills?.();
          }
        }
        return;
      }
      const { status } = parseSkillHttpError(err);
      // When PUT ran with a real QueryClient, useUpdateSkillContent already recorded the 404
      // guard and issued a single exact invalidateQueries (avoiding duplicate/aborted GETs, R5 P2).
      // Only record & invalidate here for preflight GET 404s or mocked tests without QueryClient.
      const mutationHandled404 = putStarted && Boolean(queryClient);
      if ((putStarted || !controller.signal.aborted) && status === 404 && !mutationHandled404) {
        const qs = queryClient?.getQueryState<SkillInfo[]>(["skills", targetProfile]);
        markSkillSaveUnverified404ByKey(
          slot.key,
          qs?.dataUpdatedAt ?? latestStateRef.current.listDataUpdatedAt,
          qs ? qs.dataUpdateCount : null,
        );
        if (queryClient && currentCoreConnectionKey() === startConnKey) {
          void queryClient.invalidateQueries({ queryKey: ["skills", targetProfile], exact: true });
        }
      }
      if (
        (!putStarted && controller.signal.aborted) ||
        !mountedRef.current ||
        identityRef.current !== startIdentity ||
        getProfileSwitchGeneration() !== startSoftGen ||
        currentCoreConnectionKey() !== startConnKey
      ) {
        return;
      }
      const formatted = formatSkillContentSaveError(targetSkill, err);
      const { message: formattedMessage } = formatted;
      setSaveError(formattedMessage);
      if ((formatted.shouldRefetch || status === 404) && !queryClient) {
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
    if (isImeComposingKeyboardEvent(event)) return;
    if (event.key === "Escape") {
      if (savingRef.current || inFlightSave) return;
      event.preventDefault();
      void handleCancel();
      return;
    }
    if (matchesAction("editor.save", event)) {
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
          <span className={s.shortcutHint}>{getShortcutHint("editor.save")} 保存 · Esc 取消</span>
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
      ) : targetReadOnly ? (
        <Alert
          tone="warning"
          size="sm"
          actions={
            onRefetchSkills ? (
              <Button type="button" variant="outline" size="xs" onClick={onRefetchSkills}>
                刷新列表
              </Button>
            ) : undefined
          }
        >
          该技能当前处于只读/必选状态，已保留你的草稿以便复制挽救；恢复可编辑态后方可保存。
        </Alert>
      ) : listStaleOrFailed || unverified404Record !== null ? (
        <Alert
          tone="warning"
          size="sm"
          actions={
            onRefetchSkills ? (
              <Button type="button" variant="outline" size="xs" onClick={onRefetchSkills}>
                刷新列表
              </Button>
            ) : undefined
          }
        >
          技能列表尚未确认最新状态，已暂禁保存以防写入失效目标；请先刷新列表成功后再保存。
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
