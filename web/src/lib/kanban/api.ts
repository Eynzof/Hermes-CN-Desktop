// 看板数据层。移植自 NousResearch/hermes-agent apps/desktop/src/plugins/kanban/api.ts
// （MIT，Copyright (c) 2025 Nous Research，全文见 legal/hermes-agent.MIT.txt）。
//
// 和官方一样不加后端：全部走内核看板插件自带的 `/api/plugins/kanban/*`
// （plugins/kanban/dashboard/plugin_api.py），每个请求都带 `?board=<slug>`，
// 桌面端选中的看板不会改动内核的“当前看板”。实时刷新靠插件的 `/events`
// WebSocket（socket.ts），轮询只是兜底。
//
// 和官方的差别只在接线：官方经插件 SDK 的 ctx.rest / ctx.storage / ctx.socket，
// 这里分别换成 transport.ts 的 fetchJSON、ui-store、socket.ts。

import { queryClient } from "@/lib/query-client";
import { getGatewayClient } from "@/lib/gateway-client";
import { isExplicitProfileRouting } from "@/lib/session-profile";
import { fetchJSON, uploadKanbanAttachment } from "@/lib/transport";
import { recordFeatureUsed } from "@/lib/telemetry-features";
import { readUiValue, writeUiValue } from "@/lib/ui-store";
import {
  bindCompletionNotify,
  onKanbanEventsFrame,
  seedCompletionBaseline,
  type CompletionEvent,
} from "./completion-notify";
import { openKanbanEvents, type KanbanEventsQuery } from "./socket";
import { atom, useAtomValue } from "./store";
import type {
  BoardExportResult,
  BoardImportResult,
  BoardMeta,
  BoardsResponse,
  KanbanAgentProject,
  KanbanBoard,
  KanbanProfile,
  KanbanTask,
  KanbanTaskDetail,
  OrchestrationSettings,
  TaskEstimate,
  WorkerLog,
} from "./types";

export const KANBAN_API_ROOT = "/api/plugins/kanban";

export interface RestOptions {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  body?: unknown;
}

export type KanbanRest = <T>(path: string, opts?: RestOptions) => Promise<T>;

/** 默认的 REST 通道：transport.ts（带会话令牌，打包态走 Rust 代理）。测试可以换掉。 */
const defaultRest: KanbanRest = <T,>(path: string, opts: RestOptions = {}) =>
  fetchJSON<T>(`${KANBAN_API_ROOT}${path}`, {
    method: opts.method ?? "GET",
    ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
  });

let rest: KanbanRest = defaultRest;

/** 只给测试用：换掉 REST 通道。返回还原函数。 */
export function __setKanbanRestForTests(next: KanbanRest): () => void {
  rest = next;
  return () => {
    rest = defaultRest;
  };
}

export const kanbanRest: KanbanRest = (path, opts) => rest(path, opts);

// ── 持久化的界面状态 ───────────────────────────────────────────────────────

/** 选中的看板 slug（'' = 内核当前看板）。 */
export const $boardSlug = atom<string>("");
/** 固定的看板，按标签顺序。 */
export const $pinnedBoards = atom<string[]>([]);
/** 是否收起了“看板怎么用”的说明。 */
export const $introDismissed = atom<boolean>(false);
/** 运行中一列按负责人分组。 */
export const $lanesByProfile = atom<boolean>(false);
/** 各列折叠的手动覆盖（true=折叠，false=展开）；没有 = 自动：空列收成竖条。 */
export const $collapsedLanes = atom<Record<string, boolean>>({});

export function setBoardPinned(slug: string, pinned: boolean): void {
  const current = $pinnedBoards.get();
  if (current.includes(slug) !== pinned) {
    $pinnedBoards.set(pinned ? [...current, slug] : current.filter((item) => item !== slug));
  }
}

/** 把 `slug` 挪到 `target` 的位置。 */
export function movePinnedBoard(slug: string, target: string): void {
  const next = [...$pinnedBoards.get()];
  const from = next.indexOf(slug);
  const to = next.indexOf(target);
  if (from < 0 || to < 0 || from === to) return;
  next.splice(from, 1);
  next.splice(to, 0, slug);
  $pinnedBoards.set(next);
}

const LOCAL_SCOPE = "local";
const STORAGE_PREFIX = "kanban.";

/**
 * 当前连接的缓存作用域：看板只属于一个内核，换连接必须是干净的缓存未命中，
 * 每个内核也各自记住选中的看板。托管内核是 'local'（存储键不带后缀）。
 */
export function kanbanConnectionScope(): string {
  const config = typeof window === "undefined" ? undefined : window.__HERMES_RUNTIME__;
  const mode = config?.connectionMode ?? "managed";
  if (mode === "managed") return LOCAL_SCOPE;
  const target = config?.dashboardApiBaseUrl ?? config?.apiBaseUrl ?? "";
  return `${mode}:${target.replace(/\/+$/, "")}`;
}

// 设置页切换本机 / 远程内核后整页重载，所以作用域在加载时定一次就够。
const $scope = atom<string>(kanbanConnectionScope());

export function useKanbanScope(): string {
  return useAtomValue($scope);
}

const scopedKey = (key: string): string => {
  const scope = $scope.get();
  return scope === LOCAL_SCOPE ? `${STORAGE_PREFIX}${key}` : `${STORAGE_PREFIX}${key}.${scope}`;
};

// ── 查询键（作用域永远在第 [2] 段）──────────────────────────────────────

export const boardKeyPrefix = (scope: string) => ["kanban", "board", scope] as const;
export const boardKey = (scope: string, slug: string, archived: boolean) =>
  [...boardKeyPrefix(scope), slug, archived] as const;
export const taskKey = (scope: string, slug: string, id: string) => ["kanban", "task", scope, slug, id] as const;
export const logKey = (scope: string, slug: string, id: string) => ["kanban", "log", scope, slug, id] as const;
export const boardsKey = (scope: string) => ["kanban", "boards", scope] as const;
export const profilesKey = (scope: string) => ["kanban", "profiles", scope] as const;
export const projectsKey = (scope: string) => ["kanban", "projects", scope] as const;
export const orchestrationKey = (scope: string) => ["kanban", "orchestration", scope] as const;
export const modelOptionsKey = (scope: string) => ["kanban", "model-options", scope] as const;

// ── 事件流 → 精确失效 + 完成通知 ─────────────────────────────────────────

// 每个（连接，看板）最后收到的帧游标。换看板、换连接都会重开流，从这里续上，
// 只补漏掉的帧。绑定 / 解绑时清空：解绑期间的事件不重放。
const eventCursorByBoard = new Map<string, number>();

const cursorKey = (scope: string, slug: string) => `${scope}\0${slug}`;

function snapshotCursor(scope: string, slug: string): number | undefined {
  for (const archived of [false, true]) {
    const board = queryClient.getQueryData<KanbanBoard>(boardKey(scope, slug, archived));
    if (typeof board?.latest_event_id === "number") return board.latest_event_id;
  }
  return undefined;
}

/** 新流的起点：这个连接见过的最后一帧，否则缓存快照的尾部。都没有 = 先拉快照，绝不从 0 开。 */
export function eventsSince(scope: string, slug: string): number | undefined {
  const seen = eventCursorByBoard.get(cursorKey(scope, slug));
  return typeof seen === "number" ? seen : snapshotCursor(scope, slug);
}

const boardSnapshotPath = (slug: string) => (slug ? `/board?board=${encodeURIComponent(slug)}` : "/board");

/**
 * 一帧 task_events → 失效看板和涉及的任务详情。心跳只续命执行进程，不失效
 * （每个心跳都刷新会把轮询节奏打乱），但游标照样前进，通知模块也照样收到。
 */
export function onEventsFrame(scope: string, slug: string, data: unknown, selectedSlug = slug): void {
  const frame = data as { cursor?: unknown; events?: CompletionEvent[] } | null;
  if (typeof frame?.cursor === "number") {
    eventCursorByBoard.set(cursorKey(scope, slug), frame.cursor);
  }
  const events = frame?.events?.filter((event) => event.kind !== "heartbeat");
  if (events?.length) {
    void queryClient.invalidateQueries({ queryKey: boardKeyPrefix(scope) });
    void queryClient.invalidateQueries({ queryKey: boardsKey(scope) });
    for (const taskId of new Set(events.map((event) => event.task_id).filter(Boolean))) {
      void queryClient.invalidateQueries({ queryKey: taskKey(scope, slug, taskId!) });
      if (selectedSlug !== slug) {
        void queryClient.invalidateQueries({ queryKey: taskKey(scope, selectedSlug, taskId!) });
      }
    }
  }
  void onKanbanEventsFrame(slug, frame?.events).catch(() => undefined);
}

type Opener = (query: () => KanbanEventsQuery, onMessage: (data: unknown) => void) => () => void;

let bound = false;
/** bindKanban 期间：关掉事件流直到返回的函数被调用（见 withKanbanEventsPaused）。 */
let pauseEvents: null | (() => () => void) = null;

/**
 * 绑定事件流和持久化状态，返回解绑函数。整个应用只绑一份（KanbanRuntime）。
 * 事件流在握手时就钉在某个看板上，所以换看板要关掉重开。
 */
export function bindKanban(opener: Opener = openKanbanEvents): () => void {
  if (bound) return () => undefined;
  bound = true;
  bindCompletionNotify((path) => kanbanRest(path));
  const unsubs: Array<() => void> = [];

  const persist = <T,>(store: { get(): T; set(v: T): void; listen(cb: (v: T) => void): () => void }, key: string, fallback: T) => {
    store.set(readUiValue<T>(`${STORAGE_PREFIX}${key}`, fallback));
    unsubs.push(store.listen((value) => writeUiValue(`${STORAGE_PREFIX}${key}`, value)));
  };
  persist($introDismissed, "introDismissed", false);
  persist($lanesByProfile, "lanesByProfile", false);
  persist($collapsedLanes, "collapsedLanes", {});

  eventCursorByBoard.clear();

  let close: (() => void) | null = null;
  let generation = 0;
  let paused = 0;

  const dial = (scope: string, slug: string, since: number | undefined) => {
    const mine = generation;
    const selectedSlug = $boardSlug.get();
    let first = true;
    seedCompletionBaseline(slug, since);
    return opener(
      () => {
        // 首次用快照尾部；断线重连从最后一帧续上，不重放。
        const cursor = first ? since : eventsSince(scope, slug) ?? since;
        first = false;
        return { board: slug, since: cursor };
      },
      (data) => {
        if (mine === generation) onEventsFrame(scope, slug, data, selectedSlug);
      },
    );
  };

  const open = (selectedSlug: string) => {
    const mine = ++generation;
    const scope = $scope.get();
    close?.();
    close = null;
    // 暂停期间换了看板：恢复时按那时选中的看板重开。
    if (paused > 0) return;

    const openResolved = (slug: string) => {
      if (mine !== generation) return;
      const since = eventsSince(scope, slug);
      if (since !== undefined) {
        close = dial(scope, slug, since);
        return;
      }
      // 还没有快照：等快照回来，从它的 latest_event_id 开。快照拿不到也照开，
      // 不带 since，内核从尾部开始，不重放历史。
      void queryClient
        .fetchQuery({
          queryFn: () => kanbanRest<KanbanBoard>(boardSnapshotPath(slug)),
          queryKey: boardKey(scope, slug, false),
        })
        .then((board) => {
          if (mine !== generation) return;
          close = dial(scope, slug, typeof board?.latest_event_id === "number" ? board.latest_event_id : undefined);
        })
        .catch(() => {
          if (mine !== generation) return;
          close = dial(scope, slug, undefined);
        });
    };

    if (selectedSlug) {
      openResolved(selectedSlug);
      return;
    }
    // 握手前先把“当前看板”解析成具体 slug：流钉在握手时的看板上。
    void kanbanRest<BoardsResponse>("/boards")
      .then((boards) => openResolved(typeof boards.current === "string" ? boards.current : ""))
      .catch(() => openResolved(""));
  };

  const restorePins = () => {
    const stored = readUiValue<unknown>(scopedKey("pinnedBoards"), []);
    const slugs = Array.isArray(stored) ? stored.filter((s): s is string => typeof s === "string" && !!s) : [];
    $pinnedBoards.set([...new Set(slugs)]);
  };

  restorePins();
  unsubs.push($pinnedBoards.listen((pins) => writeUiValue(scopedKey("pinnedBoards"), pins)));
  $boardSlug.set(readUiValue<string>(scopedKey("boardSlug"), ""));
  unsubs.push($boardSlug.listen((slug) => writeUiValue(scopedKey("boardSlug"), slug)));
  open($boardSlug.get());
  unsubs.push($boardSlug.listen(open));
  unsubs.push(
    $scope.listen((next, previous) => {
      if (next === previous) return;
      restorePins();
      const before = $boardSlug.get();
      $boardSlug.set(readUiValue<string>(scopedKey("boardSlug"), ""));
      if ($boardSlug.get() === before) open(before);
    }),
  );

  pauseEvents = () => {
    paused += 1;
    generation += 1;
    close?.();
    close = null;
    let resumed = false;
    return () => {
      if (resumed) return;
      resumed = true;
      paused -= 1;
      if (paused === 0 && bound) open($boardSlug.get());
    };
  };

  return () => {
    generation += 1;
    bound = false;
    pauseEvents = null;
    bindCompletionNotify(null);
    eventCursorByBoard.clear();
    unsubs.forEach((unsub) => unsub());
    close?.();
  };
}

function withBoard(path: string, params: Record<string, string> = {}, board?: string): string {
  const search = new URLSearchParams(params);
  const slug = (board !== undefined ? board : $boardSlug.get()).trim();
  if (slug) search.set("board", slug);
  const qs = search.toString();
  return qs ? `${path}?${qs}` : path;
}

// ── 读 ──────────────────────────────────────────────────────────────────

export const fetchBoard = (archived: boolean, board?: string) =>
  kanbanRest<KanbanBoard>(withBoard("/board", archived ? { include_archived: "true" } : {}, board));

export const fetchTask = (id: string, board?: string) =>
  kanbanRest<KanbanTaskDetail>(withBoard(`/tasks/${id}`, {}, board));

/** 执行进程的 stdout/stderr 末尾 16 KiB。 */
export const fetchLog = (id: string, board?: string) =>
  kanbanRest<WorkerLog>(withBoard(`/tasks/${id}/log`, { tail: "16384" }, board));

export const fetchBoards = () => kanbanRest<BoardsResponse>("/boards");

export const fetchProfiles = () => kanbanRest<{ profiles: KanbanProfile[] }>("/profiles");

/** 所有智能体的项目，各自标上所属智能体（看板由所有智能体共用）。 */
export async function fetchAgentProjects(): Promise<{ projects: KanbanAgentProject[] }> {
  const { projects } = await kanbanRest<{
    projects: Array<Omit<KanbanAgentProject, "profile"> & { profile?: string }>;
  }>("/projects?all_agents=1");
  // 旧内核不认 all_agents，只列请求方自己的项目、不标归属：'' = 请求方。
  return { projects: projects.map((project) => ({ ...project, profile: project.profile ?? "" })) };
}

export const fetchOrchestration = () => kanbanRest<OrchestrationSettings>("/orchestration");

export interface ModelOptionProvider {
  slug: string;
  label: string;
  models: string[];
}

/** 模型覆盖下拉的候选（和模型页同一份来源）；拿不到时界面退回手填。 */
export const fetchModelOptions = () => kanbanRest<{ providers: ModelOptionProvider[] }>("/model-options");

// ── 写 ──────────────────────────────────────────────────────────────────

// 每个看板 slug 的生命周期代次：检测到看板从 /boards 消失、归档或同 slug 重导入时递增，
// 既取消旧看板挂起的 /dispatch 定时器，也防止旧看板在途写操作晚到后误推重导入的新看板。
const boardEpochs = new Map<string, number>();
const boardLifetimeListeners = new Set<(slug: string, epoch: number) => void>();

export function getBoardEpoch(board?: string): number {
  const slug = (board ?? "").trim();
  return slug ? (boardEpochs.get(slug) ?? 0) : 0;
}

export function subscribeBoardLifetime(listener: (slug: string, epoch: number) => void): () => void {
  boardLifetimeListeners.add(listener);
  return () => boardLifetimeListeners.delete(listener);
}

// 每次改动看板都顺手推一下调度器（按 (board, epoch) 分桶防抖，失败不管），改动立刻生效，
// 不用等 60 秒一轮的调度：建一张就绪卡片，执行进程马上就起来。
const nudgeTimers = new Map<string, { board: string; epoch: number; timer: ReturnType<typeof setTimeout> }>();

function cancelBoardAutoNudge(slug: string): void {
  for (const [key, entry] of nudgeTimers) {
    if (entry.board === slug) {
      clearTimeout(entry.timer);
      nudgeTimers.delete(key);
    }
  }
}

export function invalidateBoardLifetime(board: string): number {
  const slug = board.trim();
  if (!slug) return 0;
  const next = (boardEpochs.get(slug) ?? 0) + 1;
  boardEpochs.set(slug, next);
  cancelBoardAutoNudge(slug);
  for (const key of [...eventCursorByBoard.keys()]) {
    if (key.endsWith(`\0${slug}`)) eventCursorByBoard.delete(key);
  }
  for (const listener of boardLifetimeListeners) listener(slug, next);
  return next;
}

/**
 * 彻底取消并驱逐指定看板 slug 的 board / task / log 查询缓存，
 * 避免看板消失后又以同 slug 重导入时，新发起的确认或操作读到前代残留数据。
 */
export function evictBoardCaches(
  qc: Pick<typeof queryClient, "cancelQueries" | "removeQueries">,
  scope: string,
  slug: string,
): void {
  const target = slug.trim();
  if (!target) return;
  const keys = [
    [...boardKeyPrefix(scope), target] as const,
    ["kanban", "task", scope, target] as const,
    ["kanban", "log", scope, target] as const,
  ];
  for (const queryKey of keys) {
    void qc.cancelQueries({ queryKey });
    qc.removeQueries({ queryKey });
  }
}

function autoNudge(board: string | undefined, expectedEpoch: number): void {
  const slug = (board ?? "").trim();
  if (slug && getBoardEpoch(slug) !== expectedEpoch) return;
  const key = `${slug}\0${expectedEpoch}`;
  const existing = nudgeTimers.get(key);
  if (existing != null) clearTimeout(existing.timer);
  const timer = setTimeout(() => {
    nudgeTimers.delete(key);
    if (slug && getBoardEpoch(slug) !== expectedEpoch) return;
    nudgeDispatcher(board).catch(() => undefined);
  }, 400);
  nudgeTimers.set(key, { board: slug, epoch: expectedEpoch, timer });
}

function nudged<T>(write: Promise<T>, board?: string): Promise<T> {
  const effectiveSlug = (board !== undefined ? board : $boardSlug.get()).trim();
  const capturedEpoch = effectiveSlug ? getBoardEpoch(effectiveSlug) : 0;
  return write.then((value) => {
    if (effectiveSlug && getBoardEpoch(effectiveSlug) !== capturedEpoch) return value;
    autoNudge(board, capturedEpoch);
    return value;
  });
}

export const patchTask = (id: string, patch: Record<string, unknown>, board?: string) => {
  recordFeatureUsed("kanban");
  return nudged(kanbanRest(withBoard(`/tasks/${id}`, {}, board), { method: "PATCH", body: patch }), board);
};

export const createTask = (body: Record<string, unknown>, board?: string) => {
  recordFeatureUsed("kanban");
  return nudged(kanbanRest<{ task: KanbanTask | null; warning?: string }>(withBoard("/tasks", {}, board), { method: "POST", body }), board);
};

// 删除会解除下游的阻塞，所以也推一下；显式传入 board 时固定作用在该看板并推该看板调度器。
export const deleteTask = (id: string, board?: string) =>
  nudged(kanbanRest(withBoard(`/tasks/${id}`, {}, board), { method: "DELETE" }), board);

/** 一个补丁应用到多张卡片，逐个返回结果，界面据此提示部分失败。 */
export const bulkTasks = (ids: string[], patch: Record<string, unknown>, board?: string) => {
  recordFeatureUsed("kanban");
  return nudged(
    kanbanRest<{ results: Array<{ id: string; ok: boolean; error?: string }> }>(withBoard("/tasks/bulk", {}, board), {
      method: "POST",
      body: { ids, ...patch },
    }),
    board,
  );
};

// 不带 author：内核自己署名（登录身份，否则内核所在机器的账户）。
export const addComment = (id: string, body: string, board?: string) =>
  kanbanRest(withBoard(`/tasks/${id}/comments`, {}, board), { method: "POST", body: { body } });

export const reassignTask = (id: string, profile: string, board?: string) => {
  // On canonical native-HTTP gateways, body["profile"] is intercepted by native_http.py's
  // tenant scope check; use the additive assignee_profile field (Core P-193).
  const useAssigneeField = isExplicitProfileRouting() || getGatewayClient().isCanonicalGateway;
  const body = useAssigneeField
    ? { assignee_profile: profile, reclaim_first: true }
    : { profile, reclaim_first: true };
  return nudged(kanbanRest(withBoard(`/tasks/${id}/reassign`, {}, board), { method: "POST", body }), board);
};

export const reclaimTask = (id: string, board?: string) =>
  nudged(kanbanRest(withBoard(`/tasks/${id}/reclaim`, {}, board), { method: "POST", body: {} }), board);

/** 看板的项目和它所属的智能体（'' / '' = 不绑项目）。 */
export interface BoardProjectChoice {
  id: string;
  profile: string;
}

export const projectFields = (project: BoardProjectChoice) => ({
  project_id: project.id,
  ...(project.id && project.profile ? { project_profile: project.profile } : {}),
});

export const createBoard = (slug: string, name: string, project?: BoardProjectChoice) => {
  recordFeatureUsed("kanban");
  return kanbanRest<{ board: { slug: string } }>("/boards", {
    method: "POST",
    body: { slug, name, ...(project?.id ? projectFields(project) : {}) },
  });
};

/** 辅助模型粗估一个任务（token 数 + 复杂度）。会调模型，只在用户点了才发。 */
export const estimateTask = (id: string, board?: string) =>
  kanbanRest<TaskEstimate>(withBoard(`/tasks/${id}/estimate`, {}, board), { method: "POST", body: {} });

export const estimateNew = (title: string, body: string) =>
  kanbanRest<TaskEstimate>("/estimate", { method: "POST", body: { title, body: body || undefined } });

export const updateBoard = (slug: string, patch: Record<string, unknown>) =>
  kanbanRest<{ board: BoardMeta }>(`/boards/${encodeURIComponent(slug)}`, { method: "PATCH", body: patch });

/** 归档到 boards/_archived/，可恢复；内核不让动 default。 */
export const deleteBoard = (slug: string) =>
  kanbanRest<{ result: { action: string; new_path: string }; current: string }>(
    `/boards/${encodeURIComponent(slug)}`,
    { method: "DELETE" },
  );

/** 关掉事件流跑完 `fn` 再按选中的看板重开。没绑事件流（测试、浏览器里还没进看板）就直接跑。 */
export async function withKanbanEventsPaused<T>(fn: () => Promise<T>): Promise<T> {
  const resume = pauseEvents?.() ?? (() => undefined);
  try {
    return await fn();
  } finally {
    resume();
  }
}

/**
 * 看板没归档，还在原处：内核没能把看板文件夹改名挪走。cn.5 起回 409（正文是英文说明），
 * cn.4 没接住改名失败，只回 500。`failure` 是原始错误，不给用户看；请求失败已记进调试面板。
 */
export class BoardArchiveError extends Error {
  constructor(readonly failure: unknown) {
    super(failure instanceof Error ? failure.message : String(failure));
    this.name = "BoardArchiveError";
  }
}

const httpStatus = (err: unknown): number =>
  Number(/^HTTP (\d{3})\b/.exec(err instanceof Error ? err.message : String(err))?.[1] ?? 0);

/** 归档失败后再试之前等的毫秒数。 */
export const ARCHIVE_RETRY_DELAYS_MS = [400, 1_200];

/**
 * 归档看板。内核把看板文件夹整个改名挪进 boards/_archived/；Windows 上文件夹里
 * 有文件开着就改不了名，看板原样留着：cn.5 自己先等约 2 秒再回 409，这边不再重试；
 * cn.4 马上回 500，由这边隔一会儿再试。开着的有两类：
 * - 事件流：内核为每条事件流一直连着这个看板的 kanban.db，而删的正是页面开着的
 *   这个看板，所以先关事件流。关掉要一会儿才传到内核，失败了隔一会儿再试，
 *   再试之前先看看板是不是其实已经没了；
 * - 运行中任务的执行进程：工作目录和日志都在这个文件夹里，等不来，只能报清楚。
 */
export async function archiveBoard(
  slug: string,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<{ new_path: string }> {
  return withKanbanEventsPaused(async () => {
    let failure: unknown = null;
    for (const delay of [0, ...ARCHIVE_RETRY_DELAYS_MS]) {
      if (delay > 0) {
        await wait(delay);
        const boards = await kanbanRest<BoardsResponse>("/boards").catch(() => null);
        if (boards && !boards.boards.some((meta) => meta.slug === slug)) return { new_path: "" };
      }
      try {
        const { result } = await deleteBoard(slug);
        return { new_path: result?.new_path ?? "" };
      } catch (err) {
        const status = httpStatus(err);
        if (status === 409) throw new BoardArchiveError(err);
        if (status < 500) throw err;
        failure = err;
      }
    }
    throw new BoardArchiveError(failure);
  });
}

/** 看板上“运行中”的任务数；拿不到就是 null。 */
export async function runningTaskCount(slug: string): Promise<number | null> {
  try {
    const board = await kanbanRest<KanbanBoard>(boardSnapshotPath(slug));
    return board.columns.find((column) => column.name === "running")?.tasks.length ?? 0;
  } catch {
    return null;
  }
}

// 导入导出交换的是内核所在机器上的路径，不是字节。
export const exportBoard = (slug: string, output: string) =>
  kanbanRest<BoardExportResult>(`/boards/${encodeURIComponent(slug)}/export`, { method: "POST", body: { output } });

export const importBoard = (archive: string) =>
  kanbanRest<BoardImportResult>("/boards/import", { method: "POST", body: { archive } });

export const nudgeDispatcher = (board?: string) =>
  kanbanRest<{ spawned?: unknown[] }>(withBoard("/dispatch", {}, board), { method: "POST", body: {} });

export const saveOrchestration = (patch: Record<string, unknown>) =>
  kanbanRest<OrchestrationSettings>("/orchestration", { method: "PUT", body: patch });

export const saveProfileDescription = (name: string, description: string) =>
  kanbanRest(`/profiles/${encodeURIComponent(name)}`, { method: "PATCH", body: { description } });

export const autoDescribeProfile = (name: string) =>
  kanbanRest<{ ok: boolean; reason?: null | string; description?: null | string }>(
    `/profiles/${encodeURIComponent(name)}/describe-auto`,
    { method: "POST", body: { overwrite: true } },
  );

/** 给任务加附件（存到内核的 attachments_root/<任务 id>/）。 */
/** 内核单个附件的上限（kanban_db.KANBAN_ATTACHMENT_MAX_BYTES，25 MiB）；超过的在前端就拦下，不读进内存。 */
export const KANBAN_ATTACHMENT_MAX_BYTES = 25 * 1024 * 1024;

export const uploadAttachment = (id: string, file: File, board?: string) =>
  uploadKanbanAttachment(id, board !== undefined ? board : $boardSlug.get(), file);
