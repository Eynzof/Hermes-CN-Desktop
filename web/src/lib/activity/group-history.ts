// 事件流 → 时间线（规格 §2.3，对应 still.fail 的 presentHistory）。
// 分界：收到的消息、发出的消息、状态标记、Agent 自己说的话；分界之间的
// 工具调用和思考折叠成一组。相邻两项隔得久或跨了天时插一行居中的时间分隔。

import { formatClock } from "./format";
import { summarizeGroup } from "./summary";
import { kindOf, resolveTool } from "./tool-kind";
import type {
  ActivityEvent,
  GroupRow,
  GroupStatus,
  HistoryFilter,
  HistoryGroup,
  HistoryItem,
  StepRow,
} from "./types";

export interface GroupHistoryOptions {
  /** 相邻两项间隔超过这么久就插时间分隔，默认 10 分钟；0 表示不插。 */
  dividerGapMs?: number;
}

export const DEFAULT_DIVIDER_GAP_MS = 10 * 60 * 1000;

/** 本地时间同一天：跨过午夜时即使间隔不长也插一行分隔，免得日期看不出来。 */
function sameDay(a: number, b: number): boolean {
  const x = new Date(a);
  const y = new Date(b);
  return x.getFullYear() === y.getFullYear() && x.getMonth() === y.getMonth() && x.getDate() === y.getDate();
}

function rowEnd(row: GroupRow): number {
  if (row.type === "thought") return row.event.at;
  const own = row.event.at + (row.event.durationMs ?? 0);
  return row.children.reduce((max, child) => Math.max(max, child.at + (child.durationMs ?? 0)), own);
}

function finishGroup(id: string, rows: GroupRow[]): HistoryGroup {
  let failures = 0;
  let running = 0;
  for (const row of rows) {
    if (row.type !== "step") continue;
    if (row.event.status === "error") failures += 1;
    else if (row.event.status === "running") running += 1;
  }
  const status: GroupStatus = running > 0 ? "running" : failures > 0 ? "error" : "ok";
  return {
    type: "group",
    id,
    at: rows[0].event.at,
    endAt: rows.reduce((max, row) => Math.max(max, rowEnd(row)), rows[0].event.at),
    rows,
    summary: summarizeGroup(rows),
    status,
    failures,
    running,
  };
}

function itemEnd(item: HistoryItem): number {
  return item.type === "group" ? item.endAt : item.at;
}

/**
 * 输入按发生顺序排好的事件（适配器负责顺序，这里不重排），输出时间线条目。
 * 空文本的叙述/思考丢掉；子 agent 里的调用挂到派出它的那一步下面，不单独成行。
 */
export function groupHistory(
  events: readonly ActivityEvent[],
  options: GroupHistoryOptions = {},
): HistoryItem[] {
  const gap = options.dividerGapMs ?? DEFAULT_DIVIDER_GAP_MS;
  const out: HistoryItem[] = [];
  const stepById = new Map<string, StepRow>();
  let open: { id: string; rows: GroupRow[] } | null = null;
  let lastEnd: number | null = null;

  const place = (item: HistoryItem) => {
    if (gap > 0 && lastEnd !== null && (item.at - lastEnd > gap || !sameDay(item.at, lastEnd))) {
      out.push({ type: "divider", id: `d:${item.id}`, at: item.at, label: formatClock(item.at) });
    }
    out.push(item);
    lastEnd = itemEnd(item);
  };
  const close = () => {
    if (!open) return;
    place(finishGroup(open.id, open.rows));
    open = null;
  };
  const addRow = (row: GroupRow) => {
    if (!open) {
      // 组的分隔判断按组的开始时间：先占位，收尾时再补完整。
      open = { id: `g:${row.event.id}`, rows: [] };
    }
    open.rows.push(row);
  };

  for (const event of events) {
    switch (event.kind) {
      case "user":
        close();
        place({ type: "received", id: event.id, at: event.at, event });
        break;
      case "assistant_text":
        if (event.text.trim() === "") break;
        close();
        place({ type: event.final ? "sent" : "narration", id: event.id, at: event.at, event });
        break;
      case "state":
        close();
        place({ type: "state", id: event.id, at: event.at, event });
        break;
      case "reasoning":
        if (event.text.trim() === "") break;
        addRow({ type: "thought", event });
        break;
      case "tool": {
        const parent = event.parentId ? stepById.get(event.parentId) : undefined;
        if (parent) {
          parent.children.push(event);
          break;
        }
        const step: StepRow = {
          type: "step",
          event,
          kind: kindOf(resolveTool(event.name, event.args).name),
          children: [],
        };
        stepById.set(event.id, step);
        addRow(step);
        break;
      }
    }
  }
  close();
  return out;
}

function narrowGroup(group: HistoryGroup, keep: (row: GroupRow) => boolean): HistoryGroup | null {
  const rows = group.rows.filter(keep);
  if (rows.length === 0) return null;
  if (rows.length === group.rows.length) return group;
  return { ...finishGroup(group.id, rows), at: group.at };
}

/** 只留下后面跟着内容的时间分隔。 */
function pruneDividers(items: HistoryItem[]): HistoryItem[] {
  return items.filter((item, i) => {
    if (item.type !== "divider") return true;
    const next = items[i + 1];
    return next !== undefined && next.type !== "divider";
  });
}

/**
 * 过滤器：
 * - io「只看收发」：收到/发出的消息和状态标记，隐藏工具组和叙述；
 * - edits「只看改动」：只留改文件的步骤；
 * - errors「只看出错」：失败的步骤和出错状态。
 */
export function filterHistory(items: readonly HistoryItem[], filter: HistoryFilter): HistoryItem[] {
  if (filter === "all") return items.slice();
  const out: HistoryItem[] = [];
  for (const item of items) {
    switch (item.type) {
      case "divider":
        out.push(item);
        break;
      case "received":
      case "sent":
        if (filter === "io") out.push(item);
        break;
      case "state":
        if (filter === "io" || (filter === "errors" && item.event.state === "error")) out.push(item);
        break;
      case "narration":
        break;
      case "group": {
        if (filter === "io") break;
        const narrowed = narrowGroup(item, (row) =>
          row.type === "step" &&
          (filter === "edits" ? row.kind === "edit" : row.event.status === "error"),
        );
        if (narrowed) out.push(narrowed);
        break;
      }
    }
  }
  return pruneDividers(out);
}
