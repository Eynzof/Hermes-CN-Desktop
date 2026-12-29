import { describe, expect, it } from "vitest";
import {
  AgentPluginDeleteResponse,
  AgentPluginInstallRequest,
  AgentPluginInstallResponse,
  AgentPluginToggleResponse,
  AgentPluginUpdateRequest,
  AgentPluginUpdateResponse,
  AgentPluginsUpdateAllResponse,
  PluginAutoUpdateRequest,
  PluginAutoUpdateState,
  PluginsCatalogResponse,
  PluginsHubResponse,
  PluginsRescanResponse,
} from "./plugins-api";

describe("plugins-api Core cn.17 schemas", () => {
  it("parses real GET /api/dashboard/plugins/hub payload shapes", () => {
    const payload = {
      plugins: [
        {
          name: "kanban",
          version: "1.2.0",
          description: "Task board dashboard extension",
          source: "bundled",
          runtime_status: "enabled",
          has_dashboard_manifest: true,
          dashboard_manifest: {
            name: "kanban",
            label: "Kanban",
            description: "Task board",
            icon: "Kanban",
            version: "1.2.0",
            tab: { path: "/kanban", position: "end" },
            slots: ["sidebar-badge"],
            entry: "dist/index.js",
            css: "dist/style.css",
            has_api: true,
            source: "bundled",
          },
          path: "/Users/enzo/.hermes/bundled/kanban",
          can_remove: false,
          can_update_git: false,
          auth_required: false,
          auth_command: "",
          user_hidden: false,
          removed_reason: null,
        },
        {
          name: "web/firecrawl",
          version: "1.0.1",
          description: "Search and crawl via Firecrawl",
          source: "git",
          runtime_status: "inactive",
          has_dashboard_manifest: false,
          dashboard_manifest: null,
          path: "/Users/enzo/.hermes/plugins/web/firecrawl",
          can_remove: true,
          can_update_git: true,
          auth_required: true,
          auth_command: "hermes auth firecrawl",
          user_hidden: false,
          removed_reason: null,
          extra_future_field: "preserved",
        },
        {
          name: "broken-plugin",
          version: "0.1.0",
          description: "Fails to load",
          source: "user",
          runtime_status: "error",
          has_dashboard_manifest: false,
          dashboard_manifest: null,
          path: "/Users/enzo/.hermes/plugins/broken-plugin",
          can_remove: true,
          can_update_git: false,
          auth_required: false,
          auth_command: "",
          user_hidden: false,
          removed_reason: null,
          load_error: "ImportError: missing dependency foo",
        },
      ],
      orphan_dashboard_plugins: [],
      providers: {
        memory_provider: "builtin",
        memory_options: [{ name: "builtin", label: "Built-in" }],
        context_engine: "compressor",
        context_options: [{ name: "compressor", description: "Default compressor" }],
      },
    };

    const parsed = PluginsHubResponse.parse(payload);
    expect(parsed.plugins).toHaveLength(3);
    expect(parsed.plugins[0]).toMatchObject({
      name: "kanban",
      source: "bundled",
      runtime_status: "enabled",
      can_remove: false,
      has_dashboard_manifest: true,
    });
    expect(parsed.plugins[1].auth_required).toBe(true);
    expect((parsed.plugins[1] as Record<string, unknown>).extra_future_field).toBe("preserved");
    expect(parsed.plugins[2].runtime_status).toBe("error");
    expect(parsed.plugins[2].load_error).toBe("ImportError: missing dependency foo");
  });

  it("parses real GET /api/dashboard/plugins/catalog payload shapes", () => {
    const payload = {
      entries: [
        {
          name: "firecrawl-plugin",
          title: "Firecrawl",
          repo: "https://github.com/firecrawl/firecrawl-hermes-plugin",
          sha: "561fcecab138a9aaa5b3b975394590bf214d29ae",
          sha_short: "561fcec",
          description: "Search, scrape, crawl and research through Firecrawl.",
          maintainer: "firecrawl",
          tier: "official",
          category: "web",
          requires_hermes: ">=0.22.2",
          subdir: "",
          docs_url: "https://github.com/firecrawl/firecrawl-hermes-plugin",
          version: "1.0.1",
          image: "",
          screenshots: [],
          readme: true,
          platforms: ["macos", "linux", "windows"],
          onboarding: false,
          default: false,
          capabilities: {
            provides_tools: ["firecrawl_search", "firecrawl_scrape"],
            provides_hooks: ["on_url"],
            provides_middleware: [],
            requires_env: ["FIRECRAWL_API_KEY"],
          },
          known_issues: ["Requires API credits"],
          capability_summary: "2 tools, 1 hook, 1 env",
          installed: true,
          installed_sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          update_available: true,
          runtime_status: "enabled",
        },
      ],
      removed: [
        {
          name: "evil-plugin",
          repo: "https://github.com/evil/bad",
          reason: "exfiltrated env vars",
          date: "2026-10-01",
        },
      ],
      generated_at: "2026-12-29T20:00:00Z",
    };

    const parsed = PluginsCatalogResponse.parse(payload);
    expect(parsed.entries).toHaveLength(1);
    expect(parsed.entries[0]).toMatchObject({
      name: "firecrawl-plugin",
      title: "Firecrawl",
      tier: "official",
      category: "web",
      installed: true,
      update_available: true,
      runtime_status: "enabled",
    });
    expect(parsed.entries[0].capabilities.provides_tools).toEqual([
      "firecrawl_search",
      "firecrawl_scrape",
    ]);
    expect(parsed.removed[0].reason).toBe("exfiltrated env vars");
  });

  it("parses install request and response including consent_required and scan_blocked", () => {
    const req = AgentPluginInstallRequest.parse({
      identifier: "",
      catalog_name: "firecrawl-plugin",
      enable: true,
      force: false,
      capability_consent: {
        sha: "561fcecab138a9aaa5b3b975394590bf214d29ae",
        hash: "deadbeef",
      },
    });
    expect(req.catalog_name).toBe("firecrawl-plugin");
    expect(req.capability_consent?.hash).toBe("deadbeef");

    const okRes = AgentPluginInstallResponse.parse({
      ok: true,
      plugin_name: "firecrawl",
      warnings: ["Known issue: needs key"],
      python_dependencies: ["httpx>=0.27"],
      missing_env: ["FIRECRAWL_API_KEY"],
      enabled: true,
      gateway_reloaded: true,
      restart_required: false,
      known_issues: ["Requires API credits"],
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.missing_env).toEqual(["FIRECRAWL_API_KEY"]);

    const consentRes = AgentPluginInstallResponse.parse({
      ok: false,
      consent_required: true,
      error: "Consent required",
      sha: "561fcecab138a9aaa5b3b975394590bf214d29ae",
      hash: "abc123",
      delta: { capabilities: ["tools.override"] },
      delta_lines: ["host capabilities: tools.override"],
    });
    expect(consentRes.consent_required).toBe(true);
    expect(consentRes.delta?.capabilities).toEqual(["tools.override"]);

    const scanRes = AgentPluginInstallResponse.parse({
      ok: false,
      scan_blocked: true,
      scan_verdict: "caution",
      error: "Security scan blocked plugin install",
      scan_findings: [
        {
          pattern_id: "dynamic_eval",
          severity: "caution",
          category: "code_execution",
          file: "helper.py",
          line: 12,
          description: "Dynamic eval call",
        },
      ],
    });
    expect(scanRes.scan_blocked).toBe(true);
    expect(scanRes.scan_findings?.[0]?.file).toBe("helper.py");
  });

  it("parses enable/disable, single update, update-all, delete, auto-update, and rescan responses", () => {
    expect(
      AgentPluginToggleResponse.parse({
        ok: true,
        name: "web/firecrawl",
        unchanged: false,
        restart_required: true,
      }),
    ).toMatchObject({ ok: true, restart_required: true });

    expect(
      AgentPluginUpdateRequest.parse({ accept_capabilities: true, force: false }),
    ).toEqual({ accept_capabilities: true, force: false });

    const updateConsent = AgentPluginUpdateResponse.parse({
      ok: false,
      consent_required: true,
      name: "alpha-plugin",
      sha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      delta: { tools: ["new_tool"], capabilities: ["llm.side_question"] },
      delta_lines: ["tools: new_tool", "host capabilities: llm.side_question"],
      error: "Updating 'alpha-plugin' adds tools: new_tool.",
    });
    expect(updateConsent.consent_required).toBe(true);
    expect(updateConsent.delta_lines).toHaveLength(2);

    const updateAll = AgentPluginsUpdateAllResponse.parse({
      results: [
        { name: "alpha", status: "updated", detail: "" },
        { name: "beta", status: "needs_review", detail: "adds tools: run_shell" },
        { name: "gamma", status: "failed", detail: "network timeout" },
      ],
      skipped: [{ name: "pinned-one", reason: "held with --ref" }],
      current: 2,
    });
    expect(updateAll.results[1].status).toBe("needs_review");
    expect(updateAll.skipped[0].name).toBe("pinned-one");
    expect(updateAll.current).toBe(2);

    expect(
      AgentPluginDeleteResponse.parse({
        ok: true,
        name: "alpha",
        cleared_memory_provider: true,
      }).cleared_memory_provider,
    ).toBe(true);

    expect(PluginAutoUpdateRequest.parse({ enabled: true })).toEqual({ enabled: true });
    expect(PluginAutoUpdateState.parse({ auto_apply: true, check_hours: 12 })).toEqual({
      auto_apply: true,
      check_hours: 12,
    });
    expect(PluginsRescanResponse.parse({ ok: true, count: 5 })).toEqual({ ok: true, count: 5 });
  });
});
