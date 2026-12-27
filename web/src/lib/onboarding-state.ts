import { useSyncExternalStore } from "react";
import type { ProviderProbeResult, StatusResponse } from "@hermes/protocol";
import type { HostOS } from "@/lib/runtime";
import { readUiValue, subscribeUiKey, writeUiValue } from "@/lib/ui-store";
import type { WorkspaceProject } from "@/lib/workspaces";

export const ONBOARDING_V2_STORAGE_KEY = "hermes:onboarding-v2";
const ONBOARDING_CHANGED_EVENT = "hermes:onboarding-v2-changed";

export type OnboardingStep = 1 | 2 | 3;

export type DefaultAgentSeedState =
  | "unseeded"
  | "created"
  | "skipped"
  | "existing_preserved";

export const DEFAULT_AGENT_PROFILE_SLUG = "chief-of-staff";

export interface OnboardingV2State {
  lastStep: OnboardingStep;
  checklistDismissed: boolean;
  skippedAt: number | null;
  completedAt: number | null;
  defaultAgentSeed: DefaultAgentSeedState;
  defaultAgentProfile: string;
}

export const DEFAULT_ONBOARDING_V2_STATE: OnboardingV2State = {
  lastStep: 1,
  checklistDismissed: false,
  skippedAt: null,
  completedAt: null,
  defaultAgentSeed: "unseeded",
  defaultAgentProfile: DEFAULT_AGENT_PROFILE_SLUG,
};

let cachedRawJson = "";
let cachedSnapshot: OnboardingV2State = DEFAULT_ONBOARDING_V2_STATE;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeStep(value: unknown): OnboardingStep {
  if (value === 2 || value === "2") return 2;
  if (value === 3 || value === "3") return 3;
  return 1;
}

function normalizeTimestamp(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

function normalizeDefaultAgentSeed(value: unknown): DefaultAgentSeedState {
  if (
    value === "created" ||
    value === "skipped" ||
    value === "existing_preserved" ||
    value === "unseeded"
  ) {
    return value;
  }
  return "unseeded";
}

function normalizeDefaultAgentProfile(value: unknown): string {
  if (typeof value === "string" && value.trim()) return value.trim();
  return DEFAULT_AGENT_PROFILE_SLUG;
}

export function normalizeOnboardingState(raw: unknown): OnboardingV2State {
  if (!isRecord(raw)) return DEFAULT_ONBOARDING_V2_STATE;
  return {
    lastStep: normalizeStep(raw.lastStep),
    checklistDismissed: raw.checklistDismissed === true,
    skippedAt: normalizeTimestamp(raw.skippedAt),
    completedAt: normalizeTimestamp(raw.completedAt),
    defaultAgentSeed: normalizeDefaultAgentSeed(raw.defaultAgentSeed),
    defaultAgentProfile: normalizeDefaultAgentProfile(raw.defaultAgentProfile),
  };
}

function readLocalStorageBackup(): unknown {
  if (typeof window === "undefined") return undefined;
  try {
    const raw = window.localStorage.getItem(ONBOARDING_V2_STORAGE_KEY);
    if (!raw) return undefined;
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function writeLocalStorageBackup(state: OnboardingV2State): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(ONBOARDING_V2_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Storage unavailable or quota exceeded — ui_store still holds the value.
  }
}

function emitOnboardingChange(): void {
  if (typeof window === "undefined") return;
  try {
    window.dispatchEvent(new Event(ONBOARDING_CHANGED_EVENT));
  } catch {
    // Ignore non-browser environments.
  }
}

export function readOnboardingState(): OnboardingV2State {
  const fromUiStore = readUiValue<unknown>(ONBOARDING_V2_STORAGE_KEY, undefined);
  const raw = fromUiStore !== undefined ? fromUiStore : readLocalStorageBackup();
  const normalized = normalizeOnboardingState(raw);
  const json = JSON.stringify(normalized);
  if (json === cachedRawJson) return cachedSnapshot;
  cachedRawJson = json;
  cachedSnapshot = normalized;
  return cachedSnapshot;
}

export function writeOnboardingState(next: OnboardingV2State): OnboardingV2State {
  const normalized = normalizeOnboardingState(next);
  const json = JSON.stringify(normalized);
  cachedRawJson = json;
  cachedSnapshot = normalized;
  writeUiValue(ONBOARDING_V2_STORAGE_KEY, normalized);
  writeLocalStorageBackup(normalized);
  emitOnboardingChange();
  return normalized;
}

export function updateOnboardingState(patch: Partial<OnboardingV2State>): OnboardingV2State {
  return writeOnboardingState({
    ...readOnboardingState(),
    ...patch,
  });
}

export function setOnboardingLastStep(step: OnboardingStep): OnboardingV2State {
  return updateOnboardingState({ lastStep: step });
}

export function markOnboardingSkipped(now = Date.now()): OnboardingV2State {
  return updateOnboardingState({ skippedAt: now });
}

export function markOnboardingCompleted(now = Date.now()): OnboardingV2State {
  return updateOnboardingState({
    lastStep: 3,
    completedAt: now,
  });
}

export function dismissOnboardingChecklist(): OnboardingV2State {
  return updateOnboardingState({ checklistDismissed: true });
}

export function restoreOnboardingChecklist(): OnboardingV2State {
  return updateOnboardingState({ checklistDismissed: false });
}

export function readDefaultAgentSeed(): DefaultAgentSeedState {
  return readOnboardingState().defaultAgentSeed;
}

export function setDefaultAgentSeed(
  seed: DefaultAgentSeedState,
  profile: string = DEFAULT_AGENT_PROFILE_SLUG,
): OnboardingV2State {
  return updateOnboardingState({
    defaultAgentSeed: seed,
    defaultAgentProfile: profile.trim() || DEFAULT_AGENT_PROFILE_SLUG,
  });
}

export function subscribeOnboardingState(listener: () => void): () => void {
  const unsubUi = subscribeUiKey(ONBOARDING_V2_STORAGE_KEY, listener);
  if (typeof window === "undefined") return unsubUi;
  window.addEventListener(ONBOARDING_CHANGED_EVENT, listener);
  return () => {
    unsubUi();
    window.removeEventListener(ONBOARDING_CHANGED_EVENT, listener);
  };
}

export function useOnboardingState(): OnboardingV2State {
  return useSyncExternalStore(
    subscribeOnboardingState,
    readOnboardingState,
    () => DEFAULT_ONBOARDING_V2_STATE,
  );
}

/** True when the active profile has both a model id and provider configured. */
export function hasConfiguredModel(
  modelInfo: { model?: string | null; provider?: string | null } | null | undefined,
): boolean {
  return Boolean(modelInfo?.model?.trim() && modelInfo?.provider?.trim());
}

const CONNECTED_PLATFORM_STATES = new Set(["connected", "running", "online", "ready"]);

export function hasConnectedImPlatform(status: StatusResponse | null | undefined): boolean {
  const platforms = status?.gateway_platforms;
  if (!platforms) return false;
  return Object.values(platforms).some((entry) =>
    CONNECTED_PLATFORM_STATES.has((entry?.state ?? "").trim().toLowerCase()),
  );
}

export interface FirstRunChecklistProgress {
  hasModel: boolean;
  hasSession: boolean;
  hasImConnected: boolean;
  hasWorkspaceProject: boolean;
  hasRemoteOrWorkspace: boolean;
  completedCount: number;
  totalCount: 3;
  allComplete: boolean;
}

export function resolveChecklistProgress(input: {
  modelInfo?: { model?: string | null; provider?: string | null } | null;
  sessionCount: number;
  status?: StatusResponse | null;
  projects?: readonly WorkspaceProject[] | null;
  bookmarkedWorkspaces?: readonly string[] | null;
}): FirstRunChecklistProgress {
  const hasModel = hasConfiguredModel(input.modelInfo);
  const hasSession = input.sessionCount > 0;
  const hasImConnected = hasConnectedImPlatform(input.status);
  const hasWorkspaceProject =
    (input.projects?.length ?? 0) > 0 || (input.bookmarkedWorkspaces?.length ?? 0) > 0;
  const hasRemoteOrWorkspace = hasImConnected || hasWorkspaceProject;
  const completedCount = Number(hasModel) + Number(hasSession) + Number(hasRemoteOrWorkspace);
  return {
    hasModel,
    hasSession,
    hasImConnected,
    hasWorkspaceProject,
    hasRemoteOrWorkspace,
    completedCount,
    totalCount: 3,
    allComplete: completedCount === 3,
  };
}

export function shouldShowFirstRunChecklist(input: {
  state: OnboardingV2State;
  progress: FirstRunChecklistProgress;
  loading?: boolean;
}): boolean {
  if (input.loading) return false;
  if (input.state.checklistDismissed) return false;
  if (input.progress.allComplete) return false;
  return true;
}

/**
 * Determine which step `/guide` should start on:
 * - `?step=1|2|3` always wins when explicitly requested.
 * - `?replay=1` defaults to Step 1 so returning users start from the beginning.
 * - Normal first-run resumes at `lastStep`; if the user saved a model at Step 2
 *   and closed the window before advancing, resume directly at Step 3.
 */
export function resolveInitialGuideStep(input: {
  explicitStep: string | null;
  replay: boolean;
  state: OnboardingV2State;
  hasModel: boolean;
}): OnboardingStep {
  if (input.explicitStep === "1") return 1;
  if (input.explicitStep === "2") return 2;
  if (input.explicitStep === "3") return 3;
  if (input.replay) return 1;
  if (input.state.lastStep === 2 && input.hasModel) return 3;
  return input.state.lastStep;
}

export interface PlatformShortcuts {
  paste: string;
  pasteKeys: readonly [string, string];
  search: string;
  searchKeys: readonly [string, string];
  otherOsSearchHint: string;
}

export function getPlatformShortcuts(os: HostOS): PlatformShortcuts {
  if (os === "macos") {
    return {
      paste: "⌘V",
      pasteKeys: ["⌘", "V"],
      search: "⌘K",
      searchKeys: ["⌘", "K"],
      otherOsSearchHint: "Windows 按 Ctrl+K",
    };
  }
  return {
    paste: "Ctrl+V",
    pasteKeys: ["Ctrl", "V"],
    search: "Ctrl+K",
    searchKeys: ["Ctrl", "K"],
    otherOsSearchHint: "macOS 按 ⌘K",
  };
}

/** Translate raw provider probe errors into concise, jargon-free Chinese copy. */
export function translateOnboardingProbeError(
  result?: ProviderProbeResult | null,
  fallbackError?: unknown,
): string {
  const status = result?.status_code ?? null;
  const kind = result?.error_kind ?? null;
  const raw = (
    result?.error ??
    (fallbackError instanceof Error ? fallbackError.message : String(fallbackError ?? ""))
  ).trim();
  const lower = raw.toLowerCase();

  if (
    status === 401 ||
    status === 403 ||
    kind === "auth" ||
    /unauthor|invalid.*key|api key|credential|authentication|余额|insufficient/.test(lower)
  ) {
    return "密钥验证未通过，请检查是否复制完整或余额是否充足。";
  }

  if (
    status === 404 ||
    /model.*not found|does not exist|not found|404/.test(lower)
  ) {
    return "未找到该模型名称，建议切换推荐默认模型后再试。";
  }

  if (
    kind === "timeout" ||
    kind === "network" ||
    /timeout|timed out|failed to fetch|network|econnrefused|connection refused|cors|dns/.test(lower)
  ) {
    return "暂时连不上服务商，请检查网络或代理设置后重试。";
  }

  if (status === 429 || /rate limit|too many requests/.test(lower)) {
    return "请求过于频繁或额度已达上限，请稍后再试或检查账户额度。";
  }

  return raw ? `连接未通过（${raw.slice(0, 80)}），请检查配置后重试。` : "连接测试未通过，请检查配置后重试。";
}

export function __resetOnboardingStateCacheForTests(): void {
  cachedRawJson = "";
  cachedSnapshot = DEFAULT_ONBOARDING_V2_STATE;
}
