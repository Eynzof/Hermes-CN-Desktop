// 防抖后的「正在做什么」（规格 §3「状态文字防抖」，对应 still.fail useSteady）：
// - 每一步至少显示 700ms 才被下一步换掉；
// - 显示期间一闪而过的常规读取/搜索/命令直接合并掉，只显示最新的；
// - 重要步骤（改文件、派子 agent、问用户）即使已经结束，也保证轮到它显示一次。
// 聊天底部那一行和会话列表第二行用的是同一套。这里全是纯函数，时间由调用方传入。

import { toolBrief } from "./describe";
import { isImportantTool } from "./tool-kind";
import type { ActivityEvent, ToolEvent } from "./types";

/** 这一步属于哪个阶段：执行历史尾部按它给出「正在思考…」「正在输出…」这类说法。 */
export type SteadyStage = "request" | "thinking" | "output" | "tool" | "waiting" | "compacting";

export interface SteadyStep {
  key: string;
  text: string;
  important: boolean;
  startedAt: number;
  /** 结束时间；还在进行时不填。 */
  endedAt?: number;
  /** 在等用户回答（clarify/审批）：状态行用橙色、不计时。 */
  waiting?: boolean;
  /** 这一步是工具调用（不是思考、输出、等待之类）。 */
  tool?: boolean;
  /** 阶段；activitySteps 总会给出。 */
  stage?: SteadyStage;
  /** 工具调用自带说明（description 等），text 就是那句说明而不是「正在 + 动词 + 对象」。 */
  said?: boolean;
}

export interface SteadyState {
  current: (SteadyStep & { shownAt: number }) | null;
  /** 已经显示过（或开始时就已结束、不再补显示）的步骤 key。 */
  seen: string[];
}

export interface SteadyOptions {
  /** 每步最短显示时长，默认 700ms。 */
  minMs?: number;
  /** 已结束的重要步骤最多补显示到结束后多久，默认 2.5 秒，免得排长队拖慢状态。 */
  maxLagMs?: number;
}

export interface SteadyResult {
  state: SteadyState;
  /** 现在该显示的那一步；没有在做的事时为 null。 */
  shown: SteadyStep | null;
  /** 过多久需要再算一次（当前一步的最短显示期到了，且可能有别的候选）；null 表示等下一次事件变化即可。 */
  nextCheckInMs: number | null;
}

export const STEADY_MIN_MS = 700;
const DEFAULT_MAX_LAG_MS = 2500;

function isLive(step: SteadyStep): boolean {
  return step.endedAt === undefined;
}

function toStep(step: SteadyStep): SteadyStep {
  const { key, text, important, startedAt, endedAt, waiting, tool, stage, said } = step;
  return {
    key,
    text,
    important,
    startedAt,
    ...(endedAt === undefined ? {} : { endedAt }),
    ...(waiting ? { waiting } : {}),
    ...(tool ? { tool } : {}),
    ...(stage ? { stage } : {}),
    ...(said ? { said } : {}),
  };
}

/** 状态行里一步工具调用的说法：自带说明原样用，否则「正在 + 动词 + 对象」。 */
export function toolActivityText(event: Pick<ToolEvent, "name" | "args" | "description">): string {
  const brief = toolBrief(event);
  if (brief.said) return brief.said;
  const verb = brief.kind === "other" ? `调用 ${brief.verb}` : brief.verb;
  return `正在${brief.target ? `${verb} ${brief.target}` : verb}`;
}

/**
 * 给定上一次的状态、现在的候选步骤（按开始顺序）和当前时间，算出该显示哪一步。
 * 第一次调用（prev 为空）时，已经结束的步骤一律视为看过：中途打开会话不会把
 * 之前的重要步骤一个个补放一遍。
 */
export function steady(
  prev: SteadyState | null | undefined,
  steps: readonly SteadyStep[],
  now: number,
  options: SteadyOptions = {},
): SteadyResult {
  const minMs = options.minMs ?? STEADY_MIN_MS;
  const maxLagMs = options.maxLagMs ?? DEFAULT_MAX_LAG_MS;
  const keys = new Set(steps.map((s) => s.key));
  const seen = new Set((prev?.seen ?? []).filter((key) => keys.has(key)));
  if (!prev) for (const step of steps) if (!isLive(step)) seen.add(step.key);

  // 当前那一步的文字和结束时间跟着最新事件刷新。
  let current = prev?.current ?? null;
  if (current) {
    const fresh = steps.find((s) => s.key === current?.key);
    current = fresh ? { ...fresh, shownAt: current.shownAt } : current;
  }

  const finish = (shown: SteadyState["current"], nextCheckInMs: number | null): SteadyResult => {
    if (shown) seen.add(shown.key);
    return {
      state: { current: shown, seen: Array.from(seen) },
      shown: shown ? toStep(shown) : null,
      nextCheckInMs,
    };
  };

  if (steps.length === 0) return finish(null, null);

  // 还在最短显示期内：不换。
  if (current && now - current.shownAt < minMs) {
    return finish(current, current.shownAt + minMs - now);
  }

  const owed = steps.find(
    (s) =>
      s.important &&
      s.key !== current?.key &&
      !seen.has(s.key) &&
      (isLive(s) || (s.endedAt ?? 0) >= now - maxLagMs),
  );
  // 没欠着的重要步骤：显示最新一个还在进行的；都结束了就显示最后一个。
  let live: SteadyStep | undefined;
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    if (isLive(steps[i])) {
      live = steps[i];
      break;
    }
  }
  const next = owed ?? live ?? steps[steps.length - 1];

  if (current && next.key === current.key) return finish(current, null);
  const shown = { ...next, shownAt: now };
  // 换了一步：最短显示期满后再看一次，期间可能又有更新的步骤或欠着的重要步骤。
  const pending = steps.some(
    (s) => s.key !== next.key && ((isLive(s) && s.startedAt >= next.startedAt) || (s.important && !seen.has(s.key))),
  );
  return finish(shown, pending ? minMs : null);
}

const IDLE_STATES = new Set(["done", "error", "interrupted"]);

function lastTurnStart(events: readonly ActivityEvent[]): number {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i];
    if (event.kind === "user" && !event.steer) return i;
  }
  return -1;
}

/** 当前回合从什么时候开始（最后一条非 steer 用户消息；没有就取第一个事件）。状态行的计时从这里算。 */
export function turnStartedAt(events: readonly ActivityEvent[]): number | null {
  const start = lastTurnStart(events);
  if (start >= 0) return events[start].at;
  return events[0]?.at ?? null;
}

/**
 * 当前回合的候选步骤（最后一条非 steer 用户消息之后）。回合已结束（done/error/
 * interrupted）时返回空数组。子 agent 内部的调用不单独出现，由派出它的那一步代表。
 */
export function activitySteps(events: readonly ActivityEvent[]): SteadyStep[] {
  const start = lastTurnStart(events);
  const turnStart = start >= 0 ? events[start] : undefined;
  const turn = events.slice(start + 1).filter((e) => !(e.kind === "tool" && e.parentId));
  const last = turn[turn.length - 1];
  if (last && last.kind === "state" && IDLE_STATES.has(last.state)) return [];
  if (!turnStart && turn.length === 0) return [];

  const steps: SteadyStep[] = [];
  turn.forEach((event, i) => {
    const next = turn[i + 1];
    switch (event.kind) {
      case "tool": {
        const ended = event.status !== "running";
        steps.push({
          key: event.id,
          text: toolActivityText(event),
          important: isImportantTool(event.name, event.args),
          tool: true,
          stage: "tool",
          ...(toolBrief(event).said ? { said: true } : {}),
          startedAt: event.at,
          ...(ended ? { endedAt: event.at + (event.durationMs ?? 0) } : {}),
        });
        break;
      }
      case "reasoning":
        steps.push({
          key: event.id,
          text: "正在思考",
          important: false,
          stage: "thinking",
          startedAt: event.at,
          ...(next ? { endedAt: next.at } : {}),
        });
        break;
      case "assistant_text":
        steps.push({
          key: event.id,
          text: event.final ? "正在回复" : "正在输出",
          important: false,
          stage: "output",
          startedAt: event.at,
          ...(next ? { endedAt: next.at } : {}),
        });
        break;
      case "state":
        if (event.state === "waiting_user") {
          steps.push({
            key: event.id,
            text: event.detail ? `等待你的决定：${event.detail}` : "等待你的回复",
            important: true,
            waiting: true,
            stage: "waiting",
            startedAt: event.at,
            ...(next ? { endedAt: next.at } : {}),
          });
        } else if (event.state === "compacted") {
          steps.push({
            key: event.id,
            text: "正在压缩上下文",
            important: false,
            stage: "compacting",
            startedAt: event.at,
            endedAt: next?.at ?? event.at,
          });
        }
        break;
      case "user":
        // steer 补充消息：不是一步工作。
        break;
    }
  });

  if (steps.length === 0 && turnStart) {
    return [
      { key: `request:${turnStart.id}`, text: "已发送请求，等待模型响应", important: false, stage: "request", startedAt: turnStart.at },
    ];
  }
  // 最后一步也结束了、回合却没结束：模型在想下一步。
  const tail = steps[steps.length - 1];
  if (tail && tail.endedAt !== undefined) {
    steps.push({ key: `after:${tail.key}`, text: "正在思考", important: false, stage: "thinking", startedAt: tail.endedAt });
  }
  return steps;
}
