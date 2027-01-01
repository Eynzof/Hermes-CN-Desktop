import type {
  MessagingPlatformInfo,
} from "@hermes/protocol";
import { GRAPH_MEMORY_PROTOCOL } from "@/lib/wiki-protocol-ids";
import { DEMO_SYNTHETIC_WAV_DATA_URL } from "./fixtures/v111-demo";
import { handleSkillsHubRoute } from "./rest-skills-hub";
import type { DemoStore } from "./store";

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function redactDemoSecret(value: string): string {
  const clean = value.trim();
  if (clean.length <= 8) return "demo-****";
  return `${clean.slice(0, 4)}...${clean.slice(-4)}`;
}

function syncEnvKey(store: DemoStore, key: string, value: string | null, category = "messaging"): void {
  if (value && value.trim()) {
    const clean = value.trim();
    const redacted = redactDemoSecret(clean);
    store.revealedEnvValues.set(key, clean);
    const prev = store.envVars[key];
    store.envVars[key] = {
      is_set: true,
      redacted_value: redacted,
      description: prev?.description ?? `${key}（演示内存占位）`,
      url: prev?.url ?? null,
      category: prev?.category ?? category,
      is_password: prev?.is_password ?? /secret|token|key/i.test(key),
      tools: prev?.tools ?? [],
      advanced: prev?.advanced ?? false,
      channel_managed: prev?.channel_managed ?? category === "messaging",
    };
  } else {
    store.revealedEnvValues.delete(key);
    if (store.envVars[key]) {
      store.envVars[key] = { ...store.envVars[key]!, is_set: false, redacted_value: null };
    }
  }
}

function hasDoubaoCredentials(store: DemoStore): boolean {
  return Boolean(
    store.envVars.VOLCENGINE_VOICE_API_KEY?.is_set ||
      (store.envVars.VOLCENGINE_VOICE_APP_ID?.is_set &&
        store.envVars.VOLCENGINE_VOICE_ACCESS_TOKEN?.is_set),
  );
}

function syncImPlatformPrefs(
  store: DemoStore,
  platformId: string,
  key: string,
  value: string | null,
): void {
  let prefs = store.v111.imPlatformSettings[platformId];
  if (!prefs) {
    prefs = {
      groupPolicy: platformId === "feishu" || platformId === "weixin" ? "disabled" : "pairing",
      allowAllUsers: false,
      allowedUsers: "",
      openToAll: false,
      dmPolicy: "pairing",
    };
    store.v111.imPlatformSettings[platformId] = prefs;
  }
  const clean = value?.trim() ?? "";
  if (key.endsWith("_ALLOW_ALL_USERS")) {
    const boolVal = clean.toLowerCase() === "true";
    prefs.allowAllUsers = boolVal;
    prefs.openToAll = boolVal;
    if (platformId === "feishu") store.imFeishuAllowAllUsers = boolVal;
  } else if (key.endsWith("_ALLOWED_USERS")) {
    prefs.allowedUsers = clean;
    if (platformId === "feishu") store.imFeishuAllowedUsers = clean;
  } else if (key.endsWith("_GROUP_POLICY")) {
    const nextPolicy =
      clean || (platformId === "feishu" || platformId === "weixin" ? "disabled" : "pairing");
    prefs.groupPolicy = nextPolicy;
    if (platformId === "feishu") store.imFeishuGroupPolicy = nextPolicy;
  } else if (key.endsWith("_DM_POLICY")) {
    const nextDm = clean || "pairing";
    prefs.dmPolicy = nextDm;
    prefs.openToAll = nextDm === "open";
  }
}

function updatePlatformEnv(
  store: DemoStore,
  platform: MessagingPlatformInfo,
  envPatch: Record<string, unknown>,
  clearEnv: readonly string[],
): void {
  for (const key of clearEnv) {
    syncEnvKey(store, key, null, "messaging");
    syncImPlatformPrefs(store, platform.id, key, null);
    const field = platform.env_vars.find((item) => item.key === key);
    if (field) {
      field.is_set = false;
      field.redacted_value = null;
      if ("value" in field) {
        (field as Record<string, unknown>).value = "";
      }
    }
  }
  for (const [key, raw] of Object.entries(envPatch)) {
    if (typeof raw !== "string") continue;
    const val = raw.trim();
    syncEnvKey(store, key, val || null, "messaging");
    syncImPlatformPrefs(store, platform.id, key, val || null);
    const field = platform.env_vars.find((item) => item.key === key);
    if (field) {
      field.is_set = val.length > 0;
      field.redacted_value = val ? (field.is_password ? redactDemoSecret(val) : val) : null;
      if (key.endsWith("_ALLOWED_USERS") || key.endsWith("_POLICY")) {
        (field as Record<string, unknown>).value = val;
      }
    }
  }
}

function handleVoiceRoutes(
  store: DemoStore,
  pathname: string,
  method: string,
  body: Record<string, unknown>,
): { handled: true; data: unknown } | { handled: false } {
  if (pathname === "/api/config/schema" && method === "GET") {
    return { handled: true, data: clone(store.v111.configSchema) };
  }
  if (pathname === "/api/config/raw" && method === "GET") {
    return { handled: true, data: { yaml: store.v111.configRawYaml } };
  }
  if (pathname === "/api/config/issues" && method === "GET") {
    return { handled: true, data: { issues: clone(store.v111.configIssues) } };
  }
  if (pathname === "/api/config/defaults" && method === "GET") {
    return {
      handled: true,
      data: {
        approvals: { mode: "smart" },
        computer_use: { no_overlay: true },
        voice: { max_recording_seconds: 120, auto_tts: false },
      },
    };
  }
  if (pathname === "/api/audio/voice-live/status" && method === "GET") {
    const ready = hasDoubaoCredentials(store);
    const voiceCfg = (store.config.voice as Record<string, unknown> | undefined) ?? {};
    const doubaoLive = (voiceCfg.doubao_live as Record<string, unknown> | undefined) ?? {};
    return {
      handled: true,
      data: {
        ok: true,
        supported: true,
        selected: String(voiceCfg.voice_chat_mode ?? "doubao-live"),
        mode: String(voiceCfg.voice_chat_mode ?? "doubao-live"),
        greeting: Boolean(voiceCfg.greeting ?? false),
        engines: {
          "doubao-live": {
            available: ready,
            reason: ready ? null : "missing_credentials",
            source: "volcengine",
            auth: "env",
            model: String(doubaoLive.model ?? "1.2.1.1"),
            voice: String(doubaoLive.speaker ?? "zh_female_vv_jupiter_bigtts"),
            resource_id: String(doubaoLive.resource_id ?? "volc.speech.dialog"),
            capabilities: {
              relay: true,
              transcripts: true,
              mute: true,
              interrupt: true,
              barge_in: true,
              tools: false,
            },
          },
        },
      },
    };
  }
  if (pathname === "/api/audio/voice-live/session" && method === "POST") {
    const ready = hasDoubaoCredentials(store);
    if (!ready) {
      throw new Error("HTTP 400: missing_credentials");
    }
    const voiceCfg = (store.config.voice as Record<string, unknown> | undefined) ?? {};
    const doubaoLive = (voiceCfg.doubao_live as Record<string, unknown> | undefined) ?? {};
    return {
      handled: true,
      data: {
        ok: true,
        engine: String(body.engine || "doubao-live"),
        session_id: store.nextId("demo-vl"),
        expires_in: 60,
        model: String(body.model || doubaoLive.model || "1.2.1.1"),
        voice: String(body.voice || doubaoLive.speaker || "zh_female_vv_jupiter_bigtts"),
        greeting: "你好，演示模式实时语音通道已接通。",
        transport: {
          type: "websocket",
          url: "/api/audio/transcribe-stream?purpose=doubao-live",
          format: "pcm_s16le",
          input_sample_rate: 16000,
          output_sample_rate: 24000,
          channels: 1,
        },
      },
    };
  }
  if (pathname === "/api/audio/probe" && method === "POST") {
    const provider = String(body.provider || "doubao");
    const capability = String(body.capability || "live");
    const ready = provider !== "doubao" || hasDoubaoCredentials(store);
    const revealedKey = (store.revealedEnvValues.get("VOLCENGINE_VOICE_API_KEY") ?? "").toLowerCase();
    const resourceId = typeof body.resource_id === "string" ? body.resource_id : "volc.speech.dialog";
    const speaker = typeof body.speaker === "string" ? body.speaker : "zh_female_vv_jupiter_bigtts";
    const simulateUngranted =
      ready &&
      provider === "doubao" &&
      (revealedKey.includes("ungranted") || resourceId.includes("ungranted"));
    return {
      handled: true,
      data: {
        ok: ready && !simulateUngranted,
        supported: true,
        provider,
        capability,
        latency_ms: ready ? (simulateUngranted ? 64 : 86) : null,
        detail: !ready
          ? "missing_credentials"
          : simulateUngranted
            ? "resource_not_granted"
            : "ok",
        resource_id: resourceId,
        speaker,
      },
    };
  }
  if (pathname === "/api/audio/speak" && method === "POST") {
    const provider = String(body.provider || "doubao");
    return {
      handled: true,
      data: {
        ok: true,
        data_url: DEMO_SYNTHETIC_WAV_DATA_URL,
        mime_type: "audio/wav",
        provider,
      },
    };
  }
  if (pathname === "/api/audio/transcribe" && method === "POST") {
    return {
      handled: true,
      data: {
        ok: true,
        transcript: "这是一段演示模式的豆包流式语音识别转写结果。",
        provider: "doubao",
      },
    };
  }
  if (pathname === "/api/audio/elevenlabs/voices" && method === "GET") {
    return {
      handled: true,
      data: {
        available: true,
        voices: [
          { voice_id: "demo-rachel", name: "Rachel", label: "Rachel（英文女声 · 演示）" },
        ],
      },
    };
  }
  return { handled: false };
}

export function handleV111DomainRoute(
  store: DemoStore,
  pathname: string,
  method: string,
  url: URL,
  body: Record<string, unknown>,
): { handled: true; data: unknown } | { handled: false } {
  const voiceResult = handleVoiceRoutes(store, pathname, method, body);
  if (voiceResult.handled) return voiceResult;

  const skillsResult = handleSkillsHubRoute(store, pathname, method, url, body);
  if (skillsResult.handled) return skillsResult;

  // MCP per-tool filter persistence
  const mcpToolsMatch = pathname.match(/^\/api\/mcp\/servers\/([^/]+)\/tools$/);
  if (mcpToolsMatch && method === "PUT") {
    const name = decodeURIComponent(mcpToolsMatch[1]!);
    const server = store.mcpServers.find((s) => s.name === name);
    if (!server) {
      throw new Error(`HTTP 404: MCP server ${name} not found`);
    }
    let nextTools: unknown = null;
    if (Array.isArray(body.include)) {
      nextTools = { include: body.include.map(String), exclude: null };
    } else if (Array.isArray(body.exclude) && body.exclude.length > 0) {
      nextTools = { include: null, exclude: body.exclude.map(String) };
    }
    (server as unknown as { tools: unknown }).tools = nextTools;
    return { handled: true, data: { ok: true, name, tools: clone(nextTools) } };
  }

  // Computer Use & toolset toggle
  if (pathname === "/api/tools/computer-use/status" && method === "GET") {
    return { handled: true, data: clone(store.v111.computerUseStatus) };
  }
  if (pathname === "/api/tools/computer-use/permissions/grant" && method === "POST") {
    store.v111.computerUseStatus.accessibility = true;
    store.v111.computerUseStatus.screen_recording = true;
    store.v111.computerUseStatus.screen_recording_capturable = true;
    store.v111.computerUseStatus.ready = true;
    return {
      handled: true,
      data: { ok: true, status: "completed", running: false, message: "演示模式系统权限已就绪" },
    };
  }
  if (pathname === "/api/tools/toolsets/computer_use/post-setup" && method === "POST") {
    store.v111.computerUseStatus.installed = true;
    store.v111.computerUseStatus.ready = true;
    return {
      handled: true,
      data: { ok: true, action: "tools-post-setup", status: "completed", message: "驱动已就绪" },
    };
  }
  const toolsetToggleMatch = pathname.match(/^\/api\/tools\/toolsets\/([^/]+)$/);
  if (toolsetToggleMatch && method === "PUT") {
    const name = decodeURIComponent(toolsetToggleMatch[1]!);
    const row = store.toolsets.find((t) => t.name === name);
    if (row && typeof body.enabled === "boolean") {
      row.enabled = body.enabled;
    }
    return { handled: true, data: { ok: true, name, enabled: row?.enabled ?? true } };
  }

  // Git review probe routes (e.g. useWorkspaceGitStatus rev-parse)
  if (pathname === "/api/git/review/rev-parse" && method === "GET") {
    return { handled: true, data: { ok: true, sha: "d904fb46demo" } };
  }

  // Action polling status
  const actionStatusMatch = pathname.match(/^\/api\/actions\/([^/]+)\/status$/);
  if (actionStatusMatch && method === "GET") {
    return {
      handled: true,
      data: {
        status: "completed",
        running: false,
        exit_code: 0,
        lines: ["演示模式操作已在内存中完成。"],
        output: "演示模式操作已在内存中完成。",
        error: null,
      },
    };
  }

  // Global Network Proxy REST routes
  if (pathname === "/api/network-proxy/status" && method === "GET") {
    return { handled: true, data: clone(store.v111.coreNetworkProxyStatus) };
  }
  if (pathname === "/api/network-proxy/probe" && method === "POST") {
    const target = body.target === "xai" ? "xai" : "duckduckgo";
    const mode = store.v111.networkProxyStatus.config.mode;
    return {
      handled: true,
      data: {
        target,
        route: mode === "direct" ? "direct" : "proxy",
        status: "ok",
        elapsedMs: target === "xai" ? 118 : 74,
        httpStatus: 200,
      },
    };
  }

  // Memory provider config & switch
  if (pathname === "/api/memory/provider" && method === "PUT") {
    const nextProvider = String(body.provider ?? "").trim();
    store.memoryProviders.active = nextProvider;
    const isWiki = nextProvider === GRAPH_MEMORY_PROTOCOL.providerId;
    store.wanderWiki.providerActive = isWiki;
    store.wanderWiki.builtinMemoryDisabled = isWiki;
    return { handled: true, data: { ok: true, active: nextProvider } };
  }
  const memProvConfigMatch = pathname.match(/^\/api\/memory\/providers\/([^/]+)\/config$/);
  if (memProvConfigMatch) {
    const provider = decodeURIComponent(memProvConfigMatch[1]!);
    if (method === "PUT") {
      if (body.activate === true) store.memoryProviders.active = provider;
      return { handled: true, data: { ok: true, active: store.memoryProviders.active } };
    }
    const resp = {
      name: provider,
      label: provider === GRAPH_MEMORY_PROTOCOL.providerId ? "个人记忆星图（WanderMemory）" : provider,
      fields:
        provider === GRAPH_MEMORY_PROTOCOL.providerId
          ? [{ key: "storage_mode", label: "存储模式", kind: "text" as const, value: "local_only", is_set: true }]
          : [{ key: "endpoint", label: "服务地址", kind: "text" as const, value: "http://127.0.0.1:18400", is_set: true }],
    };
    return { handled: true, data: resp };
  }
  const memProvStatusMatch = pathname.match(/^\/api\/memory\/providers\/([^/]+)\/status$/);
  if (memProvStatusMatch && method === "GET") {
    const provider = decodeURIComponent(memProvStatusMatch[1]!);
    const isWiki = provider === GRAPH_MEMORY_PROTOCOL.providerId;
    const ready = isWiki || provider === "openviking";
    return {
      handled: true,
      data: {
        provider,
        active: store.memoryProviders.active === provider,
        configured: ready,
        reachable: ready,
        healthy: ready,
        endpoint: isWiki ? "local://wander-memory (demo)" : "http://127.0.0.1:18400 (demo)",
        console_url: "",
        version: isWiki ? "1.1.1" : "1.0.0",
        checked_at: new Date().toISOString(),
        error: "",
        details: isWiki
          ? { kind: GRAPH_MEMORY_PROTOCOL.providerId, pages: store.wanderWiki.pages.length }
          : provider === "openviking"
            ? { kind: "openviking", auth_mode: "local", ready_checks: { storage: true } }
            : null,
      },
    };
  }

  // Six-platform IM update / delete / pairing
  const imPlatformMatch = pathname.match(/^\/api\/messaging\/platforms\/([^/]+)$/);
  if (imPlatformMatch) {
    const platformId = decodeURIComponent(imPlatformMatch[1]!);
    const found = store.messagingPlatforms.find((p) => p.id === platformId);
    if (!found) {
      throw new Error(`HTTP 404: messaging platform ${platformId} not found`);
    }
    if (method === "PUT") {
      const envPatch =
        body.env && typeof body.env === "object" && !Array.isArray(body.env)
          ? (body.env as Record<string, unknown>)
          : {};
      const clearEnv = Array.isArray(body.clear_env) ? body.clear_env.map(String) : [];
      updatePlatformEnv(store, found, envPatch, clearEnv);
      const nextEnabled = typeof body.enabled === "boolean" ? body.enabled : true;
      found.enabled = nextEnabled;
      const requiredVars = found.env_vars.filter((v) => v.required);
      found.configured =
        requiredVars.length > 0
          ? requiredVars.every((v) => v.is_set)
          : Object.keys(envPatch).length > 0 || (clearEnv.length === 0 && found.configured);
      found.state = nextEnabled && found.configured ? "connected" : "disabled";
      found.updated_at = new Date().toISOString();
      if (store.status.gateway_platforms) {
        store.status.gateway_platforms[platformId] = {
          state: found.state,
          error_code: null,
          error_message: null,
          updated_at: found.updated_at,
        };
      }
      return {
        handled: true,
        data: {
          ok: true,
          platform: platformId,
          hot_served: true,
          live: { applied: true, state: found.state, detail: `${found.name} 演示配置已生效` },
        },
      };
    }
    if (method === "DELETE") {
      found.enabled = false;
      found.configured = false;
      found.state = "disabled";
      found.home_channel = null;
      for (const field of found.env_vars) {
        syncEnvKey(store, field.key, null, "messaging");
        syncImPlatformPrefs(store, platformId, field.key, null);
        field.is_set = false;
        field.redacted_value = null;
      }
      if (platformId === "feishu") {
        store.imFeishuAllowAllUsers = false;
        store.imFeishuAllowedUsers = "";
        store.imFeishuGroupPolicy = "disabled";
      }
      const deletedPrefs = store.v111.imPlatformSettings[platformId];
      if (deletedPrefs) {
        deletedPrefs.allowAllUsers = false;
        deletedPrefs.allowedUsers = "";
        deletedPrefs.openToAll = false;
        deletedPrefs.dmPolicy = "pairing";
        deletedPrefs.groupPolicy =
          platformId === "feishu" || platformId === "weixin" ? "disabled" : "pairing";
      }
      return {
        handled: true,
        data: {
          ok: true,
          platform: platformId,
          hot_served: true,
          live: { applied: true, state: "disabled", detail: `${found.name} 演示凭证已清除` },
        },
      };
    }
  }

  if (pathname === "/api/pairing" && method === "GET") {
    const platformFilter = (url.searchParams.get("platform") ?? "").trim().toLowerCase();
    if (!platformFilter) {
      return { handled: true, data: clone(store.v111.pairing) };
    }
    return {
      handled: true,
      data: {
        pending: clone(store.v111.pairing.pending.filter((p) => p.platform === platformFilter)),
        approved: clone(store.v111.pairing.approved.filter((a) => a.platform === platformFilter)),
      },
    };
  }
  if (pathname === "/api/pairing/approve" && method === "POST") {
    const requestId = String(body.request_id || "").trim();
    const idx = store.v111.pairing.pending.findIndex((item) => item.request_id === requestId);
    if (idx >= 0) {
      const [item] = store.v111.pairing.pending.splice(idx, 1);
      if (item) {
        store.v111.pairing.approved.push({
          platform: item.platform,
          user_id: item.user_id,
          user_name: item.user_name,
        });
      }
    }
    return { handled: true, data: { ok: true } };
  }
  if (pathname === "/api/pairing/deny" && method === "POST") {
    const requestId = String(body.request_id || "").trim();
    store.v111.pairing.pending = store.v111.pairing.pending.filter(
      (item) => item.request_id !== requestId,
    );
    return { handled: true, data: { ok: true } };
  }

  // Webapp / LAN access
  if (pathname === "/api/webapp-access/status" && method === "GET") {
    return { handled: true, data: clone(store.v111.webappAccessStatus) };
  }
  if (pathname.startsWith("/api/webapp-access/") && method === "POST") {
    const status = store.v111.webappAccessStatus;
    if (pathname.endsWith("/start")) {
      const nextMode = body.mode === "public" ? "public" : "lan";
      const nextPort =
        typeof body.port === "number" && Number.isInteger(body.port) && body.port > 0
          ? body.port
          : status.port;
      const nextProvider = body.auth_mode === "nous" ? "nous" : "basic";
      status.enabled = true;
      status.mode = nextMode;
      status.port = nextPort;
      status.restart_required = false;
      if (nextProvider === "basic") {
        status.basic_auth_configured = true;
        if (typeof body.username === "string" && body.username.trim()) {
          status.basic_auth_username = body.username.trim();
        }
      }
      if (nextMode === "public" && typeof body.public_url === "string" && body.public_url.trim()) {
        status.public_url = body.public_url.trim();
      }
      const lanHost = status.lan_address?.trim() || "192.168.50.18";
      const liveUrl =
        nextMode === "public" ? `http://127.0.0.1:${nextPort}` : `http://${lanHost}:${nextPort}`;
      status.gateway = {
        ...status.gateway,
        state: "serving",
        url: liveUrl,
        bind_host: nextMode === "public" ? "127.0.0.1" : "0.0.0.0",
        public_url: nextMode === "public" ? status.public_url : "",
        auth_required: true,
        auth_verified: true,
        auth_providers: [nextProvider],
      };
    } else if (pathname.endsWith("/password")) {
      status.basic_auth_configured = true;
      if (typeof body.username === "string" && body.username.trim()) {
        status.basic_auth_username = body.username.trim();
      }
    } else if (pathname.endsWith("/stop") || pathname.endsWith("/reset")) {
      status.enabled = false;
      status.gateway = {
        ...status.gateway,
        state: "off",
        url: null,
        bind_host: "127.0.0.1",
        auth_required: true,
        auth_verified: false,
        auth_providers: [],
      };
    }
    return { handled: true, data: { ok: true, ...clone(status) } };
  }

  return { handled: false };
}
