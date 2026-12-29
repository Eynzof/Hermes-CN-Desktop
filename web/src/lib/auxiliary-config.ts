import type { ProviderPreset } from "@/lib/provider-catalog";
import {
  AUXILIARY_TASKS,
  type AuxiliaryTaskDefinition,
  type AuxiliaryTaskForm,
  type AuxiliaryTaskId,
} from "@/routes/settings-models-constants";

export const AUXILIARY_MIGRATED_TASK_LINKS = [
  {
    id: "vision" as const,
    name: "视觉分析",
    configKeys: "auxiliary.vision + agent.image_input_mode",
    to: "/vision",
    destination: "图像与语音 · 图片理解",
  },
  {
    id: "web_extract" as const,
    name: "网页正文摘要",
    configKeys: "auxiliary.web_extract",
    to: "/web",
    destination: "联网与浏览器 · 联网检索",
  },
  {
    id: "compression" as const,
    name: "上下文压缩",
    configKeys: "auxiliary.compression + context.engine",
    to: "/models/context",
    destination: "模型 · 上下文",
  },
] as const;

const MIGRATED_SET = new Set<AuxiliaryTaskId>(
  AUXILIARY_MIGRATED_TASK_LINKS.map((item) => item.id),
);

export const AUXILIARY_OWNED_TASKS: readonly AuxiliaryTaskDefinition[] = AUXILIARY_TASKS.filter(
  (task) => !MIGRATED_SET.has(task.id),
);

export const AUXILIARY_TASK_BY_ID: Record<AuxiliaryTaskId, AuxiliaryTaskDefinition> =
  Object.fromEntries(AUXILIARY_TASKS.map((t) => [t.id, t])) as Record<
    AuxiliaryTaskId,
    AuxiliaryTaskDefinition
  >;

function asRecord(value: unknown): Record<string, any> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, any>)
    : {};
}

export function getAuxiliarySlot(
  config: Record<string, any> | undefined,
  task: AuxiliaryTaskId,
): Record<string, any> {
  return asRecord(asRecord(config?.auxiliary)[task]);
}

export function hasNonEmptyExtraBody(value: unknown): boolean {
  return Boolean(
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value as Record<string, unknown>).length > 0,
  );
}

function normalizeAuxRouteProvider(value: unknown): string {
  const provider = typeof value === "string" ? value.trim().toLowerCase() : "";
  return provider === "auto" ? "" : provider;
}

function normalizeAuxRouteBaseUrl(value: unknown): string {
  return typeof value === "string" ? value.trim().replace(/\/+$/, "").toLowerCase() : "";
}

/**
 * Mirrors Core `config_route_guard.py::_route_of` so callers know when a provider/base_url
 * change will trigger `drop_carried_route_state` (which strips `api_mode` alongside stale keys).
 */
export function hasAuxiliaryRouteChanged(
  existingSlot: Record<string, unknown>,
  nextProvider: string,
  nextBaseUrl: string,
): boolean {
  return (
    normalizeAuxRouteProvider(existingSlot.provider) !== normalizeAuxRouteProvider(nextProvider) ||
    normalizeAuxRouteBaseUrl(existingSlot.base_url) !== normalizeAuxRouteBaseUrl(nextBaseUrl)
  );
}

/**
 * Core's `PUT /api/config` recursively `_deep_merge`s dicts and rejects `unset` outside
 * `personalities` / `agent.personalities`. Detect when any previously persisted nested key in
 * `extra_body` is being cleared or dropped so callers can replace the dict before writing the
 * clean replacement value.
 */
export function hasRemovedExtraBodyKeys(existing: unknown, next: unknown): boolean {
  if (!existing || typeof existing !== "object" || Array.isArray(existing)) return false;
  const nextObj = next && typeof next === "object" && !Array.isArray(next)
    ? (next as Record<string, unknown>)
    : {};
  for (const [key, value] of Object.entries(existing as Record<string, unknown>)) {
    if (!(key in nextObj)) return true;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      if (hasRemovedExtraBodyKeys(value, nextObj[key])) return true;
    }
  }
  return false;
}

export function auxiliaryFormFromConfig(
  config: Record<string, any> | undefined,
  task: AuxiliaryTaskId,
): AuxiliaryTaskForm {
  const slot = getAuxiliarySlot(config, task);
  const rawExtraBody = slot.extra_body;
  const extraBody =
    rawExtraBody && typeof rawExtraBody === "object" && Object.keys(rawExtraBody).length > 0
      ? JSON.stringify(rawExtraBody, null, 2)
      : "";
  return {
    provider: typeof slot.provider === "string" && slot.provider.trim() ? slot.provider.trim() : "auto",
    model: typeof slot.model === "string" ? slot.model : "",
    timeout: slot.timeout != null ? String(slot.timeout) : "",
    baseUrl: typeof slot.base_url === "string" ? slot.base_url : "",
    apiKey: "",
    downloadTimeout: slot.download_timeout != null ? String(slot.download_timeout) : "",
    extraBody,
    apiMode: typeof slot.api_mode === "string" ? slot.api_mode.trim() : "",
    enabled: slot.enabled !== false,
  };
}

/**
 * 仅提交 `auxiliary.<task>` 的稀疏补丁，避免整包 PUT 覆盖其它页面刚写入的 toolset 选型。
 */
export function buildAuxiliarySlotPatch(
  config: Record<string, any> | undefined,
  task: AuxiliaryTaskId,
  form: AuxiliaryTaskForm,
): { patch?: Record<string, any>; error?: string } {
  const def = AUXILIARY_TASK_BY_ID[task];
  const supportsTimeout = def?.supportsTimeout !== false;
  const supportsExtraBody = def?.supportsExtraBody !== false;
  const existing = getAuxiliarySlot(config, task);
  const nextSlot: Record<string, any> = {
    ...existing,
    provider: form.provider.trim() || "auto",
    model: form.provider === "auto" ? "" : form.model.trim(),
    base_url: form.baseUrl.trim(),
  };

  if (supportsTimeout) {
    const timeoutRaw = form.timeout.trim();
    if (timeoutRaw) {
      const parsed = Number(timeoutRaw);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        return { error: "超时时间必须是大于 0 的数字（秒）。" };
      }
      nextSlot.timeout = parsed;
    } else {
      nextSlot.timeout = null;
    }
  }

  if (task === "vision") {
    const dlRaw = form.downloadTimeout.trim();
    if (dlRaw) {
      const parsed = Number(dlRaw);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        return { error: "图片下载超时必须是大于 0 的数字（秒）。" };
      }
      nextSlot.download_timeout = parsed;
    } else {
      nextSlot.download_timeout = null;
    }
  }

  if (def?.supportsApiMode && form.apiMode !== undefined) {
    nextSlot.api_mode = form.apiMode.trim();
  }

  if (def?.supportsEnabledToggle && typeof form.enabled === "boolean") {
    nextSlot.enabled = form.enabled;
  }

  if (form.apiKey.trim()) {
    nextSlot.api_key = form.apiKey.trim();
  }

  if (supportsExtraBody) {
    const extraRaw = form.extraBody.trim();
    if (extraRaw) {
      try {
        const parsed = JSON.parse(extraRaw);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          return { error: "extra_body 必须是 JSON 对象。" };
        }
        nextSlot.extra_body = parsed;
      } catch {
        return { error: "extra_body 不是合法的 JSON。" };
      }
    } else if ("extra_body" in existing) {
      nextSlot.extra_body = {};
    }
  }

  return {
    patch: {
      auxiliary: {
        [task]: nextSlot,
      },
    },
  };
}

/**
 * 重置辅助模型页自有的后台任务为自动，严禁覆盖已迁出的 vision / web_extract / compression，
 * 且保留 review.api_mode、background_review.enabled 等槽位专属字段。
 */
export function buildOwnedAuxiliaryResetPatch(): Record<string, any> {
  const auxiliary: Record<string, any> = {};
  for (const task of AUXILIARY_OWNED_TASKS) {
    auxiliary[task.id] = {
      provider: "auto",
      model: "",
      base_url: "",
      ...(task.supportsTimeout !== false ? { timeout: null } : {}),
    };
  }
  return { auxiliary };
}

export function isLikelyVisionCapable(
  providerId: string,
  model: string,
  providers: readonly ProviderPreset[],
): boolean {
  if (!model.trim()) return true;
  const provider = providers.find((item) => item.id === providerId);
  const entry = provider?.models.find((item) => item.id === model);
  if (entry?.supportsVision) return true;
  return /\b(vl|vision|gemini|claude|gpt-4o|gpt-5|gpt-6|pixtral|llava|qwen.*vl)\b/i.test(
    `${providerId} ${model}`,
  );
}

export function getAuxiliaryModelOptions(
  providerId: string,
  providers: readonly ProviderPreset[],
  currentModel: string,
): string[] {
  const preset = providers.find((item) => item.id === providerId);
  const ids = preset ? preset.models.map((m) => m.id) : [];
  return Array.from(new Set([currentModel, ...ids].filter(Boolean)));
}

export function describeAuxiliarySlot(
  config: Record<string, any> | undefined,
  task: AuxiliaryTaskId,
): string {
  const slot = getAuxiliarySlot(config, task);
  if (AUXILIARY_TASK_BY_ID[task]?.supportsEnabledToggle && slot.enabled === false) {
    return "已关闭";
  }
  const provider = typeof slot.provider === "string" && slot.provider.trim() ? slot.provider.trim() : "auto";
  if (provider === "auto") return "自动";
  const model = typeof slot.model === "string" && slot.model.trim() ? slot.model.trim() : "";
  return model ? `${provider} · ${model}` : provider;
}

export function countCustomizedOwnedAuxiliary(config: Record<string, any> | undefined): number {
  return AUXILIARY_OWNED_TASKS.filter((task) => {
    const slot = getAuxiliarySlot(config, task.id);
    const provider = typeof slot.provider === "string" ? slot.provider.trim() : "";
    return Boolean(provider && provider !== "auto");
  }).length;
}
