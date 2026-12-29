// 看板任务到达终态（完成、受阻、失败）时提醒。
// 移植自 NousResearch/hermes-agent apps/desktop/src/plugins/kanban/completion-notify.ts
// （MIT，Copyright (c) 2025 Nous Research，全文见 legal/hermes-agent.MIT.txt）。
//
// 搭着看板已有的 /events 流（api.ts onEventsFrame），不另开连接、不落盘：
// 游标是每个看板内存里的高水位。提醒的事件种类与内核网关的看板观察者一致
// （gateway/kanban_watchers.py）：completed / blocked / gave_up / crashed /
// timed_out / block_loop_detected。
//
// 两条投递，互补：
//  - 应用内提示（kanbanNotify），覆盖人在前台的情况；
//  - 系统通知（desktopNotify kind=kanban，respectFocus），只在窗口不在前台时弹，
//    覆盖“人走开了、执行进程卡住了”。点通知回到看板。
//
// 游标约定：第一次看到某个看板时以 GET /board 的 latest_event_id 为基线，
// id <= 基线的是历史 / 重放，一律不提醒；更大的推进游标，只有终态才提醒。
// 基线未知时一律不提醒（宁可漏，不乱报）；空 slug 不处理。

import { readNotificationSettings } from "@/stores/ui";
import { isNotificationDndActive, redactNotificationCopy } from "@/lib/notification-dnd";
import { playChime, shouldPlayFallbackSound } from "@/lib/notifications";
import { K } from "./text";
import { kanbanNotify, type KanbanToastKind } from "./toast";

export interface CompletionEvent {
  id?: unknown;
  task_id?: string;
  kind?: string;
  payload?: Record<string, unknown> | null;
}

type Rest = <T>(path: string) => Promise<T>;

const TERMINAL_NOTIFY = new Map<string, { title: string; toast: KanbanToastKind }>([
  ["blocked", { title: K.notify.blockedTitle, toast: "warning" }],
  ["block_loop_detected", { title: K.notify.blockLoopTitle, toast: "warning" }],
  ["completed", { title: K.notify.completedTitle, toast: "success" }],
  ["crashed", { title: K.notify.crashedTitle, toast: "error" }],
  ["gave_up", { title: K.notify.gaveUpTitle, toast: "error" }],
  ["timed_out", { title: K.notify.timedOutTitle, toast: "warning" }],
]);

const seenEventIdByBoard = new Map<string, number>();
const baselinePending = new Set<string>();

let rest: Rest | null = null;

export function bindCompletionNotify(r: Rest | null): void {
  rest = r;
}

/** 只给测试用。 */
export function __resetCompletionNotifyForTests(): void {
  seenEventIdByBoard.clear();
  baselinePending.clear();
  rest = null;
}

/**
 * 握手时已知的游标（快照的 latest_event_id，事件流就从它之后开始）直接当基线。
 * 内核只在有事件时才发帧；等第一帧再去取基线，取回来的已经包含这一帧，同一帧里的
 * 终态事件就被吞掉了（比如刚建好卡马上拖到“受阻”）。官方实现有同样的竞态。
 * 已有基线（重连）不动。
 */
export function seedCompletionBaseline(slug: string, eventId: number | undefined): void {
  if (!slug || typeof eventId !== "number" || seenEventIdByBoard.has(slug)) return;
  seenEventIdByBoard.set(slug, eventId);
}

async function ensureBaseline(slug: string): Promise<void> {
  if (seenEventIdByBoard.has(slug) || baselinePending.has(slug) || !rest) return;
  baselinePending.add(slug);
  try {
    const board = await rest<{ latest_event_id?: unknown }>(`/board?board=${encodeURIComponent(slug)}`);
    seenEventIdByBoard.set(slug, typeof board.latest_event_id === "number" ? board.latest_event_id : 0);
  } catch {
    // 基线未知：保持静默。
  } finally {
    baselinePending.delete(slug);
  }
}

const trimmed = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/** 通知正文：按种类取事件里给人看的那段话。gave_up 的 error 是执行进程原文，放在 detail。 */
function bodyFor(kind: string, ev: CompletionEvent): string {
  if (kind === "completed") return trimmed(ev.payload?.summary);
  if (kind === "blocked" || kind === "block_loop_detected") return trimmed(ev.payload?.reason);
  if (kind === "gave_up") return K.notify.gaveUpBody;
  return "";
}

const rawErrorFor = (kind: string, ev: CompletionEvent): string =>
  kind === "gave_up" ? trimmed(ev.payload?.error) : "";

function notifyOne(
  slug: string,
  kind: string,
  spec: { title: string; toast: KanbanToastKind },
  ev: CompletionEvent & { id: number },
): void {
  const taskId = (ev.task_id ?? "").trim();
  const body = bodyFor(kind, ev);
  const artifacts =
    kind === "completed" && Array.isArray(ev.payload?.artifacts)
      ? (ev.payload!.artifacts as unknown[])
          .filter((a): a is string => typeof a === "string" && a.trim().length > 0)
          .map((a) => a.trim())
      : [];
  const artifactText =
    artifacts.length === 1
      ? artifacts[0].split(/[\\/]/).pop() || artifacts[0]
      : artifacts.length > 1
        ? K.notify.artifacts(artifacts.length)
        : "";
  const message = body || taskId || spec.title;
  // 正文已经是任务 id（没有摘要 / 原因）时，detail 不再重复一遍。
  const detail = [message === taskId ? "" : taskId, artifactText, rawErrorFor(kind, ev)].filter(Boolean).join(" · ");

  const notifyKind =
    kind === "completed"
      ? "complete"
      : kind === "blocked" || kind === "block_loop_detected"
        ? "urgent"
        : "error";
  const redactedToast = redactNotificationCopy({
    kind: notifyKind,
    title: spec.title,
    body: message,
  });

  kanbanNotify({
    kind: spec.toast,
    title: redactedToast.title,
    message: redactedToast.body,
    ...(!redactedToast.redacted && detail ? { detail } : {}),
    action: { label: K.notify.openKanban, to: "/kanban" },
  });

  // 系统通知：只在人不在 Hermes 前面时弹（前台由上面的提示覆盖）。出错不影响提示。
  try {
    const notify = window.hermesDesktop?.desktopNotify;
    const settings = readNotificationSettings();
    if (
      typeof notify !== "function" ||
      isNotificationDndActive() ||
      (!settings.system && !settings.sound)
    ) {
      return;
    }
    const desktopCopy = redactNotificationCopy({
      kind: notifyKind,
      title: spec.title,
      body: [message, detail].filter(Boolean).join("\n"),
    });
    void notify({
      kind: "kanban",
      title: desktopCopy.title,
      body: desktopCopy.body,
      showSystemNotification: settings.system,
      withSound: settings.sound,
      respectFocus: true,
      requestAttention: kind !== "completed",
      // 与 src/kanban_notify.rs 的 event_key 一致：托盘里 Rust 发过就不再弹第二次。
      kanbanEvent: `${slug}#${ev.id}`,
    })
      .then((result) => {
        if (result && shouldPlayFallbackSound(settings, result)) playChime();
      })
      .catch(() => undefined);
  } catch {
    // 吞掉：通知永远不能影响看板刷新。
  }
}

/**
 * 处理某个看板的一帧 /events。发了终态提醒返回 true。不抛异常：提醒失败不能
 * 干扰 api.ts 的缓存失效。
 */
export async function onKanbanEventsFrame(slug: string, events?: CompletionEvent[]): Promise<boolean> {
  if (!events?.length || slug === "" || !rest) return false;
  await ensureBaseline(slug);
  const seen = seenEventIdByBoard.get(slug);
  if (seen === undefined) return false;

  let fired = false;
  let cursor = seen;
  for (const ev of events) {
    if (typeof ev.id !== "number" || ev.id <= cursor) continue;
    cursor = ev.id;
    seenEventIdByBoard.set(slug, cursor);
    const spec = TERMINAL_NOTIFY.get(ev.kind ?? "");
    if (spec) {
      try {
        notifyOne(slug, ev.kind!, spec, { ...ev, id: ev.id });
        fired = true;
      } catch {
        // 吞掉
      }
    }
  }
  return fired;
}
