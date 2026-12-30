// Thin instrumentation helpers bridging chat/route/toolset/demo lifecycles to
// `telemetry-features.ts` & `telemetry-stability.ts` so existing modules stay
// small and well below the arch-ratchet line ceilings.
import { useEffect } from "react";
import { isDemoMode } from "@/demo/flag";
import { queryClient } from "./query-client";
import {
  recordFeatureUsed,
  recordFeatureVisit,
  resolveRouteFeatureId,
  TELEMETRY_VISIT_DWELL_MS,
  type TelemetryFeatureId,
} from "./telemetry-features";
import { classifyTurnError, recordStabilityError } from "./telemetry-stability";

const LOCAL_LLM_PROVIDERS = new Set(["ollama", "lmstudio"]);

/** Centralized >= 3s canonical route visit observer (used once in `App`). */
export function useRouteVisitTelemetry(pathname: string, enabled: boolean): void {
  useEffect(() => {
    if (!enabled || isDemoMode()) return;
    const featureId = resolveRouteFeatureId(pathname);
    if (!featureId) return;
    const timer = window.setTimeout(() => {
      if (!isDemoMode()) recordFeatureVisit(featureId);
    }, TELEMETRY_VISIT_DWELL_MS);
    return () => window.clearTimeout(timer);
  }, [pathname, enabled]);
}

/** Records chat prompt submission features (`chat_standard`, `chat_slash_cmd`, `chat_btw`, `chat_attachment`). */
export function trackChatPromptSubmission(text: string, imageCount: number): void {
  const trimmed = (text || "").trim();
  if (/^\/btw(?:\s|$)/i.test(trimmed)) {
    recordFeatureUsed("chat_btw");
  } else if (trimmed.startsWith("/")) {
    recordFeatureUsed("chat_slash_cmd");
  } else {
    recordFeatureUsed("chat_standard");
  }
  if (imageCount > 0) {
    recordFeatureUsed("chat_attachment");
  }
}

/** Records model-capability signals when a chat turn completes (`model_local_llm`, `model_moa`, `model_oauth_sub`). */
export function trackCompletedTurnProvider(provider: string | undefined): void {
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
  try {
    for (const [, list] of queryClient.getQueriesData<Array<{ id?: string; provider?: string; authenticated?: boolean; connected?: boolean; logged_in?: boolean }>>({ queryKey: ["oauth-providers"] })) {
      if (!Array.isArray(list)) continue;
      if (list.some((p) => (p.id === clean || p.provider === clean) && (p.authenticated || p.connected || p.logged_in))) {
        recordFeatureUsed("model_oauth_sub");
        return;
      }
    }
  } catch {}
}

/** Records closed-enum turn error stability counter without ever keeping raw message text. */
export function trackTurnStabilityError(message: unknown): void {
  recordStabilityError("turn_error", classifyTurnError(message));
}

const TOOLSET_TO_FEATURE: Readonly<Record<string, TelemetryFeatureId>> = {
  web: "web_search",
  browser: "browser_auto",
  image_gen: "image_gen",
  stt: "chat_voice_stt",
  tts: "chat_voice_tts",
};

export function trackToolsetFeatureAction(toolsetName: string): void {
  const featureId = TOOLSET_TO_FEATURE[toolsetName];
  if (featureId) recordFeatureUsed(featureId);
}

/** Records `demo_mode` click ONLY while outside Demo Mode (never inside the sandbox). */
export function trackDemoModeEntryClick(): void {
  if (!isDemoMode()) recordFeatureUsed("demo_mode");
}

/** Records `swarm_zerg` whenever Swarm/Zerg mode is enabled (non-"off"). */
export function trackSwarmModeChange(mode: string | undefined): void {
  if (mode && mode !== "off") recordFeatureUsed("swarm_zerg");
}
