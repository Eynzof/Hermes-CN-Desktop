import type {
  AgentPluginInstallRequest,
  AgentPluginUpdateRequest,
  HubAgentPluginRow,
  PluginCapabilities,
  PluginCatalogEntry,
  PluginManifestResponse,
  PluginScanFinding,
  PluginsCatalogResponse,
  PluginsHubResponse,
} from "@hermes/protocol";
import { extractPluginErrorDetail } from "@/hooks/use-plugins";

export type PluginProvenance = "bundled" | "catalog" | "custom";
export type InstalledFilter = "all" | "enabled" | "disabled" | "updatable";
export type CatalogTierFilter = "all" | "curated" | "not_installed" | "installed";

export const CATALOG_PAGE_SIZE = 48;

export const PROVENANCE_LABELS: Record<PluginProvenance, string> = {
  bundled: "官方内置",
  catalog: "官方目录",
  custom: "自定义安装",
};

export const CATEGORY_LABELS: Record<string, string> = {
  tools: "工具",
  desktop: "桌面扩展",
  automation: "自动化",
  models: "模型",
  memory: "记忆",
  general: "通用",
  platform: "平台接入",
  web: "联网检索",
  voice: "语音",
};

export const CATEGORY_ORDER = [
  "tools",
  "desktop",
  "automation",
  "models",
  "memory",
  "platform",
  "web",
  "voice",
  "general",
] as const;

export const TIER_LABELS: Record<string, string> = {
  official: "官方",
  verified: "认证",
  community: "社区",
};

export const SURFACE_DELTA_LABELS: Record<string, string> = {
  capabilities: "新增系统权限",
  tools: "新增工具",
  hooks: "新增钩子",
  python_dependencies: "新增 Python 依赖",
  desktop: "新增桌面界面扩展",
  requires_auth: "新增账号授权",
  oauth: "新增 OAuth 授权",
};

export const CAPABILITY_LABELS: Record<string, string> = {
  "tools.override": "覆盖内置工具",
  "llm.provider_override": "切换模型服务商",
  "llm.model_override": "指定调用模型",
  "llm.agent_id_override": "指定智能体身份",
  "llm.profile_override": "切换认证档案",
  "llm.task_override": "调用辅助任务通道",
  "llm.side_question": "回合后发起附加追问",
  "llm.session_fork": "回合后后台派生会话",
  "conversation.cards": "向对话发送展示卡片",
  "gateway.platform_actions": "执行聊天平台交互操作",
};

export const PLATFORM_LABELS: Record<string, string> = {
  macos: "macOS",
  darwin: "macOS",
  windows: "Windows",
  win32: "Windows",
  linux: "Linux",
};

export interface InstalledPluginView {
  /** Canonical name sent to Core REST endpoints (may include `category/leaf`). */
  name: string;
  /** Human-friendly display title (prefers catalog title / dashboard label / name). */
  displayName: string;
  description: string;
  version: string;
  provenance: PluginProvenance;
  runtimeStatus: "enabled" | "disabled" | "inactive" | "error";
  isEnabled: boolean;
  canRemove: boolean;
  canUpdateGit: boolean;
  updateAvailable: boolean;
  authRequired: boolean;
  authCommand: string;
  removedReason: string | null;
  loadError: string | null;
  hasDashboardManifest: boolean;
  dashboardManifest: PluginManifestResponse | null;
  catalogName: string | null;
  catalogTier: string | null;
  catalogCategory: string | null;
  installedSha: string | null;
  latestSha: string | null;
  capabilities: PluginCapabilities;
  knownIssues: string[];
  docsUrl: string;
  maintainer: string;
  platforms: string[];
  requiresHermes: string;
}

export interface InstalledPluginsSummary {
  items: InstalledPluginView[];
  enabledCount: number;
  disabledCount: number;
  updatableCount: number;
  /** Catalog entries marked installed+updatable that didn't match a hub row directly. */
  extraUpdatableCatalogNames: string[];
}

export type PluginReviewPrompt =
  | {
      kind: "consent";
      mode: "install" | "update";
      pluginName: string;
      displayName: string;
      installRequest?: AgentPluginInstallRequest;
      updateRequest?: { name: string } & AgentPluginUpdateRequest;
      sha?: string;
      capabilityHash?: string;
      delta?: Record<string, string[]>;
      deltaLines: string[];
      declaredCapabilities?: string[];
      capabilityDescriptions?: Record<string, string>;
      message?: string;
    }
  | {
      kind: "scan";
      mode: "install" | "update";
      pluginName: string;
      displayName: string;
      installRequest?: AgentPluginInstallRequest;
      updateRequest?: { name: string } & AgentPluginUpdateRequest;
      verdict: "caution" | "dangerous" | string;
      findings: PluginScanFinding[];
      message?: string;
    };

const EMPTY_CAPS: PluginCapabilities = {
  provides_tools: [],
  provides_hooks: [],
  provides_middleware: [],
  provides_commands: [],
  requires_env: [],
};

export function categoryLabel(category: string): string {
  return CATEGORY_LABELS[category] ?? category;
}

export function tierLabel(tier: string): string {
  return TIER_LABELS[tier] ?? tier;
}

export function platformLabel(platform: string): string {
  return PLATFORM_LABELS[platform.toLowerCase()] ?? platform;
}

export function capabilityLabel(capabilityId: string): string {
  return CAPABILITY_LABELS[capabilityId] ?? capabilityId;
}

export function normalizeRuntimeStatus(
  raw: string | null | undefined,
): "enabled" | "disabled" | "inactive" | "error" {
  if (raw === "enabled") return "enabled";
  if (raw === "disabled") return "disabled";
  if (raw === "error") return "error";
  return "inactive";
}

export function runtimeStatusLabel(status: InstalledPluginView["runtimeStatus"]): string {
  switch (status) {
    case "enabled":
      return "已启用";
    case "disabled":
      return "已停用";
    case "error":
      return "加载异常";
    case "inactive":
      return "未启用";
  }
}

export function isSafeHttpsUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * Strip raw local filesystem paths from backend error text before showing to users.
 */
export function sanitizePluginMessage(raw: string): string {
  const cleaned = raw
    .replace(/\s+under\s+(?:[A-Za-z]:\\|\/|~\/)\S+/gi, "")
    .replace(/(?:~\/|\/Users\/|\/home\/|\/var\/|\/tmp\/|[A-Za-z]:\\)[^\s"'`），。；;]+/g, "本机插件目录")
    .trim();
  return cleaned || "操作未能完成，请稍后重试。";
}

export function formatPluginError(error: unknown): string {
  return sanitizePluginMessage(extractPluginErrorDetail(error));
}

function mergeCapabilities(
  row: HubAgentPluginRow,
  catalogEntry: PluginCatalogEntry | null,
): PluginCapabilities {
  const base = row.capabilities ?? catalogEntry?.capabilities ?? EMPTY_CAPS;
  const tools = row.provides_tools?.length ? row.provides_tools : base.provides_tools;
  const hooks = row.provides_hooks?.length ? row.provides_hooks : base.provides_hooks;
  const commands = row.provides_commands?.length ? row.provides_commands : base.provides_commands;
  return {
    provides_tools: tools ?? [],
    provides_hooks: hooks ?? [],
    provides_middleware: base.provides_middleware ?? [],
    provides_commands: commands ?? [],
    requires_env: base.requires_env ?? [],
  };
}

function findMatchingCatalogEntry(
  row: HubAgentPluginRow,
  catalogByName: Map<string, PluginCatalogEntry>,
  installedCatalogEntries: readonly PluginCatalogEntry[],
): PluginCatalogEntry | null {
  if (row.catalog_name && catalogByName.has(row.catalog_name)) {
    return catalogByName.get(row.catalog_name) ?? null;
  }
  if (catalogByName.has(row.name)) {
    return catalogByName.get(row.name) ?? null;
  }
  const leaf = row.name.includes("/") ? row.name.split("/").pop() ?? row.name : row.name;
  const candidates = installedCatalogEntries.filter((entry) => {
    const n = entry.name.toLowerCase();
    const l = leaf.toLowerCase();
    return (
      n === l ||
      n === `${l}-plugin` ||
      n === `hermes-${l}` ||
      n === `hermes-plugin-${l}` ||
      n === `hermes-${l}-plugin`
    );
  });
  return candidates.length === 1 ? candidates[0] : null;
}

function resolveProvenance(
  row: HubAgentPluginRow,
  catalogEntry: PluginCatalogEntry | null,
): PluginProvenance {
  if (row.source === "bundled") return "bundled";
  if (
    catalogEntry ||
    row.catalog_name ||
    row.catalog_tier ||
    row.source.startsWith("catalog")
  ) {
    return "catalog";
  }
  return "custom";
}

function statusSortRank(item: InstalledPluginView): number {
  if (item.runtimeStatus === "error") return 0;
  if (item.updateAvailable) return 1;
  if (item.isEnabled) return 2;
  if (item.runtimeStatus === "inactive") return 3;
  return 4;
}

export function buildInstalledPlugins(
  hub: PluginsHubResponse | undefined,
  catalog: PluginsCatalogResponse | undefined,
): InstalledPluginsSummary {
  const catalogEntries = catalog?.entries ?? [];
  const catalogByName = new Map<string, PluginCatalogEntry>();
  const installedCatalogEntries: PluginCatalogEntry[] = [];
  for (const entry of catalogEntries) {
    catalogByName.set(entry.name, entry);
    if (entry.installed) installedCatalogEntries.push(entry);
  }

  const matchedCatalogNames = new Set<string>();
  const items: InstalledPluginView[] = (hub?.plugins ?? []).map((row) => {
    const matched = findMatchingCatalogEntry(row, catalogByName, installedCatalogEntries);
    if (matched) matchedCatalogNames.add(matched.name);
    const provenance = resolveProvenance(row, matched);
    const runtimeStatus = normalizeRuntimeStatus(row.runtime_status);
    const updateAvailable = Boolean(row.update_available || matched?.update_available);
    const displayName =
      row.title?.trim() ||
      matched?.title?.trim() ||
      row.dashboard_manifest?.label?.trim() ||
      row.name;

    return {
      name: row.name,
      displayName,
      description: row.description.trim() || matched?.description.trim() || "",
      version: row.version.trim() || matched?.version.trim() || "",
      provenance,
      runtimeStatus,
      isEnabled: runtimeStatus === "enabled",
      canRemove: provenance !== "bundled" && Boolean(row.can_remove),
      canUpdateGit: Boolean(row.can_update_git),
      updateAvailable,
      authRequired: Boolean(row.auth_required),
      authCommand: row.auth_command.trim(),
      removedReason: row.removed_reason ?? null,
      loadError: row.load_error ?? row.error ?? null,
      hasDashboardManifest: Boolean(row.has_dashboard_manifest),
      dashboardManifest: row.dashboard_manifest ?? null,
      catalogName: row.catalog_name ?? matched?.name ?? null,
      catalogTier: row.catalog_tier ?? matched?.tier ?? null,
      catalogCategory: row.category ?? matched?.category ?? null,
      installedSha: row.installed_sha ?? matched?.installed_sha ?? null,
      latestSha: row.catalog_sha ?? matched?.sha ?? null,
      capabilities: mergeCapabilities(row, matched),
      knownIssues: row.known_issues ?? matched?.known_issues ?? [],
      docsUrl: row.docs_url ?? matched?.docs_url ?? "",
      maintainer: matched?.maintainer ?? "",
      platforms: matched?.platforms ?? [],
      requiresHermes: matched?.requires_hermes ?? "",
    };
  });

  items.sort((a, b) => {
    const rankDiff = statusSortRank(a) - statusSortRank(b);
    if (rankDiff !== 0) return rankDiff;
    return a.displayName.localeCompare(b.displayName, "zh-CN");
  });

  const extraUpdatableCatalogNames = installedCatalogEntries
    .filter((entry) => entry.update_available && !matchedCatalogNames.has(entry.name))
    .map((entry) => entry.name);

  let enabledCount = 0;
  let disabledCount = 0;
  let updatableCount = extraUpdatableCatalogNames.length;
  for (const item of items) {
    if (item.isEnabled) enabledCount += 1;
    else disabledCount += 1;
    if (item.updateAvailable) updatableCount += 1;
  }

  return {
    items,
    enabledCount,
    disabledCount,
    updatableCount,
    extraUpdatableCatalogNames,
  };
}

export function filterInstalledPlugins(
  items: readonly InstalledPluginView[],
  query: string,
  filter: InstalledFilter,
): InstalledPluginView[] {
  const q = query.trim().toLowerCase();
  return items.filter((item) => {
    if (filter === "enabled" && !item.isEnabled) return false;
    if (filter === "disabled" && item.isEnabled) return false;
    if (filter === "updatable" && !item.updateAvailable) return false;
    if (!q) return true;
    return (
      item.name.toLowerCase().includes(q) ||
      item.displayName.toLowerCase().includes(q) ||
      item.description.toLowerCase().includes(q) ||
      item.capabilities.provides_tools.some((tool) => tool.toLowerCase().includes(q)) ||
      item.capabilities.provides_hooks.some((hook) => hook.toLowerCase().includes(q))
    );
  });
}

export function filterCatalogEntries(
  entries: readonly PluginCatalogEntry[],
  query: string,
  category: string,
  tierFilter: CatalogTierFilter,
): PluginCatalogEntry[] {
  const q = query.trim().toLowerCase();
  const hasCategory = category !== "all";
  const out: PluginCatalogEntry[] = [];
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (hasCategory && entry.category !== category) continue;
    if (tierFilter === "curated" && entry.tier !== "official" && entry.tier !== "verified") {
      continue;
    }
    if (tierFilter === "not_installed" && entry.installed) continue;
    if (tierFilter === "installed" && !entry.installed) continue;
    if (q) {
      const hit =
        entry.name.toLowerCase().includes(q) ||
        entry.title.toLowerCase().includes(q) ||
        entry.description.toLowerCase().includes(q) ||
        entry.maintainer.toLowerCase().includes(q) ||
        entry.capabilities.provides_tools.some((tool) => tool.toLowerCase().includes(q));
      if (!hit) continue;
    }
    out.push(entry);
  }
  return out;
}

export function countCatalogCategories(
  entries: readonly PluginCatalogEntry[],
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (let i = 0; i < entries.length; i += 1) {
    const cat = entries[i].category || "general";
    counts[cat] = (counts[cat] ?? 0) + 1;
  }
  return counts;
}

export function capabilityBadgesSummary(caps: PluginCapabilities): string[] {
  const parts: string[] = [];
  if (caps.provides_tools.length > 0) parts.push(`${caps.provides_tools.length} 个工具`);
  if (caps.provides_hooks.length > 0) parts.push(`${caps.provides_hooks.length} 个钩子`);
  if (caps.provides_commands.length > 0) parts.push(`${caps.provides_commands.length} 个命令`);
  if (caps.provides_middleware.length > 0) parts.push(`${caps.provides_middleware.length} 个中间件`);
  return parts;
}
