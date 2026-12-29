import { z } from "zod";

// Hermes Core (runtime-v1.0.3-cn.17) Plugin Management Center REST contracts.
// Ground truth: hermes_cli/web_routers/dashboard_ui.py, web_server_dashboard.py,
// plugins_cmd.py, plugins_cmd_catalog.py, plugins_cmd_install.py,
// plugins_cmd_update.py, plugins_cmd_remove.py, plugins_auto_update.py.

export const KNOWN_PLUGIN_RUNTIME_STATUSES = [
  "enabled",
  "disabled",
  "inactive",
  "error",
] as const;

export const PluginRuntimeStatus = z.union([
  z.enum(KNOWN_PLUGIN_RUNTIME_STATUSES),
  z.string(),
]);
export type PluginRuntimeStatus = z.infer<typeof PluginRuntimeStatus>;

export const PLUGIN_CATALOG_TIERS = ["official", "verified", "community"] as const;
export const PluginCatalogTier = z.union([z.enum(PLUGIN_CATALOG_TIERS), z.string()]);
export type PluginCatalogTier = z.infer<typeof PluginCatalogTier>;

export const PLUGIN_CATALOG_CATEGORIES = [
  "desktop",
  "memory",
  "platform",
  "web",
  "tools",
  "voice",
  "automation",
  "models",
  "general",
] as const;
export type PluginCatalogCategory = (typeof PLUGIN_CATALOG_CATEGORIES)[number];

export const PluginDashboardTab = z
  .object({
    path: z.string(),
    position: z.string().optional(),
    override: z.string().optional(),
    hidden: z.boolean().optional(),
  })
  .passthrough();
export type PluginDashboardTab = z.infer<typeof PluginDashboardTab>;

export const PluginManifestResponse = z
  .object({
    name: z.string(),
    label: z.string().default(""),
    description: z.string().default(""),
    icon: z.string().default("Puzzle"),
    version: z.string().default("0.0.0"),
    tab: PluginDashboardTab.optional(),
    slots: z.array(z.string()).default([]),
    entry: z.string().optional(),
    css: z.string().nullable().optional(),
    has_api: z.boolean().default(false),
    source: z.string().default(""),
  })
  .passthrough();
export type PluginManifestResponse = z.infer<typeof PluginManifestResponse>;

export const PluginCapabilities = z
  .object({
    provides_tools: z.array(z.string()).default([]),
    provides_hooks: z.array(z.string()).default([]),
    provides_middleware: z.array(z.string()).default([]),
    provides_commands: z.array(z.string()).default([]),
    requires_env: z.array(z.string()).default([]),
  })
  .passthrough();
export type PluginCapabilities = z.infer<typeof PluginCapabilities>;

const EMPTY_CAPABILITIES: PluginCapabilities = {
  provides_tools: [],
  provides_hooks: [],
  provides_middleware: [],
  provides_commands: [],
  requires_env: [],
};

// ── GET /api/dashboard/plugins/hub ────────────────────────────────────

export const HubAgentPluginRow = z
  .object({
    name: z.string(),
    version: z.string().default(""),
    description: z.string().default(""),
    source: z.string().default("user"),
    runtime_status: PluginRuntimeStatus.default("inactive"),
    has_dashboard_manifest: z.boolean().default(false),
    dashboard_manifest: PluginManifestResponse.nullable().optional().default(null),
    path: z.string().default(""),
    can_remove: z.boolean().default(false),
    can_update_git: z.boolean().default(false),
    auth_required: z.boolean().default(false),
    auth_command: z.string().default(""),
    user_hidden: z.boolean().default(false),
    removed_reason: z.string().nullable().optional().default(null),
    // Optional metadata fields (forward-compatible with enriched Core rows)
    title: z.string().optional(),
    category: z.string().optional(),
    catalog_name: z.string().nullable().optional(),
    catalog_tier: PluginCatalogTier.nullable().optional(),
    catalog_sha: z.string().nullable().optional(),
    installed_sha: z.string().nullable().optional(),
    update_available: z.boolean().optional(),
    capabilities: PluginCapabilities.optional(),
    provides_tools: z.array(z.string()).optional(),
    provides_hooks: z.array(z.string()).optional(),
    provides_commands: z.array(z.string()).optional(),
    error: z.string().nullable().optional(),
    load_error: z.string().nullable().optional(),
    known_issues: z.array(z.string()).optional(),
    docs_url: z.string().optional(),
  })
  .passthrough();
export type HubAgentPluginRow = z.infer<typeof HubAgentPluginRow>;

export const PluginsHubProviders = z
  .object({
    memory_provider: z.string().default(""),
    memory_options: z.array(z.record(z.string(), z.unknown())).default([]),
    context_engine: z.string().default(""),
    context_options: z
      .array(
        z
          .object({
            name: z.string(),
            description: z.string().default(""),
          })
          .passthrough(),
      )
      .default([]),
  })
  .passthrough();
export type PluginsHubProviders = z.infer<typeof PluginsHubProviders>;

export const PluginsHubResponse = z
  .object({
    plugins: z.array(HubAgentPluginRow).default([]),
    orphan_dashboard_plugins: z.array(PluginManifestResponse).default([]),
    providers: PluginsHubProviders.optional(),
  })
  .passthrough();
export type PluginsHubResponse = z.infer<typeof PluginsHubResponse>;

// ── GET /api/dashboard/plugins/catalog ────────────────────────────────

export const PluginCatalogEntry = z
  .object({
    name: z.string(),
    title: z.string().default(""),
    description: z.string().default(""),
    repo: z.string().default(""),
    sha: z.string().default(""),
    sha_short: z.string().default(""),
    tier: PluginCatalogTier.default("community"),
    category: z.string().default("general"),
    maintainer: z.string().default(""),
    requires_hermes: z.string().default(""),
    subdir: z.string().default(""),
    docs_url: z.string().default(""),
    version: z.string().default(""),
    image: z.string().default(""),
    screenshots: z.array(z.string()).default([]),
    readme: z.boolean().optional(),
    platforms: z.array(z.string()).default([]),
    onboarding: z.boolean().optional(),
    default: z.boolean().optional(),
    capabilities: PluginCapabilities.default(EMPTY_CAPABILITIES),
    known_issues: z.array(z.string()).default([]),
    capability_summary: z.string().default(""),
    installed: z.boolean().default(false),
    installed_sha: z.string().nullable().optional().default(null),
    update_available: z.boolean().default(false),
    runtime_status: PluginRuntimeStatus.nullable().optional().default(null),
  })
  .passthrough();
export type PluginCatalogEntry = z.infer<typeof PluginCatalogEntry>;

export const PluginCatalogRemovedEntry = z
  .object({
    name: z.string(),
    repo: z.string().default(""),
    reason: z.string().default(""),
    date: z.string().default(""),
  })
  .passthrough();
export type PluginCatalogRemovedEntry = z.infer<typeof PluginCatalogRemovedEntry>;

export const PluginsCatalogResponse = z
  .object({
    entries: z.array(PluginCatalogEntry).default([]),
    removed: z.array(PluginCatalogRemovedEntry).default([]),
    generated_at: z.string().default(""),
  })
  .passthrough();
export type PluginsCatalogResponse = z.infer<typeof PluginsCatalogResponse>;

// ── Security scan & capability consent payloads ───────────────────────

export const PluginScanFinding = z
  .object({
    pattern_id: z.string().optional(),
    severity: z.string().default("caution"),
    category: z.string().default(""),
    file: z.string().default(""),
    line: z.number().int().nonnegative().optional().default(0),
    description: z.string().default(""),
  })
  .passthrough();
export type PluginScanFinding = z.infer<typeof PluginScanFinding>;

export const PluginCapabilityConsent = z.object({
  sha: z.string().min(1),
  hash: z.string().min(1),
});
export type PluginCapabilityConsent = z.infer<typeof PluginCapabilityConsent>;

// ── POST /api/dashboard/agent-plugins/install ─────────────────────────

export const AgentPluginInstallRequest = z.object({
  identifier: z.string(),
  force: z.boolean().optional(),
  enable: z.boolean().optional(),
  catalog_name: z.string().nullable().optional(),
  ref: z.string().nullable().optional(),
  inspected_sha: z.string().nullable().optional(),
  capability_consent: PluginCapabilityConsent.nullable().optional(),
});
export type AgentPluginInstallRequest = z.infer<typeof AgentPluginInstallRequest>;

export const AgentPluginInstallResponse = z
  .object({
    ok: z.boolean(),
    plugin_name: z.string().optional(),
    warnings: z.array(z.string()).optional(),
    python_dependencies: z.array(z.string()).optional(),
    missing_env: z.array(z.string()).optional(),
    enabled: z.boolean().optional(),
    kept_disabled: z.boolean().optional(),
    gateway_reloaded: z.boolean().optional(),
    activation: z.unknown().optional(),
    restart_required: z.boolean().optional(),
    known_issues: z.array(z.string()).optional(),
    error: z.string().optional(),
    source_moved: z.boolean().optional(),
    raced: z.boolean().optional(),
    // Interactive review responses
    consent_required: z.boolean().optional(),
    sha: z.string().optional(),
    hash: z.string().optional(),
    capability_hash: z.string().optional(),
    delta: z.record(z.string(), z.array(z.string())).optional(),
    delta_lines: z.array(z.string()).optional(),
    declared_capabilities: z.array(z.string()).optional(),
    capability_descriptions: z.record(z.string(), z.string()).optional(),
    scan_blocked: z.boolean().optional(),
    scan_verdict: z.string().optional(),
    scan_findings: z.array(PluginScanFinding).optional(),
  })
  .passthrough();
export type AgentPluginInstallResponse = z.infer<typeof AgentPluginInstallResponse>;

// ── POST /api/dashboard/agent-plugins/{name}/enable|disable ───────────

export const AgentPluginToggleResponse = z
  .object({
    ok: z.boolean(),
    name: z.string().optional(),
    unchanged: z.boolean().optional(),
    restart_required: z.boolean().optional(),
    gateway_reloaded: z.boolean().optional(),
    activation: z.unknown().optional(),
    error: z.string().optional(),
  })
  .passthrough();
export type AgentPluginToggleResponse = z.infer<typeof AgentPluginToggleResponse>;

// ── POST /api/dashboard/agent-plugins/{name}/update ───────────────────

export const AgentPluginUpdateRequest = z.object({
  accept_capabilities: z.boolean().optional(),
  force: z.boolean().optional(),
});
export type AgentPluginUpdateRequest = z.infer<typeof AgentPluginUpdateRequest>;

export const AgentPluginUpdateResponse = z
  .object({
    ok: z.boolean(),
    name: z.string().optional(),
    output: z.string().optional(),
    sha: z.string().optional(),
    unchanged: z.boolean().optional(),
    python_dependencies: z.array(z.string()).optional(),
    warnings: z.array(z.string()).optional(),
    gateway_reloaded: z.boolean().optional(),
    activation: z.unknown().optional(),
    restart_required: z.boolean().optional(),
    error: z.string().optional(),
    consent_required: z.boolean().optional(),
    delta: z.record(z.string(), z.array(z.string())).optional(),
    delta_lines: z.array(z.string()).optional(),
    scan_blocked: z.boolean().optional(),
    scan_verdict: z.string().optional(),
    scan_findings: z.array(PluginScanFinding).optional(),
    held: z.boolean().optional(),
  })
  .passthrough();
export type AgentPluginUpdateResponse = z.infer<typeof AgentPluginUpdateResponse>;

// ── POST /api/dashboard/agent-plugins/update-all ──────────────────────

export const AgentPluginUpdateAllStatus = z.union([
  z.enum(["updated", "current", "failed", "needs_review"]),
  z.string(),
]);
export type AgentPluginUpdateAllStatus = z.infer<typeof AgentPluginUpdateAllStatus>;

export const AgentPluginUpdateAllResult = z
  .object({
    name: z.string(),
    status: AgentPluginUpdateAllStatus,
    detail: z.string().default(""),
  })
  .passthrough();
export type AgentPluginUpdateAllResult = z.infer<typeof AgentPluginUpdateAllResult>;

export const AgentPluginUpdateAllSkipped = z
  .object({
    name: z.string(),
    reason: z.string().default(""),
  })
  .passthrough();
export type AgentPluginUpdateAllSkipped = z.infer<typeof AgentPluginUpdateAllSkipped>;

export const AgentPluginsUpdateAllResponse = z
  .object({
    results: z.array(AgentPluginUpdateAllResult).default([]),
    skipped: z.array(AgentPluginUpdateAllSkipped).default([]),
    current: z.number().int().nonnegative().default(0),
  })
  .passthrough();
export type AgentPluginsUpdateAllResponse = z.infer<typeof AgentPluginsUpdateAllResponse>;

// ── DELETE /api/dashboard/agent-plugins/{name} ────────────────────────

export const AgentPluginDeleteResponse = z
  .object({
    ok: z.boolean(),
    name: z.string().optional(),
    cleared_memory_provider: z.boolean().optional(),
    error: z.string().optional(),
  })
  .passthrough();
export type AgentPluginDeleteResponse = z.infer<typeof AgentPluginDeleteResponse>;

// ── GET/PUT /api/dashboard/plugins/auto-update & GET /rescan ──────────

export const PluginAutoUpdateRequest = z.object({
  enabled: z.boolean(),
});
export type PluginAutoUpdateRequest = z.infer<typeof PluginAutoUpdateRequest>;

export const PluginAutoUpdateState = z
  .object({
    auto_apply: z.boolean(),
    check_hours: z.number().nonnegative().default(24),
  })
  .passthrough();
export type PluginAutoUpdateState = z.infer<typeof PluginAutoUpdateState>;

export const PluginsRescanResponse = z
  .object({
    ok: z.boolean(),
    count: z.number().int().nonnegative().default(0),
  })
  .passthrough();
export type PluginsRescanResponse = z.infer<typeof PluginsRescanResponse>;
