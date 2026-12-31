// Shared low-level telemetry privacy, build-isolation, route, and lifecycle gate.
// Kept dependency-light (Layer 0) so `telemetry-store.ts`, `telemetry-features.ts`,
// `telemetry-stability.ts`, `telemetry-payloads.ts`, and `telemetry.ts` share one
// toggleEpoch and one fail-closed guard without circular imports. Defensive against
// partial test mocks of `@/demo/flag`, `@/lib/runtime`, and `@/lib/ui-store`.
import * as demoFlag from "@/demo/flag";
import { DESKTOP_VERSION } from "./build-info";
import { runtime } from "./runtime";
import * as uiStore from "./ui-store";

/** 上报格式版本（v3：接入上海轻量 Hub，新增 51 项功能聚合、更新结果与稳定性错误码）。 */
export const TELEMETRY_SCHEMA_VERSION = 3;

export const TELEMETRY_ENABLED_KEY = "hermes.telemetry-enabled";

/**
 * Compile-time brand isolation: isolated builds (`communityFeaturesEnabled === false`)
 * dead-code-eliminate the community privacy host literal from the bundle.
 */
export const TELEMETRY_PRIVACY_URL = __DESKTOP_IDENTITY__.communityFeaturesEnabled
  ? "https://hermesagent.org.cn/privacy"
  : "";

export type TelemetryIdentitySlice = Pick<
  typeof __DESKTOP_IDENTITY__,
  "communityFeaturesEnabled" | "telemetryUrl"
>;

let testIdentityOverride: TelemetryIdentitySlice | null = null;
let toggleEpoch = 0;
let routeContext: { pathname: string; search: string } | null = null;
const gateChangeListeners = new Set<() => void>();
let demoGateSubscribed = false;

export function safeIsDemoMode(): boolean {
  try {
    return (
      Object.prototype.hasOwnProperty.call(demoFlag, "isDemoMode") &&
      typeof demoFlag.isDemoMode === "function" &&
      demoFlag.isDemoMode()
    );
  } catch {
    return false;
  }
}

export function notifyTelemetryGateChanged(): void {
  for (const listener of gateChangeListeners) {
    try {
      listener();
    } catch {
      // Keep subscribers isolated.
    }
  }
}

function ensureDemoGateSubscription(): void {
  if (demoGateSubscribed) return;
  demoGateSubscribed = true;
  try {
    if (
      Object.prototype.hasOwnProperty.call(demoFlag, "subscribeDemoMode") &&
      typeof demoFlag.subscribeDemoMode === "function"
    ) {
      demoFlag.subscribeDemoMode(() => {
        notifyTelemetryGateChanged();
      });
    }
  } catch {
    // Ignore partial mocks.
  }
}

export function subscribeTelemetryGateChange(listener: () => void): () => void {
  ensureDemoGateSubscription();
  gateChangeListeners.add(listener);
  return () => {
    gateChangeListeners.delete(listener);
  };
}

export function getTelemetryToggleEpoch(): number {
  return toggleEpoch;
}

export function bumpTelemetryToggleEpoch(): number {
  toggleEpoch += 1;
  notifyTelemetryGateChanged();
  return toggleEpoch;
}

/**
 * Pure URL resolver for a given desktop identity.
 * P1-3: Isolated identities (`!communityFeaturesEnabled`, including Pure,
 * Enterprise, custom Bundle ID, and non-official UI/runtime base URLs) MUST
 * unconditionally resolve to `""` BEFORE consulting `VITE_HERMES_TELEMETRY_URL`.
 */
export function resolveTelemetryUrlForIdentity(
  identity: TelemetryIdentitySlice,
  envOverride: string | undefined,
): string {
  if (!identity.communityFeaturesEnabled) return "";
  return typeof envOverride === "string" && envOverride.trim()
    ? envOverride.trim()
    : identity.telemetryUrl;
}

export function resolveTelemetryUrl(): string {
  if (!__DESKTOP_IDENTITY__.communityFeaturesEnabled && !import.meta.env.VITEST) {
    return "";
  }
  const identity = testIdentityOverride ?? __DESKTOP_IDENTITY__;
  return resolveTelemetryUrlForIdentity(identity, import.meta.env.VITE_HERMES_TELEMETRY_URL);
}

export function __setDesktopIdentityForTests(identity: TelemetryIdentitySlice | null): void {
  testIdentityOverride = identity;
  notifyTelemetryGateChanged();
}

export function safeUiStoreGeneration(): number {
  try {
    return Object.prototype.hasOwnProperty.call(uiStore, "uiStoreGeneration") &&
      typeof uiStore.uiStoreGeneration === "function"
      ? uiStore.uiStoreGeneration()
      : 0;
  } catch {
    return 0;
  }
}

export function safeIsUiStoreReady(): boolean {
  try {
    if (
      Object.prototype.hasOwnProperty.call(uiStore, "isUiStoreReady") &&
      typeof uiStore.isUiStoreReady === "function"
    ) {
      return uiStore.isUiStoreReady();
    }
  } catch {
    // Fail closed.
  }
  return false;
}

export function safeReadUiValue<T>(key: string, fallback: T): T {
  try {
    return Object.prototype.hasOwnProperty.call(uiStore, "readUiValue") &&
      typeof uiStore.readUiValue === "function"
      ? uiStore.readUiValue(key, fallback)
      : fallback;
  } catch {
    return fallback;
  }
}

export function safeWriteUiValue(key: string, value: unknown): boolean {
  try {
    return Object.prototype.hasOwnProperty.call(uiStore, "writeUiValue") &&
      typeof uiStore.writeUiValue === "function"
      ? uiStore.writeUiValue(key, value)
      : false;
  } catch {
    return false;
  }
}

export function safeWriteUiValueDurable(key: string, value: unknown): Promise<boolean> {
  try {
    if (
      Object.prototype.hasOwnProperty.call(uiStore, "writeUiValueDurable") &&
      typeof uiStore.writeUiValueDurable === "function"
    ) {
      return uiStore.writeUiValueDurable(key, value);
    }
    return Promise.resolve(safeWriteUiValue(key, value));
  } catch {
    return Promise.resolve(false);
  }
}

export function safeRemoveUiValueDurable(key: string): Promise<boolean> {
  try {
    if (
      Object.prototype.hasOwnProperty.call(uiStore, "removeUiValueDurable") &&
      typeof uiStore.removeUiValueDurable === "function"
    ) {
      return uiStore.removeUiValueDurable(key);
    }
    return Promise.resolve(safeRemoveUiValue(key));
  } catch {
    return Promise.resolve(false);
  }
}

export function safeRunTelemetryTransaction<T>(fn: () => Promise<T>): Promise<T> {
  try {
    if (
      Object.prototype.hasOwnProperty.call(uiStore, "runTelemetryTransaction") &&
      typeof uiStore.runTelemetryTransaction === "function"
    ) {
      return uiStore.runTelemetryTransaction(fn);
    }
  } catch {}
  return fn();
}

export function safePatchUiCacheOnly(
  updates?: Record<string, unknown>,
  removals?: readonly string[],
  notifyKeys?: readonly string[],
): void {
  try {
    if (
      Object.prototype.hasOwnProperty.call(uiStore, "patchUiCacheOnly") &&
      typeof uiStore.patchUiCacheOnly === "function"
    ) {
      uiStore.patchUiCacheOnly(updates, removals, notifyKeys);
    }
  } catch {}
}

export function safeHasNativeUiKvPersistence(): boolean {
  try {
    return (
      Object.prototype.hasOwnProperty.call(uiStore, "hasNativeUiKvPersistence") &&
      typeof uiStore.hasNativeUiKvPersistence === "function" &&
      uiStore.hasNativeUiKvPersistence()
    );
  } catch {
    return false;
  }
}

export function safePeekUiValue(key: string): unknown {
  try {
    if (
      Object.prototype.hasOwnProperty.call(uiStore, "peekUiValue") &&
      typeof uiStore.peekUiValue === "function"
    ) {
      return uiStore.peekUiValue(key);
    }
    return safeReadUiValue<unknown>(key, undefined);
  } catch {
    return undefined;
  }
}

export function safeRemoveUiValue(key: string): boolean {
  try {
    return Object.prototype.hasOwnProperty.call(uiStore, "removeUiValue") &&
      typeof uiStore.removeUiValue === "function"
      ? uiStore.removeUiValue(key)
      : false;
  } catch {
    return false;
  }
}

export function safeSubscribeUiStore(listener: () => void): () => void {
  try {
    if (
      Object.prototype.hasOwnProperty.call(uiStore, "subscribeUiStore") &&
      typeof uiStore.subscribeUiStore === "function"
    ) {
      return uiStore.subscribeUiStore(listener);
    }
  } catch {
    // Ignore partial test mocks.
  }
  return () => {};
}

export function safeAddWindowListener(event: string, listener: EventListener): boolean {
  try {
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener(event, listener);
      return true;
    }
  } catch {
    // Ignore restricted/partial test windows.
  }
  return false;
}

export function safeRemoveWindowListener(event: string, listener: EventListener): void {
  try {
    if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
      window.removeEventListener(event, listener);
    }
  } catch {
    // Ignore restricted/partial test windows.
  }
}

export function safeAddDocumentListener(event: string, listener: EventListener): boolean {
  try {
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener(event, listener);
      return true;
    }
  } catch {
    // Ignore restricted/partial test documents.
  }
  return false;
}

function normalizePath(raw: string): string {
  const clean = (raw || "").split(/[?#]/, 1)[0]!.replace(/\/+$/, "");
  return clean || "/";
}

function isNonReplayGuidePath(pathname: string, search: string): boolean {
  if (normalizePath(pathname) !== "/guide") return false;
  try {
    return new URLSearchParams(search).get("replay") !== "1";
  } catch {
    return true;
  }
}

function isWindowOnNonReplayGuideRoute(): boolean {
  try {
    if (typeof window === "undefined" || !window.location) return false;
    const hash = typeof window.location.hash === "string" ? window.location.hash : "";
    if (hash.startsWith("#/")) {
      const qIdx = hash.indexOf("?");
      const hashPath = qIdx >= 0 ? hash.slice(1, qIdx) : hash.slice(1);
      const hashSearch = qIdx >= 0 ? hash.slice(qIdx) : "";
      if (isNonReplayGuidePath(hashPath, hashSearch)) return true;
    }
    const pathname = typeof window.location.pathname === "string" ? window.location.pathname : "";
    const search = typeof window.location.search === "string" ? window.location.search : "";
    return isNonReplayGuidePath(pathname, search);
  } catch {
    return false;
  }
}

/** Sync active React Router location so MemoryRouter / HashRouter share one guide gate. */
export function setTelemetryRouteContext(pathname: string, search = ""): void {
  const prevBlocked = isTelemetryGuideBlocked();
  routeContext = { pathname, search };
  if (prevBlocked !== isTelemetryGuideBlocked()) {
    notifyTelemetryGateChanged();
  }
}

export function clearTelemetryRouteContext(): void {
  const prevBlocked = isTelemetryGuideBlocked();
  routeContext = null;
  if (prevBlocked !== isTelemetryGuideBlocked()) {
    notifyTelemetryGateChanged();
  }
}

/**
 * Shared first-run onboarding gate (P1-2): true while runtime `guideState` is
 * `"pending"` OR while still on non-replay `/guide` (covering the async gap
 * between persisting completion and navigating away from `#/guide`).
 */
export function isTelemetryGuideBlocked(): boolean {
  try {
    const guidePending =
      runtime && typeof runtime.getGuideState === "function"
        ? runtime.getGuideState() === "pending"
        : typeof window !== "undefined" && window.__HERMES_RUNTIME__?.guideState === "pending";
    if (guidePending) return true;
  } catch {
    // Recording and consent transitions consult this before the environment gate.
    return true;
  }
  if (routeContext) {
    return isNonReplayGuidePath(routeContext.pathname, routeContext.search);
  }
  return isWindowOnNonReplayGuideRoute();
}

export interface TelemetryEnvironmentContext {
  disableEnv?: unknown;
  runtimeDisabled?: boolean;
  webdriver?: boolean;
  appVersion?: unknown;
  isDev?: boolean;
  isVitest?: boolean;
  telemetryUrlOverride?: unknown;
}

const TELEMETRY_DISABLE_ENV_VALUES = new Set(["1", "true", "yes", "on"]);

export function isPrereleaseTelemetryVersion(raw: unknown): boolean {
  const version = typeof raw === "string" ? raw.trim().replace(/^[vV]/, "") : "";
  return /^\d+\.\d+\.\d+-[0-9A-Za-z][0-9A-Za-z.-]*(?:\+[0-9A-Za-z.-]+)?$/.test(version);
}

function hasExplicitOverride(ctx: TelemetryEnvironmentContext): boolean {
  const url = "telemetryUrlOverride" in ctx
    ? ctx.telemetryUrlOverride
    : import.meta.env.VITE_HERMES_TELEMETRY_URL;
  return typeof url === "string" && url.trim().length > 0;
}

/** An explicit endpoint can opt dev and prerelease builds in, never override a hard opt-out. */
export function isTelemetryEnvironmentSuppressed(
  ctx: TelemetryEnvironmentContext = {},
): boolean {
  try {
    const disableEnv = "disableEnv" in ctx
      ? ctx.disableEnv
      : import.meta.env.VITE_HERMES_DISABLE_TELEMETRY;
    if (disableEnv === true) return true;
    if (
      typeof disableEnv === "string" &&
      TELEMETRY_DISABLE_ENV_VALUES.has(disableEnv.trim().toLowerCase())
    ) {
      return true;
    }

    const runtimeDisabled = "runtimeDisabled" in ctx
      ? ctx.runtimeDisabled
      : typeof window !== "undefined" && window.__HERMES_RUNTIME__?.telemetryDisabled === true;
    if (runtimeDisabled === true) return true;

    const webdriver = "webdriver" in ctx
      ? ctx.webdriver
      : typeof navigator !== "undefined" && navigator.webdriver === true;
    if (webdriver === true) return true;

    if (hasExplicitOverride(ctx)) return false;
    const appVersion = "appVersion" in ctx ? ctx.appVersion : DESKTOP_VERSION;
    if (isPrereleaseTelemetryVersion(appVersion)) return true;

    const isDev = "isDev" in ctx ? ctx.isDev : import.meta.env.DEV;
    const isVitest = "isVitest" in ctx ? ctx.isVitest : import.meta.env.VITEST;
    return Boolean(isDev && !isVitest);
  } catch {
    // Restricted WebViews can throw while reading runtime, navigator, or env getters.
    return true;
  }
}

export function isTelemetryEnabled(): boolean {
  // Fail closed while Demo Mode is active, telemetry endpoint is disabled
  // (Enterprise / Pure / non-official builds), or ui-store is not yet ready.
  if (safeIsDemoMode() || !resolveTelemetryUrl() || !safeIsUiStoreReady()) return false;
  const explicit = safeReadUiValue<unknown>(TELEMETRY_ENABLED_KEY, undefined);
  return explicit === undefined || explicit === true;
}

export function canRecordTelemetry(): boolean {
  return (
    !safeIsDemoMode() &&
    !isTelemetryGuideBlocked() &&
    !isTelemetryEnvironmentSuppressed() &&
    isTelemetryEnabled()
  );
}

/** Returns true for IPv4, IPv6, bracketed IPv6, or colon-bearing IP literals. */
export function isIpLiteral(raw: string): boolean {
  const value = raw.trim().replace(/^\[|\]$/g, "");
  if (!value) return false;
  if (value.includes(":")) return true;
  const parts = value.split(".");
  if (parts.length !== 4) return false;
  return parts.every((part) => /^(?:0|[0-9]{1,3})$/.test(part) && Number(part) <= 255);
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FALLBACK_ID_PATTERN = /^fb-([a-z0-9]{7,12})-[a-z0-9]{8,16}$/;
const MIN_FALLBACK_TS_MS = Date.UTC(2020, 0, 1);
const MAX_FALLBACK_TS_MS = Date.UTC(2100, 0, 1);

/**
 * Validates that a restored monthly device_id matches our strict client-generated
 * format (RFC UUID or explicit `fb-<base36-ts>-<rand>` fallback with valid epoch).
 * Rejects arbitrary slugs (e.g. `sample-project`), IP literals, and oversized values.
 */
export function isValidGeneratedDeviceId(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  const id = raw.trim();
  if (!id || id.length > 64 || isIpLiteral(id)) return false;
  if (UUID_PATTERN.test(id)) return true;
  const fbMatch = FALLBACK_ID_PATTERN.exec(id);
  if (!fbMatch) return false;
  const ts = parseInt(fbMatch[1]!, 36);
  return Number.isSafeInteger(ts) && ts >= MIN_FALLBACK_TS_MS && ts <= MAX_FALLBACK_TS_MS;
}

export function __resetTelemetryGateForTests(): void {
  testIdentityOverride = null;
  routeContext = null;
  notifyTelemetryGateChanged();
}
