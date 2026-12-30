// Thin instrumentation helpers bridging chat/route/toolset/demo lifecycles to
// `telemetry-features.ts` & `telemetry-stability.ts` so existing modules stay
// small and well below the arch-ratchet line ceilings.
import { useEffect } from "react";
import { isAppVisible, subscribeAppVisibility } from "./app-visibility";
import { queryClient } from "./query-client";
import {
  canRecordTelemetry,
  safeAddWindowListener,
  safeIsDemoMode,
  safeReadUiValue,
  safeRemoveWindowListener,
  safeSubscribeUiStore,
  subscribeTelemetryGateChange,
} from "./telemetry-gate";
import {
  flushFeatureTelemetryBucket,
  recordFeatureUsed,
  recordFeatureVisit,
  resolveRouteFeatureId,
  setFeatureConfigured,
  TELEMETRY_VISIT_DWELL_MS,
  type TelemetryFeatureId,
} from "./telemetry-features";
import {
  classifyTurnError,
  flushStabilityTelemetryBucket,
  recordStabilityError,
} from "./telemetry-stability";

const LOCAL_LLM_PROVIDERS = new Set(["ollama", "lmstudio"]);

function isBrowserOnline(): boolean {
  return typeof navigator === "undefined" || navigator.onLine !== false;
}

function activeProfileScope(): string {
  const runtimeProfile =
    typeof window !== "undefined" && typeof window.__HERMES_RUNTIME__?.currentProfile === "string"
      ? window.__HERMES_RUNTIME__.currentProfile.trim()
      : "";
  if (runtimeProfile) return runtimeProfile;
  const stored = safeReadUiValue<unknown>("hermes.active-profile", "");
  return typeof stored === "string" && stored.trim() ? stored.trim() : "default";
}

/**
 * Centralized >= 3s canonical route visit observer (used once in `App`).
 * - Starts only when route is displayed (`enabled`, excluding OfflineShell),
 *   visible, online, and permitted by the unified telemetry gate.
 * - Preserves an active dwell timer across unrelated `ui-store` mutations
 *   (e.g. composer draft saves) while eligibility stays true (P2-5).
 * - Immediately cancels on hide, offline, opt-out, guide block, or Demo entry
 *   and requires a fresh 3s dwell if eligibility returns.
 */
export function useRouteVisitTelemetry(pathname: string, enabled: boolean): void {
  useEffect(() => {
    const featureId = resolveRouteFeatureId(pathname);
    if (!featureId) return;

    let timer: ReturnType<typeof setTimeout> | null = null;
    let recorded = false;

    const clearTimer = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };

    const isEligibleNow = () =>
      enabled && isAppVisible() && isBrowserOnline() && !safeIsDemoMode() && canRecordTelemetry();

    const syncTimer = () => {
      if (recorded) {
        clearTimer();
        return;
      }
      if (!isEligibleNow()) {
        clearTimer();
        return;
      }
      // Keep running timer intact while eligibility remains unchanged (P2-5).
      if (timer !== null) return;
      timer = setTimeout(() => {
        timer = null;
        if (recorded || !isEligibleNow()) return;
        recorded = true;
        recordFeatureVisit(featureId);
      }, TELEMETRY_VISIT_DWELL_MS);
    };

    syncTimer();
    const unsubVis = subscribeAppVisibility(() => syncTimer());
    const unsubGate = subscribeTelemetryGateChange(() => syncTimer());
    const unsubStore = safeSubscribeUiStore(() => syncTimer());
    const onNetChange = () => syncTimer();
    safeAddWindowListener("online", onNetChange);
    safeAddWindowListener("offline", onNetChange);

    return () => {
      clearTimer();
      unsubVis();
      unsubGate();
      unsubStore();
      safeRemoveWindowListener("online", onNetChange);
      safeRemoveWindowListener("offline", onNetChange);
    };
  }, [pathname, enabled]);
}

/** Records chat prompt submission features (`chat_standard`, `chat_slash_cmd`, `chat_btw`), skipping retries. */
export function trackChatPromptSubmission(text: string, retry = false): void {
  try {
    if (retry || !canRecordTelemetry()) return;
    const trimmed = (text || "").trim();
    if (/^\/btw(?:\s|$)/i.test(trimmed)) {
      recordFeatureUsed("chat_btw");
    } else if (trimmed.startsWith("/")) {
      recordFeatureUsed("chat_slash_cmd");
    } else {
      recordFeatureUsed("chat_standard");
    }
  } catch {}
}

type OAuthCacheRow = { id?: string; route_slugs?: string[]; status?: { logged_in?: boolean } };

/**
 * Records model-capability signals when a chat turn completes.
 * Reads ONLY the active profile's scoped OAuth cache (never another profile's cache, P2-7).
 */
export function trackCompletedTurnProvider(provider: string | undefined): void {
  try {
    if (!canRecordTelemetry()) return;
    const clean = (provider ?? "").trim().toLowerCase();
    if (!clean) return;
    if (LOCAL_LLM_PROVIDERS.has(clean)) {
      recordFeatureUsed("model_local_llm");
      return;
    }
    if (clean === "moa") {
      recordFeatureUsed("model_moa");
      return;
    }
    const profile = activeProfileScope();
    const list =
      queryClient.getQueryData<OAuthCacheRow[]>(["oauth-providers", profile]) ??
      queryClient.getQueryData<OAuthCacheRow[]>(["oauth-providers"]);
    if (!Array.isArray(list)) return;
    if (
      list.some(
        (p) =>
          p?.status?.logged_in === true &&
          (p.id === clean || (Array.isArray(p.route_slugs) && p.route_slugs.includes(clean))),
      )
    ) {
      recordFeatureUsed("model_oauth_sub");
    }
  } catch {}
}

const WEB_EXECUTION_TOOLS = new Set(["web", "web_search", "web_extract", "web_fetch", "fetch", "fetch_url"]);
const BROWSER_EXECUTION_TOOLS = new Set([
  "browser",
  "browser_navigate",
  "browser_snapshot",
  "browser_click",
  "browser_type",
  "browser_scroll",
  "browser_back",
  "browser_press",
  "browser_close",
  "browser_get_images",
  "browser_vision",
  "browser_console",
  "browser_open",
  "browser_exec",
  "browser_screenshot",
]);
const IMAGE_GEN_EXECUTION_TOOLS = new Set(["image_generate", "generate_image", "image_gen"]);

/**
 * Records real execution of strictly allowlisted built-in capability tools
 * (`web_search`, `browser_auto`, `image_gen`) on gateway `tool.start` events (P2-7).
 */
export function trackToolExecutionStart(payload: unknown): void {
  try {
    if (!canRecordTelemetry() || !payload || typeof payload !== "object") return;
    const rawName = (payload as Record<string, unknown>).name;
    if (typeof rawName !== "string") return;
    const key = rawName.trim().toLowerCase().replace(/[\s-]+/g, "_");
    if (!key) return;
    if (WEB_EXECUTION_TOOLS.has(key)) {
      recordFeatureUsed("web_search");
    } else if (BROWSER_EXECUTION_TOOLS.has(key)) {
      recordFeatureUsed("browser_auto");
    } else if (IMAGE_GEN_EXECUTION_TOOLS.has(key)) {
      recordFeatureUsed("image_gen");
    }
  } catch {}
}

export function trackTurnStabilityError(message: unknown): void {
  try {
    if (!canRecordTelemetry()) return;
    recordStabilityError("turn_error", classifyTurnError(message));
  } catch {}
}

const TOOLSET_TO_FEATURE: Readonly<Record<string, TelemetryFeatureId>> = {
  web: "web_search",
  browser: "browser_auto",
  image_gen: "image_gen",
  stt: "chat_voice_stt",
  tts: "chat_voice_tts",
};

/** Updates toolset configuration state ONLY (never fabricates `used_count` on settings changes). */
export function trackToolsetConfigured(toolsetName: string, configured: boolean): void {
  try {
    const featureId = TOOLSET_TO_FEATURE[toolsetName];
    if (featureId) setFeatureConfigured(featureId, configured);
  } catch {}
}

/** Records `demo_mode` click outside Demo Mode and flushes immediately before Demo overlay swaps store. */
export function trackDemoModeEntryClick(): void {
  try {
    if (safeIsDemoMode() || !canRecordTelemetry()) return;
    recordFeatureUsed("demo_mode");
    flushFeatureTelemetryBucket();
    flushStabilityTelemetryBucket();
  } catch {}
}

/** Records `swarm_zerg` whenever Swarm/Zerg mode is enabled (non-"off"). */
export function trackSwarmModeChange(mode: string | undefined): void {
  try {
    if (mode && mode !== "off") recordFeatureUsed("swarm_zerg");
  } catch {}
}
