// 看板页（/kanban）：顶栏（数量、切换看板、筛选、搜索、编排设置、新建任务），
// 按内核 BOARD_COLUMNS 顺序排列的各列，拖动换列（指针拖动，见 pointer-drag.ts；乐观更新、内核校验工作流），
// ⌘/Ctrl 点击多选和底部批量操作条，右键菜单，以及任务详情。每次改动都会顺手推一下调度器。
// 移植自 NousResearch/hermes-agent apps/desktop/src/plugins/kanban/board.tsx
// （MIT，Copyright (c) 2025 Nous Research，全文见 legal/hermes-agent.MIT.txt）。

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChatDeleteIcon,
  ChatSearchIcon,
  CtrlCheckboxIcon,
  CtrlChevronLeftIcon,
  CtrlCloseIcon,
  CtrlPlusIcon,
  DocChecklistIcon,
  DocFilterIcon,
  DocLinkIcon,
  ImChatBubbleIcon,
  ImDisconnectIcon,
  ImNetworkIcon,
  NavExternalIcon,
  NavKanbanIcon,
  SysDebugIcon,
  SysGaugeIcon,
  SysWarnIcon,
} from "@hermes/icons";
import { Button, Input, LoadingState, Select, Textarea } from "@hermes/shared-ui";
import { TopBar } from "@/components/top-bar/top-bar";
import {
  $boardSlug,
  $collapsedLanes,
  $introDismissed,
  $lanesByProfile,
  boardKey,
  boardKeyPrefix,
  boardsKey,
  bulkTasks,
  createTask,
  deleteTask,
  estimateNew,
  fetchBoard,
  fetchBoards,
  fetchProfiles,
  patchTask,
  profilesKey,
  taskKey,
  useKanbanScope,
} from "@/lib/kanban/api";
import { ago, arcState, compactNumber, errText, isLockedTarget, shortId, type ArcState } from "@/lib/kanban/format";
import { createPortal } from "react-dom";
import { atom, useAtomValue } from "@/lib/kanban/store";
import { columnHelp, columnLabel, K, lockedReason } from "@/lib/kanban/text";
import { kanbanNotify } from "@/lib/kanban/toast";
import { stripMarkdownPreview } from "@/lib/strip-markdown-preview";
import { columnTone, type KanbanBoard, type KanbanTask, type TaskEstimate } from "@/lib/kanban/types";
import { BoardSwitcher } from "./board-switcher";
import {
  $completionRequest,
  $newTaskLane,
  askCompletionNote,
  keptResult,
  needsCompletionNote,
  planBulkCompletion,
  useDefaultAssignee,
  useOrchestration,
} from "./hooks";
import { EMPTY_OVERRIDE, ModelOverrideField, overrideCreateFields, type TaskModelOverride } from "./model-override";
import { OrchestrationPanel } from "./orchestration";
import {
  Avatar,
  ContextMenu,
  cx,
  Dot,
  Field,
  KanbanDialog,
  Menu,
  MenuItem,
  MenuSeparator,
  PriorityGlyph,
  RunClock,
  Switch,
} from "./primitives";
import {
  edgeAutoScroll,
  hitCachedTarget,
  snapshotTargetRects,
  targetAt,
  usePointerDrag,
  type CachedTargetRect,
  type DragPoint,
} from "./pointer-drag";
import { TaskDrawer } from "./task-drawer";
import s from "./kanban.module.css";

const MOD_LABEL = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl";

// ── 乐观改动（随后的刷新会对齐）──────────────────────────────────────────

export function moveCard(board: KanbanBoard, id: string, toStatus: string): KanbanBoard {
  let moved: KanbanTask | undefined;
  const columns = board.columns.map((col) => ({
    ...col,
    tasks: col.tasks.filter((task) => {
      if (task.id !== id) return true;
      moved = { ...task, status: toStatus };
      return false;
    }),
  }));
  if (!moved) return board;
  return {
    ...board,
    columns: columns.map((col) => (col.name === toStatus ? { ...col, tasks: [moved!, ...col.tasks] } : col)),
  };
}

export function removeCard(board: KanbanBoard, id: string): KanbanBoard {
  return { ...board, columns: board.columns.map((col) => ({ ...col, tasks: col.tasks.filter((t) => t.id !== id) })) };
}

/** 列折叠的“阶段”签名：每列空 / 非空。阶段一变，旧的手动覆盖作废。 */
export function lanePhaseSignature(columns: KanbanBoard["columns"]): string {
  return columns.map((col) => `${col.name}:${col.tasks.length === 0 ? "empty" : "full"}`).join("|");
}

/** 阶段变了的列去掉手动覆盖；没变化返回 null。 */
export function prunedLaneOverrides(
  previous: string,
  next: string,
  overrides: Record<string, boolean>,
): Record<string, boolean> | null {
  const before = new Map(previous.split("|").map((entry) => entry.split(":") as [string, string]));
  const out = { ...overrides };
  let changed = false;
  for (const entry of next.split("|")) {
    const [name, phase] = entry.split(":");
    const was = before.get(name);
    if (was !== undefined && was !== phase && name in out) {
      delete out[name];
      changed = true;
    }
  }
  return changed ? out : null;
}

// ── 卡片 ────────────────────────────────────────────────────────────────

function Meta({ children, icon }: { children: ReactNode; icon: ReactNode }) {
  return (
    <span className={s.meta}>
      {icon}
      {children}
    </span>
  );
}

function CardFooter({ arc, task }: { arc: ArcState | null; task: KanbanTask }) {
  const created = ago(task.created_at);
  const links = task.link_counts ? task.link_counts.parents + task.link_counts.children : 0;
  const fallback = useDefaultAssignee();
  const orchestrator = useOrchestration()?.resolved_orchestrator_profile ?? "";
  // 就绪又没负责人：配了默认负责人，调度器下一轮会自动分配，就说这个，别说“不会运行”。
  const unassignedReady = task.status === "ready" && !task.assignee;
  // 谁来处理排队的卡片：明确的负责人，否则就绪用默认负责人，分诊用编排者。
  const attached = task.assignee || (task.status === "ready" ? fallback : task.status === "triage" ? orchestrator : "");
  const tone = columnTone(task.status);

  return (
    <div className={s.cardFooter}>
      {arc === "queued" && attached ? (
        <span
          className={s.attached}
          style={{ color: tone }}
          title={
            task.status === "review"
              ? K.reviewChecking
              : task.assignee
                ? K.attachedTip(attached)
                : task.status === "triage"
                  ? K.orchestratorTip(attached)
                  : K.autoAssignTip(attached)
          }
        >
          <Avatar name={attached} size={16} />
          <span className={s.truncate}>
            {!task.assignee && "→ "}
            {attached}
          </span>
        </span>
      ) : task.assignee ? (
        <Avatar name={task.assignee} size={16} />
      ) : null}
      {arc === "running" ? (
        <span title={K.arcRunning}>
          <RunClock task={task} />
        </span>
      ) : null}
      {arc === "stale" ? (
        <span className={s.warnText} title={K.arcStale}>
          {K.noHeartbeat}
        </span>
      ) : null}
      {task.status === "blocked" && task.block_kind ? (
        <span className={cx(s.meta, s.dangerText)} title={K.blockKindTip(task.block_kind)}>
          <SysDebugIcon size={12} aria-hidden="true" />
          {task.block_kind}
        </span>
      ) : null}
      {unassignedReady && !fallback ? (
        <span className={cx(s.meta, s.warnText)} title={K.wontRunTip}>
          <ImDisconnectIcon size={12} aria-hidden="true" />
          {K.wontRun}
        </span>
      ) : null}
      <div className={s.cardFooterRight}>
        {typeof task.priority === "number" && task.priority > 0 ? <PriorityGlyph priority={task.priority} /> : null}
        {task.progress && task.progress.total > 0 ? (
          <Meta icon={<DocChecklistIcon size={12} aria-hidden="true" />}>
            {task.progress.done}/{task.progress.total}
          </Meta>
        ) : null}
        {task.comment_count ? <Meta icon={<ImChatBubbleIcon size={12} aria-hidden="true" />}>{task.comment_count}</Meta> : null}
        {links > 0 ? <Meta icon={<DocLinkIcon size={12} aria-hidden="true" />}>{links}</Meta> : null}
        {task.warnings && task.warnings.count > 0 ? (
          <span className={cx(s.meta, s.dangerText)}>
            <SysWarnIcon size={12} aria-hidden="true" />
            {task.warnings.count}
          </span>
        ) : null}
        {created && !task.assignee && !unassignedReady ? <span className={s.faint}>{created}</span> : null}
        <span className={cx(s.mono, s.faint)}>{shortId(task.id)}</span>
      </div>
    </div>
  );
}

function Card({
  columns,
  onDelete,
  onMove,
  onOpen,
  onToggleSelect,
  selected,
  task,
}: {
  columns: string[];
  onDelete: (id: string) => void;
  onMove: (id: string, status: string) => void;
  onOpen: (id: string) => void;
  onToggleSelect: (id: string) => void;
  selected: boolean;
  task: KanbanTask;
}) {
  const [dragging, setDragging] = useState(false);
  const dragStartRef = useRef<DragPoint | null>(null);
  const ghostRef = useRef<HTMLDivElement | null>(null);
  const columnRectsRef = useRef<CachedTargetRect[]>([]);
  const tone = columnTone(task.status);
  const scroll = useRef<ReturnType<typeof edgeAutoScroll> | null>(null);
  const resolveColumn = (point: DragPoint): null | string =>
    columnRectsRef.current.length > 0
      ? hitCachedTarget(columnRectsRef.current, point)
      : columnAt(point);
  const setOverColumn = (next: null | string) => {
    if ($dragOverColumn.get() !== next) $dragOverColumn.set(next);
  };
  const endDrag = () => {
    scroll.current?.stop();
    scroll.current = null;
    columnRectsRef.current = [];
    dragStartRef.current = null;
    setDragging(false);
    setOverColumn(null);
  };
  const { onClickCapture, onPointerDown } = usePointerDrag({
    onStart: (point) => {
      columnRectsRef.current = snapshotTargetRects("data-column");
      dragStartRef.current = point;
      scroll.current = edgeAutoScroll(
        () => document.querySelector<HTMLElement>("[data-kanban-lanes]"),
        (at) => {
          columnRectsRef.current = snapshotTargetRects("data-column");
          setOverColumn(resolveColumn(at));
        },
      );
      setDragging(true);
      setOverColumn(resolveColumn(point));
    },
    onMove: (point) => {
      scroll.current?.update(point);
      if (ghostRef.current) {
        ghostRef.current.style.transform = `translate3d(${point.x + 12}px, ${point.y + 12}px, 0)`;
      }
      setOverColumn(resolveColumn(point));
    },
    onDrop: (point) => {
      const target = resolveColumn(point);
      endDrag();
      // 放到锁定列（运行中 / 审查 / 已排期）也交给 onMove：它会提示原因。
      if (target && target !== task.status) onMove(task.id, target);
    },
    onCancel: endDrag,
  });
  const summary = stripMarkdownPreview(task.latest_summary || task.body) || (task.latest_summary || task.body);
  const fallback = useDefaultAssignee();
  const arc = arcState(task, fallback);

  return (
    <ContextMenu
      label={`${task.title || task.id} 的操作`}
      menu={
        <>
          <MenuItem onSelect={() => onOpen(task.id)}>
            <NavExternalIcon size={12} aria-hidden="true" />
            {K.open}
          </MenuItem>
          <MenuItem onSelect={() => onToggleSelect(task.id)}>
            {selected ? <CtrlCloseIcon size={12} aria-hidden="true" /> : <CtrlCheckboxIcon size={12} aria-hidden="true" />}
            {selected ? K.deselect : K.select(MOD_LABEL)}
          </MenuItem>
          <MenuSeparator />
          {columns
            .filter((name) => name !== task.status && !isLockedTarget(name))
            .map((name) => (
              <MenuItem key={name} onSelect={() => onMove(task.id, name)}>
                <Dot tone={columnTone(name)} size={8} />
                {K.moveTo(columnLabel(name))}
              </MenuItem>
            ))}
          <MenuSeparator />
          <MenuItem danger onSelect={() => onDelete(task.id)}>
            <ChatDeleteIcon size={12} aria-hidden="true" />
            {K.delete}
          </MenuItem>
        </>
      }
    >
      <div
        role="button"
        tabIndex={0}
        className={s.card}
        data-task-id={task.id}
        data-status={task.status}
        data-selected={selected ? "true" : undefined}
        data-dragging={dragging ? "true" : undefined}
        aria-label={task.title || task.id}
        aria-pressed={selected}
        style={{ "--kanban-tone": tone } as CSSProperties}
        onClick={(event) => (event.metaKey || event.ctrlKey ? onToggleSelect(task.id) : onOpen(task.id))}
        onClickCapture={onClickCapture}
        onPointerDown={onPointerDown}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            onOpen(task.id);
          }
        }}
      >
        {(arc === "running" || arc === "stale") && !dragging && !selected ? (
          <span aria-hidden="true" className={s.arc} data-stale={arc === "stale" ? "true" : undefined} />
        ) : null}
        <span className={s.cardTitle}>{task.title || task.id}</span>
        {summary ? <span className={s.cardSummary}>{summary}</span> : null}
        <CardFooter arc={arc} task={task} />
        {dragging && typeof document !== "undefined"
          ? createPortal(
              <div
                ref={ghostRef}
                aria-hidden="true"
                className={s.dragGhost}
                style={{
                  "--kanban-tone": tone,
                  transform: dragStartRef.current
                    ? `translate3d(${dragStartRef.current.x + 12}px, ${dragStartRef.current.y + 12}px, 0)`
                    : undefined,
                } as CSSProperties}
              >
                {task.title || task.id}
              </div>,
              document.body,
            )
          : null}
      </div>
    </ContextMenu>
  );
}

// ── 列 ──────────────────────────────────────────────────────────────────

const UNASSIGNED_LANE = "未分配";

/** 拖动中指针所在的列（列根元素带 data-column）。 */
const $dragOverColumn = atom<null | string>(null);

const columnAt = (point: DragPoint): null | string => targetAt(point, "data-column")?.dataset.column ?? null;

function Column({
  collapsed,
  column,
  columns,
  onAdd,
  onDelete,
  onMove,
  onOpen,
  onToggle,
  onToggleSelect,
  selected,
}: {
  collapsed: boolean;
  column: { name: string; tasks: KanbanTask[] };
  columns: string[];
  onAdd: (status: string) => void;
  onDelete: (id: string) => void;
  onMove: (id: string, status: string) => void;
  onOpen: (id: string) => void;
  onToggle: () => void;
  onToggleSelect: (id: string) => void;
  selected: ReadonlySet<string>;
}) {
  const over = useAtomValue($dragOverColumn) === column.name;
  const tone = columnTone(column.name);
  const label = columnLabel(column.name);
  const locked = isLockedTarget(column.name);
  const byProfile = useAtomValue($lanesByProfile);

  // “按档案分组”：运行中一列按负责人分组，一眼看出每个执行进程在干什么。
  const lanes = useMemo(() => {
    if (!byProfile || column.name !== "running" || column.tasks.length === 0) return null;
    const groups = new Map<string, KanbanTask[]>();
    for (const task of column.tasks) {
      const key = task.assignee || UNASSIGNED_LANE;
      groups.set(key, [...(groups.get(key) ?? []), task]);
    }
    return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [byProfile, column]);

  const renderCard = (task: KanbanTask) => (
    <Card
      columns={columns}
      key={task.id}
      onDelete={onDelete}
      onMove={onMove}
      onOpen={onOpen}
      onToggleSelect={onToggleSelect}
      selected={selected.has(task.id)}
      task={task}
    />
  );

  if (collapsed) {
    return (
      <button
        type="button"
        aria-label={K.expand(label)}
        className={s.rail}
        data-over={over && !locked ? "true" : undefined}
        data-column={column.name}
        onClick={onToggle}
      >
        <Dot tone={tone} />
        <span className={s.railLabel}>{label}</span>
        {column.tasks.length > 0 ? <span className={s.count}>{column.tasks.length}</span> : null}
      </button>
    );
  }

  return (
    <section
      className={s.column}
      data-over={over && !locked ? "true" : undefined}
      data-column={column.name}
      aria-label={`${label}（${column.tasks.length}）`}
    >
      <header className={s.columnHead}>
        <Dot tone={tone} />
        <span className={s.columnLabel} title={columnHelp(column.name)}>
          {label}
        </span>
        <span className={s.count}>{column.tasks.length}</span>
        <button type="button" className={cx(s.iconButton, s.columnCollapse)} aria-label={K.collapse(label)} title={K.collapse(label)} onClick={onToggle}>
          <CtrlChevronLeftIcon size={12} />
        </button>
      </header>
      <div className={s.columnBody}>
        {lanes
          ? lanes.map(([assignee, tasks]) => (
              <div className={s.lane} key={assignee}>
                <div className={s.laneHead}>
                  {assignee !== UNASSIGNED_LANE ? <Avatar name={assignee} size={16} /> : null}
                  {assignee}
                  <span className={s.count}>{tasks.length}</span>
                </div>
                {tasks.map(renderCard)}
              </div>
            ))
          : column.tasks.map(renderCard)}
        {/* 系统占用的列没有“+”：不能直接建到系统状态里。 */}
        {!locked ? (
          <button type="button" aria-label={K.newTaskIn(label)} className={s.laneAdd} onClick={() => onAdd(column.name)}>
            <CtrlPlusIcon size={12} />
          </button>
        ) : null}
        {column.tasks.length === 0 ? <div className={s.columnEmpty}>{K.empty}</div> : null}
      </div>
    </section>
  );
}

// ── 新建任务 ─────────────────────────────────────────────────────────────

const NO_PARENT = "__none__";
const PARKED = "__parked__";
const WORKSPACE_KINDS = ["scratch", "worktree", "dir"] as const;

function NewTaskDialog({
  onClose,
  parents,
  target,
}: {
  onClose: () => void;
  parents: Array<{ id: string; title: string }>;
  target: null | string;
}) {
  const qc = useQueryClient();
  const scope = useKanbanScope();
  const { data: roster } = useQuery({ queryKey: profilesKey(scope), queryFn: fetchProfiles, staleTime: 60_000 });
  // 只填标题也要能跑：“默认”在创建时落到编排设置的默认负责人（最终是当前档案）。
  // 搁置是显式选项，不是默认。
  const resolvedDefault = useOrchestration()?.resolved_default_assignee || "default";
  const selectedSlug = useAtomValue($boardSlug);
  const { data: boards } = useQuery({ queryKey: boardsKey(scope), queryFn: fetchBoards, staleTime: 30_000 });
  const currentBoard = boards?.boards.find((b) => b.slug === (selectedSlug || boards.current));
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

  const estMut = useMutation({
    mutationFn: () => estimateNew(title.trim(), bodyText.trim()),
    onError: (err) => kanbanNotify({ kind: "error", message: errText(err) }),
    onSuccess: (r) => {
      if (r.ok) setEstimate(r);
      else kanbanNotify({ kind: "warning", message: r.reason || K.couldNotEstimate });
    },
  });

  useEffect(() => {
    if (!target) return;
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
  }, [target, boardDefaultKind]);

  const submit = async () => {
    const trimmed = title.trim();
    if (!trimmed || !target || busy) return;
    setBusy(true);
    setError(null);
    try {
      const skillList = skills
        .split(/[,，]/)
        .map((item) => item.trim())
        .filter(Boolean);
      // 内核按 triage 标记决定状态（triage 或 ready）；和要建的列不同就再改一次，
      // 这样在哪一列点“+”就落在哪一列。
      const { task, warning } = await createTask({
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
      });
      if (task && task.status !== target) await patchTask(task.id, { status: target });
      // 调度器不在线之类的提醒：不是错误，但要让人知道。
      if (warning) kanbanNotify({ kind: "warning", message: warning });
      await qc.invalidateQueries({ queryKey: boardKeyPrefix(scope) });
      onClose();
    } catch (err) {
      setError(errText(err));
      setBusy(false);
    }
  };

  return (
    <KanbanDialog
      open={Boolean(target)}
      onClose={onClose}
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
          <Button variant="outline" onClick={onClose}>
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
                  {kind}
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

// ── 完成说明 ─────────────────────────────────────────────────────────────

/** 手动标完成时问一句完成说明（内核要求有结果才能完成），见 hooks.ts askCompletionNote。 */
function CompletionNoteDialog() {
  const request = useAtomValue($completionRequest);
  const [note, setNote] = useState("");

  useEffect(() => {
    if (request) setNote("");
  }, [request]);

  const settle = (value: null | string) => {
    if (!request) return;
    $completionRequest.set(null);
    request.resolve(value);
  };
  const trimmed = note.trim();

  return (
    <KanbanDialog
      open={!!request}
      onClose={() => settle(null)}
      title={request && request.count > 1 ? K.completionTitleMany(request.count) : K.completionTitle}
      footer={
        <>
          <Button variant="outline" onClick={() => settle(null)}>
            {K.cancel}
          </Button>
          <Button variant="solid" tone="accent" disabled={!trimmed} onClick={() => settle(trimmed)}>
            {K.markDone}
          </Button>
        </>
      }
    >
      <div className={s.dialogBody}>
        <label className={s.field}>
          <span className={s.fieldLabel}>{K.completionLabel}</span>
          <Textarea
            autoFocus
            aria-label={K.completionLabel}
            placeholder={K.completionPlaceholder}
            rows={4}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && trimmed) settle(trimmed);
            }}
          />
          <span className={s.hint}>{K.completionHint}</span>
        </label>
      </div>
    </KanbanDialog>
  );
}

// ── 说明、筛选、批量条 ──────────────────────────────────────────────────

/** 一次性的说明：这是调度队列，不是待办清单。收起后记住。 */
function Intro() {
  const dismissed = useAtomValue($introDismissed);
  if (dismissed) return null;
  return (
    <div className={s.intro} role="note">
      <p>{K.introBody}</p>
      <button type="button" className={s.linkButton} onClick={() => $introDismissed.set(true)}>
        {K.introGotIt}
      </button>
    </div>
  );
}

function FilterMenu({
  archived,
  assignee,
  board,
  onArchived,
  onAssignee,
  onTenant,
  tenant,
}: {
  archived: boolean;
  assignee: string;
  board: KanbanBoard;
  onArchived: (v: boolean) => void;
  onAssignee: (v: string) => void;
  onTenant: (v: string) => void;
  tenant: string;
}) {
  const active = Boolean(assignee || tenant || archived);
  const lanesByProfile = useAtomValue($lanesByProfile);
  return (
    <Menu
      label={K.filters}
      trigger={
        <button type="button" className={s.iconButton} data-active={active ? "true" : undefined} aria-label={K.filters} title={K.filters}>
          <DocFilterIcon size={16} />
        </button>
      }
    >
      <MenuItem checked={!assignee} onSelect={() => onAssignee("")}>
        {K.allProfiles}
      </MenuItem>
      {board.assignees.map((name) => (
        <MenuItem key={name} checked={assignee === name} onSelect={() => onAssignee(name)}>
          <Avatar name={name} size={16} />
          {name}
        </MenuItem>
      ))}
      {board.tenants.length > 0 ? (
        <>
          <MenuSeparator />
          <MenuItem checked={!tenant} onSelect={() => onTenant("")}>
            {K.allTenants}
          </MenuItem>
          {board.tenants.map((name) => (
            <MenuItem key={name} checked={tenant === name} onSelect={() => onTenant(name)}>
              {name}
            </MenuItem>
          ))}
        </>
      ) : null}
      <MenuSeparator />
      <MenuItem checked={archived} onSelect={() => onArchived(!archived)}>
        {K.showArchived}
      </MenuItem>
      <MenuItem checked={lanesByProfile} onSelect={() => $lanesByProfile.set(!lanesByProfile)}>
        {K.groupRunning}
      </MenuItem>
    </Menu>
  );
}

/**
 * 选中卡片后浮在底部的批量操作：移动 / 分配 / 归档 / 删除。走 POST /tasks/bulk，
 * 逐个应用、报告部分失败，失败的卡片保持选中。
 */
function SelectionBar({
  columns,
  onClear,
  onDone,
  selected,
  tasks,
}: {
  columns: string[];
  onClear: () => void;
  onDone: (failed: string[]) => void;
  selected: ReadonlySet<string>;
  /** 看板上的卡片，批量完成时看哪些已有结果。 */
  tasks: ReadonlyMap<string, KanbanTask>;
}) {
  const qc = useQueryClient();
  const scope = useKanbanScope();
  const { data: roster } = useQuery({ queryKey: profilesKey(scope), queryFn: fetchProfiles, staleTime: 60_000 });

  const finish = (failed: Array<{ error?: string; id: string }>) => {
    void qc.invalidateQueries({ queryKey: boardKeyPrefix(scope) });
    if (failed.length > 0) {
      kanbanNotify({ kind: "warning", message: K.bulkFailed(failed.length, selected.size, failed[0].error ?? K.refused) });
    }
    onDone(failed.map((f) => f.id));
  };
  const bulk = useMutation({
    mutationFn: (patch: Record<string, unknown>) => bulkTasks([...selected], patch),
    onError: (err) => kanbanNotify({ kind: "error", message: errText(err) }),
    onSuccess: (data) => finish(data.results.filter((r) => !r.ok)),
  });
  // 批量完成：已有结果的逐张带回原结果，缺结果的才用这次填的说明（见 planBulkCompletion）。
  const bulkComplete = useMutation({
    mutationFn: async ({ note, plan }: { note: string | undefined; plan: ReturnType<typeof planBulkCompletion> }) => {
      const failed: Array<{ error?: string; id: string }> = [];
      const collect = async (ids: string[], patch: Record<string, unknown>) => {
        if (ids.length === 0) return;
        try {
          const data = await bulkTasks(ids, patch);
          failed.push(...data.results.filter((r) => !r.ok));
        } catch (err) {
          failed.push(...ids.map((id) => ({ error: errText(err), id })));
        }
      };
      await Promise.all([
        ...plan.keep.map(async ({ id, result }) => {
          try {
            await patchTask(id, { result, status: "done" });
          } catch (err) {
            failed.push({ error: errText(err), id });
          }
        }),
        collect(plan.plain, { status: "done" }),
        note === undefined ? Promise.resolve() : collect(plan.missing, { result: note, status: "done" }),
      ]);
      return failed;
    },
    onSuccess: finish,
  });
  // 内核没有批量删除，逐个删，部分失败同样处理。
  const bulkDelete = useMutation({
    mutationFn: async () => {
      const ids = [...selected];
      const settled = await Promise.allSettled(ids.map((id) => deleteTask(id)));
      return ids.flatMap((id, i) => {
        const result = settled[i];
        return result.status === "rejected" ? [{ error: errText(result.reason), id }] : [];
      });
    },
    onSuccess: finish,
  });
  const busy = bulk.isPending || bulkDelete.isPending || bulkComplete.isPending;
  const moveSelected = async (status: string) => {
    if (status !== "done") {
      bulk.mutate({ status });
      return;
    }
    const plan = planBulkCompletion(selected, tasks);
    let note: string | undefined;
    if (plan.missing.length > 0) {
      const answer = await askCompletionNote(plan.missing.length);
      if (answer === null) return;
      note = answer;
    }
    bulkComplete.mutate({ note, plan });
  };

  return (
    <div className={s.selectionBarWrap}>
      <div className={s.selectionBar} role="toolbar" aria-label="批量操作">
        <span className={s.selectionCount}>{K.nSelected(selected.size)}</span>
        <Menu
          align="center"
          label={K.moveToShort}
          trigger={
            <Button size="xs" variant="ghost" disabled={busy}>
              {K.moveToShort}
            </Button>
          }
        >
          {columns
            .filter((name) => !isLockedTarget(name))
            .map((name) => (
              <MenuItem key={name} onSelect={() => void moveSelected(name)}>
                <Dot tone={columnTone(name)} size={8} />
                {columnLabel(name)}
              </MenuItem>
            ))}
        </Menu>
        <Menu
          align="center"
          label={K.assign}
          trigger={
            <Button size="xs" variant="ghost" disabled={busy}>
              {K.assign}
            </Button>
          }
        >
          {(roster?.profiles ?? []).map((profile) => (
            <MenuItem key={profile.name} onSelect={() => bulk.mutate({ assignee: profile.name, reclaim_first: true })}>
              <Avatar name={profile.name} size={16} />
              {profile.name}
            </MenuItem>
          ))}
          <MenuSeparator />
          <MenuItem onSelect={() => bulk.mutate({ assignee: "", reclaim_first: true })}>{K.unassignAction}</MenuItem>
        </Menu>
        <Button size="xs" variant="ghost" disabled={busy} onClick={() => bulk.mutate({ archive: true })}>
          {K.archive}
        </Button>
        <Button size="xs" variant="ghost" tone="danger" disabled={busy} onClick={() => bulkDelete.mutate()}>
          {K.delete}
        </Button>
        <button type="button" className={s.iconButton} aria-label={K.clearSelection} title={K.clearSelection} onClick={onClear}>
          <CtrlCloseIcon size={12} />
        </button>
      </div>
    </div>
  );
}

/** 按住空白处左右拖动列区（与官方 Dashboard 的平移一致）。 */
function useGrabScroll(ref: React.RefObject<HTMLDivElement | null>) {
  const [grabbing, setGrabbing] = useState(false);
  const onMouseDown = (event: ReactMouseEvent<HTMLDivElement>) => {
    const el = ref.current;
    if (!el || event.button !== 0 || event.target !== event.currentTarget) return;
    const startX = event.clientX;
    const startLeft = el.scrollLeft;
    setGrabbing(true);
    const move = (e: MouseEvent) => {
      el.scrollLeft = startLeft - (e.clientX - startX);
    };
    const up = () => {
      setGrabbing(false);
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };
  return { grabbing, onMouseDown };
}

// ── 页面 ────────────────────────────────────────────────────────────────

export function KanbanBoardPage() {
  const qc = useQueryClient();
  const scope = useKanbanScope();
  const slug = useAtomValue($boardSlug);
  const [archived, setArchived] = useState(false);

  // 事件流负责即时失效；这个间隔只是没有事件流时（连接断了等）的兜底。
  const { data: board, error } = useQuery({
    queryFn: () => fetchBoard(archived),
    queryKey: boardKey(scope, slug, archived),
    refetchInterval: 60_000,
  });

  const [openId, setOpenId] = useState<null | string>(null);
  const [addStatus, setAddStatus] = useState<null | string>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [tenant, setTenant] = useState("");
  const [assignee, setAssignee] = useState("");
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());

  // 命令面板发来的新建请求：页面接住后清掉，重新挂载不会再打开。
  const requestedLane = useAtomValue($newTaskLane);
  useEffect(() => {
    if (requestedLane === null) return;
    setAddStatus(requestedLane);
    $newTaskLane.set(null);
  }, [requestedLane]);

  const toggleSelect = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  };

  // 去掉已不在看板上的选中项，批量条的数字不能骗人。
  useEffect(() => {
    if (!board) return;
    const alive = new Set(board.columns.flatMap((col) => col.tasks.map((task) => task.id)));
    setSelected((prev) => {
      const kept = [...prev].filter((id) => alive.has(id));
      return kept.length === prev.size ? prev : new Set(kept);
    });
  }, [board]);

  useEffect(() => {
    if (selected.size === 0) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSelected(new Set());
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selected.size]);

  const columnNames = board?.columns.map((col) => col.name) ?? [];
  const tasksById = useMemo(
    () => new Map((board?.columns ?? []).flatMap((col) => col.tasks.map((task) => [task.id, task] as const))),
    [board],
  );
  const parentOptions = useMemo(
    () => board?.columns.flatMap((col) => col.tasks).map((task) => ({ id: task.id, title: task.title })) ?? [],
    [board],
  );

  // 前端筛选，与 Dashboard 一致（标题 / 描述 / id）。
  const filtered = useMemo(() => {
    if (!board) return null;
    const q = search.trim().toLowerCase();
    const keep = (task: KanbanTask) =>
      (!q || `${task.title} ${task.body ?? ""} ${task.id}`.toLowerCase().includes(q)) &&
      (!tenant || task.tenant === tenant) &&
      (!assignee || task.assignee === assignee);
    return { ...board, columns: board.columns.map((col) => ({ ...col, tasks: col.tasks.filter(keep) })) };
  }, [board, search, tenant, assignee]);

  const total = filtered?.columns.reduce((sum, col) => sum + col.tasks.length, 0) ?? 0;

  const moveMut = useMutation({
    mutationFn: ({ id, result, status }: { id: string; result?: string; status: string }) =>
      patchTask(id, result ? { result, status } : { status }),
    onMutate: async ({ id, status }) => {
      await qc.cancelQueries({ queryKey: boardKey(scope, slug, archived) });
      const previous = qc.getQueryData<KanbanBoard>(boardKey(scope, slug, archived));
      if (previous) qc.setQueryData(boardKey(scope, slug, archived), moveCard(previous, id, status));
      return { previous };
    },
    onError: (err, _vars, context) => {
      if (context?.previous) qc.setQueryData(boardKey(scope, slug, archived), context.previous);
      kanbanNotify({ kind: "error", message: errText(err) });
    },
    onSettled: (_data, _err, vars) => {
      void qc.invalidateQueries({ queryKey: boardKeyPrefix(scope) });
      void qc.invalidateQueries({ queryKey: taskKey(scope, slug, vars.id) });
    },
  });

  const deleteMut = useMutation({
    mutationFn: (id: string) => deleteTask(id),
    onMutate: async (id) => {
      await qc.cancelQueries({ queryKey: boardKey(scope, slug, archived) });
      const previous = qc.getQueryData<KanbanBoard>(boardKey(scope, slug, archived));
      if (previous) qc.setQueryData(boardKey(scope, slug, archived), removeCard(previous, id));
      return { previous };
    },
    onError: (err, _id, context) => {
      if (context?.previous) qc.setQueryData(boardKey(scope, slug, archived), context.previous);
      kanbanNotify({ kind: "error", message: errText(err) });
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: boardKeyPrefix(scope) }),
  });

  const onMove = async (id: string, status: string) => {
    const task = board?.columns.flatMap((col) => col.tasks).find((candidate) => candidate.id === id);
    if (!task || task.status === status) return;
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
    moveMut.mutate({ id, result, status });
  };

  const lanesRef = useRef<HTMLDivElement>(null);
  const { grabbing, onMouseDown } = useGrabScroll(lanesRef);

  // 列折叠：默认自动（空列收成竖条），只存和自动不同的覆盖。整个看板没卡片时
  // 不自动收：一排竖条什么也说明不了，新看板应该露出完整结构。
  const laneOverrides = useAtomValue($collapsedLanes);
  const boardHasWork = (board?.columns.reduce((sum, col) => sum + col.tasks.length, 0) ?? 0) > 0;
  // 覆盖只在该列当前的空 / 非空阶段内有效：阶段一翻，旧覆盖作废、回到自动。
  const lanePhase = filtered ? lanePhaseSignature(filtered.columns) : null;
  const [prevLanePhase, setPrevLanePhase] = useState<null | string>(null);
  useEffect(() => {
    if (lanePhase === null || lanePhase === prevLanePhase) return;
    setPrevLanePhase(lanePhase);
    if (prevLanePhase === null) return;
    const next = prunedLaneOverrides(prevLanePhase, lanePhase, $collapsedLanes.get());
    if (next) $collapsedLanes.set(next);
  }, [lanePhase, prevLanePhase]);

  const toggleLane = (name: string, auto: boolean) => {
    const overrides = { ...laneOverrides };
    const next = !(overrides[name] ?? auto);
    if (next === auto) delete overrides[name];
    else overrides[name] = next;
    $collapsedLanes.set(overrides);
  };

  const errorMessage = error ? errText(error) : null;

  return (
    <main className={s.page}>
      <TopBar
        title={K.title}
        sub={<span className={s.count}>{total}</span>}
      />
      <div className={s.toolbar}>
        <BoardSwitcher />
        {board ? (
          <FilterMenu
            archived={archived}
            assignee={assignee}
            board={board}
            onArchived={setArchived}
            onAssignee={setAssignee}
            onTenant={setTenant}
            tenant={tenant}
          />
        ) : null}
        <label className={s.search}>
          <ChatSearchIcon size={12} aria-hidden="true" />
          <input aria-label={K.filterCards} placeholder={K.filterCards} value={search} onChange={(event) => setSearch(event.target.value)} />
          {search ? (
            <button type="button" className={s.iconButton} aria-label="清除筛选" onClick={() => setSearch("")}>
              <CtrlCloseIcon size={12} />
            </button>
          ) : null}
        </label>
        <div className={s.toolbarActions}>
          <Button
            variant={settingsOpen ? "soft" : "outline"}
            size="sm"
            leadingIcon={<ImNetworkIcon size={16} aria-hidden="true" />}
            aria-pressed={settingsOpen}
            title={K.orchestrationSettings}
            onClick={() => setSettingsOpen(!settingsOpen)}
          >
            {K.orchestrationSettings}
          </Button>
          <Button variant="solid" tone="accent" size="sm" leadingIcon={<CtrlPlusIcon size={16} />} onClick={() => setAddStatus("triage")}>
            {K.newTask}
          </Button>
        </div>
      </div>

      {settingsOpen ? <OrchestrationPanel /> : null}
      {board ? <Intro /> : null}

      {errorMessage && !board ? (
        <div className={s.center}>
          <div className={s.errorBox} role="alert">
            <strong>看板读取失败</strong>
            <span>{errorMessage}</span>
          </div>
        </div>
      ) : !filtered ? (
        <div className={s.center}>
          <LoadingState label="正在读取看板…" />
        </div>
      ) : total === 0 ? (
        <div className={s.center}>
          <div className={s.empty}>
            <NavKanbanIcon size={20} aria-hidden="true" />
            <p>{search || tenant || assignee ? K.noMatch : K.noTasks}</p>
            <Button size="sm" variant="outline" leadingIcon={<CtrlPlusIcon size={12} />} onClick={() => setAddStatus("triage")}>
              {K.newTask}
            </Button>
          </div>
        </div>
      ) : (
        <div className={s.lanes} data-grabbing={grabbing ? "true" : undefined} data-kanban-lanes="" onMouseDown={onMouseDown} ref={lanesRef}>
          {filtered.columns.map((col) => {
            const auto = boardHasWork && col.tasks.length === 0;
            return (
              <Column
                collapsed={laneOverrides[col.name] ?? auto}
                column={col}
                columns={columnNames}
                key={col.name}
                onAdd={setAddStatus}
                onDelete={(id) => deleteMut.mutate(id)}
                onMove={onMove}
                onOpen={setOpenId}
                onToggle={() => toggleLane(col.name, auto)}
                onToggleSelect={toggleSelect}
                selected={selected}
              />
            );
          })}
        </div>
      )}

      {selected.size > 0 ? (
        <SelectionBar
          columns={columnNames}
          onClear={() => setSelected(new Set())}
          onDone={(failed) => setSelected(new Set(failed))}
          selected={selected}
          tasks={tasksById}
        />
      ) : null}

      <NewTaskDialog onClose={() => setAddStatus(null)} parents={parentOptions} target={addStatus} />
      <CompletionNoteDialog />
      <TaskDrawer columns={columnNames} id={openId} onClose={() => setOpenId(null)} onOpen={setOpenId} />
    </main>
  );
}
