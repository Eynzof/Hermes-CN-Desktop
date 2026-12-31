// 任务详情：居中的两栏对话框。左栏是诊断、描述、结果、最新摘要和讨论区
// （评论 / 活动 / 运行记录 / 执行进程日志），右栏是属性和就地编辑。
// 移植自 NousResearch/hermes-agent apps/desktop/src/plugins/kanban/drawer.tsx
// （MIT，Copyright (c) 2025 Nous Research，全文见 legal/hermes-agent.MIT.txt）。

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChatArchiveIcon,
  ChatCopyIcon,
  ChatDeleteIcon,
  ChatEditIcon,
  ChatMoreIcon,
  CtrlArrowUpIcon,
  CtrlCloseIcon,
  ImResetIcon,
  SysHelpIcon,
} from "@hermes/icons";
import { Button, LoadingState, Textarea } from "@hermes/shared-ui";
import { MarkdownText } from "@/components/chat/markdown-renderer";
import {
  addComment,
  boardKeyPrefix,
  boardsKey,
  deleteTask,
  estimateTask,
  fetchLog,
  fetchProfiles,
  fetchTask,
  getBoardEpoch,
  logKey,
  patchTask,
  profilesKey,
  reassignTask,
  reclaimTask,
  taskKey,
  uploadAttachment,
  useKanbanScope,
} from "@/lib/kanban/api";
import { ago, duration, errText, isAdminSummary, isLockedTarget, shortId } from "@/lib/kanban/format";
import { stripMarkdownPreview } from "@/lib/strip-markdown-preview";
import { useConfirm } from "@/lib/use-confirm";
import { useAtomValue } from "@/lib/kanban/store";
import { blockKindLabel, columnLabel, K, lockedReason, runOutcomeLabel } from "@/lib/kanban/text";
import { kanbanNotify } from "@/lib/kanban/toast";
import {
  SEVERITY_TONE,
  type KanbanTaskDetail,
  type WorkerLog,
} from "@/lib/kanban/types";
import {
  useKanbanBoardOwnership,
  type BoardOwnershipSnapshot,
  type KanbanBoardOwnership,
} from "./board-ownership";
import {
  $pendingTaskDeletes,
  captureTaskIdentity,
  isTaskDeleteLocked,
  reconcileBoardCachesFromDetail,
  releaseTaskDeleteLocks,
  singleTaskDeleteConfirmSpec,
  taskDeleteLockKey,
  tryAcquireTaskDeleteLocks,
  verifyTaskDetailBeforeDelete,
} from "./delete-confirm";
import { eventText } from "./event-text";
export { eventText } from "./event-text";
import { ModelOverrideField, overridePatch } from "./model-override";
import { AttachmentsSection, Diagnostics, EstimateSection, WorkspaceValue } from "./task-drawer-sections";
import {
  Avatar,
  Callout,
  cx,
  KanbanDialog,
  Menu,
  MenuItem,
  MenuSeparator,
  PriorityGlyph,
  Section,
  SegmentedControl,
  StatusMenu,
} from "./primitives";
import { askCompletionNote, keptResult, needsCompletionNote, useDefaultAssignee } from "./hooks";
import s from "./kanban.module.css";

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // 拿不到剪贴板就算了，提示照发。
  }
}

/** 任务描述、结果、摘要、评论都是智能体写的 Markdown，和聊天用同一个渲染器。 */
function TaskMarkdown({ text }: { text: string }) {
  return (
    <div className={s.markdown}>
      <MarkdownText text={text} />
    </div>
  );
}

function MetaRow({ children, label }: { children: ReactNode; label: string }) {
  return (
    <Section label={label}>
      <div className={s.metaValue}>{children}</div>
    </Section>
  );
}

/** 负责人就地改：点名字换人（会先收回正在跑的执行进程、清零连续失败）。 */
function AssigneeMenu({ current, onReassign }: { current: null | string | undefined; onReassign: (p: string) => void }) {
  const scope = useKanbanScope();
  const { data: roster } = useQuery({ queryKey: profilesKey(scope), queryFn: fetchProfiles, staleTime: 60_000 });
  return (
    <Menu
      label={K.assignee}
      trigger={
        <button type="button" className={s.inlineMenuButton} aria-label={`${K.assignee}：${current || K.unassigned}`}>
          {current ? (
            <>
              <Avatar name={current} size={16} />
              <span className={s.truncate}>{current}</span>
            </>
          ) : (
            <span className={s.muted}>{K.unassigned}</span>
          )}
        </button>
      }
    >
      {(roster?.profiles ?? []).map((profile) => (
        <MenuItem key={profile.name} checked={profile.name === current} onSelect={() => onReassign(profile.name)}>
          <Avatar name={profile.name} size={16} />
          {profile.name}
        </MenuItem>
      ))}
    </Menu>
  );
}

interface RequeueContext {
  snapshot: BoardOwnershipSnapshot;
  taskId: string;
}

/**
 * 评论框。任务在运行时执行进程会轮询评论，几秒内把新备注并进当前回合；
 * “附带备注重新入队”则是发备注并收回，让任务带着备注从头再跑。
 */
function CommentComposer({
  onRequeue,
  onSubmit,
  pending,
  running,
}: {
  onRequeue?: (context: RequeueContext) => Promise<boolean>;
  onSubmit: (body: string) => Promise<RequeueContext>;
  pending: boolean;
  running?: boolean;
}) {
  const [body, setBody] = useState("");
  const [posted, setPosted] = useState<{ context: RequeueContext; note: string } | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const trimmed = body.trim();
  const alreadyPosted = Boolean(posted && posted.note === trimmed);
  const submit = async (requeue = false) => {
    if (!trimmed || pending || (alreadyPosted && !requeue)) return;
    try {
      // Posting a note and reclaiming its task are separate writes. Carry the exact
      // (taskId, boardSnapshot) captured before commenting through both steps and retries.
      const context = alreadyPosted ? posted!.context : await onSubmit(trimmed);
      if (!mountedRef.current) return;
      if (requeue && onRequeue) {
        setPosted({ context, note: trimmed });
        const reclaimed = await onRequeue(context);
        if (!mountedRef.current || !reclaimed) return;
      }
      setPosted(null);
      setBody((current) => (current === body ? "" : current));
    } catch {
      // The mutation reports the error. Keep the draft available for retry.
    }
  };
  const empty = !trimmed || pending;
  const sendLabel = running ? K.send : K.comment;
  return (
    <div className={s.stack}>
      <div className={s.composer}>
        <Textarea
          rows={2}
          aria-label={running ? K.messageWorker : K.addComment}
          placeholder={running ? K.messageWorker : K.addComment}
          value={body}
          onChange={(event) => setBody(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void submit();
            }
          }}
        />
        <button type="button" className={s.composerSend} aria-label={sendLabel} title={sendLabel} disabled={empty || alreadyPosted} onClick={() => void submit()}>
          <CtrlArrowUpIcon size={16} />
        </button>
      </div>
      {running && onRequeue ? (
        <div className={s.rowBetween}>
          <span className={s.hint}>{alreadyPosted ? "备注已发送，重试只会重新入队。" : K.deliveredLive}</span>
          <Button size="xs" variant="outline" disabled={empty} onClick={() => void submit(true)} leadingIcon={<ImResetIcon size={12} />}>
            {K.requeueWithNote}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function DescriptionSection({ body, onSave }: { body: null | string | undefined; onSave: (body: string) => Promise<unknown> }) {
  const save = useMutation({ mutationFn: onSave });
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  return (
    <Section
      label={K.description}
      action={
        <button
          type="button"
          className={s.iconButton}
          disabled={save.isPending}
          aria-label={editing ? K.cancelEdit : K.editDescription}
          title={editing ? K.cancelEdit : K.editDescription}
          onClick={() => {
            setDraft(body ?? "");
            setEditing(!editing);
          }}
        >
          {editing ? <CtrlCloseIcon size={12} /> : <ChatEditIcon size={12} />}
        </button>
      }
    >
      {editing ? (
        <div className={s.stack}>
          <Textarea aria-label={K.description} disabled={save.isPending} rows={5} value={draft} onChange={(event) => setDraft(event.target.value)} />
          <div className={s.rowEnd}>
            <Button
              size="xs"
              variant="soft"
              loading={save.isPending}
              onClick={async () => {
                try {
                  await save.mutateAsync(draft);
                  setEditing(false);
                } catch (err) {
                  kanbanNotify({ kind: "error", message: errText(err) });
                }
              }}
            >
              {K.save}
            </Button>
          </div>
        </div>
      ) : body ? (
        <TaskMarkdown text={body} />
      ) : (
        <p className={s.muted}>{K.noDescription}</p>
      )}
    </Section>
  );
}

function LinkChips({ ids, linkTitles, onOpen }: { ids: string[]; linkTitles: Map<string, string>; onOpen: (id: string) => void }) {
  return (
    <div className={s.chips}>
      {ids.map((linked) => {
        const label = linkTitles.get(linked) || shortId(linked);
        return (
          <button key={linked} type="button" className={s.chipButton} title={label} onClick={() => onOpen(linked)}>
            {label}
          </button>
        );
      })}
    </div>
  );
}

type FeedTab = "activity" | "comments" | "log" | "runs";

/** 讨论区：评论（默认）/ 活动 / 运行记录 / 执行进程日志。只有评论时不显示切换。 */
function FeedTabs({
  commentPending,
  detail,
  log,
  onComment,
  onRequeue,
  running,
}: {
  commentPending: boolean;
  detail: KanbanTaskDetail;
  log: null | WorkerLog;
  onComment: (body: string) => Promise<RequeueContext>;
  onRequeue: (context: RequeueContext) => Promise<boolean>;
  running: boolean;
}) {
  const [selectedTab, setTab] = useState<FeedTab>("comments");
  const hasLog = !!log?.exists && !!log.content;
  const switchable = detail.events.length > 0 || detail.runs.length > 0 || hasLog;
  const tabs = (
    [
      { id: "comments", label: K.comments(detail.comments.length) },
      { id: "activity", label: K.activity(detail.events.length) },
      { id: "runs", label: K.runs(detail.runs.length) },
      { id: "log", label: K.workerLog },
    ] as Array<{ id: FeedTab; label: string }>
  ).filter(
    (t) => t.id === "comments" || (t.id === "activity" ? detail.events.length > 0 : t.id === "runs" ? detail.runs.length > 0 : hasLog),
  );
  const tab = tabs.some((item) => item.id === selectedTab) ? selectedTab : "comments";
  const help = (
    <span className={s.helpIcon} title={running ? K.commentsHelpRunning : K.commentsHelp} aria-label={running ? K.commentsHelpRunning : K.commentsHelp}>
      <SysHelpIcon size={12} />
    </span>
  );

  const body = (
    <div className={s.stack}>
      {tab === "comments" ? (
        <>
          {detail.comments.length > 0 ? (
            <ul className={s.comments} aria-label="评论">
              {detail.comments.map((comment) => (
                <li key={comment.id} className={s.comment}>
                  <div className={s.commentHead}>
                    <span className={s.commentAuthor}>{comment.author}</span>
                    <span className={s.muted}>{ago(comment.created_at)}</span>
                  </div>
                  <TaskMarkdown text={comment.body} />
                </li>
              ))}
            </ul>
          ) : null}
          <CommentComposer onRequeue={onRequeue} onSubmit={onComment} pending={commentPending} running={running} />
        </>
      ) : null}
      {tab === "activity" ? (
        <ul className={s.feedList} aria-label="活动">
          {detail.events.map((event) => {
            const { detail: extra, label } = eventText(event);
            return (
              <li key={event.id} className={s.feedRow}>
                <span>{label}</span>
                {extra ? (
                  <span className={cx(s.muted, s.truncate)} title={extra}>
                    {extra}
                  </span>
                ) : null}
                <span className={s.feedTime}>{ago(event.created_at)}</span>
              </li>
            );
          })}
        </ul>
      ) : null}
      {tab === "runs" ? (
        <ul className={s.feedList} aria-label="运行记录">
          {detail.runs.map((run) => {
            const outcome = run.outcome ?? run.status;
            const failed = ["crashed", "failed", "timed_out", "gave_up"].includes(outcome);
            return (
              <li key={run.id} className={s.runRow}>
                <div className={s.row}>
                  <span className={s.chip} data-tone={failed ? "danger" : undefined}>
                    {runOutcomeLabel(outcome)}
                  </span>
                  {run.profile ? <span className={s.muted}>{run.profile}</span> : null}
                  {duration(run.started_at, run.ended_at) ? <span className={s.muted}>{duration(run.started_at, run.ended_at)}</span> : null}
                  <span className={s.feedTime}>{ago(run.ended_at ?? run.started_at)}</span>
                </div>
                {run.error || run.summary ? (
                  <p className={cx(s.clamp2, run.error ? s.dangerText : s.muted)}>
                    {run.error ?? (stripMarkdownPreview(run.summary) || run.summary)}
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {tab === "log" && log ? <pre className={s.log}>{log.content}</pre> : null}
    </div>
  );

  if (!switchable) {
    return (
      <Section action={help} label={K.comments(detail.comments.length)}>
        {body}
      </Section>
    );
  }
  return (
    <section className={s.stack}>
      <div className={s.rowBetween}>
        <SegmentedControl label="讨论区" options={tabs} value={tab} onChange={setTab} />
        {help}
      </div>
      {body}
    </section>
  );
}

export function TaskDrawer({
  archived = false,
  boardSlug,
  columns,
  id,
  onClose,
  onOpen,
  ownership,
}: {
  archived?: boolean;
  boardSlug?: string;
  columns: string[];
  id: null | string;
  onClose: () => void;
  onOpen: (id: string) => void;
  ownership?: KanbanBoardOwnership;
}) {
  const qc = useQueryClient();
  const scope = useKanbanScope();
  const defaultAssignee = useDefaultAssignee();
  const { confirm } = useConfirm();
  const pendingTaskDeletes = useAtomValue($pendingTaskDeletes);
  const boardOwnership = useKanbanBoardOwnership(boardSlug, ownership);
  const effectiveBoardSlug = boardOwnership.boardSlug;
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const confirmingDeleteRef = useRef(false);
  const archivedViewGenRef = useRef(0);
  const prevArchivedRef = useRef(archived);
  if (prevArchivedRef.current !== archived) {
    prevArchivedRef.current = archived;
    archivedViewGenRef.current += 1;
  }
  const currentIdRef = useRef(id);
  currentIdRef.current = id;
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // 事件流负责即时失效，这里的间隔只是没有事件流时的兜底；归属看板未解析或已移除前不发请求。
  const detailQuery = useQuery({
    enabled: Boolean(id) && Boolean(effectiveBoardSlug) && boardOwnership.boardPresent,
    queryFn: async () => {
      const targetId = id!;
      const targetBoard = effectiveBoardSlug;
      const startEpoch = getBoardEpoch(targetBoard);
      const data = await fetchTask(targetId, targetBoard);
      if (getBoardEpoch(targetBoard) !== startEpoch) {
        throw new Error("看板状态已更新，正在重新加载。");
      }
      reconcileBoardCachesFromDetail(qc, scope, targetBoard, data);
      return data;
    },
    queryKey: taskKey(scope, effectiveBoardSlug, id ?? ""),
    refetchInterval: 30_000,
  });
  const detail = detailQuery.isPlaceholderData ? undefined : detailQuery.data;
  const error = detailQuery.error;
  const task = detail?.task;
  const running = task?.status === "running";
  const { data: log } = useQuery({
    enabled: Boolean(id) && Boolean(effectiveBoardSlug) && boardOwnership.boardPresent,
    queryFn: async () => {
      const targetId = id!;
      const targetBoard = effectiveBoardSlug;
      const startEpoch = getBoardEpoch(targetBoard);
      const data = await fetchLog(targetId, targetBoard);
      if (getBoardEpoch(targetBoard) !== startEpoch) {
        throw new Error("看板状态已更新，正在重新加载。");
      }
      return data;
    },
    queryKey: logKey(scope, effectiveBoardSlug, id ?? ""),
    refetchInterval: running ? 3_000 : 15_000,
  });

  const invalidate = (targetBoardSlug = effectiveBoardSlug, targetId = id) => {
    if (targetBoardSlug && targetId) {
      void qc.invalidateQueries({ queryKey: taskKey(scope, targetBoardSlug, targetId) });
    }
    void qc.invalidateQueries({ queryKey: boardKeyPrefix(scope) });
  };

  const requireOwnership = (): BoardOwnershipSnapshot => {
    const snapshot = boardOwnership.capture();
    if (!snapshot) throw new Error("无法确认当前看板归属，操作已取消。");
    return snapshot;
  };

  // 乐观改状态；内核拒绝（工作流不允许）时仅在同一看板代次且乐观值仍生效时回滚，全程按具体 boardSlug 隔离。
  const moveMut = useMutation({
    mutationFn: ({
      result,
      snapshot,
      status,
      taskId,
    }: {
      result?: string;
      snapshot: BoardOwnershipSnapshot;
      status: string;
      taskId: string;
    }) => patchTask(taskId, result ? { result, status } : { status }, snapshot.boardSlug),
    onMutate: async ({ snapshot, status, taskId }) => {
      const targetBoardSlug = snapshot.boardSlug;
      const key = taskKey(scope, targetBoardSlug, taskId);
      if (getBoardEpoch(targetBoardSlug) !== snapshot.epoch || !boardOwnership.isValid(snapshot)) {
        return { applied: false, key, optimistic: undefined as KanbanTaskDetail | undefined, previous: undefined as KanbanTaskDetail | undefined, snapshot };
      }
      await qc.cancelQueries({ queryKey: key });
      if (getBoardEpoch(targetBoardSlug) !== snapshot.epoch || !boardOwnership.isValid(snapshot)) {
        return { applied: false, key, optimistic: undefined as KanbanTaskDetail | undefined, previous: undefined as KanbanTaskDetail | undefined, snapshot };
      }
      const previous = qc.getQueryData<KanbanTaskDetail>(key);
      if (!previous) {
        return { applied: false, key, optimistic: undefined as KanbanTaskDetail | undefined, previous: undefined as KanbanTaskDetail | undefined, snapshot };
      }
      const applied = qc.setQueryData<KanbanTaskDetail>(key, { ...previous, task: { ...previous.task, status } });
      return { applied: Boolean(applied), key, optimistic: applied, previous, snapshot };
    },
    onError: (err, _vars, context) => {
      if (
        context?.applied &&
        context.previous &&
        getBoardEpoch(context.snapshot.boardSlug) === context.snapshot.epoch &&
        boardOwnership.isValid(context.snapshot) &&
        qc.getQueryData<KanbanTaskDetail>(context.key) === context.optimistic
      ) {
        qc.setQueryData(context.key, context.previous);
      }
      kanbanNotify({ kind: "error", message: errText(err) });
    },
    onSettled: (_data, _err, vars) => {
      if (getBoardEpoch(vars.snapshot.boardSlug) !== vars.snapshot.epoch || !boardOwnership.isValid(vars.snapshot)) {
        return;
      }
      invalidate(vars.snapshot.boardSlug, vars.taskId);
    },
  });

  const mutate = (fn: (targetBoardSlug: string) => Promise<unknown>, onDone?: () => void) => () => {
    const snapshot = boardOwnership.capture();
    if (!snapshot) {
      kanbanNotify({ kind: "error", message: "无法确认当前看板归属，操作已取消。" });
      return Promise.resolve();
    }
    const targetId = currentIdRef.current;
    return fn(snapshot.boardSlug).then(
      () => {
        invalidate(snapshot.boardSlug, targetId);
        if (boardOwnership.isValid(snapshot)) onDone?.();
      },
      (err: unknown) => kanbanNotify({ kind: "error", message: errText(err) }),
    );
  };

  const commentMut = useMutation({
    mutationFn: async (body: string): Promise<RequeueContext> => {
      const snapshot = requireOwnership();
      const targetId = currentIdRef.current;
      if (!targetId) throw new Error("任务不存在。");
      await addComment(targetId, body, snapshot.boardSlug);
      return { snapshot, taskId: targetId };
    },
    onError: (err) => kanbanNotify({ kind: "error", message: errText(err) }),
    onSuccess: ({ snapshot, taskId }) => invalidate(snapshot.boardSlug, taskId),
  });

  // 运行中任务的“附带备注重新入队”：复用发备注前捕获的同一 (taskId, snapshot)，
  // 若发备注期间切板/失主/抽屉关闭则直接中止，绝不向新看板发 /reclaim。
  const requeueMut = useMutation({
    mutationFn: async (context: RequeueContext) => {
      if (
        !mountedRef.current ||
        !boardOwnership.isMounted() ||
        currentIdRef.current !== context.taskId ||
        !boardOwnership.isValid(context.snapshot)
      ) {
        throw new Error("当前看板状态已变化，已取消重新入队。");
      }
      await reclaimTask(context.taskId, context.snapshot.boardSlug);
      return context;
    },
    onError: (err) => kanbanNotify({ kind: "error", message: errText(err) }),
    onSuccess: ({ snapshot, taskId }) => {
      kanbanNotify({ kind: "info", message: K.notePosted });
      invalidate(snapshot.boardSlug, taskId);
    },
  });

  const uploadMut = useMutation({
    mutationFn: async (file: File) => {
      const snapshot = requireOwnership();
      const targetId = currentIdRef.current;
      if (!targetId) throw new Error("任务不存在。");
      await uploadAttachment(targetId, file, snapshot.boardSlug);
      return { snapshot, targetId };
    },
    onError: (err) => kanbanNotify({ kind: "error", message: errText(err) }),
    onSuccess: ({ snapshot, targetId }) => invalidate(snapshot.boardSlug, targetId),
  });

  const deleteMut = useMutation({
    mutationFn: ({
      snapshot,
      taskId,
    }: {
      locks: string[];
      snapshot: BoardOwnershipSnapshot;
      taskId: string;
    }) => deleteTask(taskId, snapshot.boardSlug),
    onSuccess: (_data, vars) => {
      if (getBoardEpoch(vars.snapshot.boardSlug) !== vars.snapshot.epoch || !boardOwnership.isValid(vars.snapshot)) {
        return;
      }
      void qc.invalidateQueries({ queryKey: taskKey(scope, vars.snapshot.boardSlug, vars.taskId) });
      void qc.invalidateQueries({ queryKey: boardKeyPrefix(scope) });
      void qc.invalidateQueries({ queryKey: boardsKey(scope) });
      if (currentIdRef.current === vars.taskId) {
        onClose();
      }
    },
    onError: (err) => kanbanNotify({ kind: "error", message: errText(err) }),
    onSettled: (_data, _err, vars) => {
      releaseTaskDeleteLocks(vars.locks);
    },
  });

  const deleteLocked = Boolean(
    task && effectiveBoardSlug && pendingTaskDeletes.has(taskDeleteLockKey(effectiveBoardSlug, task.id)),
  );
  const deletePending = deleteMut.isPending || deleteLocked;

  const requestDelete = async () => {
    if (!task || detailQuery.isPlaceholderData || deletePending || confirmingDeleteRef.current) return;
    const targetId = task.id;
    const snapshot = boardOwnership.capture();
    if (!snapshot) {
      kanbanNotify({ kind: "error", message: "无法确认当前看板归属，已取消删除。" });
      return;
    }
    const expected = captureTaskIdentity(task);
    const confirmedArchived = archived;
    const confirmedArchivedGen = archivedViewGenRef.current;
    const isViewValid = () => archivedViewGenRef.current === confirmedArchivedGen;
    if (isTaskDeleteLocked(snapshot.boardSlug, targetId)) return;
    confirmingDeleteRef.current = true;
    setConfirmingDelete(true);
    try {
      const ok = await confirm(singleTaskDeleteConfirmSpec(expected.title || task.id, task.status));
      if (!ok || !mountedRef.current || !boardOwnership.isMounted() || currentIdRef.current !== targetId) return;
      if (!isViewValid()) {
        kanbanNotify({ kind: "info", message: "当前视图已切换，已取消删除。" });
        return;
      }
      const verified = await verifyTaskDetailBeforeDelete({
        archived: confirmedArchived,
        expected,
        isViewValid,
        ownership: boardOwnership,
        qc,
        scope,
        snapshot,
      });
      if (!mountedRef.current || currentIdRef.current !== targetId) return;
      if (!verified.ok) {
        if (verified.reason === "stale-owner") {
          kanbanNotify({ kind: "info", message: "当前看板状态已变化，已取消删除。" });
        } else if (verified.reason === "mismatch") {
          kanbanNotify({ kind: "info", message: "任务内容已更新，已取消删除，请重新确认。" });
        } else {
          kanbanNotify({ kind: "error", message: `核验待删任务失败，已取消删除：${errText(verified.error)}` });
        }
        return;
      }
      const locks = tryAcquireTaskDeleteLocks(snapshot.boardSlug, [targetId]);
      if (!locks) return;
      deleteMut.mutate({ taskId: targetId, snapshot, locks });
    } finally {
      confirmingDeleteRef.current = false;
      if (mountedRef.current) setConfirmingDelete(false);
    }
  };

  if (!id) return null;

  const errorMessage = error ? errText(error) : null;
  const linkTitles = new Map((detail?.link_tasks ?? []).map((linked) => [linked.id, linked.title]));

  const move = async (status: string) => {
    if (!task || status === task.status) return;
    const snapshot = boardOwnership.capture();
    if (!snapshot) {
      kanbanNotify({ kind: "error", message: "无法确认当前看板归属，操作已取消。" });
      return;
    }
    if (isLockedTarget(status)) {
      kanbanNotify({ kind: "info", message: lockedReason(status) });
      return;
    }
    // 已有结果的卡原样带回去，不然内核会把它清空。
    let result = status === "done" ? keptResult(task) : undefined;
    if (status === "done" && needsCompletionNote(task)) {
      const note = await askCompletionNote();
      if (note === null || getBoardEpoch(snapshot.boardSlug) !== snapshot.epoch || !boardOwnership.isValid(snapshot)) return;
      result = note;
    }
    moveMut.mutate({ result, snapshot, status, taskId: task.id });
  };

  const header = (
    <div className={s.drawerHeader}>
      {task ? <StatusMenu columns={columns} onMove={move} status={task.status} /> : null}
      <span className={s.mono} title={task?.id ?? id}>
        {shortId(task?.id ?? id)}
      </span>
      <div className={s.headerActions}>
        {task ? (
          <Menu
            align="end"
            label={K.taskActions}
            trigger={
              <button type="button" className={s.iconButton} aria-label={K.taskActions} title={K.taskActions}>
                <ChatMoreIcon size={16} />
              </button>
            }
          >
            <MenuItem
              onSelect={() => {
                void copyText(task.id);
                kanbanNotify({ kind: "info", message: K.copiedId(task.id) });
              }}
            >
              <ChatCopyIcon size={12} aria-hidden="true" />
              {K.copyTaskId}
            </MenuItem>
            <MenuItem
              onSelect={() => {
                void copyText(task.title || task.id);
                kanbanNotify({ kind: "info", message: K.copiedTitle });
              }}
            >
              <ChatCopyIcon size={12} aria-hidden="true" />
              {K.copyTitle}
            </MenuItem>
            <MenuSeparator />
            <MenuItem onSelect={mutate((targetBoard) => patchTask(task.id, { status: "archived" }, targetBoard), onClose)}>
              <ChatArchiveIcon size={12} aria-hidden="true" />
              {K.archive}
            </MenuItem>
            <MenuItem
              danger
              disabled={deletePending || confirmingDelete}
              onSelect={() => void requestDelete()}
            >
              <ChatDeleteIcon size={12} aria-hidden="true" />
              {deletePending ? "删除中…" : K.delete}
            </MenuItem>
          </Menu>
        ) : null}
        <button
          type="button"
          className={s.iconButton}
          aria-label={K.close}
          title={K.close}
          disabled={confirmingDelete || deletePending}
          onClick={() => {
            if (!confirmingDelete && !deletePending) onClose();
          }}
        >
          <CtrlCloseIcon size={16} />
        </button>
      </div>
    </div>
  );

  return (
    <KanbanDialog
      open
      onClose={onClose}
      wide="xl"
      title={task ? task.title || task.id : shortId(id)}
      header={header}
      preventClose={confirmingDelete || deletePending}
      testId="kanban-task-drawer"
    >
      <div className={s.drawerBody}>
        {errorMessage ? (
          <p className={s.dangerText} role="alert">
            {errorMessage}
          </p>
        ) : !detail || !task ? (
          <LoadingState label="正在读取任务…" />
        ) : (
          <div className={s.drawerColumns}>
            <div className={s.drawerMain}>
              {task.status === "ready" && !task.assignee && !defaultAssignee ? (
                <Callout title={K.readyUnassignedTitle} tone={SEVERITY_TONE.warning}>
                  <p className={s.hint}>{K.readyUnassignedBody}</p>
                </Callout>
              ) : null}
              {task.diagnostics && task.diagnostics.length > 0 ? (
                <Section label={K.diagnosticsN(task.diagnostics.length)}>
                  <Diagnostics
                    items={task.diagnostics}
                    onReclaim={() => void mutate((targetBoard) => reclaimTask(task.id, targetBoard))()}
                    onUnblock={() =>
                      void mutate(
                        (targetBoard) => patchTask(task.id, { status: "ready" }, targetBoard),
                        () => kanbanNotify({ kind: "success", message: K.unblockedMessage(shortId(task.id)) }),
                      )()
                    }
                  />
                </Section>
              ) : null}
              <DescriptionSection
                key={`description:${effectiveBoardSlug}:${boardOwnership.resetGen}:${task.id}`}
                body={task.body}
                onSave={async (body) => {
                  const snapshot = requireOwnership();
                  await patchTask(task.id, { body }, snapshot.boardSlug);
                  invalidate(snapshot.boardSlug, task.id);
                }}
              />
              {task.result ? (
                <Section label={K.result}>
                  <TaskMarkdown text={task.result} />
                </Section>
              ) : null}
              {task.latest_summary && !isAdminSummary(task.latest_summary) && task.latest_summary !== task.result ? (
                <Section label={K.latestSummary}>
                  <TaskMarkdown text={task.latest_summary} />
                </Section>
              ) : null}
              <FeedTabs
                key={`feed:${effectiveBoardSlug}:${boardOwnership.resetGen}:${task.id}`}
                commentPending={commentMut.isPending || requeueMut.isPending}
                detail={detail}
                log={log ?? null}
                onComment={commentMut.mutateAsync}
                onRequeue={async (context) => {
                  if (
                    !mountedRef.current ||
                    !boardOwnership.isMounted() ||
                    currentIdRef.current !== context.taskId ||
                    !boardOwnership.isValid(context.snapshot)
                  ) {
                    kanbanNotify({ kind: "info", message: "当前看板状态已变化，已取消重新入队。" });
                    return false;
                  }
                  await requeueMut.mutateAsync(context);
                  return true;
                }}
                running={running}
              />
            </div>
            <aside className={s.drawerSide} aria-label="任务属性">
              <MetaRow label={K.assignee}>
                <AssigneeMenu
                  current={task.assignee}
                  onReassign={(profile) => void mutate((targetBoard) => reassignTask(task.id, profile, targetBoard))()}
                />
              </MetaRow>
              {typeof task.priority === "number" ? (
                <MetaRow label={K.metaPriority}>
                  <PriorityGlyph priority={task.priority} />
                </MetaRow>
              ) : null}
              {task.tenant ? <MetaRow label={K.metaTenant}>{task.tenant}</MetaRow> : null}
              {task.status === "blocked" && task.block_kind ? (
                <MetaRow label={K.blockReason}>
                  <span className={s.dangerText} title={K.blockKindTip(task.block_kind)}>
                    {blockKindLabel(task.block_kind)}
                  </span>
                </MetaRow>
              ) : null}
              {typeof task.block_recurrences === "number" && task.block_recurrences > 0 ? (
                <MetaRow label={K.blockRecurrences}>
                  <span title={K.blockRecurrencesTip}>×{task.block_recurrences}</span>
                </MetaRow>
              ) : null}
              {typeof task.consecutive_failures === "number" && task.consecutive_failures > 0 ? (
                <MetaRow label={K.consecutiveFailures}>{task.consecutive_failures}</MetaRow>
              ) : null}
              {task.last_failure_error ? (
                <MetaRow label={K.lastFailureError}>
                  <span className={cx(s.mono, s.preWrap)}>{task.last_failure_error}</span>
                </MetaRow>
              ) : null}
              {task.workspace_path ? (
                <MetaRow label={K.workspace}>
                  <WorkspaceValue kind={task.workspace_kind} path={task.workspace_path} />
                </MetaRow>
              ) : null}
              <MetaRow label={K.model}>
                <ModelOverrideField
                  onChange={(next) =>
                    void mutate((targetBoard) => patchTask(task.id, overridePatch(next), targetBoard))()
                  }
                  value={{
                    effort: task.reasoning_effort ?? "",
                    model: task.model_override ?? "",
                    provider: task.provider_override ?? "",
                  }}
                />
              </MetaRow>
              {(["parents", "children"] as const).map((side) =>
                detail.links[side].length > 0 ? (
                  <MetaRow key={side} label={side === "parents" ? K.blockedBy : K.blocks}>
                    <LinkChips ids={detail.links[side]} linkTitles={linkTitles} onOpen={onOpen} />
                  </MetaRow>
                ) : null,
              )}
              {task.created_by ? <MetaRow label={K.metaCreatedBy}>{task.created_by}</MetaRow> : null}
              {ago(task.created_at) ? <MetaRow label={K.metaCreated}>{ago(task.created_at)}</MetaRow> : null}
              {running && task.worker_pid ? <MetaRow label={K.metaWorkerPid}>{task.worker_pid}</MetaRow> : null}
              <EstimateSection
                key={`estimate:${effectiveBoardSlug}:${boardOwnership.resetGen}:${task.id}`}
                boardSlug={effectiveBoardSlug}
                id={task.id}
                onEstimate={async () => {
                  const snapshot = requireOwnership();
                  return estimateTask(task.id, snapshot.boardSlug);
                }}
              />
              {Array.isArray(detail.attachments) ? (
                <AttachmentsSection
                  attachments={detail.attachments}
                  onUpload={(file) => uploadMut.mutate(file)}
                  pending={uploadMut.isPending}
                />
              ) : null}
            </aside>
          </div>
        )}
      </div>
    </KanbanDialog>
  );
}
