import type { ModelInfo, ToolsetConfig, ToolsetInfo } from "@hermes/protocol";
import { getMemoryBackendMeta } from "@/components/memory/memory-backend-utils";
import {
  VISIBLE_MEMORY_PROVIDERS,
  type MemoryProvidersState,
  type VisibleMemoryProvider,
} from "@/hooks/use-memory";
import { GRAPH_MEMORY_PROTOCOL } from "@/lib/wiki-protocol-ids";

export const CAPABILITY_TARGETS = {
  web: { title: "联网检索", to: "/web", destination: "联网与浏览器 · 联网检索" },
  browser: { title: "浏览器自动化", to: "/browser", destination: "联网与浏览器 · 浏览器自动化" },
  vision: { title: "图片理解", to: "/vision", destination: "图像与语音 · 图片理解" },
  memory: { title: "内置记忆", to: "/memory", destination: "记忆系统 · 内置记忆" },
  external: { title: "外置记忆", to: "/memconfig", destination: "记忆系统 · 外置记忆" },
} as const;

export const EXTENDED_CAPABILITY_LINKS = [
  { label: "图片生成", to: "/image-gen" },
  { label: "语音", to: "/voice" },
  { label: "技能", to: "/skills" },
  { label: "MCP", to: "/mcp" },
  { label: "编程 Agent", to: "/coding-agents" },
] as const;

export type CapabilityId = keyof typeof CAPABILITY_TARGETS;
export type CapabilityState = "configured" | "partial" | "missing" | "unknown";

export interface Capability {
  id: CapabilityId;
  state: CapabilityState;
  detail: string;
}

export interface CapabilitySources {
  config?: {
    memory?: { memory_enabled?: boolean; user_profile_enabled?: boolean };
    agent?: { image_input_mode?: string };
    model?: string | { supports_vision?: boolean };
  };
  model?: ModelInfo;
  toolsets?: ToolsetInfo[];
  web?: ToolsetConfig;
  browser?: ToolsetConfig;
  providers?: MemoryProvidersState;
  supported: VisibleMemoryProvider[];
}

type Status = Pick<Capability, "state" | "detail">;
const unknown: Status = { state: "unknown", detail: "未获取状态" };
const disabled: Status = { state: "missing", detail: "工具集已关闭" };

function matchesWebBackend(rowBackend: string | null | undefined, activeBackend: string): boolean {
  if (!rowBackend) return false;
  if (rowBackend === activeBackend) return true;
  if (activeBackend === "brave" && rowBackend === "brave-free") return true;
  if (activeBackend === "brave-free" && rowBackend === "brave") return true;
  return false;
}

function webStep(matrix: ToolsetConfig, step: "search" | "extract") {
  const backend = step === "search" ? matrix.active_search_backend : matrix.active_extract_backend;
  const managed = step === "search" ? matrix.search_via_nous : matrix.extract_via_nous;
  if (!backend || backend === "auto") {
    const capRows = matrix.providers.filter((row) => !row.managed_nous_feature && row.capabilities?.includes(step));
    if (!capRows.length) return undefined;
    return capRows.some((row) => row.status === "ready");
  }
  const rows = matrix.providers.filter((row) =>
    managed
      ? row.managed_nous_feature === "web"
      : !row.managed_nous_feature && matchesWebBackend(row.web_backend, backend),
  );
  if (!rows.length || rows.every((row) => !row.capabilities)) return undefined;
  const active = rows.filter((row) => row.is_active);
  return (active.length ? active : rows).some(
    (row) => row.status === "ready" && row.capabilities?.includes(step),
  );
}

function webStatus(tool: ToolsetInfo | undefined, matrix?: ToolsetConfig): Status {
  if (!tool) return unknown;
  if (!tool.enabled) return disabled;
  if (!matrix) return unknown;
  const search = webStep(matrix, "search");
  const extract = webStep(matrix, "extract");
  if (search && extract) return { state: "configured", detail: "搜索与正文已配置" };
  if (search) return { state: "partial", detail: extract === false ? "能搜索，缺正文" : "正文状态未知" };
  if (extract) return { state: "partial", detail: search === false ? "能读原文，缺搜索" : "搜索状态未知" };
  if (search === false && extract === false) return { state: "missing", detail: "待配置搜索与正文" };
  return unknown;
}

function browserStatus(tool: ToolsetInfo | undefined, matrix?: ToolsetConfig): Status {
  if (!tool) return unknown;
  if (!tool.enabled) return disabled;
  if (!matrix) return unknown;
  const selected = matrix.providers.find((row) => row.is_active);
  if (selected?.status === "ready") return { state: "configured", detail: selected.name };
  if (selected) return { state: "missing", detail: "检查浏览器环境" };
  const ready = matrix.providers.find((row) => row.status === "ready");
  if (ready && tool.configured !== false) {
    return { state: "configured", detail: `${ready.name}（自动）` };
  }
  if (matrix.providers.length) {
    return { state: "missing", detail: "检查浏览器环境" };
  }
  return unknown;
}

function visionStatus({ config, model, toolsets }: CapabilitySources): Status {
  if (!config || !model) return unknown;
  const mode = config.agent?.image_input_mode ?? "auto";
  const primary = typeof config.model === "object" ? config.model?.supports_vision : undefined;
  const native = primary ?? model.capabilities?.supports_vision;
  if (mode !== "text" && native === true && model.model) {
    return { state: "configured", detail: "主模型支持读图" };
  }
  if (mode !== "native") {
    const vision = toolsets?.find((tool) => tool.name === "vision");
    if (vision?.enabled && vision.configured) return { state: "configured", detail: "辅助视觉已配置" };
    if (!vision || (vision.enabled && vision.configured == null)) return unknown;
    if (mode === "text") return { state: "missing", detail: "待配置辅助视觉" };
  }
  return native === false ? { state: "missing", detail: "当前模型不支持读图" } : unknown;
}

function builtinStatus({ config, toolsets, providers, supported }: CapabilitySources): Status {
  if (!config?.memory) return unknown;
  const { memory_enabled: memory, user_profile_enabled: profile } = config.memory;
  if (memory === false && profile === false) {
    if (
      providers?.active === GRAPH_MEMORY_PROTOCOL.providerId &&
      externalStatus({ providers, supported }).state === "configured" &&
      toolsets?.find((tool) => tool.name === "memory")?.enabled !== false
    ) {
      return { state: "configured", detail: "已由记忆星图接管" };
    }
    return { state: "missing", detail: "记忆写入已关闭" };
  }
  if (toolsets?.find((tool) => tool.name === "memory")?.enabled === false) return disabled;
  if (memory && profile) return { state: "configured", detail: "事实与偏好" };
  if (memory || profile) return { state: "partial", detail: memory ? "仅启用长期事实" : "仅启用用户偏好" };
  return unknown;
}

function externalStatus({ providers, supported }: CapabilitySources): Status {
  if (!providers) return unknown;
  if (!providers.active) return { state: "missing", detail: "未启用外置服务" };
  const row = providers.options.find((item) => item.name === providers.active);
  if (
    !row ||
    ((VISIBLE_MEMORY_PROVIDERS as readonly string[]).includes(row.name) &&
      !supported.includes(row.name))
  ) {
    return { state: "unknown", detail: "桌面暂不支持该后端" };
  }
  if (row.missing || !row.available || !row.configured || (row.status && row.status !== "ready")) {
    return { state: "missing", detail: "检查服务配置" };
  }
  return {
    state: "configured",
    detail: getMemoryBackendMeta(row.name, row.description, row.label).label,
  };
}

export function buildCapabilities(data: CapabilitySources): Capability[] {
  const tool = (name: string) => data.toolsets?.find((item) => item.name === name);
  return [
    { id: "web", ...webStatus(tool("web"), data.web) },
    { id: "browser", ...browserStatus(tool("browser"), data.browser) },
    { id: "vision", ...visionStatus(data) },
    { id: "memory", ...builtinStatus(data) },
    { id: "external", ...externalStatus(data) },
  ];
}
