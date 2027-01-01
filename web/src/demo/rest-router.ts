import type { AttachmentUploadResult } from "@hermes/protocol";
import {
  emitDemoNotice,
  isDemoEmbedMode,
  isWebDemoBuild,
  type DemoParser,
  type DemoTransportHooks,
} from "./flag";
import { DEMO_WORKSPACE_ROOT } from "./fixtures/media";
import { toMessagesResponse } from "./fixtures/sessions";
import type { DemoKanbanEventBus } from "./kanban-events";
import {
  handleArtifactRoute,
  handleCronRoute,
  handleDashboardPluginsRoute,
  handleKanbanRoute,
} from "./rest-domains";
import { handleV111DomainRoute } from "./rest-v111-domains";
import { handleWanderWikiRoute } from "./rest-wander-wiki";
import type { DemoStore } from "./store";

export interface DemoUnhandledRouteHit {
  readonly method: string;
  readonly pathname: string;
  readonly ts: number;
}

declare global {
  interface Window {
    __HERMES_DEMO_UNHANDLED__?: DemoUnhandledRouteHit[];
  }
}

export const MAX_UNHANDLED_DEMO_HITS = 200;

function recordUnhandledDemoRoute(method: string, pathname: string): void {
  if (typeof window === "undefined") return;
  const hit: DemoUnhandledRouteHit = { method, pathname, ts: Date.now() };
  if (!Array.isArray(window.__HERMES_DEMO_UNHANDLED__)) {
    window.__HERMES_DEMO_UNHANDLED__ = [];
  }
  const list = window.__HERMES_DEMO_UNHANDLED__;
  while (list.length >= MAX_UNHANDLED_DEMO_HITS) {
    list.shift();
  }
  list.push(hit);
  if (window.parent !== window && (isDemoEmbedMode() || isWebDemoBuild())) {
    try {
      window.parent.postMessage(
        { type: "hermes-demo:unhandled", method, pathname },
        window.location.origin,
      );
    } catch {
      // Ignore cross-origin parent frame restrictions.
    }
  }
}

function parseJsonBody(body: BodyInit | null | undefined): Record<string, unknown> {
  if (typeof body !== "string" || !body.trim()) return {};
  try {
    const parsed = JSON.parse(body);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function deepMerge(target: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...target };
  for (const [k, v] of Object.entries(patch)) {
    if (v && typeof v === "object" && !Array.isArray(v) && out[k] && typeof out[k] === "object" && !Array.isArray(out[k])) {
      out[k] = deepMerge(out[k] as Record<string, unknown>, v as Record<string, unknown>);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function createDemoTransportHooks(
  store: DemoStore,
  kanbanBus: DemoKanbanEventBus,
): DemoTransportHooks {
  async function dispatch(rawPath: string, init?: RequestInit): Promise<unknown> {
    const method = (init?.method ?? "GET").toUpperCase();
    const url = new URL(rawPath, "http://demo.hermes.local");
    const pathname = url.pathname;
    const body = parseJsonBody(init?.body);

    // Health & version & status
    if (pathname === "/api/version" || pathname === "/api/health") {
      return { version: store.status.version, name: "hermes-demo-sandbox", ok: true };
    }
    if (pathname === "/api/status") {
      return clone(store.status);
    }
    if (
      pathname.startsWith("/api/dashboard/plugins/") ||
      pathname.startsWith("/api/dashboard/agent-plugins/")
    ) {
      return handleDashboardPluginsRoute(pathname, method, body);
    }

    // WanderMemory (/knowledge) plugin routes
    const wikiResult = handleWanderWikiRoute(store, pathname, method, url, body);
    if (wikiResult.handled) {
      return wikiResult.data;
    }

    // v1.1.1 domain routes (Doubao voice, MCP per-tool filter, Official Skills Hub,
    // Computer Use, Global Proxy, Health Config Issues, 6-platform IM & pairing)
    const v111Result = handleV111DomainRoute(store, pathname, method, url, body);
    if (v111Result.handled) {
      return v111Result.data;
    }

    // Kanban plugin
    if (pathname.startsWith("/api/plugins/kanban")) {
      const subpath = pathname.slice("/api/plugins/kanban".length) || "/";
      return handleKanbanRoute(store, kanbanBus, subpath, method, url, body);
    }

    // Artifacts
    if (pathname.startsWith("/api/artifacts")) {
      return handleArtifactRoute(store, pathname, method, url, body);
    }

    // Sessions
    if (pathname === "/api/sessions" && method === "GET") {
      const profile = url.searchParams.get("profile");
      const includeArchived = url.searchParams.get("include_archived") === "true";
      const sessions = store.listSessions(profile, includeArchived);
      return { sessions, total: sessions.length, limit: 100, offset: 0, has_more: false };
    }
    if (pathname === "/api/sessions/search" && method === "GET") {
      const q = (url.searchParams.get("q") ?? "").trim().toLowerCase();
      const results = Array.from(store.sessions.values())
        .filter((rec) => !q || `${rec.summary.title ?? ""}\n${rec.summary.preview ?? ""}`.toLowerCase().includes(q))
        .map((rec) => ({
          session_id: rec.summary.id,
          snippet: rec.summary.preview ?? rec.summary.title ?? "",
          role: "assistant",
          source: rec.summary.source ?? "gui",
          model: rec.summary.model,
          session_started: rec.summary.started_at,
        }));
      return { results };
    }
    const sessMsgMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/messages$/);
    if (sessMsgMatch && method === "GET") {
      const id = decodeURIComponent(sessMsgMatch[1]!);
      const rec = store.sessions.get(id);
      if (!rec) return { session_id: id, profile: "default", messages: [], ui_messages: [] };
      return clone(toMessagesResponse(rec));
    }
    const sessArchiveMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/archive$/);
    if (sessArchiveMatch) {
      const id = decodeURIComponent(sessArchiveMatch[1]!);
      if (method === "DELETE") store.archivedSessions.delete(id);
      else store.archivedSessions.add(id);
      return { ok: true, session_id: id, archived: method !== "DELETE" };
    }
    const sessReadMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/read$/);
    if (sessReadMatch) {
      const id = decodeURIComponent(sessReadMatch[1]!);
      const rec = store.sessions.get(id);
      if (rec) rec.summary.unread = false;
      return { ok: true };
    }
    const sessMatch = pathname.match(/^\/api\/sessions\/([^/]+)$/);
    if (sessMatch) {
      const id = decodeURIComponent(sessMatch[1]!);
      const rec = store.sessions.get(id);
      if (method === "GET") {
        if (!rec) throw new Error(`HTTP 404: session ${id} not found`);
        return { ...clone(rec.summary), route: clone(rec.route) };
      }
      if (method === "PATCH") {
        if (rec && typeof body.title === "string") rec.summary.title = body.title;
        return { ok: true };
      }
      if (method === "DELETE") {
        store.sessions.delete(id);
        return { ok: true, deleted: true };
      }
    }
    if (pathname.startsWith("/__hermes_session_log/")) {
      const id = decodeURIComponent(pathname.slice("/__hermes_session_log/".length));
      const rec = store.sessions.get(id);
      return rec ? clone(toMessagesResponse(rec)) : { session_id: id, messages: [] };
    }

    // Media
    if (pathname === "/api/media") {
      const mediaPath = url.searchParams.get("path") ?? "";
      const dataUrl = store.mediaFiles.get(mediaPath);
      if (!dataUrl) throw new Error(`HTTP 404: media ${mediaPath} not found`);
      return { data_url: dataUrl };
    }

    // Profiles & Soul
    if (pathname === "/api/profiles" && method === "GET") {
      return { profiles: clone(store.profiles) };
    }
    if (pathname === "/api/profiles" && method === "POST") {
      const name = String(body.name || "").trim();
      if (!name) throw new Error("HTTP 400: profile name required");
      if (!store.profiles.some((p) => p.name === name)) {
        store.profiles.push({
          name,
          path: `/demo/.hermes/profiles/${name}`,
          is_default: false,
          model: String(body.model || "deepseek-flash"),
          provider: String(body.provider || "deepseek"),
          has_env: true,
          skill_count: 4,
          gateway_running: true,
          description: String(body.description || "演示模式新建智能体档案"),
          description_auto: false,
          distribution_name: null,
          distribution_version: null,
          distribution_source: null,
          has_alias: false,
        });
        store.roster.push({
          name,
          is_default: false,
          display_name: name,
          description: String(body.description || "演示模式新建智能体档案"),
          model: String(body.model || "deepseek-flash"),
          provider: String(body.provider || "deepseek"),
          has_avatar: false,
          ui_meta: null,
          ui_meta_revisions: {},
          canonical_session: null,
        });
      }
      return { ok: true, name, path: `/demo/.hermes/profiles/${name}`, hub_installs: [] };
    }
    if (pathname === "/api/profiles/active") {
      return { active: store.activeProfile, current: store.activeProfile };
    }
    const profileModelMatch = pathname.match(/^\/api\/profiles\/([^/]+)\/model$/);
    if (profileModelMatch && method === "PUT") {
      const name = decodeURIComponent(profileModelMatch[1]!);
      const provider = String(body.provider || "").trim();
      const model = String(body.model || "").trim();
      const prof = store.profiles.find((p) => p.name === name);
      if (prof) {
        if (provider) prof.provider = provider;
        if (model) prof.model = model;
      }
      const row = store.roster.find((r) => r.name === name);
      if (row) {
        if (provider) row.provider = provider;
        if (model) row.model = model;
      }
      if (name === store.activeProfile && model) {
        store.modelInfo = { ...store.modelInfo, model, ...(provider ? { provider } : {}) };
      }
      return { ok: true, provider: provider || prof?.provider || "deepseek", model: model || prof?.model || "deepseek-flash" };
    }
    const soulMatch = pathname.match(/^\/api\/profiles\/([^/]+)\/soul$/);
    if (soulMatch) {
      const profile = decodeURIComponent(soulMatch[1]!);
      if (method === "GET") {
        const content = store.soulByProfile[profile] ?? "";
        return { content, exists: content.length > 0 };
      }
      if (method === "PUT") {
        store.soulByProfile[profile] = String(body.content ?? "");
        return { ok: true };
      }
    }

    // Config, Model, MoA, Env, OAuth
    if (pathname === "/api/config") {
      if (method === "PUT") {
        const patch = (body.config && typeof body.config === "object" ? body.config : body) as Record<string, unknown>;
        store.config = deepMerge(store.config, patch);
        const nextModelCfg = (store.config.model && typeof store.config.model === "object"
          ? store.config.model
          : null) as Record<string, unknown> | null;
        if (nextModelCfg) {
          const nextModel = typeof nextModelCfg.default === "string" && nextModelCfg.default.trim()
            ? nextModelCfg.default.trim()
            : store.modelInfo.model;
          const nextProvider = typeof nextModelCfg.provider === "string" && nextModelCfg.provider.trim()
            ? nextModelCfg.provider.trim()
            : store.modelInfo.provider;
          store.modelInfo = {
            ...store.modelInfo,
            model: nextModel,
            provider: nextProvider,
          };
        }
        return { ok: true };
      }
      return clone(store.config);
    }
    if (pathname === "/api/model/info") {
      return clone(store.modelInfo);
    }
    if (pathname === "/api/model/moa") {
      if (method === "PUT") {
        store.moaConfig = { ...store.moaConfig, ...(body as Record<string, never>) };
      }
      return clone(store.moaConfig);
    }
    if (pathname === "/api/env/reveal" && method === "POST") {
      const key = String(body.key || "").trim();
      const value = store.revealedEnvValues.get(key) ?? (store.envVars[key]?.is_set ? "sk-demo-placeholder-key" : "");
      return { value };
    }
    if (pathname === "/api/env") {
      if (method === "PUT") {
        const key = String(body.key || "").trim();
        const value = String(body.value ?? "").trim();
        if (key) {
          if (value) {
            const redacted = value.length > 10
              ? `${value.slice(0, 6)}****${value.slice(-4)}`
              : "sk-demo-****";
            store.revealedEnvValues.set(key, value);
            const prev = store.envVars[key];
            store.envVars[key] = {
              is_set: true,
              redacted_value: redacted,
              description: prev?.description ?? `${key}（演示内存占位）`,
              url: prev?.url ?? null,
              category: prev?.category ?? "provider",
              is_password: prev?.is_password ?? true,
              tools: prev?.tools ?? ["chat"],
              advanced: prev?.advanced ?? false,
              provider: prev?.provider,
              provider_label: prev?.provider_label,
            };
          } else {
            store.revealedEnvValues.delete(key);
            if (store.envVars[key]) {
              store.envVars[key] = { ...store.envVars[key]!, is_set: false, redacted_value: null };
            }
          }
        }
        return { ok: true };
      }
      if (method === "DELETE") {
        const key = String(body.key || "").trim();
        if (key) {
          store.revealedEnvValues.delete(key);
          if (store.envVars[key]) {
            store.envVars[key] = { ...store.envVars[key]!, is_set: false, redacted_value: null };
          }
        }
        return { ok: true };
      }
      return clone(store.envVars);
    }
    if (pathname === "/api/providers/oauth") {
      return { providers: [] };
    }

    // Capabilities & Toolsets
    if (pathname === "/api/tools/toolsets" && method === "GET") {
      return clone(store.toolsets);
    }
    const toolsetConfigMatch = pathname.match(/^\/api\/tools\/toolsets\/([^/]+)\/config$/);
    if (toolsetConfigMatch && method === "GET") {
      const name = decodeURIComponent(toolsetConfigMatch[1]!);
      return clone(store.toolsetConfigs[name] ?? { name, has_category: false, providers: [] });
    }
    const toolsetModelsMatch = pathname.match(/^\/api\/tools\/toolsets\/([^/]+)\/models$/);
    if (toolsetModelsMatch && method === "GET") {
      return {
        name: decodeURIComponent(toolsetModelsMatch[1]!),
        has_models: true,
        provider: "dashscope",
        models: [
          { id: "wanx-v2", display: "通义万相 V2（封面与配图）", speed: "fast", strengths: "高对比版式与中文海报", price: "演示占位" },
        ],
        current: "wanx-v2",
        default: "wanx-v2",
      };
    }

    // Skills
    if (pathname === "/api/skills" && method === "GET") {
      if (url.searchParams.get("include_meta") === "true") {
        return { skills: clone(store.skills), opt_out_bundled_skills: false };
      }
      return clone(store.skills);
    }
    if (pathname === "/api/skills/sync" && method === "POST") {
      return {
        ok: true,
        profile: url.searchParams.get("profile") || "default",
        copied: [],
        updated: [],
        skipped: store.skills.length,
        opt_out_bundled_skills: false,
      };
    }
    if (pathname === "/api/skills/bundled") {
      const bundled = store.skills.filter((s) => s.provenance === "bundled");
      return {
        off: false,
        total: bundled.length,
        enabled: bundled.filter((s) => s.enabled).length,
        restore_disabled: [],
        essential: ["desktop-code-review"],
      };
    }
    if (pathname === "/api/skills/content") {
      const name = url.searchParams.get("name") || String(body.name || "");
      if (method === "PUT") {
        store.skillContents[name] = String(body.content ?? "");
        return { success: true, message: "已在演示内存中更新技能内容" };
      }
      return {
        name,
        content: store.skillContents[name] ?? `# ${name}\n\n演示技能说明。`,
        path: `/demo/.hermes/skills/${name}/SKILL.md`,
      };
    }
    if (pathname === "/api/skills/toggle" && method === "PUT") {
      const name = String(body.name || "");
      const skill = store.skills.find((s) => s.name === name);
      if (skill) skill.enabled = typeof body.enabled === "boolean" ? body.enabled : !skill.enabled;
      return { ok: true, enabled: skill?.enabled ?? true };
    }
    if (pathname === "/api/skills/lock" && method === "PUT") {
      const name = String(body.name || "");
      const skill = store.skills.find((s) => s.name === name);
      if (skill) skill.locked = Boolean(body.locked);
      return { ok: true, name, locked: Boolean(skill?.locked) };
    }

    // MCP
    if (pathname === "/api/mcp-servers" && method === "GET") {
      return {
        summary: { total: store.mcpServers.length, enabled: store.mcpServers.filter((s) => s.enabled).length },
        servers: store.mcpServers.map((s) => ({ name: s.name, enabled: s.enabled })),
      };
    }
    if (pathname === "/api/mcp/servers" && method === "GET") {
      return { servers: clone(store.mcpServers) };
    }
    if (pathname === "/api/mcp/servers" && method === "POST") {
      const created = {
        name: String(body.name || store.nextId("mcp")),
        transport: body.url ? "http" : "stdio",
        url: typeof body.url === "string" ? body.url : null,
        command: typeof body.command === "string" ? body.command : null,
        args: Array.isArray(body.args) ? (body.args as string[]) : [],
        env: {},
        auth: typeof body.auth === "string" ? body.auth : null,
        enabled: true,
        tools: null,
        source: "config",
      };
      store.mcpServers.push(created);
      return clone(created);
    }
    const mcpActionMatch = pathname.match(/^\/api\/mcp\/servers\/([^/]+)\/(enabled|test)$/);
    if (mcpActionMatch) {
      const name = decodeURIComponent(mcpActionMatch[1]!);
      const action = mcpActionMatch[2]!;
      const server = store.mcpServers.find((s) => s.name === name);
      if (action === "enabled" && method === "PUT") {
        if (server) server.enabled = Boolean(body.enabled);
        return { ok: true, name, enabled: Boolean(server?.enabled) };
      }
      if (action === "test" && method === "POST") {
        return {
          ok: true,
          error: null,
          tools: clone(store.mcpToolsByServer[name] ?? [{ name: "ping", description: "演示模拟连接成功（18ms）" }]),
        };
      }
    }
    const mcpDeleteMatch = pathname.match(/^\/api\/mcp\/servers\/([^/]+)$/);
    if (mcpDeleteMatch && method === "DELETE") {
      const name = decodeURIComponent(mcpDeleteMatch[1]!);
      store.mcpServers = store.mcpServers.filter((s) => s.name !== name);
      return { ok: true };
    }

    // Memory & Pending Memory
    if (pathname === "/api/memory" && method === "GET") {
      store.memoryProviders.pending_count = store.pendingMemory.length;
      return clone(store.memoryProviders);
    }
    if (pathname === "/api/memory/pending" && method === "GET") {
      return { write_approval: true, items: clone(store.pendingMemory) };
    }
    if (pathname.startsWith("/api/memory/pending/") && method === "POST") {
      const ids = Array.isArray(body.ids) ? (body.ids as string[]) : [];
      const isApprove = pathname.endsWith("/approve");
      const targetIds = ids.length ? new Set(ids) : new Set(store.pendingMemory.map((item) => item.id));
      let count = 0;
      const kept: typeof store.pendingMemory = [];
      for (const item of store.pendingMemory) {
        if (!targetIds.has(item.id)) {
          kept.push(item);
          continue;
        }
        count += 1;
        if (isApprove) {
          for (const op of item.operations) {
            if (op.target === "memory" && op.after) {
              store.memoryInfo.memory.entries.push({
                index: store.memoryInfo.memory.entries.length,
                content: op.after,
              });
            }
          }
        }
      }
      store.pendingMemory = kept;
      store.syncMemoryMetadata();
      return {
        ok: true,
        applied: isApprove ? count : 0,
        discarded: isApprove ? 0 : count,
        failed: [],
        warnings: [],
        remaining: store.pendingMemory.length,
      };
    }

    // Cron
    if (pathname.startsWith("/api/cron/")) {
      return handleCronRoute(store, pathname, method, url, body);
    }

    // Messaging & Pairing
    if (pathname === "/api/messaging/platforms" && method === "GET") {
      return { platforms: clone(store.messagingPlatforms) };
    }
    if (pathname === "/api/messaging/channels" && method === "GET") {
      const platformFilter = url.searchParams.get("platform")?.trim().toLowerCase() || "";
      const profileName = url.searchParams.get("profile")?.trim() || store.activeProfile || "default";
      const rows = store.messagingPlatforms
        .filter((p) => !platformFilter || p.id.toLowerCase() === platformFilter)
        .map((p) => ({
          platform: p.id,
          name: p.name,
          home_channel: p.home_channel
            ? {
                chat_id: p.home_channel.chat_id,
                name: p.home_channel.name || p.home_channel.chat_id,
                thread_id: null,
                source: "explicit",
              }
            : null,
          reachability: {
            cron: Boolean(p.configured && p.home_channel),
            send_message: Boolean(p.configured && p.home_channel),
            notices: Boolean(p.configured && p.home_channel),
          },
          reasons: {},
          candidates: p.home_channel
            ? [
                {
                  chat_id: p.home_channel.chat_id,
                  thread_id: null,
                  name: p.home_channel.name || p.home_channel.chat_id,
                  chat_type: p.id === "feishu" ? "group" : "direct",
                  session_id: null,
                  reachability: { cron: true, send_message: true, notices: true },
                  reasons: {},
                },
              ]
            : [],
        }));
      return { profile: profileName, platforms: rows };
    }
    if (pathname === "/api/messaging/home-channel") {
      const profileName = url.searchParams.get("profile")?.trim() || store.activeProfile || "default";
      const platformId = String(body.platform || url.searchParams.get("platform") || "feishu").trim();
      const found = store.messagingPlatforms.find((p) => p.id === platformId);
      if (method === "DELETE") {
        if (found) found.home_channel = null;
        return {
          ok: true,
          profile: profileName,
          platform: platformId,
          home_channel: null,
          reachability: { cron: false, send_message: false, notices: false },
          reasons: { cron: "home_unset" },
          hot_served: true,
          live: { applied: true, state: "connected", detail: "演示主通道已清除" },
        };
      }
      const chatId = String(body.chat_id || found?.home_channel?.chat_id || "oc_demo_ops_group");
      const name = String(body.name || found?.home_channel?.name || "产品与运营日常群");
      if (found) found.home_channel = { chat_id: chatId, name, platform: platformId };
      return {
        ok: true,
        profile: profileName,
        platform: platformId,
        home_channel: { chat_id: chatId, name, thread_id: null, source: "explicit" },
        reachability: { cron: true, send_message: true, notices: true },
        reasons: {},
        hot_served: true,
        live: { applied: true, state: "connected", detail: "演示主通道已更新" },
      };
    }
    const imTestMatch = pathname.match(/^\/api\/messaging\/platforms\/([^/]+)\/test$/);
    if (imTestMatch && method === "POST") {
      const id = decodeURIComponent(imTestMatch[1]!);
      const found = store.messagingPlatforms.find((p) => p.id === id);
      const ok = Boolean(found?.configured && found?.enabled);
      return {
        ok,
        message: ok
          ? `${found!.name} 演示通道连通正常（模拟延迟 24ms）`
          : `${found?.name ?? id} 尚未在演示中保存凭据，可先填写配置并启用`,
        state: found?.state ?? "disabled",
        ...(id === "telegram" && ok ? { auth_posture: "allowlist" } : {}),
      };
    }

    // Analytics
    if (pathname === "/api/analytics/usage") {
      const days = Math.max(1, Math.min(90, Number(url.searchParams.get("days") || 30)));
      const sliced = store.analytics.daily.slice(-Math.min(days, store.analytics.daily.length));
      return { ...clone(store.analytics), period_days: days, daily: sliced };
    }

    // Filesystem listing for virtual demo workspace
    if (pathname === "/api/fs/list") {
      const entries = Array.from(store.workspaceFiles.keys()).map((rel) => ({
        name: rel,
        path: `${DEMO_WORKSPACE_ROOT}/${rel}`,
        is_dir: false,
      }));
      return { path: DEMO_WORKSPACE_ROOT, parent: "/demo/workspace", home: "/demo", entries };
    }

    // Logs & Dashboard themes
    if (pathname === "/api/logs") {
      return {
        file: "/demo/.hermes/logs/gateway.log",
        lines: [
          "[INFO] Hermes Demo Sandbox initialized (pure memory, 0 disk writes)",
          "[INFO] Loaded WanderMemory star-map (28 nodes), Doubao voice, 6 IM channels, Official Skills Hub",
        ],
      };
    }
    if (pathname === "/api/dashboard/themes") {
      return { themes: [{ name: "default", label: "默认主题" }], active: "default" };
    }

    // Catch-all safe fallback for any other auxiliary read/write — emit unhandled telemetry
    recordUnhandledDemoRoute(method, pathname);
    return { ok: true };
  }

  return {
    async fetchJSON<T>(path: string, init?: RequestInit, parser?: DemoParser<T>): Promise<T> {
      const data = await dispatch(path, init);
      return parser ? parser.parse(data) : (data as T);
    },
    async fetchMediaDataUrl(path: string): Promise<string> {
      const direct = store.mediaFiles.get(path);
      if (direct) return direct;
      try {
        const parsed = new URL(path, "http://demo.hermes.local");
        if (parsed.pathname === "/api/media") {
          const mediaPath = parsed.searchParams.get("path") ?? "";
          const found = store.mediaFiles.get(mediaPath);
          if (found) return found;
        }
        const artMatch = parsed.pathname.match(/^\/api\/artifacts\/([^/]+)\/versions\/(\d+)\/files\/(.+)$/);
        if (artMatch) {
          const slug = decodeURIComponent(artMatch[1]!);
          const version = Number(artMatch[2]);
          const filePath = decodeURIComponent(artMatch[3]!);
          const content = store.getArtifactContent(slug, version, filePath);
          if (content) {
            if (content.encoding === "base64") {
              return `data:${content.mime_type};base64,${content.content}`;
            }
            const encoded = typeof btoa === "function"
              ? btoa(unescape(encodeURIComponent(content.content)))
              : Buffer.from(content.content, "utf8").toString("base64");
            return `data:${content.mime_type};base64,${encoded}`;
          }
        }
      } catch {
        // Fall through to not-found error.
      }
      throw new Error(`演示媒体文件不存在：${path}`);
    },
    async uploadAttachmentFile(
      sessionId: string,
      file: File,
      onProgress?: (percent: number) => void,
    ): Promise<AttachmentUploadResult> {
      onProgress?.(50);
      const virtualPath = `/demo/uploads/${sessionId}/${file.name}`;
      onProgress?.(100);
      return {
        ok: true,
        filename: file.name,
        path: virtualPath,
        size: file.size,
        mime_type: file.type || "application/octet-stream",
      };
    },
    async uploadKanbanAttachment(taskId: string, _board: string, file: File): Promise<unknown> {
      emitDemoNotice(`演示模式已模拟上传附件「${file.name}」（仅保存在内存中）。`);
      return {
        id: store.nextId("att"),
        filename: file.name,
        stored_path: `/demo/kanban/${taskId}/${file.name}`,
        size: file.size,
      };
    },
  };
}
