import { matchesAction } from "@/lib/keymap";
// 切换看板：下拉列出所有看板（带卡片数），可重命名、绑定项目、固定成标签、新建、
// 导出 / 导入、归档。固定的看板在旁边排成标签，可拖动或 Alt+左右键调整顺序。
// 移植自 NousResearch/hermes-agent apps/desktop/src/plugins/kanban/board-switcher.tsx、
// pinned-board-tabs.tsx、transfer.ts（MIT，Copyright (c) 2025 Nous Research，
// 全文见 legal/hermes-agent.MIT.txt）。

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChatDeleteIcon,
  ChatEditIcon,
  ChatPinIcon,
  ChatPinOffIcon,
  CtrlChevronDownIcon,
  CtrlPlusIcon,
  DocDownloadIcon,
  NavArtifactsIcon,
  NavKanbanIcon,
  UiSettingsIcon,
} from "@hermes/icons";
import { Button, Input, Select } from "@hermes/shared-ui";
import { isRemoteConnection } from "@/lib/transport";
import { useConfirm } from "@/lib/use-confirm";
import {
  $boardSlug,
  $pinnedBoards,
  archiveBoard,
  BoardArchiveError,
  type BoardProjectChoice,
  boardsKey,
  createBoard,
  evictBoardCaches,
  exportBoard,
  fetchAgentProjects,
  fetchBoards,
  importBoard,
  invalidateBoardLifetime,
  kanbanConnectionScope,
  movePinnedBoard,
  projectFields,
  projectsKey,
  runningTaskCount,
  setBoardPinned,
  updateBoard,
  useKanbanScope,
  withKanbanEventsPaused,
} from "@/lib/kanban/api";
import { boardSlugFromName, errText } from "@/lib/kanban/format";
import { useAtomValue } from "@/lib/kanban/store";
import { K } from "@/lib/kanban/text";
import { kanbanNotify } from "@/lib/kanban/toast";
import type { BoardMeta, KanbanAgentProject } from "@/lib/kanban/types";
import { FieldLabel, KanbanDialog, Menu, MenuItem, MenuLabel, MenuSeparator } from "./primitives";
import { targetAt, usePointerDrag, type DragPoint } from "./pointer-drag";
import s from "./kanban.module.css";

const NO_PROJECT = "__none__";
const NO_CHOICE: BoardProjectChoice = { id: "", profile: "" };
/** 与内核 kanban_db.DEFAULT_BOARD 一致：永远存在、不能归档的看板。 */
const DEFAULT_BOARD = "default";
const NO_PROJECTS: KanbanAgentProject[] = [];

// <select> 的值：`<智能体>/<项目 id>`（档案名里不会有 /）。
const choiceValue = (choice: BoardProjectChoice) => (choice.id ? `${choice.profile}/${choice.id}` : NO_PROJECT);

function choiceFromValue(value: string): BoardProjectChoice {
  const cut = value.indexOf("/");
  return value === NO_PROJECT || cut < 0 ? NO_CHOICE : { id: value.slice(cut + 1), profile: value.slice(0, cut) };
}

function byAgent(projects: readonly KanbanAgentProject[]): Array<[string, KanbanAgentProject[]]> {
  const groups = new Map<string, KanbanAgentProject[]>();
  for (const project of projects) groups.set(project.profile, [...(groups.get(project.profile) ?? []), project]);
  return [...groups];
}

/** 看板已存的项目换成选择项；早期看板没记归属时按 id 找（项目 id 全局唯一）。 */
function boardChoice(board: BoardMeta, projects: readonly KanbanAgentProject[]): BoardProjectChoice {
  if (!board.project_id) return NO_CHOICE;
  const profile = board.project_profile ?? projects.find((project) => project.id === board.project_id)?.profile;
  return profile === undefined ? NO_CHOICE : { id: board.project_id, profile };
}

function useAgentProjects(): KanbanAgentProject[] {
  const scope = useKanbanScope();
  const { data } = useQuery({
    queryKey: projectsKey(scope),
    queryFn: fetchAgentProjects,
    refetchOnMount: "always",
    staleTime: 30_000,
  });
  return data?.projects ?? NO_PROJECTS;
}

function ProjectPicker({ onChange, value }: { onChange: (choice: BoardProjectChoice) => void; value: BoardProjectChoice }) {
  const projects = useAgentProjects();
  return (
    <label className={s.field}>
      <FieldLabel>{K.project}</FieldLabel>
      <Select
        aria-label={K.project}
        value={choiceValue(value)}
        onChange={(event) => onChange(choiceFromValue(event.target.value))}
      >
        <option value={NO_PROJECT}>{K.noProject}</option>
        {byAgent(projects).map(([profile, items]) =>
          profile ? (
            <optgroup key={profile} label={profile}>
              {items.map((project) => (
                <option key={choiceValue(project)} value={choiceValue(project)}>
                  {project.name}
                </option>
              ))}
            </optgroup>
          ) : (
            items.map((project) => (
              <option key={choiceValue(project)} value={choiceValue(project)}>
                {project.name}
              </option>
            ))
          ),
        )}
      </Select>
      <span className={s.hint}>
        {K.projectHintPre}
        {K.projectHintCmd ? (
          <>
            <code>{K.projectHintCmd}</code>。
          </>
        ) : null}
      </span>
    </label>
  );
}

function useBoardWrite<T>(mutationFn: () => Promise<T>, onDone: (result: T) => void) {
  const qc = useQueryClient();
  const scope = useKanbanScope();
  return useMutation({
    mutationFn,
    onError: (err) => kanbanNotify({ kind: "error", message: errText(err) }),
    onSuccess: (result) => {
      void qc.invalidateQueries({ queryKey: boardsKey(scope) });
      onDone(result);
    },
  });
}

function BoardDialog({
  children,
  confirmLabel,
  disabled,
  onClose,
  onConfirm,
  open,
  title,
}: {
  children: ReactNode;
  confirmLabel: string;
  disabled: boolean;
  onClose: () => void;
  onConfirm: () => void;
  open: boolean;
  title: string;
}) {
  return (
    <KanbanDialog
      open={open}
      onClose={onClose}
      title={title}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            {K.cancel}
          </Button>
          <Button variant="solid" tone="accent" disabled={disabled} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className={s.dialogBody}>{children}</div>
    </KanbanDialog>
  );
}

function BoardNameField({
  onChange,
  onEnter,
  slug,
  value,
}: {
  onChange: (name: string) => void;
  onEnter: () => void;
  slug: string;
  value: string;
}) {
  return (
    <label className={s.field}>
      <FieldLabel>{K.name}</FieldLabel>
      <Input
        autoFocus
        aria-label={K.name}
        placeholder={K.boardNamePlaceholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) onEnter();
        }}
      />
      {slug ? <span className={s.hint}>{K.slug(slug)}</span> : null}
    </label>
  );
}

function NewBoardDialog({ onClose, open }: { onClose: () => void; open: boolean }) {
  const [name, setName] = useState("");
  const [project, setProject] = useState<BoardProjectChoice>(NO_CHOICE);
  // 中文名拼不出 slug 时用 board-<时间>；时间在打开时定下来，输入过程中 slug 不跳。
  const [openedAt, setOpenedAt] = useState(() => Date.now());
  const slug = boardSlugFromName(name, openedAt);

  useEffect(() => {
    if (open) {
      setName("");
      setProject(NO_CHOICE);
      setOpenedAt(Date.now());
    }
  }, [open]);

  const create = useBoardWrite(
    () => createBoard(slug, name.trim(), project.id ? project : undefined),
    (result) => {
      $boardSlug.set(result.board.slug);
      onClose();
    },
  );

  return (
    <BoardDialog
      confirmLabel={K.createBoard}
      disabled={!slug || create.isPending}
      onClose={onClose}
      onConfirm={() => create.mutate()}
      open={open}
      title={K.newBoard}
    >
      <BoardNameField onChange={setName} onEnter={() => slug && !project.id && create.mutate()} slug={slug} value={name} />
      <ProjectPicker onChange={setProject} value={project} />
    </BoardDialog>
  );
}

function RenameBoardDialog({ board, onClose }: { board: BoardMeta | null; onClose: () => void }) {
  const [name, setName] = useState("");
  const slug = board?.slug ?? "";
  useEffect(() => {
    if (board) setName(board.name || board.slug);
  }, [board]);
  const save = useBoardWrite(() => updateBoard(slug, { name: name.trim() }), onClose);
  const disabled = !name.trim() || save.isPending;
  return (
    <BoardDialog
      confirmLabel={K.save}
      disabled={disabled}
      onClose={onClose}
      onConfirm={() => save.mutate()}
      open={Boolean(board)}
      title={K.renameBoardTitle}
    >
      <BoardNameField onChange={setName} onEnter={() => !disabled && save.mutate()} slug={slug} value={name} />
    </BoardDialog>
  );
}

function BoardSettingsDialog({ board, onClose }: { board: BoardMeta | null; onClose: () => void }) {
  const projects = useAgentProjects();
  const [project, setProject] = useState<BoardProjectChoice>(NO_CHOICE);
  // 用户选过之后，项目列表刷新不能覆盖他的选择。
  const [edited, setEdited] = useState(false);
  const slug = board?.slug ?? "";
  useEffect(() => setEdited(false), [board]);
  useEffect(() => {
    if (board && !edited) setProject(boardChoice(board, projects));
  }, [board, edited, projects]);
  const save = useBoardWrite(() => updateBoard(slug, projectFields(project)), onClose);
  return (
    <BoardDialog
      confirmLabel={K.save}
      disabled={save.isPending}
      onClose={onClose}
      onConfirm={() => save.mutate()}
      open={Boolean(board)}
      title={board ? K.boardSettingsFor(board.name || board.slug) : K.settingsDots}
    >
      {board?.project_owner_missing && board.project_profile ? (
        <p className={s.warnText} role="status">
          {K.projectOwnerMissing(board.project_profile)}
        </p>
      ) : null}
      <ProjectPicker
        onChange={(choice) => {
          setEdited(true);
          setProject(choice);
        }}
        value={project}
      />
    </BoardDialog>
  );
}

/** 固定的看板标签。拖动或 Alt+左右键排序；点了才切换。已不存在的看板的固定项保留但不显示。 */
function PinnedBoardTabs({
  boards,
  currentSlug,
  serverCurrent,
}: {
  boards: BoardMeta[];
  currentSlug: string;
  serverCurrent: string;
}) {
  const pinned = useAtomValue($pinnedBoards);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const visible = pinned.flatMap((slug) => boards.filter((meta) => meta.slug === slug));
  if (!visible.length) return null;
  return (
    <div role="group" aria-label={K.pinnedBoards} className={s.pinnedTabs}>
      {visible.map((board, index) => (
        <PinnedTab
          key={board.slug}
          board={board}
          current={board.slug === currentSlug}
          dropTarget={dropTarget === board.slug}
          neighbor={(step) => visible[index + step]?.slug}
          onDropTarget={setDropTarget}
          serverCurrent={serverCurrent}
        />
      ))}
    </div>
  );
}

const pinnedSlugAt = (point: DragPoint): null | string => targetAt(point, "data-pinned-slug")?.dataset.pinnedSlug ?? null;

/** 一个固定标签：指针拖动排序（见 pointer-drag.ts，Windows 上 HTML5 拖放不可用）。 */
function PinnedTab({
  board,
  current,
  dropTarget,
  neighbor,
  onDropTarget,
  serverCurrent,
}: {
  board: BoardMeta;
  current: boolean;
  dropTarget: boolean;
  neighbor: (step: number) => string | undefined;
  onDropTarget: (slug: string | null) => void;
  serverCurrent: string;
}) {
  // 拖动开始时的连接：换了连接再放下，不能去改另一个内核的固定项。
  const scope = useRef<string | null>(null);
  const target = (point: DragPoint) => {
    const slug = pinnedSlugAt(point);
    return slug && slug !== board.slug ? slug : null;
  };
  const { onClickCapture, onPointerDown } = usePointerDrag({
    onStart: (point) => {
      scope.current = kanbanConnectionScope();
      onDropTarget(target(point));
    },
    onMove: (point) => onDropTarget(target(point)),
    onDrop: (point) => {
      const to = target(point);
      onDropTarget(null);
      if (to && scope.current === kanbanConnectionScope()) movePinnedBoard(board.slug, to);
      scope.current = null;
    },
    onCancel: () => {
      onDropTarget(null);
      scope.current = null;
    },
  });
  return (
    <button
      type="button"
      title={K.pinnedBoardsHint}
      aria-pressed={current}
      className={s.pinnedTab}
      data-drop-target={dropTarget ? "true" : undefined}
      data-pinned-slug={board.slug}
      onClick={() => $boardSlug.set(board.slug === serverCurrent ? "" : board.slug)}
      onClickCapture={onClickCapture}
      onPointerDown={onPointerDown}
      onKeyDown={(event) => {
        if (!matchesAction("board.move", event)) return;
        event.preventDefault();
        event.stopPropagation();
        const to = neighbor(event.key === "ArrowLeft" ? -1 : 1);
        if (to) movePinnedBoard(board.slug, to);
      }}
    >
      <span className={s.truncate}>{board.name || board.slug}</span>
    </button>
  );
}

const joinPath = (dir: string, file: string) => {
  const sep = dir.includes("\\") && !dir.includes("/") ? "\\" : "/";
  return dir.endsWith(sep) ? `${dir}${file}` : `${dir}${sep}${file}`;
};

export function BoardSwitcher() {
  const qc = useQueryClient();
  const scope = useKanbanScope();
  const { confirm, prompt } = useConfirm();
  const slug = useAtomValue($boardSlug);
  const pinned = useAtomValue($pinnedBoards);
  const { data: boards } = useQuery({ queryFn: fetchBoards, queryKey: boardsKey(scope), staleTime: 30_000 });
  const [adding, setAdding] = useState(false);
  const [settingsFor, setSettingsFor] = useState<BoardMeta | null>(null);
  const [renameFor, setRenameFor] = useState<BoardMeta | null>(null);

  const currentSlug = slug || boards?.current || "";
  const current = useMemo(() => boards?.boards.find((meta) => meta.slug === currentSlug), [boards, currentSlug]);

  // 归档而不是删除，误点也能找回；内核把当前看板退回 default，这边也跟着清掉选择。
  // 有任务在跑先说清楚：执行进程占着看板文件夹，Windows 上改不了名，删不掉。
  const archive = async (target: BoardMeta) => {
    const running = await runningTaskCount(target.slug);
    const ok = await confirm({
      title: K.deleteBoardTitle(target.name || target.slug),
      body: running ? (
        <>
          <p>{K.deleteBoardConfirm}</p>
          <p>{K.deleteBoardRunning(running)}</p>
        </>
      ) : (
        K.deleteBoardConfirm
      ),
      confirmLabel: K.delete,
      danger: true,
    });
    if (!ok) return;
    try {
      // 事件流整个关着，直到选择换到别的看板：不在已归档的看板上重开一次。
      await withKanbanEventsPaused(async () => {
        const result = await archiveBoard(target.slug);
        invalidateBoardLifetime(target.slug);
        evictBoardCaches(qc, scope, target.slug);
        $boardSlug.set("");
        setBoardPinned(target.slug, false);
        kanbanNotify({ kind: "success", message: K.boardArchived(result.new_path) });
      });
    } catch (err) {
      kanbanNotify({
        kind: "error",
        message: err instanceof BoardArchiveError ? K.boardArchiveFailed : errText(err),
      });
    } finally {
      void qc.invalidateQueries({ queryKey: boardsKey(scope) });
    }
  };

  const canTransfer = !isRemoteConnection();
  // 导出 / 导入交换的是内核所在机器上的路径：桌面端用系统选择框，浏览器里手填。
  const runExport = async (target: string) => {
    if (!canTransfer) return;
    let output: string | null = null;
    const pickDirectory = window.hermesDesktop?.pickDirectory;
    if (typeof pickDirectory === "function") {
      try {
        const picked = await pickDirectory();
        if (!picked.canceled && picked.paths[0]) output = joinPath(picked.paths[0], `${target}.tar.gz`);
      } catch (err) {
        kanbanNotify({ kind: "error", message: errText(err) });
        return;
      }
    } else {
      output = await prompt({
        title: K.exportBoardTitle,
        input: { label: "导出到（内核所在机器上的路径）", initialValue: `${target}.tar.gz` },
        confirmLabel: "导出",
      });
    }
    if (!output?.trim()) return;
    try {
      const result = await exportBoard(target, output.trim());
      kanbanNotify({ kind: "success", message: K.boardExported(result.archive) });
    } catch (err) {
      kanbanNotify({ kind: "error", message: errText(err) });
    }
  };

  const runImport = async () => {
    if (!canTransfer) return;
    let archive: string | null = null;
    const pickFiles = window.hermesDesktop?.pickFiles;
    if (typeof pickFiles === "function") {
      try {
        const picked = await pickFiles();
        if (!picked.canceled) archive = picked.paths[0] ?? null;
      } catch (err) {
        kanbanNotify({ kind: "error", message: errText(err) });
        return;
      }
    } else {
      archive = await prompt({
        title: K.importBoardTitle,
        input: { label: "看板归档（.tar.gz，内核所在机器上的路径）" },
        confirmLabel: "导入",
      });
    }
    if (!archive?.trim()) return;
    try {
      const result = await importBoard(archive.trim());
      invalidateBoardLifetime(result.board);
      evictBoardCaches(qc, scope, result.board);
      kanbanNotify({ kind: "success", message: K.boardImported(result.name) });
      // slug 冲突会自动加后缀，部分任务可能被搁置：都要让人知道。
      if (result.renamed) kanbanNotify({ kind: "info", message: K.boardImportedAs(result.board) });
      for (const warning of result.warnings) kanbanNotify({ kind: "warning", message: warning });
      $boardSlug.set(result.board);
      void qc.invalidateQueries({ queryKey: boardsKey(scope) });
    } catch (err) {
      kanbanNotify({ kind: "error", message: errText(err) });
    }
  };

  if (!boards) return null;

  const label = current?.name || current?.slug || K.board;
  const isPinned = !!current && pinned.includes(current.slug);

  return (
    <div className={s.switcher}>
      <Menu
        label={K.switchBoard}
        trigger={
          <button type="button" className={s.switcherButton} title={K.switchBoard} aria-label={`${K.board}：${label}`}>
            <NavKanbanIcon size={16} aria-hidden="true" />
            <span className={s.switcherLabel}>{label}</span>
            {typeof current?.total === "number" ? <span className={s.count}>{current.total}</span> : null}
            <CtrlChevronDownIcon size={12} aria-hidden="true" />
          </button>
        }
      >
        {boards.boards.map((meta) => (
          <MenuItem
            key={meta.slug}
            checked={meta.slug === currentSlug}
            onSelect={() => $boardSlug.set(meta.slug === boards.current ? "" : meta.slug)}
          >
            <span className={s.truncate}>{meta.name || meta.slug}</span>
            {typeof meta.total === "number" ? <span className={s.count}>{meta.total}</span> : null}
          </MenuItem>
        ))}
        <MenuSeparator />
        {current ? (
          <>
            <MenuItem onSelect={() => setRenameFor(current)}>
              <ChatEditIcon size={12} aria-hidden="true" />
              {K.renameDots}
            </MenuItem>
            <MenuItem onSelect={() => setSettingsFor(current)}>
              <UiSettingsIcon size={12} aria-hidden="true" />
              {K.settingsDots}
            </MenuItem>
            <MenuItem onSelect={() => setBoardPinned(current.slug, !isPinned)}>
              {isPinned ? <ChatPinOffIcon size={12} aria-hidden="true" /> : <ChatPinIcon size={12} aria-hidden="true" />}
              {isPinned ? K.unpinBoard : K.pinBoard}
            </MenuItem>
          </>
        ) : null}
        <MenuItem onSelect={() => setAdding(true)}>
          <CtrlPlusIcon size={12} aria-hidden="true" />
          {K.newBoardDots}
        </MenuItem>
        <MenuSeparator />
        {!canTransfer && <MenuLabel>远程连接不支持导入或导出，请切回内置内核。</MenuLabel>}
        {current ? (
          <MenuItem disabled={!canTransfer} onSelect={() => void runExport(current.slug)}>
            <NavArtifactsIcon size={12} aria-hidden="true" />
            {K.exportDots}
          </MenuItem>
        ) : null}
        <MenuItem disabled={!canTransfer} onSelect={() => void runImport()}>
          <DocDownloadIcon size={12} aria-hidden="true" />
          {K.importDots}
        </MenuItem>
        {current && current.slug !== DEFAULT_BOARD ? (
          <>
            <MenuSeparator />
            <MenuItem danger onSelect={() => void archive(current)}>
              <ChatDeleteIcon size={12} aria-hidden="true" />
              {K.delete}
            </MenuItem>
          </>
        ) : null}
      </Menu>
      <PinnedBoardTabs boards={boards.boards} currentSlug={currentSlug} serverCurrent={boards.current} />
      <NewBoardDialog onClose={() => setAdding(false)} open={adding} />
      <RenameBoardDialog board={renameFor} onClose={() => setRenameFor(null)} />
      <BoardSettingsDialog board={settingsFor} onClose={() => setSettingsFor(null)} />
    </div>
  );
}

