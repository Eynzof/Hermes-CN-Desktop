// 任务详情：居中的两栏对话框。左栏是诊断、描述、结果、最新摘要和讨论区
// （评论 / 活动 / 运行记录 / 执行进程日志），右栏是属性和就地编辑。
// 移植自 NousResearch/hermes-agent apps/desktop/src/plugins/kanban/drawer.tsx
// （MIT，Copyright (c) 2025 Nous Research，全文见 legal/hermes-agent.MIT.txt）。

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChatArchiveIcon,
  ChatAttachIcon,
  ChatCopyIcon,
  ChatDeleteIcon,
  ChatEditIcon,
  ChatMoreIcon,
  CtrlArrowUpIcon,
  CtrlCloseIcon,
  DocUploadIcon,
  ImResetIcon,
  SysHelpIcon,
} from "@hermes/icons";
import { Button, CopyButton, LoadingState, Textarea } from "@hermes/shared-ui";
import { MarkdownText } from "@/components/chat/markdown-renderer";
import { isRemoteConnection } from "@/lib/transport";
import {
  $boardSlug,
  addComment,
  boardKeyPrefix,
  deleteTask,
  estimateTask,
  fetchLog,
  fetchProfiles,
  fetchTask,
  KANBAN_ATTACHMENT_MAX_BYTES,
  logKey,
  patchTask,
  profilesKey,
  reassignTask,
  reclaimTask,
  taskKey,
  uploadAttachment,
  useKanbanScope,
} from "@/lib/kanban/api";
import { ago, compactNumber, duration, errText, isAdminSummary, isLockedTarget, shortId } from "@/lib/kanban/format";
import { stripMarkdownPreview } from "@/lib/strip-markdown-preview";
import { useAtomValue } from "@/lib/kanban/store";
import { columnLabel, K, lockedReason } from "@/lib/kanban/text";
import { kanbanNotify } from "@/lib/kanban/toast";
import {
  SEVERITY_TONE,
  type Diagnostic,
  type DiagnosticAction,
  type KanbanAttachment,
  type KanbanEvent,
  type KanbanTaskDetail,
  type TaskEstimate,
  type WorkerLog,
} from "@/lib/kanban/types";
import { ModelOverrideField, overridePatch } from "./model-override";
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

/** task_events 一行 → 给人看的一句话；不认识的种类退回“种类 + key=value”。 */
export function eventText(event: KanbanEvent): { detail?: string; label: string } {
  let p: Record<string, unknown> = {};
  if (typeof event.payload === "string" && event.payload) {
    try {
      p = JSON.parse(event.payload) as Record<string, unknown>;
    } catch {
      return { label: event.kind.replace(/_/g, " "), detail: event.payload };
    }
  } else if (event.payload && typeof event.payload === "object") {
    p = event.payload as Record<string, unknown>;
  }
  const str = (key: string): null | string => {
    const value = p[key];
    return typeof value === "string" && value ? value : null;
  };
  const col = (key: string) => {
    const value = str(key);
    return value ? columnLabel(value) : null;
  };
  switch (event.kind) {
    case "created":
      return { label: K.evtCreated(col("status") ?? "", str("assignee") ?? "") };
    case "status": {
      const reason = str("reason");
      return {
        label: K.evtMovedTo(col("status") ?? "?"),
        detail: reason === "parent_reopened" ? K.evtParentReopened(str("parent") ?? "") : (reason ?? undefined),
      };
    }
    case "assigned": {
      const assignee = str("assignee");
      return { label: assignee ? K.evtAssignedTo(assignee) : K.evtUnassigned };
    }
    case "commented":
      return { label: K.evtCommentBy(str("author") ?? K.someone) };
    case "claimed":
      return { label: str("source_status") === "review" ? K.evtClaimedReview : K.evtClaimedWorker };
    case "spawned":
      return { label: K.evtWorkerStarted, detail: p.pid != null ? `pid ${String(p.pid)}` : undefined };
    case "completed":
      return { label: K.evtCompleted };
    case "blocked":
      return { label: K.evtBlocked, detail: str("reason") ?? undefined };
    case "unblocked":
      return { label: K.evtUnblocked(col("status") ?? "") };
    case "reclaimed":
      return { label: K.evtReclaimed, detail: str("reason") ?? undefined };
    case "specified":
      return { label: K.evtSpecified };
    case "promoted":
      return { label: K.evtPromoted };
    case "scheduled":
      return { label: K.evtScheduled, detail: str("reason") ?? undefined };
    case "archived":
      return { label: K.evtArchived };
    case "reprioritized":
      return { label: K.evtReprioritized(String(p.priority ?? "?")) };
    default: {
      const detail = Object.entries(p)
        .filter(([, value]) => value != null && typeof value !== "object")
        .map(([key, value]) => `${key}=${String(value)}`)
        .join(" ");
      return { label: event.kind.replace(/_/g, " "), detail: detail || undefined };
    }
  }
}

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

function WorkspaceValue({ kind, path }: { kind: null | string | undefined; path: string }) {
  return (
    <div className={s.workspaceValue}>
      <div className={s.workspaceText}>
        {kind && kind !== "dir" ? <span className={s.chip}>{kind}</span> : null}
        <span className={s.mono}>{path}</span>
      </div>
      <CopyButton text={path} variant="ghost" size="xs" aria-label="复制路径" copiedLabel="已复制">
        复制
      </CopyButton>
    </div>
  );
}

function Diagnostics({ items, onReclaim, onUnblock }: { items: Diagnostic[]; onReclaim: () => void; onUnblock: () => void }) {
  const act = (action: DiagnosticAction) => {
    if (action.kind === "reclaim") onReclaim();
    else if (action.kind === "unblock") onUnblock();
    else if (action.kind === "cli_hint") {
      void copyText(String(action.payload?.command ?? action.label));
      kanbanNotify({ kind: "info", message: K.commandCopied });
    }
  };
  return (
    <div className={s.stack}>
      {items.map((diag) => {
        const actions = diag.actions.filter(
          (action) => action.kind === "reclaim" || action.kind === "unblock" || action.kind === "cli_hint",
        );
        return (
          <Callout
            key={`${diag.kind}-${diag.last_seen_at}`}
            title={`${diag.title}${diag.count > 1 ? ` ×${diag.count}` : ""}`}
            tone={SEVERITY_TONE[diag.severity]}
          >
            <p className={s.preWrap}>{diag.detail}</p>
            {actions.length > 0 ? (
              <div className={s.row}>
                {actions.map((action) => (
                  <Button
                    key={`${action.kind}-${action.label}`}
                    size="xs"
                    variant={action.suggested ? "soft" : "outline"}
                    onClick={() => act(action)}
                    leadingIcon={action.kind === "cli_hint" ? <ChatCopyIcon size={12} /> : undefined}
                  >
                    {action.label}
                  </Button>
                ))}
              </div>
            ) : null}
          </Callout>
        );
      })}
    </div>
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
  onRequeue?: () => Promise<unknown>;
  onSubmit: (body: string) => Promise<unknown>;
  pending: boolean;
  running?: boolean;
}) {
  const [body, setBody] = useState("");
  const [postedNote, setPostedNote] = useState("");
  const trimmed = body.trim();
  const alreadyPosted = !!postedNote && postedNote === trimmed;
  const submit = async (requeue = false) => {
    if (!trimmed || pending || (alreadyPosted && !requeue)) return;
    try {
      // Posting a note and reclaiming its task are separate writes. Retry only the missing one.
      if (!alreadyPosted) await onSubmit(trimmed);
      if (requeue && onRequeue) {
        setPostedNote(trimmed);
        await onRequeue();
      }
      setPostedNote("");
      setBody((current) => current === body ? "" : current);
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

/**
 * 附件：上传到内核；本机内核时点文件名在 Finder / 资源管理器里选中它。不直接用系统
 * 程序打开：附件可能是智能体上传的可执行文件（.exe / .cmd / .command …）。
 */
function AttachmentsSection({
  attachments,
  onUpload,
  pending,
}: {
  attachments: KanbanAttachment[];
  onUpload: (file: File) => void;
  pending: boolean;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const canOpen = !isRemoteConnection() && typeof window.hermesDesktop?.revealKanbanAttachment === "function";
  return (
    <Section
      label={K.attachments(attachments.length)}
      action={
        <>
          <input
            hidden
            type="file"
            ref={fileRef}
            aria-label={K.uploadAttachment}
            data-testid="kanban-attachment-input"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (!file) return;
              if (file.size > KANBAN_ATTACHMENT_MAX_BYTES) {
                kanbanNotify({
                  kind: "warning",
                  message: K.attachmentTooLarge(file.name, KANBAN_ATTACHMENT_MAX_BYTES / (1024 * 1024)),
                });
                return;
              }
              onUpload(file);
            }}
          />
          <button
            type="button"
            className={s.iconButton}
            aria-label={K.uploadAttachment}
            title={K.uploadAttachment}
            disabled={pending}
            onClick={() => fileRef.current?.click()}
          >
            <DocUploadIcon size={12} />
          </button>
        </>
      }
    >
      {attachments.length > 0 ? (
        <ul className={s.attachmentList}>
          {attachments.map((attachment) => {
            const path = attachment.stored_path?.trim();
            return (
              <li key={attachment.id}>
                <button
                  type="button"
                  className={s.linkButton}
                  title={canOpen ? K.revealAttachment(attachment.filename) : attachment.filename}
                  disabled={!canOpen || !path}
                  onClick={() => {
                    if (path) {
                      void window.hermesDesktop?.revealKanbanAttachment?.({ path }).catch((err) =>
                        kanbanNotify({ kind: "error", message: errText(err) }),
                      );
                    }
                  }}
                >
                  <ChatAttachIcon size={12} aria-hidden="true" />
                  <span className={s.truncate}>{attachment.filename}</span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className={s.muted}>{K.noAttachments}</p>
      )}
    </Section>
  );
}

/** 用辅助模型粗估 token 数和复杂度（从不估钱）。会调模型，所以要点了才发。 */
function EstimateSection({ id }: { id: string }) {
  const [result, setResult] = useState<null | TaskEstimate>(null);
  const est = useMutation({
    mutationFn: () => estimateTask(id),
    onError: (err) => kanbanNotify({ kind: "error", message: errText(err) }),
    onSuccess: (r) => {
      if (r.ok) setResult(r);
      else kanbanNotify({ kind: "warning", message: r.reason || K.couldNotEstimate });
    },
  });
  useEffect(() => setResult(null), [id]);
  return (
    <Section label={K.estimate}>
      {result?.ok ? (
        <div className={s.stack}>
          <div className={s.row}>
            <span className={s.strongNumber}>
              ~{compactNumber(result.est_tokens)} {K.tokUnit}
            </span>
            {result.complexity ? <span className={s.muted}>· {K.complexity[result.complexity] ?? result.complexity}</span> : null}
            <Button size="xs" variant="ghost" loading={est.isPending} onClick={() => est.mutate()}>
              {K.reEstimate}
            </Button>
          </div>
          {result.rationale ? <p className={s.hint}>{result.rationale}</p> : null}
        </div>
      ) : (
        <div className={s.row}>
          <Button size="xs" variant="outline" loading={est.isPending} disabled={est.isPending} onClick={() => est.mutate()}>
            {est.isPending ? K.estimating : K.estimateEffort}
          </Button>
          <span className={s.hint} title={K.estimateTipLong}>
            {K.makesModelCall}
          </span>
        </div>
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
  onComment: (body: string) => Promise<unknown>;
  onRequeue: () => Promise<unknown>;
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
                    {outcome}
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
  columns,
  id,
  onClose,
  onOpen,
}: {
  columns: string[];
  id: null | string;
  onClose: () => void;
  onOpen: (id: string) => void;
}) {
  const qc = useQueryClient();
  const scope = useKanbanScope();
  const slug = useAtomValue($boardSlug);
  const defaultAssignee = useDefaultAssignee();

  // 事件流负责即时失效，这里的间隔只是没有事件流时的兜底。
  const { data: detail, error } = useQuery({
    enabled: !!id,
    queryFn: () => fetchTask(id!),
    queryKey: taskKey(scope, slug, id ?? ""),
    refetchInterval: 30_000,
  });
  const task = detail?.task;
  const running = task?.status === "running";
  const { data: log } = useQuery({
    enabled: !!id,
    queryFn: () => fetchLog(id!),
    queryKey: logKey(scope, slug, id ?? ""),
    refetchInterval: running ? 3_000 : 15_000,
  });

  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: taskKey(scope, slug, id!) });
    void qc.invalidateQueries({ queryKey: boardKeyPrefix(scope) });
  };

  // 乐观改状态；内核拒绝（工作流不允许）时回滚并提示。
  const moveMut = useMutation({
    mutationFn: ({ result, status }: { result?: string; status: string }) =>
      patchTask(id!, result ? { result, status } : { status }),
    onMutate: async ({ status }) => {
      await qc.cancelQueries({ queryKey: taskKey(scope, slug, id!) });
      const previous = qc.getQueryData<KanbanTaskDetail>(taskKey(scope, slug, id!));
      if (previous) qc.setQueryData(taskKey(scope, slug, id!), { ...previous, task: { ...previous.task, status } });
      return { previous };
    },
    onError: (err, _status, context) => {
      if (context?.previous) qc.setQueryData(taskKey(scope, slug, id!), context.previous);
      kanbanNotify({ kind: "error", message: errText(err) });
    },
    onSettled: invalidate,
  });

  const mutate = (fn: () => Promise<unknown>, onDone?: () => void) => () =>
    fn().then(
      () => {
        invalidate();
        onDone?.();
      },
      (err: unknown) => kanbanNotify({ kind: "error", message: errText(err) }),
    );

  const commentMut = useMutation({
    mutationFn: (body: string) => addComment(id!, body),
    onError: (err) => kanbanNotify({ kind: "error", message: errText(err) }),
    onSuccess: invalidate,
  });

  // 运行中任务的“附带备注重新入队”：发备注，再收回，调度器带着备注重跑。
  const requeueMut = useMutation({
    mutationFn: (taskId: string) => reclaimTask(taskId),
    onError: (err) => kanbanNotify({ kind: "error", message: errText(err) }),
    onSuccess: () => {
      kanbanNotify({ kind: "info", message: K.notePosted });
      invalidate();
    },
  });

  const uploadMut = useMutation({
    mutationFn: (file: File) => uploadAttachment(id!, file),
    onError: (err) => kanbanNotify({ kind: "error", message: errText(err) }),
    onSuccess: invalidate,
  });

  if (!id) return null;

  const errorMessage = error ? errText(error) : null;
  const linkTitles = new Map((detail?.link_tasks ?? []).map((linked) => [linked.id, linked.title]));

  const move = async (status: string) => {
    if (!task || status === task.status) return;
    if (isLockedTarget(status)) {
      kanbanNotify({ kind: "info", message: lockedReason(status) });
      return;
    }
    // 已有结果的卡原样带回去，不然内核会把它清空。
    let result = status === "done" ? keptResult(task) : undefined;
    if (status === "done" && needsCompletionNote(task)) {
      const note = await askCompletionNote();
      if (note === null) return;
      result = note;
    }
    moveMut.mutate({ result, status });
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
            <MenuItem onSelect={mutate(() => patchTask(task.id, { status: "archived" }), onClose)}>
              <ChatArchiveIcon size={12} aria-hidden="true" />
              {K.archive}
            </MenuItem>
            <MenuItem danger onSelect={mutate(() => deleteTask(task.id), onClose)}>
              <ChatDeleteIcon size={12} aria-hidden="true" />
              {K.delete}
            </MenuItem>
          </Menu>
        ) : null}
        <button type="button" className={s.iconButton} aria-label={K.close} title={K.close} onClick={onClose}>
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
                    onReclaim={() => void mutate(() => reclaimTask(task.id))()}
                    onUnblock={() =>
                      void mutate(
                        () => patchTask(task.id, { status: "ready" }),
                        () => kanbanNotify({ kind: "success", message: K.unblockedMessage(shortId(task.id)) }),
                      )()
                    }
                  />
                </Section>
              ) : null}
              <DescriptionSection
                key={`description:${task.id}`}
                body={task.body}
                onSave={(body) => patchTask(task.id, { body }).then(invalidate)}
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
                key={task.id}
                commentPending={commentMut.isPending || requeueMut.isPending}
                detail={detail}
                log={log ?? null}
                onComment={commentMut.mutateAsync}
                onRequeue={() => requeueMut.mutateAsync(task.id)}
                running={running}
              />
            </div>
            <aside className={s.drawerSide} aria-label="任务属性">
              <MetaRow label={K.assignee}>
                <AssigneeMenu current={task.assignee} onReassign={(profile) => void mutate(() => reassignTask(task.id, profile))()} />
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
                    {task.block_kind}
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
                  onChange={(next) => void mutate(() => patchTask(task.id, overridePatch(next)))()}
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
              <EstimateSection id={task.id} />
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
