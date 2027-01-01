// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  ActiveProfileResponse,
  AnalyticsResponse,
  ArtifactContentResponse,
  ArtifactDetail,
  ArtifactListResponse,
  ArtifactVersionsResponse,
  CommandsCatalogResult,
  ContextBreakdownResult,
  ContextInventoryResult,
  CronCoreRunsResponse,
  CronDeliveryTargetsResponse,
  CronJobsResponse,
  EnvVarsResponse,
  GroupsCapabilitiesResult,
  GroupsListResult,
  GroupsLogResult,
  GroupsSendResult,
  GroupsStateResult,
  McpServersFullResponse,
  McpTestResult,
  MemoryPendingResponse,
  MemoryProvidersResponse,
  MessagingPlatformsResponse,
  MessagesResponse,
  MoaConfigResponse,
  ModelInfo,
  ModelOptionsResult,
  PluginAutoUpdateState,
  PluginsCatalogResponse,
  PluginsHubResponse,
  PluginsRescanResponse,
  ProfileSoulResponse,
  ProfilesListResponse,
  SessionCreateResult,
  SessionDetail,
  SessionResumeResult,
  SessionUsageResult,
  SessionsResponse,
  SkillContentResponse,
  SkillsResponse,
  StatusResponse,
  ToolsetConfig,
  ToolsetsResponse,
} from "@hermes/protocol";
import { DemoGatewayClient } from "@/demo/gateway-client";
import { DemoKanbanEventBus } from "@/demo/kanban-events";
import { createDemoTransportHooks } from "@/demo/rest-router";
import { DemoStore } from "@/demo/store";
import { DEMO_LAUNCH_COVER_DATA_URL, DEMO_REF_POSTER_DATA_URL } from "@/demo/fixtures/media";
import { chatAgentOf } from "@/lib/bots/bot-chat";
import { BOT_CHAT_TITLE, parseRoster, toAgents } from "@/lib/bots/roster";
import { buildCapabilities } from "@/lib/capability-overview";
import { toMemoryProvidersState } from "@/hooks/use-memory";
import { memoryProvidersForKernel } from "@/lib/memory-provider-support";
import { safeImageSrc } from "@/lib/message-images";

describe("Demo fixtures @hermes/protocol contracts & 4 real-world scenarios", () => {
  function setupSandbox() {
    const store = new DemoStore();
    const kanbanBus = new DemoKanbanEventBus();
    const transport = createDemoTransportHooks(store, kanbanBus);
    const gateway = new DemoGatewayClient(store);
    return { store, kanbanBus, transport, gateway };
  }

  it("validates all REST responses against official @hermes/protocol Zod schemas", async () => {
    const { transport } = setupSandbox();

    const status = StatusResponse.parse(await transport.fetchJSON("/api/status"));
    expect(status.gateway_running).toBe(true);

    const sessions = SessionsResponse.parse(await transport.fetchJSON("/api/sessions"));
    expect(sessions.sessions.length).toBeGreaterThanOrEqual(4);

    for (const s of sessions.sessions) {
      SessionDetail.parse(await transport.fetchJSON(`/api/sessions/${encodeURIComponent(s.id)}`));
      const msgs = MessagesResponse.parse(
        await transport.fetchJSON(`/api/sessions/${encodeURIComponent(s.id)}/messages`),
      );
      expect((msgs.ui_messages ?? []).length).toBeGreaterThan(0);
    }

    const artifacts = ArtifactListResponse.parse(await transport.fetchJSON("/api/artifacts"));
    expect(artifacts.items.length).toBeGreaterThanOrEqual(7);
    for (const a of artifacts.items) {
      const detail = ArtifactDetail.parse(
        await transport.fetchJSON(`/api/artifacts/${encodeURIComponent(a.slug)}`),
      );
      ArtifactVersionsResponse.parse(
        await transport.fetchJSON(`/api/artifacts/${encodeURIComponent(a.slug)}/versions`),
      );
      const entry = detail.current_files[0]?.path ?? detail.entry_file;
      ArtifactContentResponse.parse(
        await transport.fetchJSON(
          `/api/artifacts/${encodeURIComponent(a.slug)}/versions/${detail.current_version}/content?path=${encodeURIComponent(entry)}`,
        ),
      );
    }

    ModelInfo.parse(await transport.fetchJSON("/api/model/info"));
    MoaConfigResponse.parse(await transport.fetchJSON("/api/model/moa"));
    EnvVarsResponse.parse(await transport.fetchJSON("/api/env"));
    const toolsets = ToolsetsResponse.parse(await transport.fetchJSON("/api/tools/toolsets"));
    expect(toolsets.length).toBeGreaterThan(0);
    const webCfg = ToolsetConfig.parse(await transport.fetchJSON("/api/tools/toolsets/web/config"));
    const browserCfg = ToolsetConfig.parse(await transport.fetchJSON("/api/tools/toolsets/browser/config"));

    const skills = SkillsResponse.parse(await transport.fetchJSON("/api/skills"));
    expect(skills.length).toBeGreaterThanOrEqual(6);
    SkillContentResponse.parse(
      await transport.fetchJSON(`/api/skills/content?name=${encodeURIComponent(skills[0]!.name)}`),
    );

    const mcp = McpServersFullResponse.parse(await transport.fetchJSON("/api/mcp/servers"));
    expect(mcp.servers.length).toBeGreaterThanOrEqual(4);
    McpTestResult.parse(
      await transport.fetchJSON(`/api/mcp/servers/${encodeURIComponent(mcp.servers[0]!.name)}/test`, {
        method: "POST",
      }),
    );

    const memProviders = MemoryProvidersResponse.parse(await transport.fetchJSON("/api/memory"));
    const memPending = MemoryPendingResponse.parse(await transport.fetchJSON("/api/memory/pending"));
    expect(memPending.items.length).toBeGreaterThanOrEqual(2);

    const cronJobs = CronJobsResponse.parse(await transport.fetchJSON("/api/cron/jobs"));
    expect(cronJobs.length).toBeGreaterThanOrEqual(3);
    CronCoreRunsResponse.parse(
      await transport.fetchJSON(`/api/cron/jobs/${encodeURIComponent(cronJobs[0]!.id)}/runs`),
    );
    CronDeliveryTargetsResponse.parse(await transport.fetchJSON("/api/cron/delivery-targets"));

    const platforms = MessagingPlatformsResponse.parse(await transport.fetchJSON("/api/messaging/platforms"));
    expect(platforms.platforms.some((p) => p.id === "feishu" && p.configured)).toBe(true);
    expect(platforms.platforms.some((p) => p.id === "weixin" && p.configured)).toBe(true);

    const analytics = AnalyticsResponse.parse(await transport.fetchJSON("/api/analytics/usage?days=30"));
    expect(analytics.daily.length).toBe(30);

    ProfilesListResponse.parse(await transport.fetchJSON("/api/profiles"));
    ActiveProfileResponse.parse(await transport.fetchJSON("/api/profiles/active"));
    ProfileSoulResponse.parse(await transport.fetchJSON("/api/profiles/default/soul"));

    // Capabilities overview evaluates to 5 / 5 configured (all green)
    const config = await transport.fetchJSON<Record<string, unknown>>("/api/config");
    const model = ModelInfo.parse(await transport.fetchJSON("/api/model/info"));
    const caps = buildCapabilities({
      config: config as never,
      model,
      toolsets,
      web: webCfg,
      browser: browserCfg,
      providers: toMemoryProvidersState(memProviders),
      supported: memoryProvidersForKernel(status.version),
    });
    expect(caps).toHaveLength(5);
    expect(caps.every((c) => c.state === "configured")).toBe(true);
  });

  it("validates Gateway RPC responses & H241 decoupled agent roster", async () => {
    const { transport, gateway } = setupSandbox();

    const profilesList = await gateway.request("profiles.list", { include_sessions: true });
    const roster = parseRoster(profilesList);
    const agents = toAgents(roster);
    expect(agents.map((a) => a.name).sort()).toEqual(["desktop-dev", "office-ops", "visual-advisor"]);

    // H241 invariant: regular /api/sessions excludes all Bot Chat canonical sessions
    const regularSessions = SessionsResponse.parse(await transport.fetchJSON("/api/sessions")).sessions;
    for (const sess of regularSessions) {
      expect(sess.title).not.toBe(BOT_CHAT_TITLE);
      const owner = chatAgentOf(agents, {
        profile: sess.profile ?? "default",
        title: sess.title,
        sessionIds: [sess.id],
      });
      expect(owner).toBeUndefined();
    }

    // Each agent's canonical Bot Chat session resolves cleanly via chatAgentOf
    for (const agent of agents) {
      expect(agent.canonical?.id).toBeTruthy();
      const matched = chatAgentOf(agents, {
        profile: agent.name,
        title: BOT_CHAT_TITLE,
        sessionIds: [agent.canonical!.id],
      });
      expect(matched?.name).toBe(agent.name);
    }

    // Group chat RPC schemas
    GroupsCapabilitiesResult.parse(await gateway.request("groups.capabilities"));
    const rooms = GroupsListResult.parse(await gateway.request("groups.list"));
    const launchRoom = rooms.rooms.find((r) => r.room_id === "demo-room-launch");
    expect(launchRoom).toBeDefined();
    // LOW-02: stop mapping `product-pm` to `visual-advisor`
    expect(launchRoom!.members.some((m) => m.handle === "product-pm")).toBe(false);
    expect(launchRoom!.members.some((m) => m.profile === "visual-advisor")).toBe(false);
    expect(launchRoom!.members.find((m) => m.profile === "default")?.handle).toBe("hermes");
    const launchState = GroupsStateResult.parse(await gateway.request("groups.state", { room_id: "demo-room-launch" }));
    expect(launchState.context?.lead_member_id).toBe("default");
    const log = GroupsLogResult.parse(await gateway.request("groups.log", { room_id: "demo-room-launch" }));
    expect(log.events.length).toBeGreaterThanOrEqual(4);
    GroupsSendResult.parse(
      await gateway.request("groups.send", {
        room_id: "demo-room-launch",
        payload: { text: "@品牌文案 请复核发布公告" },
      }),
    );

    // Session & Model & Context & Commands RPC schemas
    SessionCreateResult.parse(await gateway.request("session.create", { profile: "default", title: "测试会话" }));
    SessionResumeResult.parse(await gateway.request("session.resume", { session_id: "demo-dev-feature" }));
    SessionUsageResult.parse(await gateway.request("session.usage", { session_id: "demo-dev-feature" }));
    ContextInventoryResult.parse(await gateway.request("session.context_inventory", { session_id: "demo-dev-feature" }));
    ContextBreakdownResult.parse(await gateway.request("session.context_breakdown", { session_id: "demo-dev-feature" }));
    ModelOptionsResult.parse(await gateway.request("model.options"));
    CommandsCatalogResult.parse(await gateway.request("commands.catalog"));

    gateway.close();
  });

  it("enforces 4 real-world scenarios, offline zero-CDN artifacts, and strict honesty on video generation", async () => {
    const { store, transport } = setupSandbox();

    // Scenario 1: Hermes CN Desktop feature iteration + HTML v1/v2 preview + Git diff
    const devSession = store.sessions.get("demo-dev-feature");
    expect(devSession).toBeDefined();
    expect(devSession!.summary.title).toContain("桌面端");
    expect(devSession!.summary.cwd).toContain("Hermes-CN-Desktop");
    expect(store.workspaceFiles.size).toBeGreaterThanOrEqual(3);
    expect(store.gitReviewFiles.length).toBeGreaterThanOrEqual(2);
    const devArtifact = await transport.fetchJSON<{ content: string }>(
      "/api/artifacts/desktop-export-preview/versions/2/content?path=index.html",
    );
    expect(devArtifact.content).not.toMatch(/https?:\/\/(?:cdn|unpkg|jsdelivr|fonts\.googleapis)/i);

    // Scenario 2: Office copywriting 3 versions + Meeting -> Kanban + Weekly HTML dashboard (zero CDN)
    const copyArtifact = await transport.fetchJSON<{ content: string }>(
      "/api/artifacts/release-copy-pack/versions/1/content?path=doc.md",
    );
    expect(copyArtifact.content).toContain("官方公众号通告版");
    expect(copyArtifact.content).toContain("朋友圈 / 即刻短文案");
    expect(copyArtifact.content).toContain("社群答疑 FAQ");

    const dashArtifact = await transport.fetchJSON<{ content: string }>(
      "/api/artifacts/weekly-ops-dashboard/versions/1/content?path=index.html",
    );
    expect(dashArtifact.content).toContain("<svg");
    expect(dashArtifact.content).not.toMatch(/https?:\/\/(?:cdn|unpkg|jsdelivr|fonts\.googleapis)/i);

    const kanbanBoard = await transport.fetchJSON<{ columns: Array<{ name: string; tasks: Array<{ status: string }> }> }>(
      "/api/plugins/kanban/board?board=weekly-ops-release",
    );
    const allKanbanTasks = kanbanBoard.columns.flatMap((c) => c.tasks);
    expect(allKanbanTasks.length).toBeGreaterThanOrEqual(8);

    // Artifact binary image file resolves cleanly via fetchMediaDataUrl using real entry_file
    const posterUrl = await transport.fetchMediaDataUrl(
      "/api/artifacts/launch-cover-poster/versions/1/files/launch-cover-v111.png",
    );
    expect(posterUrl.startsWith("data:image/png;base64,")).toBe(true);

    // P1-4: Dashboard plugins hub, catalog, auto-update & rescan match exact @hermes/protocol plugins-api Zod schemas
    const hub = PluginsHubResponse.parse(await transport.fetchJSON("/api/dashboard/plugins/hub"));
    expect(hub.plugins.length).toBeGreaterThanOrEqual(5);
    expect(hub.orphan_dashboard_plugins).toEqual([]);
    expect(hub.providers?.memory_provider).toBe("wander_memory_core");
    expect(hub.plugins.some((p) => p.name === "wander_wiki" && p.runtime_status === "enabled")).toBe(true);
    const kanbanPlugin = hub.plugins.find((p) => p.name === "kanban");
    expect(kanbanPlugin).toMatchObject({
      name: "kanban",
      source: "bundled",
      runtime_status: "enabled",
      has_dashboard_manifest: true,
      can_remove: false,
      can_update_git: false,
      auth_required: false,
      user_hidden: false,
    });
    expect(kanbanPlugin?.dashboard_manifest?.name).toBe("kanban");
    expect(typeof kanbanPlugin?.path).toBe("string");

    const catalog = PluginsCatalogResponse.parse(
      await transport.fetchJSON("/api/dashboard/plugins/catalog"),
    );
    expect(catalog.entries.length).toBeGreaterThanOrEqual(4);
    expect(catalog.removed).toEqual([]);
    expect(catalog.generated_at).toBeTruthy();

    const autoUpdate = PluginAutoUpdateState.parse(
      await transport.fetchJSON("/api/dashboard/plugins/auto-update"),
    );
    expect(autoUpdate.auto_apply).toBe(true);
    expect(autoUpdate.check_hours).toBe(24);

    const rescan = PluginsRescanResponse.parse(
      await transport.fetchJSON("/api/dashboard/plugins/rescan"),
    );
    expect(rescan).toMatchObject({ ok: true, count: 5 });

    // Scenario 3: Vision + Image Gen use safe PNG data URLs & honestly disclose no video generation
    expect(safeImageSrc(DEMO_REF_POSTER_DATA_URL)).toBe(DEMO_REF_POSTER_DATA_URL);
    expect(safeImageSrc(DEMO_LAUNCH_COVER_DATA_URL)).toBe(DEMO_LAUNCH_COVER_DATA_URL);

    const visualSession = store.sessions.get("demo-visual-cover");
    expect(visualSession).toBeDefined();
    const visualCorpus = visualSession!.uiMessages
      .flatMap((m) => m.parts)
      .filter((p): p is Extract<typeof p, { type: "text" }> => p.type === "text")
      .map((p) => p.text)
      .join("\n");
    expect(visualCorpus).toMatch(/视频/);
    expect(visualCorpus).toMatch(/暂不支持|不支持|不会虚构|还不完整|未完整支持/);
    const visualTools = visualSession!.uiMessages
      .flatMap((m) => m.parts)
      .filter((p): p is Extract<typeof p, { type: "tool" }> => p.type === "tool")
      .map((p) => p.name.toLowerCase());
    expect(visualTools.some((name) => name.includes("video"))).toBe(false);
  });
});
