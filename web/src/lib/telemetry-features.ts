// 51-feature closed-enum local aggregator for Schema v3 (`feature_usage_daily`).
//
// Strict 1:1 parity with `hermes-hub-infra/internal/telemetry/catalog.go:5-57` and
// `docs/PROTOCOL.md`. Never records custom names, prompts, URLs, session IDs,
// project IDs, or local paths. Zero writes in Demo Mode (H258), while opt-out is
// active, or before first-run onboarding finishes (#962).
import { isDemoMode } from "@/demo/flag";
import { queryClient } from "./query-client";
import { readSessionGroupingState } from "./session-folders";
import { canonicalChannelKey, isMobileSession, parseStatusPlatformChannelKey } from "./source-meta";
import {
  canRecordTelemetry,
  safeReadUiValue,
  safeRemoveUiValue,
  safeUiStoreGeneration,
  safeWriteUiValue,
} from "./telemetry-gate";
import { verifyWebappServing, type WebappAccessStatus } from "./webapp-access-api";
import { readWorkspaceProjects } from "./workspaces";

export const TELEMETRY_FEATURE_BUCKET_KEY = "hermes.telemetry-feature-bucket";
export const TELEMETRY_FEATURE_LAST_REPORTED_KEY = "hermes.telemetry-feature-usage-last-reported-at";
export const TELEMETRY_FEATURE_FLUSH_INTERVAL_MS = 60_000;
export const TELEMETRY_VISIT_DWELL_MS = 3_000;
export const MAX_FEATURE_COUNT = 9_999;
export const MAX_FEATURES_PER_REPORT = 60;

export type TelemetryFeatureGroup =
  | "workbench"
  | "collab"
  | "im"
  | "extensions"
  | "capabilities"
  | "system";

export type ItemCountBucket = "0" | "1" | "2-5" | "6+";
export type ProfileCountBucket = "1" | "2-3" | "4+";

const VALID_ITEM_COUNT_BUCKETS = new Set<string>(["0", "1", "2-5", "6+"]);

/**
 * Exact 51-item closed-enum catalog matching `hermes-hub-infra/internal/telemetry/catalog.go`.
 * - workbench: 15
 * - collab: 6
 * - im: 7
 * - extensions: 5
 * - capabilities: 10
 * - system: 8
 */
export const TELEMETRY_FEATURE_GROUPS = {
  chat_standard: "workbench",
  chat_btw: "workbench",
  chat_model_switch: "workbench",
  chat_slash_cmd: "workbench",
  chat_attachment: "workbench",
  chat_voice_stt: "workbench",
  chat_voice_tts: "workbench",
  chat_preview_files: "workbench",
  chat_preview_artifacts: "workbench",
  chat_preview_trace: "workbench",
  chat_preview_subagents: "workbench",
  chat_cmd_k: "workbench",
  chat_history: "workbench",
  chat_export: "workbench",
  chat_folders: "workbench",
  agents_multi: "collab",
  groups_chat: "collab",
  swarm_zerg: "collab",
  kanban: "collab",
  artifacts_hub: "collab",
  projects: "collab",
  im_feishu: "im",
  im_weixin: "im",
  im_dingtalk: "im",
  im_wecom: "im",
  im_qq: "im",
  im_home_channel: "im",
  mobile_web_access: "im",
  skills: "extensions",
  mcp: "extensions",
  plugins: "extensions",
  cron: "extensions",
  coding_agents: "extensions",
  model_oauth_sub: "capabilities",
  model_local_llm: "capabilities",
  model_speed_test: "capabilities",
  model_moa: "capabilities",
  model_context: "capabilities",
  web_search: "capabilities",
  browser_auto: "capabilities",
  image_gen: "capabilities",
  memory_builtin: "capabilities",
  memory_external: "capabilities",
  profiles_multi: "system",
  soul_persona: "system",
  backup_migration: "system",
  background_daemon: "system",
  demo_mode: "system",
  feedback_in_app: "system",
  analytics_local: "system",
  pe_console: "system",
} as const satisfies Record<string, TelemetryFeatureGroup>;

export type TelemetryFeatureId = keyof typeof TELEMETRY_FEATURE_GROUPS;

export const TELEMETRY_FEATURE_IDS = Object.freeze(
  Object.keys(TELEMETRY_FEATURE_GROUPS) as TelemetryFeatureId[],
);

export interface FeatureBucketEntry {
  used: number;
  visit: number;
  configured: boolean;
  bucket?: ItemCountBucket;
}

export interface TelemetryFeatureItem {
  feature_id: TelemetryFeatureId;
  feature_group: TelemetryFeatureGroup;
  used_count: number;
  visit_count: number;
  configured: boolean;
  item_count_bucket?: ItemCountBucket;
}

export interface FeatureSnapshotResult {
  items: TelemetryFeatureItem[];
  counts: Record<string, { used: number; visit: number }>;
}

export function isTelemetryFeatureId(value: unknown): value is TelemetryFeatureId {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(TELEMETRY_FEATURE_GROUPS, value);
}

export function clampFeatureCount(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return 0;
  return Math.min(MAX_FEATURE_COUNT, Math.trunc(value));
}

export function sanitizeItemCountBucket(value: unknown): ItemCountBucket | undefined {
  return typeof value === "string" && VALID_ITEM_COUNT_BUCKETS.has(value)
    ? (value as ItemCountBucket)
    : undefined;
}

export function toItemCountBucket(count: number): ItemCountBucket {
  if (!Number.isFinite(count) || count <= 0) return "0";
  if (count === 1) return "1";
  if (count <= 5) return "2-5";
  return "6+";
}

export function toProfileCountBucket(count: number): ProfileCountBucket | undefined {
  if (!Number.isFinite(count) || count < 1) return undefined;
  if (count === 1) return "1";
  if (count <= 3) return "2-3";
  return "4+";
}

let memoryBucket = new Map<TelemetryFeatureId, FeatureBucketEntry>();
let hydratedGeneration = -1;
let dirty = false;
let persistTimer: ReturnType<typeof setTimeout> | null = null;
let lifecycleInstalled = false;

function cancelPersistTimer(): void {
  if (persistTimer !== null) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
}

function hydrateFromUiStoreIfNeeded(): void {
  if (isDemoMode()) return;
  const currentGen = safeUiStoreGeneration();
  if (hydratedGeneration === currentGen) return;
  hydratedGeneration = currentGen;
  memoryBucket = new Map();
  dirty = false;
  cancelPersistTimer();

  const raw = safeReadUiValue<unknown>(TELEMETRY_FEATURE_BUCKET_KEY, null);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!isTelemetryFeatureId(key) || !value || typeof value !== "object" || Array.isArray(value)) continue;
    const entry = value as Record<string, unknown>;
    const used = clampFeatureCount(entry.used);
    const visit = clampFeatureCount(entry.visit);
    const configured = entry.configured === true;
    const bucket = sanitizeItemCountBucket(entry.bucket);
    if (used === 0 && visit === 0 && !configured && bucket === undefined) continue;
    memoryBucket.set(key, { used, visit, configured, ...(bucket ? { bucket } : {}) });
  }
}

function serializeBucket(): Record<string, FeatureBucketEntry> {
  const out: Record<string, FeatureBucketEntry> = {};
  for (const [id, entry] of memoryBucket) {
    if (entry.used === 0 && entry.visit === 0 && !entry.configured && entry.bucket === undefined) continue;
    out[id] = {
      used: clampFeatureCount(entry.used),
      visit: clampFeatureCount(entry.visit),
      configured: entry.configured === true,
      ...(entry.bucket ? { bucket: entry.bucket } : {}),
    };
  }
  return out;
}

export function flushFeatureTelemetryBucket(): void {
  cancelPersistTimer();
  if (!dirty || !canRecordTelemetry()) return;
  if (hydratedGeneration !== safeUiStoreGeneration()) return;
  dirty = false;
  safeWriteUiValue(TELEMETRY_FEATURE_BUCKET_KEY, serializeBucket());
}

function ensureLifecycleFlush(): void {
  if (lifecycleInstalled || typeof window === "undefined") return;
  lifecycleInstalled = true;
  window.addEventListener("pagehide", flushFeatureTelemetryBucket);
  window.addEventListener("beforeunload", flushFeatureTelemetryBucket);
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") flushFeatureTelemetryBucket();
    });
  }
}

function schedulePersist(): void {
  dirty = true;
  ensureLifecycleFlush();
  if (persistTimer !== null) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    flushFeatureTelemetryBucket();
  }, TELEMETRY_FEATURE_FLUSH_INTERVAL_MS);
}

function ensureEntry(featureId: TelemetryFeatureId): FeatureBucketEntry {
  let entry = memoryBucket.get(featureId);
  if (!entry) {
    entry = { used: 0, visit: 0, configured: false };
    memoryBucket.set(featureId, entry);
  }
  return entry;
}

/** Record a real user interaction for one of the 51 closed-enum features. */
export function recordFeatureUsed(
  featureId: TelemetryFeatureId,
  itemCountBucket?: ItemCountBucket,
): void {
  if (!isTelemetryFeatureId(featureId) || !canRecordTelemetry()) return;
  hydrateFromUiStoreIfNeeded();
  const entry = ensureEntry(featureId);
  entry.used = clampFeatureCount(entry.used + 1);
  const bucket = sanitizeItemCountBucket(itemCountBucket);
  if (bucket !== undefined) entry.bucket = bucket;
  schedulePersist();
}

/** Record a valid page visit (>= 3s dwell on a canonical route). */
export function recordFeatureVisit(featureId: TelemetryFeatureId): void {
  if (!isTelemetryFeatureId(featureId) || !canRecordTelemetry()) return;
  hydrateFromUiStoreIfNeeded();
  const entry = ensureEntry(featureId);
  entry.visit = clampFeatureCount(entry.visit + 1);
  schedulePersist();
}

/** Update configured state (and optional coarse scale bucket) for a feature. */
export function setFeatureConfigured(
  featureId: TelemetryFeatureId,
  configured: boolean,
  itemCountBucket?: ItemCountBucket,
): void {
  if (!isTelemetryFeatureId(featureId) || !canRecordTelemetry()) return;
  hydrateFromUiStoreIfNeeded();
  const nextConfigured = configured === true;
  const bucket = sanitizeItemCountBucket(itemCountBucket);
  const existing = memoryBucket.get(featureId);
  if (!existing && !nextConfigured && bucket === undefined) return;
  const entry = existing ?? ensureEntry(featureId);
  if (entry.configured === nextConfigured && (bucket === undefined || entry.bucket === bucket)) {
    return;
  }
  entry.configured = nextConfigured;
  if (bucket !== undefined) entry.bucket = bucket;
  schedulePersist();
}

/** Immediately wipe in-memory + persisted feature counters and cursor (opt-out). */
export function clearFeatureTelemetryState(): void {
  cancelPersistTimer();
  memoryBucket.clear();
  dirty = false;
  hydratedGeneration = safeUiStoreGeneration();
  if (!isDemoMode()) {
    safeRemoveUiValue(TELEMETRY_FEATURE_BUCKET_KEY);
    safeRemoveUiValue(TELEMETRY_FEATURE_LAST_REPORTED_KEY);
  }
}

/** Build deterministic, server-validated feature list plus flushed count snapshot. */
export function snapshotFeatureTelemetryForReport(): FeatureSnapshotResult {
  if (!canRecordTelemetry()) return { items: [], counts: {} };
  hydrateFromUiStoreIfNeeded();
  const items: TelemetryFeatureItem[] = [];
  const counts: Record<string, { used: number; visit: number }> = {};
  const ids = [...memoryBucket.keys()].sort();
  for (const id of ids) {
    if (items.length >= MAX_FEATURES_PER_REPORT) break;
    if (!isTelemetryFeatureId(id)) continue;
    const entry = memoryBucket.get(id);
    if (!entry) continue;
    const used = clampFeatureCount(entry.used);
    const visit = clampFeatureCount(entry.visit);
    const configured = entry.configured === true;
    if (used === 0 && visit === 0 && !configured) continue;
    const item: TelemetryFeatureItem = {
      feature_id: id,
      feature_group: TELEMETRY_FEATURE_GROUPS[id],
      used_count: used,
      visit_count: visit,
      configured,
      ...(entry.bucket ? { item_count_bucket: entry.bucket } : {}),
    };
    items.push(item);
    if (used > 0 || visit > 0) {
      counts[id] = { used, visit };
    }
  }
  return { items, counts };
}

/**
 * Subtract flushed counts ONLY after the server confirmed HTTP 200 `{}` and
 * `toggleEpoch` has not changed. Preserves any events recorded while the POST
 * was in flight and retains `configured` state for subsequent daily snapshots.
 */
export function acknowledgeFeatureTelemetryFlushed(
  flushedCounts: Readonly<Record<string, { used: number; visit: number }>>,
): void {
  if (!canRecordTelemetry()) return;
  hydrateFromUiStoreIfNeeded();
  for (const [id, delta] of Object.entries(flushedCounts)) {
    if (!isTelemetryFeatureId(id)) continue;
    const entry = memoryBucket.get(id);
    if (!entry) continue;
    entry.used = Math.max(0, clampFeatureCount(entry.used) - clampFeatureCount(delta.used));
    entry.visit = Math.max(0, clampFeatureCount(entry.visit) - clampFeatureCount(delta.visit));
    if (entry.used === 0 && entry.visit === 0 && !entry.configured) {
      memoryBucket.delete(id);
    }
  }
  cancelPersistTimer();
  dirty = false;
  safeWriteUiValue(TELEMETRY_FEATURE_BUCKET_KEY, serializeBucket());
}

/**
 * Pure canonical pathname → feature_id mapper for the centralized 3s route
 * dwell observer. Strips query strings, hashes, session IDs, project paths,
 * and room IDs — never retains URL params or dynamic segments.
 */
export function resolveRouteFeatureId(pathname: string): TelemetryFeatureId | null {
  const clean = (pathname || "/").split(/[?#]/, 1)[0]!.replace(/\/+$/, "") || "/";
  if (clean === "/" || clean.startsWith("/tasks/")) return "chat_standard";
  if (clean === "/history") return "chat_history";
  if (clean === "/projects" || clean.startsWith("/projects/")) return "projects";
  if (clean === "/kanban") return "kanban";
  if (clean === "/artifacts") return "artifacts_hub";
  if (clean === "/groups" || clean.startsWith("/groups/")) return "groups_chat";
  if (clean === "/agents") return "agents_multi";
  if (clean === "/skills") return "skills";
  if (clean === "/mcp") return "mcp";
  if (clean === "/plugins") return "plugins";
  if (clean === "/cron") return "cron";
  if (clean === "/coding-agents") return "coding_agents";
  if (clean === "/subscriptions") return "model_oauth_sub";
  if (clean === "/models/moa") return "model_moa";
  if (clean === "/models/context") return "model_context";
  if (clean === "/web") return "web_search";
  if (clean === "/browser") return "browser_auto";
  if (clean === "/image-gen") return "image_gen";
  if (clean === "/voice") return "chat_voice_stt";
  if (clean === "/memory") return "memory_builtin";
  if (clean === "/memory/bridge" || clean === "/memconfig" || clean === "/openviking" || clean === "/hindsight") {
    return "memory_external";
  }
  if (clean === "/profiles" || clean === "/profiles/new") return "profiles_multi";
  if (clean === "/soul") return "soul_persona";
  if (clean === "/backup" || clean === "/config-migration") return "backup_migration";
  if (clean === "/background") return "background_daemon";
  if (clean === "/analytics") return "analytics_local";
  if (clean === "/console") return "pe_console";
  if (clean === "/mobile-access" || clean === "/webapp-access") return "mobile_web_access";
  if (clean === "/im/feishu") return "im_feishu";
  if (clean === "/im/weixin") return "im_weixin";
  if (clean === "/im/dingtalk") return "im_dingtalk";
  if (clean === "/im/wecom") return "im_wecom";
  if (clean === "/im/qq") return "im_qq";
  return null;
}

const IM_PLATFORM_TO_FEATURE: Readonly<Record<string, TelemetryFeatureId>> = {
  feishu: "im_feishu",
  lark: "im_feishu",
  weixin: "im_weixin",
  wechat: "im_weixin",
  dingtalk: "im_dingtalk",
  wecom: "im_wecom",
  qq: "im_qq",
  qqbot: "im_qq",
};

function firstCachedData<T>(prefix: readonly unknown[]): T | undefined {
  try {
    for (const [, data] of queryClient.getQueriesData<T>({ queryKey: prefix })) {
      if (data !== undefined && data !== null) return data;
    }
  } catch {
    // Ignore cache inspection errors.
  }
  return undefined;
}

function sessionTimestampMs(session: Record<string, unknown>): number | null {
  for (const key of ["ended_at", "updated_at", "started_at"]) {
    const value = session[key];
    if (typeof value === "number" && Number.isFinite(value) && value > 0) {
      return value > 100_000_000_000 ? value : value * 1000;
    }
    if (typeof value === "string" && value.trim()) {
      const parsed = Date.parse(value);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
  }
  return null;
}

/**
 * Read-only capability snapshot invoked once right before the 24h rollup.
 * Reads ONLY already-cached TanStack Query data and local `ui-store` state —
 * issues zero network requests and extracts only booleans & coarse buckets.
 */
export function collectReadOnlyCapabilitySnapshot(now = Date.now()): {
  profileCountBucket?: ProfileCountBucket;
} {
  if (!canRecordTelemetry()) return {};
  let profileCountBucket: ProfileCountBucket | undefined;

  try {
    const folders = readSessionGroupingState().folders;
    setFeatureConfigured("chat_folders", folders.length > 0, toItemCountBucket(folders.length));
  } catch {}

  try {
    const projects = readWorkspaceProjects();
    setFeatureConfigured("projects", projects.length > 0, toItemCountBucket(projects.length));
  } catch {}

  try {
    const profiles = firstCachedData<Array<{ name?: string }>>(["profiles"]);
    if (Array.isArray(profiles) && profiles.length > 0) {
      profileCountBucket = toProfileCountBucket(profiles.length);
      setFeatureConfigured("profiles_multi", profiles.length >= 2, toItemCountBucket(profiles.length));
    }
  } catch {}

  try {
    const roster = firstCachedData<Array<Record<string, unknown>>>(["agents", "roster"]);
    if (Array.isArray(roster)) {
      const agentCount = roster.filter((row) => Boolean(row && (row.botMeta || row.bot_meta || row.isAgent))).length;
      setFeatureConfigured("agents_multi", agentCount > 0, toItemCountBucket(agentCount));
    }
  } catch {}

  try {
    const rooms = firstCachedData<Array<{ disbanded_at?: unknown }>>(["groups", "list"]);
    if (Array.isArray(rooms)) {
      const liveCount = rooms.filter((room) => room && room.disbanded_at == null).length;
      setFeatureConfigured("groups_chat", liveCount > 0, toItemCountBucket(liveCount));
    }
  } catch {}

  try {
    const boardsData = firstCachedData<{ boards?: unknown[] }>(["kanban", "boards"]);
    if (Array.isArray(boardsData?.boards)) {
      setFeatureConfigured("kanban", boardsData.boards.length > 0, toItemCountBucket(boardsData.boards.length));
    }
  } catch {}

  try {
    const skills = firstCachedData<Array<{ enabled?: boolean }>>(["skills"]);
    if (Array.isArray(skills)) {
      const enabledCount = skills.filter((item) => item?.enabled === true).length;
      setFeatureConfigured("skills", enabledCount > 0, toItemCountBucket(enabledCount));
    }
  } catch {}

  try {
    const mcpServers = firstCachedData<Array<{ enabled?: boolean }>>(["mcp-servers-full"]);
    if (Array.isArray(mcpServers)) {
      const enabledCount = mcpServers.filter((item) => item?.enabled !== false).length;
      setFeatureConfigured("mcp", enabledCount > 0, toItemCountBucket(enabledCount));
    }
  } catch {}

  try {
    const pluginsHub = firstCachedData<{ installed?: Array<{ enabled?: boolean }>; plugins?: Array<{ enabled?: boolean }> }>(["plugins-hub"]);
    const list = pluginsHub?.installed ?? pluginsHub?.plugins;
    if (Array.isArray(list)) {
      const enabledCount = list.filter((item) => item?.enabled === true).length;
      setFeatureConfigured("plugins", enabledCount > 0, toItemCountBucket(enabledCount));
    }
  } catch {}

  try {
    const jobs = firstCachedData<Array<{ enabled?: boolean }>>(["cron-jobs"]);
    if (Array.isArray(jobs)) {
      const enabledCount = jobs.filter((item) => item?.enabled === true).length;
      setFeatureConfigured("cron", enabledCount > 0, toItemCountBucket(enabledCount));
    }
  } catch {}

  try {
    const codingCheck = firstCachedData<{ agents?: Array<{ installed?: boolean; available?: boolean }> }>(["desktop-coding-agents-check"]);
    if (Array.isArray(codingCheck?.agents)) {
      const installedCount = codingCheck.agents.filter((a) => a?.installed || a?.available).length;
      setFeatureConfigured("coding_agents", installedCount > 0, toItemCountBucket(installedCount));
    }
  } catch {}

  try {
    const oauthProviders = firstCachedData<Array<{ authenticated?: boolean; connected?: boolean; logged_in?: boolean }>>(["oauth-providers"]);
    if (Array.isArray(oauthProviders)) {
      const connectedCount = oauthProviders.filter((p) => p?.authenticated || p?.connected || p?.logged_in).length;
      setFeatureConfigured("model_oauth_sub", connectedCount > 0, toItemCountBucket(connectedCount));
    }
  } catch {}

  try {
    const moaConfig = firstCachedData<{ presets?: Record<string, unknown> }>(["moa-config"]);
    if (moaConfig?.presets && typeof moaConfig.presets === "object") {
      const presetCount = Object.keys(moaConfig.presets).length;
      setFeatureConfigured("model_moa", presetCount > 0, toItemCountBucket(presetCount));
    }
  } catch {}

  try {
    const modelInfo = firstCachedData<{ provider?: string }>(["model-info"]);
    const provider = (modelInfo?.provider ?? "").trim().toLowerCase();
    if (provider) {
      setFeatureConfigured("model_local_llm", provider === "ollama" || provider === "lmstudio");
    }
  } catch {}

  try {
    const config = firstCachedData<Record<string, unknown>>(["config"]);
    if (config && typeof config === "object") {
      const mem = config.memory as Record<string, unknown> | undefined;
      if (mem && typeof mem === "object") {
        const memEnabled = mem.memory_enabled !== false || mem.user_profile_enabled !== false;
        setFeatureConfigured("memory_builtin", memEnabled);
      }
      const stt = config.stt as Record<string, unknown> | undefined;
      if (stt && typeof stt === "object") {
        setFeatureConfigured("chat_voice_stt", stt.enabled !== false && Boolean(stt.provider));
      }
      const voice = config.voice as Record<string, unknown> | undefined;
      if (voice && typeof voice === "object") {
        setFeatureConfigured("chat_voice_tts", voice.auto_tts === true || Boolean(voice.tts_provider));
      }
    }
  } catch {}

  try {
    const toolsets = firstCachedData<Array<{ name?: string; enabled?: boolean; configured?: boolean }>>(["toolsets"]);
    if (Array.isArray(toolsets)) {
      const byName = new Map(toolsets.map((t) => [t.name, t]));
      const webTool = byName.get("web");
      if (webTool) setFeatureConfigured("web_search", Boolean(webTool.enabled && webTool.configured !== false));
      const browserTool = byName.get("browser");
      if (browserTool) setFeatureConfigured("browser_auto", Boolean(browserTool.enabled && browserTool.configured !== false));
      const imageGenTool = byName.get("image_gen");
      if (imageGenTool) setFeatureConfigured("image_gen", Boolean(imageGenTool.enabled && imageGenTool.configured !== false));
    }
  } catch {}

  try {
    const memProviders = firstCachedData<{ active?: string }>(["memory-providers"]);
    if (memProviders && typeof memProviders.active === "string") {
      setFeatureConfigured("memory_external", memProviders.active.trim().length > 0);
    }
  } catch {}

  try {
    const soul = firstCachedData<{ exists?: boolean; content?: string }>(["soul"]);
    if (soul) {
      setFeatureConfigured("soul_persona", Boolean(soul.exists && soul.content?.trim()));
    }
  } catch {}

  try {
    const bg = firstCachedData<{
      settings?: { closeToTray?: boolean; preventSleep?: boolean; keepGatewayAlive?: boolean };
      autostart?: { enabled?: boolean };
    }>(["background-service"]);
    if (bg) {
      const enabled = Boolean(
        bg.autostart?.enabled ||
        bg.settings?.closeToTray ||
        bg.settings?.keepGatewayAlive ||
        bg.settings?.preventSleep,
      );
      setFeatureConfigured("background_daemon", enabled);
    }
  } catch {}

  try {
    const webapp = firstCachedData<WebappAccessStatus>(["webapp-access-status"]);
    if (webapp) {
      setFeatureConfigured("mobile_web_access", Boolean(webapp.enabled || verifyWebappServing(webapp)));
    }
  } catch {}

  try {
    const status = firstCachedData<{
      gateway_platforms?: Record<string, unknown>;
      platforms?: Array<{ platform?: string; configured?: boolean; enabled?: boolean }>;
    }>(["status"]);
    const configuredIm = new Set<TelemetryFeatureId>();
    if (status?.gateway_platforms && typeof status.gateway_platforms === "object") {
      for (const key of Object.keys(status.gateway_platforms)) {
        const canonical = parseStatusPlatformChannelKey(key);
        const featureId = canonical ? IM_PLATFORM_TO_FEATURE[canonical] : undefined;
        if (featureId) configuredIm.add(featureId);
      }
    }
    if (Array.isArray(status?.platforms)) {
      for (const entry of status.platforms) {
        if (!entry?.configured && !entry?.enabled) continue;
        const canonical = canonicalChannelKey(entry.platform);
        const featureId = IM_PLATFORM_TO_FEATURE[canonical];
        if (featureId) configuredIm.add(featureId);
      }
    }
    for (const featureId of configuredIm) {
      setFeatureConfigured(featureId, true, "1");
    }
  } catch {}

  try {
    const homeChannels = firstCachedData<{ platforms?: Array<{ home_channel?: unknown }> }>(["messaging-channels"]);
    if (Array.isArray(homeChannels?.platforms)) {
      const homeCount = homeChannels.platforms.filter((p) => Boolean(p?.home_channel)).length;
      setFeatureConfigured("im_home_channel", homeCount > 0, toItemCountBucket(homeCount));
    }
  } catch {}

  // Detect 24h IM & mobile activity from cached sessions without making extra network calls.
  try {
    const cutoff = now - 24 * 60 * 60 * 1000;
    const activeImCounts = new Map<TelemetryFeatureId, number>();
    let mobileActive = 0;
    const seenSessionIds = new Set<string>();
    for (const [, data] of queryClient.getQueriesData<unknown>({ queryKey: ["sessions"] })) {
      const sessions = Array.isArray(data)
        ? data
        : data && typeof data === "object" && Array.isArray((data as { sessions?: unknown[] }).sessions)
          ? (data as { sessions: unknown[] }).sessions
          : [];
      for (const raw of sessions) {
        if (!raw || typeof raw !== "object") continue;
        const session = raw as Record<string, unknown>;
        const sid = typeof session.id === "string" ? session.id : "";
        if (sid) {
          if (seenSessionIds.has(sid)) continue;
          seenSessionIds.add(sid);
        }
        const ts = sessionTimestampMs(session);
        if (ts !== null && ts < cutoff) continue;
        const canonical = canonicalChannelKey(typeof session.source === "string" ? session.source : "");
        const imFeature = IM_PLATFORM_TO_FEATURE[canonical];
        if (imFeature) {
          activeImCounts.set(imFeature, (activeImCounts.get(imFeature) ?? 0) + 1);
        }
        if (isMobileSession(session as { source?: string; initiated_client_kind?: string; last_client_kind?: string })) {
          mobileActive += 1;
        }
      }
    }
    for (const [featureId, count] of activeImCounts) {
      if (count > 0 && (memoryBucket.get(featureId)?.used ?? 0) === 0) {
        recordFeatureUsed(featureId, toItemCountBucket(count));
      }
    }
    if (mobileActive > 0 && (memoryBucket.get("mobile_web_access")?.used ?? 0) === 0) {
      recordFeatureUsed("mobile_web_access", toItemCountBucket(mobileActive));
    }
  } catch {}

  return { profileCountBucket };
}

export function __resetFeatureTelemetryForTests(): void {
  cancelPersistTimer();
  memoryBucket.clear();
  dirty = false;
  hydratedGeneration = -1;
}
