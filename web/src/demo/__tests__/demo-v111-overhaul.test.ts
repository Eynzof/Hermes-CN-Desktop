// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AudioSpeakResponse,
  ConfigSchemaResponse,
  CoreNetworkProxyProbeResult,
  CoreNetworkProxyStatus,
  MessagingPlatformUpdateResponse,
  MessagingPlatformsResponse,
  OfficialSkillInstallResponse,
  OfficialSkillsCatalogResponse,
  SkillsHubSourcesResponse,
} from "@hermes/protocol";
import type {
  ClarifyItemDto,
  NotesGraphDto,
  WikiActivityDto,
  WikiJournalDto,
  WikiJourneyDto,
  WikiLinksDto,
  WikiSearchHitDto,
  WikiStatusDto,
} from "@hermes/wiki-ui";
import { createDemoDesktopBridge } from "@/demo/desktop-bridge";
import { __resetDemoFlagForTests } from "@/demo/flag";
import { DemoKanbanEventBus } from "@/demo/kanban-events";
import { createDemoTransportHooks, MAX_UNHANDLED_DEMO_HITS } from "@/demo/rest-router";
import { DemoStore } from "@/demo/store";
import { detectImPlatformCapabilities } from "@/hooks/use-im-onboarding";
import { normalizeComputerUseStatus } from "@/lib/computer-use";
import { McpRichServersResponseSchema } from "@/lib/mcp-tools";
import { SkillHubPreviewSchema } from "@/lib/skill-review";
import { detectVoiceKernelCapabilities } from "@/lib/voice-config";
import {
  resolveShareableWebappUrl,
  verifyWebappServing,
  verifyWebappStopped,
  type WebappAccessStatus,
} from "@/lib/webapp-access-api";

function setup() {
  const store = new DemoStore();
  const kanbanBus = new DemoKanbanEventBus();
  const transport = createDemoTransportHooks(store, kanbanBus);
  const bridge = createDemoDesktopBridge(store);
  return { store, transport, bridge };
}

describe("Demo Mode v1.1.1 Overhaul (WanderMemory, MCP, Voice, 6-IM, Skills, Proxy, Health, Telemetry)", () => {
  afterEach(() => {
    __resetDemoFlagForTests();
    delete window.__HERMES_DEMO_UNHANDLED__;
    window.history.replaceState(null, "", "/");
    vi.restoreAllMocks();
  });

  it("Block 1: serves 25-30 Chinese WanderMemory nodes, search, pin ops, and live conflict resolution + undo", async () => {
    const { transport } = setup();

    const status = await transport.fetchJSON<WikiStatusDto>("/api/plugins/wander_wiki/v1/status");
    expect(status.ok).toBe(true);
    expect(status.providerActive).toBe(true);
    expect(status.counts.pages).toBeGreaterThanOrEqual(25);
    expect(status.counts.pages).toBeLessThanOrEqual(30);
    expect(status.counts.openClarify).toBeGreaterThanOrEqual(1);

    const graph = await transport.fetchJSON<NotesGraphDto>("/api/plugins/wander_wiki/v1/graph");
    expect(graph.pages.length).toBe(status.counts.pages);
    expect(graph.pages.filter((p) => p.pinned).length).toBeGreaterThanOrEqual(3);
    expect(graph.blocks.some((b) => b.props?.status === "superseded")).toBe(true);

    // Every page title is natural Chinese with zero leaked personal info or internal task IDs
    for (const page of graph.pages) {
      expect(page.title).toMatch(/[\u4e00-\u9fff]/);
      expect(page.title).not.toMatch(/Enzo|H3\d\d|P-\d\d\d|wanderminds\.ai/i);
    }

    const links = await transport.fetchJSON<WikiLinksDto>("/api/plugins/wander_wiki/v1/links");
    expect(links.links.some((l) => l.kind === "page")).toBe(true);
    expect(links.links.some((l) => l.kind === "mention")).toBe(true);

    const journal = await transport.fetchJSON<WikiJournalDto>("/api/plugins/wander_wiki/v1/journal?limit=10");
    expect(journal.items.length).toBeGreaterThanOrEqual(3);

    const activity = await transport.fetchJSON<WikiActivityDto>("/api/plugins/wander_wiki/v1/activity?days=92");
    expect(activity.buckets.length).toBe(92);

    const journey = await transport.fetchJSON<WikiJourneyDto>("/api/plugins/wander_wiki/v1/journey");
    expect(journey.companionDays).toBeGreaterThan(0);
    expect(journey.milestones.some((m) => m.unlockedAt !== null)).toBe(true);

    const searchRes = await transport.fetchJSON<{ hits: WikiSearchHitDto[] }>(
      "/api/plugins/wander_wiki/v1/search?q=%E8%B1%86%E5%8C%85",
    );
    expect(searchRes.hits.length).toBeGreaterThan(0);

    // Actionable pending conflict with 采用 / 保留 options
    const openBefore = await transport.fetchJSON<{ items: ClarifyItemDto[] }>(
      "/api/plugins/wander_wiki/v1/clarify?status=open",
    );
    expect(openBefore.items.length).toBeGreaterThanOrEqual(1);
    const conflict = openBefore.items[0]!;
    expect(conflict.options.some((opt) => opt.includes("采用"))).toBe(true);
    expect(conflict.options.some((opt) => opt.includes("保留"))).toBe(true);

    const chosenOption = conflict.options[0]!;
    const resolved = await transport.fetchJSON<{ ok: boolean; item: ClarifyItemDto; batchId: string }>(
      `/api/plugins/wander_wiki/v1/clarify/${encodeURIComponent(conflict.uid)}/resolve`,
      {
        method: "POST",
        body: JSON.stringify({ answer: chosenOption, answeredBy: "human" }),
      },
    );
    expect(resolved.ok).toBe(true);
    expect(resolved.item.status).toBe("resolved");
    expect(resolved.item.answer).toBe(chosenOption);

    const openAfter = await transport.fetchJSON<{ items: ClarifyItemDto[] }>(
      "/api/plugins/wander_wiki/v1/clarify?status=open",
    );
    expect(openAfter.items.length).toBe(openBefore.items.length - 1);

    // Undo restores the resolved conflict cleanly
    const undone = await transport.fetchJSON<{ ok: boolean }>(
      "/api/plugins/wander_wiki/v1/undo",
      {
        method: "POST",
        body: JSON.stringify({ batchId: resolved.batchId }),
      },
    );
    expect(undone.ok).toBe(true);
    const openAfterUndo = await transport.fetchJSON<{ items: ClarifyItemDto[] }>(
      "/api/plugins/wander_wiki/v1/clarify?status=open",
    );
    expect(openAfterUndo.items.length).toBe(openBefore.items.length);

    // Pin toggle via /ops persists across /graph refetch
    const targetLeaf = graph.pages.find((p) => !p.pinned)!;
    await transport.fetchJSON("/api/plugins/wander_wiki/v1/ops", {
      method: "POST",
      body: JSON.stringify({ ops: [{ op: "page.upsert", uid: targetLeaf.uid, pinned: true }], actor: "human" }),
    });
    const graphAfterPin = await transport.fetchJSON<NotesGraphDto>("/api/plugins/wander_wiki/v1/graph");
    expect(graphAfterPin.pages.find((p) => p.uid === targetLeaf.uid)?.pinned).toBe(true);
  });

  it("Block 2.1: persists MCP per-tool filters and config pinning across refetches", async () => {
    const { transport } = setup();

    const saveRes = await transport.fetchJSON<{ ok: boolean; tools: { exclude: string[] } }>(
      "/api/mcp/servers/github/tools",
      {
        method: "PUT",
        body: JSON.stringify({ include: null, exclude: ["merge_pull_request"] }),
      },
    );
    expect(saveRes.ok).toBe(true);
    expect(saveRes.tools.exclude).toEqual(["merge_pull_request"]);

    const refetched = McpRichServersResponseSchema.parse(
      await transport.fetchJSON("/api/mcp/servers"),
    );
    const github = refetched.servers.find((s) => s.name === "github");
    expect(github?.tools).toEqual({ include: null, exclude: ["merge_pull_request"] });

    // Tool pinning via /api/config persists cleanly
    await transport.fetchJSON("/api/config", {
      method: "PUT",
      body: JSON.stringify({
        config: {
          tools: {
            tool_search: {
              exposure: { "mcp:github": "direct" },
              always_load: ["mcp_github_list_pull_requests"],
            },
          },
        },
      }),
    });
    const cfg = await transport.fetchJSON<{ tools?: { tool_search?: { exposure?: Record<string, string> } } }>(
      "/api/config",
    );
    expect(cfg.tools?.tool_search?.exposure?.["mcp:github"]).toBe("direct");
  });

  it("Block 2.2: supports Doubao voice schema, status, latency probe, and playable WAV preview", async () => {
    const { transport } = setup();

    const schema = ConfigSchemaResponse.parse(await transport.fetchJSON("/api/config/schema"));
    const liveStatus = await transport.fetchJSON<{
      ok: boolean;
      supported: boolean;
      engines: Record<string, { available: boolean }>;
    }>("/api/audio/voice-live/status");
    expect(liveStatus.ok).toBe(true);
    expect(liveStatus.engines["doubao-live"]?.available).toBe(true);

    const caps = detectVoiceKernelCapabilities(schema, liveStatus, "ready");
    expect(caps.supportsDoubao).toBe(true);
    expect(caps.supportsDoubaoStt).toBe(true);
    expect(caps.supportsDoubaoTts).toBe(true);
    expect(caps.supportsDoubaoLive).toBe(true);

    const probe = await transport.fetchJSON<{ ok: boolean; latency_ms: number; detail: string }>(
      "/api/audio/probe",
      {
        method: "POST",
        body: JSON.stringify({ provider: "doubao", capability: "live" }),
      },
    );
    expect(probe.ok).toBe(true);
    expect(probe.latency_ms).toBeGreaterThan(0);

    const spoken = AudioSpeakResponse.parse(
      await transport.fetchJSON("/api/audio/speak", {
        method: "POST",
        body: JSON.stringify({ text: "豆包语音试听测试", provider: "doubao" }),
      }),
    );
    expect(spoken.ok).toBe(true);
    expect(spoken.data_url.startsWith("data:audio/wav;base64,")).toBe(true);
    const bytes = Buffer.from(spoken.data_url.slice("data:audio/wav;base64,".length), "base64");
    expect(bytes.subarray(0, 4).toString("ascii")).toBe("RIFF");
    expect(bytes.subarray(8, 12).toString("ascii")).toBe("WAVE");
  });

  it("Block 2.3: exposes all 6 IM platforms with capability gates and strict per-platform isolation", async () => {
    const { transport, bridge } = setup();

    const { platforms } = MessagingPlatformsResponse.parse(
      await transport.fetchJSON("/api/messaging/platforms"),
    );
    expect(platforms.map((p) => p.id).sort()).toEqual([
      "dingtalk",
      "feishu",
      "qqbot",
      "telegram",
      "wecom",
      "weixin",
    ]);

    const caps = detectImPlatformCapabilities(platforms);
    expect(caps).toEqual({
      dingtalk: true,
      wecom: true,
      qqbot: true,
      telegram: true,
    });

    // Mutate Telegram allowlist without affecting Feishu
    const tgUpdate = MessagingPlatformUpdateResponse.parse(
      await transport.fetchJSON("/api/messaging/platforms/telegram", {
        method: "PUT",
        body: JSON.stringify({
          enabled: true,
          env: { TELEGRAM_ALLOWED_USERS: "100861001,100862002" },
          clear_env: [],
        }),
      }),
    );
    expect(tgUpdate.ok).toBe(true);

    // Mutate DingTalk via desktop bridge without touching Feishu or WeCom
    await bridge.imOnboardingApply!({
      platform: "dingtalk",
      manualCredentials: { clientId: "ding-demo-id-01", clientSecret: "ding-demo-secret-99" },
      settings: { DINGTALK_DM_POLICY: "pairing" },
      restartGateway: true,
    });

    const dingState = await bridge.imOnboardingState!({ platform: "dingtalk" });
    const wecomState = await bridge.imOnboardingState!({ platform: "wecom" });
    expect(dingState.configured.DINGTALK_CLIENT_ID?.isSet).toBe(true);
    expect(wecomState.configured.WECOM_SECRET?.isSet).toBe(false);

    const dingTest = await transport.fetchJSON<{ ok: boolean; message: string }>(
      "/api/messaging/platforms/dingtalk/test",
      { method: "POST" },
    );
    expect(dingTest.ok).toBe(true);
    expect(dingTest.message).toContain("钉钉");

    const qqTest = await transport.fetchJSON<{ ok: boolean; message: string }>(
      "/api/messaging/platforms/qqbot/test",
      { method: "POST" },
    );
    expect(qqTest.ok).toBe(false);
    expect(qqTest.message).toContain("QQ");

    // Non-credential partial patch on an unconfigured platform must NOT falsely mark configured=true
    await transport.fetchJSON("/api/messaging/platforms/wecom", {
      method: "PUT",
      body: JSON.stringify({
        enabled: true,
        env: { WECOM_GROUP_POLICY: "open" },
        clear_env: [],
      }),
    });
    const afterPartialWecom = MessagingPlatformsResponse.parse(
      await transport.fetchJSON("/api/messaging/platforms"),
    );
    const wecomAfterPartial = afterPartialWecom.platforms.find((p) => p.id === "wecom");
    expect(wecomAfterPartial?.configured).toBe(false);
    expect(wecomAfterPartial?.state).toBe("disabled");

    // Clearing required credentials via clear_env must flip configured=false & state=disabled
    await transport.fetchJSON("/api/messaging/platforms/telegram", {
      method: "PUT",
      body: JSON.stringify({
        enabled: true,
        env: {},
        clear_env: ["TELEGRAM_BOT_TOKEN"],
      }),
    });
    const afterClearTg = MessagingPlatformsResponse.parse(
      await transport.fetchJSON("/api/messaging/platforms"),
    );
    const tgAfterClear = afterClearTg.platforms.find((p) => p.id === "telegram");
    expect(tgAfterClear?.configured).toBe(false);
    expect(tgAfterClear?.state).toBe("disabled");

    // Feishu clear_env via REST must clear legacy bridge fields without state drift
    await bridge.imOnboardingApply!({
      platform: "feishu",
      settings: {
        FEISHU_ALLOW_ALL_USERS: "true",
        FEISHU_ALLOWED_USERS: "ou_demo_a",
        FEISHU_GROUP_POLICY: "open",
      },
    });
    await transport.fetchJSON("/api/messaging/platforms/feishu", {
      method: "PUT",
      body: JSON.stringify({
        enabled: true,
        env: {},
        clear_env: ["FEISHU_ALLOW_ALL_USERS", "FEISHU_ALLOWED_USERS", "FEISHU_GROUP_POLICY"],
      }),
    });
    const feishuStateAfterClear = await bridge.imOnboardingState!({ platform: "feishu" });
    expect(feishuStateAfterClear.configured.FEISHU_ALLOW_ALL_USERS?.isSet).toBe(false);
    expect(feishuStateAfterClear.configured.FEISHU_ALLOWED_USERS?.isSet).toBe(false);
    expect(feishuStateAfterClear.feishuGroupPolicy).toBe("disabled");

    // Explicit env prefixes for qqbot and telegram (never falling through to QQ)
    const qqState = await bridge.imOnboardingState!({ platform: "qqbot" });
    expect(qqState.configured.QQ_ALLOWED_USERS).toBeDefined();
    const tgState = await bridge.imOnboardingState!({
      platform: "telegram" as unknown as "feishu",
    });
    expect(tgState.configured.TELEGRAM_ALLOWED_USERS).toBeDefined();
    expect(tgState.configured.QQ_ALLOWED_USERS).toBeUndefined();
  });

  it("Block 2.4: handles Official Skills Hub preview/scan/install, Global Proxy, Computer Use, Health issues & 1.1.1 alignment", async () => {
    const { transport, bridge } = setup();

    // Official Skills Hub + preview + single-file preview + static scan + install
    const official = OfficialSkillsCatalogResponse.parse(
      await transport.fetchJSON("/api/skills/hub/official?offline_only=true"),
    );
    expect(official.skills.length).toBeGreaterThanOrEqual(5);
    expect(official.skills.every((s) => s.offline_available === true)).toBe(true);

    const preview = SkillHubPreviewSchema.parse(
      await transport.fetchJSON(
        "/api/skills/hub/preview?identifier=official%2Fpr-diff-auditor",
      ),
    );
    expect(preview.files).toContain("SKILL.md");
    expect(preview.files).toContain("scripts/check_diff.py");

    const filePreview = await transport.fetchJSON<{ file: string; content: string; is_binary: boolean }>(
      "/api/skills/hub/preview?identifier=official%2Fpr-diff-auditor&file=scripts%2Fcheck_diff.py",
    );
    expect(filePreview.file).toBe("scripts/check_diff.py");
    expect(filePreview.content).toContain("def summarize");

    const scan = await transport.fetchJSON<{ verdict: string; policy: string }>(
      "/api/skills/hub/scan?identifier=official%2Fpr-diff-auditor",
    );
    expect(scan).toMatchObject({ verdict: "safe", policy: "allow" });

    // Community caution scan finding uses snake_case rule_id matching RawScanFindingSchema
    const webhookScan = await transport.fetchJSON<{
      verdict: string;
      policy: string;
      findings: Array<{ rule_id?: string }>;
    }>("/api/skills/hub/scan?identifier=cn-registry%2Fcn-webhook-notifier");
    expect(webhookScan).toMatchObject({ verdict: "caution", policy: "ask" });
    expect(webhookScan.findings[0]?.rule_id).toBe("network.outbound_curl");

    const install = OfficialSkillInstallResponse.parse(
      await transport.fetchJSON("/api/skills/hub/official/install", {
        method: "POST",
        body: JSON.stringify({ identifier: "official/pr-diff-auditor" }),
      }),
    );
    expect(install.ok).toBe(true);
    expect(install.name).toBe("pr-diff-auditor");

    SkillsHubSourcesResponse.parse(await transport.fetchJSON("/api/skills/hub/sources"));

    // Global Proxy REST & Bridge persistence
    const coreProxy = CoreNetworkProxyStatus.parse(
      await transport.fetchJSON("/api/network-proxy/status"),
    );
    expect(coreProxy.loopbackEnforced).toBe(true);
    const probeProxy = CoreNetworkProxyProbeResult.parse(
      await transport.fetchJSON("/api/network-proxy/probe", {
        method: "POST",
        body: JSON.stringify({ target: "duckduckgo" }),
      }),
    );
    expect(probeProxy.status).toBe("ok");

    const proxySaved = await bridge.proxySaveConfig({
      config: {
        schemaVersion: 1,
        mode: "manual",
        manual: { scheme: "http", host: "127.0.0.1", port: 7897, credentialRef: null },
        bypass: ["localhost"],
      },
      restartGateway: true,
    });
    expect(proxySaved.config.mode).toBe("manual");
    expect(proxySaved.config.manual.port).toBe(7897);

    // Computer Use status & driver info
    const cuStatus = normalizeComputerUseStatus(
      await transport.fetchJSON("/api/tools/computer-use/status"),
    );
    expect(cuStatus.installed).toBe(true);
    expect(cuStatus.ready).toBe(true);
    expect(cuStatus.accessibility).toBe(true);
    expect(cuStatus.screen_recording).toBe(true);

    // Health config issues + runtimeInfo / environmentCheck version alignment
    const issues = await transport.fetchJSON<{ issues: Array<{ line: number; field_path: string }> }>(
      "/api/config/issues",
    );
    expect(issues.issues.length).toBeGreaterThanOrEqual(1);
    expect(issues.issues[0]?.line).toBe(12);

    const runtimeInfo = await bridge.getRuntimeInfo!();
    expect(runtimeInfo.current?.kernelVersion).toBe("1.0.3-cn.19");
    expect(JSON.stringify(runtimeInfo)).not.toContain("1.0.10");

    const envCheck = await bridge.environmentCheck!();
    expect(envCheck.items.length).toBeGreaterThanOrEqual(5);
    expect(JSON.stringify(envCheck)).not.toContain("1.0.10");

    // Webapp LAN access: pure host IP + start passes verifyWebappServing & resolveShareableWebappUrl
    const initialWebapp = await transport.fetchJSON<WebappAccessStatus>("/api/webapp-access/status");
    expect(initialWebapp.lan_address).toBe("192.168.50.18");
    expect(verifyWebappServing(initialWebapp)).toBe(false);

    const startedWebapp = await transport.fetchJSON<WebappAccessStatus>(
      "/api/webapp-access/start?profile=default",
      {
        method: "POST",
        body: JSON.stringify({ mode: "lan", auth_mode: "basic", username: "admin" }),
      },
    );
    expect(startedWebapp.gateway.bind_host).toBe("0.0.0.0");
    expect(startedWebapp.gateway.auth_providers).toEqual(["basic"]);
    expect(verifyWebappServing(startedWebapp)).toBe(true);
    expect(resolveShareableWebappUrl(startedWebapp)).toEqual({
      url: "http://192.168.50.18:9120",
      isLiveServing: true,
      isHttps: false,
      isLanHttp: true,
      issue: "none",
    });

    const stoppedWebapp = await transport.fetchJSON<WebappAccessStatus>(
      "/api/webapp-access/stop?profile=default",
      { method: "POST", body: JSON.stringify({}) },
    );
    expect(verifyWebappStopped(stoppedWebapp)).toBe(true);
    expect(verifyWebappServing(stoppedWebapp)).toBe(false);
  });

  it("Block 3.4: caps window.__HERMES_DEMO_UNHANDLED__ at MAX_UNHANDLED_DEMO_HITS as a ring buffer", async () => {
    const { transport } = setup();
    const totalCalls = MAX_UNHANDLED_DEMO_HITS + 5;
    for (let i = 0; i < totalCalls; i += 1) {
      await transport.fetchJSON(`/api/unhandled-ring-${i}`);
    }
    const list = window.__HERMES_DEMO_UNHANDLED__ ?? [];
    expect(list).toHaveLength(MAX_UNHANDLED_DEMO_HITS);
    expect(list[0]?.pathname).toBe("/api/unhandled-ring-5");
    expect(list.at(-1)?.pathname).toBe(`/api/unhandled-ring-${totalCalls - 1}`);
  });

  it("Block 3.4: records unhandled demo routes onto window.__HERMES_DEMO_UNHANDLED__ and posts parent message when embedded", async () => {
    window.history.replaceState(null, "", "/?demo=1&embed=1");
    const postMessageSpy = vi.fn();
    Object.defineProperty(window, "parent", {
      configurable: true,
      value: { postMessage: postMessageSpy },
    });

    const { transport } = setup();
    const res = await transport.fetchJSON<{ ok: boolean }>("/api/not-a-real-endpoint-xyz", {
      method: "POST",
      body: JSON.stringify({}),
    });
    expect(res).toEqual({ ok: true });
    expect(window.__HERMES_DEMO_UNHANDLED__).toHaveLength(1);
    expect(window.__HERMES_DEMO_UNHANDLED__?.[0]).toMatchObject({
      method: "POST",
      pathname: "/api/not-a-real-endpoint-xyz",
    });
    expect(postMessageSpy).toHaveBeenCalledWith(
      {
        type: "hermes-demo:unhandled",
        method: "POST",
        pathname: "/api/not-a-real-endpoint-xyz",
      },
      window.location.origin,
    );
  });

  it("DeepSeek V4 alignment: exposes deepseek-flash / deepseek-v4-pro (1M context) with zero deepseek-v3/r1 remnants", async () => {
    const { store, transport } = setup();
    expect(store.modelInfo.model).toBe("deepseek-flash");
    expect(store.modelInfo.effective_context_length).toBe(1_048_576);
    const dsProvider = store.modelOptions.providers.find((p) => p.slug === "deepseek");
    expect(dsProvider?.models).toEqual(["deepseek-flash", "deepseek-v4-pro"]);
    expect(dsProvider?.capabilities?.["deepseek-flash"]?.context_window).toBe(1_048_576);
    expect(dsProvider?.capabilities?.["deepseek-flash"]?.supports_vision).toBe(true);
    expect(dsProvider?.capabilities?.["deepseek-v4-pro"]?.context_window).toBe(1_048_576);

    const configRaw = await transport.fetchJSON<{ yaml: string }>("/api/config/raw");
    expect(configRaw.yaml).toContain("default: deepseek-flash");

    const serialized = JSON.stringify({
      config: store.config,
      modelInfo: store.modelInfo,
      modelOptions: store.modelOptions,
      moaConfig: store.moaConfig,
      profiles: store.profiles,
      roster: store.roster,
      cronRunsByJobId: store.cronRunsByJobId,
      analytics: store.analytics,
      turnStats: store.turnStats,
      sessions: Array.from(store.sessions.values()),
      wanderWiki: store.wanderWiki,
      v111: store.v111,
      configRawYaml: configRaw.yaml,
    });
    expect(serialized).not.toMatch(/deepseek-v3|deepseek-r1|v3\.2/i);
  });
});
