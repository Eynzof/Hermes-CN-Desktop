// Read-only capability snapshot helper invoked once right before the 24h
// `feature_usage_daily` rollup. Reads ONLY already-cached TanStack Query data
// and non-migrating local `ui-store` state — issues zero network requests,
// performs zero migrations, and extracts only booleans & coarse buckets.
import type { SessionSummary } from "@hermes/protocol";
import { queryClient } from "./query-client";
import { peekSessionGroupingStateReadOnly } from "./session-folders";
import { lastActivitySec } from "./sidebar-session-lists";
import { canonicalChannelKey, isMobileSession, parseStatusPlatformChannelKey } from "./source-meta";
import { canRecordTelemetry, safeReadUiValue } from "./telemetry-gate";
import {
  getLiveFeatureUsedCount,
  recordFeatureUsed,
  setFeatureConfigured,
  toItemCountBucket,
  toProfileCountBucket,
  type ProfileCountBucket,
  type TelemetryFeatureId,
} from "./telemetry-features";
import { getLastKnownWebappAccessStatus, verifyWebappServing, type WebappAccessStatus } from "./webapp-access-api";
import { readWorkspaceProjects } from "./workspaces";

const ALL_IM_FEATURES: readonly TelemetryFeatureId[] = [
  "im_feishu",
  "im_weixin",
  "im_dingtalk",
  "im_wecom",
  "im_qq",
];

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

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function activeProfileHint(): string {
  const runtimeProfile =
    typeof window !== "undefined" && typeof window.__HERMES_RUNTIME__?.currentProfile === "string"
      ? window.__HERMES_RUNTIME__.currentProfile.trim()
      : "";
  if (runtimeProfile) return runtimeProfile;
  const stored = safeReadUiValue<unknown>("hermes.active-profile", "");
  return typeof stored === "string" && stored.trim() ? stored.trim() : "default";
}

function globalCachedData<T>(key: readonly unknown[]): T | undefined {
  try {
    const exact = queryClient.getQueryData<T>(key);
    if (exact !== undefined && exact !== null) return exact;
  } catch {}
  return undefined;
}

/**
 * Profile-scoped cache reader (P2-7): reads ONLY the active profile's key
 * (`[...prefix, activeProfile]`) or exact unkeyed `prefix` — NEVER scans another
 * profile's cached credentials, plugins, or status.
 */
function scopedCachedData<T>(prefix: readonly unknown[]): T | undefined {
  try {
    const profile = activeProfileHint();
    const scoped = queryClient.getQueryData<T>([...prefix, profile]);
    if (scoped !== undefined && scoped !== null) return scoped;
    const exact = queryClient.getQueryData<T>(prefix);
    if (exact !== undefined && exact !== null) return exact;
  } catch {}
  return undefined;
}

function toTimestampMs(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return value > 100_000_000_000 ? value : value * 1000;
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return null;
}

function sessionActivityTimestampMs(session: Record<string, unknown>): number | null {
  const sec = lastActivitySec(session as unknown as SessionSummary);
  const fromCanonical = toTimestampMs(sec);
  if (fromCanonical !== null) return fromCanonical;
  for (const key of ["last_active", "last_activity_at", "ended_at", "updated_at", "started_at"]) {
    const parsed = toTimestampMs(session[key]);
    if (parsed !== null) return parsed;
  }
  return null;
}

export function collectReadOnlyCapabilitySnapshot(now = Date.now()): {
  profileCountBucket?: ProfileCountBucket;
} {
  if (!canRecordTelemetry()) return {};
  let profileCountBucket: ProfileCountBucket | undefined;

  try {
    const folders = peekSessionGroupingStateReadOnly().folders;
    setFeatureConfigured("chat_folders", folders.length > 0, toItemCountBucket(folders.length));
  } catch {}

  try {
    const projects = readWorkspaceProjects();
    setFeatureConfigured("projects", projects.length > 0, toItemCountBucket(projects.length));
  } catch {}

  try {
    const profiles = globalCachedData<Array<{ name?: string }>>(["profiles"]);
    if (Array.isArray(profiles) && profiles.length > 0) {
      profileCountBucket = toProfileCountBucket(profiles.length);
      setFeatureConfigured("profiles_multi", profiles.length >= 2, toItemCountBucket(profiles.length));
    }
  } catch {}

  try {
    const roster = globalCachedData<Array<{ uiMeta?: Record<string, unknown> }>>(["agents", "roster"]);
    if (Array.isArray(roster)) {
      const agentCount = roster.filter((row) => isPlainRecord(row?.uiMeta?.["hermes-bots"])).length;
      setFeatureConfigured("agents_multi", agentCount > 0, toItemCountBucket(agentCount));
    }
  } catch {}

  try {
    const rooms = scopedCachedData<Array<{ disbanded_at?: unknown }>>(["groups", "list"]);
    if (Array.isArray(rooms)) {
      const liveCount = rooms.filter((room) => room && room.disbanded_at == null).length;
      setFeatureConfigured("groups_chat", liveCount > 0, toItemCountBucket(liveCount));
    }
  } catch {}

  try {
    const boardsData = scopedCachedData<{ boards?: unknown[] }>(["kanban", "boards"]);
    if (Array.isArray(boardsData?.boards)) {
      setFeatureConfigured("kanban", boardsData.boards.length > 0, toItemCountBucket(boardsData.boards.length));
    }
  } catch {}

  try {
    const skills = scopedCachedData<Array<{ enabled?: boolean }>>(["skills"]);
    if (Array.isArray(skills)) {
      const enabledCount = skills.filter((item) => item?.enabled === true).length;
      setFeatureConfigured("skills", enabledCount > 0, toItemCountBucket(enabledCount));
    }
  } catch {}

  try {
    const mcpServers = scopedCachedData<Array<{ enabled?: boolean }>>(["mcp-servers-full"]);
    if (Array.isArray(mcpServers)) {
      const enabledCount = mcpServers.filter((item) => item?.enabled !== false).length;
      setFeatureConfigured("mcp", enabledCount > 0, toItemCountBucket(enabledCount));
    }
  } catch {}

  try {
    const pluginsHub = scopedCachedData<{ plugins?: Array<{ runtime_status?: string }> }>(["plugins-hub"]);
    if (Array.isArray(pluginsHub?.plugins)) {
      const enabledCount = pluginsHub.plugins.filter(
        (item) => typeof item?.runtime_status === "string" && item.runtime_status.trim().toLowerCase() === "enabled",
      ).length;
      setFeatureConfigured("plugins", enabledCount > 0, toItemCountBucket(enabledCount));
    }
  } catch {}

  try {
    const jobs = scopedCachedData<Array<{ enabled?: boolean }>>(["cron-jobs"]);
    if (Array.isArray(jobs)) {
      const enabledCount = jobs.filter((item) => item?.enabled === true).length;
      setFeatureConfigured("cron", enabledCount > 0, toItemCountBucket(enabledCount));
    }
  } catch {}

  try {
    const codingCheck = globalCachedData<{ agents?: Array<{ installed?: boolean; available?: boolean }> }>(["desktop-coding-agents-check"]);
    if (Array.isArray(codingCheck?.agents)) {
      const installedCount = codingCheck.agents.filter((a) => a?.installed || a?.available).length;
      setFeatureConfigured("coding_agents", installedCount > 0, toItemCountBucket(installedCount));
    }
  } catch {}

  try {
    const oauthProviders = scopedCachedData<Array<{ status?: { logged_in?: boolean } }>>(["oauth-providers"]);
    if (Array.isArray(oauthProviders)) {
      const connectedCount = oauthProviders.filter((p) => p?.status?.logged_in === true).length;
      setFeatureConfigured("model_oauth_sub", connectedCount > 0, toItemCountBucket(connectedCount));
    }
  } catch {}

  try {
    const moaConfig = scopedCachedData<{ presets?: Record<string, unknown> }>(["moa-config"]);
    if (moaConfig?.presets && typeof moaConfig.presets === "object") {
      const presetCount = Object.keys(moaConfig.presets).length;
      setFeatureConfigured("model_moa", presetCount > 0, toItemCountBucket(presetCount));
    }
  } catch {}

  try {
    const modelInfo = scopedCachedData<{ provider?: string }>(["model-info"]);
    const provider = (modelInfo?.provider ?? "").trim().toLowerCase();
    if (provider) {
      setFeatureConfigured("model_local_llm", provider === "ollama" || provider === "lmstudio");
    }
  } catch {}

  try {
    const config = scopedCachedData<Record<string, unknown>>(["config"]);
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
    const toolsets = scopedCachedData<Array<{ name?: string; enabled?: boolean; configured?: boolean }>>(["toolsets"]);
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
    const memProviders = scopedCachedData<{ active?: string }>(["memory-providers"]);
    if (memProviders && typeof memProviders.active === "string") {
      setFeatureConfigured("memory_external", memProviders.active.trim().length > 0);
    }
  } catch {}

  try {
    const soul = scopedCachedData<{ exists?: boolean; content?: string }>(["soul"]);
    if (soul) {
      setFeatureConfigured("soul_persona", Boolean(soul.exists && soul.content?.trim()));
    }
  } catch {}

  try {
    const bg = globalCachedData<{
      settings?: {
        closeBehavior?: string;
        preventAppNap?: boolean;
        preventSleepDuringWork?: boolean;
        preventSleepOnAcGateway?: boolean;
        wakeReconnectEnabled?: boolean;
      };
      autostart?: { enabled?: boolean };
    }>(["background-service"]);
    if (bg) {
      const enabled = Boolean(
        bg.autostart?.enabled ||
        (bg.settings?.closeBehavior && bg.settings.closeBehavior !== "quit-all") ||
        bg.settings?.preventAppNap ||
        bg.settings?.preventSleepDuringWork ||
        bg.settings?.preventSleepOnAcGateway ||
        bg.settings?.wakeReconnectEnabled,
      );
      setFeatureConfigured("background_daemon", enabled);
    }
  } catch {}

  try {
    const webapp = getLastKnownWebappAccessStatus() ?? globalCachedData<WebappAccessStatus>(["webapp-access-status"]);
    if (webapp) {
      setFeatureConfigured("mobile_web_access", Boolean(webapp.enabled || verifyWebappServing(webapp)));
    }
  } catch {}

  try {
    const status = scopedCachedData<{
      gateway_platforms?: Record<string, unknown>;
      platforms?: Array<{ platform?: string; configured?: boolean; enabled?: boolean }>;
    }>(["status"]);
    if (status && (status.gateway_platforms !== undefined || Array.isArray(status.platforms))) {
      const configuredIm = new Set<TelemetryFeatureId>();
      if (status.gateway_platforms && typeof status.gateway_platforms === "object") {
        for (const key of Object.keys(status.gateway_platforms)) {
          const canonical = parseStatusPlatformChannelKey(key);
          const featureId = canonical ? IM_PLATFORM_TO_FEATURE[canonical] : undefined;
          if (featureId) configuredIm.add(featureId);
        }
      }
      if (Array.isArray(status.platforms)) {
        for (const entry of status.platforms) {
          if (!entry?.configured && !entry?.enabled) continue;
          const canonical = canonicalChannelKey(entry.platform);
          const featureId = IM_PLATFORM_TO_FEATURE[canonical];
          if (featureId) configuredIm.add(featureId);
        }
      }
      for (const featureId of ALL_IM_FEATURES) {
        if (configuredIm.has(featureId)) setFeatureConfigured(featureId, true, "1");
        else setFeatureConfigured(featureId, false, "0");
      }
    }
  } catch {}

  try {
    const homeChannels = scopedCachedData<{ platforms?: Array<{ home_channel?: unknown }> }>(["messaging-channels"]);
    if (Array.isArray(homeChannels?.platforms)) {
      const homeCount = homeChannels.platforms.filter((p) => Boolean(p?.home_channel)).length;
      setFeatureConfigured("im_home_channel", homeCount > 0, toItemCountBucket(homeCount));
    }
  } catch {}

  try {
    const cutoff = now - 24 * 60 * 60 * 1000;
    const activeProfile = activeProfileHint();
    const activeImCounts = new Map<TelemetryFeatureId, number>();
    let mobileActive = 0;
    const seenSessionIds = new Set<string>();
    const sessionSources: unknown[] = [];
    if (typeof queryClient.getQueriesData === "function") {
      for (const [, data] of queryClient.getQueriesData<unknown>({ queryKey: ["sessions", activeProfile] })) {
        if (data !== undefined && data !== null) sessionSources.push(data);
      }
    } else {
      const exactScoped = queryClient.getQueryData<unknown>(["sessions", activeProfile]);
      if (exactScoped !== undefined && exactScoped !== null) sessionSources.push(exactScoped);
    }
    const unkeyedSessions = queryClient.getQueryData<unknown>(["sessions"]);
    if (unkeyedSessions !== undefined && unkeyedSessions !== null) sessionSources.push(unkeyedSessions);
    for (const data of sessionSources) {
      const sessions = Array.isArray(data)
        ? data
        : data && typeof data === "object" && Array.isArray((data as { sessions?: unknown[] }).sessions)
          ? (data as { sessions: unknown[] }).sessions
          : [];
      for (const raw of sessions) {
        if (!raw || typeof raw !== "object") continue;
        const session = raw as Record<string, unknown>;
        if (typeof session.profile === "string" && session.profile.trim() && session.profile.trim() !== activeProfile) {
          continue;
        }
        const sid = typeof session.id === "string" ? session.id : "";
        if (sid) {
          if (seenSessionIds.has(sid)) continue;
          seenSessionIds.add(sid);
        }
        const ts = sessionActivityTimestampMs(session);
        if (ts === null || ts < cutoff) continue;
        const canonical = canonicalChannelKey(typeof session.source === "string" ? session.source : "");
        const imFeature = IM_PLATFORM_TO_FEATURE[canonical];
        if (imFeature) activeImCounts.set(imFeature, (activeImCounts.get(imFeature) ?? 0) + 1);
        if (isMobileSession(session as { source?: string; initiated_client_kind?: string; last_client_kind?: string })) {
          mobileActive += 1;
        }
      }
    }
    for (const [featureId, count] of activeImCounts) {
      if (count > 0 && getLiveFeatureUsedCount(featureId) === 0) {
        recordFeatureUsed(featureId, toItemCountBucket(count));
      }
    }
    if (mobileActive > 0 && getLiveFeatureUsedCount("mobile_web_access") === 0) {
      recordFeatureUsed("mobile_web_access", toItemCountBucket(mobileActive));
    }
  } catch {}

  return { profileCountBucket };
}
