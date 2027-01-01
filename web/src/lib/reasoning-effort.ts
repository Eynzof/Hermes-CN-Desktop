// 思考强度（Reasoning Effort）——与后端 Hermes-CN-Core 的事实来源对齐。
//
// 后端常量 `VALID_REASONING_EFFORTS = ("minimal", "low", "medium", "high",
// "xhigh", "max")`（hermes_constants.py），外加特殊值 "none" 表示关闭推理
// （parse_reasoning_effort("none") → {"enabled": False}），以及 Core 可能下发的
// 只读有效档位 "ultra"（展示为「极限」，不强行给所有模型多加一档）。
// 全局默认在 config.yaml 的 `agent.reasoning_effort` 与按模型覆盖
// `agent.reasoning_overrides`。在对话里选的档位只属于那个对话：网关 `config.set`
// （key="reasoning"，带 session_id）把它存进会话自己的 model_config.reasoning_config，
// 传空串（`effort: null`）恢复跟随模型/档案默认，不改 config.yaml。

import { atom } from "jotai";
import { modelSelectionScopeKey } from "@/lib/last-used-model";
import { readUiValue, removeUiValue, writeUiValue } from "@/lib/ui-store";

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
export type ReasoningEffortDisplay = ReasoningEffort | "ultra";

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

const ULTRA_REASONING_LABEL = "极限";

// 未显式指定思考深度时的中性标签：不同模型/服务商的默认深度不同
// （例如部分模型未指定时服务端默认走 high），UI 不应默认标注或高亮“中”。
export const REASONING_EFFORT_DEFAULT_LABEL = "默认";

// 历史兼容常量（旧 tui_gateway config.get 回落值）；新 UI 展示未设置态一律使用
// REASONING_EFFORT_DEFAULT_LABEL（“默认”），禁止据此暗指或高亮“中”。
export const DEFAULT_REASONING_EFFORT: ReasoningEffort = "medium";

/** 工具栏与紧凑位置的思考强度文案：未显式设置时返回中性“默认”。 */
export function reasoningEffortShortLabel(value: ReasoningEffortDisplay | null | undefined): string {
  if (!value) return REASONING_EFFORT_DEFAULT_LABEL;
  return value === "ultra" ? ULTRA_REASONING_LABEL : REASONING_EFFORT_SHORT_LABELS[value];
}

/** 菜单与完整标题使用的思考强度文案：未显式设置时返回中性“默认”。 */
export function reasoningEffortFullLabel(value: ReasoningEffortDisplay | null | undefined): string {
  if (!value) return REASONING_EFFORT_DEFAULT_LABEL;
  return value === "ultra" ? ULTRA_REASONING_LABEL : REASONING_EFFORT_LABELS[value];
}

/** 是否为合法的思考强度取值（7 档可手选值）。 */
export function isReasoningEffort(value: unknown): value is ReasoningEffort {
  return (
    typeof value === "string" &&
    (REASONING_EFFORTS as readonly string[]).includes(value)
  );
}

/**
 * 把后端/配置里读到的任意值规整成合法的可手选思考强度。
 * 大小写不敏感、去空白；将布尔 false / "false" / "disabled" 统一规整为 "none"（关闭）；
 * 无法识别（含空串、"default"、"off"、"ultra"）返回 null。
 */
export function normalizeReasoningEffort(value: unknown): ReasoningEffort | null {
  if (value === false) return "none";
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  if (normalized === "false" || normalized === "disabled") return "none";
  return isReasoningEffort(normalized) ? normalized : null;
}

/**
 * 把后端/配置里读到的任意值规整为展示用思考强度，在 `normalizeReasoningEffort` 基础上
 * 保留 Core 可能下发的 `"ultra"`（展示为「极限」）。
 */
export function normalizeReasoningEffortDisplay(value: unknown): ReasoningEffortDisplay | null {
  if (value === false) return "none";
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  if (normalized === "false" || normalized === "disabled") return "none";
  if (normalized === "ultra") return "ultra";
  return isReasoningEffort(normalized) ? normalized : null;
}

/**
 * 从 `/api/config` 返回的完整配置里取出当前生效的默认思考强度：
 * 传入 `modelId` 时优先匹配 `agent.reasoning_overrides` 中的按模型覆盖，再回落到
 * `agent.reasoning_effort`。读不到或非法时返回 null（调用方据此回落到后端默认）。
 */
export function reasoningEffortFromConfig(
  config: Record<string, unknown> | undefined | null,
  modelId?: string | null,
): ReasoningEffortDisplay | null {
  if (!config || typeof config !== "object") return null;
  const agent = (config as Record<string, unknown>)["agent"];
  if (!agent || typeof agent !== "object") return null;
  const agentRecord = agent as Record<string, unknown>;
  const cleanModel = modelId?.trim();
  const overrides = agentRecord["reasoning_overrides"];
  if (cleanModel && overrides && typeof overrides === "object" && !Array.isArray(overrides)) {
    const map = overrides as Record<string, unknown>;
    const direct = normalizeReasoningEffortDisplay(map[cleanModel]);
    if (direct) return direct;
    const lower = cleanModel.toLowerCase();
    for (const [key, raw] of Object.entries(map)) {
      if (key.trim().toLowerCase() === lower) {
        const matched = normalizeReasoningEffortDisplay(raw);
        if (matched) return matched;
      }
    }
  }
  return normalizeReasoningEffortDisplay(agentRecord["reasoning_effort"]);
}

/**
 * 这个对话自己的档位（会话详情的 model_config.reasoning_config）。
 * 会话没有单独设置过时返回 null，调用方再看全局配置。
 */
export function reasoningEffortFromSession(
  session: { model?: string; model_config?: unknown } | undefined | null,
): ReasoningEffortDisplay | null {
  let config = session?.model_config;
  if (typeof config === "string") {
    try { config = JSON.parse(config); } catch { return null; }
  }
  const reasoning = (config as { reasoning_config?: unknown } | null | undefined)?.reasoning_config;
  if (!reasoning || typeof reasoning !== "object") return null;
  const { enabled, effort } = reasoning as { enabled?: unknown; effort?: unknown };
  return enabled === false ? "none" : normalizeReasoningEffortDisplay(effort);
}

/**
 * 本次打开期间在各对话里选过的档位（key 是界面或网关用的会话 id）。
 * - 未命中 key：本标签页尚未手动改动（继续读会话详情）
 * - 值为 null：已显式点回「跟随默认」（在会话详情刷新前立刻覆盖旧缓存）
 * - 传入 undefined：撤销本次本地记录（例如 RPC 失败回滚）
 */
const pickedEffortsBaseAtom = atom<Readonly<Record<string, ReasoningEffort | null>>>({});
export const pickedEffortsAtom = atom(
  (get) => get(pickedEffortsBaseAtom),
  (
    get,
    set,
    ids: readonly (string | null | undefined)[],
    effort: ReasoningEffort | null | undefined,
  ) => {
    const next = { ...get(pickedEffortsBaseAtom) };
    for (const id of ids) {
      if (!id) continue;
      if (effort === undefined) delete next[id];
      else next[id] = effort;
    }
    set(pickedEffortsBaseAtom, next);
  },
);

export function readPickedEffort(
  picked: Readonly<Record<string, ReasoningEffort | null>>,
  ids: readonly (string | null | undefined)[],
): { found: boolean; effort: ReasoningEffort | null } {
  for (const id of ids) {
    if (id && Object.prototype.hasOwnProperty.call(picked, id)) {
      return { found: true, effort: picked[id] ?? null };
    }
  }
  return { found: false, effort: null };
}

// 在「新对话」里选的档位，和上次用的模型一样记住，下次新建对话接着用；
// 选「跟随默认」时清除记录，不把档案默认偷偷固定成手选。
const newChatEffortKey = () => `hermes:new-chat-reasoning-effort:${modelSelectionScopeKey()}`;

export function readNewChatReasoningEffort(): ReasoningEffort | null {
  return normalizeReasoningEffort(readUiValue<unknown>(newChatEffortKey(), null));
}

export function rememberNewChatReasoningEffort(effort: ReasoningEffort | null): void {
  if (effort === null) {
    removeUiValue(newChatEffortKey());
    return;
  }
  writeUiValue(newChatEffortKey(), effort);
}

export function clearNewChatReasoningEffort(): void {
  removeUiValue(newChatEffortKey());
}

/**
 * Resolve the explicit user reasoning override to send on submit/queue/retry.
 * When `override` is supplied (including `null` for "跟随默认"), never fall back
 * to the displayed effective `value` so inherited defaults aren't persisted.
 */
export function resolveExplicitReasoningEffort(
  picker?: { value: ReasoningEffortDisplay | null; override?: ReasoningEffortDisplay | null },
): ReasoningEffort | undefined {
  if (!picker) return undefined;
  const candidate = picker.override !== undefined ? picker.override : picker.value;
  return isReasoningEffort(candidate) ? candidate : undefined;
}
