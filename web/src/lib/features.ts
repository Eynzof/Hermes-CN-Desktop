import { DESKTOP_VERSION, UNKNOWN_VALUE } from "./build-info";
import { getSoftwareUpdateState } from "./software-update";
import { readUiValue, removeUiValue, writeUiValue } from "./ui-store";

export type FeatureStage = "beta" | "experimental";
export type ReleaseChannel = "stable" | "canary" | "beta" | "prototype" | "dev";

export interface FeatureSpec {
  readonly stage: FeatureStage;
  /** When true, only enabled/shown on non-stable channels (canary / beta / dev). */
  readonly betaOnly?: boolean;
  /** When true, an experimental switch starts enabled until the user explicitly turns it off. */
  readonly defaultOn?: boolean;
  /** Short Chinese display title shown in 设置 › 常规 › 实验性功能. */
  readonly title: string;
  /** Plain-language description of what the feature changes. */
  readonly description: string;
  /** Explicit guarantee of what happens when toggled off. */
  readonly revertNote: string;
}

/**
 * Single-source experimental & beta feature registry (modeled on Monoid's `shared/features.ts`).
 *
 * Every `useFeatureEnabled("...")` / `featureEnabled("...")` call in `web/src/` MUST reference
 * an ID registered here, and every ID registered here MUST be genuinely wired into runtime code
 * (enforced by `scripts/check-features.mjs`). When a feature graduates or is dropped, remove its
 * entry here and its conditional branches together.
 */
export const FEATURES = {
  sidebarHoverFreeze: {
    stage: "experimental",
    defaultOn: true,
    title: "侧边栏悬停冻结排序",
    description: "鼠标停在对话列表上、按下或滚动时暂时锁定行序，防止后台新消息把目标行顶跑导致误点。",
    revertNote: "关闭后立即恢复原有实时重排行为。",
  },
  sidebarEdgePeek: {
    stage: "experimental",
    defaultOn: true,
    title: "侧栏折叠边缘窥视",
    description: "折叠侧边栏后，将鼠标移至窗口左边缘可临时浮出侧边栏，移出后自动收回。",
    revertNote: "关闭后立即恢复原有行为，仅通过 ⌘\\ / Ctrl+\\ 展开或折叠。",
  },
} as const satisfies Record<string, FeatureSpec>;

export type FeatureId = keyof typeof FEATURES;

export const FEATURE_IDS = Object.keys(FEATURES) as FeatureId[];

export const EXPERIMENTAL_FEATURES_UI_KEY = "hermes.experimental-features.v1";

export type ExperimentalFeatureOverrides = Record<string, boolean>;

export interface ResolveReleaseChannelOptions {
  version?: string;
  updateChannel?: string;
  /** Override Vite/runtime dev detection for deterministic unit tests. */
  development?: boolean;
}

export interface FeatureEvalOptions {
  overrides?: unknown;
  testChannel?: boolean;
  registry?: Record<string, FeatureSpec>;
}

export interface ExperimentalFeatureItem {
  id: string;
  spec: FeatureSpec;
  enabled: boolean;
  isOverridden: boolean;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasFeatureKey(registry: Record<string, FeatureSpec>, id: string): boolean {
  return Object.prototype.hasOwnProperty.call(registry, id);
}

function mapKnownChannelName(raw: string | undefined): ReleaseChannel | null {
  const normalized = raw?.trim().toLowerCase();
  if (!normalized) return null;
  if (normalized === "canary") return "canary";
  if (normalized === "prototype") return "prototype";
  if (normalized === "beta" || normalized === "alpha" || normalized === "rc") return "beta";
  if (normalized === "dev") return "dev";
  return null;
}

/**
 * Resolve the current desktop build channel (`stable` vs `canary` / `beta` / `prototype` / `dev`).
 *
 * Uses `DESKTOP_VERSION` from `build-info.ts`, `getSoftwareUpdateState()`, and Vite `DEV`
 * so local dev builds (`pnpm tauri:dev` / `pnpm web:dev`), `prototype`, and pre-release
 * builds qualify as test channels while tagged stable builds resolve to `stable`.
 */
export function resolveReleaseChannel(options?: ResolveReleaseChannelOptions): ReleaseChannel {
  const explicitChannel = mapKnownChannelName(options?.updateChannel);
  if (explicitChannel) return explicitChannel;

  if (options?.development === true) return "dev";

  const hasExplicitInputs =
    options?.version !== undefined || options?.updateChannel !== undefined;
  const version = (options?.version ?? DESKTOP_VERSION).trim();
  if (/-canary(?:\b|[.\-_])/i.test(version) || /\bcanary\b/i.test(version)) return "canary";
  if (/-prototype(?:\b|[.\-_])/i.test(version) || /\bprototype\b/i.test(version)) return "prototype";
  if (/-(?:beta|alpha|rc)(?:\b|[.\-_])/i.test(version)) return "beta";
  if (
    !version ||
    version === UNKNOWN_VALUE ||
    version === "unknown" ||
    /(?:^|[-.])dev(?:\b|[.\-_])/i.test(version)
  ) {
    return "dev";
  }

  if (!hasExplicitInputs) {
    const updateState = getSoftwareUpdateState();
    const liveChannel = mapKnownChannelName(updateState.channel);
    if (liveChannel) return liveChannel;
    if (updateState.development === true) return "dev";
    if (options?.development !== false && Boolean(import.meta.env?.DEV)) return "dev";
  }

  return "stable";
}

export function isTestChannel(channel: ReleaseChannel = resolveReleaseChannel()): boolean {
  return channel !== "stable";
}

export function isExperimentalFeature(
  id: string,
  registry: Record<string, FeatureSpec> = FEATURES,
): id is FeatureId {
  return hasFeatureKey(registry, id) && registry[id]!.stage === "experimental";
}

/**
 * Keep only valid experimental overrides that differ from each feature's default.
 * Drops unknown, graduated, non-experimental, or redundant default values.
 */
export function normalizeExperimentalOverrides(
  raw: unknown,
  registry: Record<string, FeatureSpec> = FEATURES,
): ExperimentalFeatureOverrides {
  const out: ExperimentalFeatureOverrides = {};
  if (!isPlainRecord(raw)) return out;
  for (const key of Object.keys(raw)) {
    if (!hasFeatureKey(registry, key)) continue;
    const spec = registry[key]!;
    if (spec.stage !== "experimental") continue;
    const value = raw[key];
    if (typeof value === "boolean" && value !== (spec.defaultOn === true)) {
      out[key] = value;
    }
  }
  return out;
}

export function readExperimentalFeatureOverrides(
  registry: Record<string, FeatureSpec> = FEATURES,
): ExperimentalFeatureOverrides {
  return normalizeExperimentalOverrides(
    readUiValue<unknown>(EXPERIMENTAL_FEATURES_UI_KEY, {}),
    registry,
  );
}

/** Evaluate whether a registered feature is currently enabled. */
export function featureEnabled(
  id: FeatureId,
  options?: FeatureEvalOptions,
): boolean {
  const registry: Record<string, FeatureSpec> = options?.registry ?? FEATURES;
  const spec = hasFeatureKey(registry, id) ? registry[id] : undefined;
  if (!spec) return false;
  const testChannel = options?.testChannel ?? isTestChannel();
  if (spec.stage === "beta") return testChannel;
  if (spec.betaOnly === true && !testChannel) return false;

  const overrides =
    options?.overrides !== undefined
      ? normalizeExperimentalOverrides(options.overrides, registry)
      : readExperimentalFeatureOverrides(registry);
  return Object.prototype.hasOwnProperty.call(overrides, id)
    ? overrides[id]!
    : spec.defaultOn === true;
}

/** Evaluate all features in the registry into a plain boolean map. */
export function featuresOf(
  options?: FeatureEvalOptions,
): Record<string, boolean> {
  const registry = options?.registry ?? FEATURES;
  const out: Record<string, boolean> = {};
  for (const id of Object.keys(registry)) {
    out[id] = featureEnabled(id as FeatureId, options);
  }
  return out;
}

/**
 * Items visible in 设置 › 常规 › 实验性功能 for the current channel, in registry order.
 * Returns an empty array when no experimental switches apply on this channel (section hides cleanly).
 */
export function experimentalItemsOf(
  options?: FeatureEvalOptions,
): ExperimentalFeatureItem[] {
  const registry: Record<string, FeatureSpec> = options?.registry ?? FEATURES;
  const testChannel = options?.testChannel ?? isTestChannel();
  const overrides =
    options?.overrides !== undefined
      ? normalizeExperimentalOverrides(options.overrides, registry)
      : readExperimentalFeatureOverrides(registry);

  const items: ExperimentalFeatureItem[] = [];
  for (const id of Object.keys(registry)) {
    const spec = registry[id]!;
    if (spec.stage !== "experimental") continue;
    if (spec.betaOnly === true && !testChannel) continue;
    const isOverridden = Object.prototype.hasOwnProperty.call(overrides, id);
    const enabled = isOverridden ? overrides[id]! : spec.defaultOn === true;
    items.push({ id, spec, enabled, isOverridden });
  }
  return items;
}

/** Persist a single experimental switch change in `ui-store`. */
export function setExperimentalFeatureOverride(
  id: string,
  enabled: boolean,
  registry: Record<string, FeatureSpec> = FEATURES,
): boolean {
  if (!isExperimentalFeature(id, registry)) return false;
  const spec = registry[id]!;
  const current = readExperimentalFeatureOverrides(registry);
  const next: ExperimentalFeatureOverrides = { ...current };
  if (enabled === (spec.defaultOn === true)) {
    delete next[id];
  } else {
    next[id] = enabled;
  }
  if (Object.keys(next).length === 0) {
    return removeUiValue(EXPERIMENTAL_FEATURES_UI_KEY);
  }
  return writeUiValue(EXPERIMENTAL_FEATURES_UI_KEY, next);
}

/** Reset all experimental feature overrides back to registry defaults. */
export function resetExperimentalFeatureOverrides(): boolean {
  return removeUiValue(EXPERIMENTAL_FEATURES_UI_KEY);
}
