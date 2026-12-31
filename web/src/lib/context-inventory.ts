import {
  ContextBreakdownResult,
  ContextInventoryResult,
  type ContextInventoryGroup,
  type ContextInventoryItem,
  type ToolsetInfo,
} from "@hermes/protocol";
import { getGatewayClient, GatewayRpcError } from "@/lib/gateway-client";
import { parseGatewayResult } from "@/lib/gateway-result";
import { METHOD_NOT_FOUND } from "@/lib/gateway-server-requests";
import { translateSkill } from "@/lib/skill-translations";

export type ContextInventoryState =
  | { status: "ready"; detailed: boolean; sessionId: string; data: ContextInventoryResult }
  | { status: "building"; sessionId: string }
  /** 还没有对话，或对话还没发过消息、内核手上没有内容。 */
  | { status: "empty" }
  /** 内核太旧，连分类合计都没有。 */
  | { status: "unsupported" };

const BREAKDOWN_GROUP: Record<string, string> = {
  system_prompt: "system_prompt",
  tool_definitions: "tools",
  subagent_definitions: "tools",
  mcp: "mcp",
  skills: "skills",
  rules: "memory",
  memory: "memory",
  conversation: "conversation",
};

function isMethodMissing(error: unknown): boolean {
  return error instanceof GatewayRpcError && error.code === METHOD_NOT_FOUND;
}

/** 旧内核的分类合计换成同一种形状，只是没有明细。 */
export function inventoryFromBreakdown(breakdown: ContextBreakdownResult): ContextInventoryResult {
  const totals = new Map<string, number>();
  for (const category of breakdown.categories) {
    const group = BREAKDOWN_GROUP[category.id] ?? "system_prompt";
    totals.set(group, (totals.get(group) ?? 0) + category.tokens);
  }
  return ContextInventoryResult.parse({
    ...breakdown,
    status: "ready",
    groups: [...totals].map(([id, tokens]) => ({ id, tokens, items: [] })),
  });
}

/** 取一次占用明细；内核没有新接口就退到分类合计，再没有就说不支持。 */
export async function fetchContextInventory(sessionId: string, profile?: string): Promise<ContextInventoryState> {
  const client = getGatewayClient();
  try {
    const data = parseGatewayResult(
      ContextInventoryResult,
      await client.request("session.context_inventory", { session_id: sessionId, ...(profile ? { profile } : {}) }),
      "session.context_inventory",
    );
    if (data.status === "building") return { status: "building", sessionId };
    return data.status === "ready" ? { status: "ready", detailed: true, sessionId, data } : { status: "empty" };
  } catch (error) {
    if (!isMethodMissing(error)) throw error;
  }
  try {
    const breakdown = parseGatewayResult(
      ContextBreakdownResult,
      await client.request("session.context_breakdown", { session_id: sessionId, ...(profile ? { profile } : {}) }),
      "session.context_breakdown",
    );
    if (breakdown.categories.length === 0) return { status: "empty" };
    return { status: "ready", detailed: false, sessionId, data: inventoryFromBreakdown(breakdown) };
  } catch (error) {
    if (isMethodMissing(error)) return { status: "unsupported" };
    throw error;
  }
}

export async function fetchContextItemText(
  sessionId: string,
  item: string,
  profile?: string | null,
): Promise<{ text: string; masked: boolean }> {
  const result = parseGatewayResult(
    ContextInventoryResult,
    await getGatewayClient().request("session.context_inventory", { session_id: sessionId, item, ...(profile ? { profile } : {}) }),
    "session.context_inventory",
  );
  if (!result.item) throw new Error("这一项已经不在当前上下文里了，请关掉再打开看看。");
  return result.item;
}

// ── 文字 ───────────────────────────────────────────────────────────────

export const CONTEXT_GROUPS = [
  { id: "conversation", label: "对话消息" },
  { id: "system_prompt", label: "系统提示词" },
  { id: "tools", label: "系统工具" },
  { id: "mcp", label: "MCP 工具" },
  { id: "skills", label: "技能" },
  { id: "memory", label: "记忆与说明文件" },
] as const;

const PROMPT_SECTIONS: Record<string, string> = {
  identity: "默认身份",
  help: "Hermes 自身的帮助指引",
  guidance: "工作方式与工具使用指引",
  auto_load: "自动加载的技能全文",
  coding: "写代码时的工作要求",
  workspace: "项目目录与 Git 状态",
  surface: "桌面端界面说明",
  plugins: "插件加入的内容",
  runtime: "档案、时间与运行环境",
  other: "其他内容",
};

const TOOLSETS: Record<string, string> = {
  file: "文件读写",
  terminal: "终端",
  skills: "技能管理",
  delegation: "子智能体",
  connections: "连接管理",
  "browser-use": "浏览器",
  browser: "浏览器（逐步操作）",
  code_execution: "运行代码",
  memory: "记忆",
  web: "网页搜索与读取",
  clarify: "向你提问",
  vision: "看图",
  cronjob: "定时任务",
  session_search: "搜索历史对话",
  todo: "待办清单",
  tts: "文字转语音",
  image_gen: "生成图片",
  video_gen: "生成视频",
  kanban: "看板",
  computer_use: "操作电脑",
  video: "看视频",
  x_search: "搜索 X（Twitter）",
  mobile_device: "手机设备",
  a2a: "A2A 智能体通信",
  catalog: "安装技能和插件",
  context_engine: "查看和压缩上下文",
  project: "桌面端项目",
  other: "其他工具",
};

const MESSAGE_KINDS: Record<string, string> = {
  user: "你的消息",
  assistant: "Hermes 的回复",
  summary: "压缩后的摘要",
  other_message: "其他消息",
};

export function toolsetLabel(name: string, label?: string): string {
  return TOOLSETS[name] ?? label ?? name;
}

export function contextItemTitle(item: Pick<ContextInventoryItem, "kind" | "name">): string {
  switch (item.kind) {
    case "prompt_section": return PROMPT_SECTIONS[item.name] ?? item.name;
    case "skill": return translateSkill(item.name, "").displayName || item.name;
    case "skills_guide": return "技能使用说明";
    case "toolset": return toolsetLabel(item.name);
    case "mcp_server": return `MCP · ${item.name}`;
    case "tool_bridge": return "按需加载的入口和名单";
    case "tool_result": return item.name ? `${item.name} 的返回结果` : "工具返回结果";
    case "soul": return "人格（SOUL.md）";
    case "memory": return "记忆（MEMORY.md）";
    case "user": return "用户画像（USER.md）";
    case "external_memory": return item.name ? `外部记忆（${item.name}）` : "外部记忆";
    case "project_file": return item.name || "项目说明文件";
    default: return MESSAGE_KINDS[item.kind] ?? item.name;
  }
}

/** 这一项在哪个页面管理；跨档案的对话只有技能页能直接打开对应档案。 */
export function contextItemRoute(
  item: Pick<ContextInventoryItem, "kind" | "name">,
  profile?: string,
  activeProfile?: string,
): string | null {
  const normalizedProfile = profile?.trim() || undefined;
  const normalizedActive = activeProfile?.trim() || undefined;
  const isCrossProfile = Boolean(
    normalizedProfile && (!normalizedActive || normalizedProfile !== normalizedActive),
  );
  if (item.kind === "skill") {
    const query = new URLSearchParams({
      skill: item.name,
      ...(normalizedProfile && isCrossProfile ? { profile: normalizedProfile } : {}),
    });
    return `/skills?${query.toString()}`;
  }
  if (isCrossProfile) return null;
  switch (item.kind) {
    case "mcp_server": return `/mcp?server=${encodeURIComponent(item.name)}`;
    case "memory": return "/memory?tab=entries";
    case "user": return "/memory?tab=profile";
    case "external_memory": return "/memconfig";
    case "soul": return "/soul?tab=custom";
    default: return null;
  }
}

/** 内核里的工具集名和可配置的名字不总一样，先按名字找，再看哪个工具集包含这些工具。 */
export function configurableToolset(
  item: Pick<ContextInventoryItem, "kind" | "name" | "tools">,
  toolsets: readonly ToolsetInfo[],
): ToolsetInfo | undefined {
  if (item.kind !== "toolset") return undefined;
  const tools = item.tools ?? [];
  return toolsets.find((row) => row.name === item.name)
    ?? (tools.length > 0 ? toolsets.find((row) => tools.every((tool) => row.tools.includes(tool.name))) : undefined);
}

// ── 数字 ───────────────────────────────────────────────────────────────

export function formatTokens(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(value >= 100_000 ? 0 : 1)}K`;
  return String(Math.max(0, Math.round(value)));
}

export function percentText(tokens: number, max: number): string {
  if (max <= 0) return "";
  if (tokens <= 0) return "0%";
  const percent = (tokens / max) * 100;
  return percent > 0 && percent < 0.1 ? "<0.1%" : `${percent < 10 ? percent.toFixed(1) : Math.round(percent)}%`;
}

export interface ContextLayout {
  used: number;
  max: number;
  /** 自动压缩触发点到窗口上限之间的部分；压缩关着或内核没给时是 0。 */
  reserve: number;
  free: number;
  /** 离自动压缩还差多少；null 表示不会自动压缩或不知道。 */
  untilCompaction: number | null;
}

export function contextLayout(data: ContextInventoryResult): ContextLayout {
  const max = data.context_max;
  const used = data.context_used;
  const trigger = data.compression?.enabled ? Math.min(data.compression.threshold_tokens, max) : 0;
  const reserve = trigger > 0 ? Math.max(0, max - Math.max(trigger, used)) : 0;
  return {
    used,
    max,
    reserve,
    free: Math.max(0, max - used - reserve),
    untilCompaction: trigger > 0 ? Math.max(0, trigger - used) : null,
  };
}

/**
 * 按固定顺序排好的分类；空的不出现，「对话消息」例外。MCP 工具全都用到才加载时也留一行，
 * 不然接了 MCP 的人会以为没有算进来。
 */
export function orderedGroups(
  { groups, deferred }: Pick<ContextInventoryResult, "groups" | "deferred">,
): (ContextInventoryGroup & { label: string; hint?: string })[] {
  return CONTEXT_GROUPS.flatMap(({ id, label }) => {
    const group = groups.find((row) => row.id === id);
    if (group && (group.tokens > 0 || id === "conversation")) return [{ ...group, label }];
    return id === "mcp" && deferred.some((item) => item.kind === "mcp_server")
      ? [{ id, label, tokens: 0, items: [], hint: "用到才加载" }]
      : [];
  });
}

const THRESHOLD_CHOICES = [50, 60, 70, 75, 80, 85, 90] as const;

/** 只列对当前窗口真正有效的档位：窗口较小的模型，内核不接受低于下限的值。 */
export function thresholdChoices(minPercent: number): number[] {
  return THRESHOLD_CHOICES.filter((percent) => percent >= minPercent);
}

export function relativeTime(unixSeconds: number, now = Date.now()): string {
  const seconds = Math.max(0, Math.floor(now / 1000 - unixSeconds));
  if (seconds < 60) return "刚刚";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分钟前`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)} 小时前`;
  return `${Math.floor(seconds / 86_400)} 天前`;
}
