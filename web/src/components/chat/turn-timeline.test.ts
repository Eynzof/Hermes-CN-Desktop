import { createStore } from "jotai/vanilla";
import type { HermesUIMessage, MessagesResponse } from "@hermes/protocol";
import { describe, expect, it } from "vitest";
import type { UiTurnStats } from "@/lib/ui-store";
import { appendSteerAtom, bindPromptReceiptAtom, chatRuntimeBySessionAtom, startPromptAtom } from "@/stores/chat";
import {
  attachTurnStatsMetadata,
  hermesUIMessagesToChatMessages,
  mergeHermesUIMessages,
  messagesResponseToHermesUIMessages,
} from "./message-adapter";
import {
  applyEvent, clientIdOf, clock, emptyRuntime, historyAt, SESSION, statsFrom, timelineOf,
  type RowShape, type Step,
} from "./replay";

/**
 * 长对话回放：逐个事件走一遍，在每一步都把实时内容和“某个时刻拉到的历史”合并，检查
 *   1. 同一段正文、同一个工具只出现一次；
 *   2. 显示顺序和数据库一致；
 *   3. 一个回合只有一条助手消息，一条助手消息只属于一个回合；
 *   4. 历史里有的都显示了；回合全部结束后，和刷新页面后看到的完全一样。
 */
type Kernel = "labels-open-turn" | "labels-at-end";

// ── 剧本 ───────────────────────────────────────────────────────────────

class Script {
  rows: RowShape[] = [];
  private turns = 0;
  private calls = 0;
  private at = 0;
  private turn = "";
  private add(row: Partial<RowShape> & { role: string }) {
    this.at += 7;
    this.rows.push({ id: this.rows.length + 1, len: 0, at: this.at, turn: this.turn, ...row });
  }
  ask() { this.turn = `turn${++this.turns}`; this.add({ role: "user", len: 12 }); return this; }
  /** 后台进程结束，内核自己开的回合。 */
  notice() { this.turn = `turn${++this.turns}`; this.add({ role: "user", len: 60, kind: "process_complete" }); return this; }
  /** 回复途中补充的一句话：同一回合里的又一条用户消息。 */
  steer() { this.add({ role: "user", len: 9 }); return this; }
  /** 一步：可能有推理和正文，然后调用 n 个工具。落库的调用名可能只是包装名。 */
  step({ calls = 1, text = true, wrapped = false, thinking = false } = {}) {
    const ids = Array.from({ length: calls }, () => `call_${++this.calls}`);
    this.add({
      role: "assistant", len: text ? 30 : 0, rlen: thinking ? 20 : 0, finish: "tool_calls",
      calls: ids.map((id) => ({ id, name: wrapped ? "tool_call" : "terminal" })),
    });
    ids.forEach((id) => this.add({ role: "tool", len: 25, call_id: id, tool: wrapped ? "process_manage" : "terminal" }));
    return this;
  }
  say() { this.add({ role: "assistant", len: 80, finish: "stop" }); return this; }
}

/** 照着出问题的那种长对话编的：多次工具调用、插话、几个后台回合接连开始、包装工具名。 */
const longTask = () => new Script()
  .ask().say()
  .ask().step().step({ calls: 2, wrapped: true }).say()
  .ask().step({ thinking: true }).steer().step({ text: false }).say()
  .ask().step({ wrapped: true }).say()
  .notice().step({ wrapped: true, text: false }).say()
  .notice().say()
  .notice().step().step({ wrapped: true }).say()
  .ask().step({ calls: 3 }).steer().steer().step({ wrapped: true }).say()
  .notice().say()
  .ask().step({ thinking: true, wrapped: true }).step({ text: false }).say()
  .rows;

function randomScript(random: () => number): RowShape[] {
  const script = new Script();
  const turns = 4 + Math.floor(random() * 6);
  for (let index = 0; index < turns; index += 1) {
    if (index > 0 && random() < 0.4) script.notice(); else script.ask();
    const steps = Math.floor(random() * 4);
    for (let at = 0; at < steps; at += 1) {
      script.step({ calls: 1 + Math.floor(random() * 2), text: random() < 0.6, wrapped: random() < 0.5, thinking: random() < 0.4 });
      if (random() < 0.25) script.steer();
    }
    script.say();
  }
  return script.rows;
}

function seeded(seed: number): () => number {
  let state = seed * 2_654_435_761 % 4_294_967_296;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return state / 4_294_967_296;
  };
}

// ── 检查 ───────────────────────────────────────────────────────────────

/** 一条界面消息里各段内容来自数据库第几行，按显示顺序。 */
function rowsShown(message: HermesUIMessage, rows: RowShape[]): number[] {
  const callRow = new Map(rows.flatMap((row) => (row.calls ?? []).map((call) => [call.id, row.id] as const)));
  return message.parts.flatMap((part) => {
    if (part.type === "tool") return [callRow.get(part.toolCallId)!];
    if (part.type === "text" || part.type === "steer" || part.type === "notice") {
      return [...part.text.matchAll(/第(\d+)行合成正文|demo-(\d+)/g)].map((match) => Number(match[1] ?? match[2]));
    }
    return [];
  });
}

/**
 * `unnumbered`：旧内核里还没编号的回合。没有任何实时事件时，界面分不清中途补充和新提问，
 * 会暂时多一个头像，等下一个事件或回合结束就好。
 */
function problems(merged: HermesUIMessage[], rows: RowShape[], saved: number, unnumbered?: string | null): string[] {
  const found: string[] = [];
  const turnOf = new Map(rows.map((row) => [row.id, row.turn!]));
  const shown = merged.map((message) => rowsShown(message, rows));
  const flat = shown.flat();
  if (flat.some((row, index) => index > 0 && row < flat[index - 1]!)) found.push(`顺序乱：${flat.join(" ")}`);

  const pieces = merged.flatMap((message) => message.parts.flatMap((part) => {
    if (part.type === "tool") return [part.toolCallId];
    return "text" in part && typeof part.text === "string" ? [...part.text.matchAll(/第\d+行合成(正文|推理)|demo-\d+/g)].map((match) => match[0]) : [];
  }));
  const repeated = pieces.filter((piece, index) => pieces.indexOf(piece) !== index);
  if (repeated.length) found.push(`重复：${repeated.join(" ")}`);

  const replies = new Map<string, number>();
  merged.forEach((message, index) => {
    if (message.role !== "assistant") return;
    const turns = new Set(shown[index]!.map((row) => turnOf.get(row)!));
    if (turns.size > 1) found.push(`一条回复混了几个回合：${[...turns].join(" ")}`);
    turns.forEach((turn) => replies.set(turn, (replies.get(turn) ?? 0) + 1));
  });
  replies.forEach((count, turn) => { if (count > 1 && turn !== unnumbered) found.push(`${turn} 有 ${count} 个助手头像`); });

  const missing = rows.filter((row) => row.id <= saved && row.role !== "tool" && (row.len || row.calls) && !flat.includes(row.id));
  if (missing.length) found.push(`历史里有却没显示：${missing.map((row) => row.id).join(" ")}`);
  return found;
}

/** 用户看得到的内容；id、耗时统计这些不算。 */
const visible = (messages: HermesUIMessage[]) => hermesUIMessagesToChatMessages(messages).map((message) => ({
  role: message.role,
  status: message.status,
  createdAt: message.createdAt,
  blocks: message.blocks?.map((block) => (block.type === "tool"
    ? { tool: block.tool.tool_id, name: block.tool.name, status: block.tool.status }
    : "text" in block ? { type: block.type, text: block.text } : block)),
  text: message.text,
}));

// ── 回放 ───────────────────────────────────────────────────────────────

/** 出错时打印最后几条的结构，方便定位。 */
const brief = (messages: HermesUIMessage[]) => messages.slice(-4).map((message) =>
  `${message.role[0]}<${message.metadata?.gatewayTurnId ?? "?"}${message.metadata?.joinedMidway ? "~" : ""}${message.metadata?.turnOpen ? "+" : ""} ${message.status}>` +
  message.parts.map((part) => part.type === "tool" ? part.toolCallId : "text" in part && typeof part.text === "string" ? `${part.type}:${part.text.replace(/字+/g, "")}` : part.type).join(",")).join(" | ");

class Window {
  private store = createStore();
  stats: UiTurnStats[] = [];
  history: MessagesResponse;
  savedRow = 0;
  savedOpenTurn: string | null = null;
  /** 切走再切回、刷新：实时内容清空，从头拉历史。 */
  constructor(private rows: RowShape[], private kernel: Kernel, private receipts = true) {
    this.reset();
    this.history = historyAt(rows, 0, null, kernel);
  }
  get runtime() { return this.store.get(chatRuntimeBySessionAtom)[SESSION]!; }
  reset() { this.store.set(chatRuntimeBySessionAtom, { [SESSION]: emptyRuntime() }); }
  fetch(step: Step) {
    this.savedRow = step.row;
    this.savedOpenTurn = step.openTurn;
    this.history = historyAt(this.rows, step.row, step.openTurn, this.kernel);
  }
  apply(step: Step) {
    if (step.prompt) {
      const clientMessageId = clientIdOf(step.prompt.turn);
      this.store.set(startPromptAtom, {
        sessionId: SESSION, text: step.prompt.text, now: clock(step), clientMessageId,
        historyBoundaryId: messagesResponseToHermesUIMessages(this.history).at(-1)?.id ?? null,
      });
      if (this.receipts) {
        this.store.set(bindPromptReceiptAtom, {
          sessionId: SESSION, clientMessageId, receipt: { status: "streaming", turn_id: step.prompt.turn },
        });
      }
    }
    if (step.steer) this.store.set(appendSteerAtom, { sessionId: SESSION, text: step.steer });
    this.store.set(chatRuntimeBySessionAtom, (state) => ({ ...state, [SESSION]: applyEvent(state[SESSION]!, step) }));
    if (step.completes) this.stats = statsFrom(this.runtime, this.stats);
  }
  merged(history = this.history) {
    return mergeHermesUIMessages(
      attachTurnStatsMetadata(messagesResponseToHermesUIMessages(history), this.stats),
      this.runtime.messages,
    );
  }
  check(label: string) {
    const seen = this.runtime.messages.some((message) => message.metadata?.gatewayTurnId === this.savedOpenTurn);
    const found = problems(this.merged(), this.rows, this.savedRow,
      this.kernel === "labels-at-end" && !seen ? this.savedOpenTurn : null);
    if (found.length) throw new Error(`${label}\n${found.join("\n")}\nLIVE ${brief(this.runtime.messages)}\nSAVED ${brief(messagesResponseToHermesUIMessages(this.history))}`);
  }
  expectSameAfterReload(step: Step) {
    this.fetch(step);
    const now = visible(this.merged());
    expect(now).toEqual(visible(messagesResponseToHermesUIMessages(this.history)));
  }
}

const KERNELS: Kernel[] = ["labels-open-turn", "labels-at-end"];

describe.each(KERNELS)("长对话时间线（%s）", (kernel) => {
  it("每个回合结束才刷新历史", () => {
    const rows = longTask();
    const steps = timelineOf(rows);
    const view = new Window(rows, kernel);
    steps.forEach((step, index) => {
      view.apply(step);
      view.check(`第 ${index} 步 ${step.event?.type}`);
      if (step.completes) {
        view.expectSameAfterReload(step);
        view.check(`第 ${index} 步，回合结束后刷新历史`);
      }
    });
  });

  it("任何时刻刷新历史都不重复、不乱序、不断开", () => {
    const rows = longTask();
    const steps = timelineOf(rows);
    // 历史在第 at 步拉到，之后一直用它，直到几步以后。
    for (let at = 0; at < steps.length; at += 1) {
      const view = new Window(rows, kernel, at % 2 === 0);
      steps.slice(0, at + 12).forEach((step, index) => {
        view.apply(step);
        if (index === at) view.fetch(step);
        if (index >= at) view.check(`第 ${at} 步刷新，看第 ${index} 步`);
      });
    }
  });

  it("回合进行中切走再切回或刷新页面", () => {
    const rows = longTask();
    const steps = timelineOf(rows);
    for (let at = 1; at < steps.length; at += 1) {
      const view = new Window(rows, kernel);
      steps.forEach((step, index) => {
        view.apply(step);
        if (index === at) { view.reset(); view.fetch(step); }
        if (step.completes) view.fetch(step);
        view.check(`第 ${at} 步重新打开，看第 ${index} 步`);
      });
      view.expectSameAfterReload(steps.at(-1)!);
    }
  }, 30_000);

  it("断线漏掉几个事件，重连后用历史补上", () => {
    const rows = longTask();
    const steps = timelineOf(rows);
    for (let at = 1; at < steps.length - 4; at += 1) {
      const view = new Window(rows, kernel);
      steps.forEach((step, index) => {
        const lost = index >= at && index < at + 3 && !step.prompt && !step.steer;
        if (!lost) view.apply(step);
        if (index === at + 2 || step.completes) view.fetch(step);
        if (!lost) view.check(`第 ${at} 步起断线，看第 ${index} 步`);
      });
      view.expectSameAfterReload(steps.at(-1)!);
    }
  }, 30_000);

  it.each(Array.from({ length: 60 }, (_, index) => index + 1))("随机长对话 %i", (seed) => {
    const random = seeded(seed);
    const rows = randomScript(random);
    const steps = timelineOf(rows);
    const view = new Window(rows, kernel, random() < 0.5);
    let losing = 0;
    steps.forEach((step, index) => {
      const lost = losing > 0 && !step.prompt && !step.steer;
      if (losing > 0) losing -= 1;
      if (!lost) view.apply(step);
      const roll = random();
      if (losing === 0 && lost) view.fetch(step);
      else if (roll < 0.12) view.fetch(step);
      else if (roll < 0.17) { view.reset(); view.fetch(step); }
      else if (roll < 0.21) losing = 1 + Math.floor(random() * 5);
      if (!lost) view.check(`种子 ${seed}，第 ${index} 步 ${step.event?.type}`);
    });
    view.expectSameAfterReload(steps.at(-1)!);
  });
});

it("统计按序号贴错位置时，不能改写历史属于哪个回合", () => {
  const rows = longTask();
  const steps = timelineOf(rows);
  const history = historyAt(rows, rows.length, null, "labels-at-end");
  const before = messagesResponseToHermesUIMessages(history);
  const stats = ["turn9", "turn8", "x"].map((gatewayTurnId, index) => ({
    id: `s${index}`, sessionId: "s", clientMessageId: `m${index}`, turnIndex: index + 1, contentHash: "对不上",
    metadata: { gatewayTurnId, messageId: "别的消息", model: "demo" }, createdAt: 1,
  })) as unknown as UiTurnStats[];
  const after = attachTurnStatsMetadata(before, stats);
  expect(after.map((message) => message.metadata?.gatewayTurnId)).toEqual(before.map((message) => message.metadata?.gatewayTurnId));
  expect(after.map((message) => message.metadata?.messageId)).toEqual(before.map((message) => message.metadata?.messageId));
  expect(after.filter((message) => message.metadata?.model === "demo").map((message) => message.metadata?.gatewayTurnId))
    .toEqual(["turn8", "turn9"]);
  expect(steps.length).toBeGreaterThan(50);
});
