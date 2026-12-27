// 思考强度（Reasoning Effort）——与后端 Hermes-CN-Core 的事实来源对齐。
//
// 后端常量 `VALID_REASONING_EFFORTS = ("minimal", "low", "medium", "high",
// "xhigh", "max")`（hermes_constants.py），外加特殊值 "none" 表示关闭推理
// （parse_reasoning_effort("none") → {"enabled": False}）。
// 全局默认在 config.yaml 的 `agent.reasoning_effort`。在对话里选的档位只属于那个
// 对话：网关 `config.set`（key="reasoning"，带 session_id）把它存进会话自己的
// model_config.reasoning_config，不改 config.yaml。

import { atom } from "jotai";
import { modelSelectionScopeKey } from "@/lib/last-used-model";
import { readUiValue, writeUiValue } from "@/lib/ui-store";

export const REASONING_EFFORTS = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;

export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

// 下拉菜单里的完整中文标签。
export const REASONING_EFFORT_LABELS: Record<ReasoningEffort, string> = {
  none: "关闭思考",
  minimal: "最小",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "极高",
  max: "最大",
};

// 工具栏 trigger 上的紧凑标签（"关闭思考" 在 trigger 里显得啰嗦）。
export const REASONING_EFFORT_SHORT_LABELS: Record<ReasoningEffort, string> = {
  none: "关闭",
  minimal: "最小",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "极高",
  max: "最大",
};

// 未显式指定思考深度时的中性标签：不同模型/服务商的默认深度不同
// （例如部分模型未指定时服务端默认走 high），UI 不应默认标注或高亮“中”。
export const REASONING_EFFORT_DEFAULT_LABEL = "默认";

// 历史兼容常量（旧 tui_gateway config.get 回落值）；新 UI 展示未设置态一律使用
// REASONING_EFFORT_DEFAULT_LABEL（“默认”），禁止据此暗指或高亮“中”。
export const DEFAULT_REASONING_EFFORT: ReasoningEffort = "medium";

/** 工具栏与紧凑位置的思考强度文案：未显式设置时返回中性“默认”。 */
export function reasoningEffortShortLabel(value: ReasoningEffort | null | undefined): string {
  return value ? REASONING_EFFORT_SHORT_LABELS[value] : REASONING_EFFORT_DEFAULT_LABEL;
}

/** 菜单与完整标题使用的思考强度文案：未显式设置时返回中性“默认”。 */
export function reasoningEffortFullLabel(value: ReasoningEffort | null | undefined): string {
  return value ? REASONING_EFFORT_LABELS[value] : REASONING_EFFORT_DEFAULT_LABEL;
}

/** 是否为合法的思考强度取值。 */
export function isReasoningEffort(value: unknown): value is ReasoningEffort {
  return (
    typeof value === "string" &&
    (REASONING_EFFORTS as readonly string[]).includes(value)
  );
}

/**
 * 把后端/配置里读到的任意值规整成合法的思考强度。
 * 大小写不敏感、去空白；无法识别（含空串）返回 null，表示"未显式设置"。
 */
export function normalizeReasoningEffort(value: unknown): ReasoningEffort | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  return isReasoningEffort(normalized) ? normalized : null;
}

/**
 * 从 `/api/config` 返回的完整配置里取出 `agent.reasoning_effort`。
 * 读不到或非法时返回 null（调用方据此回落到后端默认）。
 */
export function reasoningEffortFromConfig(
  config: Record<string, unknown> | undefined | null,
): ReasoningEffort | null {
  if (!config || typeof config !== "object") return null;
  const agent = (config as Record<string, unknown>)["agent"];
  if (!agent || typeof agent !== "object") return null;
  return normalizeReasoningEffort(
    (agent as Record<string, unknown>)["reasoning_effort"],
  );
}

/**
 * 这个对话自己的档位（会话详情的 model_config.reasoning_config）。
 * 会话没有单独设置过时返回 null，调用方再看全局配置。
 */
export function reasoningEffortFromSession(
  session: { model?: string; model_config?: unknown } | undefined | null,
): ReasoningEffort | null {
  let config = session?.model_config;
  if (typeof config === "string") {
    try { config = JSON.parse(config); } catch { return null; }
  }
  const reasoning = (config as { reasoning_config?: unknown } | null | undefined)?.reasoning_config;
  if (!reasoning || typeof reasoning !== "object") return null;
  const { enabled, effort } = reasoning as { enabled?: unknown; effort?: unknown };
  return enabled === false ? "none" : normalizeReasoningEffort(effort);
}

/**
 * 本次打开期间在各对话里选过的档位（key 是界面或网关用的会话 id）。会话详情要等
 * 内核建好记录才读得到，新对话刚打开时靠它显示。写入 null 表示没设成功，去掉。
 */
const pickedEffortsBaseAtom = atom<Readonly<Record<string, ReasoningEffort>>>({});
export const pickedEffortsAtom = atom(
  (get) => get(pickedEffortsBaseAtom),
  (get, set, ids: readonly (string | null | undefined)[], effort: ReasoningEffort | null) => {
    const next = { ...get(pickedEffortsBaseAtom) };
    for (const id of ids) {
      if (!id) continue;
      if (effort) next[id] = effort;
      else delete next[id];
    }
    set(pickedEffortsBaseAtom, next);
  },
);

// 在「新对话」里选的档位，和上次用的模型一样记住，下次新建对话接着用。
const newChatEffortKey = () => `hermes:new-chat-reasoning-effort:${modelSelectionScopeKey()}`;

export function readNewChatReasoningEffort(): ReasoningEffort | null {
  return normalizeReasoningEffort(readUiValue<unknown>(newChatEffortKey(), null));
}

export function rememberNewChatReasoningEffort(effort: ReasoningEffort): void {
  writeUiValue(newChatEffortKey(), effort);
}
