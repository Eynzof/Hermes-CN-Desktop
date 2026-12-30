import { atom } from "jotai";
import { getSessionRuntimeAtom } from "./chat";
import { activeProfileAtom } from "./ui";
import type { GatewayEvent } from "@hermes/protocol";

import {
  classifyCliDelegation,
  classifyFromContext,
  extractResult,
  resultFromWire,
  subEventFromWire,
  timelineFromOutput,
  type CliDelegationAgent,
  type CliDelegationResult,
  type CliDelegationSubEvent,
} from "../lib/cli-delegation";
import { parseToolResultRecord, toolResultError } from "../lib/tool-result";
import { recordFeatureUsed } from "../lib/telemetry-features";

// CLI 委派（Claude Code / Codex / DeepSeek Harness / Gemini CLI）监视状态。
//
// 数据来源两条路，事件源优先（Core P-047，tui_gateway/cli_delegation.py）：
//   delegation.cli.started / .output / .completed，delegation_id == tool_call_id。
// 旧内核回退：对 tool.start 的 context 做临时判定（80 字符截断，宽松），
// tool.complete 的全量 args.command 做权威确认——不命中即删临时条目；
// 后台委派旧内核不跟踪，诚实标注 detached。
//
// 与 subagents.ts 不同：委派**不随 message.start 清空**——后台委派跨回合
// 存续是特性（codex exec --full-auto 可能跑十几分钟）。每会话 cap 20 条。

export type CliDelegationStatus = "running" | "completed" | "failed" | "killed" | "lost" | "detached";
export type CliDelegationOrigin = "events" | "fallback";
export type CliDelegationExecution = "foreground" | "background";

export interface CliDelegationEntry {
  id: string; // delegation_id == tool_call_id
  profile?: string; // History-only entries have no live owner.
  agent: CliDelegationAgent;
  origin: CliDelegationOrigin;
  execution: CliDelegationExecution;
  status: CliDelegationStatus;
  mode?: string;
  promptExcerpt: string;
  command?: string;
  workdir?: string | null;
  flags?: Record<string, unknown>;
  startedAt: number;
  completedAt?: number;
  durationS?: number;
  exitCode?: number | null;
  outputTail: string;
  timeline: CliDelegationSubEvent[];
  result?: CliDelegationResult;
  errorText?: string;
  truncated?: boolean;
}

const MAX_ENTRIES_PER_SESSION = 20;
const OUTPUT_TAIL_CAP = 8000;
const TIMELINE_CAP = 200;

const TERMINAL_STATUSES: ReadonlySet<CliDelegationStatus> = new Set([
  "completed", "failed", "killed", "lost",
]);

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

const str = (v: unknown) => (typeof v === "string" ? v : "");
const numOrUndef = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

const asAgent = (v: unknown): CliDelegationAgent | null =>
  v === "claude-code" || v === "codex" || v === "dsh" || v === "gemini" ? v : null;

const asStatus = (v: unknown): CliDelegationStatus =>
  v === "completed" || v === "failed" || v === "killed" || v === "lost" || v === "detached"
    ? v
    : "completed";

const asExecution = (v: unknown): CliDelegationExecution =>
  v === "background" ? "background" : "foreground";

const appendTail = (tail: string, chunk: string) => {
  if (!chunk) return tail;
  const next = tail + chunk;
  return next.length > OUTPUT_TAIL_CAP ? next.slice(-OUTPUT_TAIL_CAP) : next;
};

const appendTimeline = (
  timeline: CliDelegationSubEvent[],
  events: CliDelegationSubEvent[],
): CliDelegationSubEvent[] => {
  if (!events.length) return timeline;
  return [...timeline, ...events].slice(-TIMELINE_CAP);
};

const mergeResult = (
  base: CliDelegationResult | undefined,
  patch: CliDelegationResult | undefined,
): CliDelegationResult | undefined => {
  if (!patch) return base;
  const defined = Object.fromEntries(
    Object.entries(patch).filter(([, value]) => value !== undefined),
  ) as CliDelegationResult;
  return { ...(base ?? {}), ...defined };
};

const resultFromEvents = (
  events: readonly CliDelegationSubEvent[],
): CliDelegationResult | undefined => {
  let result: CliDelegationResult | undefined;
  for (const event of events) {
    if (event.kind !== "init" && event.kind !== "result") continue;
    const {
      kind: _kind,
      toolName: _toolName,
      ...fields
    } = event;
    result = mergeResult(result, fields);
  }
  return result;
};

const capList = (list: CliDelegationEntry[]): CliDelegationEntry[] =>
  list.length > MAX_ENTRIES_PER_SESSION ? list.slice(-MAX_ENTRIES_PER_SESSION) : list;

const upsert = (
  list: CliDelegationEntry[],
  entry: CliDelegationEntry,
): CliDelegationEntry[] => {
  const idx = list.findIndex((item) => item.id === entry.id);
  return idx >= 0 ? list.map((item) => (item.id === entry.id ? entry : item)) : capList([...list, entry]);
};

// ── 纯 reducer（全部导出供单测） ──────────────────────────────────────────

export function applyStarted(
  list: CliDelegationEntry[],
  payload: Record<string, unknown>,
  now: number,
): CliDelegationEntry[] {
  const id = str(payload.delegation_id) || str(payload.tool_id);
  const agent = asAgent(payload.agent);
  if (!id || !agent) return list;
  const prev = list.find((item) => item.id === id);
  const entry: CliDelegationEntry = {
    id,
    agent,
    origin: "events",
    execution: asExecution(payload.execution),
    status: "running",
    mode: str(payload.mode) || prev?.mode,
    promptExcerpt: str(payload.prompt_excerpt) || prev?.promptExcerpt || "",
    command: str(payload.command_redacted) || prev?.command,
    workdir: typeof payload.workdir === "string" ? payload.workdir : (prev?.workdir ?? null),
    flags: isRecord(payload.flags) ? payload.flags : prev?.flags,
    startedAt: prev?.startedAt ?? now,
    outputTail: prev?.outputTail ?? "",
    timeline: prev?.timeline ?? [],
  };
  return upsert(list, entry);
}

export function applyOutput(
  list: CliDelegationEntry[],
  payload: Record<string, unknown>,
): CliDelegationEntry[] {
  const id = str(payload.delegation_id);
  if (!id) return list;
  const idx = list.findIndex((item) => item.id === id);
  if (idx < 0) return list;
  const prev = list[idx]!;
  if (TERMINAL_STATUSES.has(prev.status)) return list;
  const wireEvents = Array.isArray(payload.events)
    ? payload.events.map(subEventFromWire).filter((e): e is CliDelegationSubEvent => e !== null)
    : [];
  const liveResult = resultFromEvents(wireEvents);
  const next: CliDelegationEntry = {
    ...prev,
    workdir: liveResult?.workdir ?? prev.workdir,
    outputTail: appendTail(prev.outputTail, str(payload.chunk)),
    timeline: appendTimeline(prev.timeline, wireEvents),
    result: mergeResult(prev.result, liveResult),
    truncated: payload.truncated === true ? true : prev.truncated,
  };
  return list.map((item) => (item.id === id ? next : item));
}

export function applyCompleted(
  list: CliDelegationEntry[],
  payload: Record<string, unknown>,
  now: number,
): CliDelegationEntry[] {
  const id = str(payload.delegation_id);
  if (!id) return list;
  const idx = list.findIndex((item) => item.id === id);
  if (idx < 0) return list;
  const prev = list[idx]!;
  const outputTail = str(payload.output_tail);
  const completedResult = resultFromWire(payload.result);
  const completedError =
    str(payload.error).trim() ||
    (isRecord(payload.result) ? str(payload.result.error).trim() : "") ||
    (completedResult?.isError ? str(completedResult.text).trim() : "") ||
    prev.errorText;
  const next: CliDelegationEntry = {
    ...prev,
    status: asStatus(payload.status),
    completedAt: now,
    durationS: numOrUndef(payload.duration_s) ?? prev.durationS,
    exitCode:
      typeof payload.exit_code === "number" ? payload.exit_code : payload.exit_code === null ? null : prev.exitCode,
    outputTail: outputTail || prev.outputTail,
    workdir: completedResult?.workdir ?? prev.workdir,
    result: mergeResult(prev.result, completedResult),
    ...(completedError ? { errorText: completedError } : {}),
    timeline:
      prev.timeline.length === 0 && outputTail
        ? timelineFromOutput(prev.agent, outputTail, TIMELINE_CAP)
        : prev.timeline,
  };
  return list.map((item) => (item.id === id ? next : item));
}

/** 回退：tool.start 的 args.command（优先）或截断 context 临时判定。 */
export function applyFallbackToolStart(
  list: CliDelegationEntry[],
  payload: Record<string, unknown>,
  now: number,
): CliDelegationEntry[] {
  const toolName = str(payload.name) || str(payload.tool_name);
  if (toolName !== "terminal") return list;
  const id = str(payload.tool_id) || str(payload.tool_call_id);
  if (!id) return list;
  const args = isRecord(payload.args) ? payload.args : undefined;
  const command = args ? str(args.command) : "";
  const spec = command
    ? classifyCliDelegation(command, args)
    : classifyFromContext(str(payload.context) || undefined, args);
  if (!spec) return list;
  // Deduplicate per call. One session may mix native events and launchers
  // recognized only on Desktop (e.g. codex.cmd on an older Core).
  if (list.some((item) => item.id === id)) return list;
  const entry: CliDelegationEntry = {
    id,
    agent: spec.agent,
    origin: "fallback",
    execution: spec.flags.background ? "background" : "foreground",
    status: "running",
    mode: spec.mode,
    promptExcerpt: spec.promptExcerpt,
    ...(command ? { command } : {}),
    workdir: spec.workdir,
    flags: spec.flags,
    startedAt: now,
    outputTail: "",
    timeline: [],
  };
  return capList([...list, entry]);
}

const FAILURE_STATUSES = new Set(["error", "failed", "blocked", "disabled", "pending_approval"]);

function resolveToolFailure(params: {
  payloadError?: unknown;
  isErrorFlag?: boolean;
  resultObj?: Record<string, unknown>;
  rawResult?: unknown;
  exitCode?: number;
  stateIsError?: boolean;
  explicitErrorText?: string;
}): { failed: boolean; errorText?: string } {
  const { payloadError, isErrorFlag, resultObj, rawResult, exitCode, stateIsError, explicitErrorText } = params;
  const statusStr = str(resultObj?.status);
  const statusFailed = FAILURE_STATUSES.has(statusStr);
  const statusDetail = statusFailed
    ? (str(resultObj?.message).trim() ||
      str(resultObj?.note).trim() ||
      str(resultObj?.detail).trim() ||
      statusStr)
    : undefined;
  const rawPlainError =
    (isErrorFlag || stateIsError) && typeof rawResult === "string" && rawResult.trim() && !resultObj
      ? rawResult.trim()
      : undefined;

  const errorText =
    (typeof explicitErrorText === "string" && explicitErrorText.trim() ? explicitErrorText.trim() : undefined) ??
    (typeof payloadError === "string" && payloadError.trim() ? payloadError.trim() : undefined) ??
    toolResultError(resultObj ?? rawResult) ??
    statusDetail ??
    rawPlainError;

  const failed =
    Boolean(stateIsError) ||
    Boolean(isErrorFlag) ||
    payloadError === true ||
    Boolean(errorText) ||
    statusFailed ||
    resultObj?.success === false ||
    resultObj?.error === true ||
    (typeof resultObj?.error === "object" && resultObj.error !== null) ||
    (exitCode !== undefined && exitCode !== 0);

  return { failed, errorText };
}

/** 回退：tool.complete 的全量 args.command 权威确认与终态（兼容对象型与 Canonical JSON 字符串型 result）。 */
export function applyFallbackToolComplete(
  list: CliDelegationEntry[],
  payload: Record<string, unknown>,
  now: number,
): CliDelegationEntry[] {
  const toolName = str(payload.name) || str(payload.tool_name);
  if (toolName !== "terminal") return list;
  const id = str(payload.tool_id) || str(payload.tool_call_id);
  if (!id) return list;
  const idx = list.findIndex((item) => item.id === id);
  const prev = idx >= 0 ? list[idx]! : undefined;
  if (prev && TERMINAL_STATUSES.has(prev.status)) return list;

  const args = isRecord(payload.args) ? payload.args : undefined;
  const command = args ? str(args.command) : "";
  const spec = command ? classifyCliDelegation(command, args) : null;

  if (!spec) {
    // 权威判定不是委派：临时条目是误报，删除；本就没有条目则不动。
    return prev ? list.filter((item) => item.id !== id) : list;
  }

  const result = parseToolResultRecord(payload.result);
  const output = result
    ? str(result.output)
    : typeof payload.result === "string"
      ? payload.result
      : "";
  const exitCode = result && typeof result.exit_code === "number" ? result.exit_code : undefined;
  const { failed, errorText } = resolveToolFailure({
    payloadError: payload.error,
    isErrorFlag: payload.is_error === true,
    resultObj: result,
    rawResult: payload.result,
    exitCode,
  });

  const background = Boolean(spec.flags.background);
  // 新内核后台 tool.complete 只是“进程已启动”，真正终态仍由原生 watcher
  // 事件给出；仅启动失败时用通用 tool.complete 立即收口。
  if (prev?.origin === "events" && background && !failed) return list;
  const status: CliDelegationStatus = background
    ? failed
      ? "failed"
      : "detached" // 旧内核不跟踪后台进程，诚实标注
    : failed
      ? "failed"
      : "completed";
  const extractedResult = background ? undefined : extractResult(spec.agent, output);
  const parsedTimeline = background ? [] : timelineFromOutput(spec.agent, output, TIMELINE_CAP);
  const finalErrorText = errorText ?? prev?.errorText;

  const entry: CliDelegationEntry = {
    id,
    agent: spec.agent,
    origin: prev?.origin ?? "fallback",
    execution: background ? "background" : "foreground",
    status,
    mode: spec.mode,
    promptExcerpt: spec.promptExcerpt || prev?.promptExcerpt || "",
    command,
    workdir: extractedResult?.workdir ?? spec.workdir ?? prev?.workdir ?? null,
    flags: spec.flags,
    startedAt: prev?.startedAt ?? now,
    completedAt: background && !failed ? undefined : now,
    durationS: numOrUndef(payload.duration_s),
    exitCode: exitCode ?? null,
    outputTail: background ? (prev?.outputTail ?? "") : (output.slice(-OUTPUT_TAIL_CAP) || prev?.outputTail || ""),
    timeline: background
      ? (prev?.timeline ?? [])
      : (parsedTimeline.length ? parsedTimeline : (prev?.timeline ?? [])),
    result: background ? prev?.result : mergeResult(prev?.result, extractedResult),
    ...(finalErrorText ? { errorText: finalErrorText } : {}),
  };
  return prev ? list.map((item) => (item.id === id ? entry : item)) : capList([...list, entry]);
}

// ── 历史重载恢复 ─────────────────────────────────────────────────────────

/** 从历史消息的 tool part（input=args, output=result）恢复已完成的委派条目。
 *  实时 store 不落盘，重载后由 message-timeline 在渲染路径调用本函数按需重建。 */
export function entryFromHistoryToolPart(part: {
  toolCallId: string;
  name: string;
  input?: unknown;
  output?: unknown;
  errorText?: string;
  state: string;
  startedAt?: number;
  completedAt?: number;
}): CliDelegationEntry | null {
  if (part.name !== "terminal") return null;
  const args = isRecord(part.input) ? part.input : undefined;
  const command = args ? str(args.command) : "";
  if (!command) return null;
  const spec = classifyCliDelegation(command, args);
  if (!spec) return null;

  const resultObj = parseToolResultRecord(part.output);
  const output = resultObj ? str(resultObj.output) : str(part.output);
  const exitCode = resultObj && typeof resultObj.exit_code === "number" ? resultObj.exit_code : undefined;
  const { failed, errorText } = resolveToolFailure({
    resultObj,
    rawResult: part.output,
    exitCode,
    stateIsError: part.state === "error",
    explicitErrorText: part.errorText,
  });

  const background = Boolean(spec.flags.background);
  const extractedResult = background || !output ? undefined : extractResult(spec.agent, output);
  const status: CliDelegationStatus =
    failed ? "failed" : part.state === "running" ? "running" : background ? "detached" : "completed";
  return {
    id: part.toolCallId,
    agent: spec.agent,
    origin: "fallback",
    execution: background ? "background" : "foreground",
    status,
    mode: spec.mode,
    promptExcerpt: spec.promptExcerpt,
    command,
    workdir: extractedResult?.workdir ?? spec.workdir,
    flags: spec.flags,
    startedAt: part.startedAt ?? 0,
    completedAt: part.completedAt,
    exitCode: exitCode ?? null,
    outputTail: background ? "" : output.slice(-OUTPUT_TAIL_CAP),
    timeline: background ? [] : timelineFromOutput(spec.agent, output, TIMELINE_CAP),
    result: extractedResult,
    ...(errorText ? { errorText } : {}),
  };
}

export const activeCliDelegationCount = (items: readonly CliDelegationEntry[]) =>
  items.filter((item) => item.status === "running").length;

/** 面板「清空已结束」：只留仍在运行的委派（detached 视为已结束，可清）。 */
export function dropFinishedCliDelegations(list: readonly CliDelegationEntry[], profile?: string): CliDelegationEntry[] {
  const next = list.filter((item) => item.status === "running" || (profile && (item.profile ?? "default") !== profile));
  return next.length === list.length ? (list as CliDelegationEntry[]) : next;
}

// ── Jotai state + gateway routing ───────────────────────────────────────────

export const cliDelegationsBySessionAtom = atom<Record<string, CliDelegationEntry[]>>({});

// Keep the existing session-id index for activity consumers. A tool id is
// unique only inside one owner's session, including for native/fallback routing.
export function delegationsForProfile(list: CliDelegationEntry[], profile: string) {
  return list.filter((entry) => (entry.profile ?? "default") === profile);
}

const CLI_DELEGATION_EVENT_TYPES: ReadonlySet<string> = new Set([
  "delegation.cli.started",
  "delegation.cli.output",
  "delegation.cli.completed",
]);

/** Route a gateway event into the CLI delegation store. Called from chat.ts's
 *  applyGatewayEventAtom (the single event funnel), right after the subagent
 *  routing. 注意不随 message.start 清空（后台委派跨回合存续）。 */
export const routeCliDelegationGatewayEventAtom = atom(
  null,
  (get, set, event: GatewayEvent, now: number = Date.now()) => {
    const sid = event.session_id;
    const type = event.type;
    const native = CLI_DELEGATION_EVENT_TYPES.has(type);
    if (!sid || (!native && type !== "tool.start" && type !== "tool.complete")) return;
    const payload = isRecord(event.payload) ? event.payload : {};
    if (!native && (str(payload.name) || str(payload.tool_name)) !== "terminal") return;

    // Canonical frames often carry only replay_epoch/subscription_id. The
    // gateway reducer has already verified and bound their owner to the runtime.
    const profile = str(event.profile).trim() || get(getSessionRuntimeAtom(sid)).ownerProfile || get(activeProfileAtom);

    set(cliDelegationsBySessionAtom, (state) => {
      const list = state[sid] ?? [];
      const prev = delegationsForProfile(list, profile);
      let next: CliDelegationEntry[];
      switch (type) {
        case "delegation.cli.started":
          recordFeatureUsed("coding_agents");
          next = applyStarted(prev, payload, now);
          break;
        case "delegation.cli.output": next = applyOutput(prev, payload); break;
        case "delegation.cli.completed": next = applyCompleted(prev, payload, now); break;
        case "tool.start": next = applyFallbackToolStart(prev, payload, now); break;
        default: next = applyFallbackToolComplete(prev, payload, now);
      }
      if (next === prev) return state;
      const others = list.filter((entry) => (entry.profile ?? "default") !== profile);
      return { ...state, [sid]: [...others, ...next.map((entry) => entry.profile ? entry : { ...entry, profile })] };
    });
  },
);

/** 面板「清空已结束」动作：对给到的候选会话 id 逐个清掉终态/未跟踪的委派。 */
export const clearFinishedCliDelegationsAtom = atom(
  null,
  (_get, set, sessionIds: (string | undefined)[], profile?: string) => {
    set(cliDelegationsBySessionAtom, (state) => {
      let next = state;
      let changed = false;
      for (const sid of sessionIds) {
        if (!sid) continue;
        const prevList = next[sid];
        if (!prevList?.length) continue;
        const filtered = dropFinishedCliDelegations(prevList, profile);
        if (filtered !== prevList) {
          if (!changed) {
            next = { ...next };
            changed = true;
          }
          next[sid] = filtered;
        }
      }
      return next;
    });
  },
);
