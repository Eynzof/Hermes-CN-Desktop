// Shared low-level telemetry privacy & lifecycle gate.
// Kept dependency-light so `telemetry.ts`, `telemetry-features.ts`, and
// `telemetry-stability.ts` share one toggleEpoch and one fail-closed guard
// without creating circular imports. Defensive against partial test mocks of
// `@/lib/runtime` and `@/lib/ui-store`.
import { isDemoMode } from "@/demo/flag";
import { runtime } from "./runtime";
import * as uiStore from "./ui-store";

const DEFAULT_TELEMETRY_URL = __DESKTOP_IDENTITY__.telemetryUrl;

/** 上报格式版本（v3：接入上海轻量 Hub，新增 51 项功能聚合、更新结果与稳定性错误码）。 */
export const TELEMETRY_SCHEMA_VERSION = 3;

export const TELEMETRY_ENABLED_KEY = "hermes.telemetry-enabled";
export const TELEMETRY_PRIVACY_URL = "https://hermesagent.org.cn/privacy";

let toggleEpoch = 0;

export function getTelemetryToggleEpoch(): number {
  return toggleEpoch;
}

export function bumpTelemetryToggleEpoch(): number {
  toggleEpoch += 1;
  return toggleEpoch;
}

export function resolveTelemetryUrl(): string {
  const override = import.meta.env.VITE_HERMES_TELEMETRY_URL;
  return typeof override === "string" && override.trim()
    ? override.trim()
    : DEFAULT_TELEMETRY_URL;
}

export function safeUiStoreGeneration(): number {
  return Object.prototype.hasOwnProperty.call(uiStore, "uiStoreGeneration") &&
    typeof uiStore.uiStoreGeneration === "function"
    ? uiStore.uiStoreGeneration()
    : 0;
}

export function safeIsUiStoreReady(): boolean {
  if (
    Object.prototype.hasOwnProperty.call(uiStore, "isUiStoreReady") &&
    typeof uiStore.isUiStoreReady === "function"
  ) {
    return uiStore.isUiStoreReady();
  }
  return false;
}

export function safeReadUiValue<T>(key: string, fallback: T): T {
  return Object.prototype.hasOwnProperty.call(uiStore, "readUiValue") &&
    typeof uiStore.readUiValue === "function"
    ? uiStore.readUiValue(key, fallback)
    : fallback;
}

export function safeWriteUiValue(key: string, value: unknown): boolean {
  return Object.prototype.hasOwnProperty.call(uiStore, "writeUiValue") &&
    typeof uiStore.writeUiValue === "function"
    ? uiStore.writeUiValue(key, value)
    : false;
}

export function safeRemoveUiValue(key: string): boolean {
  return Object.prototype.hasOwnProperty.call(uiStore, "removeUiValue") &&
    typeof uiStore.removeUiValue === "function"
    ? uiStore.removeUiValue(key)
    : false;
}

export function isTelemetryEnabled(): boolean {
  // Fail closed while Demo Mode is active, telemetry endpoint is disabled
  // (Enterprise / Pure / non-official builds), or ui-store is not yet ready.
  if (isDemoMode() || !resolveTelemetryUrl() || !safeIsUiStoreReady()) return false;
  const explicit = safeReadUiValue<unknown>(TELEMETRY_ENABLED_KEY, undefined);
  return explicit === undefined || explicit === true;
}

export function isTelemetryGuideBlocked(): boolean {
  if (runtime && typeof runtime.getGuideState === "function") {
    return runtime.getGuideState() === "pending";
  }
  return typeof window !== "undefined" && window.__HERMES_RUNTIME__?.guideState === "pending";
}

export function canRecordTelemetry(): boolean {
  return !isDemoMode() && !isTelemetryGuideBlocked() && isTelemetryEnabled();
}
