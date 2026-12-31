import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SysGaugeIcon } from "@hermes/icons";
import { Button, Input, Select, Textarea } from "@hermes/shared-ui";
import {
  boardKeyPrefix,
  boardsKey,
  createTask,
  estimateNew,
  fetchBoards,
  fetchProfiles,
  getBoardEpoch,
  patchTask,
  profilesKey,
  useKanbanScope,
} from "@/lib/kanban/api";
import { compactNumber, errText } from "@/lib/kanban/format";
import { columnLabel, K, workspaceKindLabel } from "@/lib/kanban/text";
import { kanbanNotify } from "@/lib/kanban/toast";
import type { TaskEstimate } from "@/lib/kanban/types";
import type { BoardOwnershipSnapshot, KanbanBoardOwnership } from "./board-ownership";
import { useOrchestration } from "./hooks";
import { EMPTY_OVERRIDE, ModelOverrideField, overrideCreateFields, type TaskModelOverride } from "./model-override";
import { Field, KanbanDialog, Switch } from "./primitives";
import s from "./kanban.module.css";

const NO_PARENT = "__none__";
const PARKED = "__parked__";
const WORKSPACE_KINDS = ["scratch", "worktree", "dir"] as const;

/**
 * 新建任务弹窗：打开时绑定捕获到的 `openSnapshot`（看板 slug / gen / epoch），
 * 切板、看板消失或同 slug 重导入时自动关闭并清空草稿，提交前与可选状态补丁前均复核归属。
 */
export function NewTaskDialog({
  onClose,
  openId,
  openSnapshot,
  ownership,
  parents,
  target,
}: {
  onClose: (closingOpenId?: number) => void;
  openId: number | null;
  openSnapshot: BoardOwnershipSnapshot | null;
  ownership: KanbanBoardOwnership;
  parents: Array<{ id: string; title: string }>;
  target: null | string;
}) {
  const qc = useQueryClient();
  const scope = useKanbanScope();
  const { data: roster } = useQuery({ queryKey: profilesKey(scope), queryFn: fetchProfiles, staleTime: 60_000 });
  // 只填标题也要能跑：“默认”在创建时落到编排设置的默认负责人（最终是当前档案）。
  // 搁置是显式选项，不是默认。
  const resolvedDefault = useOrchestration()?.resolved_default_assignee || "default";
  const { data: boards } = useQuery({ queryKey: boardsKey(scope), queryFn: fetchBoards, staleTime: 30_000 });
  const boundSlug = openSnapshot?.boardSlug || ownership.boardSlug;
  const currentBoard = boards?.boards.find((b) => b.slug === boundSlug);
  const boardDefaultKind = currentBoard?.default_workspace_kind || "scratch";
  const boardDefaultDir = currentBoard?.default_workdir || "";
  const isTriage = target === "triage";

  const [title, setTitle] = useState("");
  const [bodyText, setBodyText] = useState("");
  const [assignee, setAssignee] = useState("");
  const [priority, setPriority] = useState("0");
  const [skills, setSkills] = useState("");
  const [workspaceKind, setWorkspaceKind] = useState<string>(boardDefaultKind);
  const [workspacePath, setWorkspacePath] = useState("");
  const [parent, setParent] = useState("");
  const [modelOverride, setModelOverride] = useState<TaskModelOverride>(EMPTY_OVERRIDE);
  const [goalMode, setGoalMode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<null | string>(null);
  const [estimate, setEstimate] = useState<null | TaskEstimate>(null);
  const mountedRef = useRef(true);
  const activeOpenIdRef = useRef<number | null>(target ? openId : null);
  activeOpenIdRef.current = target ? openId : null;
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const estMut = useMutation({
    mutationFn: () => estimateNew(title.trim(), bodyText.trim()),
    onError: (err) => kanbanNotify({ kind: "error", message: errText(err) }),
    onSuccess: (r) => {
      if (r.ok) setEstimate(r);
      else kanbanNotify({ kind: "warning", message: r.reason || K.couldNotEstimate });
    },
  });

  useEffect(() => {
    setTitle("");
    setBodyText("");
    setAssignee("");
    setPriority("0");
    setSkills("");
    setWorkspaceKind(boardDefaultKind);
    setWorkspacePath("");
    setParent("");
    setModelOverride(EMPTY_OVERRIDE);
    setGoalMode(false);
    setError(null);
    setBusy(false);
    setEstimate(null);
  }, [target, openId, openSnapshot?.boardSlug, openSnapshot?.gen, openSnapshot?.epoch, boardDefaultKind]);

  const submit = async () => {
    const trimmed = title.trim();
    if (!trimmed || !target || busy) return;
    const submitOpenId = openId;
    const submitSnapshot = openSnapshot;
    const stillOwnsDialog = () =>
      mountedRef.current &&
      activeOpenIdRef.current === submitOpenId &&
      Boolean(submitSnapshot) &&
      ownership.isValid(submitSnapshot!) &&
      getBoardEpoch(submitSnapshot!.boardSlug) === submitSnapshot!.epoch;

    if (!stillOwnsDialog()) {
      setError("当前看板状态已变化，操作已取消。");
      return;
    }
    const targetBoard = submitSnapshot!.boardSlug;
    setBusy(true);
    setError(null);
    try {
      const skillList = skills
        .split(/[,，]/)
        .map((item) => item.trim())
        .filter(Boolean);
      // 内核按 triage 标记决定状态（triage 或 ready）；和要建的列不同就再改一次，
      // 这样在哪一列点“+”就落在哪一列。
      const { task, warning } = await createTask(
        {
          assignee: assignee === PARKED ? undefined : assignee || resolvedDefault,
          body: bodyText.trim() || undefined,
          goal_mode: goalMode,
          parents: parent ? [parent] : undefined,
          priority: Number(priority) || 0,
          skills: skillList.length ? skillList : undefined,
          title: trimmed,
          triage: isTriage,
          workspace_kind: workspaceKind,
          ...overrideCreateFields(modelOverride),
          workspace_path: workspaceKind !== "scratch" && workspacePath.trim() ? workspacePath.trim() : undefined,
        },
        targetBoard,
      );
      if (task && task.status !== target && stillOwnsDialog()) {
        await patchTask(task.id, { status: target }, targetBoard);
      }
      // 调度器不在线之类的提醒：不是错误，但要让人知道。
      if (warning) kanbanNotify({ kind: "warning", message: warning });
      if (stillOwnsDialog()) {
        await qc.invalidateQueries({ queryKey: boardKeyPrefix(scope) });
        if (stillOwnsDialog()) {
          onClose(submitOpenId ?? undefined);
        }
      }
    } catch (err) {
      if (stillOwnsDialog()) {
        setError(errText(err));
        setBusy(false);
      }
    }
  };

  return (
    <KanbanDialog
      open={Boolean(target)}
      onClose={() => onClose(openId ?? undefined)}
      wide="lg"
      title={target ? K.newTaskIn(columnLabel(target)) : K.newTask}
      footer={
        <>
          <div className={s.footerLead}>
            {estimate?.ok ? (
              <>
                <span className={s.strongNumber} title={estimate.rationale || K.roughEstimate}>
                  ~{compactNumber(estimate.est_tokens)} {K.tokUnit}
                  {estimate.complexity ? ` · ${K.complexity[estimate.complexity] ?? estimate.complexity}` : ""}
                </span>
                <Button size="xs" variant="ghost" disabled={!title.trim() || estMut.isPending} loading={estMut.isPending} onClick={() => estMut.mutate()}>
                  {K.reEstimate}
                </Button>
              </>
            ) : (
              <Button
                size="xs"
                variant="ghost"
                title={K.estimateTip}
                leadingIcon={<SysGaugeIcon size={12} />}
                loading={estMut.isPending}
                disabled={!title.trim() || estMut.isPending}
                onClick={() => estMut.mutate()}
              >
                {estMut.isPending ? K.estimating : K.estimate}
              </Button>
            )}
          </div>
          <Button variant="outline" onClick={() => onClose(openId ?? undefined)}>
            {K.cancel}
          </Button>
          <Button variant="solid" tone="accent" disabled={!title.trim() || busy} onClick={() => void submit()}>
            {busy ? K.creating : K.createTask}
          </Button>
        </>
      }
    >
      <div className={s.dialogBody}>
        <Input
          autoFocus
          aria-label={K.titlePlaceholder}
          placeholder={isTriage ? K.titlePlaceholderTriage : K.titlePlaceholder}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void submit();
            }
          }}
        />
        <Textarea
          rows={3}
          aria-label={K.descPlaceholder}
          placeholder={K.descPlaceholder}
          value={bodyText}
          onChange={(event) => setBodyText(event.target.value)}
        />
        <div className={s.grid2}>
          <Field label={K.priority}>
            <Input type="number" value={priority} onChange={(event) => setPriority(event.target.value)} />
          </Field>
          <Field label={K.workspace}>
            <Select value={workspaceKind} onChange={(event) => setWorkspaceKind(event.target.value)}>
              {WORKSPACE_KINDS.map((kind) => (
                <option key={kind} value={kind}>
                  {workspaceKindLabel(kind)}
                  {kind === boardDefaultKind ? K.boardDefaultSuffix : ""}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        {workspaceKind !== "scratch" ? (
          <Field label={K.workspaceOverride}>
            <Input
              placeholder={boardDefaultDir || K.workspaceInherit}
              value={workspacePath}
              onChange={(event) => setWorkspacePath(event.target.value)}
            />
            <span className={s.hint}>{boardDefaultDir ? K.workspaceInheritDir(boardDefaultDir) : K.workspaceInheritGeneric}</span>
          </Field>
        ) : null}
        <Field label={K.assignee}>
          <Select
            value={assignee || NO_PARENT}
            onChange={(event) => setAssignee(event.target.value === NO_PARENT ? "" : event.target.value)}
          >
            <option value={NO_PARENT}>{K.defaultOption(resolvedDefault)}</option>
            {(roster?.profiles ?? [])
              .filter((profile) => profile.name !== resolvedDefault)
              .map((profile) => (
                <option key={profile.name} value={profile.name}>
                  {profile.name}
                </option>
              ))}
            <option value={PARKED}>{K.parkedOption}</option>
          </Select>
        </Field>
        <Field label={K.skills}>
          <Input placeholder={K.skillsPlaceholder} value={skills} onChange={(event) => setSkills(event.target.value)} />
        </Field>
        <div className={s.field}>
          <span className={s.fieldLabel}>{K.model}</span>
          <ModelOverrideField onChange={setModelOverride} value={modelOverride} />
          <span className={s.hint}>{K.modelHint}</span>
        </div>
        {parents.length > 0 ? (
          <Field label={K.parent}>
            <Select value={parent || NO_PARENT} onChange={(event) => setParent(event.target.value === NO_PARENT ? "" : event.target.value)}>
              <option value={NO_PARENT}>{K.noParent}</option>
              {parents.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.title || option.id}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
        <label className={s.switchLabel}>
          <Switch label={K.goalMode} checked={goalMode} onCheckedChange={setGoalMode} />
          {K.goalMode}
        </label>
        {error ? (
          <p className={s.dangerText} role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </KanbanDialog>
  );
}
