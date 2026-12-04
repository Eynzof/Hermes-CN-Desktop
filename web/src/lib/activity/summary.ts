// 分组摘要的中文语法（规格 §2.3）：
//   读取 3 个文件（a.ts、b.ts 等）、运行 2 条命令 · 共 5 项
// 类别按第一次出现的顺序排列；读/改文件和技能在括号里列名字（只取 basename）。

import { basename, str } from "./args";
import { describeTool, filePathOf, thoughtLine } from "./describe";
import { formatSpan } from "./format";
import { kindOf, resolveTool } from "./tool-kind";
import type { ActivityEvent, GroupRow, ToolEvent, ToolKind } from "./types";

const PHRASE: Record<ToolKind, (n: number) => string> = {
  read: (n) => `读取 ${n} 个文件`,
  edit: (n) => `编辑 ${n} 个文件`,
  command: (n) => `运行 ${n} 条命令`,
  search: (n) => `搜索 ${n} 次`,
  web: (n) => `访问 ${n} 个网页`,
  agent: (n) => `派出 ${n} 个子 agent`,
  code: (n) => `执行 ${n} 段代码`,
  skill: (n) => `查看 ${n} 个技能`,
  memory: (n) => `更新 ${n} 次记忆`,
  plan: (n) => `更新 ${n} 次待办`,
  ask: (n) => `向你提问 ${n} 次`,
  other: (n) => `其他 ${n} 项`,
};

export interface KindCount {
  kind: ToolKind;
  n: number;
  /** 括号里列的名字（去重，按出现顺序）。 */
  names: string[];
}

type ToolLike = Pick<ToolEvent, "name" | "args">;

function nameFor(kind: ToolKind, name: string, args: ReturnType<typeof resolveTool>["args"]): string | null {
  if (kind === "read" || kind === "edit") {
    const path = filePathOf(name, args);
    return path ? basename(path) : null;
  }
  if (kind === "skill") return str(args?.name) ?? null;
  return null;
}

/** 按类别计数。tool_call 批量外壳里的每个调用各算一次。 */
export function countKinds(tools: readonly ToolLike[]): KindCount[] {
  const counts: (KindCount & { unnamed: number })[] = [];
  for (const tool of tools) {
    const resolved = resolveTool(tool.name, tool.args);
    const calls = [{ name: resolved.name, args: resolved.args }, ...resolved.batch];
    for (const call of calls) {
      const kind = kindOf(call.name);
      let entry = counts.find((c) => c.kind === kind);
      if (!entry) {
        entry = { kind, n: 0, names: [], unnamed: 0 };
        counts.push(entry);
      }
      const label = nameFor(kind, call.name, call.args);
      if (label === null) entry.unnamed += 1;
      else if (!entry.names.includes(label)) entry.names.push(label);
      entry.n = entry.names.length + entry.unnamed;
    }
  }
  // 「其他」总放最后，不夹在具体类别中间。
  const ordered = [...counts.filter((c) => c.kind !== "other"), ...counts.filter((c) => c.kind === "other")];
  return ordered.map(({ kind, n, names }) => ({ kind, n, names }));
}

/** 括号里的名字：1 个 `a`，2 个 `a、b`，更多 `a、b 等`。 */
export function listNames(names: readonly string[]): string {
  if (names.length <= 2) return names.join("、");
  return `${names.slice(0, 2).join("、")} 等`;
}

export interface PhraseOptions {
  /** 是否在括号里列文件名。 */
  names?: boolean;
  /** 最多列几类，其余用「等」收尾。 */
  maxKinds?: number;
}

/** `读取 3 个文件（a、b 等）、运行 2 条命令` */
export function phraseKinds(counts: readonly KindCount[], options: PhraseOptions = {}): string {
  const { names = true, maxKinds } = options;
  const shown = maxKinds !== undefined ? counts.slice(0, maxKinds) : counts;
  const text = shown
    .map((c) => {
      const list = names && c.names.length > 0 ? `（${listNames(c.names)}）` : "";
      return `${PHRASE[c.kind](c.n)}${list}`;
    })
    .join("、");
  return shown.length < counts.length ? `${text} 等` : text;
}

/** 一组的标题。只有一条时直接写那一条在做什么，不写计数。 */
export function summarizeGroup(rows: readonly GroupRow[]): string {
  const steps = rows.flatMap((row) => (row.type === "step" ? [row.event] : []));
  const thoughts = rows.flatMap((row) => (row.type === "thought" ? [row.event] : []));
  const total = rows.length > 1 ? ` · 共 ${rows.length} 项` : "";
  if (steps.length === 0) {
    const first = thoughts[0];
    const line = first ? thoughtLine(first.text) : "";
    return `${line ? `思考：${line}` : "思考"}${total}`;
  }
  if (steps.length === 1) return `${describeTool(steps[0])}${total}`;
  return `${phraseKinds(countKinds(steps))}${total}`;
}

export interface TurnSummary {
  /** 从用户消息到回合结束（或最后一个事件）的时长。 */
  durationMs: number | null;
  /** `用时 2 分 13 秒 · 运行 5 条命令、编辑 2 个文件` */
  text: string;
}

function endOf(event: ActivityEvent): number {
  return event.kind === "tool" ? event.at + (event.durationMs ?? 0) : event.at;
}

/**
 * 一个回合（从一条用户消息到下一条之前）的一行总结，聊天里最终回复旁的
 * 那条淡色链接用。子 agent 内部的调用不计。
 */
export function summarizeTurn(turn: readonly ActivityEvent[]): TurnSummary {
  if (turn.length === 0) return { durationMs: null, text: "" };
  const start = turn[0].at;
  const end = turn.reduce((max, event) => Math.max(max, endOf(event)), start);
  const durationMs = end > start ? end - start : null;
  const tools = turn.filter((e): e is ToolEvent => e.kind === "tool" && !e.parentId);
  const work = phraseKinds(countKinds(tools), { names: false, maxKinds: 3 });
  const parts = [durationMs !== null ? `用时 ${formatSpan(durationMs)}` : "", work].filter(Boolean);
  return { durationMs, text: parts.join(" · ") };
}

/** 按用户消息切回合（steer 补充消息不算新回合）。第一条用户消息之前的事件自成一段。 */
export function splitTurns(events: readonly ActivityEvent[]): ActivityEvent[][] {
  const turns: ActivityEvent[][] = [];
  let current: ActivityEvent[] = [];
  for (const event of events) {
    if (event.kind === "user" && !event.steer && current.length > 0) {
      turns.push(current);
      current = [];
    }
    current.push(event);
  }
  if (current.length > 0) turns.push(current);
  return turns;
}
