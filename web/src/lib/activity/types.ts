// 「执行历史」面板的数据形状。输入是 session-2 的适配器从聊天 store 拼出的
// ActivityEvent[]（按发生顺序），输出是右侧时间线一行一项的 HistoryItem[]。
// 约定见 design-refs/stillfail-study.zh.md §7。

export type ActivityEvent =
  | { kind: "user"; id: string; at: number; text: string; steer?: boolean }
  /** final=回合最后一段（聊天栏里显示全文）；否则是 Agent 边干边说的叙述。 */
  | { kind: "assistant_text"; id: string; at: number; text: string; final: boolean }
  | { kind: "reasoning"; id: string; at: number; text: string }
  | {
      kind: "tool";
      id: string;
      at: number;
      name: string;
      /** 工具参数：对象，或模型给的 JSON 字符串（可能被截断）。 */
      args: unknown;
      description?: string;
      status: "running" | "ok" | "error";
      result?: string;
      durationMs?: number;
      /** 子 agent 里的调用：指向派出它的 delegate_task。 */
      parentId?: string;
    }
  | {
      kind: "state";
      id: string;
      at: number;
      state: "waiting_user" | "done" | "error" | "compacted" | "interrupted";
      detail?: string;
    };

export type UserEvent = Extract<ActivityEvent, { kind: "user" }>;
export type AssistantTextEvent = Extract<ActivityEvent, { kind: "assistant_text" }>;
export type ReasoningEvent = Extract<ActivityEvent, { kind: "reasoning" }>;
export type ToolEvent = Extract<ActivityEvent, { kind: "tool" }>;
export type StateEvent = Extract<ActivityEvent, { kind: "state" }>;

/** 工具「在做什么」的类别：决定图标、动词和分组摘要里的计数短语。 */
export type ToolKind =
  | "read"
  | "search"
  | "edit"
  | "command"
  | "code"
  | "web"
  | "agent"
  | "skill"
  | "memory"
  | "plan"
  | "ask"
  | "other";

export interface StepRow {
  type: "step";
  event: ToolEvent;
  kind: ToolKind;
  /** 这一步派出的子 agent 里发生的调用（parentId 指向它）。 */
  children: ToolEvent[];
}

export interface ThoughtRow {
  type: "thought";
  event: ReasoningEvent;
}

export type GroupRow = StepRow | ThoughtRow;

export type GroupStatus = "running" | "ok" | "error";

export interface HistoryGroup {
  type: "group";
  /** `g:<首行事件 id>`：同一组在流式更新中 key 保持不变。 */
  id: string;
  at: number;
  /** 最后一行结束的时间（进行中的步骤按开始时间算）。 */
  endAt: number;
  rows: GroupRow[];
  summary: string;
  status: GroupStatus;
  failures: number;
  running: number;
}

export type HistoryItem =
  | { type: "received"; id: string; at: number; event: UserEvent }
  | { type: "narration"; id: string; at: number; event: AssistantTextEvent }
  | { type: "sent"; id: string; at: number; event: AssistantTextEvent }
  | { type: "state"; id: string; at: number; event: StateEvent }
  | HistoryGroup
  | { type: "divider"; id: string; at: number; label: string };

/** 面板上方的过滤器。io=「只看收发」。 */
export type HistoryFilter = "all" | "io" | "edits" | "errors";

/**
 * 详情弹层里的用量。字段和 Core 的 `session.usage`（@hermes/protocol 的 SessionUsageResult）同名，
 * 可以直接把轮询到的结果传进来。
 */
export interface ActivityUsage {
  context_used?: number | null;
  context_max?: number | null;
  context_percent?: number | null;
  calls?: number | null;
  cache_read?: number | null;
  cache_write?: number | null;
  input?: number | null;
  output?: number | null;
  compressions?: number | null;
  cost_usd?: number | null;
  cost_status?: string | null;
}

/** 头部第二行「模型 · 提供商 · 推理深度 · 模式」，空的项不显示。 */
export interface ActivityAgent {
  model?: string | null;
  provider?: string | null;
  reasoning?: string | null;
  mode?: string | null;
}
