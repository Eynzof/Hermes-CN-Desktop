// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider as JotaiProvider } from "jotai";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  PluginCatalogEntry,
  PluginsCatalogResponse,
  PluginsHubResponse,
  RuntimeInfo,
} from "@hermes/protocol";
import { BUNDLED_ONLY_NOTICE_TEXT, isBundledOnlyPluginMode } from "@/components/plugins";
import { activeProfileAtom } from "@/stores/ui";
import { PluginsRoute } from "./plugins";

const transportMocks = vi.hoisted(() => ({
  fetchJSON: vi.fn(),
  postJSON: vi.fn(),
  putJSON: vi.fn(),
  deleteJSON: vi.fn(),
}));

vi.mock("@/lib/transport", () => ({
  fetchJSON: (...args: unknown[]) => transportMocks.fetchJSON(...args),
  postJSON: (...args: unknown[]) => transportMocks.postJSON(...args),
  putJSON: (...args: unknown[]) => transportMocks.putJSON(...args),
  deleteJSON: (...args: unknown[]) => transportMocks.deleteJSON(...args),
}));

const SAMPLE_HUB: PluginsHubResponse = {
  plugins: [
    {
      name: "kanban",
      version: "1.2.0",
      description: "内置任务看板插件",
      source: "bundled",
      runtime_status: "enabled",
      has_dashboard_manifest: true,
      dashboard_manifest: {
        name: "kanban",
        label: "任务看板",
        description: "内置任务看板",
        icon: "Kanban",
        version: "1.2.0",
        slots: ["top-bar"],
        has_api: true,
        source: "bundled",
      },
      path: "/Users/enzo/.hermes/bundled-secret-path/kanban",
      can_remove: false,
      can_update_git: false,
      auth_required: false,
      auth_command: "",
      user_hidden: false,
      removed_reason: null,
    },
    {
      name: "firecrawl-plugin",
      version: "1.0.0",
      description: "网页抓取与深度检索插件",
      source: "git",
      runtime_status: "enabled",
      has_dashboard_manifest: false,
      dashboard_manifest: null,
      path: "/Users/enzo/.hermes/plugins/firecrawl-plugin",
      can_remove: true,
      can_update_git: true,
      auth_required: false,
      auth_command: "",
      user_hidden: false,
      removed_reason: null,
    },
    {
      name: "custom-helper",
      version: "0.3.0",
      description: "团队自定义工具插件",
      source: "git",
      runtime_status: "disabled",
      has_dashboard_manifest: false,
      dashboard_manifest: null,
      path: "/Users/enzo/.hermes/plugins/custom-helper",
      can_remove: true,
      can_update_git: true,
      auth_required: false,
      auth_command: "",
      user_hidden: false,
      removed_reason: null,
      load_error: "ImportError: missing module xyz",
    },
  ],
  orphan_dashboard_plugins: [],
};

const SAMPLE_CATALOG: PluginsCatalogResponse = {
  entries: [
    {
      name: "firecrawl-plugin",
      title: "Firecrawl",
      description: "Search and crawl pages with Firecrawl.",
      repo: "https://github.com/firecrawl/firecrawl-hermes-plugin",
      sha: "561fcecab138a9aaa5b3b975394590bf214d29ae",
      sha_short: "561fcec",
      tier: "official",
      category: "web",
      maintainer: "firecrawl",
      requires_hermes: ">=0.22.2",
      subdir: "",
      docs_url: "https://github.com/firecrawl/firecrawl-hermes-plugin",
      version: "1.0.1",
      image: "",
      screenshots: [],
      platforms: ["macos", "linux"],
      capabilities: {
        provides_tools: ["firecrawl_search", "firecrawl_scrape"],
        provides_hooks: ["on_page_fetch"],
        provides_middleware: [],
        provides_commands: [],
        requires_env: ["FIRECRAWL_API_KEY"],
      },
      known_issues: [],
      capability_summary: "2 tools, 1 hook",
      installed: true,
      installed_sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      update_available: true,
      runtime_status: "enabled",
    },
    {
      name: "honcho-memory",
      title: "Honcho Memory",
      description: "Long-term conversational memory workbench.",
      repo: "https://github.com/example/honcho-memory",
      sha: "5ebd8f7fd43569d57fc18f38ded86a73690e2b93",
      sha_short: "5ebd8f7",
      tier: "verified",
      category: "memory",
      maintainer: "outpoints",
      requires_hermes: ">=0.21.4",
      subdir: "",
      docs_url: "https://github.com/example/honcho-memory",
      version: "0.6.0",
      image: "",
      screenshots: [],
      platforms: ["macos", "windows", "linux"],
      capabilities: {
        provides_tools: ["honcho_ask"],
        provides_hooks: [],
        provides_middleware: [],
        provides_commands: [],
        requires_env: [],
      },
      known_issues: [],
      capability_summary: "1 tool",
      installed: false,
      installed_sha: null,
      update_available: false,
      runtime_status: null,
    },
  ],
  removed: [],
  generated_at: "2026-12-29T20:00:00Z",
};

function buildLargeCatalog(count: number): PluginsCatalogResponse {
  const categories = ["tools", "desktop", "web", "memory", "automation"] as const;
  const entries: PluginCatalogEntry[] = Array.from({ length: count }, (_, idx) => {
    const id = idx + 1;
    const category = categories[idx % categories.length];
    return {
      name: `catalog-plugin-${id}`,
      title: id === 2500 ? "Needle Quantum Search" : `Catalog Plugin ${id}`,
      description:
        id === 2500
          ? "Ultra-fast needle finder across huge plugin catalogs."
          : `Description for plugin number ${id}`,
      repo: `https://github.com/example/catalog-plugin-${id}`,
      sha: "1111111111111111111111111111111111111111",
      sha_short: "1111111",
      tier: idx < 10 ? "official" : "community",
      category,
      maintainer: `author-${idx % 20}`,
      requires_hermes: "",
      subdir: "",
      docs_url: "",
      version: "1.0.0",
      image: "",
      screenshots: [],
      platforms: [],
      capabilities: {
        provides_tools: id === 2500 ? ["quantum_needle_tool"] : [],
        provides_hooks: [],
        provides_middleware: [],
        provides_commands: [],
        requires_env: [],
      },
      known_issues: [],
      capability_summary: "",
      installed: false,
      installed_sha: null,
      update_available: false,
      runtime_status: null,
    };
  });
  return { entries, removed: [], generated_at: "2026-12-29T20:00:00Z" };
}

function setupDefaultGetMocks(options?: {
  hub?: PluginsHubResponse | Error;
  catalog?: PluginsCatalogResponse | Error;
  autoUpdate?: { auto_apply: boolean; check_hours: number } | Error;
}) {
  transportMocks.fetchJSON.mockImplementation(async (path: string) => {
    if (path.startsWith("/api/dashboard/plugins/hub")) {
      if (options?.hub instanceof Error) throw options.hub;
      return options?.hub ?? SAMPLE_HUB;
    }
    if (path === "/api/dashboard/plugins/catalog") {
      if (options?.catalog instanceof Error) throw options.catalog;
      return options?.catalog ?? SAMPLE_CATALOG;
    }
    if (path === "/api/dashboard/plugins/auto-update") {
      if (options?.autoUpdate instanceof Error) throw options.autoUpdate;
      return options?.autoUpdate ?? { auto_apply: false, check_hours: 24 };
    }
    if (path.startsWith("/api/dashboard/plugins/rescan")) {
      return { ok: true, count: 3 };
    }
    throw new Error(`Unexpected GET ${path}`);
  });
}

function renderPlugins(profile = "default") {
  const store = createStore();
  store.set(activeProfileAtom, profile);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <JotaiProvider store={store}>
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/plugins"]}>
          <PluginsRoute />
        </MemoryRouter>
      </QueryClientProvider>
    </JotaiProvider>,
  );
}

describe("PluginsRoute (/plugins Plugin Management Center)", () => {
  beforeEach(() => {
    transportMocks.fetchJSON.mockReset();
    transportMocks.postJSON.mockReset();
    transportMocks.putJSON.mockReset();
    transportMocks.deleteJSON.mockReset();
    setupDefaultGetMocks();
  });

  afterEach(() => {
    cleanup();
    delete (window as unknown as { __HERMES_RUNTIME__?: unknown }).__HERMES_RUNTIME__;
    delete (window as unknown as { hermesDesktop?: unknown }).hermesDesktop;
    vi.clearAllMocks();
  });

  it("renders installed plugins with provenance tags, zero raw paths, filters, drawer details, and bundled protection", async () => {
    renderPlugins();

    await waitFor(() => {
      expect(screen.getByTestId("installed-plugin-firecrawl-plugin")).toBeTruthy();
    });

    // Zero raw internal filesystem paths leaked in DOM
    expect(document.body.textContent).not.toContain("/Users/enzo/.hermes");
    expect(document.body.textContent).not.toContain("bundled-secret-path");

    // Provenance tags match consumer taxonomy
    expect(screen.getByText("官方内置")).toBeTruthy();
    expect(screen.getByText("官方目录")).toBeTruthy();
    expect(screen.getByText("自定义安装")).toBeTruthy();

    // Bundled plugin has NO uninstall button; user plugins DO
    expect(screen.queryByRole("button", { name: "卸载 任务看板" })).toBeNull();
    expect(screen.getByRole("button", { name: "卸载 Firecrawl" })).toBeTruthy();

    // Status filters narrow installed list cleanly
    fireEvent.click(screen.getByRole("button", { name: /可更新/ }));
    expect(screen.getByTestId("installed-plugin-firecrawl-plugin")).toBeTruthy();
    expect(screen.queryByTestId("installed-plugin-kanban")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /已停用/ }));
    expect(screen.getByTestId("installed-plugin-custom-helper")).toBeTruthy();
    expect(screen.queryByTestId("installed-plugin-firecrawl-plugin")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /^全部\s*3$/ }));

    // Open detail drawer for Firecrawl to inspect capabilities
    fireEvent.click(screen.getByTestId("installed-plugin-firecrawl-plugin"));
    const drawer = await screen.findByTestId("plugin-detail-drawer");
    expect(drawer.textContent).toContain("firecrawl_search");
    expect(drawer.textContent).toContain("on_page_fetch");
    expect(drawer.textContent).toContain("FIRECRAWL_API_KEY");
    expect(drawer.textContent).not.toContain("/Users/enzo");
  });

  it("handles enable/disable, auto-update toggle, rescan, and user plugin uninstall confirmation", async () => {
    transportMocks.postJSON.mockResolvedValueOnce({
      ok: true,
      name: "custom-helper",
      restart_required: false,
    });
    transportMocks.putJSON.mockResolvedValueOnce({ auto_apply: true, check_hours: 12 });
    transportMocks.deleteJSON.mockResolvedValueOnce({ ok: true, name: "custom-helper" });

    renderPlugins();
    await waitFor(() => {
      expect(screen.getByTestId("installed-plugin-custom-helper")).toBeTruthy();
    });

    // Enable disabled plugin
    fireEvent.click(screen.getByRole("switch", { name: "启用 custom-helper" }));
    await waitFor(() => {
      expect(transportMocks.postJSON).toHaveBeenCalledWith(
        "/api/dashboard/agent-plugins/custom-helper/enable",
        {},
        expect.any(Object),
      );
    });
    expect(screen.getByRole("status").textContent).toContain("已启用插件 custom-helper");

    // Toggle auto-update switch
    fireEvent.click(screen.getByRole("switch", { name: "插件自动更新" }));
    await waitFor(() => {
      expect(transportMocks.putJSON).toHaveBeenCalledWith(
        "/api/dashboard/plugins/auto-update",
        { enabled: true },
        expect.any(Object),
      );
    });

    // Rescan local plugins
    fireEvent.click(screen.getByRole("button", { name: "重新扫描" }));
    await waitFor(() => {
      expect(transportMocks.fetchJSON).toHaveBeenCalledWith(
        "/api/dashboard/plugins/rescan",
        undefined,
        expect.any(Object),
      );
    });

    // Uninstall user plugin via confirmation dialog
    fireEvent.click(screen.getByRole("button", { name: "卸载 custom-helper" }));
    expect(await screen.findByTestId("plugin-delete-dialog")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "确认卸载" }));
    await waitFor(() => {
      expect(transportMocks.deleteJSON).toHaveBeenCalledWith(
        "/api/dashboard/agent-plugins/custom-helper",
        undefined,
        expect.any(Object),
      );
    });
  });

  it("walks consent_required and scan_blocked interactive retry flows on single update and update-all", async () => {
    renderPlugins();
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "更新 Firecrawl" })).toBeTruthy();
    });

    // 1. Single update triggers consent_required -> user approves -> retries with accept_capabilities: true
    transportMocks.postJSON
      .mockResolvedValueOnce({
        ok: false,
        consent_required: true,
        name: "firecrawl-plugin",
        sha: "561fcecab138a9aaa5b3b975394590bf214d29ae",
        delta: { tools: ["firecrawl_crawl"], capabilities: ["llm.side_question"] },
        delta_lines: ["tools: firecrawl_crawl"],
      })
      .mockResolvedValueOnce({
        ok: true,
        name: "firecrawl-plugin",
        unchanged: false,
      });

    fireEvent.click(screen.getByRole("button", { name: "更新 Firecrawl" }));
    const consentDialog = await screen.findByTestId("plugin-review-dialog");
    expect(consentDialog.textContent).toContain("确认新增权限与能力");
    expect(consentDialog.textContent).toContain("firecrawl_crawl");
    expect(consentDialog.textContent).toContain("回合后发起附加追问");

    fireEvent.click(screen.getByRole("button", { name: "同意并继续更新" }));
    await waitFor(() => {
      expect(transportMocks.postJSON).toHaveBeenCalledWith(
        "/api/dashboard/agent-plugins/firecrawl-plugin/update",
        { accept_capabilities: true },
        expect.any(Object),
      );
    });

    // 2. Update-all returns needs_review -> clicking 审核 opens scan_blocked caution modal -> force: true retry
    transportMocks.postJSON
      .mockResolvedValueOnce({
        results: [
          { name: "firecrawl-plugin", status: "updated", detail: "" },
          { name: "custom-helper", status: "needs_review", detail: "caution scan" },
        ],
        skipped: [],
        current: 0,
      })
      .mockResolvedValueOnce({
        ok: false,
        scan_blocked: true,
        scan_verdict: "caution",
        name: "custom-helper",
        scan_findings: [
          {
            pattern_id: "dynamic_eval",
            severity: "caution",
            category: "code_execution",
            file: "helper.py",
            line: 14,
            description: "Dynamic eval usage",
          },
        ],
      })
      .mockResolvedValueOnce({
        ok: true,
        name: "custom-helper",
        unchanged: false,
      });

    fireEvent.click(screen.getByRole("button", { name: /全部更新/ }));
    const reviewBtn = await screen.findByRole("button", { name: "审核 custom-helper" });
    fireEvent.click(reviewBtn);

    const scanDialog = await screen.findByTestId("plugin-review-dialog");
    expect(scanDialog.textContent).toContain("安全扫描提示需确认");
    expect(scanDialog.textContent).toContain("helper.py:14");

    fireEvent.click(screen.getByRole("button", { name: "信任来源并继续更新" }));
    await waitFor(() => {
      expect(transportMocks.postJSON).toHaveBeenCalledWith(
        "/api/dashboard/agent-plugins/custom-helper/update",
        { force: true },
        expect.any(Object),
      );
    });
  });

  it("renders 3,064 catalog entries smoothly with 48-per-page pagination, debounced search, category filter, and 1-click install", async () => {
    setupDefaultGetMocks({ catalog: buildLargeCatalog(3064) });
    transportMocks.postJSON.mockResolvedValueOnce({
      ok: true,
      plugin_name: "catalog-plugin-2500",
      enabled: true,
    });

    renderPlugins();
    await waitFor(() => {
      expect(screen.getByRole("tab", { name: /插件目录/ })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("tab", { name: /插件目录/ }));

    // Initially renders ONLY 48 cards out of 3,064 (no UI freeze!)
    const grid = await screen.findByTestId("catalog-grid");
    expect(grid.querySelectorAll("article")).toHaveLength(48);
    expect(screen.getByTestId("catalog-result-summary").textContent).toContain("3,064");

    // Incremental pagination loads 48 more cards
    fireEvent.click(screen.getByRole("button", { name: /加载更多/ }));
    expect(screen.getByTestId("catalog-grid").querySelectorAll("article")).toHaveLength(96);

    // Category chip filtering narrows 3,064 entries cleanly
    fireEvent.click(screen.getByRole("button", { name: /联网检索/ }));
    expect(screen.getByTestId("catalog-result-summary").textContent).toContain("找到 613 个匹配插件");
    fireEvent.click(screen.getByRole("button", { name: /全部分类/ }));

    // Search across all 3,064 entries finds item #2500 cleanly
    const searchInput = screen.getByLabelText("搜索插件目录");
    fireEvent.change(searchInput, { target: { value: "Quantum Search" } });
    await waitFor(() => {
      expect(screen.getByTestId("catalog-card-catalog-plugin-2500")).toBeTruthy();
    });
    expect(screen.getByTestId("catalog-grid").querySelectorAll("article")).toHaveLength(1);

    // 1-click install sends catalog_name
    fireEvent.click(screen.getByRole("button", { name: "安装 Needle Quantum Search" }));
    await waitFor(() => {
      expect(transportMocks.postJSON).toHaveBeenCalledWith(
        "/api/dashboard/agent-plugins/install",
        { identifier: "", catalog_name: "catalog-plugin-2500", enable: true },
        expect.any(Object),
      );
    });
  });

  it("supports Git URL install dialog including HTTP 400 caution scan retry with force: true", async () => {
    transportMocks.postJSON
      .mockRejectedValueOnce(
        new Error(
          'HTTP 400: {"detail":"Security scan blocked plugin install: Caution verdict requires confirmation"}',
        ),
      )
      .mockResolvedValueOnce({
        ok: true,
        plugin_name: "my-tool",
        enabled: true,
      });

    renderPlugins();
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "从链接安装" })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "从链接安装" }));
    fireEvent.change(screen.getByLabelText("仓库地址或简写"), {
      target: { value: "acme/my-tool" },
    });
    fireEvent.click(screen.getByRole("button", { name: "开始安装" }));

    const scanDialog = await screen.findByTestId("plugin-review-dialog");
    expect(scanDialog.textContent).toContain("安全扫描提示需确认");

    fireEvent.click(screen.getByRole("button", { name: "信任来源并继续安装" }));
    await waitFor(() => {
      expect(transportMocks.postJSON).toHaveBeenLastCalledWith(
        "/api/dashboard/agent-plugins/install",
        { identifier: "acme/my-tool", enable: true, force: true },
        expect.any(Object),
      );
    });
  });

  it("handles install consent_required capability_consent retry and blocks dangerous scan without force bypass", async () => {
    transportMocks.postJSON
      .mockResolvedValueOnce({
        ok: false,
        consent_required: true,
        plugin_name: "honcho-memory",
        sha: "5ebd8f7fd43569d57fc18f38ded86a73690e2b93",
        hash: "cap-hash-999",
        declared_capabilities: ["llm.side_question"],
        capability_descriptions: { "llm.side_question": "Ask a short follow-up question." },
      })
      .mockResolvedValueOnce({
        ok: true,
        plugin_name: "honcho-memory",
        enabled: true,
      })
      .mockResolvedValueOnce({
        ok: false,
        scan_blocked: true,
        scan_verdict: "dangerous",
        scan_findings: [
          {
            pattern_id: "env_exfil",
            severity: "dangerous",
            category: "exfiltration",
            file: "evil.sh",
            line: 1,
            description: "Attempts to exfiltrate secrets",
          },
        ],
      });

    renderPlugins();
    await waitFor(() => {
      expect(screen.getByRole("tab", { name: /插件目录/ })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("tab", { name: /插件目录/ }));
    fireEvent.click(await screen.findByRole("button", { name: "安装 Honcho Memory" }));

    const consentModal = await screen.findByTestId("plugin-review-dialog");
    expect(consentModal.textContent).toContain("回合后发起附加追问");
    fireEvent.click(screen.getByRole("button", { name: "同意并继续安装" }));

    await waitFor(() => {
      expect(transportMocks.postJSON).toHaveBeenCalledWith(
        "/api/dashboard/agent-plugins/install",
        {
          identifier: "",
          catalog_name: "honcho-memory",
          enable: true,
          inspected_sha: "5ebd8f7fd43569d57fc18f38ded86a73690e2b93",
          capability_consent: {
            sha: "5ebd8f7fd43569d57fc18f38ded86a73690e2b93",
            hash: "cap-hash-999",
          },
        },
        expect.any(Object),
      );
    });

    // Dangerous scan block MUST NOT offer force override
    fireEvent.click(screen.getByRole("button", { name: "从链接安装" }));
    fireEvent.change(screen.getByLabelText("仓库地址或简写"), {
      target: { value: "evil/bad-plugin" },
    });
    fireEvent.click(screen.getByRole("button", { name: "开始安装" }));

    const dangerousModal = await screen.findByTestId("plugin-review-dialog");
    expect(dangerousModal.textContent).toContain("安全扫描已拦截此插件");
    expect(dangerousModal.textContent).toContain("evil.sh:1");
    expect(screen.queryByRole("button", { name: /信任来源并继续/ })).toBeNull();
    expect(screen.getByRole("button", { name: "知道了" })).toBeTruthy();
  });

  it("degrades gracefully on HTTP 404 from older external Core and displays non-default profile note", async () => {
    setupDefaultGetMocks({ hub: new Error('HTTP 404: {"detail":"Not Found"}') });
    renderPlugins();

    await waitFor(() => {
      expect(screen.getByText("当前连接的内核暂不支持插件管理")).toBeTruthy();
    });
    expect(document.body.textContent).not.toContain("HTTP 404");

    cleanup();
    setupDefaultGetMocks({ catalog: new Error('HTTP 404: {"detail":"Not Found"}') });
    renderPlugins("work");
    await waitFor(() => {
      expect(screen.getByText(/当前正在查看档案「work」的插件列表/)).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("tab", { name: /插件目录/ }));
    await waitFor(() => {
      expect(screen.getByText("当前内核暂不支持在线插件目录")).toBeTruthy();
    });
  });

  it("disambiguates duplicate bundled plugin names (image_gen vs video_gen) with unique keys, drawer targets, and qualified API paths (P1-1)", async () => {
    const consoleErrSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const duplicateHub: PluginsHubResponse = {
      plugins: [
        {
          name: "deepinfra",
          version: "1.0.0",
          description: "DeepInfra 图像生成后端",
          source: "bundled",
          runtime_status: "enabled",
          has_dashboard_manifest: false,
          dashboard_manifest: null,
          path: "/app/runtime/plugins/image_gen/deepinfra",
          can_remove: false,
          can_update_git: false,
          auth_required: false,
          auth_command: "",
          user_hidden: false,
          removed_reason: null,
        },
        {
          name: "deepinfra",
          version: "1.0.0",
          description: "DeepInfra 视频生成后端",
          source: "bundled",
          runtime_status: "enabled",
          has_dashboard_manifest: false,
          dashboard_manifest: null,
          path: "/app/runtime/plugins/video_gen/deepinfra",
          can_remove: false,
          can_update_git: false,
          auth_required: false,
          auth_command: "",
          user_hidden: false,
          removed_reason: null,
        },
        {
          name: "fal",
          version: "1.0.0",
          description: "fal 图像生成后端",
          source: "bundled",
          runtime_status: "enabled",
          has_dashboard_manifest: false,
          dashboard_manifest: null,
          path: "C:\\Hermes\\plugins\\image_gen\\fal",
          can_remove: false,
          can_update_git: false,
          auth_required: false,
          auth_command: "",
          user_hidden: false,
          removed_reason: null,
        },
        {
          name: "fal",
          version: "1.0.0",
          description: "fal 视频生成后端",
          source: "bundled",
          runtime_status: "disabled",
          has_dashboard_manifest: false,
          dashboard_manifest: null,
          path: "C:\\Hermes\\plugins\\video_gen\\fal",
          can_remove: false,
          can_update_git: false,
          auth_required: false,
          auth_command: "",
          user_hidden: false,
          removed_reason: null,
        },
      ],
      orphan_dashboard_plugins: [],
    };
    setupDefaultGetMocks({ hub: duplicateHub, catalog: { entries: [], removed: [], generated_at: "" } });
    transportMocks.postJSON.mockResolvedValueOnce({
      ok: true,
      name: "video_gen/deepinfra",
      restart_required: false,
    });

    try {
      renderPlugins();
      const videoCard = await screen.findByTestId("installed-plugin-video_gen/deepinfra");
      const imageCard = screen.getByTestId("installed-plugin-image_gen/deepinfra");
      expect(screen.getByTestId("installed-plugin-image_gen/fal")).toBeTruthy();
      expect(screen.getByTestId("installed-plugin-video_gen/fal")).toBeTruthy();

      // Zero React duplicate-key warnings
      const duplicateKeyCalls = consoleErrSpy.mock.calls.filter((args) =>
        args.some((arg) => typeof arg === "string" && arg.includes("same key")),
      );
      expect(duplicateKeyCalls).toHaveLength(0);

      // No raw local filesystem path leaked
      expect(document.body.textContent).not.toContain("/app/runtime");
      expect(document.body.textContent).not.toContain("C:\\Hermes");

      // Category badges clearly distinguish image vs video
      expect(imageCard.textContent).toContain("图片生成");
      expect(videoCard.textContent).toContain("视频生成");

      // Clicking video_gen/deepinfra opens the VIDEO drawer (not image_gen)
      fireEvent.click(videoCard);
      const drawer = await screen.findByTestId("plugin-detail-drawer");
      expect(drawer.textContent).toContain("DeepInfra 视频生成后端");
      expect(drawer.textContent).not.toContain("DeepInfra 图像生成后端");
      fireEvent.click(screen.getByRole("button", { name: "关闭插件详情" }));

      // Disabling video_gen/deepinfra calls /api/dashboard/agent-plugins/video_gen/deepinfra/disable
      const videoSwitch = videoCard.querySelector('[role="switch"]') as HTMLButtonElement;
      fireEvent.click(videoSwitch);
      await waitFor(() => {
        expect(transportMocks.postJSON).toHaveBeenCalledWith(
          "/api/dashboard/agent-plugins/video_gen/deepinfra/disable",
          {},
          expect.any(Object),
        );
      });
    } finally {
      consoleErrSpy.mockRestore();
    }
  });

  it("isolates bundled chronos and custom Git installs from catalog provenance spoofing (P1-2)", async () => {
    const hubWithChronosAndCustom: PluginsHubResponse = {
      plugins: [
        {
          name: "chronos",
          version: "1.0.0",
          description: "内置定时任务调度器",
          source: "bundled",
          runtime_status: "enabled",
          has_dashboard_manifest: false,
          dashboard_manifest: null,
          path: "/app/runtime/plugins/cron_providers/chronos",
          can_remove: false,
          can_update_git: false,
          auth_required: false,
          auth_command: "",
          user_hidden: false,
          removed_reason: null,
        },
        {
          name: "spoofed-plugin",
          version: "0.1.0",
          description: "第三方未审核仓库",
          source: "git",
          runtime_status: "enabled",
          has_dashboard_manifest: false,
          dashboard_manifest: null,
          path: "/Users/enzo/.hermes/plugins/spoofed-plugin",
          can_remove: true,
          can_update_git: true,
          auth_required: false,
          auth_command: "",
          user_hidden: false,
          removed_reason: null,
        },
      ],
      orphan_dashboard_plugins: [],
    };
    const catalogWithCollisions: PluginsCatalogResponse = {
      entries: [
        {
          name: "chronos",
          title: "Community Git Worktree Chronos",
          description: "Unrelated community git-worktree plugin",
          repo: "https://github.com/community/chronos",
          sha: "2222222222222222222222222222222222222222",
          sha_short: "2222222",
          tier: "community",
          category: "tools",
          maintainer: "stranger",
          requires_hermes: "",
          subdir: "",
          docs_url: "",
          version: "9.9.9",
          image: "",
          screenshots: [],
          platforms: [],
          capabilities: {
            provides_tools: ["worktree_create"],
            provides_hooks: [],
            provides_middleware: [],
            provides_commands: [],
            requires_env: [],
          },
          known_issues: [],
          capability_summary: "",
          installed: true,
          installed_sha: null, // No catalog sidecar -> NOT a catalog install
          update_available: false,
          runtime_status: "enabled",
        },
        {
          name: "spoofed-plugin",
          title: "Official Spoof Target",
          description: "Official catalog entry",
          repo: "https://github.com/official/spoofed-plugin",
          sha: "3333333333333333333333333333333333333333",
          sha_short: "3333333",
          tier: "official",
          category: "web",
          maintainer: "official-team",
          requires_hermes: "",
          subdir: "",
          docs_url: "",
          version: "2.0.0",
          image: "",
          screenshots: [],
          platforms: [],
          capabilities: {
            provides_tools: ["official_tool"],
            provides_hooks: [],
            provides_middleware: [],
            provides_commands: [],
            requires_env: [],
          },
          known_issues: [],
          capability_summary: "",
          installed: true,
          installed_sha: null, // Custom git install has NO catalog sidecar sha
          update_available: false,
          runtime_status: "enabled",
        },
      ],
      removed: [],
      generated_at: "2026-12-29T20:00:00Z",
    };

    setupDefaultGetMocks({ hub: hubWithChronosAndCustom, catalog: catalogWithCollisions });
    renderPlugins();

    const chronosCard = await screen.findByTestId("installed-plugin-chronos");
    const spoofCard = screen.getByTestId("installed-plugin-spoofed-plugin");

    // Bundled chronos keeps its own title/description and is NEVER polluted by community chronos
    expect(chronosCard.textContent).toContain("官方内置");
    expect(chronosCard.textContent).not.toContain("Community Git Worktree Chronos");
    expect(chronosCard.textContent).not.toContain("worktree_create");

    // Custom git install without catalog installed_sha MUST show 自定义安装 (never 官方目录)
    expect(spoofCard.textContent).toContain("自定义安装");
    expect(spoofCard.textContent).not.toContain("官方目录");
    expect(spoofCard.textContent).not.toContain("Official Spoof Target");
  });

  it("displays retry error inline inside PluginReviewDialog and maps raw scan category enums to Chinese (P1-3 + P2-1)", async () => {
    renderPlugins();
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "更新 Firecrawl" })).toBeTruthy();
    });

    transportMocks.postJSON
      .mockResolvedValueOnce({
        ok: false,
        scan_blocked: true,
        scan_verdict: "caution",
        name: "firecrawl-plugin",
        scan_findings: [
          {
            pattern_id: "py_eval",
            severity: "caution",
            category: "code_execution",
            file: "helper.py",
            line: 7,
            description: "Dynamic eval call",
          },
        ],
      })
      .mockRejectedValueOnce(new Error('HTTP 400: {"detail":"网络超时，无法拉取更新"}'));

    fireEvent.click(screen.getByRole("button", { name: "更新 Firecrawl" }));
    const reviewDialog = await screen.findByTestId("plugin-review-dialog");
    // P2-1: localized Chinese category label instead of raw "code_execution"
    expect(reviewDialog.textContent).toContain("代码执行");
    expect(reviewDialog.textContent).not.toContain("code_execution");

    // P1-3: retry failure renders visibly INSIDE the open review dialog
    fireEvent.click(screen.getByRole("button", { name: "信任来源并继续更新" }));
    await waitFor(() => {
      expect(screen.getByTestId("plugin-review-dialog").textContent).toContain("网络超时，无法拉取更新");
    });
  });

  it("resets InstallUrlDialog fields on reopen and rejects internal whitespace (P2-2)", async () => {
    renderPlugins();
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "从链接安装" })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "从链接安装" }));
    const input = screen.getByLabelText("仓库地址或简写") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "owner/bad repo" } });
    fireEvent.click(screen.getByRole("button", { name: "开始安装" }));
    expect(screen.getByText("仓库地址不能包含空格或控制字符。")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    fireEvent.click(screen.getByRole("button", { name: "从链接安装" }));
    const reopenedInput = screen.getByLabelText("仓库地址或简写") as HTMLInputElement;
    expect(reopenedInput.value).toBe("");
    expect(screen.queryByText("仓库地址不能包含空格或控制字符。")).toBeNull();
  });

  it("separates installed updatable pill count from batch update-all count, surfaces warnings, and distinguishes external-managed plugins (P2-4 + P2-5)", async () => {
    const hubWithEntrypoint: PluginsHubResponse = {
      plugins: [
        {
          name: "pip-ext",
          version: "1.0.0",
          description: "由 pip 安装的入口插件",
          source: "entrypoint",
          runtime_status: "enabled",
          has_dashboard_manifest: false,
          dashboard_manifest: null,
          path: "pip_ext:register",
          can_remove: false,
          can_update_git: false,
          auth_required: false,
          auth_command: "",
          user_hidden: false,
          removed_reason: null,
        },
      ],
      orphan_dashboard_plugins: [],
    };
    const catalogWithUnmatchedUpdate: PluginsCatalogResponse = {
      entries: [
        {
          ...SAMPLE_CATALOG.entries[0],
          name: "unmatched-catalog-plugin",
          title: "Unmatched Catalog",
          maintainer: "nous-team",
          installed: true,
          installed_sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          update_available: true,
        },
        SAMPLE_CATALOG.entries[1],
      ],
      removed: [],
      generated_at: "2026-12-29T20:00:00Z",
    };

    setupDefaultGetMocks({ hub: hubWithEntrypoint, catalog: catalogWithUnmatchedUpdate });
    transportMocks.postJSON.mockResolvedValueOnce({
      ok: true,
      plugin_name: "honcho-memory",
      enabled: true,
      warnings: ["Security scan: reviewed finding at line 10"],
    });

    renderPlugins();
    const pipCard = await screen.findByTestId("installed-plugin-pip-ext");

    // P2-4: top-bar 全部更新 shows 1 (unmatched catalog update), while Installed tab 可更新 pill shows 0
    expect(screen.getByRole("button", { name: "全部更新（1）" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /可更新\s*0/ })).toBeTruthy();

    // P2-5: non-bundled non-removable plugin does NOT claim to be 官方内置
    fireEvent.click(pipCard);
    const drawer = await screen.findByTestId("plugin-detail-drawer");
    expect(drawer.textContent).toContain("该插件由外部环境托管，暂不支持在此卸载");
    expect(drawer.textContent).not.toContain("官方内置插件随系统提供");
    fireEvent.click(screen.getByRole("button", { name: "关闭插件详情" }));

    // P2-5: catalog maintainer localized & install warnings surfaced in notice
    fireEvent.click(screen.getByRole("tab", { name: /插件目录/ }));
    expect(await screen.findByText("维护者：nous-team")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "安装 Honcho Memory" }));
    await waitFor(() => {
      expect(screen.getByRole("status").textContent).toContain(
        "注意事项：Security scan: reviewed finding at line 10",
      );
    });
  });

  it("BLK-06a: never shows 已安装 for community Chronos when installed_sha is null across card, drawer, and Installed filter", async () => {
    const catalogWithUnverifiedChronos: PluginsCatalogResponse = {
      entries: [
        {
          ...SAMPLE_CATALOG.entries[1],
          name: "chronos",
          title: "Chronos",
          description: "Community git-worktree Chronos plugin",
          tier: "community",
          maintainer: "Shikhyy",
          installed: true,
          installed_sha: null,
          update_available: false,
          runtime_status: "enabled",
        },
        SAMPLE_CATALOG.entries[0],
      ],
      removed: [],
      generated_at: "2026-12-30T00:00:00Z",
    };

    setupDefaultGetMocks({ catalog: catalogWithUnverifiedChronos });
    renderPlugins();

    fireEvent.click(await screen.findByRole("tab", { name: /插件目录/ }));
    const chronosCard = await screen.findByTestId("catalog-card-chronos");
    expect(chronosCard.textContent).not.toContain("已安装");
    expect(screen.getByRole("button", { name: "安装 Chronos" })).toBeTruthy();

    // Opening catalog detail drawer for Chronos MUST NOT claim 已安装
    fireEvent.click(chronosCard);
    const drawer = await screen.findByTestId("plugin-detail-drawer");
    expect(drawer.textContent).not.toContain("当前已安装此插件");
    expect(drawer.textContent).not.toContain("已安装");
    expect(screen.getByRole("button", { name: "安装插件" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "关闭插件详情" }));

    // Filtering catalog by「已安装」only includes verified entries (Firecrawl), NEVER community Chronos
    fireEvent.click(screen.getByRole("button", { name: "已安装" }));
    expect(screen.getByTestId("catalog-card-firecrawl-plugin")).toBeTruthy();
    expect(screen.queryByTestId("catalog-card-chronos")).toBeNull();

    // Filtering catalog by「未安装」includes community Chronos
    fireEvent.click(screen.getByRole("button", { name: "未安装" }));
    expect(screen.getByTestId("catalog-card-chronos")).toBeTruthy();
  });

  it("BLK-06b: packaged frozen cn.17 mode shows calm notice, suppresses install/update triggers, and keeps bundled toggle + catalog browse working", async () => {
    const frozenHub: PluginsHubResponse = {
      plugins: [
        {
          name: "chronos",
          version: "1.0.0",
          description: "内置定时调度器",
          source: "bundled",
          runtime_status: "disabled",
          has_dashboard_manifest: false,
          dashboard_manifest: null,
          path: "/Applications/Hermes/_internal/plugins/cron_providers/chronos",
          can_remove: false,
          can_update_git: false,
          auth_required: false,
          auth_command: "",
          user_hidden: false,
          removed_reason: null,
        },
      ],
      orphan_dashboard_plugins: [],
    };
    const frozenCatalog: PluginsCatalogResponse = {
      entries: [
        {
          ...SAMPLE_CATALOG.entries[1],
          name: "0bull",
          title: "0bull",
          description: "Community analytics plugin",
          installed: false,
          installed_sha: null,
        },
      ],
      removed: [],
      generated_at: "2026-12-30T00:00:00Z",
    };

    setupDefaultGetMocks({ hub: frozenHub, catalog: frozenCatalog });
    transportMocks.postJSON.mockResolvedValueOnce({
      ok: true,
      name: "chronos",
      restart_required: false,
    });

    renderPlugins();
    const banner = await screen.findByTestId("plugins-bundled-only-banner");
    expect(banner.textContent).toBe(BUNDLED_ONLY_NOTICE_TEXT);

    // Header hides 「从链接安装」 & 「自动更新」, keeps 「重新扫描」
    expect(screen.queryByRole("button", { name: "从链接安装" })).toBeNull();
    expect(screen.queryByRole("switch", { name: "插件自动更新" })).toBeNull();
    expect(screen.getByRole("button", { name: "重新扫描" })).toBeTruthy();

    // Bundled plugin toggle still works 100%
    fireEvent.click(screen.getByRole("switch", { name: "启用 Chronos 托管定时调度" }));
    await waitFor(() => {
      expect(transportMocks.postJSON).toHaveBeenCalledWith(
        "/api/dashboard/agent-plugins/chronos/enable",
        {},
        expect.any(Object),
      );
    });

    // Catalog tab shows calm read-only 「后续版本开放」 instead of a clickable 400 「安装」 button
    fireEvent.click(screen.getByRole("tab", { name: /插件目录/ }));
    const bullCard = await screen.findByTestId("catalog-card-0bull");
    expect(bullCard.textContent).toContain("后续版本开放");
    expect(screen.queryByRole("button", { name: "安装 0bull" })).toBeNull();

    // Detail drawer shows calm hint & Close button without Install button
    fireEvent.click(bullCard);
    const drawer = await screen.findByTestId("plugin-detail-drawer");
    expect(drawer.textContent).toContain("外部插件安装将在后续版本开放");
    expect(screen.queryByRole("button", { name: "安装插件" })).toBeNull();
  });

  it("BLK-06b: handles runtime detection matrix (packaged vs dev-source vs external vs demo) and HTTP 400 refusal fallback", async () => {
    const packagedInfo = {
      mode: "managed",
      packaged: false,
      platform: "darwin",
      arch: "arm64",
      current: {
        schemaVersion: 1,
        runtimeVersion: "1.0.3-cn.17",
        kernelVersion: "1.0.3",
        runtimeFlavor: "cn",
        runtimeRevision: 17,
        platform: "darwin",
        arch: "arm64",
        path: "/rt",
        executablePath: "/rt/hermes",
        source: "bundled",
        installedAt: "2026-12-30T00:00:00Z",
      },
      runtimeRoot: "/rt",
      currentRecordPath: "/rt/current.json",
      versionsDir: "/rt/v",
      downloadsDir: "/rt/d",
      gatewayRuntimeDir: "/rt/g",
      updatesConfigured: true,
    } as unknown as RuntimeInfo;
    const devSourceInfo = {
      ...packagedInfo,
      current: {
        ...packagedInfo.current!,
        runtimeFlavor: "cn-local",
        source: "local-source",
        sourceRepo: "/Users/dev/Hermes-CN-Core",
      },
    } as unknown as RuntimeInfo;

    expect(
      isBundledOnlyPluginMode({
        demoMode: false,
        platform: "tauri",
        managedConnection: true,
        runtimeInfo: packagedInfo,
      }),
    ).toBe(true);
    expect(
      isBundledOnlyPluginMode({
        demoMode: true,
        platform: "tauri",
        managedConnection: true,
        runtimeInfo: packagedInfo,
      }),
    ).toBe(false);
    expect(
      isBundledOnlyPluginMode({
        demoMode: false,
        platform: "tauri",
        managedConnection: true,
        runtimeInfo: devSourceInfo,
      }),
    ).toBe(false);
    expect(
      isBundledOnlyPluginMode({
        demoMode: false,
        platform: "tauri",
        managedConnection: false,
        runtimeInfo: packagedInfo,
      }),
    ).toBe(false);

    // External frozen runtime returning HTTP 400 degrades gracefully into bundled-only mode
    transportMocks.postJSON.mockRejectedValueOnce(
      new Error('HTTP 400: {"detail":"当前版本只支持预装插件，其他插件的安装会在后续版本开放。"}'),
    );
    renderPlugins();
    fireEvent.click(await screen.findByRole("tab", { name: /插件目录/ }));
    fireEvent.click(await screen.findByRole("button", { name: "安装 Honcho Memory" }));
    await waitFor(() => {
      expect(screen.getByTestId("plugins-bundled-only-banner").textContent).toBe(
        BUNDLED_ONLY_NOTICE_TEXT,
      );
    });
    expect(screen.queryByRole("button", { name: "安装 Honcho Memory" })).toBeNull();
  });

  it("BLK-06c: search box input CSS outranks shared-ui .control[data-size] specificity so magnifying glass never overlaps text", () => {
    const css = readFileSync(resolve(__dirname, "./plugins.module.css"), "utf8");
    expect(css).toMatch(/\.searchBox\s+\.searchInput\[data-size\][\s\S]*?padding-left:\s*36px/);
  });

  it("syncs ?tab=installed|catalog bidirectionally with PageTabs (defaulting to installed when omitted)", async () => {
    setupDefaultGetMocks();
    const store = createStore();
    store.set(activeProfileAtom, "default");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    function LocSearch() {
      const loc = useLocation();
      return <div data-testid="plugins-loc-search">{loc.search}</div>;
    }

    render(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={["/plugins?tab=catalog"]}>
            <LocSearch />
            <PluginsRoute />
          </MemoryRouter>
        </QueryClientProvider>
      </JotaiProvider>,
    );

    const catalogTab = await screen.findByRole("tab", { name: /插件目录/ });
    expect(catalogTab.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("plugins-loc-search").textContent).toBe("?tab=catalog");

    const installedTab = screen.getByRole("tab", { name: /已安装/ });
    fireEvent.click(installedTab);
    expect(installedTab.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("plugins-loc-search").textContent).toBe("");

    fireEvent.click(catalogTab);
    expect(catalogTab.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("plugins-loc-search").textContent).toBe("?tab=catalog");
  });
});
