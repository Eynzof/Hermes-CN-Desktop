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
  RuntimeInfo,
} from "@hermes/protocol";
import { extractPluginErrorDetail } from "@/hooks/use-plugins";
import {
  translateBundledPlugin,
  translateCapabilityDescription,
  translateCapabilitySummary,
  translateConsentDeltaLine,
  translateScanFindingDescription,
  translateScanSeverity,
} from "@/lib/plugin-translations";
import type { RuntimePlatform } from "@/lib/runtime";

export {
  translateCapabilityDescription,
  translateCapabilitySummary,
  translateConsentDeltaLine,
  translateScanFindingDescription,
  translateScanSeverity,
};

export const BUNDLED_ONLY_NOTICE_TEXT =
  "当前桌面版内置预装插件可直接使用，外部插件安装与独立更新将在后续版本开放。";

const FROZEN_INTERNAL_PLUGINS_RE = /(?:^|[\\/])_internal[\\/]plugins(?:[\\/]|$)/i;
const BUNDLED_ONLY_REFUSAL_RE = /只支持预装插件|随当前版本预装|单独更新插件会在后续版本开放/;

/**
 * True ONLY when a catalog entry is proven to be installed from the catalog
 * (Core `cn.17` `installed_catalog_state` falls back to manifest name matching,
 * which falsely flags community entries like `chronos` that collide with a
 * bundled plugin and therefore have `installed_sha: null`).
 */
export function isCatalogEntryInstalled(
  entry: Pick<PluginCatalogEntry, "installed" | "installed_sha">,
): boolean {
  return Boolean(entry.installed && entry.installed_sha);
}

export function hasFrozenBundledPluginPaths(hub: PluginsHubResponse | undefined): boolean {
  if (!hub?.plugins?.length) return false;
  return hub.plugins.some(
    (row) => row.source === "bundled" && FROZEN_INTERNAL_PLUGINS_RE.test(row.path),
  );
}

export function isBundledOnlyRefusalText(message: string): boolean {
  return BUNDLED_ONLY_REFUSAL_RE.test(message);
}

/**
 * True when connected to Desktop's packaged frozen Core (`cn.17`, where
 * `cn_bundled_only.py` refuses non-bundled installs & standalone updates).
 *
 * Preserves full interactive behavior in Demo Mode, local dev-source Tauri runs
 * (`cn-local` / `local-source`), and external source-installed Cores.
 */
export function isBundledOnlyPluginMode(input: {
  demoMode: boolean;
  platform: RuntimePlatform;
  managedConnection: boolean;
  runtimeInfo?: RuntimeInfo | null;
  hub?: PluginsHubResponse;
  serverRefusedBundledOnly?: boolean;
}): boolean {
  if (input.demoMode) return false;
  if (input.serverRefusedBundledOnly) return true;
  if (hasFrozenBundledPluginPaths(input.hub)) return true;
  if (input.platform === "tauri" && input.managedConnection && input.runtimeInfo) {
    const info = input.runtimeInfo;
    if (info.packaged) return true;
    const cur = info.current;
    if (cur) {
      const isDevSource =
        cur.source === "local-source" ||
        cur.runtimeFlavor === "cn-local" ||
        Boolean(cur.sourceRepo) ||
        Boolean(info.source?.repo);
      if (!isDevSource && cur.runtimeFlavor === "cn") {
        return true;
      }
    }
  }
  return false;
}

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

export const BUNDLED_GROUP_LABELS: Record<string, string> = {
  image_gen: "图片生成",
  video_gen: "视频生成",
  browser: "浏览器",
  computer_use: "桌面操控",
  config_backends: "配置后端",
  cron_providers: "定时调度",
  dashboard_auth: "界面认证",
  delegation: "任务委派",
  "disk-cleanup": "磁盘清理",
  "model-providers": "模型服务商",
  platforms: "消息平台",
  "security-guidance": "安全提醒",
  web: "联网检索",
};

export const SCAN_CATEGORY_LABELS: Record<string, string> = {
  code_execution: "代码执行",
  execution: "代码执行",
  exfiltration: "数据外传风险",
  credential_exposure: "凭据泄露风险",
  destructive: "破坏性操作",
  injection: "指令注入风险",
  mining: "异常算力占用",
  network: "网络外连行为",
  obfuscation: "代码混淆",
  persistence: "持久化驻留",
  privilege_escalation: "权限提升",
  structural: "结构合规提示",
  supply_chain: "供应链风险",
  traversal: "路径越界风险",
  curl_pipe_shell: "远程脚本执行",
  hermes_env_access: "敏感配置读取",
  ssh_backdoor: "SSH 凭据修改",
};

const SCAN_SEVERITY_LABELS: Record<string, string> = {
  dangerous: "高风险",
  critical: "高危",
  high: "高风险",
  medium: "中风险",
  caution: "需确认",
  low: "低风险",
  info: "提示",
};

export function scanCategoryLabel(category: string, severity: string): string {
  const normalizedCat = category.trim().toLowerCase();
  if (normalizedCat && SCAN_CATEGORY_LABELS[normalizedCat]) {
    return SCAN_CATEGORY_LABELS[normalizedCat];
  }
  const normalizedSev = severity.trim().toLowerCase();
  if (normalizedSev && SCAN_SEVERITY_LABELS[normalizedSev]) {
    return SCAN_SEVERITY_LABELS[normalizedSev];
  }
  return "安全提示";
}

export interface ExtractedNestedPluginKey {
  key: string;
  category: string;
  dir: string;
}

/**
 * Extract `<category>/<dir>` from a Core plugin path ending in `/plugins/<category>/<dir>`
 * (compatible with POSIX `/` and Windows `\`) without exposing the host filesystem path.
 */
export function extractNestedPluginKeyFromPath(rawPath: string): ExtractedNestedPluginKey | null {
  const normalized = rawPath.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  if (!normalized) return null;
  const match = normalized.match(/(?:^|\/)plugins\/([^/]+)\/([^/]+)$/i);
  if (!match) return null;
  const category = match[1];
  const dir = match[2];
  if (!category || !dir || category === "." || category === ".." || dir === "." || dir === "..") {
    return null;
  }
  return { key: `${category}/${dir}`, category, dir };
}

export function bundledGroupLabel(category: string): string {
  return BUNDLED_GROUP_LABELS[category] ?? category;
}

export interface InstalledPluginView {
  /** Guaranteed unique identity for React keys, drawers, testids, and busy tracking. */
  id: string;
  /** Canonical name/key passed to Core REST endpoints (disambiguated `<category>/<dir>` when ambiguous). */
  apiName: string;
  /** Manifest name reported by Core hub. */
  name: string;
  /** Human-friendly display title (prefers catalog title / dashboard label / name). */
  displayName: string;
  /** Optional bundled group label (e.g. 图片生成 / 视频生成) to distinguish same-named bundled plugins. */
  bundledGroupLabel: string | null;
  /** True when multiple installed rows share the same manifest `name`. */
  isAmbiguousName: boolean;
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
  /** Number of visible rows in the Installed tab that have updates available. */
  installedUpdatableCount: number;
  /** Total updatable count for the batch "Update all" action (including unmatched catalog entries). */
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
  verifiedInstalledCatalogEntries: readonly PluginCatalogEntry[],
): PluginCatalogEntry | null {
  // Bundled plugins (e.g. cron_providers/chronos) must NEVER inherit community catalog metadata.
  if (row.source === "bundled") return null;

  // Explicit installer-owned catalog_name from Core wins when present.
  if (row.catalog_name && catalogByName.has(row.catalog_name)) {
    return catalogByName.get(row.catalog_name) ?? null;
  }

  // Only match against catalog entries proven to be catalog-installed (`installed && installed_sha`),
  // never falling back to the full 3,063-entry catalog or unverified name collisions.
  const exact = verifiedInstalledCatalogEntries.find((entry) => entry.name === row.name);
  if (exact) return exact;

  const leaf = row.name.includes("/") ? row.name.split("/").pop() ?? row.name : row.name;
  const candidates = verifiedInstalledCatalogEntries.filter((entry) => {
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
  const verifiedInstalledCatalogEntries: PluginCatalogEntry[] = [];
  for (const entry of catalogEntries) {
    catalogByName.set(entry.name, entry);
    if (isCatalogEntryInstalled(entry)) {
      verifiedInstalledCatalogEntries.push(entry);
    }
  }

  const rawRows = hub?.plugins ?? [];
  const nameCounts = new Map<string, number>();
  for (const row of rawRows) {
    nameCounts.set(row.name, (nameCounts.get(row.name) ?? 0) + 1);
  }

  const usedIds = new Set<string>();
  const matchedCatalogNames = new Set<string>();
  const items: InstalledPluginView[] = rawRows.map((row, index) => {
    const matched = findMatchingCatalogEntry(
      row,
      catalogByName,
      verifiedInstalledCatalogEntries,
    );
    if (matched) matchedCatalogNames.add(matched.name);
    const provenance = resolveProvenance(row, matched);
    const runtimeStatus = normalizeRuntimeStatus(row.runtime_status);
    const updateAvailable = Boolean(row.update_available || matched?.update_available);
    const isAmbiguousName = (nameCounts.get(row.name) ?? 0) > 1;
    const nested = extractNestedPluginKeyFromPath(row.path);
    const apiName = isAmbiguousName && nested ? nested.key : row.name;
    const baseId = isAmbiguousName && nested ? nested.key : row.name;
    const id = usedIds.has(baseId) ? `${baseId}#${index}` : baseId;
    usedIds.add(id);

    const bundledTr =
      provenance === "bundled" ? translateBundledPlugin(row.name, nested) : null;
    const rawDisplayName =
      row.title?.trim() ||
      matched?.title?.trim() ||
      row.dashboard_manifest?.label?.trim() ||
      "";
    const displayName =
      bundledTr && (!rawDisplayName || !/[\u4e00-\u9fff]/.test(rawDisplayName))
        ? bundledTr.displayName
        : rawDisplayName || row.name;
    const rawDescription = row.description.trim() || matched?.description.trim() || "";
    const description =
      bundledTr && (!rawDescription || !/[\u4e00-\u9fff]/.test(rawDescription))
        ? bundledTr.description
        : rawDescription;

    const groupLabel =
      nested && (provenance === "bundled" || isAmbiguousName)
        ? bundledGroupLabel(nested.category)
        : null;

    return {
      id,
      apiName,
      name: row.name,
      displayName,
      bundledGroupLabel: groupLabel,
      isAmbiguousName,
      description,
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
    const nameDiff = a.displayName.localeCompare(b.displayName, "zh-CN");
    if (nameDiff !== 0) return nameDiff;
    return a.id.localeCompare(b.id, "zh-CN");
  });

  const extraUpdatableCatalogNames = verifiedInstalledCatalogEntries
    .filter((entry) => entry.update_available && !matchedCatalogNames.has(entry.name))
    .map((entry) => entry.name);

  let enabledCount = 0;
  let disabledCount = 0;
  let installedUpdatableCount = 0;
  for (const item of items) {
    if (item.isEnabled) enabledCount += 1;
    else disabledCount += 1;
    if (item.updateAvailable) installedUpdatableCount += 1;
  }

  return {
    items,
    enabledCount,
    disabledCount,
    installedUpdatableCount,
    updatableCount: installedUpdatableCount + extraUpdatableCatalogNames.length,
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
      item.apiName.toLowerCase().includes(q) ||
      item.displayName.toLowerCase().includes(q) ||
      (item.bundledGroupLabel?.toLowerCase().includes(q) ?? false) ||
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
    if (tierFilter === "not_installed" && isCatalogEntryInstalled(entry)) continue;
    if (tierFilter === "installed" && !isCatalogEntryInstalled(entry)) continue;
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
