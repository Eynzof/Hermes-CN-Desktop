import type {
  MemoryProviderRuntimeStatusResponse,
  MemoryProviderConfigField,
} from "@hermes/protocol";
import { GRAPH_MEMORY_PROTOCOL } from "@/lib/wiki-protocol-ids";

export interface MemoryBackendMeta {
  readonly label: string;
  readonly description: string;
  readonly offlineHint: string;
}

export const MEMORY_BACKEND_META: Record<string, MemoryBackendMeta> = {
  openviking: {
    label: "OpenViking",
    description: "本地或远程的上下文数据库，支持分层检索、记忆提取和运行监控。",
    offlineHint: "请确认 OpenViking 服务已在填写的地址上启动。Hermes 只负责连接和监控，不会替你启动或停止它。",
  },
  hindsight: {
    label: "Hindsight",
    description: "基于事实、文档、观察和知识图谱的长期记忆后端。",
    offlineHint: "请确认 Hindsight API 已启动，并且这台电脑能访问到。Hermes 不会替你启动或停止它。",
  },
  [GRAPH_MEMORY_PROTOCOL.providerId]: {
    label: "个人记忆星图（Wander Memory）",
    description: "基于本地块图与双链的个人长期记忆系统，自动沉淀星图与演进脉络，原内置记忆文件完整保留。",
    offlineHint: "请确认已安装并启用个人记忆星图（Wander Memory）插件。",
  },
};

export const WANDER_MEMORY_NOT_INSTALLED_HINT =
  "当前环境尚未检测到记忆星图（Wander Memory）引擎插件，更新到最新社区版或检查插件目录后即可启用；原有内置记忆照常可用。";

export function getMemoryBackendMeta(
  provider: string,
  fallbackDescription?: string,
  fallbackLabel?: string,
): MemoryBackendMeta {
  const known = MEMORY_BACKEND_META[provider];
  if (known) return known;
  return {
    label: fallbackLabel?.trim() || provider,
    description: fallbackDescription?.trim() || "已安装的第三方外置记忆后端插件。",
    offlineHint: `请确认「${fallbackLabel?.trim() || provider}」插件及其依赖服务已正常运行。`,
  };
}

export function memoryProviderRoutePath(provider: string): string {
  if (provider === "openviking") return "/openviking";
  if (provider === "hindsight") return "/hindsight";
  return `/memory/providers/${encodeURIComponent(provider)}`;
}

const ADVANCED_FIELDS: Record<string, Set<string>> = {
  openviking: new Set([
    "recall_limit",
    "recall_score_threshold",
    "recall_max_injected_chars",
    "recall_timeout_seconds",
    "recall_request_timeout_seconds",
    "recall_full_read_limit",
    "recall_prefer_abstract",
    "recall_resources",
    "use_ovcli_config",
    "ovcli_config_path",
  ]),
  hindsight: new Set([
    "bank_id_template",
    "bank_mission",
    "bank_retain_mission",
    "recall_budget",
    "memory_mode",
    "recall_prefetch_method",
    "retain_tags",
    "observation_scopes",
    "retain_source",
    "retain_user_prefix",
    "retain_assistant_prefix",
    "recall_tags",
    "recall_tags_match",
    "recall_types",
    "auto_recall",
    "auto_retain",
    "retain_every_n_turns",
    "retain_async",
    "retain_context",
    "recall_max_tokens",
    "recall_max_input_chars",
    "recall_prompt_preamble",
    "timeout",
    "idle_timeout",
    "port_health_grace_timeout",
    "llm_provider",
    "llm_base_url",
    "llm_api_key",
    "llm_model",
  ]),
};

export function isAdvancedMemoryField(provider: string, key: string): boolean {
  return ADVANCED_FIELDS[provider]?.has(key) ?? false;
}

export function isMemoryFieldVisible(
  field: MemoryProviderConfigField,
  values: Record<string, unknown>,
): boolean {
  if (!field.when) return true;
  return Object.entries(field.when).every(([key, expected]) => String(values[key] ?? "") === String(expected));
}

const PENDING_SESSION_BIND_REASONS = new Set([
  "uninitialized",
  "host_restarted_unbound",
]);

export function isLocalSqliteMemoryStatus(status?: MemoryProviderRuntimeStatusResponse): boolean {
  if (!status) return false;
  if (status.provider === GRAPH_MEMORY_PROTOCOL.providerId) return true;
  return asRecord(status.details).mode === "local_sqlite";
}

export function isPendingSessionBind(status?: MemoryProviderRuntimeStatusResponse): boolean {
  if (!status?.active || status.healthy || !isLocalSqliteMemoryStatus(status)) return false;
  if (status.configured && !status.reachable) return false;
  const reason = asRecord(status.details).degraded_reason;
  return typeof reason === "string" && PENDING_SESSION_BIND_REASONS.has(reason);
}

export function isReadyLocalSqliteInactive(status?: MemoryProviderRuntimeStatusResponse): boolean {
  if (!status || status.active || status.healthy || !isLocalSqliteMemoryStatus(status)) return false;
  if (!status.configured || !status.reachable) return false;
  const details = asRecord(status.details);
  return details.ready_for_session === true || details.degraded_reason === "uninitialized";
}

export function memoryBackendState(status?: MemoryProviderRuntimeStatusResponse): {
  label: "未配置" | "已保存但离线" | "在线可用" | "当前启用" | "运行异常" | "已启用 · 待会话挂载";
  tone: "muted" | "warn" | "ok" | "active" | "error" | "info";
} {
  if (isPendingSessionBind(status)) return { label: "已启用 · 待会话挂载", tone: "info" };
  if (isReadyLocalSqliteInactive(status)) return { label: "在线可用", tone: "ok" };
  if (!status?.configured) return { label: "未配置", tone: "muted" };
  if (!status.reachable) return { label: "已保存但离线", tone: "warn" };
  if (!status.healthy) return { label: "运行异常", tone: "error" };
  if (status.active) return { label: "当前启用", tone: "active" };
  return { label: "在线可用", tone: "ok" };
}

export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

export function numericValue(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

export function formatCheckedAt(value?: string): string {
  if (!value) return "还没检查";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export function humanizeKey(key: string): string {
  const labels: Record<string, string> = {
    endpoint: "服务地址",
    api_key: "API Key",
    account: "账号",
    user: "用户",
    agent: "智能体",
    mode: "运行模式",
    api_url: "API 地址",
    bank_id: "记忆库 ID",
    dashboard_url: "控制台地址",
    recall_budget: "检索预算",
    bank_mission: "记忆库使命",
    bank_retain_mission: "留存策略",
    initialized: "会话已挂载",
    primary: "主会话写权限",
    ready_for_session: "会话就绪",
    degraded_reason: "运行状态说明",
    autonomy_mode: "自动维护策略",
    maintenance_enabled: "启用自动整理",
    read_only: "只读模式",
  };
  return labels[key] ?? key.replaceAll("_", " ");
}

export function humanizeMemoryDetailKey(
  key: string,
  status?: MemoryProviderRuntimeStatusResponse,
): string {
  if (key === "mode" && isLocalSqliteMemoryStatus(status)) return "存储模式";
  return humanizeKey(key);
}

const LOCALIZED_DETAIL_VALUES: Record<string, string> = {
  uninitialized: "等待主会话初始化",
  host_restarted_unbound: "宿主重启后只读降级（下次会话自动恢复）",
  local_sqlite: "本地 SQLite",
};

export function formatMemoryDetailValue(
  key: string,
  value: unknown,
  status?: MemoryProviderRuntimeStatusResponse,
): unknown {
  if (typeof value === "string" && value in LOCALIZED_DETAIL_VALUES) {
    return LOCALIZED_DETAIL_VALUES[value];
  }
  if (typeof value === "boolean" && isLocalSqliteMemoryStatus(status)) {
    if (key === "initialized" || key === "primary" || key === "ready_for_session") {
      return value ? "是" : "否";
    }
  }
  return value;
}

export const LOCAL_GRAPH_MEMORY_FIELD_DESCRIPTIONS: Record<string, string> = {
  autonomy_mode: "控制后台自动整理与提炼个人记忆的积极程度。",
  maintenance_enabled: "开启后在后台按策略自动整理待处理记录并更新记忆星图。",
  read_only: "开启后仅允许检索与阅读记忆，禁止写入新记录。",
};

export function compactHealthDetail(value: unknown, healthy: boolean): string {
  if (typeof value !== "string" || !value.trim()) return healthy ? "正常" : "异常";
  const detail = value.trim();
  if (detail.length > 48 || detail.includes("\n") || detail.includes("+---")) {
    return healthy ? "正常" : "异常";
  }
  return detail;
}
